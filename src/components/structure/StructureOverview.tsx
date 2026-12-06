import { useState } from 'react';
import { GRID_PRESETS } from '../../styles/tokens';
import type { ViewportMetrics } from '../../types/layout';

interface StructureOverviewProps {
  readonly viewport: ViewportMetrics;
}

const ARCHITECTURE_LAYERS = [
  {
    path: 'src/layouts/ResponsiveShell.tsx',
    title: 'Shell responsivo Mobile e Desktop',
    description:
      'Sidebar fixa em telas desktop (>= 1024px), gaveta acessível no mobile e área principal fluida com limite de 1200px.',
  },
  {
    path: 'src/styles/tokens.ts',
    title: 'Tokens preparados para o Figma',
    description:
      'Variáveis CSS semânticas (--mq-*), escala tipográfica, espaçamentos e grades de 4, 8 e 12 colunas alinhadas ao Figma.',
  },
  {
    path: 'src/lib/supabase/client.ts',
    title: 'Cliente tipado do Supabase',
    description:
      'Instância singleton com TypeScript estrito, autenticação PKCE pronta e proteção enquanto as credenciais não forem inseridas.',
  },
  {
    path: 'src/types/database.ts',
    title: 'Contratos TypeScript do banco',
    description:
      'Interface Database e utilitários TableRow/TableInsert/TableUpdate prontos para receber o schema gerado pelo Supabase CLI.',
  },
  {
    path: 'src/services/base.service.ts',
    title: 'Camada base de serviços',
    description:
      'Wrapper executeSupabaseQuery<T> com retorno discriminado ServiceResult<T> e normalização consistente de erros.',
  },
  {
    path: 'src/hooks/useBreakpoint.ts',
    title: 'Hooks e utilitários responsivos',
    description:
      'Detecção reativa de viewport (mobile, tablet, desktop, wide) desacoplada em funções puras testadas unitariamente.',
  },
] as const;

export function StructureOverview({ viewport }: StructureOverviewProps) {
  const [showGridGuide, setShowGridGuide] = useState(true);

  const activeColumns = Array.from({ length: viewport.columns }, (_, index) => index + 1);
  const gridColsClass =
    viewport.columns === 4
      ? 'grid-cols-4'
      : viewport.columns === 8
        ? 'grid-cols-8'
        : 'grid-cols-12';

  return (
    <div className="space-y-10">
      <section className="flex flex-col gap-4 border-b border-mq-border pb-8 sm:flex-row sm:items-end sm:justify-between">
        <div className="max-w-2xl space-y-2">
          <p className="text-xs font-medium text-mq-ink-muted">
            M&amp;Q DESIGNER · Arquitetura inicial sem telas
          </p>
          <h1 className="text-2xl font-semibold tracking-tight text-mq-ink sm:text-3xl">
            Base estrutural pronta para receber as interfaces do Figma
          </h1>
          <p className="text-sm leading-relaxed text-mq-ink-muted sm:text-base">
            Nenhuma tela de negócio foi criada. Este espaço reserva a estrutura
            responsiva em React, Vite e TypeScript estrito com tokens de design e
            camada de dados preparada para o Supabase.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowGridGuide((prev) => !prev)}
          aria-pressed={showGridGuide}
          className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-mq-accent px-4 py-2 text-sm font-medium text-white transition-opacity duration-150 hover:opacity-90 whitespace-nowrap shrink-0"
        >
          {showGridGuide ? 'Ocultar grade Figma' : 'Mostrar grade Figma'}
        </button>
      </section>

      {/* Slot vazio destinado às futuras telas do Figma */}
      <section aria-labelledby="canvas-slot-heading" className="space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="canvas-slot-heading" className="text-lg font-semibold text-mq-ink">
            Slot principal de telas
          </h2>
          <span className="font-mono text-xs text-mq-ink-muted tabular-nums">
            Grade ativa: {viewport.columns} colunas · margem {viewport.marginPx}px · gutter {viewport.gutterPx}px
          </span>
        </div>

        <div
          data-testid="screen-mount-slot"
          className="relative overflow-hidden rounded-xl border border-dashed border-mq-border bg-mq-surface p-6 sm:p-8"
        >
          {showGridGuide && (
            <div
              aria-hidden="true"
              data-testid="figma-grid-overlay"
              className={`pointer-events-none absolute inset-0 grid gap-3 px-4 sm:gap-4 sm:px-6 lg:gap-6 lg:px-8 ${gridColsClass}`}
            >
              {activeColumns.map((column) => (
                <div
                  key={column}
                  className="h-full border-x border-mq-border/60 bg-mq-surface-subtle/50"
                />
              ))}
            </div>
          )}

          <div className="relative z-10 flex min-h-[180px] flex-col items-start justify-center gap-2 sm:min-h-[220px]">
            <p className="font-display text-base font-semibold text-mq-ink">
              Área reservada para os componentes de tela
            </p>
            <p className="max-w-xl text-sm leading-relaxed text-mq-ink-muted">
              Assim que os frames do Figma estiverem definidos, monte cada página em{' '}
              <code className="font-mono text-xs text-mq-ink">src/pages/</code> e
              registre sua rota em{' '}
              <code className="font-mono text-xs text-mq-ink">src/routes/slots.ts</code>.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 pt-2 sm:grid-cols-3">
          {GRID_PRESETS.map((preset) => (
            <div
              key={preset.label}
              className="rounded-lg border border-mq-border bg-mq-surface p-4"
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-display text-sm font-semibold text-mq-ink">
                  {preset.label}
                </span>
                <span className="font-mono text-xs text-mq-ink-muted tabular-nums">
                  {preset.range}
                </span>
              </div>
              <p className="mt-2 font-mono text-xs text-mq-ink-muted tabular-nums">
                {preset.columns} colunas · margem {preset.marginPx}px · gutter {preset.gutterPx}px
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Mapa real das primeiras estruturas criadas */}
      <section aria-labelledby="architecture-list-heading" className="space-y-4">
        <h2 id="architecture-list-heading" className="text-lg font-semibold text-mq-ink">
          Estruturas criadas no projeto
        </h2>

        <div className="divide-y divide-mq-border rounded-xl border border-mq-border bg-mq-surface">
          {ARCHITECTURE_LAYERS.map((layer) => (
            <div
              key={layer.path}
              className="grid grid-cols-1 gap-2 p-5 lg:grid-cols-12 lg:items-baseline lg:gap-6"
            >
              <div className="lg:col-span-4">
                <p className="font-display text-sm font-semibold text-mq-ink">
                  {layer.title}
                </p>
                <p className="mt-0.5 font-mono text-xs text-mq-ink-muted break-all">
                  {layer.path}
                </p>
              </div>
              <p className="text-sm leading-relaxed text-mq-ink-muted lg:col-span-8">
                {layer.description}
              </p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
