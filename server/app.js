import { fileURLToPath } from 'node:url';
import path from 'node:path';
import express from 'express';
import { loadUser, requireAdmin, requireUser } from './auth.js';
import { HttpError } from './http-error.js';
import { adminRouter } from './routes/admin.js';
import { authRouter } from './routes/auth.js';
import { editionRouter } from './routes/edition.js';
import { musicRouter } from './routes/music.js';
import { playerRouter } from './routes/player.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

export function createApp({ db, music, clock = { now: () => new Date() }, backupDir = process.env.BACKUP_DIR ?? 'backups' }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');
  app.locals.db = db;
  app.locals.music = music;
  app.locals.clock = clock;
  app.locals.backupDir = backupDir; // kopia bazy przed resetem gry (null = bez kopii)

  // Zapisy z treścią muszą być JSON-em (blokuje proste formularze cross-site).
  app.use('/api', (req, res, next) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const hasBody = Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding'] !== undefined;
      if (hasBody && !req.is('application/json')) return res.status(415).json({ error: 'unsupported_media_type' });
    }
    next();
  });

  app.use(express.json());

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', uptime: process.uptime() });
  });

  app.get('/vendor/sortable.esm.js', (_req, res) => {
    res.sendFile(path.join(root, 'node_modules/sortablejs/modular/sortable.esm.js'));
  });

  app.use('/api', loadUser);
  app.use('/api', authRouter);
  app.use('/api', musicRouter);
  app.use('/api', playerRouter);
  app.use('/api/admin/edition', requireUser, requireAdmin, editionRouter);
  app.use('/api/admin', requireUser, requireAdmin, adminRouter);

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  app.use(express.static(path.join(root, 'public'), { maxAge: 0 }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    const status = Number.isInteger(err.status) ? err.status : 500;
    const code = status < 400
      ? 'internal_error'
      : err instanceof HttpError && typeof err.code === 'string' ? err.code
        : status >= 500 ? 'internal_error'
          : typeof err.code === 'string' ? err.code : status === 413 ? 'payload_too_large' : 'bad_request';
    if (status >= 500) console.error('[hypiak]', err);
    res.status(status).json({ error: code, ...(err instanceof HttpError ? err.details : null) });
  });

  return app;
}
