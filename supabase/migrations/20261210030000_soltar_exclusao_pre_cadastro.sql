-- ============================================================================
-- Solta a exclusão de pré-cadastro quando a reserva já foi excluída
--
-- Problema:
--   appointments_pre_client_id_fkey usa ON DELETE SET NULL. Ao apagar um
--   pré-cadastro, o Postgres tenta zerar pre_registered_client_id na reserva.
--   Para reservas já excluídas (deleted_at preenchido) isso esbarrava em
--   appointments_client_identity_check, que exigia client_id ou
--   pre_registered_client_id em qualquer linha.
--
-- Correção:
--   A identidade continua obrigatória para toda reserva viva. A reserva já
--   excluída fica sem vínculo com o pré-cadastro apagado, porque o conteúdo
--   completo dela já está guardado em system_archives.
--
-- Idempotente: pode rodar mais de uma vez.
-- ============================================================================

alter table public.appointments
  drop constraint if exists appointments_client_identity_check;

alter table public.appointments
  add constraint appointments_client_identity_check
  check (
    client_id is not null
    or pre_registered_client_id is not null
    or deleted_at is not null
  );

comment on constraint appointments_client_identity_check on public.appointments is
  'Toda reserva viva precisa de client_id ou pre_registered_client_id. Reserva excluída pode ficar sem vínculo.';
