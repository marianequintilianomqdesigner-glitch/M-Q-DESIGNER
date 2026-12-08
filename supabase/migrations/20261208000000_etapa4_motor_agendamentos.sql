-- ============================================================================
-- M&Q DESIGNER — Etapa 4: motor de agendamentos transacional
--
-- Controle de concorrência estrita (pg_advisory_xact_lock), períodos de
-- disponibilidade, bloqueios, histórico de status e notificações internas.
--
-- Projeto: pszsegfwnmbyemmmutqg
-- Replayável: IF NOT EXISTS / OR REPLACE / DROP ... IF EXISTS.
-- Depende de:
--   20261207000000_infra_base_governanca.sql  (business_settings, set_updated_at)
--   20261207010000_etapa1_profiles_auth_rls.sql (profiles, is_owner_or_admin)
--   20261207020000_etapa2_catalogo_servicos_storage.sql (services)
--   20261207030000_etapa3_agendamentos.sql    (appointments)
--
-- Fusos: todas as regras de "agora" usam America/Sao_Paulo.
-- ============================================================================

-- ============================================================================
-- 1. TABELAS OPERACIONAIS
-- ============================================================================

-- 1.1 Períodos de disponibilidade por dia da semana (0 = domingo ... 6 = sábado)
create table if not exists public.availability_periods (
  id uuid primary key default gen_random_uuid(),
  day_of_week integer not null check (day_of_week between 0 and 6),
  period_name text not null check (period_name in ('morning', 'afternoon', 'night')),
  start_time time not null,
  end_time time not null,
  is_active boolean not null default true,
  constraint availability_periods_time_order check (end_time > start_time),
  constraint availability_periods_unique_slot unique (day_of_week, period_name, start_time)
);

-- Semente: replica os turnos de business_settings para todos os dias.
-- Sem registros, o estúdio simplesmente não teria disponibilidade.
insert into public.availability_periods (day_of_week, period_name, start_time, end_time)
select d.day, p.period_name, p.start_time, p.end_time
from generate_series(0, 6) as d(day)
cross join (
  select 'morning'::text as period_name,
         coalesce((select morning_start from public.business_settings order by updated_at desc limit 1), time '09:00') as start_time,
         coalesce((select morning_end   from public.business_settings order by updated_at desc limit 1), time '12:00') as end_time
  union all
  select 'afternoon'::text,
         coalesce((select afternoon_start from public.business_settings order by updated_at desc limit 1), time '13:00'),
         coalesce((select afternoon_end   from public.business_settings order by updated_at desc limit 1), time '18:00')
  union all
  select 'night'::text,
         coalesce((select night_start from public.business_settings order by updated_at desc limit 1), time '19:00'),
         coalesce((select night_end   from public.business_settings order by updated_at desc limit 1), time '21:00')
) p
where not exists (select 1 from public.availability_periods)
  and p.end_time > p.start_time;

-- 1.2 Bloqueios de agenda (dia inteiro, turno ou faixa customizada)
create table if not exists public.blocked_times (
  id uuid primary key default gen_random_uuid(),
  block_type text not null check (block_type in ('full_day', 'period', 'custom_slot')),
  start_date date not null,
  end_date date not null,
  period_name text check (period_name in ('morning', 'afternoon', 'night')),
  start_time time,
  end_time time,
  reason text,
  created_by uuid references public.profiles (id) on delete set null,
  constraint blocked_times_date_order check (end_date >= start_date),
  constraint blocked_times_shape check (
    (block_type = 'full_day'
      and period_name is null and start_time is null and end_time is null)
    or (block_type = 'period'
      and period_name is not null and start_time is null and end_time is null)
    or (block_type = 'custom_slot'
      and period_name is null and start_time is not null and end_time is not null
      and end_time > start_time)
  ),
  constraint blocked_times_reason_length check (reason is null or char_length(reason) <= 500)
);

-- 1.3 Colunas do motor na tabela appointments (mantém compatibilidade com a
--     Etapa 3 / API existente: appointment_date <-> scheduled_date e
--     price_snapshot <-> price são sincronizados por trigger).
alter table public.appointments
  add column if not exists appointment_date date,
  add column if not exists period text,
  add column if not exists booking_origin text not null default 'standard',
  add column if not exists rescheduled_from_id uuid references public.appointments (id) on delete set null,
  add column if not exists booking_code text,
  add column if not exists price_snapshot numeric(10, 2);

-- Backfill dos registros existentes
update public.appointments
   set appointment_date = scheduled_date
 where appointment_date is null;

update public.appointments
   set price_snapshot = price
 where price_snapshot is null;

update public.appointments
   set booking_code = 'MQ-'
     || to_char(coalesce(created_at, now()) at time zone 'America/Sao_Paulo', 'YYMMDD')
     || '-'
     || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8))
 where booking_code is null;

update public.appointments
   set period = case
     when start_time < time '12:00' then 'morning'
     when start_time < time '18:00' then 'afternoon'
     else 'night'
   end
 where period is null;

alter table public.appointments
  alter column appointment_date set not null,
  alter column period set not null,
  alter column booking_code set not null,
  alter column price_snapshot set not null,
  alter column status set default 'confirmed';

-- Ciclo de vida completo: estados da Etapa 3 permanecem aceitos para não
-- quebrar os endpoints existentes; o motor cria apenas 'confirmed'.
alter table public.appointments
  drop constraint if exists appointments_status_check;

alter table public.appointments
  add constraint appointments_status_check check (
    status in (
      'pending', 'confirmed', 'completed', 'cancelled', 'cancelled_in_time',
      'rescheduled', 'missed_deadline', 'no_show'
    )
  );

alter table public.appointments
  drop constraint if exists appointments_period_check;

alter table public.appointments
  add constraint appointments_period_check check (period in ('morning', 'afternoon', 'night'));

alter table public.appointments
  drop constraint if exists appointments_booking_origin_check;

alter table public.appointments
  add constraint appointments_booking_origin_check check (
    booking_origin in ('standard', 'rescheduled', 'missed_deadline_queue')
  );

create unique index if not exists appointments_booking_code_key
  on public.appointments (booking_code);

create index if not exists appointments_appointment_date_idx
  on public.appointments (appointment_date, status);

create index if not exists appointments_rescheduled_from_idx
  on public.appointments (rescheduled_from_id)
  where rescheduled_from_id is not null;

-- 1.4 Histórico de status (append-only, alimentado por trigger)
create table if not exists public.appointment_status_history (
  id uuid primary key default gen_random_uuid(),
  appointment_id uuid not null references public.appointments (id) on delete cascade,
  old_status text,
  new_status text,
  changed_by uuid references public.profiles (id) on delete set null,
  reason text,
  created_at timestamptz not null default now()
);

create index if not exists appointment_status_history_appointment_idx
  on public.appointment_status_history (appointment_id, created_at desc);

-- 1.5 Eventos de notificação (painel administrativo)
create table if not exists public.notification_events (
  id uuid primary key default gen_random_uuid(),
  recipient_role text not null default 'admin',
  event_type text not null,
  title text not null,
  message text not null,
  metadata jsonb,
  is_read boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists notification_events_unread_idx
  on public.notification_events (recipient_role, is_read, created_at desc);

-- ============================================================================
-- 2. HELPERS
-- ============================================================================

-- Deriva o turno a partir do horário (fallback para bases sem períodos).
create or replace function public.derive_period(p_start_time time)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_start_time < time '12:00' then 'morning'
    when p_start_time < time '18:00' then 'afternoon'
    else 'night'
  end;
$$;

-- Código de reserva legível e único na prática (índice único garante).
create or replace function public.generate_booking_code()
returns text
language sql
volatile
set search_path = ''
as $$
  select 'MQ-'
    || to_char(now() at time zone 'America/Sao_Paulo', 'YYMMDD')
    || '-'
    || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
$$;

-- Mantém as colunas novas e as legadas coerentes em qualquer escrita
-- (inclusive inserts feitos pelos endpoints antigos, que só enviam
-- scheduled_date / price).
create or replace function public.sync_appointment_compat_fields()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.appointment_date := coalesce(new.appointment_date, new.scheduled_date);
    new.scheduled_date := coalesce(new.scheduled_date, new.appointment_date);
    new.price_snapshot := coalesce(new.price_snapshot, new.price);
    new.price := coalesce(new.price, new.price_snapshot);

    if new.period is null then
      new.period := public.derive_period(new.start_time);
    end if;

    if new.booking_origin is null then
      new.booking_origin := 'standard';
    end if;

    if new.booking_code is null then
      new.booking_code := public.generate_booking_code();
    end if;
  else
    if new.appointment_date is distinct from old.appointment_date then
      new.scheduled_date := new.appointment_date;
    elsif new.scheduled_date is distinct from old.scheduled_date then
      new.appointment_date := new.scheduled_date;
    end if;

    if new.price_snapshot is distinct from old.price_snapshot then
      new.price := new.price_snapshot;
    elsif new.price is distinct from old.price then
      new.price_snapshot := new.price;
    end if;

    if new.booking_code is null then
      new.booking_code := old.booking_code;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists appointments_sync_compat_fields on public.appointments;
create trigger appointments_sync_compat_fields
before insert or update on public.appointments
for each row execute function public.sync_appointment_compat_fields();

-- Registra toda transição de status em appointment_status_history.
-- O motivo pode ser injetado na transação via set_config('mq.audit_reason', ...).
create or replace function public.log_appointment_status_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reason text;
begin
  if tg_op = 'UPDATE' and new.status is not distinct from old.status then
    return new;
  end if;

  v_reason := nullif(current_setting('mq.audit_reason', true), '');

  insert into public.appointment_status_history (
    appointment_id, old_status, new_status, changed_by, reason
  ) values (
    new.id,
    case when tg_op = 'INSERT' then null else old.status end,
    new.status,
    auth.uid(),
    v_reason
  );

  return new;
end;
$$;

drop trigger if exists appointments_log_status_change on public.appointments;
create trigger appointments_log_status_change
after insert or update of status on public.appointments
for each row execute function public.log_appointment_status_change();

-- ============================================================================
-- 3. RPC: DISPONIBILIDADE
-- ============================================================================
-- Retorna os intervalos exatos e reserváveis para o serviço na data, já
-- descontando períodos inativos, bloqueios e agendamentos ativos (com buffer).
-- Leitura pública: não expõe PII.
create or replace function public.get_available_slots(
  p_date date,
  p_service_id uuid
)
returns table (
  start_time time,
  end_time time,
  period text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_duration integer;
  v_buffer integer;
  v_allowed text[];
  v_step integer;
  v_dow integer;
  v_now timestamp := now() at time zone 'America/Sao_Paulo';
  v_period text;
  v_period_start time;
  v_period_end time;
  v_cursor time;
  v_end time;
begin
  select
    s.duration_minutes,
    coalesce(s.buffer_minutes, 0),
    s.allowed_periods
  into v_duration, v_buffer, v_allowed
  from public.services s
  where s.id = p_service_id
    and coalesce(s.is_published, true);

  if v_duration is null then
    raise exception 'Serviço não encontrado ou indisponível para agendamento.'
      using errcode = 'P0002';
  end if;

  v_duration := greatest(15, v_duration);
  v_buffer := greatest(0, v_buffer);

  if v_allowed is null or cardinality(v_allowed) = 0 then
    v_allowed := array['morning', 'afternoon', 'night']::text[];
  end if;

  select greatest(15, least(120, coalesce(slot_interval_minutes, 30)))
  into v_step
  from public.business_settings
  order by updated_at desc
  limit 1;

  v_step := coalesce(v_step, 30);

  if p_date < v_now::date then
    return;
  end if;

  v_dow := extract(dow from p_date)::integer;

  for v_period, v_period_start, v_period_end in
    select ap.period_name, ap.start_time, ap.end_time
    from public.availability_periods ap
    where ap.day_of_week = v_dow
      and ap.is_active
      and ap.period_name = any (v_allowed)
    order by ap.start_time
  loop
    -- Bloqueio de dia inteiro ou do turno inteiro
    if exists (
      select 1
      from public.blocked_times b
      where p_date between b.start_date and b.end_date
        and (
          b.block_type = 'full_day'
          or (b.block_type = 'period' and b.period_name = v_period)
        )
    ) then
      continue;
    end if;

    v_cursor := v_period_start;

    -- v_end <= v_cursor significa que o intervalo cruzou a meia-noite (o tipo
    -- time volta para 00:00): o turno acabou e não há mais horário possível.
    while v_cursor < v_period_end loop
      v_end := v_cursor + (v_duration || ' minutes')::interval;

      if v_end <= v_cursor or v_end > v_period_end then
        exit;
      end if;

      -- Hoje: não oferecer horários que já começaram
      if p_date = v_now::date and v_cursor < v_now::time then
        v_cursor := v_cursor + (v_step || ' minutes')::interval;
        continue;
      end if;

      -- Choque com reservas ativas (buffer dos dois lados)
      if exists (
        select 1
        from public.appointments a
        left join public.services svc on svc.id = a.service_id
        where a.appointment_date = p_date
          and a.status in ('pending', 'confirmed', 'completed')
          and v_cursor < (a.end_time + (coalesce(svc.buffer_minutes, 0) || ' minutes')::interval)
          and a.start_time < (v_end + (v_buffer || ' minutes')::interval)
      ) then
        v_cursor := v_cursor + (v_step || ' minutes')::interval;
        continue;
      end if;

      -- Choque com bloqueio de faixa customizada
      if exists (
        select 1
        from public.blocked_times b
        where p_date between b.start_date and b.end_date
          and b.block_type = 'custom_slot'
          and v_cursor < b.end_time
          and b.start_time < v_end
      ) then
        v_cursor := v_cursor + (v_step || ' minutes')::interval;
        continue;
      end if;

      start_time := v_cursor;
      end_time := v_end;
      period := v_period;
      return next;

      v_cursor := v_cursor + (v_step || ' minutes')::interval;
    end loop;
  end loop;
end;
$$;

comment on function public.get_available_slots(date, uuid) is
  'Intervalos reserváveis para o serviço/data após deduzir períodos inativos, bloqueios e agendamentos ativos (respeita buffer e fuso America/Sao_Paulo).';

-- ============================================================================
-- 4. RPC: CRIAÇÃO DE RESERVA COM LOCK
-- ============================================================================
-- Serializa todas as reservas da mesma data com pg_advisory_xact_lock e
-- revalida disponibilidade dentro da transação. Grava notification_events.
create or replace function public.create_appointment(
  p_client_id uuid,
  p_service_id uuid,
  p_appointment_date date,
  p_start_time time,
  p_notes text default null,
  p_booking_origin text default 'standard',
  p_rescheduled_from_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_service public.services%rowtype;
  v_now timestamp := now() at time zone 'America/Sao_Paulo';
  v_end time;
  v_period text;
  v_dow integer;
  v_allowed text[];
  v_origin text := coalesce(nullif(btrim(p_booking_origin), ''), 'standard');
  v_booking_code text;
  v_id uuid;
  v_client_name text;
  v_conflict boolean;
begin
  if p_client_id is null or p_service_id is null
     or p_appointment_date is null or p_start_time is null then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Informe cliente, serviço, data e horário.'
    );
  end if;

  if v_actor is not null and v_actor <> p_client_id
     and not public.is_owner_or_admin() then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'Você só pode agendar para a própria conta.'
    );
  end if;

  if v_origin not in ('standard', 'rescheduled', 'missed_deadline_queue') then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_origin',
      'message', 'Origem de reserva inválida.'
    );
  end if;

  -- LOCK TRANSACIONAL: uma data por vez, sem janela de corrida entre a
  -- checagem de disponibilidade e o INSERT.
  perform pg_advisory_xact_lock(hashtext('mq_appointments:' || p_appointment_date::text));

  if p_appointment_date < v_now::date then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_date',
      'message', 'Não é possível agendar em uma data passada.'
    );
  end if;

  select *
  into v_service
  from public.services s
  where s.id = p_service_id
    and coalesce(s.is_published, true);

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'service_not_found',
      'message', 'Serviço indisponível ou não encontrado.'
    );
  end if;

  v_end := p_start_time + (greatest(15, v_service.duration_minutes) || ' minutes')::interval;

  if v_end <= p_start_time then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_time',
      'message', 'O horário excede o encerramento do dia.'
    );
  end if;

  if p_appointment_date = v_now::date and p_start_time < v_now::time then
    return jsonb_build_object(
      'ok', false, 'code', 'past_time',
      'message', 'Escolha um horário futuro para hoje.'
    );
  end if;

  v_allowed := v_service.allowed_periods;
  if v_allowed is null or cardinality(v_allowed) = 0 then
    v_allowed := array['morning', 'afternoon', 'night']::text[];
  end if;

  v_dow := extract(dow from p_appointment_date)::integer;

  -- O atendimento precisa caber inteiro em um período ativo permitido
  select ap.period_name
  into v_period
  from public.availability_periods ap
  where ap.day_of_week = v_dow
    and ap.is_active
    and ap.period_name = any (v_allowed)
    and p_start_time >= ap.start_time
    and v_end <= ap.end_time
  order by ap.start_time
  limit 1;

  if v_period is null then
    return jsonb_build_object(
      'ok', false, 'code', 'outside_availability',
      'message', 'Horário fora dos períodos de atendimento configurados.'
    );
  end if;

  -- Bloqueios: dia inteiro, o turno do atendimento ou faixa customizada
  if exists (
    select 1
    from public.blocked_times b
    where p_appointment_date between b.start_date and b.end_date
      and (
        b.block_type = 'full_day'
        or (b.block_type = 'period' and b.period_name = v_period)
        or (b.block_type = 'custom_slot'
            and p_start_time < b.end_time and b.start_time < v_end)
      )
  ) then
    return jsonb_build_object(
      'ok', false, 'code', 'blocked',
      'message', 'Este horário está bloqueado na agenda.'
    );
  end if;

  -- Conflito com reservas ativas, considerando buffers
  select exists (
    select 1
    from public.appointments a
    left join public.services svc on svc.id = a.service_id
    where a.appointment_date = p_appointment_date
      and a.status in ('pending', 'confirmed', 'completed')
      and p_start_time < (a.end_time + (coalesce(svc.buffer_minutes, 0) || ' minutes')::interval)
      and a.start_time < (v_end + (coalesce(v_service.buffer_minutes, 0) || ' minutes')::interval)
  ) into v_conflict;

  if v_conflict then
    return jsonb_build_object(
      'ok', false, 'code', 'slot_taken',
      'message', 'Este horário já está reservado. Escolha outro horário disponível.'
    );
  end if;

  v_booking_code := public.generate_booking_code();

  perform set_config('mq.audit_reason', 'Reserva criada pelo motor de agendamentos', true);

  insert into public.appointments (
    client_id, service_id, service_name, price, duration_minutes,
    scheduled_date, start_time, end_time, status, notes,
    appointment_date, period, booking_origin, rescheduled_from_id,
    booking_code, price_snapshot
  ) values (
    p_client_id, v_service.id, v_service.name, v_service.price,
    greatest(15, v_service.duration_minutes),
    p_appointment_date, p_start_time, v_end, 'confirmed',
    nullif(btrim(coalesce(p_notes, '')), ''),
    p_appointment_date, v_period, v_origin, p_rescheduled_from_id,
    v_booking_code, v_service.price
  )
  returning id into v_id;

  select p.full_name into v_client_name
  from public.profiles p
  where p.id = p_client_id;

  insert into public.notification_events (
    recipient_role, event_type, title, message, metadata
  ) values (
    'admin',
    'appointment_created',
    case
      when v_origin = 'missed_deadline_queue' then 'Nova reserva pela fila de reagendamento'
      else 'Nova reserva confirmada'
    end,
    format(
      '%s reservou %s em %s às %s.',
      coalesce(v_client_name, 'Cliente'),
      v_service.name,
      to_char(p_appointment_date, 'DD/MM/YYYY'),
      to_char(p_start_time, 'HH24:MI')
    ),
    jsonb_build_object(
      'appointment_id', v_id,
      'client_id', p_client_id,
      'service_id', v_service.id,
      'booking_origin', v_origin,
      'rescheduled_from_id', p_rescheduled_from_id,
      'booking_code', v_booking_code
    )
  );

  return jsonb_build_object(
    'ok', true,
    'code', 'created',
    'appointment_id', v_id,
    'booking_code', v_booking_code,
    'client_id', p_client_id,
    'service_id', v_service.id,
    'service_name', v_service.name,
    'appointment_date', p_appointment_date,
    'start_time', p_start_time,
    'end_time', v_end,
    'period', v_period,
    'status', 'confirmed',
    'booking_origin', v_origin,
    'rescheduled_from_id', p_rescheduled_from_id,
    'price_snapshot', v_service.price
  );
exception
  when unique_violation then
    return jsonb_build_object(
      'ok', false, 'code', 'slot_taken',
      'message', 'Este horário acabou de ser reservado. Escolha outro horário disponível.'
    );
end;
$$;

comment on function public.create_appointment(uuid, uuid, date, time, text, text, uuid) is
  'Cria reserva confirmada sob pg_advisory_xact_lock por data, revalidando períodos, bloqueios e conflitos; grava notification_events.';

-- ============================================================================
-- 5. RPC: CANCELAMENTO COM PRAZO
-- ============================================================================
-- Dentro do prazo -> 'cancelled_in_time'.
-- Fora do prazo  -> registra 'missed_deadline' e retorna ok=false com
--                   suggest_queue=true (a reserva anterior fica vinculável).
-- A assinatura antiga (2 argumentos) é removida para não deixar duas
-- sobrecargas ambíguas em bases que já rodaram uma versão anterior.
drop function if exists public.cancel_appointment_with_deadline_check(uuid, uuid);

create or replace function public.cancel_appointment_with_deadline_check(
  p_appointment_id uuid,
  p_client_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_appt public.appointments%rowtype;
  v_limit integer;
  v_scheduled timestamptz;
  v_actor uuid := auth.uid();
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  select *
  into v_appt
  from public.appointments a
  where a.id = p_appointment_id
  for update;

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'not_found',
      'message', 'Reserva não encontrada.'
    );
  end if;

  if v_appt.client_id <> p_client_id
     and (v_actor is null or not public.is_owner_or_admin()) then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'Esta reserva não pertence à conta informada.'
    );
  end if;

  if v_appt.status in ('cancelled', 'cancelled_in_time', 'rescheduled', 'missed_deadline') then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_status',
      'message', 'Esta reserva já foi cancelada ou reagendada.',
      'status', v_appt.status
    );
  end if;

  if v_appt.status not in ('pending', 'confirmed') then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_status',
      'message', 'Somente reservas pendentes ou confirmadas podem ser canceladas.',
      'status', v_appt.status
    );
  end if;

  select coalesce(cancellation_limit_hours, 24)
  into v_limit
  from public.business_settings
  order by updated_at desc
  limit 1;

  v_limit := coalesce(v_limit, 24);
  v_scheduled := (v_appt.appointment_date + v_appt.start_time) at time zone 'America/Sao_Paulo';

  if v_scheduled - now() >= make_interval(hours => v_limit) then
    perform set_config(
      'mq.audit_reason',
      coalesce(v_reason, 'Cancelamento dentro do prazo'),
      true
    );

    update public.appointments
       set status = 'cancelled_in_time',
           cancellation_reason = coalesce(v_reason, cancellation_reason, 'Cancelado dentro do prazo')
     where id = v_appt.id;

    insert into public.notification_events (
      recipient_role, event_type, title, message, metadata
    ) values (
      'admin',
      'appointment_cancelled_in_time',
      'Cancelamento dentro do prazo',
      format(
        'A reserva %s de %s foi cancelada com antecedência.',
        v_appt.booking_code,
        to_char(v_appt.appointment_date, 'DD/MM/YYYY')
      ),
      jsonb_build_object(
        'appointment_id', v_appt.id,
        'client_id', v_appt.client_id,
        'booking_code', v_appt.booking_code,
        'cancellation_limit_hours', v_limit
      )
    );

    return jsonb_build_object(
      'ok', true,
      'code', 'cancelled_in_time',
      'appointment_id', v_appt.id,
      'status', 'cancelled_in_time',
      'cancellation_limit_hours', v_limit,
      'hours_before_start', round(extract(epoch from (v_scheduled - now())) / 3600.0, 2),
      'message', 'Reserva cancelada dentro do prazo, sem perda para a cliente.'
    );
  end if;

  -- Prazo expirado: registra a perda do prazo para habilitar a fila.
  perform set_config(
    'mq.audit_reason',
    coalesce(v_reason, 'Cancelamento solicitado após o prazo limite'),
    true
  );

  update public.appointments
     set status = 'missed_deadline',
         cancellation_reason = coalesce(
           v_reason,
           cancellation_reason,
           format('Cancelamento após o prazo limite de %s horas', v_limit)
         )
   where id = v_appt.id;

  insert into public.notification_events (
    recipient_role, event_type, title, message, metadata
  ) values (
    'admin',
    'appointment_missed_deadline',
    'Cancelamento fora do prazo',
    format(
      'A reserva %s de %s foi cancelada fora do prazo limite.',
      v_appt.booking_code,
      to_char(v_appt.appointment_date, 'DD/MM/YYYY')
    ),
    jsonb_build_object(
      'appointment_id', v_appt.id,
      'client_id', v_appt.client_id,
      'booking_code', v_appt.booking_code,
      'cancellation_limit_hours', v_limit,
      'suggested_action', 'book_from_missed_deadline_queue'
    )
  );

  return jsonb_build_object(
    'ok', false,
    'code', 'deadline_expired',
    'appointment_id', v_appt.id,
    'status', 'missed_deadline',
    'cancellation_limit_hours', v_limit,
    'hours_before_start', round(extract(epoch from (v_scheduled - now())) / 3600.0, 2),
    'suggest_queue', true,
    'message', format(
      'O prazo de cancelamento (%s horas de antecedência) já expirou. A reserva foi registrada como perdida; você pode reagendar pela fila de prazo perdido.',
      v_limit
    )
  );
end;
$$;

comment on function public.cancel_appointment_with_deadline_check(uuid, uuid, text) is
  'Cancela dentro do prazo (cancelled_in_time) ou registra missed_deadline e orienta a fila de reagendamento, conforme business_settings.cancellation_limit_hours.';

-- ============================================================================
-- 6. RPC: FILA DE PRAZO PERDIDO
-- ============================================================================
create or replace function public.book_from_missed_deadline_queue(
  p_client_id uuid,
  p_previous_appointment_id uuid,
  p_service_id uuid,
  p_appointment_date date,
  p_start_time time,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prev public.appointments%rowtype;
  v_actor uuid := auth.uid();
  v_result jsonb;
  v_existing uuid;
begin
  if p_client_id is null or p_previous_appointment_id is null
     or p_service_id is null or p_appointment_date is null or p_start_time is null then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Informe cliente, reserva anterior, serviço, data e horário.'
    );
  end if;

  if v_actor is not null and v_actor <> p_client_id
     and not public.is_owner_or_admin() then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'Você só pode reagendar para a própria conta.'
    );
  end if;

  select *
  into v_prev
  from public.appointments a
  where a.id = p_previous_appointment_id
  for update;

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'not_found',
      'message', 'Reserva anterior não encontrada.'
    );
  end if;

  if v_prev.client_id <> p_client_id then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'A reserva anterior não pertence à conta informada.'
    );
  end if;

  -- Serializa a fila por reserva anterior para impedir reagendamento duplo.
  perform pg_advisory_xact_lock(hashtext('mq_queue:' || p_previous_appointment_id::text));

  -- Verifica o vínculo antes do status: após o primeiro reagendamento a
  -- reserva anterior fica 'rescheduled' e a resposta correta é already_rebooked.
  select a.id
  into v_existing
  from public.appointments a
  where a.rescheduled_from_id = p_previous_appointment_id
    and a.status in ('pending', 'confirmed', 'completed')
  limit 1;

  if v_existing is not null then
    return jsonb_build_object(
      'ok', false, 'code', 'already_rebooked',
      'message', 'Esta reserva perdida já foi reagendada.',
      'appointment_id', v_existing
    );
  end if;

  if v_prev.status not in ('missed_deadline', 'cancelled') then
    return jsonb_build_object(
      'ok', false, 'code', 'not_eligible',
      'message', 'Somente reservas canceladas fora do prazo entram na fila de reagendamento.',
      'status', v_prev.status
    );
  end if;

  v_result := public.create_appointment(
    p_client_id,
    p_service_id,
    p_appointment_date,
    p_start_time,
    p_notes,
    'missed_deadline_queue',
    p_previous_appointment_id
  );

  if coalesce((v_result ->> 'ok')::boolean, false) then
    perform set_config('mq.audit_reason', 'Reagendamento pela fila de prazo perdido', true);

    update public.appointments
       set status = 'rescheduled'
     where id = p_previous_appointment_id;

    insert into public.notification_events (
      recipient_role, event_type, title, message, metadata
    ) values (
      'admin',
      'appointment_rebooked_from_queue',
      'Reserva reagendada pela fila',
      format(
        'A cliente reagendou a reserva %s para %s às %s.',
        v_prev.booking_code,
        to_char(p_appointment_date, 'DD/MM/YYYY'),
        to_char(p_start_time, 'HH24:MI')
      ),
      jsonb_build_object(
        'previous_appointment_id', p_previous_appointment_id,
        'previous_booking_code', v_prev.booking_code,
        'new_appointment_id', v_result ->> 'appointment_id',
        'new_booking_code', v_result ->> 'booking_code',
        'client_id', p_client_id
      )
    );
  end if;

  return v_result;
end;
$$;

comment on function public.book_from_missed_deadline_queue(uuid, uuid, uuid, date, time, text) is
  'Formaliza a nova reserva com booking_origin = missed_deadline_queue, vinculando rescheduled_from_id à reserva anterior fora do prazo.';

-- ============================================================================
-- 7. RPC: AGENDAMENTO MANUAL DO PAINEL (staff)
-- ============================================================================
-- Criação e edição feitas pelo painel usam o MESMO lock por data do motor:
-- sem isso, uma reserva manual poderia ser gravada no mesmo horário que uma
-- reserva da cliente feita ao mesmo tempo, porque o endpoint antigo checava
-- conflito fora de qualquer transação.
create or replace function public.admin_upsert_appointment(
  p_appointment_id uuid,
  p_client_id uuid,
  p_service_id uuid,
  p_service_name text,
  p_price numeric,
  p_duration_minutes integer,
  p_appointment_date date,
  p_start_time time,
  p_end_time time default null,
  p_status text default 'confirmed',
  p_notes text default null,
  p_cancellation_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_status text := coalesce(nullif(btrim(p_status), ''), 'confirmed');
  v_end time;
  v_buffer_new integer := 0;
  v_period text;
  v_id uuid := p_appointment_id;
begin
  if v_actor is not null and not public.is_owner_or_admin() then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'Apenas a administração pode gerenciar a agenda.'
    );
  end if;

  if p_client_id is null or p_service_name is null
     or btrim(p_service_name) = '' or char_length(p_service_name) > 140
     or p_appointment_date is null or p_start_time is null
     or p_duration_minutes is null or p_duration_minutes <= 0
     or p_duration_minutes > 720
     or p_price is null or p_price < 0 then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Informe cliente, serviço, valor, duração, data e horário.'
    );
  end if;

  if v_status not in (
    'pending', 'confirmed', 'completed', 'cancelled', 'cancelled_in_time',
    'rescheduled', 'missed_deadline', 'no_show'
  ) then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_status',
      'message', 'Status de agendamento inválido.'
    );
  end if;

  v_end := coalesce(
    p_end_time,
    p_start_time + (p_duration_minutes || ' minutes')::interval
  );

  if v_end <= p_start_time then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_time',
      'message', 'O horário de término deve ser maior que o início.'
    );
  end if;

  if p_service_id is not null then
    select coalesce(buffer_minutes, 0)
    into v_buffer_new
    from public.services
    where id = p_service_id;

    v_buffer_new := coalesce(v_buffer_new, 0);
  end if;

  -- LOCK TRANSACIONAL: mesma chave usada por create_appointment.
  perform pg_advisory_xact_lock(hashtext('mq_appointments:' || p_appointment_date::text));

  if v_id is not null and not exists (
    select 1 from public.appointments a where a.id = v_id
  ) then
    return jsonb_build_object(
      'ok', false, 'code', 'not_found',
      'message', 'Agendamento não encontrado.'
    );
  end if;

  -- Conflito somente quando o status realmente ocupa a agenda.
  if v_status in ('pending', 'confirmed', 'completed') and exists (
    select 1
    from public.appointments a
    left join public.services svc on svc.id = a.service_id
    where a.appointment_date = p_appointment_date
      and a.status in ('pending', 'confirmed', 'completed')
      and (v_id is null or a.id <> v_id)
      and p_start_time < (a.end_time + (coalesce(svc.buffer_minutes, 0) || ' minutes')::interval)
      and a.start_time < (v_end + (v_buffer_new || ' minutes')::interval)
  ) then
    return jsonb_build_object(
      'ok', false, 'code', 'slot_taken',
      'message', 'Já existe um atendimento ativo neste horário. Escolha outro horário.'
    );
  end if;

  v_period := public.derive_period(p_start_time);

  if v_id is null then
    insert into public.appointments (
      client_id, service_id, service_name, price, duration_minutes,
      scheduled_date, start_time, end_time, status, notes,
      appointment_date, period, price_snapshot, cancellation_reason
    ) values (
      p_client_id, p_service_id, btrim(p_service_name), round(p_price, 2),
      p_duration_minutes, p_appointment_date, p_start_time, v_end, v_status,
      nullif(btrim(coalesce(p_notes, '')), ''),
      p_appointment_date, v_period, round(p_price, 2),
      nullif(btrim(coalesce(p_cancellation_reason, '')), '')
    )
    returning id into v_id;
  else
    perform set_config('mq.audit_reason', 'Agendamento editado pelo painel', true);

    update public.appointments
       set client_id = p_client_id,
           service_id = p_service_id,
           service_name = btrim(p_service_name),
           price = round(p_price, 2),
           duration_minutes = p_duration_minutes,
           scheduled_date = p_appointment_date,
           appointment_date = p_appointment_date,
           start_time = p_start_time,
           end_time = v_end,
           period = v_period,
           status = v_status,
           notes = nullif(btrim(coalesce(p_notes, '')), ''),
           cancellation_reason = nullif(btrim(coalesce(p_cancellation_reason, '')), ''),
           price_snapshot = round(p_price, 2)
     where id = v_id;
  end if;

  return jsonb_build_object(
    'ok', true,
    'code', case when p_appointment_id is null then 'created' else 'updated' end,
    'appointment_id', v_id,
    'status', v_status,
    'period', v_period,
    'appointment_date', p_appointment_date,
    'start_time', p_start_time,
    'end_time', v_end
  );
exception
  when unique_violation then
    return jsonb_build_object(
      'ok', false, 'code', 'slot_taken',
      'message', 'Já existe um atendimento ativo neste horário. Escolha outro horário.'
    );
end;
$$;

comment on function public.admin_upsert_appointment(uuid, uuid, uuid, text, numeric, integer, date, time, time, text, text, text) is
  'Cria ou edita agendamento pelo painel sob pg_advisory_xact_lock por data, com a mesma revalidação de conflito do motor.';

-- ============================================================================
-- 8. ROW LEVEL SECURITY E GRANTS
-- ============================================================================

-- 7.1 availability_periods: leitura pública, escrita de staff
alter table public.availability_periods enable row level security;

revoke all on table public.availability_periods from anon, authenticated;
grant select on table public.availability_periods to anon, authenticated;
grant insert, update, delete on table public.availability_periods to authenticated;
grant all on table public.availability_periods to service_role;

drop policy if exists availability_periods_select_public on public.availability_periods;
create policy availability_periods_select_public
on public.availability_periods for select
to anon, authenticated
using (true);

drop policy if exists availability_periods_write_staff on public.availability_periods;
create policy availability_periods_write_staff
on public.availability_periods for all
to authenticated
using (public.is_owner_or_admin())
with check (public.is_owner_or_admin());

-- 7.2 blocked_times: exclusivo do staff
alter table public.blocked_times enable row level security;

revoke all on table public.blocked_times from anon, authenticated;
grant select, insert, update, delete on table public.blocked_times to authenticated;
grant all on table public.blocked_times to service_role;

drop policy if exists blocked_times_select_staff on public.blocked_times;
create policy blocked_times_select_staff
on public.blocked_times for select
to authenticated
using (public.is_owner_or_admin());

drop policy if exists blocked_times_write_staff on public.blocked_times;
create policy blocked_times_write_staff
on public.blocked_times for all
to authenticated
using (public.is_owner_or_admin())
with check (public.is_owner_or_admin());

-- 7.3 appointment_status_history: staff e a própria cliente
alter table public.appointment_status_history enable row level security;

revoke all on table public.appointment_status_history from anon, authenticated;
grant select on table public.appointment_status_history to authenticated;
grant all on table public.appointment_status_history to service_role;

drop policy if exists appointment_status_history_select_staff on public.appointment_status_history;
create policy appointment_status_history_select_staff
on public.appointment_status_history for select
to authenticated
using (public.is_owner_or_admin());

drop policy if exists appointment_status_history_select_own on public.appointment_status_history;
create policy appointment_status_history_select_own
on public.appointment_status_history for select
to authenticated
using (
  exists (
    select 1
    from public.appointments a
    where a.id = appointment_status_history.appointment_id
      and a.client_id = (select auth.uid())
  )
);

-- 7.4 notification_events: leitura/baixa pelo staff; escrita por funções definer
alter table public.notification_events enable row level security;

revoke all on table public.notification_events from anon, authenticated;
grant select, update on table public.notification_events to authenticated;
grant all on table public.notification_events to service_role;

drop policy if exists notification_events_select_staff on public.notification_events;
create policy notification_events_select_staff
on public.notification_events for select
to authenticated
using (public.is_owner_or_admin());

drop policy if exists notification_events_update_staff on public.notification_events;
create policy notification_events_update_staff
on public.notification_events for update
to authenticated
using (public.is_owner_or_admin())
with check (public.is_owner_or_admin());

-- 7.5 Execução das RPCs
revoke all on function public.get_available_slots(date, uuid) from public;
grant execute on function public.get_available_slots(date, uuid)
  to anon, authenticated, service_role;

revoke all on function public.create_appointment(uuid, uuid, date, time, text, text, uuid) from public, anon;
grant execute on function public.create_appointment(uuid, uuid, date, time, text, text, uuid)
  to authenticated, service_role;

revoke all on function public.cancel_appointment_with_deadline_check(uuid, uuid, text) from public, anon;
grant execute on function public.cancel_appointment_with_deadline_check(uuid, uuid, text)
  to authenticated, service_role;

revoke all on function public.admin_upsert_appointment(uuid, uuid, uuid, text, numeric, integer, date, time, time, text, text, text) from public, anon;
grant execute on function public.admin_upsert_appointment(uuid, uuid, uuid, text, numeric, integer, date, time, time, text, text, text)
  to authenticated, service_role;

revoke all on function public.book_from_missed_deadline_queue(uuid, uuid, uuid, date, time, text) from public, anon;
grant execute on function public.book_from_missed_deadline_queue(uuid, uuid, uuid, date, time, text)
  to authenticated, service_role;
