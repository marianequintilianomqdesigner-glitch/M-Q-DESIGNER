-- ============================================================================
-- M&Q DESIGNER — Arquivos do sistema, exclusão LGPD e notificações completas
--
-- Contrato desta migração (nomes fixos para Backend e Frontend):
--   • public.system_archives
--   • appointments.deleted_at / deleted_by / archived_at
--   • trg_auto_archive_appointment()
--   • archive_and_erase_client_account(p_client_id, p_reason)
--   • admin_soft_delete_appointment(p_appointment_id, p_reason)
--   • list_system_archives(p_category, p_search, p_date_from, p_date_to, p_limit, p_offset)
--   • notification_events (contrato completo)
--   • notification_user_states
--   • get_my_notifications(p_scope, p_filter, p_category, p_search, p_limit, p_offset)
--   • clear_quick_notifications_panel()
--   • mark_notification_read(p_notification_id, p_mark_all)
--   • get_notification_detail(p_notification_id)
--
-- Nada é pago: sem extensão extra, sem cron, sem Edge Function.
-- Idempotente: IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS.
-- Depende de:
--   20261207000000_infra_base_governanca.sql      (audit_logs, business_settings)
--   20261207010000_etapa1_profiles_auth_rls.sql   (profiles, current_profile_role)
--   20261207020000_etapa2_catalogo_servicos_storage.sql (services)
--   20261207030000_etapa3_agendamentos.sql        (appointments)
--   20261208000000_etapa4_motor_agendamentos.sql  (history, notification_events)
--   20261208020000_etapa5_crm_financeiro.sql      (payments, client_notes)
--   20261209020000_agenda_status_reagendamento_cancelamento.sql (10 status)
--   20261209030000_recibos_pagamento.sql          (payment_receipts)
--   20261209040000_push_subscriptions.sql         (push_subscriptions)
-- ============================================================================

-- ============================================================================
-- 1. TABELA UNIFICADA DE ARQUIVOS
-- ============================================================================
create table if not exists public.system_archives (
  id uuid primary key default gen_random_uuid(),
  archive_category text not null check (
    archive_category in (
      'appointment_completed',
      'appointment_cancelled',
      'appointment_deleted',
      'client_account_deleted',
      'payment_record',
      'system_record'
    )
  ),
  source_table text not null,
  source_record_id uuid,
  owner_user_id uuid references public.profiles (id) on delete set null,
  client_display_label text not null,
  is_anonymized boolean not null default false,
  title text not null,
  subtitle text,
  original_status text,
  archive_reason text,
  amount_snapshot numeric(10, 2),
  reference_date timestamptz,
  payload jsonb not null default '{}'::jsonb,
  archived_by uuid references public.profiles (id) on delete set null,
  archived_at timestamptz not null default now(),
  constraint system_archives_unique_record
    unique (source_table, source_record_id, archive_category)
);

create index if not exists system_archives_category_idx
  on public.system_archives (archive_category, archived_at desc);

create index if not exists system_archives_owner_idx
  on public.system_archives (owner_user_id, archived_at desc);

create index if not exists system_archives_reference_idx
  on public.system_archives (reference_date desc);

create index if not exists system_archives_payload_gin_idx
  on public.system_archives using gin (payload jsonb_path_ops);

create index if not exists system_archives_source_idx
  on public.system_archives (source_table, source_record_id);

comment on table public.system_archives is
  'Arquivo único de tudo que foi concluído, cancelado, excluído ou arquivado. Sem FK bloqueante em source_record_id para preservar o histórico após exclusão física.';

comment on column public.system_archives.is_anonymized is
  'true quando o dossiê foi anonimizado (conta do cliente excluída, LGPD).';

-- ============================================================================
-- 2. COLUNAS DE EXCLUSÃO E ARQUIVAMENTO NA AGENDA
-- ============================================================================
alter table public.appointments
  add column if not exists deleted_at timestamptz;

alter table public.appointments
  add column if not exists deleted_by uuid;

alter table public.appointments
  add column if not exists archived_at timestamptz;

do $migration$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'appointments_deleted_by_fkey'
      and conrelid = 'public.appointments'::regclass
  ) then
    alter table public.appointments
      add constraint appointments_deleted_by_fkey
      foreign key (deleted_by) references public.profiles (id)
      on delete set null;
  end if;
end
$migration$;

create index if not exists appointments_deleted_idx
  on public.appointments (deleted_at desc)
  where deleted_at is not null;

comment on column public.appointments.deleted_at is
  'Soft delete do painel. O trigger trg_auto_archive_appointment grava o snapshot em system_archives antes de qualquer remoção.';

-- ============================================================================
-- 3. TRIGGER AUTOMÁTICO DE ARQUIVAMENTO
-- ============================================================================
create or replace function public.trg_auto_archive_appointment()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_row public.appointments%rowtype;
  v_old_status text;
  v_category text;
  v_reason text;
  v_title_prefix text;
  v_client_name text;
  v_client_type text;
  v_service_name text;
  v_subtitle text;
  v_payments jsonb;
  v_history jsonb;
  v_payload jsonb;
begin
  if tg_op = 'DELETE' then
    v_row := old;
    v_old_status := old.status;
    v_category := 'appointment_deleted';
    v_reason := coalesce(
      nullif(btrim(coalesce(old.cancellation_reason, '')), ''),
      'Registro excluído do sistema'
    );
  else
    v_row := new;
    v_old_status := old.status;

    if new.deleted_at is not null and old.deleted_at is null then
      v_category := 'appointment_deleted';
      v_reason := coalesce(
        nullif(btrim(coalesce(new.cancellation_reason, '')), ''),
        'Registro excluído (soft delete)'
      );
    elsif new.status = 'completed' and old.status is distinct from 'completed' then
      v_category := 'appointment_completed';
      v_reason := coalesce(
        nullif(btrim(coalesce(new.cancellation_reason, '')), ''),
        'Atendimento concluído'
      );
    elsif new.status in (
      'cancelled_in_time',
      'cancelled_by_admin',
      'cancelled_after_suspension',
      'no_show',
      'missed_deadline',
      'rescheduled'
    ) and old.status is distinct from new.status then
      v_category := 'appointment_cancelled';
      v_reason := coalesce(
        nullif(btrim(coalesce(new.cancellation_reason, '')), ''),
        'Status: ' || new.status
      );
    else
      return new;
    end if;
  end if;

  v_service_name := coalesce(
    nullif(btrim(coalesce(v_row.service_snapshot_name, '')), ''),
    nullif(btrim(coalesce(v_row.service_name, '')), ''),
    'Serviço'
  );

  if v_row.client_id is not null then
    select p.full_name
    into v_client_name
    from public.profiles p
    where p.id = v_row.client_id;
  end if;

  if v_client_name is null and v_row.pre_registered_client_id is not null then
    select pc.first_name
    into v_client_name
    from public.pre_registered_clients pc
    where pc.id = v_row.pre_registered_client_id;
  end if;

  v_client_name := coalesce(
    nullif(btrim(coalesce(v_client_name, '')), ''),
    'Cliente não identificado'
  );

  v_client_type := case
    when v_row.pre_registered_client_id is not null then 'pre_registered'
    else 'registered'
  end;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'payment_id', pay.id,
        'method', pay.method,
        'payment_type', pay.payment_type,
        'status', pay.status,
        'amount_paid', pay.amount_paid,
        'amount_pending', pay.amount_pending,
        'paid_at', pay.paid_at,
        'receipt_id', rec.id,
        'receipt_code', rec.receipt_code
      )
      order by pay.paid_at
    ),
    '[]'::jsonb
  )
  into v_payments
  from public.payments pay
  left join public.payment_receipts rec on rec.payment_id = pay.id
  where pay.appointment_id = v_row.id;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'old_status', h.old_status,
        'new_status', h.new_status,
        'changed_at', h.created_at,
        'reason', h.reason
      )
      order by h.created_at
    ),
    '[]'::jsonb
  )
  into v_history
  from public.appointment_status_history h
  where h.appointment_id = v_row.id;

  v_title_prefix := case v_category
    when 'appointment_completed' then 'Atendimento Concluído'
    when 'appointment_cancelled' then 'Atendimento Cancelado'
    else 'Agendamento Excluído'
  end;

  v_subtitle := 'Código '
    || coalesce(v_row.booking_code, substr(v_row.id::text, 1, 8))
    || ' • '
    || coalesce(
      to_char(v_row.appointment_date, 'DD/MM/YYYY'),
      to_char(v_row.scheduled_date, 'DD/MM/YYYY'),
      'Sem data'
    );

  if v_row.start_time is not null then
    v_subtitle := v_subtitle || ' às ' || to_char(v_row.start_time, 'HH24:MI');
  end if;

  v_payload := jsonb_build_object(
    'appointment_id', v_row.id,
    'booking_code', v_row.booking_code,
    'booking_origin', v_row.booking_origin,
    'service_id', v_row.service_id,
    'service_name', v_service_name,
    'appointment_date', v_row.appointment_date,
    'scheduled_date', v_row.scheduled_date,
    'start_time', v_row.start_time,
    'end_time', v_row.end_time,
    'period', v_row.period,
    'price', v_row.price_snapshot,
    'status', v_row.status,
    'previous_status', v_old_status,
    'cancellation_reason', v_row.cancellation_reason,
    'client_name', v_client_name,
    'client_type', v_client_type,
    'client_id', v_row.client_id,
    'pre_registered_client_id', v_row.pre_registered_client_id,
    'late_tolerance_minutes', v_row.late_tolerance_snapshot_minutes,
    'payments_summary', v_payments,
    'status_history', v_history,
    'archive_reason', v_reason
  );

  insert into public.system_archives (
    archive_category,
    source_table,
    source_record_id,
    owner_user_id,
    client_display_label,
    is_anonymized,
    title,
    subtitle,
    original_status,
    archive_reason,
    amount_snapshot,
    reference_date,
    payload,
    archived_by
  ) values (
    v_category,
    'appointments',
    v_row.id,
    v_row.client_id,
    v_client_name,
    false,
    v_title_prefix || ' — ' || v_service_name,
    v_subtitle,
    v_row.status,
    v_reason,
    v_row.price_snapshot,
    case
      when v_row.appointment_date is not null and v_row.start_time is not null
        then (v_row.appointment_date + v_row.start_time) at time zone 'America/Sao_Paulo'
      else now()
    end,
    v_payload,
    auth.uid()
  )
  on conflict on constraint system_archives_unique_record do update
    set owner_user_id = excluded.owner_user_id,
        client_display_label = excluded.client_display_label,
        is_anonymized = excluded.is_anonymized,
        title = excluded.title,
        subtitle = excluded.subtitle,
        original_status = excluded.original_status,
        archive_reason = excluded.archive_reason,
        amount_snapshot = excluded.amount_snapshot,
        reference_date = excluded.reference_date,
        payload = excluded.payload,
        archived_by = excluded.archived_by,
        archived_at = now();

  if tg_op = 'DELETE' then
    return old;
  end if;

  -- Marca a linha como arquivada. O WHERE com archived_at null evita laço:
  -- a atualização dispara este trigger outra vez, mas nada é arquivado.
  if new.archived_at is null then
    update public.appointments
       set archived_at = now()
     where id = new.id
       and archived_at is null;
  end if;

  return new;
end;
$function$;

-- O PostgreSQL não aceita BEFORE e AFTER no mesmo trigger, então a função
-- única é ligada a dois gatilhos: um para UPDATE e outro para DELETE.
drop trigger if exists appointments_auto_archive on public.appointments;
create trigger appointments_auto_archive
after update on public.appointments
for each row execute function public.trg_auto_archive_appointment();

drop trigger if exists appointments_auto_archive_delete on public.appointments;
create trigger appointments_auto_archive_delete
before delete on public.appointments
for each row execute function public.trg_auto_archive_appointment();

revoke execute on function public.trg_auto_archive_appointment()
  from public, anon, authenticated;

comment on function public.trg_auto_archive_appointment() is
  'Arquiva em system_archives ao concluir, cancelar, reagendar, dar falta ou excluir (soft delete / DELETE físico) um agendamento.';

-- ============================================================================
-- 4. CARGA INICIAL SEGURA DOS AGENDAMENTOS JÁ ENCERRADOS
-- ============================================================================
insert into public.system_archives (
  archive_category,
  source_table,
  source_record_id,
  owner_user_id,
  client_display_label,
  is_anonymized,
  title,
  subtitle,
  original_status,
  archive_reason,
  amount_snapshot,
  reference_date,
  payload,
  archived_by
)
select
  case
    when a.status = 'completed' then 'appointment_completed'
    else 'appointment_cancelled'
  end,
  'appointments',
  a.id,
  a.client_id,
  coalesce(
    nullif(btrim(coalesce(cli.full_name, pre.first_name, '')), ''),
    'Cliente não identificado'
  ),
  false,
  case
    when a.status = 'completed' then 'Atendimento Concluído'
    else 'Atendimento Cancelado'
  end
    || ' — '
    || coalesce(
      nullif(btrim(coalesce(a.service_snapshot_name, a.service_name, '')), ''),
      'Serviço'
    ),
  'Código '
    || coalesce(a.booking_code, substr(a.id::text, 1, 8))
    || ' • '
    || coalesce(
      to_char(a.appointment_date, 'DD/MM/YYYY'),
      to_char(a.scheduled_date, 'DD/MM/YYYY'),
      'Sem data'
    )
    || case when a.start_time is not null
      then ' às ' || to_char(a.start_time, 'HH24:MI') else '' end,
  a.status,
  'Carga inicial de agendamentos já encerrados',
  a.price_snapshot,
  case
    when a.appointment_date is not null and a.start_time is not null
      then (a.appointment_date + a.start_time) at time zone 'America/Sao_Paulo'
    else a.created_at
  end,
  jsonb_build_object(
    'appointment_id', a.id,
    'booking_code', a.booking_code,
    'booking_origin', a.booking_origin,
    'service_id', a.service_id,
    'service_name', coalesce(a.service_snapshot_name, a.service_name),
    'appointment_date', a.appointment_date,
    'scheduled_date', a.scheduled_date,
    'start_time', a.start_time,
    'end_time', a.end_time,
    'period', a.period,
    'price', a.price_snapshot,
    'status', a.status,
    'cancellation_reason', a.cancellation_reason,
    'client_name', coalesce(cli.full_name, pre.first_name),
    'client_type', case
      when a.pre_registered_client_id is not null then 'pre_registered'
      else 'registered'
    end,
    'client_id', a.client_id,
    'pre_registered_client_id', a.pre_registered_client_id,
    'late_tolerance_minutes', a.late_tolerance_snapshot_minutes,
    'payments_summary', coalesce(pay.summary, '[]'::jsonb),
    'status_history', coalesce(hist.summary, '[]'::jsonb),
    'archive_reason', 'Carga inicial'
  ),
  null
from public.appointments a
left join public.profiles cli on cli.id = a.client_id
left join public.pre_registered_clients pre on pre.id = a.pre_registered_client_id
left join lateral (
  select jsonb_agg(
    jsonb_build_object(
      'payment_id', p.id,
      'method', p.method,
      'payment_type', p.payment_type,
      'status', p.status,
      'amount_paid', p.amount_paid,
      'amount_pending', p.amount_pending,
      'paid_at', p.paid_at,
      'receipt_id', r.id,
      'receipt_code', r.receipt_code
    )
    order by p.paid_at
  ) as summary
  from public.payments p
  left join public.payment_receipts r on r.payment_id = p.id
  where p.appointment_id = a.id
) pay on true
left join lateral (
  select jsonb_agg(
    jsonb_build_object(
      'old_status', h.old_status,
      'new_status', h.new_status,
      'changed_at', h.created_at,
      'reason', h.reason
    )
    order by h.created_at
  ) as summary
  from public.appointment_status_history h
  where h.appointment_id = a.id
) hist on true
where a.status in (
  'completed',
  'cancelled_in_time',
  'cancelled_by_admin',
  'cancelled_after_suspension',
  'no_show',
  'missed_deadline',
  'rescheduled'
)
on conflict on constraint system_archives_unique_record do nothing;

-- ============================================================================
-- 5. EXCLUSÃO DE CONTA COM ARQUIVAMENTO ANONIMIZADO (LGPD)
-- ============================================================================
create or replace function public.archive_and_erase_client_account(
  p_client_id uuid,
  p_reason text default 'Solicitação do próprio cliente (LGPD)'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_reason text := coalesce(
    nullif(btrim(coalesce(p_reason, '')), ''),
    'Solicitação do próprio cliente (LGPD)'
  );
  v_profile public.profiles%rowtype;
  v_anon_code text;
  v_label text;
  v_total integer := 0;
  v_completed integer := 0;
  v_cancelled integer := 0;
  v_no_show integer := 0;
  v_payments_count integer := 0;
  v_financial numeric := 0;
  v_history jsonb := '[]'::jsonb;
  v_payload jsonb;
  v_archive_id uuid;
  v_previous integer := 0;
begin
  if p_client_id is null then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Informe a conta do cliente.'
    );
  end if;

  -- Só a própria cliente ou o backend com Service Role (auth.uid() nulo).
  if v_actor is not null and v_actor <> p_client_id then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'Só a própria cliente pode excluir a conta.'
    );
  end if;

  select * into v_profile
  from public.profiles p
  where p.id = p_client_id
  for update;

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'not_found',
      'message', 'Conta não encontrada.'
    );
  end if;

  if v_profile.role = 'owner' then
    return jsonb_build_object(
      'ok', false, 'code', 'owner_protected',
      'message', 'A conta da proprietária não pode ser excluída.'
    );
  end if;

  v_anon_code := upper(substr(replace(p_client_id::text, '-', ''), 1, 6));
  v_label := 'Cliente Excluído #' || v_anon_code;

  select
    count(*),
    count(*) filter (where a.status = 'completed'),
    count(*) filter (
      where a.status in (
        'cancelled_in_time',
        'cancelled_by_admin',
        'cancelled_after_suspension',
        'missed_deadline',
        'rescheduled'
      )
    ),
    count(*) filter (where a.status = 'no_show')
  into v_total, v_completed, v_cancelled, v_no_show
  from public.appointments a
  where a.client_id = p_client_id;

  select count(*), coalesce(sum(pay.amount_paid), 0)
  into v_payments_count, v_financial
  from public.payments pay
  where pay.client_id = p_client_id
    and pay.status = 'paid';

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'service_name', coalesce(a.service_snapshot_name, a.service_name),
        'appointment_date', a.appointment_date,
        'start_time', a.start_time,
        'status', a.status,
        'price', a.price_snapshot,
        'amount_paid', coalesce((
          select sum(pay.amount_paid)
          from public.payments pay
          where pay.appointment_id = a.id
            and pay.status = 'paid'
        ), 0),
        'booking_code', a.booking_code,
        'receipt_code', (
          select rec.receipt_code
          from public.payment_receipts rec
          where rec.appointment_id = a.id
          order by rec.issued_at desc
          limit 1
        )
      )
      order by a.appointment_date, a.start_time
    ),
    '[]'::jsonb
  )
  into v_history
  from public.appointments a
  where a.client_id = p_client_id;

  v_payload := jsonb_build_object(
    'is_anonymized', true,
    'anon_code', v_anon_code,
    'reason', v_reason,
    'account_created_at', v_profile.created_at,
    'account_closed_at', now(),
    'totals', jsonb_build_object(
      'appointments_total', v_total,
      'appointments_completed', v_completed,
      'appointments_cancelled', v_cancelled,
      'appointments_no_show', v_no_show,
      'payments_count', v_payments_count,
      'financial_total_paid', round(v_financial, 2)
    ),
    'services_history', v_history
  );

  insert into public.system_archives (
    archive_category,
    source_table,
    source_record_id,
    owner_user_id,
    client_display_label,
    is_anonymized,
    title,
    subtitle,
    original_status,
    archive_reason,
    amount_snapshot,
    reference_date,
    payload,
    archived_by
  ) values (
    'client_account_deleted',
    'profiles',
    p_client_id,
    null,
    v_label,
    true,
    'Conta de Cliente Excluída — ' || v_label,
    format(
      '%s agendamento(s) • %s pagamento(s) • encerrada em %s',
      v_total,
      v_payments_count,
      to_char(now() at time zone 'America/Sao_Paulo', 'DD/MM/YYYY')
    ),
    v_profile.role,
    v_reason,
    round(v_financial, 2),
    now(),
    v_payload,
    v_actor
  )
  on conflict on constraint system_archives_unique_record do update
    set owner_user_id = null,
        client_display_label = excluded.client_display_label,
        is_anonymized = true,
        title = excluded.title,
        subtitle = excluded.subtitle,
        archive_reason = excluded.archive_reason,
        amount_snapshot = excluded.amount_snapshot,
        reference_date = excluded.reference_date,
        payload = excluded.payload,
        archived_by = excluded.archived_by,
        archived_at = now()
  returning id into v_archive_id;

  -- Anonimiza os arquivos anteriores do cliente.
  update public.system_archives ar
     set owner_user_id = null,
         is_anonymized = true,
         client_display_label = v_label,
         payload = (
           (ar.payload - 'client_phone' - 'client_email' - 'client_cpf' - 'client_id')
           || jsonb_build_object(
             'client_name', v_label,
             'is_anonymized', true
           )
         )
   where ar.owner_user_id = p_client_id
     and ar.id <> v_archive_id;

  get diagnostics v_previous = row_count;

  -- Dados pessoais diretos fora do perfil (a linha fica para o histórico).
  update public.profiles
     set full_name = v_label,
         cpf = 'EXCL-' || upper(substr(replace(p_client_id::text, '-', ''), 1, 12)),
         phone = 'EXCL-' || upper(substr(replace(p_client_id::text, '-', ''), 1, 12)),
         email = 'excluido-' || substr(replace(p_client_id::text, '-', ''), 1, 12) || '@anonimo.invalid',
         is_active = false
   where id = p_client_id;

  delete from public.client_notes where client_id = p_client_id;
  delete from public.push_subscriptions where user_id = p_client_id;

  insert into public.notification_events (
    recipient_role,
    recipient_user_id,
    event_type,
    category,
    severity,
    title,
    message,
    summary_short,
    related_entity_type,
    related_entity_id,
    action_url,
    metadata
  ) values (
    'admin',
    null,
    'account_deleted_archived',
    'general',
    'warning',
    'Conta de cliente excluída e arquivada',
    format(
      'A conta %s foi excluída pela cliente. O dossiê anonimizado foi guardado com %s agendamento(s).',
      v_label,
      v_total
    ),
    v_label || ' • ' || v_total || ' agendamento(s)',
    'archive',
    v_archive_id,
    '/admin/arquivos',
    jsonb_build_object(
      'archive_id', v_archive_id,
      'anon_code', v_anon_code,
      'reason', v_reason,
      'appointments_total', v_total,
      'appointments_archived', v_previous,
      'financial_total_paid', round(v_financial, 2)
    )
  );

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'client_account_archived_and_erased',
    'profiles',
    jsonb_build_object(
      'archive_id', v_archive_id,
      'anon_code', v_anon_code,
      'appointments_total', v_total,
      'archives_anonymized', v_previous,
      'reason', v_reason
    )
  );

  return jsonb_build_object(
    'ok', true,
    'archived_id', v_archive_id,
    'anon_code', v_anon_code,
    'appointments_archived', v_total,
    'archives_anonymized', v_previous,
    'financial_total_paid', round(v_financial, 2),
    'label', v_label
  );
end;
$function$;

revoke execute on function public.archive_and_erase_client_account(uuid, text)
  from public, anon;
grant execute on function public.archive_and_erase_client_account(uuid, text)
  to authenticated, service_role;

comment on function public.archive_and_erase_client_account(uuid, text) is
  'Exclui a conta do cliente com dossiê anonimizado em system_archives, anonimiza arquivos anteriores e remove dados pessoais do perfil (LGPD).';

-- ============================================================================
-- 6. EXCLUSÃO LÓGICA DE AGENDAMENTO PELO PAINEL
-- ============================================================================
create or replace function public.admin_soft_delete_appointment(
  p_appointment_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_appt public.appointments%rowtype;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_before boolean;
  v_archive_id uuid;
begin
  if v_actor is not null and not public.is_owner_or_admin() then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'Apenas owner ou admin podem excluir agendamentos.'
    );
  end if;

  if p_appointment_id is null then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Informe o agendamento.'
    );
  end if;

  select * into v_appt
  from public.appointments a
  where a.id = p_appointment_id
  for update;

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'not_found',
      'message', 'Agendamento não encontrado.'
    );
  end if;

  if v_appt.deleted_at is not null then
    return jsonb_build_object(
      'ok', false, 'code', 'already_deleted',
      'message', 'Este agendamento já foi excluído.',
      'deleted_at', v_appt.deleted_at
    );
  end if;

  v_before := (
    (v_appt.appointment_date + v_appt.start_time)
      at time zone 'America/Sao_Paulo'
  ) > now();

  update public.appointments
     set deleted_at = now(),
         deleted_by = v_actor,
         status = case
           when status in ('confirmed', 'in_progress') then 'cancelled_by_admin'
           else status
         end,
         cancelled_at = case
           when status in ('confirmed', 'in_progress') then now()
           else cancelled_at
         end,
         cancelled_by = case
           when status in ('confirmed', 'in_progress') then v_actor
           else cancelled_by
         end,
         cancellation_reason = coalesce(
           v_reason,
           cancellation_reason,
           'Agendamento excluído pelo painel'
         ),
         slot_released = case
           when v_before then true
           else slot_released
         end,
         updated_at = now()
   where id = p_appointment_id;

  select ar.id into v_archive_id
  from public.system_archives ar
  where ar.source_table = 'appointments'
    and ar.source_record_id = p_appointment_id
    and ar.archive_category = 'appointment_deleted'
  order by ar.archived_at desc
  limit 1;

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'admin_soft_delete_appointment',
    'appointments',
    jsonb_build_object(
      'appointment_id', p_appointment_id,
      'booking_code', v_appt.booking_code,
      'previous_status', v_appt.status,
      'slot_released', v_before,
      'archive_id', v_archive_id,
      'reason', v_reason
    )
  );

  return jsonb_build_object(
    'ok', true,
    'code', 'deleted',
    'appointment_id', p_appointment_id,
    'archive_id', v_archive_id,
    'previous_status', v_appt.status,
    'slot_released', v_before,
    'deleted_at', now()
  );
end;
$function$;

revoke execute on function public.admin_soft_delete_appointment(uuid, text)
  from public, anon;
grant execute on function public.admin_soft_delete_appointment(uuid, text)
  to authenticated, service_role;

comment on function public.admin_soft_delete_appointment(uuid, text) is
  'Marca deleted_at/deleted_by, arquiva em system_archives como appointment_deleted, libera a vaga futura e registra auditoria.';

-- ============================================================================
-- 7. LISTAGEM DE ARQUIVOS (PAINEL E PORTAL DA CLIENTE)
-- ============================================================================
create or replace function public.list_system_archives(
  p_category text default 'all',
  p_search text default null,
  p_date_from date default null,
  p_date_to date default null,
  p_limit int default 50,
  p_offset int default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_role text := public.current_profile_role();
  v_is_staff boolean := v_role in ('owner', 'admin');
  v_category text := lower(btrim(coalesce(p_category, 'all')));
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_limit integer := greatest(1, least(coalesce(p_limit, 50), 200));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_items jsonb := '[]'::jsonb;
  v_total integer := 0;
  v_completed integer := 0;
  v_cancelled integer := 0;
  v_deleted integer := 0;
  v_client_deleted integer := 0;
begin
  if v_category in ('completed', 'appointment_completed') then
    v_category := 'appointment_completed';
  elsif v_category in ('cancelled', 'appointment_cancelled') then
    v_category := 'appointment_cancelled';
  elsif v_category in ('deleted', 'appointment_deleted') then
    v_category := 'appointment_deleted';
  elsif v_category in ('client_deleted', 'client_account_deleted') then
    v_category := 'client_account_deleted';
  elsif v_category in ('payment', 'payment_record') then
    v_category := 'payment_record';
  elsif v_category in ('system', 'system_record') then
    v_category := 'system_record';
  end if;

  if v_actor is null or v_role is null then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'items', '[]'::jsonb,
      'total', 0,
      'counters', jsonb_build_object(
        'completed', 0, 'cancelled', 0, 'deleted', 0,
        'client_deleted', 0, 'total', 0
      )
    );
  end if;

  if v_is_staff then
    select count(*) into v_total
    from public.system_archives ar
    where (v_category = 'all' or ar.archive_category = v_category)
      and (
        v_search is null
        or ar.title ilike '%' || v_search || '%'
        or coalesce(ar.subtitle, '') ilike '%' || v_search || '%'
        or ar.client_display_label ilike '%' || v_search || '%'
        or ar.payload::text ilike '%' || v_search || '%'
      )
      and (
        p_date_from is null
        or (coalesce(ar.reference_date, ar.archived_at) at time zone 'America/Sao_Paulo')::date >= p_date_from
      )
      and (
        p_date_to is null
        or (coalesce(ar.reference_date, ar.archived_at) at time zone 'America/Sao_Paulo')::date <= p_date_to
      );

    select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)
    into v_items
    from (
      select
        ar.id,
        ar.archive_category,
        ar.source_table,
        ar.source_record_id,
        ar.owner_user_id,
        ar.client_display_label,
        ar.is_anonymized,
        ar.title,
        ar.subtitle,
        ar.original_status,
        ar.archive_reason,
        ar.amount_snapshot,
        ar.reference_date,
        ar.payload,
        ar.archived_by,
        ar.archived_at
      from public.system_archives ar
      where (v_category = 'all' or ar.archive_category = v_category)
        and (
          v_search is null
          or ar.title ilike '%' || v_search || '%'
          or coalesce(ar.subtitle, '') ilike '%' || v_search || '%'
          or ar.client_display_label ilike '%' || v_search || '%'
          or ar.payload::text ilike '%' || v_search || '%'
        )
        and (
          p_date_from is null
          or (coalesce(ar.reference_date, ar.archived_at) at time zone 'America/Sao_Paulo')::date >= p_date_from
        )
        and (
          p_date_to is null
          or (coalesce(ar.reference_date, ar.archived_at) at time zone 'America/Sao_Paulo')::date <= p_date_to
        )
      order by ar.archived_at desc
      limit v_limit
      offset v_offset
    ) x;

    select
      count(*) filter (where ar.archive_category = 'appointment_completed'),
      count(*) filter (where ar.archive_category = 'appointment_cancelled'),
      count(*) filter (where ar.archive_category = 'appointment_deleted'),
      count(*) filter (where ar.archive_category = 'client_account_deleted')
    into v_completed, v_cancelled, v_deleted, v_client_deleted
    from public.system_archives ar
    where (
      v_search is null
      or ar.title ilike '%' || v_search || '%'
      or coalesce(ar.subtitle, '') ilike '%' || v_search || '%'
      or ar.client_display_label ilike '%' || v_search || '%'
      or ar.payload::text ilike '%' || v_search || '%'
    )
      and (
        p_date_from is null
        or (coalesce(ar.reference_date, ar.archived_at) at time zone 'America/Sao_Paulo')::date >= p_date_from
      )
      and (
        p_date_to is null
        or (coalesce(ar.reference_date, ar.archived_at) at time zone 'America/Sao_Paulo')::date <= p_date_to
      );

    return jsonb_build_object(
      'ok', true,
      'role', v_role,
      'scope', 'staff',
      'category', v_category,
      'items', v_items,
      'total', v_total,
      'counters', jsonb_build_object(
        'completed', v_completed,
        'cancelled', v_cancelled,
        'deleted', v_deleted,
        'client_deleted', v_client_deleted,
        'total', v_completed + v_cancelled + v_deleted + v_client_deleted
      )
    );
  end if;

  -- Cliente: só os próprios arquivos, nunca anonimizados.
  select count(*) into v_total
  from public.system_archives ar
  where ar.owner_user_id = v_actor
    and ar.is_anonymized = false
    and ar.archive_category in ('appointment_completed', 'appointment_cancelled')
    and (v_category = 'all' or ar.archive_category = v_category)
    and (
      v_search is null
      or ar.title ilike '%' || v_search || '%'
      or coalesce(ar.subtitle, '') ilike '%' || v_search || '%'
    )
    and (
      p_date_from is null
      or (coalesce(ar.reference_date, ar.archived_at) at time zone 'America/Sao_Paulo')::date >= p_date_from
    )
    and (
      p_date_to is null
      or (coalesce(ar.reference_date, ar.archived_at) at time zone 'America/Sao_Paulo')::date <= p_date_to
    );

  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)
  into v_items
  from (
    select
      ar.id,
      ar.archive_category,
      ar.source_table,
      ar.source_record_id,
      ar.client_display_label,
      ar.title,
      ar.subtitle,
      ar.original_status,
      ar.archive_reason,
      ar.amount_snapshot,
      ar.reference_date,
      ar.payload,
      ar.archived_at
    from public.system_archives ar
    where ar.owner_user_id = v_actor
      and ar.is_anonymized = false
      and ar.archive_category in ('appointment_completed', 'appointment_cancelled')
      and (v_category = 'all' or ar.archive_category = v_category)
      and (
        v_search is null
        or ar.title ilike '%' || v_search || '%'
        or coalesce(ar.subtitle, '') ilike '%' || v_search || '%'
      )
      and (
        p_date_from is null
        or (coalesce(ar.reference_date, ar.archived_at) at time zone 'America/Sao_Paulo')::date >= p_date_from
      )
      and (
        p_date_to is null
        or (coalesce(ar.reference_date, ar.archived_at) at time zone 'America/Sao_Paulo')::date <= p_date_to
      )
    order by ar.archived_at desc
    limit v_limit
    offset v_offset
  ) x;

  return jsonb_build_object(
    'ok', true,
    'role', v_role,
    'scope', 'client',
    'category', v_category,
    'items', v_items,
    'total', v_total,
    'counters', jsonb_build_object(
      'completed', 0,
      'cancelled', 0,
      'deleted', 0,
      'client_deleted', 0,
      'total', v_total
    )
  );
end;
$function$;

revoke execute on function public.list_system_archives(text, text, date, date, int, int)
  from public, anon;
grant execute on function public.list_system_archives(text, text, date, date, int, int)
  to authenticated, service_role;

comment on function public.list_system_archives(text, text, date, date, int, int) is
  'Lista system_archives para owner/admin (tudo) e para a cliente (somente os próprios arquivos não anonimizados).';

-- ============================================================================
-- 8. NOTIFICAÇÕES — COLUNAS DO CONTRATO
-- ============================================================================
alter table public.notification_events
  add column if not exists recipient_role text;

alter table public.notification_events
  add column if not exists recipient_user_id uuid;

alter table public.notification_events
  add column if not exists event_type text;

alter table public.notification_events
  add column if not exists category text;

alter table public.notification_events
  add column if not exists severity text;

alter table public.notification_events
  add column if not exists title text;

alter table public.notification_events
  add column if not exists message text;

alter table public.notification_events
  add column if not exists summary_short text;

alter table public.notification_events
  add column if not exists related_entity_type text;

alter table public.notification_events
  add column if not exists related_entity_id uuid;

alter table public.notification_events
  add column if not exists action_url text;

alter table public.notification_events
  add column if not exists metadata jsonb;

-- Normaliza dados antigos antes de aplicar defaults e NOT NULL.
update public.notification_events
   set recipient_role = 'admin'
 where recipient_role is null;

update public.notification_events
   set category = 'general'
 where category is null;

update public.notification_events
   set severity = 'info'
 where severity is null;

update public.notification_events
   set metadata = '{}'::jsonb
 where metadata is null;

alter table public.notification_events
  alter column recipient_role set default 'admin';
alter table public.notification_events
  alter column recipient_role set not null;

alter table public.notification_events
  alter column category set default 'general';
alter table public.notification_events
  alter column category set not null;

alter table public.notification_events
  alter column severity set default 'info';
alter table public.notification_events
  alter column severity set not null;

alter table public.notification_events
  alter column metadata set default '{}'::jsonb;
alter table public.notification_events
  alter column metadata set not null;

do $migration$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'notification_events_recipient_user_id_fkey'
      and conrelid = 'public.notification_events'::regclass
  ) then
    alter table public.notification_events
      add constraint notification_events_recipient_user_id_fkey
      foreign key (recipient_user_id) references public.profiles (id)
      on delete cascade;
  end if;
end
$migration$;

alter table public.notification_events
  drop constraint if exists notification_events_recipient_role_check;
alter table public.notification_events
  add constraint notification_events_recipient_role_check
  check (recipient_role in ('admin', 'client', 'all'));

alter table public.notification_events
  drop constraint if exists notification_events_severity_check;
alter table public.notification_events
  add constraint notification_events_severity_check
  check (severity in ('info', 'success', 'warning', 'danger'));

alter table public.notification_events
  drop constraint if exists notification_events_category_check;
alter table public.notification_events
  add constraint notification_events_category_check
  check (
    category in (
      'general',
      'new_booking',
      'cancellations',
      'reschedules',
      'late_suspensions',
      'renewal_requests',
      'payments',
      'reminders'
    )
  );

create index if not exists notification_events_role_created_idx
  on public.notification_events (recipient_role, created_at desc);

create index if not exists notification_events_entity_idx
  on public.notification_events (related_entity_type, related_entity_id);

-- ============================================================================
-- 9. ESTADO DE NOTIFICAÇÃO POR USUÁRIO
-- ============================================================================
create table if not exists public.notification_user_states (
  notification_id uuid not null
    references public.notification_events (id) on delete cascade,
  user_id uuid not null
    references public.profiles (id) on delete cascade,
  is_read boolean not null default false,
  read_at timestamptz,
  cleared_from_popover boolean not null default false,
  cleared_from_popover_at timestamptz,
  primary key (notification_id, user_id)
);

create index if not exists notification_user_states_user_idx
  on public.notification_user_states (user_id, is_read, cleared_from_popover);

comment on table public.notification_user_states is
  'Estado por usuário. "Limpar notificações" só marca cleared_from_popover; a notificação continua na tela completa e para os outros administradores.';

-- ============================================================================
-- 10. RPCs DE NOTIFICAÇÃO
-- ============================================================================
create or replace function public.get_my_notifications(
  p_scope text default 'full',
  p_filter text default 'all',
  p_category text default 'all',
  p_search text default null,
  p_limit int default 50,
  p_offset int default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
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
      n.id,
      n.recipient_role,
      n.recipient_user_id,
      n.event_type,
      n.category,
      n.severity,
      n.title,
      n.message,
      n.summary_short,
      n.related_entity_type,
      n.related_entity_id,
      n.action_url,
      n.metadata,
      n.created_at,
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

revoke execute on function public.get_my_notifications(text, text, text, text, int, int)
  from public, anon;
grant execute on function public.get_my_notifications(text, text, text, text, int, int)
  to authenticated, service_role;

comment on function public.get_my_notifications(text, text, text, text, int, int) is
  'Lista as notificações do usuário. scope=popover esconde as limpas do sininho; scope=full mostra todas.';

create or replace function public.clear_quick_notifications_panel()
returns integer
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_is_staff boolean := coalesce(
    public.current_profile_role() in ('owner', 'admin'),
    false
  );
  v_count integer := 0;
begin
  if v_actor is null then
    return 0;
  end if;

  insert into public.notification_user_states (
    notification_id, user_id, cleared_from_popover, cleared_from_popover_at
  )
  select n.id, v_actor, true, now()
  from public.notification_events n
  left join public.notification_user_states st
    on st.notification_id = n.id
   and st.user_id = v_actor
  where (
      (v_is_staff and (n.recipient_role in ('admin', 'all') or n.recipient_user_id = v_actor))
      or (not v_is_staff and (n.recipient_user_id = v_actor or n.recipient_role = 'all'))
    )
    and coalesce(st.cleared_from_popover, false) = false
  on conflict (notification_id, user_id) do update
    set cleared_from_popover = true,
        cleared_from_popover_at = now();

  get diagnostics v_count = row_count;
  return v_count;
end;
$function$;

revoke execute on function public.clear_quick_notifications_panel()
  from public, anon;
grant execute on function public.clear_quick_notifications_panel()
  to authenticated, service_role;

comment on function public.clear_quick_notifications_panel() is
  'Limpa só o popup do usuário (cleared_from_popover). Nunca apaga notification_events: a tela completa continua com tudo.';

create or replace function public.mark_notification_read(
  p_notification_id uuid default null,
  p_mark_all boolean default false
)
returns boolean
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_role text := public.current_profile_role();
  v_is_staff boolean := v_role in ('owner', 'admin');
begin
  if v_actor is null or v_role is null then
    return false;
  end if;

  if p_notification_id is not null then
    if not exists (
      select 1
      from public.notification_events n
      where n.id = p_notification_id
        and (
          (v_is_staff and (n.recipient_role in ('admin', 'all') or n.recipient_user_id = v_actor))
          or (not v_is_staff and (n.recipient_user_id = v_actor or n.recipient_role = 'all'))
        )
    ) then
      return false;
    end if;

    insert into public.notification_user_states (
      notification_id, user_id, is_read, read_at
    ) values (
      p_notification_id, v_actor, true, now()
    )
    on conflict (notification_id, user_id) do update
      set is_read = true,
          read_at = now();

    return true;
  end if;

  if p_mark_all is not true then
    return false;
  end if;

  insert into public.notification_user_states (
    notification_id, user_id, is_read, read_at
  )
  select n.id, v_actor, true, now()
  from public.notification_events n
  where (
      (v_is_staff and (n.recipient_role in ('admin', 'all') or n.recipient_user_id = v_actor))
      or (not v_is_staff and (n.recipient_user_id = v_actor or n.recipient_role = 'all'))
    )
  on conflict (notification_id, user_id) do update
    set is_read = true,
        read_at = now();

  return true;
end;
$function$;

revoke execute on function public.mark_notification_read(uuid, boolean)
  from public, anon;
grant execute on function public.mark_notification_read(uuid, boolean)
  to authenticated, service_role;

comment on function public.mark_notification_read(uuid, boolean) is
  'Marca uma notificação (ou todas as elegíveis) como lida para o usuário autenticado.';

create or replace function public.get_notification_detail(p_notification_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_role text := public.current_profile_role();
  v_is_staff boolean := v_role in ('owner', 'admin');
  v_notif public.notification_events%rowtype;
  v_state record;
  v_related jsonb := '{}'::jsonb;
  v_actions jsonb := jsonb_build_array('mark_as_read');
  v_entity text;
  v_payment_id uuid;
begin
  if v_actor is null or v_role is null then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'É necessário estar autenticado.'
    );
  end if;

  select * into v_notif
  from public.notification_events n
  where n.id = p_notification_id;

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'not_found',
      'message', 'Notificação não encontrada.'
    );
  end if;

  if not (
    (v_is_staff and (v_notif.recipient_role in ('admin', 'all') or v_notif.recipient_user_id = v_actor))
    or (not v_is_staff and (v_notif.recipient_user_id = v_actor or v_notif.recipient_role = 'all'))
  ) then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'Você não tem acesso a esta notificação.'
    );
  end if;

  insert into public.notification_user_states (
    notification_id, user_id, is_read, read_at
  ) values (
    v_notif.id, v_actor, true, now()
  )
  on conflict (notification_id, user_id) do update
    set is_read = true,
        read_at = now()
  returning is_read, read_at, cleared_from_popover, cleared_from_popover_at
  into v_state;

  v_entity := lower(btrim(coalesce(v_notif.related_entity_type, '')));

  if v_entity = 'appointment' and v_notif.related_entity_id is not null then
    select jsonb_build_object(
      'appointment', to_jsonb(a),
      'service', case
        when a.service_id is null then null
        else (select to_jsonb(s) from public.services s where s.id = a.service_id)
      end,
      'client', case
        when a.client_id is null then null
        else (
          select jsonb_build_object(
            'id', p.id,
            'full_name', p.full_name,
            'phone', p.phone,
            'email', p.email,
            'role', p.role
          )
          from public.profiles p
          where p.id = a.client_id
        )
      end,
      'pre_registered_client', case
        when a.pre_registered_client_id is null then null
        else (
          select jsonb_build_object(
            'id', pc.id,
            'first_name', pc.first_name,
            'phone', pc.phone,
            'contact_channel', pc.contact_channel,
            'status', pc.status
          )
          from public.pre_registered_clients pc
          where pc.id = a.pre_registered_client_id
        )
      end,
      'status_history', coalesce((
        select jsonb_agg(to_jsonb(h) order by h.created_at)
        from public.appointment_status_history h
        where h.appointment_id = a.id
      ), '[]'::jsonb),
      'archive', (
        select to_jsonb(ar)
        from public.system_archives ar
        where ar.source_table = 'appointments'
          and ar.source_record_id = a.id
        order by ar.archived_at desc
        limit 1
      ),
      'late_tolerance_minutes', coalesce((
        select coalesce(bs.late_tolerance_minutes, 15)
        from public.business_settings bs
        order by bs.updated_at desc
        limit 1
      ), 15)
    )
    into v_related
    from public.appointments a
    where a.id = v_notif.related_entity_id;

    v_actions := v_actions || jsonb_build_array('open_appointment');

  elsif v_entity in ('payment', 'receipt') and v_notif.related_entity_id is not null then
    if v_entity = 'receipt' then
      select r.payment_id
      into v_payment_id
      from public.payment_receipts r
      where r.id = v_notif.related_entity_id;
    else
      v_payment_id := v_notif.related_entity_id;
    end if;

    select jsonb_build_object(
      'payment', to_jsonb(pay),
      'receipt', (
        select to_jsonb(r)
        from public.payment_receipts r
        where r.payment_id = pay.id
        order by r.issued_at desc
        limit 1
      ),
      'appointment', case
        when pay.appointment_id is null then null
        else (select to_jsonb(a) from public.appointments a where a.id = pay.appointment_id)
      end,
      'service_name', (
        select coalesce(a.service_snapshot_name, a.service_name)
        from public.appointments a
        where a.id = pay.appointment_id
      )
    )
    into v_related
    from public.payments pay
    where pay.id = v_payment_id;

    v_actions := v_actions || jsonb_build_array('open_payment', 'open_receipt');

  elsif v_entity = 'renewal_request' and v_notif.related_entity_id is not null then
    select jsonb_build_object(
      'renewal_request', to_jsonb(r),
      'appointment', case
        when r.appointment_id is null then null
        else (select to_jsonb(a) from public.appointments a where a.id = r.appointment_id)
      end,
      'new_appointment', case
        when coalesce(to_jsonb(r) ->> 'new_appointment_id', '') = '' then null
        else (
          select to_jsonb(a)
          from public.appointments a
          where a.id = (to_jsonb(r) ->> 'new_appointment_id')::uuid
        )
      end
    )
    into v_related
    from public.appointment_renewal_requests r
    where r.id = v_notif.related_entity_id;

    v_actions := v_actions || jsonb_build_array('open_renewal_queue');

  elsif v_entity = 'archive' and v_notif.related_entity_id is not null then
    select jsonb_build_object('archive', to_jsonb(ar))
    into v_related
    from public.system_archives ar
    where ar.id = v_notif.related_entity_id;

    v_actions := v_actions || jsonb_build_array('open_archive');

  elsif v_entity = 'invitation' and v_notif.related_entity_id is not null then
    select jsonb_build_object('invitation', to_jsonb(inv))
    into v_related
    from public.admin_invitations inv
    where inv.id = v_notif.related_entity_id;

    v_actions := v_actions || jsonb_build_array('open_invitations');

  else
    v_related := jsonb_build_object('metadata', v_notif.metadata);
  end if;

  if v_related is null then
    v_related := jsonb_build_object('metadata', v_notif.metadata);
  end if;

  return jsonb_build_object(
    'ok', true,
    'notification', to_jsonb(v_notif) || jsonb_build_object(
      'is_read', coalesce(v_state.is_read, true),
      'read_at', v_state.read_at,
      'cleared_from_popover', coalesce(v_state.cleared_from_popover, false),
      'cleared_from_popover_at', v_state.cleared_from_popover_at
    ),
    'related_data', v_related,
    'available_actions', v_actions
  );
end;
$function$;

revoke execute on function public.get_notification_detail(uuid)
  from public, anon;
grant execute on function public.get_notification_detail(uuid)
  to authenticated, service_role;

comment on function public.get_notification_detail(uuid) is
  'Devolve a notificação com estado por usuário, dados relacionados completos e ações disponíveis; marca como lida.';

-- ============================================================================
-- 11. GRANTS E RLS RIGOROSOS
-- ============================================================================

-- 11.1 system_archives: leitura ampla para owner/admin, restrita para cliente.
revoke all on table public.system_archives from anon, authenticated;
grant select on table public.system_archives to authenticated;
grant all on table public.system_archives to service_role;

alter table public.system_archives enable row level security;

drop policy if exists system_archives_select_staff on public.system_archives;
create policy system_archives_select_staff
  on public.system_archives for select
  to authenticated
  using (public.is_owner_or_admin());

drop policy if exists system_archives_select_own_client on public.system_archives;
create policy system_archives_select_own_client
  on public.system_archives for select
  to authenticated
  using (owner_user_id = (select auth.uid()) and is_anonymized = false);

-- Sem política de INSERT/UPDATE/DELETE para authenticated: só as funções
-- SECURITY DEFINER e o trigger gravam. Exclusão de arquivo é proibida por
-- desenho (histórico LGPD imutável); o Service Role ainda pode manter.

-- 11.2 notification_events: staff e cliente com filtros distintos.
drop policy if exists notification_events_select_staff on public.notification_events;
create policy notification_events_select_staff
  on public.notification_events for select
  to authenticated
  using (
    public.is_owner_or_admin()
    and (recipient_role in ('admin', 'all') or recipient_user_id = (select auth.uid()))
  );

drop policy if exists notification_events_select_client on public.notification_events;
create policy notification_events_select_client
  on public.notification_events for select
  to authenticated
  using (
    not public.is_owner_or_admin()
    and (recipient_user_id = (select auth.uid()) or recipient_role = 'all')
  );

-- 11.3 notification_user_states: cada usuário gerencia só o próprio estado.
revoke all on table public.notification_user_states from anon, authenticated;
grant select, insert, update on table public.notification_user_states to authenticated;
grant all on table public.notification_user_states to service_role;

alter table public.notification_user_states enable row level security;

drop policy if exists notification_user_states_select_own on public.notification_user_states;
create policy notification_user_states_select_own
  on public.notification_user_states for select
  to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists notification_user_states_insert_own on public.notification_user_states;
create policy notification_user_states_insert_own
  on public.notification_user_states for insert
  to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists notification_user_states_update_own on public.notification_user_states;
create policy notification_user_states_update_own
  on public.notification_user_states for update
  to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- O cliente continua lendo o próprio extrato de arquivos pela política acima.
-- Nenhum GRANT de escrita em system_archives é dado a authenticated.
