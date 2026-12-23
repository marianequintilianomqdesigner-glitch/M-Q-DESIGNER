-- =============================================================================
-- Missao: visitas reais no portal + anos dinamicos do fechamento + Central
-- de Datas Comemorativas (Natal/Ano Novo + biblioteca brasileira + video
-- proprio do admin) com "Nao ver novamente" por cliente.
-- 100% idempotente. Nao remove nem altera dados historicos/financeiros.
-- =============================================================================

-- ============================ PARTE A: VISITAS ============================

alter table public.profiles
  add column if not exists last_portal_visit_at timestamptz,
  add column if not exists portal_visits_count integer not null default 0,
  add column if not exists last_visit_device text;

create index if not exists idx_profiles_client_last_visit
  on public.profiles (role, last_portal_visit_at desc nulls last)
  where role = 'client';

-- Backfill idempotente a partir de auth.users.last_sign_in_at.
update public.profiles p
   set last_portal_visit_at = coalesce(p.last_portal_visit_at, u.last_sign_in_at),
       portal_visits_count = case
         when coalesce(p.portal_visits_count, 0) = 0
          and coalesce(p.last_portal_visit_at, u.last_sign_in_at) is not null then 1
         else coalesce(p.portal_visits_count, 0)
       end
  from auth.users u
 where u.id = p.id
   and p.role = 'client'
   and u.last_sign_in_at is not null
   and (p.last_portal_visit_at is null or p.portal_visits_count = 0);

-- RPC oficial de registro de visita (throttle de 30 min no contador).
create or replace function public.client_record_portal_visit(p_device_hint text default null::text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_row public.profiles%rowtype;
begin
  if v_uid is null then
    return jsonb_build_object('recorded', false);
  end if;

  update public.profiles p
     set last_portal_visit_at = now(),
         last_visit_device = coalesce(nullif(btrim(p_device_hint), ''), p.last_visit_device),
         portal_visits_count = case
           when p.last_portal_visit_at is null
             or p.last_portal_visit_at < now() - interval '30 minutes'
           then coalesce(p.portal_visits_count, 0) + 1
           else coalesce(p.portal_visits_count, 0)
         end
   where p.id = v_uid
     and p.role = 'client'
  returning * into v_row;

  if not found then
    return jsonb_build_object('recorded', false);
  end if;

  return jsonb_build_object(
    'recorded', true,
    'last_portal_visit_at', v_row.last_portal_visit_at,
    'portal_visits_count', v_row.portal_visits_count
  );
end;
$function$;

-- Boot context: registro leve de visita para clientes (inclusive sessao
-- persistente do PWA). Throttle: grava o timestamp no maximo a cada 5 min e
-- incrementa o contador somente apos 30 min. Funcao vira VOLATILE porque
-- agora escreve (1 UPDATE por PK, somente para role client).
create or replace function public.get_fast_boot_context()
returns jsonb
language plpgsql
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
    if v_role = 'client' then
      update public.profiles p
         set last_portal_visit_at = now(),
             portal_visits_count = case
               when p.last_portal_visit_at is null
                 or p.last_portal_visit_at < now() - interval '30 minutes'
               then coalesce(p.portal_visits_count, 0) + 1
               else coalesce(p.portal_visits_count, 0)
             end
       where p.id = v_actor
         and p.role = 'client'
         and (p.last_portal_visit_at is null
              or p.last_portal_visit_at < now() - interval '5 minutes');
    end if;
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

-- Lista administrativa rapida de clientes com status real de visitas.
create or replace function public.admin_list_clients_with_visits_fast()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_items jsonb := '[]'::jsonb;
  v_total integer := 0;
begin
  if not (public.is_admin_or_owner() or public.admin_has_permission('clients')) then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(to_jsonb(x) order by x.last_portal_visit_at desc nulls last, x.created_at desc), '[]'::jsonb),
         count(*)
    into v_items, v_total
    from (
      select p.*,
        case when p.last_portal_visit_at is null then null::integer
             else floor(extract(epoch from now() - p.last_portal_visit_at) / 86400)::integer
        end as days_since_last_visit,
        case when p.last_portal_visit_at is null then 'never_accessed'
             when floor(extract(epoch from now() - p.last_portal_visit_at) / 86400) <= 15 then 'active'
             when floor(extract(epoch from now() - p.last_portal_visit_at) / 86400) <= 30 then 'attention'
             else 'inactive'
        end as inactivity_status
        from public.profiles p
       where p.role = 'client'
    ) x;

  return jsonb_build_object(
    'ok', true,
    'items', v_items,
    'total', v_total,
    'server_time', now()
  );
end;
$function$;

-- Listagem existente de clientes selecionaveis: inclui os campos de visita.
create or replace function public.admin_list_selectable_clients(p_search text default null::text)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_digits text := nullif(regexp_replace(coalesce(p_search, ''), '\D', '', 'g'), '');
  v_items jsonb := '[]'::jsonb;
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object(
      'ok', false,
      'code', 'forbidden',
      'message', 'Apenas owner ou admin podem listar clientes.',
      'items', '[]'::jsonb,
      'total', 0
    );
  end if;

  select coalesce(jsonb_agg(to_jsonb(x) order by x.full_name), '[]'::jsonb)
  into v_items
  from (
    select
      p.id,
      p.full_name,
      p.email,
      p.phone,
      p.cpf,
      p.role,
      p.account_status,
      p.created_at,
      p.last_portal_visit_at,
      p.portal_visits_count,
      p.last_visit_device,
      case when p.last_portal_visit_at is null then null::integer
           else floor(extract(epoch from now() - p.last_portal_visit_at) / 86400)::integer
      end as days_since_last_visit,
      case when p.last_portal_visit_at is null then 'never_accessed'
           when floor(extract(epoch from now() - p.last_portal_visit_at) / 86400) <= 15 then 'active'
           when floor(extract(epoch from now() - p.last_portal_visit_at) / 86400) <= 30 then 'attention'
           else 'inactive'
      end as inactivity_status
    from public.profiles p
    where p.role = 'client'
      and coalesce(p.is_active, true) = true
      and coalesce(p.account_status, 'active') = 'active'
      and (
        v_search is null
        or p.full_name ilike '%' || v_search || '%'
        or coalesce(p.email, '') ilike '%' || v_search || '%'
        or coalesce(p.cpf, '') ilike '%' || v_search || '%'
        or coalesce(p.phone, '') ilike '%' || v_search || '%'
        or (
          v_digits is not null
          and length(v_digits) >= 3
          and (
            regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') like '%' || v_digits || '%'
            or regexp_replace(coalesce(p.cpf, ''), '\D', '', 'g') like '%' || v_digits || '%'
          )
        )
      )
  ) x;

  return jsonb_build_object(
    'ok', true,
    'items', v_items,
    'total', jsonb_array_length(v_items)
  );
end;
$function$;

-- ====================== PARTE B: ANOS DO FECHAMENTO ======================

create or replace function public.admin_get_available_closing_years()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_tz text := coalesce(
    (select nullif(btrim(bs.studio_timezone), '')
       from public.business_settings bs
      order by bs.updated_at desc
      limit 1),
    'America/Porto_Velho');
  v_now_local timestamp;
  v_current_year integer;
  v_current_month integer;
  v_min_record integer;
  v_max_record integer;
  v_min_year integer;
  v_max_year integer;
  v_smart_next_year integer;
  v_years jsonb;
begin
  if not (public.is_admin_or_owner() or public.admin_has_permission('finance_cash')) then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;

  v_now_local := now() at time zone v_tz;
  v_current_year := extract(year from v_now_local)::integer;
  v_current_month := extract(month from v_now_local)::integer;

  select min(y), max(y)
    into v_min_record, v_max_record
    from (
      select min(extract(year from c.transaction_date))::integer as y
        from public.cash_transactions c where c.transaction_date is not null
      union all
      select max(extract(year from c.transaction_date))::integer
        from public.cash_transactions c where c.transaction_date is not null
      union all
      select min(extract(year from (c.created_at at time zone v_tz)))::integer
        from public.cash_transactions c where c.created_at is not null
      union all
      select max(extract(year from (c.created_at at time zone v_tz)))::integer
        from public.cash_transactions c where c.created_at is not null
      union all
      select min(extract(year from (p.paid_at at time zone v_tz)))::integer
        from public.payments p where p.paid_at is not null
      union all
      select max(extract(year from (p.paid_at at time zone v_tz)))::integer
        from public.payments p where p.paid_at is not null
      union all
      select min(extract(year from p.due_date))::integer
        from public.payments p where p.due_date is not null
      union all
      select max(extract(year from p.due_date))::integer
        from public.payments p where p.due_date is not null
      union all
      select min(extract(year from a.appointment_date))::integer
        from public.appointments a where a.appointment_date is not null
      union all
      select max(extract(year from a.appointment_date))::integer
        from public.appointments a where a.appointment_date is not null
      union all
      select min(extract(year from a.scheduled_date))::integer
        from public.appointments a where a.scheduled_date is not null
      union all
      select max(extract(year from a.scheduled_date))::integer
        from public.appointments a where a.scheduled_date is not null
      union all
      select min(extract(year from (a.created_at at time zone v_tz)))::integer
        from public.appointments a where a.created_at is not null
      union all
      select max(extract(year from (a.created_at at time zone v_tz)))::integer
        from public.appointments a where a.created_at is not null
    ) s;

  v_min_year := least(v_current_year, coalesce(v_min_record, v_current_year));
  v_smart_next_year := case
    when v_current_month >= 9 then v_current_year + 1
    else v_current_year
  end;
  v_max_year := greatest(v_smart_next_year, coalesce(v_max_record, v_current_year));
  if v_max_year < v_min_year then
    v_max_year := v_min_year;
  end if;

  select coalesce(jsonb_agg(y order by y desc), '[]'::jsonb)
    into v_years
    from generate_series(v_min_year, v_max_year) y;

  return jsonb_build_object(
    'years', v_years,
    'current_year', v_current_year,
    'min_year', v_min_year,
    'max_year', v_max_year,
    'server_time', now()
  );
end;
$function$;
-- Nota: admin_get_monthly_closing ja aceita ano 2000..2100 (validacao
-- existente preservada; nenhum teto 2027 no SQL).

-- ================= PARTE C: DATAS COMEMORATIVAS (tabelas) =================

create table if not exists public.commemorative_campaigns (
  id uuid primary key default gen_random_uuid(),
  slug text unique,
  title text not null,
  message text not null,
  holiday_key text not null default 'personalizado',
  video_preset_id text not null default 'natal_ano_novo_gala',
  custom_video_url text,
  custom_video_storage_path text,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  is_active boolean not null default true,
  priority integer not null default 10,
  repeat_yearly boolean not null default false,
  created_by uuid references public.profiles(id) on delete set null,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint chk_commemorative_dates check (ends_at >= starts_at)
);

create index if not exists idx_commemorative_campaigns_active_window
  on public.commemorative_campaigns (is_active, priority desc, starts_at, ends_at)
  where is_active = true;

create table if not exists public.commemorative_campaign_dismissals (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.commemorative_campaigns(id) on delete cascade,
  client_id uuid not null references public.profiles(id) on delete cascade,
  dismissed_permanently boolean not null default true,
  dismissed_at timestamptz not null default now(),
  unique (campaign_id, client_id)
);

create index if not exists idx_commemorative_dismissals_client
  on public.commemorative_campaign_dismissals (client_id, campaign_id);

alter table public.commemorative_campaigns enable row level security;
alter table public.commemorative_campaign_dismissals enable row level security;

drop policy if exists commemorative_campaigns_staff_all on public.commemorative_campaigns;
create policy commemorative_campaigns_staff_all
  on public.commemorative_campaigns
  for all
  to authenticated
  using (public.is_admin_or_owner())
  with check (public.is_admin_or_owner());

drop policy if exists commemorative_dismissals_select_own on public.commemorative_campaign_dismissals;
create policy commemorative_dismissals_select_own
  on public.commemorative_campaign_dismissals
  for select
  to authenticated
  using (client_id = (select auth.uid()));

drop policy if exists commemorative_dismissals_insert_own on public.commemorative_campaign_dismissals;
create policy commemorative_dismissals_insert_own
  on public.commemorative_campaign_dismissals
  for insert
  to authenticated
  with check (client_id = (select auth.uid()));

drop policy if exists commemorative_dismissals_select_staff on public.commemorative_campaign_dismissals;
create policy commemorative_dismissals_select_staff
  on public.commemorative_campaign_dismissals
  for select
  to authenticated
  using (public.is_admin_or_owner());

drop policy if exists commemorative_dismissals_delete_staff on public.commemorative_campaign_dismissals;
create policy commemorative_dismissals_delete_staff
  on public.commemorative_campaign_dismissals
  for delete
  to authenticated
  using (public.is_admin_or_owner());

-- ==================== PARTE C: bucket commemorative-videos ====================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('commemorative-videos', 'commemorative-videos', true, 15728640,
        array['video/mp4', 'video/webm'])
on conflict (id) do update
  set name = excluded.name,
      public = true,
      file_size_limit = 15728640,
      allowed_mime_types = array['video/mp4', 'video/webm'];

drop policy if exists commemorative_videos_select_public on storage.objects;
create policy commemorative_videos_select_public
  on storage.objects
  for select
  to public
  using (bucket_id = 'commemorative-videos');

drop policy if exists commemorative_videos_insert_admin on storage.objects;
create policy commemorative_videos_insert_admin
  on storage.objects
  for insert
  to authenticated
  with check (bucket_id = 'commemorative-videos' and public.is_admin_or_owner());

drop policy if exists commemorative_videos_update_admin on storage.objects;
create policy commemorative_videos_update_admin
  on storage.objects
  for update
  to authenticated
  using (bucket_id = 'commemorative-videos' and public.is_admin_or_owner())
  with check (bucket_id = 'commemorative-videos' and public.is_admin_or_owner());

drop policy if exists commemorative_videos_delete_admin on storage.objects;
create policy commemorative_videos_delete_admin
  on storage.objects
  for delete
  to authenticated
  using (bucket_id = 'commemorative-videos' and public.is_admin_or_owner());

-- ==================== PARTE C: seed idempotente das campanhas ====================

insert into public.commemorative_campaigns
  (slug, title, message, holiday_key, video_preset_id, starts_at, ends_at, is_active, priority)
values
  ('natal-e-ano-novo-2026-2027',
   'Feliz Natal e Feliz Ano Novo',
   'Que a magia do Natal ilumine seu lar com paz, amor e uniao, e que o Ano Novo traga saude, prosperidade e muita beleza em cada detalhe. Obrigada por fazer parte da nossa historia durante este ano. Com carinho, Mariane Quintiliano - Nail Designer.',
   'natal_ano_novo', 'natal_ano_novo_gala',
   '2026-12-23 00:00:00-04'::timestamptz, '2027-01-02 23:59:59-04'::timestamptz,
   true, 100),
  ('natal-25-dezembro-2026',
   'Feliz Natal',
   'Desejamos um Natal repleto de luz, carinho, uniao e momentos inesqueciveis ao lado de quem voce ama. Feliz Natal!',
   'natal', 'natal_ouro_neve',
   '2026-12-25 00:00:00-04'::timestamptz, '2026-12-25 23:59:59-04'::timestamptz,
   false, 80),
  ('ano-novo-01-janeiro-2027',
   'Feliz Ano Novo',
   'Que o Novo Ano comece com brilho, autoestima elevada, conquistas e muitos motivos para celebrar. Feliz Ano Novo!',
   'ano_novo', 'ano_novo_fogos_dourados',
   '2027-01-01 00:00:00-04'::timestamptz, '2027-01-01 23:59:59-04'::timestamptz,
   false, 80)
on conflict (slug) do nothing;

-- ==================== PARTE C: as 5 RPCs oficiais ====================
-- Remove overloads antigos com as assinaturas oficiais antes de recriar.

drop function if exists public.admin_list_commemorative_campaigns();
drop function if exists public.admin_upsert_commemorative_campaign(uuid, text, text, text, text, text, text, timestamptz, timestamptz, boolean, integer, boolean, boolean);
drop function if exists public.admin_delete_commemorative_campaign(uuid);
drop function if exists public.client_get_active_commemorative_campaign();
drop function if exists public.client_dismiss_commemorative_campaign(uuid);

create or replace function public.admin_list_commemorative_campaigns()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_items jsonb := '[]'::jsonb;
begin
  if not (public.is_admin_or_owner() or public.admin_has_permission('settings_team')) then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(to_jsonb(x) order by x.is_currently_running desc, x.priority desc, x.starts_at desc), '[]'::jsonb)
    into v_items
    from (
      select c.*,
        dc.dismissed_count,
        (c.is_active and now() between c.starts_at and c.ends_at) as is_currently_running
        from public.commemorative_campaigns c
        left join lateral (
          select count(*)::bigint as dismissed_count
            from public.commemorative_campaign_dismissals d
           where d.campaign_id = c.id
        ) dc on true
    ) x;

  return jsonb_build_object('items', v_items, 'server_time', now());
end;
$function$;

create or replace function public.admin_upsert_commemorative_campaign(
  p_id uuid default null,
  p_title text default null,
  p_message text default null,
  p_holiday_key text default 'personalizado',
  p_video_preset_id text default 'natal_ano_novo_gala',
  p_custom_video_url text default null,
  p_custom_video_storage_path text default null,
  p_starts_at timestamptz default null,
  p_ends_at timestamptz default null,
  p_is_active boolean default true,
  p_priority integer default 10,
  p_repeat_yearly boolean default false,
  p_reset_dismissals boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_actor uuid := auth.uid();
  v_existing public.commemorative_campaigns%rowtype;
  v_has_existing boolean := false;
  v_title text;
  v_message text;
  v_holiday text;
  v_preset text;
  v_starts timestamptz;
  v_ends timestamptz;
  v_row public.commemorative_campaigns%rowtype;
begin
  if not (public.is_admin_or_owner() or public.admin_has_permission('settings_team')) then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;

  if p_id is not null then
    select * into v_existing
      from public.commemorative_campaigns c
     where c.id = p_id;
    if not found then
      raise exception 'Campanha nao encontrada.' using errcode = '22023';
    end if;
    v_has_existing := true;
  end if;

  v_title := coalesce(nullif(btrim(coalesce(p_title, '')), ''), nullif(v_existing.title, ''));
  v_message := coalesce(nullif(btrim(coalesce(p_message, '')), ''), nullif(v_existing.message, ''));
  v_holiday := coalesce(nullif(btrim(coalesce(p_holiday_key, '')), ''), nullif(v_existing.holiday_key, ''), 'personalizado');
  v_preset := coalesce(nullif(btrim(coalesce(p_video_preset_id, '')), ''), nullif(v_existing.video_preset_id, ''), 'natal_ano_novo_gala');
  v_starts := coalesce(p_starts_at, v_existing.starts_at);
  v_ends := coalesce(p_ends_at, v_existing.ends_at);

  if v_title is null or v_message is null then
    raise exception 'Informe titulo e mensagem da campanha.' using errcode = '22023';
  end if;
  if v_starts is null or v_ends is null then
    raise exception 'Informe o periodo da campanha (inicio e termino).' using errcode = '22023';
  end if;
  if v_ends < v_starts then
    raise exception 'O termino nao pode ser anterior ao inicio.' using errcode = '22023';
  end if;

  if not v_has_existing then
    insert into public.commemorative_campaigns (
      slug, title, message, holiday_key, video_preset_id,
      custom_video_url, custom_video_storage_path,
      starts_at, ends_at, is_active, priority, repeat_yearly,
      created_by, updated_by
    ) values (
      null, v_title, v_message, v_holiday, v_preset,
      nullif(btrim(coalesce(p_custom_video_url, '')), ''),
      nullif(btrim(coalesce(p_custom_video_storage_path, '')), ''),
      v_starts, v_ends,
      coalesce(p_is_active, true),
      coalesce(p_priority, 10),
      coalesce(p_repeat_yearly, false),
      v_actor, v_actor
    )
    returning * into v_row;
  else
    update public.commemorative_campaigns c
       set title = v_title,
           message = v_message,
           holiday_key = v_holiday,
           video_preset_id = v_preset,
           custom_video_url = case
             when p_custom_video_url is null then c.custom_video_url
             else nullif(btrim(p_custom_video_url), '')
           end,
           custom_video_storage_path = case
             when p_custom_video_storage_path is null then c.custom_video_storage_path
             else nullif(btrim(p_custom_video_storage_path), '')
           end,
           starts_at = v_starts,
           ends_at = v_ends,
           is_active = coalesce(p_is_active, c.is_active),
           priority = coalesce(p_priority, c.priority),
           repeat_yearly = coalesce(p_repeat_yearly, c.repeat_yearly),
           updated_by = v_actor,
           updated_at = now()
     where c.id = p_id
     returning * into v_row;
  end if;

  if coalesce(p_reset_dismissals, false) and p_id is not null then
    delete from public.commemorative_campaign_dismissals d
     where d.campaign_id = p_id;
  end if;

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'commemorative_campaign.upsert',
    'commemorative_campaigns',
    jsonb_build_object(
      'campaign_id', v_row.id,
      'slug', v_row.slug,
      'is_active', v_row.is_active,
      'priority', v_row.priority,
      'reset_dismissals', coalesce(p_reset_dismissals, false)
    )
  );

  return jsonb_build_object('success', true, 'campaign', to_jsonb(v_row));
end;
$function$;

create or replace function public.admin_delete_commemorative_campaign(p_campaign_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_actor uuid := auth.uid();
  v_deleted_id uuid;
begin
  if not (public.is_admin_or_owner() or public.admin_has_permission('settings_team')) then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;

  if p_campaign_id is null then
    raise exception 'Campanha obrigatoria.' using errcode = '22023';
  end if;

  delete from public.commemorative_campaigns c
   where c.id = p_campaign_id
  returning c.id into v_deleted_id;

  if v_deleted_id is null then
    return jsonb_build_object('deleted', false, 'campaign_id', p_campaign_id);
  end if;

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'commemorative_campaign.delete',
    'commemorative_campaigns',
    jsonb_build_object('campaign_id', p_campaign_id)
  );

  return jsonb_build_object('deleted', true, 'campaign_id', p_campaign_id);
end;
$function$;

create or replace function public.client_get_active_commemorative_campaign()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_role text;
  v_campaign jsonb;
begin
  if v_uid is null then
    return jsonb_build_object('has_campaign', false, 'campaign', null);
  end if;

  select p.role into v_role
    from public.profiles p
   where p.id = v_uid;

  if coalesce(v_role, '') <> 'client' then
    return jsonb_build_object('has_campaign', false, 'campaign', null);
  end if;

  select jsonb_build_object(
    'id', c.id,
    'title', c.title,
    'message', c.message,
    'holiday_key', c.holiday_key,
    'video_preset_id', c.video_preset_id,
    'custom_video_url', c.custom_video_url,
    'starts_at', c.starts_at,
    'ends_at', c.ends_at
  )
    into v_campaign
    from public.commemorative_campaigns c
   where c.is_active = true
     and now() between c.starts_at and c.ends_at
     and not exists (
       select 1
         from public.commemorative_campaign_dismissals d
        where d.campaign_id = c.id
          and d.client_id = v_uid
          and d.dismissed_permanently = true
     )
   order by c.priority desc, c.starts_at asc
   limit 1;

  if v_campaign is null then
    return jsonb_build_object('has_campaign', false, 'campaign', null);
  end if;

  return jsonb_build_object('has_campaign', true, 'campaign', v_campaign);
end;
$function$;

create or replace function public.client_dismiss_commemorative_campaign(p_campaign_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;

  if p_campaign_id is null then
    raise exception 'Campanha obrigatoria.' using errcode = '22023';
  end if;

  insert into public.commemorative_campaign_dismissals
    (campaign_id, client_id, dismissed_permanently, dismissed_at)
  values
    (p_campaign_id, v_uid, true, now())
  on conflict (campaign_id, client_id) do update
    set dismissed_permanently = true,
        dismissed_at = now();

  return jsonb_build_object('dismissed', true, 'campaign_id', p_campaign_id);
end;
$function$;

-- ================= PARTE C: backup inclui as campanhas =================

create or replace function public.system_backup_module_map()
returns jsonb
language sql
stable
security definer
set search_path to 'public'
as $function$
  select jsonb_build_object(
    'settings_showcase', jsonb_build_array(
      'business_settings', 'client_experience_config', 'help_center_topics',
      'availability_periods', 'blocked_times', 'bot_automation_settings',
      'legal_documents', 'terms_versions', 'privacy_policy_clauses',
      'commemorative_campaigns', 'commemorative_campaign_dismissals'
    ),
    'services_loyalty', jsonb_build_array(
      'service_categories', 'services', 'service_media',
      'loyalty_programs', 'loyalty_transactions'
    ),
    'clients_prereg', jsonb_build_array(
      'profiles', 'pre_registered_clients', 'pre_registration_tokens',
      'client_notes', 'client_technical_sheets', 'identity_restrictions',
      'waitlist_entries'
    ),
    'appointments_pendencies', jsonb_build_array(
      'appointments', 'appointment_status_history',
      'appointment_renewal_requests', 'admin_pendencies',
      'maintenance_reminders', 'reviews'
    ),
    'finance_cash', jsonb_build_array(
      'payments', 'payment_receipts', 'cash_transactions',
      'business_goals', 'inventory_items', 'inventory_movements'
    ),
    'archives_notifications', jsonb_build_array(
      'system_archives', 'audit_logs', 'notification_events',
      'direct_conversations', 'direct_messages', 'consent_records'
    )
  );
$function$;

create or replace function public.system_backup_table_order()
returns text[]
language sql
immutable
security definer
set search_path to 'public'
as $function$
  select array[
    'privacy_policy_clauses', 'legal_documents', 'terms_versions',
    'business_settings', 'client_experience_config', 'help_center_topics',
    'availability_periods', 'blocked_times', 'bot_automation_settings',
    'service_categories', 'profiles', 'commemorative_campaigns',
    'commemorative_campaign_dismissals', 'services', 'service_media',
    'loyalty_programs', 'pre_registered_clients', 'client_notes',
    'client_technical_sheets', 'identity_restrictions', 'waitlist_entries',
    'appointments', 'pre_registration_tokens', 'appointment_status_history',
    'appointment_renewal_requests', 'payments', 'payment_receipts',
    'cash_transactions', 'admin_pendencies', 'maintenance_reminders',
    'reviews', 'loyalty_transactions', 'business_goals', 'inventory_items',
    'inventory_movements', 'system_archives', 'audit_logs',
    'notification_events', 'direct_conversations', 'direct_messages',
    'consent_records'
  ];
$function$;

-- ================= PARTE D: permissoes e reload do schema =================

revoke all on function public.client_record_portal_visit(text) from public, anon;
grant execute on function public.client_record_portal_visit(text) to authenticated, service_role;

revoke all on function public.admin_list_clients_with_visits_fast() from public, anon;
grant execute on function public.admin_list_clients_with_visits_fast() to authenticated, service_role;

revoke all on function public.admin_get_available_closing_years() from public, anon;
grant execute on function public.admin_get_available_closing_years() to authenticated, service_role;

revoke all on function public.admin_list_commemorative_campaigns() from public, anon;
grant execute on function public.admin_list_commemorative_campaigns() to authenticated, service_role;

revoke all on function public.admin_upsert_commemorative_campaign(uuid, text, text, text, text, text, text, timestamptz, timestamptz, boolean, integer, boolean, boolean) from public, anon;
grant execute on function public.admin_upsert_commemorative_campaign(uuid, text, text, text, text, text, text, timestamptz, timestamptz, boolean, integer, boolean, boolean) to authenticated, service_role;

revoke all on function public.admin_delete_commemorative_campaign(uuid) from public, anon;
grant execute on function public.admin_delete_commemorative_campaign(uuid) to authenticated, service_role;

revoke all on function public.client_get_active_commemorative_campaign() from public, anon;
grant execute on function public.client_get_active_commemorative_campaign() to authenticated, service_role;

revoke all on function public.client_dismiss_commemorative_campaign(uuid) from public, anon;
grant execute on function public.client_dismiss_commemorative_campaign(uuid) to authenticated, service_role;

notify pgrst, 'reload schema';
