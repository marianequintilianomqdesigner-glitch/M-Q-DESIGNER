import { extractBearerToken } from '../../server/lib/adminAuth.ts';
import {
  applyApiSecurityHeaders,
  readJsonBody,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';

interface DeleteAccountBody {
  readonly reason?: string;
  readonly confirmation?: string;
}

function isSameOriginMutation(req: ApiRequest): boolean {
  const originHeader = req.headers?.origin;
  const hostHeader = req.headers?.['x-forwarded-host'] ?? req.headers?.host;
  const origin = Array.isArray(originHeader) ? originHeader[0] : originHeader;
  const host = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;
  if (!origin || !host) return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Serverless Function: POST /api/account/delete
 *
 * Exclusão definitiva de conta de cliente em conformidade com a LGPD:
 * 1. Valida o Bearer Token do Supabase Auth (identidade verificada no servidor).
 * 2. Bloqueia exclusão de contas administrativas/proprietária.
 * 3. Executa `archive_and_erase_client_account(user.id, reason)` no banco,
 *    gerando o dossiê anônimo em `system_archives` e apagando dados pessoais.
 * 4. Remove a conta definitivamente no Supabase Auth (`auth.admin.deleteUser`).
 */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  const method = (req.method ?? 'GET').toUpperCase();
  if (method !== 'POST' && method !== 'DELETE') {
    res.setHeader('Allow', 'POST, DELETE');
    res.status(405).json({ ok: false, error: 'Method Not Allowed' });
    return;
  }

  if (!isSameOriginMutation(req)) {
    res.status(403).json({
      ok: false,
      error: 'Origem da requisição não autorizada.',
    });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      ok: false,
      error: 'Serviço de banco de dados indisponível no servidor.',
    });
    return;
  }

  const authHeader = req.headers?.authorization;
  const rawHeader = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  const bearerToken = extractBearerToken(rawHeader);

  if (!bearerToken) {
    res.status(401).json({
      ok: false,
      error: 'Sessão inválida ou expirada. Faça login novamente para continuar.',
    });
    return;
  }

  const { data: authData, error: authErr } =
    await supabaseAdmin.auth.getUser(bearerToken);

  if (authErr || !authData?.user?.id) {
    res.status(401).json({
      ok: false,
      error: 'Não foi possível validar sua sessão. Entre novamente e tente de novo.',
    });
    return;
  }

  const userId = authData.user.id;

  const { data: profile, error: profileErr } = await supabaseAdmin
    .from('profiles')
    .select('id, role')
    .eq('id', userId)
    .maybeSingle();

  if (profileErr || !profile) {
    res.status(404).json({
      ok: false,
      code: 'not_found',
      error: 'Conta não encontrada.',
    });
    return;
  }

  if (profile.role === 'owner' || profile.role === 'admin') {
    res.status(403).json({
      ok: false,
      code: 'staff_protected',
      error:
        'Contas administrativas ou de proprietária não podem ser excluídas por este fluxo.',
    });
    return;
  }

  const body = readJsonBody<DeleteAccountBody>(req) ?? {};
  const sanitizedReason =
    typeof body.reason === 'string' && body.reason.trim().length > 0
      ? body.reason.trim().slice(0, 280)
      : 'Solicitação do próprio cliente (LGPD)';

  // 1. Gera dossiê anonimizado em system_archives e apaga dados pessoais no banco
  const { data: rpcRaw, error: rpcErr } = await supabaseAdmin.rpc(
    'archive_and_erase_client_account',
    {
      p_client_id: userId,
      p_reason: sanitizedReason,
    },
  );

  if (rpcErr) {
    console.error(
      '[account/delete] Erro ao executar archive_and_erase_client_account:',
      rpcErr.message,
    );
    res.status(500).json({
      ok: false,
      code: 'archive_failed',
      error: 'Não foi possível arquivar e apagar os dados da conta no momento.',
    });
    return;
  }

  const rpcPayload = asRecord(rpcRaw);
  if (rpcPayload.ok !== true) {
    const code =
      typeof rpcPayload.code === 'string' ? rpcPayload.code : 'erase_failed';
    const message =
      typeof rpcPayload.message === 'string'
        ? rpcPayload.message
        : 'Não foi possível concluir a exclusão da conta.';
    const status =
      code === 'forbidden' || code === 'owner_protected'
        ? 403
        : code === 'not_found'
          ? 404
          : 400;
    res.status(status).json({
      ok: false,
      code,
      error: message,
    });
    return;
  }

  // 2. Remove definitivamente o usuário do Supabase Auth
  const { error: deleteAuthErr } =
    await supabaseAdmin.auth.admin.deleteUser(userId);

  if (deleteAuthErr) {
    console.error(
      '[account/delete] Dados pessoais apagados, mas falha ao remover usuário no Auth:',
      deleteAuthErr.message,
    );
    res.status(200).json({
      ok: true,
      authDeleted: false,
      label:
        typeof rpcPayload.label === 'string' ? rpcPayload.label : undefined,
      archivedId:
        typeof rpcPayload.archived_id === 'string'
          ? rpcPayload.archived_id
          : undefined,
      appointmentsArchived:
        typeof rpcPayload.appointments_archived === 'number'
          ? rpcPayload.appointments_archived
          : 0,
      message:
        'Seus dados pessoais foram apagados e o histórico anonimizado com sucesso.',
    });
    return;
  }

  res.status(200).json({
    ok: true,
    authDeleted: true,
    label: typeof rpcPayload.label === 'string' ? rpcPayload.label : undefined,
    archivedId:
      typeof rpcPayload.archived_id === 'string'
        ? rpcPayload.archived_id
        : undefined,
    appointmentsArchived:
      typeof rpcPayload.appointments_archived === 'number'
        ? rpcPayload.appointments_archived
        : 0,
    message:
      'Conta excluída definitivamente e dados pessoais removidos conforme a LGPD.',
  });
}
