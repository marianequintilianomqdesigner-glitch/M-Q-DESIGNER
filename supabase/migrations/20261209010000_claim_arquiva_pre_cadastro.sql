-- ============================================================================
-- M&Q DESIGNER — Claim arquiva o pré-cadastro (converted) e invalida o token
--
-- Antes: link_pre_registered_to_profile APAGAVA o pré-cadastro e o token caía
-- por ON DELETE CASCADE. Resultado: o histórico do pré-cadastro e do link
-- desaparecia, e a resposta do claim dizia token_status = 'deleted'.
--
-- Agora:
--   • pré-cadastro mantém a linha e recebe status = 'converted',
--     claimed_user_id e claimed_at;
--   • token recebe status = 'used' e used_at = now();
--   • agendamentos e solicitações de renovação continuam vinculados ao perfil.
--   • o vínculo é idempotente: um segundo claim do mesmo token recebe
--     TOKEN_INVALID_OR_USED.
--
-- Assinaturas e grants não mudam.
-- Depende de: 20261208010000_reconcilia_pre_cadastro_rpcs.sql
--             20261209000000_pre_cadastro_canais_whatsapp_instagram.sql
-- ============================================================================

-- ============================================================================
-- 1. VÍNCULO — arquiva o pré-cadastro em vez de apagar
-- ============================================================================
create or replace function public.link_pre_registered_to_profile(
  p_pre_client_id uuid,
  p_profile_id uuid
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pre public.pre_registered_clients%rowtype;
  v_appointments integer := 0;
  v_requests integer := 0;
begin
  if p_pre_client_id is null or p_profile_id is null then
    return 0;
  end if;

  select *
  into v_pre
  from public.pre_registered_clients pc
  where pc.id = p_pre_client_id
    and pc.claimed_user_id is null
    and pc.status = 'pending'
  for update;

  if not found then
    return 0;
  end if;

  if not exists (select 1 from public.profiles p where p.id = p_profile_id) then
    return 0;
  end if;

  update public.appointments
     set client_id = p_profile_id,
         pre_registered_client_id = null
   where pre_registered_client_id = p_pre_client_id;
  get diagnostics v_appointments = row_count;

  update public.appointment_renewal_requests
     set client_id = p_profile_id,
         pre_client_id = null
   where pre_client_id = p_pre_client_id;
  get diagnostics v_requests = row_count;

  -- Arquiva o pré-cadastro: a linha fica para histórico e auditoria.
  update public.pre_registered_clients
     set status = 'converted',
         claimed_user_id = p_profile_id,
         claimed_at = now()
   where id = p_pre_client_id;

  insert into public.notification_events (
    recipient_role, event_type, title, message, metadata
  ) values (
    'admin',
    'pre_registration_converted',
    'Pré-cadastro convertido',
    format(
      '%s concluiu o cadastro e %s agendamento(s) foram vinculados à conta.',
      v_pre.first_name, v_appointments
    ),
    jsonb_build_object(
      'pre_client_id', p_pre_client_id,
      'profile_id', p_profile_id,
      'contact_channel', v_pre.contact_channel,
      'appointments', v_appointments,
      'renewal_requests', v_requests
    )
  );

  return v_appointments;
end;
$$;

revoke execute on function public.link_pre_registered_to_profile(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.link_pre_registered_to_profile(uuid, uuid)
  to service_role;

-- ============================================================================
-- 2. CLAIM — marca o token como usado em vez de apagar
-- ============================================================================
create or replace function public.claim_pre_registered_account(
  p_token_hash text,
  p_new_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token public.pre_registration_tokens%rowtype;
  v_pre public.pre_registered_clients%rowtype;
  v_appointments integer := 0;
begin
  if p_token_hash is null or btrim(p_token_hash) = ''
     or p_new_user_id is null then
    raise exception 'TOKEN_INVALID_OR_USED' using errcode = 'P0001';
  end if;

  select *
  into v_token
  from public.pre_registration_tokens t
  where t.token_hash = p_token_hash
  for update;

  if not found
     or v_token.status <> 'active'
     or v_token.used_at is not null
     or v_token.expires_at < now() then
    raise exception 'TOKEN_INVALID_OR_USED' using errcode = 'P0001';
  end if;

  select *
  into v_pre
  from public.pre_registered_clients pc
  where pc.id = v_token.pre_registered_client_id
  for update;

  if not found or v_pre.claimed_user_id is not null then
    raise exception 'TOKEN_INVALID_OR_USED' using errcode = 'P0001';
  end if;

  if not exists (select 1 from public.profiles p where p.id = p_new_user_id) then
    raise exception 'PROFILE_NOT_FOUND' using errcode = 'P0001';
  end if;

  v_appointments := public.link_pre_registered_to_profile(v_pre.id, p_new_user_id);

  -- Invalida o link para sempre, mas preserva o registro do token.
  update public.pre_registration_tokens
     set status = 'used',
         used_at = now()
   where id = v_token.id;

  return jsonb_build_object(
    'ok', true,
    'code', 'converted',
    'pre_client_id', v_pre.id,
    'profile_id', p_new_user_id,
    'contact_channel', v_pre.contact_channel,
    'migrated_appointments', v_appointments,
    'pre_registration_status', 'converted',
    'token_status', 'used'
  );
end;
$$;

revoke execute on function public.claim_pre_registered_account(text, uuid)
  from public, anon;
grant execute on function public.claim_pre_registered_account(text, uuid)
  to authenticated, service_role;

comment on function public.claim_pre_registered_account(text, uuid) is
  'Conclui o pré-cadastro: vincula agendamentos ao perfil, marca o pré-cadastro como converted e o token como used.';
