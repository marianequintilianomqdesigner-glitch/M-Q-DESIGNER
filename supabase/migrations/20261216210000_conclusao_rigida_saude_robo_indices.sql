-- ============================================================================
-- M&Q DESIGNER — Mariane Quintiliano | Nail Designer
-- Conclusao rigida de atendimento + data real + reversao segura,
-- saude do robo (Gmail SMTP / Push PWA / fila), indices leves 4G/5G e
-- limpeza de flags legadas (mantendo pre-cadastro intacto).
--
-- Projeto: pszsegfwnmbyemmmutqg
-- Replicavel: IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS.
-- Nao apaga dados reais. Zero funcoes pagas, zero GitHub Actions.
-- Nenhum texto ou rotulo usa o simbolo de e-comercial.
--
-- Contrato (nomes fixos para Backend e Frontend):
--   1. appointments.actual_completion_date / completed_early /
--      early_completion_note / completion_payment_method / completed_at
--      trigger appointments_enforce_completion_rules (BEFORE UPDATE OF status)
--      admin_complete_appointment_strict(uuid, text, numeric, date, boolean, date, text)
--      admin_revert_accidental_completion(uuid, text)
--   2. bot_health_state + record_bot_channel_outcome(text, boolean, text)
--      admin_get_bot_health_alerts()
--   3. indices compostos de listagens (appointments, payments, cash_transactions,
--      notification_events, gmail_push_bot_queue)
--   4. business_settings.require_whatsapp_first_login = false,
--      allow_whatsapp_password_reset = false e flags SMS equivalentes
-- ============================================================================

-- ============================================================================
-- 1. TRAVA RIGIDA DE CONCLUSAO DE ATENDIMENTO
-- ============================================================================

alter table public.appointments
  add column if not exists actual_completion_date date;
alter table public.appointments
  add column if not exists completed_early boolean not null default false;
alter table public.appointments
  add column if not exists early_completion_note text;
alter table public.appointments
  add column if not exists completion_payment_method text;
alter table public.appointments
  add column if not exists completed_at timestamptz;

alter table public.appointments
  drop constraint if exists appointments_completion_payment_method_check;
alter table public.appointments
  add constraint appointments_completion_payment_method_check
  check (completion_payment_method is null
         or completion_payment_method in ('pix', 'cash', 'card', 'deferred', 'mixed'));

comment on column public.appointments.actual_completion_date is
  'Data real em que o atendimento foi concluido.';
comment on column public.appointments.completed_early is
  'true quando o atendimento foi concluido antes da data/horario originalmente agendados.';
comment on column public.appointments.early_completion_note is
  'Observacao opcional da conclusao antecipada.';
comment on column public.appointments.completion_payment_method is
  'Forma de pagamento informada na conclusao do atendimento.';
comment on column public.appointments.completed_at is
  'Momento em que o atendimento foi marcado como concluido.';

-- Pagamentos aceitam tambem as formas deferred e mixed.
alter table public.payments
  drop constraint if exists payments_method_check;
alter table public.payments
  add constraint payments_method_check
  check (method is null or method in ('pix', 'cash', 'card', 'deferred', 'mixed'));

-- Trigger BEFORE UPDATE OF status: vale para cliente cadastrado e pre-cadastrado.
create or replace function public.trg_enforce_appointment_completion_rules()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_now_local timestamp := (now() at time zone 'America/Porto_Velho');
  v_scheduled timestamp := (new.appointment_date + new.start_time);
  v_has_payment boolean := false;
begin
  if new.status = 'completed' and old.status is distinct from 'completed' then
    -- 1. Forma de pagamento obrigatoria (ou pagamento valido vinculado).
    if new.completion_payment_method is null then
      select exists (
        select 1
          from public.payments p
         where p.appointment_id = new.id
           and p.method is not null
      ) into v_has_payment;
      if not v_has_payment then
        raise exception 'PAYMENT_METHOD_REQUIRED: Não é possível concluir o atendimento sem informar a forma de pagamento.'
          using errcode = 'P0001';
      end if;
    end if;

    -- 2. Data real de conclusao e deteccao de conclusao antecipada.
    if v_now_local < v_scheduled then
      if new.completed_early is distinct from true or new.actual_completion_date is null then
        raise exception 'EARLY_COMPLETION_DATE_REQUIRED: Este atendimento está agendado para um período futuro. Informe e confirme a data real de conclusão antes de finalizar.'
          using errcode = 'P0001';
      end if;
    elsif new.actual_completion_date is null then
      new.actual_completion_date := v_now_local::date;
    end if;
  end if;

  return new;
end;
$function$;

comment on function public.trg_enforce_appointment_completion_rules() is
  'Trava de integridade: impede conclusao sem forma de pagamento e exige data real em conclusao antecipada.';

drop trigger if exists appointments_enforce_completion_rules on public.appointments;
create trigger appointments_enforce_completion_rules
  before update of status on public.appointments
  for each row execute function public.trg_enforce_appointment_completion_rules();

-- RPC oficial unica de conclusao.
create or replace function public.admin_complete_appointment_strict(
  p_appointment_id uuid,
  p_payment_method text,
  p_amount_paid numeric default null,
  p_actual_completion_date date default null,
  p_confirm_early_completion boolean default false,
  p_payment_due_date date default null,
  p_notes text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_appt public.appointments%rowtype;
  v_now_local timestamp := (now() at time zone 'America/Porto_Velho');
  v_today date := (now() at time zone 'America/Porto_Velho')::date;
  v_scheduled timestamp;
  v_early boolean := false;
  v_actual_date date;
  v_total numeric;
  v_paid numeric := 0;
  v_pending numeric := 0;
  v_payment_type text;
  v_payment_status text;
  v_paid_at timestamptz;
  v_payment_id uuid;
  v_receipt jsonb;
  v_client_name text;
  v_appt_payment_status text;
begin
  if not public.is_admin_or_owner() then
    raise exception 'FORBIDDEN: Apenas owner ou admin podem concluir atendimentos.'
      using errcode = 'P0001';
  end if;

  if p_appointment_id is null then
    raise exception 'INVALID_PARAMETERS: Informe o agendamento.'
      using errcode = 'P0001';
  end if;

  if p_payment_method is null
     or p_payment_method not in ('pix', 'cash', 'card', 'deferred', 'mixed') then
    raise exception 'PAYMENT_METHOD_REQUIRED: Não é possível concluir o atendimento sem informar a forma de pagamento válida (pix, cash, card, deferred ou mixed).'
      using errcode = 'P0001';
  end if;

  if p_payment_method = 'deferred' and p_payment_due_date is null then
    raise exception 'PAYMENT_DUE_DATE_REQUIRED: Informe a data de vencimento para pagamento adiado.'
      using errcode = 'P0001';
  end if;

  select * into v_appt
    from public.appointments a
   where a.id = p_appointment_id
   for update;
  if not found then
    raise exception 'NOT_FOUND: Agendamento não encontrado.'
      using errcode = 'P0001';
  end if;

  v_scheduled := v_appt.appointment_date + v_appt.start_time;
  v_early := v_now_local < v_scheduled;

  if v_early then
    if coalesce(p_confirm_early_completion, false) is not true
       or p_actual_completion_date is null then
      raise exception 'EARLY_COMPLETION_DATE_REQUIRED: Este atendimento está agendado para um período futuro. Informe e confirme a data real de conclusão antes de finalizar.'
        using errcode = 'P0001';
    end if;
    v_actual_date := p_actual_completion_date;
  else
    v_actual_date := coalesce(p_actual_completion_date, v_today);
  end if;

  if v_actual_date > v_today then
    raise exception 'INVALID_PARAMETERS: A data real de conclusão não pode ser futura.'
      using errcode = 'P0001';
  end if;

  v_total := greatest(0, coalesce(v_appt.price_snapshot, v_appt.price, 0));

  if p_payment_method = 'deferred' then
    v_paid := 0;
    v_pending := v_total;
    v_payment_type := 'deferred';
    v_payment_status := 'pending';
    v_paid_at := null;
    v_appt_payment_status := 'deferred';
  else
    v_paid := greatest(0, least(v_total, coalesce(p_amount_paid, v_total)));
    v_pending := greatest(0, v_total - v_paid);
    if v_paid > 0 and v_pending = 0 then
      v_payment_type := 'full';
      v_payment_status := 'paid';
      v_paid_at := case
        when v_actual_date = v_today then now()
        else (v_actual_date + time '12:00') at time zone 'America/Porto_Velho'
      end;
      v_appt_payment_status := 'paid';
    elsif v_paid > 0 then
      v_payment_type := 'partial';
      v_payment_status := 'pending';
      v_paid_at := case
        when v_actual_date = v_today then now()
        else (v_actual_date + time '12:00') at time zone 'America/Porto_Velho'
      end;
      v_appt_payment_status := 'partial';
    else
      v_payment_type := 'full';
      v_payment_status := 'pending';
      v_paid_at := null;
      v_appt_payment_status := 'unpaid';
    end if;
  end if;

  insert into public.payments (
    appointment_id, client_id, pre_client_id, method, payment_type, status,
    amount_paid, amount_pending, notes, paid_at, due_date
  ) values (
    v_appt.id,
    v_appt.client_id,
    v_appt.pre_registered_client_id,
    p_payment_method,
    v_payment_type,
    v_payment_status,
    v_paid,
    v_pending,
    nullif(btrim(coalesce(p_notes, '')), ''),
    v_paid_at,
    case
      when p_payment_method = 'deferred' then p_payment_due_date
      when v_pending > 0 then coalesce(p_payment_due_date, v_appt.payment_due_date)
      else null
    end
  ) returning id into v_payment_id;

  if v_paid > 0 then
    if v_appt.client_id is not null then
      select p.full_name into v_client_name
        from public.profiles p where p.id = v_appt.client_id;
    elsif v_appt.pre_registered_client_id is not null then
      select pc.first_name into v_client_name
        from public.pre_registered_clients pc
       where pc.id = v_appt.pre_registered_client_id;
    end if;

    insert into public.cash_transactions (
      type, category, description, amount, transaction_date, created_by,
      payment_id, appointment_id
    ) values (
      'income',
      'Atendimento',
      format('Recebimento • %s', coalesce(v_client_name, 'Cliente')),
      v_paid,
      v_actual_date,
      v_actor,
      v_payment_id,
      v_appt.id
    );
  end if;

  if v_payment_status = 'paid' and v_paid > 0 then
    v_receipt := public.issue_payment_receipt(v_payment_id);
  end if;

  perform set_config(
    'mq.audit_reason',
    case when v_early
      then 'Conclusão antecipada confirmada pela administração'
      else 'Conclusão de atendimento pelo fluxo oficial'
    end,
    true
  );

  update public.appointments
     set status = 'completed',
         completed_at = now(),
         actual_completion_date = v_actual_date,
         completed_early = v_early,
         completion_payment_method = p_payment_method,
         early_completion_note = case
           when v_early and nullif(btrim(coalesce(p_notes, '')), '') is not null
             then left(btrim(p_notes), 500)
           else early_completion_note
         end,
         payment_status = v_appt_payment_status,
         payment_due_date = case
           when p_payment_method = 'deferred' then p_payment_due_date
           when v_pending > 0 then coalesce(p_payment_due_date, payment_due_date)
           else null
         end,
         updated_at = now()
   where id = v_appt.id;

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'appointment_completed_strict',
    'appointments',
    jsonb_build_object(
      'appointment_id', v_appt.id,
      'payment_id', v_payment_id,
      'payment_method', p_payment_method,
      'payment_status', v_payment_status,
      'amount_paid', v_paid,
      'amount_pending', v_pending,
      'actual_completion_date', v_actual_date,
      'completed_early', v_early
    )
  );

  return jsonb_build_object(
    'completed', true,
    'appointment_id', v_appt.id,
    'payment_id', v_payment_id,
    'actual_completion_date', v_actual_date,
    'completed_early', v_early,
    'completion_payment_method', p_payment_method,
    'payment_status', v_payment_status,
    'payment_type', v_payment_type,
    'amount_paid', v_paid,
    'amount_pending', v_pending,
    'receipt', v_receipt
  );
end;
$function$;

comment on function public.admin_complete_appointment_strict(uuid, text, numeric, date, boolean, date, text) is
  'RPC oficial unica de conclusao de atendimento com pagamento, caixa, recibo, historico e auditoria.';

-- RPC de reversao de conclusao acidental.
create or replace function public.admin_revert_accidental_completion(
  p_appointment_id uuid,
  p_reason text default 'Conclusão acidental revertida pela administração'
) returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_appt public.appointments%rowtype;
  v_log public.audit_logs%rowtype;
  v_reason text := coalesce(nullif(btrim(coalesce(p_reason, '')), ''), 'Conclusão acidental revertida pela administração');
  v_payment_ids uuid[] := '{}'::uuid[];
  v_receipts_removed integer := 0;
  v_cash_removed integer := 0;
  v_payments_removed integer := 0;
  v_maintenance_removed integer := 0;
  v_pendencies_removed integer := 0;
begin
  if not public.is_admin_or_owner() then
    raise exception 'FORBIDDEN: Apenas owner ou admin podem reverter conclusões.'
      using errcode = 'P0001';
  end if;

  if p_appointment_id is null then
    raise exception 'INVALID_PARAMETERS: Informe o agendamento.'
      using errcode = 'P0001';
  end if;

  select * into v_appt
    from public.appointments a
   where a.id = p_appointment_id
   for update;
  if not found then
    raise exception 'NOT_FOUND: Agendamento não encontrado.'
      using errcode = 'P0001';
  end if;

  if v_appt.status <> 'completed' then
    raise exception 'INVALID_STATUS: Somente atendimentos concluídos podem ser revertidos.'
      using errcode = 'P0001';
  end if;

  -- Snapshot completo do estado atual em auditoria.
  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'appointment_completion_reverted',
    'appointments',
    jsonb_build_object(
      'appointment_id', v_appt.id,
      'reason', v_reason,
      'snapshot', to_jsonb(v_appt)
    )
  );

  -- Identifica o pagamento gerado pela conclusao (auditoria do fluxo oficial).
  select * into v_log
    from public.audit_logs al
   where al.action = 'appointment_completed_strict'
     and al.resource = 'appointments'
     and al.details ->> 'appointment_id' = v_appt.id::text
   order by al.created_at desc
   limit 1;

  if found and (v_log.details ? 'payment_id') then
    v_payment_ids := array_append(v_payment_ids, (v_log.details ->> 'payment_id')::uuid);
  end if;

  -- Fallback: pagamentos vinculados com o mesmo metodo registrado na conclusao.
  if coalesce(array_length(v_payment_ids, 1), 0) = 0
     and v_appt.completion_payment_method is not null then
    select coalesce(array_agg(p.id), '{}'::uuid[])
      into v_payment_ids
      from public.payments p
     where p.appointment_id = v_appt.id
       and p.method = v_appt.completion_payment_method;
  end if;

  perform set_config('app.allow_receipt_delete', 'on', true);

  delete from public.payment_receipts r
   where r.payment_id = any(v_payment_ids);
  get diagnostics v_receipts_removed = row_count;

  perform set_config('app.allow_receipt_delete', '', true);

  delete from public.cash_transactions ct
   where ct.payment_id = any(v_payment_ids)
      or (
        ct.appointment_id = v_appt.id
        and ct.payment_id is null
        and ct.category = 'Atendimento'
        and ct.transaction_date = coalesce(v_appt.actual_completion_date, v_appt.appointment_date)
      );
  get diagnostics v_cash_removed = row_count;

  delete from public.admin_pendencies ap
   where ap.payment_id = any(v_payment_ids);
  get diagnostics v_pendencies_removed = row_count;

  delete from public.payments p
   where p.id = any(v_payment_ids);
  get diagnostics v_payments_removed = row_count;

  delete from public.maintenance_reminders mr
   where mr.appointment_id = v_appt.id;
  get diagnostics v_maintenance_removed = row_count;

  perform set_config('mq.audit_reason', v_reason, true);

  update public.appointments
     set status = 'confirmed',
         payment_status = 'unpaid',
         payment_due_date = null,
         completed_at = null,
         actual_completion_date = null,
         completed_early = false,
         completion_payment_method = null,
         updated_at = now()
   where id = v_appt.id;

  return jsonb_build_object(
    'reverted', true,
    'appointment_id', v_appt.id,
    'new_status', 'confirmed',
    'reason', v_reason,
    'removed', jsonb_build_object(
      'payments', v_payments_removed,
      'cash_transactions', v_cash_removed,
      'payment_receipts', v_receipts_removed,
      'maintenance_reminders', v_maintenance_removed,
      'admin_pendencies', v_pendencies_removed
    )
  );
end;
$function$;

comment on function public.admin_revert_accidental_completion(uuid, text) is
  'Reverte conclusao acidental: arquiva snapshot, remove financeiro/recibo/manutencao e devolve para confirmed/unpaid.';

revoke all on function public.admin_complete_appointment_strict(uuid, text, numeric, date, boolean, date, text) from public, anon;
grant execute on function public.admin_complete_appointment_strict(uuid, text, numeric, date, boolean, date, text) to authenticated;
revoke all on function public.admin_revert_accidental_completion(uuid, text) from public, anon;
grant execute on function public.admin_revert_accidental_completion(uuid, text) to authenticated;

-- ============================================================================
-- 2. SAUDE DO ROBO (GMAIL SMTP / PUSH PWA / FILA)
-- ============================================================================

create table if not exists public.bot_health_state (
  channel text primary key
    check (channel in ('gmail_smtp', 'push_pwa', 'bot_queue')),
  consecutive_failures integer not null default 0,
  alert_threshold integer not null default 3,
  last_success_at timestamptz,
  last_failure_at timestamptz,
  last_error_message text,
  alert_active boolean not null default false,
  last_owner_alert_at timestamptz,
  updated_at timestamptz not null default now()
);

insert into public.bot_health_state (channel)
values ('gmail_smtp'), ('push_pwa'), ('bot_queue')
on conflict (channel) do nothing;

comment on table public.bot_health_state is
  'Estado de saude dos canais do robo (Gmail SMTP, Push PWA e fila). Leitura apenas owner/admin.';

alter table public.bot_health_state enable row level security;

revoke all on table public.bot_health_state from public, anon, authenticated;
grant select on table public.bot_health_state to authenticated;
grant all on table public.bot_health_state to service_role;

drop policy if exists bot_health_state_admin_select on public.bot_health_state;
create policy bot_health_state_admin_select
  on public.bot_health_state for select
  to authenticated
  using (public.is_admin_or_owner());

-- Notificacoes passam a aceitar categoria system e destinatario owner.
alter table public.notification_events
  drop constraint if exists notification_events_category_check;
alter table public.notification_events
  add constraint notification_events_category_check
  check (category in (
    'general', 'new_booking', 'cancellations', 'reschedules',
    'late_suspensions', 'renewal_requests', 'payments', 'reminders',
    'messages', 'accounts', 'verifications', 'system'
  ));

alter table public.notification_events
  drop constraint if exists notification_events_recipient_role_check;
alter table public.notification_events
  add constraint notification_events_recipient_role_check
  check (recipient_role in ('admin', 'client', 'all', 'owner'));

create or replace function public.record_bot_channel_outcome(
  p_channel text,
  p_success boolean,
  p_error_message text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_row public.bot_health_state%rowtype;
  v_now timestamptz := now();
  v_owner_id uuid;
  v_should_notify boolean := false;
  v_title text;
  v_message text;
begin
  if p_channel is null
     or p_channel not in ('gmail_smtp', 'push_pwa', 'bot_queue') then
    return jsonb_build_object(
      'should_notify_owner_push', false,
      'code', 'invalid_channel',
      'message', 'Canal inválido. Use gmail_smtp, push_pwa ou bot_queue.'
    );
  end if;

  insert into public.bot_health_state (channel)
  values (p_channel)
  on conflict (channel) do nothing;

  select * into v_row
    from public.bot_health_state b
   where b.channel = p_channel
   for update;

  if coalesce(p_success, false) then
    update public.bot_health_state
       set consecutive_failures = 0,
           alert_active = false,
           last_success_at = v_now,
           last_error_message = null,
           updated_at = v_now
     where channel = p_channel
    returning * into v_row;
  else
    update public.bot_health_state
       set consecutive_failures = consecutive_failures + 1,
           last_failure_at = v_now,
           last_error_message = left(coalesce(p_error_message, 'Erro não informado.'), 500),
           updated_at = v_now
     where channel = p_channel
    returning * into v_row;

    if v_row.consecutive_failures >= v_row.alert_threshold
       and (
         v_row.last_owner_alert_at is null
         or v_row.last_owner_alert_at < v_now - interval '2 hours'
       ) then
      update public.bot_health_state
         set alert_active = true,
             last_owner_alert_at = v_now,
             updated_at = v_now
       where channel = p_channel
      returning * into v_row;

      v_should_notify := true;

      v_title := case p_channel
        when 'gmail_smtp' then 'Alerta Crítico: Falhas consecutivas no Gmail SMTP'
        when 'push_pwa' then 'Alerta Crítico: Fila de Push PWA com falhas'
        else 'Alerta Crítico: Fila do robô com falhas'
      end;

      v_message := case p_channel
        when 'gmail_smtp' then format(
          '%s falhas consecutivas no envio de e-mails. Verifique a Senha de App do Gmail (GMAIL_SMTP_APP_PASSWORD) na Vercel.',
          v_row.consecutive_failures
        )
        when 'push_pwa' then format(
          '%s falhas consecutivas no envio de Push PWA. Verifique as chaves VAPID (VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VITE_VAPID_PUBLIC_KEY) na Vercel.',
          v_row.consecutive_failures
        )
        else format(
          '%s falhas consecutivas na fila do robô (Gmail/Push). Verifique o worker e as variáveis na Vercel.',
          v_row.consecutive_failures
        )
      end;

      select p.id into v_owner_id
        from public.profiles p
       where p.role = 'owner'
         and coalesce(p.is_active, true) = true
       order by p.created_at asc
       limit 1;

      insert into public.notification_events (
        recipient_role, recipient_user_id, event_type, category, severity,
        title, message, metadata
      ) values (
        'owner',
        v_owner_id,
        'bot_health_critical',
        'system',
        'danger',
        v_title,
        v_message,
        jsonb_build_object(
          'channel', p_channel,
          'consecutive_failures', v_row.consecutive_failures,
          'last_error', v_row.last_error_message
        )
      );
    end if;
  end if;

  return jsonb_build_object(
    'should_notify_owner_push', v_should_notify,
    'channel', p_channel,
    'success', coalesce(p_success, false),
    'consecutive_failures', v_row.consecutive_failures,
    'alert_threshold', v_row.alert_threshold,
    'alert_active', v_row.alert_active,
    'last_error', v_row.last_error_message
  );
end;
$function$;

revoke all on function public.record_bot_channel_outcome(text, boolean, text) from public, anon, authenticated;
grant execute on function public.record_bot_channel_outcome(text, boolean, text) to service_role;

comment on function public.record_bot_channel_outcome(text, boolean, text) is
  'Registra sucesso/falha de um canal do robo; apos 3 falhas seguidas alerta a proprietaria (maximo 1 alerta a cada 2h).';

create or replace function public.admin_get_bot_health_alerts()
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_channels jsonb;
  v_failed_24h integer := 0;
begin
  if not public.is_admin_or_owner() then
    raise exception 'FORBIDDEN: Apenas owner ou admin podem consultar a saúde do robô.'
      using errcode = 'P0001';
  end if;

  select coalesce(jsonb_agg(to_jsonb(b) order by b.channel), '[]'::jsonb)
    into v_channels
    from public.bot_health_state b;

  select count(*)
    into v_failed_24h
    from public.gmail_push_bot_queue q
   where q.status = 'failed'
     and q.created_at >= now() - interval '24 hours';

  return jsonb_build_object(
    'channels', v_channels,
    'failed_24h', v_failed_24h,
    'has_critical_alert', exists (
      select 1 from public.bot_health_state b where b.alert_active = true
    ),
    'generated_at', now()
  );
end;
$function$;

revoke all on function public.admin_get_bot_health_alerts() from public, anon;
grant execute on function public.admin_get_bot_health_alerts() to authenticated;

comment on function public.admin_get_bot_health_alerts() is
  'Retorna os 3 canais de bot_health_state e a contagem de itens failed nas ultimas 24h da fila do robo.';

-- ============================================================================
-- 3. INDICES COMPOSTOS LEVES PARA 4G/5G
-- ============================================================================

create index if not exists appointments_date_time_status_idx
  on public.appointments (appointment_date desc, start_time asc, status);
create index if not exists appointments_client_date_idx
  on public.appointments (client_id, appointment_date desc);
create index if not exists appointments_pre_client_date_idx
  on public.appointments (pre_registered_client_id, appointment_date desc);
create index if not exists payments_paid_at_status_idx
  on public.payments (paid_at desc, status);
create index if not exists cash_transactions_date_type_idx
  on public.cash_transactions (transaction_date desc, type);
create index if not exists notification_events_recipient_unread_idx
  on public.notification_events (recipient_user_id, is_read, created_at desc);
create index if not exists gmail_push_bot_queue_status_next_attempt_idx
  on public.gmail_push_bot_queue (status, next_attempt_at asc);

-- ============================================================================
-- 4. LIMPEZA DE FLUXOS LEGADOS (PRESERVA PRE-CADASTRO INTACTO)
-- ============================================================================

do $$
begin
  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public'
       and table_name = 'business_settings'
       and column_name = 'require_whatsapp_first_login'
  ) then
    update public.business_settings
       set require_whatsapp_first_login = false,
           updated_at = now()
     where require_whatsapp_first_login is distinct from false;
  end if;

  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public'
       and table_name = 'business_settings'
       and column_name = 'allow_whatsapp_password_reset'
  ) then
    update public.business_settings
       set allow_whatsapp_password_reset = false,
           updated_at = now()
     where allow_whatsapp_password_reset is distinct from false;
  end if;

  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public'
       and table_name = 'business_settings'
       and column_name = 'require_sms_first_login'
  ) then
    update public.business_settings
       set require_sms_first_login = false,
           updated_at = now()
     where require_sms_first_login is distinct from false;
  end if;

  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public'
       and table_name = 'business_settings'
       and column_name = 'allow_sms_password_reset'
  ) then
    update public.business_settings
       set allow_sms_password_reset = false,
           updated_at = now()
     where allow_sms_password_reset is distinct from false;
  end if;
end
$$;
