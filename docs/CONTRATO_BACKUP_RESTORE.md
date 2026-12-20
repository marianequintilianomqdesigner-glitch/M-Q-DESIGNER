# CONTRATO — Sistema de Backup e Restauração `.mqbackup` (Google Drive)

**Aplicativo:** Mariane Quintiliano | Nail Designer
**Versão do formato:** 1 | **Data:** 2026-12-20 | **Status:** implementado, testado e ativo

Este documento é a fonte de verdade para o frontend (Google AI Studio) consumir o
sistema de backup/restauração. O **Backup em PDF atual continua 100% intacto** —
nenhuma linha de `src/utils/pdfStudioEngine.ts`, `owner_export_operational_backup`
ou fluxo de PDF foi alterada; este módulo é estritamente complementar.

---

## 1. Endpoint único

```
POST /api/admin/backup
Content-Type: application/json
Authorization: Bearer <token_admin>            (sessão 2FA HMAC ou JWT Supabase)
X-Requested-With: MQ-App                        (obrigatório — anti-CSRF)
```

- **Nenhuma nova rota `/api/*.ts` foi criada.** A ação vive em
  `api/admin/[...path].ts` → `EXACT_ROUTES['backup']` → `api/_modules/backup/backupHandler.ts`.
- Corpo: `{ "action": "<uma das 7 ações>", ...campos }`.
- Somente `POST`. Métodos diferentes retornam `405`.
- Perfis aceitos: `owner` e `admin` (revalidados em `profiles` a cada chamada).
- **Execução agendada (cron):** `POST` ou `GET /api/admin/backup` com
  `Authorization: Bearer <CRON_SECRET>` (sem cookie/JWT) dispara
  `backup_scheduled_run`. O cron do Vercel envia esse header automaticamente
  quando a env `CRON_SECRET` existe.

### Ações (7)

Todas respondem JSON. Em erro: `{ "error": "mensagem em português" }` com status
`400/401/403/405/500/503`.

---

### 1.1 `backup_status` — estado + logs + Drive

**Body:** `{ "action": "backup_status" }`

**Retorno `200`:**
```json
{
  "ok": true,
  "settings": { "enabled": true, "frequency": "daily", "scheduled_time": "03:00",
                "timezone": "America/Porto_Velho", "day_of_week": null, "day_of_month": null,
                "retention_count": 15, "notify_on_success": true, "notify_on_failure": true,
                "drive_folder_name": "Mariane_Quintiliano_Backups",
                "last_run_at": "...", "next_run_at": "...", "last_status": "success", "last_error": null },
  "logs": [ { "operation_type": "backup|restore", "origin": "manual|scheduled|pre_restore",
              "status": "success|error", "file_name": "...", "drive_file_id": "...",
              "created_at": "...", "total_records": 997, ... } ],
  "server_time": "2026-12-20T17:00:00Z",
  "drive": { "ok": true, "folderId": "1xqo_...", "folderName": "Mariane_Quintiliano_Backups",
             "message": "Conexão com o Google Drive confirmada." },
  "format_version": 1
}
```

---

### 1.2 `backup_run_now` — "Fazer Backup Agora"

**Body:** `{ "action": "backup_run_now" }`

Gera snapshot completo (RPC `admin_export_system_backup_snapshot`), monta o
envelope `.mqbackup` assinado, envia ao Google Drive e registra em
`system_backup_logs`. Retorna imediatamente as informações do arquivo.

**Retorno `200`:**
```json
{
  "ok": true,
  "message": "Backup gerado e enviado ao Google Drive.",
  "file": { "id": "1abc...", "name": "MQ_BACKUP_2026-12-20_14-05-12_manual.mqbackup",
            "sizeBytes": 102345, "createdTime": "...", "webViewLink": "https://drive.google.com/...",
            "origin": "manual", "checksumSha256": "..." },
  "envelope": { "magic": "MQ_NAIL_DESIGNER_BACKUP_FILE", "format_version": 1,
                "app_id": "mariane-quintiliano-nail-designer", "created_at": "...",
                "origin": "manual", "modules_included": ["..."], "record_counts": { "tabela": 0 },
                "total_records": 997, "checksum_sha256": "...", "hmac_signature_valid": true }
}
```

---

### 1.3 `backup_list_drive` — listar e reconhecer backups do Drive

**Body:** `{ "action": "backup_list_drive" }`

Lista SOMENTE arquivos `.mqbackup` reconhecidos da pasta do sistema
(`appProperties.mq_system_backup = "true"`), baixa cada um e valida
magic + app_id + checksum + HMAC (sem escrever no banco).

**Retorno `200`:**
```json
{
  "ok": true,
  "files": [
    {
      "drive_file_id": "1abc...",
      "name": "MQ_BACKUP_2026-12-20_14-05-12_manual.mqbackup",
      "created_time": "2026-12-20T14:05:12Z",
      "size_bytes": 102345,
      "origin": "manual|scheduled|pre_restore|unknown",
      "web_view_link": "https://drive.google.com/...",
      "integrity": {
        "recognized": true,
        "hmac_signature_valid": true,
        "checksum_valid": true,
        "origin": "manual",
        "created_at": "...",
        "created_by_email": "...",
        "modules_included": ["settings_showcase", "..."],
        "record_counts": { "appointments": 42 },
        "total_records": 997
      }
    }
  ]
}
```
`integrity.recognized = false` (com `code`: `checksum_mismatch` | `signature_invalid`
| `foreign_file` | `invalid_json` | `invalid_shape` | `download_failed`) marca
arquivo **nunca restaurável**.

---

### 1.4 `backup_inspect_drive_file` — inspecionar cabeçalho (sem tocar no banco)

**Body:** `{ "action": "backup_inspect_drive_file", "drive_file_id": "1abc..." }`

**Retorno `200` (arquivo válido):**
```json
{
  "ok": true, "recognized": true,
  "envelope": { "magic": "...", "format_version": 1, "app_id": "...", "created_at": "...",
                "timezone": "America/Porto_Velho", "origin": "manual",
                "created_by_email": "...", "modules_included": ["..."],
                "record_counts": { "...": 0 }, "total_records": 0,
                "checksum_sha256": "...", "hmac_signature_valid": true },
  "message": "Cabeçalho validado (checksum e assinatura íntegros). Nenhum dado foi alterado."
}
```
**Retorno `200` (arquivo inválido):** `{ "ok": true, "recognized": false, "code": "...", "message": "..." }`

---

### 1.5 `backup_download_drive_file` — baixar o `.mqbackup`

**Body:** `{ "action": "backup_download_drive_file", "drive_file_id": "1abc..." }`

**Retorno `200`:** bytes crus do arquivo
(`Content-Type: application/octet-stream`, `Content-Disposition: attachment;
filename="MQ_BACKUP_...mqbackup"`, cabeçalho `X-MQ-Backup-Recognized: true|false`).

---

### 1.6 `backup_restore_drive_file` — restaurar (SELECTIVA ou COMPLETA)

**Body:**
```json
{
  "action": "backup_restore_drive_file",
  "drive_file_id": "1abc...",
  "modules": ["clients_prereg", "appointments_pendencies"],
  "confirmation_text": "RESTAURAR"
}
```
- `modules`: subconjunto não vazio dos 6 IDs da seção 3 (ou todos para completa).
- `confirmation_text` deve ser exatamente `"RESTAURAR"`.

**Fluxo interno (obrigatório e inegociável):**
1. Validação dos campos; 2. download + verificação estrita
   (magic + app_id + checksum SHA-256 + HMAC) — arquivo adulterado/estranho
   retorna `400` e **nunca** é restaurado; 3. **backup de segurança `pre_restore`**
   é criado e enviado ao Drive ANTES de qualquer mudança — se falhar, a restauração
   é abortada (`500` com o arquivo de segurança na resposta quando houver);
   4. restauração atômica via RPC `admin_restore_system_backup_selective`
   (tudo-ou-nada com rollback automático; ordem topológica pai→filho;
   garantia automática de registros pai necessários; contas owner/admin e a
   administradora executora nunca são rebaixadas; `auth.users` e credenciais
   nunca são tocados; zero erro 23503); 5. registro completo em
   `system_backup_logs` + `audit_logs`.

**Retorno `200`:**
```json
{
  "ok": true, "message": "Restauração concluída com sucesso.",
  "restored_counts": { "appointments": 42, "profiles": 7 },
  "total_restored": 289, "skipped_rows": 0, "parent_rows_ensured": 25,
  "pre_restore_file": { "id": "1xyz...", "name": "MQ_BACKUP_..._pre_restore.mqbackup", ... }
}
```
`skipped_rows` conta linhas realmente impossíveis de restaurar (FK NOT NULL sem
pai em lugar nenhum) — puladas individualmente sem derrubar a operação.

---

### 1.7 `backup_save_schedule` — salvar agendamento

**Body:**
```json
{
  "action": "backup_save_schedule",
  "enabled": true,
  "frequency": "daily",            // daily | weekly | monthly
  "scheduled_time": "03:00",       // HH:MM no fuso do estúdio
  "timezone": "America/Porto_Velho",
  "day_of_week": 0,                // 0=domingo ... 6=sábado (weekly)
  "day_of_month": 1,               // 1..28 (monthly)
  "retention_count": 15,           // 3..100
  "notify_on_success": true,
  "notify_on_failure": true
}
```
**Retorno `200`:** `{ "ok": true, "settings": { ...linha completa com next_run_at... } }`
**Retorno `400`** com `code`: `invalid_frequency` | `invalid_time` |
`invalid_day_of_week` | `invalid_day_of_month` | `invalid_retention` | `invalid_timezone`.

---

## 2. Formato proprietário `.mqbackup`

- **Extensão:** `.mqbackup` | **Encoding:** UTF-8 | **Conteúdo:** JSON (2 espaços).
- **Nome:** `MQ_BACKUP_YYYY-MM-DD_HH-mm-ss_<origem>.mqbackup`
  (data/hora em `America/Porto_Velho`; `<origem>` = `manual` | `scheduled` | `pre_restore`).
- **appProperties no Drive:** `mq_system_backup="true"`, `mq_app="mariane-quintiliano-nail-designer"`,
  `mq_format_version="1"`, `mq_origin="<origem>"`, `mq_checksum_sha256="<hex>"`.
- **Envelope:**

```json
{
  "magic": "MQ_NAIL_DESIGNER_BACKUP_FILE",
  "format_version": 1,
  "app_id": "mariane-quintiliano-nail-designer",
  "created_at": "2026-12-20T14:05:12.000Z",       // ISO UTC
  "timezone": "America/Porto_Velho",
  "origin": "manual",
  "created_by_email": "admin@email | system_scheduler",
  "modules_included": ["settings_showcase", "services_loyalty", "clients_prereg",
                        "appointments_pendencies", "finance_cash", "archives_notifications"],
  "record_counts": { "tabela": 42 },
  "total_records": 997,
  "checksum_sha256": "<hex>",
  "hmac_signature": "<hex>",
  "data": { "tabela": [ { ...linhas... } ] }
}
```

- `checksum_sha256` = SHA-256 do **JSON determinístico de `data`** (chaves
  ordenadas recursivamente, sem espaços).
- `hmac_signature` = HMAC-SHA256 hex sobre o JSON determinístico de
  `{ checksum_sha256, format_version, app_id, origin, created_at }` com o segredo
  `BACKUP_SIGNING_SECRET` (fallback: `ADMIN_SESSION_SECRET`).
- **Restaurável SOMENTE se:** magic + app_id + format_version corretos, checksum
  recomputado confere e HMAC válido (comparação em tempo constante). Qualquer
  outro arquivo é `foreign_file`/`signature_invalid`/`checksum_mismatch` e
  **nunca restaura**.

---

## 3. Os 6 módulos e suas tabelas (para a UI)

| ID do módulo | Tabelas (ordem topológica de restauração) | Dependências FK relevantes |
|---|---|---|
| `settings_showcase` | `privacy_policy_clauses, legal_documents, terms_versions, business_settings, client_experience_config, help_center_topics, availability_periods, blocked_times, bot_automation_settings` | `terms_versions.document_id → legal_documents`; `blocked_times.appointment_id → appointments` (garantido automaticamente) |
| `services_loyalty` | `service_categories, profiles*, services, service_media, loyalty_programs, loyalty_transactions` | `services.category_id → service_categories`; `services/loyalty_*.client_id → profiles`; `loyalty_transactions.program_id → loyalty_programs` |
| `clients_prereg` | `profiles, pre_registered_clients, client_notes, client_technical_sheets, identity_restrictions, waitlist_entries, pre_registration_tokens` | `pre_registered_clients.converted_profile_id → profiles` (coluna gerada — recalculada); `pre_registration_tokens.client_id → pre_registered_clients`; `*.blocked_by → profiles` |
| `appointments_pendencies` | `appointments, pre_registration_tokens*, appointment_status_history, appointment_renewal_requests, payments*, admin_pendencies, maintenance_reminders, reviews` | `appointments.client_id → profiles`, `appointments.pre_registered_client_id → pre_registered_clients`, `appointments.service_id → services`, `appointments.rescheduled_from_id → appointments` (auto, 2ª passada); `payments.appointment_id → appointments`; `admin_pendencies.* → appointments/payments/services` |
| `finance_cash` | `payments, payment_receipts, cash_transactions, business_goals, inventory_items, inventory_movements` | `payments.appointment_id → appointments`; `payment_receipts.payment_id → payments` (recibo é imutável); `business_goals` PK = `month_key` |
| `archives_notifications` | `system_archives, audit_logs, notification_events, direct_conversations, direct_messages, consent_records` | `direct_messages.conversation_id → direct_conversations`; `consent_records.client_id → pre_registered_clients`; `*.user_id → profiles` |

`*` = tabela listada em outro módulo; entra na restauração apenas como
**registro pai garantido automaticamente** quando necessário (nunca arrasta o
módulo inteiro). A restauração SELETIVA toca somente as tabelas dos módulos
escolhidos (mais os pais estritamente necessários); dados atuais nunca são
sobrescritos por garantia de dependência (`ON CONFLICT DO NOTHING`).

**Fora do escopo (nunca restaurados):** `auth.users` (logins/credenciais),
`security_rate_limits`, `client_access_codes`, `client_whatsapp_verifications`,
`admin_login_verifications`, `admin_invitations`, `push_subscriptions`,
`gmail_push_bot_queue`, `gmail_push_bot_logs`, `whatsapp_bot_logs`,
`whatsapp_bot_outbox`, `bot_health_state`, `notification_user_states`,
`system_backup_settings`, `system_backup_logs`.

---

## 4. Agendamento (Vercel Hobby — limites respeitados)

- **1 único cron** em `vercel.json`:
  `{ "path": "/api/admin/backup", "schedule": "0 7 * * *" }` (1x/dia às 07:00 UTC
  = 03:00 `America/Porto_Velho`). **Nenhum cron sub-diário.**
- Cada disparo executa `backup_scheduled_run` apenas se
  `enabled = true` e `next_run_at <= agora` (checagem no banco) — senão sai na hora.
- Reforço gratuito: `pg_cron` (`backup-agendado-reforco`, a cada 10 min) chama
  `gatilho_backup_agendado()` que dispara POST via `pg_net` **somente** quando
  `next_run_at` venceu (segredos no Supabase Vault: `backup_cron_base_url`,
  `backup_cron_secret`).
- Trava anti-dupla-execução (`last_status='running'` + janela de 30 min).
- **Retenção:** apaga SOMENTE os backups `scheduled` excedentes mais antigos
  (mantém `retention_count`). Backups `manual` e `pre_restore` **nunca** são
  apagados por retenção.
- Sucesso/falha → `gmail_push_bot_queue` (flows `system_backup_success` /
  `system_backup_failure`, escopo `admin_only`) + `notification_events`
  (categoria `system`), conforme `notify_on_success`/`notify_on_failure`.

---

## 5. Variáveis de ambiente (zero chaves no código)

| Variável | Status | Uso |
|---|---|---|
| `CRON_SECRET` | ✅ criada na Vercel | autenticação dos disparos de cron |
| `BACKUP_SIGNING_SECRET` | ✅ criada na Vercel | assinatura HMAC dos `.mqbackup` |
| `GOOGLE_DRIVE_BACKUP_FOLDER_ID` | ✅ criada (`1xqo_W7_RDKH13OXNpx5ayD-D_W4TLp6C`) | pasta `Mariane_Quintiliano_Backups` |
| `GOOGLE_DRIVE_CLIENT_ID` | ⚠️ **a dona precisa adicionar** | OAuth do Drive (pessoal) |
| `GOOGLE_DRIVE_CLIENT_SECRET` | ⚠️ **a dona precisa adicionar** | OAuth do Drive (pessoal) |
| `GOOGLE_DRIVE_REFRESH_TOKEN` | ⚠️ **a dona precisa adicionar** | OAuth do Drive (pessoal) |
| *(alternativa)* `GOOGLE_SERVICE_ACCOUNT_JSON` | opcional | JSON da conta de serviço no lugar do trio OAuth |

Sem o trio OAuth (ou a conta de serviço), as operações de Drive falham com a
mensagem clara "Credenciais do Google Drive ausentes...". Até lá, o backup
agendado registrará `last_status='error'` e notificará a falha — comportamento
correto e visível.

---

## 6. Segurança e preservação (garantias verificadas por teste)

- Restauração **atômica**: qualquer falha → rollback automático; o banco fica intacto.
- Nunca toca `auth.users`, sessões, chaves, senhas ou credenciais.
- Contas `owner`/`admin` e a administradora executora **nunca** são deletadas,
  rebaixadas ou desativadas pela restauração (testado com backup adulterado de
  propósito — owner preservado).
- FKs sempre ativas durante a restauração (zero erro 23503); gatilhos de negócio
  (logs/notificações/bots) são suspensos só durante a operação e reativados ao
  final — restauração silenciosa, sem disparar notificações em massa.
- Restauração usa ordem topológica pai→filho + `jsonb_populate_recordset` +
  `ON CONFLICT (id) DO UPDATE` com colunas intersectadas dinamicamente com o
  schema atual (colunas geradas/identity nunca recebem valor explícito).
- Segredos nunca no código-fonte; apenas em env vars e Supabase Vault.
- RLS estrito admin/owner em `system_backup_settings` e `system_backup_logs`
  (anon e clientes sem qualquer acesso).
- **Backup em PDF: 100% preservado e intacto** (módulo complementar confirmado).

---

## 7. Testes executados (2026-12-20)

| Teste | Resultado |
|---|---|
| PT-1 estrutura (2 tabelas, 9 funções, 1 cron pg_cron) | ✅ |
| PT-2 snapshot completo (6 módulos, 39 tabelas, 990 registros) | ✅ |
| PT-3 restauração seletiva com rollback (contagens exatas) | ✅ |
| PT-4 garantia de pais fora do escopo (25 pais, 0 erros 23503) | ✅ |
| PT-5 restauração completa + owner protegido (backup adulterado) | ✅ |
| PT-6 agendamento + próxima execução correta (fuso respeitado) | ✅ |
| PT-7 gatilho pg_cron/pg_net (vault + not_due) | ✅ |
| PT-8 idempotência (chamadas duplas sem efeitos colaterais) | ✅ |
| PT-F1..F5 formato (válido/adulterado/assinatura/estranho/nome) | ✅ |
| E2E Drive (pasta, upload com appProperties, reconhecimento válido vs adulterado) | ✅ |

Evidências reproduzíveis: `supabase/tests/validacao_backup_restauracao.sql` e
`supabase/tests/validacao_backup_formato.ts` (`npx tsx supabase/tests/validacao_backup_formato.ts`).
