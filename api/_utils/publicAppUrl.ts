import { isProductionRuntime } from './originGuard.ts';

/**
 * Origem pública oficial de produção da plataforma.
 *
 * Única fonte permitida para montar links de e-mails (redefinição de senha,
 * confirmações, convites, pré-cadastro e alertas do robô). Nome de arquivo:
 * `publicAppUrl.ts` (helper único `getPublicProductionOrigin()`).
 *
 * Regra de ouro: em hipótese alguma usa `VERCEL_URL` ou `VERCEL_BRANCH_URL`
 * (URLs de deployment/preview protegidas pelo login SSO da Vercel, que
 * devolvem a tela `vercel.com/login?next=/sso-api...` para o cliente final).
 * Em produção, também rejeita `localhost`.
 */

export const OFFICIAL_PRODUCTION_ORIGIN = 'https://www.marianemqnaildesigner.com.br';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const TEAM_PREVIEW_SUFFIX = '-marianequintilianomqdesigner-glitch.vercel.app';
const DEPLOYMENT_HASH_PATTERN = /^m-[a-z0-9]+-q-designer.*\.vercel\.app$/;

/** Verdadeiro para hosts de deployment/preview protegidos pelo SSO da Vercel. */
export function isPreviewDeploymentHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  if (!host) return true;
  if (host === 'm-q-designer.vercel.app') return false;
  if (host.endsWith(TEAM_PREVIEW_SUFFIX)) return true;
  if (DEPLOYMENT_HASH_PATTERN.test(host)) return true;
  return false;
}

function sanitizePublicOriginCandidate(
  rawValue: string | null | undefined,
): string | null {
  const trimmed = (rawValue ?? '').trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(
      /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`,
    );
  } catch {
    return null;
  }

  const hostname = parsed.hostname.toLowerCase();
  const isLocalHost = LOCAL_HOSTS.has(hostname);

  // Em produção, localhost nunca é origem pública válida para links.
  if (isLocalHost && isProductionRuntime()) return null;
  // Hosts de preview/deployment da Vercel são protegidos por login SSO.
  if (!isLocalHost && isPreviewDeploymentHost(hostname)) return null;
  // Host legado desativado (404 DEPLOYMENT_NOT_FOUND): nunca usar em links.
  if (hostname === 'm-q-designer.vercel.app') return null;
  // Somente HTTPS é aceito para links públicos (exceto localhost em dev).
  if (parsed.protocol !== 'https:' && !(isLocalHost && !isProductionRuntime())) {
    return null;
  }

  return parsed.origin.toLowerCase();
}

/**
 * Resolve SEMPRE o domínio público oficial de produção, nesta prioridade:
 * 1. PUBLIC_APP_URL, APP_URL, SITE_URL ou APP_BASE_URL saneados;
 * 2. VERCEL_PROJECT_PRODUCTION_URL (domínio oficial sem SSO);
 * 3. constante oficial `https://www.marianemqnaildesigner.com.br`.
 * O host legado `m-q-designer.vercel.app` é rejeitado (desativado).
 */
export function getPublicProductionOrigin(): string {
  const envCandidates = [
    process.env.PUBLIC_APP_URL,
    process.env.APP_URL,
    process.env.SITE_URL,
    process.env.APP_BASE_URL,
  ];

  for (const candidate of envCandidates) {
    const sanitized = sanitizePublicOriginCandidate(candidate);
    if (sanitized) return sanitized;
  }

  const projectProductionUrl = (
    process.env.VERCEL_PROJECT_PRODUCTION_URL ?? ''
  ).trim();
  if (projectProductionUrl) {
    const sanitized = sanitizePublicOriginCandidate(
      /^https?:\/\//i.test(projectProductionUrl)
        ? projectProductionUrl
        : `https://${projectProductionUrl}`,
    );
    if (sanitized) return sanitized;
  }

  return OFFICIAL_PRODUCTION_ORIGIN;
}

/**
 * Valida uma origem candidata (ex.: vinda de configuração ou de variável
 * legada). Candidatos de preview com SSO, localhost em produção ou valores
 * inválidos caem automaticamente para a origem pública de produção.
 */
export function resolveSafePublicOrigin(
  candidate?: string | null,
): string {
  return sanitizePublicOriginCandidate(candidate) ?? getPublicProductionOrigin();
}
