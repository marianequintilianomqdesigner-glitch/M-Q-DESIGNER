import type { ReactNode } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';

interface SkeletonBaseProps {
  readonly className?: string;
}

export function SkeletonBlock({ className = '' }: SkeletonBaseProps) {
  return (
    <div
      aria-hidden="true"
      className={`mq-skeleton-shimmer rounded-xl border border-[#D4AF55]/10 bg-[#2A2A2A]/90 ${className}`}
    />
  );
}

export function SkeletonLine({ className = 'h-3.5 w-32' }: SkeletonBaseProps) {
  return (
    <div
      aria-hidden="true"
      className={`mq-skeleton-shimmer rounded-md border border-[#D4AF55]/10 bg-[#2A2A2A]/90 ${className}`}
    />
  );
}

export function SkeletonCircle({ className = 'h-10 w-10' }: SkeletonBaseProps) {
  return (
    <div
      aria-hidden="true"
      className={`mq-skeleton-shimmer shrink-0 rounded-full border border-[#D4AF55]/15 bg-[#2A2A2A]/90 ${className}`}
    />
  );
}

export interface SmartScreenGateProps {
  /** Verdadeiro apenas antes da 1ª resposta real do banco (!hasLoadedOnce). */
  readonly isInitialLoading: boolean;
  /** Preset de skeleton com dimensões equivalentes à tela real (CLS = 0). */
  readonly skeleton: ReactNode;
  /** Mensagem de erro exibida somente quando não há dados em cache para renderizar. */
  readonly error?: string | null;
  /** Callback do botão "Tentar novamente" quando ocorre erro inicial sem cache. */
  readonly onRetry?: () => void;
  /** Quando true, exibe o estado de erro no lugar dos filhos se `error` estiver preenchido. */
  readonly showErrorFallback?: boolean;
  readonly className?: string;
  readonly children: ReactNode;
}

/**
 * Envoltório padronizado que impede telas vazias, "Nenhum registro encontrado" ou "R$ 0,00"
 * antes do primeiro carregamento real do banco.
 * Quando o cache inteligente já possui dados (isInitialLoading === false), renderiza `children`
 * instantaneamente com zero flash de skeleton.
 */
export function SmartScreenGate({
  isInitialLoading,
  skeleton,
  error = null,
  onRetry,
  showErrorFallback = false,
  className = 'flex h-full min-h-0 flex-1 flex-col overflow-hidden',
  children,
}: SmartScreenGateProps) {
  if (isInitialLoading) {
    return (
      <div
        data-testid="smart-screen-skeleton"
        aria-busy="true"
        aria-live="polite"
        className={className}
      >
        <span className="sr-only">Carregando dados da tela...</span>
        {skeleton}
      </div>
    );
  }

  if (showErrorFallback && error) {
    return (
      <div
        data-testid="smart-screen-error"
        role="alert"
        className={`items-center justify-center p-6 ${className}`}
      >
        <div className="flex w-full max-w-md flex-col items-center rounded-2xl border border-[#D4AF55]/25 bg-[#2A2A2A]/95 p-6 text-center shadow-xl">
          <span className="flex h-11 w-11 items-center justify-center rounded-full border border-red-400/40 bg-red-950/35 text-red-300">
            <AlertCircle size={20} aria-hidden="true" />
          </span>
          <h2 className="mt-3 font-display text-lg font-semibold text-[#F7F7F5]">
            Não foi possível carregar os dados
          </h2>
          <p className="mt-1.5 text-xs leading-relaxed text-[#A3A3A0]">{error}</p>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="mt-4 inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-[#D4AF55] px-4 text-xs font-semibold text-[#1C1C1C] transition-opacity hover:opacity-90"
            >
              <RefreshCw size={14} aria-hidden="true" />
              <span>Tentar novamente</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  return <>{children}</>;
}

/** Preset 1: Dashboard (Admin e Cliente) — KPIs + Agenda do dia + Ações rápidas */
export function DashboardSkeleton() {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-3 overflow-hidden bg-[#1C1C1C] p-3.5 sm:gap-4 sm:p-5">
      {/* Cabeçalho */}
      <div className="flex shrink-0 items-center justify-between gap-3">
        <div className="space-y-1.5">
          <SkeletonLine className="h-3 w-28" />
          <SkeletonLine className="h-6 w-48 sm:w-64" />
        </div>
        <div className="flex items-center gap-2">
          <SkeletonBlock className="h-9 w-24 rounded-lg" />
          <SkeletonBlock className="hidden h-9 w-28 rounded-lg sm:block" />
        </div>
      </div>

      {/* 4 KPI cards */}
      <div className="grid shrink-0 grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
        {[0, 1, 2, 3].map((idx) => (
          <div
            key={idx}
            className="flex h-[88px] flex-col justify-between rounded-xl border border-[#D4AF55]/10 bg-[#2A2A2A]/90 p-3 sm:h-[98px] sm:p-4"
          >
            <div className="flex items-center justify-between gap-2">
              <SkeletonLine className="h-3 w-20" />
              <SkeletonCircle className="h-7 w-7" />
            </div>
            <SkeletonLine className="h-6 w-24" />
          </div>
        ))}
      </div>

      {/* Corpo principal em 2 colunas no Desktop */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
        <div className="flex min-h-0 flex-col gap-2.5 rounded-xl border border-[#D4AF55]/10 bg-[#2A2A2A]/75 p-3.5 sm:p-4">
          <div className="flex items-center justify-between">
            <SkeletonLine className="h-4 w-40" />
            <SkeletonBlock className="h-7 w-20 rounded-lg" />
          </div>
          <div className="space-y-2.5 pt-1">
            {[0, 1, 2, 3].map((row) => (
              <div
                key={row}
                className="flex h-16 items-center justify-between gap-3 rounded-xl border border-[#D4AF55]/10 bg-[#1C1C1C]/70 px-3"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <SkeletonBlock className="h-10 w-12 shrink-0 rounded-lg" />
                  <div className="space-y-1.5">
                    <SkeletonLine className="h-3.5 w-32 sm:w-44" />
                    <SkeletonLine className="h-3 w-24" />
                  </div>
                </div>
                <SkeletonBlock className="h-6 w-20 shrink-0 rounded-md" />
              </div>
            ))}
          </div>
        </div>

        <div className="hidden min-h-0 flex-col gap-2.5 rounded-xl border border-[#D4AF55]/10 bg-[#2A2A2A]/75 p-4 lg:flex">
          <SkeletonLine className="h-4 w-36" />
          <div className="grid grid-cols-2 gap-2.5 pt-1">
            {[0, 1, 2, 3].map((card) => (
              <SkeletonBlock key={card} className="h-24 w-full" />
            ))}
          </div>
          <SkeletonBlock className="mt-auto h-28 w-full" />
        </div>
      </div>
    </div>
  );
}

/** Preset 2: Agenda (Admin e Cliente Agendar / Meus Agendamentos) */
export function AgendaSkeleton() {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-3 overflow-hidden bg-[#1C1C1C] p-3.5 sm:gap-4 sm:p-5">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2.5">
        <div className="space-y-1.5">
          <SkeletonLine className="h-5 w-44" />
          <SkeletonLine className="h-3 w-56" />
        </div>
        <div className="flex items-center gap-2">
          <SkeletonBlock className="h-9 w-24 rounded-lg" />
          <SkeletonBlock className="h-9 w-32 rounded-lg" />
        </div>
      </div>

      {/* Barra de datas / filtros */}
      <div className="flex shrink-0 items-center gap-2 overflow-hidden">
        {[0, 1, 2, 3, 4, 5].map((day) => (
          <SkeletonBlock
            key={day}
            className="h-12 w-20 shrink-0 rounded-lg sm:flex-1"
          />
        ))}
      </div>

      {/* Grade de horários / cards */}
      <div className="min-h-0 flex-1 space-y-2.5 overflow-hidden rounded-xl border border-[#D4AF55]/10 bg-[#2A2A2A]/75 p-3.5">
        {[0, 1, 2, 3, 4, 5].map((slot) => (
          <div
            key={slot}
            className="flex h-[68px] items-center justify-between gap-3 rounded-xl border border-[#D4AF55]/10 bg-[#1C1C1C]/75 px-3.5"
          >
            <div className="flex items-center gap-3">
              <SkeletonBlock className="h-10 w-14 rounded-lg" />
              <div className="space-y-1.5">
                <SkeletonLine className="h-3.5 w-36 sm:w-48" />
                <SkeletonLine className="h-3 w-28" />
              </div>
            </div>
            <div className="flex items-center gap-2">
              <SkeletonBlock className="h-7 w-20 rounded-md" />
              <SkeletonBlock className="hidden h-7 w-20 rounded-md sm:block" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Preset 3: Clientes e CRM (Ficha Técnica + Busca + Lista) */
export function ClientsCrmSkeleton() {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-3 overflow-hidden bg-[#1C1C1C] p-3.5 sm:gap-4 sm:p-5">
      <div className="flex shrink-0 items-center justify-between gap-3">
        <div className="space-y-1.5">
          <SkeletonLine className="h-5 w-44" />
          <SkeletonLine className="h-3 w-52" />
        </div>
        <SkeletonBlock className="h-9 w-36 rounded-lg" />
      </div>

      {/* Busca e abas */}
      <div className="flex shrink-0 flex-col gap-2 sm:flex-row">
        <SkeletonBlock className="h-10 flex-1 rounded-lg" />
        <SkeletonBlock className="h-10 w-full rounded-lg sm:w-56" />
      </div>

      {/* Lista de clientes */}
      <div className="grid min-h-0 flex-1 grid-cols-1 content-start gap-2.5 overflow-hidden sm:grid-cols-2 lg:grid-cols-3">
        {[0, 1, 2, 3, 4, 5].map((item) => (
          <div
            key={item}
            className="flex h-[118px] flex-col justify-between rounded-xl border border-[#D4AF55]/10 bg-[#2A2A2A]/90 p-3.5"
          >
            <div className="flex items-center gap-3">
              <SkeletonCircle className="h-10 w-10" />
              <div className="min-w-0 flex-1 space-y-1.5">
                <SkeletonLine className="h-3.5 w-32" />
                <SkeletonLine className="h-3 w-24" />
              </div>
              <SkeletonBlock className="h-6 w-16 rounded-md" />
            </div>
            <div className="flex items-center justify-between gap-2 pt-2">
              <SkeletonLine className="h-3 w-28" />
              <SkeletonBlock className="h-7 w-24 rounded-md" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Preset 4: Caixa e Financeiro (Resumo de saldo + Lançamentos) */
export function FinanceCashSkeleton() {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-3 overflow-hidden bg-[#1C1C1C] p-3.5 sm:gap-4 sm:p-5">
      <div className="flex shrink-0 items-center justify-between gap-3">
        <div className="space-y-1.5">
          <SkeletonLine className="h-5 w-44" />
          <SkeletonLine className="h-3 w-52" />
        </div>
        <div className="flex items-center gap-2">
          <SkeletonBlock className="h-9 w-28 rounded-lg" />
          <SkeletonBlock className="h-9 w-28 rounded-lg" />
        </div>
      </div>

      <div className="grid shrink-0 grid-cols-2 gap-2.5 lg:grid-cols-4">
        {[0, 1, 2, 3].map((card) => (
          <div
            key={card}
            className="flex h-[88px] flex-col justify-between rounded-xl border border-[#D4AF55]/10 bg-[#2A2A2A]/90 p-3.5"
          >
            <SkeletonLine className="h-3 w-24" />
            <SkeletonLine className="h-6 w-28" />
          </div>
        ))}
      </div>

      <div className="min-h-0 flex-1 space-y-2 overflow-hidden rounded-xl border border-[#D4AF55]/10 bg-[#2A2A2A]/75 p-3.5">
        <div className="mb-2 flex items-center justify-between">
          <SkeletonLine className="h-4 w-40" />
          <SkeletonBlock className="h-8 w-40 rounded-lg" />
        </div>
        {[0, 1, 2, 3, 4, 5].map((row) => (
          <div
            key={row}
            className="flex h-14 items-center justify-between gap-3 rounded-lg border border-[#D4AF55]/10 bg-[#1C1C1C]/75 px-3"
          >
            <div className="flex items-center gap-2.5">
              <SkeletonCircle className="h-8 w-8" />
              <div className="space-y-1.5">
                <SkeletonLine className="h-3.5 w-36" />
                <SkeletonLine className="h-2.5 w-24" />
              </div>
            </div>
            <SkeletonLine className="h-4 w-20" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Preset 5: Catálogo de Serviços e Vitrine Pública */
export function CatalogServicesSkeleton() {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-3 overflow-hidden bg-[#1C1C1C] p-3.5 sm:gap-4 sm:p-5">
      <div className="flex shrink-0 items-center justify-between gap-3">
        <div className="space-y-1.5">
          <SkeletonLine className="h-5 w-48" />
          <SkeletonLine className="h-3 w-60" />
        </div>
        <SkeletonBlock className="h-9 w-28 rounded-lg" />
      </div>

      <div className="flex shrink-0 items-center gap-2 overflow-hidden">
        {[0, 1, 2, 3].map((tab) => (
          <SkeletonBlock key={tab} className="h-8 w-24 shrink-0 rounded-lg" />
        ))}
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 content-start gap-3 overflow-hidden sm:grid-cols-2 lg:grid-cols-3">
        {[0, 1, 2, 3, 4, 5].map((card) => (
          <div
            key={card}
            className="flex flex-col overflow-hidden rounded-xl border border-[#D4AF55]/10 bg-[#2A2A2A]/90"
          >
            <SkeletonBlock className="h-36 w-full rounded-none border-0 border-b border-[#D4AF55]/10" />
            <div className="space-y-2.5 p-3.5">
              <SkeletonLine className="h-4 w-3/4" />
              <SkeletonLine className="h-3 w-full" />
              <div className="flex items-center justify-between pt-1">
                <SkeletonLine className="h-5 w-20" />
                <SkeletonBlock className="h-8 w-24 rounded-lg" />
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Preset 6: Mensagens e Chat Direto (Lista lateral + Painel de conversa) */
export function MessagesSkeleton() {
  return (
    <div className="grid h-full min-h-0 flex-1 grid-cols-1 gap-3 overflow-hidden bg-[#1C1C1C] p-3.5 sm:p-5 lg:grid-cols-[310px_minmax(0,1fr)]">
      {/* Lista de conversas */}
      <div className="flex min-h-0 flex-col gap-2.5 rounded-xl border border-[#D4AF55]/10 bg-[#2A2A2A]/80 p-3">
        <SkeletonBlock className="h-9 w-full rounded-lg" />
        <div className="space-y-2 pt-1">
          {[0, 1, 2, 3, 4].map((conv) => (
            <div
              key={conv}
              className="flex h-16 items-center gap-3 rounded-xl border border-[#D4AF55]/10 bg-[#1C1C1C]/75 px-3"
            >
              <SkeletonCircle className="h-9 w-9" />
              <div className="min-w-0 flex-1 space-y-1.5">
                <SkeletonLine className="h-3.5 w-28" />
                <SkeletonLine className="h-3 w-40" />
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Área do chat */}
      <div className="hidden min-h-0 flex-col justify-between rounded-xl border border-[#D4AF55]/10 bg-[#2A2A2A]/75 p-4 lg:flex">
        <div className="flex items-center gap-3 border-b border-[#D4AF55]/10 pb-3">
          <SkeletonCircle className="h-10 w-10" />
          <div className="space-y-1.5">
            <SkeletonLine className="h-4 w-36" />
            <SkeletonLine className="h-3 w-24" />
          </div>
        </div>
        <div className="flex flex-1 flex-col justify-center gap-3 py-4">
          <SkeletonBlock className="h-12 w-2/3 self-start rounded-xl" />
          <SkeletonBlock className="h-14 w-1/2 self-end rounded-xl" />
          <SkeletonBlock className="h-10 w-3/5 self-start rounded-xl" />
        </div>
        <SkeletonBlock className="h-11 w-full rounded-xl" />
      </div>
    </div>
  );
}

/** Preset 7: Configurações, Conta, Robô Gmail e Push PWA */
export function SettingsAccountSkeleton() {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-3 overflow-hidden bg-[#1C1C1C] p-3.5 sm:gap-4 sm:p-5">
      <div className="flex shrink-0 items-center justify-between gap-3">
        <div className="space-y-1.5">
          <SkeletonLine className="h-5 w-44" />
          <SkeletonLine className="h-3 w-64" />
        </div>
      </div>

      <div className="flex shrink-0 gap-2 overflow-hidden">
        {[0, 1, 2, 3].map((tab) => (
          <SkeletonBlock key={tab} className="h-9 w-28 shrink-0 rounded-lg" />
        ))}
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 content-start gap-3 overflow-hidden lg:grid-cols-2">
        <div className="space-y-3 rounded-xl border border-[#D4AF55]/10 bg-[#2A2A2A]/85 p-4">
          <SkeletonLine className="h-4 w-36" />
          <SkeletonBlock className="h-10 w-full rounded-lg" />
          <SkeletonBlock className="h-10 w-full rounded-lg" />
          <SkeletonBlock className="h-10 w-full rounded-lg" />
          <SkeletonBlock className="h-10 w-40 rounded-lg" />
        </div>
        <div className="space-y-3 rounded-xl border border-[#D4AF55]/10 bg-[#2A2A2A]/85 p-4">
          <SkeletonLine className="h-4 w-44" />
          <SkeletonBlock className="h-16 w-full rounded-lg" />
          <SkeletonBlock className="h-16 w-full rounded-lg" />
          <SkeletonBlock className="h-16 w-full rounded-lg" />
        </div>
      </div>
    </div>
  );
}

/** Preset 8: Lista / Tabela padronizada (Relatórios, Estoque, Equipe, Horários, Notificações, Arquivos) */
export function TableListSkeleton({ rows = 6 }: { readonly rows?: number }) {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-3 overflow-hidden bg-[#1C1C1C] p-3.5 sm:gap-4 sm:p-5">
      <div className="flex shrink-0 items-center justify-between gap-3">
        <div className="space-y-1.5">
          <SkeletonLine className="h-5 w-44" />
          <SkeletonLine className="h-3 w-56" />
        </div>
        <SkeletonBlock className="h-9 w-32 rounded-lg" />
      </div>

      <div className="flex shrink-0 gap-2">
        <SkeletonBlock className="h-9 flex-1 rounded-lg" />
        <SkeletonBlock className="h-9 w-32 rounded-lg" />
      </div>

      <div className="min-h-0 flex-1 space-y-2 overflow-hidden rounded-xl border border-[#D4AF55]/10 bg-[#2A2A2A]/75 p-3.5">
        {Array.from({ length: rows }).map((_, idx) => (
          <div
            key={idx}
            className="flex h-14 items-center justify-between gap-3 rounded-lg border border-[#D4AF55]/10 bg-[#1C1C1C]/75 px-3.5"
          >
            <div className="flex min-w-0 items-center gap-3">
              <SkeletonCircle className="h-8 w-8" />
              <div className="space-y-1.5">
                <SkeletonLine className="h-3.5 w-36 sm:w-52" />
                <SkeletonLine className="h-2.5 w-24 sm:w-32" />
              </div>
            </div>
            <SkeletonBlock className="h-7 w-20 shrink-0 rounded-md" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Preset 9: Grade de cards padronizada (Metas, Fidelização, Avaliações) */
export function CardsGridSkeleton({ cards = 6 }: { readonly cards?: number }) {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-3 overflow-hidden bg-[#1C1C1C] p-3.5 sm:gap-4 sm:p-5">
      <div className="flex shrink-0 items-center justify-between gap-3">
        <div className="space-y-1.5">
          <SkeletonLine className="h-5 w-44" />
          <SkeletonLine className="h-3 w-56" />
        </div>
        <SkeletonBlock className="h-9 w-32 rounded-lg" />
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 content-start gap-3 overflow-hidden sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: cards }).map((_, idx) => (
          <div
            key={idx}
            className="flex h-36 flex-col justify-between rounded-xl border border-[#D4AF55]/10 bg-[#2A2A2A]/90 p-4"
          >
            <div className="flex items-center justify-between gap-2">
              <SkeletonLine className="h-4 w-32" />
              <SkeletonBlock className="h-6 w-16 rounded-md" />
            </div>
            <SkeletonLine className="h-3 w-full" />
            <div className="flex items-center justify-between gap-2 pt-1">
              <SkeletonLine className="h-5 w-20" />
              <SkeletonBlock className="h-8 w-24 rounded-lg" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Preset 10: Central de Ajuda ilustrada (barra de busca, categorias e grade de tópicos) */
export function HelpCenterSkeleton({ cards = 6 }: { readonly cards?: number }) {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-3.5 overflow-hidden bg-[#1C1C1C] p-3.5 sm:gap-4 sm:p-5">
      <div className="flex shrink-0 flex-col gap-2.5">
        <SkeletonLine className="h-5 w-48" />
        <SkeletonBlock className="h-10 w-full rounded-xl" />
        <div className="flex items-center gap-2 overflow-hidden">
          {Array.from({ length: 5 }).map((_, idx) => (
            <SkeletonBlock
              key={idx}
              className="h-8 w-24 shrink-0 rounded-lg"
            />
          ))}
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 content-start gap-3 overflow-hidden sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: cards }).map((_, idx) => (
          <div
            key={idx}
            className="flex h-36 flex-col justify-between rounded-xl border border-[#D4AF55]/12 bg-[#2A2A2A]/90 p-4"
          >
            <div className="flex items-center gap-2.5">
              <SkeletonCircle className="h-9 w-9" />
              <div className="min-w-0 flex-1 space-y-1.5">
                <SkeletonLine className="h-3 w-20" />
                <SkeletonLine className="h-4 w-full" />
              </div>
            </div>
            <SkeletonLine className="h-3 w-11/12" />
            <div className="flex items-center justify-between pt-1">
              <SkeletonLine className="h-3 w-16" />
              <SkeletonBlock className="h-7 w-24 rounded-lg" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Preset 11: Tela de Pendências da Cliente (header + cards de ação sem informações financeiras) */
export function ClientPendenciesSkeleton({ cards = 3 }: { readonly cards?: number }) {
  return (
    <div
      data-testid="client-pendencies-skeleton"
      className="flex h-full min-h-0 flex-1 flex-col gap-3.5 overflow-hidden bg-[#1C1C1C] p-3.5 sm:gap-4 sm:p-5"
    >
      <div className="flex shrink-0 flex-col gap-2">
        <SkeletonLine className="h-5 w-44" />
        <SkeletonLine className="h-3 w-64 max-w-full" />
        <div className="flex items-center gap-2 pt-0.5">
          <SkeletonBlock className="h-9 w-28 rounded-lg" />
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 content-start gap-3 overflow-hidden md:grid-cols-2">
        {Array.from({ length: cards }).map((_, idx) => (
          <div
            key={idx}
            className="flex flex-col gap-3 rounded-xl border border-[#D4AF55]/15 bg-[#2A2A2A]/90 p-4"
          >
            <div className="flex items-center justify-between gap-2">
              <SkeletonBlock className="h-6 w-36 rounded-md" />
              <SkeletonLine className="h-3 w-20" />
            </div>
            <div className="space-y-1.5">
              <SkeletonLine className="h-4 w-3/4" />
              <SkeletonLine className="h-3 w-1/2" />
            </div>
            <SkeletonBlock className="h-12 w-full rounded-lg" />
            <div className="flex items-center gap-2 pt-1">
              <SkeletonBlock className="h-10 flex-1 rounded-lg" />
              <SkeletonBlock className="h-10 w-28 rounded-lg" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}


