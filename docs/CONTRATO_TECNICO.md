# CONTRATO TÉCNICO — Cofre Nativo de Backup, Vitrine Rápida e Auto-Resolução de Notificações

Destinatário: AI Studio (config backend + banco do projeto M-Q Designer).
Projeto Supabase: `pszsegfwnmbyemmmutqg`. Gerado em 2026-12-20.

> **REGRA DE OURO**: qualquer texto salvo no banco ou exibido ao usuário NUNCA usa "&" — use "e".
> Fuso horário (`studio_timezone`/`timezone_iana`) é interno: NUNCA exibir cidade/fuso na interface.

---

## 1. Backup/Restauração — 100% nativo (ZERO Google Drive)

O Google Drive foi **removido por completo**. O arquivo .mqbackup passa a ser gravado
direto na tabela `public.system_backup_snapshots` (envelope completo em jsonb).
O formato .mqbackup NÃO MUDOU: mesmo magic, app_id, checksum SHA-256 e assinatura
HMAC-SHA256. Backups antigos (feitos no Drive) continuam restauráveis via
`backup_upload_and_validate` + `backup_restore_snapshot`.

### 1.1 Endpoint único (sem novas rotas /api/*.ts)

`POST /api/admin/backup` — corpo JSON `{ "action": "...", ...campos }`

Autenticação:
- Ações administrativas: sessão 2FA (cookie `mq_admin_session`) + header
  `X-Requested-With: MQ-App` + perfil owner/admin.
- Execução agendada (cron Vercel `0 7 * * *` → vercel.json; reforço
  pg_cron/pg_net via `gatilho_backup_agendado()`): `Authorization: Bearer <CRON_SECRET>`.

### 1.2 Ações oficiais

| action | campos do corpo | retorno principal |
|---|---|---|
| `backup_status` | — | `{ ok, settings, logs, vault_summary, vault, server_time, format_version }` |
| `backup_run_now` | — | `{ ok, success, message, log, snapshot, file, envelope }` |
| `backup_list_vault` | `limit?` | `{ ok, items, total, files, storage_provider }` (alias: `backup_list_drive`) |
| `backup_inspect_snapshot` | `snapshot_id` (alias aceita `drive_file_id`) | `{ ok, recognized, valid, integrity_valid, envelope, manifest, message }` (alias: `backup_inspect_drive_file`) |
| `backup_download_snapshot` | `snapshot_id` | corpo `application/octet-stream` do .mqbackup (alias: `backup_download_drive_file`) |
| `backup_upload_and_validate` | `file_name`, `content_json` (texto do arquivo) | valida magic+app_id+checksum+HMAC → `{ ok, snapshot }`; origem `uploaded` (alias: `backup_upload_drive_file`) |
| `backup_restore_snapshot` | `snapshot_id`, `modules[]`, `confirmation_text` = `"RESTAURAR"` | `{ ok, restored, restored_counts, total_restored, skipped_rows, parent_rows_ensured, pre_restore_file_name, pre_restore_snapshot_id }` (alias: `backup_restore_drive_file`) |
| `backup_save_schedule` | `enabled, frequency(daily/weekly/monthly), scheduled_time(HH:MM), timezone, day_of_week?, day_of_month?(1-28), retention_count(3-60), notify_on_success, notify_on_failure` | `{ ok, settings }` |
| `backup_delete_snapshot` | `snapshot_id` | `{ ok, deleted, file_name }` |
| `backup_scheduled_run` (apenas Bearer CRON_SECRET) | — | `{ ok, scheduled: { ran, reason?, success?, fileName?, snapshotId?, totalRecords?, retentionDeleted?, error? } }` |

Erros de agendamento devolvem `code`: `invalid_frequency`, `invalid_time`,
`invalid_day_of_week`, `invalid_day_of_month`, `invalid_retention`.
Restauração devolve `code`: `invalid_modules`, `invalid_confirmation`,
`pre_restore_failed` (quando o backup de segurança falha, a restauração ABORTA).

### 1.3 Módulos de backup (6) e exclusões obrigatórias

1. `settings_showcase` · 2. `services_loyalty` · 3. `clients_prereg`
4. `appointments_pendencies` · 5. `finance_cash` · 6. `archives_notifications`

NUNCA entram em snapshots (nem restore):
`security_rate_limits`, `client_access_codes`, `push_subscriptions`,
`system_backup_snapshots`, `system_backup_logs`, `system_backup_settings`.

### 1.4 Cofre — tabela `public.system_backup_snapshots` (RLS admin)

Colunas: `id uuid pk`, `file_name text unique`, `magic`, `app_id`,
`format_version int`, `origin` ∈ (`manual`,`scheduled`,`pre_restore`,`uploaded`),
`created_by uuid→profiles`, `created_by_email`, `modules_included jsonb`,
`record_counts jsonb`, `total_records int`, `file_size_bytes bigint`,
`checksum_sha256`, `hmac_signature`, `backup_envelope jsonb`, `created_at`.

RPCs (SECURITY DEFINER, só owner/admin/service_role):
- `admin_list_supabase_backups(p_limit int default 50)` → `{ items[], total }`
- `admin_delete_supabase_backup(p_snapshot_id uuid)` → `{ ok, deleted, file_name }`
  (preso por FK ao log — logs viram `snapshot_id null`)
- `admin_get_backup_config_and_logs(p_limit int default 20)` → `{ settings, logs, vault_summary, server_time }`
- `admin_save_backup_schedule(...)` → valida tudo e recalcula `next_run_at`
- `admin_export_system_backup_snapshot(p_modules text[]|null)` (já existente, intacta)
- `admin_restore_system_backup_selective(p_backup_data jsonb, p_modules text[], p_acting_admin_id uuid)` (já existente, intacta)
  — ATENÇÃO: `p_backup_data` recebe o ENVELOPE COMPLETO (com `data` dentro), não apenas o mapa de tabelas.
- `compute_next_backup_run_at(...)` (já existente, intacta — NÃO alterar)

### 1.5 Regras de restauração (INALTERADAS)

1. Arquivo só é restaurável com `magic` + `app_id` + `checksum_sha256` + HMAC válidos.
2. ANTES de qualquer mudança: cria snapshot `pre_restore` no cofre (aborta se falhar).
3. Restore atômico tudo-ou-nada (topológico pai→filho com
   `jsonb_populate_recordset` + interseção dinâmica de colunas).
4. NUNCA toca `auth.users`, sessões/credenciais; NUNCA apaga/rebaixa `role='owner'`
   nem o admin logado.

### 1.6 Retenção

Apaga SOMENTE excedentes `origin='scheduled'` MAIS ANTIGOS além de `retention_count`
(3–60). `manual`, `pre_restore` e `uploaded` são **intocáveis**.

### 1.7 Logs — `public.system_backup_logs`

Sem qualquer coluna de Drive (eliminadas). Novas: `snapshot_id` e
`pre_restore_snapshot_id` (FKs para o cofre, `on delete set null`).
Histórico antigo vinculado ao Drive foi removido.

### 1.8 Variáveis de ambiente

- Continuam: `CRON_SECRET`, `BACKUP_SIGNING_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, `GMAIL_*`.
- **EXCLUIR no Vercel** (passo manual do usuário): `GOOGLE_DRIVE_CLIENT_ID`,
  `GOOGLE_DRIVE_CLIENT_SECRET`, `GOOGLE_DRIVE_REFRESH_TOKEN`,
  `GOOGLE_DRIVE_BACKUP_FOLDER_ID`.
- **NUNCA mexer em `GMAIL_*`** (Robo Gmail/Push PWA).

---

## 2. Vitrine — serviços dinâmicos e rápidos

### `client_list_showcase_services_fast()` → `{ items[], total, server_time }`

- Executável por `anon` e `authenticated` (SECURITY DEFINER, STABLE).
- Retorna SOMENTE serviços com `is_published = true` (categoria inativa escondida),
  ordenados por `sort_order`, `name` — consulta direta e instantânea,
  reflete criação/exclusão/desativação do admin **na hora** (sem cache).
- Item: `{ id, name, description, price, duration_minutes, image_url (1ª da
  service_media por sort_order), category_name, badge (is_featured), is_featured,
  sort_order, updated_at }`.
- Índice de apoio: `idx_services_showcase_fast ON services (is_published, sort_order, name) WHERE is_published`.

---

## 3. Notificações — auto-resolução automática (Admin e Cliente)

### 3.1 Novas colunas em `public.notification_events`

| coluna | tipo | regra |
|---|---|---|
| `notification_code` | text | chave de ciclo de vida (ex.: `PEND-<id>`, `ATRASO-<id>`, `RENOV-<id>`, `AVAL-<appt>`) |
| `resolution_status` | text | `open` \| `resolved` (CHECK) |
| `resolved_at` | timestamptz | preenchido na resolução |
| `auto_read_reason` | text | motivo da leitura automática (ex.: "Pendencia resolvida") |

Estados por usuário continuam em `public.notification_user_states` (overlay).

### 3.2 Motor central

`auto_resolve_related_notifications(p_entity_type text, p_entity_id uuid,
p_notification_code text, p_reason text)` → `{ resolved_admin_count, resolved_client_count }`

- Marca `is_read=true`, `resolution_status='resolved'`, `resolved_at`, `auto_read_reason`
  e grava `notification_user_states` (admin + cliente vinculados).
- Vínculo: `related_entity_id` OU chaves de `metadata` (`appointment_id`,
  `pendency_id`, `payment_id`, `renewal_request_id`, `entity_id`, `pre_client_id`,
  `pre_registered_client_id`) OU `notification_code`.
- **Exclusões obrigatórias**: NUNCA auto-resolve `event_type LIKE 'client_signup%'`
  nem `pre_registration_converted_and_deleted` (cadastro novo só "some" quando a
  administração vê).

### 3.3 Gatilhos (blindados — `EXCEPTION WHEN OTHERS THEN NULL`; nunca bloqueiam UPDATE/DELETE do negócio)

| gatilho | tabela | dispara quando |
|---|---|---|
| `trg_auto_resolve_pendency_notifications` | `admin_pendencies` | pendência sai de `open` (ou DELETE) |
| `trg_auto_resolve_appointment_notifications` | `appointments` | status → terminal (`completed/cancelled_*/rescheduled/no_show`), horário muda (regulariza atraso), `payment_status` → pago/estornado |
| `trg_auto_resolve_payment_notifications` | `payments` | `status` → `paid` |
| `trg_auto_resolve_review_notifications` | `reviews` | INSERT de avaliação |

### 3.4 Reconciliação retroativa

`sync_resolved_notifications_for_user(p_scope 'auto'|'admin'|'client')` → `{ ok, scope, resolved_total, checked_at }`
— roda automaticamente no topo de `admin_list_notifications_fast` e
`client_list_notifications_fast`; cobre também vínculos antigos guardados só em
`metadata`. Pode rodar a qualquer momento (idempotente).

### 3.5 RPCs de leitura

- `admin_list_notifications_fast(p_limit int default 40)` →
  `{ items[], unread_count }` (roda sync admin antes; conta `is_read` direto).
- `client_list_notifications_fast(p_limit int default 40)` →
  `{ ok, items[], unread_count, server_time }` (cada item traz
  `notification_code`, `resolution_status`, `resolved_at`, `auto_read_reason`).
- `client_mark_notifications_read(p_notification_id uuid default null)` →
  `{ ok, marked }` (um ou todos; só linhas do próprio cliente).

---

## 4. Pendências criadas manualmente (envio imediato)

Quando a administração cria uma pendência via tela (reagendamento pós-suspensão),
a notificação deve ser **enviada imediatamente** (registro em `notification_events`
na hora + fila `gmail_push_bot_queue`). O gatilho de auto-resolução se encarrega de
limpar quando a situação for resolvida.

---

## 5. Arquivos `src/` que ainda mencionam Google Drive (limpeza do AI Studio)

Todos continuam funcionando (o backend aceita os nomes antigos por aliases),
mas devem ser atualizados para a linguagem "Cofre Supabase":

1. `src/components/admin/AdminBackupCenter.tsx` — trocar textos "Google Drive"
   (conexão, envio, restauração) por "Cofre Supabase"; status agora usa
   `vault_summary`/`vault` (o backend não devolve mais `drive`).
2. `src/components/admin/BackupRestoreModal.tsx` — renomear
   `drive_file_id` → `snapshot_id` (o backend aceita ambos) e textos do modal.
3. `src/services/backupService.ts` — migrar chamadas dos actions antigos para os
   oficiais (aliases mantidos): `backup_list_drive`→`backup_list_vault`,
   `backup_inspect_drive_file`→`backup_inspect_snapshot`,
   `backup_download_drive_file`→`backup_download_snapshot`,
   `backup_restore_drive_file`→`backup_restore_snapshot`,
   `backup_upload_drive_file`→`backup_upload_and_validate`.
4. `src/types/database.ts` — remover interfaces de tipos do Drive (DriveFile etc.);
   os tipos de RPC novas já foram adicionados.
5. `src/utils/backupHelpers.ts` — textos de ajuda/legendas do Drive → Cofre.
6. `api/_modules/backup/*` — JÁ limpos nesta entrega (driveClient.ts apagado).

Também revisar `docs/CONTRATO_BACKUP_RESTORE.md` (documento antigo — este
contrato o substitui para o fluxo Supabase).

---

## 6. Verificações executadas (produção, 2026-12-20)

- Migrações aplicadas no banco (6 lotes idempotentes) — colunas Drive zeradas,
  4 gatilhos ativos, 9 RPCs novas.
- Reconciliação retroativa: 7 notificações antigas órfãs resolvidas; permanecem
  APENAS as corretas (agendamentos ativos, pré-cadastros pendentes e as exclusões).
- Teste E2E real: agendamento de teste → `admin_complete_appointment_strict`
  (RPC oficial, inclui trava de conclusão antecipada) → notificação de atraso
  **auto-resolvida** (`is_read`, `resolved`, motivo automático, estados por usuário).
- `client_list_showcase_services_fast()` → 12 serviços ativos listados ao vivo.
- Agendador: gatilhos manuais `backup_run_now` + self-trigger
  `gatilho_backup_agendado()` (via pg_net) provam o ciclo completo no deploy novo.
