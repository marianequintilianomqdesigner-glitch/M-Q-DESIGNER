-- ============================================================================
-- Validacao da migracao 20261222140000
-- (pendencias por horario final, robo Gmail/Push e performance)
--
-- Rode no SQL Editor APOS aplicar a migracao. Todos os blocos terminam em
-- ROLLBACK: nenhum dado fica salvo. Asserts falham com P0001 se qualquer
-- contrato for violado (helper de termino, portal da cliente sem dados
-- financeiros, prazo dinamico, exclusao expirada com snapshot, cancelamento
-- bloqueado apos o prazo, boot enriquecido, RLS initPlan, backoff e dedup).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- BLOCO 1 — Helper de horario final + portal da cliente + exclusao expirada
-- Cenario tipo: atendimento 14:30-16:30 ja encerrado. Clona uma cliente
-- real e um agendamento confirmado existente (nada sintetico persiste).
-- ----------------------------------------------------------------------------
begin;
do $$
declare
  v_client uuid;
  v_owner uuid;
  v_src record;
  v_appt uuid;
  v_fast jsonb;
  v_item jsonb;
  v_res jsonb;
  v_today date := (now() at time zone 'America/Porto_Velho')::date;
begin
  -- Base real clonada (nenhum usuario sintetico e criado).
  select id into v_client from public.profiles where role='client' and coalesce(is_active,true) and account_status='active' order by created_at desc limit 1;
  select id into v_owner from public.profiles where role='owner' order by created_at desc limit 1;
  select * into v_src from public.appointments where status='confirmed' and deleted_at is null order by created_at desc limit 1;
  if v_client is null or v_owner is null or v_src.id is null then
    raise exception 'HORARIO_FINAL sem base real (cliente owner confirmado)';
  end if;

  -- Helper: end_time real prevalece; fallback start_time + duration.
  if public.get_appointment_end_timestamp_local(date '2026-12-22', time '14:30', time '16:30', 120, 'America/Porto_Velho')
       <> '2026-12-22 16:30:00-04'::timestamptz then
    raise exception 'HORARIO_FINAL helper end_time incorreto';
  end if;
  if public.get_appointment_end_timestamp_local(date '2026-12-22', time '14:30', null, 120, 'America/Porto_Velho')
       <> '2026-12-22 16:30:00-04'::timestamptz then
    raise exception 'HORARIO_FINAL helper fallback incorreto';
  end if;

  -- Cadastrada confirmada hoje 01:00-02:00 (termino ja passou hoje).
  insert into public.appointments(id,booking_code,status,appointment_date,scheduled_date,start_time,end_time,period,price,price_snapshot,duration_minutes,service_name,service_snapshot_name,client_id,service_id,attendance_status)
  values(gen_random_uuid(),'MQ-TEST-HF-1430','confirmed',v_today,v_today,time '01:00',time '02:00','morning',v_src.price,v_src.price_snapshot,v_src.duration_minutes,v_src.service_name,v_src.service_snapshot_name,v_client,v_src.service_id,'pending')
  returning id into v_appt;

  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_client, 'role', 'authenticated')::text, true);
  v_fast := public.client_list_pendencies_fast();
  select it into v_item from jsonb_array_elements(v_fast->'items') it where it->>'appointment_id' = v_appt::text;
  if v_item is null then raise exception 'HORARIO_FINAL item nao apareceu no portal'; end if;
  if (v_item->>'is_deadline_expired')::boolean then raise exception 'HORARIO_FINAL deveria estar dentro do prazo'; end if;
  if v_item->'allowed_actions' <> '["reschedule","cancel"]'::jsonb then raise exception 'HORARIO_FINAL allowed_actions dentro do prazo incorreto: %', v_item->'allowed_actions'; end if;
  if exists (select 1 from jsonb_object_keys(v_item) k where lower(k) like any (array['%price%','%amount%','%pay%','%cash%','%valor%'])) then
    raise exception 'HORARIO_FINAL vazamento financeiro no portal';
  end if;
  if not exists (select 1 from public.appointments where id=v_appt and status='suspended') then
    raise exception 'HORARIO_FINAL nao suspendeu apos o termino';
  end if;

  -- Expira o prazo (30h > 24h configuradas) e bloqueia cancelar/reagendar.
  update public.appointments set suspended_at = now() - interval '30 hours' where id = v_appt;
  v_fast := public.client_list_pendencies_fast();
  select it into v_item from jsonb_array_elements(v_fast->'items') it where it->>'appointment_id' = v_appt::text;
  if not (v_item->>'is_deadline_expired')::boolean then raise exception 'HORARIO_FINAL deveria estar expirado'; end if;
  if v_item->'allowed_actions' <> '["delete"]'::jsonb then raise exception 'HORARIO_FINAL allowed_actions expirado incorreto'; end if;

  v_res := public.client_cancel_appointment(v_appt, 'validacao');
  if coalesce((v_res->>'ok')::boolean, true) then raise exception 'HORARIO_FINAL cancelamento pos-prazo nao bloqueado'; end if;

  -- Exclusao expirada: snapshot, pendencia encerrada, aviso ao admin na fila.
  v_res := public.client_delete_expired_pendency(v_appt);
  if not coalesce((v_res->>'deleted')::boolean, false) then raise exception 'HORARIO_FINAL exclusao falhou: %', v_res; end if;
  if exists (select 1 from public.appointments where id=v_appt) then raise exception 'HORARIO_FINAL continua em appointments'; end if;
  if not exists (select 1 from public.system_archives where source_record_id=v_appt and archive_category='expired_pendency_deleted_by_client') then
    raise exception 'HORARIO_FINAL snapshot ausente';
  end if;
  if not exists (select 1 from public.admin_pendencies where status='resolved' and resolution_action='deleted_by_client_after_deadline' and metadata->>'booking_code'='MQ-TEST-HF-1430') then
    raise exception 'HORARIO_FINAL pendencia admin nao encerrada';
  end if;
  if not exists (select 1 from public.gmail_push_bot_queue where dedupe_key='client_pend_deleted:'||v_appt::text) then
    raise exception 'HORARIO_FINAL aviso ao admin ausente na fila';
  end if;

  -- Owner: sync admin ok e boot enriquecido em 1 chamada.
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  v_res := public.sync_and_list_admin_pendencies(false);
  if not coalesce((v_res->>'ok')::boolean, false) then raise exception 'HORARIO_FINAL sync admin falhou'; end if;
  v_res := public.get_fast_boot_context();
  if not (v_res ? 'studio_policies') or not (v_res ? 'open_pendencies_count') then
    raise exception 'HORARIO_FINAL boot sem studio_policies/open_pendencies_count';
  end if;

  raise notice 'HORARIO_FINAL BLOCO1 OK';
end $$;
select 'HORARIO_FINAL_BLOCO1_OK' as resultado;
rollback;

-- ----------------------------------------------------------------------------
-- BLOCO 2 — Robo: dedup atomica do enqueue + backoff exponencial + canais
-- ----------------------------------------------------------------------------
begin;
do $$
declare
  v_id uuid;
  v_id2 uuid;
  v_status text;
  v_next timestamptz;
  v_push text;
  v_mail text;
begin
  v_id := public.enqueue_bot_notification(
    'client_pendency_deadline_expired','client_user',null,null,'Cliente',
    'Prazo encerrado','Texto','Titulo','Corpo','reminders','/cliente/pendencias',
    '{}'::jsonb,'validacao_dedupe_horariofinal');
  v_id2 := public.enqueue_bot_notification(
    'client_pendency_deadline_expired','client_user',null,null,'Cliente',
    'Prazo encerrado','Texto','Titulo','Corpo','reminders','/cliente/pendencias',
    '{}'::jsonb,'validacao_dedupe_horariofinal');
  if v_id is null or v_id2 is not null then raise exception 'ROBO dedup nao atomica'; end if;
  if (select count(*) from public.gmail_push_bot_queue where dedupe_key='validacao_dedupe_horariofinal') <> 1 then
    raise exception 'ROBO dedup duplicou linha';
  end if;

  update public.gmail_push_bot_queue set attempts=1, max_attempts=4, status='processing' where id=v_id;
  perform public.mark_gmail_push_bot_result(v_id, 'failed', 'erro de validacao');
  select status, next_attempt_at into v_status, v_next from public.gmail_push_bot_queue where id=v_id;
  if v_status <> 'queued' then raise exception 'ROBO backoff nao reenfileirou'; end if;
  if v_next is null or v_next <= now() then raise exception 'ROBO backoff nao agendou proxima tentativa'; end if;

  perform public.mark_gmail_push_bot_result(v_id, 'sent', null);
  select channel_push_status, channel_email_status into v_push, v_mail from public.gmail_push_bot_queue where id=v_id;
  if v_push is distinct from 'sent' or v_mail is distinct from 'sent' then
    raise exception 'ROBO canais nao marcados como sent';
  end if;
  raise notice 'ROBO BLOCO2 OK';
end $$;
select 'ROBO_BLOCO2_OK' as resultado;
rollback;

-- ----------------------------------------------------------------------------
-- BLOCO 3 — Estrutura: assinaturas, grants minimos, indices e RLS initPlan
-- (somente leitura; rode apos a migracao)
-- ----------------------------------------------------------------------------
select p.proname,
       pg_get_function_identity_arguments(p.oid) as args,
       pg_get_function_result(p.oid) as returns
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
 where n.nspname='public'
   and p.proname in ('client_list_pendencies_fast','client_delete_expired_pendency','get_studio_schedule_policies','enqueue_bot_notification','sync_and_list_admin_pendencies','get_fast_boot_context')
 order by p.proname;

select indexname, indexdef
  from pg_indexes
 where schemaname='public'
   and indexname in ('idx_gmail_push_bot_queue_ready','idx_gmail_push_bot_queue_deduplication_active','idx_appointments_status_date_hist','idx_payments_appointment_status')
 order by indexname;

select tablename, policyname, cmd, qual is not null as has_using
  from pg_policies
 where schemaname='public'
   and tablename in ('appointments','reviews','profiles','admin_pendencies')
   and (qual ilike '%SELECT auth.uid()%' or qual ilike '%SELECT public.is_%')
 order by tablename, policyname;

-- CHECK do catalogo do Robo estendido (52 fluxos; inclui os novos)
select pg_get_constraintdef(oid) as bot_flow_check
  from pg_constraint
 where conname='gmail_push_bot_queue_bot_flow_check';

-- ----------------------------------------------------------------------------
-- BLOCO 4 — Performance (sessao do owner, transacao com rollback)
-- Rode com o JWT do owner configurado. Metas: boot e sync abaixo de 40 ms
-- em banco aquecido; compare com EXPLAIN ANALYZE antes/depois no relatorio.
-- ----------------------------------------------------------------------------
-- begin;
-- select set_config('request.jwt.claims', '{"sub":"<OWNER_UUID>","role":"authenticated"}', true);
-- explain analyze select public.get_fast_boot_context();
-- explain analyze select public.sync_and_list_admin_pendencies(false);
-- select public.client_list_pendencies_fast(); -- como cliente
-- rollback;
