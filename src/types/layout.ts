/**
 * Tipos de layout responsivo e navegação estrutural — Mariane Quintiliano.
 * Suporta papéis distintos (client, admin, owner) com ícones adaptados por contexto.
 */

export type Breakpoint = 'mobile' | 'tablet' | 'desktop' | 'wide';

export type DeviceMode = 'mobile' | 'desktop';

export interface ViewportMetrics {
  width: number;
  breakpoint: Breakpoint;
  deviceMode: DeviceMode;
  columns: number;
  gutterPx: number;
  marginPx: number;
  maxContainerWidthPx: number | null;
}

export type AppNavId =
  | 'inicio'
  | 'servicos'
  | 'agendar'
  | 'reservas'
  | 'pendencias'
  | 'historico'
  | 'pagamentos'
  | 'mensagens'
  | 'notificacoes'
  | 'arquivos'
  | 'perfil'
  | 'admin-dashboard'
  | 'admin-agenda'
  | 'admin-crm'
  | 'admin-caixa'
  | 'admin-relatorios'
  | 'admin-estoque'
  | 'admin-fidelizacao'
  | 'admin-avaliacoes'
  | 'admin-metas'
  | 'admin-servicos'
  | 'admin-horarios'
  | 'admin-equipe';

export type NavIconKey =
  | 'home'
  | 'layout-dashboard'
  | 'sparkles'
  | 'calendar-plus'
  | 'calendar-check'
  | 'calendar-clock'
  | 'alert-circle'
  | 'contact'
  | 'wallet'
  | 'bar-chart'
  | 'package'
  | 'award'
  | 'star'
  | 'target'
  | 'scissors'
  | 'sliders'
  | 'mail'
  | 'message-square'
  | 'bell'
  | 'archive'
  | 'history'
  | 'users'
  | 'user'
  | 'shield'
  | 'settings';

export interface NavSlot {
  readonly id: AppNavId;
  readonly label: string;
  readonly mobileLabel?: string;
  readonly path: string;
  readonly icon: NavIconKey;
  readonly showInMobileBottomBar?: boolean;
  readonly stageLabel: string;
  readonly summary: string;
}
