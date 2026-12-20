# Contrato técnico: Mariane Quintiliano - Nail Designer

Data da auditoria: 19/12/2026. Ambiente auditado: Supabase de produção e projeto Vercel `m-q-designer`.

## Resumo executivo

- Supabase ativo e saudável para Auth, PostgreSQL, REST e Realtime.
- Causa raiz do falso erro de CPF: `public.update_my_account_identity(text,text,text)` usava regex com escape duplicado. Em CPF pontuado o padrão não removia pontuação, deixava 14 caracteres e falhava no teste de comprimento.
- Nenhuma função `public.is_valid_cpf`, trigger de CPF ou CHECK de CPF existia antes da correção. `profiles` tinha apenas UNIQUE sobre o valor textual do CPF.
- Correção aplicada com o validador oficial, normalização numérica, CPF inalterado liberado para outras edições, opção vazia para admin/owner, CPF BAN- preservado e duplicidade comparada por dígitos.
- Tabela oficial de notificações in-app existente: `public.notification_events`. Não foi criada uma tabela paralela.
- Conversão por link agora é atômica: snapshots, migrações, exclusão do pré-cadastro e dos tokens, notificação, fila de e-mail e Push PWA.
- 1 arquivo direto em `api/*.ts`; 8 handlers aninhados. Total de 9 arquivos de rota, dentro do limite Hobby.
- Vercel Hobby: deployment de produção `READY` no commit base. As alterações de código desta branch estão no repositório e precisam de deployment da branch para ficarem ativas no frontend e nas funções HTTP de produção.

## Diagnóstico observado antes da mudança

### CPF e perfil

- O padrão ativo em `update_my_account_identity` era `regexp_replace(..., '\\D', ...)` com barras escapadas em excesso no corpo PL/pgSQL. O PostgreSQL não interpretava isso como “não dígito”.
- Teste SQL direto reproduziu a causa: `529.982.247-25` permanecia com 14 caracteres usando aquele padrão, enquanto `[^0-9]` produzia 11 dígitos.
- Formato dos dados no início da auditoria: 7 CPFs formatados, 1 CPF em outro formato. Nenhum valor individual foi incluído neste relatório.
- Triggers de perfil existentes não validavam CPF. As funções relevantes eram `handle_new_user`, `protect_profile_privileges`, `set_updated_at` e regras de reverificação de telefone. O gatilho de Auth criava o perfil, mas não havia notificação automática de cadastro.
- A coluna CPF possuía UNIQUE sobre o texto bruto. A RPC agora faz comparação adicional canônica somente numérica e ignora valores ofuscados `BAN-`.

### Pré-cadastro, notificações e fila

Nomes reais confirmados no banco:

- `pre_registration_tokens.pre_registered_client_id`, `token_hash`, `encrypted_token`, `expires_at`, `used_at`, `used_by_user_id`.
- `appointments.pre_registered_client_id`, `client_id`, `client_name_snapshot`, `client_contact_snapshot`.
- `payments`, `payment_receipts` e `admin_pendencies` usam `pre_client_id`.
- `appointment_renewal_requests` também usa `pre_client_id`.
- Central de notificações: `notification_events`, com `event_type`, `title`, `message`, `metadata`, `is_read`, destinatário e timestamps.
- Robô: `gmail_push_bot_queue`, com `bot_flow`, `target_scope`, email, push, `payload`, `status` e `dedupe_key`.
- A função legada `claim_pre_registered_account(text, uuid)` existia. Foi preservada como wrapper compatível.
- O CHECK de `system_archives.archive_category` inicialmente não permitia `converted_pre_registered_client`. Foi acrescentado esse único valor sem retirar categorias anteriores.
- A política RLS de `pre_registered_clients` já permitia SELECT para `is_admin_or_owner()` e a role authenticated tinha privilégio SELECT.

### Contagem inicial observada

- Perfis: 8
- Pré-cadastros: 29
- Tokens: 66
- Agendamentos: 42
- Pagamentos: 13
- No instante da auditoria havia 2 tokens ativos, não expirados e ainda vinculados.

## Contratos das RPCs

### `public.is_valid_cpf(p_cpf text) returns boolean`

- Remove tudo que não seja dígito ASCII, exige 11 dígitos e calcula os dois verificadores com pesos oficiais.
- Rejeita sequências repetidas.
- Recebe CPF com pontuação ou somente dígitos.
- EXECUTE: `anon`, `authenticated`, `service_role`.

Importante: `000.000.000-00` não é válido. Embora tenha 11 zeros, a regra oficial rejeita sequências repetidas.

### `public.admin_list_pre_registered_clients_fast() returns jsonb`

Acesso: admin/owner ou service role. Executa uma agregação SQL com CTEs, sem N+1. Retorna:

```json
{
  "items": [
    {
      "...": "todas as colunas reais de pre_registered_clients",
      "active_appointments_count": 0,
      "total_appointments_count": 0,
      "latest_token": "encrypted_token ou null",
      "latest_token_expires_at": "timestamp ou null",
      "latest_token_used_at": "timestamp ou null"
    }
  ],
  "total": 0,
  "server_time": "timestamp"
}
```

Medição real em produção: 29 itens, 29 no total, aproximadamente 17,57 ms no banco. RLS de leitura direta também continua habilitada para authenticated com política staff.

### `public.register_client_signup_notification(p_client_id uuid, p_origin text default 'normal', p_pre_client_name text default null, p_migrated_appointments_count integer default 0) returns jsonb`

Acesso: o próprio cliente, admin/owner ou service role. Ignora perfis que não sejam `client`.

- Origem `normal`: evento `client_signup_normal`, título `Novo cadastro de cliente` e mensagem indicando cadastro normal.
- Origem `preregistration_link`: evento `client_signup_preregistration`, título `Cadastro concluido via link unico` e mensagem afirmando que o pré-cadastro foi removido automaticamente. Acrescenta a contagem de agendamentos quando maior que zero.
- Chave única do evento: `client_signup:<client_id>`. Um evento normal prévio é promovido para link único; uma chamada normal não sobrescreve evento de link.
- Enfileira uma linha Gmail e Push PWA por administrador ativo, usando a chave `client_signup:<client_id>:<admin_id>` na fila existente.
- Retorno de sucesso inclui `notified`, `client_id`, `origin`, `event_type`, `notification_id` e `queue_rows_touched`. Perfil sem role client retorna `notified:false, skipped:true`.

O trigger `profiles_notify_client_signup` chama a RPC após INSERT em `profiles`. Erros de notificação são isolados e não impedem o cadastro. O trigger ignora contas cujo `auth.users.raw_app_meta_data.signup_origin` seja `preregistration_link`. O endpoint normal também chama a RPC idempotentemente como reforço.

### `public.complete_preregistration_conversion(p_token text, p_client_id uuid default null) returns jsonb`

Acesso: cliente da sessão, admin/owner ou service role. `p_token` recebe o SHA-256 do token, que é o valor guardado em `pre_registration_tokens.token_hash`.

A função trava token e pré-cadastro, migra todos os agendamentos, pagamentos, recibos, pendências e solicitações de renovação, preserva snapshots financeiros e snapshots não nulos de nome e contato, grava `system_archives` e `audit_logs`, apaga todos os tokens e o registro de pré-cadastro, então emite uma única notificação de link e enfileira o aviso Gmail e Push.

Retorno de sucesso:

```json
{
  "converted": true,
  "pre_client_deleted": true,
  "client_id": "uuid",
  "pre_client_id": "uuid",
  "pre_client_name": "nome",
  "migrated_appointments_count": 0,
  "notification_created": true
}
```

O retorno inclui também os aliases `success`, `ok`, `code`, `profile_id`, `migrated_appointments`, `migrated_payments`, `migrated_receipts`, `migrated_pendencies`, `migrated_renewal_requests` e `notification` para compatibilidade. Repetição para o mesmo cliente/token retorna `already_converted:true` sem duplicar evento.

A antiga assinatura `claim_pre_registered_account(p_token_hash text, p_new_user_id uuid)` delega à nova RPC.

### RPCs da Central de Notificações

- `public.admin_list_notifications_fast(p_limit integer default 40) returns jsonb`: `{ "items": [...], "unread_count": 0 }`.
- `public.admin_mark_notifications_read(p_notification_id uuid default null) returns jsonb`: marca uma notificação específica ou todas, e retorna `updated`, `notification_id` e `marked_all`.

Ambas exigem admin/owner ou service role. As permissões foram conferidas: uma assinatura de cada RPC, EXECUTE para authenticated e service_role, sem EXECUTE para anon nas RPCs administrativas.

## Alterações de schema e índices

Colunas aditivas em `notification_events`:

- `origin text`
- `deduplication_key text`, com índice UNIQUE parcial não nulo
- `read_at timestamptz`

Índices criados porque não existiam na forma necessária:

- `pre_registered_clients(created_at DESC)`
- `pre_registration_tokens(pre_registered_client_id, expires_at DESC)`
- `profiles(role, account_status, created_at DESC)`
- `appointments(client_id, status)`
- `appointments(pre_registered_client_id, status)`
- `gmail_push_bot_queue(status, created_at ASC)`
- `notification_events(deduplication_key)` UNIQUE parcial

Já existiam e foram mantidos: `appointments(appointment_date, status)`, `payments(appointment_id)`, `admin_pendencies(status, created_at DESC)` e índice de notificações não lidas. `ANALYZE` executado nas tabelas principais após os índices.

Migrações registradas no Supabase:

- `20261219235843_fix_cpf_signup_conversion_notifications_performance`
- `20261220000000_allow_converted_pre_registered_client_archive_category`

A primeira termina com `NOTIFY pgrst, 'reload schema'`; a migração subsequente também recarrega o schema. Os nomes e versões locais foram alinhados ao histórico remoto. **A reconciliação textual/semântica integral do SQL ainda está pendente:** o `create_migration` inicial recebeu uma versão reescrita e abreviada da migração principal, em vez de um envio comprovadamente idêntico ao arquivo original. Catálogo e corpos das RPCs mais críticas foram inspecionados no banco e os contratos foram testados, mas não se declara equivalência byte a byte de cada statement. Não reaplicar essas migrações nem promover este SQL local a outro ambiente até fazer a revisão statement a statement contra o schema remoto. A migração da categoria foi enviada em separado e consta no histórico como versão `20261220000000`.

## Testes reais executados

1. Validador SQL: 16/16 CPFs aprovados conforme esperado. Positivos cobriram CPF pontuado, sem pontuação e DVs finais 0 a 9. Negativos cobriram sequência repetida, DV incorreto, comprimento insuficiente e `000.000.000-00`.
2. Dentro de `BEGIN ... ROLLBACK`: edição com CPF pontuado de cliente e CPF sem pontuação de admin, ambas aceitas. Nenhuma alteração de perfil ou log de teste permaneceu.
3. Dentro de `BEGIN ... ROLLBACK`: listagem rápida retornou todos os 29 pré-cadastros em JSON e `server_time`. Testada como admin e service role.
4. Dentro de `BEGIN ... ROLLBACK`: cadastro normal criou exatamente um evento in-app e uma linha de fila por administrador ativo.
5. Dentro de `BEGIN ... ROLLBACK`: conversão encontrou token ativo real, migrou registros, verificou exclusão do pré-cadastro e dos tokens, snapshot no arquivo, auditoria, evento único e fila Gmail/Push. Repetição retornou idempotente. Tudo foi revertido após as asserções; registros reais não foram alterados.
6. Dentro de `BEGIN ... ROLLBACK`: listagem e marcação de notificações admin executadas.
7. Catálogo confirmou uma única assinatura para cada RPC e permissões esperadas.

## Repositório e Vercel

- Arquivos de rota direta `/api/*.ts`: apenas `api/health.ts` (1 de 12 permitidos).
- Handlers aninhados: 8; não foram criadas rotas novas.
- Endpoint normal existente: `/api/client/signup`. Conversão existente: `/api/pre-registration/complete`.
- `.env.example` e `vercel.json` foram preservados. `vercel.json` contém HSTS, CSP, `X-Robots-Tag`, `Service-Worker-Allowed` e `Cache-Control: no-cache` para `/sw.js` e arquivos de bootstrap.
- Projeto Vercel `m-q-designer`, Hobby. Deployment de produção observado `READY` no commit `50535bd49f46440ef7fdafbdf9e49d7ee8636071`.
- Variáveis de conexão Supabase, segredo de sessão admin, configuração VAPID e configuração Gmail estão definidas nos ambientes observados. Os valores secretos foram mantidos redigidos e não decifrados.
- Supabase Auth, DB, REST e Realtime estavam `ACTIVE_HEALTHY`.
- `npm run lint`: passou. `npm run build`: passou, com aviso de bundle acima de 500 kB.
- A instalação npm estrita detectou conflito peer entre Vite 8.4.4 e esbuild 0.25.12; a instalação de teste usou `--legacy-peer-deps`, sem alterar lockfile.
- Testes TS existentes: 270 passaram, 4 falharam em testes não relacionados a esta alteração: duas expectativas do WhatsApp sobre configuração live, uma expectativa de ordem do menu e um verificador estático de extensão de import já existente. Os arquivos correspondentes não foram alterados nesta branch.

## Orientação para integração com Google AI Studio

- Não enviar `SUPABASE_SERVICE_ROLE_KEY`, `ADMIN_SESSION_SECRET`, segredos Gmail, chaves privadas VAPID ou hashes de token ao frontend ou ao Google AI Studio.
- O frontend usa `VITE_SUPABASE_URL` e `VITE_SUPABASE_ANON_KEY` com RLS. Chamadas administrativas devem usar sessão autenticada ou endpoints existentes do backend.
- O endpoint `/api/pre-registration/complete` calcula SHA-256 no servidor; consumidores não devem chamar a RPC com token em texto puro.
- Usar as assinaturas JSON descritas acima. Para listagem pré-cadastrada, preferir `admin_list_pre_registered_clients_fast()`; para conversão, chamar o endpoint existente ou `complete_preregistration_conversion(text, uuid)` pelo backend seguro.
- A produção permanece no deployment de `main` até que esta branch seja publicada e promovida pelo fluxo de release aprovado.
