-- ============================================================================
-- NOTIFICACOES INTELIGENTES: auto-resolucao e auto-visualizacao (Admin e Cliente)
-- Tabela real: public.notification_events (admin e cliente via recipient_role)
-- + overlay por usuario: public.notification_user_states.
-- Quando o motivo da notificacao e resolvido, ela sai do contador de nao lidas
-- automaticamente (is_read = true, resolution_status = 'resolved').
-- 100% idempotente. Triggers blindados: NUNCA travam operacoes de negocio.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. COLUNAS DE RASTREAMENTO E CODIGO (ambos os perfis, tabela real unica)
-- ----------------------------------------------------------------------------

alter table public.notification_events
  add column if not exists notification_code text,
  add column if not exists resolution_status text not null default 'open',
  add column if not exists resolved_at timestamptz,
  add column if not exists auto_read_reason text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'notification_events_resolution_status_check'
       and conrelid = 'public.notification_events'::regclass
  ) then
    alter table public.notification_events
      add constraint notification_events_resolution_status_check
      check (resolution_status in ('open', 'resolved'));
  end if;
end $$;

create index if not exists idx_notification_events_entity_open
  on public.notification_events (related_entity_type, related_entity_id)
  where is_read = false;

create index if not exists idx_notification_events_code_open
  on public.notification_events (notification_code)
  where is_read = false and notification_code is not null;

-- ----------------------------------------------------------------------------
-- 2. MOTOR CENTRAL DE AUTO-RESOLUCAO
-- ----------------------------------------------------------------------------

create or replace function public.auto_resolve_related_notifications(
  p_entity_type text default null,
  p_entity_id uuid default null,
  p_notification_code text default null,
  p_reason text default 'Situacao resolvida automaticamente'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ids uuid[];
  v_admin integer := 0;
  v_client integer := 0;
  v_reason text := coalesce(nullif(btrim(p_reason), ''), 'Situacao resolvida automaticamente');
begin
  if p_entity_id is null and (p_notification_code is null or btrim(p_notification_code) = '') then
    return jsonb_build_object('resolved_admin_count', 0, 'resolved_client_count', 0);
  end if;

  select array_agg(n.id),
         count(*) filter (where n.recipient_role in ('admin', 'all', 'owner'))::integer,
         count(*) filter (where n.recipient_role = 'client')::integer
    into v_ids, v_admin, v_client
  from public.notification_events n
  where (n.is_read = false or n.resolution_status <> 'resolved')
    and (
      (p_entity_id is not null and (
          n.related_entity_id = p_entity_id
          or (n.metadata->>'appointment_id') = p_entity_id::text
          or (n.metadata->>'pendency_id') = p_entity_id::text
          or (n.metadata->>'payment_id') = p_entity_id::text
          or (n.metadata->>'renewal_request_id') = p_entity_id::text
          or (n.metadata->>'entity_id') = p_entity_id::text
          or (n.metadata->>'pre_client_id') = p_entity_id::text
          or (n.metadata->>'pre_registered_client_id') = p_entity_id::text
      ))
      or (p_notification_code is not null and btrim(p_notification_code) <> '' and (
          n.notification_code = btrim(p_notification_code)
          or (n.metadata->>'code') = btrim(p_notification_code)
          or (n.metadata->>'notification_code') = btrim(p_notification_code)
      ))
    )
    and (
      p_entity_type is null or btrim(p_entity_type) = ''
      or n.related_entity_type is null
      or n.related_entity_type = btrim(p_entity_type)
      or (btrim(p_entity_type) = 'appointment' and n.related_entity_type in ('appointment', 'delay', 'pendency'))
      or (btrim(p_entity_type) = 'pendency' and n.related_entity_type = 'delay')
      or (btrim(p_entity_type) = 'review' and n.related_entity_type in ('review', 'appointment'))
    );

  if v_ids is null then
    return jsonb_build_object('resolved_admin_count', 0, 'resolved_client_count', 0);
  end if;

  update public.notification_events n
     set is_read = true,
         read_at = coalesce(n.read_at, now()),
         resolution_status = 'resolved',
         resolved_at = coalesce(n.resolved_at, now()),
         auto_read_reason = v_reason
   where n.id = any (v_ids)
     and (n.is_read = false or n.resolution_status <> 'resolved');

  -- Auto-visualizacao por usuario: zera o contador nos dois perfis.
  insert into public.notification_user_states (notification_id, user_id, is_read, read_at)
  select distinct n.id, x.uid, true, now()
  from public.notification_events n
  join unnest(v_ids) v on v = n.id
  cross join lateral (
    select n.recipient_user_id as uid
    union
    select p.id from public.profiles p
     where p.role in ('owner', 'admin')
       and n.recipient_role in ('admin', 'all', 'owner')
    union
    select (n.metadata->>'client_id')::uuid
     where n.metadata ? 'client_id'
       and (n.metadata->>'client_id') ~* '^[0-9a-f-]{36}$'
    union
    select a.client_id from public.appointments a
     where n.related_entity_type in ('appointment', 'delay')
       and a.id = n.related_entity_id
    union
    select ap.client_id from public.admin_pendencies ap
     where n.related_entity_type = 'pendency'
       and ap.id = n.related_entity_id
  ) x(uid)
  where x.uid is not null
  on conflict (notification_id, user_id) do update
    set is_read = true,
        read_at = coalesce(public.notification_user_states.read_at, now());

  return jsonb_build_object(
    'resolved_admin_count', coalesce(v_admin, 0),
    'resolved_client_count', coalesce(v_client, 0)
  );
end $$;

revoke all on function public.auto_resolve_related_notifications(text, uuid, text, text) from public, anon;
grant execute on function public.auto_resolve_related_notifications(text, uuid, text, text) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 3. RECONCILIACAO AUTOMATICA (retroativa e em tempo real)
-- ----------------------------------------------------------------------------

create or replace function public.sync_resolved_notifications_for_user(p_scope text default 'auto')
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_scope text := lower(btrim(coalesce(p_scope, 'auto')));
  v_total integer := 0;
  v_partial jsonb;
  v_rows integer := 0;
  r record;
begin
  if v_scope not in ('admin', 'client', 'auto') then
    v_scope := 'auto';
  end if;

  -- a) Pendencias que ja nao estao abertas (resolvidas ou dispensadas).
  for r in
    select distinct ap.id
    from public.admin_pendencies ap
    where ap.status <> 'open'
      and exists (
        select 1 from public.notification_events n
         where (n.is_read = false or n.resolution_status <> 'resolved')
           and (n.related_entity_id = ap.id or (n.metadata->>'pendency_id') = ap.id::text)
      )
  loop
    v_partial := public.auto_resolve_related_notifications('pendency', r.id, null, 'Pendencia resolvida');
    v_total := v_total + coalesce((v_partial->>'resolved_admin_count')::integer, 0)
                     + coalesce((v_partial->>'resolved_client_count')::integer, 0);
  end loop;

  -- b) Agendamentos concluidos, cancelados ou reagendados.
  for r in
    select distinct a.id
    from public.appointments a
    where a.status in ('completed', 'cancelled_in_time', 'cancelled_by_admin',
                       'cancelled_after_suspension', 'rescheduled', 'no_show')
      and exists (
        select 1 from public.notification_events n
         where (n.is_read = false or n.resolution_status <> 'resolved')
           and (n.related_entity_id = a.id or (n.metadata->>'appointment_id') = a.id::text)
      )
  loop
    v_partial := public.auto_resolve_related_notifications('appointment', r.id, null, 'Agendamento finalizado ou atualizado');
    v_total := v_total + coalesce((v_partial->>'resolved_admin_count')::integer, 0)
                     + coalesce((v_partial->>'resolved_client_count')::integer, 0);
  end loop;

  -- b2) Notificacoes de agendamento que deixaram de existir (excluido).
  for r in
    select distinct coalesce(n.related_entity_id, (n.metadata->>'appointment_id')::uuid) as id
    from public.notification_events n
    where (n.is_read = false or n.resolution_status <> 'resolved')
      and (n.related_entity_type in ('appointment', 'delay')
           or n.metadata ? 'appointment_id')
      and coalesce(n.related_entity_id, (n.metadata->>'appointment_id')::uuid) is not null
      and not exists (
        select 1 from public.appointments a
         where a.id = coalesce(n.related_entity_id, (n.metadata->>'appointment_id')::uuid)
      )
  loop
    v_partial := public.auto_resolve_related_notifications('appointment', r.id, null, 'Agendamento finalizado ou atualizado');
    v_total := v_total + coalesce((v_partial->>'resolved_admin_count')::integer, 0)
                     + coalesce((v_partial->>'resolved_client_count')::integer, 0);
  end loop;

  -- c) Pagamentos ja confirmados.
  for r in
    select distinct p.id
    from public.payments p
    where p.status = 'paid'
      and exists (
        select 1 from public.notification_events n
         where (n.is_read = false or n.resolution_status <> 'resolved')
           and (n.related_entity_id = p.id or (n.metadata->>'payment_id') = p.id::text)
      )
  loop
    v_partial := public.auto_resolve_related_notifications('payment', r.id, null, 'Pagamento confirmado');
    v_total := v_total + coalesce((v_partial->>'resolved_admin_count')::integer, 0)
                     + coalesce((v_partial->>'resolved_client_count')::integer, 0);
  end loop;

  -- c2) Solicitacoes de renovacao ja respondidas.
  for r in
    select distinct rr.id
    from public.appointment_renewal_requests rr
    where rr.status <> 'pending'
      and exists (
        select 1 from public.notification_events n
         where (n.is_read = false or n.resolution_status <> 'resolved')
           and (n.related_entity_id = rr.id or (n.metadata->>'renewal_request_id') = rr.id::text)
      )
  loop
    v_partial := public.auto_resolve_related_notifications('renewal_request', r.id, null, 'Solicitacao respondida');
    v_total := v_total + coalesce((v_partial->>'resolved_admin_count')::integer, 0)
                     + coalesce((v_partial->>'resolved_client_count')::integer, 0);
  end loop;

  -- d) Avaliacoes ja enviadas (notificacao de avaliacao pendente).
  for r in
    select distinct rv.appointment_id as id
    from public.reviews rv
    where exists (
        select 1 from public.notification_events n
         where (n.is_read = false or n.resolution_status <> 'resolved')
           and (n.related_entity_id = rv.appointment_id or (n.metadata->>'appointment_id') = rv.appointment_id::text)
           and (n.related_entity_type = 'review'
                or n.event_type ilike '%review%'
                or n.event_type ilike '%avali%'
                or n.notification_code like 'AVAL-%'
                or coalesce(n.title, '') ilike '%avalia%')
      )
  loop
    v_partial := public.auto_resolve_related_notifications('review', r.id, null, 'Avaliacao enviada');
    v_total := v_total + coalesce((v_partial->>'resolved_admin_count')::integer, 0)
                     + coalesce((v_partial->>'resolved_client_count')::integer, 0);
  end loop;

  -- e) Pre-cadastros convertidos/excluidos (exceto o informativo de cadastro
  --    concluido, que permanece nao lido ate o admin ver).
  for r in
    select distinct pr.id
    from public.pre_registered_clients pr
    where pr.converted_profile_id is not null
      and exists (
        select 1 from public.notification_events n
         where (n.is_read = false or n.resolution_status <> 'resolved')
           and n.event_type not like 'client_signup%'
           and n.event_type <> 'pre_registration_converted_and_deleted'
           and (n.related_entity_id = pr.id
                or (n.metadata->>'pre_client_id') = pr.id::text
                or (n.metadata->>'pre_registered_client_id') = pr.id::text)
      )
  loop
    v_partial := public.auto_resolve_related_notifications('pre_registered_client', r.id, null, 'Pre-cadastro convertido ou excluido');
    v_total := v_total + coalesce((v_partial->>'resolved_admin_count')::integer, 0)
                     + coalesce((v_partial->>'resolved_client_count')::integer, 0);
  end loop;

  update public.notification_events n
     set is_read = true,
         read_at = coalesce(n.read_at, now()),
         resolution_status = 'resolved',
         resolved_at = coalesce(n.resolved_at, now()),
         auto_read_reason = 'Pre-cadastro convertido ou excluido'
   where (n.is_read = false or n.resolution_status <> 'resolved')
     and (n.related_entity_type = 'pre_registered_client' or n.metadata ? 'pre_registered_client_id')
     and n.event_type not like 'client_signup%'
     and n.event_type <> 'pre_registration_converted_and_deleted'
     and coalesce(n.related_entity_id, (n.metadata->>'pre_registered_client_id')::uuid) is not null
     and not exists (
       select 1 from public.pre_registered_clients pr
        where pr.id = coalesce(n.related_entity_id, (n.metadata->>'pre_registered_client_id')::uuid)
     );
  get diagnostics v_rows = row_count;
  v_total := v_total + v_rows;

  return jsonb_build_object(
    'ok', true,
    'scope', v_scope,
    'resolved_total', v_total,
    'checked_at', now()
  );
end $$;

revoke all on function public.sync_resolved_notifications_for_user(text) from public, anon;
grant execute on function public.sync_resolved_notifications_for_user(text) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 4. TRIGGERS LEVES E BLINDADAS (EXCEPTION WHEN OTHERS -> NULL; nunca travam)
-- ----------------------------------------------------------------------------

create or replace function public.trg_auto_resolve_pendency_notifications()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  begin
    if tg_op = 'DELETE' then
      perform public.auto_resolve_related_notifications('pendency', old.id, null, 'Pendencia resolvida');
      if old.appointment_id is not null then
        perform public.auto_resolve_related_notifications('appointment', old.appointment_id, null, 'Pendencia resolvida');
      end if;
    elsif tg_op = 'UPDATE' and old.status = 'open' and new.status <> 'open' then
      perform public.auto_resolve_related_notifications('pendency', new.id, null, 'Pendencia resolvida');
      if new.appointment_id is not null then
        perform public.auto_resolve_related_notifications('appointment', new.appointment_id, null, 'Pendencia resolvida');
      end if;
    end if;
  exception when others then
    null;
  end;
  return coalesce(new, old);
end $$;

drop trigger if exists trg_auto_resolve_pendency_notifications on public.admin_pendencies;
create trigger trg_auto_resolve_pendency_notifications
  after update or delete on public.admin_pendencies
  for each row execute function public.trg_auto_resolve_pendency_notifications();

create or replace function public.trg_auto_resolve_appointment_notifications()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  begin
    v_id := coalesce(new.id, old.id);
    if tg_op = 'DELETE' then
      perform public.auto_resolve_related_notifications('appointment', old.id, null, 'Agendamento finalizado ou atualizado');
    elsif tg_op = 'UPDATE' then
      if old.status is distinct from new.status
         and new.status in ('completed', 'cancelled_in_time', 'cancelled_by_admin',
                            'cancelled_after_suspension', 'rescheduled', 'no_show') then
        perform public.auto_resolve_related_notifications('appointment', v_id, null, 'Agendamento finalizado ou atualizado');
      end if;
      if old.start_time is distinct from new.start_time then
        perform public.auto_resolve_related_notifications('delay', v_id, null, 'Atraso regularizado');
      end if;
      if old.payment_status is distinct from new.payment_status
         and new.payment_status in ('paid', 'refunded', 'not_applicable') then
        perform public.auto_resolve_related_notifications('payment', v_id, null, 'Pagamento confirmado');
      end if;
    end if;
  exception when others then
    null;
  end;
  return coalesce(new, old);
end $$;

drop trigger if exists trg_auto_resolve_appointment_notifications on public.appointments;
create trigger trg_auto_resolve_appointment_notifications
  after update or delete on public.appointments
  for each row execute function public.trg_auto_resolve_appointment_notifications();

create or replace function public.trg_auto_resolve_payment_notifications()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  begin
    if tg_op = 'UPDATE' and old.status <> 'paid' and new.status = 'paid' then
      perform public.auto_resolve_related_notifications('payment', new.id, null, 'Pagamento confirmado');
      if new.appointment_id is not null then
        perform public.auto_resolve_related_notifications('payment', new.appointment_id, null, 'Pagamento confirmado');
      end if;
    end if;
  exception when others then
    null;
  end;
  return coalesce(new, old);
end $$;

drop trigger if exists trg_auto_resolve_payment_notifications on public.payments;
create trigger trg_auto_resolve_payment_notifications
  after update on public.payments
  for each row execute function public.trg_auto_resolve_payment_notifications();

create or replace function public.trg_auto_resolve_review_notifications()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  begin
    if new.appointment_id is not null then
      perform public.auto_resolve_related_notifications('review', new.appointment_id, null, 'Avaliacao enviada');
    end if;
  exception when others then
    null;
  end;
  return new;
end $$;

drop trigger if exists trg_auto_resolve_review_notifications on public.reviews;
create trigger trg_auto_resolve_review_notifications
  after insert on public.reviews
  for each row execute function public.trg_auto_resolve_review_notifications();

-- ----------------------------------------------------------------------------
-- 5. RPCS DE LEITURA (reconciliacao antes de listar) E MARCACAO DE LEITURA
-- ----------------------------------------------------------------------------

create or replace function public.admin_list_notifications_fast(p_limit integer default 40)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare v_result jsonb;
begin
  if not public.is_admin_or_owner() and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;

  perform public.sync_resolved_notifications_for_user('admin');

  select jsonb_build_object(
    'items', coalesce((select jsonb_agg(to_jsonb(q) order by q.created_at desc) from (
      select n.* from public.notification_events n
      where n.recipient_role in ('admin', 'all') or n.recipient_user_id = auth.uid()
      order by n.created_at desc limit greatest(1, least(coalesce(p_limit, 40), 200))
    ) q), '[]'::jsonb),
    'unread_count', (select count(*)::integer from public.notification_events n
      where not n.is_read and (n.recipient_role in ('admin', 'all') or n.recipient_user_id = auth.uid()))
  ) into v_result;
  return v_result;
end;
$function$;

revoke all on function public.admin_list_notifications_fast(integer) from public, anon;
grant execute on function public.admin_list_notifications_fast(integer) to authenticated, service_role;

create or replace function public.client_list_notifications_fast(p_limit integer default 40)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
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
    where n.recipient_user_id = v_actor or n.recipient_role in ('all', 'client')
    order by n.created_at desc
    limit greatest(1, least(coalesce(p_limit, 40), 200))
  ) x;

  select count(*)::integer
  into v_unread
  from public.notification_events n
  left join public.notification_user_states st
    on st.notification_id = n.id and st.user_id = v_actor
  where (n.recipient_user_id = v_actor or n.recipient_role in ('all', 'client'))
    and coalesce(st.is_read, n.is_read, false) = false;

  return jsonb_build_object(
    'ok', true,
    'items', v_items,
    'unread_count', v_unread,
    'server_time', now()
  );
end $$;

revoke all on function public.client_list_notifications_fast(integer) from public, anon;
grant execute on function public.client_list_notifications_fast(integer) to authenticated, service_role;

create or replace function public.client_mark_notifications_read(p_notification_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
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
         and (n.recipient_user_id = v_actor or n.recipient_role in ('all', 'client'))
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
  where (n.recipient_user_id = v_actor or n.recipient_role in ('all', 'client'))
    and not exists (
      select 1 from public.notification_user_states st
       where st.notification_id = n.id and st.user_id = v_actor and st.is_read = true
    )
  on conflict (notification_id, user_id) do update
    set is_read = true, read_at = now();

  get diagnostics v_marked = row_count;

  return jsonb_build_object('ok', true, 'marked', v_marked);
end $$;

revoke all on function public.client_mark_notifications_read(uuid) from public, anon;
grant execute on function public.client_mark_notifications_read(uuid) to authenticated, service_role;
