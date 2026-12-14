import { isMailerConfigured } from '../server/lib/mailer.ts';
import {
  checkDatabaseHealth,
  type DatabaseHealthStatus,
} from '../server/lib/supabaseAdmin.ts';

export interface ApiRequestLike {
  method?: string;
}

export interface ApiResponseLike {
  status(code: number): ApiResponseLike;
  setHeader(name: string, value: string): void;
  json(payload: unknown): void;
}

export interface HealthPayload {
  readonly status: 'ok' | 'degraded';
  readonly service: 'mariane-quintiliano-api';
  readonly timestamp: string;
  readonly checks: {
    readonly api: 'operational';
    readonly database: DatabaseHealthStatus;
    readonly smtp: 'configured' | 'not_configured';
  };
}

/**
 * Serverless Function: GET /api/health
 * Retorna o status sanitizado da infraestrutura sem expor credenciais, URLs ou detalhes internos.
 */
export default async function handler(
  req: ApiRequestLike,
  res: ApiResponseLike,
): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ error: 'Método não permitido.' });
    return;
  }

  const databaseStatus = await checkDatabaseHealth();
  const smtpStatus = isMailerConfigured() ? 'configured' : 'not_configured';

  const payload: HealthPayload = {
    status: databaseStatus === 'unreachable' ? 'degraded' : 'ok',
    service: 'mariane-quintiliano-api',
    timestamp: new Date().toISOString(),
    checks: {
      api: 'operational',
      database: databaseStatus,
      smtp: smtpStatus,
    },
  };

  res.status(200).json(payload);
}
