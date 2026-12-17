-- =============================================================================
-- Migration: 20261217180000_pendencias_resolucao_clientes_auditoria.sql
-- Objetivo:
--   1. Resolver definitivamente o bug de pendências que não somem após conclusão,
--      quitação, pagamento lançado no Caixa, falta, cancelamento ou reagendamento:
--      - Triggers automáticos em `appointments` e `payments` encerram pendências
--        `open` e `snoozed` (tipos legados e modernos) na mesma transação.
--      - `sync_and_list_admin_pendencies` auto-encerra tipos legados
--        (`service_closure`, `deferred_payment_due`, `partial_payment_due`) e
--        itens `snoozed`, além de eliminar duplicidades entre legado e moderno.
--   2. Auditoria e restauração definitiva de clientes em `public.profiles`:
--      - Backfill idempotente de qualquer conta órfã em `auth.users` sem linha em
--        `public.profiles` (preservando nome, e-mail, CPF e telefone sem falhar
--        em conflitos de unicidade).
--      - Normalização de `is_active`, `account_status` e `role` para clientes
--        existentes para que nenhum cliente válido desapareça de Clientes ou
--        Agendamentos.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Trigger automático em `appointments` para auto-encerrar pendências
-- -----------------------------------------------------------------------------
create or replace function public.fn_auto_resolve_pendencies_on_appointment_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_tz text := 'America/Porto_Velho';
  v_is_future boolean := false;
begin
  if new.appointment_date is not null and new.end_time is not null then
    v_is_future := ((new.appointment_date + new.end_time) at time zone v_tz) > now();
  end if;

  -- Se o agendamento foi concluído, cancelado, falta, reagendado, excluído ou movido para o futuro:
  -- encerra pendências de atendimento passado (`unresolved_past_appointment` / `service_closure`).
  if new.deleted_at is not null
     or new.status not in ('confirmed', 'pending', 'in_progress')
     or v_is_future then
    update public.admin_pendencies
       set status = 'resolved',
           resolved_at = now(),
           resolved_by = coalesce(resolved_by, v_actor),
           updated_at = now()
     where appointment_id = new.id
       and status in ('open', 'snoozed')
       and pendency_type in ('unresolved_past_appointment', 'service_closure');
  end if;

  -- Se virou cancelado, falta ou excluído: encerra todas as pendências abertas/adiadas do agendamento
  if new.deleted_at is not null
     or new.status in ('no_show', 'cancelled', 'cancelled_by_admin', 'cancelled_by_client', 'cancelled_in_time', 'cancelled_after_suspension') then
    update public.admin_pendencies
       set status = 'resolved',
           resolved_at = now(),
           resolved_by = coalesce(resolved_by, v_actor),
           updated_at = now()
     where appointment_id = new.id
       and status in ('open', 'snoozed');
  end if;

  -- Se o atendimento está pago e não possui mais pagamentos pendentes abertos, encerra pendências financeiras
  if new.payment_status = 'paid' then
    if not exists (
      select 1 from public.payments pay
       where pay.appointment_id = new.id
         and pay.status = 'pending'
         and coalesce(pay.amount_pending, 0) > 0
    ) then
      update public.admin_pendencies
         set amount_due = 0,
             status = 'resolved',
             resolved_at = now(),
             resolved_by = coalesce(resolved_by, v_actor),
             updated_at = now()
       where appointment_id = new.id
         and status in ('open', 'snoozed')
         and pendency_type in ('overdue_deferred_payment', 'deferred_payment_due', 'partial_payment_due');
    end if;
  end if;

  -- Se deixou de ser pedido de reagendamento pela cliente, encerra pendência correspondente
  if new.deleted_at is not null
     or new.status <> 'confirmed'
     or coalesce(new.attendance_status, '') <> 'reschedule_requested' then
    update public.admin_pendencies
       set status = 'resolved',
           resolved_at = now(),
           resolved_by = coalesce(resolved_by, v_actor),
           updated_at = now()
     where appointment_id = new.id
       and status in ('open', 'snoozed')
       and pendency_type = 'client_reschedule_request';
  end if;

  return new;
end;
$function$;

drop trigger if exists trg_auto_resolve_pendencies_on_appointment_change on public.appointments;
create trigger trg_auto_resolve_pendencies_on_appointment_change
  after update of status, payment_status, attendance_status, appointment_date, end_time, deleted_at
  on public.appointments
  for each row
  execute function public.fn_auto_resolve_pendencies_on_appointment_change();

-- -----------------------------------------------------------------------------
-- 2. Trigger automático em `payments` para auto-encerrar pendências e abater pendentes antigos
-- -----------------------------------------------------------------------------
create or replace function public.fn_auto_resolve_pendencies_on_payment_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_today date := (now() at time zone 'America/Porto_Velho')::date;
begin
  -- Se o pagamento foi quitado, cancelado, reembolsado ou adiado para data futura:
  if new.status <> 'pending'
     or coalesce(new.amount_pending, 0) <= 0
     or (new.due_date is not null and new.due_date > v_today) then
    update public.admin_pendencies
       set amount_due = case when new.status <> 'pending' or coalesce(new.amount_pending, 0) <= 0 then 0 else amount_due end,
           status = 'resolved',
           resolved_at = now(),
           resolved_by = coalesce(resolved_by, v_actor),
           updated_at = now()
     where payment_id = new.id
       and status in ('open', 'snoozed');
  end if;

  -- Se um pagamento pago integralmente foi inserido/atualizado para um agendamento,
  -- encerra também pagamentos pendentes antigos do mesmo agendamento e suas pendências
  if new.appointment_id is not null
     and new.status = 'paid'
     and coalesce(new.amount_paid, 0) > 0
     and coalesce(new.amount_pending, 0) <= 0 then
    update public.payments
       set status = 'paid',
           payment_type = 'full',
           amount_pending = 0,
           due_date = null
     where appointment_id = new.appointment_id
       and id <> new.id
       and status = 'pending'
       and coalesce(amount_pending, 0) > 0;

    update public.admin_pendencies
       set amount_due = 0,
           status = 'resolved',
           resolved_at = now(),
           resolved_by = coalesce(resolved_by, v_actor),
           updated_at = now()
     where appointment_id = new.appointment_id
       and status in ('open', 'snoozed')
       and pendency_type in (
         'unresolved_past_appointment',
         'service_closure',
         'overdue_deferred_payment',
         'deferred_payment_due',
         'partial_payment_due'
       );
  end if;

  return new;
end;
$function$;

drop trigger if exists trg_auto_resolve_pendencies_on_payment_change on public.payments;
create trigger trg_auto_resolve_pendencies_on_payment_change
  after insert or update of status, amount_paid, amount_pending, due_date
  on public.payments
  for each row
  execute function public.fn_auto_resolve_pendencies_on_payment_change();

-- -----------------------------------------------------------------------------
-- 3. Atualização de `sync_and_list_admin_pendencies`:
--    - Auto-encerra `open` E `snoozed`
--    - Trata TODOS os tipos legados (`service_closure`, `deferred_payment_due`,
--      `partial_payment_due`) e modernos sem duplicação
-- -----------------------------------------------------------------------------
create or replace function public.sync_and_list_admin_pendencies(p_include_snoozed boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_tz text := 'America/Porto_Velho';
  v_today date := (now() at time zone 'America/Porto_Velho')::date;
  v_bot_enabled boolean := true;
  v_total_open integer := 0;
  v_visible integer := 0;
  v_has_snoozed boolean := false;
  v_has_queued boolean := false;
  v_raw_counts jsonb := '{}'::jsonb;
  v_counts jsonb := '{}'::jsonb;
  v_items jsonb := '[]'::jsonb;
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Apenas owner ou admin podem ver pendencias.');
  end if;

  perform public.sync_overdue_appointments();

  select coalesce((select bs.bot_enabled from public.bot_automation_settings bs order by bs.updated_at desc limit 1), true)
    into v_bot_enabled;

  -- 1. Atendimento passado ainda confirmado (evitando duplicar com tipo legado `service_closure`).
  insert into public.admin_pendencies (
    pendency_type, appointment_id, client_id, pre_client_id, title, description,
    amount_due, due_date, metadata
  )
  select 'unresolved_past_appointment', a.id, a.client_id, a.pre_registered_client_id,
    'Atendimento passado sem baixa',
    coalesce(pr.full_name, pc.first_name, 'Cliente') || ' • '
      || coalesce(nullif(a.service_snapshot_name, ''), nullif(a.service_name, ''), 'Servico')
      || ' • ' || to_char(a.appointment_date, 'DD/MM/YYYY') || ' as ' || to_char(a.start_time, 'HH24:MI'),
    coalesce(a.price_snapshot, a.price, 0), a.appointment_date,
    jsonb_build_object('booking_code', a.booking_code, 'start_time', a.start_time, 'end_time', a.end_time)
  from public.appointments a
  left join public.profiles pr on pr.id = a.client_id
  left join public.pre_registered_clients pc on pc.id = a.pre_registered_client_id
  where a.deleted_at is null
    and a.status = 'confirmed'
    and ((a.appointment_date + a.end_time) at time zone v_tz) < now()
    and not exists (
      select 1 from public.admin_pendencies existing_p
       where existing_p.appointment_id = a.id
         and existing_p.status in ('open', 'snoozed')
         and existing_p.pendency_type in ('unresolved_past_appointment', 'service_closure')
    )
  on conflict do nothing;

  if v_bot_enabled then
    insert into public.gmail_push_bot_queue (
      bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
      subject, email_body_text, push_title, push_body, push_category, action_url, payload, dedupe_key
    )
    select 'pendency_alert', 'admin_only', null, null, 'Administracao',
      'Pendencia: atendimento passado sem baixa',
      coalesce(pr.full_name, pc.first_name, 'Cliente') || ' • '
        || coalesce(nullif(a.service_snapshot_name, ''), nullif(a.service_name, ''), 'Servico')
        || ' • ' || to_char(a.appointment_date, 'DD/MM/YYYY') || ' as ' || to_char(a.start_time, 'HH24:MI'),
      'Atendimento passado sem baixa',
      left(coalesce(pr.full_name, pc.first_name, 'Cliente') || ' precisa de baixa.', 300),
      'reminders', '/admin/pendencias',
      jsonb_build_object('appointment_id', a.id, 'booking_code', a.booking_code, 'pendency_type', 'unresolved_past_appointment'),
      'pendency_past:' || a.id
    from public.appointments a
    left join public.profiles pr on pr.id = a.client_id
    left join public.pre_registered_clients pc on pc.id = a.pre_registered_client_id
    where a.deleted_at is null and a.status = 'confirmed'
      and ((a.appointment_date + a.end_time) at time zone v_tz) < now()
    on conflict (dedupe_key) where dedupe_key is not null and status in ('queued', 'processing', 'sent') do nothing;
  end if;

  -- 2. Pagamento adiado/parcial vencido (evitando duplicar com tipos legados).
  insert into public.admin_pendencies (
    pendency_type, appointment_id, payment_id, client_id, pre_client_id, title, description,
    amount_due, due_date, metadata
  )
  select 'overdue_deferred_payment', pay.appointment_id, pay.id, pay.client_id, pay.pre_client_id,
    'Pagamento vencido',
    coalesce(pr.full_name, pc.first_name, 'Cliente') || ' • venceu em '
      || to_char(pay.due_date, 'DD/MM/YYYY') || ' • R$ '
      || to_char(coalesce(pay.amount_pending, 0), 'FM999999990D00'),
    coalesce(pay.amount_pending, 0), pay.due_date,
    jsonb_build_object('payment_type', pay.payment_type, 'appointment_id', pay.appointment_id)
  from public.payments pay
  left join public.profiles pr on pr.id = pay.client_id
  left join public.pre_registered_clients pc on pc.id = pay.pre_client_id
  where pay.status = 'pending'
    and coalesce(pay.amount_pending, 0) > 0
    and pay.due_date is not null
    and pay.due_date <= v_today
    and not exists (
      select 1 from public.admin_pendencies existing_p
       where existing_p.payment_id = pay.id
         and existing_p.status in ('open', 'snoozed')
         and existing_p.pendency_type in ('overdue_deferred_payment', 'deferred_payment_due', 'partial_payment_due')
    )
  on conflict do nothing;

  if v_bot_enabled then
    insert into public.gmail_push_bot_queue (
      bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
      subject, email_body_text, push_title, push_body, push_category, action_url, payload, dedupe_key
    )
    select 'pendency_alert', 'admin_only', null, null, 'Administracao',
      'Pendencia: pagamento vencido',
      coalesce(pr.full_name, pc.first_name, 'Cliente') || ' • R$ '
        || to_char(coalesce(pay.amount_pending, 0), 'FM999999990D00') || ' • venceu em '
        || to_char(pay.due_date, 'DD/MM/YYYY'),
      'Pagamento vencido',
      left(coalesce(pr.full_name, pc.first_name, 'Cliente') || ' esta com pagamento vencido.', 300),
      'payments', '/admin/pendencias',
      jsonb_build_object('payment_id', pay.id, 'appointment_id', pay.appointment_id, 'pendency_type', 'overdue_deferred_payment'),
      'pendency_pay:' || pay.id || ':' || v_today
    from public.payments pay
    left join public.profiles pr on pr.id = pay.client_id
    left join public.pre_registered_clients pc on pc.id = pay.pre_client_id
    where pay.status = 'pending'
      and coalesce(pay.amount_pending, 0) > 0
      and pay.due_date is not null
      and pay.due_date <= v_today
    on conflict (dedupe_key) where dedupe_key is not null and status in ('queued', 'processing', 'sent') do nothing;
  end if;

  -- 3. Pedido de renovacao pendente.
  insert into public.admin_pendencies (
    pendency_type, appointment_id, renewal_request_id, client_id, pre_client_id,
    title, description, due_date, metadata
  )
  select 'late_renewal_request', r.appointment_id, r.id,
    coalesce(r.client_id, a.client_id), coalesce(r.pre_client_id, a.pre_registered_client_id),
    'Renovacao solicitada',
    coalesce(pr.full_name, pc.first_name, 'Cliente') || ' • '
      || coalesce(nullif(a.service_snapshot_name, ''), nullif(a.service_name, ''), 'Servico')
      || ' • ' || coalesce(to_char(a.appointment_date, 'DD/MM/YYYY'), 'sem data'),
    a.appointment_date,
    jsonb_build_object('booking_code', a.booking_code, 'client_note', r.client_note)
  from public.appointment_renewal_requests r
  left join public.appointments a on a.id = r.appointment_id
  left join public.profiles pr on pr.id = coalesce(r.client_id, a.client_id)
  left join public.pre_registered_clients pc on pc.id = coalesce(r.pre_client_id, a.pre_registered_client_id)
  where r.status = 'pending'
  on conflict do nothing;

  -- 4. Cliente pediu reagendamento pelo lembrete de 24h.
  insert into public.admin_pendencies (
    pendency_type, appointment_id, client_id, pre_client_id, title, description,
    amount_due, due_date, metadata
  )
  select 'client_reschedule_request', a.id, a.client_id, a.pre_registered_client_id,
    'Cliente pediu reagendamento',
    coalesce(pr.full_name, pc.first_name, 'Cliente') || ' • '
      || coalesce(nullif(a.service_snapshot_name, ''), nullif(a.service_name, ''), 'Servico')
      || ' • ' || to_char(a.appointment_date, 'DD/MM/YYYY') || ' as ' || to_char(a.start_time, 'HH24:MI'),
    coalesce(a.price_snapshot, a.price, 0), a.appointment_date,
    jsonb_build_object('booking_code', a.booking_code, 'attendance_status', a.attendance_status)
  from public.appointments a
  left join public.profiles pr on pr.id = a.client_id
  left join public.pre_registered_clients pc on pc.id = a.pre_registered_client_id
  where a.deleted_at is null
    and a.status = 'confirmed'
    and a.attendance_status = 'reschedule_requested'
  on conflict do nothing;

  -- 5. Reagendamento feito pelo cliente aguardando ciencia do admin.
  insert into public.admin_pendencies (
    pendency_type, appointment_id, client_id, pre_client_id, title, description,
    amount_due, due_date, metadata
  )
  select 'rescheduled_appointment_review', a.id, a.client_id, a.pre_registered_client_id,
    'Reagendamento para revisao',
    coalesce(pr.full_name, pc.first_name, 'Cliente') || ' reagendou '
      || coalesce(nullif(a.service_snapshot_name, ''), nullif(a.service_name, ''), 'Servico')
      || ' de ' || coalesce(to_char(coalesce(a.previous_appointment_date, prev.appointment_date), 'DD/MM/YYYY'), '--')
      || ' as ' || coalesce(to_char(coalesce(a.previous_start_time, prev.start_time), 'HH24:MI'), '--')
      || ' para ' || to_char(a.appointment_date, 'DD/MM/YYYY') || ' as ' || to_char(a.start_time, 'HH24:MI'),
    coalesce(a.price_snapshot, a.price, 0), a.appointment_date,
    jsonb_build_object(
      'booking_code', a.booking_code,
      'rescheduled_from_id', a.rescheduled_from_id,
      'previous_appointment_date', coalesce(a.previous_appointment_date, prev.appointment_date),
      'previous_start_time', coalesce(a.previous_start_time, prev.start_time),
      'new_appointment_date', a.appointment_date,
      'new_start_time', a.start_time,
      'rescheduled_by_role', coalesce(a.rescheduled_by_role, 'client')
    )
  from public.appointments a
  left join public.appointments prev on prev.id = a.rescheduled_from_id
  left join public.profiles pr on pr.id = a.client_id
  left join public.pre_registered_clients pc on pc.id = a.pre_registered_client_id
  where a.deleted_at is null
    and a.rescheduled_from_id is not null
    and coalesce(a.rescheduled_by_role, 'client') = 'client'
    and a.status not in ('cancelled_by_admin', 'cancelled_in_time', 'cancelled_after_suspension', 'rescheduled', 'missed_deadline')
    and not exists (
      select 1 from public.admin_pendencies p
       where p.appointment_id = a.id
         and p.pendency_type = 'rescheduled_appointment_review'
         and p.status in ('open', 'snoozed', 'resolved', 'dismissed')
    )
  on conflict do nothing;

  -- Fecha automaticamente TODAS as pendencias resolvidas (open e snoozed, legadas e modernas).
  update public.admin_pendencies p
     set status = 'resolved', resolved_at = now(), resolved_by = v_actor, updated_at = now()
   where p.status in ('open', 'snoozed')
     and p.pendency_type in ('unresolved_past_appointment', 'service_closure')
     and not exists (
       select 1 from public.appointments a
        where a.id = p.appointment_id
          and a.deleted_at is null
          and a.status in ('confirmed', 'pending', 'in_progress')
          and ((a.appointment_date + a.end_time) at time zone v_tz) < now()
     );

  update public.admin_pendencies p
     set amount_due = 0, status = 'resolved', resolved_at = now(), resolved_by = v_actor, updated_at = now()
   where p.status in ('open', 'snoozed')
     and p.pendency_type in ('overdue_deferred_payment', 'deferred_payment_due', 'partial_payment_due')
     and not exists (
       select 1 from public.payments pay
        where pay.id = p.payment_id
          and pay.status = 'pending'
          and coalesce(pay.amount_pending, 0) > 0
          and pay.due_date is not null
          and pay.due_date <= v_today
     );

  update public.admin_pendencies p
     set status = 'resolved', resolved_at = now(), resolved_by = v_actor, updated_at = now()
   where p.status in ('open', 'snoozed')
     and p.pendency_type = 'late_renewal_request'
     and not exists (
       select 1 from public.appointment_renewal_requests r
        where r.id = p.renewal_request_id and r.status = 'pending'
     );

  update public.admin_pendencies p
     set status = 'resolved', resolved_at = now(), resolved_by = v_actor, updated_at = now()
   where p.status in ('open', 'snoozed')
     and p.pendency_type = 'client_reschedule_request'
     and not exists (
       select 1 from public.appointments a
        where a.id = p.appointment_id and a.deleted_at is null and a.status = 'confirmed'
          and a.attendance_status = 'reschedule_requested'
     );

  update public.admin_pendencies p
     set status = 'resolved', resolved_at = now(), resolved_by = v_actor, updated_at = now()
   where p.status in ('open', 'snoozed')
     and p.pendency_type = 'rescheduled_appointment_review'
     and not exists (
       select 1 from public.appointments a
        where a.id = p.appointment_id and a.deleted_at is null
          and a.status not in ('cancelled_by_admin', 'cancelled_in_time', 'cancelled_after_suspension')
     );

  -- Remove duplicidades entre tipos legados e modernos (mantém o moderno ativo)
  update public.admin_pendencies legacy_p
     set status = 'resolved', resolved_at = now(), resolved_by = v_actor, updated_at = now()
   where legacy_p.status in ('open', 'snoozed')
     and legacy_p.pendency_type = 'service_closure'
     and exists (
       select 1 from public.admin_pendencies mod_p
        where mod_p.appointment_id = legacy_p.appointment_id
          and mod_p.pendency_type = 'unresolved_past_appointment'
          and mod_p.status in ('open', 'snoozed')
     );

  update public.admin_pendencies legacy_p
     set status = 'resolved', resolved_at = now(), resolved_by = v_actor, updated_at = now()
   where legacy_p.status in ('open', 'snoozed')
     and legacy_p.pendency_type in ('deferred_payment_due', 'partial_payment_due')
     and exists (
       select 1 from public.admin_pendencies mod_p
        where mod_p.payment_id = legacy_p.payment_id
          and mod_p.pendency_type = 'overdue_deferred_payment'
          and mod_p.status in ('open', 'snoozed')
     );

  select count(*) into v_total_open
    from public.admin_pendencies
   where status in ('open', 'snoozed');

  select count(*) into v_visible
    from public.admin_pendencies p
   where p.status in ('open', 'snoozed')
     and (coalesce(p_include_snoozed, false) or p.snoozed_until is null or p.snoozed_until <= now());

  select exists(
    select 1 from public.admin_pendencies p
     where p.status in ('open', 'snoozed')
       and p.snoozed_until > now()
  ) into v_has_snoozed;

  select coalesce(jsonb_object_agg(x.pendency_type, x.cnt), '{}'::jsonb) into v_raw_counts
    from (
      select pendency_type, count(*)::int as cnt
        from public.admin_pendencies
       where status in ('open', 'snoozed')
       group by pendency_type
    ) x;

  v_counts := jsonb_build_object(
    'unresolved_past_appointment',
      coalesce((v_raw_counts ->> 'unresolved_past_appointment')::int, 0)
      + coalesce((v_raw_counts ->> 'service_closure')::int, 0),
    'overdue_deferred_payment',
      coalesce((v_raw_counts ->> 'overdue_deferred_payment')::int, 0)
      + coalesce((v_raw_counts ->> 'deferred_payment_due')::int, 0)
      + coalesce((v_raw_counts ->> 'partial_payment_due')::int, 0),
    'late_renewal_request', coalesce((v_raw_counts ->> 'late_renewal_request')::int, 0),
    'client_reschedule_request', coalesce((v_raw_counts ->> 'client_reschedule_request')::int, 0),
    'rescheduled_appointment_review', coalesce((v_raw_counts ->> 'rescheduled_appointment_review')::int, 0)
  );

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', x.id, 'pendency_type', x.pendency_type, 'title', x.title, 'description', x.description,
      'status', x.status, 'appointment_id', x.appointment_id, 'payment_id', x.payment_id,
      'renewal_request_id', x.renewal_request_id, 'metadata', x.metadata,
      'amount_due', x.amount_due, 'due_date', x.due_date, 'payment_due_date', x.payment_due_date,
      'snoozed_until', x.snoozed_until, 'snooze_count', x.snooze_count, 'created_at', x.created_at,
      'client_id', x.client_id, 'pre_client_id', x.pre_client_id, 'client_name', x.client_name,
      'client_type', x.client_type, 'client_phone', x.client_phone, 'channel', x.channel,
      'contact_channel', x.channel, 'service_name', x.service_name, 'service_price', x.service_price,
      'price', x.service_price, 'booking_code', x.booking_code, 'appointment_date', x.appointment_date,
      'start_time', x.start_time, 'previous_appointment_date', x.previous_appointment_date,
      'previous_start_time', x.previous_start_time, 'new_appointment_date', x.appointment_date,
      'new_start_time', x.start_time, 'attendance_status', x.attendance_status
    ) order by x.created_at desc, x.id), '[]'::jsonb)
    into v_items
    from (
      select p.*,
        coalesce(pr.full_name, pc.first_name, 'Cliente') as client_name,
        case when p.client_id is not null then 'registered' else 'pre_registered' end as client_type,
        coalesce(pr.phone, pc.phone) as client_phone,
        case
          when p.client_id is not null then 'registered'
          when pc.contact_channel in ('whatsapp', 'instagram') then pc.contact_channel
          else 'whatsapp'
        end as channel,
        coalesce(nullif(a.service_snapshot_name, ''), nullif(a.service_name, ''), nullif(s.name, ''), 'Servico') as service_name,
        coalesce(a.price_snapshot, a.price, pay.amount_pending, p.amount_due, 0) as service_price,
        a.booking_code, a.appointment_date, a.start_time, a.attendance_status,
        coalesce(a.previous_appointment_date, prev.appointment_date) as previous_appointment_date,
        coalesce(a.previous_start_time, prev.start_time) as previous_start_time,
        coalesce(pay.due_date, a.payment_due_date) as payment_due_date
      from public.admin_pendencies p
      left join public.profiles pr on pr.id = p.client_id
      left join public.pre_registered_clients pc on pc.id = p.pre_client_id
      left join public.appointments a on a.id = p.appointment_id
      left join public.appointments prev on prev.id = a.rescheduled_from_id
      left join public.services s on s.id = a.service_id
      left join public.payments pay on pay.id = p.payment_id
      where p.status in ('open', 'snoozed')
        and (coalesce(p_include_snoozed, false) or p.snoozed_until is null or p.snoozed_until <= now())
    ) x;

  select exists(select 1 from public.gmail_push_bot_queue q where q.status = 'queued')
    into v_has_queued;

  return jsonb_build_object(
    'ok', true, 'timezone', v_tz, 'generated_at', now(),
    'total_open', v_total_open, 'visible_now_count', v_visible,
    'has_snoozed', v_has_snoozed, 'should_open_modal', (v_visible > 0),
    'has_queued_bot_events', v_has_queued, 'counts_by_type', v_counts, 'items', v_items
  );
end;
$function$;

-- -----------------------------------------------------------------------------
-- 4. Limpeza imediata de pendências órfãs/já resolvidas existentes no banco
-- -----------------------------------------------------------------------------
update public.admin_pendencies p
   set status = 'resolved', resolved_at = now(), updated_at = now()
 where p.status in ('open', 'snoozed')
   and p.pendency_type in ('unresolved_past_appointment', 'service_closure')
   and not exists (
     select 1 from public.appointments a
      where a.id = p.appointment_id
        and a.deleted_at is null
        and a.status in ('confirmed', 'pending', 'in_progress')
        and ((a.appointment_date + a.end_time) at time zone 'America/Porto_Velho') < now()
   );

update public.admin_pendencies p
   set amount_due = 0, status = 'resolved', resolved_at = now(), updated_at = now()
 where p.status in ('open', 'snoozed')
   and p.pendency_type in ('overdue_deferred_payment', 'deferred_payment_due', 'partial_payment_due')
   and not exists (
     select 1 from public.payments pay
      where pay.id = p.payment_id
        and pay.status = 'pending'
        and coalesce(pay.amount_pending, 0) > 0
        and pay.due_date is not null
        and pay.due_date <= (now() at time zone 'America/Porto_Velho')::date
   );

-- -----------------------------------------------------------------------------
-- 5. Auditoria e Backfill Idempotente de Clientes (`auth.users` -> `public.profiles`)
-- -----------------------------------------------------------------------------
-- Normaliza contas de clientes existentes com campos nulos/vazios que os ocultavam das listagens
update public.profiles
   set is_active = true
 where is_active is null
   and coalesce(lower(btrim(role::text)), 'client') not in ('owner', 'admin');

do $$
begin
  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'profiles' and column_name = 'account_status'
  ) then
    execute $sql$
      update public.profiles
         set account_status = 'active'
       where (account_status is null or btrim(account_status::text) = '')
         and coalesce(lower(btrim(role::text)), 'client') not in ('owner', 'admin')
    $sql$;
  end if;
end $$;

-- Recupera qualquer cliente criado em `auth.users` cuja linha em `public.profiles` faltou
do $$
declare
  v_user record;
  v_name text;
  v_cpf text;
  v_phone text;
  v_email text;
begin
  for v_user in
    select u.id, u.email, u.phone, u.raw_user_meta_data, u.raw_app_meta_data, u.created_at
      from auth.users u
      left join public.profiles p on p.id = u.id
     where p.id is null
       and u.deleted_at is null
       and (u.banned_until is null or u.banned_until <= now())
       and coalesce(lower(btrim(u.raw_app_meta_data ->> 'role')), '') not in ('owner', 'admin')
       and coalesce(lower(btrim(u.raw_user_meta_data ->> 'role')), '') not in ('owner', 'admin')
  loop
    v_email := lower(btrim(coalesce(v_user.email, '')));
    v_name := coalesce(
      nullif(btrim(v_user.raw_user_meta_data ->> 'full_name'), ''),
      nullif(btrim(v_user.raw_user_meta_data ->> 'name'), ''),
      nullif(split_part(v_email, '@', 1), ''),
      'Cliente'
    );
    v_cpf := coalesce(
      nullif(btrim(v_user.raw_user_meta_data ->> 'cpf'), ''),
      'PENDENTE-' || left(v_user.id::text, 8)
    );
    v_phone := coalesce(
      nullif(btrim(v_user.raw_user_meta_data ->> 'phone'), ''),
      nullif(btrim(v_user.phone), ''),
      'PENDENTE-' || left(v_user.id::text, 8)
    );

    begin
      insert into public.profiles (id, role, full_name, cpf, phone, email, is_active, created_at)
      values (v_user.id, 'client', v_name, v_cpf, v_phone, v_email, true, coalesce(v_user.created_at, now()))
      on conflict (id) do nothing;
    exception when unique_violation then
      insert into public.profiles (id, role, full_name, cpf, phone, email, is_active, created_at)
      values (
        v_user.id,
        'client',
        v_name,
        'PENDENTE-' || left(v_user.id::text, 8),
        'PENDENTE-' || left(v_user.id::text, 8),
        v_email,
        true,
        coalesce(v_user.created_at, now())
      )
      on conflict (id) do nothing;
    end;
  end loop;
end $$;

commit;
