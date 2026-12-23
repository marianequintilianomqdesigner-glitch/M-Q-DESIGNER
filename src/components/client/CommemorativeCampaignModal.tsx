import { useEffect, useRef, useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import {
  dismissCommemorativeCampaign,
  fetchActiveCommemorativeCampaign,
  type CommemorativeCampaignDisplay,
} from '../../services/commemorativeService';
import { formatDateBR } from '../../utils/scheduling';

const SPARKLES = [
  { left: '8%', top: '18%', size: 5, delay: '0s' },
  { left: '18%', top: '62%', size: 3, delay: '0.7s' },
  { left: '27%', top: '30%', size: 4, delay: '1.2s' },
  { left: '38%', top: '74%', size: 3, delay: '0.3s' },
  { left: '46%', top: '14%', size: 5, delay: '1.6s' },
  { left: '55%', top: '58%', size: 3, delay: '0.9s' },
  { left: '63%', top: '26%', size: 4, delay: '0.2s' },
  { left: '71%', top: '70%', size: 3, delay: '1.4s' },
  { left: '79%', top: '20%', size: 5, delay: '0.5s' },
  { left: '86%', top: '52%', size: 3, delay: '1.1s' },
  { left: '92%', top: '80%', size: 4, delay: '0.8s' },
  { left: '13%', top: '85%', size: 3, delay: '1.8s' },
  { left: '33%', top: '48%', size: 3, delay: '0.4s' },
  { left: '68%', top: '44%', size: 3, delay: '1.9s' },
  { left: '88%', top: '8%', size: 3, delay: '0.6s' },
  { left: '50%', top: '86%', size: 4, delay: '1.3s' },
];

function presetBackground(presetId: string): string {
  switch (presetId) {
    case 'natal_ouro_neve':
      return 'linear-gradient(160deg, #0b1e3a 0%, #16355e 55%, #274b73 100%)';
    case 'ano_novo_fogos_dourados':
      return 'linear-gradient(160deg, #14100a 0%, #2b2110 55%, #3a2d12 100%)';
    case 'natal_ano_novo_gala':
    default:
      return 'linear-gradient(160deg, #3d0a12 0%, #6b1220 52%, #7d6414 100%)';
  }
}

function sessionClosedKey(campaignId: string): string {
  return `mq-comm-closed:${campaignId}`;
}

/**
 * Apresentação de data comemorativa no portal da cliente.
 * Busca a campanha ativa dela (a RPC ja exclui as dispensadas de forma
 * permanente). Fechar esconde apenas nesta sessão; "Não ver novamente"
 * grava a dispensa definitiva no servidor, em qualquer dispositivo.
 */
export function CommemorativeCampaignModal() {
  const [campaign, setCampaign] = useState<CommemorativeCampaignDisplay | null>(
    null,
  );
  const [visible, setVisible] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const startedRef = useRef(false);

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    let cancelled = false;
    void fetchActiveCommemorativeCampaign()
      .then((found) => {
        if (cancelled || !found) return;
        try {
          if (
            window.sessionStorage.getItem(sessionClosedKey(found.id)) === '1'
          ) {
            return;
          }
        } catch {
          // sessionStorage indisponível: apenas exibe a apresentação.
        }
        setCampaign(found);
        setVisible(true);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  if (!campaign || !visible) return null;

  const handleCloseForNow = () => {
    try {
      window.sessionStorage.setItem(sessionClosedKey(campaign.id), '1');
    } catch {
      // sem efeito colateral
    }
    setVisible(false);
  };

  const handleDismissPermanently = async () => {
    if (dismissing) return;
    setDismissing(true);
    await dismissCommemorativeCampaign(campaign.id).catch(() => false);
    setVisible(false);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={campaign.title}
      className="fixed inset-0 z-[90] flex items-end justify-center bg-black/70 p-4 backdrop-blur-sm sm:items-center"
    >
      <div className="w-full max-w-md overflow-hidden rounded-2xl border border-mq-gold/40 bg-mq-charcoal shadow-2xl">
        <div className="relative h-52 w-full overflow-hidden sm:h-60">
          {campaign.custom_video_url ? (
            <video
              className="h-full w-full object-cover"
              src={campaign.custom_video_url}
              autoPlay
              muted
              loop
              playsInline
            />
          ) : (
            <div
              className="relative h-full w-full"
              style={{ background: presetBackground(campaign.video_preset_id) }}
              aria-hidden="true"
            >
              {SPARKLES.map((sparkle, index) => (
                <span
                  key={index}
                  className="absolute rounded-full bg-amber-200 shadow-[0_0_10px_2px_rgba(253,230,138,0.85)] animate-pulse"
                  style={{
                    left: sparkle.left,
                    top: sparkle.top,
                    width: sparkle.size,
                    height: sparkle.size,
                    animationDelay: sparkle.delay,
                  }}
                />
              ))}
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center">
                <Sparkles size={34} className="text-mq-gold" />
                <p className="font-display text-lg font-semibold text-white sm:text-xl">
                  {campaign.title}
                </p>
              </div>
            </div>
          )}
          <button
            type="button"
            onClick={handleCloseForNow}
            aria-label="Fechar por agora"
            className="absolute top-2.5 right-2.5 inline-flex h-8 w-8 items-center justify-center rounded-full bg-black/55 text-white transition-colors hover:bg-black/75"
          >
            <X size={16} />
          </button>
        </div>

        <div className="px-5 py-4">
          <p className="text-center text-sm leading-relaxed text-mq-white/90">
            {campaign.message}
          </p>
          {campaign.starts_at && campaign.ends_at ? (
            <p className="mt-2 text-center text-[11px] text-mq-muted">
              {formatDateBR(campaign.starts_at)} até{' '}
              {formatDateBR(campaign.ends_at)}
            </p>
          ) : null}

          <div className="mt-4 flex flex-col gap-2">
            <button
              type="button"
              onClick={() => void handleDismissPermanently()}
              disabled={dismissing}
              className="inline-flex h-10 items-center justify-center rounded-xl bg-mq-gold px-4 text-sm font-semibold text-mq-black transition-opacity disabled:opacity-60"
            >
              Não ver novamente
            </button>
            <button
              type="button"
              onClick={handleCloseForNow}
              className="inline-flex h-9 items-center justify-center rounded-xl border border-mq-border px-4 text-xs font-semibold text-mq-muted transition-colors hover:border-mq-gold/50 hover:text-mq-white"
            >
              Fechar por agora
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
