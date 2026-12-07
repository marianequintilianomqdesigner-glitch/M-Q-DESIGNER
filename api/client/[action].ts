import {
  extractBearerToken,
  extractRequestIp,
  hashClientIp,
} from '../../server/lib/adminAuth.ts';
import {
  formatCpf,
  formatPhone,
  isValidCpf,
  isValidEmail,
  isValidPhone,
  stripDigits,
  validatePasswordStrength,
} from '../../src/utils/validators.ts';
import {
  applyApiSecurityHeaders,
  readJsonBody,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';

interface SignupBody {
  fullName?: string;
  cpf?: string;
  phone?: string;
  email?: string;
  password?: string;
  termsVersionId?: string | null;
}

interface RecordConsentBody {
  termsVersionId?: string | null;
  consentGiven?: boolean;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Serverless Function (rota dinâmica): /api/client/[action]
 *
 * Ações atendidas, mantendo o mesmo limite de funções do plano Hobby:
 * - GET  config          -> URL e chave anon públicas do Supabase para o frontend.
 * - POST signup          -> cria a conta da cliente já com e-mail confirmado e
 *                           registra o consentimento LGPD no servidor.
 * - POST record-consent  -> registra o aceite LGPD do titular autenticado.
 */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res);

  const action = resolveAction(req);

  if (action === 'config') {
    handleConfig(req, res);
    return;
  }

  if (action === 'signup') {
    await handleSignup(req, res);
    return;
  }

  if (action === 'record-consent') {
    await handleRecordConsent(req, res);
    return;
  }

  res.status(404).json({ error: 'Ação não encontrada para este recurso.' });
}

function resolveAction(req: ApiRequest): string {
  const fromQuery = req.query?.action;
  if (typeof fromQuery === 'string' && fromQuery.trim().length > 0) {
    return fromQuery.trim();
  }

  if (req.url) {
    try {
      const parsed = new URL(req.url, 'http://localhost');
      const segments = parsed.pathname.split('/').filter(Boolean);
      return segments[segments.length - 1] ?? '';
    } catch {
      return '';
    }
  }

  return '';
}

function readPublicSupabaseConfig(): {
  readonly supabaseUrl: string;
  readonly supabaseAnonKey: string;
} {
  const supabaseUrl = (
    process.env.SUPABASE_URL ??
    process.env.VITE_SUPABASE_URL ??
    ''
  ).trim();
  const supabaseAnonKey = (
    process.env.SUPABASE_ANON_KEY ??
    process.env.VITE_SUPABASE_ANON_KEY ??
    process.env.SUPABASE_PUBLISHABLE_KEY ??
    ''
  ).trim();

  return { supabaseUrl, supabaseAnonKey };
}

function handleConfig(req: ApiRequest, res: ApiResponse): void {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ error: 'Método não permitido.' });
    return;
  }

  const config = readPublicSupabaseConfig();
  if (!config.supabaseUrl || !config.supabaseAnonKey) {
    res.status(503).json({
      ok: false,
      error: 'Servidor Supabase ainda não configurado.',
    });
    return;
  }

  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=300');
  res.status(200).json({
    ok: true,
    supabaseUrl: config.supabaseUrl,
    supabaseAnonKey: config.supabaseAnonKey,
  });
}

async function handleSignup(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Método não permitido.' });
    return;
  }

  const body = readJsonBody<SignupBody>(req);
  const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
  const rawCpf = typeof body.cpf === 'string' ? body.cpf : '';
  const rawPhone = typeof body.phone === 'string' ? body.phone : '';
  const email =
    typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';

  if (fullName.length < 3) {
    res.status(400).json({ error: 'Informe seu nome completo.' });
    return;
  }
  if (!isValidCpf(rawCpf)) {
    res.status(400).json({
      error: 'CPF inválido. Verifique os 11 dígitos e os dígitos verificadores.',
    });
    return;
  }
  if (!isValidPhone(rawPhone)) {
    res.status(400).json({
      error: 'Informe um telefone válido com DDD ou código internacional.',
    });
    return;
  }
  if (!isValidEmail(email)) {
    res.status(400).json({ error: 'Informe um endereço de e-mail válido.' });
    return;
  }

  const passwordCheck = validatePasswordStrength(password);
  if (!passwordCheck.valid) {
    res.status(400).json({ error: passwordCheck.reason ?? 'Senha inválida.' });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      error:
        'Serviço de cadastro indisponível: servidor Supabase não configurado.',
    });
    return;
  }

  const normalizedCpf = formatCpf(stripDigits(rawCpf));
  const normalizedPhone = formatPhone(rawPhone);

  const { data: cpfOwner } = await supabaseAdmin
    .from('profiles')
    .select('id')
    .eq('cpf', normalizedCpf)
    .maybeSingle();

  if (cpfOwner) {
    res.status(409).json({
      error:
        'Este CPF já possui cadastro. Use a opção Entrar ou recupere sua senha.',
    });
    return;
  }

  const { data: phoneOwner } = await supabaseAdmin
    .from('profiles')
    .select('id')
    .eq('phone', normalizedPhone)
    .maybeSingle();

  if (phoneOwner) {
    res.status(409).json({
      error:
        'Este telefone já possui cadastro. Use a opção Entrar ou recupere sua senha.',
    });
    return;
  }

  const { data: createdAuth, error: createUserError } =
    await supabaseAdmin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: {
        full_name: fullName,
        cpf: normalizedCpf,
        phone: normalizedPhone,
      },
      app_metadata: {
        role: 'client',
      },
    });

  if (createUserError || !createdAuth.user) {
    const message = (createUserError?.message ?? '').toLowerCase();
    const alreadyRegistered =
      message.includes('already') || message.includes('registered');
    const duplicated =
      message.includes('duplicate') || message.includes('unique');

    res.status(alreadyRegistered ? 409 : 500).json({
      error: alreadyRegistered
        ? 'Este e-mail já possui cadastro. Use a opção Entrar ou recupere sua senha.'
        : duplicated
          ? 'CPF, telefone ou e-mail já cadastrado nesta plataforma.'
          : 'Não foi possível concluir o cadastro. Verifique os dados e tente novamente.',
    });
    return;
  }

  const userId = createdAuth.user.id;

  // Garante a linha de perfil mesmo se o trigger handle_new_user não existir
  // em algum ambiente (idempotente).
  await supabaseAdmin.from('profiles').upsert(
    {
      id: userId,
      role: 'client',
      full_name: fullName,
      cpf: normalizedCpf,
      phone: normalizedPhone,
      email,
      is_active: true,
    },
    { onConflict: 'id' },
  );

  let termsVersionId: string | null = null;
  if (
    typeof body.termsVersionId === 'string' &&
    UUID_PATTERN.test(body.termsVersionId)
  ) {
    termsVersionId = body.termsVersionId;
  }

  if (!termsVersionId) {
    const { data: currentTerms } = await supabaseAdmin
      .from('terms_versions')
      .select('id')
      .eq('is_current', true)
      .order('published_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    termsVersionId = currentTerms?.id ?? null;
  }

  const { error: consentError } = await supabaseAdmin
    .from('consent_records')
    .insert({
      user_id: userId,
      terms_version_id: termsVersionId,
      consent_given: true,
      ip_hash: hashClientIp(extractRequestIp(req.headers ?? {})),
    });

  await supabaseAdmin.from('audit_logs').insert({
    user_id: userId,
    action: 'client_signup',
    resource: 'profiles',
    details: {
      terms_version_id: termsVersionId,
      consent_recorded: !consentError,
    },
    ip_address: extractRequestIp(req.headers ?? {}),
  });

  res.status(201).json({
    ok: true,
    userId,
    email,
    consentRecorded: !consentError,
  });
}

async function handleRecordConsent(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Método não permitido.' });
    return;
  }

  const accessToken = extractBearerToken(req.headers?.authorization);
  if (!accessToken) {
    res.status(401).json({
      error:
        'Sessão do titular não identificada para registro de consentimento.',
    });
    return;
  }

  const body = readJsonBody<RecordConsentBody>(req);
  if (body.consentGiven !== true) {
    res.status(400).json({
      error: 'O aceite explícito dos termos LGPD é obrigatório.',
    });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      error: 'Serviço de registro LGPD indisponível no servidor.',
    });
    return;
  }

  const { data: userData, error: userError } =
    await supabaseAdmin.auth.getUser(accessToken);

  if (userError || !userData.user) {
    res.status(401).json({
      error: 'Token de autenticação inválido ou expirado.',
    });
    return;
  }

  let resolvedTermsVersionId =
    typeof body.termsVersionId === 'string' &&
    body.termsVersionId.trim().length > 0
      ? body.termsVersionId.trim()
      : null;

  if (!resolvedTermsVersionId) {
    const { data: currentTerm } = await supabaseAdmin
      .from('terms_versions')
      .select('id')
      .eq('is_current', true)
      .order('published_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    resolvedTermsVersionId = currentTerm?.id ?? null;
  }

  const ipHash = hashClientIp(extractRequestIp(req.headers ?? {}));

  const { data: record, error: insertError } = await supabaseAdmin
    .from('consent_records')
    .insert({
      user_id: userData.user.id,
      terms_version_id: resolvedTermsVersionId,
      consent_given: true,
      ip_hash: ipHash,
    })
    .select('id, consented_at, terms_version_id')
    .single();

  if (insertError || !record) {
    res.status(500).json({
      error: 'Não foi possível persistir o registro de consentimento LGPD.',
    });
    return;
  }

  res.status(201).json({
    ok: true,
    consentId: record.id,
    consentedAt: record.consented_at,
    termsVersionId: record.terms_version_id,
  });
}
