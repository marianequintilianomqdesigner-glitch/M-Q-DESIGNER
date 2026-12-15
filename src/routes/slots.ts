import type { UserRole } from '../types/database';
import type { AppNavId, NavSlot } from '../types/layout';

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
 * Navegação executiva limpa e sem rolagem para Administradoras e Proprietária (9 itens exatos).
 * Equipe, Arquivos, Relatórios, Horários e Regras, Robô Gmail e Push PWA e Alertas ficam
 * unificados na Central de Configurações.
 */
export const ADMIN_NAV_SLOTS: readonly NavSlot[] = [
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
    label: 'Agenda',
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
    stageLabel: 'Clientes e CRM',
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
    summary: 'Conta, Robô Gmail e Push PWA, Equipe, Arquivos, Relatórios, Horários e Alertas.',
  },
] as const;

export const OWNER_NAV_SLOTS: readonly NavSlot[] = ADMIN_NAV_SLOTS;

export const SECONDARY_STAGE_LABELS: Partial<Record<AppNavId, string>> = {
  servicos: 'Vitrine de Serviços',
  arquivos: 'Arquivos',
  'admin-equipe': 'Configurações · Equipe',
  'admin-relatorios': 'Configurações · Relatórios',
  'admin-horarios': 'Configurações · Horários e Regras',
  'admin-fidelizacao': 'Fidelização e Promoções',
  'admin-avaliacoes': 'Avaliações Pós-Atendimento',
  'admin-metas': 'Metas Mensais',
};

export const DEFAULT_SLOT_ID: AppNavId = 'inicio';

export function getSlotsForRole(role: UserRole): readonly NavSlot[] {
  if (role === 'owner') return OWNER_NAV_SLOTS;
  if (role === 'admin') return ADMIN_NAV_SLOTS;
  return CLIENT_NAV_SLOTS;
}

export function getDefaultSlotForRole(role: UserRole): AppNavId {
  if (role === 'owner' || role === 'admin') {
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

export function resolveSlotForRole(hash: string, role: UserRole): AppNavId {
  const normalized = hash.trim().toLowerCase();
  const slots = getSlotsForRole(role);
  const direct = slots.find((slot) => slot.path === normalized);
  if (direct) return direct.id;
  if (
    normalized === '#conta' ||
    normalized === '#perfil' ||
    normalized === '#configuracoes'
  ) {
    return 'perfil';
  }
  if (normalized === '#pagamentos') {
    return role === 'client' ? 'pagamentos' : 'admin-caixa';
  }
  if (normalized === '#servicos') {
    return role === 'client' ? 'servicos' : 'admin-servicos';
  }
  if (normalized === '#admin-notificacoes') return 'notificacoes';
  if (normalized === '#admin-arquivos' || normalized === '#arquivos') return 'arquivos';
  if (normalized === '#admin-equipe' && (role === 'owner' || role === 'admin')) return 'admin-equipe';
  if (normalized === '#admin-relatorios' && (role === 'owner' || role === 'admin')) return 'admin-relatorios';
  if (normalized === '#admin-horarios' && (role === 'owner' || role === 'admin')) return 'admin-horarios';
  if (normalized === '#admin-fidelizacao' && (role === 'owner' || role === 'admin')) return 'admin-fidelizacao';
  if (normalized === '#admin-avaliacoes' && (role === 'owner' || role === 'admin')) return 'admin-avaliacoes';
  if (normalized === '#admin-metas' && (role === 'owner' || role === 'admin')) return 'admin-metas';
  if (normalized === '#admin-mensagens' || normalized === '#mensagens') return 'mensagens';
  if (normalized === '#admin-moderacao') return 'admin-crm';
  return getDefaultSlotForRole(role);
}
