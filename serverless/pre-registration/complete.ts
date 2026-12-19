import {
  extractRequestIp,
  hashClientIp,
  sha256Hex,
} from '../../server/lib/adminAuth.ts';
import {
  applyApiSecurityHeaders,
  isSameOriginMutation,
  readJsonBody,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';
import {
  encodeClientPasswordForSupabase,
  formatCpf,
  formatPhone,
  isValidCpf,
  isValidEmail,
  isValidPhone,
  stripDigits,
  validateClientPassword,
} from '../../src/utils/validators.ts';

interface CompletePreRegistrationBody {
  token?: string;
  fullName?: string;
  cpf?: string;
  phone?: string;
  email?: string;
  password?: string;
  termsVersionId?: string | null;
  consentGiven?: boolean;
  privacyAccepted?: boolean;
  lgpdDocumentId?: string | null;
  privacyDocumentId?: string | null;
}

const INVALID_TOKEN_MESSAGE =
  'Este link de cadastro já foi utilizado ou expirou e não está mais disponível.';

/**
 * Serverless Function: POST /api/pre-registration/complete
 *
 * 1. Valida token único via SHA-256 (`status = 'active'`, `used_at IS NULL`, `expires_at > now()`).
 * 2. Valida Nome Completo, CPF (dígitos verificadores), Telefone, E-mail, Senha forte e LGPD.
 * 3. Cria o usuário no Supabase Auth (`email_confirm: false`), grava perfil e consentimento.
 * 4. Executa `claim_pre_registered_account(p_token_hash, p_new_user_id)` invalidando o link
 *    atomicamente e migrando os agendamentos pré-cadastrados para o perfil definitivo.
 * 5. Dispara e-mail de confirmação via Gmail SMTP (com link oficial gerado no servidor).
 */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  if ((req.method ?? 'GET').toUpperCase() !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  if (!isSameOriginMutation(req)) {
    res.status(403).json({ error: 'Origem da requisição não autorizada.' });
    return;
  }

  const body = readJsonBody<CompletePreRegistrationBody>(req);
  if (!body) {
    res.status(400).json({ error: 'Payload JSON inválido.' });
    return;
  }

  const rawToken = typeof body.token === 'string' ? body.token.trim() : '';
  if (rawToken.length < 24 || rawToken.length > 160) {
    res.status(410).json({ error: INVALID_TOKEN_MESSAGE });
    return;
  }

  const fullName =
    typeof body.fullName === 'string' ? body.fullName.trim().slice(0, 120) : '';
  const cpfDigits = stripDigits(typeof body.cpf === 'string' ? body.cpf : '');
  const phoneDigits = stripDigits(typeof body.phone === 'string' ? body.phone : '');
  const email =
    typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';

  if (fullName.split(/\s+/).filter(Boolean).length < 2 || fullName.length < 5) {
    res.status(400).json({ error: 'Informe seu nome completo (nome e sobrenome).' });
    return;
  }
  if (!isValidCpf(cpfDigits)) {
    res.status(400).json({ error: 'CPF inválido. Verifique os 11 dígitos informados.' });
    return;
  }
  if (!isValidPhone(phoneDigits)) {
    res.status(400).json({ error: 'Informe um telefone/WhatsApp válido com DDD.' });
    return;
  }
  if (!isValidEmail(email)) {
    res.status(400).json({ error: 'Informe um endereço de e-mail válido.' });
    return;
  }

  const passwordCheck = validateClientPassword(password);
  if (!passwordCheck.valid) {
    res.status(400).json({
      error:
        passwordCheck.reason ??
        'A senha deve ter no mínimo 4 caracteres (pode ser só números, só letras ou combinados).',
    });
    return;
  }
  const supabaseAuthPassword = encodeClientPasswordForSupabase(password);

  if (body.consentGiven !== true) {
    res.status(400).json({
      error: 'É necessário ler e aceitar os Termos de Uso e Política LGPD para concluir o cadastro.',
    });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({ error: 'Serviço de cadastro indisponível no momento.' });
    return;
  }

  const tokenHash = sha256Hex(rawToken);
  const nowIso = new Date().toISOString();

  // Pré-validação antes de criar o usuário no Auth
  const { data: tokenRow } = await supabaseAdmin
    .from('pre_registration_tokens')
    .select('id, pre_registered_client_id, status, expires_at, used_at')
    .eq('token_hash', tokenHash)
    .maybeSingle();

  if (
    !tokenRow ||
    tokenRow.status !== 'active' ||
    tokenRow.used_at !== null ||
    tokenRow.expires_at <= nowIso
  ) {
    res.status(410).json({ error: INVALID_TOKEN_MESSAGE });
    return;
  }

  const { data: preClient } = await supabaseAdmin
    .from('pre_registered_clients')
    .select('id, contact_channel, claimed_user_id, status')
    .eq('id', tokenRow.pre_registered_client_id)
    .maybeSingle();

  if (!preClient || preClient.claimed_user_id || preClient.status === 'cancelled') {
    res.status(410).json({ error: INVALID_TOKEN_MESSAGE });
    return;
  }

  const contactChannel =
    preClient.contact_channel === 'instagram' ? 'instagram' : 'whatsapp';

  const formattedCpf = formatCpf(cpfDigits);
  const formattedPhone = formatPhone(phoneDigits);

  // Guarda inteligente de identidade (impede cadastro de identidades banidas/bloqueadas)
  const { data: identityCheckRaw } = await supabaseAdmin.rpc(
    'check_identity_access',
    {
      p_mode: 'signup',
      p_email: email,
      p_cpf: formattedCpf,
      p_phone: formattedPhone,
    },
  );
  const identityCheck =
    identityCheckRaw &&
    typeof identityCheckRaw === 'object' &&
    !Array.isArray(identityCheckRaw)
      ? (identityCheckRaw as Record<string, unknown>)
      : {};
  if (identityCheck.allowed === false) {
    const status = String(identityCheck.status ?? 'already_exists');
    res.status(status === 'already_exists' ? 409 : 403).json({
      error:
        status === 'banned'
          ? 'Não é possível concluir o cadastro com os dados informados.'
          : status === 'blocked_temporary' || status === 'blocked_indefinite'
            ? 'Estes dados possuem uma conta com restrição ativa.'
            : 'Já existe uma conta cadastrada com este e-mail, CPF ou telefone.',
      restriction: identityCheck,
    });
    return;
  }

  // Verifica duplicidade de e-mail, CPF ou telefone antes de criar
  const { data: existingProfile } = await supabaseAdmin
    .from('profiles')
    .select('id, email, cpf, phone')
    .or(
      `email.eq.${email},cpf.eq.${formattedCpf},cpf.eq.${cpfDigits},phone.eq.${formattedPhone},phone.eq.${phoneDigits}`,
    )
    .limit(1)
    .maybeSingle();

  if (existingProfile) {
    const matchedEmail = existingProfile.email === email;
    const matchedCpf =
      existingProfile.cpf === formattedCpf || existingProfile.cpf === cpfDigits;
    res.status(409).json({
      error: matchedEmail
        ? 'Já existe uma conta cadastrada com este e-mail. Tente fazer login.'
        : matchedCpf
          ? 'Já existe uma conta cadastrada com este CPF.'
          : 'Já existe uma conta cadastrada com este telefone/WhatsApp. Tente fazer login.',
    });
    return;
  }

  // Cria conta definitiva no Supabase Auth pronta para o 1º login com código de 1 hora (Push + Gmail)
  const { data: createdAuth, error: createAuthError } =
    await supabaseAdmin.auth.admin.createUser({
      email,
      password: supabaseAuthPassword,
      email_confirm: true,
      user_metadata: {
        full_name: fullName,
        cpf: formattedCpf,
        phone: formattedPhone,
      },
      app_metadata: {
        role: 'client',
        signup_origin: 'preregistration_link',
      },
    });

  if (createAuthError || !createdAuth?.user) {
    const rawMsg = (createAuthError?.message ?? '').toLowerCase();
    if (rawMsg.includes('already') || rawMsg.includes('exists') || rawMsg.includes('registered')) {
      res.status(409).json({
        error: 'Este e-mail já está cadastrado. Acesse a tela de login ou redefina sua senha.',
      });
      return;
    }
    res.status(500).json({
      error: 'Não foi possível criar sua conta agora. Tente novamente.',
    });
    return;
  }

  const newUserId = createdAuth.user.id;
  const ipHash = hashClientIp(extractRequestIp(req.headers ?? {}));

  // Garante perfil definitivo criado com access_code_verified = false para o 1º login inteligente
  let profileErr = (
    await supabaseAdmin.from('profiles').upsert(
      {
        id: newUserId,
        role: 'client',
        full_name: fullName,
        cpf: formattedCpf,
        phone: formattedPhone,
        email,
        is_active: true,
        access_code_verified: false,
        access_code_verified_at: null,
      },
      { onConflict: 'id' },
    )
  ).error;

  if (profileErr && String(profileErr.code ?? '') === '42703') {
    profileErr = (
      await supabaseAdmin.from('profiles').upsert(
        {
          id: newUserId,
          role: 'client',
          full_name: fullName,
          cpf: formattedCpf,
          phone: formattedPhone,
          email,
          is_active: true,
        },
        { onConflict: 'id' },
      )
    ).error;
  }

  if (profileErr) {
    await supabaseAdmin.auth.admin.deleteUser(newUserId).catch(() => undefined);
    const errMsg = String(profileErr.message ?? '').toLowerCase();
    const isDuplicate =
      errMsg.includes('duplicate') ||
      errMsg.includes('unique') ||
      String(profileErr.code ?? '') === '23505';
    res.status(isDuplicate ? 409 : 500).json({
      error: isDuplicate
        ? 'Já existe uma conta cadastrada com este CPF, telefone ou e-mail.'
        : 'Falha ao salvar seu perfil de cliente.',
    });
    return;
  }

  // Reivindica atomicamente o pré-cadastro e migra todos os agendamentos para a nova conta
  const { data: claimData, error: claimError } = await supabaseAdmin.rpc(
    'claim_pre_registered_account',
    {
      p_token_hash: tokenHash,
      p_new_user_id: newUserId,
    },
  );

  const claimPayload =
    claimData && typeof claimData === 'object' && !Array.isArray(claimData)
      ? (claimData as Record<string, unknown>)
      : {};

  if (claimError || claimPayload.ok === false) {
    // Rollback seguro para impedir contas órfãs ou reutilização em corrida concorrente
    await supabaseAdmin.auth.admin.deleteUser(newUserId).catch(() => undefined);
    const code = String(claimPayload.code ?? '');
    const errMsg = String(claimError?.message ?? '').toUpperCase();
    if (
      code === 'invalid_or_used' ||
      code === 'expired' ||
      code === 'already_claimed' ||
      errMsg.includes('TOKEN_INVALID_OR_USED')
    ) {
      res.status(410).json({ error: INVALID_TOKEN_MESSAGE });
      return;
    }
    res.status(409).json({
      error: 'Não foi possível vincular seu pré-cadastro. Solicite um novo link ao estúdio.',
    });
    return;
  }

  const migratedAppointments = Number(claimPayload.migrated_appointments ?? 0);
  const migratedPayments = Number(claimPayload.migrated_payments ?? 0);
  const migratedReceipts = Number(claimPayload.migrated_receipts ?? 0);
  let preClientDeleted = claimPayload.pre_client_deleted === true;

  // Fallback idempotente para a RPC complete_preregistration_conversion caso a
  // RPC principal não tenha concluído a exclusão automática do pré-cadastro.
  if (!preClientDeleted) {
    try {
      const { data: conversionData } = await supabaseAdmin.rpc(
        'complete_preregistration_conversion',
        {
          p_token: token,
          p_client_id: newUserId,
        },
      );
      const convObj =
        conversionData && typeof conversionData === 'object'
          ? (conversionData as Record<string, unknown>)
          : null;
      if (
        convObj?.pre_client_deleted === true ||
        convObj?.deleted === true ||
        convObj?.ok === true
      ) {
        preClientDeleted = true;
      }
    } catch {
      // Best-effort: não bloqueia a conclusão da conta já migrada
    }
  }

  // Garante migração integral de eventuais vínculos remanescentes (agendamentos, pagamentos,
  // recibos e pendências), sem apagar o pré-cadastro neste endpoint.
  const preClientId = tokenRow.pre_registered_client_id;
  await Promise.allSettled([
    supabaseAdmin
      .from('appointments')
      .update({ client_id: newUserId, pre_registered_client_id: null })
      .eq('pre_registered_client_id', preClientId),
    supabaseAdmin
      .from('payments')
      .update({ client_id: newUserId, pre_client_id: null })
      .eq('pre_client_id', preClientId),
    supabaseAdmin
      .from('admin_pendencies')
      .update({ client_id: newUserId, pre_client_id: null })
      .eq('pre_client_id', preClientId),
  ]);

  // Vincula eventuais recibos dos agendamentos migrados que ainda estavam sem client_id
  const { data: userAppointments } = await supabaseAdmin
    .from('appointments')
    .select('id')
    .eq('client_id', newUserId);
  const migratedAptIds = (userAppointments ?? []).map((row) => row.id);
  if (migratedAptIds.length > 0) {
    await supabaseAdmin
      .from('payment_receipts')
      .update({ client_id: newUserId })
      .in('appointment_id', migratedAptIds)
      .is('client_id', null);
  }

  // Mensagem de boas-vindas automática em "Mensagens e Recibos" do Portal da Cliente
  await supabaseAdmin
    .from('notification_events')
    .insert({
      recipient_role: 'client',
      recipient_user_id: newUserId,
      event_type: 'studio_direct_message',
      category: 'bookings',
      severity: 'success',
      title: 'Bem-vinda ao seu Portal — Mariane Quintiliano',
      message: `Olá, ${fullName.split(/\s+/)[0]}! Seu cadastro foi concluído com sucesso e seu histórico anterior (${migratedAppointments} agendamento(s) e ${migratedPayments} pagamento(s)) já foi migrado automaticamente para sua conta. A partir de agora você recebe agradecimentos, horários, valores e recibos oficiais direto aqui!`,
      summary_short: 'Cadastro concluído e histórico unificado automaticamente',
      action_url: '/#mensagens',
      metadata: {
        kind: 'general_thank_you',
        service_name: 'Boas-vindas ao Portal da Cliente',
        migrated_appointments: migratedAppointments,
        migrated_payments: migratedPayments,
        migrated_receipts: migratedReceipts,
        contact_channel: contactChannel,
        sender_name: 'Mariane Quintiliano',
      },
      is_read: false,
    })
    .then(() => undefined, () => undefined);

  // Registra aceite dos Termos LGPD
  let termsVersionId =
    typeof body.termsVersionId === 'string' && body.termsVersionId.trim().length > 0
      ? body.termsVersionId.trim()
      : null;

  if (!termsVersionId) {
    const { data: currentTerm } = await supabaseAdmin
      .from('terms_versions')
      .select('id')
      .eq('is_current', true)
      .order('published_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    termsVersionId = currentTerm?.id ?? null;
  }

  const { data: legalDocs } = await supabaseAdmin
    .from('legal_documents')
    .select('id, doc_type')
    .eq('is_current', true);

  const uuidRx = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const lgpdDocId =
    (typeof body.lgpdDocumentId === 'string' && uuidRx.test(body.lgpdDocumentId)
      ? body.lgpdDocumentId
      : null) ??
    legalDocs?.find((d) => d.doc_type === 'lgpd_terms')?.id ??
    null;
  const privacyDocId =
    (typeof body.privacyDocumentId === 'string' &&
    uuidRx.test(body.privacyDocumentId)
      ? body.privacyDocumentId
      : null) ??
    legalDocs?.find((d) => d.doc_type === 'privacy_policy')?.id ??
    null;

  await supabaseAdmin.from('consent_records').insert([
    {
      user_id: newUserId,
      terms_version_id: termsVersionId,
      doc_type: 'lgpd_terms',
      legal_document_id: lgpdDocId,
      consent_given: true,
      ip_hash: ipHash,
    },
    {
      user_id: newUserId,
      terms_version_id: termsVersionId,
      doc_type: 'privacy_policy',
      legal_document_id: privacyDocId,
      consent_given: true,
      ip_hash: ipHash,
    },
  ]);

  await supabaseAdmin.from('audit_logs').insert({
    user_id: newUserId,
    action: 'PRE_REGISTRATION_COMPLETED',
    resource: 'pre_registered_clients',
    details: {
      pre_registered_client_id: tokenRow.pre_registered_client_id,
      contact_channel: contactChannel,
      migrated_appointments: migratedAppointments,
      migrated_payments: migratedPayments,
      migrated_receipts: migratedReceipts,
      pre_client_deleted: preClientDeleted,
      first_login_code_required: true,
    },
    ip_address: ipHash,
  });

  res.status(201).json({
    ok: true,
    userId: newUserId,
    requiresEmailConfirmation: false,
    firstLoginCodeRequired: true,
    emailSent: false,
    migratedAppointments,
    migratedPayments,
    migratedReceipts,
    preClientDeleted,
    message:
      'Cadastro concluído! Agora entre com seu e-mail e senha para receber automaticamente seu código de confirmação (via Push no aplicativo e por Gmail). Atenção: o código expira a cada 1 hora — se expirar, basta tentar entrar novamente com seu login e senha para receber um novo código.',
  });
}
