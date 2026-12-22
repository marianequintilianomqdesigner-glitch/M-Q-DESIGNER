import type { UserRole } from '../types/database';
import type { AppNavId, NavSlot } from '../types/layout';
import {
  SLOT_PERMISSION_MAP,
  effectiveAdminAccessLevel,
  effectiveAdminPermissions,
} from '../types/adminPermissions';

/**
 * Destinos estruturais base (mantidos compatíveis com hashes da Etapa 0).
 */
export const NAV_SLOTS: readonly NavSlot[] = [
  {
    id: 'inicio',
    label: 'Início',
    path: '#inicio',
    icon: 'home',
    showInMobileBottomBar: false,
    stageLabel: 'Início',
    summary: 'Boas-vindas e atalhos rápidos do estúdio.',
  },
  {
    id: 'servicos',
    label: 'Serviços',
    path: '#servicos',
    icon: 'sparkles',
    showInMobileBottomBar: true,
    stageLabel: 'Vitrine e Catálogo',
    summary: 'Catálogo de serviços com fotos, vídeos, duração e preços.',
  },
  {
    id: 'agendar',
    label: 'Agendar',
    path: '#agendar',
    icon: 'calendar-plus',
    showInMobileBottomBar: true,
    stageLabel: 'Agendamento',
    summary: 'Escolha serviço, data e horário livre.',
  },
  {
    id: 'perfil',
    label: 'Configurações',
    mobileLabel: 'Config.',
    path: '#configuracoes',
    icon: 'settings',
    showInMobileBottomBar: true,
    stageLabel: 'Configurações',
    summary: 'Conta, alertas push, privacidade LGPD, arquivos e aplicativo.',
  },
] as const;

/**
 * Navegação limpa e sem rolagem para Clientes (7 itens no Sidebar, 4 na barra inferior).
 */
export const CLIENT_NAV_SLOTS: readonly NavSlot[] = [
  {
    id: 'inicio',
    label: 'Início',
    path: '#inicio',
    icon: 'home',
    showInMobileBottomBar: true,
    stageLabel: 'Meu Painel',
    summary: 'Próximo atendimento com contagem regressiva, atalhos e recibos.',
  },
  {
    id: 'agendar',
    label: 'Agendar',
    path: '#agendar',
    icon: 'calendar-plus',
    showInMobileBottomBar: true,
    stageLabel: 'Novo Agendamento',
    summary: 'Reserve data e horário disponível para seu atendimento.',
  },
  {
    id: 'reservas',
    label: 'Meus Agendamentos',
    mobileLabel: 'Reservas',
    path: '#reservas',
    icon: 'calendar-check',
    showInMobileBottomBar: true,
    stageLabel: 'Meus Agendamentos',
    summary: 'Consulte seus agendamentos, horários, status e preços.',
  },
  {
    id: 'pendencias',
    label: 'Pendências',
    mobileLabel: 'Pendências',
    path: '#pendencias',
    icon: 'alert-circle',
    showInMobileBottomBar: false,
    stageLabel: 'Pendências',
    summary: 'Acompanhe atendimentos suspensos e resolva dentro do prazo.',
  },
  {
    id: 'historico',
    label: 'Histórico',
    path: '#historico',
    icon: 'history',
    showInMobileBottomBar: false,
    stageLabel: 'Histórico e Avaliações',
    summary: 'Atendimentos anteriores e avaliações enviadas.',
  },
  {
    id: 'pagamentos',
    label: 'Meus Pagamentos',
    mobileLabel: 'Pagamentos',
    path: '#pagamentos',
    icon: 'wallet',
    showInMobileBottomBar: true,
    stageLabel: 'Meus Pagamentos e Recibos',
    summary: 'Recibos oficiais, comprovantes pagos e valores combinados.',
  },
  {
    id: 'mensagens',
    label: 'Mensagens',
    path: '#mensagens',
    icon: 'message-square',
    showInMobileBottomBar: false,
    stageLabel: 'Mensagens',
    summary: 'Converse direto com o estúdio e acesse comunicados oficiais.',
  },
  {
    id: 'notificacoes',
    label: 'Notificações',
    path: '#notificacoes',
    icon: 'bell',
    showInMobileBottomBar: false,
    stageLabel: 'Notificações',
    summary: 'Histórico completo de avisos, confirmações e recibos.',
  },
  {
    id: 'perfil',
    label: 'Configurações',
    mobileLabel: 'Config.',
    path: '#configuracoes',
    icon: 'settings',
    showInMobileBottomBar: false,
    stageLabel: 'Configurações',
    summary: 'Minha conta, alertas push, privacidade LGPD, arquivos e aplicativo PWA.',
  },
] as const;

/**
 * Navegação executiva sem rolagem para Administradoras (12 itens) e Proprietária (13 itens).
 * Ordem fixa: Dashboard, Agendamentos, Clientes, Vitrine e Serviços, Fidelidade, Caixa, Estoque,
 * Relatórios, Horários, [Equipe apenas owner], Mensagens, Notificações e Configurações por último.
 */
const ADMIN_NAV_BASE_BEFORE_TEAM: readonly NavSlot[] = [
  {
    id: 'admin-dashboard',
    label: 'Dashboard',
    mobileLabel: 'Painel',
    path: '#admin-dashboard',
    icon: 'layout-dashboard',
    showInMobileBottomBar: true,
    stageLabel: 'Dashboard Executivo',
    summary: 'Resumo do dia, fila de atendimentos, entradas e avisos.',
  },
  {
    id: 'admin-agenda',
    label: 'Agendamentos',
    mobileLabel: 'Agenda',
    path: '#admin-agenda',
    icon: 'calendar-clock',
    showInMobileBottomBar: true,
    stageLabel: 'Gestão de Agendamentos',
    summary: 'Gerencie reservas, bloqueios, horários, status e pré-cadastros.',
  },
  {
    id: 'admin-crm',
    label: 'Clientes',
    mobileLabel: 'Clientes',
    path: '#admin-crm',
    icon: 'contact',
    showInMobileBottomBar: true,
    stageLabel: 'Clientes',
    summary: 'Ficha individual, histórico, anotações privadas e pré-cadastros.',
  },
  {
    id: 'admin-servicos',
    label: 'Vitrine e Serviços',
    mobileLabel: 'Serviços',
    path: '#admin-servicos',
    icon: 'scissors',
    showInMobileBottomBar: false,
    stageLabel: 'Vitrine e Serviços',
    summary: 'Edite serviços, preços, durações, fotos e vídeos da vitrine.',
  },
  {
    id: 'admin-fidelizacao',
    label: 'Fidelidade',
    mobileLabel: 'Fidelidade',
    path: '#admin-fidelizacao',
    icon: 'award',
    showInMobileBottomBar: false,
    stageLabel: 'Fidelidade',
    summary: 'Cartão fidelidade, carimbos, meta de prêmios, liberação e resgates.',
  },
  {
    id: 'admin-caixa',
    label: 'Caixa',
    path: '#admin-caixa',
    icon: 'wallet',
    showInMobileBottomBar: true,
    stageLabel: 'Caixa e Financeiro',
    summary: 'Escrituração de pagamentos, recibos, conciliação e extrato geral.',
  },
  {
    id: 'admin-estoque',
    label: 'Estoque',
    path: '#admin-estoque',
    icon: 'package',
    showInMobileBottomBar: false,
    stageLabel: 'Controle de Estoque',
    summary: 'Insumos do estúdio, alertas críticos e ajuste rápido de unidades.',
  },
  {
    id: 'admin-relatorios',
    label: 'Relatórios',
    path: '#admin-relatorios',
    icon: 'bar-chart',
    showInMobileBottomBar: false,
    stageLabel: 'Relatórios e Indicadores',
    summary: 'Faturamento, serviços mais agendados, retenção e exportação em PDF.',
  },
  {
    id: 'admin-horarios',
    label: 'Horários',
    path: '#admin-horarios',
    icon: 'sliders',
    showInMobileBottomBar: false,
    stageLabel: 'Horários e Regras',
    summary: 'Turnos, bloqueios, prazos e regras de funcionamento do estúdio.',
  },
] as const;

const OWNER_TEAM_SLOT: NavSlot = {
  id: 'admin-equipe',
  label: 'Equipe',
  path: '#admin-equipe',
  icon: 'users',
  showInMobileBottomBar: false,
  stageLabel: 'Equipe e Convites',
  summary: 'Convites administrativos, controle de acesso e permissões da equipe.',
};

const ADMIN_NAV_TAIL: readonly NavSlot[] = [
  {
    id: 'mensagens',
    label: 'Mensagens',
    path: '#mensagens',
    icon: 'message-square',
    showInMobileBottomBar: false,
    stageLabel: 'Central de Mensagens',
    summary: 'Chat direto com clientes cadastradas e convites para pré-cadastros.',
  },
  {
    id: 'notificacoes',
    label: 'Notificações',
    path: '#notificacoes',
    icon: 'bell',
    showInMobileBottomBar: false,
    stageLabel: 'Notificações',
    summary: 'Central completa de eventos da agenda, pagamentos e alertas.',
  },
  {
    id: 'perfil',
    label: 'Configurações',
    mobileLabel: 'Config.',
    path: '#configuracoes',
    icon: 'settings',
    showInMobileBottomBar: false,
    stageLabel: 'Configurações',
    summary: 'Conta, Robô Gmail e Push PWA, Arquivos, Alertas e Backup.',
  },
] as const;

export const ADMIN_NAV_SLOTS: readonly NavSlot[] = [
  ...ADMIN_NAV_BASE_BEFORE_TEAM,
  ...ADMIN_NAV_TAIL,
] as const;

export const OWNER_NAV_SLOTS: readonly NavSlot[] = [
  ...ADMIN_NAV_BASE_BEFORE_TEAM,
  OWNER_TEAM_SLOT,
  ...ADMIN_NAV_TAIL,
] as const;

export const SECONDARY_STAGE_LABELS: Partial<Record<AppNavId, string>> = {
  servicos: 'Vitrine de Serviços',
  pendencias: 'Pendências',
  historico: 'Histórico e Avaliações',
  arquivos: 'Configurações · Arquivos',
  'admin-equipe': 'Equipe e Convites',
  'admin-relatorios': 'Relatórios e Indicadores',
  'admin-horarios': 'Horários e Regras',
  'admin-fidelizacao': 'Fidelidade',
  'admin-avaliacoes': 'Avaliações Pós-Atendimento',
  'admin-metas': 'Metas Mensais',
};

export const DEFAULT_SLOT_ID: AppNavId = 'inicio';

export interface RoleSlotsRbacOptions {
  readonly accessLevel?: string | null;
  readonly permissions?: Partial<Record<string, unknown>> | null;
}

function isSlotVisibleForPermissions(
  slotId: AppNavId,
  permissions: Record<string, boolean>,
): boolean {
  const moduleKey = SLOT_PERMISSION_MAP[slotId];
  if (!moduleKey) return true;
  return permissions[moduleKey] === true;
}

/**
 * Slots por papel com RBAC opcional: owner sempre total; admin sem RBAC
 * informado (legado) ou em acesso total ve todos os slots de admin;
 * admin personalizado ve apenas os modulos liberados (telas sem modulo
 * mapeado continuam visiveis) e ganha a tela de Equipe quando possui
 * settings_team.
 */
export function getSlotsForRole(
  role: UserRole,
  rbac?: RoleSlotsRbacOptions,
): readonly NavSlot[] {
  if (role === 'owner') return OWNER_NAV_SLOTS;
  if (role === 'admin') {
    if (!rbac) return ADMIN_NAV_SLOTS;
    const level = effectiveAdminAccessLevel(role, rbac.accessLevel ?? null);
    if (level !== 'custom') return ADMIN_NAV_SLOTS;
    const permissions = effectiveAdminPermissions(
      role,
      rbac.accessLevel ?? null,
      rbac.permissions ?? null,
    );
    const visible: NavSlot[] = [
      ...ADMIN_NAV_BASE_BEFORE_TEAM.filter((slot) =>
        isSlotVisibleForPermissions(slot.id, permissions),
      ),
    ];
    if (permissions.settings_team === true) {
      visible.push(OWNER_TEAM_SLOT);
    }
    visible.push(
      ...ADMIN_NAV_TAIL.filter((slot) =>
        isSlotVisibleForPermissions(slot.id, permissions),
      ),
    );
    return visible;
  }
  return CLIENT_NAV_SLOTS;
}

export function getDefaultSlotForRole(
  role: UserRole,
  rbac?: RoleSlotsRbacOptions,
): AppNavId {
  if (role === 'owner' || role === 'admin') {
    if (role === 'admin' && rbac) {
      const allowedSlots = getSlotsForRole(role, rbac);
      if (allowedSlots.some((slot) => slot.id === 'admin-dashboard')) {
        return 'admin-dashboard';
      }
      return allowedSlots[0]?.id ?? 'perfil';
    }
    return 'admin-dashboard';
  }
  return 'inicio';
}

export function resolveSlotByHash(hash: string): AppNavId {
  const normalized = hash.trim().toLowerCase();
  if (normalized === '#conta' || normalized === '#perfil' || normalized === '#configuracoes') {
    return 'perfil';
  }
  const match = NAV_SLOTS.find((slot) => slot.path === normalized);
  return match ? match.id : DEFAULT_SLOT_ID;
}

export function resolveSlotForRole(
  hash: string,
  role: UserRole,
  rbac?: RoleSlotsRbacOptions,
): AppNavId {
  const normalized = hash.trim().toLowerCase();
  const slots = getSlotsForRole(role, rbac);
  const enforceRbac = (candidate: AppNavId): AppNavId => {
    if (role !== 'admin' || !rbac) return candidate;
    const level = effectiveAdminAccessLevel(role, rbac.accessLevel ?? null);
    if (level !== 'custom') return candidate;
    const permissions = effectiveAdminPermissions(
      role,
      rbac.accessLevel ?? null,
      rbac.permissions ?? null,
    );
    if (isSlotVisibleForPermissions(candidate, permissions)) {
      return candidate;
    }
    return getDefaultSlotForRole(role, rbac);
  };

  const direct = slots.find((slot) => slot.path === normalized);
  if (direct) return direct.id;
  if (
    normalized === '#conta' ||
    normalized === '#perfil' ||
    normalized === '#configuracoes'
  ) {
    return 'perfil';
  }
  if (normalized === '#historico' && role === 'client') {
    return 'historico';
  }
  if (normalized === '#pendencias' && role === 'client') {
    return 'pendencias';
  }
  if (normalized === '#pagamentos') {
    return role === 'client' ? 'pagamentos' : enforceRbac('admin-caixa');
  }
  if (normalized === '#servicos') {
    return role === 'client' ? 'servicos' : enforceRbac('admin-servicos');
  }
  if (normalized === '#admin-notificacoes') return enforceRbac('notificacoes');
  if (normalized === '#admin-arquivos' || normalized === '#arquivos') return 'arquivos';
  if (normalized === '#admin-equipe' && (role === 'owner' || role === 'admin')) return enforceRbac('admin-equipe');
  if (normalized === '#admin-relatorios' && (role === 'owner' || role === 'admin')) return 'admin-relatorios';
  if (normalized === '#admin-horarios' && (role === 'owner' || role === 'admin')) return 'admin-horarios';
  if (normalized === '#admin-fidelizacao' && (role === 'owner' || role === 'admin')) return enforceRbac('admin-fidelizacao');
  if (normalized === '#admin-avaliacoes' && (role === 'owner' || role === 'admin')) return enforceRbac('admin-avaliacoes');
  if (normalized === '#admin-metas' && (role === 'owner' || role === 'admin')) return 'admin-metas';
  if (normalized === '#admin-mensagens' || normalized === '#mensagens') return 'mensagens';
  if (normalized === '#admin-moderacao') return enforceRbac('admin-crm');
  return getDefaultSlotForRole(role, rbac);
}
