import { fileURLToPath } from 'node:url';
import path from 'node:path';
import express from 'express';
import { loadUser, requireAdmin, requireUser } from './auth.js';
import { adminRouter } from './routes/admin.js';
import { authRouter } from './routes/auth.js';
import { musicRouter } from './routes/music.js';
import { playerRouter } from './routes/player.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const isProd = process.env.NODE_ENV === 'production';

export function createApp({ db, music, clock = { now: () => new Date() } }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');
  app.locals.db = db;
  app.locals.music = music;
  app.locals.clock = clock;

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
  app.use('/api/admin', requireUser, requireAdmin, adminRouter);

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  app.use(express.static(path.join(root, 'public'), { maxAge: isProd ? '1h' : 0 }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    const status = Number.isInteger(err.status) ? err.status : 500;
    const code = status < 400 || status >= 500
      ? 'internal_error'
      : typeof err.code === 'string' ? err.code : status === 413 ? 'payload_too_large' : 'bad_request';
    if (status >= 500) console.error('[hypiak]', err);
    res.status(status).json({ error: code });
  });

  return app;
}
