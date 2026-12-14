-- Corrige o trigger de compatibilidade: ele forçava status 'pending' para
-- 'confirmed' em toda escrita, então o painel nunca recebia reservas pendentes.
-- Agora o status enviado pelo código é preservado.
--
-- O bloco que convertia 'cancelled' em 'cancelled_in_time' continua, porque os
-- endpoints antigos ainda gravam 'cancelled' e 'cancelled' não bloqueia horário.
--
-- Como 'pending' passou a existir de verdade, ele também precisa ocupar o
-- horário. Sem isso, o mesmo horário aceitaria duas reservas.

-- O CHECK da tabela não listava 'pending', então nem o banco aceitava o status.
alter table public.appointments drop constraint if exists appointments_status_check;
alter table public.appointments
  add constraint appointments_status_check check (
    status = any (array[
      'pending', 'confirmed', 'in_progress', 'completed',
      'cancelled', 'cancelled_in_time', 'rescheduled',
      'missed_deadline', 'suspended', 'cancelled_after_suspension', 'no_show'
    ]::text[])
  );

create or replace function public.sync_appointment_compat_fields()
returns trigger
language plpgsql
set search_path = 'public'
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

  -- 'pending' é um status válido e é mantido como veio.
  if new.status = 'cancelled' then
    new.status := 'cancelled_in_time';
  end if;

  return new;
end;
$$;

-- Reserva pendente ocupa o horário, igual a confirmada.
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
set search_path = 'public'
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
      and a.status in ('pending', 'confirmed', 'completed')
      and (p_exclude_appointment_id is null or a.id <> p_exclude_appointment_id)
      and p_start < (a.end_time + (coalesce(svc.buffer_minutes, 0) || ' minutes')::interval)
      and a.start_time < (p_end + (v_buffer || ' minutes')::interval)
  ) then
    return jsonb_build_object('ok', false, 'code', 'slot_taken');
  end if;

  return jsonb_build_object('ok', true, 'period', v_period);
end;
$$;
