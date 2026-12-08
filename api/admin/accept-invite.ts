import {
  formatCpf,
  formatPhone,
  isValidCpf,
  isValidPhone,
  stripDigits,
  validatePasswordStrength,
} from '../../src/utils/validators.ts';
import {
  extractRequestIp,
  hashInviteToken,
} from '../../server/lib/adminAuth.ts';
import {
  applyApiSecurityHeaders,
  readJsonBody,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import { sendSignupConfirmationEmail } from '../../server/lib/confirmEmail.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';

interface AcceptInviteBody {
  token?: string;
  cpf?: string;
  phone?: string;
  password?: string;
}

/**
 * Serverless Function: POST /api/admin/accept-invite
 * Conclui o resgate de um convite temporário válido: valida prazo estrito,
 * confere CPF e telefone informados pela proprietária, cria a conta no Supabase Auth,
 * grava o perfil com role = 'admin' e marca o convite como 'accepted'.
 */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Método não permitido.' });
    return;
  }

  const body = readJsonBody<AcceptInviteBody>(req);
  const rawToken = typeof body.token === 'string' ? body.token.trim() : '';
  const rawCpf = typeof body.cpf === 'string' ? body.cpf : '';
  const rawPhone = typeof body.phone === 'string' ? body.phone : '';
  const password = typeof body.password === 'string' ? body.password : '';

  if (!rawToken || rawToken.length < 16) {
    res.status(400).json({ error: 'Token de convite inválido.' });
    return;
  }
  if (!isValidCpf(rawCpf)) {
    res.status(400).json({ error: 'Informe um CPF válido para confirmação.' });
    return;
  }
  if (!isValidPhone(rawPhone)) {
    res.status(400).json({ error: 'Informe um telefone válido para confirmação.' });
    return;
  }

  const pwdCheck = validatePasswordStrength(password);
  if (!pwdCheck.valid) {
    res.status(400).json({ error: pwdCheck.reason ?? 'Senha pessoal inválida.' });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      error: 'Serviço de ativação administrativa não configurado no servidor.',
    });
    return;
  }

  const tokenHash = hashInviteToken(rawToken);
  const { data: invite, error: inviteError } = await supabaseAdmin
    .from('admin_invitations')
    .select('id, full_name, cpf, email, phone, expires_at, status')
    .eq('token_hash', tokenHash)
    .maybeSingle();

  if (inviteError || !invite) {
    res.status(404).json({ error: 'Convite não localizado ou inválido.' });
    return;
  }

  if (invite.status !== 'pending') {
    res.status(410).json({
      error:
        invite.status === 'expired'
          ? 'Convite expirado. Solicite um novo convite à proprietária.'
          : 'Este convite não está mais disponível para ativação.',
    });
    return;
  }

  if (Date.now() >= new Date(invite.expires_at).getTime()) {
    await supabaseAdmin
      .from('admin_invitations')
      .update({ status: 'expired' })
      .eq('id', invite.id);

    res.status(410).json({
      error:
        'O prazo deste convite expirou. Cadastros retroativos não são permitidos.',
    });
    return;
  }

  const submittedCpfDigits = stripDigits(rawCpf);
  const expectedCpfDigits = stripDigits(invite.cpf);
  const submittedPhoneDigits = stripDigits(rawPhone);
  const expectedPhoneDigits = stripDigits(invite.phone);

  if (
    submittedCpfDigits !== expectedCpfDigits ||
    submittedPhoneDigits !== expectedPhoneDigits
  ) {
    res.status(400).json({
      error:
        'CPF ou telefone não conferem com os dados pré-cadastrados pela proprietária.',
    });
    return;
  }

  const normalizedCpf = formatCpf(expectedCpfDigits);
  const normalizedPhone = formatPhone(invite.phone);

  const { data: createdAuth, error: createUserError } =
    await supabaseAdmin.auth.admin.createUser({
      email: invite.email.toLowerCase(),
      password,
      // A conta administrativa também nasce pendente: sem confirmar o e-mail
      // ninguém entra no portal, mesmo com o código de convite em mãos.
      email_confirm: false,
      user_metadata: {
        full_name: invite.full_name,
        cpf: normalizedCpf,
        phone: normalizedPhone,
      },
      app_metadata: {
        role: 'admin',
      },
    });

  if (createUserError || !createdAuth.user) {
    res.status(409).json({
      error:
        'Não foi possível ativar esta conta. Verifique se o e-mail, CPF ou telefone já está cadastrado.',
    });
    return;
  }

  const userId = createdAuth.user.id;
  const { error: profileError } = await supabaseAdmin
    .from('profiles')
    .upsert(
      {
        id: userId,
        role: 'admin',
        full_name: invite.full_name,
        cpf: normalizedCpf,
        phone: normalizedPhone,
        email: invite.email.toLowerCase(),
        is_active: true,
      },
      { onConflict: 'id' },
    );

  if (profileError) {
    res.status(500).json({
      error: 'Conta criada, porém houve falha ao configurar o perfil administrativo.',
    });
    return;
  }

  const acceptedAt = new Date().toISOString();
  await supabaseAdmin
    .from('admin_invitations')
    .update({
      status: 'accepted',
      accepted_at: acceptedAt,
    })
    .eq('id', invite.id);

  const ipAddress = extractRequestIp(req.headers ?? {});
  await supabaseAdmin.from('audit_logs').insert({
    user_id: userId,
    action: 'admin_invite_accepted',
    resource: 'admin_invitations',
    details: {
      invitation_id: invite.id,
      role: 'admin',
      email_confirmed: false,
    },
    ip_address: ipAddress,
  });

  // Dispara a confirmação de e-mail: o acesso só é liberado depois do código.
  const confirmation = await sendSignupConfirmationEmail(
    invite.email.toLowerCase(),
  );

  await supabaseAdmin.from('audit_logs').insert({
    user_id: userId,
    action: confirmation.ok
      ? 'admin_invite_confirmation_sent'
      : 'admin_invite_confirmation_failed',
    resource: 'auth',
    details: { email_confirmation_sent: confirmation.ok },
    ip_address: ipAddress,
  });

  res.status(201).json({
    ok: true,
    emailConfirmationRequired: true,
    emailConfirmationSent: confirmation.ok,
    message: confirmation.ok
      ? 'Conta administrativa criada. Confirme o e-mail para liberar o acesso ao portal.'
      : 'Conta administrativa criada, mas o e-mail de confirmação não pôde ser enviado agora.',
    admin: {
      id: userId,
      role: 'admin',
      fullName: invite.full_name,
      email: invite.email.toLowerCase(),
    },
  });
}
