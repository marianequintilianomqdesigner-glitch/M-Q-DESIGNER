export interface AccessCodePushSignals {
  /** Sinal enviado pelo cliente quando o navegador não implementa Web Push. */
  readonly pushSupported?: boolean;
  /** Safari no iOS não oferece Web Push no navegador, mesmo com APIs parciais. */
  readonly isIosBrowser?: boolean;
  /** User-Agent do servidor, usado como fallback para requests antigos. */
  readonly userAgent?: string;
  /** Papéis administrativos mantêm o fluxo de Push existente. */
  readonly role?: string | null;
}

/**
 * Reconhece o Safari do navegador no iOS. O iPadOS pode enviar um User-Agent
 * de desktop; nesse caso o cliente informa `isIosBrowser` explicitamente.
 */
export function isIosBrowserUserAgent(userAgent: string | undefined): boolean {
  const ua = (userAgent ?? '').toLowerCase();
  if (/iphone|ipad|ipod/.test(ua)) return true;
  return /macintosh/.test(ua) && /mobile/.test(ua);
}

/**
 * O fallback de Gmail é limitado a dispositivos sem suporte a Web Push.
 * Navegadores com Push continuam exigindo uma inscrição válida no servidor.
 * A validação de identidade e o OTP de 6 dígitos permanecem obrigatórios.
 */
export function shouldUseGmailAccessCodeFallback(
  signals: AccessCodePushSignals,
): boolean {
  if (signals.role === 'owner' || signals.role === 'admin') return false;
  // Safari no navegador iOS usa Gmail mesmo quando APIs parciais aparecem.
  // Em uma PWA iOS com Push confirmado, o sinal explícito de suporte tem
  // prioridade sobre o User-Agent, que pode ser o mesmo do Safari.
  if (signals.isIosBrowser === true) return true;
  if (signals.pushSupported === true) return false;
  return (
    signals.pushSupported === false ||
    isIosBrowserUserAgent(signals.userAgent)
  );
}
