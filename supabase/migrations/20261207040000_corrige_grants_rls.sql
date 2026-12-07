-- ============================================================================
-- M&Q DESIGNER — Correção de GRANTs para as políticas de RLS já existentes
--
-- Sintoma corrigido: políticas existiam, mas sem GRANT a role não conseguia
-- chegar à tabela, então operações legítimas falhavam com
-- "permission denied for table ..." em vez de funcionar sob RLS.
--
-- Replayável: apenas GRANT (idempotente).
-- ============================================================================

-- A cliente precisa ler e registrar o próprio consentimento LGPD quando a
-- gravação acontece direto pelo cliente Supabase (fallback do frontend).
grant select, insert on table public.consent_records to authenticated;

-- Staff (owner/admin) pode confirmar, concluir, cancelar ou excluir
-- agendamentos pela própria sessão autenticada, respeitando as políticas
-- appointments_update_staff / appointments_delete_staff.
grant update, delete on table public.appointments to authenticated;

-- Backend (service_role) lê a auditoria para relatórios administrativos.
grant select on table public.audit_logs to service_role;

-- Backend mantém horários de funcionamento e versões dos termos.
grant insert, update on table public.business_settings to service_role;
grant insert, update on table public.terms_versions to service_role;
