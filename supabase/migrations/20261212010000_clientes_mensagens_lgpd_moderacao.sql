-- ============================================================================
-- M&Q DESIGNER — Clientes selecionáveis, Política de Privacidade, Central de
-- Mensagens (admin <-> cliente), Moderação LGPD e notificações ao vivo.
--
-- Contrato fixo (Backend e Frontend serão ligados nestes nomes):
--   • admin_list_selectable_clients(p_search)
--   • legal_documents / privacy_policy_clauses
--   • consent_records.doc_type / consent_records.legal_document_id
--   • direct_conversations / direct_messages
--   • list_available_admins_for_client()
--   • send_direct_message(p_content, p_target_client_id, p_target_admin_id)
--   • list_my_conversations(p_search)
--   • get_conversation_messages(p_conversation_id)
--   • delete_message_for_me(p_message_id)
--   • profiles.account_status / blocked_* , identity_restrictions
--   • hash_identity_value(p_kind, p_value)
--   • check_identity_access(p_mode, p_email, p_cpf, p_phone)
--   • admin_block_client / admin_unblock_client / admin_ban_and_erase_client
--   • business_settings.instagram_handle
--
-- 100% plano gratuito: sem cron, sem Edge Function, sem extensão paga.
-- Idempotente: IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS.
-- Depende de:
--   20261207000000_infra_base_governanca.sql  (audit_logs, business_settings)
--   20261207010000_etapa1_profiles_auth_rls.sql (profiles)
--   20261208000000_etapa4_motor_agendamentos.sql (notification_events)
--   20261208020000_etapa5_crm_financeiro.sql  (payments, client_notes)
--   20261209040000_push_subscriptions.sql
--   20261210010000_arquivos_notificacoes_lgpd.sql (notification_user_states,
--     system_archives, archive_and_erase_client_account)
-- ============================================================================

create extension if not exists pgcrypto with schema extensions;

-- ============================================================================
-- 1. CLIENTES SELECIONÁVEIS (ADMIN NUNCA É CLIENTE)
-- ============================================================================
create or replace function public.admin_list_selectable_clients(
  p_search text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_digits text := nullif(regexp_replace(coalesce(p_search, ''), '\D', '', 'g'), '');
  v_items jsonb := '[]'::jsonb;
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object(
      'ok', false,
      'code', 'forbidden',
      'message', 'Apenas owner ou admin podem listar clientes.',
      'items', '[]'::jsonb,
      'total', 0
    );
  end if;

  select coalesce(jsonb_agg(to_jsonb(x) order by x.full_name), '[]'::jsonb)
  into v_items
  from (
    select
      p.id,
      p.full_name,
      p.email,
      p.phone,
      p.cpf,
      p.role,
      p.account_status,
      p.created_at
    from public.profiles p
    where p.role = 'client'
      and coalesce(p.is_active, true) = true
      and coalesce(p.account_status, 'active') = 'active'
      and (
        v_search is null
        or p.full_name ilike '%' || v_search || '%'
        or coalesce(p.email, '') ilike '%' || v_search || '%'
        or coalesce(p.cpf, '') ilike '%' || v_search || '%'
        or coalesce(p.phone, '') ilike '%' || v_search || '%'
        or (
          v_digits is not null
          and length(v_digits) >= 3
          and (
            regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') like '%' || v_digits || '%'
            or regexp_replace(coalesce(p.cpf, ''), '\D', '', 'g') like '%' || v_digits || '%'
          )
        )
      )
  ) x;

  return jsonb_build_object(
    'ok', true,
    'items', v_items,
    'total', jsonb_array_length(v_items)
  );
end;
$function$;

revoke execute on function public.admin_list_selectable_clients(text)
  from public, anon;
grant execute on function public.admin_list_selectable_clients(text)
  to authenticated, service_role;

comment on function public.admin_list_selectable_clients(text) is
  'Lista somente contas de cliente ativas e não bloqueadas. Contas owner e admin nunca aparecem.';

-- Trava de banco: nenhum agendamento pode usar conta de administrador como
-- cliente, inclusive por escrita direta na tabela.
create or replace function public.enforce_appointment_client_role()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_role text;
begin
  if new.client_id is null then
    return new;
  end if;

  select p.role into v_role
  from public.profiles p
  where p.id = new.client_id;

  if v_role in ('owner', 'admin') then
    raise exception 'Não é permitido criar agendamento usando uma conta de administrador como cliente.'
      using errcode = 'P0001';
  end if;

  return new;
end;
$function$;

revoke execute on function public.enforce_appointment_client_role()
  from public, anon, authenticated;

drop trigger if exists appointments_client_must_be_client on public.appointments;
create trigger appointments_client_must_be_client
before insert or update of client_id on public.appointments
for each row execute function public.enforce_appointment_client_role();

-- ============================================================================
-- 2. POLÍTICA DE PRIVACIDADE, CLÁUSULAS E TERMO LGPD
-- ============================================================================
create table if not exists public.legal_documents (
  id uuid primary key default gen_random_uuid(),
  doc_type text not null check (doc_type in ('lgpd_terms', 'privacy_policy')),
  version text not null,
  title text not null,
  content text not null,
  is_current boolean not null default false,
  published_at timestamptz not null default now(),
  unique (doc_type, version)
);

create index if not exists legal_documents_current_idx
  on public.legal_documents (doc_type, is_current, published_at desc);

create table if not exists public.privacy_policy_clauses (
  id uuid primary key default gen_random_uuid(),
  clause_code text not null unique,
  clause_number integer not null unique,
  title text not null,
  summary text not null,
  full_text text not null,
  is_active boolean not null default true
);

comment on table public.privacy_policy_clauses is
  'Base oficial das cláusulas da Política de Privacidade. Também é a lista usada na moderação para escolher a cláusula violada.';

insert into public.privacy_policy_clauses
  (clause_code, clause_number, title, summary, full_text)
values
  (
    'CL-01',
    1,
    'Veracidade Cadastral e Conta Única',
    'Dados verdadeiros e uma única conta por pessoa.',
    'A cliente deve informar dados verdadeiros, completos e atualizados: nome completo, CPF, telefone e e-mail. É proibido criar mais de uma conta com os mesmos dados, usar dados de outra pessoa ou informar CPF, telefone ou e-mail inválidos. A plataforma pode conferir os dados e bloquear contas duplicadas ou com informação falsa. Cada pessoa tem direito a uma única conta ativa. A conta é pessoal e não pode ser cedida, vendida ou compartilhada. O descumprimento desta cláusula pode gerar bloqueio da conta, conforme a Cláusula 8.'
  ),
  (
    'CL-02',
    2,
    'Regras de Agendamento, Atrasos e Comparecimento',
    'Prazos de cancelamento, tolerância de atraso e uso responsável da agenda.',
    'O agendamento é um compromisso entre a cliente e o estúdio. O cancelamento deve ser feito com antecedência mínima de 24 horas, salvo condição diferente informada no momento da reserva. O atraso tem tolerância de 15 minutos; depois disso, o atendimento pode ser reduzido ou cancelado para não prejudicar as próximas clientes. A cliente deve comparecer na data e no horário combinados. Faltas reiteradas, bloqueios abusivos de horário ou reservas seguidas sem comparecimento podem gerar restrição de novos agendamentos. O estúdio pode remarcar por motivo de força maior, sempre avisando a cliente e oferecendo nova data. A vaga só é garantida após a confirmação do agendamento.'
  ),
  (
    'CL-03',
    3,
    'Conduta Respeitosa no Atendimento e na Central de Mensagens',
    'Respeito no atendimento presencial e em todos os canais.',
    'O atendimento deve ser sempre respeitoso, no estúdio, no WhatsApp, no Instagram ou na Central de Mensagens da plataforma. É proibido usar linguagem ofensiva, fazer ameaças, praticar assédio de qualquer tipo, discriminar, enviar spam, mensagens repetidas sem necessidade ou conteúdo impróprio. Também é proibido gravar ou divulgar imagens de outras clientes ou da profissional sem autorização. A administração pode encerrar a conversa e tomar medidas administrativas em caso de desrespeito. O conteúdo das mensagens é protegido e só é acessado por quem participa da conversa e pela administração do estúdio.'
  ),
  (
    'CL-04',
    4,
    'Uso Indevido da Plataforma, Fraudes e Tentativa de Burla',
    'Proibição de burlar bloqueios, criar contas falsas ou explorar falhas.',
    'É proibido tentar burlar bloqueios ou banimentos, criar contas falsas, usar dados de terceiros, compartilhar links individuais de outras clientes, alterar informações do sistema ou explorar falhas da plataforma. Também é proibido automatizar acessos, copiar conteúdo do sistema, tentar acessar dados de outras pessoas ou usar a plataforma para fins comerciais sem autorização. Qualquer tentativa de fraude é registrada e pode gerar bloqueio imediato e banimento definitivo, com preservação apenas de registros criptográficos, sem dados pessoais legíveis, conforme a Cláusula 8.'
  ),
  (
    'CL-05',
    5,
    'Pagamentos, Sinais e Compromissos Financeiros',
    'Quitação dos serviços, pagamentos em outra data e comprovantes.',
    'Os valores dos serviços são informados antes da confirmação do agendamento. Quando houver sinal, ele será informado com clareza e abatido do valor total. O pagamento pode ser feito no atendimento ou combinado para outra data, ficando registrado como pendência no sistema. A cliente se compromete a quitar o valor combinado na data ajustada. Comprovantes enviados devem ser verdadeiros; comprovante falso ou adulterado é fraude e pode gerar bloqueio da conta e cobrança do valor devido. Inadimplência reiterada pode gerar restrição de novos agendamentos até a regularização. Valores já pagos não são devolvidos em caso de falta sem aviso, salvo decisão da administração.'
  ),
  (
    'CL-06',
    6,
    'Proteção de Dados Pessoais e Conformidade LGPD',
    'Dados protegidos, acesso controlado e nenhuma venda a terceiros.',
    'A plataforma guarda apenas os dados necessários para o atendimento: nome, CPF, telefone, e-mail, data de nascimento, histórico de agendamentos, pagamentos e mensagens trocadas com o estúdio. Esses dados são usados para identificar a cliente, organizar a agenda, emitir recibos, enviar avisos e cumprir obrigações legais. O acesso é restrito à cliente e à administração do estúdio, com controle de acesso por perfil e registro de operações sensíveis. Os dados não são vendidos, alugados ou compartilhados com terceiros para publicidade. A base legal é a execução do contrato de serviço, o cumprimento de obrigação legal e o consentimento, conforme a Lei 13.709/2018 (LGPD). A cliente pode pedir informação, correção, portabilidade ou exclusão dos seus dados pelos canais oficiais. Dados sensíveis de saúde não são solicitados; informações de alergia ou cuidado especial são opcionais e usadas apenas no atendimento.'
  ),
  (
    'CL-07',
    7,
    'Exclusão Voluntária de Conta e Histórico de Mensagens',
    'A cliente pode excluir a conta a qualquer momento.',
    'A cliente pode excluir a própria conta a qualquer momento, dentro da plataforma, sem precisar justificar. Ao confirmar a exclusão, os dados pessoais da conta e o histórico de mensagens com a administração são excluídos, conforme a LGPD. A conta deixa de existir e o acesso é encerrado; as conversas aparecem no painel da administração apenas como "Cliente Excluído", sem nome, CPF, telefone ou e-mail. Registros financeiros e fiscais que a lei obriga a guardar podem ser mantidos de forma anonimizada. A exclusão voluntária não impede um novo cadastro no futuro. Depois da exclusão, não é possível enviar novas mensagens naquela conversa.'
  ),
  (
    'CL-08',
    8,
    'Medidas Administrativas: Bloqueio Temporário, Bloqueio Indeterminado e Banimento Definitivo',
    'Suspensão em dias, bloqueio sob análise e banimento com exclusão dos dados.',
    'O descumprimento desta Política pode gerar medidas administrativas, sempre com registro de auditoria e indicação da cláusula violada. O bloqueio temporário suspende a conta por um número de dias definido pela administração; ao fim do prazo, o acesso volta a ser liberado automaticamente. O bloqueio por tempo indeterminado suspende a conta enquanto o caso está em análise pela equipe, sem prazo definido para retorno. O banimento definitivo é aplicado em casos graves, como fraude, comprovante falso, ameaça ou tentativa de burlar bloqueios: os dados pessoais da cliente são excluídos e ficam guardados apenas hashes criptográficos irreversíveis (SHA-256) de CPF, telefone e e-mail, sem qualquer dado legível, para prevenção de fraude e proteção da plataforma, com base no Art. 7º da LGPD. A cliente pode pedir esclarecimento sobre a medida pelos canais oficiais do estúdio.'
  )
on conflict (clause_code) do nothing;

insert into public.legal_documents (doc_type, version, title, content, is_current)
values (
  'privacy_policy',
  '1.0',
  'Política de Privacidade — Mariane Quintiliano | Nail Designer',
  'POLÍTICA DE PRIVACIDADE — MARIANE QUINTILIANO | NAIL DESIGNER' || chr(10) || chr(10) ||
  'Esta Política explica como os dados pessoais das clientes são coletados, usados, guardados e protegidos na plataforma de agendamento do estúdio, em conformidade com a Lei 13.709/2018 (LGPD).' || chr(10) || chr(10) ||
  (select string_agg(
      'CLÁUSULA ' || c.clause_number || ' — ' || c.title || chr(10) || c.full_text,
      chr(10) || chr(10)
      order by c.clause_number
    )
   from public.privacy_policy_clauses c
   where c.is_active = true) ||
  chr(10) || chr(10) ||
  'Contato do estúdio para assuntos de privacidade: canais oficiais informados no site.',
  true
)
on conflict (doc_type, version) do update
  set title = excluded.title,
      content = excluded.content,
      is_current = true,
      published_at = now();

insert into public.legal_documents (doc_type, version, title, content, is_current)
values (
  'lgpd_terms',
  '1.0',
  'Termo de Consentimento LGPD — Mariane Quintiliano | Nail Designer',
  'TERMO DE CONSENTIMENTO PARA TRATAMENTO DE DADOS PESSOAIS' || chr(10) || chr(10) ||
  'Declaro que li a Política de Privacidade do estúdio Mariane Quintiliano | Nail Designer e concordo com o tratamento dos meus dados pessoais (nome, CPF, telefone, e-mail, data de nascimento, histórico de agendamentos, pagamentos e mensagens) para as finalidades de agendamento, atendimento, emissão de recibos, avisos e cumprimento de obrigações legais.' || chr(10) || chr(10) ||
  'Estou ciente de que:' || chr(10) ||
  '1. Posso pedir informação, correção, portabilidade ou exclusão dos meus dados a qualquer momento.' || chr(10) ||
  '2. Posso excluir minha conta na própria plataforma, o que remove meus dados pessoais e meu histórico de mensagens.' || chr(10) ||
  '3. Meus dados não são vendidos, alugados ou compartilhados com terceiros para publicidade.' || chr(10) ||
  '4. O descumprimento da Política de Privacidade pode gerar bloqueio temporário, bloqueio por tempo indeterminado ou banimento definitivo, conforme a Cláusula 8.' || chr(10) || chr(10) ||
  'Base legal: execução de contrato, cumprimento de obrigação legal e consentimento (Art. 7º da LGPD).',
  true
)
on conflict (doc_type, version) do update
  set title = excluded.title,
      content = excluded.content,
      is_current = true,
      published_at = now();

alter table public.legal_documents enable row level security;
alter table public.privacy_policy_clauses enable row level security;

drop policy if exists legal_documents_select_current_public on public.legal_documents;
create policy legal_documents_select_current_public
  on public.legal_documents
  for select
  to anon, authenticated
  using (is_current = true);

drop policy if exists legal_documents_manage_owner_admin on public.legal_documents;
create policy legal_documents_manage_owner_admin
  on public.legal_documents
  for all
  to authenticated
  using (public.is_admin_or_owner())
  with check (public.is_admin_or_owner());

drop policy if exists privacy_policy_clauses_select_active_public on public.privacy_policy_clauses;
create policy privacy_policy_clauses_select_active_public
  on public.privacy_policy_clauses
  for select
  to anon, authenticated
  using (is_active = true);

drop policy if exists privacy_policy_clauses_manage_owner_admin on public.privacy_policy_clauses;
create policy privacy_policy_clauses_manage_owner_admin
  on public.privacy_policy_clauses
  for all
  to authenticated
  using (public.is_admin_or_owner())
  with check (public.is_admin_or_owner());

revoke all on public.legal_documents, public.privacy_policy_clauses
  from public, anon, authenticated;
grant select on public.legal_documents, public.privacy_policy_clauses to anon, authenticated;
grant insert, update, delete on public.legal_documents, public.privacy_policy_clauses to authenticated;
grant all on public.legal_documents, public.privacy_policy_clauses to service_role;

-- Rastreio dos dois aceites (Termo LGPD e Política de Privacidade).
alter table public.consent_records
  add column if not exists doc_type text not null default 'lgpd_terms';

alter table public.consent_records
  add column if not exists legal_document_id uuid;

do $migration$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'consent_records_doc_type_check'
      and conrelid = 'public.consent_records'::regclass
  ) then
    alter table public.consent_records
      add constraint consent_records_doc_type_check
      check (doc_type in ('lgpd_terms', 'privacy_policy'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'consent_records_legal_document_id_fkey'
      and conrelid = 'public.consent_records'::regclass
  ) then
    alter table public.consent_records
      add constraint consent_records_legal_document_id_fkey
      foreign key (legal_document_id) references public.legal_documents (id)
      on delete set null;
  end if;
end
$migration$;

create index if not exists consent_records_user_doc_idx
  on public.consent_records (user_id, doc_type, consented_at desc);
-- ============================================================================
-- 3. CENTRAL DE MENSAGENS (SOMENTE VIA RPC SECURITY DEFINER)
-- ============================================================================
-- A categoria 'messages' entra na lista aceita de notification_events.
alter table public.notification_events
  drop constraint if exists notification_events_category_check;

alter table public.notification_events
  add constraint notification_events_category_check
  check (
    category in (
      'general',
      'new_booking',
      'cancellations',
      'reschedules',
      'late_suspensions',
      'renewal_requests',
      'payments',
      'reminders',
      'messages',
      'accounts'
    )
  );

create table if not exists public.direct_conversations (
  id uuid primary key default gen_random_uuid(),
  client_id uuid references public.profiles (id) on delete set null,
  admin_id uuid not null references public.profiles (id) on delete cascade,
  client_name_snapshot text not null,
  client_account_deleted boolean not null default false,
  client_deleted_at timestamptz,
  last_message_preview text,
  last_message_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

do $migration$
begin
  -- UNIQUE só quando há cliente: depois da auto-exclusão o client_id fica NULL
  -- e o histórico continua no painel do administrador.
  if not exists (
    select 1 from pg_constraint
    where conname = 'direct_conversations_client_admin_uidx'
      and conrelid = 'public.direct_conversations'::regclass
  ) then
    alter table public.direct_conversations
      add constraint direct_conversations_client_admin_uidx
      unique (client_id, admin_id);
  end if;
end
$migration$;

create index if not exists direct_conversations_admin_idx
  on public.direct_conversations (admin_id, last_message_at desc nulls last);

create index if not exists direct_conversations_client_idx
  on public.direct_conversations (client_id, last_message_at desc nulls last);

create table if not exists public.direct_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.direct_conversations (id) on delete cascade,
  sender_id uuid references public.profiles (id) on delete set null,
  sender_role text not null check (sender_role in ('admin', 'client')),
  content text not null check (length(trim(content)) > 0 and content ~ '[A-Za-zÀ-ÿ]'),
  is_read_by_recipient boolean not null default false,
  read_at timestamptz,
  deleted_for_client_at timestamptz,
  deleted_for_admin_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists direct_messages_conversation_idx
  on public.direct_messages (conversation_id, created_at asc);

create index if not exists direct_messages_sender_idx
  on public.direct_messages (sender_id);

comment on table public.direct_messages is
  'Somente texto escrito. Vazio ou sem letra é bloqueado pelo banco. Nenhum DELETE físico pela cliente ou pelo admin: cada lado oculta só para si.';

alter table public.direct_conversations enable row level security;
alter table public.direct_messages enable row level security;

drop policy if exists direct_conversations_select_participant on public.direct_conversations;
create policy direct_conversations_select_participant
  on public.direct_conversations
  for select
  to authenticated
  using (client_id = auth.uid() or public.is_admin_or_owner());

drop policy if exists direct_messages_select_participant on public.direct_messages;
create policy direct_messages_select_participant
  on public.direct_messages
  for select
  to authenticated
  using (
    public.is_admin_or_owner()
    or exists (
      select 1
      from public.direct_conversations c
      where c.id = direct_messages.conversation_id
        and c.client_id = auth.uid()
    )
  );

revoke all on public.direct_conversations, public.direct_messages
  from public, anon, authenticated;
grant select on public.direct_conversations, public.direct_messages to authenticated;
grant all on public.direct_conversations, public.direct_messages to service_role;

-- 3.1 Administradores disponíveis para a cliente escolher
create or replace function public.list_available_admins_for_client()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_role text;
  v_items jsonb := '[]'::jsonb;
begin
  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'forbidden',
      'message', 'Entre na sua conta para ver os administradores.', 'items', '[]'::jsonb);
  end if;

  select p.role into v_role from public.profiles p where p.id = v_actor;
  if v_role is distinct from 'client' then
    return jsonb_build_object('ok', false, 'code', 'forbidden',
      'message', 'Esta lista é exclusiva do portal da cliente.', 'items', '[]'::jsonb);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id,
      'full_name', p.full_name,
      'role', p.role
    ) order by case when p.role = 'owner' then 0 else 1 end, p.full_name), '[]'::jsonb)
  into v_items
  from public.profiles p
  where p.role in ('owner', 'admin')
    and coalesce(p.is_active, true) = true;

  return jsonb_build_object('ok', true, 'items', v_items, 'total', jsonb_array_length(v_items));
end;
$function$;

revoke execute on function public.list_available_admins_for_client()
  from public, anon;
grant execute on function public.list_available_admins_for_client()
  to authenticated, service_role;

-- 3.2 Enviar mensagem (admin -> cliente e cliente -> admin)
create or replace function public.send_direct_message(
  p_content text,
  p_target_client_id uuid default null,
  p_target_admin_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_role text;
  v_content text := btrim(coalesce(p_content, ''));
  v_client_id uuid;
  v_admin_id uuid;
  v_client_found uuid;
  v_client_name text;
  v_client_role text;
  v_client_active boolean;
  v_client_status text;
  v_conversation_id uuid;
  v_message_id uuid;
  v_notification_id uuid;
  v_recipient uuid;
  v_recipient_role text;
  v_sender_role text;
  v_client_label text;
  v_preview text;
  v_action_url text;
begin
  if v_actor is null then
    raise exception 'Entre na sua conta para enviar mensagens.' using errcode = 'P0001';
  end if;

  if v_content = '' or v_content !~ '[A-Za-zÀ-ÿ]' then
    raise exception 'Digite pelo menos uma letra para enviar a mensagem.' using errcode = 'P0001';
  end if;

  if char_length(v_content) > 4000 then
    raise exception 'A mensagem deve ter no máximo 4000 caracteres.' using errcode = 'P0001';
  end if;

  select p.role into v_role from public.profiles p where p.id = v_actor;
  if v_role is null then
    raise exception 'Perfil não encontrado.' using errcode = 'P0001';
  end if;

  if v_role in ('owner', 'admin') then
    v_sender_role := 'admin';

    if p_target_client_id is null then
      raise exception 'Escolha a cliente que vai receber a mensagem.' using errcode = 'P0001';
    end if;

    select p.id, p.full_name, p.role, coalesce(p.is_active, true),
           coalesce(p.account_status, 'active')
    into v_client_found, v_client_name, v_client_role, v_client_active, v_client_status
    from public.profiles p
    where p.id = p_target_client_id;

    if v_client_found is null or v_client_role <> 'client' then
      raise exception 'Cliente não encontrada.' using errcode = 'P0001';
    end if;

    if v_client_active = false or v_client_status <> 'active' then
      raise exception 'Este cliente excluiu a conta. Não é mais possível enviar mensagens.' using errcode = 'P0001';
    end if;

    if exists (
      select 1 from public.direct_conversations c
      where c.client_id = p_target_client_id
        and c.admin_id = v_actor
        and c.client_account_deleted = true
    ) then
      raise exception 'Este cliente excluiu a conta. Não é mais possível enviar mensagens.' using errcode = 'P0001';
    end if;

    v_client_id := p_target_client_id;
    v_admin_id := v_actor;
    v_client_label := coalesce(nullif(btrim(v_client_name), ''), 'Cliente');
  else
    v_sender_role := 'client';

    select coalesce(p.account_status, 'active') into v_role
    from public.profiles p where p.id = v_actor;

    if v_role <> 'active' then
      raise exception 'Sua conta não está ativa. Fale com o estúdio pelos canais oficiais.' using errcode = 'P0001';
    end if;

    if p_target_admin_id is not null then
      select p.id into v_admin_id
      from public.profiles p
      where p.id = p_target_admin_id
        and p.role in ('owner', 'admin')
        and coalesce(p.is_active, true) = true;
    else
      select p.id into v_admin_id
      from public.profiles p
      where p.role = 'owner'
        and coalesce(p.is_active, true) = true
      order by p.created_at
      limit 1;

      if v_admin_id is null then
        select p.id into v_admin_id
        from public.profiles p
        where p.role = 'admin'
          and coalesce(p.is_active, true) = true
        order by p.created_at
        limit 1;
      end if;
    end if;

    if v_admin_id is null then
      raise exception 'Nenhum administrador disponível no momento.' using errcode = 'P0001';
    end if;

    v_client_id := v_actor;
    select p.full_name into v_client_label from public.profiles p where p.id = v_actor;
    v_client_label := coalesce(nullif(btrim(v_client_label), ''), 'Cliente');
  end if;

  insert into public.direct_conversations (client_id, admin_id, client_name_snapshot)
  values (v_client_id, v_admin_id, v_client_label)
  on conflict (client_id, admin_id) do update
    set client_name_snapshot = excluded.client_name_snapshot,
        updated_at = now()
  returning id into v_conversation_id;

  insert into public.direct_messages (conversation_id, sender_id, sender_role, content)
  values (v_conversation_id, v_actor, v_sender_role, v_content)
  returning id into v_message_id;

  v_preview := left(v_content, 140);

  update public.direct_conversations
     set last_message_preview = v_preview,
         last_message_at = now(),
         updated_at = now()
   where id = v_conversation_id;

  if v_sender_role = 'admin' then
    v_recipient := v_client_id;
    v_recipient_role := 'client';
    v_action_url := '/mensagens?conversa=' || v_conversation_id;
  else
    v_recipient := v_admin_id;
    v_recipient_role := 'admin';
    v_action_url := '/mensagens?conversa=' || v_conversation_id;
  end if;

  insert into public.notification_events (
    recipient_role, recipient_user_id, event_type, category, severity,
    title, message, summary_short, related_entity_type, related_entity_id,
    action_url, metadata
  ) values (
    v_recipient_role,
    v_recipient,
    'direct_message_received',
    'messages',
    'info',
    case when v_sender_role = 'admin' then 'Nova mensagem do estúdio' else 'Nova mensagem de cliente' end,
    case when v_sender_role = 'admin'
      then 'Você recebeu uma mensagem do estúdio: ' || v_preview
      else v_client_label || ' enviou: ' || v_preview end,
    case when v_sender_role = 'admin' then 'Mensagem do estúdio' else v_client_label || ' • mensagem' end,
    'conversation',
    v_conversation_id,
    v_action_url,
    jsonb_build_object(
      'conversation_id', v_conversation_id,
      'message_id', v_message_id,
      'sender_role', v_sender_role,
      'client_name', v_client_label
    )
  )
  returning id into v_notification_id;

  return jsonb_build_object(
    'ok', true,
    'conversation_id', v_conversation_id,
    'message_id', v_message_id,
    'notification_id', v_notification_id,
    'sender_role', v_sender_role,
    'content', v_content,
    'created_at', now(),
    'recipient_user_id', v_recipient,
    'recipient_role', v_recipient_role,
    'client_name', v_client_label,
    'push', jsonb_build_object(
      'title', case when v_sender_role = 'admin' then 'Nova mensagem do estúdio' else 'Nova mensagem de cliente' end,
      'body', v_preview,
      'url', v_action_url,
      'category', 'messages',
      'recipient_user_id', v_recipient
    )
  );
end;
$function$;

revoke execute on function public.send_direct_message(text, uuid, uuid)
  from public, anon;
grant execute on function public.send_direct_message(text, uuid, uuid)
  to authenticated, service_role;

comment on function public.send_direct_message(text, uuid, uuid) is
  'Grava a mensagem de texto, atualiza a conversa e cria a notificação. Resolve o erro da aba Contatos da ficha da cliente.';

-- 3.3 Lista de conversas
create or replace function public.list_my_conversations(
  p_search text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_role text;
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_items jsonb := '[]'::jsonb;
  v_pre jsonb := '[]'::jsonb;
  v_unread integer := 0;
begin
  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'forbidden',
      'message', 'Entre na sua conta para ver as mensagens.',
      'items', '[]'::jsonb, 'total', 0, 'unread_count', 0);
  end if;

  select p.role into v_role from public.profiles p where p.id = v_actor;

  if v_role in ('owner', 'admin') then
    select coalesce(jsonb_agg(to_jsonb(x) order by x.last_message_at desc nulls last), '[]'::jsonb)
    into v_items
    from (
      select
        c.id,
        c.client_id,
        c.admin_id,
        c.client_name_snapshot as client_name,
        c.client_account_deleted,
        c.client_deleted_at,
        c.last_message_preview,
        c.last_message_at,
        c.created_at,
        c.updated_at,
        (
          select count(*)
          from public.direct_messages m
          where m.conversation_id = c.id
            and m.sender_role = 'client'
            and m.is_read_by_recipient = false
            and m.deleted_for_admin_at is null
        ) as unread_count
      from public.direct_conversations c
      where c.admin_id = v_actor
        or public.is_admin_or_owner()
    ) x
    where v_search is null
      or x.client_name ilike '%' || v_search || '%'
      or coalesce(x.last_message_preview, '') ilike '%' || v_search || '%';

    select coalesce(count(*), 0)
    into v_unread
    from public.direct_messages m
    join public.direct_conversations c on c.id = m.conversation_id
    where m.sender_role = 'client'
      and m.is_read_by_recipient = false
      and m.deleted_for_admin_at is null
      and (c.admin_id = v_actor or public.is_admin_or_owner());

    -- Pré-cadastros ativos para envio rápido de link individual.
    select coalesce(jsonb_agg(to_jsonb(y) order by y.created_at desc), '[]'::jsonb)
    into v_pre
    from (
      select
        pc.id,
        pc.first_name,
        pc.phone,
        pc.contact_channel,
        pc.status,
        pc.created_at,
        (
          select jsonb_build_object(
            'appointment_id', a.id,
            'appointment_date', a.appointment_date,
            'start_time', a.start_time,
            'service_name', coalesce(a.service_snapshot_name, a.service_name),
            'status', a.status
          )
          from public.appointments a
          where a.pre_registered_client_id = pc.id
            and a.deleted_at is null
            and a.appointment_date >= (now() at time zone 'America/Porto_Velho')::date
            and a.status not in (
              'cancelled_in_time', 'cancelled_by_admin', 'cancelled_after_suspension',
              'no_show', 'missed_deadline', 'rescheduled'
            )
          order by a.appointment_date, a.start_time
          limit 1
        ) as last_appointment
      from public.pre_registered_clients pc
      where pc.claimed_user_id is null
        and coalesce(pc.status, 'pending') = 'pending'
        and (
          v_search is null
          or pc.first_name ilike '%' || v_search || '%'
          or coalesce(pc.phone, '') ilike '%' || v_search || '%'
        )
    ) y;

    return jsonb_build_object(
      'ok', true,
      'role', v_role,
      'scope', 'staff',
      'items', v_items,
      'total', jsonb_array_length(v_items),
      'unread_count', v_unread,
      'pre_registered_clients', v_pre
    );
  end if;

  if v_role is distinct from 'client' then
    return jsonb_build_object('ok', false, 'code', 'forbidden',
      'message', 'Perfil sem acesso à central de mensagens.',
      'items', '[]'::jsonb, 'total', 0, 'unread_count', 0, 'pre_registered_clients', '[]'::jsonb);
  end if;

  select coalesce(jsonb_agg(to_jsonb(x) order by x.last_message_at desc nulls last), '[]'::jsonb)
  into v_items
  from (
    select
      c.id,
      c.admin_id,
      coalesce(ad.full_name, 'Estúdio') as admin_name,
      c.last_message_preview,
      c.last_message_at,
      c.created_at,
      (
        select count(*)
        from public.direct_messages m
        where m.conversation_id = c.id
          and m.sender_role = 'admin'
          and m.is_read_by_recipient = false
          and m.deleted_for_client_at is null
      ) as unread_count
    from public.direct_conversations c
    left join public.profiles ad on ad.id = c.admin_id
    where c.client_id = v_actor
      and c.client_account_deleted = false
  ) x
  where v_search is null
    or coalesce(x.admin_name, '') ilike '%' || v_search || '%'
    or coalesce(x.last_message_preview, '') ilike '%' || v_search || '%';

  select coalesce(count(*), 0)
  into v_unread
  from public.direct_messages m
  join public.direct_conversations c on c.id = m.conversation_id
  where c.client_id = v_actor
    and c.client_account_deleted = false
    and m.sender_role = 'admin'
    and m.is_read_by_recipient = false
    and m.deleted_for_client_at is null;

  return jsonb_build_object(
    'ok', true,
    'role', v_role,
    'scope', 'client',
    'items', v_items,
    'total', jsonb_array_length(v_items),
    'unread_count', v_unread,
    'pre_registered_clients', '[]'::jsonb
  );
end;
$function$;

revoke execute on function public.list_my_conversations(text)
  from public, anon;
grant execute on function public.list_my_conversations(text)
  to authenticated, service_role;

-- 3.4 Mensagens da conversa
create or replace function public.get_conversation_messages(
  p_conversation_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_role text;
  v_conv public.direct_conversations%rowtype;
  v_is_admin boolean;
  v_items jsonb := '[]'::jsonb;
begin
  if v_actor is null or p_conversation_id is null then
    return jsonb_build_object('ok', false, 'code', 'forbidden',
      'message', 'Conversa não encontrada.', 'items', '[]'::jsonb);
  end if;

  select p.role into v_role from public.profiles p where p.id = v_actor;
  v_is_admin := v_role in ('owner', 'admin');

  select * into v_conv
  from public.direct_conversations c
  where c.id = p_conversation_id;

  if v_conv.id is null then
    return jsonb_build_object('ok', false, 'code', 'not_found',
      'message', 'Conversa não encontrada.', 'items', '[]'::jsonb);
  end if;

  if not (v_is_admin or v_conv.client_id = v_actor) then
    return jsonb_build_object('ok', false, 'code', 'forbidden',
      'message', 'Você não tem acesso a esta conversa.', 'items', '[]'::jsonb);
  end if;

  if v_is_admin then
    update public.direct_messages m
       set is_read_by_recipient = true,
           read_at = coalesce(m.read_at, now())
     where m.conversation_id = p_conversation_id
       and m.sender_role = 'client'
       and m.is_read_by_recipient = false;

    select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at), '[]'::jsonb)
    into v_items
    from (
      select m.id, m.sender_id, m.sender_role, m.content,
             m.is_read_by_recipient, m.read_at, m.created_at
      from public.direct_messages m
      where m.conversation_id = p_conversation_id
        and m.deleted_for_admin_at is null
    ) x;
  else
    update public.direct_messages m
       set is_read_by_recipient = true,
           read_at = coalesce(m.read_at, now())
     where m.conversation_id = p_conversation_id
       and m.sender_role = 'admin'
       and m.is_read_by_recipient = false;

    select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at), '[]'::jsonb)
    into v_items
    from (
      select m.id, m.sender_id, m.sender_role, m.content,
             m.is_read_by_recipient, m.read_at, m.created_at
      from public.direct_messages m
      where m.conversation_id = p_conversation_id
        and m.deleted_for_client_at is null
    ) x;
  end if;

  return jsonb_build_object(
    'ok', true,
    'conversation_id', v_conv.id,
    'admin_id', v_conv.admin_id,
    'client_id', v_conv.client_id,
    'client_name', v_conv.client_name_snapshot,
    'client_account_deleted', v_conv.client_account_deleted,
    'scope', case when v_is_admin then 'staff' else 'client' end,
    'items', v_items,
    'total', jsonb_array_length(v_items)
  );
end;
$function$;

revoke execute on function public.get_conversation_messages(uuid)
  from public, anon;
grant execute on function public.get_conversation_messages(uuid)
  to authenticated, service_role;

-- 3.5 Excluir mensagem somente para mim
create or replace function public.delete_message_for_me(
  p_message_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_role text;
  v_msg public.direct_messages%rowtype;
  v_conv public.direct_conversations%rowtype;
begin
  if v_actor is null or p_message_id is null then
    return jsonb_build_object('ok', false, 'code', 'forbidden',
      'message', 'Mensagem não encontrada.', 'deleted', false, 'message_id', p_message_id);
  end if;

  select p.role into v_role from public.profiles p where p.id = v_actor;

  select * into v_msg from public.direct_messages m where m.id = p_message_id;
  if v_msg.id is null then
    return jsonb_build_object('ok', false, 'code', 'not_found',
      'message', 'Mensagem não encontrada.', 'deleted', false, 'message_id', p_message_id);
  end if;

  select * into v_conv from public.direct_conversations c where c.id = v_msg.conversation_id;
  if v_conv.id is null then
    return jsonb_build_object('ok', false, 'code', 'not_found',
      'message', 'Mensagem não encontrada.', 'deleted', false, 'message_id', p_message_id);
  end if;

  if v_role in ('owner', 'admin') then
    if v_msg.sender_id = v_actor or v_msg.sender_role = 'admin' then
      update public.direct_messages
         set deleted_for_admin_at = coalesce(deleted_for_admin_at, now())
       where id = p_message_id;
      return jsonb_build_object('ok', true, 'deleted', true,
        'scope', 'admin', 'message_id', p_message_id);
    end if;
  elsif v_role = 'client' and v_conv.client_id = v_actor then
    if v_msg.sender_id = v_actor or v_msg.sender_role = 'client' then
      update public.direct_messages
         set deleted_for_client_at = coalesce(deleted_for_client_at, now())
       where id = p_message_id;
      return jsonb_build_object('ok', true, 'deleted', true,
        'scope', 'client', 'message_id', p_message_id);
    end if;
  end if;

  return jsonb_build_object('ok', false, 'code', 'forbidden',
    'message', 'Você só pode apagar as suas próprias mensagens.',
    'deleted', false, 'message_id', p_message_id);
end;
$function$;

revoke execute on function public.delete_message_for_me(uuid)
  from public, anon;
grant execute on function public.delete_message_for_me(uuid)
  to authenticated, service_role;

comment on function public.delete_message_for_me(uuid) is
  'Oculta a mensagem só para quem pediu. O outro lado continua vendo. Nunca apaga a linha.';
-- ============================================================================
-- 4. MODERAÇÃO E RASTREIO INTELIGENTE (LGPD)
-- ============================================================================
alter table public.profiles
  add column if not exists account_status text not null default 'active';

alter table public.profiles
  add column if not exists blocked_until timestamptz;

alter table public.profiles
  add column if not exists blocked_clause_code text;

alter table public.profiles
  add column if not exists blocked_reason_note text;

alter table public.profiles
  add column if not exists blocked_at timestamptz;

alter table public.profiles
  add column if not exists blocked_by uuid;

do $migration$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'profiles_account_status_check'
      and conrelid = 'public.profiles'::regclass
  ) then
    alter table public.profiles
      add constraint profiles_account_status_check
      check (account_status in ('active', 'blocked_temporary', 'blocked_indefinite'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'profiles_blocked_clause_code_fkey'
      and conrelid = 'public.profiles'::regclass
  ) then
    alter table public.profiles
      add constraint profiles_blocked_clause_code_fkey
      foreign key (blocked_clause_code) references public.privacy_policy_clauses (clause_code)
      on update cascade on delete set null;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'profiles_blocked_by_fkey'
      and conrelid = 'public.profiles'::regclass
  ) then
    alter table public.profiles
      add constraint profiles_blocked_by_fkey
      foreign key (blocked_by) references public.profiles (id)
      on delete set null;
  end if;
end
$migration$;

create index if not exists profiles_account_status_idx
  on public.profiles (account_status, blocked_until);

alter table public.business_settings
  add column if not exists instagram_handle text;

update public.business_settings
   set instagram_handle = '@marianequintiliano'
 where instagram_handle is null;

-- Somente hashes SHA-256 irreversíveis. Nenhum CPF, telefone ou e-mail legível.
create table if not exists public.identity_restrictions (
  id uuid primary key default gen_random_uuid(),
  restriction_type text not null check (restriction_type in ('banned')),
  cpf_hash text,
  phone_hash text,
  email_hash text,
  violated_clause_code text not null references public.privacy_policy_clauses (clause_code),
  violated_clause_title text not null,
  violated_clause_summary text not null,
  admin_note text,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists identity_restrictions_cpf_idx
  on public.identity_restrictions (cpf_hash);

create index if not exists identity_restrictions_phone_idx
  on public.identity_restrictions (phone_hash);

create index if not exists identity_restrictions_email_idx
  on public.identity_restrictions (email_hash);

comment on table public.identity_restrictions is
  'Lista de banidos só com hashes SHA-256 de CPF, telefone e e-mail. Sem dado pessoal legível (LGPD, Art. 7º).';

alter table public.identity_restrictions enable row level security;

revoke all on public.identity_restrictions from public, anon, authenticated;
grant all on public.identity_restrictions to service_role;

drop policy if exists identity_restrictions_service_only on public.identity_restrictions;
create policy identity_restrictions_service_only
  on public.identity_restrictions
  for all
  to service_role
  using (true)
  with check (true);

create or replace function public.hash_identity_value(
  p_kind text,
  p_value text
)
returns text
language sql
immutable
set search_path = public, extensions
as $function$
  select case lower(btrim(coalesce(p_kind, '')))
    when 'email' then
      case when nullif(btrim(coalesce(p_value, '')), '') is null then null
        else encode(digest(lower(btrim(p_value)), 'sha256'), 'hex') end
    when 'cpf' then
      case when nullif(regexp_replace(coalesce(p_value, ''), '\D', '', 'g'), '') is null then null
        else encode(digest(regexp_replace(coalesce(p_value, ''), '\D', '', 'g'), 'sha256'), 'hex') end
    when 'phone' then
      case when nullif(regexp_replace(coalesce(p_value, ''), '\D', '', 'g'), '') is null then null
        else encode(digest(regexp_replace(coalesce(p_value, ''), '\D', '', 'g'), 'sha256'), 'hex') end
    else null
  end;
$function$;

revoke execute on function public.hash_identity_value(text, text)
  from public, anon, authenticated;
grant execute on function public.hash_identity_value(text, text)
  to service_role;

comment on function public.hash_identity_value(text, text) is
  'Gera SHA-256 do e-mail (minúsculo) ou dos dígitos de CPF/telefone. Irreversível.';

-- 4.1 Consulta de identidade (login e cadastro)
create or replace function public.check_identity_access(
  p_mode text,
  p_email text default null,
  p_cpf text default null,
  p_phone text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $function$
declare
  v_mode text := lower(btrim(coalesce(p_mode, 'login')));
  v_email text := nullif(btrim(coalesce(p_email, '')), '');
  v_cpf_digits text := nullif(regexp_replace(coalesce(p_cpf, ''), '\D', '', 'g'), '');
  v_phone_digits text := nullif(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), '');
  v_phone_tail text;
  v_email_hash text;
  v_cpf_hash text;
  v_phone_hash text;
  v_studio_whatsapp text;
  v_studio_instagram text;
  v_banned_code text;
  v_banned_title text;
  v_banned_summary text;
  v_found_id uuid;
  v_found_status text;
  v_found_until timestamptz;
  v_found_clause text;
  v_found_title text;
  v_found_summary text;
  v_match_email boolean := false;
  v_match_cpf boolean := false;
  v_match_phone boolean := false;
  v_matches text[] := array[]::text[];
begin
  if v_mode not in ('login', 'signup') then
    v_mode := 'login';
  end if;

  -- Desbloqueio automático do bloqueio temporário vencido.
  update public.profiles p
     set account_status = 'active',
         blocked_until = null,
         blocked_clause_code = null,
         blocked_reason_note = null,
         blocked_at = null,
         blocked_by = null
   where p.account_status = 'blocked_temporary'
     and p.blocked_until is not null
     and p.blocked_until <= now();

  select bs.phone_whatsapp, bs.instagram_handle
  into v_studio_whatsapp, v_studio_instagram
  from public.business_settings bs
  order by bs.updated_at desc
  limit 1;

  v_email_hash := public.hash_identity_value('email', v_email);
  v_cpf_hash := public.hash_identity_value('cpf', v_cpf_digits);
  v_phone_hash := public.hash_identity_value('phone', v_phone_digits);

  -- Verificação 1: banido / excluído pelo administrador.
  select r.violated_clause_code, r.violated_clause_title, r.violated_clause_summary
  into v_banned_code, v_banned_title, v_banned_summary
  from public.identity_restrictions r
  where r.restriction_type = 'banned'
    and (
      (v_email_hash is not null and r.email_hash = v_email_hash)
      or (v_cpf_hash is not null and r.cpf_hash = v_cpf_hash)
      or (v_phone_hash is not null and r.phone_hash = v_phone_hash)
    )
  limit 1;

  if v_banned_code is not null then
    return jsonb_build_object(
      'allowed', false,
      'status', 'banned',
      'clause_code', v_banned_code,
      'clause_title', v_banned_title,
      'clause_summary', v_banned_summary,
      'studio_whatsapp', v_studio_whatsapp,
      'studio_instagram', v_studio_instagram
    );
  end if;

  -- Verificação 2: bloqueio em dias ou por tempo indeterminado.
  v_phone_tail := case
    when v_phone_digits is null then null
    else right(v_phone_digits, 11)
  end;

  select p.id, p.account_status, p.blocked_until, p.blocked_clause_code,
         c.title, c.summary,
         (v_email is not null and lower(btrim(p.email)) = lower(v_email)),
         (v_cpf_digits is not null
           and regexp_replace(coalesce(p.cpf, ''), '\D', '', 'g') = v_cpf_digits),
         (v_phone_tail is not null
           and right(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), 11) = v_phone_tail)
  into v_found_id, v_found_status, v_found_until, v_found_clause,
       v_found_title, v_found_summary,
       v_match_email, v_match_cpf, v_match_phone
  from public.profiles p
  left join public.privacy_policy_clauses c on c.clause_code = p.blocked_clause_code
  where p.role = 'client'
    and (
      (v_email is not null and lower(btrim(p.email)) = lower(v_email))
      or (v_cpf_digits is not null
        and regexp_replace(coalesce(p.cpf, ''), '\D', '', 'g') = v_cpf_digits)
      or (v_phone_tail is not null
        and length(v_phone_tail) >= 10
        and right(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), 11) = v_phone_tail)
    )
  order by p.created_at
  limit 1;

  if v_found_id is not null then
    if v_found_status = 'blocked_temporary'
       and v_found_until is not null
       and v_found_until > now() then
      return jsonb_build_object(
        'allowed', false,
        'status', 'blocked_temporary',
        'blocked_until', v_found_until,
        'clause_code', v_found_clause,
        'clause_title', v_found_title,
        'clause_summary', v_found_summary,
        'studio_whatsapp', v_studio_whatsapp,
        'studio_instagram', v_studio_instagram
      );
    end if;

    if v_found_status = 'blocked_indefinite' then
      return jsonb_build_object(
        'allowed', false,
        'status', 'blocked_indefinite',
        'clause_code', v_found_clause,
        'clause_title', v_found_title,
        'clause_summary', v_found_summary,
        'studio_whatsapp', v_studio_whatsapp,
        'studio_instagram', v_studio_instagram
      );
    end if;

    -- Verificação 3: já existe login ativo (somente no cadastro).
    if v_mode = 'signup' and v_found_status = 'active' then
      if v_match_email then v_matches := array_append(v_matches, 'email'); end if;
      if v_match_cpf then v_matches := array_append(v_matches, 'cpf'); end if;
      if v_match_phone then v_matches := array_append(v_matches, 'phone'); end if;

      return jsonb_build_object(
        'allowed', false,
        'status', 'already_exists',
        'matched_fields', to_jsonb(v_matches)
      );
    end if;
  end if;

  return jsonb_build_object('allowed', true, 'status', 'ok');
end;
$function$;

revoke execute on function public.check_identity_access(text, text, text, text)
  from public;
grant execute on function public.check_identity_access(text, text, text, text)
  to anon, authenticated, service_role;

comment on function public.check_identity_access(text, text, text, text) is
  'Consulta pública de identidade: banido, bloqueio em dias, bloqueio indeterminado ou cadastro já existente. Nunca devolve dados pessoais de terceiros.';

-- 4.2 Bloquear cliente
create or replace function public.admin_block_client(
  p_client_id uuid,
  p_block_type text,
  p_violated_clause_code text,
  p_days integer default null,
  p_admin_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_type text := lower(btrim(coalesce(p_block_type, '')));
  v_profile public.profiles%rowtype;
  v_clause public.privacy_policy_clauses%rowtype;
  v_until timestamptz;
  v_note text := nullif(btrim(coalesce(p_admin_note, '')), '');
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden',
      'message', 'Apenas owner ou admin podem bloquear contas.');
  end if;

  if p_client_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters',
      'message', 'Informe a cliente.');
  end if;

  if v_type not in ('temporary', 'indefinite') then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters',
      'message', 'Tipo de bloqueio inválido. Use temporary ou indefinite.');
  end if;

  select * into v_profile from public.profiles p where p.id = p_client_id for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found',
      'message', 'Cliente não encontrada.');
  end if;

  if v_profile.role in ('owner', 'admin') then
    return jsonb_build_object('ok', false, 'code', 'not_allowed',
      'message', 'Não é possível bloquear uma conta de administrador.');
  end if;

  select * into v_clause
  from public.privacy_policy_clauses c
  where c.clause_code = p_violated_clause_code;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'invalid_clause',
      'message', 'Escolha a cláusula violada da Política de Privacidade.');
  end if;

  if v_type = 'temporary' then
    if coalesce(p_days, 0) < 1 then
      return jsonb_build_object('ok', false, 'code', 'invalid_parameters',
        'message', 'Informe o número de dias do bloqueio (mínimo 1).');
    end if;
    v_until := now() + make_interval(days => p_days);
  else
    v_until := null;
  end if;

  update public.profiles p
     set account_status = case when v_type = 'temporary'
           then 'blocked_temporary' else 'blocked_indefinite' end,
         blocked_until = v_until,
         blocked_clause_code = v_clause.clause_code,
         blocked_reason_note = v_note,
         blocked_at = now(),
         blocked_by = v_actor
   where p.id = p_client_id;

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'admin_block_client',
    'profiles',
    jsonb_build_object(
      'client_id', p_client_id,
      'block_type', v_type,
      'days', p_days,
      'blocked_until', v_until,
      'clause_code', v_clause.clause_code,
      'note', v_note
    )
  );

  insert into public.notification_events (
    recipient_role, recipient_user_id, event_type, category, severity,
    title, message, summary_short, related_entity_type, related_entity_id,
    action_url, metadata
  ) values (
    'client',
    p_client_id,
    'client_account_blocked',
    'accounts',
    'warning',
    case when v_type = 'temporary' then 'Sua conta foi bloqueada temporariamente'
      else 'Sua conta está bloqueada' end,
    case when v_type = 'temporary'
      then format('Sua conta ficou bloqueada por %s dia(s), até %s. Cláusula %s.',
        p_days,
        to_char(v_until at time zone 'America/Porto_Velho', 'DD/MM/YYYY HH24:MI'),
        v_clause.clause_code)
      else format('Sua conta está bloqueada por tempo indeterminado, em análise. Cláusula %s.',
        v_clause.clause_code) end,
    case when v_type = 'temporary' then 'Bloqueio temporário' else 'Bloqueio indeterminado' end,
    'profile',
    p_client_id,
    '/conta',
    jsonb_build_object(
      'block_type', v_type,
      'blocked_until', v_until,
      'clause_code', v_clause.clause_code,
      'clause_title', v_clause.title
    )
  );

  return jsonb_build_object(
    'ok', true,
    'client_id', p_client_id,
    'account_status', case when v_type = 'temporary'
      then 'blocked_temporary' else 'blocked_indefinite' end,
    'blocked_until', v_until,
    'clause_code', v_clause.clause_code,
    'clause_title', v_clause.title
  );
end;
$function$;

revoke execute on function public.admin_block_client(uuid, text, text, integer, text)
  from public, anon;
grant execute on function public.admin_block_client(uuid, text, text, integer, text)
  to authenticated, service_role;

-- 4.3 Desbloquear cliente
create or replace function public.admin_unblock_client(
  p_client_id uuid,
  p_admin_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_profile public.profiles%rowtype;
  v_note text := nullif(btrim(coalesce(p_admin_note, '')), '');
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden',
      'message', 'Apenas owner ou admin podem desbloquear contas.');
  end if;

  select * into v_profile from public.profiles p where p.id = p_client_id for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found',
      'message', 'Cliente não encontrada.');
  end if;

  if v_profile.role in ('owner', 'admin') then
    return jsonb_build_object('ok', false, 'code', 'not_allowed',
      'message', 'Esta conta é de administrador e não é bloqueável.');
  end if;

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
    v_actor,
    'admin_unblock_client',
    'profiles',
    jsonb_build_object(
      'client_id', p_client_id,
      'previous_status', v_profile.account_status,
      'note', v_note
    )
  );

  insert into public.notification_events (
    recipient_role, recipient_user_id, event_type, category, severity,
    title, message, summary_short, related_entity_type, related_entity_id,
    action_url, metadata
  ) values (
    'client',
    p_client_id,
    'client_account_unblocked',
    'accounts',
    'success',
    'Sua conta foi liberada',
    'O bloqueio da sua conta terminou. Você já pode agendar e enviar mensagens novamente.',
    'Conta liberada',
    'profile',
    p_client_id,
    '/agendamento',
    jsonb_build_object('client_id', p_client_id)
  );

  return jsonb_build_object('ok', true, 'client_id', p_client_id,
    'account_status', 'active', 'previous_status', v_profile.account_status);
end;
$function$;

revoke execute on function public.admin_unblock_client(uuid, text)
  from public, anon;
grant execute on function public.admin_unblock_client(uuid, text)
  to authenticated, service_role;

-- 4.4 Banimento com exclusão total dos dados
create or replace function public.admin_ban_and_erase_client(
  p_client_id uuid,
  p_violated_clause_code text,
  p_admin_note text default null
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
  v_note text := nullif(btrim(coalesce(p_admin_note, '')), '');
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden',
      'message', 'Apenas owner ou admin podem banir contas.');
  end if;

  select * into v_profile from public.profiles p where p.id = p_client_id for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found',
      'message', 'Cliente não encontrada.');
  end if;

  if v_profile.role in ('owner', 'admin') then
    return jsonb_build_object('ok', false, 'code', 'not_allowed',
      'message', 'Não é possível banir uma conta de administrador.');
  end if;

  select * into v_clause
  from public.privacy_policy_clauses c
  where c.clause_code = p_violated_clause_code;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'invalid_clause',
      'message', 'Escolha a cláusula violada da Política de Privacidade.');
  end if;

  -- 1) Guarda só os hashes irreversíveis.
  insert into public.identity_restrictions (
    restriction_type, cpf_hash, phone_hash, email_hash,
    violated_clause_code, violated_clause_title, violated_clause_summary,
    admin_note, created_by
  ) values (
    'banned',
    public.hash_identity_value('cpf', v_profile.cpf),
    public.hash_identity_value('phone', v_profile.phone),
    public.hash_identity_value('email', v_profile.email),
    v_clause.clause_code,
    v_clause.title,
    v_clause.summary,
    v_note,
    v_actor
  );

  -- 2) Exclusão total: nada do cliente pode restar.
  delete from public.direct_messages m
   where m.conversation_id in (
     select c.id from public.direct_conversations c where c.client_id = p_client_id
   );

  delete from public.direct_conversations c where c.client_id = p_client_id;

  delete from public.push_subscriptions where user_id = p_client_id;
  delete from public.notification_user_states where user_id = p_client_id;
  delete from public.notification_events where recipient_user_id = p_client_id;
  delete from public.client_notes where client_id = p_client_id;
  delete from public.consent_records where user_id = p_client_id;
  delete from public.appointment_renewal_requests where client_id = p_client_id;
  delete from public.admin_pendencies where client_id = p_client_id;

  -- Recibos são imutáveis por trigger; libera só durante a exclusão do banido.
  execute 'alter table public.payment_receipts disable trigger payment_receipts_immutable';
  begin
    delete from public.payment_receipts where client_id = p_client_id;
  exception when others then
    execute 'alter table public.payment_receipts enable trigger payment_receipts_immutable';
    raise;
  end;
  execute 'alter table public.payment_receipts enable trigger payment_receipts_immutable';

  delete from public.payments where client_id = p_client_id;
  delete from public.appointments where client_id = p_client_id;
  delete from public.system_archives where owner_user_id = p_client_id;
  delete from public.profiles where id = p_client_id;

  -- 3) Auditoria neutra, sem dados pessoais.
  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'admin_ban_and_erase_client',
    'profiles',
    jsonb_build_object(
      'restriction_type', 'banned',
      'clause_code', v_clause.clause_code,
      'hashes_recorded', true,
      'note', v_note
    )
  );

  insert into public.notification_events (
    recipient_role, recipient_user_id, event_type, category, severity,
    title, message, summary_short, related_entity_type, action_url, metadata
  ) values (
    'admin',
    null,
    'client_account_banned',
    'accounts',
    'danger',
    'Cliente banido e dados excluídos',
    format('Um cliente foi banido por violar a cláusula %s. Todos os dados foram excluídos; restam apenas hashes de proteção.',
      v_clause.clause_code),
    'Banimento • ' || v_clause.clause_code,
    'identity_restriction',
    '/admin/moderacao',
    jsonb_build_object('clause_code', v_clause.clause_code)
  );

  return jsonb_build_object(
    'banned_and_erased', true,
    'clause_code', v_clause.clause_code,
    'clause_title', v_clause.title
  );
end;
$function$;

revoke execute on function public.admin_ban_and_erase_client(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.admin_ban_and_erase_client(uuid, text, text)
  to service_role;

comment on function public.admin_ban_and_erase_client(uuid, text, text) is
  'Grava só hashes SHA-256, apaga tudo do cliente e devolve ok para o backend remover auth.users com Service Role.';

-- 4.5 Auto-exclusão pelo cliente: conversas viram "Cliente Excluído"
--     (sem identity_restrictions — ela pode voltar quando quiser).
create or replace function public.mark_conversations_on_client_erase()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_label text;
  v_ids uuid[] := array[]::uuid[];
begin
  if new.is_active = false and coalesce(old.is_active, true) = true then
    v_label := 'Cliente Excluído #' || upper(substr(replace(new.id::text, '-', ''), 1, 6));

    select coalesce(array_agg(c.id), array[]::uuid[])
    into v_ids
    from public.direct_conversations c
    where c.client_id = new.id;

    if array_length(v_ids, 1) is not null then
      update public.direct_messages m
         set deleted_for_client_at = coalesce(m.deleted_for_client_at, now())
       where m.conversation_id = any (v_ids);

      update public.direct_conversations c
         set client_account_deleted = true,
             client_deleted_at = now(),
             client_id = null,
             client_name_snapshot = v_label,
             updated_at = now()
       where c.id = any (v_ids);
    end if;

    insert into public.notification_events (
      recipient_role, recipient_user_id, event_type, category, severity,
      title, message, summary_short, related_entity_type, action_url, metadata
    ) values (
      'admin',
      null,
      'client_account_deleted_messages',
      'messages',
      'warning',
      'Cliente excluiu a conta e as conversas',
      format('As conversas com %s foram encerradas. Não é mais possível enviar mensagens.', v_label),
      v_label || ' • conversas encerradas',
      'client',
      '/mensagens',
      jsonb_build_object('client_label', v_label)
    );
  end if;

  return new;
end;
$function$;

revoke execute on function public.mark_conversations_on_client_erase()
  from public, anon, authenticated;

drop trigger if exists profiles_mark_conversations_on_erase on public.profiles;
create trigger profiles_mark_conversations_on_erase
after update of is_active on public.profiles
for each row execute function public.mark_conversations_on_client_erase();

-- ============================================================================
-- 5. NOTIFICAÇÕES AO VIVO (SUPABASE REALTIME)
-- ============================================================================
alter table public.notification_events replica identity full;
alter table public.notification_user_states replica identity full;
alter table public.direct_messages replica identity full;
alter table public.direct_conversations replica identity full;

do $migration$
declare
  v_table text;
  v_tables text[] := array[
    'notification_events',
    'notification_user_states',
    'direct_messages',
    'direct_conversations'
  ];
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach v_table in array v_tables loop
      if not exists (
        select 1 from pg_publication_tables
        where pubname = 'supabase_realtime'
          and schemaname = 'public'
          and tablename = v_table
      ) then
        execute format('alter publication supabase_realtime add table public.%I', v_table);
      end if;
    end loop;
  end if;
end
$migration$;
