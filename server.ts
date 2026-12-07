import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import healthHandler from './api/health.ts';
import portalCheckHandler from './api/admin/portal-check.ts';
import sendLoginCodeHandler from './api/admin/send-login-code.ts';
import verifyLoginCodeHandler from './api/admin/verify-login-code.ts';
import adminSessionHandler from './api/admin/session.ts';
import createInviteHandler from './api/admin/create-invite.ts';
import invitesHandler from './api/admin/invites.ts';
import revokeInviteHandler from './api/admin/revoke-invite.ts';
import verifyInviteHandler from './api/admin/verify-invite.ts';
import acceptInviteHandler from './api/admin/accept-invite.ts';
import adminServicesHandler from './api/admin/services.ts';
import clientActionHandler from './api/client/[action].ts';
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
  app.all('/api/admin/portal-check', async (req, res) => {
    await portalCheckHandler(req, res);
  });
  app.all('/api/admin/send-login-code', async (req, res) => {
    await sendLoginCodeHandler(req, res);
  });
  app.all('/api/admin/verify-login-code', async (req, res) => {
    await verifyLoginCodeHandler(req, res);
  });
  app.all('/api/admin/session', async (req, res) => {
    await adminSessionHandler(req, res);
  });
  app.all('/api/admin/create-invite', async (req, res) => {
    await createInviteHandler(req, res);
  });
  app.all('/api/admin/invites', async (req, res) => {
    await invitesHandler(req, res);
  });
  app.all('/api/admin/revoke-invite', async (req, res) => {
    await revokeInviteHandler(req, res);
  });
  app.all('/api/admin/verify-invite', async (req, res) => {
    await verifyInviteHandler(req, res);
  });
  app.all('/api/admin/accept-invite', async (req, res) => {
    await acceptInviteHandler(req, res);
  });
  app.all('/api/admin/services', async (req, res) => {
    await adminServicesHandler(req, res);
  });
  app.all('/api/client/:action', async (req, res) => {
    req.query = { ...req.query, action: String(req.params.action) };
    await clientActionHandler(req, res);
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
