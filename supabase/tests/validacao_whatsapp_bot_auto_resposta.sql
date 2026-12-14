-- ============================================================================
-- VALIDAÇÃO DO ROBÔ DE WHATSAPP (100% GRATUITO)
-- Rode no SQL Editor do Supabase DEPOIS da migração
--   20261214020000_whatsapp_bot_auto_resposta.sql
--
-- Nada é gravado de forma permanente: os testes transacionais terminam em
-- ROLLBACK. Se alguma regra falhar, o bloco levanta EXCEPTION e o ROLLBACK
-- desfaz tudo.
-- ============================================================================

-- ============================================================================
-- 0. CATÁLOGO: estrutura, grants e RLS
-- ============================================================================

-- 0.1 Colunas de configuração do robô
select column_name, data_type, column_default
from information_schema.columns
where table_schema = 'public'
  and table_name = 'business_settings'
  and column_name in (
    'whatsapp_official_link', 'whatsapp_link_strategy', 'whatsapp_bot_mode',
    'whatsapp_bot_enabled', 'whatsapp_bot_monthly_cap',
    'require_whatsapp_first_login', 'allow_whatsapp_password_reset',
    'whatsapp_otp_expiry_minutes'
  )
order by column_name;

-- 0.2 Registro ativo
select studio_name, phone_whatsapp, whatsapp_official_link,
       whatsapp_link_strategy, whatsapp_bot_mode, whatsapp_bot_enabled,
       whatsapp_bot_monthly_cap, whatsapp_otp_expiry_minutes
from public.business_settings
order by updated_at desc
limit 1;

-- 0.3 Contrato público
select public.get_public_whatsapp_config();

-- 0.4 Estrutura das tabelas novas / expandidas
select table_name, column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'public'
  and (
    (table_name = 'client_whatsapp_verifications'
      and column_name in ('purpose', 'phone_canonical', 'request_token',
                          'auto_replied_at', 'wa_inbound_message_id',
                          'wa_outbound_message_id'))
    or table_name in ('whatsapp_bot_outbox', 'whatsapp_bot_logs')
  )
order by table_name, ordinal_position;

-- 0.5 RLS ligado nas três tabelas
select c.relname as tabela, c.relrowsecurity as rls_ligado
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in ('client_whatsapp_verifications', 'whatsapp_bot_outbox', 'whatsapp_bot_logs')
order by c.relname;

-- 0.6 Grants de execução do contrato
select p.proname,
       coalesce(array_to_string(p.proacl, ' | '), '(sem ACL -> PUBLIC)') as acl
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in (
    'br_phone_canonical_key',
    'get_public_whatsapp_config',
    'enqueue_whatsapp_bot_reply',
    'bot_resolve_inbound_context',
    'admin_get_whatsapp_bot_dashboard'
  )
order by p.proname;

-- 0.7 Índice funcional do telefone
select indexname
from pg_indexes
where schemaname = 'public'
  and tablename in ('profiles', 'pre_registered_clients', 'client_whatsapp_verifications', 'whatsapp_bot_outbox', 'whatsapp_bot_logs')
  and (indexname like '%canonical%' or indexname like '%whatsapp_bot%')
order by indexname;

-- ============================================================================
-- 1. CASAMENTO DE 8 E 9 DÍGITOS
-- ============================================================================

select
  public.br_phone_canonical_key('5569993626777') as com_nove_digitos,
  public.br_phone_canonical_key('556993626777')  as sem_nove_digitos,
  public.br_phone_canonical_key('(69) 99362-6777') as com_pontuacao,
  public.br_phone_canonical_key('69993626777')   as sem_ddi,
  public.br_phone_canonical_key('6936267777')    as fixo_sem_ddi,
  public.br_phone_canonical_key(null)            as vazio,
  (public.br_phone_canonical_key('5569993626777')
     = public.br_phone_canonical_key('556993626777')) as casam;

-- Teste automático: todos os formatos acima devem cair na mesma chave.
do $$
declare
  v_key text := public.br_phone_canonical_key('5569993626777');
begin
  if v_key <> '556993626777' then
    raise exception 'FALHA: chave canônica inesperada (%)', v_key;
  end if;

  if public.br_phone_canonical_key('556993626777') <> v_key
     or public.br_phone_canonical_key('+55 (69) 99362-6777') <> v_key
     or public.br_phone_canonical_key('69993626777') <> v_key then
    raise exception 'FALHA: formatos 8/9 dígitos não casaram';
  end if;

  -- Número fixo de 10 dígitos não tem o nono dígito: só recebe o DDI 55.
  if public.br_phone_canonical_key('6936267777') <> '556936267777' then
    raise exception 'FALHA: número fixo de 10 dígitos não recebeu o DDI 55';
  end if;

  if public.br_phone_canonical_key('') <> ''
     or public.br_phone_canonical_key(null) <> '' then
    raise exception 'FALHA: entrada vazia deveria devolver texto vazio';
  end if;

  raise notice 'OK: normalização 8/9 dígitos passou.';
end $$;

-- ============================================================================
-- 2. RESOLUÇÃO AUTOMÁTICA DE OTP E OUTBOX (com ROLLBACK)
-- ============================================================================

begin;

do $$
declare
  v_client_id uuid;
  v_phone13 text;
  v_phone12 text;
  v_verif_id uuid;
  v_reply jsonb;
  v_outbox_id uuid;
  v_inserted uuid;
  v_token text;
begin
  select p.id, public.br_phone_canonical_key(p.phone)
    into v_client_id, v_phone12
  from public.profiles p
  where p.role = 'client'
    and char_length(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g')) >= 10
  order by p.created_at
  limit 1;

  if v_client_id is null then
    raise notice 'SEM CLIENTE CADASTRADA: o teste de OTP/Outbox foi pulado.';
    return;
  end if;

  -- Formato que a Meta manda (13 dígitos, com o nono dígito).
  v_phone13 := '55' || substr(v_phone12, 3, 2) || '9' || substr(v_phone12, 5, 8);

  -- ------------------------------------------------------------------------
  -- 2.1 Prioridade 1: código de 6 dígitos pendente
  -- ------------------------------------------------------------------------
  insert into public.client_whatsapp_verifications (
    user_id, phone, code_hash, encrypted_code, purpose, status, expires_at
  ) values (
    v_client_id, v_phone13, 'hash-de-teste', 'ENC-123456', 'first_login', 'pending',
    now() + interval '15 minutes'
  )
  returning id, request_token into v_verif_id, v_token;

  if v_token is null then
    raise exception 'FALHA: request_token não foi gerado pelo trigger.';
  end if;

  -- A cliente digita no WhatsApp. O número chega SEM o nono dígito.
  v_reply := public.bot_resolve_inbound_context(
    v_phone12,
    'Oi! Quero confirmar meu acesso. Código: ' || v_token,
    'wamid.TESTE.OTP.1',
    'meta_cloud_free_window'
  );

  if (v_reply ->> 'action') is distinct from 'send_otp' then
    raise exception 'FALHA: esperava send_otp, veio %', v_reply;
  end if;

  if (v_reply ->> 'purpose') is distinct from 'first_login' then
    raise exception 'FALHA: propósito esperado first_login, veio %', v_reply ->> 'purpose';
  end if;

  if (v_reply ->> 'encrypted_code') is distinct from 'ENC-123456' then
    raise exception 'FALHA: encrypted_code não voltou para o backend';
  end if;

  if (v_reply ->> 'verification_id')::uuid <> v_verif_id then
    raise exception 'FALHA: verification_id diferente';
  end if;

  if not exists (
    select 1 from public.client_whatsapp_verifications c
    where c.id = v_verif_id
      and c.status = 'sent_to_whatsapp'
      and c.auto_replied_at is not null
  ) then
    raise exception 'FALHA: pedido não foi marcado como enviado automaticamente';
  end if;

  raise notice 'OK: prioridade 1 (OTP no 1º login) respondeu.';

  -- ------------------------------------------------------------------------
  -- 2.2 Idempotência: o mesmo webhook da Meta nunca responde duas vezes
  -- ------------------------------------------------------------------------
  v_reply := public.bot_resolve_inbound_context(
    v_phone12, 'Oi', 'wamid.TESTE.OTP.1', 'meta_cloud_free_window'
  );

  if coalesce((v_reply ->> 'duplicate')::boolean, false) is not true
     or coalesce((v_reply ->> 'should_reply')::boolean, true) is not false then
    raise exception 'FALHA: webhook repetido não foi tratado como duplicado: %', v_reply;
  end if;

  raise notice 'OK: idempotência do webhook passou.';

  -- ------------------------------------------------------------------------
  -- 2.3 Prioridade 2: resposta oficial já preparada pela plataforma
  -- ------------------------------------------------------------------------
  update public.client_whatsapp_verifications
     set status = 'revoked'
   where id = v_verif_id;

  insert into public.whatsapp_bot_outbox (
    user_id, phone, phone_canonical, event_type, reference_code,
    related_entity_id, reply_text, status, expires_at
  ) values (
    v_client_id, v_phone13, v_phone12, 'new_booking', 'MQ4821',
    null, 'Agendamento MQ4821 confirmado para 20/12 às 14:00.', 'waiting_client_message',
    now() + interval '24 hours'
  )
  returning id into v_outbox_id;

  v_reply := public.bot_resolve_inbound_context(
    v_phone13, 'Oi, tudo bem?', 'wamid.TESTE.OUTBOX.1', 'meta_cloud_free_window'
  );

  if (v_reply ->> 'action') is distinct from 'send_outbox' then
    raise exception 'FALHA: esperava send_outbox, veio %', v_reply;
  end if;

  if (v_reply ->> 'event_type') is distinct from 'new_booking'
     or (v_reply ->> 'outbox_id')::uuid <> v_outbox_id
     or (v_reply ->> 'reply_text') <> 'Agendamento MQ4821 confirmado para 20/12 às 14:00.' then
    raise exception 'FALHA: resposta do outbox divergente: %', v_reply;
  end if;

  raise notice 'OK: prioridade 2 (outbox) respondeu.';

  -- ------------------------------------------------------------------------
  -- 2.4 Prioridade 3: cliente cadastrada pedindo informação
  -- ------------------------------------------------------------------------
  update public.whatsapp_bot_outbox set status = 'sent' where id = v_outbox_id;

  v_reply := public.bot_resolve_inbound_context(
    v_phone12, 'Qual é o meu próximo horário?', 'wamid.TESTE.STATUS.1', 'meta_cloud_free_window'
  );

  if (v_reply ->> 'action') is distinct from 'send_client_status' then
    raise exception 'FALHA: esperava send_client_status, veio %', v_reply;
  end if;

  if (v_reply ->> 'client_name') is null or (v_reply ->> 'studio_name') is null then
    raise exception 'FALHA: dados de status incompletos: %', v_reply;
  end if;

  raise notice 'OK: prioridade 3 (status da cliente) respondeu.';

  -- ------------------------------------------------------------------------
  -- 2.5 Prioridade 4: número não cadastrado
  -- ------------------------------------------------------------------------
  v_reply := public.bot_resolve_inbound_context(
    '5569900000001', 'Oi', 'wamid.TESTE.NEW.1', 'meta_cloud_free_window'
  );

  if (v_reply ->> 'action') is distinct from 'send_welcome_menu' then
    raise exception 'FALHA: esperava send_welcome_menu, veio %', v_reply;
  end if;

  raise notice 'OK: prioridade 4 (boas-vindas) respondeu.';

  -- ------------------------------------------------------------------------
  -- 2.6 Trava de cota gratuita (950 no mês)
  -- ------------------------------------------------------------------------
  insert into public.whatsapp_bot_logs (
    month_key, direction, provider, wa_message_id,
    sender_phone_canonical, matched_type, status
  )
  select
    to_char(now() at time zone 'America/Porto_Velho', 'YYYY-MM'),
    'outbound', 'meta_cloud_free_window',
    'wamid.CAP.' || g, '5569900000002', 'outbox_event', 'sent'
  from generate_series(1, 950) g;

  v_reply := public.bot_resolve_inbound_context(
    v_phone12, 'Oi', 'wamid.TESTE.CAP.1', 'meta_cloud_free_window'
  );

  if (v_reply ->> 'reason') is distinct from 'monthly_cap_reached'
     or coalesce((v_reply ->> 'should_reply')::boolean, true) is not false then
    raise exception 'FALHA: trava de cota não bloqueou o envio: %', v_reply;
  end if;

  if not exists (
    select 1 from public.whatsapp_bot_logs l
    where l.wa_message_id = 'wamid.TESTE.CAP.1'
      and l.status = 'skipped_cap'
  ) then
    raise exception 'FALHA: log de skipped_cap não foi gravado';
  end if;

  raise notice 'OK: trava de cota gratuita passou.';
end $$;

-- ============================================================================
-- 3. RPC do portal (enfileirar resposta) — precisa de sessão de cliente
-- ============================================================================

begin;

do $$
declare
  v_client_id uuid;
  v_reply jsonb;
  v_count integer;
begin
  select p.id into v_client_id
  from public.profiles p
  where p.role = 'client'
  order by p.created_at
  limit 1;

  if v_client_id is null then
    raise notice 'SEM CLIENTE CADASTRADA: teste de enqueue pulado.';
    return;
  end if;

  -- Simula a cliente autenticada (auth.uid() do Supabase).
  perform set_config(
    'request.jwt.claims',
    json_build_object('sub', v_client_id, 'role', 'authenticated')::text,
    true
  );

  v_reply := public.enqueue_whatsapp_bot_reply(
    'new_booking', 'MQ4821',
    'Agendamento MQ4821 confirmado para 20/12 às 14:00.',
    null
  );

  if coalesce((v_reply ->> 'enqueued')::boolean, false) is not true then
    raise exception 'FALHA: enqueue não gravou a resposta: %', v_reply;
  end if;

  select count(*) into v_count
  from public.whatsapp_bot_outbox o
  where o.id = (v_reply ->> 'outbox_id')::uuid
    and o.status = 'waiting_client_message'
    and o.phone_canonical = public.br_phone_canonical_key(
      (select p.phone from public.profiles p where p.id = v_client_id)
    )
    and o.expires_at > now();

  if v_count <> 1 then
    raise exception 'FALHA: outbox não ficou em espera';
  end if;

  if (v_reply ->> 'official_link') is distinct from 'https://wa.me/message/HAYNZGWGHWPUM1' then
    raise exception 'FALHA: link oficial divergente: %', v_reply ->> 'official_link';
  end if;

  raise notice 'OK: enqueue_whatsapp_bot_reply passou.';
end $$;

rollback;

-- ============================================================================
-- 4. PAINEL DO ROBÔ (precisa de sessão de owner/admin)
-- ============================================================================

-- select public.admin_get_whatsapp_bot_dashboard();
