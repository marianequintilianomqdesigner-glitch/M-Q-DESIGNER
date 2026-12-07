import { useState } from 'react';
import { Calendar, LogIn, LogOut, ShieldCheck, Sparkles, User } from 'lucide-react';
import type { AuthenticatedClientSummary } from '../../layouts/MobileShell';
import type { AppNavId } from '../../types/layout';
import { maskCpfDisplay, maskPhoneDisplay } from '../../utils/validators';
import {
  FALLBACK_LGPD_TERMS,
  TermsModal,
  type ActiveTermsVersion,
} from '../auth/TermsModal';
import { BrandLogo } from '../brand/BrandLogo';

interface CleanModuleCanvasProps {
  readonly activeSlotId: AppNavId;
  readonly user: AuthenticatedClientSummary | null;
  readonly terms: ActiveTermsVersion;
  readonly termsLoading: boolean;
  readonly onOpenAuth: (initialTab?: 'login' | 'signup') => void;
  readonly onSignOut: () => void;
}

export function CleanModuleCanvas({
  activeSlotId,
  user,
  terms,
  termsLoading,
  onOpenAuth,
  onSignOut,
}: CleanModuleCanvasProps) {
  const [termsModalOpen, setTermsModalOpen] = useState(false);

  // Tela Início: limpa, elegante, sem dados de sistema ou fictícios e sem rolagem
  if (activeSlotId === 'inicio') {
    return (
      <div className="flex h-full min-h-0 flex-1 flex-col items-center justify-center overflow-hidden px-6 text-center">
        <BrandLogo size="xl" />

        <h1 className="mt-6 text-3xl font-semibold tracking-wide text-mq-white sm:text-4xl">
          Mariane Quintiliano
        </h1>
        <p className="mt-1.5 text-xs font-medium tracking-[0.26em] text-mq-gold uppercase">
          Nail Designer
        </p>

        <div className="mt-8 flex flex-col items-center gap-3 sm:flex-row">
          {user ? (
            <p className="text-sm text-mq-muted">
              Bem-vinda, <span className="font-medium text-mq-white">{user.fullName}</span>.
            </p>
          ) : (
            <>
              <button
                type="button"
                onClick={() => onOpenAuth('login')}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-mq-gold px-7 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 whitespace-nowrap shrink-0"
              >
                <LogIn size={16} aria-hidden="true" />
                <span>Entrar</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenAuth('signup')}
                className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-mq-gold/50 px-7 text-sm font-semibold text-mq-gold transition-colors duration-150 hover:bg-mq-gold/10 whitespace-nowrap shrink-0"
              >
                Criar conta
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  // Tela Serviços: limpa, pronta para receber o catálogo na próxima etapa
  if (activeSlotId === 'servicos') {
    return (
      <div className="flex h-full min-h-0 flex-1 flex-col items-center justify-center overflow-hidden px-6 text-center">
        <span className="flex h-12 w-12 items-center justify-center rounded-full border border-mq-gold/40 bg-mq-charcoal text-mq-gold">
          <Sparkles size={20} aria-hidden="true" />
        </span>
        <h1 className="mt-4 text-2xl font-semibold text-mq-white sm:text-3xl">
          Serviços
        </h1>
        <p className="mt-2 max-w-sm text-sm leading-relaxed text-mq-muted">
          Em breve você poderá explorar o catálogo completo de serviços do estúdio aqui.
        </p>
      </div>
    );
  }

  // Tela Agendar: limpa, pronta para receber a agenda na próxima etapa
  if (activeSlotId === 'agendar') {
    return (
      <div className="flex h-full min-h-0 flex-1 flex-col items-center justify-center overflow-hidden px-6 text-center">
        <span className="flex h-12 w-12 items-center justify-center rounded-full border border-mq-gold/40 bg-mq-charcoal text-mq-gold">
          <Calendar size={20} aria-hidden="true" />
        </span>
        <h1 className="mt-4 text-2xl font-semibold text-mq-white sm:text-3xl">
          Agendar
        </h1>
        <p className="mt-2 max-w-sm text-sm leading-relaxed text-mq-muted">
          Em breve você poderá escolher data, turno e horário disponível para seu atendimento.
        </p>
      </div>
    );
  }

  // Tela Perfil: quando não autenticada, convida com leveza para a tela dedicada de Login/Cadastro
  if (!user) {
    return (
      <div className="flex h-full min-h-0 flex-1 flex-col items-center justify-center overflow-hidden px-6 text-center">
        <span className="flex h-12 w-12 items-center justify-center rounded-full border border-mq-gold/40 bg-mq-charcoal text-mq-gold">
          <User size={20} aria-hidden="true" />
        </span>
        <h1 className="mt-4 text-2xl font-semibold text-mq-white sm:text-3xl">
          Perfil
        </h1>
        <p className="mt-2 max-w-sm text-sm leading-relaxed text-mq-muted">
          Acesse sua conta para consultar seus dados cadastrais e preferências.
        </p>
        <div className="mt-6 flex flex-col items-center gap-3 sm:flex-row">
          <button
            type="button"
            onClick={() => onOpenAuth('login')}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-mq-gold px-6 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 whitespace-nowrap shrink-0"
          >
            <LogIn size={16} aria-hidden="true" />
            <span>Entrar</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenAuth('signup')}
            className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-mq-gold/50 px-6 text-sm font-semibold text-mq-gold transition-colors duration-150 hover:bg-mq-gold/10 whitespace-nowrap shrink-0"
          >
            Criar conta
          </button>
        </div>
      </div>
    );
  }

  // Tela Perfil (Cliente Autenticada): limpa, compacta, sem rolagem
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col items-center justify-center overflow-hidden px-4 py-4 sm:px-6">
      <div className="w-full max-w-xl rounded-xl border border-mq-border bg-mq-charcoal p-5 sm:p-6">
        <div className="flex items-center justify-between gap-3 border-b border-mq-border pb-4">
          <div className="min-w-0">
            <p className="text-xs font-medium text-mq-gold">Minha Conta</p>
            <h1 className="mt-0.5 truncate text-2xl font-semibold text-mq-white">
              {user.fullName}
            </h1>
          </div>

          <button
            type="button"
            onClick={onSignOut}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-mq-border bg-mq-black px-4 text-xs font-semibold text-mq-white transition-colors duration-150 hover:border-mq-gold/60 hover:text-mq-gold whitespace-nowrap shrink-0"
          >
            <LogOut size={15} aria-hidden="true" />
            <span>Sair</span>
          </button>
        </div>

        <dl className="mt-4 divide-y divide-mq-border text-sm">
          <div className="flex items-center justify-between gap-4 py-3">
            <dt className="text-mq-muted">E-mail</dt>
            <dd className="truncate font-mono text-xs text-mq-white">
              {user.email}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-4 py-3">
            <dt className="text-mq-muted">CPF</dt>
            <dd className="font-mono text-xs text-mq-gold tabular-nums">
              {user.cpf ? maskCpfDisplay(user.cpf) : 'Cadastrado'}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-4 py-3">
            <dt className="text-mq-muted">Telefone</dt>
            <dd className="font-mono text-xs text-mq-white tabular-nums">
              {user.phone ? maskPhoneDisplay(user.phone) : 'Cadastrado'}
            </dd>
          </div>
        </dl>

        <div className="mt-5 flex justify-end">
          <button
            type="button"
            onClick={() => setTermsModalOpen(true)}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-mq-gold/50 px-4 text-xs font-semibold text-mq-gold transition-colors duration-150 hover:bg-mq-gold/10 whitespace-nowrap"
          >
            <ShieldCheck size={15} aria-hidden="true" />
            <span>Termos de Privacidade (LGPD)</span>
          </button>
        </div>
      </div>

      <TermsModal
        isOpen={termsModalOpen}
        terms={terms ?? FALLBACK_LGPD_TERMS}
        loading={termsLoading}
        onClose={() => setTermsModalOpen(false)}
        onAccept={() => setTermsModalOpen(false)}
      />
    </div>
  );
}
