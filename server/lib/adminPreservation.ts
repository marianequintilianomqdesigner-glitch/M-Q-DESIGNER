import type { Json } from '../../src/types/database.ts';
import type { AdminSupabaseClient } from './supabaseAdmin.ts';

export type AdminPreservationOperation =
  | 'delete_pre_registered_client'
  | 'set_block_status'
  | 'ban_client';

export type AdminPreservationPayload = {
  readonly [key: string]: Json | undefined;
};

/**
 * Chama a ponte privada somente com o ator validado por requireAdminRole.
 * Não aceita ator do corpo da requisição nem expõe service_role ao navegador.
 */
export async function callAdminPreservationRpc(
  supabase: AdminSupabaseClient,
  actorId: string,
  operation: AdminPreservationOperation,
  payload: AdminPreservationPayload,
) {
  return supabase.rpc('mq_admin_rpc_with_actor', {
    p_actor_id: actorId,
    p_operation: operation,
    p_payload: payload,
  });
}
