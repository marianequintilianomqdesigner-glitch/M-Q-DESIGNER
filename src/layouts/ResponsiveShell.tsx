import { useEffect, useState, type ReactNode } from 'react';
import { Menu, X } from 'lucide-react';
import type { StructureSlot, StructureSlotId, ViewportMetrics } from '../types/layout';

interface ResponsiveShellProps {
  readonly appName: string;
  readonly slots: readonly StructureSlot[];
  readonly activeSlotId: StructureSlotId;
  readonly onSelectSlot: (slotId: StructureSlotId) => void;
  readonly viewport: ViewportMetrics;
  readonly children: ReactNode;
}

const BREAKPOINT_LABEL: Record<ViewportMetrics['breakpoint'], string> = {
  mobile: 'Mobile',
  tablet: 'Tablet',
  desktop: 'Desktop',
  wide: 'Desktop Wide',
};

export function ResponsiveShell({
  appName,
  slots,
  activeSlotId,
  onSelectSlot,
  viewport,
  children,
}: ResponsiveShellProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);

  const activeSlot = slots.find((slot) => slot.id === activeSlotId) ?? slots[0];

  useEffect(() => {
    if (viewport.deviceMode === 'desktop' && drawerOpen) {
      setDrawerOpen(false);
    }
  }, [viewport.deviceMode, drawerOpen]);

  useEffect(() => {
    if (!drawerOpen) {
      return;
    }

    document.documentElement.classList.add('overflow-hidden');

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setDrawerOpen(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.documentElement.classList.remove('overflow-hidden');
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [drawerOpen]);

  const handleNavigate = (slotId: StructureSlotId) => {
    onSelectSlot(slotId);
    setDrawerOpen(false);
  };

  return (
    <div className="min-h-dvh bg-mq-canvas text-mq-ink lg:flex">
      {/* Barra lateral fixa para Desktop (>= 1024px) */}
      <aside
        aria-label="Navegação estrutural"
        className="hidden lg:flex lg:w-[var(--mq-sidebar-width)] lg:shrink-0 lg:flex-col lg:border-r lg:border-mq-border lg:bg-mq-surface"
      >
        <div className="flex h-14 items-center border-b border-mq-border px-6">
          <a
            href="#estrutura"
            onClick={(event) => {
              event.preventDefault();
              handleNavigate('canvas');
            }}
            className="font-display text-base font-bold tracking-tight text-mq-ink whitespace-nowrap shrink-0"
          >
            {appName}
          </a>
        </div>

        <nav className="flex flex-1 flex-col gap-1 p-4" aria-label="Seções iniciais">
          {slots.map((slot) => {
            const isActive = slot.id === activeSlotId;
            return (
              <button
                key={slot.id}
                type="button"
                onClick={() => handleNavigate(slot.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`flex min-h-[44px] w-full items-center rounded-lg px-3.5 text-left text-sm font-medium transition-colors duration-150 whitespace-nowrap shrink-0 ${
                  isActive
                    ? 'bg-mq-surface-subtle text-mq-ink'
                    : 'text-mq-ink-muted hover:bg-mq-canvas hover:text-mq-ink'
                }`}
              >
                {slot.label}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-mq-border px-6 py-4 text-xs text-mq-ink-muted">
          <p className="font-medium text-mq-ink">Fundação do sistema</p>
          <p className="mt-1 leading-relaxed">
            Sem telas prontas. Área preparada para receber os fluxos do Figma.
          </p>
        </div>
      </aside>

      {/* Coluna principal responsiva */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-4 border-b border-mq-border bg-mq-surface/95 px-4 backdrop-blur-sm lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <a
              href="#estrutura"
              onClick={(event) => {
                event.preventDefault();
                handleNavigate('canvas');
              }}
              className="font-display text-base font-bold tracking-tight text-mq-ink whitespace-nowrap shrink-0 lg:hidden"
            >
              {appName}
            </a>
            <span className="hidden truncate font-display text-sm font-semibold text-mq-ink lg:inline">
              {activeSlot?.label}
            </span>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <div
              className="hidden items-center gap-2 font-mono text-xs text-mq-ink-muted tabular-nums sm:flex"
              aria-label="Dimensões ativas da grade responsiva"
            >
              <span>{BREAKPOINT_LABEL[viewport.breakpoint]}</span>
              <span aria-hidden="true">·</span>
              <span>{viewport.columns} colunas</span>
              <span aria-hidden="true">·</span>
              <span>{viewport.width}px</span>
            </div>

            <button
              type="button"
              onClick={() => setDrawerOpen((prev) => !prev)}
              aria-label={drawerOpen ? 'Fechar navegação' : 'Abrir navegação'}
              aria-expanded={drawerOpen}
              aria-controls="mq-mobile-drawer"
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-mq-ink transition-colors duration-150 hover:bg-mq-surface-subtle lg:hidden"
            >
              {drawerOpen ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
            </button>
          </div>
        </header>

        {/* Gaveta de navegação para Mobile e Tablet (< 1024px) */}
        {drawerOpen && (
          <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Navegação estrutural">
            <button
              type="button"
              aria-label="Fechar menu sobreposto"
              onClick={() => setDrawerOpen(false)}
              className="absolute inset-0 bg-black/30 backdrop-blur-[1px]"
            />
            <div
              id="mq-mobile-drawer"
              className="relative ml-auto flex h-full w-72 max-w-[85vw] flex-col border-l border-mq-border bg-mq-surface shadow-lg"
            >
              <div className="flex h-14 items-center justify-between border-b border-mq-border px-4">
                <span className="font-display text-base font-bold tracking-tight text-mq-ink whitespace-nowrap">
                  {appName}
                </span>
                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  aria-label="Fechar navegação"
                  className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-mq-ink hover:bg-mq-surface-subtle"
                >
                  <X size={20} aria-hidden="true" />
                </button>
              </div>

              <nav className="flex flex-1 flex-col gap-1 p-4" aria-label="Navegação mobile">
                {slots.map((slot) => {
                  const isActive = slot.id === activeSlotId;
                  return (
                    <button
                      key={slot.id}
                      type="button"
                      onClick={() => handleNavigate(slot.id)}
                      aria-current={isActive ? 'page' : undefined}
                      className={`flex min-h-[44px] w-full items-center rounded-lg px-3.5 text-left text-sm font-medium transition-colors duration-150 whitespace-nowrap ${
                        isActive
                          ? 'bg-mq-surface-subtle text-mq-ink'
                          : 'text-mq-ink-muted hover:bg-mq-canvas hover:text-mq-ink'
                      }`}
                    >
                      {slot.label}
                    </button>
                  );
                })}
              </nav>

              <div className="border-t border-mq-border px-4 py-4 font-mono text-xs text-mq-ink-muted tabular-nums pb-safe">
                {BREAKPOINT_LABEL[viewport.breakpoint]} · {viewport.columns} colunas · {viewport.width}px
              </div>
            </div>
          </div>
        )}

        <main className="flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-10 pb-safe">
          <div className="mx-auto w-full max-w-[1200px]">{children}</div>
        </main>

        <footer className="border-t border-mq-border bg-mq-surface px-4 py-4 lg:px-8">
          <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-1 text-xs text-mq-ink-muted sm:flex-row sm:items-center sm:justify-between">
            <span className="font-medium text-mq-ink">{appName}</span>
            <span>React · Vite · TypeScript · Figma Tokens · Supabase</span>
          </div>
        </footer>
      </div>
    </div>
  );
}
