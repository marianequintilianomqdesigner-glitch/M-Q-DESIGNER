import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import healthHandler from './api/health.ts';
import adminActionHandler from './api/admin/[action].ts';
import adminServicesHandler from './api/admin/services.ts';
import adminFinanceHandler from './api/admin/finance.ts';
import clientActionHandler from './api/client/[action].ts';
import whatsappDispatchHandler from './api/whatsapp/dispatch.ts';
import preRegCreateTokenHandler from './api/pre-registration/create-token.ts';
import preRegValidateHandler from './api/pre-registration/validate.ts';
import preRegCompleteHandler from './api/pre-registration/complete.ts';
import pushDispatchHandler from './api/push/dispatch.ts';
import accountDeleteHandler from './api/account/delete.ts';
import { resolveAdminPortalRoute } from './server/lib/adminAuth.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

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

  // Rotas Serverless montadas localmente com o mesmo handler de produção (/api/*)
  app.all('/api/health', async (req, res) => {
    await healthHandler(req, res);
  });
  app.all('/api/admin/services', async (req, res) => {
    await adminServicesHandler(req, res);
  });
  app.all('/api/admin/finance', async (req, res) => {
    await adminFinanceHandler(req, res);
  });
  app.all('/api/admin/:action', async (req, res) => {
    req.query = { ...req.query, action: String(req.params.action) };
    await adminActionHandler(req, res);
  });
  app.all('/api/client/:action', async (req, res) => {
    req.query = { ...req.query, action: String(req.params.action) };
    await clientActionHandler(req, res);
  });
  app.all('/api/whatsapp/dispatch', async (req, res) => {
    await whatsappDispatchHandler(req, res);
  });
  app.all('/api/pre-registration/create-token', async (req, res) => {
    await preRegCreateTokenHandler(req, res);
  });
  app.all('/api/pre-registration/validate', async (req, res) => {
    await preRegValidateHandler(req, res);
  });
  app.all('/api/pre-registration/complete', async (req, res) => {
    await preRegCompleteHandler(req, res);
  });
  app.all('/api/push/dispatch', async (req, res) => {
    await pushDispatchHandler(req, res);
  });
  app.all('/api/account/delete', async (req, res) => {
    await accountDeleteHandler(req, res);
  });

  // Qualquer rota /api/* inexistente retorna JSON 404 em vez do index.html
  app.use('/api', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.status(404).json({ error: 'Endpoint não encontrado.' });
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir, { index: false }));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(503).send('Aplicação ainda não compilada.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`M&Q DESIGNER server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
