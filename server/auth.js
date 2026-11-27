import crypto from 'node:crypto';
import { HttpError } from './http-error.js';

export const SESSION_MAX_AGE_S = 30 * 24 * 60 * 60;
const LOCK_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILS = 5;
const IP_MAX_FAILS = 30;
const LOCK_MAX_MS = 4 * 60 * 60 * 1000;

export function generatePin() {
  return String(crypto.randomInt(0, 10000)).padStart(4, '0');
}

export function toUser(row) {
  return { id: row.id, login: row.login, displayName: row.display_name, isAdmin: row.is_admin === 1 };
}

export function createUser(db, { login, displayName, pin, isAdmin = false }, now = new Date()) {
  const normalized = String(login ?? '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{2,32}$/.test(normalized)) throw new HttpError(400, 'bad_login');
  const finalPin = pin === undefined || pin === null ? generatePin() : pin;
  if (typeof finalPin !== 'string' || !/^\d{4}$/.test(finalPin)) throw new HttpError(400, 'bad_pin');
  try {
    const r = db
      .prepare('INSERT INTO users (login, pin, display_name, is_admin, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(normalized, finalPin, String(displayName ?? '').trim() || normalized, isAdmin ? 1 : 0, now.toISOString());
    return { id: Number(r.lastInsertRowid), pin: finalPin };
  } catch (err) {
    if (/UNIQUE/i.test(String(err.message))) throw new HttpError(400, 'login_taken');
    throw err;
  }
}

export function createSession(db, userId, now) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(now.getTime() + SESSION_MAX_AGE_S * 1000);
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, userId, expires.toISOString());
  return token;
}

export function deleteSession(db, token) {
  db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

export function parseCookies(header) {
  const out = {};
  for (const part of String(header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k && !(k in out)) out[k] = part.slice(i + 1).trim();
  }
  return out;
}

export function sessionCookie(token, maxAgeS = SESSION_MAX_AGE_S) {
  return `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeS}`;
}

export function loadUser(req, _res, next) {
  req.user = null;
  req.sessionToken = null;
  const token = parseCookies(req.headers.cookie).sid;
  if (!token) return next();
  const { db, clock } = req.app.locals;
  const row = db
    .prepare(
      `SELECT s.expires_at, u.id, u.login, u.display_name, u.is_admin, u.active
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`,
    )
    .get(token);
  if (!row) return next();
  if (row.expires_at <= clock.now().toISOString() || row.active !== 1) {
    deleteSession(db, token);
    return next();
  }
  req.user = toUser(row);
  req.sessionToken = token;
  next();
}

export function requireUser(req, _res, next) {
  if (!req.user) return next(new HttpError(401, 'unauthenticated'));
  next();
}

export function requireAdmin(req, _res, next) {
  if (!req.user) return next(new HttpError(401, 'unauthenticated'));
  if (!req.user.isAdmin) return next(new HttpError(403, 'forbidden'));
  next();
}

// --- lockout ---

export function lockedUntil(db, keys, now) {
  const iso = now.toISOString();
  let latest = null;
  for (const key of keys) {
    const row = db.prepare('SELECT locked_until FROM login_attempts WHERE key = ?').get(key);
    if (row?.locked_until && row.locked_until > iso && (!latest || row.locked_until > latest)) latest = row.locked_until;
  }
  return latest;
}

export function recordFailure(db, { loginKey, ipKey }, now) {
  const iso = now.toISOString();
  const lockIso = new Date(now.getTime() + LOCK_MS).toISOString();
  const get = (k) => db.prepare('SELECT * FROM login_attempts WHERE key = ?').get(k);
  const put = (k, count, first, locked, lockCount = 0) =>
    db
      .prepare(
        `INSERT INTO login_attempts (key, failed_count, first_failed_at, locked_until, lock_count) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET failed_count = excluded.failed_count,
           first_failed_at = excluded.first_failed_at, locked_until = excluded.locked_until,
           lock_count = excluded.lock_count`,
      )
      .run(k, count, first, locked, lockCount);

  const l = get(loginKey);
  const lExpired = l?.locked_until && l.locked_until <= iso;
  const lCount = (l && !lExpired ? l.failed_count : 0) + 1;
  let lockCount = l?.lock_count ?? 0;
  let loginLock = null;
  if (lCount >= LOGIN_MAX_FAILS) {
    lockCount += 1;
    loginLock = new Date(now.getTime() + Math.min(LOCK_MS * 2 ** (lockCount - 1), LOCK_MAX_MS)).toISOString();
  }
  put(loginKey, lCount, l && !lExpired ? l.first_failed_at : iso, loginLock, lockCount);

  const p = get(ipKey);
  const windowStart = new Date(now.getTime() - LOCK_MS).toISOString();
  const pStale = !p || (p.locked_until && p.locked_until <= iso) || !p.first_failed_at || p.first_failed_at < windowStart;
  const pCount = (pStale ? 0 : p.failed_count) + 1;
  put(ipKey, pCount, pStale ? iso : p.first_failed_at, pCount >= IP_MAX_FAILS ? lockIso : null);
}

export function clearFailures(db, key) {
  db.prepare('DELETE FROM login_attempts WHERE key = ?').run(key);
}

export function clearLoginFailures(db, login) {
  clearFailures(db, `login:${String(login).trim().toLowerCase().slice(0, 64)}`);
}

export function purgeExpired(db, now) {
  const iso = now.toISOString();
  const windowStart = new Date(now.getTime() - LOCK_MS).toISOString();
  const dayAgo = new Date(now.getTime() - 24 * 3600_000).toISOString();
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(iso);
  db.prepare(
    `DELETE FROM login_attempts
     WHERE ((locked_until IS NULL OR locked_until < ?) AND (first_failed_at IS NULL OR first_failed_at < ?)
            AND (key NOT LIKE 'login:%' OR lock_count = 0))
        OR (key LIKE 'login:%' AND COALESCE(locked_until, first_failed_at) < ?)`,
  ).run(iso, windowStart, dayAgo);
}
