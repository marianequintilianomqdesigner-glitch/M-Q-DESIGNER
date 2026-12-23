-- =============================================================================
-- Isolamento total Admin x Cliente nas notificacoes (auditoria de seguranca)
-- -----------------------------------------------------------------------------
-- Modelo real do banco: UMA tabela unificada `public.notification_events`
-- (recipient_role / recipient_user_id / event_type) + estado por usuario em
-- `public.notification_user_states`. Nao existem tabelas fisicas
-- admin_notifications/client_notifications/notifications.
--
-- Causa raiz confirmada: client_list_notifications_fast e
-- client_mark_notifications_read tratavam linhas com
-- recipient_role IN ('all','client') como visiveis a TODOS os clientes
-- logados (sem vinculo com o dono). Linhas de cancelamento/reagendamento de
-- pre-cadastros (recipient_user_id nulo) vazavam para qualquer conta client.
-- Alem disso: enqueue_bot_notification executavel por anon e ausencia de
-- whitelist de eventos e de trava no banco contra evento administrativo
-- enderecado a cliente.
--
-- Esta migration e 100% idempotente (CREATE OR REPLACE / DROP IF EXISTS).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1) Whitelist de eventos permitidos para destinatarios clientes.
--    Retorna false para todo evento exclusivo de Admin/Owner.
-- -----------------------------------------------------------------------------
create or replace function public.is_client_allowed_notification_event(p_event_type text)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $fn$
  select case
    when p_event_type is null or btrim(p_event_type) = '' then true
    when lower(btrim(p_event_type)) in (
      'appointment_created',
      'appointment_created_by_admin',
      'appointment_cancelled_in_time',
      'appointment_suspended_late',
      'account_blocked',
      'account_unblocked',
      'account_deleted_archived',
      'client_account_deleted_messages',
      'whatsapp_login_code_request',
      'whatsapp_verification_requested',
      'admin_invite_accepted',
      'pre_registration_created',
      'pre_registration_converted_and_deleted'
    ) then false
    when lower(btrim(p_event_type)) like 'client_signup_%' then false
    when lower(btrim(p_event_type)) like 'pre_registration%' then false
    when lower(btrim(p_event_type)) like 'system_backup%' then false
    when lower(btrim(p_event_type)) like 'admin_invite%' then false
    when lower(btrim(p_event_type)) like 'whatsapp_login%' then false
    when lower(btrim(p_event_type)) like 'whatsapp_verification%' then false
    else true
  end;
$fn$;

grant execute on function public.is_client_allowed_notification_event(text)
  to anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2) Trava estrutural: evento administrativo NUNCA pode ser enderecado a
--    cliente (recipient_role client/all ou recipient_user_id de profile
--    client). Updates que nao mudam destinatario/tipo passam livremente.
-- -----------------------------------------------------------------------------
create or replace function public.trg_notification_events_isolation_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $fn$
declare
  v_role_norm text := lower(btrim(coalesce(new.recipient_role, '')));
  v_recipient_profile_role text;
begin
  if tg_op = 'UPDATE'
     and new.recipient_role is not distinct from old.recipient_role
     and new.event_type is not distinct from old.event_type
     and new.recipient_user_id is not distinct from old.recipient_user_id then
    return new;
  end if;

  if public.is_client_allowed_notification_event(new.event_type) then
    return new;
  end if;

  -- Evento administrativo/exclusivo: destinatario cliente proibido.
  if v_role_norm = 'client' or v_role_norm = 'all' then
    raise exception 'Isolamento violado: evento administrativo nao pode ter destinatario cliente.'
      using errcode = '42501';
  end if;

  if new.recipient_user_id is not null then
    select p.role into v_recipient_profile_role
      from public.profiles p
     where p.id = new.recipient_user_id;
    if v_recipient_profile_role = 'client' then
      raise exception 'Isolamento violado: evento administrativo nao pode ser enderecado a cliente.'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$fn$;

drop trigger if exists trg_notification_events_isolation_guard on public.notification_events;
create trigger trg_notification_events_isolation_guard
  before insert or update on public.notification_events
  for each row execute function public.trg_notification_events_isolation_guard();

-- -----------------------------------------------------------------------------
-- 3) client_list_notifications_fast: somente proprias (recipient_user_id =
--    ator) ou broadcast legitimo ('all'), somente eventos permitidos para
--    cliente e NUNCA linhas com recipient_role admin. Logout/anon = vazio.
-- -----------------------------------------------------------------------------
create or replace function public.client_list_notifications_fast(p_limit integer default 40)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_actor uuid := auth.uid();
  v_items jsonb;
  v_unread integer := 0;
begin
  if v_actor is null then
    return jsonb_build_object('ok', false, 'items', '[]'::jsonb, 'unread_count', 0);
  end if;

  perform public.sync_resolved_notifications_for_user('client');

  select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb)
  into v_items
  from (
    select
      n.id,
      n.notification_code,
      n.event_type,
      n.category,
      n.severity,
      n.title,
      n.message,
      n.summary_short,
      n.related_entity_type as entity_type,
      n.related_entity_id as entity_id,
      n.related_entity_type,
      n.related_entity_id,
      n.action_url,
      n.metadata,
      n.created_at,
      coalesce(st.is_read, n.is_read, false) as is_read,
      coalesce(st.read_at, n.read_at) as read_at,
      n.resolution_status,
      n.resolved_at,
      n.auto_read_reason
    from public.notification_events n
    left join public.notification_user_states st
      on st.notification_id = n.id and st.user_id = v_actor
    where (n.recipient_user_id = v_actor or n.recipient_role = 'all')
      and coalesce(n.recipient_role, '') <> 'admin'
      and public.is_client_allowed_notification_event(n.event_type)
    order by n.created_at desc
    limit greatest(1, least(coalesce(p_limit, 40), 200))
  ) x;

  select count(*)::integer
  into v_unread
  from public.notification_events n
  left join public.notification_user_states st
    on st.notification_id = n.id and st.user_id = v_actor
  where (n.recipient_user_id = v_actor or n.recipient_role = 'all')
    and coalesce(n.recipient_role, '') <> 'admin'
    and public.is_client_allowed_notification_event(n.event_type)
    and coalesce(st.is_read, n.is_read, false) = false;

  return jsonb_build_object(
    'ok', true,
    'items', v_items,
    'unread_count', v_unread,
    'server_time', now()
  );
end $function$;

-- -----------------------------------------------------------------------------
-- 4) client_mark_notifications_read: somente proprias ou broadcast legitimo,
--    somente eventos permitidos e nunca linhas admin.
-- -----------------------------------------------------------------------------
create or replace function public.client_mark_notifications_read(p_notification_id uuid default null::uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_actor uuid := auth.uid();
  v_marked integer := 0;
begin
  if v_actor is null then
    return jsonb_build_object('ok', false, 'marked', 0);
  end if;

  if p_notification_id is not null then
    if not exists (
      select 1 from public.notification_events n
       where n.id = p_notification_id
         and (n.recipient_user_id = v_actor or n.recipient_role = 'all')
         and coalesce(n.recipient_role, '') <> 'admin'
         and public.is_client_allowed_notification_event(n.event_type)
    ) then
      return jsonb_build_object('ok', false, 'marked', 0);
    end if;

    insert into public.notification_user_states (notification_id, user_id, is_read, read_at)
    values (p_notification_id, v_actor, true, now())
    on conflict (notification_id, user_id) do update
      set is_read = true, read_at = now();

    return jsonb_build_object('ok', true, 'marked', 1);
  end if;

  insert into public.notification_user_states (notification_id, user_id, is_read, read_at)
  select n.id, v_actor, true, now()
  from public.notification_events n
  where (n.recipient_user_id = v_actor or n.recipient_role = 'all')
    and coalesce(n.recipient_role, '') <> 'admin'
    and public.is_client_allowed_notification_event(n.event_type)
    and not exists (
      select 1 from public.notification_user_states st
       where st.notification_id = n.id and st.user_id = v_actor and st.is_read = true
    )
  on conflict (notification_id, user_id) do update
    set is_read = true, read_at = now();

  get diagnostics v_marked = row_count;

  return jsonb_build_object('ok', true, 'marked', v_marked);
end $function$;

-- -----------------------------------------------------------------------------
-- 5) get_my_notifications (fallback do frontend): ramo cliente ja era
--    proprio/'all'; adiciona a whitelist de eventos como defesa em
--    profundidade nos 4 pontos de leitura/contagem.
-- -----------------------------------------------------------------------------
create or replace function public.get_my_notifications(p_scope text default 'full'::text, p_filter text default 'all'::text, p_category text default 'all'::text, p_search text default null::text, p_limit integer default 50, p_offset integer default 0)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_actor uuid := auth.uid();
  v_role text := public.current_profile_role();
  v_is_staff boolean := v_role in ('owner', 'admin');
  v_scope text := lower(btrim(coalesce(p_scope, 'full')));
  v_filter text := lower(btrim(coalesce(p_filter, 'all')));
  v_category text := lower(btrim(coalesce(p_category, 'all')));
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_limit integer;
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_items jsonb := '[]'::jsonb;
  v_total integer := 0;
  v_unread integer := 0;
  v_popover_unread integer := 0;
begin
  if v_scope not in ('popover', 'full') then
    v_scope := 'full';
  end if;

  if v_filter not in ('all', 'unread', 'read') then
    v_filter := 'all';
  end if;

  v_limit := case
    when v_scope = 'popover'
      then greatest(1, least(coalesce(p_limit, 15), 50))
    else greatest(1, least(coalesce(p_limit, 50), 200))
  end;

  if v_actor is null or v_role is null then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'scope', v_scope,
      'items', '[]'::jsonb,
      'total', 0,
      'unread_count', 0,
      'unread_popover_count', 0,
      'total_unread_count', 0
    );
  end if;

  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)
  into v_items
  from (
    select
      n.id, n.recipient_role, n.recipient_user_id, n.event_type,
      n.category, n.severity, n.title, n.message, n.summary_short,
      n.related_entity_type, n.related_entity_id, n.action_url,
      n.metadata, n.created_at,
      coalesce(st.is_read, false) as is_read,
      st.read_at,
      coalesce(st.cleared_from_popover, false) as cleared_from_popover,
      st.cleared_from_popover_at
    from public.notification_events n
    left join public.notification_user_states st
      on st.notification_id = n.id
     and st.user_id = v_actor
    where (
        (v_is_staff and (n.recipient_role in ('admin', 'all') or n.recipient_user_id = v_actor))
        or (not v_is_staff and (n.recipient_user_id = v_actor or n.recipient_role = 'all'))
      )
      and (v_is_staff or public.is_client_allowed_notification_event(n.event_type))
      and (
        v_scope <> 'popover'
        or coalesce(st.cleared_from_popover, false) = false
      )
      and (
        v_filter = 'all'
        or (v_filter = 'unread' and coalesce(st.is_read, false) = false)
        or (v_filter = 'read' and coalesce(st.is_read, false) = true)
      )
      and (v_category = 'all' or n.category = v_category)
      and (
        v_search is null
        or n.title ilike '%' || v_search || '%'
        or n.message ilike '%' || v_search || '%'
        or coalesce(n.summary_short, '') ilike '%' || v_search || '%'
      )
    order by n.created_at desc
    limit v_limit
    offset v_offset
  ) x;

  select count(*)
  into v_total
  from public.notification_events n
  left join public.notification_user_states st
    on st.notification_id = n.id
   and st.user_id = v_actor
  where (
      (v_is_staff and (n.recipient_role in ('admin', 'all') or n.recipient_user_id = v_actor))
      or (not v_is_staff and (n.recipient_user_id = v_actor or n.recipient_role = 'all'))
    )
    and (v_is_staff or public.is_client_allowed_notification_event(n.event_type))
    and (
      v_scope <> 'popover'
      or coalesce(st.cleared_from_popover, false) = false
    )
    and (
      v_filter = 'all'
      or (v_filter = 'unread' and coalesce(st.is_read, false) = false)
      or (v_filter = 'read' and coalesce(st.is_read, false) = true)
    )
    and (v_category = 'all' or n.category = v_category)
    and (
      v_search is null
      or n.title ilike '%' || v_search || '%'
      or n.message ilike '%' || v_search || '%'
      or coalesce(n.summary_short, '') ilike '%' || v_search || '%'
    );

  select count(*)
  into v_unread
  from public.notification_events n
  left join public.notification_user_states st
    on st.notification_id = n.id
   and st.user_id = v_actor
  where (
      (v_is_staff and (n.recipient_role in ('admin', 'all') or n.recipient_user_id = v_actor))
      or (not v_is_staff and (n.recipient_user_id = v_actor or n.recipient_role = 'all'))
    )
    and (v_is_staff or public.is_client_allowed_notification_event(n.event_type))
    and coalesce(st.is_read, false) = false;

  select count(*)
  into v_popover_unread
  from public.notification_events n
  left join public.notification_user_states st
    on st.notification_id = n.id
   and st.user_id = v_actor
  where (
      (v_is_staff and (n.recipient_role in ('admin', 'all') or n.recipient_user_id = v_actor))
      or (not v_is_staff and (n.recipient_user_id = v_actor or n.recipient_role = 'all'))
    )
    and (v_is_staff or public.is_client_allowed_notification_event(n.event_type))
    and coalesce(st.is_read, false) = false
    and coalesce(st.cleared_from_popover, false) = false;

  return jsonb_build_object(
    'ok', true,
    'role', v_role,
    'scope', v_scope,
    'filter', v_filter,
    'category', v_category,
    'search', v_search,
    'limit', v_limit,
    'offset', v_offset,
    'items', v_items,
    'total', v_total,
    'unread_count', v_unread,
    'unread_popover_count', v_popover_unread,
    'total_unread_count', v_unread
  );
end;
$function$;

-- -----------------------------------------------------------------------------
-- 6) get_fast_boot_context: contador de nao lidas do cliente passa a respeitar
--    a whitelist (defesa em profundidade; o ramo ja era proprio/'all').
--    admin_access_level NULL e admin_permissions '{}' para cliente: ja era
--    o comportamento e esta preservado.
-- -----------------------------------------------------------------------------
create or replace function public.get_fast_boot_context()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_actor uuid := auth.uid();
  v_profile jsonb := null;
  v_role text;
  v_is_staff boolean := false;
  v_exp jsonb := '{}'::jsonb;
  v_contact jsonb := '{}'::jsonb;
  v_unread integer := 0; v_pend_count integer := 0; v_tz text := 'America/Porto_Velho'; v_policies jsonb := '{}'::jsonb;
  v_full_permissions jsonb := '{"dashboard":true,"appointments":true,"pendencies":true,"clients":true,"services_showcase":true,"finance_cash":true,"loyalty_flow":true,"notifications":true,"reviews":true,"backup":true,"settings_team":true}'::jsonb;
begin
  if v_actor is not null then
    select jsonb_build_object('id', p.id, 'role', p.role, 'full_name', p.full_name, 'email', p.email, 'cpf', p.cpf, 'phone', p.phone, 'access_code_verified', p.access_code_verified, 'account_status', p.account_status, 'is_active', p.is_active, 'blocked_until', p.blocked_until, 'blocked_clause_code', p.blocked_clause_code, 'ios_preferred_channel', p.ios_preferred_channel, 'gender', p.gender, 'resolved_gender', coalesce(p.gender, public.infer_gender_from_name(p.full_name)), 'role_label', case when p.role = 'owner' then case when coalesce(p.gender, public.infer_gender_from_name(p.full_name)) = 'F' then 'Proprietaria' else 'Proprietario' end when p.role = 'admin' then case when coalesce(p.gender, public.infer_gender_from_name(p.full_name)) = 'F' then 'Administradora' else 'Administrador' end else null end, 'admin_access_level', case when p.role = 'owner' then 'owner' when p.role = 'admin' then coalesce(p.admin_access_level, 'full') else null end, 'admin_permissions', case when p.role = 'owner' then v_full_permissions when p.role = 'admin' and coalesce(p.admin_access_level, 'full') = 'full' then v_full_permissions when p.role = 'admin' then coalesce(p.admin_permissions, '{}'::jsonb) else '{}'::jsonb end), p.role into v_profile, v_role from public.profiles p where p.id = v_actor limit 1;
    v_is_staff := coalesce(v_role in ('owner', 'admin'), false);
  end if;
  v_exp := coalesce(public.get_public_client_experience_config(), '{}'::jsonb);
  v_contact := coalesce(public.get_public_studio_contact_links(), '{}'::jsonb);
  if v_actor is not null and v_role is not null then
    select count(*) into v_unread from public.notification_events n left join public.notification_user_states st on st.notification_id = n.id and st.user_id = v_actor where (case when v_is_staff then (n.recipient_role in ('admin', 'all') or n.recipient_user_id = v_actor) else (n.recipient_user_id = v_actor or n.recipient_role = 'all') end) and (v_is_staff or public.is_client_allowed_notification_event(n.event_type)) and coalesce(st.is_read, false) = false;
  end if;
  select coalesce(nullif(btrim(bs.studio_timezone), ''), 'America/Porto_Velho') into v_tz from public.business_settings bs order by bs.updated_at desc limit 1;
  v_tz := coalesce(nullif(btrim(coalesce(v_tz, '')), ''), 'America/Porto_Velho');
  begin
    v_policies := public.get_studio_schedule_policies();
  exception when others then
    v_policies := '{}'::jsonb;
  end;
  if v_is_staff then
    select count(*) into v_pend_count from public.admin_pendencies p where p.status = 'open';
  elsif v_actor is not null then
    select count(*) into v_pend_count from public.appointments a where a.client_id = v_actor and a.status = 'suspended' and a.deleted_at is null and a.history_deleted_at is null;
  end if;
  return jsonb_build_object('ok', true, 'authenticated', (v_actor is not null), 'role', v_role, 'is_staff', v_is_staff, 'profile', v_profile, 'experience_config', v_exp, 'contact_links', jsonb_build_object('studio_name', v_contact ->> 'studio_name', 'whatsapp_official_link', v_contact ->> 'whatsapp_official_link', 'instagram_official_url', v_contact ->> 'instagram_official_url', 'phone_whatsapp', v_contact ->> 'phone_whatsapp'), 'unread_notifications_count', v_unread, 'open_pendencies_count', v_pend_count, 'studio_policies', v_policies, 'timezone', v_tz, 'server_time', now(), 'server_clock', public.get_server_clock_context());
end;
$function$;

-- -----------------------------------------------------------------------------
-- 7) RLS de leitura do cliente em notification_events: adiciona a whitelist
--    de eventos como ultima barreira (inclui Realtime, que respeita RLS).
-- -----------------------------------------------------------------------------
drop policy if exists notification_events_select_client on public.notification_events;
create policy notification_events_select_client
  on public.notification_events
  for select
  to authenticated
  using (
    (not (select public.is_owner_or_admin()))
    and (
      recipient_user_id = (select auth.uid())
      or recipient_role = 'all'
    )
    and public.is_client_allowed_notification_event(event_type)
  );

-- -----------------------------------------------------------------------------
-- 8) enqueue_bot_notification: remover EXECUTE de anon/authenticated.
--    Somente service_role (worker do Robo) e funcoes SECURITY DEFINER
--    internas podem enfileirar. A definicao permanece intacta.
-- -----------------------------------------------------------------------------
revoke execute on function public.enqueue_bot_notification(text, text, uuid, text, text, text, text, text, text, text, text, jsonb, text)
  from anon, authenticated;
grant execute on function public.enqueue_bot_notification(text, text, uuid, text, text, text, text, text, text, text, text, jsonb, text)
  to service_role;

-- -----------------------------------------------------------------------------
-- 9) Push por aparelho isolado (Etapa C):
--    - bind_push_subscription_isolated: desvincula o endpoint de qualquer
--      outro usuario e vincula somente ao auth.uid(), com audience_role
--      coerente com profiles.role real.
--    - unbind_push_subscription_on_logout: remove somente a inscricao do
--      proprio usuario no endpoint informado.
-- -----------------------------------------------------------------------------
create or replace function public.bind_push_subscription_isolated(
  p_endpoint text,
  p_p256dh text,
  p_auth text,
  p_user_agent text default null::text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_actor uuid := auth.uid();
  v_endpoint text := btrim(coalesce(p_endpoint, ''));
  v_role text;
  v_audience text;
  v_fingerprint text;
  v_row public.push_subscriptions%rowtype;
begin
  if v_actor is null then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;
  if v_endpoint = '' or btrim(coalesce(p_p256dh, '')) = '' or btrim(coalesce(p_auth, '')) = '' then
    raise exception 'Dados da inscricao de push incompletos.' using errcode = '22023';
  end if;

  select p.role into v_role from public.profiles p where p.id = v_actor;
  v_audience := case when v_role in ('owner', 'admin') then 'admin' else 'client' end;

  -- O mesmo aparelho/endpoint nunca fica vinculado a duas contas.
  delete from public.push_subscriptions ps
   where btrim(ps.endpoint) = v_endpoint
     and ps.user_id <> v_actor;

  v_fingerprint := 'bind-' || substr(md5(v_endpoint || ':' || v_actor::text), 1, 40);

  insert into public.push_subscriptions (
    user_id, device_fingerprint, device_type, device_label, endpoint, p256dh, auth,
    preferences, sound_enabled, permission_state, user_agent, is_enabled,
    audience_role, verified_at, last_seen_at
  ) values (
    v_actor, v_fingerprint, 'desktop', 'Dispositivo', v_endpoint,
    btrim(p_p256dh), btrim(p_auth), '{}'::jsonb, true, 'granted',
    nullif(btrim(coalesce(p_user_agent, '')), ''), true, v_audience, now(), now()
  )
  on conflict (user_id, device_fingerprint) do update
    set endpoint = excluded.endpoint,
        p256dh = excluded.p256dh,
        auth = excluded.auth,
        user_agent = excluded.user_agent,
        is_enabled = true,
        audience_role = excluded.audience_role,
        verified_at = now(),
        last_seen_at = now(),
        updated_at = now()
  returning * into v_row;

  return jsonb_build_object(
    'ok', true, 'registered', true,
    'id', v_row.id, 'subscription_id', v_row.id,
    'user_id', v_row.user_id,
    'audience_role', v_row.audience_role,
    'endpoint', v_row.endpoint
  );
end;
$function$;

create or replace function public.unbind_push_subscription_on_logout(p_endpoint text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_actor uuid := auth.uid();
  v_removed integer := 0;
begin
  if v_actor is null then
    return jsonb_build_object('ok', false, 'removed', 0);
  end if;

  delete from public.push_subscriptions ps
   where btrim(ps.endpoint) = btrim(coalesce(p_endpoint, ''))
     and ps.user_id = v_actor;

  get diagnostics v_removed = row_count;
  return jsonb_build_object('ok', true, 'removed', v_removed);
end;
$function$;

grant execute on function public.bind_push_subscription_isolated(text, text, text, text) to authenticated;
grant execute on function public.unbind_push_subscription_on_logout(text) to authenticated;

notify pgrst, 'reload schema';
