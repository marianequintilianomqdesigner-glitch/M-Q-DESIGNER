import { Component, type ErrorInfo, type ReactNode } from 'react';
import { BrandLogo } from '../brand/BrandLogo';

interface AppErrorBoundaryProps {
  readonly children: ReactNode;
}

interface AppErrorBoundaryState {
  readonly hasError: boolean;
}

/**
 * Barreira global de último recurso para impedir tela branca em qualquer falha
 * inesperada de renderização no Desktop ou Mobile, registrando os detalhes reais
 * no console para diagnóstico.
 */
export class AppErrorBoundary extends Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  public override state: AppErrorBoundaryState = { hasError: false };

  public static getDerivedStateFromError(): AppErrorBoundaryState {
    return { hasError: true };
  }

  public override componentDidCatch(error: Error, info: ErrorInfo): void {
    const currentRoute =
      typeof window !== 'undefined'
        ? `${window.location.pathname}${window.location.search}`
        : 'unknown';
    console.error('[AppErrorBoundary] Erro capturado na tela:', {
      route: currentRoute,
      name: error?.name ?? 'Error',
      message: error?.message ?? String(error),
      stack: error?.stack ?? null,
      componentStack: info?.componentStack ?? null,
    });
  }

  private readonly handleRetry = () => {
    this.setState({ hasError: false });
  };

  private readonly handleReload = () => {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  public override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        role="alert"
        data-testid="app-error-boundary"
        className="flex h-full w-full flex-col items-center justify-center overflow-hidden bg-[#1C1C1C] px-6 text-center text-[#F7F7F5]"
      >
        <BrandLogo size="lg" />
        <h1 className="mt-6 font-display text-2xl font-semibold text-[#F7F7F5]">
          Não foi possível exibir esta tela
        </h1>
        <p className="mt-2 max-w-sm text-sm leading-relaxed text-[#A3A3A0]">
          Ocorreu um imprevisto momentâneo ao carregar esta visualização. Tente
          abrir novamente ou atualizar a página.
        </p>
        <div className="mt-6 flex flex-col items-center gap-2.5 sm:flex-row">
          <button
            type="button"
            data-testid="error-boundary-retry-btn"
            onClick={this.handleRetry}
            className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-[#D4AF55] px-5 text-sm font-semibold text-[#1C1C1C] transition-opacity duration-150 hover:opacity-90"
          >
            Tentar novamente
          </button>
          <button
            type="button"
            data-testid="error-boundary-reload-btn"
            onClick={this.handleReload}
            className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-[#3A3A3A] bg-[#2A2A2A] px-5 text-sm font-semibold text-[#F7F7F5] transition-colors duration-150 hover:border-[#D4AF55]"
          >
            Recarregar página
          </button>
        </div>
      </div>
    );
  }
}
