import { Loader2 } from 'lucide-react';
import { BrandLogo } from './BrandLogo';

interface BrandBootGateProps {
  readonly label?: string;
}

/**
 * Tela de transição neutra com a marca oficial exibida exclusivamente enquanto
 * a sessão autenticada e o perfil real estão sendo validados no boot.
 * Nunca exibe botões de visitante, Vitrine Pública ou tela de login.
 */
export function BrandBootGate({ label = 'Carregando...' }: BrandBootGateProps) {
  return (
    <div
      data-testid="auth-boot-gate"
      aria-busy="true"
      aria-label={label}
      className="flex h-full w-full flex-col items-center justify-center gap-4 overflow-hidden bg-mq-black px-6 text-mq-white"
    >
      <BrandLogo size="lg" />
      <div className="flex items-center gap-2 text-xs font-medium text-mq-muted">
        <Loader2
          size={14}
          className="animate-spin text-mq-gold"
          aria-hidden="true"
        />
        <span>{label}</span>
      </div>
    </div>
  );
}
