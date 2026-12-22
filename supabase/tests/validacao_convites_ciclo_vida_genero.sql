-- Bateria de validacao da missao "convites: bloqueio, ciclo de vida e genero".
-- Cada teste roda em BEGIN/ROLLBACK (nao persiste nada) e termina com um
-- SELECT marcador quando todas as assercoes passam. Se uma assercao falhar,
-- o conector devolve o erro da assercao em vez do marcador.

-- ============================================================
-- TESTE 1: bloqueio preventivo de e-mail de cliente (check + create)
-- ============================================================
begin;
do $$
declare
  v_owner uuid;
  v_email text;
  v_res jsonb;
  v_before integer;
  v_after integer;
begin
  select p.id into v_owner from public.profiles p where p.role = 'owner' limit 1;
  select lower(btrim(coalesce(p.email, ''))) into v_email
    from public.profiles p
   where p.role = 'client' and coalesce(p.is_active, true) = true
     and coalesce(p.email, '') like '%@%'
   limit 1;
  assert v_owner is not null, 'TESTE1: owner nao encontrado';
  assert v_email is not null, 'TESTE1: nenhum cliente para o teste';

  select count(*) into v_before from public.admin_invitations ai
   where lower(btrim(ai.email)) = v_email;

  v_res := public.admin_check_team_invite_email(v_email);
  assert (v_res ->> 'initial_status') = 'blocked_client_email',
    'TESTE1: initial_status=' || coalesce(v_res ->> 'initial_status', 'null');
  assert (v_res ->> 'is_blocked') = 'true', 'TESTE1: is_blocked deveria ser true';
  assert (v_res ->> 'can_invite') = 'false', 'TESTE1: can_invite deveria ser false';
  assert (v_res ->> 'is_client_email') = 'true', 'TESTE1: is_client_email deveria ser true';
  assert (v_res ->> 'message') = 'Nao e permitido enviar convite de administrador para um e-mail ja cadastrado como cliente. Informe outro e-mail.',
    'TESTE1: mensagem divergente: ' || coalesce(v_res ->> 'message', 'null');

  begin
    perform public.admin_create_team_invite(
      v_owner, 'Teste Bloqueio Cliente', v_email, '11999999999', 'custom', '{}'::jsonb, 48
    );
    raise exception 'TESTE1: o CREATE deveria ter sido bloqueado';
  exception when others then
    assert sqlerrm like 'Nao e permitido enviar convite%',
      'TESTE1: CREATE bloqueou com mensagem errada: ' || sqlerrm;
  end;

  select count(*) into v_after from public.admin_invitations ai
   where lower(btrim(ai.email)) = v_email;
  assert v_after = v_before, 'TESTE1: nenhum convite pode ser criado para cliente';
  raise notice 'TESTE1_OK email=% (rolback a seguir)', v_email;
end;
$$;
rollback;
select 'TESTE1_ROLLBACK_OK' as result;

-- ============================================================
-- TESTE 2: expiracao -> cancelamento automatico -> arquivo apos 24h
-- ============================================================
begin;
do $$
declare
  v_owner uuid;
  v_exp_id uuid;
  v_acc_id uuid;
  v_row public.admin_invitations%rowtype;
  v_arch integer;
  v_res jsonb;
begin
  select p.id into v_owner from public.profiles p where p.role = 'owner' limit 1;

  insert into public.admin_invitations (
    invite_code, full_name, cpf, email, phone, token_hash, access_level,
    permissions, status, expires_at, invited_by, last_sent_at, invited_gender
  ) values (
    'ADM-TESTE2', 'Convite Expirado Teste', 'ADM-TESTE2',
    'teste.ciclo.expirado@example.com', '0000000000', 'hash-teste-ciclo-2',
    'custom', '{}'::jsonb, 'pending', now() - interval '1 hour', v_owner, now(), 'M'
  ) returning id into v_exp_id;

  insert into public.admin_invitations (
    invite_code, full_name, cpf, email, phone, token_hash, access_level,
    permissions, status, expires_at, invited_by, last_sent_at, invited_gender,
    accepted_at
  ) values (
    'ADM-TESTE2B', 'Convite Aceito Teste', 'ADM-TESTE2B',
    'teste.ciclo.aceito@example.com', '11988887777', 'hash-teste-ciclo-2b',
    'custom', '{}'::jsonb, 'accepted', now() + interval '1 day', v_owner, now(), 'F',
    now() - interval '25 hours'
  ) returning id into v_acc_id;

  v_res := public.sync_and_archive_admin_invites();

  select * into v_row from public.admin_invitations where id = v_exp_id;
  assert v_row.status = 'cancelled', 'TESTE2: expirado deveria virar cancelled, veio ' || v_row.status;
  assert coalesce(v_row.auto_cancelled, false) = true, 'TESTE2: auto_cancelled deveria ser true';
  assert v_row.cancelled_at is not null
     and abs(extract(epoch from (v_row.cancelled_at - v_row.expires_at))) < 2,
    'TESTE2: cancelled_at deveria ser igual ao expires_at';
  assert v_row.cancellation_reason = 'Cancelado automaticamente por expiracao do prazo',
    'TESTE2: motivo divergente: ' || coalesce(v_row.cancellation_reason, 'null');
  assert v_row.archived_at is null, 'TESTE2: nao pode arquivar antes de 24h do cancelamento';

  -- Simula a passagem do tempo: cancelamento ha 25 horas.
  update public.admin_invitations
     set cancelled_at = now() - interval '25 hours'
   where id = v_exp_id;

  v_res := public.sync_and_archive_admin_invites();

  select * into v_row from public.admin_invitations where id = v_exp_id;
  assert v_row.archived_at is not null, 'TESTE2: deveria ter archived_at apos 24h';
  assert v_row.archive_record_id is not null, 'TESTE2: archive_record_id nao preenchido';
  assert exists (
    select 1 from public.system_archives sa
     where sa.id = v_row.archive_record_id
       and sa.archive_category = 'admin_invites'
       and sa.source_table = 'admin_invitations'
       and sa.source_record_id = v_exp_id
  ), 'TESTE2: snapshot em system_archives nao encontrado';

  select count(*) into v_arch from public.system_archives sa
   where sa.source_table = 'admin_invitations' and sa.source_record_id = v_exp_id;
  assert v_arch = 1, 'TESTE2: snapshot duplicado (' || v_arch || ')';

  select * into v_row from public.admin_invitations where id = v_acc_id;
  assert v_row.archived_at is not null, 'TESTE2: aceite ha 25h tambem deveria arquivar';

  -- Idempotencia: rodar de novo nao duplica nem altera.
  v_res := public.sync_and_archive_admin_invites();
  select count(*) into v_arch from public.system_archives sa
   where sa.source_table = 'admin_invitations' and sa.source_record_id = v_exp_id;
  assert v_arch = 1, 'TESTE2: sync repetido duplicou o arquivo';

  raise notice 'TESTE2_OK';
end;
$$;
rollback;
select 'TESTE2_ROLLBACK_OK' as result;

-- ============================================================
-- TESTE 3: genero inteligente (inferencia, create e prioridade explicita)
-- ============================================================
begin;
do $$
declare
  v_owner uuid;
  v_owner_name text;
  v_created jsonb;
  v_list jsonb;
  v_owner_entry jsonb;
begin
  select p.id, p.full_name into v_owner, v_owner_name
    from public.profiles p where p.role = 'owner' limit 1;

  assert public.infer_gender_from_name('Weslei Silva') = 'M', 'TESTE3: Weslei';
  assert public.infer_gender_from_name('Wesley Santos') = 'M', 'TESTE3: Wesley';
  assert public.infer_gender_from_name('Lucas Pereira') = 'M', 'TESTE3: Lucas';
  assert public.infer_gender_from_name('Mateus Oliveira') = 'M', 'TESTE3: Mateus';
  assert public.infer_gender_from_name('Luan Costa') = 'M', 'TESTE3: Luan';
  assert public.infer_gender_from_name('Pedro Almeida') = 'M', 'TESTE3: Pedro';
  assert public.infer_gender_from_name('João Silva') = 'M', 'TESTE3: Joao acentuado';
  assert public.infer_gender_from_name('Mariane Quintiliano') = 'F', 'TESTE3: Mariane';
  assert public.infer_gender_from_name('Beatriz Souza') = 'F', 'TESTE3: Beatriz';
  assert public.infer_gender_from_name('Lorrana Ribeiro') = 'F', 'TESTE3: Lorrana';
  assert public.infer_gender_from_name('Raquel Mendes') = 'F', 'TESTE3: Raquel';
  assert public.infer_gender_from_name('Nicole Ferreira') = 'F', 'TESTE3: Nicole';

  v_created := public.admin_create_team_invite(
    v_owner, 'Weslei Teste Genero', 'teste.genero.m@example.com', '11977776666',
    'custom', '{"dashboard":true}'::jsonb, 48
  );
  assert (v_created ->> 'invited_gender') = 'M', 'TESTE3: create M falhou';
  assert (v_created ->> 'role_label') = 'Administrador', 'TESTE3: role_label M falhou';

  v_created := public.admin_create_team_invite(
    v_owner, 'Beatriz Teste Genero', 'teste.genero.f@example.com', '11977776665',
    'custom', '{"dashboard":true}'::jsonb, 48
  );
  assert (v_created ->> 'invited_gender') = 'F', 'TESTE3: create F falhou';
  assert (v_created ->> 'role_label') = 'Administradora', 'TESTE3: role_label F falhou';

  -- Prioridade do genero explicito sobre a inferencia (owner forcado para M).
  update public.profiles set gender = 'M' where id = v_owner;
  v_list := public.admin_list_team_and_invites_fast(v_owner);
  select t from jsonb_array_elements(v_list -> 'team') t
   where (t ->> 'id')::uuid = v_owner into v_owner_entry;
  assert (v_owner_entry ->> 'gender') = 'M', 'TESTE3: gender explicito nao veio na lista';
  assert (v_owner_entry ->> 'resolved_gender') = 'M',
    'TESTE3: explicito deveria vencer a inferencia';
  assert (v_owner_entry ->> 'role_label') = 'Proprietario',
    'TESTE3: role_label do owner divergente: ' || coalesce(v_owner_entry ->> 'role_label', 'null');
  raise notice 'TESTE3_OK';
end;
$$;
rollback;
select 'TESTE3_ROLLBACK_OK' as result;

-- ============================================================
-- TESTE 4: pre-validacao de duplicados (pendente, aceito, encerrado, limpo)
-- ============================================================
begin;
do $$
declare
  v_owner uuid;
  v_res jsonb;
begin
  select p.id into v_owner from public.profiles p where p.role = 'owner' limit 1;

  insert into public.admin_invitations (
    invite_code, full_name, cpf, email, phone, token_hash, access_level,
    permissions, status, expires_at, invited_by, last_sent_at
  ) values (
    'ADM-TESTE4P', 'Pendente Teste', 'ADM-TESTE4P', 'teste.dup.pendente@example.com',
    '11966665555', 'hash-teste-dup-p', 'custom', '{}'::jsonb, 'pending',
    now() + interval '2 days', v_owner, now()
  ), (
    'ADM-TESTE4E', 'Expirado Teste', 'ADM-TESTE4E', 'teste.dup.expirado@example.com',
    '11966665554', 'hash-teste-dup-e', 'custom', '{}'::jsonb, 'pending',
    now() - interval '2 days', v_owner, now()
  ), (
    'ADM-TESTE4A', 'Aceito Teste', 'ADM-TESTE4A', 'teste.dup.aceito@example.com',
    '11966665553', 'hash-teste-dup-a', 'custom', '{}'::jsonb, 'accepted',
    now() + interval '2 days', v_owner, now()
  );

  v_res := public.admin_check_team_invite_email('teste.dup.pendente@example.com');
  assert (v_res ->> 'initial_status') = 'blocked_pending_duplicate',
    'TESTE4: pendente ativo nao detectado: ' || coalesce(v_res ->> 'initial_status', 'null');
  assert (v_res ->> 'next_action')::jsonb ->> 'action' = 'resend_invite',
    'TESTE4: next_action do pendente divergente';

  v_res := public.admin_check_team_invite_email('teste.dup.aceito@example.com');
  assert (v_res ->> 'initial_status') = 'blocked_accepted_duplicate',
    'TESTE4: aceito nao detectado: ' || coalesce(v_res ->> 'initial_status', 'null');

  v_res := public.admin_check_team_invite_email('teste.dup.expirado@example.com');
  assert (v_res ->> 'initial_status') = 'cancelled_or_expired_only',
    'TESTE4: expirado nao liberou novo convite: ' || coalesce(v_res ->> 'initial_status', 'null');
  assert (v_res ->> 'can_invite') = 'true', 'TESTE4: expirado deveria poder convidar de novo';

  v_res := public.admin_check_team_invite_email('teste.limpo@example.com');
  assert (v_res ->> 'initial_status') = 'clean', 'TESTE4: e-mail limpo divergente';

  -- Normalizacao (normalizacao de caixa/espacos).
  v_res := public.admin_check_team_invite_email('  TESTE.DUP.PENDENTE@example.com ');
  assert (v_res ->> 'initial_status') = 'blocked_pending_duplicate',
    'TESTE4: normalizacao falhou';

  raise notice 'TESTE4_OK';
end;
$$;
rollback;
select 'TESTE4_ROLLBACK_OK' as result;
