/**
 * TEMPLATE MESTRE de marca para todos os e-mails transacionais do servidor.
 *
 * Arquivo unico responsavel pela identidade visual oficial (foto da logo
 * atual + layout preto/dourado). Todos os envios - codigos de login 2FA,
 * convites de equipe, alertas de seguranca, confirmacao de cadastro, Robo
 * Gmail/Push e alertas de saude do robo - passam por este shell.
 *
 * A logo oficial atual e servida em HTTPS estavel a partir de
 * public/assets/aistudio/WhatsApp_Image_2026-12-06_at_11.19.50_e4321b7e.jpeg
 * (mesma foto exibida no site em src/components/brand/BrandLogo.tsx).
 */

export const DEFAULT_PRODUCTION_APP_URL = 'https://m-q-designer.vercel.app';
export const OFFICIAL_LOGO_RELATIVE_PATH =
  '/assets/aistudio/WhatsApp_Image_2026-12-06_at_11.19.50_e4321b7e.jpeg';

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function resolveSafeEmailBaseUrl(baseUrl?: string): string {
  const candidate = (baseUrl ?? '').trim().replace(/\/+$/, '');
  if (/^https?:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(candidate)) {
    return candidate;
  }
  return DEFAULT_PRODUCTION_APP_URL;
}

export function resolveOfficialLogoUrl(baseUrl?: string): string {
  return `${resolveSafeEmailBaseUrl(baseUrl)}${OFFICIAL_LOGO_RELATIVE_PATH}`;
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

/**
 * Estrutura base em tabelas compatível com Gmail, Outlook, Apple Mail e Mobile.
 * Espelha fielmente o layout preto, chumbo e dourado do sistema M&Q DESIGNER.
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
</head>
<body style="margin:0;padding:0;background-color:#1C1C1C;color:#F7F7F5;font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${preheader}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#1C1C1C;margin:0;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:540px;background-color:#2A2A2A;border:1px solid #D4AF55;border-radius:14px;overflow:hidden;">
          <tr>
            <td style="height:4px;background-color:#D4AF55;background-image:linear-gradient(90deg,#9E7B2C 0%,#F2D27A 50%,#9E7B2C 100%);font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td align="center" style="background-color:#1C1C1C;padding:30px 28px 24px 28px;border-bottom:1px solid #3A3A38;">
              <img src="${logoUrl}" alt="Mariane Quintiliano — Nail Designer" width="88" height="88" style="display:block;width:88px;height:88px;border-radius:50%;border:2px solid #D4AF55;background-color:#1C1C1C;object-fit:cover;margin:0 auto 14px auto;" />
              <p style="margin:0;color:#F7F7F5;font-family:Georgia,'Times New Roman',serif;font-size:24px;font-weight:600;letter-spacing:1.2px;line-height:1.2;">Mariane Quintiliano</p>
              <p style="margin:6px 0 0 0;color:#D4AF55;font-size:11px;font-weight:700;letter-spacing:2.8px;text-transform:uppercase;">${categoryLabel}</p>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 28px 24px 28px;text-align:left;">
              <h1 style="margin:0 0 16px 0;color:#F7F7F5;font-family:Georgia,'Times New Roman',serif;font-size:21px;font-weight:600;line-height:1.3;text-align:center;">${headline}</h1>
              ${options.bodyHtml}
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:22px;background-color:#1C1C1C;border-left:3px solid #D4AF55;border-radius:6px;">
                <tr>
                  <td style="padding:14px 16px;font-size:12px;line-height:1.55;color:#D4D4D0;">${options.securityNoteHtml}</td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td align="center" style="background-color:#1C1C1C;padding:18px 24px;border-top:1px solid #3A3A38;">
              <p style="margin:0;font-size:11px;line-height:1.5;color:#8F8F8B;">${footerNote}</p>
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
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:26px 0;">
                <tr>
                  <td align="center">
                    <a href="${hrefExpr}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:#D4AF55;color:#1C1C1C;font-size:14px;font-weight:700;letter-spacing:0.4px;text-decoration:none;padding:14px 30px;border-radius:8px;border:1px solid #F2D27A;">${label}</a>
                  </td>
                </tr>
              </table>`;
}

export function renderCodeBox(codeExpr: string, caption: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0;background-color:#1C1C1C;border:1px solid #3A3A38;border-radius:10px;">
                <tr>
                  <td align="center" style="padding:18px 16px;">
                    <p style="margin:0 0 8px 0;font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#A3A3A0;">${escapeHtml(caption)}</p>
                    <p style="margin:0;font-family:'Courier New',Courier,monospace;font-size:30px;font-weight:700;letter-spacing:8px;color:#F2D27A;line-height:1.2;">${codeExpr}</p>
                  </td>
                </tr>
              </table>`;
}


export interface EnsureBrandOptions {
  readonly baseUrl?: string;
  readonly headline?: string;
  readonly categoryLabel?: string;
}

/** Bloco de cabecalho com a foto oficial da logo (para injecao em HTML completo sem logo). */
export function buildBrandHeaderHtml(baseUrl?: string): string {
  const logoUrl = escapeHtml(resolveOfficialLogoUrl(baseUrl));
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#1C1C1C;margin:0;padding:24px 16px 0 16px;">
    <tr>
      <td align="center" style="background-color:#1C1C1C;padding:24px 16px;border:1px solid #3A3A38;border-bottom:none;border-radius:14px 14px 0 0;">
        <img src="${logoUrl}" alt="Mariane Quintiliano \u2014 Nail Designer" width="88" height="88" style="display:block;width:88px;height:88px;border-radius:50%;border:2px solid #D4AF55;background-color:#1C1C1C;object-fit:cover;margin:0 auto 10px auto;" />
        <p style="margin:0;color:#F7F7F5;font-family:Georgia,'Times New Roman',serif;font-size:22px;font-weight:600;letter-spacing:1.2px;line-height:1.2;">Mariane Quintiliano</p>
      </td>
    </tr>
  </table>`;
}

/**
 * Garante a foto oficial da logo em um HTML qualquer:
 * - ja contem a logo: retorna intacto;
 * - documento completo sem logo: injeta o cabecalho de marca apos <body>;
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
      preheader: 'Mariane Quintiliano \u2014 Nail Designer',
      categoryLabel: options?.categoryLabel ?? 'NAIL DESIGNER',
      headline:
        options?.headline ?? 'Mariane Quintiliano \u2014 Nail Designer',
      bodyHtml: '<p style="margin:0;font-size:14px;line-height:1.65;color:#D4D4D0;">Mensagem automática.</p>',
      securityNoteHtml:
        'Mensagem automática do sistema. Caso não reconheça esta mensagem, ignore-a com segurança.',
    });
  }
  if (source.includes(OFFICIAL_LOGO_RELATIVE_PATH)) {
    return source;
  }
  const bodyOpen = /<body[^>]*>/i.exec(source);
  if (bodyOpen) {
    const insertAt = bodyOpen.index + bodyOpen[0].length;
    return (
      source.slice(0, insertAt) +
      buildBrandHeaderHtml(options?.baseUrl) +
      source.slice(insertAt)
    );
  }
  return renderBrandEmailShell({
    baseUrl: options?.baseUrl,
    preheader: options?.headline ?? 'Mariane Quintiliano \u2014 Nail Designer',
    categoryLabel: options?.categoryLabel ?? 'NAIL DESIGNER',
    headline:
      options?.headline ?? 'Mariane Quintiliano \u2014 Nail Designer',
    bodyHtml: source,
    securityNoteHtml:
      'Mensagem automática do sistema. Caso não reconheça esta mensagem, ignore-a com segurança.',
  });
}
