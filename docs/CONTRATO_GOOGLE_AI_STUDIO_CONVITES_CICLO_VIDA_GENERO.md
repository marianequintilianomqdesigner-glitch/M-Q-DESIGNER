# Contrato Técnico — Convites de Administradores: Bloqueio Preventivo, Ciclo de Vida, Gênero Inteligente e Logo Oficial

**Plataforma:** Mariane Quintiliano — Nail Designer (Supabase `pszsegfwnmbyemmmutqg` + Vercel `m-q-designer`)
**Migração SQL:** `supabase/migrations/20261221160000_convites_ciclo_vida_genero.sql` (100% idempotente, já aplicada no banco real)
**Testes SQL:** `supabase/tests/validacao_convites_ciclo_vida_genero.sql` (TESTE 1–4 com BEGIN/ROLLBACK, executados no banco real: todos `*_ROLLBACK_OK`)
**Testes de contrato (repo):** `src/utils/convitesCicloVidaContrato.test.ts` (6/6) + suíte completa 359/363 (4 falhas pré-existentes da `main`, sem regressão)

> **Mapa de nomes:** a tabela real de convites é `public.admin_invitations`. Onde uma especificação citar `public.admin_invites`, leia-se `public.admin_invitations` (colunas: `email` = invited_email, `full_name` = invited_name). Não existe tabela paralela.

---

## 1. Bloqueio preventivo rígido (somente pelo e-mail)

- RPC de pré-validação instantânea: `public.admin_check_team_invite_email(p_email text) returns jsonb` — **EXECUTE somente para `service_role`** (clientes autenticados não acessam, para não permitir enumeração de e-mails).
- Regra: válido se nenhum `profiles.role='client'` com o e-mail **e** nenhum `auth.users` com o e-mail sem profile de equipe. Retorna a mensagem oficial exata, sem criar convite/link/e-mail:

  ```
  Nao e permitido enviar convite de administrador para um e-mail ja cadastrado como cliente. Informe outro e-mail.
  ```

- O bloqueio é aplicado em **três camadas**: (1) UI desabilita o botão e mostra a mensagem; (2) serviço `checkTeamInviteEmail` + `createAndSendTeamInvite` valida antes de criar (audita `admin_team_invite_blocked_client_email`); (3) a RPC `admin_create_team_invite` revalida no banco (race-proof).
- Bloqueio **somente pelo e-mail**: mesmo nome/telefone de cliente continua permitido (sem trava por nome/telefone em nenhuma camada).

### Retorno de `admin_check_team_invite_email`

Chaves sempre presentes: `ok`, `is_blocked`, `can_invite`, `message`, `normalized_email`, `profile_role`, `is_client_email`, `initial_status`, `next_action {action,label,url}`, `duplicates[]`.

| `initial_status` | `is_blocked` | `can_invite` | `next_action.action` | Significado |
|---|---|---|---|---|
| `blocked_client_email` | true | false | `none` | E-mail de cliente (mensagem oficial) |
| `blocked_pending_duplicate` | true | true | `resend_invite` | Já há pendente ativo: reenviar/editar, não criar novo. Inclui `pending_invite_code`, `pending_expires_at`, `pending_invite_count`, `has_pending_invite` |
| `blocked_accepted_duplicate` | true | false | `none` | E-mail já aceitou convite antes |
| `existing_team_profile` | true | false | `none` | E-mail já é owner/admin |
| `cancelled_or_expired_only` | false | true | `create_invite` | Só há encerrados: pode convidar de novo |
| `clean` | false | true | `create_invite` | E-mail livre |
| `invalid_email` | true | false | `none` | Formato inválido |

`duplicates[]` = `{invite_code, status, expires_at, created_at, access_level}` de todos os convites do e-mail (mais recentes primeiro).

## 2. Ciclo de vida (cancelamento automático + arquivo após 24h)

Função central **idempotente** `public.sync_and_archive_admin_invites() returns jsonb`
(`{auto_cancelled_count, archived_count, synced_at}`), executada em:

1. `admin_list_team_and_invites_fast()` (toda listagem de equipe/convites);
2. listagem de Arquivos no servidor (`serverless/admin/services.ts`, recurso `archives`, via service_role, fail-soft);
3. `public_validate_admin_invite_token()` (validação do link);
4. `admin_create_team_invite()` e `admin_revoke_team_invite()` (antes das checagens);
5. **cron diário Hobby** existente `POST /api/admin/backup` (`0 7 * * *`, handler `api/_modules/backup/backupHandler.ts`): roda o sync junto do backup agendado, fail-soft, sem nova rota e sem novo cron.

Regras exatas:

- `status='pending' AND expires_at <= now()` → `status='cancelled'`, `auto_cancelled=true`, `cancelled_at=expires_at`, `revoked_at` preenchido, `cancellation_reason='Cancelado automaticamente por expiracao do prazo'`. Legados `expired` são normalizados para `cancelled` com os mesmos campos.
- Após **24h** do aceite (`accepted_at`) ou do cancelamento/revogação (`cancelled_at`/`revoked_at`/`expires_at`): snapshot único em `public.system_archives` com `archive_category='admin_invites'`, `source_table='admin_invitations'`, `source_record_id=<invite id>` (dedupe pela UNIQUE existente + captura de `unique_violation`), `archived_at` no convite e `archive_record_id` ligando os dois.
- Convite arquivado **some** de “Convites enviados” (filtro `archived_at is null` na RPC de listagem + filtro defensivo no front) e **aparece** em Configurações → Arquivos, aba **Convites** (categoria `admin_invites`, contador `admin_invites` incluso em `list_system_archives`).
- Payload do snapshot: `{invite_id, invite_code, invited_name, invited_email, invited_phone (null se placeholder 000000…), invited_gender, resolved_gender, access_level, permissions, final_status (accepted|cancelled_expired|cancelled_manual), auto_cancelled, cancellation_reason, invited_by, accepted_by, created_at, expires_at, accepted_at, cancelled_at, revoked_at, last_sent_at, archived_at}`.
- CHECK de status aceito: `pending, accepted, cancelled, revoked, expired`. CHECK de categoria de `system_archives` preserva todos os valores anteriores e soma `admin_invites`.

## 3. Gênero inteligente

- Colunas: `profiles.gender` e `admin_invitations.invited_gender`, ambas `text CHECK (null OR IN ('M','F'))`.
- Função pura `public.infer_gender_from_name(p_full_name text) returns text` (immutable): normaliza (minúsculas, sem acentos), usa o **primeiro nome** em dicionários brasileiros (M: Weslei, Wesley, Lucas, Mateus, Luan, Pedro, João…; F: Mariane, Beatriz, Lorrana, Raquel, Nicole…) e heurísticas de terminação (`%a`→F; `%os/%on/%or/%el/%eu/%er/%us/%io/%ao/%o`→M; `%ane/%ene/%ine/%elle/%ly`→F; padrão final F).
- **Prioridade:** `gender` explícito sempre vence; sem explícito, infere pelo nome. Espelho TS: `api/_utils/genderLabels.ts` (`resolveGender`, `inferGenderFromName`, `roleLabelFor`, `administratorLabel`, `greetingFor`).
- Campos expostos: `gender`, `resolved_gender`, `role_label` em `get_fast_boot_context()` (profile), `admin_list_team_and_invites_fast()` (team e invites), retorno de `admin_create_team_invite`, `public_validate_admin_invite_token` e na API (`gender/resolvedGender/roleLabel`). Rótulos: `Administrador`/`Administradora`, `Proprietario`/`Proprietaria` (ASCII, como as demais mensagens do banco; a UI converte para “Proprietária/Proprietário” só na exibição).
- Aceite grava `profiles.gender` = gênero resolvido do convite; e-mail de convite usa saudação e rótulo por gênero (“Prezada/Prezado … como Administradora/Administrador”); notificação de aceite carrega `gender`/`role_label` na metadata.

## 4. Logo oficial atual em 100% dos e-mails

### Mapa logo atual × antiga (arquivo a arquivo)

**ATUAL OFICIAL (a única foto de logo em uso em site, e-mails e PWA):**

| Arquivo | Uso |
|---|---|
| `public/assets/aistudio/WhatsApp_Image_2026-12-06_at_11.19.50_e4321b7e.jpeg` | **Foto oficial.** Referenciada por `OFFICIAL_LOGO_RELATIVE_PATH` (servidor) e `OFFICIAL_LOGO_SRC` (`src/components/brand/BrandLogo.tsx`). URL HTTPS estável: `https://m-q-designer.vercel.app/assets/aistudio/WhatsApp_Image_2026-12-06_at_11.19.50_e4321b7e.jpeg` (base resolvida por `resolveSafeEmailBaseUrl`: `APP_URL`/`SITE_URL`/`VERCEL_PROJECT_PRODUCTION_URL` validadas, fallback `https://m-q-designer.vercel.app`) |
| `public/assets/aistudio/mq-logo-512-v4.png`, `mq-logo-192-v4.png`, `mq-favicon-64-v4.png`, `mq-apple-touch-180-v4.png`, `mq-logo-maskable-512-v4.png` | Derivações quadradas da **mesma** foto (ícones PWA/favicons). `public/mq-logo-512-v4.png` é espelho legado da mesma arte |

**NÃO são logos (capturas de tela de referência — não usar como logo):**
`image_47660247.png`, `image_9e4d586d.png`, `image_a13e4e01.png`, `image_c92f3634.png`, `WhatsApp_Image_2026-12-18_at_21.19.24_785f764a.jpeg` (inclui um print antigo de e-mail **sem** logo), `WhatsApp_Image_2026-12-18_at_21.20.16_d69a8a32.jpeg`, `IMG-20261212-WA0002_824a1ee8.jpg`, `Screenshot_20261211-*.jpg`, `Screenshot_20261213-*.jpg`, `Screenshot_20261215-*.png`, `Screenshot_20261216-*.jpg`, `Screenshot_20261220-*.jpg`. Os arquivos `Plano_de_Execu...` e `barra_lateral_*.html` são documentos/HTML de referência, não imagens de marca.

**“Logo antiga”:** não há arquivo de logo antiga em uso. O elemento legado é o **monograma vetorial “M&Q” desenhado em código** nos PDFs (ver §5) e o print de e-mail antigo sem logo citado acima. Para a Google AI Studio: usar somente o caminho ATUAL acima.

### Template mestre único (servidor)

- Novo arquivo: **`api/_utils/emailBrandTemplate.ts`** — dono único de `DEFAULT_PRODUCTION_APP_URL`, `OFFICIAL_LOGO_RELATIVE_PATH`, `escapeHtml`, `resolveSafeEmailBaseUrl`, `resolveOfficialLogoUrl`, `renderBrandEmailShell`, `renderPrimaryButton`, `renderCodeBox` e dos helpers `buildBrandHeaderHtml` / `ensureOfficialLogoInEmailHtml` (garante a foto em HTML arbitrário: intacto se já tem a logo; injeta cabeçalho após `<body>` em documento completo; envolve fragmento no shell).
- `server/lib/emailTemplates.ts` passou a importar/reexportar do mestre (assinaturas públicas intactas) e `buildAdminInviteEmailHtml` ganhou `gender`/`roleLabel` opcionais.
- Cobertura 100% dos envios (todos via `sendTransactionalEmail`):
  - Códigos 2FA admin e de cliente, convite de equipe, alerta de segurança, confirmação de cadastro e templates SMTP do Supabase → builders de `emailTemplates.ts` com shell mestre;
  - Robô Gmail/Push: `serverless/bot/gmailPushEmailTemplate.ts` (já usava `resolveOfficialLogoUrl`, agora do mestre via reexport) + worker do robô;
  - **Fila Push** (`serverless/push/processQueue.ts`): `email_body_html` explícito passa por `ensureOfficialLogoInEmailHtml`; fallback de texto agora usa o shell mestre completo;
  - **Alerta de saúde do robô** (`api/_utils/botHealth.ts`): HTML cru antigo substituído pelo shell mestre.

## 5. Mapa de geradores de PDF (para a Google AI Studio)

**Único gerador de PDF do produto:** `src/utils/pdfStudioEngine.ts` (`jsPDF` + `jspdf-autotable`). Consumidores:
`src/components/account/AccountProfileView.tsx`, `src/components/admin/AdminAppointmentsManager.tsx`, `src/components/admin/AdminBackupCenter.tsx`, `src/components/admin/AdminCashFlowView.tsx`, `src/components/admin/AdminCrmView.tsx`, `src/components/admin/AdminDashboardView.tsx`, `src/components/admin/AdminInventoryView.tsx`, `src/components/admin/AdminMonthlyClosingPanel.tsx`, `src/components/admin/AdminReportsView.tsx`, `src/components/common/PaymentReceiptModal.tsx`, `src/pages/ArchivesPage.tsx` (teste: `src/utils/moduleReportsEngine.test.ts`).

- **Estado atual:** o cabeçalho (`drawStudioHeader`, linha ~139) desenha um **monograma vetorial** (círculo + texto “M&Q”) — **não** usa a foto da logo e **não** chama `addImage`.
- **Para atualizar os PDFs sem erro:** dentro de `drawStudioHeader`, carregar a foto oficial (`OFFICIAL_LOGO_SRC` de `BrandLogo.tsx` ou a URL HTTPS da §4) e troc
...[truncated 8184 chars]