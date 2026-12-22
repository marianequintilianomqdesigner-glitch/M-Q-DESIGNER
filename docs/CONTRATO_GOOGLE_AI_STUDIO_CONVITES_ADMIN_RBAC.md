# Contrato Técnico — Convites de Administradores com RBAC

Documento de handoff para reconstrução ou manutenção do sistema de convites
administrativos com controle granular de acesso (RBAC) do estúdio
Mariane Quintiliano — Nail Designer. Complementa o contrato anterior em
`docs/CONTRATO_GOOGLE_AI_STUDIO_PRE_CODIGO_BLOQUEIO_LOGIN.md`, que permanece
válido sem alterações.

## 1. Causa raiz do fluxo antigo (substituído)

O sistema anterior de convites (rotas `create-invite`, `invites`,
`revoke-invite`, `verify-invite`, `accept-invite` e tabela
`admin_invitations`) falhava por quatro motivos combinados:

1. O aceite criava a conta com `email_confirm: false` e dependia de um
   e-mail de confirmação enviado pelo SMTP padrão do Supabase Auth. Sem
   esse envio, a convidada ficava presa fora do portal mesmo com a senha
   correta.
2. O aceite exigia CPF e telefone digitados idênticos aos cadastrados
   pela proprietária, replicando travas de cadastro de cliente.
3. O acesso era exclusivo da proprietária, sem permissões granulares:
   toda administradora nascia com acesso irrestrito implícito.
4. Não havia código legível, reenvio, edição de permissões de convites
   pendentes nem liga/desliga de membros da equipe.

A tabela `public.admin_invites` **não existia** no banco. Pela regra da
missão, a tabela antiga `public.admin_invitations` foi **reutilizada**
com colunas novas — nenhuma tabela paralela foi criada e nenhum dado
histórico foi apagado (o convite legado revogado recebeu o código
`ADM-1001` no backfill).

## 2. Banco de dados (Supabase)

Migração versionada:
`supabase/migrations/20261221150000_convites_admin_rbac.sql` (idempotente).
Validação transacional:
`supabase/tests/validacao_convites_admin_rbac.sql` (TESTE 1–4, termina em
ROLLBACK — executada com sucesso no projeto real).

### 2.1 `public.profiles` — colunas novas

| Coluna | Tipo | Regra |
|---|---|---|
| `admin_access_level` | `text` | `owner`, `full` ou `custom` (check); nulo apenas para clientes |
| `admin_permissions` | `jsonb` | Mapa das 11 chaves booleanas; padrão `'{}'` |

Backfill aplicado: proprietária → nível `owner` com as 11 permissões
verdadeiras; administradoras pré-existentes sem nível → `full`.

### 2.2 `public.admin_invitations` — colunas novas

| Coluna | Tipo | Uso |
|---|---|---|
| `invite_code` | `text` único | Código legível `ADM-XXXX` (sequência `public.admin_invite_code_seq`, início em 1001) |
| `access_level` | `text` | `full` ou `custom` |
| `permissions` | `jsonb` | Mapa das 11 chaves no momento da criação |
| `accepted_by` | `uuid` → profiles | Quem aceitou |
| `revoked_at` | `timestamptz` | Momento da revogação |
| `last_sent_at` | `timestamptz` | Último envio (criação ou reenvio) |

Colunas pré-existentes mantidas: `id`, `full_name`, `cpf` (placeholder
interno `ADM-ADM-XXXX` nos convites novos — CPF real nunca é pedido),
`email`, `phone` (placeholder `000000XXXX` quando não informado),
`token_hash` (**somente o SHA-256 do token; o token bruto nunca é
gravado**), `invited_by`, `expires_at` (padrão 48h), `status`
(`pending`, `accepted`, `expired`, `revoked`), `created_at`,
`accepted_at`. Índices novos: código único, `(lower(email), status)`,
`token_hash`, `(status, created_at desc)`. RLS e policies anteriores
intactas; todas as operações passam pelas RPCs SECURITY DEFINER abaixo.

### 2.3 Helpers

- `public.normalize_admin_permissions(p_access_level text, p_permissions jsonb) → jsonb`
  `owner`/`full` → as 11 chaves verdadeiras. `custom` → preserva os
  booleanos, completa as ausentes com falso e **levanta exceção** se
  nenhuma chave for verdadeira ("Selecione ao menos um modulo de acesso
  ou escolha Acesso total.").
- `public.admin_has_permission(p_module text) → boolean`
  Usa `auth.uid()`: proprietária sempre verdadeira; admin `full`/legado
  sem nível sempre verdadeira; admin `custom` consulta o jsonb; demais
  casos falsa. Executável por `authenticated` e `service_role`.

### 2.4 As 6 RPCs oficiais (GRANTs exatos)

Padrão de ator em todas as RPCs administrativas: aceitam
`p_actor_id uuid` (preenchido pelo backend após `requireAdminRole`)
coalescido com `auth.uid()`; se ambos existirem e divergirem, exceção
`42501`. O ator precisa ser owner/admin ativo via `settings_team`
(owner, admin `full` ou admin `custom` com `settings_team = true`).

| RPC | Assinatura | GRANT |
|---|---|---|
| `admin_create_team_invite` | `(p_actor_id uuid, p_invited_name text, p_invited_email text, p_invited_phone text, p_access_level text, p_permissions jsonb, p_expires_in_hours integer default 48) → jsonb` | authenticated, service_role |
| `admin_list_team_and_invites_fast` | `(p_actor_id uuid default null) → jsonb {team, invites}` | authenticated, service_role |
| `admin_update_invite_or_admin_permissions` | `(p_actor_id uuid, p_target_type text, p_target_id uuid, p_access_level text, p_permissions jsonb) → jsonb` | authenticated, service_role |
| `admin_revoke_team_invite` | `(p_actor_id uuid, p_invite_id uuid) → jsonb` | authenticated, service_role |
| `admin_set_team_member_status` | `(p_actor_id uuid, p_member_id uuid, p_active boolean) → jsonb` | authenticated, service_role |
| `public_validate_admin_invite_token` | `(p_token text) → jsonb` | **anon**, authenticated, service_role |

Retorno de `admin_create_team_invite`: objeto plano com `id`,
`invite_code`, `token` (bruto, apenas para o backend montar o link),
`invited_name`, `invited_email`, `invited_phone`, `access_level`,
`permissions`, `status`, `expires_at`, `created_at`, `last_sent_at`.

`public_validate_admin_invite_token` busca por
`encode(digest(convert_to(p_token,'UTF8'),'sha256'),'hex')` e retorna
`{valid, reason, invite?}`. Razões: `invalid`, `already_accepted`,
`revoked`, `expired` (com expiração preguiçosa persistida). Nunca
expõe `token_hash`.

### 2.5 Regras dentro das RPCs

- **Regra estrita por e-mail (nunca por nome ou telefone):** criar
  convite para e-mail de `profiles.role = 'client'` (ou de `auth.users`
  vinculado a cliente) levanta `23505` com a mensagem "Este e-mail já
  pertence a uma conta de cliente...". Mesmo nome e/ou telefone de
  cliente é **permitido** (provado no TESTE 1b). E-mail de admin/owner
  ativo também é bloqueado com `23505`.
- **Duplicidade pendente por e-mail:** um novo convite revoga
  automaticamente os pendentes anteriores do mesmo e-mail.
- **Proprietária blindada:** nenhuma RPC de equipe edita, desativa ou
  revoga a proprietária; mensagens explícitas de blindagem.
- **Autoalteração proibida:** admin não altera as próprias permissões
  nem se desativa (checagem de autotarget tem prioridade sobre a de
  subconjunto).
- **Subconjunto:** admin `custom` só concede módulos que possui;
  `full` somente a proprietária. A troca de `role` em `profiles`
  continua possível apenas via backend (`protect_profile_privileges`
  intacta — a sessão da RPC roda como postgres/service_role).

### 2.6 Boot context estendido (sem quebrar o formato)

`get_fast_boot_context()` mantém exatamente as chaves atuais e adiciona
ao objeto `profile`:

- `admin_access_level`: `owner` para a proprietária;
  `full`/`custom` para admin (legado sem nível resolve para `full`);
  `null` para cliente.
- `admin_permissions`: as 11 chaves resolvidas (proprietária e `full`
  sempre tudo verdadeiro; `custom` = jsonb gravado; cliente = `{}`).

### 2.7 Notificações administrativas completas

`admin_list_notifications_fast(p_limit integer default 40)` mantém a
lógica atual (sincronização de resolvidas, filtro por
`recipient_role`/`auth.uid()`, teto de 200) e agora devolve em **todos**
os itens os campos: `id`, `title`, `message`, `event_type`, `origin`,
`notification_code`, `entity_type`, `entity_id`, `metadata`, `is_read`,
`read_at`, `resolution_status`, `resolved_at`, `auto_read_reason`,
`created_at` — onde `entity_type`/`entity_id` são aliases explícitos de
`related_entity_type`/`related_entity_id`, servindo à tela completa e
ao card da tela inicial sem consultas diferentes.

## 3. Catálogo de módulos (11 chaves)

Fonte única no frontend: `src/types/adminPermissions.ts`
(`ADMIN_PERMISSION_KEYS`, `ADMIN_PERMISSION_LABELS`,
`SLOT_PERMISSION_MAP`, helpers `normalizeAdminPermissions`,
`effectiveAdminAccessLevel`, `effectiveAdminPermissions`,
`hasAdminPermission`, `canManageTeam`). O backend reutiliza o mesmo
arquivo via `api/_modules/admin-invites/permissions.ts`.

| Chave | Rótulo exibido | Tela (slot) correspondente |
|---|---|---|
| `dashboard` | Dashboard | `admin-dashboard` |
| `appointments` | Agendamentos | `admin-agenda` |
| `pendencies` | Pendências | (sem slot próprio; protege a rotina de pendências) |
| `clients` | Clientes | `admin-crm` |
| `services_showcase` | Vitrine e Serviços | `admin-servicos` |
| `finance_cash` | Caixa e Financeiro | `admin-caixa` |
| `loyalty_flow` | Fidelidade | `admin-fidelizacao` |
| `notifications` | Notificações | `notificacoes` (staff) |
| `reviews` | Avaliações | `admin-avaliacoes` |
| `backup` | Backup | (sem slot próprio; protege rotinas de backup) |
| `settings_team` | Equipe e Configurações | `admin-equipe` |

Telas sem módulo mapeado (Estoque, Relatórios, Horários, Metas,
Mensagens, Perfil/Configurações) continuam visíveis para toda a
equipe. `getSlotsForRole(role, rbac?)` em `src/routes/slots.ts`:
owner recebe tudo; admin sem RBAC informado ou `full` recebe os slots
legados; admin `custom` recebe apenas os módulos liberados e ganha a
tela de Equipe quando possui `settings_team`.

## 4. Backend (Vercel Hobby — zero função nova)

Módulo novo: `api/_modules/admin-invites/` com `permissions.ts`,
`email.ts`, `service.ts`, `handlers.ts` e `index.ts`. Nenhum arquivo
direto novo em `/api/*.ts` (total permanece 9, limite Hobby 12) e o
cron único diário de `vercel.json` está intacto.

Actions registradas em `serverless/admin/[action].ts` (mesma rota
existente `/api/admin/[...path].ts`):

| Action (segmento) | Método | Auth | Payload principal | Resposta principal |
|---|---|---|---|---|
| `admin_invite_create_and_send` | POST | owner/admin com `settings_team` | `{invitedName, invitedEmail, invitedPhone?, accessLevel, permissions?, expiresInHours?}` | `201 {ok, created, emailSent, warning?, invite{id,code,name,email,phone,accessLevel,permissions,status,expiresAt,createdAt}, inviteLink}` |
| `admin_team_list` | GET | idem | — | `200 {ok, team[], invites[]}` (telefones mascarados) |
| `admin_invite_resend` | POST | idem | `{inviteId}` | `200 {ok, emailSent, warning?, invite{id,code,status,expiresAt}, inviteLink}` |
| `admin_invite_revoke` | POST | idem | `{inviteId}` | `200 {ok, id, code, status, revokedAt}` |
| `admin_team_update_permissions` | POST | idem | `{targetType: invite\|admin, targetId, accessLevel, permissions?}` | `200 {ok, updated}` |
| `admin_team_toggle_status` | POST | idem | `{memberId, active}` | `200 {ok, member{...}, authWarning}` |
| `admin_invite_validate` | GET `?token=` | público | — | `200 {ok, valid:true, invite{code,name,email,phone,accessLevel,permissions,expiresAt}}` ou 400/410 com `{valid:false, reason, error}` |
| `admin_invite_accept` | POST | público | `{token, password, phone?}` | `201 {ok, admin{id,email,fullName,role,accessLevel}, message}` |

Rotas legadas remapeadas para os mesmos handlers:
`create-invite`, `invites`, `revoke-invite`, `verify-invite`,
`accept-invite`. Os arquivos antigos em `server/handlers/admin/`
viraram reexports de compatibilidade de uma linha (a implementação
vive só no módulo novo). Erros SQL mapeados por código:
`42501`→403, `23505`→409, `22023`→400, `P0002`→404, `28000`→401.

Detalhes do aceite (`api/_modules/admin-invites/service.ts`):
1. Valida o token pela RPC pública (inclui expiração preguiçosa).
2. **Revalida no servidor a regra somente por e-mail**: se o e-mail for
   de cliente, recusa com `409` mesmo com token válido. Nome e telefone
   nunca bloqueiam.
3. Cria o usuário com `auth.admin.createUser({email_confirm: true})`
   via service_role — a conta já nasce com e-mail confirmado e sem
   cair em travas de cliente (o trigger de identidade existente tem
   bypass para `service_role`). O `handle_new_user` cria o profile
   como `client` com placeholders; em seguida o backend atualiza para
   `role = 'admin'`, nome do convite, telefone final, nível e
   permissões exatas. CPF do profile usa o placeholder único
   `ADM-XXXX` (a coluna é NOT NULL e única — CPF real nunca é pedido).
4. Se a atualização do profile falhar, o usuário do Auth é removido
   (rollback compensatório) e o convite continua pendente.
5. Marca o convite `accepted` com `accepted_by`/`accepted_at`, audita
   em `audit_logs` e insere notificação interna
   (`event_type = 'admin_invite_accepted'`, categoria `accounts`) para
   a Proprietária e a equipe — o Robo Gmail/Push já trata esse evento.

E-mail: `sendAdminInviteEmail` usa o SMTP Gmail existente
(`sendTransactionalEmail`) com o template
`buildAdminInviteEmailHtml` (agora com código do convite e nota de
segurança sem CPF/telefone). Se o envio falhar, a action responde
`{created: true, emailSent: false, warning, inviteLink}` — o convite
permanece válido e a proprietária copia o link direto. O reenvio
rotaciona o token (hash novo), renova a validade em 48h e limpa
`revoked_at` quando aplicável apenas a pendentes/expirados (revogados
exigem convite novo).

Sessão: `GET /api/admin/session` passou a devolver também
`accessLevel` e `permissions` no objeto `admin`;
`requireAdminRole` (`server/lib/http.ts`) carrega
`admin_access_level`/`admin_permissions` nos dois caminhos (HMAC 2FA e
JWT) sem mudar assinaturas.

## 5. Frontend

- `src/components/admin/AdminInvitesManager.tsx` (reescrito):
  formulário sem CPF (nome, e-mail, telefone opcional, nível
  Personalizado/Acesso total, 11 checkboxes, validade 24/48/72h com
  padrão 48h); cartão pós-criação com código `ADM-XXXX` e botão
  **Copiar link direto**; lista da equipe com selo de nível,
  **Editar permissões** inline, **Desativar/Ativar** (com confirmação;
  a proprietária aparece blindada, sem ações; a própria conta nunca
  pode se autoalterar); lista de convites por status com Editar
  permissões, **Reenviar e copiar link** e Revogar nos pendentes.
  Gate de tela: owner, `full` ou `settings_team` — os demais veem o
  cartão de acesso negado. Cache em `admin:team:invites` (escopo user).
- `src/components/admin/AdminInviteRedemption.tsx` (reescrito):
  valida via `admin_invite_validate`, exibe código, nome, e-mail,
  resumo do acesso e validade; telefone opcional pré-preenchido;
  senha + confirmação com `validatePasswordStrength`; gate de push
  mantido; aceite via `admin_invite_accept`; tela de sucesso sem
  exigência de confirmação de e-mail. Preview de desenvolvimento com
  token `preview-admin-invite` preservado.
- Boot: `App.tsx` lê `admin_access_level`/`admin_permissions` do boot
  context (com fallback de leitura direta em `profiles`), hidrata
  `AuthenticatedUserSummary` (`adminAccessLevel`, `adminPermissions`
  em `src/layouts/MobileShell.tsx`) e filtra os slots por módulo.
  `AdminPortalApp` faz o mesmo a partir da sessão 2FA.
- Notificações: o mapper em `notificationsService.ts` prefere
  `entity_type`/`entity_id` quando presentes (com fallback para
  `related_entity_*`).

## 6. Testes executados (reais)

- **Supabase (transacional, ROLLBACK):**
  `supabase/tests/validacao_convites_admin_rbac.sql` — TESTE 1
  (bloqueio por e-mail de cliente; mesmo nome/telefone permitido;
  duplicado pendente revogado; bloqueio por e-mail administrativo),
  TESTE 2 (token válido como anon, inválido, expiração preguiçosa
  persistida, revogado rejeitado), TESTE 3 (edição pela owner,
  `admin_has_permission`, trava `settings_team`, trava de subconjunto,
  autoalteração bloqueada, blindagem da Proprietária, promoção de
  convite para `full`) e TESTE 4 (revogar e idempotência amigável,
  liga/desliga membro, blindagem no toggle, boot context com RBAC,
  notificações com campos completos e aliases `entity_*`).
  **Resultado: 4/4 aprovados** (zero resíduo após rollback; a sequência
  de códigos avança, o que é esperado).
- **Unitários/contrato:** `src/utils/convitesAdminRbacContrato.test.ts`
  (catálogo, helpers, filtro de slots e asserções de fonte do contrato)
  e `serverless/admin/admin-security.test.ts` (atualizado para o novo
  contrato em que admin com `settings_team` pode convidar):
  **aprovados**.
- **Suíte completa:** 349 testes, 344 aprovados. As 5 falhas restantes
  são **pré-existentes na `main`** (verificadas em baseline limpa):
  `whatsappService` (2), slots da sidebar (1) e
  `fiveFrentesModerationAudit` Teste C (1), além de uma quarta
  inconsistência de tipos entre App e componentes que esta missão
  corrigiu minimamente (props opcionais de aviso de moderação e
  `p_full_name` não nulo) para deixar `npm run lint` verde.
- `npm run lint` (tsc) e `npm run build` (vite): **aprovados**.

## 7. Como validar manualmente em produção

1. Como Proprietária, abra **Equipe** e crie um convite para um e-mail
   novo usando o **mesmo nome e telefone de uma cliente**: deve
   funcionar e exibir código `ADM-XXXX` com link copiável.
2. Tente o e-mail de uma cliente: deve ser bloqueado com a mensagem de
   conta de cliente.
3. Abra o link em janela anônima, crie a senha (telefone opcional) e
   confirme: a conta entra direto, sem e-mail de confirmação e sem
   CPF. O convite some da lista como **Aceito** e a Proprietária
   recebe a notificação interna.
4. Na lista, edite as permissões de um convite pendente, reenvie
   (novo link de 48h) e revogue outro: o link revogado passa a mostrar
   convite indisponível.
5. Desative uma administradora de teste: ela perde a sessão na hora;
   reative para restaurar.
