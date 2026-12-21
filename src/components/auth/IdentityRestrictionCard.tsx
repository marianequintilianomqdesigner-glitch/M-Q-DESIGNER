import {
  Ban,
  Clock,
  Instagram,
  LogIn,
  MessageCircle,
  ShieldAlert,
  UserCheck,
} from 'lucide-react';
import type { IdentityAccessResult } from '../../services/moderationService';
import { formatManausDateTimeBR } from '../../utils/archivesNotifications';
import {
  buildWhatsappUrl,
  resolveInstagramDirectHref,
  resolveStudioWhatsappPhone,
  STUDIO_OFFICIAL_INSTAGRAM_HANDLE,
  STUDIO_OFFICIAL_WHATSAPP_DISPLAY,
} from '../../utils/whatsapp';

interface IdentityRestrictionCardProps {
  readonly restriction: IdentityAccessResult;
  readonly onSwitchToLogin?: () => void;
  readonly onDismiss?: () => void;
}

/**
 * Cartão educado e claro exibido em Login/Cadastro quando há bloqueio temporário,
 * bloqueio indeterminado, banimento definitivo ou conta já cadastrada.
 */
export function IdentityRestrictionCard({
  restriction,
  onSwitchToLogin,
  onDismiss,
}: IdentityRestrictionCardProps) {
  const { status } = restriction;
  if (status === 'ok') return null;

  const whatsappNumber = resolveStudioWhatsappPhone(restriction.studioWhatsapp);
  const whatsappHref =
    buildWhatsappUrl(
      whatsappNumber,
      'Olá, equipe Mariane Quintiliano! Gostaria de verificar a situação da minha conta no aplicativo.',
    ) ?? 'https://wa.me/5569993626777';

  const instagramHandle = (
    restriction.studioInstagram || STUDIO_OFFICIAL_INSTAGRAM_HANDLE
  ).replace(/^@/, '');
  const instagramHref = resolveInstagramDirectHref(instagramHandle, 'studio');

  const isBanned = status === 'banned';
  const isTemp = status === 'blocked_temporary';
  const isIndefinite = status === 'blocked_indefinite';
  const isExists = status === 'already_exists';

  const borderTone = isBanned
    ? 'border-red-400/55 bg-red-950/30'
    : isExists
      ? 'border-mq-gold/55 bg-mq-gold/10'
      : 'border-amber-400/55 bg-amber-950/30';

  const title = isBanned
    ? 'Acesso encerrado definitivamente'
    : isTemp
      ? 'Conta temporariamente suspensa'
      : isIndefinite
        ? 'Conta bloqueada em análise'
        : 'Cadastro já existente';

  return (
    <div
      role="alert"
      data-testid={`identity-restriction-${status}`}
      className={`space-y-3 rounded-xl border p-4 text-xs leading-relaxed text-mq-white ${borderTone}`}
    >
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/15 bg-mq-black/70">
          {isBanned ? (
            <Ban size={16} className="text-red-300" aria-hidden="true" />
          ) : isTemp ? (
            <Clock size={16} className="text-amber-300" aria-hidden="true" />
          ) : isIndefinite ? (
            <ShieldAlert size={16} className="text-amber-300" aria-hidden="true" />
          ) : (
            <UserCheck size={16} className="text-mq-gold" aria-hidden="true" />
          )}
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          <h3 className="text-sm font-semibold text-mq-white">{title}</h3>

          {isTemp && (
            <p className="text-mq-white/90">
              Seu acesso foi suspenso temporariamente e será liberado
              automaticamente em{' '}
              <strong className="font-mono text-mq-gold">
                {formatManausDateTimeBR(restriction.blockedUntil)}
              </strong>
              {restriction.remainingDays
                ? ` (restam ${restriction.remainingDays} dia(s))`
                : ''}
              .
            </p>
          )}

          {restriction.respectfulMessage && (
            <p className="text-mq-white/80">{restriction.respectfulMessage}</p>
          )}

          {!restriction.respectfulMessage && restriction.reason && (
            <p className="text-mq-white/80">
              Motivo informado pelo estúdio: {restriction.reason}
            </p>
          )}

          {isIndefinite && (
            <p className="text-mq-white/90">
              Sua conta está temporariamente bloqueada enquanto nossa equipe
              realiza uma análise. Caso deseje esclarecimentos, fale diretamente
              pelos canais oficiais do estúdio abaixo.
            </p>
          )}

          {isBanned && (
            <p className="text-mq-white/90">
              Esta identidade foi banida definitivamente da plataforma. Em
              conformidade com a LGPD, todos os dados pessoais, agendamentos,
              recibos e mensagens foram apagados de forma irreversível,
              mantendo-se apenas um identificador criptográfico de proteção.
            </p>
          )}

          {isExists && (
            <p className="text-mq-white/90">
              Já existe uma conta cadastrada com{' '}
              {restriction.matchedFields?.length
                ? `os dados informados (${restriction.matchedFields.join(', ')})`
                : 'estes dados'}
              . Faça login para acessar seus agendamentos ou recupere sua senha.
            </p>
          )}
        </div>
      </div>

      {restriction.clauseCode && (
        <div className="rounded-lg border border-mq-border bg-mq-black/80 px-3 py-2">
          <p className="text-[11px] font-semibold text-mq-gold">
            Cláusula {restriction.clauseCode}
            {restriction.clauseTitle ? ` — ${restriction.clauseTitle}` : ''}
          </p>
          {restriction.clauseSummary && (
            <p className="mt-0.5 text-[11px] text-mq-muted">
              {restriction.clauseSummary}
            </p>
          )}
        </div>
      )}

      {isIndefinite && (
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <a
            href={whatsappHref}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="restriction-whatsapp-btn"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-500 px-3 text-xs font-bold text-mq-black hover:opacity-90"
          >
            <MessageCircle size={14} aria-hidden="true" />
            <span>WhatsApp {STUDIO_OFFICIAL_WHATSAPP_DISPLAY}</span>
          </a>
          <a
            href={instagramHref}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="restriction-instagram-btn"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-mq-gold/60 bg-mq-black px-3 text-xs font-semibold text-mq-gold hover:bg-mq-gold hover:text-mq-black"
          >
            <Instagram size={14} aria-hidden="true" />
            <span>Instagram @{instagramHandle}</span>
          </a>
        </div>
      )}

      {(isExists && onSwitchToLogin) || onDismiss ? (
        <div className="flex flex-wrap items-center justify-end gap-2 pt-0.5">
          {isExists && onSwitchToLogin && (
            <button
              type="button"
              onClick={onSwitchToLogin}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-bold text-mq-black hover:opacity-90"
            >
              <LogIn size={13} aria-hidden="true" />
              <span>Ir para Entrar</span>
            </button>
          )}
          {onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              className="inline-flex h-9 items-center rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-semibold text-mq-muted hover:text-mq-white"
            >
              Fechar aviso
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
}
