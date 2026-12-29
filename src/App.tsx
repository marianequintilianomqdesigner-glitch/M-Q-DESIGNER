import {
  Suspense,
  lazy,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { Session } from '@supabase/supabase-js';
import { Clock, FileText, Loader2, LogIn, ShieldCheck } from 'lucide-react';
import { AdminPendenciesModal } from './components/AdminPendenciesModal';
import { ClientPendencyModal } from './components/client/ClientPendencyModal';
import { CommemorativePresentationModal } from './components/client/CommemorativePresentationModal';
import type { AdminPortalSubroute } from './components/admin/AdminPortalApp';
import type { AdminSettingsTabId } from './components/admin/AdminSettingsHub';
import { AuthClientView } from './components/auth/AuthClientView';
import { AuthEmailActionScreen } from './components/auth/AuthEmailActionScreen';
import { ClientFirstLoginGuard } from './components/auth/ClientFirstLoginGuard';
import { ModerationNoticeModal } from './components/auth/ModerationNoticeModal';
import { PreRegistrationCompleteScreen } from './components/auth/PreRegistrationCompleteScreen';
import {
  FALLBACK_LGPD_TERMS,
  type ActiveTermsVersion,
} from './components/auth/TermsModal';
import {
  LegalDocumentsModal,
  PrivacyPolicyPage,
  type LegalDocumentTab,
} from './components/legal/LegalDocumentsModal';
import { BrandBootGate } from './components/brand/BrandBootGate';
import { BrandEntrySplash } from './components/brand/BrandEntrySplash';
import { BrandLogo } from './components/brand/BrandLogo';
import { PublicServicesShowcase } from './components/catalog/PublicServicesShowcase';
import { PwaInstallBar } from './components/pwa/PwaInstallBar';
import { CleanModuleCanvas } from './components/workspace/CleanModuleCanvas';
import {
  checkClientLoginModerationStatus,
  type IdentityAccessCheckResult,
} from './services/moderationService';
import {
  parseModerationStatusPayload,
  type ModerationNoticePayload,
} from './utils/moderationNotice';
import { useAdaptiveDeviceShell } from './hooks/useAdaptiveDeviceShell';
import { useAdminPendencies } from './hooks/useAdminPendencies';
import { useClientPendenciesModal } from './hooks/useClientPendenciesModal';
import { useSmartRealtimeSync } from './hooks/useSmartRealtimeSync';
import {
  setSmartCache,
  setSmartCacheSessionScope,
} from './store/smartDataCache';
import {
  clearAllPrivateSessionData,
  shouldRedirectClientFromAdminPath,
} from './utils/sessionIsolation';
import { CLIENT_EXPERIENCE_CACHE_KEY } from './hooks/useClientExperienceConfig';
import { seedServerClockFromBoot } from './hooks/useServerClock';
import { STUDIO_CONTACT_LINKS_CACHE_KEY } from './services/clientExperienceService';
import {
  BOOT_OPEN_PENDENCIES_COUNT_KEY,
  BOOT_UNREAD_NOTIFICATIONS_COUNT_KEY,
  fetchClientPendenciesFast,
} from './services/clientPendenciesService';
import { normalizeClientExperienceConfig } from './utils/clientExperienceConfig';
import {
  resolvePortalVisitDeviceHint,
  shouldRecordPortalVisitOnReturn,
} from './utils/clientVisits';
import {
  canViewCopyrightContract,
  OPEN_COPYRIGHT_CONTRACT_EVENT,
} from './utils/copyrightContract';
import { normalizeStudioContactLinks } from './utils/studioChannelsAndSchedule';
import { DesktopShell } from './layouts/DesktopShell';
import {
  MobileShell,
  type AuthenticatedUserSummary,
} from './layouts/MobileShell';
import { ADMIN_SESSION_EXPIRED_EVENT } from './lib/safeSupabaseCall';
import {
  bootstrapSupabaseClient,
  getSupabaseClient,
  supabase,
} from './lib/supabase';
import { clearCachedBearerToken } from './utils/adminAuthHeaders';
import {
  getAdminRoleLabel,
  normalizeGenderCode,
  resolveUserGender,
} from './utils/genderLabels';
import {
  OWNER_NAV_SLOTS,
  getDefaultSlotForRole,
  getSlotsForRole,
  resolveSlotForRole,
} from './routes/slots';
import {
  ADMIN_PERMISSION_KEYS,
  effectiveAdminAccessLevel,
  effectiveAdminPermissions,
  normalizeAdminPermissions,
  type AdminPermissionKey,
  type AdminPermissions,
} from './types/adminPermissions';
import {
  canAccessAdminSlot,
  hasAdminPermission,
  isAdminInviteRedemptionPathname,
} from './utils/adminPermissions';
import type { UserRole } from './types/database';
import type { AppNavId } from './types/layout';
import {
  buildBookingIntentFromService,
  loadBookingIntentFromSession,
  saveBookingIntentToSession,
  type CatalogServiceItem,
  type PendingBookingIntent,
} from './utils/catalog';
import {
  normalizeEmailAuthActionType,
  parseAuthCallbackFromLocation,
  type ParsedAuthCallback,
} from './utils/authCallback';
import { isStaffRole } from './utils/scheduling';
import { shouldShowEntrySplash } from './utils/entryAnimation';
import {
  isArchivesPathname,
  isNotificationsPathname,
  parseNotificationIdFromPath,
} from './utils/archivesNotifications';
import {
  subscribeNotificationsRealtime,
} from './services/notificationsService';
import { NotificationsProvider } from './contexts/NotificationsContext';
import {
  silentlySyncDevicePushSubscription,
  unlinkCurrentDevicePushSubscription,
} from './services/pushService';
import {
  extractOtpFromSearch,
  savePendingAccessCode,
} from './utils/accessCodeOtp';
import { syncPendingIosChannelPreference } from './utils/iosPwaDetection';
import {
  parseAttendanceConfirmQuery,
  parseBookingDeepLink,
  type BookingDeepLinkParams,
} from './utils/retentionAndClosing';
import { syncAdminRetentionAutomationsOnce } from './services/studioRetentionService';
import {
  clearPrivateBrowserSessionState,
  isAuthBootPending,
  resolveAppBootScreen,
  resolveHydrationConcurrencyAction,
  type AuthBootStatus,
} from './utils/authBootGate';
import {
  clearAuthSessionHint,
  readSyncAuthSessionHint,
  writeAuthSessionHint,
} from './utils/authBootHint';
import {
  normalizeStudioSchedulePolicies,
  STUDIO_POLICIES_CACHE_KEY,
} from './utils/studioPolicies';
import { parseWorkingDaysConfig } from './utils/workingDays';
import { primeWorkingDaysCache } from './services/workingDaysService';
import { toast } from './utils/toastBus';

const AdminPortalApp = lazy(() =>
  import('./components/admin/AdminPortalApp').then((mod) => ({
    default: mod.AdminPortalApp,
  })),
);

const AdminInviteRedemption = lazy(() =>
  import('./components/admin/AdminInviteRedemption').then((mod) => ({
    default: mod.AdminInviteRedemption,
  })),
);

interface PortalCheckResponse {
  isAdminPortal?: boolean;
  subroute?: AdminPortalSubroute | null;
}

function resolveInitialAuthCallback(): ParsedAuthCallback | null {
  if (typeof window === 'undefined') return null;
  const parsed = parseAuthCallbackFromLocation(
    window.location.pathname,
    window.location.search,
    window.location.hash,
  );
  if (parsed) return parsed;

  if (import.meta.env.DEV && !getSupabaseClient()) {
    const previewAction = normalizeEmailAuthActionType(
      new URLSearchParams(window.location.search).get('previewAction'),
    );
    if (previewAction) {
      return {
        actionType: previewAction,
        pathname: window.location.pathname,
        tokenHash: null,
        code: null,
        accessToken: null,
        refreshToken: null,
        errorCode: null,
        errorDescription: null,
        originHint: null,
        hasVerificationCredential: true,
      };
    }
  }
  return null;
}

function isPrivacyPathname(): boolean {
  if (typeof window === 'undefined') return false;
  const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
  return pathname === '/privacidade';
}

function isMessagesPathname(pathname?: string): boolean {
  const raw =
    pathname ??
    (typeof window !== 'undefined' ? window.location.pathname : '/');
  const cleaned = raw.split('?')[0].split('#')[0].replace(/\/+$/, '') || '/';
  return cleaned === '/mensagens' || cleaned.endsWith('/mensagens');
}

function extractConversationIdFromUrl(urlStr?: string): string | null {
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

function isClientModulePathname(): boolean {
  if (typeof window === 'undefined') return false;
  const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
  return (
    pathname === '/arquivos' ||
    pathname === '/notificacoes' ||
    pathname === '/mensagens' ||
    pathname === '/privacidade' ||
    pathname === '/confirmar-acesso' ||
    pathname === '/agendar' ||
    pathname === '/meus-agendamentos' ||
    pathname === '/cliente/agendamentos' ||
    pathname === '/cliente/pendencias' ||
    pathname === '/pendencias' ||
    pathname === '/cliente/historico' ||
    pathname === '/admin/pendencias' ||
    pathname === '/admin/notificacoes' ||
    pathname === '/admin/equipe' ||
    pathname === '/admin/agendamentos' ||
    pathname === '/pagamentos' ||
    pathname === '/perfil' ||
    pathname === '/fidelidade' ||
    /^\/notificacoes\/[^/]+$/i.test(pathname)
  );
}

function isNonRootPathname(): boolean {
  if (typeof window === 'undefined') return false;
  const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
  if (pathname === '/' || pathname === '/index.html') return false;
  if (isClientModulePathname()) return false;
  return true;
}

function isPreRegistrationPathname(): boolean {
  if (typeof window === 'undefined') return false;
  const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
  return pathname === '/concluir-cadastro';
}

function resolveInitialGuestAuthView(): 'login' | 'signup' | 'reset' | null {
  if (typeof window === 'undefined') return null;
  const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
  if (pathname === '/confirmar-acesso') {
    const queryOtp = extractOtpFromSearch(window.location.search);
    if (queryOtp?.code) {
      savePendingAccessCode(queryOtp.code);
    }
    return 'login';
  }
  const hash = window.location.hash.trim().toLowerCase();
  if (hash === '#entrar' || hash === '#login') return 'login';
  if (hash === '#cadastro' || hash === '#criar-conta') return 'signup';
  if (hash === '#esqueci-senha' || hash === '#recuperar-senha') return 'reset';
  return null;
}

function parseUserRole(value: unknown): UserRole {
  if (value === 'owner' || value === 'admin' || value === 'client') {
    return value;
  }
  return 'client';
}

function isAdminInviteRoutePathname(): boolean {
  if (typeof window === 'undefined') return false;
  return isAdminInviteRedemptionPathname(window.location.pathname);
}

function extractAdminInvitePortalBasePath(): string {
  if (typeof window === 'undefined') return '';
  const cleaned = window.location.pathname.replace(/\/+$/, '') || '/';
  const match = /^(\/[^/]+)\/aceitar-convite(?:-admin)?$/i.exec(cleaned);
  return match ? match[1] : '';
}

function resolveExplicitStaffSlotFromHash(hash: string): AppNavId | null {
  const normalized = hash.trim().toLowerCase();
  if (!normalized) return null;
  const direct = OWNER_NAV_SLOTS.find((slot) => slot.path === normalized);
  if (direct) return direct.id;
  if (normalized === '#admin-notificacoes') return 'notificacoes';
  if (normalized === '#admin-avaliacoes') return 'admin-avaliacoes';
  if (normalized === '#admin-equipe') return 'admin-equipe';
  return null;
}

function resolveStaffTargetSlot(
  hash: string,
  user: Pick<
    AuthenticatedUserSummary,
    'role' | 'adminAccessLevel' | 'adminPermissions'
  >,
): AppNavId {
  const rbac = {
    accessLevel: user.adminAccessLevel ?? null,
    permissions: user.adminPermissions ?? null,
  };
  const trimmedHash = hash.trim();
  if (!trimmedHash) {
    return getDefaultSlotForRole(user.role, rbac);
  }
  const explicitStaffSlot = resolveExplicitStaffSlotFromHash(trimmedHash);
  if (explicitStaffSlot && !canAccessAdminSlot(user, explicitStaffSlot)) {
    // Preserva o slot negado para o CleanModuleCanvas exibir o bloqueio explícito de RBAC
    return explicitStaffSlot;
  }
  return resolveSlotForRole(trimmedHash, user.role, rbac);
}

/**
 * Somente em desenvolvimento local sem variáveis do Supabase configuradas,
 * permite validar os layouts de Cliente e Proprietária no navegador via query string.
 * Eliminado do bundle de produção (import.meta.env.DEV === false).
 */
function resolveDevPreviewUser(): AuthenticatedUserSummary | null {
  if (!import.meta.env.DEV || supabase || typeof window === 'undefined') {
    return null;
  }
  const params = new URLSearchParams(window.location.search);
  const param = params.get('previewRole');
  if (param === 'owner' || param === 'admin') {
    const rawPerms = params.get('previewPerms');
    let adminAccessLevel: 'owner' | 'full' | 'custom' =
      param === 'owner' ? 'owner' : 'full';
    let adminPermissions: AdminPermissions = effectiveAdminPermissions(
      param,
      adminAccessLevel,
      null,
    );

    if (param === 'admin' && rawPerms !== null) {
      const enabled = new Set(
        rawPerms
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean),
      );
      const customMap: Partial<Record<AdminPermissionKey, boolean>> = {};
      for (const key of ADMIN_PERMISSION_KEYS) {
        customMap[key] = enabled.has(key);
      }
      adminAccessLevel = 'custom';
      adminPermissions = normalizeAdminPermissions('custom', customMap);
    }

    const previewName = params.get('previewName')?.trim() || '';
    const previewGender = normalizeGenderCode(params.get('previewGender'));
    const fullName =
      previewName ||
      (param === 'owner'
        ? 'Mariane Quintiliano'
        : adminAccessLevel === 'custom'
          ? 'Recepção Personalizada'
          : 'Equipe Administrativa MQ');
    const resolvedGender = resolveUserGender({
      fullName,
      gender: previewGender,
    });

    return {
      id:
        param === 'owner'
          ? 'preview-owner-id'
          : adminAccessLevel === 'custom'
            ? 'preview-custom-admin-id'
            : 'preview-admin-id',
      role: param,
      fullName,
      email:
        param === 'owner'
          ? 'mariane@mqdesigner.com'
          : 'admin@mqdesigner.com',
      cpf: '12345678909',
      phone: '69993626777',
      gender: previewGender,
      resolvedGender,
      adminAccessLevel,
      adminPermissions,
    };
  }
  if (param === 'client') {
    const previewName = params.get('previewName')?.trim() || 'Camila Ferreira';
    const previewGender = normalizeGenderCode(params.get('previewGender'));
    return {
      id: 'preview-client-id',
      role: 'client',
      fullName: previewName,
      email: 'camila@cliente.com',
      cpf: '12345678909',
      phone: '69991112222',
      gender: previewGender,
      resolvedGender: resolveUserGender({
        fullName: previewName,
        gender: previewGender,
      }),
    };
  }
  return null;
}

export default function App() {
  const deviceShell = useAdaptiveDeviceShell();

  // Rota pública dedicada para aceite de convite administrativo (`/aceitar-convite`, `/aceitar-convite-admin` ou `/<slug>/aceitar-convite`)
  const [isAdminInviteRoute, setIsAdminInviteRoute] = useState<boolean>(() =>
    isAdminInviteRoutePathname(),
  );

  // Rota pública dedicada para conclusão de pré-cadastro via link único `/concluir-cadastro?token=...`
  const [isPreRegistrationRoute, setIsPreRegistrationRoute] = useState<boolean>(
    () => isPreRegistrationPathname(),
  );

  // Rota pública dedicada `/privacidade` exibindo Política de Privacidade (CL-01 a CL-08) e LGPD
  const [isPrivacyRoute, setIsPrivacyRoute] = useState<boolean>(() =>
    isPrivacyPathname(),
  );

  // Tela dedicada para links vindos de e-mail (redefinição, confirmação, troca de e-mail, acesso mágico, convite)
  const [authCallback, setAuthCallback] = useState<ParsedAuthCallback | null>(
    () =>
      isAdminInviteRoutePathname() ||
      isPreRegistrationPathname() ||
      isPrivacyPathname()
        ? null
        : resolveInitialAuthCallback(),
  );

  // Verifica no servidor se o pathname atual corresponde à rota administrativa oculta
  const [portalStatus, setPortalStatus] = useState<
    | { readonly state: 'checking' }
    | { readonly state: 'public' }
    | { readonly state: 'admin'; readonly subroute: AdminPortalSubroute }
  >(() =>
    isAdminInviteRoutePathname() ||
    isPreRegistrationPathname() ||
    isPrivacyPathname() ||
    authCallback ||
    !isNonRootPathname()
      ? { state: 'public' }
      : { state: 'checking' },
  );

  const initialPreviewUser = useMemo(() => resolveDevPreviewUser(), []);

  // Tela de abertura animada com a logo e carregamento exibida em toda carga da rota principal
  const [showEntrySplash, setShowEntrySplash] = useState<boolean>(() => {
    if (
      typeof window === 'undefined' ||
      authCallback ||
      isAdminInviteRoutePathname() ||
      isPreRegistrationPathname() ||
      isPrivacyPathname()
    ) {
      return false;
    }
    return shouldShowEntrySplash({
      pathname: window.location.pathname,
      search: window.location.search,
      hash: window.location.hash,
    });
  });

  const handleEntrySplashComplete = () => {
    setShowEntrySplash(false);
  };

  // Inicializa o cliente Supabase em segundo plano sem bloquear a primeira pintura
  const [supabaseBootReady, setSupabaseBootReady] = useState<boolean>(() =>
    Boolean(getSupabaseClient()),
  );

  // Detecta de forma síncrona (frame 0) indício de sessão persistida antes da primeira pintura de rota
  const initialSessionHint = useMemo(() => readSyncAuthSessionHint(), []);
  const initialHasSessionHint = initialSessionHint.hasSession;

  // Sessão ativa com máquina de estados explícita ('booting' | 'authenticated' | 'unauthenticated')
  // Enquanto estiver em 'booting', NUNCA monta a Vitrine Pública ou tela de login (zero flash no reload/PWA)
  const [authBootStatus, setAuthBootStatus] = useState<AuthBootStatus>(() =>
    initialPreviewUser ? 'authenticated' : 'booting',
  );
  const authLoading = isAuthBootPending(authBootStatus);
  const [userSummary, setUserSummary] =
    useState<AuthenticatedUserSummary | null>(() => initialPreviewUser);
  const isAuthenticatedRef = useRef<boolean>(Boolean(initialPreviewUser));
  const previousSessionIdentityRef = useRef<{
    userId: string | null;
    role: string | null;
  }>({
    userId: initialPreviewUser?.id ?? null,
    role: initialPreviewUser?.role ?? null,
  });
  const lastHydratedSessionKeyRef = useRef<string | null>(null);
  const inFlightSessionKeyRef = useRef<string | null>(null);
  const initialSessionResolvedRef = useRef<boolean>(Boolean(initialPreviewUser));

  const [activeSlotId, setActiveSlotId] = useState<AppNavId>(() => {
    const initialRole = initialPreviewUser?.role ?? 'client';
    const initialRbac = initialPreviewUser
      ? {
          accessLevel: initialPreviewUser.adminAccessLevel ?? null,
          permissions: initialPreviewUser.adminPermissions ?? null,
        }
      : undefined;
    if (typeof window === 'undefined') {
      return getDefaultSlotForRole(initialRole, initialRbac);
    }
    if (isNotificationsPathname(window.location.pathname)) {
      return 'notificacoes';
    }
    if (isArchivesPathname(window.location.pathname)) {
      return 'arquivos';
    }
    if (isMessagesPathname(window.location.pathname)) {
      return 'mensagens';
    }
    const cleanPath = window.location.pathname.replace(/\/+$/, '') || '/';
    if (cleanPath === '/agendar') {
      return 'agendar';
    }
    if (
      cleanPath === '/meus-agendamentos' ||
      cleanPath === '/cliente/agendamentos'
    ) {
      return 'reservas';
    }
    if (
      cleanPath === '/cliente/pendencias' ||
      cleanPath === '/pendencias'
    ) {
      return 'pendencias';
    }
    if (cleanPath === '/cliente/historico') {
      return 'historico';
    }
    if (cleanPath === '/admin/notificacoes') {
      return 'notificacoes';
    }
    if (cleanPath === '/admin/equipe') {
      return 'admin-equipe';
    }
    if (cleanPath === '/admin/agendamentos') {
      return 'admin-agenda';
    }
    if (initialPreviewUser && isStaffRole(initialPreviewUser.role)) {
      return resolveStaffTargetSlot(window.location.hash, initialPreviewUser);
    }
    return resolveSlotForRole(window.location.hash, initialRole, initialRbac);
  });

  const [bookingDeepLink, setBookingDeepLink] =
    useState<BookingDeepLinkParams | null>(() => {
      if (typeof window === 'undefined') return null;
      const parsed = parseBookingDeepLink(window.location.search);
      return parsed.serviceId || parsed.date || parsed.origin ? parsed : null;
    });

  const [focusConfirmAppointmentId, setFocusConfirmAppointmentId] = useState<
    string | null
  >(() =>
    typeof window === 'undefined'
      ? null
      : parseAttendanceConfirmQuery(window.location.search),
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
    () => extractConversationIdFromUrl(),
  );
  const [focusChatClientId, setFocusChatClientId] = useState<string | null>(
    null,
  );

  // Vitrine Pública abre instantaneamente sem exigir login; Entrar/Agendar conduz ao AuthClientView
  const [guestAuthView, setGuestAuthView] = useState<'login' | 'signup' | 'reset' | null>(
    () => (initialPreviewUser ? null : resolveInitialGuestAuthView()),
  );
  const [sessionRestriction, setSessionRestriction] =
    useState<IdentityAccessCheckResult | null>(null);
  const [sessionModerationNotice, setSessionModerationNotice] =
    useState<ModerationNoticePayload | null>(() => {
      if (!import.meta.env.DEV || typeof window === 'undefined') return null;
      const preview = new URLSearchParams(window.location.search).get(
        'previewModeration',
      );
      if (preview === 'blocked_temporary') {
        return {
          status: 'blocked_temporary',
          reason: 'Reincidência de faltas sem aviso prévio no mês.',
          violatedClause: 'CL-04',
          blockedUntil: new Date(Date.now() + 5 * 86400_000).toISOString(),
          remainingDays: 5,
          message: null,
        };
      }
      if (preview === 'blocked_indefinite') {
        return {
          status: 'blocked_indefinite',
          reason: 'Pendência administrativa em análise pela direção do estúdio.',
          violatedClause: 'CL-06',
          blockedUntil: null,
          remainingDays: null,
          message: null,
        };
      }
      if (preview === 'banned') {
        return {
          status: 'banned',
          reason: 'Descumprimento grave das normas de convivência do estúdio.',
          violatedClause: 'CL-08',
          blockedUntil: null,
          remainingDays: null,
          message: null,
        };
      }
      return null;
    });
  const [guestLegalModal, setGuestLegalModal] = useState<{
    readonly open: boolean;
    readonly tab: LegalDocumentTab;
  }>({ open: false, tab: 'privacy' });

  // Intenção de agendamento preservada ao direcionar usuária deslogada para autenticação
  const [pendingBookingIntent, setPendingBookingIntent] =
    useState<PendingBookingIntent | null>(() => loadBookingIntentFromSession());

  const [terms, setTerms] = useState<ActiveTermsVersion>(FALLBACK_LGPD_TERMS);
  const [termsLoading, setTermsLoading] = useState<boolean>(false);

  const roleSlots = useMemo(
    () =>
      userSummary
        ? getSlotsForRole(userSummary.role, {
            accessLevel: userSummary.adminAccessLevel ?? null,
            permissions: userSummary.adminPermissions ?? null,
          })
        : getSlotsForRole('client'),
    [
      userSummary?.role,
      userSummary?.adminAccessLevel,
      userSummary?.adminPermissions,
    ],
  );

  const isStaffSessionActive = Boolean(
    userSummary && isStaffRole(userSummary.role) && portalStatus.state === 'public',
  );

  // Ativa rotinas secundárias do Admin no primeiro frame ocioso (zero espera artificial de 800ms)
  const [deferredStaffBootReady, setDeferredStaffBootReady] = useState<boolean>(false);

  useEffect(() => {
    if (!isStaffSessionActive) {
      setDeferredStaffBootReady(false);
      return;
    }
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === 'function') {
      const idleId = win.requestIdleCallback(
        () => setDeferredStaffBootReady(true),
        { timeout: 120 },
      );
      return () => {
        win.cancelIdleCallback?.(idleId);
      };
    }
    const timer = window.setTimeout(() => {
      setDeferredStaffBootReady(true);
    }, 0);
    return () => {
      window.clearTimeout(timer);
    };
  }, [isStaffSessionActive]);

  const canAccessCopyrightContract = canViewCopyrightContract(userSummary);
  const canUseStaffPendencies = Boolean(
    isStaffSessionActive &&
      (hasAdminPermission(userSummary, 'pendencies') ||
        canAccessCopyrightContract),
  );

  const [pendingSettingsTab, setPendingSettingsTab] =
    useState<AdminSettingsTabId | null>(null);
  const [autoOpenCopyrightSign, setAutoOpenCopyrightSign] =
    useState<boolean>(false);

  const staffPendencies = useAdminPendencies({
    enabled: canUseStaffPendencies && deferredStaffBootReady,
    sessionToken: null,
    autoOpenModal: true,
  });

  const handleOpenCopyrightContractSign = (
    options: { readonly autoOpenSignModal?: boolean } = {},
  ) => {
    if (!canViewCopyrightContract(userSummary)) return;
    staffPendencies.closeModal({ preservePendingAlert: true });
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
      staffPendencies.closeModal({ preservePendingAlert: true });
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
  }, [canAccessCopyrightContract, staffPendencies]);

  const isAuthenticatedClientPortal = Boolean(
    userSummary &&
      !isStaffRole(userSummary.role) &&
      portalStatus.state === 'public',
  );

  const clientPendenciesModal = useClientPendenciesModal({
    enabled: isAuthenticatedClientPortal,
    userId: userSummary?.id ?? null,
  });

  // Registro silencioso e não-bloqueante de visitas do cliente ao portal (entrada + retorno após > 30 min)
  const lastPortalVisitRecordedAtRef = useRef<number | null>(null);
  useEffect(() => {
    if (!isAuthenticatedClientPortal || userSummary?.role !== 'client') {
      lastPortalVisitRecordedAtRef.current = null;
      return;
    }

    const recordVisitSilent = () => {
      const nowMs = Date.now();
      if (
        !shouldRecordPortalVisitOnReturn(
          lastPortalVisitRecordedAtRef.current,
          nowMs,
        )
      ) {
        return;
      }
      const client = getSupabaseClient();
      if (!client) return;
      lastPortalVisitRecordedAtRef.current = nowMs;
      const deviceHint = resolvePortalVisitDeviceHint(
        typeof navigator !== 'undefined' ? navigator.userAgent : '',
        typeof window !== 'undefined' ? window.innerWidth : undefined,
      );
      void client
        .rpc('client_record_portal_visit', {
          p_device_hint: deviceHint,
        })
        .then(
          () => undefined,
          () => undefined,
        );
    };

    recordVisitSilent();

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        recordVisitSilent();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [isAuthenticatedClientPortal, userSummary?.id, userSummary?.role]);

  // Se o app abriu diretamente em /admin/pendencias via clique em Push PWA, abre o modal automaticamente
  useEffect(() => {
    if (!canUseStaffPendencies || !deferredStaffBootReady) return;
    if (typeof window === 'undefined') return;
    const cleanPath = window.location.pathname.replace(/\/+$/, '');
    if (cleanPath === '/admin/pendencias') {
      staffPendencies.openModal(null, { includeSnoozed: true });
    }
  }, [canUseStaffPendencies, deferredStaffBootReady, staffPendencies]);

  // Prefetch silencioso via requestIdleCallback das 2 telas mais usadas após entrar no portal
  useEffect(() => {
    if (!userSummary || portalStatus.state !== 'public') return;
    const staffUser = isStaffRole(userSummary.role);
    const runPrefetch = () => {
      if (staffUser) {
        void import('./components/admin/AdminAppointmentsManager').catch(
          () => undefined,
        );
        void import('./components/admin/AdminCashFlowView').catch(
          () => undefined,
        );
      } else {
        void import('./pages/ClientPendenciesPage').catch(() => undefined);
        void import('./components/client/ClientAppointmentsView').catch(
          () => undefined,
        );
        void fetchClientPendenciesFast().catch(() => undefined);
      }
    };
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === 'function') {
      const idleId = win.requestIdleCallback(runPrefetch, { timeout: 900 });
      return () => {
        win.cancelIdleCallback?.(idleId);
      };
    }
    const timer = window.setTimeout(runPrefetch, 250);
    return () => {
      window.clearTimeout(timer);
    };
  }, [userSummary?.id, userSummary?.role, portalStatus.state]);

  useSmartRealtimeSync({
    userId: userSummary?.id ?? null,
    role: userSummary?.role ?? null,
    enabled: Boolean(userSummary) && portalStatus.state === 'public',
  });

  // Guarda estrita de fronteira de rota: Cliente autenticada nunca permanece em /admin/* ou /gestao-mq-privado/*
  useEffect(() => {
    if (typeof window === 'undefined' || !userSummary) return;
    if (
      shouldRedirectClientFromAdminPath(
        userSummary.role,
        window.location.pathname,
      )
    ) {
      window.history.replaceState(null, '', '/');
      setPortalStatus({ state: 'public' });
      setActiveSlotId(getDefaultSlotForRole('client'));
    }
  }, [userSummary]);

  useEffect(() => {
    if (!isStaffSessionActive) return;
    const handleExpired = () => {
      if (initialPreviewUser) return;
      previousSessionIdentityRef.current = { userId: null, role: null };
      clearAllPrivateSessionData({ supabaseClient: getSupabaseClient() });
      clearAuthSessionHint();
      clearPrivateBrowserSessionState();
      clearCachedBearerToken();
      isAuthenticatedRef.current = false;
      setUserSummary(null);
      setAuthBootStatus('unauthenticated');
      setGuestAuthView('login');
    };
    window.addEventListener(ADMIN_SESSION_EXPIRED_EVENT, handleExpired);
    return () => {
      window.removeEventListener(ADMIN_SESSION_EXPIRED_EVENT, handleExpired);
    };
  }, [isStaffSessionActive, initialPreviewUser]);

  useEffect(() => {
    if (!isStaffSessionActive || !deferredStaffBootReady) return;
    void syncAdminRetentionAutomationsOnce(null);
  }, [isStaffSessionActive, deferredStaffBootReady]);

  // Canal Realtime unificado de notificações (badge instantâneo + toast flutuante)
  useEffect(() => {
    if (!userSummary || portalStatus.state !== 'public') return;
    return subscribeNotificationsRealtime({
      userId: userSummary.id,
      isStaff: isStaffRole(userSummary.role),
      onIncomingToast: ({ title, body }) => {
        toast.info(body ? `${title} — ${body}` : title, {
          durationMs: 5000,
        });
      },
    });
  }, [userSummary, portalStatus.state]);

  // Guarda em tempo real: se a cliente logada for bloqueada ou banida durante a sessão ativa,
  // encerra a sessão com segurança e exibe o ModerationNoticeModal respeitoso.
  useEffect(() => {
    if (
      !userSummary ||
      userSummary.role !== 'client' ||
      portalStatus.state !== 'public' ||
      initialPreviewUser
    ) {
      return undefined;
    }
    const client = getSupabaseClient();
    if (!client) return undefined;

    const channel = client
      .channel(`mq-client-moderation-${userSummary.id}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'profiles',
          filter: `id=eq.${userSummary.id}`,
        },
        (payload) => {
          const nextRow = payload.new as Record<string, unknown> | undefined;
          const parsed = parseModerationStatusPayload(nextRow);
          if (!parsed) return;
          void (async () => {
            const enriched =
              (userSummary.email
                ? await checkClientLoginModerationStatus(userSummary.email)
                : null) ?? parsed;
            lastHydratedSessionKeyRef.current = null;
            inFlightSessionKeyRef.current = null;
            previousSessionIdentityRef.current = { userId: null, role: null };
            clearAllPrivateSessionData({ supabaseClient: client });
            clearPrivateBrowserSessionState();
            clearCachedBearerToken();
            await client.auth.signOut().catch(() => undefined);
            setUserSummary(null);
            setAuthBootStatus('unauthenticated');
            setSessionModerationNotice(enriched);
            setGuestAuthView('login');
          })();
        },
      )
      .subscribe();

    return () => {
      void client.removeChannel(channel);
    };
  }, [userSummary, portalStatus.state, initialPreviewUser]);

  useEffect(() => {
    if (
      isAdminInviteRoute ||
      isPreRegistrationRoute ||
      authCallback ||
      !isNonRootPathname() ||
      shouldRedirectClientFromAdminPath(
        userSummary?.role,
        typeof window !== 'undefined' ? window.location.pathname : '/',
      )
    ) {
      setPortalStatus({ state: 'public' });
      return;
    }

    let active = true;
    const controller =
      typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId = window.setTimeout(() => {
      controller?.abort();
      if (active) {
        setPortalStatus({ state: 'public' });
      }
    }, 4000);

    const checkPortalRoute = async () => {
      try {
        const pathname = window.location.pathname;
        const response = await fetch(
          `/api/admin/portal-check?path=${encodeURIComponent(pathname)}`,
          {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: controller?.signal,
          },
        );
        if (!active) return;

        if (response.ok) {
          const data = (await response.json()) as PortalCheckResponse;
          if (data.isAdminPortal && data.subroute) {
            setPortalStatus({ state: 'admin', subroute: data.subroute });
            return;
          }
        }
        setPortalStatus({ state: 'public' });
      } catch {
        if (active) {
          setPortalStatus({ state: 'public' });
        }
      } finally {
        window.clearTimeout(timeoutId);
      }
    };

    void checkPortalRoute();
    return () => {
      active = false;
      window.clearTimeout(timeoutId);
      controller?.abort();
    };
  }, []);

  // Carrega a configuração pública do Supabase sem travar a renderização inicial
  // (ignorado enquanto uma tela de retorno de e-mail estiver ativa para não persistir sessão temporária)
  useEffect(() => {
    if (authCallback || supabaseBootReady) return;
    let active = true;
    const bootGuardMs = initialHasSessionHint ? 5500 : 2800;
    const bootGuard = window.setTimeout(() => {
      if (active) {
        setSupabaseBootReady(true);
      }
    }, bootGuardMs);
    void bootstrapSupabaseClient()
      .catch(() => null)
      .finally(() => {
        window.clearTimeout(bootGuard);
        if (active) {
          setSupabaseBootReady(true);
        }
      });
    return () => {
      active = false;
      window.clearTimeout(bootGuard);
    };
  }, [authCallback, initialHasSessionHint, supabaseBootReady]);

  // Carrega versão vigente dos Termos LGPD quando Supabase estiver ativo
  useEffect(() => {
    const client = getSupabaseClient();
    if (!supabaseBootReady || !client || portalStatus.state !== 'public') return;
    let active = true;

    const loadCurrentTerms = async () => {
      setTermsLoading(true);
      try {
        const { data, error } = await client
          .from('terms_versions')
          .select('id, version, content, published_at')
          .eq('is_current', true)
          .order('published_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (active && !error && data) {
          setTerms({
            id: data.id,
            version: data.version,
            content: data.content,
            publishedAt: data.published_at,
          });
        }
      } catch {
        // Mantém fallback seguro dos Termos LGPD
      } finally {
        if (active) {
          setTermsLoading(false);
        }
      }
    };

    if (initialHasSessionHint) {
      const win = window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
        cancelIdleCallback?: (id: number) => void;
      };
      if (typeof win.requestIdleCallback === 'function') {
        const idleId = win.requestIdleCallback(
          () => void loadCurrentTerms(),
          { timeout: 1500 },
        );
        return () => {
          active = false;
          win.cancelIdleCallback?.(idleId);
        };
      }
      const timer = window.setTimeout(() => void loadCurrentTerms(), 300);
      return () => {
        active = false;
        window.clearTimeout(timer);
      };
    }

    void loadCurrentTerms();
    return () => {
      active = false;
    };
  }, [initialHasSessionHint, portalStatus.state, supabaseBootReady]);

  // Sincroniza sessão ativa do Supabase Auth e identifica o papel real (owner | admin | client)
  useEffect(() => {
    if (initialPreviewUser) {
      initialSessionResolvedRef.current = true;
      isAuthenticatedRef.current = true;
      setAuthBootStatus('authenticated');
      return;
    }
    if (!supabaseBootReady) return;

    const client = getSupabaseClient();
    if (!client) {
      initialSessionResolvedRef.current = true;
      isAuthenticatedRef.current = false;
      previousSessionIdentityRef.current = { userId: null, role: null };
      clearAllPrivateSessionData();
      setUserSummary(null);
      setAuthBootStatus('unauthenticated');
      return;
    }
    if (authCallback || portalStatus.state !== 'public') return;
    let active = true;

    const clearToUnauthenticated = () => {
      lastHydratedSessionKeyRef.current = null;
      inFlightSessionKeyRef.current = null;
      isAuthenticatedRef.current = false;
      previousSessionIdentityRef.current = { userId: null, role: null };
      clearAllPrivateSessionData({ supabaseClient: client });
      clearAuthSessionHint();
      clearPrivateBrowserSessionState();
      clearCachedBearerToken();
      setUserSummary(null);
      setAuthBootStatus('unauthenticated');
    };

    // Anti-travamento seguro (nunca congela em 92%): se demorar demais, valida localmente getSession() antes de liberar
    const safetyTimeoutMs = initialHasSessionHint ? 6000 : 3500;
    const safetyTimer = window.setTimeout(() => {
      if (!active || initialSessionResolvedRef.current) return;
      void client.auth
        .getSession()
        .then(({ data }) => {
          if (!active || initialSessionResolvedRef.current) return;
          if (!data.session?.user) {
            initialSessionResolvedRef.current = true;
            clearToUnauthenticated();
          } else if (!inFlightSessionKeyRef.current) {
            initialSessionResolvedRef.current = true;
            setAuthBootStatus((prev) =>
              isAuthBootPending(prev) ? 'unauthenticated' : prev,
            );
          }
        })
        .catch(() => {
          if (!active || initialSessionResolvedRef.current) return;
          initialSessionResolvedRef.current = true;
          setAuthBootStatus((prev) =>
            isAuthBootPending(prev) ? 'unauthenticated' : prev,
          );
        });
    }, safetyTimeoutMs);

    const hydrateProfile = async (
      currentSession: Session | null,
      options?: {
        readonly fromInitialCheck?: boolean;
        readonly authEvent?: string;
      },
    ) => {
      if (!active) return;
      let shouldCommitStatus = true;
      let resolvedAuthState: AuthBootStatus = isAuthenticatedRef.current
        ? 'authenticated'
        : 'unauthenticated';
      try {
        if (!currentSession?.user) {
          clearToUnauthenticated();
          resolvedAuthState = 'unauthenticated';
          return;
        }

        const sessionKey = `${currentSession.user.id}:${currentSession.access_token.slice(-16)}`;
        const concurrencyAction = resolveHydrationConcurrencyAction({
          sessionKey,
          inFlightSessionKey: inFlightSessionKeyRef.current,
          lastHydratedSessionKey: lastHydratedSessionKeyRef.current,
        });

        // CRÍTICO: se já existe hidratação em andamento para a mesma sessão (ex.: getSession + INITIAL_SESSION simultâneos),
        // retorna sem alterar `authBootStatus` no finally (elimina 100% o flash da Vitrine Pública!)
        if (concurrencyAction === 'skip_in_flight') {
          shouldCommitStatus = false;
          return;
        }
        if (concurrencyAction === 'already_hydrated') {
          resolvedAuthState = 'authenticated';
          isAuthenticatedRef.current = true;
          setAuthBootStatus('authenticated');
          return;
        }

        // Durante TOKEN_REFRESHED com usuária já autenticada, atualiza a chave e mantém o portal ativo sem piscar
        if (
          options?.authEvent === 'TOKEN_REFRESHED' &&
          isAuthenticatedRef.current
        ) {
          lastHydratedSessionKeyRef.current = sessionKey;
          resolvedAuthState = 'authenticated';
          setAuthBootStatus('authenticated');
          return;
        }

        inFlightSessionKeyRef.current = sessionKey;

        const meta = currentSession.user.user_metadata ?? {};
        const appMeta = currentSession.user.app_metadata ?? {};
        // Nunca confia em user_metadata para privilégios; fallback usa apenas app_metadata gerenciado pelo servidor
        const fallbackRole = parseUserRole(appMeta.role);

        const fallbackName =
          typeof meta.full_name === 'string' && meta.full_name.trim()
            ? meta.full_name.trim()
            : '';
        const fallbackGender = normalizeGenderCode(meta.gender);
        const fallback: AuthenticatedUserSummary = {
          id: currentSession.user.id,
          role: fallbackRole,
          fullName:
            fallbackName ||
            (fallbackRole === 'client'
              ? 'Cliente'
              : getAdminRoleLabel(fallbackRole, { gender: fallbackGender })),
          email: currentSession.user.email ?? '',
          cpf: typeof meta.cpf === 'string' ? meta.cpf : '',
          phone: typeof meta.phone === 'string' ? meta.phone : '',
          gender: fallbackGender,
          resolvedGender: resolveUserGender({
            fullName: fallbackName,
            gender: fallbackGender,
          }),
          accessCodeVerified: fallbackRole !== 'client' ? true : undefined,
        };

        type ProfileBootRow = {
          id: string;
          role?: string | null;
          full_name?: string | null;
          email?: string | null;
          cpf?: string | null;
          phone?: string | null;
          gender?: string | null;
          resolved_gender?: string | null;
          is_active?: boolean | null;
          account_status?: string | null;
          blocked_until?: string | null;
          blocked_clause_code?: string | null;
          ios_preferred_channel?: 'gmail' | 'pwa_push' | null;
          access_code_verified?: boolean | null;
          admin_access_level?: string | null;
          admin_permissions?: Record<string, unknown> | null;
        };

        let profile: ProfileBootRow | null = null;
        let bootUnreadNotificationsCount: number | null = null;
        let bootOpenPendenciesCount: number | null = null;
        let bootCanViewCopyrightContract: boolean | null = null;
        let bootCopyrightContractParty: 'owner' | 'developer' | null = null;

        // Boot ultrarrápido via RPC única `get_fast_boot_context()` (< 30ms) com pré-aquecimento de cache
        try {
          const fastBootResult = await Promise.race([
            client.rpc('get_fast_boot_context'),
            new Promise<{ data: null; error: Error }>((resolve) =>
              window.setTimeout(
                () => resolve({ data: null, error: new Error('fast_boot_timeout') }),
                2800,
              ),
            ),
          ]);
          if (
            !fastBootResult.error &&
            fastBootResult.data &&
            typeof fastBootResult.data === 'object'
          ) {
            const ctx = fastBootResult.data as Record<string, unknown>;
            if (ctx.profile && typeof ctx.profile === 'object') {
              const p = ctx.profile as ProfileBootRow;
              if (p.id === currentSession.user.id) {
                profile = p;
                if ((p as { role?: unknown }).role === 'client') {
                  lastPortalVisitRecordedAtRef.current = Date.now();
                  const deviceHint = resolvePortalVisitDeviceHint(
                    typeof navigator !== 'undefined' ? navigator.userAgent : '',
                    typeof window !== 'undefined' ? window.innerWidth : undefined,
                  );
                  void client
                    .rpc('client_record_portal_visit', {
                      p_device_hint: deviceHint,
                    })
                    .then(
                      () => undefined,
                      () => undefined,
                    );
                }
              }
            }
            if (ctx.experience_config && typeof ctx.experience_config === 'object') {
              setSmartCache(
                CLIENT_EXPERIENCE_CACHE_KEY,
                normalizeClientExperienceConfig(ctx.experience_config),
                { scope: 'public', realtimeTables: ['client_experience_config'] },
              );
            }
            if (ctx.contact_links && typeof ctx.contact_links === 'object') {
              setSmartCache(
                STUDIO_CONTACT_LINKS_CACHE_KEY,
                normalizeStudioContactLinks(ctx.contact_links),
                { scope: 'public' },
              );
            }
            if (ctx.studio_policies && typeof ctx.studio_policies === 'object') {
              setSmartCache(
                STUDIO_POLICIES_CACHE_KEY,
                normalizeStudioSchedulePolicies(ctx.studio_policies),
                { scope: 'public', realtimeTables: ['business_settings'] },
              );
            }
            if (ctx.working_days && typeof ctx.working_days === 'object') {
              primeWorkingDaysCache(parseWorkingDaysConfig(ctx.working_days));
            }
            if (ctx.server_clock && typeof ctx.server_clock === 'object') {
              seedServerClockFromBoot(ctx.server_clock);
            }
            if (typeof ctx.unread_notifications_count === 'number') {
              bootUnreadNotificationsCount = Math.max(
                0,
                ctx.unread_notifications_count,
              );
            }
            if (typeof ctx.open_pendencies_count === 'number') {
              bootOpenPendenciesCount = Math.max(0, ctx.open_pendencies_count);
            }
            if (
              typeof ctx.has_pending_copyright_signature === 'boolean' &&
              profile &&
              isStaffRole(String((profile as { role?: unknown }).role ?? ''))
            ) {
              setSmartCache(
                'boot:has_pending_copyright_signature',
                ctx.has_pending_copyright_signature,
                { realtimeTables: ['copyright_contracts'] },
              );
            }
            if (
              profile &&
              isStaffRole(String((profile as { role?: unknown }).role ?? ''))
            ) {
              if (typeof ctx.can_view_copyright_contract === 'boolean') {
                bootCanViewCopyrightContract = ctx.can_view_copyright_contract;
              }
              if (
                ctx.copyright_contract_party === 'owner' ||
                ctx.copyright_contract_party === 'developer'
              ) {
                bootCopyrightContractParty = ctx.copyright_contract_party;
              }
            }
          }
        } catch {
          // Fallback transparente para consulta direta à tabela profiles
        }

        if (!profile) {
          const { data: directProfile } = await client
            .from('profiles')
            .select(
              'id, role, full_name, email, cpf, phone, gender, is_active, account_status, blocked_until, blocked_clause_code, ios_preferred_channel, access_code_verified, admin_access_level, admin_permissions',
            )
            .eq('id', currentSession.user.id)
            .maybeSingle();
          profile = (directProfile as ProfileBootRow | null) ?? null;
        }

        if (!active) return;
        lastHydratedSessionKeyRef.current = sessionKey;
        inFlightSessionKeyRef.current = null;

        if (profile && profile.is_active === false) {
          await client.auth.signOut().catch(() => undefined);
          if (!active) return;
          clearToUnauthenticated();
          resolvedAuthState = 'unauthenticated';
          return;
        }

        // Guarda de sessão contra contas bloqueadas temporariamente, por tempo indeterminado ou banidas
        if (profile && parseUserRole(profile.role) === 'client') {
          const accountStatus = String(
            (profile as { account_status?: string | null }).account_status ??
              'active',
          );
          const blockedUntil = (
            profile as { blocked_until?: string | null }
          ).blocked_until;
          const blockedClauseCode = (
            profile as { blocked_clause_code?: string | null }
          ).blocked_clause_code;

          const isStillTempBlocked =
            accountStatus === 'blocked_temporary' &&
            Boolean(blockedUntil) &&
            new Date(blockedUntil as string).getTime() > Date.now();

          if (
            accountStatus === 'banned' ||
            accountStatus === 'blocked_indefinite' ||
            isStillTempBlocked
          ) {
            const identifierForCheck =
              (typeof profile.email === 'string' && profile.email.trim()) ||
              currentSession.user.email ||
              '';
            const enrichedNotice =
              (identifierForCheck
                ? await checkClientLoginModerationStatus(identifierForCheck)
                : null) ??
              parseModerationStatusPayload({
                account_status: accountStatus,
                blocked_until: blockedUntil ?? null,
                blocked_clause_code: blockedClauseCode ?? null,
              });

            await client.auth.signOut().catch(() => undefined);
            if (!active) return;
            clearToUnauthenticated();
            resolvedAuthState = 'unauthenticated';
            setSessionModerationNotice(enrichedNotice);
            setSessionRestriction({
              allowed: false,
              status:
                accountStatus === 'banned'
                  ? 'banned'
                  : accountStatus === 'blocked_indefinite'
                    ? 'blocked_indefinite'
                    : 'blocked_temporary',
              blockedUntil: blockedUntil ?? null,
              clauseCode: blockedClauseCode ?? null,
            });
            setGuestAuthView('login');
            return;
          }
        }

        const resolvedRole = profile ? parseUserRole(profile.role) : fallback.role;
        const dbAccessVerified = profile
          ? (profile as { access_code_verified?: boolean | null })
              .access_code_verified === true
          : resolvedRole !== 'client'
            ? true
            : undefined;

        const hydratedFullName =
          profile &&
          typeof profile.full_name === 'string' &&
          profile.full_name.trim()
            ? profile.full_name.trim()
            : fallback.fullName;
        const hydratedGender = normalizeGenderCode(profile?.gender);
        const hydratedResolvedGender = resolveUserGender({
          fullName: hydratedFullName,
          gender: hydratedGender,
          resolvedGender: normalizeGenderCode(profile?.resolved_gender),
        });

        const hydrated: AuthenticatedUserSummary = profile
          ? {
              id: profile.id,
              role: resolvedRole,
              fullName: hydratedFullName,
              email:
                typeof profile.email === 'string' && profile.email.trim()
                  ? profile.email
                  : fallback.email,
              cpf: typeof profile.cpf === 'string' ? profile.cpf : fallback.cpf,
              phone:
                typeof profile.phone === 'string'
                  ? profile.phone
                  : fallback.phone,
              gender: hydratedGender,
              resolvedGender: hydratedResolvedGender,
              accessCodeVerified:
                resolvedRole !== 'client' ? true : dbAccessVerified,
              adminAccessLevel: effectiveAdminAccessLevel(
                resolvedRole,
                profile.admin_access_level ?? null,
              ),
              adminPermissions: effectiveAdminPermissions(
                resolvedRole,
                profile.admin_access_level ?? null,
                profile.admin_permissions ?? null,
              ),
              ...(resolvedRole !== 'client' &&
              bootCanViewCopyrightContract !== null
                ? {
                    canViewCopyrightContract: bootCanViewCopyrightContract,
                    copyrightContractParty: bootCopyrightContractParty,
                  }
                : {}),
            }
          : fallback;

        const prevIdentity = previousSessionIdentityRef.current;
        if (
          (prevIdentity.userId !== null && prevIdentity.userId !== hydrated.id) ||
          (prevIdentity.role !== null && prevIdentity.role !== hydrated.role)
        ) {
          // Troca de conta ou de papel detectada na mesma aba/dispositivo:
          // limpa imediatamente todo o estado privado e canais Realtime anteriores
          clearAllPrivateSessionData({
            preserveSupabaseAuthToken: true,
            supabaseClient: client,
          });
        }
        previousSessionIdentityRef.current = {
          userId: hydrated.id,
          role: hydrated.role,
        };
        setSmartCacheSessionScope(hydrated.id, hydrated.role);

        if (bootUnreadNotificationsCount !== null) {
          setSmartCache(
            BOOT_UNREAD_NOTIFICATIONS_COUNT_KEY,
            bootUnreadNotificationsCount,
            { realtimeTables: ['notification_events'] },
          );
        }
        if (bootOpenPendenciesCount !== null) {
          setSmartCache(
            BOOT_OPEN_PENDENCIES_COUNT_KEY,
            bootOpenPendenciesCount,
            {
              realtimeTables: isStaffRole(hydrated.role)
                ? [
                    'appointments',
                    'admin_pendencies',
                    'appointment_renewal_requests',
                  ]
                : ['appointments', 'appointment_renewal_requests'],
            },
          );
        }

        setSessionRestriction(null);
        setUserSummary(hydrated);
        setGuestAuthView(null);
        isAuthenticatedRef.current = true;
        resolvedAuthState = 'authenticated';
        writeAuthSessionHint({
          hasSession: true,
          role: hydrated.role,
          fullName: hydrated.fullName,
        });
        setAuthBootStatus('authenticated');
        // Sincronização silenciosa de push e canal iOS em background (nunca trava o login)
        void silentlySyncDevicePushSubscription(2000);
        void syncPendingIosChannelPreference(
          hydrated.id,
          (profile as { ios_preferred_channel?: 'gmail' | 'pwa_push' | null } | null)
            ?.ios_preferred_channel ?? null,
        );

        // Direciona automaticamente conforme a rota atual ou o perfil real identificado no banco
        if (
          typeof window !== 'undefined' &&
          shouldRedirectClientFromAdminPath(
            hydrated.role,
            window.location.pathname,
          )
        ) {
          window.history.replaceState(null, '', '/');
          setPortalStatus({ state: 'public' });
          setActiveSlotId(getDefaultSlotForRole('client'));
        } else if (
          typeof window !== 'undefined' &&
          isNotificationsPathname(window.location.pathname)
        ) {
          setActiveSlotId('notificacoes');
          const deepId = parseNotificationIdFromPath(window.location.pathname);
          if (deepId) setActiveNotificationId(deepId);
        } else if (
          typeof window !== 'undefined' &&
          isArchivesPathname(window.location.pathname)
        ) {
          setActiveSlotId('arquivos');
        } else if (
          typeof window !== 'undefined' &&
          isMessagesPathname(window.location.pathname)
        ) {
          setActiveSlotId('mensagens');
          const convId = extractConversationIdFromUrl(window.location.href);
          if (convId) setFocusConversationId(convId);
        } else if (isStaffRole(hydrated.role)) {
          const requestedHash =
            typeof window !== 'undefined' ? window.location.hash : '';
          setActiveSlotId(resolveStaffTargetSlot(requestedHash, hydrated));
        } else if (loadBookingIntentFromSession()) {
          setActiveSlotId('agendar');
        } else {
          const requestedHash =
            typeof window !== 'undefined' ? window.location.hash : '';
          setActiveSlotId(
            requestedHash
              ? resolveSlotForRole(requestedHash, hydrated.role)
              : getDefaultSlotForRole(hydrated.role),
          );
        }
      } catch {
        inFlightSessionKeyRef.current = null;
        if (active) {
          // Nunca derruba uma sessão já autenticada por erro transitório de rede durante refresh
          if (isAuthenticatedRef.current && options?.authEvent === 'TOKEN_REFRESHED') {
            resolvedAuthState = 'authenticated';
          } else {
            clearToUnauthenticated();
            resolvedAuthState = 'unauthenticated';
          }
        }
      } finally {
        if (active && shouldCommitStatus) {
          if (options?.fromInitialCheck) {
            initialSessionResolvedRef.current = true;
          }
          window.clearTimeout(safetyTimer);
          setAuthBootStatus(resolvedAuthState);
        }
      }
    };

    void client.auth
      .getSession()
      .then(({ data }) => {
        void hydrateProfile(data.session, { fromInitialCheck: true });
      })
      .catch(() => {
        if (active) {
          initialSessionResolvedRef.current = true;
          window.clearTimeout(safetyTimer);
          clearToUnauthenticated();
        }
      });

    const { data: subscription } = client.auth.onAuthStateChange(
      (event, nextSession) => {
        clearCachedBearerToken();
        if (event === 'SIGNED_OUT') {
          initialSessionResolvedRef.current = true;
          window.clearTimeout(safetyTimer);
          clearToUnauthenticated();
          return;
        }
        // Ignora INITIAL_SESSION nulo antes de getSession() concluir para evitar flash indevido da Vitrine Pública
        if (
          event === 'INITIAL_SESSION' &&
          !nextSession &&
          !initialSessionResolvedRef.current
        ) {
          return;
        }
        void hydrateProfile(nextSession, { authEvent: event });
      },
    );

    return () => {
      active = false;
      window.clearTimeout(safetyTimer);
      subscription.subscription.unsubscribe();
    };
  }, [
    authCallback,
    initialHasSessionHint,
    initialPreviewUser,
    portalStatus.state,
    supabaseBootReady,
  ]);

  useEffect(() => {
    const handleHashChange = () => {
      if (!userSummary) {
        const authHash = resolveInitialGuestAuthView();
        if (authHash) {
          setGuestAuthView(authHash);
          return;
        }
        setGuestAuthView(null);
      }
      setActiveNotificationId(null);
      setReturnAfterNotification(null);
      if (userSummary && isStaffRole(userSummary.role)) {
        setActiveSlotId(
          resolveStaffTargetSlot(window.location.hash, userSummary),
        );
      } else {
        setActiveSlotId(
          resolveSlotForRole(
            window.location.hash,
            userSummary?.role ?? 'client',
          ),
        );
      }
    };

    window.addEventListener('hashchange', handleHashChange);
    return () => {
      window.removeEventListener('hashchange', handleHashChange);
    };
  }, [userSummary]);

  // Atualiza nome, CPF e telefone em tempo real quando Admin ou Cliente edita dados na tela Conta
  useEffect(() => {
    const handleProfileUpdated = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          fullName?: string;
          cpf?: string;
          phone?: string;
          gender?: 'M' | 'F' | null;
        }>
      ).detail;
      if (!detail) return;
      setUserSummary((prev) => {
        if (!prev) return prev;
        const nextFullName = detail.fullName?.trim() || prev.fullName;
        const nextGender =
          detail.gender !== undefined ? detail.gender : prev.gender ?? null;
        return {
          ...prev,
          fullName: nextFullName,
          cpf: typeof detail.cpf === 'string' ? detail.cpf : prev.cpf,
          phone:
            typeof detail.phone === 'string' ? detail.phone : prev.phone,
          gender: nextGender,
          resolvedGender: resolveUserGender({
            fullName: nextFullName,
            gender: nextGender,
          }),
        };
      });
    };

    window.addEventListener('mq:user-profile-updated', handleProfileUpdated);
    return () => {
      window.removeEventListener(
        'mq:user-profile-updated',
        handleProfileUpdated,
      );
    };
  }, []);

  // Escuta cliques em Push Notifications vindos do Service Worker (`MQ_OPEN_NOTIFICATION_URL`)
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
      const convId = extractConversationIdFromUrl(targetUrl);
      if (notifId) {
        setReturnAfterNotification({
          slotId: activeSlotId,
          label: 'Voltar para Notificações',
        });
        setActiveSlotId('notificacoes');
        setActiveNotificationId(notifId);
      } else if (
        targetUrl.includes('/cliente/pendencias') ||
        targetUrl === '/pendencias'
      ) {
        setActiveNotificationId(null);
        setActiveSlotId('pendencias');
      } else if (targetUrl.includes('/admin/pendencias')) {
        setActiveNotificationId(null);
        staffPendencies.openModal(null, { includeSnoozed: true });
      } else if (targetUrl.includes('/admin/equipe')) {
        setActiveNotificationId(null);
        setActiveSlotId('admin-equipe');
      } else if (targetUrl.includes('/admin/agendamentos')) {
        setActiveNotificationId(null);
        setActiveSlotId('admin-agenda');
      } else if (targetUrl.includes('/cliente/historico')) {
        setActiveNotificationId(null);
        setActiveSlotId('historico');
      } else if (
        targetUrl.includes('/cliente/agendamentos') ||
        targetUrl.includes('/meus-agendamentos')
      ) {
        setActiveNotificationId(null);
        setActiveSlotId('reservas');
      } else if (isMessagesPathname(targetUrl) || convId) {
        setActiveNotificationId(null);
        if (convId) setFocusConversationId(convId);
        setActiveSlotId('mensagens');
      } else if (
        targetUrl.includes('/admin/notificacoes') ||
        isNotificationsPathname(targetUrl)
      ) {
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
  }, [activeSlotId, staffPendencies]);

  if (isPrivacyRoute) {
    return (
      <PrivacyPolicyPage
        onBack={() => {
          setIsPrivacyRoute(false);
          setShowEntrySplash(false);
          window.history.replaceState(null, '', '/');
        }}
      />
    );
  }

  if (isAdminInviteRoute) {
    const invitePortalBase = extractAdminInvitePortalBasePath();
    return (
      <Suspense
        fallback={
          <div className="flex h-full w-full flex-col items-center justify-center gap-3 overflow-hidden bg-mq-black text-mq-white">
            <BrandLogo size="md" />
            <div className="flex items-center gap-2 text-xs font-medium text-mq-muted">
              <Loader2 size={14} className="animate-spin text-mq-gold" aria-hidden="true" />
              <span>Carregando convite...</span>
            </div>
          </div>
        }
      >
        <AdminInviteRedemption
          portalBasePath={invitePortalBase}
          onNavigateToLogin={() => {
            if (invitePortalBase) {
              window.location.assign(invitePortalBase);
              return;
            }
            setIsAdminInviteRoute(false);
            setShowEntrySplash(false);
            setGuestAuthView('login');
            window.history.replaceState(null, '', '/#entrar');
          }}
        />
      </Suspense>
    );
  }

  if (isPreRegistrationRoute) {
    return (
      <PreRegistrationCompleteScreen
        terms={terms}
        termsLoading={termsLoading}
        onExitToHome={(target = '/') => {
          setIsPreRegistrationRoute(false);
          setShowEntrySplash(false);
          if (target === '/#entrar') {
            setGuestAuthView('login');
            window.history.replaceState(null, '', '/#entrar');
          } else {
            setGuestAuthView(null);
            window.history.replaceState(null, '', '/');
          }
        }}
      />
    );
  }

  if (authCallback) {
    return (
      <AuthEmailActionScreen
        callback={authCallback}
        isMobile={deviceShell.shellMode === 'mobile'}
        onExitToHome={(targetPath) => {
          if (
            targetPath &&
            targetPath.startsWith('/') &&
            targetPath !== '/' &&
            targetPath !== '/#entrar' &&
            targetPath !== '/#esqueci-senha'
          ) {
            window.location.assign(targetPath);
            return;
          }
          setAuthCallback(null);
          setShowEntrySplash(false);
          if (targetPath === '/#entrar') {
            setGuestAuthView('login');
            window.history.replaceState(null, '', '/#entrar');
          } else if (targetPath === '/#esqueci-senha') {
            setGuestAuthView('reset');
            window.history.replaceState(null, '', '/#esqueci-senha');
          } else {
            setGuestAuthView(null);
            window.history.replaceState(null, '', '/');
          }
        }}
      />
    );
  }

  const brandedTransitionView = <BrandBootGate />;

  if (portalStatus.state === 'checking') {
    return brandedTransitionView;
  }

  if (portalStatus.state === 'admin') {
    return (
      <Suspense fallback={brandedTransitionView}>
        <AdminPortalApp initialSubroute={portalStatus.subroute} />
      </Suspense>
    );
  }

  const entryOverlay = showEntrySplash ? (
    <BrandEntrySplash
      key="brand-entry-splash"
      viewportWidth={deviceShell.width}
      appReady={!authLoading}
      onComplete={handleEntrySplashComplete}
    />
  ) : null;

  const handleSelectSlot = (slotId: AppNavId) => {
    setActiveNotificationId(null);
    setReturnAfterNotification(null);
    setActiveSlotId(slotId);
    const targetSlot = roleSlots.find((slot) => slot.id === slotId);
    if (targetSlot && typeof window !== 'undefined') {
      const searchSuffix = window.location.search || '';
      window.history.replaceState(null, '', `/${searchSuffix}${targetSlot.path}`);
    }
  };

  const handleOpenNotificationDetail = (notificationId: string) => {
    // A persistência e o estado otimista 0ms são coordenados pelo NotificationsContext
    // (chamado na origem do clique e protegido pela rede de segurança em NotificationDetailPage).
    const currentSlotMeta = roleSlots.find((slot) => slot.id === activeSlotId);
    const backLabel = currentSlotMeta
      ? `Voltar para ${currentSlotMeta.label}`
      : 'Voltar para Notificações';
    setReturnAfterNotification({
      slotId: activeSlotId,
      label: backLabel,
    });
    setActiveNotificationId(notificationId);
  };

  const handleCloseNotificationDetail = () => {
    const previous = returnAfterNotification;
    setActiveNotificationId(null);
    setReturnAfterNotification(null);
    if (previous) {
      setActiveSlotId(previous.slotId);
    } else {
      setActiveSlotId('notificacoes');
    }
  };

  const handleOpenArchiveRecord = (archiveId?: string | null) => {
    setActiveNotificationId(null);
    setReturnAfterNotification(null);
    setFocusArchiveId(archiveId ?? null);
    setActiveSlotId('arquivos');
  };

  const handleOpenConversation = (params: {
    readonly conversationId?: string | null;
    readonly clientId?: string | null;
  }) => {
    setActiveNotificationId(null);
    setReturnAfterNotification(null);
    setFocusConversationId(params.conversationId ?? null);
    setFocusChatClientId(params.clientId ?? null);
    setActiveSlotId('mensagens');
  };

  const handleOpenAuth = (tab: 'login' | 'signup' = 'login') => {
    setGuestAuthView(tab);
    if (typeof window !== 'undefined') {
      window.history.replaceState(
        null,
        '',
        tab === 'signup' ? '#cadastro' : '#entrar',
      );
    }
  };

  const handleBackToShowcase = () => {
    setGuestAuthView(null);
    setSessionRestriction(null);
    if (typeof window !== 'undefined') {
      window.history.replaceState(null, '', '/');
    }
  };

  const handleBookService = (service: CatalogServiceItem) => {
    const intent = buildBookingIntentFromService(service);
    setPendingBookingIntent(intent);
    saveBookingIntentToSession(intent);

    if (!userSummary) {
      // Usuária deslogada é conduzida suavemente ao login preservando a intenção do serviço
      handleOpenAuth('login');
      return;
    }

    if (isStaffRole(userSummary.role)) {
      handleSelectSlot('admin-agenda');
      return;
    }

    handleSelectSlot('agendar');
  };

  const handleClearBookingIntent = () => {
    setPendingBookingIntent(null);
    saveBookingIntentToSession(null);
  };

  const handleSignOut = () => {
    void (async () => {
      const client = getSupabaseClient();
      lastHydratedSessionKeyRef.current = null;
      inFlightSessionKeyRef.current = null;
      isAuthenticatedRef.current = false;
      previousSessionIdentityRef.current = { userId: null, role: null };
      clearAllPrivateSessionData({ supabaseClient: client });
      clearAuthSessionHint();
      clearPrivateBrowserSessionState();
      clearCachedBearerToken();
      await unlinkCurrentDevicePushSubscription();
      if (client) {
        await client.auth.signOut().catch(() => undefined);
      }
      setUserSummary(null);
      setAuthBootStatus('unauthenticated');
      setGuestAuthView(null);
      setActiveSlotId('servicos');
      if (typeof window !== 'undefined') {
        window.history.replaceState(null, '', '/');
      }
    })();
  };

  const bootScreen = resolveAppBootScreen({
    authBootStatus,
    role: userSummary?.role,
    hasUser: Boolean(userSummary),
  });

  let content: ReactNode;

  if (bootScreen === 'boot_gate') {
    content = <BrandBootGate />;
  } else if (bootScreen === 'public_showcase' || !userSummary) {
    // MODO CONVIDADO (DESLOGADO)
    if (guestAuthView) {
      content = (
        <AuthClientView
          initialMode={guestAuthView}
          isMobile={deviceShell.shellMode === 'mobile'}
          terms={terms}
          termsLoading={termsLoading}
          initialRestriction={sessionRestriction}
          initialModerationNotice={sessionModerationNotice}
          onDismissModerationNotice={() => setSessionModerationNotice(null)}
          pendingBooking={pendingBookingIntent}
          backLabel="Voltar à vitrine"
          onBack={handleBackToShowcase}
          onAuthenticated={() => {
            setSessionRestriction(null);
            setSessionModerationNotice(null);
          }}
        />
      );
    } else {
      // Vitrine Pública de Serviços (100dvh, sem menus do sistema logado, acesso imediato)
      content = (
        <div
          data-testid="guest-vitrine-shell"
          className="flex h-full w-full flex-col overflow-hidden bg-mq-black text-mq-white"
        >
          <div aria-hidden="true" className="safe-top-strip" />
          <header className="flex min-h-[56px] shrink-0 items-center justify-between gap-4 border-b border-mq-border bg-mq-charcoal py-1.5 pl-[calc(1rem+var(--safe-left))] pr-[calc(1rem+var(--safe-right))] sm:px-6 lg:min-h-[60px] lg:px-8 xl:px-10">
            <div className="flex min-w-0 items-center gap-2.5">
              <BrandLogo size="sm" />
              <span className="truncate font-display text-lg font-semibold tracking-wide text-mq-white">
                Mariane Quintiliano
              </span>
            </div>

            <button
              type="button"
              onClick={() => handleOpenAuth('login')}
              className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg border border-mq-gold/65 bg-mq-black px-4 text-xs font-semibold text-mq-gold transition-colors duration-150 hover:bg-mq-gold hover:text-mq-black whitespace-nowrap shrink-0"
            >
              <LogIn size={15} aria-hidden="true" />
              <span>Entrar</span>
            </button>
          </header>

          <PwaInstallBar variant="banner" />

          <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <PublicServicesShowcase onBookService={handleBookService} />
          </main>

          <footer className="flex shrink-0 items-center justify-center gap-4 border-t border-mq-border bg-mq-charcoal/95 px-4 pt-2 pb-[calc(var(--safe-bottom)+8px)] text-[11px] text-mq-muted">
            <button
              type="button"
              onClick={() => setGuestLegalModal({ open: true, tab: 'lgpd' })}
              className="inline-flex items-center gap-1 font-medium text-mq-muted transition-colors hover:text-mq-gold"
            >
              <ShieldCheck size={12} aria-hidden="true" />
              <span>Termos LGPD</span>
            </button>
            <span aria-hidden="true" className="text-mq-border">
              ·
            </span>
            <button
              type="button"
              onClick={() => setGuestLegalModal({ open: true, tab: 'privacy' })}
              className="inline-flex items-center gap-1 font-medium text-mq-muted transition-colors hover:text-mq-gold"
            >
              <FileText size={12} aria-hidden="true" />
              <span>Política de Privacidade</span>
            </button>
          </footer>

          <LegalDocumentsModal
            isOpen={guestLegalModal.open}
            initialTab={guestLegalModal.tab}
            legacyTerms={terms}
            legacyLoading={termsLoading}
            onClose={() =>
              setGuestLegalModal((prev) => ({ ...prev, open: false }))
            }
          />
        </div>
      );
    }
  } else {
    // MODO AUTENTICADO (Cliente ou Administrador/Proprietária em Shell Mobile/Desktop 100dvh)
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
        user={userSummary}
        terms={terms}
        termsLoading={termsLoading}
        selectedBookingIntent={pendingBookingIntent}
        bookingDeepLink={bookingDeepLink}
        focusConfirmAppointmentId={focusConfirmAppointmentId}
        onConsumeBookingDeepLink={() => setBookingDeepLink(null)}
        onConsumeFocusConfirmAppointmentId={() =>
          setFocusConfirmAppointmentId(null)
        }
        onBookService={handleBookService}
        onNavigateSlot={handleSelectSlot}
        onOpenNotificationDetail={handleOpenNotificationDetail}
        onCloseNotificationDetail={handleCloseNotificationDetail}
        onOpenArchiveRecord={handleOpenArchiveRecord}
        onOpenConversation={handleOpenConversation}
        onConsumeFocusArchiveId={() => setFocusArchiveId(null)}
        onClearBookingIntent={handleClearBookingIntent}
        openPendenciesCount={
          canUseStaffPendencies ? staffPendencies.totalOpenCount : 0
        }
        pendenciesSummary={
          canUseStaffPendencies ? staffPendencies.summary : null
        }
        onOpenPendencies={
          canUseStaffPendencies
            ? () => staffPendencies.openModal(null, { includeSnoozed: true })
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
        onOpenAuth={handleOpenAuth}
        onSignOut={handleSignOut}
      />
    );

    const authenticatedShell =
      deviceShell.shellMode === 'mobile' ? (
        <MobileShell
          slots={roleSlots}
          activeSlotId={activeSlotId}
          onSelectSlot={handleSelectSlot}
          onOpenNotificationDetail={handleOpenNotificationDetail}
          onOpenAuth={handleOpenAuth}
          onSignOut={handleSignOut}
          user={userSummary}
        >
          {workspace}
        </MobileShell>
      ) : (
        <DesktopShell
          slots={roleSlots}
          activeSlotId={activeSlotId}
          onSelectSlot={handleSelectSlot}
          onOpenNotificationDetail={handleOpenNotificationDetail}
          onOpenAuth={handleOpenAuth}
          onSignOut={handleSignOut}
          user={userSummary}
        >
          {workspace}
        </DesktopShell>
      );

    content = (
      <NotificationsProvider user={userSummary}>
        <ClientFirstLoginGuard
          userId={userSummary.id}
          userRole={userSummary.role}
          userName={userSummary.fullName}
          userEmail={userSummary.email}
          initialAccessCodeVerified={userSummary.accessCodeVerified}
          onAccessCodeVerified={() =>
            setUserSummary((prev) =>
              prev ? { ...prev, accessCodeVerified: true } : prev,
            )
          }
          onPhoneUpdated={(newPhone) =>
            setUserSummary((prev) =>
              prev ? { ...prev, phone: newPhone } : prev,
            )
          }
          onAccountModerated={(notice) => {
            setSessionModerationNotice(notice);
            setGuestAuthView('login');
            handleSignOut();
          }}
          onSignOut={handleSignOut}
        >
          {authenticatedShell}
        </ClientFirstLoginGuard>
      </NotificationsProvider>
    );
  }

  return (
    <>
      {content}
      {!guestAuthView && sessionModerationNotice && (
        <ModerationNoticeModal
          notice={sessionModerationNotice}
          onClose={() => setSessionModerationNotice(null)}
        />
      )}
      {canUseStaffPendencies && (
        <>
          <AdminPendenciesModal
            open={staffPendencies.modalOpen}
            summary={staffPendencies.summary}
            focusedPendencyId={staffPendencies.focusedPendencyId}
            showSnoozed={staffPendencies.showSnoozedInModal}
            sessionToken={null}
            onClose={staffPendencies.closeModal}
            onOpenCopyrightContractSign={
              canAccessCopyrightContract
                ? handleOpenCopyrightContractSign
                : undefined
            }
            onSnoozed={(message) => staffPendencies.setSnoozeToast(message)}
            onResolved={() => {
              void staffPendencies.refresh({ silent: true });
            }}
          />
          {staffPendencies.snoozeToast && (
            <div
              role="status"
              data-testid="pendencies-snooze-toast"
              className="fixed right-4 bottom-4 z-[60] flex max-w-sm items-center gap-2 rounded-xl border border-mq-gold/60 bg-mq-charcoal px-4 py-3 text-xs font-medium text-mq-white shadow-2xl"
            >
              <Clock size={15} className="shrink-0 text-mq-gold" aria-hidden="true" />
              <span>{staffPendencies.snoozeToast}</span>
            </div>
          )}
        </>
      )}
      {isAuthenticatedClientPortal && (
        <>
          <ClientPendencyModal
            open={clientPendenciesModal.modalOpen}
            items={clientPendenciesModal.modalItems}
            onClose={clientPendenciesModal.closeModal}
            onNavigateSlot={handleSelectSlot}
            onUpdated={() => {
              void clientPendenciesModal.refresh({ silent: true });
            }}
          />
          <CommemorativePresentationModal
            isClient={isAuthenticatedClientPortal}
            isBooting={portalStatus.state !== 'public'}
            blockedByPendencyModal={clientPendenciesModal.modalOpen}
          />
        </>
      )}
      {entryOverlay}
    </>
  );
}
