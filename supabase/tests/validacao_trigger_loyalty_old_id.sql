-- Teste do ramo DELETE de public.mq_trg_appointments_loyalty().
-- Executa somente com dados sintéticos em uma transação e termina em ROLLBACK.
-- Não chama admin_delete_appointment nem qualquer RPC destrutiva.
-- Decisão safe_subset: a fidelidade é preservada como histórico; a FK
-- loyalty_transactions_appointment_id_fkey aplica ON DELETE SET NULL.

begin;

create temporary table arena_trigger_test_result (
  status text not null,
  detail text not null,
  appointment_id uuid,
  loyalty_id uuid
) on commit drop;

do $test$
declare
  v_client uuid;
  v_appointment uuid;
  v_loyalty uuid;
  v_day date := current_date + 3650;
begin
  -- O perfil é somente lido; nenhum dado pessoal é retornado ou alterado.
  select p.id into v_client
  from public.profiles p
  where p.role = 'client' and coalesce(p.is_active, true)
  order by p.id
  limit 1;

  if v_client is null then
    raise exception 'Nenhum perfil de cliente elegível para o teste sintético.';
  end if;

  v_appointment := gen_random_uuid();

  insert into public.appointments (
    id, client_id, service_name, service_snapshot_name,
    price, price_snapshot, duration_minutes,
    scheduled_date, appointment_date, start_time, end_time, period,
    status, booking_origin, booking_code, late_tolerance_snapshot_minutes
  ) values (
    v_appointment, v_client, 'TESTE TRIGGER ARENA', 'TESTE TRIGGER ARENA',
    0, 0, 30,
    v_day, v_day, time '23:00', time '23:30', 'night',
    'cancelled_by_admin', 'standard',
    'ARENA-' || upper(substr(replace(v_appointment::text, '-', ''), 1, 12)), 15
  );

  insert into public.loyalty_transactions (
    client_id, appointment_id, points_earned, transaction_type, notes
  ) values (
    v_client, v_appointment, 1, 'earn', 'TESTE TRIGGER ARENA'
  ) returning id into v_loyalty;

  if not exists (
    select 1 from public.loyalty_transactions
    where id = v_loyalty and appointment_id = v_appointment
  ) then
    raise exception 'A fidelidade sintética não foi criada.';
  end if;

  delete from public.appointments where id = v_appointment;

  if exists (select 1 from public.appointments where id = v_appointment) then
    raise exception 'O agendamento sintético não foi excluído.';
  end if;

  if not exists (
    select 1 from public.loyalty_transactions
    where id = v_loyalty
      and appointment_id is null
      and client_id = v_client
      and transaction_type = 'earn'
  ) then
    raise exception 'A FK SET NULL não preservou a fidelidade sintética como histórico.';
  end if;

  if not exists (
    select 1 from public.system_archives
    where source_table = 'appointments'
      and source_record_id = v_appointment
      and archive_category = 'appointment_deleted'
  ) then
    raise exception 'O snapshot sintético não foi preservado em system_archives.';
  end if;

  insert into pg_temp.arena_trigger_test_result
  values (
    'ok',
    'DELETE executou; fidelidade preservada com appointment_id NULL; snapshot preservado',
    v_appointment,
    v_loyalty
  );
exception when others then
  insert into pg_temp.arena_trigger_test_result
  values ('error', format('%s | %s', SQLSTATE, SQLERRM), v_appointment, v_loyalty);
end;
$test$;

select status, detail, appointment_id, loyalty_id
from pg_temp.arena_trigger_test_result;

rollback;
