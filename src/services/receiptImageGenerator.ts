import { OFFICIAL_LOGO_SRC } from '../components/brand/BrandLogo';
import {
  bootstrapSupabaseClient,
  getSupabaseClient,
} from '../lib/supabase';
import { buildAuthenticatedHeaders } from '../utils/adminAuthHeaders';
import { formatPriceBRL } from '../utils/catalog';
import { readApiJsonSafe } from '../utils/apiError';
import {
  buildReceiptFilename,
  formatReceiptDateTimeBR,
  normalizeIssueReceiptPayload,
  PAYMENT_METHOD_LABELS,
  PAYMENT_TYPE_LABELS,
  resolveReceiptStatusBadge,
  type PaymentReceiptData,
  type ReceiptFallbackInput,
} from '../utils/receiptFormatting';
import { formatDateBR } from '../utils/scheduling';
import {
  STUDIO_OFFICIAL_INSTAGRAM_HANDLE,
  STUDIO_OFFICIAL_WHATSAPP_DISPLAY,
} from '../utils/whatsapp';
import { getLiveWhatsappConfig } from './whatsappService';

export interface GeneratedReceiptImage {
  readonly blob: Blob;
  readonly dataUrl: string;
  readonly file: File;
  readonly filename: string;
  readonly width: number;
  readonly height: number;
}

const RECEIPT_WIDTH = 1080;
const RECEIPT_HEIGHT = 1520;

function hashNumericSeed(value: string): number {
  let acc = 100;
  for (let i = 0; i < value.length; i += 1) {
    acc = (acc * 31 + value.charCodeAt(i)) % 999_999;
  }
  return Math.max(1, acc);
}

/**
 * Emite ou recupera o recibo imutável oficial no banco (`issue_payment_receipt`)
 * via Supabase RPC direta (JWT) ou endpoint autenticado, com fallback determinístico
 * para ambiente de preview local sem Supabase configurado.
 */
export async function issueOfficialPaymentReceipt(
  paymentId: string,
  fallback: ReceiptFallbackInput,
  options: {
    readonly sessionToken?: string | null;
    readonly audience?: 'admin' | 'client';
  } = {},
): Promise<PaymentReceiptData> {
  const liveCfg = getLiveWhatsappConfig();
  const enrichedFallback: ReceiptFallbackInput = {
    ...fallback,
    paymentId,
    studioName: fallback.studioName || 'Mariane Quintiliano — Nail Designer',
    studioWhatsapp: fallback.studioWhatsapp || liveCfg.studioPhone || '',
  };

  const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
  const isPreviewId = paymentId.startsWith('preview-');

  // 1. Tenta RPC direta `issue_payment_receipt` quando há sessão Supabase Auth ativa
  if (client && !isPreviewId) {
    try {
      const { data: sessionData } = await client.auth.getSession();
      if (sessionData.session?.access_token) {
        const rpcRes = await (
          client.rpc as unknown as (
            fn: string,
            args: Record<string, unknown>,
          ) => Promise<{ data: unknown; error: { message?: string } | null }>
        )('issue_payment_receipt', { p_payment_id: paymentId });

        if (!rpcRes.error && rpcRes.data && typeof rpcRes.data === 'object') {
          const payload = rpcRes.data as Record<string, unknown>;
          if (payload.ok !== false) {
            return normalizeIssueReceiptPayload(payload, enrichedFallback);
          }
        }
      }
    } catch {
      // Continua para fallback de endpoint autenticado
    }
  }

  // 2. Fallback para sessão administrativa via Bearer JWT ou cookie HttpOnly (`/api/admin/finance`)
  if (!isPreviewId && options.audience !== 'client' && (client || options.sessionToken || !import.meta.env.DEV)) {
    try {
      const headers = await buildAuthenticatedHeaders(options.sessionToken, true);
      const response = await fetch('/api/admin/finance', {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify({
          action: 'issue-receipt',
          paymentId,
        }),
      });
      const json = await readApiJsonSafe<{
        ok?: boolean;
        receipt?: Record<string, unknown>;
      }>(response);
      if (response.ok && json?.ok && json.receipt) {
        return normalizeIssueReceiptPayload(json.receipt, enrichedFallback);
      }
    } catch {
      // Fallback para snapshot local
    }
  }

  // 3. Fallback determinístico (Preview local ou offline momentâneo)
  const seed = hashNumericSeed(paymentId);
  const year = new Date().getFullYear();
  return normalizeIssueReceiptPayload(
    {
      ok: true,
      code: 'issued',
      receipt_id: `rcpt-${paymentId}`,
      receipt_number: seed,
      receipt_code: `MQ-${year}-${String(seed).padStart(6, '0')}`,
      payment_id: paymentId,
      appointment_id: enrichedFallback.appointmentId ?? null,
      client_id: enrichedFallback.clientId ?? null,
      pre_client_id: enrichedFallback.preClientId ?? null,
      issued_at: enrichedFallback.paidAt || new Date().toISOString(),
      snapshot: {},
    },
    enrichedFallback,
  );
}

function loadImageSafe(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawWrappedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
  maxLines = 2,
): number {
  const words = text.trim().split(/\s+/);
  let line = '';
  let currentY = y;
  let renderedLines = 0;

  for (let i = 0; i < words.length; i += 1) {
    const testLine = line ? `${line} ${words[i]}` : words[i];
    if (ctx.measureText(testLine).width > maxWidth && line) {
      renderedLines += 1;
      if (renderedLines >= maxLines) {
        const truncated = `${line.slice(0, Math.max(0, line.length - 1))}…`;
        ctx.fillText(truncated, x, currentY);
        return currentY + lineHeight;
      }
      ctx.fillText(line, x, currentY);
      line = words[i];
      currentY += lineHeight;
    } else {
      line = testLine;
    }
  }

  if (line) {
    ctx.fillText(line, x, currentY);
    currentY += lineHeight;
  }
  return currentY;
}

function drawKeyValueRow(
  ctx: CanvasRenderingContext2D,
  label: string,
  value: string,
  x: number,
  y: number,
  width: number,
  options: { readonly monoValue?: boolean; readonly boldValue?: boolean } = {},
): number {
  ctx.font = '600 22px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillStyle = '#6E6B64';
  ctx.textAlign = 'left';
  ctx.fillText(label, x, y);

  ctx.font = `${options.boldValue ? '700' : '600'} 24px ${
    options.monoValue
      ? '"JetBrains Mono", ui-monospace, monospace'
      : '"Plus Jakarta Sans", system-ui, sans-serif'
  }`;
  ctx.fillStyle = '#1C1C1C';
  ctx.textAlign = 'right';
  const maxValWidth = width * 0.62;
  let displayVal = value || '—';
  while (
    displayVal.length > 4 &&
    ctx.measureText(displayVal).width > maxValWidth
  ) {
    displayVal = `${displayVal.slice(0, -2)}…`;
  }
  ctx.fillText(displayVal, x + width, y);
  ctx.textAlign = 'left';
  return y + 40;
}

function drawSectionHeader(
  ctx: CanvasRenderingContext2D,
  title: string,
  x: number,
  y: number,
  width: number,
): number {
  ctx.font = '700 19px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillStyle = '#9E7B2C';
  ctx.textAlign = 'left';
  ctx.fillText(title.toUpperCase(), x, y);

  ctx.strokeStyle = '#DFD8C8';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(x, y + 12);
  ctx.lineTo(x + width, y + 12);
  ctx.stroke();

  return y + 46;
}

/**
 * Gera uma imagem PNG real em alta resolução (1080×1520) do Recibo Oficial de Pagamento,
 * projetada tanto para visualização nítida em celular quanto para impressão limpa em papel A5/A4.
 */
export async function generateReceiptPngBlob(
  receipt: PaymentReceiptData,
): Promise<GeneratedReceiptImage> {
  if (typeof document === 'undefined') {
    throw new Error('Geração de imagem PNG disponível apenas no navegador.');
  }

  // Aguarda fontes carregarem brevemente sem travar
  if (document.fonts?.ready) {
    await Promise.race([
      document.fonts.ready,
      new Promise((resolve) => setTimeout(resolve, 350)),
    ]);
  }

  const canvas = document.createElement('canvas');
  canvas.width = RECEIPT_WIDTH;
  canvas.height = RECEIPT_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Não foi possível inicializar o renderizador de recibo.');
  }

  // 1. Fundo papel marfim elegante e econômico para impressão
  ctx.fillStyle = '#FAF9F6';
  ctx.fillRect(0, 0, RECEIPT_WIDTH, RECEIPT_HEIGHT);

  // Moldura dupla dourada sutil
  ctx.strokeStyle = '#D4AF55';
  ctx.lineWidth = 3;
  drawRoundedRect(ctx, 26, 26, RECEIPT_WIDTH - 52, RECEIPT_HEIGHT - 52, 22);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(212, 175, 85, 0.35)';
  ctx.lineWidth = 1.25;
  drawRoundedRect(ctx, 38, 38, RECEIPT_WIDTH - 76, RECEIPT_HEIGHT - 76, 16);
  ctx.stroke();

  // 2. Cabeçalho escuro elegante (#1C1C1C) com logo oficial circular + ouro
  const headerX = 48;
  const headerY = 48;
  const headerW = RECEIPT_WIDTH - 96;
  const headerH = 290;

  ctx.save();
  drawRoundedRect(ctx, headerX, headerY, headerW, headerH, 14);
  ctx.fillStyle = '#1C1C1C';
  ctx.fill();
  ctx.restore();

  // Barra dourada inferior do cabeçalho
  const goldGrad = ctx.createLinearGradient(headerX, 0, headerX + headerW, 0);
  goldGrad.addColorStop(0, '#9E7B2C');
  goldGrad.addColorStop(0.5, '#F2D27A');
  goldGrad.addColorStop(1, '#9E7B2C');
  ctx.fillStyle = goldGrad;
  ctx.fillRect(headerX, headerY + headerH - 6, headerW, 6);

  // Logo circular oficial
  const logoCx = RECEIPT_WIDTH / 2;
  const logoCy = headerY + 86;
  const logoR = 54;
  const logoImg = await loadImageSafe(OFFICIAL_LOGO_SRC);

  ctx.save();
  ctx.beginPath();
  ctx.arc(logoCx, logoCy, logoR + 4, 0, Math.PI * 2);
  ctx.strokeStyle = '#D4AF55';
  ctx.lineWidth = 3.5;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(logoCx, logoCy, logoR, 0, Math.PI * 2);
  ctx.clip();
  if (logoImg) {
    ctx.drawImage(logoImg, logoCx - logoR, logoCy - logoR, logoR * 2, logoR * 2);
  } else {
    ctx.fillStyle = '#2A2A2A';
    ctx.fillRect(logoCx - logoR, logoCy - logoR, logoR * 2, logoR * 2);
    ctx.fillStyle = '#D4AF55';
    ctx.font = '700 40px "Cormorant Garamond", Georgia, serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('MQ', logoCx, logoCy + 2);
  }
  ctx.restore();

  // Nome da marca no cabeçalho
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#F7F7F5';
  ctx.font = '700 42px "Cormorant Garamond", Georgia, serif';
  ctx.fillText('MARIANE QUINTILIANO', RECEIPT_WIDTH / 2, headerY + 195);

  ctx.fillStyle = '#D4AF55';
  ctx.font = '600 18px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText('N A I L   D E S I G N E R', RECEIPT_WIDTH / 2, headerY + 228);

  ctx.fillStyle = '#C9C6BE';
  ctx.font = '600 18px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText('RECIBO OFICIAL DE PAGAMENTO', RECEIPT_WIDTH / 2, headerY + 266);

  // 3. Faixa de Código + Data de Emissão + Selo de Status
  const contentX = 76;
  const contentW = RECEIPT_WIDTH - 152;
  let y = headerY + headerH + 38;

  const badge = resolveReceiptStatusBadge(
    receipt.paymentStatus,
    receipt.paymentType,
    receipt.amountPending,
  );

  // Box de identificação do recibo
  drawRoundedRect(ctx, contentX, y, contentW, 92, 12);
  ctx.fillStyle = '#F3EFE6';
  ctx.fill();
  ctx.strokeStyle = '#DFD6C2';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.fillStyle = '#6E6B64';
  ctx.font = '600 17px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText('CÓDIGO DO RECIBO', contentX + 24, y + 32);

  ctx.fillStyle = '#1C1C1C';
  ctx.font = '700 28px "JetBrains Mono", ui-monospace, monospace';
  ctx.fillText(receipt.receiptCode, contentX + 24, y + 68);

  // Selo de Status à direita
  const pillW = badge.label === 'SINAL RECEBIDO' ? 236 : 168;
  const pillH = 44;
  const pillX = contentX + contentW - pillW - 22;
  const pillY = y + 24;

  const badgePalette =
    badge.tone === 'paid'
      ? { bg: '#DCFCE7', border: '#15803D', text: '#14532D' }
      : badge.tone === 'deposit'
        ? { bg: '#FEF3C7', border: '#B45309', text: '#78350F' }
        : { bg: '#FEE2E2', border: '#B91C1C', text: '#7F1D1D' };

  drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 10);
  ctx.fillStyle = badgePalette.bg;
  ctx.fill();
  ctx.strokeStyle = badgePalette.border;
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = badgePalette.text;
  ctx.font = '800 19px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(badge.label, pillX + pillW / 2, pillY + pillH / 2 + 1);
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';

  y += 126;

  // 4. Bloco: Dados da Cliente
  y = drawSectionHeader(ctx, 'Dados da Cliente', contentX, y, contentW);
  y = drawKeyValueRow(ctx, 'Nome completo', receipt.clientName, contentX, y, contentW, {
    boldValue: true,
  });
  y = drawKeyValueRow(
    ctx,
    'Contato',
    receipt.clientPhone ||
      (receipt.contactChannel === 'instagram' ? 'Instagram Direct' : 'Não informado'),
    contentX,
    y,
    contentW,
    { monoValue: Boolean(receipt.clientPhone) },
  );
  if (receipt.clientCpfMasked) {
    y = drawKeyValueRow(ctx, 'CPF', receipt.clientCpfMasked, contentX, y, contentW, {
      monoValue: true,
    });
  }

  y += 16;

  // 5. Bloco: Detalhes do Atendimento
  y = drawSectionHeader(ctx, 'Detalhes do Atendimento', contentX, y, contentW);
  y = drawKeyValueRow(ctx, 'Serviço', receipt.serviceName, contentX, y, contentW, {
    boldValue: true,
  });
  const dateDisplay = receipt.appointmentDate
    ? `${formatDateBR(receipt.appointmentDate)}${receipt.appointmentTime ? ` às ${receipt.appointmentTime}` : ''}`
    : formatReceiptDateTimeBR(receipt.paidAt);
  y = drawKeyValueRow(ctx, 'Data e Horário', dateDisplay, contentX, y, contentW, {
    monoValue: true,
  });
  if (receipt.bookingCode) {
    y = drawKeyValueRow(
      ctx,
      'Código da Reserva',
      `#${receipt.bookingCode.replace(/^#/, '')}`,
      contentX,
      y,
      contentW,
      { monoValue: true },
    );
  }

  y += 16;

  // 6. Bloco: Dados do Pagamento
  y = drawSectionHeader(ctx, 'Dados do Pagamento', contentX, y, contentW);
  y = drawKeyValueRow(
    ctx,
    'Forma de pagamento',
    PAYMENT_METHOD_LABELS[receipt.paymentMethod],
    contentX,
    y,
    contentW,
    { boldValue: true },
  );
  y = drawKeyValueRow(
    ctx,
    'Modalidade',
    PAYMENT_TYPE_LABELS[receipt.paymentType],
    contentX,
    y,
    contentW,
  );
  y = drawKeyValueRow(
    ctx,
    'Data do pagamento',
    formatReceiptDateTimeBR(receipt.paidAt),
    contentX,
    y,
    contentW,
    { monoValue: true },
  );

  if (receipt.notes) {
    ctx.font = '600 19px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillStyle = '#6E6B64';
    ctx.fillText('Observação:', contentX, y);
    ctx.font = '500 20px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillStyle = '#2A2A2A';
    y = drawWrappedText(ctx, receipt.notes, contentX + 135, y, contentW - 135, 28, 2);
  }

  y += 18;

  // 7. Quadro de Valores em Destaque
  const boxH = receipt.amountPending > 0.009 ? 214 : 184;
  drawRoundedRect(ctx, contentX, y, contentW, boxH, 14);
  ctx.fillStyle = '#F3EFE6';
  ctx.fill();
  ctx.strokeStyle = '#D4AF55';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Faixa lateral dourada do quadro
  ctx.fillStyle = '#D4AF55';
  drawRoundedRect(ctx, contentX, y, 10, boxH, 6);
  ctx.fill();

  const innerX = contentX + 32;
  const innerW = contentW - 56;
  let boxY = y + 44;

  // Valor total do serviço
  ctx.font = '600 22px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillStyle = '#57534E';
  ctx.textAlign = 'left';
  ctx.fillText('Valor total do serviço', innerX, boxY);
  ctx.font = '600 24px "JetBrains Mono", ui-monospace, monospace';
  ctx.fillStyle = '#1C1C1C';
  ctx.textAlign = 'right';
  ctx.fillText(formatPriceBRL(receipt.totalServiceValue), innerX + innerW, boxY);

  boxY += 22;
  ctx.strokeStyle = '#DFD6C2';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(innerX, boxY);
  ctx.lineTo(innerX + innerW, boxY);
  ctx.stroke();

  // Valor Pago (grande destaque)
  boxY += 54;
  ctx.font = '800 26px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillStyle = '#1C1C1C';
  ctx.textAlign = 'left';
  ctx.fillText('VALOR PAGO', innerX, boxY);

  ctx.font = '800 42px "JetBrains Mono", ui-monospace, monospace';
  ctx.fillStyle = badge.tone === 'refunded' ? '#991B1B' : '#9E7B2C';
  ctx.textAlign = 'right';
  ctx.fillText(formatPriceBRL(receipt.amountPaid), innerX + innerW, boxY + 2);

  // Saldo pendente ou quitação
  boxY += 46;
  ctx.textAlign = 'left';
  if (receipt.amountPending > 0.009) {
    ctx.font = '700 22px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillStyle = '#92400E';
    ctx.fillText('Saldo restante pendente', innerX, boxY);
    ctx.font = '700 26px "JetBrains Mono", ui-monospace, monospace';
    ctx.textAlign = 'right';
    ctx.fillText(formatPriceBRL(receipt.amountPending), innerX + innerW, boxY);
  } else {
    ctx.font = '600 20px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillStyle = '#166534';
    ctx.fillText('Atendimento quitado integralmente', innerX, boxY);
    ctx.font = '700 20px "JetBrains Mono", ui-monospace, monospace';
    ctx.textAlign = 'right';
    ctx.fillText('Saldo R$ 0,00', innerX + innerW, boxY);
  }
  ctx.textAlign = 'left';

  // 8. Rodapé de Autenticidade (sempre ancorado na base com folga limpa)
  const footerY = RECEIPT_HEIGHT - 166;
  ctx.strokeStyle = '#D4AF55';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(contentX, footerY);
  ctx.lineTo(contentX + contentW, footerY);
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.fillStyle = '#1C1C1C';
  ctx.font = '700 24px "Cormorant Garamond", Georgia, serif';
  ctx.fillText(
    receipt.studioName || 'Mariane Quintiliano — Nail Designer',
    RECEIPT_WIDTH / 2,
    footerY + 38,
  );

  const formattedStudioPhone = (() => {
    const raw = (receipt.studioWhatsapp || '').trim();
    const digits = raw.replace(/\D/g, '');
    const local =
      digits.length === 13 && digits.startsWith('55') ? digits.slice(2) : digits;
    if (local.length === 11) {
      return `(${local.slice(0, 2)}) ${local.slice(2, 7)}-${local.slice(7)}`;
    }
    if (local.length === 10) {
      return `(${local.slice(0, 2)}) ${local.slice(2, 6)}-${local.slice(6)}`;
    }
    return raw || STUDIO_OFFICIAL_WHATSAPP_DISPLAY;
  })();

  ctx.fillStyle = '#57534E';
  ctx.font = '600 18px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText(
    `WhatsApp: ${formattedStudioPhone} · Instagram: @${STUDIO_OFFICIAL_INSTAGRAM_HANDLE}`,
    RECEIPT_WIDTH / 2,
    footerY + 68,
  );

  ctx.fillStyle = '#78716C';
  ctx.font = '500 16px "JetBrains Mono", ui-monospace, monospace';
  ctx.fillText(
    `Emitido em ${formatReceiptDateTimeBR(receipt.issuedAt)} · Verificação: ${receipt.receiptCode}`,
    RECEIPT_WIDTH / 2,
    footerY + 100,
  );

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (result) => {
        if (result) resolve(result);
        else reject(new Error('Falha ao exportar imagem PNG do recibo.'));
      },
      'image/png',
      1,
    );
  });

  const dataUrl = canvas.toDataURL('image/png');
  const filename = buildReceiptFilename(receipt.receiptCode);
  const file = new File([blob], filename, { type: 'image/png' });

  return {
    blob,
    dataUrl,
    file,
    filename,
    width: RECEIPT_WIDTH,
    height: RECEIPT_HEIGHT,
  };
}
