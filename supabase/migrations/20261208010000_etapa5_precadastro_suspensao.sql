-- ============================================================================
-- M&Q DESIGNER — Mariane Quintiliano | Nail Designer
-- Etapa 5: configurações dinâmicas, pré-cadastro com link único, suspensão por
-- atraso e solicitações de renovação.
--
-- Projeto: pszsegfwnmbyemmmutqg
-- Replayável: IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS.
-- Depende de:
--   20261207000000_infra_base_governanca.sql   (business_settings, audit_logs,
--                                               set_updated_at)
--   20261207010000_etapa1_profiles_auth_rls.sql (profiles, is_owner_or_admin)
--   20261207020000_etapa2_catalogo_servicos_storage.sql (services)
--   20261207030000_etapa3_agendamentos.sql     (appointments)
--   20261208000000_etapa4_motor_agendamentos.sql (períodos, bloqueios,
--                                               histórico, notificações, lock)
--
-- Fusos: mantém America/Sao_Paulo, já usado por cancel_appointment_with_deadline_check
-- e get_available_slots. Trocar apenas aqui faria a suspensão automática e o
-- prazo de cancelamento discordarem em 1h; a constante aparece em um único
-- lugar por função para permitir troca futura (America/Porto_Velho).
-- ============================================================================

-- ============================================================================
-- 1. CONFIGURAÇÕES DINÂMICAS
-- ============================================================================

alter table public.business_settings
  add column if not exists whatsapp_mode text not null default 'wa_me_business',
  add column if not exists whatsapp_api_enabled boolean not null default false,
  add column if not exists late_tolerance_minutes integer not null default 15;

-- Backfill do telefone: dígitos do dono, quando existirem; senão um valor
-- claramente provisório (a proprietária ajusta em Configurações).
update public.business_settings bs
   set phone_whatsapp = case
     when char_length(regexp_replace(coalesce(bs.phone_whatsapp, ''), '\D', '', 'g')) between 12 and 15
       then regexp_replace(coalesce(bs.phone_whatsapp, ''), '\D', '', 'g')
     else coalesce(
       (
         select regexp_replace(p.phone, '\D', '', 'g')
         from public.profiles p
         where p.role = 'owner'
           and p.is_active
           and char_length(regexp_replace(p.phone, '\D', '', 'g')) between 12 and 15
         order by p.created_at
         limit 1
       ),
       '5500000000000'
     )
   end
 where char_length(regexp_replace(coalesce(bs.phone_whatsapp, ''), '\D', '', 'g')) not between 12 and 15;

update public.business_settings
   set cancellation_limit_hours = 24
 where cancellation_limit_hours is null;

update public.business_settings
   set studio_name = 'Mariane Quintiliano | Nail Designer'
 where studio_name is null;

update public.business_settings
   set updated_at = now()
 where updated_at is null;

alter table public.business_settings
  alter column studio_name set default 'Mariane Quintiliano | Nail Designer',
  alter column studio_name set not null,
  alter column phone_whatsapp set not null,
  alter column cancellation_limit_hours set default 24,
  alter column cancellation_limit_hours set not null,
  alter column updated_at set default now(),
  alter column updated_at set not null;

alter table public.business_settings
  drop constraint if exists business_settings_whatsapp_mode_check;
alter table public.business_settings
  add constraint business_settings_whatsapp_mode_check
  check (whatsapp_mode in ('wa_me_business', 'cloud_api'));

alter table public.business_settings
  drop constraint if exists business_settings_late_tolerance_check;
alter table public.business_settings
  add constraint business_settings_late_tolerance_check
  check (late_tolerance_minutes >= 0 and late_tolerance_minutes <= 180);

-- Normaliza o telefone em qualquer escrita (inclusive chamadas antigas do
-- painel que enviam null/'' ou pontuação). Garante que a coluna not null
-- nunca receba um valor vazio.
create or replace function public.normalize_business_settings_phone()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_digits text;
begin
  v_digits := regexp_replace(coalesce(new.phone_whatsapp, ''), '\D', '', 'g');

  if v_digits = '' then
    if tg_op = 'UPDATE' then
      v_digits := regexp_replace(coalesce(old.phone_whatsapp, ''), '\D', '', 'g');
    end if;
    if v_digits = '' then
      v_digits := '5500000000000';
    end if;
  end if;

  new.phone_whatsapp := v_digits;
  return new;
end;
$$;

drop trigger if exists business_settings_normalize_phone on public.business_settings;
create trigger business_settings_normalize_phone
before insert or update on public.business_settings
for each row execute function public.normalize_business_settings_phone();

-- RPC de atualização das configurações (owner/admin), com auditoria.
create or replace function public.admin_update_business_settings(
  p_phone_whatsapp text,
  p_late_tolerance_minutes integer,
  p_whatsapp_mode text default 'wa_me_business'
)
returns public.business_settings
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_digits text;
  v_mode text := coalesce(nullif(btrim(p_whatsapp_mode), ''), 'wa_me_business');
  v_row public.business_settings%rowtype;
  v_old jsonb;
begin
  if v_actor is null or not public.is_owner_or_admin() then
    raise exception 'FORBIDDEN'
      using errcode = '42501',
            message = 'Apenas owner ou admin podem atualizar as configurações.';
  end if;

  v_digits := regexp_replace(coalesce(p_phone_whatsapp, ''), '\D', '', 'g');

  if char_length(v_digits) < 12 or char_length(v_digits) > 15 then
    raise exception 'INVALID_WHATSAPP'
      using errcode = '22023',
            message = 'Informe o WhatsApp com DDI e DDD, apenas dígitos (12 a 15).';
  end if;

  if p_late_tolerance_minutes is null
     or p_late_tolerance_minutes < 0
     or p_late_tolerance_minutes > 180 then
    raise exception 'INVALID_LATE_TOLERANCE'
      using errcode = '22023',
            message = 'A tolerância de atraso deve estar entre 0 e 180 minutos.';
  end if;

  if v_mode not in ('wa_me_business', 'cloud_api') then
    raise exception 'INVALID_WHATSAPP_MODE'
      using errcode = '22023',
            message = 'Modo de WhatsApp inválido.';
  end if;

  select to_jsonb(bs) into v_old
  from public.business_settings bs
  order by bs.updated_at desc
  limit 1;

  update public.business_settings bs
     set phone_whatsapp = v_digits,
         late_tolerance_minutes = p_late_tolerance_minutes,
         whatsapp_mode = v_mode,
         whatsapp_api_enabled = (v_mode = 'cloud_api'),
         updated_at = now()
   where bs.id = (
     select bs2.id
     from public.business_settings bs2
     order by bs2.updated_at desc
     limit 1
   )
  returning * into v_row;

  if v_row.id is null then
    insert into public.business_settings (
      phone_whatsapp, late_tolerance_minutes, whatsapp_mode, whatsapp_api_enabled
    ) values (
      v_digits, p_late_tolerance_minutes, v_mode, (v_mode = 'cloud_api')
    )
    returning * into v_row;
  end if;

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'admin_update_business_settings',
    'business_settings',
    jsonb_build_object(
      'setting_id', v_row.id,
      'phone_whatsapp', v_row.phone_whatsapp,
      'late_tolerance_minutes', v_row.late_tolerance_minutes,
      'whatsapp_mode', v_row.whatsapp_mode,
      'whatsapp_api_enabled', v_row.whatsapp_api_enabled,
      'previous', v_old
    )
  );

  return v_row;
end;
$$;

comment on function public.admin_update_business_settings(text, integer, text) is
  'Atualiza WhatsApp (somente dígitos, 12–15), tolerância de atraso e modo de WhatsApp; grava audit_logs.';

-- ============================================================================
-- 2. PRÉ-CADASTRO DE CLIENTES E LINK ÚNICO
-- ============================================================================

create table if not exists public.pre_registered_clients (
  id uuid primary key default gen_random_uuid(),
  first_name text not null,
  phone text not null,
  converted_profile_id uuid references public.profiles (id) on delete set null,
  status text not null default 'pending'
    check (status in ('pending', 'converted', 'cancelled')),
  created_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  converted_at timestamptz
);

create index if not exists pre_registered_clients_status_idx
  on public.pre_registered_clients (status, created_at desc);
create index if not exists pre_registered_clients_phone_idx
  on public.pre_registered_clients (regexp_replace(phone, '\D', '', 'g'));
create index if not exists pre_registered_clients_converted_idx
  on public.pre_registered_clients (converted_profile_id)
  where converted_profile_id is not null;

create table if not exists public.pre_registration_tokens (
  id uuid primary key default gen_random_uuid(),
  pre_client_id uuid not null references public.pre_registered_clients (id) on delete cascade,
  token_hash text not null unique,
  status text not null default 'active'
    check (status in ('active', 'used', 'revoked', 'expired')),
  expires_at timestamptz not null default (now() + interval '7 days'),
  used_at timestamptz,
  used_by_user_id uuid references public.profiles (id),
  created_at timestamptz not null default now()
);

create index if not exists pre_registration_tokens_pre_client_idx
  on public.pre_registration_tokens (pre_client_id, status);
create index if not exists pre_registration_tokens_expires_idx
  on public.pre_registration_tokens (expires_at)
  where status = 'active';

-- ============================================================================
-- 3. AGENDAMENTOS: CLIENTE CADASTRADO OU PRÉ-CADASTRADO + SUSPENSÃO
-- ============================================================================

alter table public.appointments
  add column if not exists pre_client_id uuid references public.pre_registered_clients (id) on delete set null,
  add column if not exists suspended_at timestamptz,
  add column if not exists late_tolerance_snapshot_minutes integer not null default 15,
  add column if not exists service_snapshot_name text;

update public.appointments
   set service_snapshot_name = service_name
 where service_snapshot_name is null;

update public.appointments
   set late_tolerance_snapshot_minutes = 15
 where late_tolerance_snapshot_minutes is null;

-- O cliente pode ser pré-cadastrado: client_id passa a aceitar NULL.
alter table public.appointments
  alter column client_id drop not null,
  alter column service_snapshot_name set default null;

-- Normaliza os status legados antes de fechar o CHECK no contrato novo.
update public.appointments
   set status = 'confirmed'
 where status = 'pending';

update public.appointments
   set status = 'cancelled_in_time'
 where status = 'cancelled';

alter table public.appointments
  drop constraint if exists appointments_status_check;
alter table public.appointments
  add constraint appointments_status_check check (
    status in (
      'confirmed',
      'in_progress',
      'completed',
      'cancelled_in_time',
      'rescheduled',
      'missed_deadline',
      'suspended',
      'cancelled_after_suspension',
      'no_show'
    )
  );

alter table public.appointments
  drop constraint if exists appointments_booking_origin_check;
alter table public.appointments
  add constraint appointments_booking_origin_check check (
    booking_origin in (
      'standard',
      'rescheduled',
      'missed_deadline_queue',
      'admin_for_registered',
      'admin_for_preregistered',
      'late_reschedule_by_admin'
    )
  );

alter table public.appointments
  drop constraint if exists appointments_client_identity_check;
alter table public.appointments
  add constraint appointments_client_identity_check
  check (client_id is not null or pre_client_id is not null);

alter table public.appointments
  drop constraint if exists appointments_late_tolerance_check;
alter table public.appointments
  add constraint appointments_late_tolerance_check
  check (late_tolerance_snapshot_minutes >= 0 and late_tolerance_snapshot_minutes <= 180);

create index if not exists appointments_pre_client_idx
  on public.appointments (pre_client_id, appointment_date desc)
  where pre_client_id is not null;
create index if not exists appointments_suspended_idx
  on public.appointments (client_id, suspended_at desc)
  where status = 'suspended';

-- O índice de slot ativo precisa refletir os status que ocupam a agenda.
drop index if exists public.appointments_active_slot_unique;
create unique index appointments_active_slot_unique
  on public.appointments (scheduled_date, start_time)
  where status in ('confirmed', 'in_progress', 'completed');

-- Trigger de compatibilidade: além de espelhar scheduled_date/price, mantém o
-- nome do serviço no snapshot e traduz os dois status legados que a UI antiga
-- ainda envia ('pending' -> 'confirmed', 'cancelled' -> 'cancelled_in_time').
create or replace function public.sync_appointment_compat_fields()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    new.appointment_date := coalesce(new.appointment_date, new.scheduled_date);
    new.scheduled_date := coalesce(new.scheduled_date, new.appointment_date);
    new.price_snapshot := coalesce(new.price_snapshot, new.price);
    new.price := coalesce(new.price, new.price_snapshot);
    new.service_snapshot_name := coalesce(new.service_snapshot_name, new.service_name);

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

    if new.service_name is distinct from old.service_name
       and new.service_snapshot_name is not distinct from old.service_snapshot_name then
      new.service_snapshot_name := new.service_name;
    end if;

    if new.booking_code is null then
      new.booking_code := old.booking_code;
    end if;
  end if;

  if new.status = 'pending' then
    new.status := 'confirmed';
  elsif new.status = 'cancelled' then
    new.status := 'cancelled_in_time';
  end if;

  return new;
end;
$$;

drop trigger if exists appointments_sync_compat_fields on public.appointments;
create trigger appointments_sync_compat_fields
before insert or update on public.appointments
for each row execute function public.sync_appointment_compat_fields();

-- ============================================================================
-- 4. SOLICITAÇÕES DE RENOVAÇÃO DE AGENDAMENTO SUSPENSO
-- ============================================================================

create table if not exists public.appointment_renewal_requests (
  id uuid primary key default gen_random_uuid(),
  appointment_id uuid not null references public.appointments (id) on delete cascade,
  client_id uuid references public.profiles (id) on delete cascade,
  pre_client_id uuid references public.pre_registered_clients (id) on delete cascade,
  client_note text,
  status text not null default 'pending'
    check (status in ('pending', 'approved_late_reschedule', 'require_new_booking', 'resolved_by_new_booking')),
  admin_decision_by uuid references public.profiles (id),
  admin_decision_note text,
  new_appointment_id uuid references public.appointments (id),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  constraint appointment_renewal_requests_identity_check
    check (client_id is not null or pre_client_id is not null)
);

create index if not exists appointment_renewal_requests_appointment_idx
  on public.appointment_renewal_requests (appointment_id, created_at desc);
create index if not exists appointment_renewal_requests_status_idx
  on public.appointment_renewal_requests (status, created_at desc);
create index if not exists appointment_renewal_requests_client_idx
  on public.appointment_renewal_requests (client_id, created_at desc)
  where client_id is not null;

-- No máximo uma solicitação pendente por agendamento.
create unique index if not exists appointment_renewal_requests_pending_unique
  on public.appointment_renewal_requests (appointment_id)
  where status = 'pending';

-- ============================================================================
-- 5. HELPER INTERNO DE DISPONIBILIDADE
-- ============================================================================
-- Centraliza as regras que precisam ser idênticas em admin_create_appointment,
-- admin_decide_renewal e client_book_replacing_suspended. Retorna o turno
-- quando o horário é reservável ou {ok:false, code} quando não é.
create or replace function public.mq_slot_check(
  p_date date,
  p_start time,
  p_end time,
  p_service_id uuid,
  p_exclude_appointment_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_now timestamp := now() at time zone 'America/Sao_Paulo';
  v_dow integer;
  v_period text;
  v_allowed text[];
  v_buffer integer := 0;
begin
  if p_date < v_now::date then
    return jsonb_build_object('ok', false, 'code', 'invalid_date');
  end if;

  if p_date = v_now::date and p_start < v_now::time then
    return jsonb_build_object('ok', false, 'code', 'past_time');
  end if;

  if p_service_id is not null then
    select s.allowed_periods, coalesce(s.buffer_minutes, 0)
      into v_allowed, v_buffer
    from public.services s
    where s.id = p_service_id;
  end if;

  if v_allowed is null or cardinality(v_allowed) = 0 then
    v_allowed := array['morning', 'afternoon', 'night']::text[];
  end if;

  v_dow := extract(dow from p_date)::integer;

  select ap.period_name
    into v_period
  from public.availability_periods ap
  where ap.day_of_week = v_dow
    and ap.is_active
    and ap.period_name = any (v_allowed)
    and p_start >= ap.start_time
    and p_end <= ap.end_time
  order by ap.start_time
  limit 1;

  if v_period is null then
    return jsonb_build_object('ok', false, 'code', 'outside_availability');
  end if;

  if exists (
    select 1
    from public.blocked_times b
    where p_date between b.start_date and b.end_date
      and (
        b.block_type = 'full_day'
        or (b.block_type = 'period' and b.period_name = v_period)
        or (b.block_type = 'custom_slot' and p_start < b.end_time and b.start_time < p_end)
      )
  ) then
    return jsonb_build_object('ok', false, 'code', 'blocked');
  end if;

  if exists (
    select 1
    from public.appointments a
    left join public.services svc on svc.id = a.service_id
    where a.appointment_date = p_date
      and a.status in ('confirmed', 'in_progress', 'completed')
      and (p_exclude_appointment_id is null or a.id <> p_exclude_appointment_id)
      and p_start < (a.end_time + (coalesce(svc.buffer_minutes, 0) || ' minutes')::interval)
      and a.start_time < (p_end + (v_buffer || ' minutes')::interval)
  ) then
    return jsonb_build_object('ok', false, 'code', 'slot_taken');
  end if;

  return jsonb_build_object('ok', true, 'period', v_period);
end;
$$;

-- ============================================================================
-- 6. RPC: SUSPENSÃO AUTOMÁTICA POR ATRASO
-- ============================================================================
create or replace function public.sync_overdue_appointments()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tolerance integer;
  v_row record;
  v_count integer := 0;
begin
  select coalesce(bs.late_tolerance_minutes, 15)
    into v_tolerance
  from public.business_settings bs
  order by bs.updated_at desc
  limit 1;

  v_tolerance := coalesce(v_tolerance, 15);

  for v_row in
    select a.id, a.booking_code, a.appointment_date, a.start_time, a.client_id, a.pre_client_id
    from public.appointments a
    where a.status = 'confirmed'
      and (
        ((a.appointment_date + a.start_time) at time zone 'America/Sao_Paulo')
        + make_interval(mins => v_tolerance)
      ) < now()
    for update skip locked
  loop
    perform set_config(
      'mq.audit_reason',
      format(
        'Suspenso automaticamente: tolerância de %s minutos excedida',
        v_tolerance
      ),
      true
    );

    update public.appointments
       set status = 'suspended',
           suspended_at = now()
     where id = v_row.id;

    insert into public.notification_events (
      recipient_role, event_type, title, message, metadata
    ) values (
      'admin',
      'appointment_suspended_late',
      'Agendamento suspenso por atraso',
      format(
        'A reserva %s de %s às %s foi suspensa por atraso acima da tolerância.',
        coalesce(v_row.booking_code, v_row.id::text),
        to_char(v_row.appointment_date, 'DD/MM/YYYY'),
        to_char(v_row.start_time, 'HH24:MI')
      ),
      jsonb_build_object(
        'appointment_id', v_row.id,
        'booking_code', v_row.booking_code,
        'client_id', v_row.client_id,
        'pre_client_id', v_row.pre_client_id,
        'late_tolerance_minutes', v_tolerance,
        'suspended_at', now()
      )
    );

    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;

comment on function public.sync_overdue_appointments() is
  'Suspende agendamentos confirmados cujo início + tolerância já passou; grava histórico, notificação e retorna a quantidade. Pode ser chamada por qualquer sessão antes de listar agenda (substitui cron).';

-- ============================================================================
-- 7. RPC: AGENDAMENTO MANUAL (CLIENTE CADASTRADO OU PRÉ-CADASTRADO)
-- ============================================================================
create or replace function public.admin_create_appointment(
  p_service_id uuid,
  p_appointment_date date,
  p_start_time time,
  p_period text,
  p_client_id uuid default null,
  p_pre_client_id uuid default null,
  p_new_pre_first_name text default null,
  p_new_pre_phone text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_service public.services%rowtype;
  v_tolerance integer;
  v_studio_whatsapp text;
  v_duration integer;
  v_end time;
  v_period text;
  v_slot jsonb;
  v_client_type text;
  v_client_name text;
  v_client_phone text;
  v_pre_id uuid := p_pre_client_id;
  v_phone text;
  v_origin text;
  v_booking_code text;
  v_id uuid;
begin
  if v_actor is null or not public.is_owner_or_admin() then
    raise exception 'FORBIDDEN'
      using errcode = '42501',
            message = 'Apenas owner ou admin podem criar agendamentos pelo painel.';
  end if;

  if p_service_id is null or p_appointment_date is null or p_start_time is null then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Informe serviço, data e horário.'
    );
  end if;

  -- 1) Identidade da cliente -------------------------------------------------
  if p_client_id is not null then
    if p_pre_client_id is not null then
      return jsonb_build_object(
        'ok', false, 'code', 'invalid_parameters',
        'message', 'Informe cliente cadastrado OU pré-cadastro, nunca os dois.'
      );
    end if;

    select p.full_name, p.phone
      into v_client_name, v_client_phone
    from public.profiles p
    where p.id = p_client_id;

    if not found then
      return jsonb_build_object(
        'ok', false, 'code', 'client_not_found',
        'message', 'Cliente não encontrado.'
      );
    end if;

    v_client_type := 'registered';
    v_origin := 'admin_for_registered';
  elsif p_pre_client_id is not null then
    select pc.first_name, pc.phone
      into v_client_name, v_client_phone
    from public.pre_registered_clients pc
    where pc.id = p_pre_client_id
      and pc.status = 'pending';

    if not found then
      return jsonb_build_object(
        'ok', false, 'code', 'pre_client_not_found',
        'message', 'Pré-cadastro não encontrado ou já convertido.'
      );
    end if;

    v_client_type := 'pre_registered';
    v_origin := 'admin_for_preregistered';
  elsif nullif(btrim(coalesce(p_new_pre_first_name, '')), '') is not null
        and nullif(btrim(coalesce(p_new_pre_phone, '')), '') is not null then
    v_phone := regexp_replace(p_new_pre_phone, '\D', '', 'g');

    if char_length(v_phone) < 10 or char_length(v_phone) > 15 then
      return jsonb_build_object(
        'ok', false, 'code', 'invalid_phone',
        'message', 'Informe o WhatsApp do pré-cadastro com DDI e DDD (10 a 15 dígitos).'
      );
    end if;

    insert into public.pre_registered_clients (
      first_name, phone, status, created_by
    ) values (
      btrim(p_new_pre_first_name), v_phone, 'pending', v_actor
    )
    returning id into v_pre_id;

    v_client_name := btrim(p_new_pre_first_name);
    v_client_phone := v_phone;
    v_client_type := 'pre_registered';
    v_origin := 'admin_for_preregistered';
  else
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Informe a cliente cadastrada, um pré-cadastro ou nome + WhatsApp.'
    );
  end if;

  -- 2) Lock + validação do serviço ------------------------------------------
  perform pg_advisory_xact_lock(hashtext('mq_appointments:' || p_appointment_date::text));

  select *
    into v_service
  from public.services s
  where s.id = p_service_id;

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'service_not_found',
      'message', 'Serviço não encontrado.'
    );
  end if;

  v_duration := greatest(15, v_service.duration_minutes);
  v_end := p_start_time + (v_duration || ' minutes')::interval;

  if v_end <= p_start_time then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_time',
      'message', 'O horário excede o encerramento do dia.'
    );
  end if;

  v_slot := public.mq_slot_check(
    p_appointment_date, p_start_time, v_end, p_service_id, null
  );

  if not coalesce((v_slot ->> 'ok')::boolean, false) then
    return jsonb_build_object(
      'ok', false,
      'code', v_slot ->> 'code',
      'message', case v_slot ->> 'code'
        when 'invalid_date' then 'Não é possível agendar em uma data passada.'
        when 'past_time' then 'Escolha um horário futuro para hoje.'
        when 'outside_availability' then 'Horário fora dos períodos de atendimento.'
        when 'blocked' then 'Este horário está bloqueado na agenda.'
        when 'slot_taken' then 'Já existe um atendimento ativo neste horário.'
        else 'Horário indisponível.'
      end
    );
  end if;

  v_period := v_slot ->> 'period';

  select coalesce(bs.late_tolerance_minutes, 15),
         bs.phone_whatsapp
    into v_tolerance, v_studio_whatsapp
  from public.business_settings bs
  order by bs.updated_at desc
  limit 1;

  v_tolerance := coalesce(v_tolerance, 15);
  v_booking_code := public.generate_booking_code();

  perform set_config(
    'mq.audit_reason',
    case when v_client_type = 'pre_registered'
      then 'Agendamento manual criado para cliente pré-cadastrada'
      else 'Agendamento manual criado para cliente cadastrada'
    end,
    true
  );

  insert into public.appointments (
    client_id, pre_client_id, service_id, service_name, service_snapshot_name,
    price, price_snapshot, duration_minutes, scheduled_date, appointment_date,
    start_time, end_time, period, status, booking_origin,
    booking_code, late_tolerance_snapshot_minutes
  ) values (
    p_client_id, v_pre_id, v_service.id, v_service.name, v_service.name,
    v_service.price, v_service.price, v_duration, p_appointment_date, p_appointment_date,
    p_start_time, v_end, v_period, 'confirmed', v_origin,
    v_booking_code, v_tolerance
  )
  returning id into v_id;

  insert into public.notification_events (
    recipient_role, event_type, title, message, metadata
  ) values (
    'admin',
    'appointment_created_by_admin',
    case when v_client_type = 'pre_registered'
      then 'Agendamento criado para pré-cadastro'
      else 'Agendamento criado pelo painel'
    end,
    format(
      '%s foi agendada para %s às %s (%s).',
      coalesce(v_client_name, 'Cliente'),
      to_char(p_appointment_date, 'DD/MM/YYYY'),
      to_char(p_start_time, 'HH24:MI'),
      v_service.name
    ),
    jsonb_build_object(
      'appointment_id', v_id,
      'booking_code', v_booking_code,
      'client_id', p_client_id,
      'pre_client_id', v_pre_id,
      'client_type', v_client_type,
      'booking_origin', v_origin
    )
  );

  return jsonb_build_object(
    'ok', true,
    'code', 'created',
    'appointment_id', v_id,
    'booking_code', v_booking_code,
    'client_type', v_client_type,
    'client_name', v_client_name,
    'client_phone', v_client_phone,
    'service_name', v_service.name,
    'price', v_service.price,
    'appointment_date', p_appointment_date,
    'start_time', p_start_time,
    'end_time', v_end,
    'period', v_period,
    'late_tolerance_minutes', v_tolerance,
    'studio_whatsapp', v_studio_whatsapp,
    'pre_client_id', v_pre_id
  );
end;
$$;

comment on function public.admin_create_appointment(uuid, date, time, text, uuid, uuid, text, text) is
  'Cria agendamento manual (cliente cadastrada, pré-cadastro existente ou novo pré-cadastro) sob pg_advisory_xact_lock, com snapshot de tolerância e retorno completo para WhatsApp.';

-- ============================================================================
-- 8. RPC: SOLICITAÇÃO DE RENOVAÇÃO (CLIENTE)
-- ============================================================================
create or replace function public.request_suspended_renewal(
  p_appointment_id uuid,
  p_client_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_appt public.appointments%rowtype;
  v_request_id uuid;
  v_pending uuid;
begin
  if v_actor is null then
    raise exception 'FORBIDDEN'
      using errcode = '42501',
            message = 'É necessário estar autenticada.';
  end if;

  perform public.sync_overdue_appointments();

  select *
    into v_appt
  from public.appointments a
  where a.id = p_appointment_id
  for update;

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'not_found',
      'message', 'Agendamento não encontrado.'
    );
  end if;

  if v_appt.client_id is distinct from v_actor then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'Este agendamento não pertence à sua conta.'
    );
  end if;

  if v_appt.status <> 'suspended' then
    return jsonb_build_object(
      'ok', false, 'code', 'not_suspended',
      'message', 'Somente agendamentos suspensos podem ser renovados.',
      'status', v_appt.status
    );
  end if;

  select r.id
    into v_pending
  from public.appointment_renewal_requests r
  where r.appointment_id = v_appt.id
    and r.status = 'pending'
  limit 1;

  if v_pending is not null then
    return jsonb_build_object(
      'ok', false, 'code', 'already_requested',
      'message', 'Já existe uma solicitação pendente para este agendamento.',
      'request_id', v_pending
    );
  end if;

  insert into public.appointment_renewal_requests (
    appointment_id, client_id, pre_client_id, client_note, status
  ) values (
    v_appt.id, v_appt.client_id, v_appt.pre_client_id,
    nullif(btrim(coalesce(p_client_note, '')), ''), 'pending'
  )
  returning id into v_request_id;

  insert into public.notification_events (
    recipient_role, event_type, title, message, metadata
  ) values (
    'admin',
    'renewal_requested',
    'Solicitação de renovação',
    format(
      'A cliente pediu renovação do agendamento %s.',
      coalesce(v_appt.booking_code, v_appt.id::text)
    ),
    jsonb_build_object(
      'request_id', v_request_id,
      'appointment_id', v_appt.id,
      'booking_code', v_appt.booking_code,
      'client_id', v_appt.client_id,
      'client_note', nullif(btrim(coalesce(p_client_note, '')), '')
    )
  );

  return jsonb_build_object(
    'ok', true,
    'code', 'requested',
    'request_id', v_request_id,
    'appointment_id', v_appt.id,
    'status', 'pending'
  );
end;
$$;

comment on function public.request_suspended_renewal(uuid, text) is
  'Cliente solicita renovação de agendamento suspenso; executa sync_overdue_appointments, bloqueia duplicidade e notifica o admin.';

-- ============================================================================
-- 9. RPC: DECISÃO DO ADMIN SOBRE A RENOVAÇÃO
-- ============================================================================
create or replace function public.admin_decide_renewal(
  p_request_id uuid,
  p_decision text,
  p_new_date date default null,
  p_new_start_time time default null,
  p_new_period text default null,
  p_admin_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_decision text := nullif(btrim(coalesce(p_decision, '')), '');
  v_req public.appointment_renewal_requests%rowtype;
  v_appt public.appointments%rowtype;
  v_duration integer;
  v_end time;
  v_period text;
  v_slot jsonb;
  v_tolerance integer;
  v_studio_whatsapp text;
  v_booking_code text;
  v_new_id uuid;
  v_note text := nullif(btrim(coalesce(p_admin_note, '')), '');
begin
  if v_actor is null or not public.is_owner_or_admin() then
    raise exception 'FORBIDDEN'
      using errcode = '42501',
            message = 'Apenas owner ou admin podem decidir solicitações.';
  end if;

  if v_decision is null or v_decision not in ('reschedule_late', 'require_new_booking') then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_decision',
      'message', 'Decisão inválida. Use reschedule_late ou require_new_booking.'
    );
  end if;

  select *
    into v_req
  from public.appointment_renewal_requests r
  where r.id = p_request_id
  for update;

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'not_found',
      'message', 'Solicitação não encontrada.'
    );
  end if;

  if v_req.status <> 'pending' then
    return jsonb_build_object(
      'ok', false, 'code', 'not_pending',
      'message', 'Esta solicitação já foi decidida.',
      'status', v_req.status
    );
  end if;

  select *
    into v_appt
  from public.appointments a
  where a.id = v_req.appointment_id
  for update;

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'appointment_not_found',
      'message', 'Agendamento da solicitação não encontrado.'
    );
  end if;

  if v_decision = 'require_new_booking' then
    update public.appointment_renewal_requests
       set status = 'require_new_booking',
           admin_decision_by = v_actor,
           admin_decision_note = v_note,
           decided_at = now()
     where id = v_req.id;

    insert into public.notification_events (
      recipient_role, event_type, title, message, metadata
    ) values (
      'client',
      'renewal_require_new_booking',
      'Novo agendamento necessário',
      'A renovação do seu horário não foi autorizada. Faça um novo agendamento pelo site.',
      jsonb_build_object(
        'request_id', v_req.id,
        'appointment_id', v_appt.id,
        'client_id', v_req.client_id,
        'pre_client_id', v_req.pre_client_id,
        'admin_note', v_note
      )
    );

    return jsonb_build_object(
      'ok', true,
      'code', 'require_new_booking',
      'request_id', v_req.id,
      'appointment_id', v_appt.id,
      'status', 'require_new_booking'
    );
  end if;

  -- reschedule_late: exige data e horário novos e cria a nova reserva.
  if p_new_date is null or p_new_start_time is null then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Informe a nova data e o novo horário para o reagendamento tardio.'
    );
  end if;

  v_duration := greatest(15, v_appt.duration_minutes);
  v_end := p_new_start_time + (v_duration || ' minutes')::interval;

  if v_end <= p_new_start_time then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_time',
      'message', 'O horário excede o encerramento do dia.'
    );
  end if;

  perform pg_advisory_xact_lock(hashtext('mq_appointments:' || p_new_date::text));

  v_slot := public.mq_slot_check(
    p_new_date, p_new_start_time, v_end, v_appt.service_id, v_appt.id
  );

  if not coalesce((v_slot ->> 'ok')::boolean, false) then
    return jsonb_build_object(
      'ok', false,
      'code', v_slot ->> 'code',
      'message', case v_slot ->> 'code'
        when 'invalid_date' then 'Não é possível reagendar para uma data passada.'
        when 'past_time' then 'Escolha um horário futuro para hoje.'
        when 'outside_availability' then 'Horário fora dos períodos de atendimento.'
        when 'blocked' then 'Este horário está bloqueado na agenda.'
        when 'slot_taken' then 'Já existe um atendimento ativo neste horário.'
        else 'Horário indisponível.'
      end
    );
  end if;

  v_period := coalesce(nullif(btrim(coalesce(p_new_period, '')), ''), v_slot ->> 'period');

  select coalesce(bs.late_tolerance_minutes, 15),
         bs.phone_whatsapp
    into v_tolerance, v_studio_whatsapp
  from public.business_settings bs
  order by bs.updated_at desc
  limit 1;

  v_tolerance := coalesce(v_tolerance, 15);
  v_booking_code := public.generate_booking_code();

  perform set_config('mq.audit_reason', 'Reagendamento tardio autorizado pelo painel', true);

  insert into public.appointments (
    client_id, pre_client_id, service_id, service_name, service_snapshot_name,
    price, price_snapshot, duration_minutes, scheduled_date, appointment_date,
    start_time, end_time, period, status, booking_origin,
    rescheduled_from_id, booking_code, late_tolerance_snapshot_minutes
  ) values (
    v_appt.client_id, v_appt.pre_client_id, v_appt.service_id,
    v_appt.service_snapshot_name, v_appt.service_snapshot_name,
    v_appt.price_snapshot, v_appt.price_snapshot, v_duration,
    p_new_date, p_new_date, p_new_start_time, v_end, v_period,
    'confirmed', 'late_reschedule_by_admin', v_appt.id,
    v_booking_code, v_tolerance
  )
  returning id into v_new_id;

  perform set_config('mq.audit_reason', 'Reagendado após suspensão (autorizado pelo admin)', true);

  update public.appointments
     set status = 'rescheduled'
   where id = v_appt.id;

  update public.appointment_renewal_requests
     set status = 'approved_late_reschedule',
         admin_decision_by = v_actor,
         admin_decision_note = v_note,
         new_appointment_id = v_new_id,
         decided_at = now()
   where id = v_req.id;

  insert into public.notification_events (
    recipient_role, event_type, title, message, metadata
  ) values (
    'client',
    'renewal_approved_late_reschedule',
    'Seu horário foi renovado',
    format(
      'Sua renovação foi aprovada para %s às %s.',
      to_char(p_new_date, 'DD/MM/YYYY'),
      to_char(p_new_start_time, 'HH24:MI')
    ),
    jsonb_build_object(
      'request_id', v_req.id,
      'previous_appointment_id', v_appt.id,
      'new_appointment_id', v_new_id,
      'booking_code', v_booking_code,
      'client_id', v_appt.client_id,
      'pre_client_id', v_appt.pre_client_id,
      'studio_whatsapp', v_studio_whatsapp,
      'admin_note', v_note
    )
  );

  return jsonb_build_object(
    'ok', true,
    'code', 'approved_late_reschedule',
    'request_id', v_req.id,
    'appointment_id', v_new_id,
    'previous_appointment_id', v_appt.id,
    'booking_code', v_booking_code,
    'appointment_date', p_new_date,
    'start_time', p_new_start_time,
    'end_time', v_end,
    'period', v_period,
    'late_tolerance_minutes', v_tolerance,
    'studio_whatsapp', v_studio_whatsapp,
    'status', 'approved_late_reschedule'
  );
end;
$$;

comment on function public.admin_decide_renewal(uuid, text, date, time, text, text) is
  'Owner/admin decide a renovação: cria novo horário (late_reschedule_by_admin) sob lock e marca o suspenso como rescheduled, ou exige novo agendamento. Notifica a cliente.';

-- ============================================================================
-- 10. RPC: CLIENTE FAZ NOVO AGENDAMENTO SUBSTITUINDO O SUSPENSO
-- ============================================================================
create or replace function public.client_book_replacing_suspended(
  p_service_id uuid,
  p_appointment_date date,
  p_start_time time,
  p_period text,
  p_suspended_appointment_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_service public.services%rowtype;
  v_tolerance integer;
  v_studio_whatsapp text;
  v_duration integer;
  v_end time;
  v_period text;
  v_slot jsonb;
  v_booking_code text;
  v_new_id uuid;
  v_row record;
  v_replaced integer := 0;
  v_requests integer := 0;
  v_touched integer;
begin
  if v_actor is null then
    raise exception 'FORBIDDEN'
      using errcode = '42501',
            message = 'É necessário estar autenticada.';
  end if;

  perform public.sync_overdue_appointments();

  if p_service_id is null or p_appointment_date is null or p_start_time is null then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Informe serviço, data e horário.'
    );
  end if;

  perform pg_advisory_xact_lock(hashtext('mq_appointments:' || p_appointment_date::text));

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

  v_duration := greatest(15, v_service.duration_minutes);
  v_end := p_start_time + (v_duration || ' minutes')::interval;

  if v_end <= p_start_time then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_time',
      'message', 'O horário excede o encerramento do dia.'
    );
  end if;

  v_slot := public.mq_slot_check(
    p_appointment_date, p_start_time, v_end, p_service_id, null
  );

  if not coalesce((v_slot ->> 'ok')::boolean, false) then
    return jsonb_build_object(
      'ok', false,
      'code', v_slot ->> 'code',
      'message', case v_slot ->> 'code'
        when 'invalid_date' then 'Não é possível agendar em uma data passada.'
        when 'past_time' then 'Escolha um horário futuro para hoje.'
        when 'outside_availability' then 'Horário fora dos períodos de atendimento.'
        when 'blocked' then 'Este horário está bloqueado na agenda.'
        when 'slot_taken' then 'Já existe um atendimento ativo neste horário.'
        else 'Horário indisponível.'
      end
    );
  end if;

  v_period := coalesce(nullif(btrim(coalesce(p_period, '')), ''), v_slot ->> 'period');

  select coalesce(bs.late_tolerance_minutes, 15),
         bs.phone_whatsapp
    into v_tolerance, v_studio_whatsapp
  from public.business_settings bs
  order by bs.updated_at desc
  limit 1;

  v_tolerance := coalesce(v_tolerance, 15);
  v_booking_code := public.generate_booking_code();

  perform set_config('mq.audit_reason', 'Nova reserva criada pela cliente', true);

  insert into public.appointments (
    client_id, service_id, service_name, service_snapshot_name,
    price, price_snapshot, duration_minutes, scheduled_date, appointment_date,
    start_time, end_time, period, status, booking_origin,
    booking_code, late_tolerance_snapshot_minutes
  ) values (
    v_actor, v_service.id, v_service.name, v_service.name,
    v_service.price, v_service.price, v_duration,
    p_appointment_date, p_appointment_date, p_start_time, v_end, v_period,
    'confirmed', 'standard', v_booking_code, v_tolerance
  )
  returning id into v_new_id;

  -- Cancela todos os suspensos em aberto da cliente; o informado vem primeiro.
  for v_row in
    select a.id, a.booking_code
    from public.appointments a
    where a.client_id = v_actor
      and a.status = 'suspended'
    order by (a.id = p_suspended_appointment_id) desc, a.suspended_at asc nulls first
    for update
  loop
    perform set_config(
      'mq.audit_reason',
      'Cancelado automaticamente após cliente realizar novo agendamento',
      true
    );

    update public.appointments
       set status = 'cancelled_after_suspension'
     where id = v_row.id;

    update public.appointment_renewal_requests
       set status = 'resolved_by_new_booking',
           new_appointment_id = coalesce(new_appointment_id, v_new_id),
           decided_at = coalesce(decided_at, now())
     where appointment_id = v_row.id
       and status = 'pending';

    get diagnostics v_touched = row_count;
    v_requests := v_requests + v_touched;
    v_replaced := v_replaced + 1;
  end loop;

  insert into public.notification_events (
    recipient_role, event_type, title, message, metadata
  ) values (
    'admin',
    'client_rebooked_replacing_suspended',
    'Cliente fez novo agendamento',
    format(
      'A cliente criou a reserva %s para %s às %s substituindo %s agendamento(s) suspenso(s).',
      v_booking_code,
      to_char(p_appointment_date, 'DD/MM/YYYY'),
      to_char(p_start_time, 'HH24:MI'),
      v_replaced
    ),
    jsonb_build_object(
      'new_appointment_id', v_new_id,
      'booking_code', v_booking_code,
      'client_id', v_actor,
      'replaced_suspended_count', v_replaced,
      'resolved_requests', v_requests
    )
  );

  return jsonb_build_object(
    'ok', true,
    'code', 'created',
    'appointment_id', v_new_id,
    'booking_code', v_booking_code,
    'client_id', v_actor,
    'service_name', v_service.name,
    'price', v_service.price,
    'appointment_date', p_appointment_date,
    'start_time', p_start_time,
    'end_time', v_end,
    'period', v_period,
    'status', 'confirmed',
    'late_tolerance_minutes', v_tolerance,
    'studio_whatsapp', v_studio_whatsapp,
    'replaced_suspended_count', v_replaced,
    'resolved_renewal_requests', v_requests
  );
end;
$$;

comment on function public.client_book_replacing_suspended(uuid, date, time, text, uuid) is
  'Cliente cria nova reserva sob lock e cancela automaticamente seus agendamentos suspensos (cancelled_after_suspension), resolvendo solicitações pendentes.';

-- ============================================================================
-- 11. RPC: CONVERSÃO DO PRÉ-CADASTRO (SERVICE ROLE)
-- ============================================================================
create or replace function public.claim_pre_registered_account(
  p_token_hash text,
  p_new_profile_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_token public.pre_registration_tokens%rowtype;
  v_pre public.pre_registered_clients%rowtype;
  v_appointments integer := 0;
  v_requests integer := 0;
begin
  if p_token_hash is null or btrim(p_token_hash) = '' or p_new_profile_id is null then
    raise exception 'TOKEN_INVALID_OR_USED' using errcode = 'P0001';
  end if;

  select *
    into v_token
  from public.pre_registration_tokens t
  where t.token_hash = p_token_hash
  for update;

  if not found
     or v_token.status <> 'active'
     or v_token.used_at is not null
     or v_token.expires_at < now() then
    raise exception 'TOKEN_INVALID_OR_USED' using errcode = 'P0001';
  end if;

  select *
    into v_pre
  from public.pre_registered_clients pc
  where pc.id = v_token.pre_client_id
  for update;

  if not found then
    raise exception 'TOKEN_INVALID_OR_USED' using errcode = 'P0001';
  end if;

  if not exists (select 1 from public.profiles p where p.id = p_new_profile_id) then
    raise exception 'PROFILE_NOT_FOUND' using errcode = 'P0001';
  end if;

  update public.appointments
     set client_id = p_new_profile_id
   where pre_client_id = v_pre.id
     and (client_id is null or client_id <> p_new_profile_id);
  get diagnostics v_appointments = row_count;

  update public.appointment_renewal_requests
     set client_id = p_new_profile_id
   where pre_client_id = v_pre.id
     and (client_id is null or client_id <> p_new_profile_id);
  get diagnostics v_requests = row_count;

  update public.pre_registered_clients
     set status = 'converted',
         converted_profile_id = p_new_profile_id,
         converted_at = now()
   where id = v_pre.id;

  update public.pre_registration_tokens
     set status = 'used',
         used_at = now(),
         used_by_user_id = p_new_profile_id
   where id = v_token.id;

  insert into public.notification_events (
    recipient_role, event_type, title, message, metadata
  ) values (
    'admin',
    'pre_registration_converted',
    'Pré-cadastro convertido',
    format(
      '%s concluiu o cadastro e %s agendamento(s) foram vinculados à conta.',
      v_pre.first_name,
      v_appointments
    ),
    jsonb_build_object(
      'pre_client_id', v_pre.id,
      'profile_id', p_new_profile_id,
      'appointments', v_appointments,
      'renewal_requests', v_requests
    )
  );

  return jsonb_build_object(
    'ok', true,
    'code', 'converted',
    'pre_client_id', v_pre.id,
    'profile_id', p_new_profile_id,
    'appointments_count', v_appointments,
    'renewal_requests_count', v_requests,
    'token_status', 'used'
  );
end;
$$;

comment on function public.claim_pre_registered_account(text, uuid) is
  'Uso único: consome o token (hash SHA-256), vincula agendamentos/solicitações do pré-cadastro ao novo perfil e invalida o token. Exclusivo do backend (service_role).';

-- ============================================================================
-- 12. ROW LEVEL SECURITY E GRANTS
-- ============================================================================

-- 12.1 business_settings (políticas da Etapa 0 continuam válidas)
grant select on table public.business_settings to anon, authenticated;
grant insert, update on table public.business_settings to authenticated;
grant insert, update on table public.business_settings to service_role;

-- 12.2 pre_registered_clients: exclusivo do staff
alter table public.pre_registered_clients enable row level security;

revoke all on table public.pre_registered_clients from anon, authenticated;
grant select, insert, update, delete on table public.pre_registered_clients to authenticated;
grant all on table public.pre_registered_clients to service_role;

drop policy if exists pre_registered_clients_select_staff on public.pre_registered_clients;
create policy pre_registered_clients_select_staff
on public.pre_registered_clients for select
to authenticated
using (public.is_owner_or_admin());

drop policy if exists pre_registered_clients_insert_staff on public.pre_registered_clients;
create policy pre_registered_clients_insert_staff
on public.pre_registered_clients for insert
to authenticated
with check (public.is_owner_or_admin());

drop policy if exists pre_registered_clients_update_staff on public.pre_registered_clients;
create policy pre_registered_clients_update_staff
on public.pre_registered_clients for update
to authenticated
using (public.is_owner_or_admin())
with check (public.is_owner_or_admin());

drop policy if exists pre_registered_clients_delete_staff on public.pre_registered_clients;
create policy pre_registered_clients_delete_staff
on public.pre_registered_clients for delete
to authenticated
using (public.is_owner_or_admin());

-- 12.3 pre_registration_tokens: nenhum acesso direto de anon/authenticated.
-- O token bruto nunca é armazenado; o backend (service_role) gera o hash.
alter table public.pre_registration_tokens enable row level security;

revoke all on table public.pre_registration_tokens from anon, authenticated;
grant all on table public.pre_registration_tokens to service_role;

-- 12.4 appointment_renewal_requests
alter table public.appointment_renewal_requests enable row level security;

revoke all on table public.appointment_renewal_requests from anon, authenticated;
grant select, insert, update on table public.appointment_renewal_requests to authenticated;
grant all on table public.appointment_renewal_requests to service_role;

drop policy if exists appointment_renewal_requests_select_own on public.appointment_renewal_requests;
create policy appointment_renewal_requests_select_own
on public.appointment_renewal_requests for select
to authenticated
using (
  client_id = (select auth.uid())
  or exists (
    select 1
    from public.appointments a
    where a.id = appointment_renewal_requests.appointment_id
      and a.client_id = (select auth.uid())
  )
);

drop policy if exists appointment_renewal_requests_select_staff on public.appointment_renewal_requests;
create policy appointment_renewal_requests_select_staff
on public.appointment_renewal_requests for select
to authenticated
using (public.is_owner_or_admin());

drop policy if exists appointment_renewal_requests_insert_own on public.appointment_renewal_requests;
create policy appointment_renewal_requests_insert_own
on public.appointment_renewal_requests for insert
to authenticated
with check (
  status = 'pending'
  and (
    client_id = (select auth.uid())
    or exists (
      select 1
      from public.appointments a
      where a.id = appointment_renewal_requests.appointment_id
        and a.client_id = (select auth.uid())
    )
  )
);

drop policy if exists appointment_renewal_requests_update_staff on public.appointment_renewal_requests;
create policy appointment_renewal_requests_update_staff
on public.appointment_renewal_requests for update
to authenticated
using (public.is_owner_or_admin())
with check (public.is_owner_or_admin());

drop policy if exists appointment_renewal_requests_delete_staff on public.appointment_renewal_requests;
create policy appointment_renewal_requests_delete_staff
on public.appointment_renewal_requests for delete
to authenticated
using (public.is_owner_or_admin());

-- 12.5 appointments: cliente vê os próprios; staff gerencia todos.
-- A inserção da cliente acontece pelas RPCs SECURITY DEFINER, por isso a
-- política antiga de INSERT próprio (que exigia status 'pending') sai.
alter table public.appointments enable row level security;

revoke all on table public.appointments from anon, authenticated;
grant select, insert, update, delete on table public.appointments to authenticated;
grant all on table public.appointments to service_role;

drop policy if exists appointments_insert_own on public.appointments;

drop policy if exists appointments_select_own on public.appointments;
create policy appointments_select_own
on public.appointments for select
to authenticated
using (client_id = (select auth.uid()));

drop policy if exists appointments_select_staff on public.appointments;
create policy appointments_select_staff
on public.appointments for select
to authenticated
using (public.is_owner_or_admin());

drop policy if exists appointments_insert_staff on public.appointments;
create policy appointments_insert_staff
on public.appointments for insert
to authenticated
with check (public.is_owner_or_admin());

drop policy if exists appointments_update_staff on public.appointments;
create policy appointments_update_staff
on public.appointments for update
to authenticated
using (public.is_owner_or_admin())
with check (public.is_owner_or_admin());

drop policy if exists appointments_delete_staff on public.appointments;
create policy appointments_delete_staff
on public.appointments for delete
to authenticated
using (public.is_owner_or_admin());

-- 12.6 Execução das funções
revoke all on function public.normalize_business_settings_phone() from public, anon, authenticated;
revoke all on function public.mq_slot_check(date, time, time, uuid, uuid) from public, anon, authenticated;

revoke all on function public.admin_update_business_settings(text, integer, text) from public, anon;
grant execute on function public.admin_update_business_settings(text, integer, text)
  to authenticated, service_role;

revoke all on function public.sync_overdue_appointments() from public;
grant execute on function public.sync_overdue_appointments()
  to anon, authenticated, service_role;

revoke all on function public.admin_create_appointment(uuid, date, time, text, uuid, uuid, text, text) from public, anon;
grant execute on function public.admin_create_appointment(uuid, date, time, text, uuid, uuid, text, text)
  to authenticated, service_role;

revoke all on function public.request_suspended_renewal(uuid, text) from public, anon;
grant execute on function public.request_suspended_renewal(uuid, text)
  to authenticated, service_role;

revoke all on function public.admin_decide_renewal(uuid, text, date, time, text, text) from public, anon;
grant execute on function public.admin_decide_renewal(uuid, text, date, time, text, text)
  to authenticated, service_role;

revoke all on function public.client_book_replacing_suspended(uuid, date, time, text, uuid) from public, anon;
grant execute on function public.client_book_replacing_suspended(uuid, date, time, text, uuid)
  to authenticated, service_role;

revoke all on function public.claim_pre_registered_account(text, uuid) from public, anon, authenticated;
grant execute on function public.claim_pre_registered_account(text, uuid)
  to service_role;
