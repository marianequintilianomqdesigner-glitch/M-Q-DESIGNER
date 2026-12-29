import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  HelpCircle,
  KeyRound,
} from 'lucide-react';
import { useAdaptiveDeviceShell } from '../../hooks/useAdaptiveDeviceShell';
import { useAdminPendencies } from '../../hooks/useAdminPendencies';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import { useMandatoryPushGate } from '../../hooks/useMandatoryPushGate';
import { useSmartRealtimeSync } from '../../hooks/useSmartRealtimeSync';
import { clearAllPrivateSessionData } from '../../utils/sessionIsolation';
import { DesktopShell } from '../../layouts/DesktopShell';
import {
  MobileShell,
  type AuthenticatedUserSummary,
} from '../../layouts/MobileShell';
import { apiFetch } from '../../lib/apiFetch';
import { ADMIN_SESSION_EXPIRED_EVENT } from '../../lib/safeSupabaseCall';
import {
  bootstrapSupabaseClient,
  getSupabaseClient,
  supabase,
} from '../../lib/supabase';
import { getDefaultSlotForRole, getSlotsForRole } from '../../routes/slots';
import type { AppNavId } from '../../types/layout';
import {
  canAccessAdminSlot,
  hasAdminPermission,
} from '../../utils/adminPermissions';
import {
  canViewCopyrightContract,
  OPEN_COPYRIGHT_CONTRACT_EVENT,
} from '../../utils/copyrightContract';
import {
  isArchivesPathname,
  isNotificationsPathname,
  parseNotificationIdFromPath,
} from '../../utils/archivesNotifications';
import {
  normalizeGenderCode,
  resolveUserGender,
} from '../../utils/genderLabels';
import { isValidEmail, stripDigits } from '../../utils/validators';
import {
  subscribeNotificationsRealtime,
} from '../../services/notificationsService';
import { NotificationsProvider } from '../../contexts/NotificationsContext';
import {
  silentlySyncDevicePushSubscription,
  unlinkCurrentDevicePushSubscription,
} from '../../services/pushService';
import { syncAdminRetentionAutomationsOnce } from '../../services/studioRetentionService';
import { toast } from '../../utils/toastBus';
import { AdminPendenciesModal } from '../AdminPendenciesModal';
import { MandatoryPushGate } from '../auth/MandatoryPushGate';
import { PushPermissionGateCard } from '../auth/PushPermissionGateCard';
import { FALLBACK_LGPD_TERMS } from '../auth/TermsModal';
import { BrandBootGate } from '../brand/BrandBootGate';
import { BrandLogo } from '../brand/BrandLogo';
import { LoginHelpModal } from '../help/LoginHelpModal';
import { CleanModuleCanvas } from '../workspace/CleanModuleCanvas';
import { AdminInviteRedemption } from './AdminInviteRedemption';
import type { AdminUserInfo } from './AdminInvitesManager';
import type { AdminSettingsTabId } from './AdminSettingsHub';

export type AdminPortalSubroute =
  | 'login'
  | 'dashboard'
  | 'agenda'
  | 'crm'
  | 'mensagens'
  | 'moderacao'
  | 'caixa'
  | 'relatorios'
  | 'estoque'
  | 'fidelizacao'
  | 'avaliacoes'
  | 'metas'
  | 'servicos'
  | 'horarios'
  | 'notificacoes'
  | 'arquivos'
  | 'convites'
  | 'aceitar-convite';

interface AdminPortalAppProps {
  readonly initialSubroute: AdminPortalSubroute;
}

type AdminAuthStep = 'credentials' | 'otp' | 'forgot';

function extractAdminConversationId(urlStr?: string): string | null {
  try {
    const base =
      typeof window !== 'undefined' ? window.location.origin : 'https://local';
    const parsed = new URL(
      urlStr ?? (typeof window !== 'undefined' ? window.location.href : '/'),
      base,
    );
    const id = parsed.searchParams.get('conversa');
    return id && id.trim() ? id.trim() : null;
  } catch {
    return null;
  }
}

function derivePortalBasePath(pathname: string): string {
  const cleaned = pathname.replace(/\/+$/, '');
  const notifDetailMatch = /^(.*)\/notificacoes\/[^/]+$/i.exec(cleaned);
  if (notifDetailMatch?.[1]) {
    return notifDetailMatch[1] || '/';
  }
  for (const suffix of [
    '/aceitar-convite',
    '/notificacoes',
    '/mensagens',
    '/moderacao',
    '/arquivos',
    '/convites',
    '/relatorios',
    '/estoque',
    '/fidelizacao',
    '/avaliacoes',
    '/metas',
    '/servicos',
    '/dashboard',
    '/agenda',
    '/crm',
    '/clientes',
    '/verificacoes',
    '/caixa',
    '/horarios',
  ]) {
    if (cleaned.endsWith(suffix)) {
      return cleaned.slice(0, -suffix.length) || '/';
    }
  }
  return cleaned || '/';
}

function mapSubrouteToSlot(subroute: AdminPortalSubroute): AppNavId {
  switch (subroute) {
    case 'agenda':
      return 'admin-agenda';
    case 'crm':
    case 'moderacao':
      return 'admin-crm';
    case 'mensagens':
      return 'mensagens';
    case 'caixa':
      return 'admin-caixa';
    case 'relatorios':
      return 'admin-relatorios';
    case 'estoque':
      return 'admin-estoque';
    case 'fidelizacao':
      return 'admin-fidelizacao';
    case 'avaliacoes':
      return 'admin-avaliacoes';
    case 'metas':
      return 'admin-metas';
    case 'servicos':
      return 'admin-servicos';
    case 'horarios':
      return 'admin-horarios';
    case 'notificacoes':
      return 'notificacoes';
    case 'arquivos':
      return 'arquivos';
    case 'convites':
      return 'admin-equipe';
    case 'dashboard':
    case 'login':
    default:
      return 'admin-dashboard';
  }
}

function mapSlotToSubroute(slotId: AppNavId): AdminPortalSubroute {
  switch (slotId) {
    case 'admin-agenda':
      return 'agenda';
    case 'admin-crm':
      return 'crm';
    case 'mensagens':
      return 'mensagens';
    case 'admin-caixa':
      return 'caixa';
    case 'admin-relatorios':
      return 'relatorios';
    case 'admin-estoque':
      return 'estoque';
    case 'admin-fidelizacao':
      return 'fidelizacao';
    case 'admin-avaliacoes':
      return 'avaliacoes';
    case 'admin-metas':
      return 'metas';
    case 'admin-servicos':
      return 'servicos';
    case 'admin-horarios':
      return 'horarios';
    case 'notificacoes':
      return 'notificacoes';
    case 'arquivos':
      return 'arquivos';
    case 'admin-equipe':
      return 'convites';
    case 'admin-dashboard':
    default:
      return 'dashboard';
  }
}

function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, totalSeconds);
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function AdminPortalApp({ initialSubroute }: AdminPortalAppProps) {
  const deviceShell = useAdaptiveDeviceShell();
  const pushGate = useMandatoryPushGate();
  const [subroute, setSubroute] =
    useState<AdminPortalSubroute>(initialSubroute);
  const [activeSlotId, setActiveSlotId] = useState<AppNavId>(() =>
    mapSubrouteToSlot(initialSubroute),
  );
  const [activeNotificationId, setActiveNotificationId] = useState<string | null>(
    () =>
      typeof window === 'undefined'
        ? null
        : parseNotificationIdFromPath(window.location.pathname),
  );
  const [returnAfterNotification, setReturnAfterNotification] = useState<{
    readonly slotId: AppNavId;
    readonly label: string;
  } | null>(null);
  const [focusArchiveId, setFocusArchiveId] = useState<string | null>(null);
  const [focusConversationId, setFocusConversationId] = useState<string | null>(
    () => extractAdminConversationId(),
  );
  const [focusChatClientId, setFocusChatClientId] = useState<string | null>(
    null,
  );
  const [helpModalOpen, setHelpModalOpen] = useState<boolean>(false);

  const portalBasePath = useMemo(() => {
    if (typeof window === 'undefined') return '/';
    return derivePortalBasePath(window.location.pathname);
  }, []);

  // Escuta cliques em Push Notifications vindos do Service Worker
  const openPendenciesModalRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (
      typeof navigator === 'undefined' ||
      !('serviceWorker' in navigator) ||
      !navigator.serviceWorker
    ) {
      return undefined;
    }

    const handleSwMessage = (event: MessageEvent) => {
      const data = event.data as {
        type?: string;
        url?: string;
        notificationId?: string | null;
      } | null;
      if (!data || data.type !== 'MQ_OPEN_NOTIFICATION_URL') return;
      const targetUrl = typeof data.url === 'string' ? data.url : '';
      const notifId =
        (typeof data.notificationId === 'string' && data.notificationId) ||
        parseNotificationIdFromPath(targetUrl);
      const convId = extractAdminConversationId(targetUrl);
      if (notifId) {
        setReturnAfterNotification({
          slotId: activeSlotId,
          label: 'Voltar para Notificações',
        });
        setActiveSlotId('notificacoes');
        setActiveNotificationId(notifId);
      } else if (
        targetUrl.includes('/admin/pendencias') ||
        targetUrl.endsWith('/pendencias')
      ) {
        setActiveNotificationId(null);
        openPendenciesModalRef.current?.();
      } else if (targetUrl.includes('/admin/equipe')) {
        setActiveNotificationId(null);
        setActiveSlotId('admin-equipe');
      } else if (targetUrl.includes('/admin/agendamentos')) {
        setActiveNotificationId(null);
        setActiveSlotId('admin-agenda');
      } else if (targetUrl.includes('/mensagens') || convId) {
        setActiveNotificationId(null);
        if (convId) setFocusConversationId(convId);
        setActiveSlotId('mensagens');
      } else if (isNotificationsPathname(targetUrl)) {
        setActiveNotificationId(null);
        setActiveSlotId('notificacoes');
      } else if (isArchivesPathname(targetUrl)) {
        setActiveNotificationId(null);
        setActiveSlotId('arquivos');
      }
    };

    navigator.serviceWorker.addEventListener('message', handleSwMessage);
    return () => {
      navigator.serviceWorker.removeEventListener('message', handleSwMessage);
    };
  }, [activeSlotId]);

  // Aplica dinamicamente <meta name="robots" content="noindex, nofollow" />
  useEffect(() => {
    const previousTitle = document.title;
    document.title = 'Portal Administrativo — Mariane Quintiliano';

    let robotsMeta = document.querySelector<HTMLMetaElement>(
      'meta[name="robots"]',
    );
    const created = !robotsMeta;
    const previousContent = robotsMeta?.getAttribute('content') ?? null;

    if (!robotsMeta) {
      robotsMeta = document.createElement('meta');
      robotsMeta.name = 'robots';
      document.head.appendChild(robotsMeta);
    }
    robotsMeta.content = 'noindex, nofollow';

    return () => {
      document.title = previousTitle;
      if (created && robotsMeta) {
        robotsMeta.remove();
      } else if (robotsMeta && previousContent !== null) {
        robotsMeta.content = previousContent;
      }
    };
  }, []);

  // Sessão administrativa autenticada (mantida estritamente em memória + cookie HttpOnly)
  const [adminUser, setAdminUser] = useState<AdminUserInfo | null>(null);
  const [adminIdentity, setAdminIdentity] = useState<{
    readonly fullName?: string;
    readonly cpf?: string;
    readonly phone?: string;
    readonly gender?: 'M' | 'F' | null;
  }>({});
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [checkingSession, setCheckingSession] = useState<boolean>(
    initialSubroute !== 'aceitar-convite',
  );

  // Estado do fluxo 2FA
  const [authStep, setAuthStep] = useState<AdminAuthStep>('credentials');
  const [email, setEmail] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [showPassword, setShowPassword] = useState<boolean>(false);

  const [verificationId, setVerificationId] = useState<string>('');
  const [otpCode, setOtpCode] = useState<string>('');
  const [secondsLeft, setSecondsLeft] = useState<number>(600);
  const [attemptsRemaining, setAttemptsRemaining] = useState<number>(3);
  const [otpLocked, setOtpLocked] = useState<boolean>(false);

  const [submitting, setSubmitting] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{
    readonly type: 'error' | 'success' | 'info';
    readonly message: string;
  } | null>(null);

  useAutoDismiss(feedback, () => setFeedback(null));

  const canAccessCopyrightContract = canViewCopyrightContract(
    adminUser
      ? {
          id: adminUser.id,
          role: adminUser.role,
          isActive: true,
        }
      : null,
  );

  const canUsePendencies = Boolean(
    adminUser &&
      (hasAdminPermission(
        {
          role: adminUser.role,
          adminAccessLevel: adminUser.accessLevel ?? null,
          adminPermissions: adminUser.permissions ?? null,
        },
        'pendencies',
      ) ||
        canAccessCopyrightContract),
  );

  const [pendingSettingsTab, setPendingSettingsTab] =
    useState<AdminSettingsTabId | null>(null);
  const [autoOpenCopyrightSign, setAutoOpenCopyrightSign] =
    useState<boolean>(false);

  const pendencies = useAdminPendencies({
    enabled: canUsePendencies,
    sessionToken,
    autoOpenModal: true,
  });

  const handleOpenCopyrightContractSign = (
    options: { readonly autoOpenSignModal?: boolean } = {},
  ) => {
    if (!canAccessCopyrightContract) return;
    pendencies.closeModal({ preservePendingAlert: true });
    setPendingSettingsTab('direitos_autorais');
    setAutoOpenCopyrightSign(Boolean(options.autoOpenSignModal ?? true));
    setActiveSlotId('perfil');
  };

  useEffect(() => {
    if (!canAccessCopyrightContract) {
      setPendingSettingsTab(null);
      setAutoOpenCopyrightSign(false);
      return;
    }
    const handleOpenEvent = (event: Event) => {
      const detail = (
        event as CustomEvent<{ readonly autoOpenSignModal?: boolean }>
      ).detail;
      pendencies.closeModal({ preservePendingAlert: true });
      setPendingSettingsTab('direitos_autorais');
      setAutoOpenCopyrightSign(Boolean(detail?.autoOpenSignModal ?? true));
      setActiveSlotId('perfil');
    };
    window.addEventListener(OPEN_COPYRIGHT_CONTRACT_EVENT, handleOpenEvent);
    return () => {
      window.removeEventListener(
        OPEN_COPYRIGHT_CONTRACT_EVENT,
        handleOpenEvent,
      );
    };
  }, [canAccessCopyrightContract, pendencies]);

  openPendenciesModalRef.current = () => {
    pendencies.openModal(null, { includeSnoozed: true });
  };

  useEffect(() => {
    if (!adminUser) return;
    if (
      (initialSubroute === 'login' || initialSubroute === 'dashboard') &&
      !canAccessAdminSlot(
        {
          role: adminUser.role,
          adminAccessLevel: adminUser.accessLevel ?? null,
          adminPermissions: adminUser.permissions ?? null,
        },
        activeSlotId,
      )
    ) {
      setActiveSlotId(
        getDefaultSlotForRole(adminUser.role, {
          accessLevel: adminUser.accessLevel ?? null,
          permissions: adminUser.permissions ?? null,
        }),
      );
    }
  }, [activeSlotId, adminUser, initialSubroute]);

  useSmartRealtimeSync({
    userId: adminUser?.id ?? null,
    role: adminUser?.role ?? null,
    enabled: Boolean(adminUser),
  });

  useEffect(() => {
    if (!adminUser) {
      setAdminIdentity({});
      return;
    }

    void syncAdminRetentionAutomationsOnce(sessionToken);

    let cancelled = false;
    const loadProfileIdentity = async () => {
      const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
      if (!client) return;
      const { data: sessionData, error: sessionError } =
        await client.auth.getSession();
      if (
        cancelled ||
        sessionError ||
        sessionData.session?.user?.id !== adminUser.id
      ) {
        return;
      }
      const { data } = await client
        .from('profiles')
        .select('full_name, cpf, phone, gender')
        .eq('id', adminUser.id)
        .maybeSingle();
      if (cancelled || !data) return;
      const row = data as {
        full_name?: string | null;
        cpf?: string | null;
        phone?: string | null;
        gender?: string | null;
      };
      setAdminIdentity({
        fullName: row.full_name?.trim() || undefined,
        cpf: row.cpf?.trim() || '',
        phone: row.phone?.trim() || '',
        gender: normalizeGenderCode(row.gender),
      });
    };

    void loadProfileIdentity();

    const handleProfileUpdated = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          fullName?: string;
          phone?: string;
          cpf?: string;
          gender?: 'M' | 'F' | null;
        }>
      ).detail;
      if (!detail) return;
      setAdminIdentity((prev) => ({
        fullName:
          typeof detail.fullName === 'string' && detail.fullName.trim()
            ? detail.fullName.trim()
            : prev.fullName,
        phone: typeof detail.phone === 'string' ? detail.phone : prev.phone,
        cpf: typeof detail.cpf === 'string' ? detail.cpf : prev.cpf,
        gender:
          detail.gender !== undefined ? detail.gender : prev.gender,
      }));
    };

    window.addEventListener('mq:user-profile-updated', handleProfileUpdated);

    const unsubscribeNotifications = subscribeNotificationsRealtime({
      userId: adminUser.id,
      isStaff: true,
      onIncomingToast: ({ title, body }) => {
        toast.info(body ? `${title} — ${body}` : title, {
          durationMs: 5000,
        });
      },
    });

    return () => {
      cancelled = true;
      window.removeEventListener('mq:user-profile-updated', handleProfileUpdated);
      unsubscribeNotifications();
    };
  }, [adminUser]);

  // Redirecionamento limpo ao login administrativo quando qualquer escrita detectar sessão expirada
  useEffect(() => {
    const handleExpired = (event: Event) => {
      const detail = (event as CustomEvent<{ message?: string }>).detail;
      clearAllPrivateSessionData({ supabaseClient: getSupabaseClient() });
      setAdminUser(null);
      setSessionToken(null);
      setAuthStep('credentials');
      setFeedback({
        type: 'error',
        message:
          detail?.message ??
          'Sua sessão administrativa expirou. Faça login novamente para continuar salvando.',
      });
    };
    window.addEventListener(ADMIN_SESSION_EXPIRED_EVENT, handleExpired);
    return () => {
      window.removeEventListener(ADMIN_SESSION_EXPIRED_EVENT, handleExpired);
    };
  }, []);

  // Tenta restaurar sessão ativa via Cookie HttpOnly
  useEffect(() => {
    if (subroute === 'aceitar-convite') {
      setCheckingSession(false);
      return;
    }

    let active = true;
    const restoreSession = async () => {
      try {
        const response = await fetch('/api/admin/session', {
          method: 'GET',
          credentials: 'same-origin',
          headers: { Accept: 'application/json' },
        });
        if (!active) return;

        if (response.ok) {
          const data = (await response.json()) as {
            authenticated?: boolean;
            admin?: AdminUserInfo;
            expiresAt?: string;
          };
          if (data.authenticated && data.admin) {
            setAdminUser(data.admin);
          }
        }
      } finally {
        if (active) {
          setCheckingSession(false);
        }
      }
    };

    void restoreSession();
    return () => {
      active = false;
    };
  }, [subroute]);

  // Contagem regressiva de 10 minutos na tela 2FA com bloqueio automático ao zerar
  useEffect(() => {
    if (authStep !== 'otp') return;
    if (secondsLeft <= 0) {
      setOtpLocked(true);
      return;
    }

    const timer = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          setOtpLocked(true);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => {
      window.clearInterval(timer);
    };
  }, [authStep, secondsLeft]);

  const navigateAdminSubroute = (next: AdminPortalSubroute) => {
    setSubroute(next);
    if (typeof window !== 'undefined') {
      const targetPath =
        next === 'login' ? portalBasePath : `${portalBasePath}/${next}`;
      window.history.replaceState(null, '', targetPath);
    }
  };

  if (subroute === 'aceitar-convite') {
    return (
      <AdminInviteRedemption
        portalBasePath={portalBasePath}
        onNavigateToLogin={(prefillEmail) => {
          if (prefillEmail) {
            setEmail(prefillEmail);
          }
          navigateAdminSubroute('login');
        }}
      />
    );
  }

  const handleCredentialsSubmit = async (
    event: FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    setFeedback(null);

    if (!pushGate.guardAction()) {
      return;
    }

    const normalizedEmail = email.trim().toLowerCase();
    if (!isValidEmail(normalizedEmail) || password.length < 6) {
      setFeedback({
        type: 'error',
        message: 'Informe e-mail e senha válidos para continuar.',
      });
      return;
    }

    setSubmitting(true);
    try {
      clearAllPrivateSessionData({ supabaseClient: getSupabaseClient() });
      const response = await fetch('/api/admin/send-login-code', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: normalizedEmail, password }),
      });

      const data = (await response.json()) as {
        ok?: boolean;
        verificationId?: string;
        expiresInSeconds?: number;
        sessionToken?: string;
        expiresAt?: string;
        verifiedAdmin?: AdminUserInfo;
        admin?: AdminUserInfo;
        twoFactorSkipped?: boolean;
        error?: string;
      };

      // Quando o envio de e-mail ainda não está configurado no servidor, a
      // sessão já verificada é liberada e entra direto no portal.
      if (response.ok && data.ok && data.admin) {
        const sbClient = getSupabaseClient() ?? (await bootstrapSupabaseClient());
        if (sbClient && password) {
          await sbClient.auth
            .signInWithPassword({ email: normalizedEmail, password })
            .catch(() => undefined);
          await Promise.race([
            silentlySyncDevicePushSubscription().catch(() => false),
            new Promise<void>((resolve) => window.setTimeout(resolve, 2000)),
          ]);
        }
        setSessionToken(data.sessionToken ?? null);
        setAdminUser(data.admin);
        setPassword('');
        setOtpCode('');
        setFeedback({
          type: 'info',
          message:
            'Acesso liberado. A confirmação por código será exigida novamente assim que o envio de e-mails for configurado no servidor.',
        });
        return;
      }

      if (!response.ok || !data.ok || !data.verificationId) {
        setFeedback({
          type: 'error',
          message:
            data.error ??
            'Não foi possível iniciar a verificação em duas etapas.',
        });
        return;
      }

      setVerificationId(data.verificationId);
      setOtpCode('');
      setSecondsLeft(data.expiresInSeconds ?? 600);
      setAttemptsRemaining(3);
      setOtpLocked(false);
      setAuthStep('otp');
      setFeedback({
        type: 'success',
        message:
          'Código de 6 dígitos enviado para o seu e-mail via Gmail SMTP.',
      });
    } catch {
      setFeedback({
        type: 'error',
        message: 'Falha na comunicação com o servidor de autenticação.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyOtpSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFeedback(null);

    if (otpLocked || secondsLeft <= 0) {
      setFeedback({
        type: 'error',
        message:
          'Código bloqueado ou expirado. Volte e solicite um novo código.',
      });
      return;
    }

    const cleanCode = stripDigits(otpCode);
    if (cleanCode.length !== 6) {
      setFeedback({
        type: 'error',
        message: 'Digite os 6 dígitos numéricos recebidos no seu e-mail.',
      });
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch('/api/admin/verify-login-code', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          verificationId,
          code: cleanCode,
        }),
      });

      const data = (await response.json()) as {
        ok?: boolean;
        sessionToken?: string;
        expiresAt?: string;
        admin?: AdminUserInfo;
        attemptsRemaining?: number;
        locked?: boolean;
        expired?: boolean;
        error?: string;
      };

      if (!response.ok || !data.ok || !data.admin) {
        if (typeof data.attemptsRemaining === 'number') {
          setAttemptsRemaining(data.attemptsRemaining);
        }
        if (data.locked || data.expired) {
          setOtpLocked(true);
        }
        setFeedback({
          type: 'error',
          message: data.error ?? 'Código inválido. Tente novamente.',
        });
        return;
      }

      const normalizedAdminEmail = email.trim().toLowerCase();
      const sbClient = getSupabaseClient() ?? (await bootstrapSupabaseClient());
      if (sbClient && normalizedAdminEmail && password) {
        await sbClient.auth
          .signInWithPassword({ email: normalizedAdminEmail, password })
          .catch(() => undefined);
        await Promise.race([
          silentlySyncDevicePushSubscription().catch(() => false),
          new Promise<void>((resolve) => window.setTimeout(resolve, 2000)),
        ]);
      }

      setSessionToken(data.sessionToken ?? null);
      setAdminUser(data.admin);
      setPassword('');
      setOtpCode('');
      setFeedback(null);
    } catch {
      setFeedback({
        type: 'error',
        message: 'Erro de comunicação ao validar o código 2FA.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleForgotSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFeedback(null);

    const normalized = email.trim().toLowerCase();
    if (!isValidEmail(normalized)) {
      setFeedback({
        type: 'error',
        message: 'Informe seu e-mail administrativo cadastrado.',
      });
      return;
    }

    if (!supabase) {
      setFeedback({
        type: 'info',
        message: 'Serviço de recuperação indisponível no momento.',
      });
      return;
    }

    setSubmitting(true);
    try {
      // O link é gerado e enviado pelo servidor sempre sobre o domínio
      // público oficial de produção (nunca host de preview com login SSO).
      const response = await apiFetch('/api/auth/recovery-request', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ email: normalized }),
      });
      if (!response.ok) {
        setFeedback({
          type: 'error',
          message: 'Não foi possível enviar o link de recuperação no momento.',
        });
        return;
      }
      setFeedback({
        type: 'success',
        message:
          'Se a conta administrativa existir, enviamos um link de redefinição com validade de 1 hora.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogout = async () => {
    const sbClient = getSupabaseClient();
    try {
      clearAllPrivateSessionData({ supabaseClient: sbClient });
      await unlinkCurrentDevicePushSubscription();
      await fetch('/api/admin/session', {
        method: 'DELETE',
        credentials: 'same-origin',
      });
      if (sbClient) {
        await sbClient.auth.signOut().catch(() => undefined);
      }
    } finally {
      clearAllPrivateSessionData({ supabaseClient: sbClient });
      setAdminUser(null);
      setSessionToken(null);
      setAuthStep('credentials');
      setFeedback(null);
    }
  };

  // Tela Autenticada do Portal Administrativo (Shell unificado Mobile/Desktop em 100dvh)
  if (adminUser) {
    const adminSlots = getSlotsForRole(adminUser.role, {
      accessLevel: adminUser.accessLevel ?? null,
      permissions: adminUser.permissions ?? null,
    });
    const resolvedAdminName = adminIdentity.fullName || adminUser.fullName;
    const adminSummary: AuthenticatedUserSummary = {
      id: adminUser.id,
      role: adminUser.role,
      fullName: resolvedAdminName,
      email: adminUser.email,
      cpf: adminIdentity.cpf ?? '',
      phone: adminIdentity.phone ?? '',
      gender: adminIdentity.gender ?? null,
      resolvedGender: resolveUserGender({
        fullName: resolvedAdminName,
        gender: adminIdentity.gender ?? null,
      }),
      adminAccessLevel: adminUser.accessLevel ?? null,
      adminPermissions: adminUser.permissions ?? undefined,
    };

    const handleSelectAdminSlot = (slotId: AppNavId) => {
      setActiveNotificationId(null);
      setReturnAfterNotification(null);
      setActiveSlotId(slotId);
      if (slotId !== 'perfil') {
        navigateAdminSubroute(mapSlotToSubroute(slotId));
      }
    };

    const handleOpenAdminNotificationDetail = (notificationId: string) => {
      // A persistência e o estado otimista 0ms são coordenados pelo NotificationsContext
      // (disparado no clique de origem e reforçado pela rede de segurança em NotificationDetailPage).
      const currentMeta = adminSlots.find((slot) => slot.id === activeSlotId);
      setReturnAfterNotification({
        slotId: activeSlotId,
        label: currentMeta
          ? `Voltar para ${currentMeta.label}`
          : 'Voltar para Notificações',
      });
      setActiveNotificationId(notificationId);
      if (typeof window !== 'undefined') {
        window.history.replaceState(
          null,
          '',
          `${portalBasePath}/notificacoes/${encodeURIComponent(notificationId)}`,
        );
      }
    };

    const handleCloseAdminNotificationDetail = () => {
      const previous = returnAfterNotification;
      setActiveNotificationId(null);
      setReturnAfterNotification(null);
      const targetSlot = previous?.slotId ?? 'notificacoes';
      setActiveSlotId(targetSlot);
      if (targetSlot !== 'perfil') {
        navigateAdminSubroute(mapSlotToSubroute(targetSlot));
      }
    };

    const handleOpenAdminArchiveRecord = (archiveId?: string | null) => {
      setActiveNotificationId(null);
      setReturnAfterNotification(null);
      setFocusArchiveId(archiveId ?? null);
      setActiveSlotId('arquivos');
      navigateAdminSubroute('arquivos');
    };

    const handleOpenAdminConversation = (params: {
      readonly conversationId?: string | null;
      readonly clientId?: string | null;
    }) => {
      setActiveNotificationId(null);
      setReturnAfterNotification(null);
      setFocusConversationId(params.conversationId ?? null);
      setFocusChatClientId(params.clientId ?? null);
      setActiveSlotId('mensagens');
      navigateAdminSubroute('mensagens');
    };

    const workspace = (
      <CleanModuleCanvas
        activeSlotId={activeSlotId}
        activeNotificationId={activeNotificationId}
        notificationBackLabel={
          returnAfterNotification?.label ?? 'Voltar para Notificações'
        }
        focusArchiveId={focusArchiveId}
        focusConversationId={focusConversationId}
        focusChatClientId={focusChatClientId}
        user={adminSummary}
        adminSessionToken={sessionToken}
        terms={FALLBACK_LGPD_TERMS}
        termsLoading={false}
        selectedBookingIntent={null}
        onBookService={() => handleSelectAdminSlot('admin-agenda')}
        onNavigateSlot={handleSelectAdminSlot}
        onOpenNotificationDetail={handleOpenAdminNotificationDetail}
        onCloseNotificationDetail={handleCloseAdminNotificationDetail}
        onOpenArchiveRecord={handleOpenAdminArchiveRecord}
        onOpenConversation={handleOpenAdminConversation}
        onConsumeFocusArchiveId={() => setFocusArchiveId(null)}
        onClearBookingIntent={() => undefined}
        openPendenciesCount={canUsePendencies ? pendencies.totalOpenCount : 0}
        pendenciesSummary={canUsePendencies ? pendencies.summary : null}
        onOpenPendencies={
          canUsePendencies
            ? () => pendencies.openModal(null, { includeSnoozed: true })
            : undefined
        }
        initialSettingsTab={pendingSettingsTab}
        onConsumeInitialSettingsTab={() => setPendingSettingsTab(null)}
        autoOpenCopyrightSign={autoOpenCopyrightSign}
        onConsumeAutoOpenCopyrightSign={() => setAutoOpenCopyrightSign(false)}
        onOpenCopyrightContractSign={
          canAccessCopyrightContract
            ? handleOpenCopyrightContractSign
            : undefined
        }
        onOpenAuth={() => undefined}
        onSignOut={() => {
          void handleLogout();
        }}
      />
    );

    const pendenciesOverlay = canUsePendencies ? (
      <>
        <AdminPendenciesModal
          open={pendencies.modalOpen}
          summary={pendencies.summary}
          focusedPendencyId={pendencies.focusedPendencyId}
          showSnoozed={pendencies.showSnoozedInModal}
          sessionToken={sessionToken}
          onClose={pendencies.closeModal}
          onOpenCopyrightContractSign={
            canAccessCopyrightContract
              ? handleOpenCopyrightContractSign
              : undefined
          }
          onSnoozed={(message) => pendencies.setSnoozeToast(message)}
          onResolved={() => {
            void pendencies.refresh({ silent: true });
          }}
        />
        {pendencies.snoozeToast && (
          <div
            role="status"
            data-testid="pendencies-snooze-toast"
            className="fixed right-4 bottom-4 z-[60] flex max-w-sm items-center gap-2 rounded-xl border border-mq-gold/60 bg-mq-charcoal px-4 py-3 text-xs font-medium text-mq-white shadow-2xl"
          >
            <Clock size={15} className="shrink-0 text-mq-gold" aria-hidden="true" />
            <span>{pendencies.snoozeToast}</span>
          </div>
        )}
      </>
    ) : null;

    const requireAdminPush = Boolean(getSupabaseClient());

    if (deviceShell.shellMode === 'mobile') {
      return (
        <MandatoryPushGate
          active={requireAdminPush}
          audienceLabel="administrador"
          userName={resolvedAdminName}
          onSignOut={() => {
            void handleLogout();
          }}
        >
          <NotificationsProvider user={adminSummary} adminSessionToken={sessionToken}>
            <MobileShell
              slots={adminSlots}
              activeSlotId={activeSlotId}
              onSelectSlot={handleSelectAdminSlot}
              onOpenNotificationDetail={handleOpenAdminNotificationDetail}
              onOpenAuth={() => undefined}
              onSignOut={() => {
                void handleLogout();
              }}
              user={adminSummary}
              adminSessionToken={sessionToken}
            >
              {workspace}
            </MobileShell>
            {pendenciesOverlay}
          </NotificationsProvider>
        </MandatoryPushGate>
      );
    }

    return (
      <MandatoryPushGate
        active={requireAdminPush}
        audienceLabel="administrador"
        userName={resolvedAdminName}
        onSignOut={() => {
          void handleLogout();
        }}
      >
        <NotificationsProvider user={adminSummary} adminSessionToken={sessionToken}>
          <DesktopShell
            slots={adminSlots}
            activeSlotId={activeSlotId}
            onSelectSlot={handleSelectAdminSlot}
            onOpenNotificationDetail={handleOpenAdminNotificationDetail}
            onOpenAuth={() => undefined}
            onSignOut={() => {
              void handleLogout();
            }}
            user={adminSummary}
            adminSessionToken={sessionToken}
          >
            {workspace}
          </DesktopShell>
          {pendenciesOverlay}
        </NotificationsProvider>
      </MandatoryPushGate>
    );
  }

  if (checkingSession) {
    return <BrandBootGate label="Verificando sessão..." />;
  }

  // Tela Minimalista de Entrada e 2FA (Zero rolagem em 100dvh — Mobile e Desktop)
  return (
    <div
      data-testid="admin-portal-login"
      className="safe-fullscreen fixed inset-0 flex h-[100dvh] max-h-[100dvh] w-full items-center justify-center overflow-hidden bg-mq-black text-mq-white sm:p-5"
    >
      <div className="w-full max-w-md overflow-hidden rounded-xl border border-mq-gold/50 bg-mq-charcoal shadow-2xl">
        {/* Identidade Executiva Preto e Dourado com logotipo oficial */}
        <header className="flex flex-col items-center border-b border-mq-border bg-mq-black px-4 py-3.5 text-center sm:px-6 sm:py-4">
          <BrandLogo size="md" className="!h-14 !w-14 sm:!h-16 sm:!w-16" />
          <h1 className="mt-2 font-display text-lg font-semibold leading-tight text-mq-white sm:text-xl">
            {authStep === 'credentials' && 'Acesso Administrativo'}
            {authStep === 'otp' && 'Verificação em Duas Etapas'}
            {authStep === 'forgot' && 'Redefinição de Credencial'}
          </h1>
        </header>

        <div className="p-4 sm:p-6">
          {checkingSession ? (
            <p className="py-5 text-center text-sm text-mq-muted">
              Verificando sessão...
            </p>
          ) : (
            <>
              {feedback && (
                <div
                  role="alert"
                  className={`mb-3 flex items-start gap-2 rounded-lg border px-3 py-2 text-xs leading-snug ${
                    feedback.type === 'error'
                      ? 'border-red-400/50 bg-red-950/40 text-red-200'
                      : feedback.type === 'success'
                        ? 'border-mq-gold/60 bg-mq-gold/10 text-mq-white'
                        : 'border-mq-border bg-mq-black text-mq-white/90'
                  }`}
                >
                  {feedback.type === 'error' ? (
                    <AlertCircle
                      size={15}
                      className="mt-0.5 shrink-0 text-red-300"
                      aria-hidden="true"
                    />
                  ) : (
                    <CheckCircle2
                      size={15}
                      className="mt-0.5 shrink-0 text-mq-gold"
                      aria-hidden="true"
                    />
                  )}
                  <span>{feedback.message}</span>
                </div>
              )}

              {/* ETAPA 1: E-MAIL E SENHA + TRAVA PUSH PWA OBRIGATÓRIA */}
              {authStep === 'credentials' && (
                <form
                  onSubmit={(event) => {
                    void handleCredentialsSubmit(event);
                  }}
                  noValidate
                  className="space-y-2.5 sm:space-y-3"
                >
                  <PushPermissionGateCard
                    gate={pushGate}
                    contextLabel="obrigatório para o painel administrativo"
                  />
                  <div>
                    <label
                      htmlFor="admin-email"
                      className="block text-xs font-medium text-mq-white"
                    >
                      E-mail
                    </label>
                    <input
                      id="admin-email"
                      name="email"
                      type="email"
                      autoComplete="username"
                      required
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      placeholder="admin@estudio.com"
                      className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-sm text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none sm:h-11"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="admin-password"
                      className="block text-xs font-medium text-mq-white"
                    >
                      Senha
                    </label>
                    <div className="relative mt-1">
                      <input
                        id="admin-password"
                        name="password"
                        type={showPassword ? 'text' : 'password'}
                        autoComplete="current-password"
                        required
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        placeholder="Digite sua senha"
                        className="h-10 w-full rounded-lg border border-mq-border bg-mq-black pr-10 pl-3 text-sm text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none sm:h-11"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={
                          showPassword ? 'Ocultar senha' : 'Mostrar senha'
                        }
                        className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-mq-muted hover:text-mq-gold"
                      >
                        {showPassword ? (
                          <EyeOff size={15} aria-hidden="true" />
                        ) : (
                          <Eye size={15} aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="mt-1 inline-flex h-10 w-full items-center justify-center rounded-lg bg-mq-gold px-5 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 disabled:opacity-60 whitespace-nowrap sm:h-11"
                  >
                    {submitting ? 'Validando credenciais...' : 'Entrar'}
                  </button>

                  <div className="flex items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        setFeedback(null);
                        setAuthStep('forgot');
                      }}
                      className="py-1 text-xs font-medium text-mq-muted transition-colors hover:text-mq-gold"
                    >
                      Esqueci minha senha
                    </button>
                    <span aria-hidden="true" className="text-mq-border">
                      ·
                    </span>
                    <button
                      type="button"
                      data-testid="admin-login-help-btn"
                      onClick={() => setHelpModalOpen(true)}
                      className="inline-flex items-center gap-1 py-1 text-xs font-semibold text-mq-gold hover:underline"
                    >
                      <HelpCircle size={13} aria-hidden="true" />
                      <span>Precisa de ajuda?</span>
                    </button>
                  </div>
                </form>
              )}

              {/* ETAPA 2: CÓDIGO 2FA DE 6 DÍGITOS + CONTAGEM REGRESSIVA DE 10 MINUTOS */}
              {authStep === 'otp' && (
                <form
                  onSubmit={(event) => {
                    void handleVerifyOtpSubmit(event);
                  }}
                  noValidate
                  className="space-y-3"
                >
                  <div className="flex items-center justify-between rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5">
                    <div className="flex items-center gap-2 text-xs text-mq-muted">
                      <Clock
                        size={14}
                        className={
                          secondsLeft <= 60 ? 'text-red-300' : 'text-mq-gold'
                        }
                        aria-hidden="true"
                      />
                      <span>Expira em</span>
                    </div>
                    <span
                      className={`font-mono text-sm font-semibold tabular-nums sm:text-base ${
                        secondsLeft <= 60 ? 'text-red-300' : 'text-mq-gold'
                      }`}
                    >
                      {formatCountdown(secondsLeft)}
                    </span>
                  </div>

                  <div>
                    <label
                      htmlFor="admin-2fa-code"
                      className="block truncate text-xs font-medium text-mq-white"
                    >
                      Código de 6 dígitos enviado para {email}
                    </label>
                    <input
                      id="admin-2fa-code"
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      disabled={otpLocked || secondsLeft <= 0}
                      value={otpCode}
                      onChange={(event) =>
                        setOtpCode(stripDigits(event.target.value).slice(0, 6))
                      }
                      placeholder="000000"
                      className="mt-1 h-11 w-full rounded-lg border border-mq-gold/60 bg-mq-black px-4 text-center font-mono text-xl font-semibold tracking-[0.45em] text-mq-gold tabular-nums placeholder:text-mq-muted/40 focus:border-mq-gold focus:outline-none disabled:opacity-45 sm:h-12 sm:text-2xl"
                    />
                    <p className="mt-1 text-[11px] text-mq-muted tabular-nums">
                      {secondsLeft <= 0
                        ? 'Tempo esgotado — acesso bloqueado.'
                        : `Tentativas restantes: ${attemptsRemaining} de 3`}
                    </p>
                  </div>

                  <button
                    type="submit"
                    disabled={submitting || otpLocked || secondsLeft <= 0}
                    className="inline-flex h-10 w-full items-center justify-center rounded-lg bg-mq-gold px-5 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 disabled:opacity-45 whitespace-nowrap sm:h-11"
                  >
                    {submitting
                      ? 'Validando código...'
                      : otpLocked || secondsLeft <= 0
                        ? 'Código expirado ou bloqueado'
                        : 'Confirmar código 2FA'}
                  </button>

                  <div className="text-center">
                    <button
                      type="button"
                      onClick={() => {
                        setFeedback(null);
                        setOtpCode('');
                        setOtpLocked(false);
                        setAuthStep('credentials');
                      }}
                      className="py-1 text-xs font-medium text-mq-muted transition-colors hover:text-mq-gold"
                    >
                      Voltar e solicitar novo código
                    </button>
                  </div>
                </form>
              )}

              {/* RECUPERAÇÃO DE SENHA ADMINISTRATIVA */}
              {authStep === 'forgot' && (
                <form
                  onSubmit={(event) => {
                    void handleForgotSubmit(event);
                  }}
                  noValidate
                  className="space-y-3"
                >
                  <div className="flex items-start gap-2 rounded-lg border border-mq-border bg-mq-black p-2.5 text-xs leading-snug text-mq-muted">
                    <KeyRound
                      size={15}
                      className="mt-0.5 shrink-0 text-mq-gold"
                      aria-hidden="true"
                    />
                    <span>
                      Informe seu e-mail corporativo para receber o link único
                      de redefinição de senha.
                    </span>
                  </div>

                  <div>
                    <label
                      htmlFor="admin-forgot-email"
                      className="block text-xs font-medium text-mq-white"
                    >
                      E-mail
                    </label>
                    <input
                      id="admin-forgot-email"
                      type="email"
                      required
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      placeholder="admin@estudio.com"
                      className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-sm text-mq-white focus:border-mq-gold focus:outline-none sm:h-11"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="inline-flex h-10 w-full items-center justify-center rounded-lg bg-mq-gold px-5 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 disabled:opacity-60 whitespace-nowrap sm:h-11"
                  >
                    {submitting ? 'Enviando...' : 'Enviar link de redefinição'}
                  </button>

                  <div className="text-center">
                    <button
                      type="button"
                      onClick={() => {
                        setFeedback(null);
                        setAuthStep('credentials');
                      }}
                      className="py-1 text-xs font-medium text-mq-muted hover:text-mq-gold"
                    >
                      Voltar ao acesso
                    </button>
                  </div>
                </form>
              )}
            </>
          )}
        </div>
      </div>

      <LoginHelpModal
        open={helpModalOpen}
        onClose={() => setHelpModalOpen(false)}
      />
    </div>
  );
}
