import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import { auditRouter } from './src/server/routes/audit.ts';
import { authRouter } from './src/server/routes/auth.ts';
import { dashboardRouter } from './src/server/routes/dashboard.ts';
import { financeRouter } from './src/server/routes/finance.ts';
import { hppRouter } from './src/server/routes/hpp.ts';
import { inventoryOpsRouter } from './src/server/routes/inventoryOps.ts';
import { masterInventoryRouter } from './src/server/routes/masterInventory.ts';
import { masterProductsRouter } from './src/server/routes/masterProducts.ts';
import { masterRecipesRouter } from './src/server/routes/masterRecipes.ts';
import { masterSuppliersRouter } from './src/server/routes/masterSuppliers.ts';
import { posRouter } from './src/server/routes/pos.ts';
import { purchasingOpsRouter } from './src/server/routes/purchasingOps.ts';
import { reportsRouter } from './src/server/routes/reports.ts';
import { settingsRouter } from './src/server/routes/settings.ts';
import { usersRouter } from './src/server/routes/users.ts';

async function startServer(): Promise<void> {
  const app = express();
  const port = Number(process.env['PORT'] ?? 3000);
  const isProd = process.env['NODE_ENV'] === 'production';

  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  app.use('/api/settings/backup-restore', (req, res, next) => {
    const hasAuthHeader = typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ');
    const hasSessionCookie = typeof req.headers.cookie === 'string' && req.headers.cookie.includes('gavii_session=');
    if (!hasAuthHeader && !hasSessionCookie) {
      res.status(401).json({ error: 'Sesi tidak ditemukan. Silakan masuk terlebih dahulu.' });
      return;
    }
    express.json({ limit: '20mb' })(req, res, next);
  });
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', app: 'Gavii POS & Backoffice' });
  });

  app.use('/api/auth', authRouter);
  app.use('/api/users', usersRouter);
  app.use('/api/audit-logs', auditRouter);
  app.use('/api/settings', settingsRouter);
  app.use('/api/dashboard', dashboardRouter);
  app.use('/api/master', masterProductsRouter);
  app.use('/api/master', masterInventoryRouter);
  app.use('/api/master/suppliers', masterSuppliersRouter);
  app.use('/api/master/recipes', masterRecipesRouter);
  app.use('/api/pos', posRouter);
  app.use('/api/inventory', inventoryOpsRouter);
  app.use('/api/purchasing', purchasingOpsRouter);
  app.use('/api/hpp', hppRouter);
  app.use('/api/finance', financeRouter);
  app.use('/api/reports', reportsRouter);

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Endpoint API tidak ditemukan.' });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const errObj = err as { type?: string; status?: number; statusCode?: number } | null;
    if (errObj?.type === 'entity.too.large' || errObj?.status === 413) {
      if (!res.headersSent) {
        res.status(413).json({ error: 'Ukuran data yang dikirim melebihi batas maksimal server.' });
      }
      return;
    }
    if (errObj?.type === 'entity.parse.failed' || (err instanceof SyntaxError && errObj?.status === 400)) {
      if (!res.headersSent) {
        res.status(400).json({ error: 'Format data JSON tidak valid.' });
      }
      return;
    }
    console.error('Unhandled server error:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Terjadi kesalahan internal pada server.' });
    }
  });

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Gavii POS & Backoffice listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((error) => {
  console.error('Failed to start Gavii server:', error);
  process.exit(1);
});
