import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from './db.ts';
import { HttpError } from './lib/util.ts';
import { resolveSession, SESSION_COOKIE, type SessionUser, type Permission } from './lib/security.ts';
import type { Ctx } from './services/context.ts';
import { requirePerm } from './services/context.ts';
import { registerRoutes } from './routes.ts';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: SessionUser;
      sessionToken?: string;
    }
  }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function clientIp(req: Request): string | null {
  return (req.ip ?? req.socket.remoteAddress ?? null)?.replace(/^::ffff:/, '') ?? null;
}

export type Handler = (ctx: Ctx, req: Request, res: Response) => unknown | Promise<unknown>;

/** Wrap a handler: require login (+ optional permission) and send the JSON result. */
export function makeHandler(db: Db) {
  return (perm: Permission | null, fn: Handler) => async (req: Request, res: Response) => {
    if (!req.user) throw new HttpError(401, 'Not signed in');
    if (req.user.must_change_password && !req.path.endsWith('/change-password')) throw new HttpError(403, 'You must change your password before continuing');
    const ctx: Ctx = { db, user: req.user, ip: clientIp(req) };
    if (perm) requirePerm(ctx, perm);
    const out = await fn(ctx, req, res);
    if (!res.headersSent) res.json(out ?? { ok: true });
  };
}

export function createApp(db: Db, opts: { staticDir?: string } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', process.env.TRUST_PROXY === '1' ? 1 : false);

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; media-src 'self' blob:; frame-ancestors 'none'",
    );
    if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.use('/api', express.json({ limit: '15mb' }));

  // CSRF defence: state-changing API calls must be JSON (forms cannot send it cross-site) and same-origin.
  app.use('/api', (req, _res, next) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!req.is('application/json')) return next(new HttpError(415, 'Content-Type must be application/json'));
      const origin = req.get('origin');
      if (origin && req.get('host') && new URL(origin).host !== req.get('host')) return next(new HttpError(403, 'Cross-origin request blocked'));
    }
    next();
  });

  app.use('/api', (req, _res, next) => {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    req.sessionToken = token;
    req.user = resolveSession(db, token);
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'medisave', time: new Date().toISOString(), demo: process.env.SEED_DEMO !== '0' });
  });

  registerRoutes(app, db, makeHandler(db));

  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'API route not found')));

  const staticDir = opts.staticDir;
  if (staticDir && existsSync(join(staticDir, 'index.html'))) {
    app.use(express.static(staticDir, { index: false, maxAge: '1h' }));
    app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(join(staticDir, 'index.html')));
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message, ...(err.details && typeof err.details === 'object' ? err.details : {}) });
      return;
    }
    const e = err as { type?: string; status?: number; message?: string };
    if (e?.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Malformed JSON' });
      return;
    }
    if (e?.type === 'entity.too.large') {
      res.status(413).json({ error: 'Upload too large' });
      return;
    }
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  });
  return app;
}
