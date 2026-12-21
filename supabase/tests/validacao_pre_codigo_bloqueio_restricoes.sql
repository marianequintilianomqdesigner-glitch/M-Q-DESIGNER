-- Bateria real (transacional, termina em ROLLBACK): pre-codigo legivel,
-- bloqueio temporario/indeterminado sem texto de exclusao, login moderado,
-- travas de cadastro e de pre-cadastro WhatsApp para bloqueado e banido.
begin;

do $test$
declare
  v_admin uuid := gen_random_uuid();
  v_block uuid := gen_random_uuid();
  v_ban uuid := gen_random_uuid();
  v_free uuid := gen_random_uuid();
  v_block_email text := 'teste.bloqueio.arena@example.com';
  v_ban_email text := 'teste.banido.arena@example.com';
  v_block_phone text := '69912341001';
  v_ban_phone text := '69912341002';
  v_free_phone text := '69912341003';
  v_clause text;
  v_res jsonb;
  v_notif record;
  v_pre_code text;
  v_pre_id uuid;
  v_guard_blocked boolean := false;
begin
  select clause_code into v_clause from public.privacy_policy_clauses
   where is_active = true order by clause_code limit 1;
  if v_clause is null then raise exception 'sem clausula ativa para o teste de banimento'; end if;

  insert into auth.users (id, email, created_at, updated_at) values
    (v_admin, 'arena-admin-codigo-' || replace(v_admin::text, '-', '') || '@example.com', now(), now()),
    (v_block, v_block_email, now(), now()),
    (v_ban, v_ban_email, now(), now()),
    (v_free, 'teste.livre.arena@example.com', now(), now());

  insert into public.profiles (id, role, full_name, email, cpf, phone, is_active, account_status, whatsapp_verified, access_code_verified)
  values
    (v_admin, 'owner', 'TESTE ADMIN ARENA', 'arena-admin-codigo-' || replace(v_admin::text, '-', '') || '@example.com', '11144477735', '69912341009', true, 'active', false, true),
    (v_block, 'client', 'TESTE BLOQUEIO ARENA', v_block_email, '52998224725', v_block_phone, true, 'active', false, true),
    (v_ban, 'client', 'TESTE BANIDO ARENA', v_ban_email, '39053344705', v_ban_phone, true, 'active', false, true),
    (v_free, 'client', 'TESTE LIVRE ARENA', 'teste.livre.arena@example.com', '71428793879', v_free_phone, true, 'active', false, true)
  on conflict (id) do update set
    role = excluded.role, full_name = excluded.full_name, email = excluded.email,
    cpf = excluded.cpf, phone = excluded.phone, is_active = excluded.is_active,
    account_status = excluded.account_status, whatsapp_verified = excluded.whatsapp_verified,
    access_code_verified = excluded.access_code_verified;

  perform set_config('request.jwt.claims',
    json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- TESTE 1: pre-cadastro seguro, codigo legivel e notificacao exata
  v_res := public.admin_create_pre_registered_client_safe(
    'Teste Pre Arena', 'whatsapp', '69912341004', null, null, false);
  if coalesce((v_res ->> 'created')::boolean, false) is not true then
    raise exception 'T1 criacao segura falhou: %', v_res;
  end if;
  v_pre_code := v_res ->> 'pre_client_code';
  v_pre_id := (v_res ->> 'id')::uuid;
  if v_pre_code is null or v_pre_code !~ '^PRE-[0-9]{4,}$' then
    raise exception 'T1 codigo ilegitimo: %', v_res;
  end if;

  select * into v_notif from public.notification_events
   where event_type = 'pre_registration_created' and related_entity_id = v_pre_id limit 1;
  if not found
     or v_notif.message <> 'Pre-cadastro de Teste Pre Arena criado pelo canal whatsapp. Pre-cadastro sera excluido automaticamente apos conversao para conta oficial.'
     or v_notif.notification_code <> v_pre_code
     or v_notif.metadata ->> 'situacao' <> 'Aguardando migracao para conta oficial'
     or v_notif.metadata ->> 'pre_client_code' <> v_pre_code
     or v_notif.message ilike '%clientid%' then
    raise exception 'T1 notificacao incorreta: %', v_notif;
  end if;

  -- Conversao: auto-resolve a antiga e preserva o codigo no snapshot
  insert into public.pre_registration_tokens (pre_registered_client_id, token_hash, status, expires_at, created_by)
  values (v_pre_id, 'arena-token-codigo-legivel-teste', 'active', now() + interval '1 day', v_admin);
  v_res := public.complete_preregistration_conversion('arena-token-codigo-legivel-teste', v_free);
  if coalesce((v_res ->> 'converted')::boolean, false) is not true
     or v_res ->> 'pre_client_code' <> v_pre_code then
    raise exception 'T1 conversao falhou: %', v_res;
  end if;
  select * into v_notif from public.notification_events
   where event_type = 'pre_registration_created' and related_entity_id = v_pre_id limit 1;
  if v_notif.resolution_status <> 'resolved'
     or v_notif.auto_read_reason <> 'Migrado para conta oficial e pre-cadastro excluido automaticamente' then
    raise exception 'T1 notificacao antiga nao auto-resolvida: %', v_notif;
  end if;
  if not exists (
    select 1 from public.system_archives
     where archive_category = 'converted_pre_registered_client'
       and source_record_id = v_pre_id
       and payload ->> 'pre_client_code' = v_pre_code) then
    raise exception 'T1 snapshot sem pre_client_code';
  end if;
  raise notice 'TESTE 1 OK codigo %', v_pre_code;

  -- TESTE 2: bloqueio temporario e indeterminado sem texto de exclusao
  v_res := public.admin_set_client_block_status(
    v_block, 'block_temporary', 'motivo teste temporario', v_clause, now() + interval '5 days', false);
  if v_res ->> 'account_status' <> 'blocked_temporary' then
    raise exception 'T2 bloqueio temporario falhou: %', v_res;
  end if;
  select * into v_notif from public.notification_events
   where event_type = 'account_blocked' and related_entity_id = v_block
     and metadata ->> 'block_type' = 'temporario'
   order by created_at desc limit 1;
  if not found or v_notif.message not ilike '%foi bloqueado por 5 dia(s)%'
     or v_notif.message ilike '%exclu%' or v_notif.message ilike '%conversa%'
     or v_notif.metadata ->> 'situacao' <> 'Conta bloqueada temporariamente' then
    raise exception 'T2 notificacao temporaria incorreta: %', v_notif;
  end if;
  if exists (select 1 from public.notification_events
     where event_type = 'client_account_deleted_messages' and related_entity_id = v_block) then
    raise exception 'T2 gatilho de exclusao disparou no bloqueio temporario';
  end if;

  v_res := public.admin_set_client_block_status(
    v_block, 'block_indefinite', 'motivo teste indefinido', v_clause, null, false);
  select * into v_notif from public.notification_events
   where event_type = 'account_blocked' and related_entity_id = v_block
     and metadata ->> 'block_type' = 'indeterminado'
   order by created_at desc limit 1;
  if v_notif.message not ilike '%foi bloqueado por tempo indeterminado%'
     or v_notif.message ilike '%exclu%' or v_notif.message ilike '%conversa%' then
    raise exception 'T2 notificacao indeterminada incorreta: %', v_notif;
  end if;
  if exists (select 1 from public.gmail_push_bot_queue
     where recipient_user_id = v_block
       and (email_body_text ilike '%exclu%' or email_body_text ilike '%conversa%')
       and created_at > now() - interval '5 minutes') then
    raise exception 'T2 fila gmail/push com texto de exclusao';
  end if;
  raise notice 'TESTE 2 OK';

  -- TESTE 3: login moderado + auto-desbloqueio de vencido
  v_res := public.check_client_login_moderation_status(v_block_email);
  if v_res ->> 'allowed' <> 'false' or v_res ->> 'moderation_status' <> 'blocked_indefinite'
     or v_res ? 'client_name' or v_res ? 'email' or v_res ? 'phone' or v_res ? 'cpf' then
    raise exception 'T3 login indeterminado incorreto: %', v_res;
  end if;

  v_res := public.admin_set_client_block_status(
    v_block, 'block_temporary', 'motivo teste login', v_clause, now() + interval '3 days', false);
  v_res := public.check_client_login_moderation_status('+55 ' || v_block_phone);
  if v_res ->> 'moderation_status' <> 'blocked_temporary'
     or coalesce((v_res ->> 'remaining_days')::integer, 0) < 1 then
    raise exception 'T3 login temporario incorreto: %', v_res;
  end if;

  update public.profiles set blocked_until = now() - interval '1 minute' where id = v_block;
  v_res := public.check_client_login_moderation_status(v_block_email);
  if v_res ->> 'allowed' <> 'true' then
    raise exception 'T3 auto-desbloqueio nao liberou: %', v_res;
  end if;
  if not exists (select 1 from public.profiles where id = v_block and account_status = 'active' and is_active = true) then
    raise exception 'T3 perfil vencido nao reativado';
  end if;
  raise notice 'TESTE 3 OK';

  -- TESTE 4: cadastro e pre-cadastro WhatsApp para bloqueado; desbloqueio libera
  v_res := public.admin_set_client_block_status(
    v_block, 'block_temporary', 'motivo teste cadastro', v_clause, now() + interval '7 days', false);

  if (public.validate_signup_identity_restrictions('teste bloqueio arena', '69900000000', 'outro1@example.com', '00000000191') ->> 'allowed') <> 'false'
     or (public.validate_signup_identity_restrictions('Nome Livre Um', v_block_phone, 'outro2@example.com', '00000000191') ->> 'allowed') <> 'false'
     or (public.validate_signup_identity_restrictions('Nome Livre Dois', '69900000001', v_block_email, '00000000191') ->> 'allowed') <> 'false'
     or (public.validate_signup_identity_restrictions('Nome Livre Tres', '69900000002', 'outro3@example.com', '52998224725') ->> 'allowed') <> 'false' then
    raise exception 'T4 validate_signup nao barrou campo repetido de bloqueado';
  end if;

  v_res := public.admin_check_preregistration_phone_restriction(v_block_phone);
  if v_res ->> 'restriction_kind' <> 'blocked' or v_res ->> 'can_override' <> 'false'
     or v_res ->> 'client_name' <> 'TESTE BLOQUEIO ARENA' then
    raise exception 'T4 admin_check bloqueado incorreto: %', v_res;
  end if;

  v_res := public.admin_create_pre_registered_client_safe(
    'Nao Deve Criar', 'whatsapp', v_block_phone, null, null, true);
  if v_res ->> 'created' <> 'false' then
    raise exception 'T4 pre-cadastro de bloqueado foi criado: %', v_res;
  end if;

  v_res := public.admin_set_client_block_status(v_block, 'unblock', null, null, null, false);
  if v_res ->> 'account_status' <> 'active' then
    raise exception 'T4 desbloqueio falhou: %', v_res;
  end if;
  if (public.validate_signup_identity_restrictions('teste bloqueio arena', v_block_phone, v_block_email, '52998224725') ->> 'allowed') <> 'true'
     or (public.admin_check_preregistration_phone_restriction(v_block_phone) ->> 'restricted') <> 'false' then
    raise exception 'T4 desbloqueio nao liberou as travas';
  end if;
  if not exists (select 1 from public.notification_events
     where event_type = 'account_unblocked' and related_entity_id = v_block) then
    raise exception 'T4 notificacao de desbloqueio ausente';
  end if;
  raise notice 'TESTE 4 OK';

  -- TESTE 5: banido (hashes, cadastro, login, pre-cadastro com override)
  v_res := public.admin_ban_and_erase_client(v_ban, 'motivo teste banimento', v_clause);
  if coalesce((v_res ->> 'banned')::boolean, false) is not true then
    raise exception 'T5 banimento falhou: %', v_res;
  end if;
  if not exists (select 1 from public.identity_restrictions
     where source_client_id = v_ban and restriction_type = 'banned'
       and full_name_hash is not null and original_full_name = 'TESTE BANIDO ARENA'
       and phone_hash is not null and email_hash is not null and cpf_hash is not null
       and original_phone_masked like '%1002') then
    raise exception 'T5 identity_restrictions sem hashes/nome original';
  end if;

  if (public.validate_signup_identity_restrictions('TESTE BANIDO ARENA', '69900000003', 'outro4@example.com', '00000000191') ->> 'restriction_kind') <> 'banned'
     or (public.validate_signup_identity_restrictions('Nome Livre Quatro', v_ban_phone, 'outro5@example.com', '00000000191') ->> 'allowed') <> 'false'
     or (public.validate_signup_identity_restrictions('Nome Livre Cinco', '69900000004', v_ban_email, '00000000191') ->> 'allowed') <> 'false' then
    raise exception 'T5 validate_signup nao barrou banido';
  end if;

  v_res := public.check_client_login_moderation_status(v_ban_email);
  if v_res ->> 'moderation_status' <> 'banned' or v_res ->> 'allowed' <> 'false' then
    raise exception 'T5 login banido incorreto: %', v_res;
  end if;

  v_res := public.admin_check_preregistration_phone_restriction(v_ban_phone);
  if v_res ->> 'restriction_kind' <> 'banned' or v_res ->> 'can_override' <> 'true'
     or v_res ->> 'client_name' <> 'TESTE BANIDO ARENA'
     or v_res ->> 'warning_prompt' <> 'Deseja realmente criar o pre-cadastro?' then
    raise exception 'T5 admin_check banido incorreto: %', v_res;
  end if;

  v_res := public.admin_create_pre_registered_client_safe(
    'Banido Sem Override', 'whatsapp', v_ban_phone, null, null, false);
  if v_res ->> 'created' <> 'false' then
    raise exception 'T5 banido criou sem override: %', v_res;
  end if;
  v_res := public.admin_create_pre_registered_client_safe(
    'Banido Com Override', 'whatsapp', v_ban_phone, null, null, true);
  if v_res ->> 'created' <> 'true' then
    raise exception 'T5 banido nao criou com override: %', v_res;
  end if;
  raise notice 'TESTE 5 OK';

  -- Trava no INSERT direto de perfil com telefone de banido
  begin
    insert into public.profiles (id, role, full_name, email, cpf, phone, is_active, account_status)
    values (gen_random_uuid(), 'client', 'Nome Tentativa Direta', 'tentativa.direta@example.com', '00000000191', v_ban_phone, true, 'active');
  exception when others then
    v_guard_blocked := true;
  end;
  if not v_guard_blocked then
    raise exception 'T5 trigger de INSERT nao barrou telefone banido';
  end if;

  -- TESTE 6: assinaturas e privilegios
  if not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname = 'admin_set_client_block_status'
       and pg_get_function_identity_arguments(p.oid) like 'p_client_id uuid%') then
    raise exception 'T6 assinatura admin_set_client_block_status alterada';
  end if;
  if not (has_function_privilege('anon', 'public.check_client_login_moderation_status(text)', 'execute')
      and has_function_privilege('anon', 'public.validate_signup_identity_restrictions(text,text,text,text)', 'execute')
      and has_function_privilege('authenticated', 'public.admin_check_preregistration_phone_restriction(text)', 'execute')
      and has_function_privilege('authenticated', 'public.admin_create_pre_registered_client_safe(text,text,text,text,text,boolean)', 'execute')
      and not has_function_privilege('anon', 'public.admin_check_preregistration_phone_restriction(text)', 'execute')) then
    raise exception 'T6 privilegios incorretos';
  end if;
  raise notice 'TESTE 6 OK';
end;
$test$;

select 'VALIDACAO_PRE_CODIGO_BLOQUEIO_RESTRICOES_OK' as resultado;

rollback;
