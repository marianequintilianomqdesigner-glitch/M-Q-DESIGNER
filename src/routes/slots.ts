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
    label: 'Conta',
    path: '#perfil',
    icon: 'user',
    showInMobileBottomBar: true,
    stageLabel: 'Conta',
    summary: 'Dados cadastrais, perfil de acesso e privacidade LGPD.',
  },
] as const;

/**
 * Navegação dedicada para Clientes (4 abas principais no Mobile + Sidebar Desktop completa).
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
    id: 'servicos',
    label: 'Serviços',
    path: '#servicos',
    icon: 'sparkles',
    showInMobileBottomBar: true,
    stageLabel: 'Vitrine de Serviços',
    summary: 'Explore serviços, valores, fotos e vídeos do estúdio.',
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
    label: 'Reservas',
    path: '#reservas',
    icon: 'calendar-check',
    showInMobileBottomBar: true,
    stageLabel: 'Minhas Reservas',
    summary: 'Consulte seus agendamentos, horários, status e preços.',
  },
  {
    id: 'mensagens',
    label: 'Mensagens',
    path: '#mensagens',
    icon: 'message-square',
    showInMobileBottomBar: false,
    stageLabel: 'Mensagens',
    summary: 'Converse direto com o estúdio e acesse agradecimentos e recibos oficiais.',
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
    id: 'arquivos',
    label: 'Arquivos',
    path: '#arquivos',
    icon: 'archive',
    showInMobileBottomBar: false,
    stageLabel: 'Meus Arquivos',
    summary: 'Histórico arquivado de atendimentos concluídos e cancelados.',
  },
  {
    id: 'perfil',
    label: 'Conta',
    path: '#perfil',
    icon: 'user',
    showInMobileBottomBar: false,
    stageLabel: 'Minha Conta',
    summary: 'Identificação de Cliente, dados pessoais e termos LGPD.',
  },
] as const;

/**
 * Navegação dedicada para Administradoras e Proprietária (4 abas primárias no Mobile + Sidebar Desktop completa).
 */
export const ADMIN_NAV_SLOTS: readonly NavSlot[] = [
  {
    id: 'admin-dashboard',
    label: 'Painel',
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
    label: 'CRM',
    path: '#admin-crm',
    icon: 'contact',
    showInMobileBottomBar: true,
    stageLabel: 'CRM de Clientes',
    summary: 'Ficha individual, histórico, anotações privadas e contato rápido.',
  },
  {
    id: 'admin-caixa',
    label: 'Caixa',
    path: '#admin-caixa',
    icon: 'wallet',
    showInMobileBottomBar: true,
    stageLabel: 'Livro Caixa e Pagamentos',
    summary: 'Escrituração de pagamentos, recibos, conciliação e livro caixa.',
  },
  {
    id: 'admin-relatorios',
    label: 'Relatórios',
    path: '#admin-relatorios',
    icon: 'bar-chart',
    showInMobileBottomBar: false,
    stageLabel: 'Relatórios e Exportação',
    summary: 'Gráficos mensais, trimestrais e anuais com exportação CSV.',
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
    id: 'admin-fidelizacao',
    label: 'Fidelização',
    path: '#admin-fidelizacao',
    icon: 'award',
    showInMobileBottomBar: false,
    stageLabel: 'Fidelização e Promoções',
    summary:
      'Autorize cartão fidelidade, campanhas promocionais e segmentação exclusiva.',
  },
  {
    id: 'admin-avaliacoes',
    label: 'Avaliações',
    path: '#admin-avaliacoes',
    icon: 'star',
    showInMobileBottomBar: false,
    stageLabel: 'Avaliações Pós-Atendimento',
    summary: 'Média de satisfação, depoimentos e controle de publicação.',
  },
  {
    id: 'admin-metas',
    label: 'Metas',
    path: '#admin-metas',
    icon: 'target',
    showInMobileBottomBar: false,
    stageLabel: 'Metas Mensais',
    summary: 'Metas de faturamento e atendimentos com comparativo mensal.',
  },
  {
    id: 'admin-servicos',
    label: 'Serviços',
    path: '#admin-servicos',
    icon: 'scissors',
    showInMobileBottomBar: false,
    stageLabel: 'Serviços e Mídia',
    summary: 'Edite serviços, preços, durações, fotos e vídeos da vitrine.',
  },
  {
    id: 'admin-horarios',
    label: 'Horários',
    path: '#admin-horarios',
    icon: 'sliders',
    showInMobileBottomBar: false,
    stageLabel: 'Horários do Estúdio',
    summary: 'Configure turnos, intervalos e regras de cancelamento.',
  },
  {
    id: 'mensagens',
    label: 'Mensagens',
    path: '#mensagens',
    icon: 'message-square',
    showInMobileBottomBar: false,
    stageLabel: 'Central de Mensagens',
    summary: 'Chat direto somente texto com clientes cadastradas e envio rápido para pré-cadastros.',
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
    id: 'arquivos',
    label: 'Arquivos',
    path: '#arquivos',
    icon: 'archive',
    showInMobileBottomBar: false,
    stageLabel: 'Arquivos do Sistema',
    summary: 'Histórico permanente, exclusões e dossiês anonimizados LGPD.',
  },
  {
    id: 'perfil',
    label: 'Conta',
    path: '#perfil',
    icon: 'shield',
    showInMobileBottomBar: false,
    stageLabel: 'Conta Administrativa',
    summary: 'Identificação de acesso administrativo, segurança e backup.',
  },
] as const;

export const OWNER_NAV_SLOTS: readonly NavSlot[] = [
  ...ADMIN_NAV_SLOTS.slice(0, 11),
  {
    id: 'admin-equipe',
    label: 'Equipe',
    path: '#admin-equipe',
    icon: 'users',
    showInMobileBottomBar: false,
    stageLabel: 'Equipe e Convites',
    summary: 'Emita e gerencie convites temporários de administradoras.',
  },
  ...ADMIN_NAV_SLOTS.slice(11),
] as const;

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
  const match = NAV_SLOTS.find((slot) => slot.path === normalized);
  return match ? match.id : DEFAULT_SLOT_ID;
}

export function resolveSlotForRole(hash: string, role: UserRole): AppNavId {
  const normalized = hash.trim().toLowerCase();
  const slots = getSlotsForRole(role);
  const direct = slots.find((slot) => slot.path === normalized);
  if (direct) return direct.id;
  if (normalized === '#conta') return 'perfil';
  if (normalized === '#admin-notificacoes') return 'notificacoes';
  if (normalized === '#admin-arquivos') return 'arquivos';
  if (normalized === '#admin-mensagens' || normalized === '#mensagens') return 'mensagens';
  if (normalized === '#admin-moderacao') return 'admin-crm';
  return getDefaultSlotForRole(role);
}
