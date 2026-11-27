import { Router } from 'express';
import { HttpError } from '../http-error.js';
import {
  clearFailures, createSession, deleteSession, lockedUntil, recordFailure,
  requireUser, sessionCookie, toUser,
} from '../auth.js';

export const authRouter = Router();

authRouter.post('/login', (req, res) => {
  const { db, clock } = req.app.locals;
  const now = clock.now();
  const body = req.body ?? {};
  const login = typeof body.login === 'string' ? body.login.trim().toLowerCase() : '';
  const pin = typeof body.pin === 'string' ? body.pin : '';
  const keys = { loginKey: `login:${login.slice(0, 64)}`, ipKey: `ip:${req.ip}` };

  const until = lockedUntil(db, [keys.loginKey, keys.ipKey], now);
  if (until) return res.status(423).json({ error: 'locked', until });

  const row = login ? db.prepare('SELECT * FROM users WHERE login = ?').get(login) : undefined;
  if (!row || row.active !== 1 || !/^\d{4}$/.test(pin) || row.pin !== pin) {
    recordFailure(db, keys, now);
    throw new HttpError(401, 'bad_credentials');
  }

  clearFailures(db, keys.loginKey);
  const token = createSession(db, row.id, now);
  res.setHeader('Set-Cookie', sessionCookie(token));
  res.json({ user: toUser(row) });
});

authRouter.post('/logout', (req, res) => {
  if (req.sessionToken) deleteSession(req.app.locals.db, req.sessionToken);
  res.setHeader('Set-Cookie', sessionCookie('', 0));
  res.status(204).end();
});

authRouter.get('/me', requireUser, (req, res) => {
  res.json({ user: req.user });
});
