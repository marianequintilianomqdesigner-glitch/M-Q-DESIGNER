-- ============================================================================
-- Dias da Semana de Atendimento (working_days_config)
-- ----------------------------------------------------------------------------
-- Configuracao oficial dos dias da semana em que o estudio atende.
-- A administradora escolhe quais dias estao abertos; disponibilidade,
-- criacao e reagendamento (cliente e administradora) respeitam a regra
-- no PostgreSQL, nao apenas na interface.
--
-- Decisao de seed: os horarios padrao sao derivados da grade real ja usada
-- pelo sistema (availability_periods: 06:30 as 23:50 em todos os dias),
-- para nao amputar horarios que hoje funcionam. Se nao houver periodos
-- ativos, usa-se o fallback 08:00 as 19:00.
-- Dias abertos no seed: Sabado (6) e Domingo (0). Fechados: 1 a 5.
--
-- Bloqueios manuais continuam na tabela public.blocked_times e so afetam
-- datas/horarios especificos; dias fechados ficam fechados toda semana.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Tabela public.working_days_config (idempotente)
-- ----------------------------------------------------------------------------
create table if not exists public.working_days_config (
  day_of_week smallint primary key
    check (day_of_week between 0 and 6),
  day_label text not null,
  is_open boolean not null default false,
  open_time text not null default '08:00'
    check (open_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  close_time text not null default '19:00'
    check (close_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id) on delete set null,
  constraint working_days_config_open_before_close check (open_time < close_time)
);

comment on table public.working_days_config is
  'Dias da semana de atendimento do estudio (0=Domingo ... 6=Sabado). Leitura publica; escrita somente pela RPC admin_save_working_days_config.';

-- Seed idempotente dos 7 dias, horarios derivados da grade real.
insert into public.working_days_config (day_of_week, day_label, is_open, open_time, close_time)
select
  d.dow,
  case d.dow
    when 0 then 'Domingo'
    when 1 then 'Segunda'
    when 2 then 'Terça'
    when 3 then 'Quarta'
    when 4 then 'Quinta'
    when 5 then 'Sexta'
    when 6 then 'Sábado'
  end as day_label,
  (d.dow in (0, 6)) as is_open,
  coalesce(
    (select to_char(min(ap.start_time), 'HH24:MI')
       from public.availability_periods ap
      where ap.day_of_week = d.dow and ap.is_active = true),
    '08:00'
  ) as open_time,
  coalesce(
    (select to_char(max(ap.end_time), 'HH24:MI')
       from public.availability_periods ap
      where ap.day_of_week = d.dow and ap.is_active = true),
    '19:00'
  ) as close_time
from generate_series(0, 6) as d(dow)
on conflict (day_of_week) do nothing;

-- ----------------------------------------------------------------------------
-- 2. RLS e grants: leitura publica, escrita direta bloqueada
-- ----------------------------------------------------------------------------
alter table public.working_days_config enable row level security;

drop policy if exists working_days_config_select_public
  on public.working_days_config;

create policy working_days_config_select_public
  on public.working_days_config
  for select
  to anon, authenticated
  using (true);

grant select on public.working_days_config to anon, authenticated, service_role;
grant insert, update, delete on public.working_days_config to service_role;
revoke insert, update, delete on public.working_days_config from anon, authenticated;

-- ----------------------------------------------------------------------------
-- 3. Helper de validacao: assert_working_day_and_time
-- ----------------------------------------------------------------------------
create or replace function public.assert_working_day_and_time(
  p_date date,
  p_start_time text,
  p_end_time text
)
returns void
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_dow integer;
  v_cfg public.working_days_config%rowtype;
  v_start time;
  v_end time;
begin
  if p_date is null then
    return;
  end if;

  v_dow := extract(dow from p_date)::integer;

  select *
    into v_cfg
    from public.working_days_config c
   where c.day_of_week = v_dow;

  if not found then
    -- Sem configuracao para o dia: nao trava (seed garante os 7 dias).
    return;
  end if;

  if not coalesce(v_cfg.is_open, false) then
    raise exception 'Nao e possivel agendar nesta data pois este dia da semana esta configurado como fechado em Dias de Atendimento.'
      using errcode = 'P0001';
  end if;

  if p_start_time is not null and btrim(p_start_time) <> '' then
    if btrim(p_start_time) !~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$' then
      raise exception 'Horario invalido. Use o formato HH:MM.'
        using errcode = '22023';
    end if;
    v_start := left(btrim(p_start_time), 5)::time;
  end if;

  if p_end_time is not null and btrim(p_end_time) <> '' then
    if btrim(p_end_time) !~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$' then
      raise exception 'Horario invalido. Use o formato HH:MM.'
        using errcode = '22023';
    end if;
    v_end := left(btrim(p_end_time), 5)::time;
  end if;

  if v_start is not null then
    if v_start < v_cfg.open_time::time
       or (v_end is not null and v_end > v_cfg.close_time::time)
       or (v_end is null and v_start >= v_cfg.close_time::time) then
      raise exception 'Nao e possivel agendar neste horario pois esta fora do horario de atendimento configurado em Dias de Atendimento.'
        using errcode = 'P0001';
    end if;
  end if;
end;
$function$;

revoke all on function public.assert_working_day_and_time(date, text, text) from public;
grant execute on function public.assert_working_day_and_time(date, text, text)
  to anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 4. Trigger em appointments (criacao e mudanca de data/horario)
--    Nao dispara em updates de status, pagamento, observacoes ou arquivo,
--    preservando agendamentos existentes e historicos.
-- ----------------------------------------------------------------------------
create or replace function public.trg_enforce_working_day()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_date date;
begin
  v_date := coalesce(NEW.appointment_date, NEW.scheduled_date);
  perform public.assert_working_day_and_time(
    v_date,
    NEW.start_time::text,
    NEW.end_time::text
  );
  return NEW;
end;
$function$;

revoke all on function public.trg_enforce_working_day() from public;
grant execute on function public.trg_enforce_working_day()
  to anon, authenticated, service_role;

drop trigger if exists appointments_zz_enforce_working_day on public.appointments;

create trigger appointments_zz_enforce_working_day
  before insert or update of appointment_date, start_time
  on public.appointments
  for each row execute function public.trg_enforce_working_day();

-- ----------------------------------------------------------------------------
-- 5. RPC publica de leitura: get_working_days_config()
-- ----------------------------------------------------------------------------
create or replace function public.get_working_days_config()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_days jsonb;
  v_open_days jsonb;
  v_closed_days jsonb;
begin
  select
    coalesce(jsonb_agg(row_to_json.item order by series.dow), '[]'::jsonb),
    coalesce(jsonb_agg(series.dow order by series.dow) filter (where coalesce(cfg.is_open, false) = true), '[]'::jsonb),
    coalesce(jsonb_agg(series.dow order by series.dow) filter (where coalesce(cfg.is_open, false) = false), '[]'::jsonb)
    into v_days, v_open_days, v_closed_days
  from generate_series(0, 6) as series(dow)
  left join public.working_days_config cfg
    on cfg.day_of_week = series.dow
  cross join lateral (
    select jsonb_build_object(
      'day_of_week', series.dow,
      'day_label', coalesce(nullif(btrim(cfg.day_label), ''),
        case series.dow
          when 0 then 'Domingo'
          when 1 then 'Segunda'
          when 2 then 'Terça'
          when 3 then 'Quarta'
          when 4 then 'Quinta'
          when 5 then 'Sexta'
          when 6 then 'Sábado'
        end),
      'is_open', coalesce(cfg.is_open, false),
      'open_time', coalesce(cfg.open_time, '08:00'),
      'close_time', coalesce(cfg.close_time, '19:00'),
      'updated_at', cfg.updated_at,
      'updated_by', cfg.updated_by
    ) as item
  ) row_to_json;

  return jsonb_build_object(
    'timezone', 'America/Porto_Velho',
    'days', v_days,
    'open_days', v_open_days,
    'closed_days', v_closed_days
  );
end;
$function$;

revoke all on function public.get_working_days_config() from public;
grant execute on function public.get_working_days_config()
  to anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 6. RPC administrativa de gravacao: admin_save_working_days_config(p_days)
--    Payload: array JSONB com exatamente 7 itens {day_of_week, is_open,
--    open_time, close_time}. Exige owner/admin ativo com permissao
--    settings_team (owner e admin full sempre podem).
-- ----------------------------------------------------------------------------
create or replace function public.admin_save_working_days_config(p_days jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_actor uuid := auth.uid();
  v_profile public.profiles%rowtype;
  v_can_save boolean := false;
  v_level text;
  v_before jsonb;
  v_item jsonb;
  v_dow integer;
  v_is_open boolean;
  v_open_time text;
  v_close_time text;
  v_seen integer[] := '{}';
  v_i integer;
  v_label text;
begin
  if v_actor is not null then
    select *
      into v_profile
      from public.profiles p
     where p.id = v_actor
       and p.role in ('owner', 'admin')
       and coalesce(p.is_active, true) = true
     limit 1;

    if found then
      if v_profile.role = 'owner' then
        v_can_save := true;
      else
        v_level := lower(coalesce(nullif(btrim(coalesce(v_profile.admin_access_level, '')), ''), 'full'));
        if v_level in ('full', 'owner') then
          v_can_save := true;
        elsif v_level = 'custom'
          and coalesce(v_profile.admin_permissions ->> 'settings_team' = 'true', false) then
          v_can_save := true;
        end if;
      end if;
    end if;
  end if;

  if not v_can_save then
    return jsonb_build_object(
      'ok', false,
      'code', 'forbidden',
      'message', 'Apenas a proprietaria ou administradoras com permissao de Equipe e Configuracoes podem alterar os Dias de Atendimento.'
    );
  end if;

  if p_days is null or jsonb_typeof(p_days) <> 'array' or jsonb_array_length(p_days) <> 7 then
    return jsonb_build_object(
      'ok', false,
      'code', 'invalid_parameters',
      'message', 'Informe exatamente os 7 dias da semana.'
    );
  end if;

  -- Validacao completa antes de qualquer escrita (atualizacao atomica).
  for v_i in 0 .. 6 loop
    v_item := p_days -> v_i;

    if v_item is null or jsonb_typeof(v_item) <> 'object' then
      return jsonb_build_object(
        'ok', false,
        'code', 'invalid_parameters',
        'message', 'Cada dia da semana deve ser um objeto com day_of_week, is_open, open_time e close_time.'
      );
    end if;

    if coalesce(v_item ->> 'day_of_week', '') !~ '^[0-6]$' then
      return jsonb_build_object(
        'ok', false,
        'code', 'invalid_parameters',
        'message', 'day_of_week invalido. Use um numero inteiro de 0 a 6.'
      );
    end if;

    v_dow := (v_item ->> 'day_of_week')::integer;

    if v_dow = any (v_seen) then
      return jsonb_build_object(
        'ok', false,
        'code', 'invalid_parameters',
        'message', format('Dia da semana duplicado no envio: %s.', v_dow)
      );
    end if;
    v_seen := v_seen || v_dow;

    case lower(coalesce(v_item ->> 'is_open', 'false'))
      when 'true' then v_is_open := true;
      when 'false' then v_is_open := false;
      else
        return jsonb_build_object(
          'ok', false,
          'code', 'invalid_parameters',
          'message', format('is_open invalido no dia %s. Use true ou false.', v_dow)
        );
    end case;

    v_open_time := coalesce(v_item ->> 'open_time', '');
    v_close_time := coalesce(v_item ->> 'close_time', '');

    if v_open_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
       or v_close_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
      return jsonb_build_object(
        'ok', false,
        'code', 'invalid_parameters',
        'message', format('Horario invalido no dia %s. Use o formato HH:MM.', v_dow)
      );
    end if;

    if v_is_open and v_open_time >= v_close_time then
      return jsonb_build_object(
        'ok', false,
        'code', 'invalid_parameters',
        'message', format('No dia %s, o horario de abertura deve ser menor que o de encerramento.', v_dow)
      );
    end if;
  end loop;

  if cardinality(v_seen) <> 7 then
    return jsonb_build_object(
      'ok', false,
      'code', 'invalid_parameters',
      'message', 'Faltam dias da semana no envio. Informe os 7 dias.'
    );
  end if;

  v_before := public.get_working_days_config();

  for v_i in 0 .. 6 loop
    v_item := p_days -> v_i;
    v_dow := (v_item ->> 'day_of_week')::integer;
    v_is_open := lower(coalesce(v_item ->> 'is_open', 'false')) = 'true';
    v_open_time := v_item ->> 'open_time';
    v_close_time := v_item ->> 'close_time';
    v_label := case v_dow
      when 0 then 'Domingo'
      when 1 then 'Segunda'
      when 2 then 'Terça'
      when 3 then 'Quarta'
      when 4 then 'Quinta'
      when 5 then 'Sexta'
      when 6 then 'Sábado'
    end;

    insert into public.working_days_config
      (day_of_week, day_label, is_open, open_time, close_time, updated_at, updated_by)
    values
      (v_dow, v_label, v_is_open, v_open_time, v_close_time, now(), v_actor)
    on conflict (day_of_week) do update set
      is_open = excluded.is_open,
      open_time = excluded.open_time,
      close_time = excluded.close_time,
      updated_at = now(),
      updated_by = excluded.updated_by;
  end loop;

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'working_days_config_updated',
    'working_days_config',
    jsonb_build_object(
      'before', v_before,
      'p_days', p_days,
      'open_days', (public.get_working_days_config() -> 'open_days')
    )
  );

  return public.get_working_days_config();
end;
$function$;

revoke all on function public.admin_save_working_days_config(jsonb) from public;
revoke all on function public.admin_save_working_days_config(jsonb) from anon;
grant execute on function public.admin_save_working_days_config(jsonb)
  to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 7. mq_slot_check: bloqueia dias fechados e horarios fora da janela.
--    Todas as RPCs de criacao/reagendamento do admin e da cliente chamam
--    esta funcao; a excecao amigavel propaga (elas so tratam
--    unique_violation) e o trigger e a ultima linha de defesa.
-- ----------------------------------------------------------------------------
create or replace function public.mq_slot_check(p_date date, p_start time without time zone, p_end time without time zone, p_service_id uuid, p_exclude_appointment_id uuid default null::uuid)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare
  v_now timestamp := now() at time zone 'America/Porto_Velho';
  v_dow integer; v_period text; v_allowed text[]; v_buffer integer := 0;
  v_wd_open boolean; v_wd_open_t time; v_wd_close_t time;
begin
  if p_date < v_now::date then return jsonb_build_object('ok', false, 'code', 'invalid_date'); end if;
  if p_date = v_now::date and p_start < v_now::time then return jsonb_build_object('ok', false, 'code', 'past_time'); end if;
  if p_service_id is not null then
    select s.allowed_periods, coalesce(s.buffer_minutes, 0) into v_allowed, v_buffer
    from public.services s where s.id = p_service_id;
  end if;
  if v_allowed is null or cardinality(v_allowed) = 0 then
    v_allowed := array['morning', 'afternoon', 'night']::text[];
  end if;
  v_dow := extract(dow from p_date)::integer;
  select c.is_open, c.open_time::time, c.close_time::time
    into v_wd_open, v_wd_open_t, v_wd_close_t
    from public.working_days_config c
   where c.day_of_week = v_dow;
  if found then
    if not coalesce(v_wd_open, false) then
      raise exception 'Nao e possivel agendar nesta data pois este dia da semana esta configurado como fechado em Dias de Atendimento.'
        using errcode = 'P0001';
    end if;
    if p_start < v_wd_open_t or p_end > v_wd_close_t then
      raise exception 'Nao e possivel agendar neste horario pois esta fora do horario de atendimento configurado em Dias de Atendimento.'
        using errcode = 'P0001';
    end if;
  end if;
  select ap.period_name into v_period from public.availability_periods ap
  where ap.day_of_week = v_dow and ap.is_active and ap.period_name = any (v_allowed)
    and p_start >= ap.start_time and p_end <= ap.end_time
  order by ap.start_time limit 1;
  if v_period is null then return jsonb_build_object('ok', false, 'code', 'outside_availability'); end if;
  if exists (
    select 1 from public.blocked_times b
    where p_date between b.start_date and b.end_date
      and (b.block_type = 'full_day'
        or (b.block_type = 'period' and b.period_name = v_period)
        or (b.block_type = 'custom_slot' and p_start < b.end_time and b.start_time < p_end))
  ) then return jsonb_build_object('ok', false, 'code', 'blocked'); end if;
  if exists (
    select 1 from public.appointments a
    left join public.services svc on svc.id = a.service_id
    where a.appointment_date = p_date
      and a.status in ('confirmed', 'in_progress')
      and (p_exclude_appointment_id is null or a.id <> p_exclude_appointment_id)
      and p_start < (a.end_time + (coalesce(svc.buffer_minutes, 0) || ' minutes')::interval)
      and a.start_time < (p_end + (v_buffer || ' minutes')::interval)
  ) then return jsonb_build_object('ok', false, 'code', 'slot_taken'); end if;
  return jsonb_build_object('ok', true, 'period', v_period);
end;
$function$;

-- ----------------------------------------------------------------------------
-- 8. create_appointment: mesma validacao, retornando JSON amigavel.
-- ----------------------------------------------------------------------------
create or replace function public.create_appointment(p_client_id uuid, p_service_id uuid, p_appointment_date date, p_start_time time without time zone, p_notes text default null::text, p_booking_origin text default 'standard'::text, p_rescheduled_from_id uuid default null::uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_actor uuid := auth.uid();
  v_service public.services%rowtype;
  v_now timestamp := now() at time zone 'America/Porto_Velho';
  v_end time;
  v_period text;
  v_dow integer;
  v_allowed text[];
  v_origin text := coalesce(nullif(btrim(p_booking_origin), ''), 'standard');
  v_booking_code text;
  v_id uuid;
  v_client_name text;
  v_conflict boolean;
  v_wd_open boolean; v_wd_open_t time; v_wd_close_t time;
begin
  if p_client_id is null or p_service_id is null
     or p_appointment_date is null or p_start_time is null then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Informe cliente, serviço, data e horário.'
    );
  end if;

  if v_actor is not null and not public.is_client_whatsapp_verified(v_actor) then
    raise exception 'WHATSAPP_VERIFICATION_REQUIRED: Confirme seu código no WhatsApp Business antes de utilizar esta função.'
      using errcode = 'P0001';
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

  select c.is_open, c.open_time::time, c.close_time::time
    into v_wd_open, v_wd_open_t, v_wd_close_t
    from public.working_days_config c
   where c.day_of_week = extract(dow from p_appointment_date)::integer;

  if found and not coalesce(v_wd_open, false) then
    return jsonb_build_object(
      'ok', false, 'code', 'closed_day',
      'message', 'Nao e possivel agendar nesta data pois este dia da semana esta configurado como fechado em Dias de Atendimento.'
    );
  end if;

  if found and (p_start_time < v_wd_open_t or v_end > v_wd_close_t) then
    return jsonb_build_object(
      'ok', false, 'code', 'outside_working_hours',
      'message', 'Nao e possivel agendar neste horario pois esta fora do horario de atendimento configurado em Dias de Atendimento.'
    );
  end if;

  v_allowed := v_service.allowed_periods;
  if v_allowed is null or cardinality(v_allowed) = 0 then
    v_allowed := array['morning', 'afternoon', 'night']::text[];
  end if;

  v_dow := extract(dow from p_appointment_date)::integer;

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
$function$;

-- ----------------------------------------------------------------------------
-- 9. get_available_slots: dia fechado retorna zero linhas; janela filtra.
-- ----------------------------------------------------------------------------
create or replace function public.get_available_slots(p_date date, p_service_id uuid)
 returns table(start_time time without time zone, end_time time without time zone, period text)
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare
  v_duration integer; v_buffer integer; v_allowed text[]; v_step integer; v_dow integer;
  v_today date := (now() at time zone 'America/Porto_Velho')::date;
  v_current_time time := (now() at time zone 'America/Porto_Velho')::time;
  v_period text; v_period_start time; v_period_end time; v_cursor time; v_end time;
  v_wd_open boolean; v_wd_open_t time; v_wd_close_t time; v_has_wd boolean := false;
begin
  select s.duration_minutes, coalesce(s.buffer_minutes, 0), s.allowed_periods
    into v_duration, v_buffer, v_allowed
    from public.services s
   where s.id = p_service_id and coalesce(s.is_published, true);

  if v_duration is null then
    raise exception 'Servico nao encontrado ou indisponivel para agendamento.' using errcode = 'P0002';
  end if;

  v_duration := greatest(15, v_duration);
  v_buffer := greatest(0, v_buffer);
  if v_allowed is null or cardinality(v_allowed) = 0 then
    v_allowed := array['morning','afternoon','night']::text[];
  end if;

  select (case when coalesce(bs.slot_interval_minutes, 0) between 15 and 120 then bs.slot_interval_minutes else 30 end)
    into v_step
    from public.business_settings bs order by bs.updated_at desc limit 1;
  v_step := coalesce(v_step, 30);

  -- REGRA DE OURO: data passada NUNCA retorna horario livre
  if p_date is null or p_date < v_today then
    return;
  end if;

  v_dow := extract(dow from p_date)::integer;

  select c.is_open, c.open_time::time, c.close_time::time
    into v_wd_open, v_wd_open_t, v_wd_close_t
    from public.working_days_config c
   where c.day_of_week = v_dow;
  v_has_wd := found;

  if v_has_wd and not coalesce(v_wd_open, false) then
    return;
  end if;

  for v_period, v_period_start, v_period_end in
    select ap.period_name, ap.start_time, ap.end_time
      from public.availability_periods ap
     where ap.day_of_week = v_dow and ap.is_active and ap.period_name = any (v_allowed)
     order by ap.start_time
  loop
    if exists (select 1 from public.blocked_times b
                where b.start_date <= p_date and b.end_date >= p_date
                  and (b.block_type = 'full_day' or (b.block_type = 'period' and b.period_name = v_period))) then
      continue;
    end if;

    v_cursor := v_period_start;
    while v_cursor < v_period_end loop
      v_end := v_cursor + (v_duration || ' minutes')::interval;
      if v_end <= v_cursor or v_end > v_period_end then exit; end if;

      if v_has_wd and (v_cursor < v_wd_open_t or v_end > v_wd_close_t) then
        v_cursor := v_cursor + (v_step || ' minutes')::interval; continue;
      end if;

      if p_date = v_today and v_cursor <= v_current_time then
        v_cursor := v_cursor + (v_step || ' minutes')::interval; continue;
      end if;

      if exists (select 1 from public.appointments a
                   left join public.services svc on svc.id = a.service_id
                  where a.appointment_date = p_date
                    and a.deleted_at is null
                    and a.status in ('confirmed','suspended','in_progress')
                    and v_cursor < (a.end_time + (coalesce(svc.buffer_minutes, 0) || ' minutes')::interval)
                    and a.start_time < (v_end + (v_buffer || ' minutes')::interval)) then
        v_cursor := v_cursor + (v_step || ' minutes')::interval; continue;
      end if;

      if exists (select 1 from public.blocked_times b
                  where b.start_date <= p_date and b.end_date >= p_date
                    and b.block_type = 'custom_slot'
                    and v_cursor < b.end_time and b.start_time < v_end) then
        v_cursor := v_cursor + (v_step || ' minutes')::interval; continue;
      end if;

      start_time := v_cursor; end_time := v_end; period := v_period;
      return next;
      v_cursor := v_cursor + (v_step || ' minutes')::interval;
    end loop;
  end loop;
end;
$function$;

-- ----------------------------------------------------------------------------
-- 10. get_day_schedule_slots_detailed: is_closed_day e slots vazios quando
--     o dia esta fechado; janela filtra slots fora do horario de atendimento.
-- ----------------------------------------------------------------------------
create or replace function public.get_day_schedule_slots_detailed(p_date date, p_service_id uuid default null::uuid)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare
  v_is_admin boolean := coalesce(public.is_admin_or_owner(), false);
  v_today date := (now() at time zone 'America/Porto_Velho')::date;
  v_current_time time := (now() at time zone 'America/Porto_Velho')::time;
  v_is_past boolean;
  v_duration integer := 60; v_buffer integer := 0; v_allowed text[];
  v_step integer := 30; v_dow integer;
  v_blocks jsonb := '[]'::jsonb;
  v_slots jsonb := '[]'::jsonb;
  v_full boolean := false;
  v_day_reason text := NULL;
  v_period text; v_pstart time; v_pend time; v_cursor time; v_end time;
  v_status text; v_binfo jsonb; v_ainfo jsonb;
  v_available integer := 0; v_blocked integer := 0; v_booked integer := 0; v_past integer := 0;
  v_closed boolean := false;
  v_closed_reason text := NULL;
  v_wd_open_t time; v_wd_close_t time; v_has_wd boolean := false; v_wd_open boolean;
begin
  if exists (select 1 from public.blocked_times b where b.end_date < v_today) then
    perform public.cleanup_expired_schedule_blocks();
  end if;

  if p_date is null then
    raise exception 'INVALID_PARAMETERS: informe a data.' using errcode = '22023';
  end if;

  v_is_past := (p_date < v_today);

  if p_service_id is not null then
    select greatest(15, s.duration_minutes), greatest(0, coalesce(s.buffer_minutes, 0)), s.allowed_periods
      into v_duration, v_buffer, v_allowed
      from public.services s where s.id = p_service_id;
  end if;
  if v_duration is null then v_duration := 60; end if;
  if v_buffer is null then v_buffer := 0; end if;
  if v_allowed is null or cardinality(v_allowed) = 0 then
    v_allowed := array['morning','afternoon','night']::text[];
  end if;

  select (case when coalesce(bs.slot_interval_minutes, 0) between 15 and 120 then bs.slot_interval_minutes else 30 end)
    into v_step
    from public.business_settings bs order by bs.updated_at desc limit 1;
  v_step := coalesce(v_step, 30);

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', b.id,
           'block_type', b.block_type,
           'period_name', b.period_name,
           'start_time', case when b.start_time is not null then to_char(b.start_time,'HH24:MI') end,
           'end_time', case when b.end_time is not null then to_char(b.end_time,'HH24:MI') end,
           'reason', b.reason,
           'start_date', b.start_date,
           'end_date', b.end_date
         ) order by b.start_date, b.start_time), '[]'::jsonb)
    into v_blocks
    from public.blocked_times b
   where b.start_date <= p_date and b.end_date >= p_date;

  v_full := exists (select 1 from jsonb_array_elements(v_blocks) e where e->>'block_type' = 'full_day');

  if v_full then
    select e->>'reason' into v_day_reason
      from jsonb_array_elements(v_blocks) e
     where e->>'block_type' = 'full_day' and coalesce(btrim(e->>'reason'),'') <> ''
     limit 1;
  end if;

  v_dow := extract(dow from p_date)::integer;
  select c.is_open, c.open_time::time, c.close_time::time
    into v_wd_open, v_wd_open_t, v_wd_close_t
    from public.working_days_config c
   where c.day_of_week = v_dow;
  v_has_wd := found;

  if v_has_wd and not coalesce(v_wd_open, false) then
    v_closed := true;
    v_closed_reason := 'Estudio fechado neste dia da semana.';
  end if;

  if p_service_id is not null and not v_closed then
    for v_period, v_pstart, v_pend in
      select ap.period_name, ap.start_time, ap.end_time
        from public.availability_periods ap
       where ap.day_of_week = v_dow and ap.is_active = true and ap.period_name = any (v_allowed)
       order by ap.start_time
    loop
      v_cursor := v_pstart;
      while v_cursor < v_pend loop
        v_end := v_cursor + (v_duration || ' minutes')::interval;
        if v_end <= v_cursor or v_end > v_pend then exit; end if;

        if v_has_wd and (v_cursor < v_wd_open_t or v_end > v_wd_close_t) then
          v_cursor := v_cursor + (v_step || ' minutes')::interval;
          continue;
        end if;

        v_status := 'available';
        v_binfo := null;
        v_ainfo := null;

        if v_is_past or (p_date = v_today and v_cursor <= v_current_time) then
          v_status := 'past';
        end if;

        if v_status <> 'past' then
          select e into v_binfo
            from jsonb_array_elements(v_blocks) e
           where e->>'block_type' = 'full_day'
              or (e->>'block_type' = 'period' and e->>'period_name' = v_period)
              or (e->>'block_type' = 'custom_slot'
                  and (e->>'start_time')::time < v_end
                  and (e->>'end_time')::time > v_cursor)
           order by case e->>'block_type' when 'full_day' then 0 when 'period' then 1 else 2 end
           limit 1;

          if v_binfo is not null then
            v_status := 'blocked';
          else
            select jsonb_build_object(
                     'id', a.id,
                     'booking_code', a.booking_code,
                     'status', a.status,
                     'start_time', to_char(a.start_time,'HH24:MI'),
                     'end_time', to_char(a.end_time,'HH24:MI'),
                     'client_name', coalesce(nullif(btrim(p.full_name), ''), nullif(btrim(pc.first_name), ''), 'Cliente'),
                     'service_name', coalesce(nullif(btrim(a.service_snapshot_name),''), nullif(btrim(a.service_name),''), nullif(btrim(s.name),''), 'Atendimento')
                   )
              into v_ainfo
              from public.appointments a
              left join public.profiles p on p.id = a.client_id
              left join public.pre_registered_clients pc on pc.id = a.pre_registered_client_id
              left join public.services s on s.id = a.service_id
             where a.appointment_date = p_date
               and a.deleted_at is null
               and a.status in ('confirmed','suspended')
               and v_cursor < (a.end_time + (v_buffer || ' minutes')::interval)
               and a.start_time < (v_end + (v_buffer || ' minutes')::interval)
             order by a.start_time
             limit 1;

            if v_ainfo is not null then
              v_status := 'booked';
            end if;
          end if;
        end if;

        if v_status = 'past' then
          v_past := v_past + 1;
        elsif v_status = 'blocked' then
          v_blocked := v_blocked + 1;
        elsif v_status = 'booked' then
          v_booked := v_booked + 1;
        else
          v_available := v_available + 1;
        end if;

        v_slots := v_slots || jsonb_build_array(jsonb_build_object(
          'slot_start', to_char(v_cursor, 'HH24:MI'),
          'slot_end', to_char(v_end, 'HH24:MI'),
          'period', v_period,
          'slot_status', v_status,
          'is_available', (v_status = 'available'),
          'block_reason', case when v_binfo is not null then v_binfo->>'reason' end,
          'block_type', case when v_binfo is not null then v_binfo->>'block_type' end,
          'block_start_time', case when v_binfo is not null then v_binfo->>'start_time' end,
          'block_end_time', case when v_binfo is not null then v_binfo->>'end_time' end,
          'appointment_id', case when v_is_admin and v_ainfo is not null then v_ainfo->>'id' end,
          'client_name', case when v_is_admin and v_ainfo is not null then v_ainfo->>'client_name' end,
          'service_name', case when v_is_admin and v_ainfo is not null then v_ainfo->>'service_name' end,
          'booking_code', case when v_is_admin and v_ainfo is not null then v_ainfo->>'booking_code' end,
          'status', case when v_is_admin and v_ainfo is not null then v_ainfo->>'status' end
        ));

        v_cursor := v_cursor + (v_step || ' minutes')::interval;
      end loop;
    end loop;
  end if;

  return jsonb_build_object(
    'date', p_date,
    'timezone', 'America/Porto_Velho',
    'is_admin_view', v_is_admin,
    'is_past_date', v_is_past,
    'is_closed_day', v_closed,
    'closed_reason', v_closed_reason,
    'is_full_day_blocked', v_full,
    'day_block_reason', v_day_reason,
    'blocks', v_blocks,
    'slots', v_slots,
    'available_count', v_available,
    'blocked_count', v_blocked,
    'booked_count', v_booked,
    'past_count', v_past,
    'total_count', jsonb_array_length(v_slots)
  );
end;
$function$;

-- ----------------------------------------------------------------------------
-- 11. get_fast_boot_context: inclui working_days (leitura publica).
-- ----------------------------------------------------------------------------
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
  v_unread integer := 0;
  v_pend_count integer := 0;
  v_modal_pend_count integer := 0;
  v_copy_item jsonb;
  v_copy_party_boot text;
  v_can_view_copyright boolean := false;
  v_tz text := 'America/Porto_Velho';
  v_policies jsonb := '{}'::jsonb;
  v_working jsonb := null;
  v_full_permissions jsonb := '{"dashboard":true,"appointments":true,"pendencies":true,"clients":true,"services_showcase":true,"finance_cash":true,"loyalty_flow":true,"notifications":true,"reviews":true,"backup":true,"settings_team":true}'::jsonb;
begin
  if v_actor is not null then
    select jsonb_build_object(
      'id', p.id,
      'role', p.role,
      'full_name', p.full_name,
      'email', p.email,
      'cpf', p.cpf,
      'phone', p.phone,
      'access_code_verified', p.access_code_verified,
      'account_status', p.account_status,
      'is_active', p.is_active,
      'blocked_until', p.blocked_until,
      'blocked_clause_code', p.blocked_clause_code,
      'ios_preferred_channel', p.ios_preferred_channel,
      'gender', p.gender,
      'resolved_gender', coalesce(p.gender, public.infer_gender_from_name(p.full_name)),
      'role_label', case
        when p.role = 'owner' then case when coalesce(p.gender, public.infer_gender_from_name(p.full_name)) = 'F' then 'Proprietaria' else 'Proprietario' end
        when p.role = 'admin' then case when coalesce(p.gender, public.infer_gender_from_name(p.full_name)) = 'F' then 'Administradora' else 'Administrador' end
        else null
      end,
      'admin_access_level', case when p.role = 'owner' then 'owner' when p.role = 'admin' then coalesce(p.admin_access_level, 'full') else null end,
      'admin_permissions', case
        when p.role = 'owner' then v_full_permissions
        when p.role = 'admin' and coalesce(p.admin_access_level, 'full') = 'full' then v_full_permissions
        when p.role = 'admin' then coalesce(p.admin_permissions, '{}'::jsonb)
        else '{}'::jsonb
      end
    ), p.role
      into v_profile, v_role
      from public.profiles p
     where p.id = v_actor
     limit 1;

    v_is_staff := coalesce(v_role in ('owner', 'admin'), false);

    if v_role = 'client' then
      update public.profiles p
         set last_portal_visit_at = now(),
             portal_visits_count = case
               when p.last_portal_visit_at is null or p.last_portal_visit_at < now() - interval '30 minutes'
                 then coalesce(p.portal_visits_count, 0) + 1
               else coalesce(p.portal_visits_count, 0)
             end
       where p.id = v_actor
         and p.role = 'client'
         and (p.last_portal_visit_at is null or p.last_portal_visit_at < now() - interval '5 minutes');
    end if;
  end if;

  v_exp := coalesce(public.get_public_client_experience_config(), '{}'::jsonb);
  v_contact := coalesce(public.get_public_studio_contact_links(), '{}'::jsonb);

  if v_actor is not null and v_role is not null then
    select count(*) into v_unread
      from public.notification_events n
      left join public.notification_user_states st
        on st.notification_id = n.id and st.user_id = v_actor
     where (case
              when v_is_staff then (n.recipient_role in ('admin', 'all') or n.recipient_user_id = v_actor)
              else (n.recipient_user_id = v_actor or n.recipient_role = 'all')
            end)
       and (v_is_staff or public.is_client_allowed_notification_event(n.event_type))
       and coalesce(st.is_read, false) = false;
  end if;

  select coalesce(nullif(btrim(bs.studio_timezone), ''), 'America/Porto_Velho')
    into v_tz
    from public.business_settings bs
   order by bs.updated_at desc
   limit 1;
  v_tz := coalesce(nullif(btrim(coalesce(v_tz, '')), ''), 'America/Porto_Velho');

  begin
    v_policies := public.get_studio_schedule_policies();
  exception when others then
    v_policies := '{}'::jsonb;
  end;

  begin
    v_working := public.get_working_days_config();
  exception when others then
    v_working := null;
  end;

  if v_is_staff and exists (select 1 from public.blocked_times b where b.end_date < (now() at time zone v_tz)::date) then
    perform public.cleanup_expired_schedule_blocks();
  end if;

  if v_is_staff then
    select count(*) into v_pend_count from public.admin_pendencies p where p.status = 'open';
  elsif v_actor is not null then
    select count(*) into v_pend_count
      from public.appointments a
     where a.client_id = v_actor
       and a.status = 'suspended'
       and a.deleted_at is null
       and a.history_deleted_at is null;
  end if;

  if v_is_staff then
    v_copy_party_boot := public.resolve_copyright_contract_party(auth.uid());
    v_can_view_copyright := (v_copy_party_boot is not null);
    v_copy_item := public.get_viewer_copyright_pendency_item();
    if v_copy_item is not null then
      v_pend_count := v_pend_count + 1;
      if coalesce((v_copy_item->>'should_show_modal')::boolean, false) then
        v_modal_pend_count := v_modal_pend_count + 1;
      end if;
    end if;
  end if;

  return jsonb_build_object(
    'ok', true,
    'authenticated', (v_actor is not null),
    'role', v_role,
    'is_staff', v_is_staff,
    'profile', v_profile,
    'experience_config', v_exp,
    'contact_links', jsonb_build_object(
      'studio_name', v_contact ->> 'studio_name',
      'whatsapp_official_link', v_contact ->> 'whatsapp_official_link',
      'instagram_official_url', v_contact ->> 'instagram_official_url',
      'phone_whatsapp', v_contact ->> 'phone_whatsapp'
    ),
    'unread_notifications_count', v_unread,
    'open_pendencies_count', v_pend_count,
    'modal_pendencies_count', v_modal_pend_count,
    'has_pending_copyright_signature', (v_copy_item is not null),
    'can_view_copyright_contract', v_can_view_copyright,
    'copyright_contract_party', v_copy_party_boot,
    'studio_policies', v_policies,
    'working_days', v_working,
    'timezone', v_tz,
    'server_time', now(),
    'server_clock', public.get_server_clock_context()
  );
end;
$function$;

-- Recarrega o schema cache do PostgREST
notify pgrst, 'reload schema';
