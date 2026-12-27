import {
  useEffect,
  useMemo,
  useState,
  type FormEvent,
} from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  MailCheck,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { BrandLogo } from '../brand/BrandLogo';
import { useMandatoryPushGate } from '../../hooks/useMandatoryPushGate';
import { PushPermissionGateCard } from './PushPermissionGateCard';
import { apiFetch } from '../../lib/apiFetch';
import {
  bootstrapSupabaseClient,
  clearLocalPersistedSupabaseSession,
  createEphemeralAuthClient,
  getSupabaseClient,
} from '../../lib/supabase';
import type { UserRole } from '../../types/database';
import type {
  EmailAuthActionType,
  ParsedAuthCallback,
} from '../../utils/authCallback';
import {
  evaluatePasswordStrength,
  resolvePostRecoveryDestination,
  validateRecoveryNewPasswordStep,
} from '../../utils/passwordRecoveryFlow';
import { clearAllPrivateSessionData } from '../../utils/sessionIsolation';
import {
  formatCpf,
  formatPhone,
  isValidCpf,
  isValidPhone,
  stripDigits,
} from '../../utils/validators';

interface AuthEmailActionScreenProps {
  readonly callback: ParsedAuthCallback;
  readonly isMobile: boolean;
  readonly onExitToHome: (targetPath?: string) => void;
}

interface SecurityChallengeState {
  readonly locked: boolean;
  readonly attemptsRemaining: number;
  readonly accountRole: UserRole;
  readonly isAdminAccount: boolean;
  readonly maskedEmail: string;
  readonly maskedCpf: string | null;
  readonly maskedPhone: string | null;
  readonly maskedFirstName: string | null;
  readonly requiresCpf: boolean;
  readonly requiresPhoneLast4: boolean;
  readonly requiresFirstName: boolean;
  readonly requiresEmailConfirm: boolean;
  readonly needsProfileCompletion: boolean;
}

type ScreenPhase =
  | 'verifying-link'
  | 'invalid-link'
  | 'locked'
  | 'challenge'
  | 'new-password'
  | 'completed';

interface ActionCopy {
  readonly badge: string;
  readonly title: string;
  readonly subtitle: string;
  readonly submitLabel: string;
  readonly needsPasswordStep: boolean;
}

const ACTION_COPY: Readonly<Record<EmailAuthActionType, ActionCopy>> = {
  recovery: {
    badge: 'RECUPERAÇÃO DE ACESSO',
    title: 'Redefinição de Senha',
    subtitle:
      'Confirme as perguntas de segurança da sua conta no servidor antes de criar uma nova senha.',
    submitLabel: 'Salvar nova senha',
    needsPasswordStep: true,
  },
  signup: {
    badge: 'CONFIRMAÇÃO DE CADASTRO',
    title: 'Ativar sua Conta',
    subtitle:
      'Valide seus dados de titularidade para confirmar seu cadastro com segurança.',
    submitLabel: 'Confirmar e ativar conta',
    needsPasswordStep: false,
  },
  email_change: {
    badge: 'ATUALIZAÇÃO CADASTRAL',
    title: 'Confirmar Novo E-mail',
    subtitle:
      'Responda às perguntas de segurança para sincronizar seu novo e-mail no banco de dados.',
    submitLabel: 'Confirmar alteração de e-mail',
    needsPasswordStep: false,
  },
  magiclink: {
    badge: 'ACESSO SEGURO',
    title: 'Validar Acesso Exclusivo',
    subtitle:
      'Confirme sua identidade antes de liberar a sessão vinculada a este link.',
    submitLabel: 'Validar e acessar',
    needsPasswordStep: false,
  },
  invite: {
    badge: 'CONVITE EXCLUSIVO',
    title: 'Concluir Ativação',
    subtitle:
      'Confirme os dados da conta convidada e crie sua senha pessoal de acesso.',
    submitLabel: 'Ativar conta e salvar senha',
    needsPasswordStep: true,
  },
};

function resolveDevPreviewChallenge(
  callback: ParsedAuthCallback,
): SecurityChallengeState | null {
  if (!import.meta.env.DEV || typeof window === 'undefined') {
    return null;
  }
  if (callback.hasVerificationCredential) {
    return null;
  }
  const params = new URLSearchParams(window.location.search);
  const previewAction = params.get('previewAction');
  if (!previewAction) return null;

  const previewRole = params.get('previewRole');
  const isAdmin = previewRole === 'owner' || previewRole === 'admin';

  return {
    locked: false,
    attemptsRemaining: 3,
    accountRole: isAdmin ? (previewRole as UserRole) : 'client',
    isAdminAccount: isAdmin,
    maskedEmail: isAdmin ? 'ma***@mqdesigner.com' : 'ca***@cliente.com',
    maskedCpf: '12*.***.***-**',
    maskedPhone: '(69) *****-••••',
    maskedFirstName: isAdmin ? 'M******' : null,
    requiresCpf: true,
    requiresPhoneLast4: true,
    requiresFirstName: isAdmin,
    requiresEmailConfirm: false,
    needsProfileCompletion: false,
  };
}

export function AuthEmailActionScreen({
  callback,
  isMobile,
  onExitToHome,
}: AuthEmailActionScreenProps) {
  const copy = ACTION_COPY[callback.actionType];
  const devPreview = useMemo(
    () => resolveDevPreviewChallenge(callback),
    [callback],
  );
  const pushGate = useMandatoryPushGate();
  const requiresPushForInvite = callback.actionType === 'invite';

  const [phase, setPhase] = useState<ScreenPhase>(() =>
    devPreview ? 'challenge' : 'verifying-link',
  );
  // Tokens mantidos estritamente em memória do componente (nunca em localStorage)
  const [accessToken, setAccessToken] = useState<string | null>(() =>
    devPreview ? 'dev-preview-token' : null,
  );
  const [ephemeralRefreshToken, setEphemeralRefreshToken] = useState<
    string | null
  >(null);
  const [resetAuthorizationToken, setResetAuthorizationToken] = useState<
    string | null
  >(null);
  const [challenge, setChallenge] = useState<SecurityChallengeState | null>(
    () => devPreview,
  );
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);

  // Respostas das perguntas de segurança (verificadas no servidor no Passo 1)
  const [cpfAnswer, setCpfAnswer] = useState<string>('');
  const [phoneLast4Answer, setPhoneLast4Answer] = useState<string>('');
  const [firstNameAnswer, setFirstNameAnswer] = useState<string>('');
  const [emailConfirmAnswer, setEmailConfirmAnswer] = useState<string>('');

  // Campos de conclusão (quando o perfil legado ainda tinha placeholder)
  const [completionCpf, setCompletionCpf] = useState<string>('');
  const [completionPhone, setCompletionPhone] = useState<string>('');

  // Nova senha (Passo 2: redefinição de senha e convite)
  const [newPassword, setNewPassword] = useState<string>('');
  const [confirmPassword, setConfirmPassword] = useState<string>('');
  const [showNewPassword, setShowNewPassword] = useState<boolean>(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState<boolean>(false);

  // Destino seguro pós-conclusão (retornado pelo servidor)
  const [completedRedirectPath, setCompletedRedirectPath] = useState<string>('/');
  const [completedRole, setCompletedRole] = useState<UserRole>('client');

  // Proteção contra indexação de telas de callback de e-mail
  useEffect(() => {
    let meta = document.querySelector<HTMLMetaElement>('meta[name="robots"]');
    const created = !meta;
    const prevContent = meta?.content ?? '';
    if (!meta) {
      meta = document.createElement('meta');
      meta.name = 'robots';
      document.head.appendChild(meta);
    }
    meta.content = 'noindex, nofollow';

    return () => {
      if (created && meta) {
        meta.remove();
      } else if (meta) {
        meta.content = prevContent;
      }
    };
  }, []);

  const clearTransientCredentials = () => {
    clearAllPrivateSessionData({ supabaseClient: getSupabaseClient() });
    clearLocalPersistedSupabaseSession();
    setAccessToken(null);
    setEphemeralRefreshToken(null);
    setResetAuthorizationToken(null);
    setNewPassword('');
    setConfirmPassword('');
  };

  // Etapa 0: consome o token do link de e-mail em cliente EFÊMERO (somente memória,
  // sem gravar no localStorage) e carrega o desafio de segurança no servidor.
  useEffect(() => {
    if (devPreview) return;

    // Em redefinição de senha, limpa imediatamente qualquer sessão local anterior
    // para garantir que fechar ou sair da tela nunca deixe a conta antiga logada.
    if (callback.actionType === 'recovery') {
      clearAllPrivateSessionData({ supabaseClient: getSupabaseClient() });
      clearLocalPersistedSupabaseSession();
    }

    let active = true;

    const verifyEmailLink = async () => {
      if (callback.errorCode || callback.errorDescription) {
        setStatusMessage(
          'Este link de verificação expirou ou já foi utilizado anteriormente. Solicite um novo link de redefinição.',
        );
        setPhase('invalid-link');
        return;
      }

      if (!callback.hasVerificationCredential) {
        setStatusMessage(
          'Link de redefinição ausente, expirado ou já utilizado. Solicite um novo link para redefinir sua senha com segurança.',
        );
        setPhase('invalid-link');
        return;
      }

      const ephemeralClient = await createEphemeralAuthClient();
      if (!active) return;

      if (!ephemeralClient) {
        setStatusMessage(
          'Serviço de autenticação indisponível no momento. Tente novamente em instantes.',
        );
        setPhase('invalid-link');
        return;
      }

      try {
        let sessionToken: string | null = null;
        let refreshToken: string | null = null;

        if (callback.tokenHash) {
          const { data, error } = await ephemeralClient.auth.verifyOtp({
            token_hash: callback.tokenHash,
            type: callback.actionType,
          });
          if (error || !data.session?.access_token) {
            if (active) {
              setStatusMessage(
                'Link inválido, expirado ou já utilizado. Por segurança, cada link funciona apenas uma vez.',
              );
              setPhase('invalid-link');
            }
            return;
          }
          sessionToken = data.session.access_token;
          refreshToken = data.session.refresh_token ?? null;
        } else if (callback.code) {
          const { data, error } =
            await ephemeralClient.auth.exchangeCodeForSession(callback.code);
          if (error || !data.session?.access_token) {
            if (active) {
              setStatusMessage(
                'Código de validação expirado ou inválido. Solicite um novo e-mail.',
              );
              setPhase('invalid-link');
            }
            return;
          }
          sessionToken = data.session.access_token;
          refreshToken = data.session.refresh_token ?? null;
        } else if (callback.accessToken && callback.refreshToken) {
          const { data, error } = await ephemeralClient.auth.setSession({
            access_token: callback.accessToken,
            refresh_token: callback.refreshToken,
          });
          if (error || !data.session?.access_token) {
            if (active) {
              setStatusMessage(
                'Sessão de validação expirada. Solicite um novo link por e-mail.',
              );
              setPhase('invalid-link');
            }
            return;
          }
          sessionToken = data.session.access_token;
          refreshToken = data.session.refresh_token ?? null;
        } else {
          if (active) {
            setStatusMessage(
              'Acesso direto bloqueado. Utilize o link exclusivo recebido no seu e-mail para realizar esta alteração.',
            );
            setPhase('invalid-link');
          }
          return;
        }

        // Remove imediatamente tokens/códigos da barra de endereço após o consumo
        if (typeof window !== 'undefined') {
          window.history.replaceState(null, '', window.location.pathname);
        }

        const challengeResponse = await apiFetch('/api/client/security-challenge', {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${sessionToken}`,
          },
        });

        const payload = (await challengeResponse.json().catch(() => ({}))) as Partial<
          SecurityChallengeState & { ok?: boolean; error?: string }
        >;

        if (!active) return;

        if (challengeResponse.status === 429 || payload.locked) {
          setStatusMessage(
            payload.error ??
              'Verificação bloqueada por excesso de tentativas incorretas.',
          );
          setPhase('locked');
          return;
        }

        if (!challengeResponse.ok || !payload.ok) {
          setStatusMessage(
            payload.error ??
              'Não foi possível validar este link com segurança. Solicite um novo envio.',
          );
          setPhase('invalid-link');
          return;
        }

        setAccessToken(sessionToken);
        setEphemeralRefreshToken(refreshToken);
        setResetAuthorizationToken(null);
        setChallenge({
          locked: false,
          attemptsRemaining: payload.attemptsRemaining ?? 3,
          accountRole: payload.accountRole ?? 'client',
          isAdminAccount: Boolean(payload.isAdminAccount),
          maskedEmail: payload.maskedEmail ?? '***',
          maskedCpf: payload.maskedCpf ?? null,
          maskedPhone: payload.maskedPhone ?? null,
          maskedFirstName: payload.maskedFirstName ?? null,
          requiresCpf: Boolean(payload.requiresCpf),
          requiresPhoneLast4: Boolean(payload.requiresPhoneLast4),
          requiresFirstName: Boolean(payload.requiresFirstName),
          requiresEmailConfirm: Boolean(payload.requiresEmailConfirm),
          needsProfileCompletion: Boolean(payload.needsProfileCompletion),
        });
        setPhase('challenge');
      } catch {
        if (active) {
          setStatusMessage(
            'Não foi possível conectar ao servidor de segurança. Tente abrir o link novamente.',
          );
          setPhase('invalid-link');
        }
      }
    };

    void verifyEmailLink();
    return () => {
      active = false;
    };
  }, [callback, devPreview]);

  const validateChallengeInputsLocally = (): string | null => {
    if (!challenge) return 'Desafio de segurança indisponível.';
    if (challenge.requiresCpf && !isValidCpf(cpfAnswer)) {
      return 'Informe o CPF completo (11 dígitos válidos) cadastrado nesta conta.';
    }
    if (
      challenge.requiresPhoneLast4 &&
      stripDigits(phoneLast4Answer).length !== 4
    ) {
      return 'Informe exatamente os 4 últimos dígitos do telefone cadastrado.';
    }
    if (
      challenge.requiresFirstName &&
      firstNameAnswer.trim().length < 2
    ) {
      return 'Informe o primeiro nome cadastrado nesta conta.';
    }
    if (
      challenge.requiresEmailConfirm &&
      !emailConfirmAnswer.trim().includes('@')
    ) {
      return 'Confirme o endereço de e-mail completo vinculado à conta.';
    }
    return null;
  };

  /**
   * Passo 1 de 2: confirma as respostas de segurança diretamente no servidor
   * ANTES de liberar a tela de criação da nova senha.
   */
  const verifyStep1OnServer = async () => {
    if (!challenge || !accessToken) return;

    // Simulação fiel em ambiente DEV de preview (para testes automatizados e inspeção)
    if (devPreview) {
      const normalizedCpf = stripDigits(cpfAnswer);
      const normalizedLast4 = stripDigits(phoneLast4Answer);
      const normalizedFirst = firstNameAnswer.trim().toLowerCase();
      const cpfMatches = !challenge.requiresCpf || normalizedCpf === '12345678909';
      const phoneMatches =
        !challenge.requiresPhoneLast4 || normalizedLast4 === '7766';
      const nameMatches =
        !challenge.requiresFirstName || normalizedFirst === 'mariane';

      if (!cpfMatches || !phoneMatches || !nameMatches) {
        const nextRemaining = Math.max(0, challenge.attemptsRemaining - 1);
        setChallenge((prev) =>
          prev ? { ...prev, attemptsRemaining: nextRemaining } : prev,
        );
        if (nextRemaining === 0) {
          setStatusMessage(
            'Limite de 3 tentativas incorretas atingido. Por segurança, esta verificação foi bloqueada.',
          );
          setPhase('locked');
          return;
        }
        setErrorMessage(
          `As respostas de segurança não conferem com os dados cadastrados nesta conta. Restam ${nextRemaining} ${nextRemaining === 1 ? 'tentativa' : 'tentativas'}.`,
        );
        return;
      }

      setResetAuthorizationToken('dev-preview-reset-auth-token');
      setErrorMessage(null);
      setPhase('new-password');
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);
    try {
      const response = await apiFetch('/api/client/complete-auth-action', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          actionType: callback.actionType,
          verifyOnly: true,
          cpfAnswer,
          phoneLast4Answer,
          firstNameAnswer,
          emailConfirmAnswer,
        }),
      });

      const data = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        verified?: boolean;
        locked?: boolean;
        attemptsRemaining?: number;
        resetAuthorizationToken?: string;
        error?: string;
      };

      if (response.status === 429 || data.locked) {
        clearTransientCredentials();
        setStatusMessage(
          data.error ??
            'Limite de tentativas atingido. Por segurança, esta verificação foi bloqueada.',
        );
        setPhase('locked');
        return;
      }

      if (!response.ok || !data.ok || !data.verified) {
        if (typeof data.attemptsRemaining === 'number') {
          setChallenge((prev) =>
            prev
              ? { ...prev, attemptsRemaining: data.attemptsRemaining as number }
              : prev,
          );
        }
        setResetAuthorizationToken(null);
        setErrorMessage(
          data.error ??
            'As respostas de segurança não conferem com os dados cadastrados nesta conta.',
        );
        return;
      }

      setResetAuthorizationToken(
        typeof data.resetAuthorizationToken === 'string' &&
          data.resetAuthorizationToken.trim()
          ? data.resetAuthorizationToken.trim()
          : 'verified-in-session',
      );
      setErrorMessage(null);
      setPhase('new-password');
    } catch {
      setErrorMessage(
        'Erro de conexão ao confirmar suas respostas de segurança. Verifique sua internet e tente novamente.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const executeServerCompletion = async () => {
    if (!challenge || !accessToken) return;

    if (copy.needsPasswordStep) {
      if (!resetAuthorizationToken) {
        setPhase('challenge');
        setErrorMessage(
          'Confirme primeiro as perguntas de segurança antes de definir a nova senha.',
        );
        return;
      }
      const passwordValidation = validateRecoveryNewPasswordStep({
        accountRole: challenge.accountRole,
        newPassword,
        confirmPassword,
      });
      if (!passwordValidation.valid) {
        setErrorMessage(passwordValidation.error);
        return;
      }
    }

    if (
      challenge.needsProfileCompletion &&
      completionCpf.trim() &&
      !isValidCpf(completionCpf)
    ) {
      setErrorMessage('CPF complementar inválido. Verifique os dígitos.');
      return;
    }
    if (
      challenge.needsProfileCompletion &&
      completionPhone.trim() &&
      !isValidPhone(completionPhone)
    ) {
      setErrorMessage('Telefone complementar inválido.');
      return;
    }

    // Modo preview em desenvolvimento
    if (devPreview) {
      if (typeof window !== 'undefined') {
        window.history.replaceState(null, '', window.location.pathname);
      }
      const previewDestination = resolvePostRecoveryDestination(
        challenge.accountRole,
        challenge.isAdminAccount ? '/gestao-mq-privado' : '/#entrar',
      );
      clearTransientCredentials();
      setCompletedRole(challenge.accountRole);
      setCompletedRedirectPath(previewDestination);
      setStatusMessage(
        callback.actionType === 'recovery'
          ? 'Sua nova senha foi salva com segurança. Utilize a nova credencial para entrar na sua conta.'
          : copy.needsPasswordStep
            ? 'Sua nova senha foi validada e aplicada com sucesso.'
            : 'Operação validada e concluída com sucesso.',
      );
      setPhase('completed');
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);
    try {
      const response = await apiFetch('/api/client/complete-auth-action', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          actionType: callback.actionType,
          resetAuthorizationToken: resetAuthorizationToken ?? undefined,
          cpfAnswer,
          phoneLast4Answer,
          firstNameAnswer,
          emailConfirmAnswer,
          newPassword: copy.needsPasswordStep ? newPassword : undefined,
          completionCpf: completionCpf || undefined,
          completionPhone: completionPhone || undefined,
        }),
      });

      const data = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        locked?: boolean;
        attemptsRemaining?: number;
        role?: UserRole;
        redirectPath?: string;
        message?: string;
      };

      if (response.status === 429 || data.locked) {
        clearTransientCredentials();
        setStatusMessage(
          data.error ??
            'Limite de tentativas atingido. Por segurança, esta verificação foi bloqueada.',
        );
        setPhase('locked');
        return;
      }

      if (!response.ok || !data.ok) {
        if (typeof data.attemptsRemaining === 'number') {
          setChallenge((prev) =>
            prev
              ? { ...prev, attemptsRemaining: data.attemptsRemaining as number }
              : prev,
          );
        }
        if (response.status === 403 && phase === 'new-password') {
          // Respostas ou autorização inválida: retorna ao Passo 1
          setResetAuthorizationToken(null);
          setPhase('challenge');
        }
        setErrorMessage(
          data.error ??
            'Não foi possível validar os dados informados. Revise e tente novamente.',
        );
        return;
      }

      // Garante remoção de quaisquer resíduos da URL após conclusão
      if (typeof window !== 'undefined') {
        window.history.replaceState(null, '', window.location.pathname);
      }

      // Somente no fluxo de Acesso Mágico (magiclink), após aprovação das
      // perguntas de segurança no servidor, persiste a sessão no cliente principal.
      // Em redefinição de senha, cadastro, convite e troca de e-mail, NUNCA
      // mantém sessão automática — o usuário faz login explícito com sua senha.
      if (
        callback.actionType === 'magiclink' &&
        accessToken &&
        ephemeralRefreshToken
      ) {
        const mainClient =
          getSupabaseClient() ?? (await bootstrapSupabaseClient());
        if (mainClient) {
          await mainClient.auth
            .setSession({
              access_token: accessToken,
              refresh_token: ephemeralRefreshToken,
            })
            .catch(() => undefined);
        }
        setAccessToken(null);
        setEphemeralRefreshToken(null);
        setResetAuthorizationToken(null);
      } else {
        clearTransientCredentials();
      }

      const resolvedRole = data.role ?? challenge.accountRole;
      setCompletedRole(resolvedRole);
      setCompletedRedirectPath(
        callback.actionType === 'recovery'
          ? resolvePostRecoveryDestination(resolvedRole, data.redirectPath)
          : (data.redirectPath ?? '/'),
      );
      setStatusMessage(
        data.message ??
          (callback.actionType === 'recovery'
            ? 'Sua nova senha foi salva com segurança. Utilize a nova credencial para entrar na sua conta.'
            : 'Alteração concluída e registrada com segurança.'),
      );
      setPhase('completed');
    } catch {
      setErrorMessage(
        'Erro de conexão ao confirmar a alteração. Verifique sua internet e tente novamente.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleChallengeSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMessage(null);

    if (requiresPushForInvite && !pushGate.guardAction()) {
      return;
    }

    const validationError = validateChallengeInputsLocally();
    if (validationError) {
      setErrorMessage(validationError);
      return;
    }

    if (copy.needsPasswordStep) {
      await verifyStep1OnServer();
      return;
    }

    await executeServerCompletion();
  };

  const handlePasswordSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMessage(null);
    if (requiresPushForInvite && !pushGate.guardAction()) {
      return;
    }
    await executeServerCompletion();
  };

  const isAdminPasswordFlow =
    challenge?.accountRole === 'admin' || challenge?.accountRole === 'owner';

  const passwordStrength = useMemo(
    () => evaluatePasswordStrength(newPassword),
    [newPassword],
  );

  const activeStepNumber = phase === 'new-password' ? 2 : 1;
  const totalSteps = copy.needsPasswordStep ? 2 : 1;

  const handleSafeExit = (targetPath?: string) => {
    // Se sair da tela de redefinição (ou de qualquer fluxo antes da conclusão),
    // limpa qualquer vestígio local para garantir que o sistema volte deslogado.
    if (callback.actionType === 'recovery' || phase !== 'completed') {
      clearTransientCredentials();
    }
    onExitToHome(targetPath);
  };

  const renderStepIndicator = () => {
    if (
      totalSteps !== 2 ||
      (phase !== 'challenge' && phase !== 'new-password')
    ) {
      return null;
    }
    const isStep2 = phase === 'new-password';
    return (
      <div
        data-testid="recovery-step-indicator"
        className="mb-3 rounded-xl border border-mq-border/80 bg-mq-black/75 p-2.5"
      >
        <div className="flex items-center justify-between gap-2 text-[11px] font-semibold">
          <span className="text-mq-gold">
            {isStep2
              ? 'Passo 2 de 2 — Criar Nova Senha'
              : 'Passo 1 de 2 — Confirmação de Segurança'}
          </span>
          <span className="font-mono text-[10px] text-mq-muted">
            {activeStepNumber}/2
          </span>
        </div>
        <div className="mt-2 grid grid-cols-2 gap-1.5" aria-hidden="true">
          <div className="h-1.5 rounded-full bg-mq-gold" />
          <div
            className={`h-1.5 rounded-full transition-colors duration-200 ${
              isStep2 ? 'bg-mq-gold' : 'bg-mq-border'
            }`}
          />
        </div>
      </div>
    );
  };

  const renderRightContent = () => {
    if (phase === 'verifying-link') {
      return (
        <div
          data-testid="auth-action-verifying"
          className="flex flex-col items-center justify-center py-6 text-center"
        >
          <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full border border-mq-gold/50 bg-mq-black">
            <ShieldCheck
              size={26}
              className="animate-pulse text-mq-gold"
              aria-hidden="true"
            />
          </div>
          <h2 className="font-display text-lg font-semibold text-mq-white">
            Validando link de segurança
          </h2>
          <p className="mt-2 max-w-xs text-xs leading-relaxed text-mq-muted">
            Verificando autenticidade da solicitação e preparando as perguntas de
            titularidade da sua conta...
          </p>
          <div className="mt-5 w-full max-w-xs space-y-2" aria-hidden="true">
            <div className="h-9 w-full animate-pulse rounded-lg bg-mq-black/80" />
            <div className="h-9 w-full animate-pulse rounded-lg bg-mq-black/80" />
          </div>
        </div>
      );
    }

    if (phase === 'invalid-link' || phase === 'locked') {
      const isLocked = phase === 'locked';
      const isRecoveryFlow = callback.actionType === 'recovery';
      return (
        <div
          data-testid={isLocked ? 'auth-action-locked' : 'auth-action-invalid'}
          className="flex flex-col items-center py-4 text-center"
        >
          <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full border border-red-400/50 bg-red-950/35">
            <ShieldAlert size={26} className="text-red-300" aria-hidden="true" />
          </div>
          <h2 className="font-display text-xl font-semibold text-mq-white">
            {isLocked
              ? 'Verificação bloqueada por segurança'
              : 'Link inválido ou expirado'}
          </h2>
          <p className="mt-2.5 max-w-sm text-xs leading-relaxed text-mq-muted">
            {statusMessage}
          </p>
          <div className="mt-6 flex w-full flex-col gap-2.5 sm:flex-row">
            <button
              type="button"
              data-testid="request-new-reset-link-btn"
              onClick={() =>
                handleSafeExit(isRecoveryFlow ? '/#esqueci-senha' : '/#entrar')
              }
              className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-lg bg-mq-gold px-4 text-xs font-bold text-mq-black transition-colors duration-150 hover:bg-mq-gold-light"
            >
              <span>
                {isRecoveryFlow
                  ? 'Solicitar novo link de redefinição'
                  : 'Ir para tela de login'}
              </span>
              <ArrowRight size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => handleSafeExit('/')}
              className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-lg border border-mq-border bg-mq-black px-4 text-xs font-semibold text-mq-white transition-colors duration-150 hover:border-mq-gold/60 hover:text-mq-gold"
            >
              <span>Voltar ao início</span>
            </button>
          </div>
        </div>
      );
    }

    if (phase === 'completed') {
      const isAdminDestination =
        completedRole === 'owner' || completedRole === 'admin';
      const isRecoveryFlow = callback.actionType === 'recovery';
      return (
        <div
          data-testid="auth-action-completed"
          className="flex flex-col items-center py-4 text-center"
        >
          <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full border border-emerald-400/50 bg-emerald-950/35">
            <CheckCircle2
              size={28}
              className="text-emerald-300"
              aria-hidden="true"
            />
          </div>
          <h2 className="font-display text-xl font-semibold text-mq-white">
            {isRecoveryFlow
              ? 'Senha redefinida com sucesso.'
              : 'Alteração concluída'}
          </h2>
          <p className="mt-2.5 max-w-sm text-xs leading-relaxed text-mq-muted">
            {statusMessage}
          </p>
          <button
            type="button"
            data-testid="auth-action-login-cta"
            onClick={() =>
              handleSafeExit(
                isAdminDestination
                  ? completedRedirectPath
                  : callback.actionType === 'magiclink'
                    ? '/'
                    : '/#entrar',
              )
            }
            className="mt-6 inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-lg bg-mq-gold px-5 text-xs font-bold text-mq-black transition-colors duration-150 hover:bg-mq-gold-light"
          >
            <span>
              {isAdminDestination
                ? 'Entrar no Portal Administrativo'
                : isRecoveryFlow
                  ? 'Entrar na minha conta'
                  : callback.actionType === 'magiclink'
                    ? 'Continuar para a plataforma'
                    : 'Ir para tela de login'}
            </span>
            <ArrowRight size={15} aria-hidden="true" />
          </button>
        </div>
      );
    }

    if (phase === 'challenge' && challenge) {
      return (
        <form
          data-testid="auth-action-challenge-form"
          onSubmit={(event) => {
            void handleChallengeSubmit(event);
          }}
          className="flex flex-col gap-2.5 sm:gap-3"
          noValidate
        >
          {renderStepIndicator()}

          <div className="flex items-center justify-between gap-2 border-b border-mq-border/70 pb-2">
            <div className="flex items-center gap-2">
              <UserCheck size={15} className="text-mq-gold" aria-hidden="true" />
              <h2 className="text-xs font-semibold text-mq-white sm:text-sm">
                Perguntas de Segurança
              </h2>
            </div>
            <span
              data-testid="challenge-attempts-remaining"
              className="text-[11px] font-medium text-mq-gold"
            >
              {challenge.attemptsRemaining}{' '}
              {challenge.attemptsRemaining === 1
                ? 'tentativa'
                : 'tentativas'}
            </span>
          </div>

          {errorMessage && (
            <div
              role="alert"
              data-testid="challenge-error-alert"
              className="flex items-start gap-2 rounded-lg border border-red-400/45 bg-red-950/35 px-3 py-2 text-xs text-red-200"
            >
              <AlertCircle
                size={14}
                className="mt-0.5 shrink-0 text-red-300"
                aria-hidden="true"
              />
              <span>{errorMessage}</span>
            </div>
          )}

          {challenge.requiresCpf && (
            <label className="flex flex-col gap-1">
              <span className="flex items-center justify-between text-xs font-medium text-mq-white">
                <span>1. Confirme seu CPF</span>
                {challenge.maskedCpf && (
                  <span className="font-mono text-[11px] text-mq-gold">
                    {challenge.maskedCpf}
                  </span>
                )}
              </span>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="off"
                data-testid="challenge-cpf-input"
                value={cpfAnswer}
                onChange={(e) => setCpfAnswer(formatCpf(e.target.value))}
                placeholder="000.000.000-00"
                maxLength={24}
                required
                className="h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-sm text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none sm:h-11"
              />
            </label>
          )}

          {challenge.requiresPhoneLast4 && (
            <label className="flex flex-col gap-1">
              <span className="flex items-center justify-between text-xs font-medium text-mq-white">
                <span>
                  {challenge.requiresCpf ? '2.' : '1.'} 4 últimos dígitos do
                  telefone
                </span>
                {challenge.maskedPhone && (
                  <span className="font-mono text-[11px] text-mq-gold">
                    {challenge.maskedPhone}
                  </span>
                )}
              </span>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="off"
                data-testid="challenge-phone-last4-input"
                value={phoneLast4Answer}
                onChange={(e) =>
                  setPhoneLast4Answer(stripDigits(e.target.value).slice(0, 4))
                }
                placeholder="Ex: 9876"
                maxLength={4}
                required
                className="h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-sm tracking-[0.25em] text-mq-white placeholder:tracking-normal placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none sm:h-11"
              />
            </label>
          )}

          {challenge.requiresFirstName && (
            <label className="flex flex-col gap-1">
              <span className="flex items-center justify-between text-xs font-medium text-mq-white">
                <span>
                  {challenge.isAdminAccount
                    ? '3. Primeiro nome da administradora'
                    : 'Primeiro nome cadastrado'}
                </span>
                {challenge.maskedFirstName && (
                  <span className="font-mono text-[11px] text-mq-gold">
                    {challenge.maskedFirstName}
                  </span>
                )}
              </span>
              <input
                type="text"
                autoComplete="off"
                data-testid="challenge-firstname-input"
                value={firstNameAnswer}
                onChange={(e) => setFirstNameAnswer(e.target.value)}
                placeholder="Digite seu primeiro nome"
                required
                className="h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-sm text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none sm:h-11"
              />
            </label>
          )}

          {challenge.requiresEmailConfirm && (
            <label className="flex flex-col gap-1">
              <span className="flex items-center justify-between text-xs font-medium text-mq-white">
                <span>Confirme seu e-mail completo</span>
                <span className="font-mono text-[11px] text-mq-gold">
                  {challenge.maskedEmail}
                </span>
              </span>
              <input
                type="email"
                autoComplete="email"
                data-testid="challenge-email-input"
                value={emailConfirmAnswer}
                onChange={(e) => setEmailConfirmAnswer(e.target.value)}
                placeholder="seuemail@exemplo.com"
                required
                className="h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-sm text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none sm:h-11"
              />
            </label>
          )}

          {challenge.needsProfileCompletion &&
            (callback.actionType === 'signup' ||
              callback.actionType === 'invite') && (
              <div className="grid grid-cols-2 gap-2">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium text-mq-muted">
                    CPF (opcional)
                  </span>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={completionCpf}
                    onChange={(e) => setCompletionCpf(formatCpf(e.target.value))}
                    placeholder="000.000.000-00"
                    maxLength={24}
                    className="h-10 w-full rounded-lg border border-mq-border bg-mq-black px-2.5 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium text-mq-muted">
                    Telefone (opcional)
                  </span>
                  <input
                    type="tel"
                    value={completionPhone}
                    onChange={(e) =>
                      setCompletionPhone(formatPhone(e.target.value))
                    }
                    placeholder="(00) 00000-0000"
                    className="h-10 w-full rounded-lg border border-mq-border bg-mq-black px-2.5 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </label>
              </div>
            )}

          {requiresPushForInvite && (
            <PushPermissionGateCard
              gate={pushGate}
              contextLabel="obrigatório para aceitar o convite"
            />
          )}

          <button
            type="submit"
            disabled={submitting}
            data-testid="challenge-submit-btn"
            className="mt-1 inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-mq-gold px-4 text-xs font-bold text-mq-black transition-colors duration-150 hover:bg-mq-gold-light disabled:cursor-not-allowed disabled:opacity-60 sm:h-11"
          >
            {submitting && (
              <Loader2 size={15} className="animate-spin" aria-hidden="true" />
            )}
            <span>
              {submitting
                ? 'Confirmando respostas...'
                : copy.needsPasswordStep
                  ? 'Confirmar respostas'
                  : copy.submitLabel}
            </span>
            {!submitting && <ArrowRight size={15} aria-hidden="true" />}
          </button>
        </form>
      );
    }

    // Passo 2: Definição da nova senha (somente liberado após confirmação do Passo 1)
    const activeBarColor =
      passwordStrength.barTone === 'emerald'
        ? 'bg-emerald-400'
        : passwordStrength.barTone === 'gold'
          ? 'bg-mq-gold'
          : passwordStrength.barTone === 'amber'
            ? 'bg-amber-400'
            : passwordStrength.barTone === 'red'
              ? 'bg-red-400'
              : 'bg-mq-border';

    const strengthLabelColor =
      passwordStrength.barTone === 'emerald'
        ? 'text-emerald-300'
        : passwordStrength.barTone === 'gold'
          ? 'text-mq-gold'
          : passwordStrength.barTone === 'amber'
            ? 'text-amber-300'
            : passwordStrength.barTone === 'red'
              ? 'text-red-300'
              : 'text-mq-muted';

    return (
      <form
        data-testid="auth-action-password-form"
        onSubmit={(event) => {
          void handlePasswordSubmit(event);
        }}
        className="flex flex-col gap-2.5 sm:gap-3"
        noValidate
      >
        {renderStepIndicator()}

        <div className="flex items-center justify-between gap-2 border-b border-mq-border/70 pb-2">
          <div className="flex items-center gap-2">
            <KeyRound size={15} className="text-mq-gold" aria-hidden="true" />
            <h2 className="text-xs font-semibold text-mq-white sm:text-sm">
              Criar Nova Senha
            </h2>
          </div>
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-300">
            <CheckCircle2 size={12} aria-hidden="true" />
            <span>Identidade confirmada</span>
          </span>
        </div>

        {errorMessage && (
          <div
            role="alert"
            data-testid="password-error-alert"
            className="flex items-start gap-2 rounded-lg border border-red-400/45 bg-red-950/35 px-3 py-2 text-xs text-red-200"
          >
            <AlertCircle
              size={14}
              className="mt-0.5 shrink-0 text-red-300"
              aria-hidden="true"
            />
            <span>{errorMessage}</span>
          </div>
        )}

        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-mq-white">Nova senha</span>
          <div className="relative">
            <input
              type={showNewPassword ? 'text' : 'password'}
              autoComplete="new-password"
              data-testid="recovery-new-password-input"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder={
                isAdminPasswordFlow
                  ? 'Mínimo 8 caracteres fortes'
                  : 'Mínimo 8 caracteres'
              }
              required
              className="h-10 w-full rounded-lg border border-mq-border bg-mq-black pl-3 pr-10 text-sm text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none sm:h-11"
            />
            <button
              type="button"
              onClick={() => setShowNewPassword((prev) => !prev)}
              aria-label={showNewPassword ? 'Ocultar senha' : 'Mostrar senha'}
              className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-mq-muted hover:text-mq-gold"
            >
              {showNewPassword ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-mq-white">
            Confirmar nova senha
          </span>
          <div className="relative">
            <input
              type={showConfirmPassword ? 'text' : 'password'}
              autoComplete="new-password"
              data-testid="recovery-confirm-password-input"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Repita a nova senha"
              required
              className="h-10 w-full rounded-lg border border-mq-border bg-mq-black pl-3 pr-10 text-sm text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none sm:h-11"
            />
            <button
              type="button"
              onClick={() => setShowConfirmPassword((prev) => !prev)}
              aria-label={
                showConfirmPassword ? 'Ocultar confirmação' : 'Mostrar confirmação'
              }
              className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-mq-muted hover:text-mq-gold"
            >
              {showConfirmPassword ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
        </label>

        {/* Indicador visual de força da senha (Cliente e Administrador) */}
        <div
          data-testid="password-strength-meter"
          className="space-y-2 rounded-lg border border-mq-border/80 bg-mq-black/80 px-3 py-2 text-[11px]"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-mq-muted">Força da senha</span>
            <span className={`font-semibold ${strengthLabelColor}`}>
              {newPassword ? passwordStrength.label : 'Aguardando'}
            </span>
          </div>
          <div className="grid grid-cols-4 gap-1" aria-hidden="true">
            {[1, 2, 3, 4].map((segment) => (
              <div
                key={segment}
                className={`h-1.5 rounded-full transition-colors duration-200 ${
                  passwordStrength.score >= segment
                    ? activeBarColor
                    : 'bg-mq-border/70'
                }`}
              />
            ))}
          </div>
          {isAdminPasswordFlow ? (
            <div className="grid grid-cols-2 gap-x-2.5 gap-y-0.5 pt-0.5">
              <span
                className={
                  passwordStrength.checks.minLength
                    ? 'text-emerald-300'
                    : 'text-mq-muted'
                }
              >
                {passwordStrength.checks.minLength ? '✓' : '•'} 8+ caracteres
              </span>
              <span
                className={
                  passwordStrength.checks.hasUpper &&
                  passwordStrength.checks.hasLower
                    ? 'text-emerald-300'
                    : 'text-mq-muted'
                }
              >
                {passwordStrength.checks.hasUpper &&
                passwordStrength.checks.hasLower
                  ? '✓'
                  : '•'}{' '}
                Maiúscula e minúscula
              </span>
              <span
                className={
                  passwordStrength.checks.hasNumber
                    ? 'text-emerald-300'
                    : 'text-mq-muted'
                }
              >
                {passwordStrength.checks.hasNumber ? '✓' : '•'} Número
              </span>
              <span
                className={
                  passwordStrength.checks.hasSpecial
                    ? 'text-emerald-300'
                    : 'text-mq-muted'
                }
              >
                {passwordStrength.checks.hasSpecial ? '✓' : '•'} Símbolo (!@#)
              </span>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2 pt-0.5">
              <span
                className={
                  passwordStrength.checks.minLength
                    ? 'text-emerald-300'
                    : 'text-mq-muted'
                }
              >
                {passwordStrength.checks.minLength ? '✓' : '•'} Mínimo de 8
                caracteres
              </span>
              <span
                className={
                  newPassword && confirmPassword === newPassword
                    ? 'text-emerald-300'
                    : 'text-mq-muted'
                }
              >
                {newPassword && confirmPassword === newPassword ? '✓' : '•'}{' '}
                Senhas iguais
              </span>
            </div>
          )}
        </div>

        {requiresPushForInvite && (
          <PushPermissionGateCard
            gate={pushGate}
            contextLabel="obrigatório para concluir o convite"
          />
        )}

        <button
          type="submit"
          disabled={submitting}
          data-testid="recovery-save-password-btn"
          className="mt-1 inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-mq-gold px-4 text-xs font-bold text-mq-black transition-colors duration-150 hover:bg-mq-gold-light disabled:cursor-not-allowed disabled:opacity-60 sm:h-11"
        >
          {submitting ? (
            <Loader2 size={14} className="animate-spin" aria-hidden="true" />
          ) : (
            <Lock size={14} aria-hidden="true" />
          )}
          <span>{submitting ? 'Salvando...' : copy.submitLabel}</span>
        </button>
      </form>
    );
  };

  return (
    <div
      data-testid="auth-email-action-screen"
      className="fixed inset-0 flex h-[100dvh] max-h-[100dvh] w-full flex-col overflow-hidden bg-mq-black text-mq-white"
    >
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-mq-border bg-mq-charcoal px-4 lg:h-14 lg:px-6">
        <div className="flex min-w-0 items-center gap-2">
          <BrandLogo size="sm" />
          <span className="truncate font-display text-sm font-semibold tracking-wide text-mq-white sm:text-base">
            Mariane Quintiliano
          </span>
        </div>

        <button
          type="button"
          onClick={() => handleSafeExit('/')}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-2.5 text-xs font-medium text-mq-muted transition-colors duration-150 hover:border-mq-gold/60 hover:text-mq-gold"
        >
          <ArrowLeft size={13} aria-hidden="true" />
          <span>Início</span>
        </button>
      </header>

      <main className="flex min-h-0 flex-1 items-start justify-center overflow-y-auto px-3 py-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:items-center sm:p-5">
        <div
          className={`w-full overflow-hidden rounded-2xl border border-mq-gold/40 bg-mq-charcoal shadow-2xl ${
            isMobile ? 'max-w-md' : 'max-w-4xl'
          }`}
        >
          <div className="h-1 w-full bg-gradient-to-r from-[#9E7B2C] via-[#F2D27A] to-[#9E7B2C]" />

          {isMobile ? (
            <div className="flex flex-col gap-3 p-4">
              <div className="flex items-center gap-3 border-b border-mq-border/70 pb-2.5">
                <BrandLogo size="md" className="!h-14 !w-14" />
                <div className="min-w-0 flex-1">
                  <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-mq-gold">
                    {challenge?.isAdminAccount
                      ? 'ADMINISTRATIVO · SEGURANÇA'
                      : copy.badge}
                  </p>
                  <h1 className="truncate font-display text-lg font-semibold text-mq-white">
                    {copy.title}
                  </h1>
                  {challenge && (
                    <p className="truncate font-mono text-[11px] text-mq-muted">
                      {challenge.maskedEmail}
                    </p>
                  )}
                </div>
              </div>

              {renderRightContent()}
            </div>
          ) : (
            <div className="grid grid-cols-[minmax(0,0.88fr)_minmax(0,1.12fr)]">
              <aside className="flex flex-col justify-between border-r border-mq-border/80 bg-mq-black/70 p-6">
                <div>
                  <div className="flex items-center gap-3.5">
                    <BrandLogo size="md" className="!h-16 !w-16" />
                    <div className="min-w-0">
                      <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-mq-gold">
                        {challenge?.isAdminAccount
                          ? 'PORTAL ADMINISTRATIVO'
                          : copy.badge}
                      </p>
                      <h1 className="mt-0.5 font-display text-xl font-semibold leading-tight text-mq-white">
                        {copy.title}
                      </h1>
                    </div>
                  </div>

                  <p className="mt-4 text-xs leading-relaxed text-mq-muted">
                    {copy.subtitle}
                  </p>

                  {challenge && (
                    <div className="mt-4 rounded-xl border border-mq-border bg-mq-charcoal/80 p-3">
                      <div className="flex items-center gap-2 text-xs text-mq-gold">
                        <MailCheck size={14} aria-hidden="true" />
                        <span className="font-semibold">Conta verificada</span>
                      </div>
                      <p className="mt-1 font-mono text-xs text-mq-white">
                        {challenge.maskedEmail}
                      </p>
                      {challenge.isAdminAccount && (
                        <p className="mt-1.5 text-[11px] font-medium text-mq-gold-light">
                          Proteção reforçada ativa para conta administrativa.
                        </p>
                      )}
                    </div>
                  )}
                </div>

                <div className="mt-5 space-y-1.5 border-t border-mq-border/70 pt-3">
                  {(phase === 'challenge' || phase === 'new-password') && (
                    <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-mq-gold">
                      Passo {activeStepNumber} de {totalSteps}
                    </p>
                  )}
                  <p className="text-[11px] leading-relaxed text-mq-muted">
                    A alteração somente é gravada após validação no servidor.
                    Após 3 tentativas incorretas, o link é bloqueado.
                  </p>
                </div>
              </aside>

              <section className="flex flex-col justify-center p-6">
                {renderRightContent()}
              </section>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
