-- Validação sintética dos contratos administrativos preservadores.
-- Executar ONLY depois de aplicar a migration em ambiente de teste.
-- Todos os registros criados aqui são sintéticos e a transação termina em ROLLBACK.

begin;

create temporary table arena_admin_contract_result (
  status text not null,
  detail text not null
) on commit drop;

create function pg_temp.arena_insert_appointment(
  p_client_id uuid,
  p_pre_client_id uuid,
  p_day date,
  p_start time,
  p_status text,
  p_deleted boolean default false,
  p_archived boolean default false
) returns uuid
language plpgsql
as $fn$
declare
  v_id uuid := gen_random_uuid();
begin
  insert into public.appointments (
    id, client_id, pre_registered_client_id,
    service_name, service_snapshot_name, price, price_snapshot, duration_minutes,
    scheduled_date, appointment_date, start_time, end_time, period,
    status, booking_origin, booking_code, late_tolerance_snapshot_minutes,
    deleted_at, archived_at
  ) values (
    v_id, p_client_id, p_pre_client_id,
    'TESTE ARENA', 'TESTE ARENA', 0, 0, 30,
    p_day, p_day, p_start, (p_start + interval '30 minutes')::time, 'night',
    p_status,
    case when p_pre_client_id is null then 'standard' else 'admin_for_preregistered' end,
    'ARENA-' || upper(substr(replace(v_id::text, '-', ''), 1, 12)),
    15,
    case when p_deleted then now() else null end,
    case when p_archived then now() else null end
  );
  return v_id;
end;
$fn$;

do $test$
declare
  v_admin uuid := gen_random_uuid();
  v_block uuid := gen_random_uuid();
  v_ban uuid := gen_random_uuid();
  v_pre uuid := gen_random_uuid();
  v_pre_apt_future uuid;
  v_pre_apt_suspended uuid;
  v_pre_apt_completed uuid;
  v_pre_apt_cancelled uuid;
  v_pre_apt_archived uuid;
  v_pre_apt_past uuid;
  v_block_apt_future uuid;
  v_block_apt_suspended uuid;
  v_block_apt_completed uuid;
  v_block_apt_cancelled uuid;
  v_block_apt_archived uuid;
  v_block_apt_past uuid;
  v_ban_apt_future uuid;
  v_ban_apt_completed uuid;
  v_payment uuid;
  v_pre_payment uuid;
  v_result jsonb;
  v_status text;
  v_active_before boolean;
  v_banned_until timestamptz;
  v_inactive_clause text :=
    'ARENA-INATIVO-' || upper(substr(replace(v_ban::text, '-', ''), 1, 8));
  v_count integer;
begin
  begin
    -- Usuários e profiles 100% sintéticos; o conflict handling cobre triggers
    -- deauth que possam criar o profile automaticamente.
    insert into auth.users (id, email, created_at, updated_at) values
      (v_admin, 'arena-admin-' || replace(v_admin::text, '-', '') || '@example.com', now(), now()),
      (v_block, 'arena-block-' || replace(v_block::text, '-', '') || '@example.com', now(), now()),
      (v_ban, 'arena-ban-' || replace(v_ban::text, '-', '') || '@example.com', now(), now());

    -- O trigger real handle_new_user já cria estes profiles; atualizamos a
    -- linha automaticamente criada e também funciona sem o trigger no mock.
    insert into public.profiles (
      id, role, full_name, email, cpf, phone, is_active, account_status,
      whatsapp_verified, access_code_verified
    ) values
      (v_admin, 'owner', 'TESTE ADMIN ARENA',
       'arena-admin-' || replace(v_admin::text, '-', '') || '@example.com',
       lpad(floor(random() * 1e11)::bigint::text, 11, '0'),
       lpad(floor(random() * 1e11)::bigint::text, 11, '0'), true, 'active', false, true),
      (v_block, 'client', 'TESTE BLOQUEIO ARENA',
       'arena-block-' || replace(v_block::text, '-', '') || '@example.com',
       lpad(floor(random() * 1e11)::bigint::text, 11, '0'),
       lpad(floor(random() * 1e11)::bigint::text, 11, '0'), true, 'active', false, true),
      (v_ban, 'client', 'TESTE BANIMENTO ARENA',
       'arena-ban-' || replace(v_ban::text, '-', '') || '@example.com',
       lpad(floor(random() * 1e11)::bigint::text, 11, '0'),
       lpad(floor(random() * 1e11)::bigint::text, 11, '0'), true, 'active', true, true)
    on conflict (id) do update set
      role = excluded.role, full_name = excluded.full_name,
      email = excluded.email, cpf = excluded.cpf, phone = excluded.phone,
      is_active = excluded.is_active, account_status = excluded.account_status,
      whatsapp_verified = excluded.whatsapp_verified,
      access_code_verified = excluded.access_code_verified;

    -- Cláusula sintética inativa: não dependemos do estado real de CL-08.
    insert into public.privacy_policy_clauses (
      clause_code, clause_number, title, summary, full_text, is_active
    ) values (
      v_inactive_clause,
      (select coalesce(min(clause_number), 0) - 1
       from public.privacy_policy_clauses),
      'TESTE ARENA INATIVO', 'TESTE ARENA INATIVO',
      'TESTE ARENA INATIVO', false
    );

    -- Sem claims, todas as RPCs devem falhar fechado (role NULL não pode ser
    -- tratado como service_role).
    perform set_config('request.jwt.claims', '', true);
    v_result := public.admin_delete_pre_registered_client(
      gen_random_uuid(), 'sem claims', false
    );
    if (v_result ->> 'ok')::boolean is not false
       or (v_result ->> 'code') is distinct from 'forbidden' then
      raise exception 'guarda sem claims do pré-cadastro falhou: %', v_result;
    end if;
    v_result := public.admin_set_client_block_status(
      gen_random_uuid(), 'unblock', 'sem claims', null, null, false
    );
    if (v_result ->> 'ok')::boolean is not false
       or (v_result ->> 'code') is distinct from 'forbidden' then
      raise exception 'guarda sem claims do bloqueio falhou: %', v_result;
    end if;
    v_result := public.admin_ban_and_erase_client(
      gen_random_uuid(), 'sem claims', 'CL-05'
    );
    if (v_result ->> 'ok')::boolean is not false
       or (v_result ->> 'code') is distinct from 'forbidden' then
      raise exception 'guarda sem claims do banimento falhou: %', v_result;
    end if;

    perform set_config(
      'request.jwt.claims',
      json_build_object('sub', v_admin, 'role', 'authenticated')::text,
      true
    );

    insert into public.pre_registered_clients (
      id, first_name, phone, contact_channel, status, created_by
    ) values (
      v_pre, 'TESTE PRE ARENA',
      '69' || lpad(floor(random() * 1e9)::bigint::text, 9, '0'),
      'whatsapp', 'pending', v_admin
    );

    insert into public.pre_registration_tokens (
      id, pre_registered_client_id, token_hash, status
    ) values
      (gen_random_uuid(), v_pre, 'arena-active-' || v_pre::text, 'active'),
      (gen_random_uuid(), v_pre, 'arena-used-' || v_pre::text, 'used');

    -- Pré-cadastro: somente confirmed/suspended futuros e não arquivados mudam.
    v_pre_apt_future := pg_temp.arena_insert_appointment(null, v_pre, current_date + 3650, time '22:00', 'confirmed');
    v_pre_apt_suspended := pg_temp.arena_insert_appointment(null, v_pre, current_date + 3651, time '22:00', 'suspended');
    v_pre_apt_completed := pg_temp.arena_insert_appointment(null, v_pre, current_date + 3652, time '22:00', 'completed');
    v_pre_apt_cancelled := pg_temp.arena_insert_appointment(null, v_pre, current_date + 3653, time '22:00', 'cancelled_in_time');
    v_pre_apt_archived := pg_temp.arena_insert_appointment(null, v_pre, current_date + 3654, time '22:00', 'confirmed', false, true);
    v_pre_apt_past := pg_temp.arena_insert_appointment(null, v_pre, current_date - 2, time '22:00', 'confirmed');

    insert into public.payments (
      appointment_id, pre_client_id, method, payment_type, status,
      amount_paid, amount_pending, paid_at
    ) values (
      v_pre_apt_completed, v_pre, 'pix', 'full', 'paid', 25, 0, now()
    ) returning id into v_pre_payment;

    insert into public.payment_receipts (
      payment_id, appointment_id, pre_client_id, receipt_code, snapshot
    ) values (
      v_pre_payment, v_pre_apt_completed, v_pre,
      'ARENA-PRE-' || upper(substr(replace(v_pre::text, '-', ''), 1, 8)),
      jsonb_build_object('synthetic', true)
    );

    -- Bloqueio: mesmos casos de filtro.
    v_block_apt_future := pg_temp.arena_insert_appointment(v_block, null, current_date + 3660, time '21:00', 'confirmed');
    v_block_apt_suspended := pg_temp.arena_insert_appointment(v_block, null, current_date + 3661, time '21:00', 'suspended');
    v_block_apt_completed := pg_temp.arena_insert_appointment(v_block, null, current_date + 3662, time '21:00', 'completed');
    v_block_apt_cancelled := pg_temp.arena_insert_appointment(v_block, null, current_date + 3663, time '21:00', 'cancelled_in_time');
    v_block_apt_archived := pg_temp.arena_insert_appointment(v_block, null, current_date + 3664, time '21:00', 'confirmed', false, true);
    v_block_apt_past := pg_temp.arena_insert_appointment(v_block, null, current_date - 2, time '21:00', 'confirmed');

    -- Banimento: futuro ativo pode ser cancelado; concluído/financeiro permanece.
    v_ban_apt_future := pg_temp.arena_insert_appointment(v_ban, null, current_date + 3670, time '20:00', 'confirmed');
    v_ban_apt_completed := pg_temp.arena_insert_appointment(v_ban, null, current_date + 3671, time '20:00', 'completed');

    insert into public.payments (
      appointment_id, client_id, method, payment_type, status,
      amount_paid, amount_pending, paid_at
    ) values (
      v_ban_apt_completed, v_ban, 'pix', 'full', 'paid', 50, 0, now()
    ) returning id into v_payment;

    insert into public.payment_receipts (
      payment_id, appointment_id, client_id, receipt_code, snapshot
    ) values (
      v_payment, v_ban_apt_completed, v_ban,
      'ARENA-BAN-' || upper(substr(replace(v_ban::text, '-', ''), 1, 8)),
      jsonb_build_object('synthetic', true)
    );

    insert into auth.sessions (id, user_id, created_at, updated_at, not_after)
    values (gen_random_uuid(), v_ban, now(), now(), now() + interval '1 day');
    insert into auth.refresh_tokens (user_id, token, revoked, created_at, updated_at)
    values (v_ban::text, 'arena-refresh-' || v_ban::text, false, now(), now());
    insert into public.push_subscriptions (
      user_id, device_fingerprint, device_type, device_label, endpoint,
      p256dh, auth, is_enabled
    ) values (
      v_ban, 'arena-device-' || v_ban::text, 'browser', 'Teste Arena',
      'https://example.invalid/' || v_ban::text, 'teste-p256dh', 'teste-auth', true
    );

    -- Sessão sintética do bloqueio: deve ser encerrada sem banir o Auth.
    insert into auth.sessions (id, user_id, created_at, updated_at, not_after)
    values (gen_random_uuid(), v_block, now(), now(), now() + interval '1 day');

    -- 1) Exclusão lógica de pré-cadastro.
    v_result := public.admin_delete_pre_registered_client(v_pre, 'teste sintético', true);
    if (v_result ->> 'ok')::boolean is not true then
      raise exception 'pré-cadastro retornou erro: %', v_result;
    end if;
    if not exists (select 1 from public.pre_registered_clients where id = v_pre and status = 'cancelled') then
      raise exception 'a linha do pré-cadastro foi apagada ou não cancelada';
    end if;
    if not exists (select 1 from public.pre_registration_tokens where pre_registered_client_id = v_pre and token_hash = 'arena-active-' || v_pre::text and status = 'revoked') then
      raise exception 'token ativo não foi revogado';
    end if;
    if not exists (select 1 from public.pre_registration_tokens where pre_registered_client_id = v_pre and token_hash = 'arena-used-' || v_pre::text and status = 'used') then
      raise exception 'token usado foi alterado indevidamente';
    end if;
    if (select status from public.appointments where id = v_pre_apt_future) <> 'cancelled_by_admin'
       or (select status from public.appointments where id = v_pre_apt_suspended) <> 'cancelled_by_admin' then
      raise exception 'futuros ativos do pré-cadastro não foram cancelados';
    end if;
    if (select status from public.appointments where id = v_pre_apt_completed) <> 'completed'
       or (select status from public.appointments where id = v_pre_apt_cancelled) <> 'cancelled_in_time'
       or (select status from public.appointments where id = v_pre_apt_archived) <> 'confirmed'
       or (select status from public.appointments where id = v_pre_apt_past) <> 'confirmed' then
      raise exception 'um agendamento protegido do pré-cadastro foi alterado';
    end if;
    if not exists (select 1 from public.payments where id = v_pre_payment and pre_client_id = v_pre)
       or not exists (select 1 from public.payment_receipts where payment_id = v_pre_payment and pre_client_id = v_pre) then
      raise exception 'vínculo financeiro do pré-cadastro foi perdido';
    end if;

    -- 2) Bloqueio com cancelamento futuro requested.
    v_result := public.admin_set_client_block_status(
      v_block, 'block_temporary', 'teste sintético', 'CL-03', now() + interval '7 days', true
    );
    if (v_result ->> 'ok')::boolean is not true
       or v_result ->> 'account_status' <> 'blocked_temporary' then
      raise exception 'bloqueio retornou erro: %', v_result;
    end if;
    if (select status from public.appointments where id = v_block_apt_future) <> 'cancelled_by_admin'
       or (select status from public.appointments where id = v_block_apt_suspended) <> 'cancelled_by_admin' then
      raise exception 'futuros ativos do bloqueio não foram cancelados';
    end if;
    if (select status from public.appointments where id = v_block_apt_completed) <> 'completed'
       or (select status from public.appointments where id = v_block_apt_cancelled) <> 'cancelled_in_time'
       or (select status from public.appointments where id = v_block_apt_archived) <> 'confirmed'
       or (select status from public.appointments where id = v_block_apt_past) <> 'confirmed' then
      raise exception 'um agendamento protegido do bloqueio foi alterado';
    end if;

    if not exists (
      select 1 from auth.sessions
      where user_id = v_block and not_after <= now()
    ) then
      raise exception 'sessão do bloqueio não foi revogada';
    end if;
    if exists (
      select 1 from auth.users where id = v_block and banned_until is not null
    ) then
      raise exception 'bloqueio banitou indevidamente o Auth';
    end if;

    -- 3) Banimento preservador e revogação sem DELETE.
    select is_active into v_active_before from public.profiles where id = v_ban;
    v_result := public.admin_ban_and_erase_client(v_ban, 'teste sintético', 'CL-05');
    if (v_result ->> 'ok')::boolean is not true
       or (v_result ->> 'banned')::boolean is not true
       or (v_result ->> 'auth_deleted')::boolean is not false then
      raise exception 'banimento retornou erro ou deleteAuth: %', v_result;
    end if;
    if not exists (
      select 1 from public.profiles
      where id = v_ban and account_status = 'banned'
        and full_name like 'Cliente banida #%'
        and email like 'banned-%@invalid.local'
        and cpf like 'BAN-%' and phone like 'BAN-%'
        and is_active = v_active_before
    ) then
      raise exception 'perfil não foi ofuscado preservando is_active/linha';
    end if;
    if not exists (select 1 from auth.users where id = v_ban and banned_until > now()) then
      raise exception 'usuário Auth não foi preservado/banido';
    end if;
    if not exists (select 1 from auth.refresh_tokens where user_id = v_ban::text and revoked = true) then
      raise exception 'refresh token não foi revogado';
    end if;
    if not exists (select 1 from auth.sessions where user_id = v_ban and not_after <= now()) then
      raise exception 'sessão Auth não foi revogada';
    end if;
    if not exists (select 1 from public.push_subscriptions where user_id = v_ban and is_enabled = false) then
      raise exception 'push subscription não foi desativada';
    end if;
    if not exists (select 1 from public.identity_restrictions where restriction_type = 'banned' and violated_clause_code = 'CL-05' and created_by = v_admin) then
      raise exception 'restrição/hash não foi registrada';
    end if;
    if not exists (select 1 from public.payments where id = v_payment and client_id = v_ban)
       or not exists (select 1 from public.payment_receipts where payment_id = v_payment and client_id = v_ban) then
      raise exception 'financeiro/histórico do banido foi apagado';
    end if;
    if (select status from public.appointments where id = v_ban_apt_future) <> 'cancelled_by_admin'
       or (select status from public.appointments where id = v_ban_apt_completed) <> 'completed' then
      raise exception 'filtro de agendamento do banimento falhou';
    end if;

    -- Repetir com cláusula inativa não duplica restrição nem reescreve o ban.
    select banned_until into v_banned_until from auth.users where id = v_ban;
    v_result := public.admin_ban_and_erase_client(
      v_ban, 'repetição sintética', v_inactive_clause
    );
    if (v_result ->> 'ok')::boolean is not true
       or (v_result ->> 'already_banned')::boolean is not true then
      raise exception 'banimento repetido não foi idempotente: %', v_result;
    end if;
    if (select banned_until from auth.users where id = v_ban)
       is distinct from v_banned_until then
      raise exception 'banned_until foi reescrito na chamada repetida';
    end if;
    if (select count(*) from public.identity_restrictions
        where restriction_type = 'banned' and created_by = v_admin) <> 1 then
      raise exception 'restrição duplicada na chamada repetida';
    end if;

    -- 4) Guards: authenticated não autorizado e service_role sem ator falham fechado.
    perform set_config(
      'request.jwt.claims',
      json_build_object('sub', v_block, 'role', 'authenticated')::text,
      true
    );
    v_result := public.admin_delete_pre_registered_client(v_pre, 'nao autorizado', false);
    if (v_result ->> 'ok')::boolean is not false or v_result ->> 'code' <> 'forbidden' then
      raise exception 'guarda authenticated falhou: %', v_result;
    end if;

    perform set_config(
      'request.jwt.claims', '{"role":"service_role"}', true
    );
    v_result := public.admin_set_client_block_status(
      v_block, 'unblock', 'service role sem ator', null, null, false
    );
    if (v_result ->> 'ok')::boolean is not false or v_result ->> 'code' <> 'forbidden' then
      raise exception 'Service Role sem ator foi aceito indevidamente: %', v_result;
    end if;

    -- A ponte privada não pode ser chamada por um usuário autenticado.
    perform set_config(
      'request.jwt.claims',
      json_build_object('sub', v_admin, 'role', 'authenticated')::text,
      true
    );
    v_result := public.mq_admin_rpc_with_actor(
      v_admin, 'set_block_status',
      jsonb_build_object('client_id', v_block, 'action', 'unblock')
    );
    if v_result ->> 'code' <> 'forbidden' then
      raise exception 'ponte privada aceitou chamado autenticado: %', v_result;
    end if;

    -- O backend service_role usa o ator validado; a RPC pública recebe claims
    -- temporárias e a ponte restaura o contexto service_role ao terminar.
    perform set_config(
      'request.jwt.claims', '{"role":"service_role"}', true
    );
    v_result := public.mq_admin_rpc_with_actor(
      v_admin, 'set_block_status',
      jsonb_build_object(
        'client_id', v_block,
        'action', 'unblock',
        'reason', 'teste ponte service role'
      )
    );
    if (v_result ->> 'ok')::boolean is not true or v_result ->> 'account_status' <> 'active' then
      raise exception 'ponte service role com ator válido falhou: %', v_result;
    end if;

    -- Um ator que não é admin não pode ser forjado mesmo pelo backend.
    v_result := public.mq_admin_rpc_with_actor(
      v_block, 'set_block_status',
      jsonb_build_object('client_id', v_block, 'action', 'unblock')
    );
    if v_result ->> 'code' <> 'forbidden' then
      raise exception 'ponte aceitou ator não administrativo: %', v_result;
    end if;

    -- 5) Uma cláusula sintética inativa não pode ser usada como fallback,
    --    inclusive quando a chamada passa pela ponte do backend.
    v_result := public.mq_admin_rpc_with_actor(
      v_admin, 'ban_client',
      jsonb_build_object(
        'client_id', v_block,
        'reason', 'teste clausula',
        'violated_clause', v_inactive_clause
      )
    );
    if v_result ->> 'code' <> 'invalid_clause' then
      raise exception 'cláusula inativa foi aceita: %', v_result;
    end if;

    insert into pg_temp.arena_admin_contract_result values (
      'ok',
      'pre=logical; block=filtered; ban=preserved; auth=revoked; guards=ok; rollback=pending'
    );
  exception when others then
    insert into pg_temp.arena_admin_contract_result values (
      'error', format('%s | %s', SQLSTATE, SQLERRM)
    );
  end;
end;
$test$;

do $check$
begin
  if exists (
    select 1 from pg_temp.arena_admin_contract_result
    where status <> 'ok'
  ) then
    raise exception 'Validação sintética falhou: %',
      (select detail from pg_temp.arena_admin_contract_result where status <> 'ok' limit 1);
  end if;
end;
$check$;

select status, detail from pg_temp.arena_admin_contract_result;

rollback;

-- Confirma que os usuários sintéticos não sobrevivem à transação.
select count(*) as synthetic_auth_rows_after_rollback
from auth.users
where email like 'arena-%@example.com';
