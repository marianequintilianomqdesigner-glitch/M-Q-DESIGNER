import { formatPriceBRL } from '../utils/catalog.ts';
import { formatDateBR } from '../utils/scheduling.ts';
import { buildWhatsappUrl, resolveInstagramDirectHref } from '../utils/whatsapp.ts';
import type { GeneratedReceiptImage } from './receiptImageGenerator';

export type ThankYouServiceCategory =
  | 'manicure'
  | 'pedicure'
  | 'trancas'
  | 'cabelo'
  | 'generic';

export interface ServiceThankYouParams {
  readonly clientName: string;
  readonly serviceName: string;
  readonly serviceCategory?: string | null;
  readonly totalPaid: number;
  readonly studioName?: string;
}

export interface DeferredPaymentThankYouParams {
  readonly clientName: string;
  readonly serviceName: string;
  readonly serviceCategory?: string | null;
  readonly amountPending: number;
  readonly dueDateIso?: string | null;
  readonly studioName?: string;
}

export interface DispatchOutcome {
  readonly ok: boolean;
  readonly method: 'native_share' | 'whatsapp_link' | 'instagram_direct';
  readonly feedback: string;
  readonly url: string | null;
  readonly downloadedReceipt: boolean;
}

function normalizeText(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function detectServiceThankYouCategory(
  serviceCategory?: string | null,
  serviceName?: string | null,
): ThankYouServiceCategory {
  const combined = `${normalizeText(serviceCategory)} ${normalizeText(serviceName)}`;

  if (
    combined.includes('pedicure') ||
    combined.includes('pe ') ||
    combined.includes('pes') ||
    combined.includes('spa dos pes')
  ) {
    return 'pedicure';
  }

  if (
    combined.includes('tranca') ||
    combined.includes('braid') ||
    combined.includes('nago') ||
    combined.includes('gypsy') ||
    combined.includes('fulani') ||
    combined.includes('twist')
  ) {
    return 'trancas';
  }

  if (
    combined.includes('cabelo') ||
    combined.includes('escova') ||
    combined.includes('hidratac') ||
    combined.includes('penteado') ||
    combined.includes('progressiva') ||
    combined.includes('mechas')
  ) {
    return 'cabelo';
  }

  if (
    combined.includes('manicure') ||
    combined.includes('nail') ||
    combined.includes('unha') ||
    combined.includes('alongamento') ||
    combined.includes('fibra') ||
    combined.includes('blindagem') ||
    combined.includes('gel') ||
    combined.includes('esmaltac')
  ) {
    return 'manicure';
  }

  return 'generic';
}

function getCategoryPostCareTips(category: ThankYouServiceCategory): string {
  switch (category) {
    case 'manicure':
      return 'Dica de cuidado: use luvas ao mexer com produtos químicos e hidrate suas cutículas diariamente com óleo hidratante para manter o brilho e a durabilidade.';
    case 'pedicure':
      return 'Dica de cuidado: mantenha os pés sempre bem hidratados e secos entre os dedos, priorizando calçados confortáveis nas primeiras horas.';
    case 'trancas':
      return 'Dica de cuidado: durma com touca ou fronha de cetim e mantenha o couro cabeludo limpo e hidratado para preservar o acabamento impecável por muito mais tempo.';
    case 'cabelo':
      return 'Dica de cuidado: utilize protetor térmico sempre que usar fonte de calor e aposte na hidratação semanal para prolongar a maciez e o brilho.';
    default:
      return 'Qualquer dúvida sobre os cuidados pós-atendimento ou para agendar seu retorno, é só chamar por aqui!';
  }
}

function getFirstName(fullName: string): string {
  const first = fullName.trim().split(/\s+/)[0];
  return first || 'Cliente';
}

export function buildServiceThankYouMessage(
  params: ServiceThankYouParams,
): string {
  const firstName = getFirstName(params.clientName);
  const studio = params.studioName?.trim() || 'Mariane Quintiliano — Nail Designer';
  const category = detectServiceThankYouCategory(
    params.serviceCategory,
    params.serviceName,
  );
  const tips = getCategoryPostCareTips(category);
  const formattedPaid = formatPriceBRL(Math.max(0, Number(params.totalPaid) || 0));

  const introByCategory: Record<ThankYouServiceCategory, string> = {
    manicure: `Olá, ${firstName}! Muito obrigada pela confiança em cuidar das suas unhas no estúdio *${studio}*!`,
    pedicure: `Olá, ${firstName}! Foi um prazer cuidar dos seus pés hoje no estúdio *${studio}*!`,
    trancas: `Olá, ${firstName}! Muito obrigada por escolher o estúdio *${studio}* para fazer suas tranças!`,
    cabelo: `Olá, ${firstName}! Muito obrigada pelo carinho e pela visita de hoje no estúdio *${studio}*!`,
    generic: `Olá, ${firstName}! Muito obrigada pela sua visita hoje no estúdio *${studio}*!`,
  };

  return [
    introByCategory[category],
    '',
    `• *Serviço realizado:* ${params.serviceName}`,
    `• *Valor confirmado:* ${formattedPaid}`,
    '',
    tips,
    '',
    'Segue anexo o seu recibo oficial. Esperamos vê-la em breve!',
  ].join('\n');
}

export function buildDeferredPaymentThankYouMessage(
  params: DeferredPaymentThankYouParams,
): string {
  const firstName = getFirstName(params.clientName);
  const studio = params.studioName?.trim() || 'Mariane Quintiliano — Nail Designer';
  const category = detectServiceThankYouCategory(
    params.serviceCategory,
    params.serviceName,
  );
  const tips = getCategoryPostCareTips(category);
  const formattedPending = formatPriceBRL(
    Math.max(0, Number(params.amountPending) || 0),
  );
  const dueFormatted = params.dueDateIso
    ? formatDateBR(params.dueDateIso)
    : 'data combinada';

  return [
    `Olá, ${firstName}! Muito obrigada pelo atendimento de hoje no estúdio *${studio}*!`,
    '',
    `• *Serviço realizado:* ${params.serviceName}`,
    `• *Valor combinado:* ${formattedPending}`,
    `• *Data combinada para pagamento:* ${dueFormatted}`,
    '',
    tips,
    '',
    'Qualquer dúvida ou quando for realizar o acerto, é só nos chamar por aqui!',
  ].join('\n');
}

function triggerReceiptDownload(blob: Blob, filename: string): void {
  if (typeof document === 'undefined') return;
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
}

async function copyImageBlobToClipboard(blob: Blob): Promise<boolean> {
  try {
    if (
      typeof navigator === 'undefined' ||
      !navigator.clipboard ||
      typeof ClipboardItem === 'undefined'
    ) {
      return false;
    }
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    return true;
  } catch {
    return false;
  }
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      return false;
    }
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function canUseNativeFileShare(file: File): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & {
    canShare?: (data: ShareData) => boolean;
  };
  return (
    typeof nav.share === 'function' &&
    typeof nav.canShare === 'function' &&
    nav.canShare({ files: [file] })
  );
}

export async function dispatchThankYouWithReceiptWhatsapp(input: {
  readonly message: string;
  readonly clientPhone?: string | null;
  readonly receiptImage?: GeneratedReceiptImage | null;
  readonly receiptTitle?: string;
}): Promise<DispatchOutcome> {
  const url = buildWhatsappUrl(input.clientPhone, input.message);

  if (input.receiptImage && canUseNativeFileShare(input.receiptImage.file)) {
    try {
      await navigator.share({
        files: [input.receiptImage.file],
        title: input.receiptTitle ?? 'Recibo Oficial — Mariane Quintiliano',
        text: input.message,
      });
      return {
        ok: true,
        method: 'native_share',
        feedback: 'Agradecimento + recibo compartilhados com sucesso!',
        url,
        downloadedReceipt: false,
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return {
          ok: false,
          method: 'native_share',
          feedback: 'Compartilhamento cancelado.',
          url,
          downloadedReceipt: false,
        };
      }
    }
  }

  let downloaded = false;
  let copiedImg = false;
  if (input.receiptImage) {
    copiedImg = await copyImageBlobToClipboard(input.receiptImage.blob);
    triggerReceiptDownload(input.receiptImage.blob, input.receiptImage.filename);
    downloaded = true;
  } else {
    await copyTextToClipboard(input.message);
  }

  return {
    ok: true,
    method: 'whatsapp_link',
    feedback: input.receiptImage
      ? copiedImg
        ? 'Recibo PNG copiado e salvo! A mensagem já está pronta no link do WhatsApp.'
        : 'Recibo PNG salvo! Abra o WhatsApp abaixo e anexe a imagem.'
      : 'Mensagem pronta! Clique para abrir a conversa no WhatsApp.',
    url,
    downloadedReceipt: downloaded,
  };
}

export async function dispatchThankYouWithReceiptInstagram(input: {
  readonly message: string;
  readonly receiptImage?: GeneratedReceiptImage | null;
  readonly receiptTitle?: string;
}): Promise<DispatchOutcome> {
  const url = resolveInstagramDirectHref();

  if (input.receiptImage && canUseNativeFileShare(input.receiptImage.file)) {
    try {
      await navigator.share({
        files: [input.receiptImage.file],
        title: input.receiptTitle ?? 'Recibo Oficial — Mariane Quintiliano',
        text: input.message,
      });
      return {
        ok: true,
        method: 'native_share',
        feedback: 'Agradecimento + recibo compartilhados!',
        url,
        downloadedReceipt: false,
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return {
          ok: false,
          method: 'native_share',
          feedback: 'Compartilhamento cancelado.',
          url,
          downloadedReceipt: false,
        };
      }
    }
  }

  let downloaded = false;
  if (input.receiptImage) {
    triggerReceiptDownload(input.receiptImage.blob, input.receiptImage.filename);
    downloaded = true;
  }
  await copyTextToClipboard(input.message);

  return {
    ok: true,
    method: 'instagram_direct',
    feedback: input.receiptImage
      ? 'Mensagem de agradecimento copiada e recibo PNG salvo! Abra o Direct do Instagram para colar e anexar.'
      : 'Mensagem de agradecimento copiada! Abra o Direct do Instagram para enviar.',
    url,
    downloadedReceipt: downloaded,
  };
}
