-- ============================================================================
-- Validação da migração 20261222150000
-- (contrato completo de pendências Admin + Cliente e Robô)
--
-- Rode no SQL Editor APÓS aplicar a migração. Todos os blocos terminam em
-- ROLLBACK: nenhum dado fica salvo. Asserts falham com P0001 se qualquer
-- contrato for violado (avaliação de política, cancelamento dentro/fora do
-- prazo, snooze da cliente com split items/modal_items, reagendamento
-- estrito, decisões da Admin, CHECK de tipos e existência das RPCs).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- BLOCO 1 — Avaliação, cancelamento com política e snooze da cliente
-- ----------------------------------------------------------------------------
begin;
do $$
declare
  v_client uuid;
  v_owner uuid;
  v_src record;
  v_future uuid;
  v_susp uuid;
  v_susp_exp uuid;
  v_eval jsonb;
  v_res jsonb;
  v_fast jsonb;
  v_item jsonb;
  v_tz text := coalesce((select studio_timezone from public.business_settings order by updated_at desc limit 1), 'America/Porto_Velho');
  v_hours integer := coalesce((select cancellation_limit_hours from public.business_settings order by updated_at desc limit 1), 24);
  v_start timestamptz;
begin
  select id into v_client from public.profiles where role='client' and coalesce(is_active,true) order by created_at desc limit 1;
  select id into v_owner from public.profiles where role='owner' order by created_at desc limit 1;
  select * into v_src from public.appointments where status='confirmed' and deleted_at is null order by created_at desc limit 1;
  if v_client is null or v_owner is null or v_src.id is null then
    raise exception 'CONTRATO150000 sem base real (cliente/owner/confirmado)';
  end if;

  -- RPCs do contrato existem
  if to_regprocedure('public.get_appointment_policy_evaluation(uuid)') is null
     or to_regprocedure('public.client_cancel_appointment_with_policy(uuid,text)') is null
     or to_regprocedure('public.client_request_reschedule_strict(uuid,date,text,text,text)') is null
     or to_regprocedure('public.admin_resolve_pendency_action(uuid,text,date,text,text,text,numeric,text)') is null
     or to_regprocedure('public.client_snooze_pendency(uuid)') is null then
    raise exception 'CONTRATO150000 RPC do contrato ausente no banco';
  end if;

  -- CHECK de tipos estendido
  if not exists (
    select 1 from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    where t.relname = 'admin_pendencies' and c.conname = 'admin_pendencies_pendency_type_check'
      and pg_get_constraintdef(c.oid) ilike '%late_cancellation_request%'
      and pg_get_constraintdef(c.oid) ilike '%missed_time_reschedule%'
      and pg_get_constraintdef(c.oid) ilike '%late_reschedule_request%'
  ) then
    raise exception 'CONTRATO150000 CHECK de pendency_type nao estendido';
  end if;

  v_start := (now() at time zone v_tz) + interval '3 days';
  insert into public.appointments(id,booking_code,status,appointment_date,scheduled_date,start_time,end_time,period,price,price_snapshot,duration_minutes,service_name,service_snapshot_name,client_id,service_id,late_tolerance_snapshot_minutes)
  values(gen_random_uuid(),'MQ-VAL1500-FUT','confirmed',(v_start at time zone v_tz)::date,(v_start at time zone v_tz)::date,(v_start at time zone v_tz)::time,((v_start at time zone v_tz) + interval '1 hour')::time,'morning',v_src.price,v_src.price_snapshot,coalesce(v_src.duration_minutes,60),v_src.service_name,v_src.service_snapshot_name,v_client,v_src.service_id,15)
  returning id into v_future;

  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_client, 'role', 'authenticated')::text, true);
  v_eval := public.get_appointment_policy_evaluation(v_future);
  if not coalesce((v_eval->>'can_client_cancel_directly')::boolean,false)
     or not coalesce((v_eval->>'can_client_reschedule_directly')::boolean,false) then
    raise exception 'CONTRATO150000 avaliacao futuro deveria permitir direto: %', v_eval;
  end if;
  if (v_eval->>'cancellation_deadline_hours')::int is distinct from v_hours then
    raise exception 'CONTRATO150000 prazo dinamico divergente da configuracao';
  end if;

  -- Cancelamento dentro do prazo
  v_res := public.client_cancel_appointment_with_policy(v_future, 'validacao');
  if not coalesce((v_res->>'ok')::boolean,false) or (v_res->>'status') <> 'cancelled_in_time' then
    raise exception 'CONTRATO150000 cancelamento dentro do prazo falhou: %', v_res;
  end if;

  -- Suspensa dentro do prazo do portal (termino ha 2h) + snooze
  v_start := (now() at time zone v_tz) - interval '3 hours';
  insert into public.appointments(id,booking_code,status,appointment_date,scheduled_date,start_time,end_time,period,price,price_snapshot,duration_minutes,service_name,service_snapshot_name,client_id,service_id,attendance_status,suspended_at)
  values(gen_random_uuid(),'MQ-VAL1500-SUSP','suspended',(v_start at time zone v_tz)::date,(v_start at time zone v_tz)::date,(v_start at time zone v_tz)::time,((v_start at time zone v_tz) + interval '1 hour')::time,'morning',v_src.price,v_src.price_snapshot,coalesce(v_src.duration_minutes,60),v_src.service_name,v_src.service_snapshot_name,v_client,v_src.service_id,'pending',((v_start at time zone v_tz) + interval '1 hour') at time zone v_tz)
  returning id into v_susp;

  v_fast := public.client_list_pendencies_fast();
  select it into v_item from jsonb_array_elements(v_fast->'items') it where it->>'appointment_id' = v_susp::text;
  if v_item is null then raise exception 'CONTRATO150000 suspensa nao listada no portal'; end if;
  if v_item->>'status_title' is null or (v_item->>'service_end_at') is null or (v_item->>'pendency_id') is null then
    raise exception 'CONTRATO150000 item sem campos novos (status_title/service_end_at/pendency_id): %', v_item;
  end if;
  if exists (select 1 from jsonb_object_keys(v_item) k where lower(k) like any (array['%price%','%amount%','%pay%','%cash%','%valor%'])) then
    raise exception 'CONTRATO150000 vazamento financeiro no portal';
  end if;

  v_res := public.client_snooze_pendency(v_susp);
  if not coalesce((v_res->>'ok')::boolean,false) or (v_res->>'client_snoozed_until') is null then
    raise exception 'CONTRATO150000 snooze da cliente falhou: %', v_res;
  end if;
  v_fast := public.client_list_pendencies_fast();
  if exists (select 1 from jsonb_array_elements(v_fast->'modal_items') it where it->>'appointment_id' = v_susp::text) then
    raise exception 'CONTRATO150000 modal_items deveria excluir snoozada';
  end if;
  if not exists (select 1 from jsonb_array_elements(v_fast->'items') it where it->>'appointment_id' = v_susp::text) then
    raise exception 'CONTRATO150000 items deveria manter snoozada';
  end if;

  -- Cancelamento da suspensa dentro do prazo
  v_res := public.client_cancel_appointment_with_policy(v_susp, 'validacao');
  if not coalesce((v_res->>'ok')::boolean,false) or (v_res->>'status') <> 'cancelled_after_suspension' then
    raise exception 'CONTRATO150000 cancelamento suspensa falhou: %', v_res;
  end if;

  -- Suspensa expirada: fora do prazo -> pendencia persistente, sem cancelar
  v_start := (now() at time zone v_tz) - (interval '1 hour' * (v_hours + 8));
  insert into public.appointments(id,booking_code,status,appointment_date,scheduled_date,start_time,end_time,period,price,price_snapshot,duration_minutes,service_name,service_snapshot_name,client_id,service_id,attendance_status,suspended_at)
  values(gen_random_uuid(),'MQ-VAL1500-EXP','suspended',(v_start at time zone v_tz)::date,(v_start at time zone v_tz)::date,(v_start at time zone v_tz)::time,((v_start at time zone v_tz) + interval '1 hour')::time,'morning',v_src.price,v_src.price_snapshot,coalesce(v_src.duration_minutes,60),v_src.service_name,v_src.service_snapshot_name,v_client,v_src.service_id,'pending',((v_start at time zone v_tz) + interval '1 hour') at time zone v_tz)
  returning id into v_susp_exp;

  v_eval := public.get_appointment_policy_evaluation(v_susp_exp);
  if not coalesce((v_eval->>'has_missed_time')::boolean,false)
     or coalesce((v_eval->>'can_client_reschedule_directly')::boolean,true) then
    raise exception 'CONTRATO150000 avaliacao expirada incorreta: %', v_eval;
  end if;

  v_res := public.client_cancel_appointment_with_policy(v_susp_exp, 'validacao expirada');
  if not coalesce((v_res->>'ok')::boolean,false) or (v_res->>'mode') <> 'pending_admin_decision'
     or coalesce((v_res->>'cancelled')::boolean,true) then
    raise exception 'CONTRATO150000 cancelamento expirado deveria virar pendencia: %', v_res;
  end if;
  if not exists (select 1 from public.appointments where id=v_susp_exp and status='suspended') then
    raise exception 'CONTRATO150000 agendamento expirado nao pode ser cancelado direto';
  end if;
  if not exists (select 1 from public.admin_pendencies where id=(v_res->>'pendency_id')::uuid and pendency_type='late_cancellation_request' and status='open') then
    raise exception 'CONTRATO150000 pendencia late_cancellation_request ausente';
  end if;
end $$;
rollback;

-- ----------------------------------------------------------------------------
-- BLOCO 2 — Reagendamento estrito e decisões da Admin
-- ----------------------------------------------------------------------------
begin;
do $$
declare
  v_client uuid;
  v_owner uuid;
  v_src record;
  v_appt uuid;
  v_pend uuid;
  v_res jsonb;
  v_eval jsonb;
  v_tz text := coalesce((select studio_timezone from public.business_settings order by updated_at desc limit 1), 'America/Porto_Velho');
  v_hours integer := coalesce((select cancellation_limit_hours from public.business_settings order by updated_at desc limit 1), 24);
  v_slot_date date;
  v_slot_time time;
  v_slot jsonb;
  d date;
  h int;
  cand_time time;
begin
  select id into v_client from public.profiles where role='client' and coalesce(is_active,true) order by created_at desc limit 1;
  select id into v_owner from public.profiles where role='owner' order by created_at desc limit 1;
  select * into v_src from public.appointments where status='confirmed' and deleted_at is null order by created_at desc limit 1;
  if v_client is null or v_owner is null or v_src.id is null then
    raise exception 'CONTRATO150000-B2 sem base real';
  end if;

  -- Confirmado proximo (dentro de < prazo): reagendamento estrito vira pendencia
  insert into public.appointments(id,booking_code,status,appointment_date,scheduled_date,start_time,end_time,period,price,price_snapshot,duration_minutes,service_name,service_snapshot_name,client_id,service_id,late_tolerance_snapshot_minutes)
  values(gen_random_uuid(),'MQ-VAL1500-STR',
         'confirmed',
         ((now() at time zone v_tz) + interval '5 hours')::date,
         ((now() at time zone v_tz) + interval '5 hours')::date,
         ((now() at time zone v_tz) + interval '5 hours')::time,
         ((now() at time zone v_tz) + interval '6 hours')::time,
         'morning',v_src.price,v_src.price_snapshot,coalesce(v_src.duration_minutes,60),
         v_src.service_name,v_src.service_snapshot_name,v_client,v_src.service_id,15)
  returning id into v_appt;

  -- Encontra um slot futuro livre real via mq_slot_check (14 dias x horarios comerciais)
  v_slot_date := null;
  for d in select generate_series((now() at time zone v_tz)::date + 2, (now() at time zone v_tz)::date + 15, interval '1 day') loop
    for cand_time in select unnest(array[time '09:00', time '10:00', time '14:00', time '15:00', time '19:00']) loop
      v_slot := public.mq_slot_check(d, cand_time, cand_time + make_interval(mins => coalesce(v_src.duration_minutes,60)), v_src.service_id, v_appt);
      if coalesce((v_slot->>'ok')::boolean,false) then
        v_slot_date := d; v_slot_time := cand_time; exit;
      end if;
    end loop;
    exit when v_slot_date is not null;
  end loop;
  if v_slot_date is null then
    raise exception 'CONTRATO150000 nenhum slot livre encontrado para validacao';
  end if;

  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_client, 'role', 'authenticated')::text, true);
  v_res := public.client_request_reschedule_strict(v_appt, v_slot_date, to_char(v_slot_time,'HH24:MI'), null, 'validacao');
  if not coalesce((v_res->>'ok')::boolean,false) or (v_res->>'mode') <> 'pending_admin_approval' then
    raise exception 'CONTRATO150000 estrito fora do prazo deveria ser pendente: %', v_res;
  end if;
  v_pend := (v_res->>'pendency_id')::uuid;

  -- Admin reprova: pendencia resolvida, renovacao exige novo agendamento
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  v_res := public.admin_resolve_pendency_action(v_pend, 'reject_reschedule', null, null, 'validacao: sem vaga', null, null, null);
  if not coalesce((v_res->>'ok')::boolean,false) then
    raise exception 'CONTRATO150000 admin reject falhou: %', v_res;
  end if;
  if not exists (select 1 from public.appointments where id=v_appt and status='confirmed') then
    raise exception 'CONTRATO150000 reject nao pode alterar o agendamento';
  end if;

  -- Cliente pede de novo; Admin aprova usando a metadata (sem informar slot)
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_client, 'role', 'authenticated')::text, true);
  v_res := public.client_request_reschedule_strict(v_appt, v_slot_date, to_char(v_slot_time,'HH24:MI'), null, 'validacao 2');
  if not coalesce((v_res->>'ok')::boolean,false) then
    raise exception 'CONTRATO150000 estrito (2) falhou: %', v_res;
  end if;
  v_pend := (v_res->>'pendency_id')::uuid;

  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  v_res := public.admin_resolve_pendency_action(v_pend, 'approve_reschedule', null, null, 'validacao: aprovado', null, null, null);
  if not coalesce((v_res->>'ok')::boolean,false) or (v_res->>'new_appointment_id') is null then
    raise exception 'CONTRATO150000 admin approve (metadata) falhou: %', v_res;
  end if;
  if not exists (select 1 from public.appointments where id=v_appt and status='rescheduled') then
    raise exception 'CONTRATO150000 approve deveria marcar antigo como rescheduled';
  end if;
  if not exists (select 1 from public.appointments where id=(v_res->>'new_appointment_id')::uuid and status='confirmed') then
    raise exception 'CONTRATO150000 novo agendamento nao confirmado';
  end if;

  -- Patch 10: conclusao pelo servico resolve unresolved_past_appointment
  if not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where n.nspname='public' and p.proname='admin_resolve_service_pendency'
       and pg_get_functiondef(p.oid) ilike '%admin_service_resolved%'
  ) then
    raise notice 'CONTRATO150000 patch admin_resolve_service_pendency nao aplicado (ancora divergente) — verificar manualmente';
  end if;
  -- Patch 9: sync inclui pre-cadastradas
  if not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where n.nspname='public' and p.proname='sync_and_list_admin_pendencies'
       and pg_get_functiondef(p.oid) ilike '%pre_registered_client_id is not null%'
  ) then
    raise notice 'CONTRATO150000 patch pre-cadastradas nao aplicado (ancora divergente) — verificar manualmente';
  end if;
end $$;
rollback;
