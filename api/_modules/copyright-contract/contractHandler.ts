import { createClient } from '@supabase/supabase-js';
import {
  applyApiSecurityHeaders,
  isSameOriginMutation,
  readJsonBody,
  type ApiRequest,
  type ApiResponse,
} from '../../../server/lib/http.ts';

/**
 * Contrato de Direitos Autorais (CRT-MQ-2026-0001) — backend Vercel.
 *
 * Delegado pela rota administrativa existente `/api/admin/copyright`
 * (nenhuma rota direta nova; plano Hobby preservado). Todas as chamadas
 * usam o JWT da sessão do usuário logado, para que `auth.uid()` no banco
 * seja exatamente Mariane (owner) ou Weslei (developer ativo). O IP real
 * e o navegador são capturados aqui, no servidor, e gravados na trilha
 * imutável da assinatura.
 */

function readPublicAuthConfig(): { url: string; anonKey: string } | null {
  const url = (
    process.env.SUPABASE_URL ??
    process.env.VITE_SUPABASE_URL ??
    ''
  ).trim();
  const anonKey = (
    process.env.SUPABASE_ANON_KEY ??
    process.env.VITE_SUPABASE_ANON_KEY ??
    process.env.SUPABASE_PUBLISHABLE_KEY ??
    ''
  ).trim();
  if (!url || !anonKey) return null;
  return { url, anonKey };
}

function headerValue(
  req: ApiRequest,
  name: string,
): string | null {
  const headers = (req.headers ?? {}) as Record<
    string,
    string | string[] | undefined
  >;
  const raw = headers[name.toLowerCase()] ?? headers[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function extractBearerToken(req: ApiRequest): string | null {
  const authorization = headerValue(req, 'authorization');
  if (!authorization) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authorization);
  return match?.[1]?.trim() || null;
}

function extractClientIp(req: ApiRequest): string | null {
  const forwardedFor = headerValue(req, 'x-forwarded-for');
  if (forwardedFor) {
    const first = forwardedFor.split(',')[0]?.trim();
    if (first) return first;
  }
  return headerValue(req, 'x-real-ip');
}

function mapRpcErrorStatus(code: unknown): number {
  if (code === '42501') return 403;
  if (code === '22023') return 400;
  if (code === 'P0002') return 404;
  return 500;
}

export default async function copyrightContractHandler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Use POST para o contrato de direitos autorais.' });
    return;
  }

  if (!isSameOriginMutation(req)) {
    res.status(403).json({ error: 'Origem da requisição não autorizada. Envie o cabeçalho X-Requested-With: MQ-App.' });
    return;
  }

  const body = readJsonBody<Record<string, unknown>>(req);
  const action =
    typeof body.action === 'string' && body.action.trim()
      ? body.action.trim()
      : '';

  if (action !== 'copyright_contract_get' && action !== 'copyright_contract_sign') {
    res.status(400).json({ error: 'Ação de contrato inválida.' });
    return;
  }

  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Sessão necessária para acessar o contrato.' });
    return;
  }

  const config = readPublicAuthConfig();
  if (!config) {
    res.status(500).json({ error: 'Serviço indisponível no momento.' });
    return;
  }

  const supabase = createClient(config.url, config.anonKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
    global: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });

  if (action === 'copyright_contract_get') {
    const { data, error } = await supabase.rpc('admin_get_copyright_contract');
    if (error) {
      res.status(mapRpcErrorStatus((error as { code?: unknown }).code)).json({
        error: error.message || 'Não foi possível carregar o contrato.',
      });
      return;
    }
    res.status(200).json(data);
    return;
  }

  const signatureDataUrl =
    typeof body.signature_data_url === 'string' ? body.signature_data_url : null;
  if (!signatureDataUrl) {
    res.status(400).json({ error: 'Assinatura inválida. Redesene a assinatura e tente novamente.' });
    return;
  }

  const { data, error } = await supabase.rpc('admin_sign_copyright_contract', {
    p_signature_data_url: signatureDataUrl,
    p_accepted_terms: body.accepted_terms !== false,
    p_signer_ip: extractClientIp(req),
    p_signer_user_agent: headerValue(req, 'user-agent'),
  });

  if (error) {
    res.status(mapRpcErrorStatus((error as { code?: unknown }).code)).json({
      error: error.message || 'Não foi possível registrar sua assinatura no contrato.',
    });
    return;
  }

  res.status(200).json(data);
}
