import { formatPriceBRL } from '../utils/catalog';
import type { PaymentReceiptData } from '../utils/receiptFormatting';
import { formatDateBR } from '../utils/scheduling';
import {
  buildWhatsappUrl,
  openExternalMessengerLink,
  resolveInstagramDirectHref,
  resolveStudioWhatsappPhone,
} from '../utils/whatsapp';

export type ThankYouServiceDomain =
  | 'manicure'
  | 'pedicure'
  | 'trancas'
  | 'cabelo'
  | 'generic';

export interface ServiceThankYouParams {
  readonly clientName: string;
  readonly serviceName: string;
  readonly serviceCategory?: string | null;
  readonly receiptCode?: string | null;
  readonly amountPaid?: number | null;
  readonly studioName?: string;
}

export interface DeferredPaymentThankYouParams {
  readonly clientName: string;
  readonly serviceName: string;
  readonly serviceCategory?: string | null;
  readonly dueDateIso: string;
  readonly amountPending: number;
  readonly studioName?: string;
}

function normalizeSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function classifyThankYouServiceDomain(
  serviceName: string,
  serviceCategory?: string | null,
): ThankYouServiceDomain {
  const combined = normalizeSearchText(`${serviceCategory ?? ''} ${serviceName}`);

  if (/\bpedicure\b|\bpes\b|\bspa dos pes\b|\bpodologia\b/.test(combined)) {
    return 'pedicure';
  }

  if (
    /\btranca|\bbox braid|\bnago\b|\bfulani\b|\bgypsy\b|\bknotless\b|\btrenza/.test(
      combined,
    )
  ) {
    return 'trancas';
  }

  if (
    /\bcabelo\b|\bescova\b|\bhidratacao\b|\bprogressiva\b|\bmechas\b|\bcoloracao\b|\bcorte\b|\bpenteado\b|\bfios\b|\bcapilar\b/.test(
      combined,
    )
  ) {
    return 'cabelo';
  }

  if (
    /\bmanicure\b|\bunha|\bnail|\bgel\b|\bfibra\b|\bblindagem\b|\besmaltacao\b|\balongamento\b|\bmanutencao\b|\bbanho de gel\b|\bcuticula\b/.test(
      combined,
    )
  ) {
    return 'manicure';
  }

  return 'generic';
}

function extractFirstName(fullName: string): string {
  const cleaned = fullName.trim().split(/\s+/)[0];
  return cleaned || 'Cliente';
}

export function buildServiceThankYouMessage(
  params: ServiceThankYouParams,
): string {
  const firstName = extractFirstName(params.clientName);
  const serviceName = params.serviceName.trim() || 'seu atendimento';
  const studio =
    params.studioName?.trim() || 'Mariane Quintiliano — Nail Designer';
  const domain = classifyThankYouServiceDomain(
    serviceName,
    params.serviceCategory,
  );

  const receiptLine = params.receiptCode
    ? `\n\nSegue o seu recibo oficial (${params.receiptCode}${
        typeof params.amountPaid === 'number' && params.amountPaid > 0
          ? ` · Pago: ${formatPriceBRL(params.amountPaid)}`
          : ''
      }).`
    : '';

  switch (domain) {
    case 'manicure':
      return (
        `Olá, ${firstName}! Muito obrigada pela confiança em cuidar das suas unhas comigo hoje no serviço de ${serviceName}.\n\n` +
        `Para manter o brilho e a durabilidade por ainda mais tempo, evite contato prolongado com produtos químicos sem luvas e mantenha suas cutículas sempre hidratadas.\n\n` +
        `Será um prazer te receber novamente na próxima manutenção!${receiptLine}\n\n` +
        `Com carinho,\n${studio}`
      );

    case 'pedicure':
      return (
        `Olá, ${firstName}! Muito obrigada por compartilhar esse momento de cuidado e bem-estar para os seus pés com o serviço de ${serviceName}.\n\n` +
        `Espero que você saia ainda mais leve e renovada. Mantenha a hidratação diária para prolongar o resultado e conte comigo para o seu próximo retorno!${receiptLine}\n\n` +
        `Com carinho,\n${studio}`
      );

    case 'trancas':
      return (
        `Olá, ${firstName}! Muito obrigada pela confiança na produção das suas tranças (${serviceName}). Foi maravilhoso cuidar de você!\n\n` +
        `Para maior durabilidade, durma sempre com touca ou fronha de cetim e mantenha o couro cabeludo limpo e hidratado.\n\n` +
        `Quando chegar a hora da manutenção ou de um novo visual, estarei te esperando!${receiptLine}\n\n` +
        `Com carinho,\n${studio}`
      );

    case 'cabelo':
      return (
        `Olá, ${firstName}! Muito obrigada por confiar os seus fios aos cuidados do nosso estúdio hoje com o serviço de ${serviceName}.\n\n` +
        `Fico muito feliz em realçar ainda mais a beleza do seu cabelo. Conte sempre comigo para o seu próximo atendimento!${receiptLine}\n\n` +
        `Com carinho,\n${studio}`
      );

    case 'generic':
    default:
      return (
        `Olá, ${firstName}! Muito obrigada pela sua visita e pela confiança no serviço de ${serviceName}.\n\n` +
        `Foi um prazer especial atender você hoje. Estarei de portas abertas esperando pelo seu próximo retorno!${receiptLine}\n\n` +
        `Com carinho,\n${studio}`
      );
  }
}

export function buildDeferredPaymentThankYouMessage(
  params: DeferredPaymentThankYouParams,
): string {
  const firstName = extractFirstName(params.clientName);
  const serviceName = params.serviceName.trim() || 'seu atendimento';
  const studio =
    params.studioName?.trim() || 'Mariane Quintiliano — Nail Designer';
  const dueDateBr = formatDateBR(params.dueDateIso);
  const amountText = formatPriceBRL(Math.max(0, params.amountPending));

  return (
    `Olá, ${firstName}! Muito obrigada pela confiança no seu atendimento de ${serviceName} hoje.\n\n` +
    `Conforme combinamos, deixei registrado o pagamento no valor de ${amountText} para a data de ${dueDateBr}. Assim que for concluído, envio o seu recibo oficial.\n\n` +
    `Qualquer dúvida, estou à disposição. Com carinho,\n${studio}`
  );
}

export function buildThankYouWhatsappUrl(
  phone: string | null | undefined,
  message: string,
  options?: { readonly fallbackToStudio?: boolean },
): string | null {
  const resolvedPhone = options?.fallbackToStudio
    ? resolveStudioWhatsappPhone(phone)
    : phone ?? '';
  return buildWhatsappUrl(resolvedPhone, message);
}

export function getInstagramDirectUrl(
  target: 'studio' | 'inbox' = 'inbox',
): string {
  return resolveInstagramDirectHref(undefined, target);
}

export function buildThankYouForReceipt(
  receipt: PaymentReceiptData,
  serviceCategory?: string | null,
): string {
  return buildServiceThankYouMessage({
    clientName: receipt.clientName,
    serviceName: receipt.serviceName,
    serviceCategory,
    receiptCode: receipt.receiptCode,
    amountPaid: receipt.amountPaid,
    studioName: receipt.studioName,
  });
}

export function triggerReceiptBlobDownload(blob: Blob, filename: string): void {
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

export async function copyPngBlobToClipboard(blob: Blob): Promise<boolean> {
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

export function supportsNativeFileShare(file: File): boolean {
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

export interface DispatchReceiptResult {
  readonly sharedNatively: boolean;
  readonly autoOpened?: boolean;
  readonly copiedImage?: boolean;
  readonly copiedText?: boolean;
  readonly fallbackUrl?: string | null;
  readonly feedback: string;
}

export async function dispatchThankYouWithReceiptWhatsapp(options: {
  readonly file: File;
  readonly blob: Blob;
  readonly filename: string;
  readonly receiptCode: string;
  readonly message: string;
  readonly targetPhone: string | null | undefined;
  readonly fallbackToStudio?: boolean;
  readonly autoOpen?: boolean;
}): Promise<DispatchReceiptResult> {
  if (supportsNativeFileShare(options.file)) {
    try {
      await navigator.share({
        files: [options.file],
        title: `Recibo ${options.receiptCode}`,
        text: options.message,
      });
      return {
        sharedNatively: true,
        autoOpened: true,
        feedback: 'Agradecimento e foto do recibo compartilhados diretamente!',
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return { sharedNatively: false, autoOpened: false, feedback: '' };
      }
    }
  }

  const copiedImage = await copyPngBlobToClipboard(options.blob);
  triggerReceiptBlobDownload(options.blob, options.filename);
  const fallbackUrl = buildThankYouWhatsappUrl(
    options.targetPhone,
    options.message,
    { fallbackToStudio: options.fallbackToStudio },
  );
  const autoOpened =
    options.autoOpen !== false && fallbackUrl
      ? openExternalMessengerLink(fallbackUrl)
      : false;

  return {
    sharedNatively: false,
    autoOpened,
    copiedImage,
    fallbackUrl,
    feedback: fallbackUrl
      ? copiedImage
        ? 'WhatsApp aberto com a mensagem pronta e recibo PNG copiado/salvo para colar ou anexar!'
        : 'WhatsApp aberto com a mensagem pronta e recibo PNG baixado para anexar!'
      : 'Recibo PNG salvo! Informe um telefone válido para abrir o WhatsApp direto.',
  };
}

export async function dispatchThankYouWithReceiptInstagram(options: {
  readonly file: File;
  readonly blob: Blob;
  readonly filename: string;
  readonly receiptCode: string;
  readonly message: string;
  readonly target?: 'studio' | 'inbox';
  readonly autoOpen?: boolean;
}): Promise<DispatchReceiptResult> {
  if (supportsNativeFileShare(options.file)) {
    try {
      await navigator.share({
        files: [options.file],
        title: `Recibo ${options.receiptCode}`,
        text: options.message,
      });
      return {
        sharedNatively: true,
        autoOpened: true,
        feedback: 'Agradecimento e foto do recibo compartilhados diretamente!',
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return { sharedNatively: false, autoOpened: false, feedback: '' };
      }
    }
  }

  triggerReceiptBlobDownload(options.blob, options.filename);
  let copiedText = false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      await navigator.clipboard.writeText(options.message);
      copiedText = true;
    }
  } catch {
    copiedText = false;
  }

  const directUrl = getInstagramDirectUrl(options.target ?? 'inbox');
  const autoOpened =
    options.autoOpen !== false ? openExternalMessengerLink(directUrl) : false;

  return {
    sharedNatively: false,
    autoOpened,
    copiedText,
    fallbackUrl: directUrl,
    feedback: copiedText
      ? 'Instagram Direct aberto, mensagem copiada e recibo PNG baixado — basta colar e anexar a foto!'
      : 'Instagram Direct aberto e recibo PNG baixado — envie junto com a mensagem pronta!',
  };
}

/**
 * Envia agradecimento pós-atendimento com pagamento combinado em outra data via WhatsApp
 * (somente texto, SEM emissão de recibo marcado como "PAGO") e abre o WhatsApp automaticamente.
 */
export async function dispatchDeferredThankYouWhatsapp(options: {
  readonly message: string;
  readonly targetPhone: string | null | undefined;
  readonly fallbackToStudio?: boolean;
  readonly autoOpen?: boolean;
}): Promise<DispatchReceiptResult> {
  let copiedText = false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      await navigator.clipboard.writeText(options.message);
      copiedText = true;
    }
  } catch {
    copiedText = false;
  }

  const fallbackUrl = buildThankYouWhatsappUrl(
    options.targetPhone,
    options.message,
    { fallbackToStudio: options.fallbackToStudio },
  );
  const autoOpened =
    options.autoOpen !== false && fallbackUrl
      ? openExternalMessengerLink(fallbackUrl)
      : false;

  return {
    sharedNatively: false,
    autoOpened,
    copiedText,
    fallbackUrl,
    feedback: fallbackUrl
      ? 'WhatsApp aberto com a mensagem pronta (sem marcação de pago).'
      : copiedText
        ? 'Mensagem copiada! Telefone não informado — cole no WhatsApp da cliente.'
        : 'Telefone não informado para abrir o WhatsApp automaticamente.',
  };
}

/**
 * Copia agradecimento pós-atendimento com pagamento combinado em outra data
 * e abre diretamente o Direct do Instagram (somente texto, SEM recibo "PAGO").
 */
export async function dispatchDeferredThankYouInstagram(options: {
  readonly message: string;
  readonly target?: 'studio' | 'inbox';
  readonly autoOpen?: boolean;
}): Promise<DispatchReceiptResult> {
  let copiedText = false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      await navigator.clipboard.writeText(options.message);
      copiedText = true;
    }
  } catch {
    copiedText = false;
  }

  const directUrl = getInstagramDirectUrl(options.target ?? 'inbox');
  const autoOpened =
    options.autoOpen !== false ? openExternalMessengerLink(directUrl) : false;

  return {
    sharedNatively: false,
    autoOpened,
    copiedText,
    fallbackUrl: directUrl,
    feedback: copiedText
      ? 'Instagram Direct aberto e mensagem copiada — basta colar na conversa!'
      : 'Instagram Direct aberto para enviar a mensagem de agradecimento.',
  };
}
