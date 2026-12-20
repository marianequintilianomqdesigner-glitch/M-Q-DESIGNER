import { getSupabaseClient } from '../lib/supabase';
import { fetchPublicClientExperienceConfig } from './clientExperienceService';
import {
  buildPreviewHelpCenterPayload,
  normalizeHelpCenterPayload,
  type HelpCenterPayload,
  type HelpCenterScope,
} from '../utils/helpCenter';

/**
 * Busca a Central de Ajuda filtrada pelo perfil via RPC única `get_help_center_topics(p_scope)`.
 * Em modo preview (sem Supabase) ou falha transitória, devolve o catálogo completo equivalente.
 */
export async function fetchHelpCenterTopics(
  scope: HelpCenterScope,
): Promise<HelpCenterPayload> {
  const supabase = getSupabaseClient();

  if (!supabase) {
    let loyaltyAuthorized = false;
    if (scope === 'client') {
      try {
        const exp = await fetchPublicClientExperienceConfig();
        loyaltyAuthorized = Boolean(exp.loyalty_config.is_authorized_for_clients);
      } catch {
        loyaltyAuthorized = false;
      }
    }
    return buildPreviewHelpCenterPayload(scope, loyaltyAuthorized);
  }

  try {
    const rpcScope = scope === 'login' ? 'login' : 'auto';
    const { data, error } = await supabase.rpc('get_help_center_topics', {
      p_scope: rpcScope,
    });

    if (!error && data && typeof data === 'object') {
      const normalized = normalizeHelpCenterPayload(data, scope);
      // Em preview local com Supabase conectado sem sessão (ex: ?previewRole=admin/client),
      // se o escopo pedido for 'admin' ou 'client' mas a RPC devolveu 'login' por falta de auth.uid(),
      // usa o preview correspondente ao perfil simulado sem vazar conteúdo errado.
      if (scope !== 'login' && normalized.scope === 'login') {
        let loyaltyAuthorized = false;
        if (scope === 'client') {
          try {
            const exp = await fetchPublicClientExperienceConfig();
            loyaltyAuthorized = Boolean(
              exp.loyalty_config.is_authorized_for_clients,
            );
          } catch {
            loyaltyAuthorized = false;
          }
        }
        return buildPreviewHelpCenterPayload(scope, loyaltyAuthorized);
      }
      if (normalized.topics.length > 0) {
        return normalized;
      }
    }
  } catch {
    // Fallback resiliente abaixo
  }

  let loyaltyAuthorized = false;
  if (scope === 'client') {
    try {
      const exp = await fetchPublicClientExperienceConfig();
      loyaltyAuthorized = Boolean(exp.loyalty_config.is_authorized_for_clients);
    } catch {
      loyaltyAuthorized = false;
    }
  }
  return buildPreviewHelpCenterPayload(scope, loyaltyAuthorized);
}
