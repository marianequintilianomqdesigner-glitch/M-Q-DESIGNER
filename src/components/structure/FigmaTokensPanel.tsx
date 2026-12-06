import {
  COLOR_TOKENS,
  SPACING_TOKENS,
  TYPOGRAPHY_TOKENS,
} from '../../styles/tokens';

export function FigmaTokensPanel() {
  return (
    <div className="space-y-10">
      <section className="border-b border-mq-border pb-8">
        <div className="max-w-2xl space-y-2">
          <p className="text-xs font-medium text-mq-ink-muted">
            Figma Variables · Tailwind v4 @theme
          </p>
          <h1 className="text-2xl font-semibold tracking-tight text-mq-ink sm:text-3xl">
            Tokens de design preparados para sincronização
          </h1>
          <p className="text-sm leading-relaxed text-mq-ink-muted sm:text-base">
            Todos os tokens visuais ficam centralizados em{' '}
            <code className="font-mono text-xs text-mq-ink">src/styles/tokens.ts</code> e{' '}
            <code className="font-mono text-xs text-mq-ink">src/index.css</code> para
            espelhar diretamente suas coleções de variáveis no Figma.
          </p>
        </div>
      </section>

      <section aria-labelledby="color-tokens-heading" className="space-y-4">
        <h2 id="color-tokens-heading" className="text-lg font-semibold text-mq-ink">
          Paleta semântica base
        </h2>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {COLOR_TOKENS.map((token) => (
            <div
              key={token.cssVar}
              className="rounded-xl border border-mq-border bg-mq-surface p-4"
            >
              <div
                className={`h-12 w-full rounded-lg border border-mq-border ${token.swatchClass}`}
                aria-hidden="true"
              />
              <p className="mt-3 font-display text-sm font-semibold text-mq-ink">
                {token.name}
              </p>
              <p className="mt-0.5 font-mono text-xs text-mq-ink-muted tabular-nums">
                {token.cssVar} · {token.value}
              </p>
              <p className="mt-2 text-xs leading-relaxed text-mq-ink-muted">
                {token.role}
              </p>
            </div>
          ))}
        </div>
      </section>

      <section aria-labelledby="typography-tokens-heading" className="space-y-4">
        <h2 id="typography-tokens-heading" className="text-lg font-semibold text-mq-ink">
          Tipografia configurada
        </h2>

        <div className="divide-y divide-mq-border rounded-xl border border-mq-border bg-mq-surface">
          {TYPOGRAPHY_TOKENS.map((item) => (
            <div
              key={item.token}
              className="grid grid-cols-1 gap-1.5 p-4 sm:grid-cols-12 sm:items-baseline sm:gap-4"
            >
              <span className="font-display text-sm font-semibold text-mq-ink sm:col-span-3">
                {item.token}
              </span>
              <span className="font-mono text-xs text-mq-ink sm:col-span-3">
                {item.font}
              </span>
              <span className="font-mono text-xs text-mq-ink-muted tabular-nums sm:col-span-2">
                {item.scale}
              </span>
              <span className="text-xs text-mq-ink-muted sm:col-span-4">
                {item.usage}
              </span>
            </div>
          ))}
        </div>
      </section>

      <section aria-labelledby="spacing-tokens-heading" className="space-y-4">
        <h2 id="spacing-tokens-heading" className="text-lg font-semibold text-mq-ink">
          Escala de espaçamento
        </h2>

        <div className="divide-y divide-mq-border rounded-xl border border-mq-border bg-mq-surface">
          {SPACING_TOKENS.map((space) => (
            <div
              key={space.name}
              className="flex items-center justify-between gap-4 px-4 py-3"
            >
              <div className="flex items-center gap-4">
                <span className="w-20 font-mono text-xs text-mq-ink">{space.name}</span>
                <div
                  className={`h-2.5 rounded-sm bg-mq-accent ${space.barWidthClass}`}
                  aria-hidden="true"
                />
              </div>
              <span className="font-mono text-xs text-mq-ink-muted tabular-nums">
                {space.px}px · {space.rem}
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
