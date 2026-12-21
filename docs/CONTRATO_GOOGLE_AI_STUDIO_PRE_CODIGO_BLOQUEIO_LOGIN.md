# Contrato Técnico para Google AI Studio — Código legível de pré-cadastro, bloqueio profissional, login moderado e inteligência de cadastro

Projeto: Mariane Quintiliano - Nail Designer
Repositório: M-Q-DESIGNER (Vite e React e TypeScript no frontend, funções serverless na Vercel, Supabase PostgreSQL 17)
Migração: `supabase/migrations/20261221140000_pre_codigo_legivel_bloqueio_login_restricoes.sql` (idempotente, seções 1 a 13)
Bateria SQL em transação com rollback: `supabase/tests/validacao_pre_codigo_bloqueio_restricoes.sql` (TESTE 1 a TESTE 6, resultado `VALIDACAO_OK` em produção)

## 1. Causa raiz corrigida (bloqueio exibindo texto de exclusão de conta e conversas)

O texto falso de exclusão NÃO estava na RPC de bloqueio. A causa raiz era o gatilho `profiles_mark_conversations_on_erase` (AFTER UPDATE OF is_active) chamando `mark_conversations_on_client_erase()`: qualquer passagem de `is_active` de verdadeiro para falso (bloqueio ou banimento) marcava `direct_messages.deleted_for_client_at`, desvinculava `direct_conversations` e inseria notificação falsa `client_account_deleted_messages`.

Correção aplicada em duas camadas:

1. Guarda no início de `mark_conversations_on_client_erase()`: se `account_status` começar com `blocked` ou for `banned`, a função retorna sem tocar em conversas e sem notificar. Exclusão legítima continua funcionando (conta excluída pelo próprio cliente via `archive_and_erase_client_account` não tem status bloqueado).
2. Retroativo: a notificação falsa já gravada do perfil real bloqueado foi convertida para `account_blocked` (categoria `accounts`). Resultado em produção: zero notificações erradas restantes e zero conversas desvinculadas.

Atenção: a tabela real de notificações é `notification_events`. Não existem tabelas `admin_notifications` nem `client_notifications` separadas. O check de `notification_events.category` só aceita: `general`, `new_booking`, `cancellations`, `reschedules`, `late_suspensions`, `renewal_requests`, `payments`, `reminders`, `messages`, `accounts`, `verifications`, `system`. Severidade aceita: `info`, `success`, `warning`, `danger`.

## 2. Frente 1 — Código legível de pré-cadastro

Banco de dados:

- Sequência `pre_registered_client_code_seq` com START 1001. Código no formato `PRE-XXXX` (ex.: `PRE-1001`).
- Coluna `pre_registered_clients.pre_client_code` com índice único, DEFAULT gerado pela sequência, NOT NULL e gatilhos idempotentes de preenchimento em INSERT e no backfill. Backfill retroativo aplicado: 31 pré-cadastros com `PRE-1001` até `PRE-1031`, todos distintos.
- Colunas novas em `pre_registered_clients`: `instagram_handle` e `notes`.
- `admin_list_pre_registered_clients_fast()` devolve `pre_client_code` em cada item.
- `get_or_prepare_preregistration_token(uuid)` devolve `pre_client_code` no payload.
- `admin_create_pre_registered_client(text, text, text)` (assinatura preservada) grava o código e cria a notificação padronizada abaixo.
- `complete_preregistration_conversion(text, uuid)` (assinatura preservada) captura o código antes de excluir o pré-cadastro, chama `auto_resolve_related_notifications('pre_registered_client', id, code, 'Migrado para conta oficial e pre-cadastro excluido automaticamente')`, grava o código no snapshot em `system_archives` (categoria `converted_pre_registered_client`) e devolve `pre_client_code` no retorno.

Notificação padrão de criação (título, mensagem, código e metadados):

- Título: `Novo pré-cadastro criado`
- Mensagem: `Pré-cadastro de <Nome> criado pelo canal <canal>. Pre-cadastro sera excluido automaticamente apos conversao para conta oficial.` (no banco, texto ASCII seguro; na rota serverless de reserva, o mesmo texto com acentos de exibição)
- `notification_code = PRE-XXXX` e `related_entity_type = pre_registered_client`
- Metadados: `situacao = Aguardando migracao para conta oficial` (com acentos na reserva serverless), `status_label`, `pre_client_code`, `notification_code`, `pre_client_id`, `client_name`, `channel`, `contact_channel`, `contact`
- Backfill aplicado nas notificações abertas antigas do tipo `pre_registration_created`.

Frontend e servidor:

- `PreRegisteredClientRecord` (em `src/utils/scheduling.ts`) ganhou `preClientCode` opcional. `mapPreRegisteredClient` e `normalizePreRegisteredClientDbRow` propagam `pre_client_code`.
- A lista do painel (`PreRegistrationChannelControls`) exibe o selo `PRE-XXXX` ao lado do nome e inclui o código na busca.
- Mensagem de sucesso do formulário: `Pré-cadastro PRE-XXXX de <Nome> (<canal>) salvo com sucesso.`

## 3. Frente 2 — Bloqueio temporário, indeterminado, desbloqueio e banimento profissionais

`admin_set_client_block_status(uuid, text, text, text, timestamptz, boolean)` — assinatura de 6 parâmetros preservada, recriada no banco e já consumida pelo frontend sem alteração de contrato.

Textos gerados (título e mensagem da notificação e do e-mail e push da fila `gmail_push_bot_queue`, fluxo `account_moderation`):

- Temporário: título `Cliente bloqueado temporariamente`. Mensagem informa a quantidade exata de dias e a data e hora no fuso `America/Porto_Velho` no formato DD/MM/AAAA às HH:MM, mais motivo e cláusula. Nunca menciona exclusão de conta ou de conversas.
- Indeterminado: título `Cliente bloqueado por tempo indeterminado`. Mensagem equivalente, sem data de liberação.
- Desbloqueio: título `Cliente desbloqueado`, mensagem no padrão `<nome> teve o acesso desbloqueado e reativado`. As notificações de bloqueio anteriores são auto-resolvidas.
- Banimento (`admin_ban_and_erase_client(uuid, text, text)`, assinatura preservada): título `Cliente banido definitivamente`, notificação administrativa distinta `account_banned`, com motivo e cláusula. O banimento apaga o perfil público, preserva histórico financeiro e arquivos, revoga o acesso e grava as travas da Frente 4.

Metadados padronizados em todos os tipos (pré-cadastro, conversão, cadastro, bloqueio, desbloqueio, banimento): chaves em português legíveis (`situacao`, `status_label`, `client_id`, `client_name`, `block_type`, `duration_label`, `reason`, `violated_clause`, `cancelled_future_count`, `action`), sempre com `situacao` e `status_label` preenchidos, sem inglês cru voltado ao usuário.

## 4. Frente 3 — Login moderado sem vazar dados pessoais

RPC nova: `check_client_login_moderation_status(p_identifier text)` returns jsonb, SECURITY DEFINER, EXECUTE para `anon`, `authenticated` e `service_role`.

Comportamento:

- Primeiro auto-desbloqueia bloqueios temporários vencidos (`blocked_until <= now()`): volta `account_status` para `active`, `is_active` para verdadeiro e limpa motivo, cláusula e bloqueio.
- Identificador aceito: UUID da conta, e-mail, telefone com ou sem código do país, ou CPF com 11 dígitos. Também respeita `auth.uid()` quando presente.
- Conta bloqueada temporária: `{allowed:false, moderation_status:'blocked_temporary', status:'blocked_temporary', reason, violated_clause, clause_code, blocked_until, remaining_days, respectful_message, message}`.
- Conta bloqueada indeterminada: mesmo formato com `moderation_status:'blocked_indefinite'` e `blocked_until:null`.
- Conta banida (pelo perfil ou por hashes em `identity_restrictions`): mesmo formato com `moderation_status:'banned'`.
- Caso contrário: `{allowed:true, moderation_status:'active', status:'ok'}`.
- Nunca devolve nome, telefone, CPF ou e-mail da cliente.

Integração HTTP (sem nenhuma rota nova):

- `POST /api/auth/check-identity` modo login, em `serverless/auth/check-identity.ts`: conta bloqueada ou banida retorna HTTP 403 com corpo `{allowed:false, code:'ACCOUNT_MODERATED', moderation_status, status, restriction_kind ('blocked' ou 'banned'), reason, violated_clause, clause_code, blocked_until, remaining_days, respectful_message, message, error}`.
- `POST /api/auth/send-access-code` (primeiro login com Bearer): antes de gerar o código, chama a mesma RPC com o UUID do perfil. Bloqueada ou banida retorna HTTP 403 com `code:'ACCOUNT_MODERATED'` e os mesmos campos, com `ok:false`. Bloqueio vencido é liberado no banco e o perfil é relido já reativado, seguindo o fluxo normal de envio. Redefinição de senha sem sessão continua neutra contra enumeração.
- `POST /api/auth/verify-access-code`: com sessão válida e perfil inativo por moderação, devolve o mesmo HTTP 403 `ACCOUNT_MODERATED` em vez do erro genérico de código.
- Frontend: `parseIdentityAccessPayload` e `checkIdentityAccess` em `src/services/moderationService.ts` tratam `ACCOUNT_MODERATED` e `IDENTITY_RESTRICTED` como restrição real (nunca fail-open). `AuthClientView` exibe o `IdentityRestrictionCard` já existente (reutilizado). `ClientFirstLoginGuard` e `ConfirmAccessCodePage` exibem `respectful_message` quando o envio do código volta 403 moderado.

## 5. Frente 4 — Inteligência de cadastro e de pré-cadastro

Funções utilitárias (imutáveis, com testes em produção):

- `normalize_identity_name(text)`: remove acentos (incluindo Ñ), baixa para minúsculas, colapsa espaços e apara as pontas. Ex.: ` MARIA José Ávila Ñandú ` vira `maria jose avila nandu`.
- `normalize_phone_digits(text)`: só dígitos; remove o código 55 quando o número tem 12 ou 13 dígitos, restando 10 ou 11 dígitos.
- `sha256_hex(text)`: SHA256 via `extensions.digest` (schema `extensions` confirmado em produção).

`identity_restrictions` enriquecida com `full_name_hash`, `original_full_name`, `original_phone_masked`, `source_client_id` e `metadata` (jsonb), além de índices por hash de telefone, e-mail e nome. O banimento grava SHA256 do nome normalizado, do telefone normalizado (e do telefone bruto em `metadata.phone_hash_raw_digits`), do e-mail e do CPF, e preserva o nome original e o telefone mascarado somente no registro de restrição e no arquivo histórico `banned_client_history`, antes de ofuscar o perfil.

RPC nova de cadastro: `validate_signup_identity_restrictions(p_full_name text, p_phone text, p_email text, p_cpf text default null)` returns jsonb, EXECUTE para `anon`, `authenticated` e `service_role`.

- Auto-desbloqueia temporário vencido antes de avaliar.
- Bloqueia quando nome normalizado, telefone normalizado, e-mail ou CPF batem com conta `blocked` vigente, ou quando qualquer hash bate com restrição `banned`. Devolve `{allowed:false, restriction_kind:'blocked'|'banned', moderation_status, status, matched_fields, blocked_until, remaining_days, reason, violated_clause, clause_code, respectful_message, message}` sem dados pessoais.
- Desbloqueio manual libera automaticamente (a checagem lê o status atual).
- Gatilho `profiles_guard_blocked_banned_insert` BEFORE INSERT em `profiles`: barra INSERT direto de cliente restrito. Ignora equipe, conta já banida ofuscada, chamadas `service_role` e fluxos internos antigos de migração.

Pré-cadastro WhatsApp pelo administrador:

- RPC admin `admin_check_preregistration_phone_restriction(p_phone text)` returns jsonb, EXECUTE somente para `authenticated` e `service_role` (PUBLIC e anon revogados):
  - Bloqueado: `{restricted:true, restriction_kind:'blocked', can_override:false, client_id, client_name, block_type, blocked_until, remaining_days, reason, message:'O numero de telefone informado esta vinculado a uma conta bloqueada.'}` (com acentos na reserva HTTP).
  - Banido: `{restricted:true, restriction_kind:'banned', can_override:true, client_id, client_name (nome original preservado), reason, violated_clause, situacao:'Conta banida definitivamente', message:'O numero de telefone informado esta vinculado a uma conta banida.', warning_prompt:'Deseja realmente criar o pre-cadastro?'}` (com acentos na reserva HTTP).
  - Livre: `{restricted:false, restriction_kind:'none', can_override:true}`.
- RPC `admin_create_pre_registered_client_safe(p_full_name text, p_channel text, p_phone text default null, p_instagram_handle text default null, p_notes text default null, p_allow_banned_phone_override boolean default false)` returns jsonb, EXECUTE somente para `authenticated` e `service_role`:
  - Telefone bloqueado: nunca cria, nem com confirmação. Retorna `{created:false, ok:false, code:'phone_blocked', restriction, message}`.
  - Telefone banido sem confirmação: `{created:false, ok:false, code:'phone_banned_requires_confirmation', restriction, message}`.
  - Telefone banido com confirmação verdadeira: cria e registra em `audit_logs` a ação `admin_preregistration_banned_phone_override` com situação, cliente, últimos 4 dígitos e canal.
  - Sucesso: `{created:true, ok:true, id, pre_client_code, restriction, pre_client}` e notificação padrão da Frente 1.

Integração (rotas e ações existentes, nenhuma rota nova):

- Signup público `POST /api/client/signup` em `serverless/client/[action].ts`: após a checagem legada, chama `validate_signup_identity_restrictions`. Restrito retorna HTTP 403 `{ok:false, code:'IDENTITY_RESTRICTED', restriction_kind, moderation_status, status, matched_fields, blocked_until, remaining_days, reason, violated_clause, clause_code, respectful_message, message, error, restriction}`. A rede de segurança do INSERT em `profiles` (erro 42501 da trava) também vira o mesmo 403.
- `POST /api/auth/check-identity` modo signup: chama `validate_signup_identity_restrictions` (o corpo aceita `fullName` e `full_name`). Restrito retorna HTTP 403 `IDENTITY_RESTRICTED`. Para chamada sem autenticação, existência de conta ativa continua neutra (anti-enumeração preservada); a checagem legada `check_identity_access` segue apenas para chamadas autenticadas.
- Painel admin `POST /api/admin/services` em `serverless/admin/services.ts`:
  - Ação existente `create-pre-registered-client` aceita `allowBannedPhoneOverride`. Antes de criar, chama `admin_check_preregistration_phone_restriction`. Bloqueado: HTTP 403 `{ok:false, code:'PHONE_BLOCKED', restriction, message, error}`. Banido sem confirmação: HTTP 403 `{ok:false, code:'PHONE_BANNED_REQUIRES_CONFIRMATION', restriction, warning_prompt, message, error}`. A criação usa `admin_create_pre_registered_client_safe`; códigos `phone_blocked` e `phone_banned_requires_confirmation` da RPC viram os mesmos HTTP 403, `duplicate_phone` vira 409 e inválidos viram 400. A reserva direta antiga foi corrigida para a notificação padrão com código legível.
  - Ação nova dentro do mesmo arquivo-função (sem arquivo novo): `check-preregistration-phone-restriction` com `{phone}`, devolve `{ok:true, restriction}`.
- Frontend do painel: `checkAdminPreregistrationPhoneRestriction` e o erro tipado `PreregistrationPhoneRestrictionError` em `src/services/appointmentsService.ts`. O formulário de `PreRegistrationChannelControls` faz a pré-checagem: bloqueado aparece como erro fatal; banido abre o aviso `prereg-banned-warning` com nome original e a pergunta `Deseja realmente criar o pré-cadastro?`, com botões Cancelar e Criar mesmo assim (`prereg-banned-confirm-btn`). A criação direta por RPC segura também devolve o código `PRE-XXXX`.
- Robô Gmail e Push: nenhum texto novo foi inventado no template. O fluxo `account_moderation` já existente recebe título, corpo respeitoso, situação e metadados gerados no banco (Frente 2), e a fila `gmail_push_bot_queue` é gravada pela RPC de moderação.

## 6. Vercel Hobby e segurança preservada

- Nenhum arquivo-funcao novo foi criado. Total direto em `api` continua em 9 arquivos-funcao (health, account, admin, attendance, auth, bot, client, pre-registration, push), abaixo do limite de 12. Tudo foi integrado nas rotas existentes: `api/auth/[...path].ts` com `api/_modules/auth/router.ts`, signup em `serverless/client/[action].ts`, painel em `serverless/admin/services.ts` e nos guards de primeiro login.
- `vercel.json` não foi alterado: cron único diário `/api/admin/backup` às 07:00 UTC, HSTS, CSP restritiva, X-Robots noindex e X-Frame-Options DENY intactos.
- Assinaturas públicas preservadas: `admin_set_client_block_status` (6 parâmetros), `admin_ban_and_erase_client` (3), `admin_create_pre_registered_client` (3), `admin_list_pre_registered_clients_fast` (0), `get_or_prepare_preregistration_token` (1), `complete_preregistration_conversion` (2), `check_identity_access` (4), `hash_identity_value` (2), `auto_resolve_related_notifications` (4) e `register_client_signup_notification` (4).
- Nenhuma tabela apagada e nenhum dado histórico ou financeiro excluído. Backup, caixa, fechamento, agendamentos, histórico, avaliações, pendências, fidelidade e moderação seguem com os mesmos contratos.
- Textos voltados ao usuário não usam o símbolo E comercial; use sempre a conjunção por extenso.

## 7. Testes executados

Testes SQL reais em transação com rollback (produção, sem resíduo):

- TESTE 1: criação segura devolve `PRE-XXXX`, notificação exata sem texto de cliente cru, conversão auto-resolve a notificação antiga e preserva o código no arquivo.
- TESTE 2: bloqueio temporário de 5 dias e indeterminado sem as palavras de exclusão em notificação e na fila do robô, e sem disparar o gatilho de conversas.
- TESTE 3: login bloqueado indeterminado e temporário sem campos pessoais, e auto-desbloqueio ao vencer.
- TESTE 4: cadastro barrado por nome, telefone, e-mail e CPF de conta bloqueada; pré-checagem bloqueada com `can_override:false`; criação bloqueada mesmo com confirmação; desbloqueio libera as duas travas e notifica.
- TESTE 5: banimento grava hashes e nome original; cadastro e login barrados; pré-checagem banida com nome original e pergunta de confirmação; criação sem confirmação negada e com confirmação permitida e auditada; INSERT direto barrado pelo gatilho.
- TESTE 6: assinaturas e privilégios (`anon` execute nas RPCs públicas de login e cadastro; admin somente para `authenticated` e `service_role`).

Resultado pós-bateria em produção: 31 pré-cadastros reais intactos, zero restrições sintéticas, zero perfis de teste, 1 perfil real bloqueado preservado e zero notificações erradas.

Testes automatizados do repositório:

- `src/utils/preCodigoBloqueioContrato.test.ts` (novo): parser sem fail-open, preservação do código legível, integração nas rotas existentes e limite de 12 arquivos-funcao.
- `server/lib/dbMappers.test.ts`: campo `pre_client_code` incluído na linha normalizada.
- `npm run lint` (tsc sem erros) e `npm run build` aprovados.
- Suíte completa: 329 testes aprovados, 3 falhas pré-existentes e não relacionadas em `src/services/whatsappService.test.ts` (2) e no teste de slots da barra lateral (1), em arquivos não alterados por esta missão.

## 8. Resumo de arquivos alterados na Etapa 3

- Banco e tipos: `src/types/database.ts` (RPCs e colunas novas tipadas), `server/lib/dbMappers.ts` (mapeador com código legível).
- Servidor: `serverless/auth/check-identity.ts`, `serverless/auth/send-access-code.ts`, `serverless/auth/verify-access-code.ts`, `serverless/client/[action].ts`, `serverless/admin/services.ts`.
- Cliente: `src/services/moderationService.ts`, `src/services/appointmentsService.ts`, `src/utils/scheduling.ts`, `src/components/auth/AuthClientView.tsx`, `src/components/auth/IdentityRestrictionCard.tsx`, `src/components/auth/ClientFirstLoginGuard.tsx`, `src/pages/ConfirmAccessCodePage.tsx`, `src/components/admin/PreRegistrationChannelControls.tsx`.
- Testes e contrato: `src/utils/preCodigoBloqueioContrato.test.ts`, `server/lib/dbMappers.test.ts`, este documento.
