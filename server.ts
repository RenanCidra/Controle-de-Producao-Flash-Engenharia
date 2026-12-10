import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import apiRouter from './src/routes.ts';
import { apiRateLimit } from './src/middleware/request-protection.ts';
import { TokenService } from './src/services/token.service.ts';
import { startNotificationEscalationWorker } from './src/modules/notifications/notifications.service.ts';
import { startMediaRetentionWorker } from './src/modules/storage/media-retention.service.ts';
import { ensureIncrementalMigrations } from './src/db/ensure-migrations.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const localPreviewAuth = process.env.DEV_PREVIEW_AUTH === 'true';
  if (localPreviewAuth && process.env.NODE_ENV === 'production') {
    throw new Error('DEV_PREVIEW_AUTH não pode ser habilitado em produção.');
  }
  if (process.env.NODE_ENV === 'production') TokenService.assertConfigured();
  const configuredPort = Number.parseInt(process.env.PORT || '', 10);
  const PORT = Number.isInteger(configuredPort) && configuredPort > 0 && configuredPort <= 65535
    ? configuredPort
    : 3000;
  const frameAncestors = new Set(["'self'", 'https://aistudio.google.com']);
  for (const origin of (process.env.CSP_FRAME_ANCESTORS || '').split(/\s+/).filter(Boolean)) {
    try {
      const parsed = new URL(origin);
      if (parsed.protocol === 'https:' && parsed.origin === origin) frameAncestors.add(origin);
    } catch {
      // Ignore malformed values instead of weakening the frame policy.
    }
  }
  const trustedProxyHops = Number.parseInt(process.env.TRUST_PROXY_HOPS || (process.env.K_SERVICE ? '1' : '0'), 10);
  app.set('trust proxy', Number.isInteger(trustedProxyHops) && trustedProxyHops > 0 ? trustedProxyHops : false);
  app.disable('x-powered-by');

  const allowedOrigins = new Set((process.env.CORS_ALLOWED_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => {
      try { return new URL(origin).origin === origin; } catch { return false; }
    }));
  if (process.env.APP_URL) {
    try {
      allowedOrigins.add(new URL(process.env.APP_URL).origin);
    } catch { /* ignore invalid URL */ }
  }
  app.use(cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.has(origin)) return callback(null, true);
      try {
        const originUrl = new URL(origin);
        if (originUrl.host.endsWith('.run.app')) return callback(null, true);
      } catch { /* ignore */ }
      return callback(null, false);
    },
  }));
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    res.setHeader('Content-Security-Policy', [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "img-src 'self' data: blob:",
      "font-src 'self' data: https://fonts.gstatic.com",
      "connect-src 'self'",
      "media-src 'self' blob:",
      "worker-src 'self' blob:",
      "base-uri 'self'",
      "object-src 'none'",
      `frame-ancestors ${[...frameAncestors].join(' ')}`,
      "form-action 'self'",
    ].join('; '));
    if (process.env.NODE_ENV === 'production') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });
  // Apply the IP limit before JSON/form parsing to reduce unauthenticated resource pressure.
  app.use('/api', apiRateLimit);
  app.use(express.json({ limit: '12mb', strict: true }));
  app.use(express.urlencoded({ extended: false, limit: '64kb', parameterLimit: 100 }));

  // Mount ERP API
  app.use('/api', apiRouter);

  // Frontend Integration (Vite Middleware in dev / Static files in prod)
  if (process.env.NODE_ENV === 'production') {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get('*', (req, res) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  } else {
    // In development mode, dynamically mount Vite dev server as middleware
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  // Global Error Handler
  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err?.type === 'entity.too.large' || err?.status === 413) {
      return res.status(413).json({ error: 'O tamanho total enviado excede o limite permitido.' });
    }
    console.error('Unhandled server error:', err);
    res.status(500).json({ error: 'Erro interno no servidor. Consulte os logs do sistema.' });
  });

  if (!localPreviewAuth) {
    try {
      await ensureIncrementalMigrations();
    } catch (err) {
      console.error('Startup incremental schema check failed (continuing startup):', err);
    }
  }

  const bindAddress = process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1';
  app.listen(PORT, bindAddress, () => {
    console.log(`🚀 NexusERP Fullstack Server running at http://${bindAddress}:${PORT}`);
    console.log('📦 Database connectivity is reported by GET /api/health.');
    if (!localPreviewAuth) {
      startNotificationEscalationWorker(60_000);
      startMediaRetentionWorker(24 * 60 * 60 * 1000);
    }
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

