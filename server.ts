import 'dotenv/config';
import express from 'express';
import type { Request, RequestHandler, Response } from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveAdminPortalRoute } from './server/lib/adminAuth.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function readCliArg(flag: string): string | undefined {
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === flag && argv[i + 1]) {
      return argv[i + 1];
    }
    if (arg.startsWith(`${flag}=`)) {
      return arg.slice(flag.length + 1);
    }
  }
  return undefined;
}

const parsedCliPort = Number(readCliArg('--port'));
const PORT =
  Number.isFinite(parsedCliPort) && parsedCliPort > 0
    ? parsedCliPort
    : Number(process.env.PORT) || 3000;
const HOST = readCliArg('--host') || process.env.HOST || '0.0.0.0';
const isProduction = process.env.NODE_ENV === 'production';

type ApiHandler = (req: Request, res: Response) => Promise<unknown> | unknown;

function createLazyApiHandler(
  loader: () => Promise<{ default: ApiHandler }>,
  injectActionParam = false,
): RequestHandler {
  let cachedPromise: Promise<ApiHandler> | null = null;

  return async (req, res) => {
    try {
      if (injectActionParam && req.params.action) {
        req.query = { ...req.query, action: String(req.params.action) };
      }
      if (!cachedPromise) {
        cachedPromise = loader().then((mod) => mod.default);
      }
      const handler = await cachedPromise;
      await handler(req, res);
    } catch (err) {
      cachedPromise = null;
      console.error('[server] API handler error:', err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Erro interno ao processar a requisição.' });
      }
    }
  };
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '6mb' }));

  // Aplica cabeçalho X-Robots-Tag: noindex, nofollow em qualquer resposta da rota administrativa oculta
  app.use((req, res, next) => {
    const resolved = resolveAdminPortalRoute(req.path);
    if (resolved.isAdminPortal || req.path.startsWith('/api/admin')) {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    }
    next();
  });

  // Rotas Serverless montadas localmente com carregamento sob demanda para inicialização instantânea
  app.all('/api/health', createLazyApiHandler(() => import('./api/health.ts')));
  app.all('/api/admin/services', createLazyApiHandler(() => import('./api/admin/services.ts')));
  app.all('/api/admin/finance', createLazyApiHandler(() => import('./api/admin/finance.ts')));
  app.all('/api/admin/whatsapp-verifications/prepare-send', createLazyApiHandler(() => import('./api/admin/whatsapp-verifications/prepare-send.ts')));
  app.all('/api/admin/whatsapp-verifications/manage', createLazyApiHandler(() => import('./api/admin/whatsapp-verifications/manage.ts')));
  app.all('/api/admin/:action', createLazyApiHandler(() => import('./api/admin/[action].ts'), true));
  app.all('/api/client/:action', createLazyApiHandler(() => import('./api/client/[action].ts'), true));
  app.all('/api/whatsapp-auth/request-code', createLazyApiHandler(() => import('./api/whatsapp-auth/request-code.ts')));
  app.all('/api/whatsapp-auth/verify-code', createLazyApiHandler(() => import('./api/whatsapp-auth/verify-code.ts')));
  app.all('/api/whatsapp/dispatch', createLazyApiHandler(() => import('./api/whatsapp/dispatch.ts')));
  app.all('/api/pre-registration/create-token', createLazyApiHandler(() => import('./api/pre-registration/create-token.ts')));
  app.all('/api/pre-registration/validate', createLazyApiHandler(() => import('./api/pre-registration/validate.ts')));
  app.all('/api/pre-registration/complete', createLazyApiHandler(() => import('./api/pre-registration/complete.ts')));
  app.all('/api/push/dispatch', createLazyApiHandler(() => import('./api/push/dispatch.ts')));
  app.all('/api/account/delete', createLazyApiHandler(() => import('./api/account/delete.ts')));
  app.all('/api/auth/check-identity', createLazyApiHandler(() => import('./api/auth/check-identity.ts')));

  // Qualquer rota /api/* inexistente retorna JSON 404 em vez do index.html
  app.use('/api', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.status(404).json({ error: 'Endpoint não encontrado.' });
  });

  const httpServer = http.createServer(app);

  // Impede cache obsoleto de HTML, manifesto, version.json e scripts do Service Worker
  app.use((req, res, next) => {
    if (
      req.path === '/' ||
      req.path === '/index.html' ||
      req.path === '/version.json' ||
      req.path === '/manifest.webmanifest' ||
      req.path === '/sw.js' ||
      req.path === '/registerSW.js'
    ) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    }
    next();
  });

  if (!isProduction) {
    const viteReadyPromise = (async () => {
      const { createServer: createViteServer } = await import('vite');
      return createViteServer({
        server: {
          middlewareMode: true,
          hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
        },
        appType: 'spa',
      });
    })();

    viteReadyPromise.catch((err) => {
      console.error('Failed to initialize Vite dev middleware:', err);
    });

    app.use((req, res, next) => {
      viteReadyPromise
        .then((vite) => {
          vite.middlewares(req, res, next);
        })
        .catch((err) => {
          next(err);
        });
    });
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir, { index: false }));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.sendFile(indexFile);
      } else {
        res.status(503).send('Aplicação ainda não compilada.');
      }
    });
  }

  httpServer.on('error', (err) => {
    console.error('HTTP server failed to bind:', err);
    process.exit(1);
  });

  httpServer.listen(PORT, HOST, () => {
    console.log(`M&Q DESIGNER server listening on http://${HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
