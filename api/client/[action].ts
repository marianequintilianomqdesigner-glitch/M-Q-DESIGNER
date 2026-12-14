import {
  extractBearerToken,
  extractRequestIp,
  generateNumericOtp6,
  getAdminPortalSlug,
  getAppBaseUrl,
  hashClientIp,
  hashLoginCode,
  sha256Hex,
  timingSafeEqualHex,
} from '../../server/lib/adminAuth.ts';
import { buildSecurityAlertEmailHtml } from '../../server/lib/emailTemplates.ts';
import {
  isMailerConfigured,
  sendTransactionalEmail,
} from '../../server/lib/mailer.ts';
import {
  buildMaskedCpfHint,
  buildMaskedEmailHint,
  buildMaskedFirstNameHint,
  buildMaskedPhoneHint,
  extractFirstName,
  extractLast4Digits,
  isPendingPlaceholder,
  normalizeEmailAuthActionType,
  type EmailAuthActionType,
} from '../../src/utils/authCallback.ts';
import { syncAvailabilityPeriodsFromSettings } from '../../server/lib/availabilitySync.ts';
import { getCachedNormalizedSettingsRow } from '../../server/lib/settingsCache.ts';
import {
  businessSettingsRowToData,
  normalizeAppointmentDbRow,
  normalizeRenewalDbRow,
} from '../../server/lib/dbMappers.ts';
import {
  computeLoyaltyProgress,
  stripSensitiveFieldsDeep,
  validateClientReviewInput,
} from '../../src/utils/loyaltyPrivacy.ts';
import { buildPublicClientLoyaltyAndPromotions } from '../../src/utils/loyaltyCampaigns.ts';
import {
  loadClientReviewsMerged,
  loadLoyaltyConfig,
  loadLoyaltyRedemptions,
  loadPromotionalCampaigns,
  recordClientReviewFallback,
} from '../../server/lib/studioConfigStore.ts';
import {
  addMinutesToTime,
  canClientCancelAppointment,
  DEFAULT_BUSINESS_SETTINGS,
  derivePeriodFromTime,
  filterSlotsByBlocks,
  fitsWithinShiftSpans,
  generateAvailableSlots,
  getManausIsoDate,
  getManausMinutesNow,
  isValidIsoDate,
  normalizeTimeHHMM,
  rangesOverlap,
  timeToMinutes,
  type BlockedTimeRecord,
  type BusinessSettingsData,
} from '../../src/utils/scheduling.ts';
import { normalizeAllowedPeriods } from '../../src/utils/catalog.ts';
import {
  encodeClientPasswordForSupabase,
  formatCpf,
  formatPhone,
  isValidCpf,
  isValidEmail,
  isValidPhone,
  maskPhoneDisplay,
  stripDigits,
  validateClientPassword,
  validatePasswordStrength,
} from '../../src/utils/validators.ts';
import {
  buildAdminSendWhatsappLoginCodeMessage,
  buildAdminSendWhatsappLoginCodeUrl,
  buildClientRequestWhatsappLoginCodeUrl,
  extractSafeFirstName,
  maskEmailForWhatsapp,
  parseClientOtpIdentifier,
  WHATSAPP_OTP_LENGTH,
  WHATSAPP_OTP_TTL_MINUTES,
} from '../../src/utils/whatsappOtp.ts';
import { normalizeWhatsappPhone } from '../../src/utils/whatsapp.ts';
import {
  applyApiSecurityHeaders,
  readJsonBody,
  readQueryParam,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import { sendSignupConfirmationEmail } from '../../server/lib/confirmEmail.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';

interface SignupBody {
  fullName?: string;
  cpf?: string;
  phone?: string;
  email?: string;
  password?: string;
  termsVersionId?: string | null;
  lgpdAccepted?: boolean;
  privacyAccepted?: boolean;
  lgpdDocumentId?: string | null;
  privacyDocumentId?: string | null;
}

interface RecordConsentBody {
  termsVersionId?: string | null;
  consentGiven?: boolean;
  lgpdAccepted?: boolean;
  privacyAccepted?: boolean;
  lgpdDocumentId?: string | null;
  privacyDocumentId?: string | null;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type EnginePayload = Record<string, unknown>;

/** Normaliza o jsonb devolvido pelas RPCs do motor de agendamentos. */
function toEnginePayload(value: unknown): EnginePayload {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as EnginePayload)
    : {};
}

/** Traduz o `code` de create_appointment para HTTP + mensagem em pt-BR. */
function mapBookingFailure(code: unknown): { status: number; message: string } {
  switch (code) {
    case 'slot_taken':
      return {
        status: 409,
        message:
          'Este horário acabou de ser reservado. Escolha outro horário disponível.',
      };
    case 'blocked':
      return { status: 409, message: 'Este horário está bloqueado na agenda.' };
    case 'outside_availability':
      return {
        status: 409,
        message:
          'Horário fora dos períodos de atendimento. Escolha outro horário.',
      };
    case 'service_not_found':
      return { status: 404, message: 'Serviço indisponível ou não encontrado.' };
    case 'past_time':
      return { status: 400, message: 'Escolha um horário futuro para hoje.' };
    case 'invalid_date':
      return { status: 400, message: 'Escolha uma data atual ou futura válida.' };
    case 'invalid_time':
      return { status: 400, message: 'Horário inválido para este serviço.' };
    case 'forbidden':
      return {
        status: 403,
        message: 'Você só pode agendar para a própria conta.',
      };
    case 'not_eligible':
      return {
        status: 400,
        message: 'Esta reserva não está elegível para reagendamento pela fila.',
      };
    case 'already_rebooked':
      return {
        status: 409,
        message: 'Já existe uma nova reserva vinculada a este horário perdido.',
      };
    default:
      return {
        status: 400,
        message: 'Não foi possível concluir sua reserva. Tente novamente.',
      };
  }
}

// Projeção segura padronizada via server/lib/dbMappers.ts (`normalizeAppointmentDbRow`).

function cleanEnvValue(raw: string | undefined): string {
  if (!raw) return '';
  return raw.trim().replace(/^["']+|["']+$/g, '').trim();
}

function readPublicVapidKeyFromEnv(): string {
  return cleanEnvValue(
    process.env.VAPID_PUBLIC_KEY ??
      process.env.VITE_VAPID_PUBLIC_KEY ??
      process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ??
      process.env.PUBLIC_VAPID_KEY ??
      process.env.WEB_PUSH_PUBLIC_KEY,
  );
}

/**
 * Traduz o `code` de cancel_appointment_with_deadline_check.
 * `deadline_expired` mantém 400 (comportamento anterior da API) e sinaliza a
 * fila de reagendamento em `suggestQueue`.
 */
function mapCancelFailure(code: unknown): { status: number; message: string } {
  switch (code) {
    case 'not_found':
      return { status: 404, message: 'Reserva não encontrada.' };
    case 'forbidden':
      return {
        status: 403,
        message: 'Esta reserva não pertence à sua conta.',
      };
    case 'invalid_status':
      return {
        status: 400,
        message: 'Esta reserva já foi cancelada ou reagendada.',
      };
    default:
      return { status: 400, message: 'Não é possível cancelar esta reserva.' };
  }
}

/**
 * Serverless Function (rota dinâmica): /api/client/[action]
 *
 * Ações atendidas, mantendo o mesmo limite de funções do plano Hobby:
 * - GET  config          -> URL e chave anon públicas do Supabase para o frontend.
 * - POST signup          -> cria a conta da cliente já com e-mail confirmado e
 *                           registra o consentimento LGPD no servidor.
 * - POST record-consent  -> registra o aceite LGPD do titular autenticado.
 * - GET  availability    -> retorna horários ocupados (sem PII) e regras de agenda.
 * - GET/POST/PATCH appointments -> consulta, cria e cancela reservas da própria cliente.
 */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  try {
    await handleClientAction(req, res);
  } catch (err) {
    console.error('[api/client] Erro interno não tratado:', err);
    applyApiSecurityHeaders(res);
    res.status(500).json({
      error: 'Não foi possível concluir a solicitação no servidor. Tente novamente.',
    });
  }
}

async function handleClientAction(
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

  if (action === 'resend-confirmation') {
    await handleResendConfirmation(req, res);
    return;
  }

  if (action === 'whatsapp-otp') {
    await handleClientWhatsappOtp(req, res);
    return;
  }

  if (action === 'whatsapp-verification') {
    await handleClientWhatsappVerification(req, res);
    return;
  }

  if (action === 'record-consent') {
    await handleRecordConsent(req, res);
    return;
  }

  if (action === 'availability') {
    await handleAvailability(req, res);
    return;
  }

  if (action === 'appointments') {
    await handleClientAppointments(req, res);
    return;
  }

  if (action === 'sync-overdue') {
    await handleSyncOverdue(req, res);
    return;
  }

  if (action === 'security-challenge') {
    await handleSecurityChallenge(req, res);
    return;
  }

  if (action === 'complete-auth-action') {
    await handleCompleteAuthAction(req, res);
    return;
  }

  if (action === 'payments') {
    await handleClientPayments(req, res);
    return;
  }

  if (action === 'loyalty') {
    await handleClientLoyalty(req, res);
    return;
  }

  if (action === 'privacy-export') {
    await handleClientPrivacyExport(req, res);
    return;
  }

  if (action === 'direct-messages') {
    await handleClientDirectMessages(req, res);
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
  const vapidPublicKey = readPublicVapidKeyFromEnv();

  if (!config.supabaseUrl || !config.supabaseAnonKey) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
      ok: false,
      configured: false,
      supabaseUrl: null,
      supabaseAnonKey: null,
      vapidPublicKey: vapidPublicKey || null,
    });
    return;
  }

  // Nunca armazena em cache uma resposta sem chave VAPID (evita cache obsoleto após configurar env var)
  res.setHeader(
    'Cache-Control',
    vapidPublicKey ? 'public, max-age=60, s-maxage=60' : 'no-store',
  );
  res.status(200).json({
    ok: true,
    configured: true,
    supabaseUrl: config.supabaseUrl,
    supabaseAnonKey: config.supabaseAnonKey,
    vapidPublicKey: vapidPublicKey || null,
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

  const passwordCheck = validateClientPassword(password);
  if (!passwordCheck.valid) {
    res.status(400).json({ error: passwordCheck.reason ?? 'Senha inválida.' });
    return;
  }
  const supabaseAuthPassword = encodeClientPasswordForSupabase(password);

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

  // Guarda inteligente de identidade (banidos, bloqueados ou já cadastrados)
  const { data: identityCheckRaw } = await supabaseAdmin.rpc(
    'check_identity_access',
    {
      p_mode: 'signup',
      p_email: email,
      p_cpf: normalizedCpf,
      p_phone: normalizedPhone,
    },
  );
  const identityCheck = toEnginePayload(identityCheckRaw);
  if (identityCheck.allowed === false) {
    const status = String(identityCheck.status ?? 'already_exists');
    const httpCode = status === 'already_exists' ? 409 : 403;
    res.status(httpCode).json({
      error:
        status === 'banned'
          ? 'Não é possível realizar cadastro com os dados informados.'
          : status === 'blocked_temporary' || status === 'blocked_indefinite'
            ? 'Estes dados possuem uma conta com restrição ativa.'
            : 'Já existe uma conta cadastrada com este e-mail, CPF ou telefone.',
      restriction: identityCheck,
    });
    return;
  }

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
      password: supabaseAuthPassword,
      // A conta nasce PENDENTE: a cliente só entra depois de confirmar o e-mail.
      email_confirm: false,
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

  const ipHashValue = hashClientIp(extractRequestIp(req.headers ?? {}));
  const { data: legalDocs } = await supabaseAdmin
    .from('legal_documents')
    .select('id, doc_type')
    .eq('is_current', true);

  const lgpdDocId =
    (typeof body.lgpdDocumentId === 'string' && UUID_PATTERN.test(body.lgpdDocumentId)
      ? body.lgpdDocumentId
      : null) ??
    legalDocs?.find((d) => d.doc_type === 'lgpd_terms')?.id ??
    null;
  const privacyDocId =
    (typeof body.privacyDocumentId === 'string' &&
    UUID_PATTERN.test(body.privacyDocumentId)
      ? body.privacyDocumentId
      : null) ??
    legalDocs?.find((d) => d.doc_type === 'privacy_policy')?.id ??
    null;

  const { error: consentError } = await supabaseAdmin
    .from('consent_records')
    .insert([
      {
        user_id: userId,
        terms_version_id: termsVersionId,
        doc_type: 'lgpd_terms',
        legal_document_id: lgpdDocId,
        consent_given: true,
        ip_hash: ipHashValue,
      },
      {
        user_id: userId,
        terms_version_id: termsVersionId,
        doc_type: 'privacy_policy',
        legal_document_id: privacyDocId,
        consent_given: true,
        ip_hash: ipHashValue,
      },
    ]);

  await supabaseAdmin.from('audit_logs').insert({
    user_id: userId,
    action: 'client_signup',
    resource: 'profiles',
    details: {
      terms_version_id: termsVersionId,
      consent_recorded: !consentError,
      email_confirmed: false,
    },
    ip_address: extractRequestIp(req.headers ?? {}),
  });

  // Quem entrega a mensagem é o Supabase Auth (SMTP do projeto), e não o
  // nodemailer: assim o cadastro funciona sem depender do SMTP da Vercel.
  const confirmation = await sendSignupConfirmationEmail(email);

  await supabaseAdmin.from('audit_logs').insert({
    user_id: userId,
    action: confirmation.ok
      ? 'client_signup_confirmation_sent'
      : 'client_signup_confirmation_failed',
    resource: 'auth',
    details: { email_confirmation_sent: confirmation.ok },
    ip_address: extractRequestIp(req.headers ?? {}),
  });

  res.status(201).json({
    ok: true,
    userId,
    email,
    consentRecorded: !consentError,
    emailConfirmationRequired: true,
    emailConfirmationSent: confirmation.ok,
    message: confirmation.ok
      ? 'Cadastro criado. Confirme o e-mail para ativar o acesso.'
      : 'Cadastro criado, mas o e-mail de confirmação não pôde ser enviado agora. Use a opção de reenvio em alguns instantes.',
  });
}

async function handleResendConfirmation(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Método não permitido.' });
    return;
  }

  const body = readJsonBody<{ email?: string }>(req);
  const email =
    typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';

  if (!isValidEmail(email)) {
    res.status(400).json({ error: 'Informe o e-mail utilizado no cadastro.' });
    return;
  }

  const result = await sendSignupConfirmationEmail(email);

  if (!result.ok) {
    res.status(503).json({
      ok: false,
      error:
        'Não foi possível reenviar o e-mail de confirmação agora. Tente novamente em alguns instantes.',
    });
    return;
  }

  res.status(200).json({
    ok: true,
    message:
      'Se existir uma conta pendente para este e-mail, enviamos um novo código de confirmação.',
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

async function loadNormalizedSettings(): Promise<BusinessSettingsData> {
  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    return DEFAULT_BUSINESS_SETTINGS;
  }

  const normalized = await getCachedNormalizedSettingsRow(supabaseAdmin);
  return businessSettingsRowToData(normalized);
}

/**
 * POST /api/client/sync-overdue
 * Aciona a RPC `sync_overdue_appointments` de forma gratuita e segura sempre que
 * a agenda do cliente ou da administradora é aberta ou a cada 60s com aba ativa.
 */
async function handleSyncOverdue(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  if ((req.method ?? 'GET').toUpperCase() !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Método não permitido.' });
    return;
  }

  const accessToken = extractBearerToken(req.headers?.authorization);
  if (!accessToken) {
    res.status(401).json({ error: 'Sessão não autenticada.' });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(200).json({ ok: true, suspendedCount: 0 });
    return;
  }

  const { data: userData, error: userError } =
    await supabaseAdmin.auth.getUser(accessToken);
  if (userError || !userData.user) {
    res.status(401).json({ error: 'Sessão inválida ou expirada.' });
    return;
  }

  // Status de agendamentos são controlados manualmente pela administradora;
  // nunca altera status automaticamente em segundo plano.
  res.status(200).json({ ok: true, suspendedCount: 0, manualOnly: true });
}

/**
 * GET /api/client/availability?date=YYYY-MM-DD[&serviceId=<uuid>]
 * Quando `serviceId` é informado, aciona diretamente a RPC `get_available_slots`
 * (que considera turnos ativos, bloqueios, buffer e reservas ativas).
 * Mantém também `occupied` (sem PII) e `settings` para compatibilidade.
 */
async function handleAvailability(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ error: 'Método não permitido.' });
    return;
  }

  const date = readQueryParam(req, 'date').trim();
  const serviceId = readQueryParam(req, 'serviceId').trim();
  if (!isValidIsoDate(date)) {
    res.status(400).json({ error: 'Informe uma data válida no formato AAAA-MM-DD.' });
    return;
  }

  const settings = await loadNormalizedSettings();
  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(200).json({ ok: true, date, settings, occupied: [], slots: [] });
    return;
  }

  if (serviceId && UUID_PATTERN.test(serviceId)) {
    // Garante que `availability_periods` (Manhã, Tarde e Noite) reflita exatamente `business_settings`
    await syncAvailabilityPeriodsFromSettings(
      supabaseAdmin,
      settings,
    ).catch(() => ({ synced: false, updatedPeriods: [] }));

    // Cálculo determinístico em America/Manaus (UTC-4): garante suporte imediato a
    // intervalo 0 min (encaixe consecutivo), múltiplos agendamentos da mesma cliente
    // no mesmo dia em horários diferentes e ocupação estrita por status ativos.
    const [{ data: svcRow }, { data: aptRows }, { data: blockRows }] =
      await Promise.all([
        supabaseAdmin
          .from('services')
          .select('duration_minutes, buffer_minutes, allowed_periods, is_published')
          .eq('id', serviceId)
          .maybeSingle(),
        supabaseAdmin
          .from('appointments')
          .select('start_time, end_time')
          .eq('scheduled_date', date)
          .in('status', ['pending', 'confirmed', 'in_progress']),
        supabaseAdmin
          .from('blocked_times')
          .select(
            'id, block_type, start_date, end_date, period_name, start_time, end_time, reason',
          )
          .lte('start_date', date)
          .gte('end_date', date),
      ]);

    if (!svcRow || svcRow.is_published === false) {
      res.status(404).json({
        error: 'Serviço não encontrado ou indisponível para agendamento.',
      });
      return;
    }

    const todayManaus = getManausIsoDate();
    const minStartMinutes =
      date === todayManaus ? getManausMinutesNow() : undefined;

    const effectiveBuffer =
      settings.slotIntervalMinutes === 0
        ? 0
        : Number(svcRow.buffer_minutes ?? 0);

    const occupiedList = (aptRows ?? []).map((r) => ({
      startTime:
        normalizeTimeHHMM(r.start_time) ?? String(r.start_time).slice(0, 5),
      endTime:
        normalizeTimeHHMM(r.end_time) ?? String(r.end_time).slice(0, 5),
    }));

    const rawSlots = generateAvailableSlots({
      settings,
      durationMinutes: Number(svcRow.duration_minutes) || 60,
      bufferMinutes: effectiveBuffer,
      allowedPeriods: normalizeAllowedPeriods(svcRow.allowed_periods),
      occupied: occupiedList,
      minStartMinutes,
    });

    const mappedBlocks: BlockedTimeRecord[] = (blockRows ?? []).map((b) => ({
      id: b.id,
      blockType: b.block_type,
      startDate: b.start_date,
      endDate: b.end_date,
      periodName: b.period_name,
      startTime: normalizeTimeHHMM(b.start_time),
      endTime: normalizeTimeHHMM(b.end_time),
      reason: b.reason ?? '',
    }));

    const slots = filterSlotsByBlocks(rawSlots, date, mappedBlocks);
    res.status(200).json({ ok: true, date, settings, slots, occupied: occupiedList });
    return;
  }

  const { data: rows, error } = await supabaseAdmin
    .from('appointments')
    .select('start_time, end_time')
    .eq('scheduled_date', date)
    .in('status', ['pending', 'confirmed', 'in_progress']);

  if (error) {
    res.status(500).json({ error: 'Não foi possível consultar a disponibilidade desta data.' });
    return;
  }

  const occupied = (rows ?? []).map((row) => ({
    startTime: normalizeTimeHHMM(row.start_time) ?? row.start_time.slice(0, 5),
    endTime: normalizeTimeHHMM(row.end_time) ?? row.end_time.slice(0, 5),
  }));

  res.status(200).json({ ok: true, date, settings, occupied });
}

interface CreateClientAppointmentBody {
  serviceId?: string;
  scheduledDate?: string;
  startTime?: string;
  notes?: string;
}

interface PatchClientAppointmentBody {
  action?: string;
  appointmentId?: string;
  cancellationReason?: string;
  serviceId?: string;
  scheduledDate?: string;
  startTime?: string;
  notes?: string;
}

/**
 * GET / POST / PATCH /api/client/appointments
 * Estritamente autenticado via Supabase Bearer JWT e isolado ao client_id === user.id.
 */
async function handleClientAppointments(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  const method = (req.method ?? 'GET').toUpperCase();
  if (!['GET', 'POST', 'PATCH'].includes(method)) {
    res.setHeader('Allow', 'GET, POST, PATCH');
    res.status(405).json({ error: 'Método não permitido.' });
    return;
  }

  const accessToken = extractBearerToken(req.headers?.authorization);
  if (!accessToken) {
    res.status(401).json({ error: 'Faça login para gerenciar suas reservas.' });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({ error: 'Serviço de agendamentos indisponível no servidor.' });
    return;
  }

  const { data: userData, error: userError } =
    await supabaseAdmin.auth.getUser(accessToken);

  if (userError || !userData.user) {
    res.status(401).json({ error: 'Sessão inválida ou expirada. Entre novamente.' });
    return;
  }

  const userId = userData.user.id;
  const settings = await loadNormalizedSettings();
  const ipHash = hashClientIp(extractRequestIp(req.headers ?? {}));

  // GET: lista somente as reservas da cliente autenticada + eventuais solicitações de renovação
  if (method === 'GET') {
    const [appointmentsRes, renewalsRes, pendingPaymentsRes] = await Promise.all([
      supabaseAdmin
        .from('appointments')
        .select('*')
        .eq('client_id', userId)
        .order('scheduled_date', { ascending: false })
        .order('start_time', { ascending: false })
        .limit(150),
      supabaseAdmin
        .from('appointment_renewal_requests')
        .select('*')
        .eq('client_id', userId)
        .order('created_at', { ascending: false })
        .limit(60),
      supabaseAdmin
        .from('payments')
        .select('appointment_id, amount_pending, due_date, status')
        .eq('client_id', userId)
        .eq('status', 'pending')
        .gt('amount_pending', 0)
        .not('appointment_id', 'is', null)
        .limit(100),
    ]);

    if (appointmentsRes.error) {
      console.error(
        '[client/appointments] Erro ao consultar reservas:',
        appointmentsRes.error.message,
      );
      res.status(500).json({ error: 'Falha ao carregar suas reservas.' });
      return;
    }

    const normalizedRenewals = renewalsRes.error
      ? []
      : (renewalsRes.data ?? []).map((r) =>
          normalizeRenewalDbRow(r as Record<string, unknown>),
        );

    const renewalByAppointment = new Map(
      normalizedRenewals.map((r) => [r.appointment_id, r]),
    );
    const pendingPaymentByAppointment = new Map<
      string,
      { dueDate: string | null; amountPending: number }
    >();
    if (!pendingPaymentsRes.error) {
      for (const p of pendingPaymentsRes.data ?? []) {
        if (!p.appointment_id) continue;
        const prev = pendingPaymentByAppointment.get(p.appointment_id);
        const amt = Number(p.amount_pending) || 0;
        const due = typeof p.due_date === 'string' ? p.due_date.slice(0, 10) : null;
        pendingPaymentByAppointment.set(p.appointment_id, {
          dueDate: due ?? prev?.dueDate ?? null,
          amountPending: (prev?.amountPending ?? 0) + amt,
        });
      }
    }
    const enriched = (appointmentsRes.data ?? []).map((rawRow) => {
      const row = normalizeAppointmentDbRow(rawRow as Record<string, unknown>);
      const pendingPay = pendingPaymentByAppointment.get(row.id);
      return {
        ...row,
        payment_due_date: row.payment_due_date ?? pendingPay?.dueDate ?? null,
        payment_pending_amount:
          row.payment_pending_amount > 0
            ? row.payment_pending_amount
            : pendingPay?.amountPending ?? 0,
        renewal_request: renewalByAppointment.get(row.id) ?? null,
      };
    });

    res.status(200).json({
      ok: true,
      appointments: enriched,
      settings,
    });
    return;
  }

  // POST: cria reserva com preço e duração autoritativos vindos do catálogo no servidor.
  // Se houver agendamento suspenso pendente para a cliente, utiliza `client_book_replacing_suspended`
  // para cancelar automaticamente o suspenso (`cancelled_after_suspension`).
  if (method === 'POST') {
    const body = readJsonBody<CreateClientAppointmentBody>(req);
    const serviceId = typeof body.serviceId === 'string' ? body.serviceId.trim() : '';
    const scheduledDate =
      typeof body.scheduledDate === 'string' ? body.scheduledDate.trim() : '';
    const startTime = normalizeTimeHHMM(
      typeof body.startTime === 'string' ? body.startTime : '',
    );
    const notes =
      typeof body.notes === 'string' ? body.notes.trim().slice(0, 400) : '';

    if (!UUID_PATTERN.test(serviceId)) {
      res.status(400).json({ error: 'Selecione um serviço válido para agendar.' });
      return;
    }
    if (!isValidIsoDate(scheduledDate) || scheduledDate < getManausIsoDate()) {
      res.status(400).json({ error: 'Escolha uma data atual ou futura válida.' });
      return;
    }
    if (!startTime) {
      res.status(400).json({ error: 'Escolha um horário válido para o atendimento.' });
      return;
    }

    // Garante que os turnos ativos (incluindo Noite) estejam sincronizados antes da RPC
    await syncAvailabilityPeriodsFromSettings(supabaseAdmin, settings).catch(
      () => undefined,
    );

    const { data: suspendedRows } = await supabaseAdmin
      .from('appointments')
      .select('id')
      .eq('client_id', userId)
      .eq('status', 'suspended')
      .limit(1);

    const hasSuspended = Boolean(suspendedRows && suspendedRows.length > 0);

    let bookingResult: unknown = null;
    let bookingError: { message?: string } | null = null;

    if (hasSuspended) {
      const replacingCall = await supabaseAdmin.rpc(
        'client_book_replacing_suspended',
        {
          p_client_id: userId,
          p_service_id: serviceId,
          p_appointment_date: scheduledDate,
          p_start_time: startTime,
          p_notes: notes || null,
        },
      );
      bookingResult = replacingCall.data;
      bookingError = replacingCall.error;
    } else {
      const standardCall = await supabaseAdmin.rpc('create_appointment', {
        p_client_id: userId,
        p_service_id: serviceId,
        p_appointment_date: scheduledDate,
        p_start_time: startTime,
        p_notes: notes || null,
      });
      bookingResult = standardCall.data;
      bookingError = standardCall.error;
    }

    let result = bookingError ? { ok: false, code: 'rpc_error' } : toEnginePayload(bookingResult);

    // Resiliência autoritativa em America/Manaus + intervalo 0 min + turnos contínuos:
    // Se a RPC legada do banco ainda usar America/Sao_Paulo, buffer fixo ou rejeitar
    // agendamentos que atravessam dois turnos contínuos (ex.: Manhã 12:50 -> Tarde 12:50),
    // validamos estritamente turnos contínuos, bloqueios e sobreposição real de horários ativos.
    if (
      !hasSuspended &&
      result.ok !== true &&
      (result.code === 'slot_taken' ||
        result.code === 'past_time' ||
        result.code === 'outside_availability' ||
        result.code === 'period_not_allowed' ||
        result.code === 'rpc_error' ||
        result.code === 'forbidden')
    ) {
      const [{ data: svcRow }, { data: aptRows }, { data: blockRows }] =
        await Promise.all([
          supabaseAdmin
            .from('services')
            .select('id, name, price, duration_minutes, buffer_minutes, allowed_periods, is_published')
            .eq('id', serviceId)
            .maybeSingle(),
          supabaseAdmin
            .from('appointments')
            .select('start_time, end_time')
            .eq('scheduled_date', scheduledDate)
            .in('status', ['pending', 'confirmed', 'in_progress']),
          supabaseAdmin
            .from('blocked_times')
            .select('id, block_type, start_date, end_date, period_name, start_time, end_time, reason')
            .lte('start_date', scheduledDate)
            .gte('end_date', scheduledDate),
        ]);

      if (svcRow && svcRow.is_published !== false) {
        const duration = Math.max(15, Number(svcRow.duration_minutes) || 60);
        const startMin = timeToMinutes(startTime);
        const endTimeCalc = addMinutesToTime(startTime, duration);
        const endMin = timeToMinutes(endTimeCalc);
        const isPastManaus =
          scheduledDate < getManausIsoDate() ||
          (scheduledDate === getManausIsoDate() && startMin < getManausMinutesNow());
        const allowed = normalizeAllowedPeriods(svcRow.allowed_periods);
        const shiftMatch = fitsWithinShiftSpans(settings, startMin, endMin, allowed);
        const effectiveBuffer =
          settings.slotIntervalMinutes === 0 ? 0 : Math.max(0, Number(svcRow.buffer_minutes ?? 0));
        const hasRealOverlap = (aptRows ?? []).some((row) => {
          const aStart = timeToMinutes(String(row.start_time).slice(0, 5));
          const aEnd = timeToMinutes(String(row.end_time).slice(0, 5));
          if (aStart < 0 || aEnd <= aStart) return false;
          return rangesOverlap(startMin, endMin + effectiveBuffer, aStart, aEnd + effectiveBuffer);
        });
        const mappedBlocks: BlockedTimeRecord[] = (blockRows ?? []).map((b) => ({
          id: b.id,
          blockType: b.block_type,
          startDate: b.start_date,
          endDate: b.end_date,
          periodName: b.period_name,
          startTime: normalizeTimeHHMM(b.start_time),
          endTime: normalizeTimeHHMM(b.end_time),
          reason: b.reason ?? '',
        }));
        const slotAfterBlocks = filterSlotsByBlocks(
          shiftMatch.fits
            ? [
                {
                  startTime,
                  endTime: endTimeCalc,
                  period: shiftMatch.startPeriod,
                  spannedPeriods: shiftMatch.spannedPeriods,
                },
              ]
            : [],
          scheduledDate,
          mappedBlocks,
        );

        if (!isPastManaus && shiftMatch.fits && !hasRealOverlap && slotAfterBlocks.length === 1) {
          const fallbackCode = `MQ-${getManausIsoDate().replace(/-/g, '').slice(2)}-${Math.random()
            .toString(36)
            .slice(2, 10)
            .toUpperCase()}`;
          const { data: insertedFallback, error: insertFallbackErr } =
            await supabaseAdmin
              .from('appointments')
              .insert({
                client_id: userId,
                service_id: svcRow.id,
                service_name: svcRow.name,
                price: Number(svcRow.price ?? 0),
                price_snapshot: Number(svcRow.price ?? 0),
                duration_minutes: duration,
                scheduled_date: scheduledDate,
                appointment_date: scheduledDate,
                start_time: startTime,
                end_time: endTimeCalc,
                period: shiftMatch.startPeriod ?? derivePeriodFromTime(startTime),
                status: 'confirmed',
                booking_origin: 'standard',
                booking_code: fallbackCode,
                notes: notes || null,
              })
              .select('id')
              .maybeSingle();

          if (!insertFallbackErr && insertedFallback?.id) {
            result = { ok: true, code: 'created', appointment_id: insertedFallback.id };
            bookingError = null;
          }
        }
      }
    }

    if (bookingError) {
      res.status(500).json({
        error: 'Não foi possível concluir sua reserva. Tente novamente.',
      });
      return;
    }

    if (result.ok !== true) {
      const failure = mapBookingFailure(result.code);
      res.status(failure.status).json({
        ok: false,
        code: result.code ?? 'unknown',
        error: failure.message,
      });
      return;
    }

    const appointmentId =
      typeof result.appointment_id === 'string' ? result.appointment_id : '';

    const { data: createdRaw, error: fetchError } = await supabaseAdmin
      .from('appointments')
      .select('*')
      .eq('id', appointmentId)
      .maybeSingle();

    if (fetchError || !createdRaw) {
      res.status(500).json({
        error: 'Reserva criada, mas não foi possível carregá-la agora.',
      });
      return;
    }

    const created = normalizeAppointmentDbRow(
      createdRaw as Record<string, unknown>,
    );

    await supabaseAdmin.from('audit_logs').insert({
      user_id: userId,
      action: 'client_appointment_created',
      resource: 'appointments',
      details: {
        appointment_id: created.id,
        service_id: serviceId,
        scheduled_date: scheduledDate,
        start_time: startTime,
        booking_code:
          typeof result.booking_code === 'string'
            ? result.booking_code
            : null,
      },
      ip_address: ipHash,
    });

    res.status(201).json({
      ok: true,
      appointment: created,
      bookingCode: result.booking_code ?? created.booking_code ?? null,
    });
    return;
  }

  // PATCH: cancelamento (Fluxo 2 / detecção Fluxo 4), reagendamento no prazo (Fluxo 3)
  // ou nova reserva pela fila de prazo perdido (Fluxo 4)
  const body = readJsonBody<PatchClientAppointmentBody>(req);
  const patchAction =
    typeof body.action === 'string' ? body.action.trim().toLowerCase() : 'cancel';
  const appointmentId =
    typeof body.appointmentId === 'string' ? body.appointmentId.trim() : '';

  if (!UUID_PATTERN.test(appointmentId)) {
    res.status(400).json({ error: 'Identificador de reserva inválido.' });
    return;
  }

  // MÓDULO 2: Solicitação de renovação para agendamento suspenso por atraso
  if (patchAction === 'request-renewal') {
    const justification =
      typeof (body as Record<string, unknown>).justification === 'string'
        ? String((body as Record<string, unknown>).justification).trim().slice(0, 400)
        : '';

    const { data: owned } = await supabaseAdmin
      .from('appointments')
      .select('id, status')
      .eq('id', appointmentId)
      .eq('client_id', userId)
      .maybeSingle();

    if (!owned) {
      res.status(404).json({ error: 'Reserva não encontrada para sua conta.' });
      return;
    }

    const { data: renewalResult, error: renewalErr } = await supabaseAdmin.rpc(
      'request_suspended_renewal',
      {
        p_appointment_id: appointmentId,
        p_justification: justification || null,
      },
    );

    const payload = renewalErr ? { ok: false, code: 'rpc_error' } : toEnginePayload(renewalResult);

    // Fallback seguro quando a RPC rejeita service_role (auth.uid() nulo no Postgres)
    if (renewalErr || payload.code === 'forbidden' || payload.code === 'rpc_error') {
      if (owned.status !== 'suspended') {
        res.status(400).json({
          ok: false,
          code: 'invalid_status',
          error: 'Esta reserva não está suspensa para solicitar renovação.',
        });
        return;
      }

      const { data: existingPendingRenewal } = await supabaseAdmin
        .from('appointment_renewal_requests')
        .select('id')
        .eq('appointment_id', appointmentId)
        .eq('status', 'pending')
        .limit(1)
        .maybeSingle();

      if (existingPendingRenewal) {
        res.status(409).json({
          ok: false,
          code: 'already_requested',
          error: 'Já existe uma solicitação de renovação pendente para este atendimento.',
        });
        return;
      }

      const { error: directRenewalErr } = await supabaseAdmin
        .from('appointment_renewal_requests')
        .insert({
          appointment_id: appointmentId,
          client_id: userId,
          status: 'pending',
          justification: justification || null,
        });

      if (directRenewalErr) {
        console.error('[client/appointments] Falha ao gravar renovação:', directRenewalErr.message);
        res.status(500).json({
          error: 'Não foi possível enviar sua solicitação de renovação agora.',
        });
        return;
      }

      await supabaseAdmin
        .from('notification_events')
        .insert({
          recipient_role: 'owner',
          event_type: 'renewal_requested',
          title: 'Nova solicitação de renovação',
          message: justification
            ? `Cliente solicitou renovação para atendimento suspenso: ${justification.slice(0, 140)}`
            : 'Cliente solicitou renovação para atendimento suspenso.',
          metadata: {
            appointment_id: appointmentId,
            client_id: userId,
          },
        })
        .then(undefined, () => undefined);
    } else if (payload.ok === false) {
      res.status(400).json({
        ok: false,
        code: payload.code ?? 'invalid_status',
        error:
          typeof payload.message === 'string'
            ? payload.message
            : 'Esta reserva não pode receber solicitação de renovação.',
      });
      return;
    }

    const { data: latestRenewalRaw } = await supabaseAdmin
      .from('appointment_renewal_requests')
      .select('*')
      .eq('appointment_id', appointmentId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    await supabaseAdmin.from('audit_logs').insert({
      user_id: userId,
      action: 'client_suspended_renewal_requested',
      resource: 'appointment_renewal_requests',
      details: { appointment_id: appointmentId },
      ip_address: ipHash,
    });

    res.status(201).json({
      ok: true,
      renewalRequest: latestRenewalRaw
        ? normalizeRenewalDbRow(latestRenewalRaw as Record<string, unknown>)
        : null,
    });
    return;
  }

  // FLUXO 4: Nova reserva pela fila após perda de prazo
  if (patchAction === 'rebook-queue') {
    const scheduledDate =
      typeof body.scheduledDate === 'string' ? body.scheduledDate.trim() : '';
    const startTime = normalizeTimeHHMM(
      typeof body.startTime === 'string' ? body.startTime : '',
    );
    const notes =
      typeof body.notes === 'string' ? body.notes.trim().slice(0, 400) : '';

    if (!isValidIsoDate(scheduledDate) || scheduledDate < getManausIsoDate()) {
      res.status(400).json({ error: 'Escolha uma data atual ou futura válida.' });
      return;
    }
    if (!startTime) {
      res.status(400).json({ error: 'Escolha um horário livre válido para a nova marcação.' });
      return;
    }

    await syncAvailabilityPeriodsFromSettings(supabaseAdmin, settings).catch(
      () => undefined,
    );

    const { data: previousRaw } = await supabaseAdmin
      .from('appointments')
      .select('*')
      .eq('id', appointmentId)
      .eq('client_id', userId)
      .maybeSingle();

    if (!previousRaw) {
      res.status(404).json({ error: 'Reserva anterior não encontrada para sua conta.' });
      return;
    }
    const previousRow = normalizeAppointmentDbRow(
      previousRaw as Record<string, unknown>,
    );

    const resolvedServiceId =
      typeof body.serviceId === 'string' && UUID_PATTERN.test(body.serviceId.trim())
        ? body.serviceId.trim()
        : previousRow.service_id ?? '';

    if (!UUID_PATTERN.test(resolvedServiceId)) {
      res.status(400).json({ error: 'Selecione um serviço válido para concluir a reserva pela fila.' });
      return;
    }

    const { data: queueResult, error: queueError } = await supabaseAdmin.rpc(
      'book_from_missed_deadline_queue',
      {
        p_client_id: userId,
        p_previous_appointment_id: appointmentId,
        p_service_id: resolvedServiceId,
        p_appointment_date: scheduledDate,
        p_start_time: startTime,
        p_notes: notes || null,
      },
    );

    if (queueError) {
      res.status(500).json({
        error: 'Não foi possível concluir a nova reserva pela fila. Tente novamente.',
      });
      return;
    }

    const result = toEnginePayload(queueResult);
    if (result.ok !== true) {
      const failure = mapBookingFailure(result.code);
      res.status(failure.status).json({
        ok: false,
        code: result.code ?? 'unknown',
        error:
          typeof result.message === 'string' ? result.message : failure.message,
      });
      return;
    }

    const newAppointmentId =
      typeof result.appointment_id === 'string' ? result.appointment_id : '';

    const [{ data: createdRaw }, { data: updatedPreviousRaw }] = await Promise.all([
      supabaseAdmin
        .from('appointments')
        .select('*')
        .eq('id', newAppointmentId)
        .maybeSingle(),
      supabaseAdmin
        .from('appointments')
        .select('*')
        .eq('id', appointmentId)
        .maybeSingle(),
    ]);

    if (!createdRaw) {
      res.status(500).json({
        error: 'Nova reserva criada na fila, mas não foi possível carregá-la agora.',
      });
      return;
    }

    const created = normalizeAppointmentDbRow(
      createdRaw as Record<string, unknown>,
    );
    const updatedPrevious = updatedPreviousRaw
      ? normalizeAppointmentDbRow(updatedPreviousRaw as Record<string, unknown>)
      : previousRow;

    await supabaseAdmin.from('audit_logs').insert({
      user_id: userId,
      action: 'client_missed_deadline_rebooked',
      resource: 'appointments',
      details: {
        previous_appointment_id: appointmentId,
        new_appointment_id: created.id,
        booking_code: created.booking_code,
      },
      ip_address: ipHash,
    });

    res.status(201).json({
      ok: true,
      appointment: created,
      previousAppointment: updatedPrevious,
    });
    return;
  }

  // FLUXO 3: Reagendamento no prazo regulamentar
  if (patchAction === 'reschedule') {
    const scheduledDate =
      typeof body.scheduledDate === 'string' ? body.scheduledDate.trim() : '';
    const startTime = normalizeTimeHHMM(
      typeof body.startTime === 'string' ? body.startTime : '',
    );
    const notes =
      typeof body.notes === 'string' ? body.notes.trim().slice(0, 400) : '';

    if (!isValidIsoDate(scheduledDate) || scheduledDate < getManausIsoDate()) {
      res.status(400).json({ error: 'Escolha uma nova data atual ou futura válida.' });
      return;
    }
    if (!startTime) {
      res.status(400).json({ error: 'Escolha um novo horário livre válido.' });
      return;
    }

    await syncAvailabilityPeriodsFromSettings(supabaseAdmin, settings).catch(
      () => undefined,
    );

    const { data: currentRaw } = await supabaseAdmin
      .from('appointments')
      .select('*')
      .eq('id', appointmentId)
      .eq('client_id', userId)
      .maybeSingle();

    if (!currentRaw) {
      res.status(404).json({ error: 'Reserva não encontrada para sua conta.' });
      return;
    }
    const current = normalizeAppointmentDbRow(
      currentRaw as Record<string, unknown>,
    );

    const deadlineCheck = canClientCancelAppointment(
      {
        scheduledDate: current.scheduled_date,
        startTime: current.start_time,
        status: current.status,
      },
      settings.cancellationLimitHours,
      new Date(),
    );

    if (!deadlineCheck.allowed) {
      res.status(400).json({
        ok: false,
        code: 'deadline_expired',
        suggestQueue: true,
        cancellationLimitHours: settings.cancellationLimitHours,
        error:
          deadlineCheck.reason ??
          `Reagendamentos diretos exigem ${settings.cancellationLimitHours}h de antecedência.`,
      });
      return;
    }

    const resolvedServiceId =
      typeof body.serviceId === 'string' && UUID_PATTERN.test(body.serviceId.trim())
        ? body.serviceId.trim()
        : current.service_id ?? '';

    if (!UUID_PATTERN.test(resolvedServiceId)) {
      res.status(400).json({
        error: 'Este agendamento não possui serviço vinculado para reagendamento automático.',
      });
      return;
    }

    // Se o novo horário coincide no mesmo dia com a própria reserva sendo movida,
    // libera temporariamente o status para a RPC validar apenas contra OUTRAS reservas.
    const oldStartMin = timeToMinutes(current.start_time);
    const oldEndMin = timeToMinutes(current.end_time);
    const newStartMin = timeToMinutes(startTime);
    const newEndMin = newStartMin + Number(current.duration_minutes || 60);
    const overlapsSelf =
      scheduledDate === current.scheduled_date &&
      oldStartMin >= 0 &&
      oldEndMin > oldStartMin &&
      rangesOverlap(oldStartMin, oldEndMin, newStartMin, newEndMin);

    if (overlapsSelf) {
      await supabaseAdmin
        .from('appointments')
        .update({ status: 'rescheduled' })
        .eq('id', appointmentId)
        .eq('client_id', userId);
    }

    const { data: bookingResult, error: bookingError } = await supabaseAdmin.rpc(
      'create_appointment',
      {
        p_client_id: userId,
        p_service_id: resolvedServiceId,
        p_appointment_date: scheduledDate,
        p_start_time: startTime,
        p_notes: notes || current.notes || null,
        p_booking_origin: 'rescheduled',
        p_rescheduled_from_id: appointmentId,
      },
    );

    const result = toEnginePayload(bookingResult);

    if (bookingError || result.ok !== true) {
      if (overlapsSelf) {
        await supabaseAdmin
          .from('appointments')
          .update({ status: current.status })
          .eq('id', appointmentId)
          .eq('client_id', userId);
      }
      const failure = mapBookingFailure(result.code);
      res.status(bookingError ? 500 : failure.status).json({
        ok: false,
        code: result.code ?? 'unknown',
        error: bookingError
          ? 'Não foi possível concluir o reagendamento.'
          : failure.message,
      });
      return;
    }

    const newAppointmentId =
      typeof result.appointment_id === 'string' ? result.appointment_id : '';

    const { data: updatedPreviousRaw } = await supabaseAdmin
      .from('appointments')
      .update({
        status: 'rescheduled',
        cancellation_reason: `Reagendado pela cliente no prazo para ${scheduledDate} ${startTime}`,
      })
      .eq('id', appointmentId)
      .eq('client_id', userId)
      .select('*')
      .maybeSingle();

    await supabaseAdmin.from('appointment_status_history').insert({
      appointment_id: appointmentId,
      old_status: current.status,
      new_status: 'rescheduled',
      changed_by: userId,
      reason: `Reagendado no prazo para ${scheduledDate} ${startTime}`,
    });

    const { data: createdRaw } = await supabaseAdmin
      .from('appointments')
      .select('*')
      .eq('id', newAppointmentId)
      .maybeSingle();

    if (!createdRaw) {
      res.status(500).json({
        error: 'Novo horário salvo, mas não foi possível carregá-lo agora.',
      });
      return;
    }

    const created = normalizeAppointmentDbRow(
      createdRaw as Record<string, unknown>,
    );
    const updatedPrevious = updatedPreviousRaw
      ? normalizeAppointmentDbRow(updatedPreviousRaw as Record<string, unknown>)
      : { ...current, status: 'rescheduled' as const };

    await supabaseAdmin.from('notification_events').insert({
      recipient_role: 'owner',
      event_type: 'appointment_rescheduled',
      title: 'Reagendamento realizado no prazo',
      message: `${created.service_name} reagendado de ${current.scheduled_date} ${String(current.start_time).slice(0, 5)} para ${created.scheduled_date} ${String(created.start_time).slice(0, 5)} (${created.booking_code ?? ''}).`,
      metadata: {
        previous_appointment_id: appointmentId,
        new_appointment_id: created.id,
        old_booking_code: current.booking_code,
        new_booking_code: created.booking_code,
      },
    });

    await supabaseAdmin.from('audit_logs').insert({
      user_id: userId,
      action: 'client_appointment_rescheduled',
      resource: 'appointments',
      details: {
        previous_appointment_id: appointmentId,
        new_appointment_id: created.id,
        new_date: scheduledDate,
        new_start_time: startTime,
      },
      ip_address: ipHash,
    });

    res.status(200).json({
      ok: true,
      appointment: created,
      previousAppointment: updatedPrevious,
    });
    return;
  }

  // FLUXO 2 (ou detecção do FLUXO 4): cancelamento pela própria cliente com verificação transacional de prazo
  const reason =
    typeof body.cancellationReason === 'string'
      ? body.cancellationReason.trim().slice(0, 300)
      : 'Cancelado pela cliente';

  const { data: cancelResult, error: cancelError } = await supabaseAdmin.rpc(
    'cancel_appointment_with_deadline_check',
    {
      p_appointment_id: appointmentId,
      p_client_id: userId,
      p_reason: reason || null,
    },
  );

  if (cancelError) {
    res.status(500).json({ error: 'Falha ao cancelar a reserva.' });
    return;
  }

  const result = toEnginePayload(cancelResult);

  if (result.ok !== true) {
    const failure = mapCancelFailure(result.code);
    const deadlineExpired = result.code === 'deadline_expired';
    let missedRow = null;
    if (deadlineExpired) {
      const { data: refreshedRaw } = await supabaseAdmin
        .from('appointments')
        .select('*')
        .eq('id', appointmentId)
        .eq('client_id', userId)
        .maybeSingle();
      missedRow = refreshedRaw
        ? normalizeAppointmentDbRow(refreshedRaw as Record<string, unknown>)
        : null;
    }

    res.status(failure.status).json({
      ok: false,
      code: result.code ?? 'unknown',
      error:
        deadlineExpired && typeof result.message === 'string'
          ? result.message
          : failure.message,
      status: result.status ?? null,
      suggestQueue: result.suggest_queue === true,
      cancellationLimitHours:
        typeof result.cancellation_limit_hours === 'number'
          ? result.cancellation_limit_hours
          : settings.cancellationLimitHours,
      appointment: missedRow,
    });
    return;
  }

  const { data: updatedRaw, error: fetchError } = await supabaseAdmin
    .from('appointments')
    .select('*')
    .eq('id', appointmentId)
    .maybeSingle();

  if (fetchError || !updatedRaw) {
    res.status(500).json({ error: 'Falha ao carregar a reserva cancelada.' });
    return;
  }

  const updated = normalizeAppointmentDbRow(
    updatedRaw as Record<string, unknown>,
  );

  await supabaseAdmin.from('audit_logs').insert({
    user_id: userId,
    action: 'client_appointment_cancelled',
    resource: 'appointments',
    details: {
      appointment_id: appointmentId,
      status:
        typeof result.status === 'string'
          ? result.status
          : 'cancelled_in_time',
      hours_before_start:
        typeof result.hours_before_start === 'number'
          ? result.hours_before_start
          : null,
    },
    ip_address: ipHash,
  });

  res.status(200).json({
    ok: true,
    appointment: updated,
    status: result.status ?? 'cancelled_in_time',
  });
}

const SECURITY_CHALLENGE_MAX_ATTEMPTS = 3;
const SECURITY_CHALLENGE_WINDOW_MS = 15 * 60 * 1000;

interface CompleteAuthActionBody {
  actionType?: string;
  cpfAnswer?: string;
  phoneLast4Answer?: string;
  firstNameAnswer?: string;
  emailConfirmAnswer?: string;
  newPassword?: string;
  completionCpf?: string;
  completionPhone?: string;
}

function formatManausTimestamp(date: Date): string {
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      dateStyle: 'short',
      timeStyle: 'medium',
      timeZone: 'America/Manaus',
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

function constantTimeNormalizedEqual(expected: string, candidate: string): boolean {
  if (!expected || !candidate) return false;
  return timingSafeEqualHex(sha256Hex(expected), sha256Hex(candidate));
}

async function countRecentChallengeFailures(
  supabaseAdmin: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
  userId: string,
): Promise<number> {
  const windowStart = new Date(
    Date.now() - SECURITY_CHALLENGE_WINDOW_MS,
  ).toISOString();

  const { count } = await supabaseAdmin
    .from('audit_logs')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('action', 'auth_challenge_failed')
    .gte('created_at', windowStart);

  return typeof count === 'number' ? count : 0;
}

/**
 * GET /api/client/security-challenge
 * Retorna apenas dicas mascaradas e requisitos das perguntas de segurança para
 * confirmar a titularidade antes de concluir redefinição de senha, confirmação
 * de cadastro, alteração de e-mail, acesso mágico ou convite.
 */
async function handleSecurityChallenge(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ error: 'Método não permitido.' });
    return;
  }

  const accessToken = extractBearerToken(req.headers?.authorization);
  if (!accessToken) {
    res.status(401).json({
      error: 'Link de verificação ausente ou sessão não autenticada.',
    });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      error: 'Serviço de verificação de segurança indisponível no servidor.',
    });
    return;
  }

  const { data: userData, error: userError } =
    await supabaseAdmin.auth.getUser(accessToken);

  if (userError || !userData.user) {
    res.status(401).json({
      error: 'Link inválido, expirado ou já utilizado. Solicite um novo envio.',
    });
    return;
  }

  const user = userData.user;
  const { data: profile } = await supabaseAdmin
    .from('profiles')
    .select('id, role, full_name, cpf, phone, email, is_active')
    .eq('id', user.id)
    .maybeSingle();

  if (profile && profile.is_active === false) {
    res.status(403).json({
      error: 'Esta conta está inativa. Contate a administração do estúdio.',
    });
    return;
  }

  const failedAttempts = await countRecentChallengeFailures(
    supabaseAdmin,
    user.id,
  );
  const attemptsRemaining = Math.max(
    0,
    SECURITY_CHALLENGE_MAX_ATTEMPTS - failedAttempts,
  );

  if (attemptsRemaining === 0) {
    res.status(429).json({
      ok: false,
      locked: true,
      attemptsRemaining: 0,
      error:
        'Verificação temporariamente bloqueada após 3 tentativas incorretas. Aguarde 15 minutos ou solicite um novo link.',
    });
    return;
  }

  const role =
    profile?.role === 'owner' || profile?.role === 'admin'
      ? profile.role
      : 'client';
  const isAdminAccount = role === 'owner' || role === 'admin';
  const storedFullName =
    profile?.full_name ||
    (typeof user.user_metadata?.full_name === 'string'
      ? user.user_metadata.full_name
      : '');
  const storedCpf = profile?.cpf ?? '';
  const storedPhone = profile?.phone ?? '';
  const storedEmail = profile?.email || user.email || '';

  const maskedCpf = buildMaskedCpfHint(storedCpf);
  const maskedPhone = buildMaskedPhoneHint(storedPhone);
  const maskedFirstName = buildMaskedFirstNameHint(storedFullName);

  const requiresCpf = Boolean(maskedCpf);
  const requiresPhoneLast4 = Boolean(maskedPhone);
  const requiresFirstName =
    Boolean(maskedFirstName) &&
    (isAdminAccount || (!requiresCpf && !requiresPhoneLast4));
  const requiresEmailConfirm = !requiresCpf && !requiresPhoneLast4;
  const needsProfileCompletion =
    isPendingPlaceholder(storedCpf) || isPendingPlaceholder(storedPhone);

  res.status(200).json({
    ok: true,
    locked: false,
    attemptsRemaining,
    accountRole: role,
    isAdminAccount,
    maskedEmail: buildMaskedEmailHint(storedEmail),
    maskedCpf,
    maskedPhone,
    maskedFirstName: requiresFirstName ? maskedFirstName : null,
    requiresCpf,
    requiresPhoneLast4,
    requiresFirstName,
    requiresEmailConfirm,
    needsProfileCompletion,
  });
}

/**
 * POST /api/client/complete-auth-action
 * Valida no servidor as perguntas de segurança de titularidade (CPF, últimos 4
 * dígitos do telefone e primeiro nome para contas administrativas), registra
 * auditoria, bloqueia após 3 erros e aplica de fato a alteração no banco.
 */
async function handleCompleteAuthAction(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Método não permitido.' });
    return;
  }

  const accessToken = extractBearerToken(req.headers?.authorization);
  if (!accessToken) {
    res.status(401).json({
      error: 'Sessão de verificação ausente ou expirada. Abra o link novamente.',
    });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      error: 'Serviço de validação indisponível no servidor.',
    });
    return;
  }

  const { data: userData, error: userError } =
    await supabaseAdmin.auth.getUser(accessToken);

  if (userError || !userData.user) {
    res.status(401).json({
      error: 'Link inválido, expirado ou já utilizado. Solicite um novo envio.',
    });
    return;
  }

  const user = userData.user;
  const body = readJsonBody<CompleteAuthActionBody>(req);
  const actionType: EmailAuthActionType | null = normalizeEmailAuthActionType(
    body.actionType,
  );

  if (!actionType) {
    res.status(400).json({
      error: 'Tipo de operação de segurança inválido.',
    });
    return;
  }

  const { data: profile } = await supabaseAdmin
    .from('profiles')
    .select('id, role, full_name, cpf, phone, email, is_active')
    .eq('id', user.id)
    .maybeSingle();

  if (profile && profile.is_active === false) {
    res.status(403).json({
      error: 'Esta conta está inativa e não pode concluir alterações.',
    });
    return;
  }

  const failedAttempts = await countRecentChallengeFailures(
    supabaseAdmin,
    user.id,
  );
  if (failedAttempts >= SECURITY_CHALLENGE_MAX_ATTEMPTS) {
    res.status(429).json({
      error:
        'Verificação bloqueada por excesso de tentativas incorretas. Aguarde 15 minutos ou solicite um novo link.',
      locked: true,
      attemptsRemaining: 0,
    });
    return;
  }

  const role =
    profile?.role === 'owner' || profile?.role === 'admin'
      ? profile.role
      : 'client';
  const isAdminAccount = role === 'owner' || role === 'admin';
  const storedFullName =
    profile?.full_name ||
    (typeof user.user_metadata?.full_name === 'string'
      ? user.user_metadata.full_name
      : '');
  const storedCpf = profile?.cpf ?? '';
  const storedPhone = profile?.phone ?? '';
  const storedEmail = (profile?.email || user.email || '').trim().toLowerCase();

  const requiresCpf = Boolean(buildMaskedCpfHint(storedCpf));
  const requiresPhoneLast4 = Boolean(buildMaskedPhoneHint(storedPhone));
  const requiresFirstName =
    Boolean(buildMaskedFirstNameHint(storedFullName)) &&
    (isAdminAccount || (!requiresCpf && !requiresPhoneLast4));
  const requiresEmailConfirm = !requiresCpf && !requiresPhoneLast4;

  let verificationPassed = true;

  if (requiresCpf) {
    const providedCpf = stripDigits(
      typeof body.cpfAnswer === 'string' ? body.cpfAnswer : '',
    );
    const expectedCpf = stripDigits(storedCpf);
    if (
      providedCpf.length !== 11 ||
      !constantTimeNormalizedEqual(expectedCpf, providedCpf)
    ) {
      verificationPassed = false;
    }
  }

  if (requiresPhoneLast4) {
    const providedLast4 = extractLast4Digits(
      typeof body.phoneLast4Answer === 'string' ? body.phoneLast4Answer : '',
    );
    const expectedLast4 = extractLast4Digits(storedPhone);
    if (
      providedLast4.length !== 4 ||
      !constantTimeNormalizedEqual(expectedLast4, providedLast4)
    ) {
      verificationPassed = false;
    }
  }

  if (requiresFirstName) {
    const providedFirst = extractFirstName(
      typeof body.firstNameAnswer === 'string' ? body.firstNameAnswer : '',
    );
    const expectedFirst = extractFirstName(storedFullName);
    if (
      providedFirst.length < 2 ||
      !constantTimeNormalizedEqual(expectedFirst, providedFirst)
    ) {
      verificationPassed = false;
    }
  }

  if (requiresEmailConfirm) {
    const providedEmail =
      typeof body.emailConfirmAnswer === 'string'
        ? body.emailConfirmAnswer.trim().toLowerCase()
        : '';
    if (
      !providedEmail ||
      !constantTimeNormalizedEqual(storedEmail, providedEmail)
    ) {
      verificationPassed = false;
    }
  }

  const ipHash = hashClientIp(extractRequestIp(req.headers ?? {}));

  if (!verificationPassed) {
    const nextAttemptNumber = failedAttempts + 1;
    const attemptsRemaining = Math.max(
      0,
      SECURITY_CHALLENGE_MAX_ATTEMPTS - nextAttemptNumber,
    );

    await supabaseAdmin.from('audit_logs').insert({
      user_id: user.id,
      action: 'auth_challenge_failed',
      resource: 'auth_email_action',
      details: {
        action_type: actionType,
        attempt_number: nextAttemptNumber,
        role,
      },
      ip_address: ipHash,
    });

    if (attemptsRemaining === 0) {
      await supabaseAdmin.from('audit_logs').insert({
        user_id: user.id,
        action: 'auth_challenge_locked',
        resource: 'auth_email_action',
        details: {
          action_type: actionType,
          role,
        },
        ip_address: ipHash,
      });

      try {
        await supabaseAdmin.auth.admin.signOut(user.id);
      } catch {
        // Segue com bloqueio mesmo se a revogação remota não estiver habilitada
      }

      res.status(429).json({
        error:
          'Limite de 3 tentativas incorretas atingido. Por segurança, esta verificação foi bloqueada e a sessão encerrada.',
        locked: true,
        attemptsRemaining: 0,
      });
      return;
    }

    res.status(403).json({
      error:
        'As respostas de segurança não conferem com os dados cadastrados nesta conta.',
      locked: false,
      attemptsRemaining,
    });
    return;
  }

  // Se for redefinição de senha ou ativação por convite, valida e aplica a nova senha
  if (actionType === 'recovery' || actionType === 'invite') {
    const newPassword =
      typeof body.newPassword === 'string' ? body.newPassword : '';
    const pwdCheck = isAdminAccount
      ? validatePasswordStrength(newPassword)
      : validateClientPassword(newPassword);
    if (!pwdCheck.valid) {
      res.status(400).json({
        error: pwdCheck.reason ?? 'A nova senha não atende aos requisitos mínimos.',
      });
      return;
    }

    const authPasswordToPersist = isAdminAccount
      ? newPassword
      : encodeClientPasswordForSupabase(newPassword);

    const { error: updatePwdError } =
      await supabaseAdmin.auth.admin.updateUserById(user.id, {
        password: authPasswordToPersist,
      });

    if (updatePwdError) {
      res.status(500).json({
        error:
          'Não foi possível salvar a nova senha no momento. Tente novamente.',
      });
      return;
    }

    // Em redefinição de senha, encerra todas as sessões temporárias no servidor
    // para exigir login explícito com a nova credencial.
    if (actionType === 'recovery') {
      try {
        await supabaseAdmin.auth.admin.signOut(user.id);
      } catch {
        // Não bloqueia conclusão caso a revogação global falhe
      }
    }
  }

  // Sincroniza dados no banco (profiles) conforme o tipo de ação
  const currentAuthEmail = (user.email ?? storedEmail).trim().toLowerCase();
  if (actionType === 'email_change' && currentAuthEmail) {
    await supabaseAdmin
      .from('profiles')
      .update({ email: currentAuthEmail })
      .eq('id', user.id);
  }

  if (actionType === 'signup' || actionType === 'invite') {
    const completionUpdates: {
      email: string;
      is_active: boolean;
      cpf?: string;
      phone?: string;
    } = {
      email: currentAuthEmail || storedEmail,
      is_active: true,
    };

    if (
      isPendingPlaceholder(storedCpf) &&
      typeof body.completionCpf === 'string' &&
      isValidCpf(body.completionCpf)
    ) {
      const normalizedCpf = formatCpf(stripDigits(body.completionCpf));
      const { data: cpfConflict } = await supabaseAdmin
        .from('profiles')
        .select('id')
        .eq('cpf', normalizedCpf)
        .neq('id', user.id)
        .maybeSingle();
      if (!cpfConflict) {
        completionUpdates.cpf = normalizedCpf;
      }
    }

    if (
      isPendingPlaceholder(storedPhone) &&
      typeof body.completionPhone === 'string' &&
      isValidPhone(body.completionPhone)
    ) {
      const normalizedPhone = formatPhone(body.completionPhone);
      const { data: phoneConflict } = await supabaseAdmin
        .from('profiles')
        .select('id')
        .eq('phone', normalizedPhone)
        .neq('id', user.id)
        .maybeSingle();
      if (!phoneConflict) {
        completionUpdates.phone = normalizedPhone;
      }
    }

    if (profile) {
      await supabaseAdmin
        .from('profiles')
        .update(completionUpdates)
        .eq('id', user.id);
    } else {
      await supabaseAdmin.from('profiles').upsert(
        {
          id: user.id,
          role: 'client',
          full_name: storedFullName || 'Cliente',
          cpf: completionUpdates.cpf || `PENDENTE-${user.id}`,
          phone: completionUpdates.phone || `PENDENTE-${user.id}`,
          email: currentAuthEmail || storedEmail,
          is_active: true,
        },
        { onConflict: 'id' },
      );
    }
  }

  await supabaseAdmin.from('audit_logs').insert({
    user_id: user.id,
    action: `auth_${actionType}_verified`,
    resource: 'auth_email_action',
    details: {
      action_type: actionType,
      role,
      email: currentAuthEmail,
    },
    ip_address: ipHash,
  });

  // Envia alerta de segurança por e-mail em alterações sensíveis (melhor esforço)
  if (
    isMailerConfigured() &&
    currentAuthEmail &&
    (actionType === 'recovery' ||
      actionType === 'email_change' ||
      actionType === 'invite')
  ) {
    const hostHeader = req.headers?.host;
    const host = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;
    const protoHeader = req.headers?.['x-forwarded-proto'];
    const proto = Array.isArray(protoHeader) ? protoHeader[0] : protoHeader;
    const baseUrl = getAppBaseUrl(host, proto);

    const alertMeta: Record<
      'recovery' | 'email_change' | 'invite',
      { title: string; summary: string; subject: string }
    > = {
      recovery: {
        title: 'Senha alterada com sucesso',
        summary:
          'A senha da sua conta na plataforma Mariane Quintiliano — Nail Designer foi redefinida após validação da sua identidade.',
        subject: 'Alerta de segurança: senha alterada — Mariane Quintiliano',
      },
      email_change: {
        title: 'E-mail da conta atualizado',
        summary: `O endereço de e-mail vinculado à sua conta foi atualizado e sincronizado com sucesso para ${currentAuthEmail}.`,
        subject: 'Alerta de segurança: e-mail atualizado — Mariane Quintiliano',
      },
      invite: {
        title: 'Conta ativada com sucesso',
        summary:
          'Sua conta exclusiva foi ativada com senha pessoal após confirmação dos seus dados de titularidade.',
        subject: 'Bem-vinda(o) — Conta ativada — Mariane Quintiliano',
      },
    };

    const selectedAlert = alertMeta[actionType];
    const alertHtml = buildSecurityAlertEmailHtml({
      fullName: storedFullName || 'Cliente',
      actionTitle: selectedAlert.title,
      actionSummary: selectedAlert.summary,
      timestamp: formatManausTimestamp(new Date()),
      accountScope: isAdminAccount ? 'admin' : 'client',
      baseUrl,
    });

    await sendTransactionalEmail({
      to: currentAuthEmail,
      subject: selectedAlert.subject,
      html: alertHtml,
      text: `${selectedAlert.title}. ${selectedAlert.summary}`,
    }).catch(() => undefined);
  }

  const successMessages: Record<EmailAuthActionType, string> = {
    recovery: 'Sua nova senha foi salva com segurança no banco de dados.',
    signup: 'Seu cadastro foi confirmado e ativado com sucesso.',
    email_change: 'Seu novo endereço de e-mail foi confirmado e atualizado no cadastro.',
    magiclink: 'Identidade validada com sucesso. Seu acesso está liberado.',
    invite: 'Sua conta foi ativada e sua senha pessoal foi salva com sucesso.',
  };

  // Só retorna a rota do portal administrativo após validação real de conta owner/admin
  const redirectPath = isAdminAccount ? `/${getAdminPortalSlug()}` : '/';

  res.status(200).json({
    ok: true,
    actionType,
    role,
    redirectPath,
    message: successMessages[actionType],
  });
}

/**
 * GET /api/client/payments
 * Retorna estritamente os pagamentos efetuados (`status = 'paid'`) pertencentes
 * ao titular autenticado (`client_id = user.id`). Jamais consulta `client_notes`
 * ou `cash_transactions`.
 */
async function handleClientPayments(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  if ((req.method ?? 'GET').toUpperCase() !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ error: 'Método não permitido.' });
    return;
  }

  const accessToken = extractBearerToken(req.headers?.authorization);
  if (!accessToken) {
    res.status(401).json({ error: 'Faça login para consultar seus recibos.' });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      error: 'Serviço de recibos indisponível no servidor.',
    });
    return;
  }

  const { data: userData, error: userError } =
    await supabaseAdmin.auth.getUser(accessToken);

  if (userError || !userData.user) {
    res.status(401).json({ error: 'Sessão inválida ou expirada.' });
    return;
  }

  const userId = userData.user.id;
  const { data: paymentRows, error: payError } = await supabaseAdmin
    .from('payments')
    .select(
      'id, appointment_id, method, payment_type, status, amount_paid, amount_pending, paid_at, due_date',
    )
    .eq('client_id', userId)
    .in('status', ['paid', 'pending'])
    .order('paid_at', { ascending: false, nullsFirst: false })
    .limit(100);

  if (payError) {
    const code = String((payError as { code?: unknown }).code ?? '');
    if (code === '42P01' || code === 'PGRST205') {
      res.status(200).json({ ok: true, receipts: [], pendingPayments: [] });
      return;
    }
    res.status(500).json({ error: 'Não foi possível carregar seus recibos.' });
    return;
  }

  const appointmentIds = Array.from(
    new Set(
      (paymentRows ?? [])
        .map((r) => r.appointment_id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  );

  const aptMap = new Map<
    string,
    {
      serviceName: string;
      serviceCategory: string | null;
      scheduledDate: string;
      startTime: string;
      bookingCode: string;
      paymentDueDate: string | null;
    }
  >();

  if (appointmentIds.length > 0) {
    const [aptRes, servicesRes, categoriesRes] = await Promise.all([
      supabaseAdmin
        .from('appointments')
        .select('*')
        .eq('client_id', userId)
        .in('id', appointmentIds),
      supabaseAdmin.from('services').select('id, category_id').limit(200),
      supabaseAdmin.from('service_categories').select('id, name').limit(50),
    ]);

    const categoryMap = new Map(
      (categoriesRes.data ?? []).map((c) => [c.id, c.name]),
    );
    const serviceCategoryMap = new Map(
      (servicesRes.data ?? []).map((s) => [
        s.id,
        s.category_id ? categoryMap.get(s.category_id) ?? null : null,
      ]),
    );

    for (const rawRow of aptRes.data ?? []) {
      const row = normalizeAppointmentDbRow(rawRow as Record<string, unknown>);
      aptMap.set(row.id, {
        serviceName: row.service_name || 'Atendimento',
        serviceCategory: row.service_id
          ? serviceCategoryMap.get(row.service_id) ?? null
          : null,
        scheduledDate: row.scheduled_date,
        startTime: row.start_time,
        bookingCode: row.booking_code ?? '',
        paymentDueDate: row.payment_due_date ?? null,
      });
    }
  }

  const receipts = (paymentRows ?? [])
    .filter((row) => row.status === 'paid' && Number(row.amount_paid ?? 0) > 0)
    .map((row) => {
      const apt = row.appointment_id ? aptMap.get(row.appointment_id) : undefined;
      return {
        id: row.id,
        appointmentId: row.appointment_id,
        method: row.method,
        paymentType: row.payment_type,
        status: 'paid' as const,
        amountPaid: Number(row.amount_paid ?? 0),
        amountPending: Number(row.amount_pending ?? 0),
        paidAt: row.paid_at ?? '',
        serviceName: apt?.serviceName ?? 'Atendimento no estúdio',
        serviceCategory: apt?.serviceCategory ?? null,
        scheduledDate: apt?.scheduledDate ?? '',
        startTime: apt?.startTime ?? '',
        bookingCode: apt?.bookingCode ?? '',
      };
    });

  const pendingPayments = (paymentRows ?? [])
    .filter(
      (row) => row.status === 'pending' && Number(row.amount_pending ?? 0) > 0,
    )
    .map((row) => {
      const apt = row.appointment_id ? aptMap.get(row.appointment_id) : undefined;
      return {
        id: row.id,
        appointmentId: row.appointment_id,
        method: row.method,
        paymentType: row.payment_type,
        status: 'pending' as const,
        amountPaid: Number(row.amount_paid ?? 0),
        amountPending: Number(row.amount_pending ?? 0),
        dueDate: row.due_date ?? apt?.paymentDueDate ?? null,
        serviceName: apt?.serviceName ?? 'Atendimento no estúdio',
        serviceCategory: apt?.serviceCategory ?? null,
        scheduledDate: apt?.scheduledDate ?? '',
        startTime: apt?.startTime ?? '',
        bookingCode: apt?.bookingCode ?? '',
      };
    });

  res.status(200).json({
    ok: true,
    receipts,
    pendingPayments,
  });
}

/**
 * GET / POST /api/client/loyalty
 * Consulta o cartão fidelidade digital (carimbos dourados) e gerencia avaliações
 * pós-atendimento (1 a 5 estrelas + depoimento opcional) estritamente do titular.
 */
async function handleClientLoyalty(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  const method = (req.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    res.status(405).json({ error: 'Método não permitido.' });
    return;
  }

  const accessToken = extractBearerToken(req.headers?.authorization);
  if (!accessToken) {
    res.status(401).json({ error: 'Faça login para acessar sua fidelidade e avaliações.' });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({ error: 'Serviço indisponível no servidor.' });
    return;
  }

  const { data: userData, error: userError } =
    await supabaseAdmin.auth.getUser(accessToken);
  if (userError || !userData.user) {
    res.status(401).json({ error: 'Sessão inválida ou expirada.' });
    return;
  }

  const userId = userData.user.id;
  const ipHash = hashClientIp(extractRequestIp(req.headers ?? {}));

  if (method === 'GET') {
    const [aptRes, paymentsRes, reviews, config, campaigns, redemptions] =
      await Promise.all([
        supabaseAdmin
          .from('appointments')
          .select('*')
          .eq('client_id', userId)
          .eq('status', 'completed')
          .order('scheduled_date', { ascending: false })
          .limit(120),
        supabaseAdmin
          .from('payments')
          .select('amount_paid, status')
          .eq('client_id', userId)
          .eq('status', 'paid')
          .limit(300),
        loadClientReviewsMerged(supabaseAdmin, userId),
        loadLoyaltyConfig(supabaseAdmin),
        loadPromotionalCampaigns(supabaseAdmin),
        loadLoyaltyRedemptions(supabaseAdmin),
      ]);

    const completedAppointments = (aptRes.data ?? []).map((raw) => {
      const row = normalizeAppointmentDbRow(raw as Record<string, unknown>);
      return {
        id: row.id,
        scheduledDate: row.scheduled_date,
        serviceName: row.service_name,
        status: row.status,
      };
    });

    const totalSpent = ((paymentsRes.data ?? []) as Record<string, unknown>[]).reduce(
      (acc, pay) => acc + Math.max(0, Number(pay.amount_paid) || 0),
      0,
    );

    const redeemedCount = redemptions.filter((r) => r.clientId === userId).length;

    const publicPayload = buildPublicClientLoyaltyAndPromotions({
      config,
      campaigns,
      clientId: userId,
      completedAppointments,
      totalSpent,
      redeemedCount,
      todayIso: getManausIsoDate(),
    });

    res.status(200).json({
      ok: true,
      loyaltyAuthorized: publicPayload.loyaltyAuthorized,
      programTitle: publicPayload.programTitle,
      progress: publicPayload.progress,
      promotions: publicPayload.promotions,
      reviews,
    });
    return;
  }

  // POST: registra avaliação pós-atendimento (1 a 5 estrelas + depoimento opcional)
  const body = readJsonBody<{
    appointmentId?: string;
    rating?: number;
    testimonial?: string;
  }>(req);

  const appointmentId =
    typeof body.appointmentId === 'string' ? body.appointmentId.trim() : '';
  if (!UUID_PATTERN.test(appointmentId)) {
    res.status(400).json({ error: 'Atendimento inválido para avaliação.' });
    return;
  }

  const validation = validateClientReviewInput({
    rating: Number(body.rating),
    testimonial: body.testimonial,
  });
  if (!validation.valid) {
    res.status(400).json({ error: validation.error });
    return;
  }

  const { data: aptRaw } = await supabaseAdmin
    .from('appointments')
    .select('*')
    .eq('id', appointmentId)
    .eq('client_id', userId)
    .maybeSingle();

  if (!aptRaw) {
    res.status(404).json({ error: 'Atendimento não encontrado em sua conta.' });
    return;
  }

  const apt = normalizeAppointmentDbRow(aptRaw as Record<string, unknown>);
  if (apt.status !== 'completed') {
    res.status(400).json({
      error: 'A avaliação fica disponível assim que o atendimento for concluído.',
    });
    return;
  }

  const nowIso = new Date().toISOString();
  const { data: inserted, error: insertErr } = await supabaseAdmin
    .from('appointment_reviews' as never)
    .upsert(
      {
        appointment_id: appointmentId,
        client_id: userId,
        service_name: apt.service_name,
        scheduled_date: apt.scheduled_date,
        rating: validation.rating,
        testimonial: validation.testimonial || null,
      } as never,
      { onConflict: 'appointment_id' },
    )
    .select('*')
    .maybeSingle();

  const errCode = String((insertErr as { code?: unknown } | null)?.code ?? '');
  const persistedInTable = !insertErr;

  if (insertErr && errCode !== '42P01' && errCode !== 'PGRST205') {
    res.status(500).json({ error: 'Não foi possível salvar sua avaliação agora.' });
    return;
  }

  await supabaseAdmin.from('audit_logs').insert({
    user_id: userId,
    action: 'client_review_submitted',
    resource: 'appointment_reviews',
    details: {
      appointment_id: appointmentId,
      rating: validation.rating,
      has_testimonial: validation.testimonial.length > 0,
      persisted_in_table: persistedInTable,
    },
    ip_address: ipHash,
  });

  const savedRow = inserted as Record<string, unknown> | null;
  const savedReviewId = savedRow
    ? String(savedRow.id ?? `rev-${appointmentId}`)
    : `rev-${appointmentId}`;
  const savedCreatedAt = savedRow
    ? String(savedRow.created_at ?? nowIso)
    : nowIso;

  // Garante espelhamento seguro caso a tabela appointment_reviews ainda não exista no banco
  if (!persistedInTable) {
    await recordClientReviewFallback(
      supabaseAdmin,
      {
        id: savedReviewId,
        appointmentId,
        clientId: userId,
        serviceName: apt.service_name,
        scheduledDate: apt.scheduled_date,
        rating: validation.rating,
        testimonial: validation.testimonial,
        createdAt: savedCreatedAt,
      },
      userId,
      ipHash,
    );
  }

  res.status(201).json({
    ok: true,
    review: {
      id: savedReviewId,
      appointmentId,
      serviceName: apt.service_name,
      scheduledDate: apt.scheduled_date,
      rating: validation.rating,
      testimonial: validation.testimonial,
      createdAt: savedCreatedAt,
    },
  });
}

/**
 * GET /api/client/privacy-export
 * Portabilidade LGPD (Art. 18): retorna exclusivamente os dados do titular
 * autenticado (perfil, consentimentos, agendamentos, recibos pagos e avaliações).
 * Jamais inclui `client_notes`, `cash_transactions` ou dados de terceiros.
 */
async function handleClientPrivacyExport(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  if ((req.method ?? 'GET').toUpperCase() !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ error: 'Método não permitido.' });
    return;
  }

  const accessToken = extractBearerToken(req.headers?.authorization);
  if (!accessToken) {
    res.status(401).json({ error: 'Faça login para consultar seus dados LGPD.' });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({ error: 'Serviço indisponível no servidor.' });
    return;
  }

  const { data: userData, error: userError } =
    await supabaseAdmin.auth.getUser(accessToken);
  if (userError || !userData.user) {
    res.status(401).json({ error: 'Sessão inválida ou expirada.' });
    return;
  }

  const userId = userData.user.id;
  const ipHash = hashClientIp(extractRequestIp(req.headers ?? {}));

  const [profileRes, consentsRes, termsRes, aptRes, payRes, revRes] =
    await Promise.all([
      supabaseAdmin
        .from('profiles')
        .select('id, full_name, email, phone, cpf, role, created_at')
        .eq('id', userId)
        .maybeSingle(),
      supabaseAdmin
        .from('consent_records')
        .select('id, terms_version_id, consent_given, consented_at')
        .eq('user_id', userId)
        .order('consented_at', { ascending: false })
        .limit(50),
      supabaseAdmin
        .from('terms_versions')
        .select('id, version')
        .limit(50),
      supabaseAdmin
        .from('appointments')
        .select('*')
        .eq('client_id', userId)
        .order('scheduled_date', { ascending: false })
        .limit(300),
      supabaseAdmin
        .from('payments')
        .select(
          'id, appointment_id, method, payment_type, status, amount_paid, amount_pending, paid_at',
        )
        .eq('client_id', userId)
        .eq('status', 'paid')
        .order('paid_at', { ascending: false })
        .limit(200),
      supabaseAdmin
        .from('appointment_reviews' as never)
        .select('*')
        .eq('client_id', userId)
        .order('created_at', { ascending: false })
        .limit(200),
    ]);

  const termsMap = new Map(
    (termsRes.data ?? []).map((t) => [
      t.id,
      {
        version: t.version,
        title: 'Termos de Uso e Política de Privacidade LGPD',
      },
    ]),
  );

  const consents = (consentsRes.data ?? []).map((c) => {
    const term = c.terms_version_id ? termsMap.get(c.terms_version_id) : undefined;
    return {
      id: c.id,
      termsVersion: term?.version ?? '1.0.0',
      termsTitle: term?.title ?? 'Termos de Uso e Política de Privacidade LGPD',
      consentedAt: c.consented_at,
      consentGiven: Boolean(c.consent_given),
    };
  });

  const normalizedApts = (aptRes.data ?? []).map((raw) =>
    normalizeAppointmentDbRow(raw as Record<string, unknown>),
  );
  const aptMap = new Map(normalizedApts.map((a) => [a.id, a]));

  const appointments = normalizedApts.map((a) => ({
    id: a.id,
    scheduledDate: a.scheduled_date,
    startTime: a.start_time,
    serviceName: a.service_name,
    status: a.status,
    price: Number(a.price) || 0,
    bookingCode: a.booking_code ?? '',
  }));

  const receipts = (payRes.data ?? []).map((p) => {
    const apt = p.appointment_id ? aptMap.get(p.appointment_id) : undefined;
    return {
      id: p.id,
      paidAt: p.paid_at,
      serviceName: apt?.service_name ?? 'Atendimento no estúdio',
      method: p.method,
      amountPaid: Number(p.amount_paid) || 0,
      amountPending: Number(p.amount_pending) || 0,
    };
  });

  const reviews = revRes.error
    ? []
    : ((revRes.data ?? []) as Record<string, unknown>[]).map((r) => ({
        id: String(r.id ?? ''),
        appointmentId: String(r.appointment_id ?? ''),
        serviceName: String(r.service_name ?? 'Atendimento'),
        scheduledDate: String(r.scheduled_date ?? ''),
        rating: Number(r.rating) || 5,
        testimonial: String(r.testimonial ?? ''),
        createdAt: String(r.created_at ?? ''),
      }));

  const loyalty = computeLoyaltyProgress(
    normalizedApts.map((a) => ({
      id: a.id,
      scheduledDate: a.scheduled_date,
      serviceName: a.service_name,
      status: a.status,
    })),
  );

  const profileRow = profileRes.data;
  const exportPayload = stripSensitiveFieldsDeep({
    exportedAt: new Date().toISOString(),
    platform: 'Mariane Quintiliano — Nail Designer',
    profile: {
      id: userId,
      fullName: profileRow?.full_name ?? userData.user.user_metadata?.full_name ?? 'Cliente',
      email: profileRow?.email ?? userData.user.email ?? '',
      phone: profileRow?.phone ?? '',
      cpf: profileRow?.cpf ?? '',
      role: profileRow?.role ?? 'client',
      createdAt: profileRow?.created_at ?? userData.user.created_at,
    },
    consents,
    appointments,
    receipts,
    reviews,
    loyaltySummary: {
      completedAppointments: loyalty.completedCount,
      currentStamps: loyalty.currentStamps,
      stampsRequired: loyalty.stampsRequired,
      rewardsUnlocked: loyalty.rewardsUnlocked,
    },
  });

  await supabaseAdmin.from('audit_logs').insert({
    user_id: userId,
    action: 'client_lgpd_export',
    resource: 'profiles',
    details: {
      appointments_count: appointments.length,
      receipts_count: receipts.length,
      consents_count: consents.length,
    },
    ip_address: ipHash,
  });

  res.status(200).json({
    ok: true,
    exportData: exportPayload,
  });
}

async function handleClientDirectMessages(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  if ((req.method ?? 'GET').toUpperCase() !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Método não permitido.' });
    return;
  }

  const accessToken = extractBearerToken(req.headers?.authorization);
  if (!accessToken) {
    res.status(401).json({ error: 'Faça login para gerenciar suas conversas.' });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({ error: 'Serviço de mensagens indisponível no servidor.' });
    return;
  }

  const { data: userData, error: userError } =
    await supabaseAdmin.auth.getUser(accessToken);

  if (userError || !userData.user) {
    res.status(401).json({ error: 'Sessão inválida ou expirada. Entre novamente.' });
    return;
  }

  const userId = userData.user.id;
  const body = readJsonBody<{
    operation?: string;
    conversationId?: string;
    messageId?: string;
  }>(req);
  const operation = typeof body.operation === 'string' ? body.operation.trim() : '';
  const nowIso = new Date().toISOString();

  if (operation === 'delete-conversation-for-me') {
    const conversationId =
      typeof body.conversationId === 'string' ? body.conversationId.trim() : '';
    if (!UUID_PATTERN.test(conversationId)) {
      res.status(400).json({ error: 'Identificador da conversa inválido.' });
      return;
    }

    const { data: conv } = await supabaseAdmin
      .from('direct_conversations')
      .select('id, client_id')
      .eq('id', conversationId)
      .maybeSingle();

    if (!conv) {
      res.status(200).json({ ok: true, conversationId });
      return;
    }

    if (conv.client_id !== userId) {
      res.status(403).json({ error: 'Você só pode excluir suas próprias conversas.' });
      return;
    }

    const { error: hideErr } = await supabaseAdmin
      .from('direct_messages')
      .update({
        deleted_for_client_at: nowIso,
      })
      .eq('conversation_id', conversationId)
      .is('deleted_for_client_at', null);

    if (hideErr) {
      res.status(500).json({ error: 'Não foi possível excluir esta conversa.' });
      return;
    }

    // Marca como lidas apenas mensagens enviadas pela administração (nunca altera o status de leitura do lado do admin)
    await supabaseAdmin
      .from('direct_messages')
      .update({
        is_read_by_recipient: true,
        read_at: nowIso,
        read_by_client_at: nowIso,
      })
      .eq('conversation_id', conversationId)
      .in('sender_role', ['admin', 'owner'])
      .eq('is_read_by_recipient', false);

    const { count: remainingForAdmin } = await supabaseAdmin
      .from('direct_messages')
      .select('id', { count: 'exact', head: true })
      .eq('conversation_id', conversationId)
      .is('deleted_for_admin_at', null);

    if ((remainingForAdmin ?? 0) === 0) {
      await supabaseAdmin
        .from('direct_conversations')
        .delete()
        .eq('id', conversationId);
    }

    res.status(200).json({ ok: true, conversationId });
    return;
  }

  if (operation === 'delete-message-for-me') {
    const messageId =
      typeof body.messageId === 'string' ? body.messageId.trim() : '';
    if (!UUID_PATTERN.test(messageId)) {
      res.status(400).json({ error: 'Identificador da mensagem inválido.' });
      return;
    }

    const { data: msg } = await supabaseAdmin
      .from('direct_messages')
      .select('id, conversation_id')
      .eq('id', messageId)
      .maybeSingle();

    if (!msg) {
      res.status(200).json({ ok: true, messageId });
      return;
    }

    const { data: conv } = await supabaseAdmin
      .from('direct_conversations')
      .select('id, client_id')
      .eq('id', msg.conversation_id)
      .maybeSingle();

    if (!conv || conv.client_id !== userId) {
      res.status(403).json({ error: 'Você só pode excluir mensagens da sua conversa.' });
      return;
    }

    const { error: delErr } = await supabaseAdmin
      .from('direct_messages')
      .update({ deleted_for_client_at: nowIso })
      .eq('id', messageId);

    if (delErr) {
      res.status(500).json({ error: 'Não foi possível excluir a mensagem.' });
      return;
    }

    res.status(200).json({ ok: true, messageId });
    return;
  }

  res.status(400).json({ error: 'Operação de mensagem inválida.' });
}

interface ClientWhatsappOtpBody {
  operation?: 'request' | 'verify';
  identifier?: string;
  code?: string;
}

const CLIENT_WA_OTP_MAX_REQUESTS_15M = 5;
const CLIENT_WA_OTP_MAX_ATTEMPTS = 5;

async function findClientProfileByOtpIdentifier(
  supabaseAdmin: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
  rawIdentifier: string,
): Promise<{
  readonly parsed: ReturnType<typeof parseClientOtpIdentifier>;
  readonly profile: {
    readonly id: string;
    readonly role: string;
    readonly full_name: string;
    readonly email: string;
    readonly phone: string;
    readonly is_active: boolean;
  } | null;
}> {
  const parsed = parseClientOtpIdentifier(rawIdentifier);
  if (!parsed.ok) {
    return { parsed, profile: null };
  }

  if (parsed.kind === 'email') {
    const { data } = await supabaseAdmin
      .from('profiles')
      .select('id, role, full_name, email, phone, is_active')
      .eq('email', parsed.normalized)
      .maybeSingle();
    return {
      parsed,
      profile: data
        ? {
            id: String(data.id),
            role: String(data.role ?? 'client'),
            full_name: String(data.full_name ?? ''),
            email: String(data.email ?? '').trim().toLowerCase(),
            phone: String(data.phone ?? ''),
            is_active: data.is_active !== false,
          }
        : null,
    };
  }

  const phoneCandidates = Array.from(
    new Set(
      [
        formatPhone(parsed.localDigits),
        formatPhone(`+${parsed.digits}`),
        parsed.localDigits,
        parsed.digits,
        `+${parsed.digits}`,
      ].filter((v) => v.length > 0),
    ),
  );

  const { data } = await supabaseAdmin
    .from('profiles')
    .select('id, role, full_name, email, phone, is_active')
    .in('phone', phoneCandidates)
    .limit(1)
    .maybeSingle();

  return {
    parsed,
    profile: data
      ? {
          id: String(data.id),
          role: String(data.role ?? 'client'),
          full_name: String(data.full_name ?? ''),
          email: String(data.email ?? '').trim().toLowerCase(),
          phone: String(data.phone ?? ''),
          is_active: data.is_active !== false,
        }
      : null,
  };
}

async function tryDispatchWhatsappCloudApiText(params: {
  readonly destinationPhoneDigits: string;
  readonly message: string;
}): Promise<boolean> {
  const token = cleanEnvValue(process.env.WHATSAPP_CLOUD_API_TOKEN);
  const phoneNumberId = cleanEnvValue(
    process.env.WHATSAPP_CLOUD_PHONE_NUMBER_ID,
  );
  if (!token || !phoneNumberId || !params.destinationPhoneDigits) {
    return false;
  }

  // Valida formato numérico estrito do Phone Number ID antes de montar URL Graph API
  if (!/^\d{5,30}$/.test(phoneNumberId)) {
    return false;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);
  try {
    const response = await fetch(
      `https://graph.facebook.com/v21.0/${phoneNumberId}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: params.destinationPhoneDigits,
          type: 'text',
          text: {
            preview_url: false,
            body: params.message,
          },
        }),
        signal: controller.signal,
      },
    );
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * POST /api/client/whatsapp-otp
 *
 * - operation = 'request':
 *   Gera código numérico de 6 dígitos (TTL 10 min, armazenado somente como hash em audit_logs),
 *   tenta envio automático via WhatsApp Business Cloud API quando configurado e, no modo
 *   gratuito WhatsApp Business (`wa_me_business`), cria notificação em tempo real para a
 *   administração enviar em 1 toque + retorna link direto para o WhatsApp Business do estúdio.
 *   Nunca expõe o código OTP na resposta pública do cliente.
 *
 * - operation = 'verify':
 *   Valida o código de 6 dígitos em tempo constante (máx. 5 tentativas, uso único),
 *   confirma o e-mail da conta no Supabase Auth caso pendente e retorna tokenHash de uso
 *   único (magiclink) para autenticar a sessão oficial do cliente no navegador.
 */
async function handleClientWhatsappOtp(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  if ((req.method ?? 'GET').toUpperCase() !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Método não permitido.' });
    return;
  }

  const body = readJsonBody<ClientWhatsappOtpBody>(req);
  const operation = body?.operation === 'verify' ? 'verify' : 'request';
  const rawIdentifier =
    typeof body?.identifier === 'string' ? body.identifier.trim() : '';

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      error: 'Serviço de confirmação via WhatsApp indisponível no momento.',
    });
    return;
  }

  const { parsed, profile } = await findClientProfileByOtpIdentifier(
    supabaseAdmin,
    rawIdentifier,
  );
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.reason });
    return;
  }

  const ipHash = hashClientIp(extractRequestIp(req.headers ?? {}));
  const now = new Date();
  const nowIso = now.toISOString();
  const window15mIso = new Date(now.getTime() - 15 * 60 * 1000).toISOString();

  // Proteção anti-abuso por IP
  const { count: recentIpCount } = await supabaseAdmin
    .from('audit_logs')
    .select('id', { count: 'exact', head: true })
    .eq('resource', 'client_whatsapp_auth')
    .eq('action', 'client_whatsapp_otp_issued')
    .eq('ip_address', ipHash)
    .gte('created_at', window15mIso);

  if (
    operation === 'request' &&
    (recentIpCount ?? 0) >= CLIENT_WA_OTP_MAX_REQUESTS_15M
  ) {
    res.status(429).json({
      error:
        'Muitas solicitações de código em pouco tempo. Aguarde alguns minutos e tente novamente.',
    });
    return;
  }

  // Somente contas de cliente ativas podem usar confirmação via WhatsApp Business
  if (!profile || profile.role !== 'client' || !profile.is_active) {
    if (operation === 'verify') {
      res.status(401).json({
        error: 'Código inválido ou expirado. Solicite um novo código pelo WhatsApp Business.',
      });
      return;
    }

    // Resposta segura sem enumeração de contas inexistentes/administrativas
    const settingsRow = await getCachedNormalizedSettingsRow(supabaseAdmin);
    const neutralRef = `MQ-${sha256Hex(`${rawIdentifier}:${nowIso}`).slice(0, 4).toUpperCase()}`;
    const studioLink = buildClientRequestWhatsappLoginCodeUrl({
      studioPhone: settingsRow.phone_whatsapp,
      clientFirstName: 'Cliente',
      maskedEmail:
        parsed.kind === 'email' ? maskEmailForWhatsapp(parsed.normalized) : null,
      requestRef: neutralRef,
    });
    res.status(200).json({
      ok: true,
      mode: 'wa_me_business',
      dispatchedAutomatically: false,
      requestRef: neutralRef,
      expiresInMinutes: WHATSAPP_OTP_TTL_MINUTES,
      maskedPhone: null,
      maskedEmail:
        parsed.kind === 'email' ? maskEmailForWhatsapp(parsed.normalized) : null,
      studioWhatsappDisplay: studioLink.studioPhoneDisplay,
      studioWhatsappUrl: studioLink.url,
      message:
        'Se existir uma conta de cliente vinculada a estes dados, geramos o código. Toque no botão abaixo para confirmar pelo WhatsApp Business do estúdio.',
    });
    return;
  }

  // Verifica restrições de identidade (bloqueio/banimento) antes de emitir ou confirmar
  const { data: identityCheckRaw } = await supabaseAdmin.rpc(
    'check_identity_access',
    {
      p_mode: 'login',
      p_email: profile.email,
      p_cpf: null,
      p_phone: profile.phone,
    },
  );
  const identityCheck = toEnginePayload(identityCheckRaw);
  if (identityCheck.allowed === false) {
    res.status(403).json({
      error:
        'Esta conta possui uma restrição ativa e não pode confirmar acesso no momento.',
      restriction: identityCheck,
    });
    return;
  }

  if (operation === 'request') {
    // Limite de solicitações por usuário nos últimos 15 minutos
    const { count: recentUserCount } = await supabaseAdmin
      .from('audit_logs')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', profile.id)
      .eq('resource', 'client_whatsapp_auth')
      .eq('action', 'client_whatsapp_otp_issued')
      .gte('created_at', window15mIso);

    if ((recentUserCount ?? 0) >= CLIENT_WA_OTP_MAX_REQUESTS_15M) {
      res.status(429).json({
        error:
          'Você atingiu o limite de envios recentes. Aguarde alguns minutos antes de solicitar um novo código.',
      });
      return;
    }

    const code = generateNumericOtp6();
    const codeHash = hashLoginCode(code);
    const expiresAt = new Date(
      now.getTime() + WHATSAPP_OTP_TTL_MINUTES * 60 * 1000,
    ).toISOString();
    const challengeId = sha256Hex(
      `${profile.id}:${nowIso}:${generateNumericOtp6()}`,
    ).slice(0, 32);
    const requestRef = `MQ-${challengeId.slice(0, 4).toUpperCase()}`;

    const settingsRow = await getCachedNormalizedSettingsRow(supabaseAdmin);
    const clientWhatsappDigits = normalizeWhatsappPhone(profile.phone);
    const adminDispatch = buildAdminSendWhatsappLoginCodeUrl({
      clientPhone: profile.phone,
      clientName: profile.full_name,
      code,
      expiresInMinutes: WHATSAPP_OTP_TTL_MINUTES,
      requestRef,
    });
    const cloudMessage = buildAdminSendWhatsappLoginCodeMessage({
      clientName: profile.full_name,
      code,
      expiresInMinutes: WHATSAPP_OTP_TTL_MINUTES,
      requestRef,
    });

    let dispatchedAutomatically = false;
    if (
      settingsRow.whatsapp_mode === 'cloud_api' &&
      clientWhatsappDigits
    ) {
      dispatchedAutomatically = await tryDispatchWhatsappCloudApiText({
        destinationPhoneDigits: clientWhatsappDigits,
        message: cloudMessage,
      });
    }

    // Persiste o desafio com o hash do código (nunca em texto puro em audit_logs)
    const { error: auditErr } = await supabaseAdmin.from('audit_logs').insert({
      user_id: profile.id,
      action: 'client_whatsapp_otp_issued',
      resource: 'client_whatsapp_auth',
      details: {
        challenge_id: challengeId,
        code_hash: codeHash,
        expires_at: expiresAt,
        request_ref: requestRef,
        channel: dispatchedAutomatically ? 'cloud_api' : 'wa_me_business',
      },
      ip_address: ipHash,
    });

    if (auditErr) {
      res.status(500).json({
        error: 'Não foi possível gerar o código de confirmação agora. Tente novamente.',
      });
      return;
    }

    // No modo WhatsApp Business gratuito (ou fallback), notifica o painel administrativo
    // em tempo real para Mariane enviar o código em 1 toque pelo WhatsApp Business oficial.
    if (!dispatchedAutomatically) {
      const firstName = extractSafeFirstName(profile.full_name);
      await supabaseAdmin.from('notification_events').insert({
        recipient_role: 'admin',
        event_type: 'whatsapp_login_code_request',
        title: `Código de login WhatsApp · ${firstName}`,
        message: `${profile.full_name || firstName} solicitou confirmação de login pelo WhatsApp Business (Ref. ${requestRef}). Código válido por ${WHATSAPP_OTP_TTL_MINUTES} min.`,
        metadata: {
          category: 'accounts',
          client_id: profile.id,
          client_name: profile.full_name,
          client_phone: profile.phone,
          client_email: profile.email,
          otp_code: code,
          request_ref: requestRef,
          expires_at: expiresAt,
          expires_in_minutes: WHATSAPP_OTP_TTL_MINUTES,
          whatsapp_dispatch_url: adminDispatch.url,
          whatsapp_message: adminDispatch.message,
        },
        is_read: false,
      });
    }

    const studioLink = buildClientRequestWhatsappLoginCodeUrl({
      studioPhone: settingsRow.phone_whatsapp,
      clientFirstName: profile.full_name,
      maskedEmail: maskEmailForWhatsapp(profile.email),
      requestRef,
    });

    res.status(200).json({
      ok: true,
      mode: dispatchedAutomatically ? 'cloud_api' : 'wa_me_business',
      dispatchedAutomatically,
      requestRef,
      expiresInMinutes: WHATSAPP_OTP_TTL_MINUTES,
      maskedPhone: profile.phone ? maskPhoneDisplay(profile.phone) : null,
      maskedEmail: maskEmailForWhatsapp(profile.email),
      studioWhatsappDisplay: studioLink.studioPhoneDisplay,
      studioWhatsappUrl: studioLink.url,
      message: dispatchedAutomatically
        ? `Enviamos seu código de 6 dígitos pelo WhatsApp Business para ${maskPhoneDisplay(profile.phone)}. Digite-o abaixo para entrar.`
        : `Solicitação ${requestRef} registrada! Toque em "Abrir WhatsApp Business" para receber seu código de 6 dígitos pelo WhatsApp do estúdio (${studioLink.studioPhoneDisplay}) e digite-o abaixo.`,
    });
    return;
  }

  // operation === 'verify'
  const cleanCode = stripDigits(typeof body?.code === 'string' ? body.code : '');
  if (cleanCode.length !== WHATSAPP_OTP_LENGTH) {
    res.status(400).json({
      error: `Digite os ${WHATSAPP_OTP_LENGTH} dígitos do código recebido no WhatsApp Business.`,
    });
    return;
  }

  const { data: latestIssuedRows } = await supabaseAdmin
    .from('audit_logs')
    .select('id, details, created_at')
    .eq('user_id', profile.id)
    .eq('resource', 'client_whatsapp_auth')
    .eq('action', 'client_whatsapp_otp_issued')
    .gte('created_at', window15mIso)
    .order('created_at', { ascending: false })
    .limit(1);

  const latestIssued = latestIssuedRows?.[0];
  const issuedDetails =
    latestIssued?.details && typeof latestIssued.details === 'object'
      ? (latestIssued.details as Record<string, unknown>)
      : null;

  const challengeId =
    typeof issuedDetails?.challenge_id === 'string'
      ? issuedDetails.challenge_id
      : '';
  const storedCodeHash =
    typeof issuedDetails?.code_hash === 'string' ? issuedDetails.code_hash : '';
  const expiresAt =
    typeof issuedDetails?.expires_at === 'string'
      ? issuedDetails.expires_at
      : '';

  if (
    !latestIssued ||
    !challengeId ||
    !storedCodeHash ||
    !expiresAt ||
    expiresAt <= nowIso
  ) {
    res.status(401).json({
      error:
        'Código expirado ou não encontrado. Solicite um novo código pelo WhatsApp Business.',
    });
    return;
  }

  // Verifica se o desafio já foi consumido (uso único)
  const { data: priorEvents } = await supabaseAdmin
    .from('audit_logs')
    .select('action, details')
    .eq('user_id', profile.id)
    .eq('resource', 'client_whatsapp_auth')
    .in('action', ['client_whatsapp_otp_verified', 'client_whatsapp_otp_failed'])
    .gte('created_at', latestIssued.created_at);

  const alreadyVerified = (priorEvents ?? []).some((row) => {
    const det =
      row.details && typeof row.details === 'object'
        ? (row.details as Record<string, unknown>)
        : null;
    return (
      row.action === 'client_whatsapp_otp_verified' &&
      det?.challenge_id === challengeId
    );
  });

  if (alreadyVerified) {
    res.status(401).json({
      error:
        'Este código já foi utilizado. Solicite um novo código pelo WhatsApp Business.',
    });
    return;
  }

  const failedCount = (priorEvents ?? []).filter((row) => {
    const det =
      row.details && typeof row.details === 'object'
        ? (row.details as Record<string, unknown>)
        : null;
    return (
      row.action === 'client_whatsapp_otp_failed' &&
      det?.challenge_id === challengeId
    );
  }).length;

  if (failedCount >= CLIENT_WA_OTP_MAX_ATTEMPTS) {
    res.status(429).json({
      error:
        'Limite de tentativas excedido para este código. Solicite um novo código pelo WhatsApp Business.',
    });
    return;
  }

  const providedHash = hashLoginCode(cleanCode);
  if (!timingSafeEqualHex(providedHash, storedCodeHash)) {
    const remaining = Math.max(0, CLIENT_WA_OTP_MAX_ATTEMPTS - (failedCount + 1));
    await supabaseAdmin.from('audit_logs').insert({
      user_id: profile.id,
      action: 'client_whatsapp_otp_failed',
      resource: 'client_whatsapp_auth',
      details: { challenge_id: challengeId, remaining },
      ip_address: ipHash,
    });
    res.status(401).json({
      error:
        remaining > 0
          ? `Código incorreto. Você ainda tem ${remaining} tentativa(s).`
          : 'Código incorreto. Limite de tentativas atingido — solicite um novo código.',
    });
    return;
  }

  // Marca o código como utilizado (uso único)
  await supabaseAdmin.from('audit_logs').insert({
    user_id: profile.id,
    action: 'client_whatsapp_otp_verified',
    resource: 'client_whatsapp_auth',
    details: {
      challenge_id: challengeId,
      request_ref:
        typeof issuedDetails?.request_ref === 'string'
          ? issuedDetails.request_ref
          : null,
    },
    ip_address: ipHash,
  });

  // Garante que a conta esteja confirmada no Supabase Auth (ativa novos cadastros imediatamente)
  await supabaseAdmin.auth.admin
    .updateUserById(profile.id, { email_confirm: true })
    .catch(() => undefined);

  // Gera token único de autenticação do Supabase para iniciar a sessão oficial no navegador
  const { data: linkData, error: linkErr } =
    await supabaseAdmin.auth.admin.generateLink({
      type: 'magiclink',
      email: profile.email,
    });

  const tokenHash = linkData?.properties?.hashed_token ?? null;
  if (linkErr || !tokenHash) {
    res.status(200).json({
      ok: true,
      confirmedOnly: true,
      email: profile.email,
      message:
        'Acesso confirmado pelo WhatsApp Business! Agora basta entrar com seu e-mail e senha.',
    });
    return;
  }

  res.status(200).json({
    ok: true,
    confirmedOnly: false,
    email: profile.email,
    tokenHash,
    message: 'Código confirmado pelo WhatsApp Business! Liberando seu acesso...',
  });
}

// ============================================================================
// Confirmação de WhatsApp no primeiro login (tela do cliente)
// ============================================================================
const WHATSAPP_VERIFICATION_COOLDOWN_SECONDS = 60;

function onlyDigits(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\D/g, '') : '';
}

/**
 * POST /api/client/whatsapp-verification
 *
 * Cria o pedido de confirmação usando `service_role` (a tabela
 * `client_whatsapp_verifications` não tem acesso para `authenticated`).
 * O código é guardado só como hash; a mensagem pronta leva o código para o
 * WhatsApp Business do estúdio, enviada pelo próprio número da cliente
 * (modo gratuito `free_assisted`). O trigger do banco avisa a administração.
 */
async function handleClientWhatsappVerification(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  if ((req.method ?? 'GET').toUpperCase() !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Método não permitido.' });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      error: 'Serviço de confirmação via WhatsApp indisponível no momento.',
    });
    return;
  }

  const bearer = extractBearerToken(req.headers?.authorization);
  if (!bearer) {
    res.status(401).json({ error: 'Entre na sua conta para confirmar o WhatsApp.' });
    return;
  }

  const { data: userData, error: userError } =
    await supabaseAdmin.auth.getUser(bearer);
  const userId = userData?.user?.id ?? null;
  if (userError || !userId) {
    res.status(401).json({ error: 'Sessão expirada. Entre novamente.' });
    return;
  }

  const { data: profile } = await supabaseAdmin
    .from('profiles')
    .select(
      'id, role, full_name, phone, is_active, whatsapp_verified, whatsapp_verified_at',
    )
    .eq('id', userId)
    .maybeSingle();

  if (!profile || profile.is_active === false) {
    res.status(403).json({ error: 'Conta indisponível para confirmação.' });
    return;
  }

  if (profile.role !== 'client') {
    res.status(200).json({
      ok: true,
      verified: true,
      requiresVerification: false,
      message: 'Contas administrativas não usam esta confirmação.',
    });
    return;
  }

  const { data: settingsRow } = await supabaseAdmin
    .from('business_settings')
    .select('*')
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  const requireVerification =
    settingsRow?.require_whatsapp_first_login ?? true;
  const expiryMinutes = Math.min(
    60,
    Math.max(5, Number(settingsRow?.whatsapp_otp_expiry_minutes ?? 15)),
  );
  const dispatchMode =
    settingsRow?.whatsapp_otp_dispatch_mode ?? 'free_assisted';
  const studioDigits = normalizeWhatsappPhone(
    settingsRow?.phone_whatsapp ?? '',
  );

  if (!requireVerification || profile.whatsapp_verified) {
    res.status(200).json({
      ok: true,
      verified: true,
      requiresVerification: false,
      whatsappVerifiedAt: profile.whatsapp_verified_at,
      message: 'WhatsApp já confirmado.',
    });
    return;
  }

  const phone = onlyDigits(profile.phone);
  if (phone.length < 10 || phone.length > 15) {
    res.status(400).json({
      error:
        'Salve um WhatsApp válido com DDI e DDD (10 a 15 dígitos) antes de enviar o código.',
      code: 'invalid_phone',
    });
    return;
  }

  const nowIso = new Date().toISOString();

  await supabaseAdmin
    .from('client_whatsapp_verifications')
    .update({ status: 'expired' })
    .eq('user_id', userId)
    .in('status', ['pending', 'sent_to_whatsapp'])
    .lt('expires_at', nowIso);

  const { data: current } = await supabaseAdmin
    .from('client_whatsapp_verifications')
    .select('id, created_at, expires_at, status')
    .eq('user_id', userId)
    .in('status', ['pending', 'sent_to_whatsapp'])
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (current) {
    const elapsedSeconds =
      (Date.now() - new Date(current.created_at).getTime()) / 1000;
    const retryAfterSeconds = Math.ceil(
      WHATSAPP_VERIFICATION_COOLDOWN_SECONDS - elapsedSeconds,
    );

    if (retryAfterSeconds > 0) {
      res.status(429).json({
        error: `Aguarde ${retryAfterSeconds}s para pedir um novo código.`,
        retryAfterSeconds,
        expiresAt: current.expires_at,
      });
      return;
    }

    await supabaseAdmin
      .from('client_whatsapp_verifications')
      .update({ status: 'revoked' })
      .eq('id', current.id);
  }

  const code = generateNumericOtp6();
  const expiresAt = new Date(
    Date.now() + expiryMinutes * 60 * 1000,
  ).toISOString();

  const { data: created, error: insertError } = await supabaseAdmin
    .from('client_whatsapp_verifications')
    .insert({
      user_id: userId,
      phone,
      code_hash: hashLoginCode(code),
      encrypted_code: null,
      dispatch_mode: dispatchMode,
      status: 'pending',
      expires_at: expiresAt,
      max_attempts: 5,
    })
    .select('id, expires_at')
    .single();

  if (insertError || !created) {
    console.error('[whatsapp-verification] Falha ao criar pedido:', insertError);
    res.status(500).json({
      error: 'Não foi possível gerar o código agora. Tente novamente.',
    });
    return;
  }

  const firstName = extractSafeFirstName(profile.full_name);
  const whatsappMessage =
    `Olá! Sou ${firstName} e quero confirmar meu WhatsApp no estúdio. ` +
    `Código: ${code}`;
  const studioWhatsappUrl = studioDigits
    ? `https://wa.me/${studioDigits}?text=${encodeURIComponent(whatsappMessage)}`
    : null;

  res.status(200).json({
    ok: true,
    verified: false,
    requiresVerification: true,
    requestId: created.id,
    code,
    expiresAt: created.expires_at,
    expiresInMinutes: expiryMinutes,
    dispatchMode,
    phone,
    studioWhatsappDigits: studioDigits || null,
    studioWhatsappUrl,
    message: studioWhatsappUrl
      ? 'Código gerado. Abra o WhatsApp do estúdio e envie a mensagem pronta.'
      : 'Código gerado. Envie o código ao WhatsApp do estúdio.',
  });
}


