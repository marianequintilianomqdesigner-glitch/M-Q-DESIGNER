-- ============================================================================
-- Contratos administrativos de moderação e pré-cadastro — PREPARAÇÃO SAFE_ONLY
-- Data: 2026-12-19
--
-- Este arquivo foi preparado sem aplicação no Supabase. Para aplicação futura,
-- execute em uma transação de manutenção e valide primeiro os testes sintéticos.
--
-- Decisões preservadoras:
-- * admin_delete_pre_registered_client NÃO apaga a linha nem os vínculos;
--   muda status para cancelled e revoga tokens ativos.
-- * admin_ban_and_erase_client NÃO apaga perfil, Auth, mensagens, pagamentos,
--   recibos, agendamentos ou histórico. Ofusca o perfil, guarda hashes e
--   revoga acesso por atualizações (nunca deleteUser).
-- * Cancelamento futuro limitar-se-a a confirmed/suspended, futuro e não
--   arquivado (deleted_at IS NULL). Concluídos, cancelados e arquivados não
--   são usados como motivo de bloqueio nem são alterados por esta routine.
--
-- Contratos públicos:
--   admin_delete_pre_registered_client(uuid, text, boolean)
--   admin_set_client_block_status(uuid, text, text, text, timestamptz, boolean)
--   admin_ban_and_erase_client(uuid, text, text)
-- ============================================================================

begin;

-- 1. O status banned já é reconhecido pelo boot do frontend. A constraint real
--    precisava ser ampliada para que a RPC preservadora possa gravá-lo.
do $migration$
begin
  if not exists (
    select 1
    from pg_constraint c
    where c.conrelid = 'public.profiles'::regclass
      and c.conname = 'profiles_account_status_check'
      and pg_get_constraintdef(c.oid) like '%banned%'
  ) then
    alter table public.profiles
      drop constraint if exists profiles_account_status_check;
    alter table public.profiles
      add constraint profiles_account_status_check
      check (account_status in (
        'active', 'blocked_temporary', 'blocked_indefinite', 'banned'
      ));
  end if;
end;
$migration$;

-- 2. A unicidade de WhatsApp vale somente para pendentes ativos. Assim, um
--    pré-cadastro cancelado preservado não impede um novo cadastro com o mesmo
--    telefone, e convertidos/cancelados continuam no histórico.
drop index if exists public.pre_registered_clients_pending_phone_uidx;
create unique index if not exists pre_registered_clients_pending_phone_uidx
  on public.pre_registered_clients ((regexp_replace(phone, '\D', '', 'g')))
  where claimed_user_id is null
    and status = 'pending'
    and contact_channel = 'whatsapp'
    and phone is not null;

-- 3. Helper privado de cancelamento. Não chama nem redefine as RPCs protegidas
--    de agenda, pendências, Caixa, fidelidade, Gmail ou Push. Os gatilhos
--    existentes continuam responsável pelos snapshots e histórico de agenda.
create or replace function public.mq_cancel_future_appointments(
  p_client_id uuid,
  p_pre_client_id uuid,
  p_reason text,
  p_actor uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_appt public.appointments%rowtype;
  v_ids uuid[] := array[]::uuid[];
  v_reason text := nullif(left(btrim(coalesce(p_reason, '')), 500), '');
  v_old_audit_reason text := current_setting('mq.audit_reason', true);
begin
  if p_client_id is null and p_pre_client_id is null then
    raise exception 'Informe client_id ou pre_client_id para cancelamento.'
      using errcode = '22023';
  end if;

  perform set_config(
    'mq.audit_reason',
    coalesce(v_reason, 'Cancelado pela administração'),
    true
  );

  for v_appt in
    select a.*
    from public.appointments a
    where a.deleted_at is null
      and a.archived_at is null
      and a.status in ('confirmed', 'suspended')
      and (
        (p_client_id is not null and a.client_id = p_client_id)
        or
        (p_pre_client_id is not null and a.pre_registered_client_id = p_pre_client_id)
      )
      and (a.appointment_date + a.start_time)
          at time zone 'America/Porto_Velho' > now()
    order by a.id
    for update
  loop
    update public.appointments a
       set status = 'cancelled_by_admin',
           cancelled_at = now(),
           cancelled_by = p_actor,
           cancellation_reason = coalesce(
             v_reason, 'Cancelado pela administração'
           ),
           slot_released = true,
           updated_at = now()
     where a.id = v_appt.id;

    v_ids := array_append(v_ids, v_appt.id);
  end loop;

  if v_old_audit_reason is null then
    perform set_config('mq.audit_reason', '', true);
  else
    perform set_config('mq.audit_reason', v_old_audit_reason, true);
  end if;

  return jsonb_build_object(
    'cancelled_appointments_count', coalesce(array_length(v_ids, 1), 0),
    'cancelled_appointment_ids', to_jsonb(v_ids)
  );
exception when others then
  if v_old_audit_reason is null then
    perform set_config('mq.audit_reason', '', true);
  else
    perform set_config('mq.audit_reason', v_old_audit_reason, true);
  end if;
  raise;
end;
$function$;

revoke all on function public.mq_cancel_future_appointments(uuid, uuid, text, uuid)
  from public, anon, authenticated, service_role;

-- As chaves updated_cash_overview/updated_overview são mantidas como null
-- para compatibilidade; nenhuma RPC de Caixa/Fechamento é chamada.

-- 4. Helpers privados de revogação preservadora. Nenhum registro é apagado.
--    O bloqueio revoga somente sessões; o banimento também marca o Auth.
create or replace function public.mq_revoke_client_sessions(p_client_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $function$
declare
  v_sessions integer := 0;
  v_refresh_tokens integer := 0;
  v_push integer := 0;
begin
  if p_client_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters');
  end if;

  update auth.sessions
     set not_after = now(), updated_at = now()
   where user_id = p_client_id
     and (not_after is null or not_after > now());
  get diagnostics v_sessions = row_count;

  update auth.refresh_tokens
     set revoked = true, updated_at = now()
   where user_id = p_client_id::text
     and coalesce(revoked, false) = false;
  get diagnostics v_refresh_tokens = row_count;

  update public.push_subscriptions
     set is_enabled = false, updated_at = now()
   where user_id = p_client_id
     and is_enabled = true;
  get diagnostics v_push = row_count;

  return jsonb_build_object(
    'ok', true,
    'sessions_revoked', v_sessions,
    'refresh_tokens_revoked', v_refresh_tokens,
    'push_subscriptions_disabled', v_push
  );
end;
$function$;

revoke all on function public.mq_revoke_client_sessions(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.mq_revoke_client_access(p_client_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $function$
declare
  v_access jsonb;
begin
  if p_client_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters');
  end if;

  update auth.users
     set banned_until = now() + interval '100 years',
         updated_at = now()
   where id = p_client_id
     and (banned_until is null or banned_until <= now());

  v_access := public.mq_revoke_client_sessions(p_client_id);

  return jsonb_build_object(
    'ok', true,
    'auth_user_preserved', true,
    'auth_banned', true,
    'sessions_revoked', coalesce((v_access ->> 'sessions_revoked')::integer, 0),
    'refresh_tokens_revoked', coalesce((v_access ->> 'refresh_tokens_revoked')::integer, 0),
    'push_subscriptions_disabled', coalesce((v_access ->> 'push_subscriptions_disabled')::integer, 0)
  );
end;
$function$;

revoke all on function public.mq_revoke_client_access(uuid)
  from public, anon, authenticated, service_role;

-- 5. Exclusão lógica de pré-cadastro. A chave deleted=true é mantida apenas
--    para compatibilidade com o contrato antigo; physical_delete=false e
--    status=cancelled descrevem o comportamento real.
create or replace function public.admin_delete_pre_registered_client(
  p_pre_client_id uuid,
  p_reason text default null,
  p_cancel_future_appointments boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_pre public.pre_registered_clients%rowtype;
  v_reason text := nullif(left(btrim(coalesce(p_reason, '')), 300), '');
  v_cancel jsonb := '{}'::jsonb;
  v_cancelled integer := 0;
  v_tokens integer := 0;
begin
  if v_actor is null or not public.is_admin_or_owner() then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'error', 'Apenas owner ou admin podem cancelar um pré-cadastro.',
      'message', 'Apenas owner ou admin podem cancelar um pré-cadastro.'
    );
  end if;

  if p_pre_client_id is null then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'error', 'Informe o pré-cadastro.',
      'message', 'Informe o pré-cadastro.'
    );
  end if;

  select * into v_pre
  from public.pre_registered_clients pc
  where pc.id = p_pre_client_id
  for update;

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'not_found',
      'error', 'Pré-cadastro não encontrado.',
      'message', 'Pré-cadastro não encontrado.'
    );
  end if;

  if v_pre.claimed_user_id is not null or v_pre.status = 'converted' then
    return jsonb_build_object(
      'ok', false, 'code', 'not_allowed',
      'error', 'Pré-cadastro convertido não pode ser cancelado por esta RPC.',
      'message', 'Pré-cadastro convertido não pode ser cancelado por esta RPC.'
    );
  end if;

  if coalesce(p_cancel_future_appointments, false) then
    v_cancel := public.mq_cancel_future_appointments(
      null, p_pre_client_id, coalesce(v_reason, 'Pré-cadastro cancelado pela administração'), v_actor
    );
    v_cancelled := coalesce((v_cancel ->> 'cancelled_appointments_count')::integer, 0);
  end if;

  update public.pre_registered_clients pc
     set status = 'cancelled', updated_at = now()
   where pc.id = p_pre_client_id;

  update public.pre_registration_tokens t
     set status = 'revoked'
   where t.pre_registered_client_id = p_pre_client_id
     and t.status = 'active';
  get diagnostics v_tokens = row_count;

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'admin_delete_pre_registered_client',
    'pre_registered_clients',
    jsonb_build_object(
      'pre_client_id', p_pre_client_id,
      'previous_status', v_pre.status,
      'status', 'cancelled',
      'logical_preserve', true,
      'physical_delete', false,
      'reason', v_reason,
      'cancelled_appointments', v_cancelled,
      'tokens_revoked', v_tokens,
      'actor_source', case when v_actor is null then 'service_role' else 'authenticated' end
    )
  );

  insert into public.notification_events (
    recipient_role, recipient_user_id, event_type, category, severity,
    title, message, summary_short, related_entity_type, related_entity_id,
    action_url, metadata
  ) values (
    'admin', null, 'pre_registered_client_cancelled', 'accounts', 'warning',
    'Pré-cadastro cancelado; histórico preservado',
    format('O pré-cadastro %s foi cancelado. Tokens ativos revogados; vínculos e histórico preservados.', p_pre_client_id),
    'Pré-cadastro cancelado',
    'pre_registered_client', p_pre_client_id,
    '/admin/clientes',
    jsonb_build_object(
      'pre_client_id', p_pre_client_id,
      'cancelled_appointments', v_cancelled,
      'tokens_revoked', v_tokens
    )
  );

  return jsonb_build_object(
    'ok', true,
    'deleted', true,
    'logical_delete', true,
    'physical_delete', false,
    'logical_preserve', true,
    'pre_client_id', p_pre_client_id,
    'pre_registered_client_id', p_pre_client_id,
    'status', 'cancelled',
    'tokens_revoked_count', v_tokens,
    'cancelled_future_appointments_count', v_cancelled,
    'cancelled_appointments_count', v_cancelled,
    'cancelled_appointment_ids', v_cancel -> 'cancelled_appointment_ids',
    'updated_cash_overview', null::jsonb,
    'updated_overview', null::jsonb
  );
end;
$function$;

revoke all on function public.admin_delete_pre_registered_client(uuid, text, boolean)
  from public, anon;
grant execute on function public.admin_delete_pre_registered_client(uuid, text, boolean)
  to authenticated, service_role;

-- 6. Bloqueio/desbloqueio unificado. As RPCs antigas admin_block_client e
--    admin_unblock_client são preservadas para os handlers legados.
create or replace function public.admin_set_client_block_status(
  p_client_id uuid,
  p_action text,
  p_reason text default null,
  p_violated_clause text default null,
  p_blocked_until timestamptz default null,
  p_cancel_future_appointments boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_action text := lower(btrim(coalesce(p_action, '')));
  v_profile public.profiles%rowtype;
  v_clause public.privacy_policy_clauses%rowtype;
  v_reason text := nullif(left(btrim(coalesce(p_reason, '')), 500), '');
  v_clause_code text := upper(nullif(btrim(coalesce(p_violated_clause, '')), ''));
  v_status text;
  v_until timestamptz;
  v_cancel jsonb := '{}'::jsonb;
  v_cancelled integer := 0;
  v_access jsonb;
begin
  if v_actor is null or not public.is_admin_or_owner() then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'error', 'Apenas owner ou admin podem alterar o bloqueio.',
      'message', 'Apenas owner ou admin podem alterar o bloqueio.'
    );
  end if;

  if p_client_id is null or v_action = '' then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'error', 'Informe a cliente e a ação.',
      'message', 'Informe a cliente e a ação.'
    );
  end if;

  select * into v_profile
  from public.profiles p
  where p.id = p_client_id
  for update;

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'not_found',
      'error', 'Cliente não encontrada.',
      'message', 'Cliente não encontrada.'
    );
  end if;

  if v_profile.role <> 'client' then
    return jsonb_build_object(
      'ok', false, 'code', 'not_allowed',
      'error', 'Contas administrativas não podem ser bloqueadas por esta RPC.',
      'message', 'Contas administrativas não podem ser bloqueadas por esta RPC.'
    );
  end if;

  if v_profile.account_status = 'banned' then
    return jsonb_build_object(
      'ok', false, 'code', 'not_allowed',
      'error', 'Uma conta banida não pode ser bloqueada ou desbloqueada por esta RPC.',
      'message', 'Uma conta banida não pode ser bloqueada ou desbloqueada por esta RPC.'
    );
  end if;

  if v_action = 'unblock' then
    update public.profiles p
       set account_status = 'active',
           blocked_until = null,
           blocked_clause_code = null,
           blocked_reason_note = null,
           blocked_at = null,
           blocked_by = null
     where p.id = p_client_id;

    insert into public.audit_logs (user_id, action, resource, details)
    values (
      v_actor, 'admin_set_client_block_status', 'profiles',
      jsonb_build_object(
        'client_id', p_client_id,
        'action', 'unblock',
        'previous_status', v_profile.account_status,
        'account_status', 'active',
        'reason', coalesce(v_reason, 'Conta desbloqueada pela administração'),
        'actor_source', case when v_actor is null then 'service_role' else 'authenticated' end
      )
    );

    insert into public.notification_events (
      recipient_role, recipient_user_id, event_type, category, severity,
      title, message, summary_short, related_entity_type, related_entity_id,
      action_url, metadata
    ) values (
      'client', p_client_id, 'client_account_unblocked', 'accounts', 'success',
      'Sua conta foi liberada',
      'O bloqueio da sua conta terminou. Você já pode agendar e enviar mensagens novamente.',
      'Conta liberada', 'profile', p_client_id, '/agendamento',
      jsonb_build_object('client_id', p_client_id)
    );

    return jsonb_build_object(
      'ok', true, 'client_id', p_client_id,
      'account_status', 'active',
      'previous_status', v_profile.account_status,
      'blocked_until', null,
      'cancelled_future_appointments_count', 0,
      'cancelled_appointments_count', 0,
      'updated_cash_overview', null::jsonb,
      'updated_overview', null::jsonb
    );
  end if;

  if v_action in ('temporary', 'block_temporary') then
    v_action := 'block_temporary';
    v_status := 'blocked_temporary';
    if p_blocked_until is null or p_blocked_until <= now() then
      return jsonb_build_object(
        'ok', false, 'code', 'invalid_parameters',
        'error', 'Bloqueio temporário exige blocked_until futuro.',
        'message', 'Bloqueio temporário exige blocked_until futuro.'
      );
    end if;
    v_until := p_blocked_until;
  elsif v_action in ('indefinite', 'block_indefinite') then
    v_action := 'block_indefinite';
    v_status := 'blocked_indefinite';
    v_until := null;
  else
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'error', 'Ação de bloqueio inválida.',
      'message', 'Ação de bloqueio inválida.'
    );
  end if;

  if v_clause_code is null then
    v_clause_code := 'CL-03';
  end if;

  select * into v_clause
  from public.privacy_policy_clauses c
  where c.clause_code = v_clause_code
    and c.is_active = true;

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_clause',
      'error', 'Escolha uma cláusula ativa da Política de Privacidade.',
      'message', 'Escolha uma cláusula ativa da Política de Privacidade.'
    );
  end if;

  update public.profiles p
     set account_status = v_status,
         blocked_until = v_until,
         blocked_clause_code = v_clause.clause_code,
         blocked_reason_note = coalesce(
           v_reason,
           case when v_status = 'blocked_temporary'
                then 'Bloqueio temporário aplicado pela administração'
                else 'Bloqueio indeterminado aplicado pela administração' end
         ),
         blocked_at = now(),
         blocked_by = v_actor
   where p.id = p_client_id;

  if coalesce(p_cancel_future_appointments, false) then
    v_cancel := public.mq_cancel_future_appointments(
      p_client_id, null,
      coalesce(v_reason, 'Agendamento cancelado após bloqueio administrativo'),
      v_actor
    );
    v_cancelled := coalesce((v_cancel ->> 'cancelled_appointments_count')::integer, 0);
  end if;

  -- Bloqueio não marca auth.users como banido; apenas encerra acesso ativo.
  v_access := public.mq_revoke_client_sessions(p_client_id);

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor, 'admin_set_client_block_status', 'profiles',
    jsonb_build_object(
      'client_id', p_client_id,
      'action', v_action,
      'previous_status', v_profile.account_status,
      'account_status', v_status,
      'blocked_until', v_until,
      'clause_code', v_clause.clause_code,
      'reason', coalesce(v_reason, 'Bloqueio aplicado pela administração'),
      'cancelled_appointments', v_cancelled,
      'cancelled_appointment_ids', v_cancel -> 'cancelled_appointment_ids',
      'access_revoked', true,
      'sessions_revoked', coalesce((v_access ->> 'sessions_revoked')::integer, 0),
      'actor_source', 'authenticated'
    )
  );

  insert into public.notification_events (
    recipient_role, recipient_user_id, event_type, category, severity,
    title, message, summary_short, related_entity_type, related_entity_id,
    action_url, metadata
  ) values (
    'client', p_client_id, 'client_account_blocked', 'accounts', 'warning',
    case when v_status = 'blocked_temporary'
         then 'Sua conta foi bloqueada temporariamente'
         else 'Sua conta está bloqueada' end,
    format('Sua conta foi bloqueada. Cláusula %s. Atendimentos futuros cancelados: %s.',
      v_clause.clause_code, v_cancelled),
    case when v_status = 'blocked_temporary'
         then 'Bloqueio temporário' else 'Bloqueio indeterminado' end,
    'profile', p_client_id, '/conta',
    jsonb_build_object(
      'block_type', v_action,
      'blocked_until', v_until,
      'clause_code', v_clause.clause_code,
      'clause_title', v_clause.title,
      'cancelled_appointments', v_cancelled
    )
  );

  return jsonb_build_object(
    'ok', true, 'client_id', p_client_id,
    'account_status', v_status,
    'blocked_until', v_until,
    'violated_clause', v_clause.clause_code,
    'clause_code', v_clause.clause_code,
    'clause_title', v_clause.title,
    'cancelled_future_appointments_count', v_cancelled,
    'cancelled_appointments_count', v_cancelled,
    'cancelled_appointment_ids', v_cancel -> 'cancelled_appointment_ids',
    'access_revoked', true,
    'sessions_revoked', coalesce((v_access ->> 'sessions_revoked')::integer, 0),
    'refresh_tokens_revoked', coalesce((v_access ->> 'refresh_tokens_revoked')::integer, 0),
    'push_subscriptions_disabled', coalesce((v_access ->> 'push_subscriptions_disabled')::integer, 0),
    'updated_cash_overview', null::jsonb,
    'updated_overview', null::jsonb
  );
end;
$function$;

revoke all on function public.admin_set_client_block_status(uuid, text, text, text, timestamptz, boolean)
  from public, anon;
grant execute on function public.admin_set_client_block_status(uuid, text, text, text, timestamptz, boolean)
  to authenticated, service_role;

-- 7. A assinatura antiga usava p_violated_clause_code/p_admin_note e o corpo
--    destrutivo. O PostgreSQL não permite renomear parâmetros por CREATE OR
--    REPLACE; remover somente essa assinatura antiga antes de criar o contrato.
do $migration$
begin
  if exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = 'admin_ban_and_erase_client'
      and pg_get_function_identity_arguments(p.oid) =
          'p_client_id uuid, p_violated_clause_code text, p_admin_note text'
  ) then
    execute 'drop function public.admin_ban_and_erase_client(uuid, text, text)';
  end if;
end;
$migration$;

-- 8. Banimento preservador: hashes antes da anonimização, cancelamento apenas
--    de futuros ativos, perfil ofuscado com placeholders únicos (as colunas
--    reais são NOT NULL/UNIQUE), e revogação de acesso sem deleteUser.
create or replace function public.admin_ban_and_erase_client(
  p_client_id uuid,
  p_reason text default null,
  p_violated_clause text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_profile public.profiles%rowtype;
  v_clause public.privacy_policy_clauses%rowtype;
  v_reason text := nullif(left(btrim(coalesce(p_reason, '')), 500), '');
  v_clause_code text := upper(nullif(btrim(coalesce(p_violated_clause, '')), ''));
  v_restriction_id uuid;
  v_cancel jsonb := '{}'::jsonb;
  v_cancelled integer := 0;
  v_access jsonb;
  v_label text;
begin
  if v_actor is null or not public.is_admin_or_owner() then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'error', 'Apenas owner ou admin podem banir uma conta.',
      'message', 'Apenas owner ou admin podem banir uma conta.'
    );
  end if;

  if p_client_id is null then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'error', 'Informe a cliente.',
      'message', 'Informe a cliente.'
    );
  end if;

  select * into v_profile
  from public.profiles p
  where p.id = p_client_id
  for update;

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'not_found',
      'error', 'Cliente não encontrada.',
      'message', 'Cliente não encontrada.'
    );
  end if;

  if v_profile.role <> 'client' then
    return jsonb_build_object(
      'ok', false, 'code', 'not_allowed',
      'error', 'Não é possível banir uma conta administrativa.',
      'message', 'Não é possível banir uma conta administrativa.'
    );
  end if;

  -- Repetir a RPC não duplica restrição nem reescreve o perfil já ofuscado.
  -- A revogação é idempotente e não depende de a cláusula ainda estar ativa.
  if v_profile.account_status = 'banned' then
    v_access := public.mq_revoke_client_access(p_client_id);
    return jsonb_build_object(
      'ok', true, 'banned', true, 'already_banned', true,
      'client_id', p_client_id, 'account_status', 'banned',
      'auth_revoked', true, 'auth_deleted', false,
      'auth_user_preserved', true, 'profile_anonymized', true,
      'financial_records_preserved', true, 'physical_delete', false,
      'access', v_access
    );
  end if;

  if v_clause_code is null then
    v_clause_code := 'CL-05';
  end if;

  select * into v_clause
  from public.privacy_policy_clauses c
  where c.clause_code = v_clause_code
    and c.is_active = true;

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_clause',
      'error', 'Escolha uma cláusula ativa da Política de Privacidade.',
      'message', 'Escolha uma cláusula ativa da Política de Privacidade.'
    );
  end if;

  -- Os hashes usam os valores originais, antes dos placeholders.
  insert into public.identity_restrictions (
    restriction_type, cpf_hash, phone_hash, email_hash,
    violated_clause_code, violated_clause_title, violated_clause_summary,
    admin_note, created_by
  ) values (
    'banned',
    public.hash_identity_value('cpf', v_profile.cpf),
    public.hash_identity_value('phone', v_profile.phone),
    public.hash_identity_value('email', v_profile.email),
    v_clause.clause_code, v_clause.title, v_clause.summary,
    coalesce(v_reason, 'Banimento definitivo pela administração'),
    v_actor
  ) returning id into v_restriction_id;

  -- Cancelar antes de ofuscar preserva o nome no snapshot do arquivo.
  v_cancel := public.mq_cancel_future_appointments(
    p_client_id, null,
    coalesce(v_reason, 'Agendamento cancelado após banimento administrativo'),
    v_actor
  );
  v_cancelled := coalesce((v_cancel ->> 'cancelled_appointments_count')::integer, 0);

  v_label := 'Cliente banida #' || upper(substr(replace(p_client_id::text, '-', ''), 1, 6));

  update public.profiles p
     set full_name = v_label,
         email = 'banned-' || replace(p_client_id::text, '-', '') || '@invalid.local',
         cpf = 'BAN-' || upper(replace(p_client_id::text, '-', '')),
         phone = 'BAN-' || upper(replace(p_client_id::text, '-', '')),
         account_status = 'banned',
         blocked_until = null,
         blocked_clause_code = v_clause.clause_code,
         blocked_reason_note = coalesce(
           v_reason, 'Banimento definitivo pela administração'
         ),
         blocked_at = now(),
         blocked_by = v_actor,
         whatsapp_verified = false,
         whatsapp_verified_at = null,
         whatsapp_verified_phone = null,
         access_code_verified = false
   where p.id = p_client_id;

  -- Não alterar is_active: o gatilho de erase de conversas não deve ser
  -- disparado; o boot e o Auth já bloccam a conta banned/revogada.
  v_access := public.mq_revoke_client_access(p_client_id);

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor, 'admin_ban_and_erase_client', 'profiles',
    jsonb_build_object(
      'client_id', p_client_id,
      'restriction_id', v_restriction_id,
      'restriction_type', 'banned',
      'clause_code', v_clause.clause_code,
      'hashes_recorded', true,
      'profile_anonymized', true,
      'financial_records_preserved', true,
      'history_preserved', true,
      'auth_user_preserved', true,
      'auth_deleted', false,
      'cancelled_appointments', v_cancelled,
      'cancelled_appointment_ids', v_cancel -> 'cancelled_appointment_ids',
      'reason', coalesce(v_reason, 'Banimento definitivo pela administração'),
      'actor_source', case when v_actor is null then 'service_role' else 'authenticated' end
    )
  );

  insert into public.notification_events (
    recipient_role, recipient_user_id, event_type, category, severity,
    title, message, summary_short, related_entity_type, related_entity_id,
    action_url, metadata
  ) values (
    'admin', null, 'client_account_banned_preserved', 'accounts', 'danger',
    'Cliente banida; dados financeiros e histórico preservados',
    format('Banimento por cláusula %s. Perfil ofuscado e acesso revogado; nenhum registro financeiro ou histórico foi apagado.', v_clause.clause_code),
    'Banimento preservador • ' || v_clause.clause_code,
    'identity_restriction', v_restriction_id, '/admin/moderacao',
    jsonb_build_object(
      'client_id', p_client_id,
      'clause_code', v_clause.clause_code,
      'cancelled_appointments', v_cancelled,
      'financial_records_preserved', true
    )
  );

  return jsonb_build_object(
    'ok', true, 'banned', true, 'already_banned', false,
    'client_id', p_client_id, 'restriction_id', v_restriction_id,
    'account_status', 'banned',
    'violated_clause', v_clause.clause_code,
    'clause_code', v_clause.clause_code,
    'clause_title', v_clause.title,
    'auth_revoked', true, 'auth_deleted', false,
    'auth_user_preserved', true, 'profile_anonymized', true,
    'financial_records_preserved', true, 'history_preserved', true,
    'physical_delete', false, 'erased', false,
    'cancelled_future_appointments_count', v_cancelled,
    'cancelled_appointments_count', v_cancelled,
    'cancelled_appointment_ids', v_cancel -> 'cancelled_appointment_ids',
    'access', v_access,
    'updated_cash_overview', null::jsonb,
    'updated_overview', null::jsonb
  );
end;
$function$;

revoke all on function public.admin_ban_and_erase_client(uuid, text, text)
  from public, anon;
grant execute on function public.admin_ban_and_erase_client(uuid, text, text)
  to authenticated, service_role;

-- 9. Ponte privada para os handlers Vercel. O navegador nunca recebe este ator:
--    requireAdminRole validou a sessão e o servidor envia somente o ID verificado.
--    A função só é executável por service_role; ela revalida o perfil admin e
--    chama as RPCs públicas com claims temporárias, restaurando o contexto em
--    qualquer saída. As RPCs públicas não aceitam service_role sem auth.uid().
create or replace function public.mq_admin_rpc_with_actor(
  p_actor_id uuid,
  p_operation text,
  p_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $function$
declare
  v_old_claims text := current_setting('request.jwt.claims', true);
  v_old_sub text := current_setting('request.jwt.claim.sub', true);
  v_old_role text := current_setting('request.jwt.claim.role', true);
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_result jsonb;
begin
  if auth.role() is distinct from 'service_role' then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'error', 'Somente o backend administrativo pode usar esta ponte.'
    );
  end if;

  if p_actor_id is null or not exists (
    select 1
    from public.profiles p
    where p.id = p_actor_id
      and p.role in ('owner', 'admin')
      and coalesce(p.is_active, true) = true
  ) then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'error', 'O ator administrativo não está ativo ou não foi encontrado.'
    );
  end if;

  perform set_config(
    'request.jwt.claims',
    json_build_object('sub', p_actor_id, 'role', 'authenticated')::text,
    true
  );
  perform set_config('request.jwt.claim.sub', p_actor_id::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  if p_operation = 'delete_pre_registered_client' then
    v_result := public.admin_delete_pre_registered_client(
      nullif(v_payload ->> 'pre_client_id', '')::uuid,
      v_payload ->> 'reason',
      coalesce((v_payload ->> 'cancel_future_appointments')::boolean, false)
    );
  elsif p_operation = 'set_block_status' then
    v_result := public.admin_set_client_block_status(
      nullif(v_payload ->> 'client_id', '')::uuid,
      v_payload ->> 'action',
      v_payload ->> 'reason',
      v_payload ->> 'violated_clause',
      nullif(v_payload ->> 'blocked_until', '')::timestamptz,
      coalesce((v_payload ->> 'cancel_future_appointments')::boolean, false)
    );
  elsif p_operation = 'ban_client' then
    v_result := public.admin_ban_and_erase_client(
      nullif(v_payload ->> 'client_id', '')::uuid,
      v_payload ->> 'reason',
      v_payload ->> 'violated_clause'
    );
  else
    v_result := jsonb_build_object(
      'ok', false, 'code', 'invalid_operation',
      'error', 'Operação administrativa desconhecida.'
    );
  end if;

  perform set_config('request.jwt.claims', coalesce(v_old_claims, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(v_old_sub, ''), true);
  perform set_config('request.jwt.claim.role', coalesce(v_old_role, ''), true);
  return v_result;
exception when others then
  perform set_config('request.jwt.claims', coalesce(v_old_claims, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(v_old_sub, ''), true);
  perform set_config('request.jwt.claim.role', coalesce(v_old_role, ''), true);
  raise;
end;
$function$;

revoke all on function public.mq_admin_rpc_with_actor(uuid, text, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.mq_admin_rpc_with_actor(uuid, text, jsonb)
  to service_role;

comment on function public.mq_admin_rpc_with_actor(uuid, text, jsonb) is
  'Ponte privada service_role: aplica o ator validado pelo backend às RPCs preservadoras.';

comment on function public.admin_delete_pre_registered_client(uuid, text, boolean) is
  'Cancelamento lógico do pré-cadastro: preserve linha, vínculos e histórico; revoga tokens ativos.';
comment on function public.admin_set_client_block_status(uuid, text, text, text, timestamptz, boolean) is
  'Bloqueia, bloqueia temporariamente ou desbloqueia sem apagar dados; cancela somente futuros confirmed/suspended quando solicitado.';
comment on function public.admin_ban_and_erase_client(uuid, text, text) is
  'Banimento preservador: hashes, anonimização, revogação de acesso e auditoria; nunca deleteUser nem DELETE de dados reais.';

notify pgrst, 'reload schema';

commit;
