-- Bateria real (transacional, termina em ROLLBACK): convites de equipe com
-- RBAC granular. TESTE 1 criacao e regra estrita por e-mail; TESTE 2
-- validacao publica do token; TESTE 3 edicao de permissoes e blindagens;
-- TESTE 4 revogacao, liga/desliga membro, boot context e notificacoes.

-- ============================================================
-- TESTE 1: regra estrita por e-mail + codigo ADM-XXXX + duplicado
-- ============================================================
begin;

do $test$
declare
  v_owner uuid := gen_random_uuid();
  v_client uuid := gen_random_uuid();
  v_owner_email text := 'rbac.owner.t1.' || replace(gen_random_uuid()::text, '-', '') || '@example.com';
  v_client_email text := 'rbac.cliente.t1.' || replace(gen_random_uuid()::text, '-', '') || '@example.com';
  v_new_email text := 'rbac.convidada.t1.' || replace(gen_random_uuid()::text, '-', '') || '@example.com';
  v_res jsonb;
  v_first_id uuid;
  v_pending_count integer;
  v_first_status text;
begin
  insert into auth.users (id, email, created_at, updated_at) values
    (v_owner, v_owner_email, now(), now()),
    (v_client, v_client_email, now(), now());

  insert into public.profiles (id, role, full_name, email, cpf, phone, is_active, account_status, whatsapp_verified, access_code_verified, admin_access_level, admin_permissions)
  values
    (v_owner, 'owner', 'TESTE OWNER RBAC', v_owner_email, '11144477735', '69912341009', true, 'active', false, true, 'owner',
      '{"dashboard":true,"appointments":true,"pendencies":true,"clients":true,"services_showcase":true,"finance_cash":true,"loyalty_flow":true,"notifications":true,"reviews":true,"backup":true,"settings_team":true}'::jsonb),
    (v_client, 'client', 'Teste Cliente RBAC', v_client_email, '52998224725', '69912341001', true, 'active', false, true, null, '{}'::jsonb)
  on conflict (id) do update set
    role = excluded.role, full_name = excluded.full_name, email = excluded.email,
    cpf = excluded.cpf, phone = excluded.phone, is_active = excluded.is_active,
    account_status = excluded.account_status, whatsapp_verified = excluded.whatsapp_verified,
    access_code_verified = excluded.access_code_verified,
    admin_access_level = excluded.admin_access_level, admin_permissions = excluded.admin_permissions;

  perform set_config('request.jwt.claims',
    json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);

  -- 1a: e-mail de cliente e bloqueado (somente por e-mail)
  begin
    perform public.admin_create_team_invite(v_owner, 'Nome Qualquer Teste', v_client_email, '69912341001', 'custom', '{"dashboard":true}'::jsonb, 48);
    raise exception 'T1a deveria bloquear e-mail de cliente';
  exception when others then
    if sqlerrm not like '%já pertence a uma conta de cliente%' then raise; end if;
    raise notice 'T1a bloqueio por e-mail de cliente ok';
  end;

  -- 1b: mesmo nome e telefone da cliente, e-mail novo: permitido
  v_res := public.admin_create_team_invite(v_owner, 'Teste Cliente RBAC', v_new_email, '69912341001', 'custom', '{"dashboard":true,"finance_cash":false}'::jsonb, 48);
  if coalesce(v_res ->> 'invite_code', '') !~ '^ADM-[0-9]{4,}$' then
    raise exception 'T1b codigo ilegitimo: %', v_res;
  end if;
  if v_res ->> 'status' <> 'pending' then
    raise exception 'T1b status inesperado: %', v_res;
  end if;
  if v_res -> 'permissions' ->> 'dashboard' <> 'true' or v_res -> 'permissions' ->> 'finance_cash' <> 'false' then
    raise exception 'T1b permissoes incorretas: %', v_res;
  end if;
  v_first_id := (v_res ->> 'id')::uuid;
  raise notice 'T1b convite criado com mesmo nome/telefone de cliente: %', v_res ->> 'invite_code';

  -- 1c: novo convite para o mesmo e-mail revoga o pendente anterior
  v_res := public.admin_create_team_invite(v_owner, 'Outra Pessoa T1', v_new_email, '69912341002', 'full', null, 48);
  select count(*) into v_pending_count
    from public.admin_invitations ai
   where lower(ai.email) = v_new_email and ai.status = 'pending';
  select status into v_first_status from public.admin_invitations ai where ai.id = v_first_id;
  if v_pending_count <> 1 or v_first_status <> 'revoked' then
    raise exception 'T1c duplicidade nao resolvida: pendentes=% primeiro=%', v_pending_count, v_first_status;
  end if;
  raise notice 'T1c duplicado pendente revogado ok';

  -- 1d: e-mail de admin/owner ativo e bloqueado
  begin
    perform public.admin_create_team_invite(v_owner, 'Nome Qualquer Teste', v_owner_email, '69912341003', 'custom', '{"dashboard":true}'::jsonb, 48);
    raise exception 'T1d deveria bloquear e-mail de owner ativo';
  exception when others then
    if sqlerrm not like '%já possui acesso administrativo ativo%' then raise; end if;
    raise notice 'T1d bloqueio por e-mail administrativo ativo ok';
  end;

  raise notice 'TESTE 1 OK';
end;
$test$;

rollback;

-- ============================================================
-- TESTE 2: validacao publica do token (valido, invalido,
-- expirado preguiçoso e revogado)
-- ============================================================
begin;

do $test$
declare
  v_owner uuid := gen_random_uuid();
  v_owner_email text := 'rbac.owner.t2.' || replace(gen_random_uuid()::text, '-', '') || '@example.com';
  v_email text := 'rbac.convidada.t2.' || replace(gen_random_uuid()::text, '-', '') || '@example.com';
  v_email2 text := 'rbac.convidada.t2b.' || replace(gen_random_uuid()::text, '-', '') || '@example.com';
  v_res jsonb;
  v_token text;
  v_token2 text;
  v_invite_id uuid;
  v_invite2_id uuid;
  v_status text;
begin
  insert into auth.users (id, email, created_at, updated_at) values
    (v_owner, v_owner_email, now(), now());

  insert into public.profiles (id, role, full_name, email, cpf, phone, is_active, account_status, whatsapp_verified, access_code_verified, admin_access_level, admin_permissions)
  values
    (v_owner, 'owner', 'TESTE OWNER RBAC', v_owner_email, '11144477735', '69912341009', true, 'active', false, true, 'owner',
      '{"dashboard":true,"appointments":true,"pendencies":true,"clients":true,"services_showcase":true,"finance_cash":true,"loyalty_flow":true,"notifications":true,"reviews":true,"backup":true,"settings_team":true}'::jsonb)
  on conflict (id) do update set
    role = excluded.role, full_name = excluded.full_name, email = excluded.email,
    cpf = excluded.cpf, phone = excluded.phone, is_active = excluded.is_active,
    account_status = excluded.account_status, whatsapp_verified = excluded.whatsapp_verified,
    access_code_verified = excluded.access_code_verified,
    admin_access_level = excluded.admin_access_level, admin_permissions = excluded.admin_permissions;

  perform set_config('request.jwt.claims',
    json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);

  v_res := public.admin_create_team_invite(v_owner, 'Convidada Teste T2', v_email, '69912341005', 'custom', '{"clients":true,"dashboard":true}'::jsonb, 48);
  v_token := v_res ->> 'token';
  v_invite_id := (v_res ->> 'id')::uuid;
  if v_token is null or length(v_token) < 20 then
    raise exception 'T2 token nao emitido: %', v_res;
  end if;

  -- Visao anonima (sem sub): validacao publica confiavel
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  v_res := public.public_validate_admin_invite_token(v_token);
  if coalesce((v_res ->> 'valid')::boolean, false) is not true
     or v_res -> 'invite' ->> 'access_level' <> 'custom'
     or v_res -> 'invite' -> 'permissions' ->> 'clients' <> 'true'
     or v_res -> 'invite' ->> 'invite_code' !~ '^ADM-[0-9]{4,}$' then
    raise exception 'T2 validacao publica falhou: %', v_res;
  end if;
  raise notice 'T2 token valido ok (%): %', v_res -> 'invite' ->> 'invite_code', v_res -> 'invite' ->> 'access_level';

  v_res := public.public_validate_admin_invite_token('mqt_token-invalido-de-teste-0000');
  if coalesce((v_res ->> 'valid')::boolean, true) is not false or v_res ->> 'reason' <> 'invalid' then
    raise exception 'T2 token invalido aceito: %', v_res;
  end if;
  raise notice 'T2 token invalido rejeitado ok';

  -- Expiracao preguicosa
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  v_res := public.admin_create_team_invite(v_owner, 'Convidada Teste T2B', v_email2, '69912341006', 'custom', '{"dashboard":true}'::jsonb, 48);
  v_token2 := v_res ->> 'token';
  v_invite2_id := (v_res ->> 'id')::uuid;
  update public.admin_invitations ai set expires_at = now() - interval '1 minute' where ai.id = v_invite2_id;

  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  v_res := public.public_validate_admin_invite_token(v_token2);
  select status into v_status from public.admin_invitations ai where ai.id = v_invite2_id;
  if coalesce((v_res ->> 'valid')::boolean, true) is not false or v_res ->> 'reason' <> 'expired' or v_status <> 'expired' then
    raise exception 'T2 expiracao preguicosa falhou: % status=%', v_res, v_status;
  end if;
  raise notice 'T2 expiracao preguicosa ok';

  -- Revogado nao valida mais
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  perform public.admin_revoke_team_invite(v_owner, v_invite_id);
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  v_res := public.public_validate_admin_invite_token(v_token);
  if coalesce((v_res ->> 'valid')::boolean, true) is not false or v_res ->> 'reason' <> 'revoked' then
    raise exception 'T2 revogado ainda valida: %', v_res;
  end if;
  raise notice 'T2 revogado rejeitado ok';

  raise notice 'TESTE 2 OK';
end;
$test$;

rollback;

-- ============================================================
-- TESTE 3: edicao de permissoes, subconjunto e blindagens
-- ============================================================
begin;

do $test$
declare
  v_owner uuid := gen_random_uuid();
  v_admin uuid := gen_random_uuid();
  v_owner_email text := 'rbac.owner.t3.' || replace(gen_random_uuid()::text, '-', '') || '@example.com';
  v_admin_email text := 'rbac.admin.t3.' || replace(gen_random_uuid()::text, '-', '') || '@example.com';
  v_email text := 'rbac.convidada.t3.' || replace(gen_random_uuid()::text, '-', '') || '@example.com';
  v_email2 text := 'rbac.convidada.t3b.' || replace(gen_random_uuid()::text, '-', '') || '@example.com';
  v_res jsonb;
  v_invite_id uuid;
begin
  insert into auth.users (id, email, created_at, updated_at) values
    (v_owner, v_owner_email, now(), now()),
    (v_admin, v_admin_email, now(), now());

  insert into public.profiles (id, role, full_name, email, cpf, phone, is_active, account_status, whatsapp_verified, access_code_verified, admin_access_level, admin_permissions)
  values
    (v_owner, 'owner', 'TESTE OWNER RBAC', v_owner_email, '11144477735', '69912341009', true, 'active', false, true, 'owner',
      '{"dashboard":true,"appointments":true,"pendencies":true,"clients":true,"services_showcase":true,"finance_cash":true,"loyalty_flow":true,"notifications":true,"reviews":true,"backup":true,"settings_team":true}'::jsonb),
    (v_admin, 'admin', 'TESTE ADMIN RBAC', v_admin_email, '52998224725', '69912341007', true, 'active', false, true, 'custom',
      '{"dashboard":true,"clients":true,"settings_team":true}'::jsonb)
  on conflict (id) do update set
    role = excluded.role, full_name = excluded.full_name, email = excluded.email,
    cpf = excluded.cpf, phone = excluded.phone, is_active = excluded.is_active,
    account_status = excluded.account_status, whatsapp_verified = excluded.whatsapp_verified,
    access_code_verified = excluded.access_code_verified,
    admin_access_level = excluded.admin_access_level, admin_permissions = excluded.admin_permissions;

  perform set_config('request.jwt.claims',
    json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);

  -- 3a: owner restringe a admin (remove settings_team)
  v_res := public.admin_update_invite_or_admin_permissions(v_owner, 'admin', v_admin, 'custom', '{"dashboard":true}'::jsonb);
  if v_res ->> 'admin_access_level' <> 'custom'
     or v_res -> 'admin_permissions' ->> 'dashboard' <> 'true'
     or v_res -> 'admin_permissions' ->> 'settings_team' <> 'false' then
    raise exception 'T3a edicao pela owner falhou: %', v_res;
  end if;
  raise notice 'T3a owner editou permissoes da admin ok';

  -- 3b: admin_has_permission respeita o perfil custom
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  if not public.admin_has_permission('dashboard') then
    raise exception 'T3b dashboard deveria ser permitido';
  end if;
  if public.admin_has_permission('finance_cash') then
    raise exception 'T3b finance_cash deveria ser negado';
  end if;
  raise notice 'T3b admin_has_permission ok';

  -- 3c: sem settings_team, admin nao cria convites de equipe
  begin
    perform public.admin_create_team_invite(v_admin, 'Convidada Teste T3', v_email, '69912341008', 'custom', '{"dashboard":true}'::jsonb, 48);
    raise exception 'T3c deveria exigir settings_team';
  exception when others then
    if sqlerrm not like '%gerenciar a equipe%' then raise; end if;
    raise notice 'T3c trava settings_team ok';
  end;

  -- 3d: owner devolve settings_team; admin tenta conceder modulo que nao possui
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  perform public.admin_update_invite_or_admin_permissions(v_owner, 'admin', v_admin, 'custom', '{"dashboard":true,"settings_team":true}'::jsonb);

  perform set_config('request.jwt.claims',
    json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  begin
    perform public.admin_create_team_invite(v_admin, 'Convidada Teste T3', v_email, '69912341008', 'custom', '{"finance_cash":true}'::jsonb, 48);
    raise exception 'T3d deveria bloquear concessao de modulo nao possuido';
  exception when others then
    if sqlerrm not like '%não pode conceder módulos%' then raise; end if;
    raise notice 'T3d trava de subconjunto ok';
  end;

  -- 3e: admin cria convite dentro do proprio subconjunto
  v_res := public.admin_create_team_invite(v_admin, 'Convidada Teste T3', v_email, '69912341008', 'custom', '{"dashboard":true}'::jsonb, 48);
  v_invite_id := (v_res ->> 'id')::uuid;
  raise notice 'T3e admin criou convite no subconjunto: %', v_res ->> 'invite_code';

  -- 3f: admin nao altera as proprias permissoes
  begin
    perform public.admin_update_invite_or_admin_permissions(v_admin, 'admin', v_admin, 'custom', '{"dashboard":true,"settings_team":true,"finance_cash":true}'::jsonb);
    raise exception 'T3f autoalteracao deveria ser bloqueada';
  exception when others then
    if sqlerrm not like '%próprias permissões%' then raise; end if;
    raise notice 'T3f trava de autoalteracao ok';
  end;

  -- 3g: owner blindada contra edicao de qualquer admin
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  begin
    perform public.admin_update_invite_or_admin_permissions(v_owner, 'admin', v_owner, 'custom', '{"dashboard":true}'::jsonb);
    raise exception 'T3g proprietaria deveria ser blindada';
  exception when others then
    if sqlerrm not like '%Proprietária%' and sqlerrm not like '%próprias permissões%' then raise; end if;
    raise notice 'T3g blindagem da proprietaria ok';
  end;

  -- 3h: owner promove convite pendente para acesso total
  v_res := public.admin_update_invite_or_admin_permissions(v_owner, 'invite', v_invite_id, 'full', null);
  if v_res ->> 'access_level' <> 'full' or v_res -> 'permissions' ->> 'backup' <> 'true' then
    raise exception 'T3h promocao para full falhou: %', v_res;
  end if;
  raise notice 'T3h convite promovido a acesso total ok';

  raise notice 'TESTE 3 OK';
end;
$test$;

rollback;

-- ============================================================
-- TESTE 4: revogacao, liga/desliga membro, boot e notificacoes
-- ============================================================
begin;

do $test$
declare
  v_owner uuid := gen_random_uuid();
  v_admin uuid := gen_random_uuid();
  v_owner_email text := 'rbac.owner.t4.' || replace(gen_random_uuid()::text, '-', '') || '@example.com';
  v_admin_email text := 'rbac.admin.t4.' || replace(gen_random_uuid()::text, '-', '') || '@example.com';
  v_email text := 'rbac.convidada.t4.' || replace(gen_random_uuid()::text, '-', '') || '@example.com';
  v_res jsonb;
  v_boot jsonb;
  v_notif jsonb;
  v_item jsonb;
  v_invite_id uuid;
  v_found boolean := false;
begin
  insert into auth.users (id, email, created_at, updated_at) values
    (v_owner, v_owner_email, now(), now()),
    (v_admin, v_admin_email, now(), now());

  insert into public.profiles (id, role, full_name, email, cpf, phone, is_active, account_status, whatsapp_verified, access_code_verified, admin_access_level, admin_permissions)
  values
    (v_owner, 'owner', 'TESTE OWNER RBAC', v_owner_email, '11144477735', '69912341009', true, 'active', false, true, 'owner',
      '{"dashboard":true,"appointments":true,"pendencies":true,"clients":true,"services_showcase":true,"finance_cash":true,"loyalty_flow":true,"notifications":true,"reviews":true,"backup":true,"settings_team":true}'::jsonb),
    (v_admin, 'admin', 'TESTE ADMIN RBAC', v_admin_email, '52998224725', '69912341007', true, 'active', false, true, 'full',
      '{"dashboard":true,"appointments":true,"pendencies":true,"clients":true,"services_showcase":true,"finance_cash":true,"loyalty_flow":true,"notifications":true,"reviews":true,"backup":true,"settings_team":true}'::jsonb)
  on conflict (id) do update set
    role = excluded.role, full_name = excluded.full_name, email = excluded.email,
    cpf = excluded.cpf, phone = excluded.phone, is_active = excluded.is_active,
    account_status = excluded.account_status, whatsapp_verified = excluded.whatsapp_verified,
    access_code_verified = excluded.access_code_verified,
    admin_access_level = excluded.admin_access_level, admin_permissions = excluded.admin_permissions;

  perform set_config('request.jwt.claims',
    json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);

  -- 4a: revogar pendente ok; revogar de novo falha friendly
  v_res := public.admin_create_team_invite(v_owner, 'Convidada Teste T4', v_email, '69912341010', 'custom', '{"dashboard":true}'::jsonb, 48);
  v_invite_id := (v_res ->> 'id')::uuid;
  v_res := public.admin_revoke_team_invite(v_owner, v_invite_id);
  if v_res ->> 'status' <> 'revoked' then
    raise exception 'T4a revogacao falhou: %', v_res;
  end if;
  begin
    perform public.admin_revoke_team_invite(v_owner, v_invite_id);
    raise exception 'T4a segunda revogacao deveria falhar';
  exception when others then
    if sqlerrm not like '%já está revogado%' then raise; end if;
    raise notice 'T4a revogacao ok e idempotencia amigavel ok';
  end;

  -- 4b: desativa e reativa a admin
  v_res := public.admin_set_team_member_status(v_owner, v_admin, false);
  if v_res ->> 'is_active' <> 'false' or v_res ->> 'account_status' <> 'blocked_indefinite' then
    raise exception 'T4b desativacao falhou: %', v_res;
  end if;
  v_res := public.admin_set_team_member_status(v_owner, v_admin, true);
  if v_res ->> 'is_active' <> 'true' or v_res ->> 'account_status' <> 'active' then
    raise exception 'T4b reativacao falhou: %', v_res;
  end if;
  raise notice 'T4b liga/desliga membro ok';

  -- 4c: admin (full) nao desativa a Proprietaria
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  begin
    perform public.admin_set_team_member_status(v_admin, v_owner, false);
    raise exception 'T4c proprietaria deveria ser blindada';
  exception when others then
    if sqlerrm not like '%Proprietária não pode ser desativada%' then raise; end if;
    raise notice 'T4c blindagem da proprietaria ok';
  end;

  -- 4d: boot context expoe RBAC da owner
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  v_boot := public.get_fast_boot_context();
  if v_boot ->> 'ok' <> 'true'
     or v_boot -> 'profile' ->> 'admin_access_level' <> 'owner'
     or v_boot -> 'profile' -> 'admin_permissions' ->> 'settings_team' <> 'true' then
    raise exception 'T4d boot context sem RBAC: %', v_boot -> 'profile';
  end if;
  raise notice 'T4d boot context com RBAC ok';

  -- 4e: notificacoes admin com campos completos (entity_type/entity_id)
  insert into public.notification_events (recipient_role, event_type, title, message, category, severity, related_entity_type, related_entity_id, metadata)
  values ('admin', 'rbac_test_event', 'Teste RBAC Notificacao', 'Mensagem de teste RBAC', 'accounts', 'info', 'admin_invitation', v_invite_id, '{"origem":"teste4"}'::jsonb);

  v_notif := public.admin_list_notifications_fast(10);
  for v_item in select * from jsonb_array_elements(coalesce(v_notif -> 'items', '[]'::jsonb)) loop
    if v_item ->> 'title' = 'Teste RBAC Notificacao' then
      v_found := true;
      if not (v_item ? 'entity_type' and v_item ? 'entity_id' and v_item ? 'notification_code'
              and v_item ? 'resolution_status' and v_item ? 'origin' and v_item ? 'metadata'
              and v_item ? 'is_read' and v_item ? 'read_at' and v_item ? 'resolved_at'
              and v_item ? 'auto_read_reason' and v_item ? 'event_type' and v_item ? 'message') then
        raise exception 'T4e item sem campos completos: %', v_item;
      end if;
      if v_item ->> 'entity_type' <> 'admin_invitation' or v_item ->> 'entity_id' <> v_invite_id::text then
        raise exception 'T4e aliases entity incorretos: %', v_item;
      end if;
    end if;
  end loop;
  if not v_found then
    raise exception 'T4e notificacao de teste nao localizada';
  end if;
  raise notice 'T4e notificacoes com campos completos ok';

  raise notice 'TESTE 4 OK';
end;
$test$;

rollback;

select 'VALIDACAO_OK' as resultado;
