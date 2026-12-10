-- ============================================================================
-- Validação de system_archives, exclusão LGPD e notificações completas
--
-- Rode o bloco inteiro no SQL Editor do Supabase.
-- Tudo roda em UMA transação e termina em ROLLBACK: nada fica no banco.
-- O UUID abaixo é o owner do projeto. Troque se rodar em outro ambiente.
-- ============================================================================

begin;

select set_config(
  'request.jwt.claims',
  '{"sub":"036154ee-d65b-47b4-b6c7-237193cf7089","role":"authenticated"}',
  true
);

do $teste$
declare
  v_owner uuid := '036154ee-d65b-47b4-b6c7-237193cf7089';
  v_client uuid;
  v_service uuid;
  v_day date;
  v_start time := time '10:00';
  v_end time := time '11:00';
  v_period text := 'morning';
  v_apt uuid;
  v_apt2 uuid;
  v_apt3 uuid;
  v_apt4 uuid;
  v_notif uuid;
  v_notif2 uuid;
  v_notif3 uuid;
  v_detail jsonb;
  v_del jsonb;
  v_erase jsonb;
  v_pop jsonb;
  v_full jsonb;
  v_client_list jsonb;
  v_cleared integer;
  v_count integer;
  v_full_before integer;
  v_i integer;
begin
  -- 0. Serviço e dia livre --------------------------------------------------
  select id into v_service
  from public.services
  order by created_at
  limit 1;

  if v_service is null then
    insert into public.services (name, price, duration_minutes, is_published)
    values ('TESTE ARQUIVO', 100, 60, true)
    returning id into v_service;
  end if;

  for v_i in 1..400 loop
    v_day := current_date + v_i;

    if not exists (
      select 1
      from public.appointments a
      where a.appointment_date = v_day
        and a.status in ('confirmed', 'in_progress')
    ) then
      exit;
    end if;
  end loop;

  -- 1. Arquivamento automático ao CONCLUIR ----------------------------------
  insert into public.appointments (
    client_id, service_id, service_name, service_snapshot_name,
    price, price_snapshot, duration_minutes,
    scheduled_date, appointment_date, start_time, end_time, period,
    status, booking_origin, booking_code, late_tolerance_snapshot_minutes
  ) values (
    v_owner, v_service, 'TESTE ARQUIVO', 'TESTE ARQUIVO',
    100, 100, 60,
    v_day, v_day, v_start, v_end, v_period,
    'confirmed', 'standard', 'TESTE-ARQ-0001', 15
  )
  returning id into v_apt;

  update public.appointments set status = 'completed' where id = v_apt;

  if not exists (
    select 1 from public.system_archives ar
    where ar.source_table = 'appointments'
      and ar.source_record_id = v_apt
      and ar.archive_category = 'appointment_completed'
  ) then
    raise exception 'TESTE 1 falhou: conclusão não arquivada.';
  end if;

  if not exists (
    select 1 from public.system_archives ar
    where ar.source_record_id = v_apt
      and ar.archive_category = 'appointment_completed'
      and ar.payload ? 'booking_code'
      and ar.payload ? 'payments_summary'
      and ar.payload ? 'status_history'
      and ar.payload ->> 'client_name' is not null
      and ar.payload ->> 'service_name' = 'TESTE ARQUIVO'
      and ar.amount_snapshot = 100
  ) then
    raise exception 'TESTE 1 falhou: payload incompleto.';
  end if;

  if (select archived_at from public.appointments where id = v_apt) is null then
    raise exception 'TESTE 1 falhou: appointments.archived_at vazio.';
  end if;

  select count(*) into v_count
  from public.system_archives ar
  where ar.source_record_id = v_apt
    and ar.archive_category = 'appointment_completed';

  if v_count <> 1 then
    raise exception 'TESTE 1 falhou: % arquivos de conclusão para o mesmo registro.', v_count;
  end if;

  -- 2. Arquivamento automático ao CANCELAR ----------------------------------
  insert into public.appointments (
    client_id, service_id, service_name, service_snapshot_name,
    price, price_snapshot, duration_minutes,
    scheduled_date, appointment_date, start_time, end_time, period,
    status, booking_origin, booking_code, late_tolerance_snapshot_minutes
  ) values (
    v_owner, v_service, 'TESTE ARQUIVO', 'TESTE ARQUIVO',
    100, 100, 60,
    v_day, v_day, time '12:00', time '13:00', v_period,
    'confirmed', 'standard', 'TESTE-ARQ-0002', 15
  )
  returning id into v_apt2;

  update public.appointments
     set status = 'cancelled_by_admin',
         cancellation_reason = 'Teste de cancelamento'
   where id = v_apt2;

  if not exists (
    select 1 from public.system_archives ar
    where ar.source_record_id = v_apt2
      and ar.archive_category = 'appointment_cancelled'
      and ar.archive_reason = 'Teste de cancelamento'
  ) then
    raise exception 'TESTE 2 falhou: cancelamento não arquivado.';
  end if;

  -- 3. Exclusão lógica pelo painel -----------------------------------------
  insert into public.appointments (
    client_id, service_id, service_name, service_snapshot_name,
    price, price_snapshot, duration_minutes,
    scheduled_date, appointment_date, start_time, end_time, period,
    status, booking_origin, booking_code, late_tolerance_snapshot_minutes
  ) values (
    v_owner, v_service, 'TESTE ARQUIVO', 'TESTE ARQUIVO',
    100, 100, 60,
    v_day, v_day, time '14:00', time '15:00', v_period,
    'confirmed', 'standard', 'TESTE-ARQ-0003', 15
  )
  returning id into v_apt3;

  v_del := public.admin_soft_delete_appointment(v_apt3, 'Teste de exclusão');

  if (v_del ->> 'ok')::boolean is not true then
    raise exception 'TESTE 3 falhou: %', v_del;
  end if;

  if not exists (
    select 1 from public.system_archives ar
    where ar.source_record_id = v_apt3
      and ar.archive_category = 'appointment_deleted'
  ) then
    raise exception 'TESTE 3 falhou: exclusão não arquivada.';
  end if;

  if (select status from public.appointments where id = v_apt3) <> 'cancelled_by_admin' then
    raise exception 'TESTE 3 falhou: status não foi liberado.';
  end if;

  if (select slot_released from public.appointments where id = v_apt3) is not true then
    raise exception 'TESTE 3 falhou: vaga futura não foi liberada.';
  end if;

  if (select deleted_by from public.appointments where id = v_apt3) is distinct from v_owner then
    raise exception 'TESTE 3 falhou: deleted_by incorreto.';
  end if;

  v_del := public.admin_soft_delete_appointment(v_apt3, 'Repetido');

  if (v_del ->> 'code') <> 'already_deleted' then
    raise exception 'TESTE 3 falhou: segunda exclusão deveria recusar.';
  end if;

  -- 4. Notificação: detalhe rico, leitura e limpeza do popup ----------------
  insert into public.notification_events (
    recipient_role, recipient_user_id, event_type, category, severity,
    title, message, summary_short,
    related_entity_type, related_entity_id, action_url, metadata
  ) values (
    'admin', null, 'record_archived', 'general', 'info',
    'TESTE arquivo', 'Mensagem de teste', 'Resumo de teste',
    'appointment', v_apt, '/admin/agenda', '{"origem":"teste"}'::jsonb
  )
  returning id into v_notif;

  insert into public.notification_events (
    recipient_role, event_type, category, severity,
    title, message, metadata
  ) values (
    'admin', 'general', 'general', 'info',
    'TESTE popup', 'Segunda notificação de teste', '{}'::jsonb
  )
  returning id into v_notif2;

  v_detail := public.get_notification_detail(v_notif);

  if (v_detail ->> 'ok')::boolean is not true then
    raise exception 'TESTE 4 falhou: detalhe indisponível.';
  end if;

  if (v_detail -> 'related_data' -> 'appointment' ->> 'id') is distinct from v_apt::text then
    raise exception 'TESTE 4 falhou: related_data.appointment.';
  end if;

  if jsonb_array_length(v_detail -> 'related_data' -> 'status_history') < 1 then
    raise exception 'TESTE 4 falhou: histórico de status vazio.';
  end if;

  if not (v_detail -> 'available_actions') ? 'open_appointment' then
    raise exception 'TESTE 4 falhou: available_actions.';
  end if;

  if (v_detail -> 'notification' ->> 'is_read')::boolean is not true then
    raise exception 'TESTE 4 falhou: notificação não marcada como lida.';
  end if;

  if not exists (
    select 1 from public.notification_user_states st
    where st.notification_id = v_notif
      and st.user_id = v_owner
      and st.is_read
  ) then
    raise exception 'TESTE 4 falhou: estado de leitura não gravado.';
  end if;

  if (v_detail -> 'related_data' -> 'archive') is null then
    raise exception 'TESTE 4 falhou: arquivo relacionado ausente.';
  end if;

  v_full_before := (public.get_my_notifications('full') ->> 'total')::integer;

  if v_full_before < 2 then
    raise exception 'TESTE 4 falhou: tela completa com % itens.', v_full_before;
  end if;

  v_cleared := public.clear_quick_notifications_panel();

  if v_cleared < 1 then
    raise exception 'TESTE 4 falhou: nada foi limpo do popup.';
  end if;

  v_pop := public.get_my_notifications('popover');

  if jsonb_array_length(v_pop -> 'items') <> 0 then
    raise exception 'TESTE 4 falhou: popup ainda tem % itens.', jsonb_array_length(v_pop -> 'items');
  end if;

  if (v_pop ->> 'unread_popover_count')::integer <> 0 then
    raise exception 'TESTE 4 falhou: contador do popup não zerou.';
  end if;

  v_full := public.get_my_notifications('full');

  if (v_full ->> 'total')::integer <> v_full_before then
    raise exception 'TESTE 4 falhou: tela completa perdeu itens.';
  end if;

  if not exists (
    select 1
    from jsonb_array_elements(v_full -> 'items') e
    where (e ->> 'id')::uuid = v_notif
  ) then
    raise exception 'TESTE 4 falhou: notificação limpa do popup sumiu da tela completa.';
  end if;

  if not public.mark_notification_read(v_notif2, false) then
    raise exception 'TESTE 4 falhou: mark_notification_read.';
  end if;

  if not exists (
    select 1 from public.notification_user_states st
    where st.notification_id = v_notif2
      and st.user_id = v_owner
      and st.is_read
  ) then
    raise exception 'TESTE 4 falhou: leitura simples não gravada.';
  end if;

  -- 5. Listagem de arquivos -------------------------------------------------
  v_full := public.list_system_archives('appointment_completed', 'TESTE', null, null, 50, 0);

  if jsonb_array_length(v_full -> 'items') < 1 then
    raise exception 'TESTE 5 falhou: listagem de arquivos vazia.';
  end if;

  if (v_full -> 'counters' ->> 'total')::integer < 1 then
    raise exception 'TESTE 5 falhou: contadores.';
  end if;

  -- 6. Cliente: visibilidade, detalhe e exclusão LGPD -----------------------
  select id into v_client
  from public.profiles
  where role = 'client'
    and is_active
  order by created_at
  limit 1;

  if v_client is null then
    raise notice 'TESTE 6 ignorado: nenhum perfil de cliente ativo no banco.';
  else
    insert into public.notification_events (
      recipient_role, recipient_user_id, event_type, category, severity,
      title, message, related_entity_type, related_entity_id, metadata
    ) values (
      'client', v_client, 'receipt_issued', 'payments', 'success',
      'TESTE cliente', 'Notificação da cliente',
      'system', null, '{}'::jsonb
    )
    returning id into v_notif3;

    perform set_config(
      'request.jwt.claims',
      jsonb_build_object('sub', v_client, 'role', 'authenticated')::text,
      true
    );

    -- RLS direta na tabela: a cliente não enxerga eventos de admin.
    execute 'set local role authenticated';

    select count(*) into v_count
    from public.notification_events n
    where n.recipient_role = 'admin';

    if v_count <> 0 then
      raise exception 'TESTE 6 falhou: RLS deixou a cliente ler % eventos de admin.', v_count;
    end if;

    select count(*) into v_count
    from public.system_archives ar
    where ar.is_anonymized = true;

    if v_count <> 0 then
      raise exception 'TESTE 6 falhou: RLS deixou a cliente ler arquivos anonimizados.';
    end if;

    select count(*) into v_count
    from public.notification_events n
    where n.id = v_notif3;

    if v_count <> 1 then
      raise exception 'TESTE 6 falhou: RLS escondeu a notificação da cliente.';
    end if;

    execute 'reset role';

    v_client_list := public.get_my_notifications('full');

    if not exists (
      select 1
      from jsonb_array_elements(v_client_list -> 'items') e
      where (e ->> 'id')::uuid = v_notif3
    ) then
      raise exception 'TESTE 6 falhou: cliente não viu a própria notificação.';
    end if;

    if exists (
      select 1
      from jsonb_array_elements(v_client_list -> 'items') e
      where (e ->> 'id')::uuid = v_notif
    ) then
      raise exception 'TESTE 6 falhou: cliente viu notificação de admin.';
    end if;

    if (public.get_notification_detail(v_notif) ->> 'code') <> 'forbidden' then
      raise exception 'TESTE 6 falhou: detalhe de admin liberado para cliente.';
    end if;

    if (public.get_notification_detail(v_notif3) ->> 'ok')::boolean is not true then
      raise exception 'TESTE 6 falhou: cliente não abriu a própria notificação.';
    end if;

    -- Agendamento concluído da cliente, para arquivar antes da exclusão.
    insert into public.appointments (
      client_id, service_id, service_name, service_snapshot_name,
      price, price_snapshot, duration_minutes,
      scheduled_date, appointment_date, start_time, end_time, period,
      status, booking_origin, booking_code, late_tolerance_snapshot_minutes
    ) values (
      v_client, v_service, 'TESTE LGPD', 'TESTE LGPD',
      80, 80, 60,
      v_day, v_day, time '16:00', time '17:00', 'afternoon',
      'confirmed', 'standard', 'TESTE-LGPD-0001', 15
    )
    returning id into v_apt4;

    update public.appointments set status = 'completed' where id = v_apt4;

    v_erase := public.archive_and_erase_client_account(
      v_client,
      'Teste de exclusão de conta'
    );

    if (v_erase ->> 'ok')::boolean is not true then
      raise exception 'TESTE 6 falhou: %', v_erase;
    end if;

    if length(coalesce(v_erase ->> 'anon_code', '')) <> 6 then
      raise exception 'TESTE 6 falhou: código anônimo inválido.';
    end if;

    if not exists (
      select 1 from public.system_archives ar
      where (ar.id)::text = v_erase ->> 'archived_id'
        and ar.archive_category = 'client_account_deleted'
        and ar.is_anonymized
        and ar.owner_user_id is null
        and ar.source_record_id = v_client
        and ar.client_display_label like 'Cliente Excluído #%'
        and ar.payload ? 'services_history'
        and ar.payload -> 'totals' ->> 'appointments_completed' is not null
    ) then
      raise exception 'TESTE 6 falhou: dossiê anonimizado inválido.';
    end if;

    if (select full_name from public.profiles where id = v_client) not like 'Cliente Excluído #%' then
      raise exception 'TESTE 6 falhou: nome do perfil não foi ofuscado.';
    end if;

    if (select cpf from public.profiles where id = v_client) not like 'EXCL-%' then
      raise exception 'TESTE 6 falhou: CPF não foi zerado.';
    end if;

    if not exists (
      select 1 from public.system_archives ar
      where ar.source_record_id = v_apt4
        and ar.is_anonymized
        and ar.owner_user_id is null
        and ar.payload ->> 'client_name' like 'Cliente Excluído #%'
    ) then
      raise exception 'TESTE 6 falhou: arquivo anterior não foi anonimizado.';
    end if;

    if exists (select 1 from public.push_subscriptions ps where ps.user_id = v_client) then
      raise exception 'TESTE 6 falhou: inscrições de push continuam.';
    end if;

    if not exists (
      select 1 from public.notification_events n
      where n.event_type = 'account_deleted_archived'
        and n.related_entity_id = (v_erase ->> 'archived_id')::uuid
    ) then
      raise exception 'TESTE 6 falhou: administradora não foi notificada.';
    end if;

    -- A cliente não pode excluir a conta da proprietária.
    perform set_config(
      'request.jwt.claims',
      '{"sub":"036154ee-d65b-47b4-b6c7-237193cf7089","role":"authenticated"}',
      true
    );

    if (public.archive_and_erase_client_account(v_owner, 'Tentativa') ->> 'code') <> 'owner_protected' then
      raise exception 'TESTE 6 falhou: conta da proprietária não foi protegida.';
    end if;
  end if;

  raise notice 'Todos os testes de arquivos, LGPD e notificações passaram.';
end
$teste$;

rollback;
