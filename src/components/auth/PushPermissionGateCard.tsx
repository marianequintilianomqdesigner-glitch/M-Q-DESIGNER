import {
  BellOff,
  BellRing,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Smartphone,
} from 'lucide-react';
import type { MandatoryPushGateState } from '../../hooks/useMandatoryPushGate';
import { saveIosChannelPreference } from '../../utils/iosPwaDetection';
import { IosPwaChoiceModal } from '../pwa/IosPwaChoiceModal';

interface PushPermissionGateCardProps {
  readonly gate: MandatoryPushGateState;
  readonly contextLabel?: string;
}

export function PushPermissionGateCard({
  gate,
  contextLabel = 'obrigatório para liberar o acesso',
}: PushPermissionGateCardProps) {
  const isMobileUa =
    typeof navigator !== 'undefined' &&
    /android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent || '');

  const pulseClasses = gate.pulseHighlight
    ? 'animate-pulse ring-2 ring-[#D4AF55]/80 border-[#D4AF55] bg-[#D4AF55]/10'
    : '';

  if (gate.status === 'ready') {
    if (!gate.showActivatedNotice) {
      return null;
    }
    return (
      <div
        data-testid="push-gate-card"
        data-push-status="ready"
        data-fading={gate.activatedNoticeFading ? 'true' : 'false'}
        className={`flex items-center justify-between gap-2 overflow-hidden rounded-lg border border-emerald-500/45 bg-emerald-950/30 text-[11px] text-emerald-300 transition-all duration-500 ease-out ${
          gate.activatedNoticeFading
            ? 'max-h-0 -translate-y-1 border-transparent px-3 py-0 opacity-0'
            : 'max-h-14 translate-y-0 px-3 py-2 opacity-100'
        }`}
      >
        <span className="flex min-w-0 items-center gap-1.5 font-medium">
          <CheckCircle2 size={13} className="shrink-0" aria-hidden="true" />
          <span className="truncate">
            Notificações do Robô Push PWA e Gmail ativadas
          </span>
        </span>
        <span className="shrink-0 text-[10px] font-semibold tracking-wide text-emerald-400 uppercase">
          Ativado
        </span>
      </div>
    );
  }

  return (
    <>
      <div
        data-testid="push-gate-card"
        data-push-status={gate.status}
        data-pulse-active={gate.pulseHighlight ? 'true' : 'false'}
        className={`rounded-lg border border-[#D4AF55]/50 bg-[#1C1C1C] px-3 py-2.5 transition-all duration-200 ${pulseClasses}`}
      >
        {gate.status === 'ios_safari_required' ? (
          gate.allowGmailFallback ? (
            <div className="flex flex-col gap-2">
              <div className="flex min-w-0 items-start gap-2">
                <CheckCircle2
                  size={15}
                  className="mt-0.5 shrink-0 text-emerald-400"
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold leading-snug text-[#F7F7F5]">
                    Confirmação pelo Gmail liberada no Safari do iPhone
                  </p>
                  <p className="mt-0.5 text-[10px] leading-snug text-[#B8B8B2]">
                    No Safari do iPhone, as notificações Push só ficam disponíveis após instalar o app — mas você pode confirmar seu código agora mesmo pelo Gmail sem precisar instalar nada!
                  </p>
                </div>
              </div>
              <button
                type="button"
                data-testid="push-gate-ios-guide-btn"
                onClick={() => gate.setIosGuideOpen(true)}
                className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-md border border-[#D4AF55]/50 bg-[#2A2A2A] px-3 text-[11px] font-semibold text-[#D4AF55] transition-colors hover:bg-[#D4AF55]/15 whitespace-nowrap"
              >
                <Smartphone size={12} aria-hidden="true" />
                <span>Quero instalar o app depois (ver passo a passo com desenhos)</span>
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 items-start gap-2">
                <Smartphone
                  size={15}
                  className="mt-0.5 shrink-0 text-[#D4AF55]"
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold leading-snug text-[#F7F7F5]">
                    iPhone: adicione à Tela de Início para receber Push
                  </p>
                  <p className="text-[10px] leading-snug text-[#B8B8B2]">
                    No Safari iOS, instale o app em 3 passos rápidos para ativar o Robô Push PWA e Gmail.
                  </p>
                </div>
              </div>
              <button
                type="button"
                data-testid="push-gate-ios-guide-btn"
                onClick={() => gate.setIosGuideOpen(true)}
                className="inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md bg-[#D4AF55] px-3 text-[11px] font-semibold text-[#1C1C1C] transition-opacity hover:opacity-90 whitespace-nowrap"
              >
                <span>Ver guia (3 passos)</span>
              </button>
            </div>
          )
        ) : gate.status === 'denied' ? (
          <div className="flex flex-col gap-2">
            <div className="flex min-w-0 items-start gap-2">
              <BellOff
                size={15}
                className="mt-0.5 shrink-0 text-amber-400"
                aria-hidden="true"
              />
              <div className="min-w-0">
                <p className="text-[11px] font-semibold text-amber-200">
                  Notificações bloqueadas no navegador
                </p>
                <p className="mt-0.5 text-[10px] leading-snug text-[#B8B8B2]">
                  {isMobileUa
                    ? 'Toque no ícone de cadeado ou configurações do site na barra do navegador, altere Notificações para Permitir e toque abaixo.'
                    : 'Clique no ícone de cadeado ao lado do endereço do site, altere Notificações para Permitir e valide abaixo.'}
                </p>
              </div>
            </div>
            <div className="flex flex-col gap-1.5 sm:flex-row">
              <button
                type="button"
                data-testid="push-gate-recheck-btn"
                onClick={() => {
                  void gate.refreshStatus();
                }}
                className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-md border border-[#D4AF55]/65 bg-[#2A2A2A] px-3 text-[11px] font-semibold text-[#D4AF55] transition-colors hover:bg-[#D4AF55]/15 whitespace-nowrap"
              >
                <RefreshCw size={12} aria-hidden="true" />
                <span>Já liberei, verificar novamente</span>
              </button>
              {gate.allowGmailFallback && !gate.isGmailFallback && (
                <button
                  type="button"
                  data-testid="push-gate-denied-gmail-btn"
                  onClick={() => gate.enableDeniedGmailRescue()}
                  className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-md bg-[#D4AF55] px-3 text-[11px] font-semibold text-[#1C1C1C] transition-opacity hover:opacity-90 whitespace-nowrap"
                >
                  <span>Confirmar código pelo Gmail</span>
                </button>
              )}
            </div>
          </div>
        ) : gate.status === 'unsupported' ? (
          <div className="flex items-start gap-2">
            <CheckCircle2
              size={15}
              className="mt-0.5 shrink-0 text-emerald-400"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <p className="text-[11px] font-semibold text-[#F7F7F5]">
                {gate.allowGmailFallback
                  ? 'Confirmação direta pelo Gmail disponível'
                  : 'Navegador sem suporte a Push PWA'}
              </p>
              <p className="text-[10px] leading-snug text-[#B8B8B2]">
                {gate.allowGmailFallback
                  ? 'Este navegador não suporta Push, mas seu código de acesso será enviado normalmente pelo Gmail sem precisar instalar o app.'
                  : 'Abra o sistema no Google Chrome, Edge ou Safari instalado como aplicativo para liberar o Push.'}
              </p>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-start gap-2">
              <BellRing
                size={15}
                className="mt-0.5 shrink-0 text-[#D4AF55]"
                aria-hidden="true"
              />
              <div className="min-w-0">
                <p className="text-[11px] font-semibold leading-snug text-[#F7F7F5]">
                  Permita notificações direto neste navegador (sem baixar app)
                </p>
                <p className="mt-0.5 text-[10px] leading-snug text-[#B8B8B2]">
                  Funciona direto no Chrome, Safari, Edge ou Firefox · {contextLabel}
                </p>
              </div>
            </div>
            <button
              type="button"
              data-testid="push-gate-activate-btn"
              disabled={gate.isRequesting || gate.isChecking}
              onClick={() => {
                void gate.activatePush();
              }}
              className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md bg-[#D4AF55] px-3 text-[11px] font-semibold text-[#1C1C1C] transition-opacity hover:opacity-90 disabled:opacity-60 whitespace-nowrap"
            >
              {gate.isRequesting || gate.isChecking ? (
                <Loader2 size={12} className="animate-spin" aria-hidden="true" />
              ) : (
                <BellRing size={12} aria-hidden="true" />
              )}
              <span>
                {gate.isRequesting
                  ? 'Ativando...'
                  : gate.isChecking
                    ? 'Verificando...'
                    : 'Permitir Notificações no Navegador'}
              </span>
            </button>
          </div>
        )}
      </div>

      <IosPwaChoiceModal
        open={gate.iosGuideOpen}
        initialStep="guide"
        onClose={() => gate.setIosGuideOpen(false)}
        onChooseChannel={async (channel) => {
          await saveIosChannelPreference(channel);
        }}
      />
    </>
  );
}
