-- ============================================================================
-- Testes da migração 20261222120000 (prazos dinâmicos, pendências
-- persistentes e boot sem flash)
--
-- Rode no SQL Editor APÓS aplicar a migração. Cada bloco termina em
-- ROLLBACK: nada fica salvo. Os SELECTs mostram os valores esperados de
-- cada fluxo (cancelamento no prazo, cancelamento tardio pendente,
-- suspensão com pendência, renovação/perda de tempo, reagendamento
-- direto/tardio, conclusão pix/deferred, boot e ACLs).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- BLOCO 1 — Fluxos principais de prazos e pendências
-- ----------------------------------------------------------------------------
begin;
update public.business_settings
   set cancellation_limit_hours = 24,
       late_tolerance_minutes = 15,
       slot_interval_minutes = 0,
       studio_timezone = 'America/Porto_Velho',
       morning_start='06:30'::time, morning_end='12:50'::time, afternoon_start='12:50'::time, afternoon_end='18:50'::time, night_start='18:50'::time, night_end='23:50'::time;
update public.availability_periods
   set start_time = case period_name when 'morning' then '06:30'::time when 'afternoon' then '12:50'::time else '18:50'::time end,
       end_time = case period_name when 'morning' then '12:50'::time when 'afternoon' then '18:50'::time else '23:50'::time end,
       is_active = true;

insert into auth.users(id,email,phone,raw_user_meta_data,raw_app_meta_data)
values
 ('11111111-1111-1111-1111-111111111111','admin@test.local','92999990001','{"full_name":"Admin Teste"}'::jsonb,'{}'::jsonb),
 ('22222222-2222-2222-2222-222222222222','client@test.local','92999990002','{"full_name":"Cliente Teste"}'::jsonb,'{}'::jsonb)
on conflict (id) do nothing;
update public.profiles set role='owner', full_name='Admin Teste', gender='F', is_active=true, account_status='active', access_code_verified=true where id='11111111-1111-1111-1111-111111111111';
update public.profiles set role='client', full_name='Cliente Teste', gender='F', is_active=true, account_status='active', access_code_verified=true where id='22222222-2222-2222-2222-222222222222';
select id,role,full_name,gender,account_status,is_active from profiles where id in ('11111111-1111-1111-1111-111111111111','22222222-2222-2222-2222-222222222222');

create temp table tmp_ids(
  admin_id uuid default '11111111-1111-1111-1111-111111111111',
  client_id uuid default '22222222-2222-2222-2222-222222222222',
  service_id uuid,
  appt_far uuid,
  appt_late_cancel uuid,
  appt_overdue uuid,
  appt_direct_resched uuid,
  appt_late_resched uuid,
  appt_missed uuid,
  appt_complete uuid
);
insert into tmp_ids(admin_id,client_id) values(default,default);
insert into public.services(name,price,duration_minutes,buffer_minutes,allowed_periods,is_published,sort_order)
values('Serviço Teste Prazo',80,60,0,array['morning','afternoon','night'],true,999)
returning id;
update tmp_ids set service_id=(select id from public.services where name='Serviço Teste Prazo' order by created_at desc limit 1);

-- far future within deadline
insert into public.appointments(client_id,service_id,service_name,service_snapshot_name,price,price_snapshot,duration_minutes,scheduled_date,appointment_date,start_time,end_time,period,booking_code,status,booking_origin,payment_status,attendance_status)
select client_id,service_id,'Serviço Teste Prazo','Serviço Teste Prazo',80,80,60,
 ((now() at time zone 'America/Porto_Velho') + interval '3 days')::date,
 ((now() at time zone 'America/Porto_Velho') + interval '3 days')::date,
 '10:00','11:00','morning','MQ-TEST-PRAZO-FAR','confirmed','standard','unpaid','pending'
from tmp_ids returning id;
update tmp_ids set appt_far=(select id from appointments where booking_code='MQ-TEST-PRAZO-FAR');

-- late cancel: tomorrow morning (always within next 24h)
insert into public.appointments(client_id,service_id,service_name,service_snapshot_name,price,price_snapshot,duration_minutes,scheduled_date,appointment_date,start_time,end_time,period,booking_code,status,booking_origin,payment_status,attendance_status)
select client_id,service_id,'Serviço Teste Prazo','Serviço Teste Prazo',80,80,60,
 ((now() at time zone 'America/Porto_Velho')::date + 1),
 ((now() at time zone 'America/Porto_Velho')::date + 1),
 '10:00','11:00','morning','MQ-TEST-PRAZO-LATECANCEL','confirmed','standard','unpaid','pending'
from tmp_ids returning id;
update tmp_ids set appt_late_cancel=(select id from appointments where booking_code='MQ-TEST-PRAZO-LATECANCEL');

-- overdue yesterday
insert into public.appointments(client_id,service_id,service_name,service_snapshot_name,price,price_snapshot,duration_minutes,scheduled_date,appointment_date,start_time,end_time,period,booking_code,status,booking_origin,payment_status,attendance_status)
select client_id,service_id,'Serviço Teste Prazo','Serviço Teste Prazo',80,80,60,
 ((now() at time zone 'America/Porto_Velho')::date - 1),
 ((now() at time zone 'America/Porto_Velho')::date - 1),
 '10:00','11:00','morning','MQ-TEST-PRAZO-OVERDUE','confirmed','standard','unpaid','pending'
from tmp_ids returning id;
update tmp_ids set appt_overdue=(select id from appointments where booking_code='MQ-TEST-PRAZO-OVERDUE');

-- direct reschedule original: +4 days
insert into public.appointments(client_id,service_id,service_name,service_snapshot_name,price,price_snapshot,duration_minutes,scheduled_date,appointment_date,start_time,end_time,period,booking_code,status,booking_origin,payment_status,attendance_status)
select client_id,service_id,'Serviço Teste Prazo','Serviço Teste Prazo',80,80,60,
 ((now() at time zone 'America/Porto_Velho')::date + 4), ((now() at time zone 'America/Porto_Velho')::date + 4),
 '10:00','11:00','morning','MQ-TEST-PRAZO-DIRECT','confirmed','standard','unpaid','pending'
from tmp_ids returning id;
update tmp_ids set appt_direct_resched=(select id from appointments where booking_code='MQ-TEST-PRAZO-DIRECT');

-- late reschedule original: now + 12h, 30 min (outside the 24h direct deadline, still future)
insert into public.appointments(client_id,service_id,service_name,service_snapshot_name,price,price_snapshot,duration_minutes,scheduled_date,appointment_date,start_time,end_time,period,booking_code,status,booking_origin,payment_status,attendance_status)
select client_id,service_id,'Serviço Teste Prazo','Serviço Teste Prazo',80,80,30,
 (date_trunc('hour', (now() at time zone 'America/Porto_Velho') + interval '12 hours'))::date,
 (date_trunc('hour', (now() at time zone 'America/Porto_Velho') + interval '12 hours'))::date,
 (date_trunc('hour', (now() at time zone 'America/Porto_Velho') + interval '12 hours'))::time,
 (date_trunc('hour', (now() at time zone 'America/Porto_Velho') + interval '12 hours') + interval '30 minutes')::time,
 'morning','MQ-TEST-PRAZO-LATERESCHED','confirmed','standard','unpaid','pending'
from tmp_ids returning id;
update tmp_ids set appt_late_resched=(select id from appointments where booking_code='MQ-TEST-PRAZO-LATERESCHED');

-- legacy missed_deadline yesterday afternoon
insert into public.appointments(client_id,service_id,service_name,service_snapshot_name,price,price_snapshot,duration_minutes,scheduled_date,appointment_date,start_time,end_time,period,booking_code,status,booking_origin,payment_status,attendance_status)
select client_id,service_id,'Serviço Teste Prazo','Serviço Teste Prazo',80,80,60,
 ((now() at time zone 'America/Porto_Velho')::date - 1), ((now() at time zone 'America/Porto_Velho')::date - 1),
 '13:00','14:00','afternoon','MQ-TEST-PRAZO-MISSED','missed_deadline','standard','unpaid','pending'
from tmp_ids returning id;
update tmp_ids set appt_missed=(select id from appointments where booking_code='MQ-TEST-PRAZO-MISSED');

-- complete original: yesterday evening confirmed (will suspend on sync)
insert into public.appointments(client_id,service_id,service_name,service_snapshot_name,price,price_snapshot,duration_minutes,scheduled_date,appointment_date,start_time,end_time,period,booking_code,status,booking_origin,payment_status,attendance_status)
select client_id,service_id,'Serviço Teste Prazo','Serviço Teste Prazo',80,80,60,
 ((now() at time zone 'America/Porto_Velho')::date - 1), ((now() at time zone 'America/Porto_Velho')::date - 1),
 '19:00','20:00','night','MQ-TEST-PRAZO-COMPLETE','confirmed','standard','unpaid','pending'
from tmp_ids returning id;
update tmp_ids set appt_complete=(select id from appointments where booking_code='MQ-TEST-PRAZO-COMPLETE');

select booking_code,status,appointment_date,start_time from appointments where booking_code like 'MQ-TEST-PRAZO-%' order by booking_code;
select public.get_studio_schedule_policies() as policies;
select public.get_appointment_policy_evaluation((select appt_far from tmp_ids)) as eval_far;
select public.get_appointment_policy_evaluation((select appt_late_cancel from tmp_ids)) as eval_late;

-- client direct cancel far
select set_config('request.jwt.claims', json_build_object('sub',(select client_id from tmp_ids),'role','authenticated')::text, true);
select public.client_cancel_appointment_with_policy((select appt_far from tmp_ids), 'teste cancel dentro prazo') as cancel_far;
select status from appointments where id=(select appt_far from tmp_ids);

-- client late cancel request
select public.client_cancel_appointment_with_policy((select appt_late_cancel from tmp_ids), 'preciso cancelar') as cancel_late;
select pendency_type,status,appointment_id from admin_pendencies where appointment_id=(select appt_late_cancel from tmp_ids);
select event_type,recipient_role,resolution_status,metadata->>'pendency_id' as pendency_id from notification_events where metadata->>'appointment_id'=(select appt_late_cancel from tmp_ids)::text order by created_at desc;

-- sync overdue (service context: clear claims)
select set_config('request.jwt.claims','{}',true);
select public.sync_overdue_appointments() as synced;
select status,suspended_at is not null as has_suspended_at from appointments where id=(select appt_overdue from tmp_ids);
select pendency_type,status from admin_pendencies where appointment_id=(select appt_overdue from tmp_ids);
select count(*) as pendency_notifs from notification_events where metadata->>'pendency_id' in (select id::text from admin_pendencies where appointment_id=(select appt_overdue from tmp_ids));

-- auto resolve safeguard
select public.auto_resolve_related_notifications('appointment',(select appt_overdue from tmp_ids),null,'teste salvaguarda') as auto_res;
select resolution_status from notification_events where metadata->>'pendency_id' in (select id::text from admin_pendencies where appointment_id=(select appt_overdue from tmp_ids));

-- suspended renewal as client
select set_config('request.jwt.claims', json_build_object('sub',(select client_id from tmp_ids),'role','authenticated')::text, true);
select public.request_suspended_renewal((select appt_overdue from tmp_ids), 'me atrasei') as renewal_req;
select pendency_type,status,renewal_request_id is not null as has_renewal from admin_pendencies where appointment_id=(select appt_overdue from tmp_ids) order by created_at;

-- missed_deadline renewal (legacy status) as client
select set_config('request.jwt.claims', json_build_object('sub',(select client_id from tmp_ids),'role','authenticated')::text, true);
select public.request_suspended_renewal((select appt_missed from tmp_ids), 'legado missed') as missed_renewal;
select pendency_type,status from admin_pendencies where appointment_id=(select appt_missed from tmp_ids);

-- admin sync should keep missed pendency open and list policies
select set_config('request.jwt.claims', json_build_object('sub',(select admin_id from tmp_ids),'role','authenticated')::text, true);
select public.sync_and_list_admin_pendencies(false) ->> 'ok' as sync_ok;
select (public.sync_and_list_admin_pendencies(false) -> 'counts_by_type') as counts_after_sync;
select pendency_type,status,resolution_action from admin_pendencies where appointment_id=(select appt_missed from tmp_ids);
select pendency_type,status from admin_pendencies where appointment_id=(select appt_complete from tmp_ids);
select status from appointments where id=(select appt_complete from tmp_ids);

-- boot admin/client
select public.get_fast_boot_context() -> 'studio_policies' ->> 'studio_timezone' as boot_tz;
select public.get_fast_boot_context() -> 'pendencies_summary' as boot_summary;
select set_config('request.jwt.claims', json_build_object('sub',(select client_id from tmp_ids),'role','authenticated')::text, true);
select public.get_fast_boot_context() ->> 'timezone' as boot_client_tz;
select public.get_fast_boot_context() -> 'pendencies_summary' as boot_client_summary;

-- approve suspended renewal for overdue via unified action (admin)
select set_config('request.jwt.claims', json_build_object('sub',(select admin_id from tmp_ids),'role','authenticated')::text, true);
create temp table tmp_approve as
select public.admin_resolve_pendency_action(
  (select id from admin_pendencies where appointment_id=(select appt_overdue from tmp_ids) and pendency_type='missed_time_reschedule' and status='open' limit 1),
  'approve_reschedule',
  ((now() at time zone 'America/Porto_Velho')::date + 90),
  '10:00',
  'aprovado no teste'
) as r;
select r->>'ok' as ok, r->>'code' as code, r->>'resolution_action' as action, (r->>'new_appointment_id') is not null as has_new from tmp_approve;
select status from appointments where id=(select appt_overdue from tmp_ids);
select pendency_type,status,resolution_action from admin_pendencies where appointment_id=(select appt_overdue from tmp_ids) order by created_at;

-- reject late cancellation via unified cancel
create temp table tmp_cancel_decision as
select public.admin_resolve_pendency_action(
  (select id from admin_pendencies where appointment_id=(select appt_late_cancel from tmp_ids) and pendency_type='late_cancellation_request' and status='open' limit 1),
  'cancel_appointment', null, null, 'cancelado pelo admin no teste'
) as r;
select r->>'ok' as ok, r->>'code' as code, r->>'appointment_status' as appt_status from tmp_cancel_decision;
select status from appointments where id=(select appt_late_cancel from tmp_ids);
select pendency_type,status,resolution_action from admin_pendencies where appointment_id=(select appt_late_cancel from tmp_ids);

-- complete the other overdue via unified action paid pix
create temp table tmp_complete as
select public.admin_resolve_pendency_action(
  (select id from admin_pendencies where appointment_id=(select appt_complete from tmp_ids) and pendency_type='unresolved_past_appointment' and status='open' limit 1),
  'complete', null, null, 'concluido no teste', 'pix', 80, 'pago no teste'
) as r;
select r->>'ok' as ok, r->>'code' as code, r->>'payment_status' as pay_status, r->>'payment_id' is not null as has_payment from tmp_complete;
select status,payment_status from appointments where id=(select appt_complete from tmp_ids);
select status,amount_paid,amount_pending,method,payment_type from payments where appointment_id=(select appt_complete from tmp_ids);

-- strict direct reschedule as client
select set_config('request.jwt.claims', json_build_object('sub',(select client_id from tmp_ids),'role','authenticated')::text, true);
create temp table tmp_direct as
select public.client_request_reschedule_strict(
  (select appt_direct_resched from tmp_ids),
  ((now() at time zone 'America/Porto_Velho')::date + 91),
  '13:00',
  'motivo direto',
  'obs direta'
) as r;
select r->>'ok' as ok, r->>'code' as code, r->>'mode' as mode, (r->>'new_appointment_id') is not null as has_new, (r->>'review_pendency_id') is not null as has_review from tmp_direct;
select status from appointments where id=(select appt_direct_resched from tmp_ids);
select status,appointment_date,start_time from appointments where id=(select (r->>'new_appointment_id')::uuid from tmp_direct);
select pendency_type,status from admin_pendencies where appointment_id=(select (r->>'new_appointment_id')::uuid from tmp_direct);

-- strict late reschedule as client
create temp table tmp_late_resched as
select public.client_request_reschedule_strict(
  (select appt_late_resched from tmp_ids),
  ((now() at time zone 'America/Porto_Velho')::date + 92),
  '13:00',
  'motivo tardio',
  'obs tardia'
) as r;
select r->>'ok' as ok, r->>'code' as code, r->>'mode' as mode, r->>'pendency_type' as ptype from tmp_late_resched;
select status from appointments where id=(select appt_late_resched from tmp_ids);
select status,request_kind,requested_new_date,requested_new_start_time from appointment_renewal_requests where id=(select (r->>'request_id')::uuid from tmp_late_resched);
select pendency_type,status from admin_pendencies where renewal_request_id=(select (r->>'request_id')::uuid from tmp_late_resched);

-- admin reject strict late reschedule
select set_config('request.jwt.claims', json_build_object('sub',(select admin_id from tmp_ids),'role','authenticated')::text, true);
create temp table tmp_reject as
select public.admin_resolve_pendency_action(
  (select (r->>'pendency_id')::uuid from tmp_late_resched),
  'reject_reschedule', null, null, 'rejeitado no teste'
) as r;
select r->>'ok' as ok, r->>'code' as code, r->>'resolution_action' as action from tmp_reject;
select status from appointments where id=(select appt_late_resched from tmp_ids);
select status from appointment_renewal_requests where id=(select (r->>'request_id')::uuid from tmp_late_resched);
select pendency_type,status,resolution_action from admin_pendencies where renewal_request_id=(select (r->>'request_id')::uuid from tmp_late_resched);

-- ACL checks
select
 has_function_privilege('anon','public.get_studio_schedule_policies()','execute') as anon_policies,
 has_function_privilege('authenticated','public.get_studio_schedule_policies()','execute') as auth_policies,
 has_function_privilege('authenticated','public.sync_overdue_appointments()','execute') as auth_sync,
 has_function_privilege('service_role','public.sync_overdue_appointments()','execute') as svc_sync,
 has_function_privilege('authenticated','public.auto_resolve_related_notifications(text,uuid,text,text)','execute') as auth_auto,
 has_function_privilege('authenticated','public.resolve_admin_pendency_internal(uuid,text,uuid,text)','execute') as auth_internal,
 has_function_privilege('authenticated','public.cancel_appointment_with_deadline_check(uuid,uuid,text)','execute') as auth_legacy_cancel;

rollback;

-- ----------------------------------------------------------------------------
-- BLOCO 2 — Cancelamento tardio sem valor devido + conclusão exige método
-- Esperado: late_cancellation_request com amount_due=0 e forecast_amount
-- no metadata; complete sem método/valor retorna invalid_parameters sem
-- criar pagamento e mantém a pendência aberta; deferred explícito conclui.
-- ----------------------------------------------------------------------------
begin;
insert into auth.users(id,email,phone,raw_user_meta_data,raw_app_meta_data)
values
 ('11111111-1111-1111-1111-111111111111','admin@test.local','92999990001','{"full_name":"Admin Teste"}'::jsonb,'{}'::jsonb),
 ('22222222-2222-2222-2222-222222222222','client@test.local','92999990002','{"full_name":"Cliente Teste"}'::jsonb,'{}'::jsonb)
on conflict (id) do nothing;
update public.profiles set role='owner', full_name='Admin Teste', gender='F', is_active=true, account_status='active', access_code_verified=true where id='11111111-1111-1111-1111-111111111111';
update public.profiles set role='client', full_name='Cliente Teste', gender='F', is_active=true, account_status='active', access_code_verified=true where id='22222222-2222-2222-2222-222222222222';

create temp table t2(client_id uuid default '22222222-2222-2222-2222-222222222222', admin_id uuid default '11111111-1111-1111-1111-111111111111', service_id uuid, overdue uuid, latecancel uuid);
insert into t2(client_id,admin_id) values(default,default);
insert into public.services(name,price,duration_minutes,buffer_minutes,allowed_periods,is_published,sort_order)
values('Serviço Teste 2',80,60,0,array['morning','afternoon','night'],true,998) returning id;
update t2 set service_id=(select id from public.services where name='Serviço Teste 2' order by created_at desc limit 1);

insert into public.appointments(client_id,service_id,service_name,service_snapshot_name,price,price_snapshot,duration_minutes,scheduled_date,appointment_date,start_time,end_time,period,booking_code,status,booking_origin,payment_status,attendance_status)
select client_id,service_id,'Serviço Teste 2','Serviço Teste 2',80,80,60,
 ((now() at time zone 'America/Porto_Velho')::date - 1), ((now() at time zone 'America/Porto_Velho')::date - 1),
 '10:00','11:00','morning','MQ-TEST2-OVERDUE','confirmed','standard','unpaid','pending' from t2 returning id;
update t2 set overdue=(select id from appointments where booking_code='MQ-TEST2-OVERDUE');

insert into public.appointments(client_id,service_id,service_name,service_snapshot_name,price,price_snapshot,duration_minutes,scheduled_date,appointment_date,start_time,end_time,period,booking_code,status,booking_origin,payment_status,attendance_status)
select client_id,service_id,'Serviço Teste 2','Serviço Teste 2',80,80,60,
 ((now() at time zone 'America/Porto_Velho')::date + 1), ((now() at time zone 'America/Porto_Velho')::date + 1),
 '10:00','11:00','morning','MQ-TEST2-LATECANCEL','confirmed','standard','unpaid','pending' from t2 returning id;
update t2 set latecancel=(select id from appointments where booking_code='MQ-TEST2-LATECANCEL');

select public.sync_overdue_appointments() as synced;
select pendency_type,status,amount_due from admin_pendencies where appointment_id=(select overdue from t2);
select set_config('request.jwt.claims', json_build_object('sub',(select client_id from t2),'role','authenticated')::text, true);
select public.client_cancel_appointment_with_policy((select latecancel from t2),'preciso cancelar') ->> 'code' as late_cancel_code;
select pendency_type,amount_due,metadata->>'forecast_amount' as forecast from admin_pendencies where appointment_id=(select latecancel from t2);

select set_config('request.jwt.claims', json_build_object('sub',(select admin_id from t2),'role','authenticated')::text, true);
create temp table r_no_method as
select public.admin_resolve_pendency_action(
  (select id from admin_pendencies where appointment_id=(select overdue from t2) and pendency_type='unresolved_past_appointment' and status='open' limit 1),
  'complete', null, null, 'tentativa sem pagamento'
) as r;
select r->>'ok' as ok, r->>'code' as code from r_no_method;
select status from admin_pendencies where appointment_id=(select overdue from t2) and pendency_type='unresolved_past_appointment';
select count(*) as payments_created from payments where appointment_id=(select overdue from t2);

create temp table r_deferred as
select public.admin_resolve_pendency_action(
  (select id from admin_pendencies where appointment_id=(select overdue from t2) and pendency_type='unresolved_past_appointment' and status='open' limit 1),
  'complete', null, null, 'combinado para outra data', 'deferred', null, 'deferred explicito'
) as r;
select r->>'ok' as ok, r->>'code' as code, r->>'payment_status' as pay_status from r_deferred;
select status,payment_status from appointments where id=(select overdue from t2);
select status,payment_type,amount_pending from payments where appointment_id=(select overdue from t2);
rollback;

-- ----------------------------------------------------------------------------
-- BLOCO 3 — Wrapper legado client_reschedule_appointment (assinatura viva)
-- Esperado: dentro do prazo -> direct_within_deadline e original rescheduled;
-- fora do prazo -> pending_admin_decision, original confirmed e pendência
-- late_reschedule_request aberta.
-- ----------------------------------------------------------------------------
begin;
insert into auth.users(id,email,phone,raw_user_meta_data,raw_app_meta_data)
values ('22222222-2222-2222-2222-222222222222','client@test.local','92999990002','{"full_name":"Cliente Teste"}'::jsonb,'{}'::jsonb)
on conflict (id) do nothing;
update public.profiles set role='client', full_name='Cliente Teste', gender='F', is_active=true, account_status='active', access_code_verified=true where id='22222222-2222-2222-2222-222222222222';
insert into public.services(name,price,duration_minutes,buffer_minutes,allowed_periods,is_published,sort_order)
values('Serviço Teste 3',80,60,0,array['morning','afternoon','night'],true,997) returning id;
create temp table t3(service_id uuid, direct uuid, late uuid);
insert into t3(service_id) values(null);
update t3 set service_id=(select id from public.services where name='Serviço Teste 3' order by created_at desc limit 1);
insert into public.appointments(client_id,service_id,service_name,service_snapshot_name,price,price_snapshot,duration_minutes,scheduled_date,appointment_date,start_time,end_time,period,booking_code,status,booking_origin,payment_status,attendance_status)
select '22222222-2222-2222-2222-222222222222',service_id,'Serviço Teste 3','Serviço Teste 3',80,80,60,
 ((now() at time zone 'America/Porto_Velho')::date + 3), ((now() at time zone 'America/Porto_Velho')::date + 3),
 '10:00','11:00','morning','MQ-TEST3-DIRECT','confirmed','standard','unpaid','pending' from t3 returning id;
update t3 set direct=(select id from appointments where booking_code='MQ-TEST3-DIRECT');
insert into public.appointments(client_id,service_id,service_name,service_snapshot_name,price,price_snapshot,duration_minutes,scheduled_date,appointment_date,start_time,end_time,period,booking_code,status,booking_origin,payment_status,attendance_status)
select '22222222-2222-2222-2222-222222222222',service_id,'Serviço Teste 3','Serviço Teste 3',80,80,60,
 ((now() at time zone 'America/Porto_Velho')::date + 1), ((now() at time zone 'America/Porto_Velho')::date + 1),
 '10:00','11:00','morning','MQ-TEST3-LATE','confirmed','standard','unpaid','pending' from t3 returning id;
update t3 set late=(select id from appointments where booking_code='MQ-TEST3-LATE');
select set_config('request.jwt.claims', json_build_object('sub','22222222-2222-2222-2222-222222222222','role','authenticated')::text, true);
select public.client_reschedule_appointment((select direct from t3), ((now() at time zone 'America/Porto_Velho')::date + 90), '10:00'::time, 'morning') ->> 'mode' as legacy_direct_mode;
select public.client_reschedule_appointment((select late from t3), ((now() at time zone 'America/Porto_Velho')::date + 91), '10:00'::time, 'morning') ->> 'mode' as legacy_late_mode;
select status from appointments where id=(select direct from t3);
select status from appointments where id=(select late from t3);
select pendency_type,status from admin_pendencies where appointment_id=(select late from t3);
rollback;
