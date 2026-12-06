import { RefreshCw } from 'lucide-react';
import type { HealthSummary } from '../../layouts/DesktopShell';
import { OFFICIAL_PALETTE, SHELL_DIMENSIONS } from '../../styles/tokens';
import type { AppNavId, NavSlot, ViewportMetrics } from '../../types/layout';

interface FoundationWorkspaceProps {
  readonly activeSlot: NavSlot;
  readonly viewport: ViewportMetrics;
  readonly health: HealthSummary;
  readonly onCheckHealth: () => void;
  readonly onSelectSlot: (slotId: AppNavId) => void;
}

const ETAPA_0_MODULES = [
  {
    name: 'Shell Mobile (390×844)',
    path: 'src/layouts/MobileShell.tsx',
    detail: 'Topbar fixa 56px + Bottom Bar 64px + área central calc(100dvh - 120px).',
  },
  {
    name: 'Shell Desktop (1440×900)',
    path: 'src/layouts/DesktopShell.tsx',
    detail: 'Sidebar fixa 240px + Header 60px + Workspace modular sem rolagem global.',
  },
  {
    name: 'Cliente Supabase (Frontend)',
    path: 'src/lib/supabase.ts',
    detail: 'Inicializado estritamente com VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY.',
  },
  {
    name: 'Gmail SMTP (Serverless)',
    path: 'api/utils/mailer.ts',
    detail: 'Nodemailer TLS/SSL autenticado exclusivamente por credenciais privadas no servidor.',
  },
  {
    name: 'Supabase Admin (Serverless)',
    path: 'api/utils/supabaseAdmin.ts',
    detail: 'Cliente administrativo isolado exclusivamente no servidor, fora do bundle público.',
  },
  {
    name: 'Health Check & PWA',
    path: 'api/health.ts · public/manifest.webmanifest',
    detail: 'Endpoint sanitizado /api/health, manifest standalone #1C1C1C e Service Worker.',
  },
] as const;

export function FoundationWorkspace({
  activeSlot,
  viewport,
  health,
  onCheckHealth,
  onSelectSlot,
}: FoundationWorkspaceProps) {
  if (activeSlot.id !== 'inicio') {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-4 lg:p-6">
        <div className="flex flex-1 flex-col items-start justify-center rounded-xl border border-dashed border-mq-border bg-mq-charcoal p-6 lg:p-10">
          <p className="text-xs font-medium tracking-wider text-mq-gold">
            {activeSlot.stageLabel}
          </p>
          <h1 className="mt-2 text-2xl font-semibold text-mq-white lg:text-3xl">
            Slot estrutural: {activeSlot.label}
          </h1>
          <p className="mt-3 max-w-xl text-sm leading-relaxed text-mq-muted">
            {activeSlot.summary}
          </p>
          <p className="mt-4 font-mono text-xs text-mq-muted tabular-nums">
            Viewport ativa: {viewport.deviceMode === 'mobile' ? 'MobileShell (56px / 64px)' : 'DesktopShell (240px / 60px)'} · {viewport.width}px · 100dvh isolado
          </p>
          <button
            type="button"
            onClick={() => onSelectSlot('inicio')}
            className="mt-6 inline-flex min-h-[44px] items-center justify-center rounded-lg bg-mq-gold px-5 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 whitespace-nowrap"
          >
            Voltar ao Início
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Cabeçalho fixo do workspace (não rola) */}
      <div className="flex shrink-0 flex-col gap-3 border-b border-mq-border px-4 py-4 sm:flex-row sm:items-center sm:justify-between lg:px-6 lg:py-5">
        <div className="min-w-0">
          <p className="text-xs font-medium tracking-wider text-mq-gold">
            Mariane Quintiliano · Nail Designer
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-mq-white lg:text-3xl">
            Fundação Etapa 0 — SPA, PWA e Serverless
          </h1>
        </div>

        <button
          type="button"
          onClick={onCheckHealth}
          disabled={health.status === 'loading'}
          className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-mq-gold px-4 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 disabled:opacity-60 whitespace-nowrap shrink-0"
        >
          <RefreshCw
            size={15}
            aria-hidden="true"
            className={health.status === 'loading' ? 'animate-spin' : ''}
          />
          <span>
            {health.status === 'loading' ? 'Verificando...' : 'Testar /api/health'}
          </span>
        </button>
      </div>

      {/* Área de conteúdo com isolamento estrito de scroll interno */}
      <div className="mq-scroll-isolated flex-1 min-h-0 px-4 py-4 lg:px-6 lg:py-5">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Bloco 1: Retorno sanitizado da rota /api/health */}
          <section
            aria-labelledby="health-heading"
            className="rounded-xl border border-mq-border bg-mq-charcoal p-5 lg:col-span-5"
          >
            <div className="flex items-baseline justify-between gap-2 border-b border-mq-border pb-3">
              <h2 id="health-heading" className="text-lg font-semibold text-mq-white">
                Saúde da Infraestrutura
              </h2>
              <span className="font-mono text-xs text-mq-gold tabular-nums">
                GET /api/health
              </span>
            </div>

            <dl className="mt-4 divide-y divide-mq-border text-sm">
              <div className="flex items-center justify-between py-2.5">
                <dt className="text-mq-muted">API Serverless</dt>
                <dd className="font-mono text-xs text-mq-white">{health.api}</dd>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <dt className="text-mq-muted">Banco Supabase</dt>
                <dd className="font-mono text-xs text-mq-white">{health.database}</dd>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <dt className="text-mq-muted">Gmail SMTP</dt>
                <dd className="font-mono text-xs text-mq-white">{health.smtp}</dd>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <dt className="text-mq-muted">Shell Ativo</dt>
                <dd className="font-mono text-xs text-mq-white tabular-nums">
                  {viewport.deviceMode === 'mobile'
                    ? `Mobile · ${SHELL_DIMENSIONS.mobile.topbarPx}px / ${SHELL_DIMENSIONS.mobile.bottomBarPx}px`
                    : `Desktop · ${SHELL_DIMENSIONS.desktop.sidebarPx}px / ${SHELL_DIMENSIONS.desktop.topbarPx}px`}
                </dd>
              </div>
            </dl>

            <p className="mt-3 font-mono text-[11px] text-mq-muted tabular-nums">
              {health.checkedAt
                ? `Última resposta sanitizada: ${health.checkedAt}`
                : 'Aguardando verificação da rota /api/health.'}
            </p>
          </section>

          {/* Bloco 2: Paleta Oficial do Design System */}
          <section
            aria-labelledby="palette-heading"
            className="rounded-xl border border-mq-border bg-mq-charcoal p-5 lg:col-span-7"
          >
            <div className="flex flex-col gap-1 border-b border-mq-border pb-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-2">
              <h2 id="palette-heading" className="text-lg font-semibold text-mq-white">
                Identidade Visual Oficial
              </h2>
              <span className="font-mono text-xs text-mq-muted tabular-nums">
                100dvh · Zero Scroll Global
              </span>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {OFFICIAL_PALETTE.map((color) => (
                <div
                  key={color.name}
                  className="rounded-lg border border-mq-border bg-mq-black p-3"
                >
                  <div
                    className={`h-8 w-full rounded border border-mq-border ${color.swatchClass}`}
                    aria-hidden="true"
                  />
                  <p className="mt-2.5 text-sm font-semibold text-mq-white">
                    {color.name}
                  </p>
                  <p className="font-mono text-[11px] text-mq-gold tabular-nums">
                    {color.hex}
                  </p>
                </div>
              ))}
            </div>
          </section>

          {/* Bloco 3: Inventário real dos módulos da Etapa 0 */}
          <section
            aria-labelledby="modules-heading"
            className="rounded-xl border border-mq-border bg-mq-charcoal p-5 lg:col-span-12"
          >
            <div className="flex items-baseline justify-between gap-2 border-b border-mq-border pb-3">
              <h2 id="modules-heading" className="text-lg font-semibold text-mq-white">
                Módulos Implementados na Etapa 0
              </h2>
              <span className="font-mono text-xs text-mq-muted tabular-nums">
                {ETAPA_0_MODULES.length} entregas ativas
              </span>
            </div>

            <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
              {ETAPA_0_MODULES.map((mod) => (
                <div
                  key={mod.path}
                  className="rounded-lg border border-mq-border bg-mq-black p-4"
                >
                  <p className="text-sm font-semibold text-mq-white">{mod.name}</p>
                  <p className="mt-0.5 font-mono text-[11px] text-mq-gold break-all">
                    {mod.path}
                  </p>
                  <p className="mt-2 text-xs leading-relaxed text-mq-muted">
                    {mod.detail}
                  </p>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
