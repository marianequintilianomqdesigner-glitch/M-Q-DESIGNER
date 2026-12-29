import { useEffect } from 'react';
import type { IosPreferredChannel } from '../../utils/iosPwaDetection';
import { PwaInstallHelpModal } from '../PwaInstallHelpModal';

interface IosPwaChoiceModalProps {
  readonly open: boolean;
  readonly initialStep?: 'choice' | 'guide';
  readonly onClose: () => void;
  readonly onChooseChannel: (channel: IosPreferredChannel) => Promise<void> | void;
}

/**
 * Wrapper compatível que apresenta diretamente o guia ilustrado em 4 passos SVG
 * para iPhone (Safari) sem qualquer opção de fallback por Gmail.
 */
export function IosPwaChoiceModal({
  open,
  onClose,
  onChooseChannel,
}: IosPwaChoiceModalProps) {
  useEffect(() => {
    if (open) {
      void Promise.resolve(onChooseChannel('pwa_push')).catch(() => undefined);
    }
  }, [open, onChooseChannel]);

  return (
    <PwaInstallHelpModal
      open={open}
      initialTab="iphone"
      requirePushNotice
      onClose={onClose}
    />
  );
}
