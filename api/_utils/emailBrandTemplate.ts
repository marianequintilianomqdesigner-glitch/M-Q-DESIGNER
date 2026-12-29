import {
  OFFICIAL_PRODUCTION_ORIGIN,
  getPublicProductionOrigin,
  resolveSafePublicOrigin,
} from './publicAppUrl.ts';

/**
 * TEMPLATE MESTRE de marca para todos os e-mails transacionais do servidor.
 *
 * Layout compacto e profissional desenhado para ZERO barra de rolagem no
 * Gmail (inclusive em celulares de 360px): card de no máximo 520px, logo
 * oficial otimizada em PNG de 56px, paddings enxutos e links longos sempre
 * com quebra de palavra. Nenhum texto visível usa o símbolo proibido; o
 * conector textual é sempre a palavra "e".
 *
 * A logo oficial atual (mesma foto exibida no site) está otimizada como PNG
 * nítido de 160x160 (25 KB) em `public/brand/logo-email.png`, servida pelo
 * domínio público oficial de produção (HTTP 200, image/png, sem login SSO)
 * — nunca por URL de preview, nunca em base64 e nunca em SVG/WebP. O bucket
 * público `brand-assets` do Supabase Storage está criado e pronto com as
 * políticas definitivas para espelhamento futuro da mesma logo.
 *
 * Todos os envios (códigos de acesso, convites de equipe, alertas de
 * segurança, confirmação de cadastro, redefinição de senha, Robo Gmail/Push
 * e alertas de saúde do robô) passam por este shell.
 */

export const DEFAULT_PRODUCTION_APP_URL = OFFICIAL_PRODUCTION_ORIGIN;
export const OFFICIAL_LOGO_RELATIVE_PATH = '/brand/logo-email.png';
export const LEGACY_OFFICIAL_LOGO_RELATIVE_PATH =
  '/assets/aistudio/WhatsApp_Image_2026-12-06_at_11.19.50_e4321b7e.jpeg';

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Origem segura para links e imagens de e-mail: qualquer candidato de
 * preview protegido pelo SSO da Vercel (ou localhost em produção) é
 * automaticamente substituído pela origem pública oficial de produção.
 */
export function resolveSafeEmailBaseUrl(baseUrl?: string): string {
  return resolveSafePublicOrigin(baseUrl);
}

/** URL pública verificada da logo oficial otimizada (PNG, produção, sem SSO). */
export function resolveOfficialLogoUrl(baseUrl?: string): string {
  const origin = baseUrl
    ? resolveSafeEmailBaseUrl(baseUrl)
    : getPublicProductionOrigin();
  return `${origin}${OFFICIAL_LOGO_RELATIVE_PATH}`;
}

export interface BrandEmailShellOptions {
  readonly baseUrl?: string;
  readonly preheader: string;
  readonly categoryLabel: string;
  readonly headline: string;
  readonly bodyHtml: string;
  readonly securityNoteHtml: string;
  readonly footerNote?: string;
}

const EMAIL_BASE_STYLES =
  'img{border:0;height:auto;line-height:100%;outline:none;text-decoration:none;-ms-interpolation-mode:bicubic}' +
  'table{border-collapse:collapse;mso-table-lspace:0pt;mso-table-rspace:0pt}' +
  '@media only screen and (max-width:560px){.mq-email-card{border-radius:10px!important}}';

/**
 * Estrutura base em tabelas compatível com Gmail, Outlook, Apple Mail e
 * Mobile. Espelha fielmente a identidade preto, chumbo e dourado do sistema.
 */
export function renderBrandEmailShell(options: BrandEmailShellOptions): string {
  const logoUrl = escapeHtml(resolveOfficialLogoUrl(options.baseUrl));
  const preheader = escapeHtml(options.preheader);
  const categoryLabel = escapeHtml(options.categoryLabel);
  const headline = escapeHtml(options.headline);
  const footerNote = escapeHtml(
    options.footerNote ??
      'Mariane Quintiliano — Nail Designer · Dados protegidos conforme a LGPD.',
  );

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${headline}</title>
  <style>${EMAIL_BASE_STYLES}</style>
</head>
<body style="margin:0;padding:0;background-color:#141414;color:#F5F5F4;font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${preheader}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#141414;margin:0;padding:12px 8px;">
    <tr>
      <td align="center">
        <table class="mq-email-card" role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:520px;margin:0 auto;background-color:#1C1C1C;border:1px solid #332B18;border-radius:14px;overflow:hidden;">
          <tr>
            <td style="height:3px;background-color:#D4AF55;background-image:linear-gradient(90deg,#9E7B2C 0%,#F2D27A 50%,#9E7B2C 100%);font-size:0;line-height:0;"></td>
          </tr>
          <tr>
            <td align="center" style="background-color:#1C1C1C;padding:14px 16px;border-bottom:1px solid #332B18;">
              <img src="${logoUrl}" alt="Mariane Quintiliano - Nail Designer" width="56" height="56" style="display:block;width:56px;height:56px;max-width:56px;max-height:56px;margin:0 auto 8px auto;border-radius:50%;object-fit:cover;border:2px solid #D4AF55;" />
              <p style="margin:0;color:#D4AF55;font-family:Georgia,'Times New Roman',serif;font-size:15px;font-weight:600;letter-spacing:1.2px;line-height:1.25;">Mariane Quintiliano</p>
              <p style="margin:3px 0 0 0;color:#A8A29E;font-size:11px;font-weight:700;letter-spacing:2.2px;text-transform:uppercase;line-height:1.3;">${categoryLabel}</p>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 18px;text-align:left;">
              <h1 style="margin:0 0 10px 0;color:#F5F5F4;font-family:Georgia,'Times New Roman',serif;font-size:19px;font-weight:600;line-height:1.3;text-align:center;">${headline}</h1>
              ${options.bodyHtml}
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:14px;background-color:#1C1C1C;border-left:3px solid #D4AF55;border-radius:6px;">
                <tr>
                  <td style="padding:10px 12px;font-size:12px;line-height:1.5;color:#D4D4D0;">${options.securityNoteHtml}</td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td align="center" style="background-color:#1C1C1C;padding:10px 16px;border-top:1px solid #332B18;">
              <p style="margin:0;font-size:11px;line-height:1.45;color:#8C8680;">${footerNote}</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function renderPrimaryButton(hrefExpr: string, label: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:18px 0;">
                <tr>
                  <td align="center">
                    <a href="${hrefExpr}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:#D4AF55;color:#1C1C1C;font-weight:700;font-size:14px;text-decoration:none;padding:11px 22px;border-radius:10px;">${label}</a>
                  </td>
                </tr>
              </table>`;
}

/** Bloco discreto para links longos (fallback) sem estourar a largura no Gmail. */
export function renderLongLinkBlock(hrefExpr: string, caption: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:12px 0;background-color:#1C1C1C;border:1px solid #332B18;border-radius:8px;">
                <tr>
                  <td style="padding:10px 12px;">
                    <p style="margin:0 0 4px 0;font-size:10px;font-weight:700;letter-spacing:1.6px;text-transform:uppercase;color:#A8A29E;">${escapeHtml(caption)}</p>
                    <p style="margin:0;font-size:11px;line-height:1.35;color:#A8A29E;word-break:break-all;overflow-wrap:anywhere;"><a href="${hrefExpr}" target="_blank" rel="noopener noreferrer" style="color:#D4AF55;text-decoration:underline;word-break:break-all;overflow-wrap:anywhere;">${hrefExpr}</a></p>
                  </td>
                </tr>
              </table>`;
}

export function renderCodeBox(codeExpr: string, caption: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:16px 0;background-color:#1C1C1C;border:1px solid #332B18;border-radius:10px;">
                <tr>
                  <td align="center" style="padding:14px 12px;">
                    <p style="margin:0 0 6px 0;font-size:10px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#A8A29E;">${escapeHtml(caption)}</p>
                    <p style="margin:0;font-family:'Courier New',Courier,monospace;font-size:26px;font-weight:700;letter-spacing:6px;color:#F2D27A;line-height:1.2;">${codeExpr}</p>
                  </td>
                </tr>
              </table>`;
}

export interface EnsureBrandOptions {
  readonly baseUrl?: string;
  readonly headline?: string;
  readonly categoryLabel?: string;
}

/** Bloco de cabeçalho compacto com a logo oficial (para injeção em HTML completo sem logo). */
export function buildBrandHeaderHtml(baseUrl?: string): string {
  const logoUrl = escapeHtml(resolveOfficialLogoUrl(baseUrl));
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:520px;margin:0 auto;background-color:#1C1C1C;">
    <tr>
      <td align="center" style="background-color:#1C1C1C;padding:14px 16px;border:1px solid #332B18;border-bottom:none;border-radius:14px 14px 0 0;">
        <img src="${logoUrl}" alt="Mariane Quintiliano - Nail Designer" width="56" height="56" style="display:block;width:56px;height:56px;max-width:56px;max-height:56px;margin:0 auto 8px auto;border-radius:50%;object-fit:cover;border:2px solid #D4AF55;" />
        <p style="margin:0;color:#D4AF55;font-family:Georgia,'Times New Roman',serif;font-size:15px;font-weight:600;letter-spacing:1.2px;line-height:1.25;">Mariane Quintiliano</p>
      </td>
    </tr>
  </table>`;
}

const LEGACY_LOGO_URL_PATTERN =
  /(?:https?:\/\/[^"'\s<]+)?\/assets\/aistudio\/WhatsApp_Image_2026-12-06_at_11\.19\.50_e4321b7e\.jpeg/g;

/**
 * Garante a foto oficial otimizada da logo em um HTML qualquer:
 * - URLs antigas da logo (inclusive em host de preview com SSO) são trocadas
 *   pela URL pública otimizada de produção;
 * - documento completo sem logo: injeta o cabeçalho de marca após o body;
 * - fragmento: envolve no shell mestre completo.
 */
export function ensureOfficialLogoInEmailHtml(
  html: string,
  options?: EnsureBrandOptions,
): string {
  const source = (html ?? '').trim();
  if (!source) {
    return renderBrandEmailShell({
      baseUrl: options?.baseUrl,
      preheader: 'Mariane Quintiliano — Nail Designer',
      categoryLabel: options?.categoryLabel ?? 'NAIL DESIGNER',
      headline:
        options?.headline ?? 'Mariane Quintiliano — Nail Designer',
      bodyHtml: '<p style="margin:0;font-size:14px;line-height:1.5;color:#D4D4D0;">Mensagem automática.</p>',
      securityNoteHtml:
        'Mensagem automática do sistema. Caso não reconheça esta mensagem, ignore-a com segurança.',
    });
  }

  const upgraded = source.replace(
    LEGACY_LOGO_URL_PATTERN,
    resolveOfficialLogoUrl(options?.baseUrl),
  );

  if (upgraded.includes(OFFICIAL_LOGO_RELATIVE_PATH)) {
    return upgraded;
  }
  const bodyOpen = /<body[^>]*>/i.exec(upgraded);
  if (bodyOpen) {
    const insertAt = bodyOpen.index + bodyOpen[0].length;
    return (
      upgraded.slice(0, insertAt) +
      buildBrandHeaderHtml(options?.baseUrl) +
      upgraded.slice(insertAt)
    );
  }
  return renderBrandEmailShell({
    baseUrl: options?.baseUrl,
    preheader: options?.headline ?? 'Mariane Quintiliano — Nail Designer',
    categoryLabel: options?.categoryLabel ?? 'NAIL DESIGNER',
    headline:
      options?.headline ?? 'Mariane Quintiliano — Nail Designer',
    bodyHtml: upgraded,
    securityNoteHtml:
      'Mensagem automática do sistema. Caso não reconheça esta mensagem, ignore-a com segurança.',
  });
}
