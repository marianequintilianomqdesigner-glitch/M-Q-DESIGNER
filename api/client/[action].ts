import {
  extractBearerToken,
  extractRequestIp,
  getAdminPortalSlug,
  getAppBaseUrl,
  hashClientIp,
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
import {
  addMinutesToTime,
  canClientCancelAppointment,
  DEFAULT_BUSINESS_SETTINGS,
  getLocalIsoDate,
  isValidIsoDate,
  normalizeTimeHHMM,
  rangesOverlap,
  timeToMinutes,
  type BusinessSettingsData,
} from '../../src/utils/scheduling.ts';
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
 * - GET  availability    -> retorna horários ocupados (sem PII) e regras de agenda.
 * - GET/POST/PATCH appointments -> consulta, cria e cancela reservas da própria cliente.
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

  if (action === 'resend-confirmation') {
    await handleResendConfirmation(req, res);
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

  if (action === 'security-challenge') {
    await handleSecurityChallenge(req, res);
    return;
  }

  if (action === 'complete-auth-action') {
    await handleCompleteAuthAction(req, res);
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

  const { data } = await supabaseAdmin
    .from('business_settings')
    .select(
      'id, studio_name, phone_whatsapp, cancellation_limit_hours, slot_interval_minutes, morning_start, morning_end, afternoon_start, afternoon_end, night_start, night_end, updated_at',
    )
    .limit(1)
    .maybeSingle();

  if (!data) {
    return DEFAULT_BUSINESS_SETTINGS;
  }

  return {
    id: data.id,
    studioName: data.studio_name || DEFAULT_BUSINESS_SETTINGS.studioName,
    phoneWhatsapp: data.phone_whatsapp ?? '',
    cancellationLimitHours: Number(data.cancellation_limit_hours ?? 24),
    slotIntervalMinutes: Number(data.slot_interval_minutes ?? 30),
    morningStart: normalizeTimeHHMM(data.morning_start),
    morningEnd: normalizeTimeHHMM(data.morning_end),
    afternoonStart: normalizeTimeHHMM(data.afternoon_start),
    afternoonEnd: normalizeTimeHHMM(data.afternoon_end),
    nightStart: normalizeTimeHHMM(data.night_start),
    nightEnd: normalizeTimeHHMM(data.night_end),
    updatedAt: data.updated_at,
  };
}

/**
 * GET /api/client/availability?date=YYYY-MM-DD
 * Retorna apenas os blocos de horários ocupados (sem qualquer dado pessoal de clientes)
 * e as configurações públicas de turnos de atendimento.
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
  if (!isValidIsoDate(date)) {
    res.status(400).json({ error: 'Informe uma data válida no formato AAAA-MM-DD.' });
    return;
  }

  const settings = await loadNormalizedSettings();
  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(200).json({ ok: true, date, settings, occupied: [] });
    return;
  }

  const { data: rows, error } = await supabaseAdmin
    .from('appointments')
    .select('start_time, end_time')
    .eq('scheduled_date', date)
    .in('status', ['pending', 'confirmed', 'completed']);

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

interface CancelClientAppointmentBody {
  action?: string;
  appointmentId?: string;
  cancellationReason?: string;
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

  // GET: lista somente as reservas da cliente autenticada
  if (method === 'GET') {
    const { data: rows, error } = await supabaseAdmin
      .from('appointments')
      .select(
        'id, client_id, service_id, service_name, price, duration_minutes, scheduled_date, start_time, end_time, status, notes, cancellation_reason, created_at',
      )
      .eq('client_id', userId)
      .order('scheduled_date', { ascending: false })
      .order('start_time', { ascending: false });

    if (error) {
      res.status(500).json({ error: 'Falha ao carregar suas reservas.' });
      return;
    }

    res.status(200).json({
      ok: true,
      appointments: rows ?? [],
      settings,
    });
    return;
  }

  // POST: cria reserva com preço e duração autoritativos vindos do catálogo no servidor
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
    if (!isValidIsoDate(scheduledDate) || scheduledDate < getLocalIsoDate()) {
      res.status(400).json({ error: 'Escolha uma data atual ou futura válida.' });
      return;
    }
    if (!startTime) {
      res.status(400).json({ error: 'Escolha um horário válido para o atendimento.' });
      return;
    }

    const { data: service, error: serviceErr } = await supabaseAdmin
      .from('services')
      .select('id, name, price, duration_minutes, buffer_minutes, is_published')
      .eq('id', serviceId)
      .eq('is_published', true)
      .maybeSingle();

    if (serviceErr || !service) {
      res.status(404).json({ error: 'Serviço indisponível ou não encontrado.' });
      return;
    }

    const durationMinutes = Math.max(15, Number(service.duration_minutes) || 60);
    const bufferMinutes = Math.max(0, Number(service.buffer_minutes ?? 15));
    const endTime = addMinutesToTime(startTime, durationMinutes);
    const startMin = timeToMinutes(startTime);
    const endMin = timeToMinutes(endTime);

    if (endMin <= startMin) {
      res.status(400).json({ error: 'Horário excede o encerramento do dia.' });
      return;
    }

    const { data: existingDay } = await supabaseAdmin
      .from('appointments')
      .select('id, start_time, end_time')
      .eq('scheduled_date', scheduledDate)
      .in('status', ['pending', 'confirmed', 'completed']);

    const conflict = (existingDay ?? []).some((item) => {
      const occStart = timeToMinutes(item.start_time);
      const occEnd = timeToMinutes(item.end_time);
      return rangesOverlap(startMin, endMin + bufferMinutes, occStart, occEnd);
    });

    if (conflict) {
      res.status(409).json({
        error: 'Este horário acabou de ser reservado. Escolha outro horário disponível.',
      });
      return;
    }

    const { data: created, error: insertError } = await supabaseAdmin
      .from('appointments')
      .insert({
        client_id: userId,
        service_id: service.id,
        service_name: service.name,
        price: Number(service.price),
        duration_minutes: durationMinutes,
        scheduled_date: scheduledDate,
        start_time: `${startTime}:00`,
        end_time: `${endTime}:00`,
        status: 'pending',
        notes: notes || null,
      })
      .select(
        'id, client_id, service_id, service_name, price, duration_minutes, scheduled_date, start_time, end_time, status, notes, cancellation_reason, created_at',
      )
      .single();

    if (insertError || !created) {
      const msg = (insertError?.message ?? '').toLowerCase();
      const duplicateSlot = msg.includes('duplicate') || msg.includes('unique');
      res.status(duplicateSlot ? 409 : 500).json({
        error: duplicateSlot
          ? 'Este horário já está reservado. Escolha outro horário livre.'
          : 'Não foi possível concluir sua reserva. Tente novamente.',
      });
      return;
    }

    await supabaseAdmin.from('audit_logs').insert({
      user_id: userId,
      action: 'client_appointment_created',
      resource: 'appointments',
      details: {
        appointment_id: created.id,
        service_id: service.id,
        scheduled_date: scheduledDate,
        start_time: startTime,
      },
      ip_address: ipHash,
    });

    res.status(201).json({ ok: true, appointment: created });
    return;
  }

  // PATCH: cancelamento pela própria cliente respeitando antecedência mínima
  const body = readJsonBody<CancelClientAppointmentBody>(req);
  const appointmentId =
    typeof body.appointmentId === 'string' ? body.appointmentId.trim() : '';
  const reason =
    typeof body.cancellationReason === 'string'
      ? body.cancellationReason.trim().slice(0, 300)
      : 'Cancelado pela cliente';

  if (!UUID_PATTERN.test(appointmentId)) {
    res.status(400).json({ error: 'Identificador de reserva inválido.' });
    return;
  }

  const { data: existing, error: fetchErr } = await supabaseAdmin
    .from('appointments')
    .select('id, client_id, scheduled_date, start_time, status')
    .eq('id', appointmentId)
    .eq('client_id', userId)
    .maybeSingle();

  if (fetchErr || !existing) {
    res.status(404).json({ error: 'Reserva não encontrada.' });
    return;
  }

  const policyCheck = canClientCancelAppointment(
    {
      scheduledDate: existing.scheduled_date,
      startTime: existing.start_time,
      status: existing.status,
    },
    settings.cancellationLimitHours,
  );

  if (!policyCheck.allowed) {
    res.status(400).json({
      error: policyCheck.reason ?? 'Não é possível cancelar esta reserva.',
    });
    return;
  }

  const { data: updated, error: updateErr } = await supabaseAdmin
    .from('appointments')
    .update({
      status: 'cancelled',
      cancellation_reason: reason || 'Cancelado pela cliente',
    })
    .eq('id', appointmentId)
    .eq('client_id', userId)
    .select(
      'id, client_id, service_id, service_name, price, duration_minutes, scheduled_date, start_time, end_time, status, notes, cancellation_reason, created_at',
    )
    .single();

  if (updateErr || !updated) {
    res.status(500).json({ error: 'Falha ao cancelar a reserva.' });
    return;
  }

  await supabaseAdmin.from('audit_logs').insert({
    user_id: userId,
    action: 'client_appointment_cancelled',
    resource: 'appointments',
    details: { appointment_id: appointmentId },
    ip_address: ipHash,
  });

  res.status(200).json({ ok: true, appointment: updated });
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

function formatSpTimestamp(date: Date): string {
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      dateStyle: 'short',
      timeStyle: 'medium',
      timeZone: 'America/Sao_Paulo',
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
    const pwdCheck = validatePasswordStrength(newPassword);
    if (!pwdCheck.valid) {
      res.status(400).json({
        error: pwdCheck.reason ?? 'A nova senha não atende aos requisitos mínimos.',
      });
      return;
    }

    const { error: updatePwdError } =
      await supabaseAdmin.auth.admin.updateUserById(user.id, {
        password: newPassword,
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
      timestamp: formatSpTimestamp(new Date()),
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
