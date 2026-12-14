import { useCallback, useEffect, useState } from 'react';
import {
  ArrowUpRight,
  CheckCircle2,
  Loader2,
  LogOut,
  MessageCircle,
  Phone,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { BrandLogo } from '../brand/BrandLogo';
import {
  fetchMyWhatsappVerificationStatus,
  requestWhatsappVerificationCode,
  updateMyUnverifiedPhone,
  type WhatsappVerificationCodeResult,
  type WhatsappVerificationStatus,
} from '../../services/whatsappVerificationService';

interface WhatsappFirstLoginGateProps {
  readonly fullName?: string;
  readonly onVerified: () => void;
  readonly onSignOut: () => void;
}

function onlyDigits(value: string): string {
  return value.replace(/\D/g, '');
}

function formatPhoneDigits(value: string): string {
  const digits = onlyDigits(value);
  if (digits.length === 13) {
    return `+${digits.slice(0, 2)} (${digits.slice(2, 4)}) ${digits.slice(4, 9)}-${digits.slice(9)}`;
  }
  if (digits.length === 12) {
    return `+${digits.slice(0, 2)} (${digits.slice(2, 4)}) ${digits.slice(4, 8)}-${digits.slice(8)}`;
  }
  if (digits.length === 11) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
  }
  if (digits.length === 10) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  }
  return digits;
}

/**
 * Tela obrigatória de confirmação de WhatsApp no primeiro login.
 *
 * Fluxo gratuito (`free_assisted`):
 * 1. A cliente confere ou corrige o número.
 * 2. O app gera o código no servidor (`service_role`).
 * 3. A cliente envia o código ao WhatsApp do estúdio pelo próprio número.
 * 4. A administração confirma no painel e o acesso é liberado.
 */
export function WhatsappFirstLoginGate({
  fullName,
  onVerified,
  onSignOut,
}: WhatsappFirstLoginGateProps) {
  const [status, setStatus] = useState<WhatsappVerificationStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [phone, setPhone] = useState('');
  const [saving, setSaving] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [code, setCode] = useState<WhatsappVerificationCodeResult | null>(null);
  const [cooldown, setCooldown] = useState(0);

  const load = useCallback(async () => {
    try {
      const next = await fetchMyWhatsappVerificationStatus();
      setStatus(next);
      if (next?.phone) {
        setPhone((prev) => prev || formatPhoneDigits(next.phone));
      }
      if (next && !next.requiresVerification) {
        onVerified();
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível ler o status agora.',
      );
    } finally {
      setLoading(false);
    }
  }, [onVerified]);

  useEffect(() => {
    void load();
  }, [load]);

  // Contagem do intervalo mínimo entre pedidos de código.
  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const timer = window.setInterval(() => {
      setCooldown((value) => (value <= 1 ? 0 : value - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldown]);

  // Verifica de tempos em tempos se a administração já confirmou.
  useEffect(() => {
    const timer = window.setInterval(() => {
      void load();
    }, 15000);
    return () => window.clearInterval(timer);
  }, [load]);

  const phoneDigits = onlyDigits(phone);
  const phoneIsValid = phoneDigits.length >= 10 && phoneDigits.length <= 15;
  const savedPhoneDigits = status?.phone ?? '';
  const phoneChanged = phoneDigits !== savedPhoneDigits;

  const handleSavePhone = async () => {
    setError(null);
    setNotice(null);

    if (!phoneIsValid) {
      setError('Informe o WhatsApp com DDI e DDD (10 a 15 dígitos).');
      return;
    }

    setSaving(true);
    try {
      const result = await updateMyUnverifiedPhone(phoneDigits);
      if (!result.ok) {
        setError(result.error ?? 'Não foi possível salvar o número.');
        return;
      }

      setPhone(formatPhoneDigits(phoneDigits));
      setCode(null);
      setNotice('Número salvo. Agora gere o código de confirmação.');
      await load();
    } finally {
      setSaving(false);
    }
  };

  const handleRequestCode = async () => {
    setError(null);
    setNotice(null);

    if (phoneChanged) {
      setError('Salve o número antes de gerar o código.');
      return;
    }

    setRequesting(true);
    try {
      const response = await requestWhatsappVerificationCode();

      if (!response.ok || !response.result) {
        if (response.retryAfterSeconds && response.retryAfterSeconds > 0) {
          setCooldown(response.retryAfterSeconds);
        }
        setError(response.error ?? 'Não foi possível gerar o código.');
        return;
      }

      setCode(response.result);
      setCooldown(60);
      setNotice(response.result.message);
    } finally {
      setRequesting(false);
    }
  };

  const handleRefresh = () => {
    setError(null);
    setNotice(null);
    void load();
  };

  return (
    <div
      data-testid="whatsapp-first-login-gate"
      className="flex h-full w-full flex-col overflow-y-auto bg-mq-black text-mq-white"
    >
      <header className="flex h-[56px] shrink-0 items-center gap-2.5 border-b border-mq-border bg-mq-charcoal px-4 lg:h-[60px] lg:px-6">
        <BrandLogo size="sm" />
        <span className="truncate font-display text-base font-semibold tracking-wide">
          Mariane Quintiliano
        </span>
      </header>

      <main className="flex flex-1 items-start justify-center px-4 py-6">
        <section className="w-full max-w-md rounded-2xl border border-mq-border bg-mq-charcoal p-5 shadow-2xl">
          <div className="mb-4 flex items-start gap-3">
            <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-mq-gold/50 bg-mq-black text-mq-gold">
              <ShieldCheck size={20} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h1 className="font-display text-lg font-semibold text-mq-white">
                Confirme seu WhatsApp
              </h1>
              <p className="mt-1 text-xs leading-relaxed text-mq-muted">
                {fullName ? `${fullName}, ` : ''}
                para liberar seu acesso, confirme o número que recebe os avisos
                do estúdio.
              </p>
            </div>
          </div>

          {loading ? (
            <div className="flex items-center gap-2 py-8 text-sm text-mq-muted">
              <Loader2 size={16} className="animate-spin" aria-hidden="true" />
              <span>Carregando seu status...</span>
            </div>
          ) : (
            <>
              <label
                htmlFor="whatsapp-gate-phone"
                className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-mq-muted"
              >
                WhatsApp com DDI e DDD
              </label>
              <div className="flex items-center gap-2 rounded-xl border border-mq-border bg-mq-black px-3">
                <Phone size={15} className="text-mq-muted" aria-hidden="true" />
                <input
                  id="whatsapp-gate-phone"
                  inputMode="tel"
                  autoComplete="tel"
                  value={phone}
                  onChange={(event) => {
                    setPhone(event.target.value);
                    setCode(null);
                  }}
                  placeholder="+55 (69) 99999-9999"
                  className="h-11 min-w-0 flex-1 bg-transparent text-sm text-mq-white outline-none placeholder:text-mq-muted/70"
                />
              </div>

              {phoneChanged && (
                <button
                  type="button"
                  onClick={() => void handleSavePhone()}
                  disabled={saving || !phoneIsValid}
                  className="mt-2 inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl border border-mq-gold/60 bg-mq-black text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {saving ? (
                    <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <CheckCircle2 size={14} aria-hidden="true" />
                  )}
                  <span>Salvar este número</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => void handleRequestCode()}
                disabled={requesting || cooldown > 0 || phoneChanged}
                className="mt-3 inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-mq-gold text-sm font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {requesting ? (
                  <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                ) : (
                  <MessageCircle size={16} aria-hidden="true" />
                )}
                <span>
                  {cooldown > 0
                    ? `Aguarde ${cooldown}s para novo código`
                    : 'Gerar código de confirmação'}
                </span>
              </button>

              {code && (
                <div className="mt-4 rounded-xl border border-mq-gold/40 bg-mq-black p-3">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-mq-muted">
                    Seu código
                  </p>
                  <p className="mt-1 font-display text-2xl font-bold tracking-[0.3em] text-mq-gold">
                    {code.code}
                  </p>
                  <p className="mt-2 text-[11px] leading-relaxed text-mq-muted">
                    Envie este código pelo seu WhatsApp para o número do estúdio.
                    A confirmação é feita pela administração.
                  </p>
                  {code.studioWhatsappUrl && (
                    <a
                      href={code.studioWhatsappUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-3 inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-lg border border-mq-gold/60 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black"
                    >
                      <ArrowUpRight size={14} aria-hidden="true" />
                      <span>Abrir WhatsApp do estúdio</span>
                    </a>
                  )}
                  <p className="mt-2 text-[10px] text-mq-muted">
                    O código expira em {code.expiresInMinutes} minutos.
                  </p>
                </div>
              )}

              {error && (
                <p
                  role="alert"
                  className="mt-3 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200"
                >
                  {error}
                </p>
              )}

              {notice && !error && (
                <p
                  role="status"
                  className="mt-3 rounded-lg border border-mq-gold/40 bg-mq-gold/10 px-3 py-2 text-xs text-mq-gold"
                >
                  {notice}
                </p>
              )}

              <button
                type="button"
                onClick={handleRefresh}
                className="mt-4 inline-flex min-h-[36px] w-full items-center justify-center gap-2 rounded-lg border border-mq-border text-xs font-medium text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-gold"
              >
                <RefreshCw size={13} aria-hidden="true" />
                <span>Já confirmei — atualizar status</span>
              </button>

              <p className="mt-3 text-[10px] leading-relaxed text-mq-muted">
                Seu número é usado só para avisos do atendimento. Nenhum código é
                exibido para outras pessoas. Saiba mais na Política de
                Privacidade (LGPD).
              </p>

              <button
                type="button"
                onClick={onSignOut}
                className="mt-4 inline-flex items-center gap-1.5 text-[11px] font-medium text-mq-muted transition-colors hover:text-mq-gold"
              >
                <LogOut size={12} aria-hidden="true" />
                <span>Sair desta conta</span>
              </button>
            </>
          )}
        </section>
      </main>
    </div>
  );
}
