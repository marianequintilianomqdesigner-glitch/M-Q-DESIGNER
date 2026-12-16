-- ============================================================================
-- M&Q DESIGNER — Mariane Quintiliano | Nail Designer
-- Manutencao programada, confirmacao de presenca 24h, lista de espera,
-- ficha tecnica do cliente, grade de agenda com ocupacao e fechamento mensal.
--
-- Projeto: pszsegfwnmbyemmmutqg
-- Replicavel: IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS.
-- Nao apaga dados. Zero funcoes pagas, zero GitHub Actions, 100% plano gratuito.
-- Nenhum texto ou rotulo usa o simbolo de e-comercial.
--
-- Contrato (nomes fixos para Backend e Frontend):
--   1. services.maintenance_interval_days + maintenance_reminders
--      trigger em appointments (completed)
--      sync_and_enqueue_maintenance_reminders()
--   2. appointments.attendance_status / attendance_confirmed_at /
--      attendance_token_hash / reminder_24h_sent_at
--      client_respond_attendance_confirmation(uuid, text)
--      sync_and_enqueue_24h_reminders()
--   3. waitlist_entries + RLS
--      join_waitlist(uuid, date, text) / leave_waitlist(uuid)
--      notify_waitlist_on_slot_release(date, text) + trigger em appointments
--   4. client_technical_sheets (somente owner/admin)
--      admin_upsert_client_technical_sheet(uuid, jsonb)
--   5. admin_get_agenda_grid(date, date)
--   6. admin_get_monthly_closing(integer, integer)
--   7. gmail_push_bot_queue.bot_flow ampliado
-- ============================================================================

-- ============================================================================
-- 1. LEMBRETE AUTOMATICO DE MANUTENCAO E RETORNO
-- ============================================================================

alter table public.services
  add column if not exists maintenance_interval_days integer default null;

alter table public.services
  drop constraint if exists services_maintenance_interval_days_check;
alter table public.services
  add constraint services_maintenance_interval_days_check
  check (maintenance_interval_days is null
         or (maintenance_interval_days between 5 and 90));

comment on column public.services.maintenance_interval_days is
  'Intervalo em dias para lembrete automatico de manutencao apos atendimento concluido. NULL desliga o lembrete.';

create table if not exists public.maintenance_reminders (
  id uuid primary key default gen_random_uuid(),
  appointment_id uuid not null unique references public.appointments (id) on delete cascade,
  client_id uuid not null references public.profiles (id) on delete cascade,
  service_id uuid not null references public.services (id) on delete cascade,
  due_date date not null,
  status text not null default 'scheduled'
    check (status in ('scheduled', 'queued', 'sent', 'booked', 'cancelled')),
  sent_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists maintenance_reminders_status_due_idx
  on public.maintenance_reminders (status, due_date);
create index if not exists maintenance_reminders_client_idx
  on public.maintenance_reminders (client_id, status);

comment on table public.maintenance_reminders is
  'Lembretes de manutencao gerados quando um atendimento e concluido. Cliente nao acessa a tabela diretamente.';

alter table public.maintenance_reminders enable row level security;

revoke all on table public.maintenance_reminders from public, anon, authenticated;
grant select on table public.maintenance_reminders to authenticated;
grant all on table public.maintenance_reminders to service_role;

drop policy if exists maintenance_reminders_admin_select on public.maintenance_reminders;
create policy maintenance_reminders_admin_select
  on public.maintenance_reminders for select
  to authenticated
  using (public.is_admin_or_owner());

-- Trigger: agenda o lembrete quando o atendimento e concluido.
create or replace function public.trg_appointments_schedule_maintenance_reminder()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_days integer;
begin
  if new.status <> 'completed' or old.status is not distinct from new.status then
    return new;
  end if;

  if new.client_id is null or new.service_id is null then
    return new;
  end if;

  select s.maintenance_interval_days
    into v_days
  from public.services s
  where s.id = new.service_id;

  if v_days is null then
    return new;
  end if;

  insert into public.maintenance_reminders (
    appointment_id, client_id, service_id, due_date, status
  ) values (
    new.id,
    new.client_id,
    new.service_id,
    (coalesce(new.appointment_date, new.scheduled_date) + make_interval(days => v_days))::date,
    'scheduled'
  )
  on conflict (appointment_id) do nothing;

  return new;
end;
$function$;

drop trigger if exists appointments_schedule_maintenance_reminder on public.appointments;
create trigger appointments_schedule_maintenance_reminder
  after update of status on public.appointments
  for each row
  execute function public.trg_appointments_schedule_maintenance_reminder();

-- Sincroniza lembretes vencidos e enfileira no robo Gmail + Push.
create or replace function public.sync_and_enqueue_maintenance_reminders()
returns integer
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_tz text := 'America/Porto_Velho';
  v_today date := (now() at time zone 'America/Porto_Velho')::date;
  v_row record;
  v_profile public.profiles%rowtype;
  v_service_name text;
  v_client_name text;
  v_due_text text;
  v_subject text;
  v_body text;
  v_action_url text;
  v_count integer := 0;
begin
  for v_row in
    select mr.id, mr.appointment_id, mr.client_id, mr.service_id, mr.due_date
    from public.maintenance_reminders mr
    where mr.status = 'scheduled'
      and mr.due_date <= v_today
    order by mr.due_date asc, mr.created_at asc
    for update skip locked
  loop
    -- Cliente ja possui novo agendamento confirmado futuro para o mesmo servico.
    if exists (
      select 1
      from public.appointments a
      where a.client_id = v_row.client_id
        and a.service_id = v_row.service_id
        and a.status = 'confirmed'
        and a.deleted_at is null
        and a.appointment_date >= v_today
        and a.id <> v_row.appointment_id
    ) then
      update public.maintenance_reminders
         set status = 'booked'
       where id = v_row.id;
      continue;
    end if;

    select * into v_profile from public.profiles p where p.id = v_row.client_id;
    v_client_name := coalesce(nullif(btrim(v_profile.full_name), ''), 'Cliente');

    select nullif(btrim(s.name), '') into v_service_name
    from public.services s where s.id = v_row.service_id;
    v_service_name := coalesce(v_service_name, 'Atendimento');

    v_due_text := to_char(v_row.due_date, 'DD/MM/YYYY');
    v_subject := 'Hora de cuidar das unhas: ' || v_service_name;
    v_body := 'Ola, ' || v_client_name || '! Ja passou o tempo do seu ultimo atendimento de '
      || v_service_name || '. Programe sua manutencao para manter o resultado bonito e saudavel.';
    v_action_url := '/agendar?servico=' || v_row.service_id::text
      || chr(38) || 'origem=manutencao';

    insert into public.gmail_push_bot_queue (
      bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
      subject, email_body_text, push_title, push_body, push_category,
      action_url, payload
    ) values (
      'maintenance_reminder', 'client_user', v_row.client_id,
      nullif(lower(btrim(coalesce(v_profile.email, ''))), ''),
      v_client_name,
      v_subject,
      v_body,
      'Manutencao de ' || v_service_name,
      left('Ola, ' || v_client_name || '! Agende sua manutencao de ' || v_service_name || '.', 300),
      'reminders',
      v_action_url,
      jsonb_build_object(
        'maintenance_reminder_id', v_row.id,
        'appointment_id', v_row.appointment_id,
        'service_id', v_row.service_id,
        'due_date', v_row.due_date
      )
    );

    update public.maintenance_reminders
       set status = 'queued'
     where id = v_row.id;

    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$function$;

revoke all on function public.sync_and_enqueue_maintenance_reminders()
  from public, anon;
grant execute on function public.sync_and_enqueue_maintenance_reminders()
  to authenticated, service_role;

comment on function public.sync_and_enqueue_maintenance_reminders() is
  'Marca lembretes como booked quando a cliente ja reagendou e enfileira maintenance_reminder para os vencidos. Retorna a quantidade enfileirada.';

-- ============================================================================
-- 2. CONFIRMACAO DE PRESENCA RAPIDA NO LEMBRETE DE 24 HORAS
-- ============================================================================

alter table public.appointments
  add column if not exists attendance_status text not null default 'pending';
alter table public.appointments
  add column if not exists attendance_confirmed_at timestamptz;
alter table public.appointments
  add column if not exists attendance_token_hash text;
alter table public.appointments
  add column if not exists reminder_24h_sent_at timestamptz;

alter table public.appointments
  drop constraint if exists appointments_attendance_status_check;
alter table public.appointments
  add constraint appointments_attendance_status_check
  check (attendance_status in ('pending', 'confirmed_by_client', 'reschedule_requested'));

create index if not exists appointments_reminder_24h_pending_idx
  on public.appointments (appointment_date, start_time)
  where status = 'confirmed' and reminder_24h_sent_at is null;

comment on column public.appointments.attendance_status is
  'Resposta rapida da cliente ao lembrete de 24h: pending, confirmed_by_client ou reschedule_requested.';
comment on column public.appointments.attendance_token_hash is
  'Hash SHA-256 do token de 1 clique enviado no e-mail e Push de 24h. Nunca guardar o token em texto puro.';

-- Resposta da cliente ao lembrete de 24h.
create or replace function public.client_respond_attendance_confirmation(
  p_appointment_id uuid,
  p_action text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_action text := lower(btrim(coalesce(p_action, '')));
  v_appt public.appointments%rowtype;
  v_profile public.profiles%rowtype;
  v_service_name text;
  v_date_text text;
  v_time_text text;
  v_event_type text;
  v_title text;
  v_message text;
  v_queue_subject text;
  v_queue_body text;
begin
  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'unauthenticated',
      'message', 'E necessario estar autenticado.');
  end if;

  if v_action not in ('confirm', 'request_reschedule') then
    return jsonb_build_object('ok', false, 'code', 'invalid_action',
      'message', 'Acao invalida. Use confirm ou request_reschedule.');
  end if;

  select * into v_appt
  from public.appointments a
  where a.id = p_appointment_id
    and a.client_id = v_actor
    and a.deleted_at is null
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found',
      'message', 'Agendamento nao encontrado para esta cliente.');
  end if;

  if v_appt.status <> 'confirmed' then
    return jsonb_build_object('ok', false, 'code', 'invalid_status',
      'message', 'Somente agendamentos confirmados aceitam resposta de presenca.');
  end if;

  select * into v_profile from public.profiles p where p.id = v_actor;
  v_service_name := coalesce(
    nullif(btrim(v_appt.service_snapshot_name), ''),
    nullif(btrim(v_appt.service_name), ''),
    'Atendimento'
  );
  v_date_text := to_char(coalesce(v_appt.appointment_date, v_appt.scheduled_date), 'DD/MM/YYYY');
  v_time_text := to_char(v_appt.start_time, 'HH24:MI');

  if v_action = 'confirm' then
    update public.appointments a
       set attendance_status = 'confirmed_by_client',
           attendance_confirmed_at = now(),
           updated_at = now()
     where a.id = v_appt.id;

    insert into public.appointment_status_history (
      appointment_id, old_status, new_status, changed_by, reason
    ) values (
      v_appt.id, v_appt.status, v_appt.status, v_actor,
      'Presenca confirmada pela cliente no lembrete de 24h'
    );

    v_event_type := 'attendance_confirmed_by_client';
    v_title := 'Presenca confirmada pela cliente';
    v_message := coalesce(nullif(btrim(v_profile.full_name), ''), 'Cliente')
      || ' confirmou presenca no atendimento de ' || v_service_name
      || ' em ' || v_date_text || ' as ' || v_time_text || '.';
    v_queue_subject := v_title;
    v_queue_body := v_message;

    insert into public.notification_events (
      recipient_role, event_type, title, message, metadata
    ) values (
      'admin', v_event_type, v_title, v_message,
      jsonb_build_object(
        'appointment_id', v_appt.id,
        'booking_code', v_appt.booking_code,
        'client_id', v_actor,
        'attendance_status', 'confirmed_by_client',
        'confirmed_at', now()
      )
    );

    insert into public.gmail_push_bot_queue (
      bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
      subject, email_body_text, push_title, push_body, push_category,
      action_url, payload
    ) values (
      'appointment_reminder', 'admin_only', null, null, null,
      v_queue_subject, v_queue_body,
      v_queue_subject, left(v_queue_body, 300), 'general',
      '/meus-agendamentos',
      jsonb_build_object(
        'event_type', v_event_type,
        'appointment_id', v_appt.id,
        'booking_code', v_appt.booking_code,
        'client_id', v_actor,
        'attendance_status', 'confirmed_by_client'
      )
    );

    return jsonb_build_object(
      'ok', true,
      'appointment_id', v_appt.id,
      'attendance_status', 'confirmed_by_client',
      'attendance_confirmed_at', now(),
      'redirect_to_reschedule', false
    );
  end if;

  -- request_reschedule
  update public.appointments a
     set attendance_status = 'reschedule_requested',
         updated_at = now()
   where a.id = v_appt.id;

  v_event_type := 'attendance_reschedule_requested_by_client';
  v_title := 'Cliente pediu reagendamento';
  v_message := coalesce(nullif(btrim(v_profile.full_name), ''), 'Cliente')
    || ' pediu reagendamento para o atendimento de ' || v_service_name
    || ' em ' || v_date_text || ' as ' || v_time_text || '.';
  v_queue_subject := v_title;
  v_queue_body := v_message;

  insert into public.notification_events (
    recipient_role, event_type, title, message, metadata
  ) values (
    'admin', v_event_type, v_title, v_message,
    jsonb_build_object(
      'appointment_id', v_appt.id,
      'booking_code', v_appt.booking_code,
      'client_id', v_actor,
      'attendance_status', 'reschedule_requested'
    )
  );

  insert into public.gmail_push_bot_queue (
    bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
    subject, email_body_text, push_title, push_body, push_category,
    action_url, payload
  ) values (
    'appointment_reminder', 'admin_only', null, null, null,
    v_queue_subject, v_queue_body,
    v_queue_subject, left(v_queue_body, 300), 'general',
    '/meus-agendamentos',
    jsonb_build_object(
      'event_type', v_event_type,
      'appointment_id', v_appt.id,
      'booking_code', v_appt.booking_code,
      'client_id', v_actor,
      'attendance_status', 'reschedule_requested'
    )
  );

  return jsonb_build_object(
    'ok', true,
    'appointment_id', v_appt.id,
    'attendance_status', 'reschedule_requested',
    'redirect_to_reschedule', true
  );
end;
$function$;

revoke all on function public.client_respond_attendance_confirmation(uuid, text)
  from public, anon;
grant execute on function public.client_respond_attendance_confirmation(uuid, text)
  to authenticated, service_role;

comment on function public.client_respond_attendance_confirmation(uuid, text) is
  'Cliente confirma presenca ou pede reagendamento em agendamento confirmado proprio. Notifica o admin por notification_events e pela fila Gmail + Push.';

-- Encontra agendamentos confirmados nas proximas 24h e enfileira o lembrete.
create or replace function public.sync_and_enqueue_24h_reminders()
returns integer
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_row record;
  v_profile public.profiles%rowtype;
  v_client_name text;
  v_service_name text;
  v_date_text text;
  v_time_text text;
  v_action_url text;
  v_subject text;
  v_body text;
  v_count integer := 0;
begin
  for v_row in
    select
      a.id, a.client_id, a.appointment_date, a.start_time, a.service_id,
      coalesce(
        nullif(btrim(a.service_snapshot_name), ''),
        nullif(btrim(a.service_name), ''),
        nullif(btrim(s.name), ''),
        'Atendimento'
      ) as service_name
    from public.appointments a
    left join public.services s on s.id = a.service_id
    where a.status = 'confirmed'
      and a.client_id is not null
      and a.deleted_at is null
      and a.reminder_24h_sent_at is null
      and ((a.appointment_date + a.start_time) at time zone 'America/Porto_Velho') > now()
      and ((a.appointment_date + a.start_time) at time zone 'America/Porto_Velho') <= now() + interval '24 hours'
    order by a.appointment_date asc, a.start_time asc
    for update of a skip locked
  loop
    select * into v_profile from public.profiles p where p.id = v_row.client_id;
    v_client_name := coalesce(nullif(btrim(v_profile.full_name), ''), 'Cliente');
    v_service_name := v_row.service_name;
    v_date_text := to_char(v_row.appointment_date, 'DD/MM/YYYY');
    v_time_text := to_char(v_row.start_time, 'HH24:MI');

    v_action_url := '/meus-agendamentos?confirmar=' || v_row.id::text;
    v_subject := 'Confirme sua presenca: ' || v_service_name || ' em ' || v_date_text;
    v_body := 'Ola, ' || v_client_name || '! Seu atendimento de ' || v_service_name
      || ' esta marcado para ' || v_date_text || ' as ' || v_time_text
      || '. Confirme sua presenca ou peca reagendamento pelo portal.';

    update public.appointments a
       set reminder_24h_sent_at = now()
     where a.id = v_row.id;

    insert into public.gmail_push_bot_queue (
      bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
      subject, email_body_text, push_title, push_body, push_category,
      action_url, payload
    ) values (
      'attendance_confirmation_24h', 'client_user', v_row.client_id,
      nullif(lower(btrim(coalesce(v_profile.email, ''))), ''),
      v_client_name,
      v_subject,
      v_body,
      'Confirme sua presenca',
      left(v_body, 300),
      'reminders',
      v_action_url,
      jsonb_build_object(
        'appointment_id', v_row.id,
        'service_id', v_row.service_id,
        'appointment_date', v_row.appointment_date,
        'start_time', v_row.start_time
      )
    );

    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$function$;

revoke all on function public.sync_and_enqueue_24h_reminders()
  from public, anon;
grant execute on function public.sync_and_enqueue_24h_reminders()
  to authenticated, service_role;

comment on function public.sync_and_enqueue_24h_reminders() is
  'Marca reminder_24h_sent_at e enfileira attendance_confirmation_24h para agendamentos confirmados nas proximas 24h. Retorna a quantidade enfileirada.';

-- ============================================================================
-- 3. LISTA DE ESPERA INTELIGENTE
-- ============================================================================

create table if not exists public.waitlist_entries (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.profiles (id) on delete cascade,
  service_id uuid not null references public.services (id) on delete cascade,
  desired_date date not null,
  desired_period text not null default 'any'
    check (desired_period in ('any', 'morning', 'afternoon', 'night')),
  status text not null default 'waiting'
    check (status in ('waiting', 'notified', 'booked', 'expired', 'cancelled')),
  notified_at timestamptz,
  created_at timestamptz not null default now(),
  unique (client_id, service_id, desired_date)
);

create index if not exists waitlist_entries_date_status_idx
  on public.waitlist_entries (desired_date, status);
create index if not exists waitlist_entries_client_idx
  on public.waitlist_entries (client_id, created_at desc);

comment on table public.waitlist_entries is
  'Lista de espera por vaga liberada. Cliente gerencia apenas as proprias entradas; owner/admin veem e gerenciam todas.';

alter table public.waitlist_entries enable row level security;

revoke all on table public.waitlist_entries from public, anon, authenticated;
grant select, insert, update, delete on table public.waitlist_entries to authenticated;
grant all on table public.waitlist_entries to service_role;

drop policy if exists waitlist_entries_select_own_or_admin on public.waitlist_entries;
create policy waitlist_entries_select_own_or_admin
  on public.waitlist_entries for select
  to authenticated
  using (client_id = (select auth.uid()) or public.is_admin_or_owner());

drop policy if exists waitlist_entries_insert_own_or_admin on public.waitlist_entries;
create policy waitlist_entries_insert_own_or_admin
  on public.waitlist_entries for insert
  to authenticated
  with check (client_id = (select auth.uid()) or public.is_admin_or_owner());

drop policy if exists waitlist_entries_update_own_or_admin on public.waitlist_entries;
create policy waitlist_entries_update_own_or_admin
  on public.waitlist_entries for update
  to authenticated
  using (client_id = (select auth.uid()) or public.is_admin_or_owner())
  with check (client_id = (select auth.uid()) or public.is_admin_or_owner());

drop policy if exists waitlist_entries_delete_own_or_admin on public.waitlist_entries;
create policy waitlist_entries_delete_own_or_admin
  on public.waitlist_entries for delete
  to authenticated
  using (client_id = (select auth.uid()) or public.is_admin_or_owner());

-- Entrar na lista de espera.
create or replace function public.join_waitlist(
  p_service_id uuid,
  p_desired_date date,
  p_desired_period text default 'any'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_period text := lower(btrim(coalesce(nullif(p_desired_period, ''), 'any')));
  v_today date := (now() at time zone 'America/Porto_Velho')::date;
  v_row public.waitlist_entries%rowtype;
begin
  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'unauthenticated',
      'message', 'E necessario estar autenticado.');
  end if;

  if p_service_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters',
      'message', 'Informe o servico desejado.');
  end if;

  if not exists (select 1 from public.services s where s.id = p_service_id) then
    return jsonb_build_object('ok', false, 'code', 'not_found',
      'message', 'Servico nao encontrado.');
  end if;

  if p_desired_date is null or p_desired_date < v_today then
    return jsonb_build_object('ok', false, 'code', 'invalid_date',
      'message', 'Informe uma data valida a partir de hoje.');
  end if;

  if v_period not in ('any', 'morning', 'afternoon', 'night') then
    return jsonb_build_object('ok', false, 'code', 'invalid_period',
      'message', 'Periodo invalido. Use any, morning, afternoon ou night.');
  end if;

  insert into public.waitlist_entries (
    client_id, service_id, desired_date, desired_period, status, notified_at
  ) values (
    v_actor, p_service_id, p_desired_date, v_period, 'waiting', null
  )
  on conflict (client_id, service_id, desired_date) do update
    set desired_period = excluded.desired_period,
        status = 'waiting',
        notified_at = null
  returning * into v_row;

  return jsonb_build_object(
    'ok', true,
    'id', v_row.id,
    'client_id', v_row.client_id,
    'service_id', v_row.service_id,
    'desired_date', v_row.desired_date,
    'desired_period', v_row.desired_period,
    'status', v_row.status,
    'created_at', v_row.created_at
  );
end;
$function$;

revoke all on function public.join_waitlist(uuid, date, text)
  from public, anon;
grant execute on function public.join_waitlist(uuid, date, text)
  to authenticated, service_role;

-- Sair da lista de espera (cancelamento pelo cliente ou admin).
create or replace function public.leave_waitlist(p_waitlist_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_updated integer := 0;
begin
  if v_actor is null or p_waitlist_id is null then
    return false;
  end if;

  update public.waitlist_entries w
     set status = 'cancelled'
   where w.id = p_waitlist_id
     and (w.client_id = v_actor or public.is_admin_or_owner())
     and w.status in ('waiting', 'notified');

  get diagnostics v_updated = row_count;
  return v_updated > 0;
end;
$function$;

revoke all on function public.leave_waitlist(uuid)
  from public, anon;
grant execute on function public.leave_waitlist(uuid)
  to authenticated, service_role;

-- Avisa clientes da lista de espera quando uma vaga e liberada.
create or replace function public.notify_waitlist_on_slot_release(
  p_date date,
  p_period text default null
)
returns integer
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_period text := nullif(lower(btrim(coalesce(p_period, ''))), '');
  v_row record;
  v_profile public.profiles%rowtype;
  v_client_name text;
  v_service_name text;
  v_date_text text;
  v_action_url text;
  v_subject text;
  v_body text;
  v_count integer := 0;
begin
  -- Chamada de usuario final so e permitida para owner/admin. Trigger e cron
  -- (service_role) rodam com auth.uid() nulo.
  if auth.uid() is not null and not public.is_admin_or_owner() then
    raise exception 'FORBIDDEN: apenas owner ou admin podem avisar a lista de espera.'
      using errcode = '42501';
  end if;

  if p_date is null then
    raise exception 'Informe a data da vaga liberada.' using errcode = '22023';
  end if;

  if v_period is not null and v_period not in ('morning', 'afternoon', 'night') then
    raise exception 'Periodo invalido. Use morning, afternoon ou night.' using errcode = '22023';
  end if;

  v_date_text := to_char(p_date, 'DD/MM/YYYY');

  for v_row in
    select w.id, w.client_id, w.service_id
    from public.waitlist_entries w
    where w.desired_date = p_date
      and w.status = 'waiting'
      and (w.desired_period = 'any' or v_period is null or w.desired_period = v_period)
    order by w.created_at asc
    for update skip locked
  loop
    select * into v_profile from public.profiles p where p.id = v_row.client_id;
    v_client_name := coalesce(nullif(btrim(v_profile.full_name), ''), 'Cliente');

    select nullif(btrim(s.name), '') into v_service_name
    from public.services s where s.id = v_row.service_id;
    v_service_name := coalesce(v_service_name, 'Atendimento');

    v_action_url := '/agendar?data=' || to_char(p_date, 'YYYY-MM-DD')
      || chr(38) || 'servico=' || v_row.service_id::text;
    v_subject := 'Vaga liberada para ' || v_service_name;
    v_body := 'Ola, ' || v_client_name || '! Abriu uma vaga para ' || v_service_name
      || ' no dia ' || v_date_text || '. Garanta seu horario pelo portal.';

    insert into public.gmail_push_bot_queue (
      bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
      subject, email_body_text, push_title, push_body, push_category,
      action_url, payload
    ) values (
      'waitlist_slot_opened', 'client_user', v_row.client_id,
      nullif(lower(btrim(coalesce(v_profile.email, ''))), ''),
      v_client_name,
      v_subject,
      v_body,
      'Vaga liberada',
      left(v_body, 300),
      'reminders',
      v_action_url,
      jsonb_build_object(
        'waitlist_id', v_row.id,
        'service_id', v_row.service_id,
        'desired_date', p_date
      )
    );

    update public.waitlist_entries w
       set status = 'notified',
           notified_at = now()
     where w.id = v_row.id;

    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$function$;

revoke all on function public.notify_waitlist_on_slot_release(date, text)
  from public, anon;
grant execute on function public.notify_waitlist_on_slot_release(date, text)
  to authenticated, service_role;

-- Trigger: liberacao de vaga futura avisa a lista de espera.
create or replace function public.trg_appointments_notify_waitlist_on_release()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_today date := (now() at time zone 'America/Porto_Velho')::date;
begin
  if old.status is not distinct from new.status then
    return new;
  end if;

  if old.status = 'confirmed'
     and new.status in ('cancelled_in_time', 'cancelled_by_admin', 'rescheduled', 'cancelled_after_suspension')
     and coalesce(new.appointment_date, new.scheduled_date) >= v_today then
    begin
      perform public.notify_waitlist_on_slot_release(
        coalesce(new.appointment_date, new.scheduled_date),
        new.period
      );
    exception when others then
      raise warning 'Falha ao avisar lista de espera para o agendamento %: %', new.id, sqlerrm;
    end;
  end if;

  return new;
end;
$function$;

drop trigger if exists appointments_notify_waitlist_on_release on public.appointments;
create trigger appointments_notify_waitlist_on_release
  after update of status on public.appointments
  for each row
  execute function public.trg_appointments_notify_waitlist_on_release();

-- ============================================================================
-- 4. FICHA TECNICA POR CLIENTE (CRM — SOMENTE OWNER/ADMIN)
-- ============================================================================

create table if not exists public.client_technical_sheets (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null unique references public.profiles (id) on delete cascade,
  preferred_shape text,
  preferred_gel_brand text,
  preferred_gel_shade text,
  nail_plate_type text,
  allergies_sensitivities text,
  last_service_notes text,
  updated_by uuid references public.profiles (id) on delete set null,
  updated_at timestamptz not null default now()
);

comment on table public.client_technical_sheets is
  'Ficha tecnica de unhas por cliente. Acesso 100% restrito a owner/admin; invisivel para clientes.';

drop trigger if exists client_technical_sheets_set_updated_at on public.client_technical_sheets;
create trigger client_technical_sheets_set_updated_at
  before update on public.client_technical_sheets
  for each row execute function public.set_updated_at();

alter table public.client_technical_sheets enable row level security;

revoke all on table public.client_technical_sheets from public, anon, authenticated;
grant select, insert, update, delete on table public.client_technical_sheets to authenticated;
grant all on table public.client_technical_sheets to service_role;

drop policy if exists client_technical_sheets_admin_select on public.client_technical_sheets;
create policy client_technical_sheets_admin_select
  on public.client_technical_sheets for select
  to authenticated
  using (public.is_admin_or_owner());

drop policy if exists client_technical_sheets_admin_insert on public.client_technical_sheets;
create policy client_technical_sheets_admin_insert
  on public.client_technical_sheets for insert
  to authenticated
  with check (public.is_admin_or_owner());

drop policy if exists client_technical_sheets_admin_update on public.client_technical_sheets;
create policy client_technical_sheets_admin_update
  on public.client_technical_sheets for update
  to authenticated
  using (public.is_admin_or_owner())
  with check (public.is_admin_or_owner());

drop policy if exists client_technical_sheets_admin_delete on public.client_technical_sheets;
create policy client_technical_sheets_admin_delete
  on public.client_technical_sheets for delete
  to authenticated
  using (public.is_admin_or_owner());

create or replace function public.admin_upsert_client_technical_sheet(
  p_client_id uuid,
  p_data jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_row public.client_technical_sheets%rowtype;
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden',
      'message', 'Apenas owner ou admin podem editar a ficha tecnica.');
  end if;

  if p_client_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters',
      'message', 'Informe a cliente.');
  end if;

  if not exists (select 1 from public.profiles p where p.id = p_client_id) then
    return jsonb_build_object('ok', false, 'code', 'not_found',
      'message', 'Cliente nao encontrada.');
  end if;

  if p_data is null or jsonb_typeof(p_data) <> 'object' then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters',
      'message', 'Envie um objeto JSON com os dados da ficha.');
  end if;

  insert into public.client_technical_sheets (
    client_id, preferred_shape, preferred_gel_brand, preferred_gel_shade,
    nail_plate_type, allergies_sensitivities, last_service_notes,
    updated_by, updated_at
  ) values (
    p_client_id,
    nullif(btrim(coalesce(p_data->>'preferred_shape', '')), ''),
    nullif(btrim(coalesce(p_data->>'preferred_gel_brand', '')), ''),
    nullif(btrim(coalesce(p_data->>'preferred_gel_shade', '')), ''),
    nullif(btrim(coalesce(p_data->>'nail_plate_type', '')), ''),
    nullif(btrim(coalesce(p_data->>'allergies_sensitivities', '')), ''),
    nullif(btrim(coalesce(p_data->>'last_service_notes', '')), ''),
    v_actor,
    now()
  )
  on conflict (client_id) do update
    set preferred_shape = case when p_data ? 'preferred_shape'
          then nullif(btrim(coalesce(p_data->>'preferred_shape', '')), '')
          else public.client_technical_sheets.preferred_shape end,
        preferred_gel_brand = case when p_data ? 'preferred_gel_brand'
          then nullif(btrim(coalesce(p_data->>'preferred_gel_brand', '')), '')
          else public.client_technical_sheets.preferred_gel_brand end,
        preferred_gel_shade = case when p_data ? 'preferred_gel_shade'
          then nullif(btrim(coalesce(p_data->>'preferred_gel_shade', '')), '')
          else public.client_technical_sheets.preferred_gel_shade end,
        nail_plate_type = case when p_data ? 'nail_plate_type'
          then nullif(btrim(coalesce(p_data->>'nail_plate_type', '')), '')
          else public.client_technical_sheets.nail_plate_type end,
        allergies_sensitivities = case when p_data ? 'allergies_sensitivities'
          then nullif(btrim(coalesce(p_data->>'allergies_sensitivities', '')), '')
          else public.client_technical_sheets.allergies_sensitivities end,
        last_service_notes = case when p_data ? 'last_service_notes'
          then nullif(btrim(coalesce(p_data->>'last_service_notes', '')), '')
          else public.client_technical_sheets.last_service_notes end,
        updated_by = v_actor,
        updated_at = now()
  returning * into v_row;

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'client_technical_sheet_upserted',
    'client_technical_sheets',
    jsonb_build_object('client_id', p_client_id, 'sheet_id', v_row.id)
  );

  return jsonb_build_object(
    'ok', true,
    'id', v_row.id,
    'client_id', v_row.client_id,
    'preferred_shape', v_row.preferred_shape,
    'preferred_gel_brand', v_row.preferred_gel_brand,
    'preferred_gel_shade', v_row.preferred_gel_shade,
    'nail_plate_type', v_row.nail_plate_type,
    'allergies_sensitivities', v_row.allergies_sensitivities,
    'last_service_notes', v_row.last_service_notes,
    'updated_by', v_row.updated_by,
    'updated_at', v_row.updated_at
  );
end;
$function$;

revoke all on function public.admin_upsert_client_technical_sheet(uuid, jsonb)
  from public, anon;
grant execute on function public.admin_upsert_client_technical_sheet(uuid, jsonb)
  to authenticated, service_role;

-- ============================================================================
-- 5. GRADE SEMANAL/DIARIA E TAXA DE OCUPACAO
-- ============================================================================

create or replace function public.admin_get_agenda_grid(
  p_start_date date,
  p_end_date date
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_day date;
  v_days jsonb := '[]'::jsonb;
  v_avail jsonb;
  v_blocks jsonb;
  v_appts jsonb;
  v_wait_count integer;
  v_avail_minutes integer;
  v_occupied_minutes integer;
  v_occupancy numeric;
begin
  if not public.is_admin_or_owner() then
    raise exception using errcode = '42501',
      message = 'FORBIDDEN: apenas owner ou admin podem ver a grade da agenda.';
  end if;

  if p_start_date is null or p_end_date is null or p_end_date < p_start_date then
    raise exception 'INVALID_PERIOD' using errcode = '22023',
      message = 'Informe um periodo valido (data inicial menor ou igual a final).';
  end if;

  if p_end_date - p_start_date > 92 then
    raise exception 'INVALID_PERIOD' using errcode = '22023',
      message = 'O intervalo maximo da grade e de 92 dias.';
  end if;

  v_day := p_start_date;

  while v_day <= p_end_date loop
    select coalesce(
             jsonb_agg(
               jsonb_build_object(
                 'id', ap.id,
                 'period_name', ap.period_name,
                 'start_time', to_char(ap.start_time, 'HH24:MI'),
                 'end_time', to_char(ap.end_time, 'HH24:MI')
               ) order by ap.start_time
             ),
             '[]'::jsonb
           )
      into v_avail
    from public.availability_periods ap
    where ap.day_of_week = extract(dow from v_day)::integer
      and ap.is_active = true;

    select coalesce(
             jsonb_agg(
               jsonb_build_object(
                 'id', b.id,
                 'block_type', b.block_type,
                 'start_date', b.start_date,
                 'end_date', b.end_date,
                 'period_name', b.period_name,
                 'start_time', case when b.start_time is not null then to_char(b.start_time, 'HH24:MI') end,
                 'end_time', case when b.end_time is not null then to_char(b.end_time, 'HH24:MI') end,
                 'reason', b.reason
               ) order by b.start_date, b.start_time
             ),
             '[]'::jsonb
           )
      into v_blocks
    from public.blocked_times b
    where v_day between b.start_date and b.end_date;

    select coalesce(
             jsonb_agg(
               jsonb_build_object(
                 'id', a.id,
                 'booking_code', a.booking_code,
                 'status', a.status,
                 'attendance_status', a.attendance_status,
                 'attendance_confirmed_at', a.attendance_confirmed_at,
                 'period', a.period,
                 'start_time', to_char(a.start_time, 'HH24:MI'),
                 'end_time', to_char(a.end_time, 'HH24:MI'),
                 'duration_minutes', a.duration_minutes,
                 'price', coalesce(a.price_snapshot, a.price),
                 'payment_status', a.payment_status,
                 'client_type', case
                   when a.client_id is not null then 'registered'
                   when a.pre_registered_client_id is not null then 'pre_registered'
                   else 'unknown'
                 end,
                 'client_id', a.client_id,
                 'pre_registered_client_id', a.pre_registered_client_id,
                 'client_name', coalesce(
                   nullif(btrim(p.full_name), ''),
                   nullif(btrim(pc.first_name), ''),
                   'Cliente'
                 ),
                 'client_phone', coalesce(nullif(btrim(p.phone), ''), nullif(btrim(pc.phone), '')),
                 'client_email', nullif(lower(btrim(coalesce(p.email, ''))), ''),
                 'service_id', a.service_id,
                 'service_name', coalesce(
                   nullif(btrim(a.service_snapshot_name), ''),
                   nullif(btrim(a.service_name), ''),
                   nullif(btrim(s.name), ''),
                   'Atendimento'
                 )
               ) order by a.start_time, a.created_at
             ),
             '[]'::jsonb
           )
      into v_appts
    from public.appointments a
    left join public.profiles p on p.id = a.client_id
    left join public.pre_registered_clients pc on pc.id = a.pre_registered_client_id
    left join public.services s on s.id = a.service_id
    where a.appointment_date = v_day
      and a.deleted_at is null;

    select count(*)
      into v_wait_count
    from public.waitlist_entries w
    where w.desired_date = v_day
      and w.status = 'waiting';

    select coalesce(sum(a.duration_minutes), 0)
      into v_occupied_minutes
    from public.appointments a
    where a.appointment_date = v_day
      and a.deleted_at is null
      and a.status in ('confirmed', 'in_progress', 'completed');

    if exists (
      select 1
      from public.blocked_times b
      where v_day between b.start_date and b.end_date
        and b.block_type = 'full_day'
    ) then
      v_avail_minutes := 0;
    else
      select coalesce(sum(
               greatest(0,
                 (extract(epoch from (ap.end_time - ap.start_time)) / 60)::integer
                 - case when exists (
                     select 1 from public.blocked_times b
                     where v_day between b.start_date and b.end_date
                       and b.block_type = 'period'
                       and b.period_name = ap.period_name
                   ) then (extract(epoch from (ap.end_time - ap.start_time)) / 60)::integer
                   else 0 end
                 - coalesce((
                     select sum(greatest(0,
                       (extract(epoch from (
                         least(ap.end_time, b.end_time) - greatest(ap.start_time, b.start_time)
                       )) / 60)::integer))
                     from public.blocked_times b
                     where v_day between b.start_date and b.end_date
                       and b.block_type = 'custom_slot'
                       and b.start_time < ap.end_time
                       and b.end_time > ap.start_time
                   ), 0)
               )
             ), 0)
        into v_avail_minutes
      from public.availability_periods ap
      where ap.day_of_week = extract(dow from v_day)::integer
        and ap.is_active = true;
    end if;

    v_avail_minutes := coalesce(v_avail_minutes, 0);
    v_occupied_minutes := coalesce(v_occupied_minutes, 0);
    v_occupancy := case
      when v_avail_minutes > 0 then round((v_occupied_minutes * 100.0) / v_avail_minutes, 1)
      else 0
    end;

    v_days := v_days || jsonb_build_array(
      jsonb_build_object(
        'date', v_day,
        'day_of_week', extract(dow from v_day)::integer,
        'availability_periods', v_avail,
        'blocked_times', v_blocks,
        'appointments', v_appts,
        'appointments_count', jsonb_array_length(v_appts),
        'waitlist_count', v_wait_count,
        'available_minutes', v_avail_minutes,
        'occupied_minutes', v_occupied_minutes,
        'occupancy_percent', v_occupancy
      )
    );

    v_day := v_day + 1;
  end loop;

  return jsonb_build_object(
    'ok', true,
    'start_date', p_start_date,
    'end_date', p_end_date,
    'days', v_days
  );
end;
$function$;

revoke all on function public.admin_get_agenda_grid(date, date)
  from public, anon;
grant execute on function public.admin_get_agenda_grid(date, date)
  to authenticated, service_role;

comment on function public.admin_get_agenda_grid(date, date) is
  'Grade por dia com periodos de funcionamento, bloqueios, agendamentos, contagem da lista de espera e taxa de ocupacao percentual.';

-- ============================================================================
-- 6. FECHAMENTO MENSAL PARA CONTABILIDADE
-- ============================================================================

create or replace function public.admin_get_monthly_closing(
  p_year integer,
  p_month integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_tz text := 'America/Porto_Velho';
  v_start date;
  v_end date;
  v_services_income numeric := 0;
  v_manual_income numeric := 0;
  v_expenses numeric := 0;
  v_pending numeric := 0;
  v_completed_count integer := 0;
  v_studio_name text;
  v_pix numeric := 0;
  v_cash numeric := 0;
  v_card numeric := 0;
  v_pix_count integer := 0;
  v_cash_count integer := 0;
  v_card_count integer := 0;
  v_expenses_by_category jsonb := '[]'::jsonb;
  v_ledger jsonb := '[]'::jsonb;
begin
  if not public.is_admin_or_owner() then
    raise exception using errcode = '42501',
      message = 'FORBIDDEN: apenas owner ou admin podem gerar o fechamento mensal.';
  end if;

  if p_year is null or p_month is null
     or p_year < 2000 or p_year > 2100
     or p_month < 1 or p_month > 12 then
    raise exception 'INVALID_PERIOD' using errcode = '22023',
      message = 'Informe ano (2000 a 2100) e mes (1 a 12) validos.';
  end if;

  v_start := make_date(p_year, p_month, 1);
  v_end := (v_start + interval '1 month - 1 day')::date;

  select coalesce(nullif(btrim(bs.studio_name), ''), 'Mariane Quintiliano - Nail Designer')
    into v_studio_name
  from public.business_settings bs
  order by bs.updated_at desc
  limit 1;
  v_studio_name := coalesce(v_studio_name, 'Mariane Quintiliano - Nail Designer');

  -- Mesma regra de admin_get_cash_overview: pagamentos pagos + caixa sem payment_id.
  select coalesce(sum(p.amount_paid), 0)
    into v_services_income
  from public.payments p
  where coalesce(p.amount_paid, 0) > 0
    and p.status <> 'refunded'
    and (p.paid_at at time zone v_tz)::date between v_start and v_end;

  select coalesce(sum(c.amount), 0)
    into v_manual_income
  from public.cash_transactions c
  where c.type = 'income'
    and c.payment_id is null
    and c.transaction_date between v_start and v_end;

  select coalesce(sum(c.amount), 0)
    into v_expenses
  from public.cash_transactions c
  where c.type = 'expense'
    and c.transaction_date between v_start and v_end;

  select coalesce(sum(p.amount_pending), 0)
    into v_pending
  from public.payments p
  where p.status = 'pending'
    and p.amount_pending > 0
    and coalesce(p.due_date, (p.paid_at at time zone v_tz)::date) between v_start and v_end;

  select count(*)
    into v_completed_count
  from public.appointments a
  where a.status = 'completed'
    and a.deleted_at is null
    and coalesce(a.appointment_date, a.scheduled_date) between v_start and v_end;

  -- Totais por forma de pagamento (pagamentos de atendimento).
  select
    coalesce(sum(case when p.method = 'pix' then p.amount_paid else 0 end), 0),
    coalesce(sum(case when p.method = 'cash' then p.amount_paid else 0 end), 0),
    coalesce(sum(case when p.method = 'card' then p.amount_paid else 0 end), 0),
    count(*) filter (where p.method = 'pix'),
    count(*) filter (where p.method = 'cash'),
    count(*) filter (where p.method = 'card')
  into v_pix, v_cash, v_card, v_pix_count, v_cash_count, v_card_count
  from public.payments p
  where coalesce(p.amount_paid, 0) > 0
    and p.status <> 'refunded'
    and (p.paid_at at time zone v_tz)::date between v_start and v_end;

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'category', x.category,
               'total', round(x.total, 2),
               'count', x.count
             ) order by x.total desc, x.category
           ),
           '[]'::jsonb
         )
    into v_expenses_by_category
  from (
    select
      coalesce(nullif(btrim(c.category), ''), 'Sem categoria') as category,
      sum(c.amount) as total,
      count(*) as count
    from public.cash_transactions c
    where c.type = 'expense'
      and c.transaction_date between v_start and v_end
    group by 1
  ) x;

  -- Extrato detalhado para CSV e PDF contabil.
  select coalesce(
           jsonb_agg(s.row_json order by s.sort_date asc, s.sort_at asc, s.entry_id asc),
           '[]'::jsonb
         )
    into v_ledger
  from (
    select
      (p.paid_at at time zone v_tz)::date as sort_date,
      coalesce(p.paid_at, now()) as sort_at,
      p.id::text as entry_id,
      jsonb_build_object(
        'row_type', 'service_payment',
        'flow', 'income',
        'entry_id', p.id,
        'date', to_char((p.paid_at at time zone v_tz)::date, 'YYYY-MM-DD'),
        'description', coalesce(
          nullif(btrim(a.service_snapshot_name), ''),
          nullif(btrim(a.service_name), ''),
          'Atendimento'
        ),
        'client_name', coalesce(nullif(btrim(pr.full_name), ''), nullif(btrim(pc.first_name), ''), 'Cliente'),
        'category', 'Atendimento',
        'method', p.method,
        'receipt_code', r.receipt_code,
        'appointment_id', p.appointment_id,
        'payment_id', p.id,
        'amount', round(coalesce(p.amount_paid, 0), 2)
      ) as row_json
    from public.payments p
    left join public.appointments a on a.id = p.appointment_id
    left join public.profiles pr on pr.id = p.client_id
    left join public.pre_registered_clients pc on pc.id = p.pre_client_id
    left join public.payment_receipts r on r.payment_id = p.id
    where coalesce(p.amount_paid, 0) > 0
      and p.status <> 'refunded'
      and (p.paid_at at time zone v_tz)::date between v_start and v_end

    union all

    select
      c.transaction_date as sort_date,
      c.created_at as sort_at,
      c.id::text as entry_id,
      jsonb_build_object(
        'row_type', 'manual_income',
        'flow', 'income',
        'entry_id', c.id,
        'date', to_char(c.transaction_date, 'YYYY-MM-DD'),
        'description', c.description,
        'client_name', null,
        'category', c.category,
        'method', null,
        'receipt_code', null,
        'appointment_id', c.appointment_id,
        'payment_id', null,
        'amount', round(c.amount, 2)
      ) as row_json
    from public.cash_transactions c
    where c.type = 'income'
      and c.payment_id is null
      and c.transaction_date between v_start and v_end

    union all

    select
      c.transaction_date as sort_date,
      c.created_at as sort_at,
      c.id::text as entry_id,
      jsonb_build_object(
        'row_type', 'expense',
        'flow', 'expense',
        'entry_id', c.id,
        'date', to_char(c.transaction_date, 'YYYY-MM-DD'),
        'description', c.description,
        'client_name', null,
        'category', c.category,
        'method', null,
        'receipt_code', null,
        'appointment_id', c.appointment_id,
        'payment_id', null,
        'amount', round(-c.amount, 2)
      ) as row_json
    from public.cash_transactions c
    where c.type = 'expense'
      and c.transaction_date between v_start and v_end
  ) s;

  return jsonb_build_object(
    'ok', true,
    'period_label', to_char(v_start, 'MM/YYYY'),
    'period_start', v_start,
    'period_end', v_end,
    'studio_name', v_studio_name,
    'generated_at', now(),
    'totals', jsonb_build_object(
      'total_income', round(v_services_income + v_manual_income, 2),
      'total_services_income', round(v_services_income, 2),
      'total_manual_income', round(v_manual_income, 2),
      'total_expenses', round(v_expenses, 2),
      'net_profit', round(v_services_income + v_manual_income - v_expenses, 2),
      'total_pending', round(v_pending, 2),
      'appointments_completed_count', v_completed_count
    ),
    'by_payment_method', jsonb_build_array(
      jsonb_build_object('method', 'pix', 'label', 'Pix', 'total', round(v_pix, 2), 'count', v_pix_count),
      jsonb_build_object('method', 'cash', 'label', 'Dinheiro', 'total', round(v_cash, 2), 'count', v_cash_count),
      jsonb_build_object('method', 'card', 'label', 'Cartao', 'total', round(v_card, 2), 'count', v_card_count)
    ),
    'expenses_by_category', v_expenses_by_category,
    'ledger_rows', v_ledger
  );
end;
$function$;

revoke all on function public.admin_get_monthly_closing(integer, integer)
  from public, anon;
grant execute on function public.admin_get_monthly_closing(integer, integer)
  to authenticated, service_role;

comment on function public.admin_get_monthly_closing(integer, integer) is
  'Fechamento mensal contabil: totais, formas de pagamento (Pix, Dinheiro, Cartao), despesas por categoria e extrato detalhado. Usa a mesma regra sem duplicidade de admin_get_cash_overview.';

-- ============================================================================
-- 7. AMPLIACAO DO ROBO GMAIL + PUSH (NOVOS FLUXOS)
-- ============================================================================

alter table public.gmail_push_bot_queue
  drop constraint if exists gmail_push_bot_queue_bot_flow_check;
alter table public.gmail_push_bot_queue
  add constraint gmail_push_bot_queue_bot_flow_check
  check (bot_flow in (
    'first_login_code',
    'admin_login_code',
    'password_reset_code',
    'booking_confirmed',
    'booking_reminder',
    'booking_cancelled',
    'booking_rescheduled',
    'booking_suspended_late',
    'booking_deadline_cancelled',
    'booking_missed_deadline',
    'appointment_reminder',
    'renewal_requested',
    'renewal_decided',
    'direct_message',
    'payment_receipt',
    'account_moderation',
    'maintenance_reminder',
    'attendance_confirmation_24h',
    'waitlist_slot_opened'
  ));

create or replace function public.enqueue_gmail_push_bot_event(
  p_bot_flow text,
  p_target_scope text default 'client_user',
  p_recipient_user_id uuid default null,
  p_recipient_email text default null,
  p_recipient_name text default null,
  p_subject text default null,
  p_email_body_text text default null,
  p_email_body_html text default null,
  p_push_title text default null,
  p_push_body text default null,
  p_push_category text default 'general',
  p_action_url text default null,
  p_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_flow text := lower(btrim(coalesce(p_bot_flow, '')));
  v_scope text := lower(btrim(coalesce(p_target_scope, 'client_user')));
  v_user uuid := p_recipient_user_id;
  v_email text := nullif(lower(btrim(coalesce(p_recipient_email, ''))), '');
  v_name text := nullif(btrim(coalesce(p_recipient_name, '')), '');
  v_profile public.profiles%rowtype;
  v_subject text;
  v_text text;
  v_push_title text;
  v_push_body text;
  v_id uuid;
begin
  if v_flow not in (
    'first_login_code', 'admin_login_code', 'password_reset_code',
    'booking_confirmed', 'booking_reminder', 'booking_cancelled',
    'booking_rescheduled', 'booking_suspended_late', 'booking_deadline_cancelled',
    'booking_missed_deadline', 'appointment_reminder',
    'renewal_requested', 'renewal_decided', 'direct_message',
    'payment_receipt', 'account_moderation',
    'maintenance_reminder', 'attendance_confirmation_24h', 'waitlist_slot_opened'
  ) then
    return jsonb_build_object('ok', false, 'code', 'invalid_bot_flow', 'message', 'Fluxo do robo invalido.');
  end if;

  if v_scope not in ('client_user', 'admin_only', 'both') then
    return jsonb_build_object('ok', false, 'code', 'invalid_target_scope', 'message', 'Escopo de destino invalido.');
  end if;

  if v_actor is not null then
    if not public.is_admin_or_owner() then
      if v_scope <> 'client_user' or v_user is null or v_user <> v_actor then
        return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Sem permissao para enfileirar este evento.');
      end if;
    end if;
  end if;

  if v_user is not null then
    select * into v_profile from public.profiles p where p.id = v_user;
    if found then
      v_email := coalesce(v_email, nullif(lower(btrim(coalesce(v_profile.email, ''))), ''));
      v_name := coalesce(v_name, nullif(btrim(coalesce(v_profile.full_name, '')), ''));
    end if;
  end if;

  v_subject := coalesce(nullif(btrim(coalesce(p_subject, '')), ''), 'Mariane Quintiliano - Nail Designer');
  v_text := coalesce(nullif(btrim(coalesce(p_email_body_text, '')), ''), 'Voce recebeu uma atualizacao na sua conta.');
  v_push_title := coalesce(nullif(btrim(coalesce(p_push_title, '')), ''), v_subject);
  v_push_body := coalesce(nullif(btrim(coalesce(p_push_body, '')), ''), left(v_text, 300));

  insert into public.gmail_push_bot_queue (
    bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
    subject, email_body_text, email_body_html,
    push_title, push_body, push_category, action_url, payload
  ) values (
    v_flow, v_scope, v_user, v_email, v_name,
    v_subject, v_text, nullif(btrim(coalesce(p_email_body_html, '')), ''),
    v_push_title, v_push_body, lower(btrim(coalesce(p_push_category, 'general'))),
    nullif(btrim(coalesce(p_action_url, '')), ''), coalesce(p_payload, '{}'::jsonb)
  ) returning id into v_id;

  return jsonb_build_object(
    'ok', true, 'queue_id', v_id, 'bot_flow', v_flow,
    'target_scope', v_scope, 'recipient_user_id', v_user, 'status', 'queued'
  );
end;
$function$;

revoke all on function public.enqueue_gmail_push_bot_event(text, text, uuid, text, text, text, text, text, text, text, text, text, jsonb)
  from public, anon;
grant execute on function public.enqueue_gmail_push_bot_event(text, text, uuid, text, text, text, text, text, text, text, text, text, jsonb)
  to authenticated, service_role;

comment on function public.enqueue_gmail_push_bot_event(text, text, uuid, text, text, text, text, text, text, text, text, text, jsonb) is
  'Coloca um evento na fila do robô Gmail + Push. Cliente comum só enfileira para si; staff e Service Role enfileiram para qualquer destino.';
