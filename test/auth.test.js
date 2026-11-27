import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { startTestApp } from './helpers.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../server/db.js';
import { loadUser, requireAdmin, createUser, generatePin, purgeExpired, clearLoginFailures } from '../server/auth.js';

const post = (t, path, body, cookie) =>
  fetch(`${t.base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });

async function withApp(fn) {
  const t = await startTestApp();
  try { await fn(t); } finally { await t.close(); }
}

test('login with leading-zero PIN works; cookie attributes; /me and logout', () => withApp(async (t) => {
  const id = t.createUser({ login: 'ala', pin: '0042', displayName: 'Ala' });
  const res = await post(t, '/api/login', { login: '  ALA ', pin: '0042' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { user: { id, login: 'ala', displayName: 'Ala', isAdmin: false } });
  const sc = res.headers.getSetCookie().find((c) => c.startsWith('sid='));
  assert.match(sc, /HttpOnly/i);
  assert.match(sc, /SameSite=Lax/i);
  assert.match(sc, /Path=\//);
  assert.match(sc, /Max-Age=2592000/);
  assert.doesNotMatch(sc, /Secure/i);
  const cookie = sc.split(';')[0];
  const me = await fetch(`${t.base}/api/me`, { headers: { cookie } });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).user.login, 'ala');
  const out = await post(t, '/api/logout', {}, cookie);
  assert.equal(out.status, 204);
  assert.equal((await fetch(`${t.base}/api/me`, { headers: { cookie } })).status, 401);
}));

test('/me without session is 401 unauthenticated', () => withApp(async (t) => {
  const res = await fetch(`${t.base}/api/me`);
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: 'unauthenticated' });
}));

test('unknown login and wrong PIN give identical 401 bodies', () => withApp(async (t) => {
  t.createUser({ login: 'ala', pin: '1234' });
  const a = await post(t, '/api/login', { login: 'nobody', pin: '1234' });
  const b = await post(t, '/api/login', { login: 'ala', pin: '9999' });
  assert.equal(a.status, 401);
  assert.equal(b.status, 401);
  assert.equal(await a.text(), await b.text());
  assert.deepEqual(await (await post(t, '/api/login', { login: 'ala', pin: 5 })).json(), { error: 'bad_credentials' });
}));

test('5 wrong PINs lock the login even for the correct PIN until +15 min', () => withApp(async (t) => {
  t.createUser({ login: 'ala', pin: '1234' });
  for (let i = 0; i < 5; i++) assert.equal((await post(t, '/api/login', { login: 'ala', pin: '0000' })).status, 401);
  const locked = await post(t, '/api/login', { login: 'ala', pin: '1234' });
  assert.equal(locked.status, 423);
  const body = await locked.json();
  assert.equal(body.error, 'locked');
  assert.equal(body.until, '2026-12-01T12:15:00.000Z');
  t.clock.set(new Date('2026-12-01T12:15:01Z'));
  assert.equal((await post(t, '/api/login', { login: 'ala', pin: '1234' })).status, 200);
}));

test('counter resets after lock expires and on success', () => withApp(async (t) => {
  t.createUser({ login: 'ala', pin: '1234' });
  for (let i = 0; i < 4; i++) await post(t, '/api/login', { login: 'ala', pin: '0000' });
  assert.equal((await post(t, '/api/login', { login: 'ala', pin: '1234' })).status, 200);
  for (let i = 0; i < 4; i++) await post(t, '/api/login', { login: 'ala', pin: '0000' });
  assert.equal((await post(t, '/api/login', { login: 'ala', pin: '1234' })).status, 200);
}));

test('IP locks after 30 failures within 15 min; stale window restarts', () => withApp(async (t) => {
  t.createUser({ login: 'ala', pin: '1234' });
  for (let i = 0; i < 29; i++) await post(t, '/api/login', { login: `x${i}`, pin: '0000' });
  t.clock.set(new Date('2026-12-01T12:16:00Z'));
  for (let i = 0; i < 29; i++) await post(t, '/api/login', { login: `y${i}`, pin: '0000' });
  assert.equal((await post(t, '/api/login', { login: 'ala', pin: '1234' })).status, 200);
  await post(t, '/api/login', { login: 'z1', pin: '0000' });
  await post(t, '/api/login', { login: 'z2', pin: '0000' });
  assert.equal((await post(t, '/api/login', { login: 'ala', pin: '1234' })).status, 423);
  t.clock.set(new Date('2026-12-01T12:32:00Z'));
  assert.equal((await post(t, '/api/login', { login: 'ala', pin: '1234' })).status, 200);
}));

test('inactive user cannot log in; deactivated user session stops working', () => withApp(async (t) => {
  const id = t.createUser({ login: 'ala', pin: '1234' });
  const cookie = await t.login('ala', '1234');
  t.db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(id);
  assert.equal((await fetch(`${t.base}/api/me`, { headers: { cookie } })).status, 401);
  assert.equal(t.db.prepare('SELECT COUNT(*) c FROM sessions').get().c, 0);
  const res = await post(t, '/api/login', { login: 'ala', pin: '1234' });
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: 'bad_credentials' });
}));

test('expired session is treated as absent and deleted', () => withApp(async (t) => {
  t.createUser({ login: 'ala', pin: '1234' });
  const cookie = await t.login('ala', '1234');
  t.clock.set(new Date('2027-01-05T12:00:00Z'));
  assert.equal((await fetch(`${t.base}/api/me`, { headers: { cookie } })).status, 401);
  assert.equal(t.db.prepare('SELECT COUNT(*) c FROM sessions').get().c, 0);
}));

test('helper login throws a clear error on failure', () => withApp(async (t) => {
  await assert.rejects(t.login('nobody', '1234'), /login failed: 401/);
}));

test('requireAdmin: 401 anonymous, 403 non-admin, 200 admin', () => withApp(async (t) => {
  t.createUser({ login: 'ala', pin: '1111' });
  t.createUser({ login: 'adm', pin: '2222', isAdmin: true });
  const app = express();
  app.locals.db = t.db;
  app.locals.clock = t.clock;
  app.use(express.json());
  app.use(loadUser);
  app.get('/x', requireAdmin, (_req, res) => res.json({ ok: true }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => res.status(err.status).json({ error: err.code }));
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  try {
    const url = `http://127.0.0.1:${server.address().port}/x`;
    assert.equal((await fetch(url)).status, 401);
    const user = await fetch(url, { headers: { cookie: await t.login('ala', '1111') } });
    assert.equal(user.status, 403);
    assert.deepEqual(await user.json(), { error: 'forbidden' });
    assert.equal((await fetch(url, { headers: { cookie: await t.login('adm', '2222') } })).status, 200);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
}));

test('createUser validates and normalizes', () => withApp(async (t) => {
  const r = createUser(t.db, { login: ' Bob.1 ', displayName: 'Bob' }, t.clock.now());
  assert.match(r.pin, /^\d{4}$/);
  assert.equal(t.db.prepare('SELECT login FROM users WHERE id = ?').get(r.id).login, 'bob.1');
  const code = (fn) => { try { fn(); } catch (e) { return `${e.status} ${e.code}`; } };
  assert.equal(code(() => createUser(t.db, { login: 'BOB.1', displayName: 'x' })), '400 login_taken');
  assert.equal(code(() => createUser(t.db, { login: 'a', displayName: 'x' })), '400 bad_login');
  assert.equal(code(() => createUser(t.db, { login: 'ok', displayName: 'x', pin: '123' })), '400 bad_pin');
  assert.equal(createUser(t.db, { login: 'zero', displayName: 'x', pin: '0001' }).pin, '0001');
  assert.match(generatePin(), /^\d{4}$/);
}));

const failN = async (t, n, login = 'ala', pin = '0000') => {
  for (let i = 0; i < n; i++) await post(t, '/api/login', { login, pin });
};
const lockUntil = async (t) => (await (await post(t, '/api/login', { login: 'ala', pin: '1234' })).json()).until;

test('login lock escalates 15m, 30m, 1h, ... capped at 4h; success resets', () => withApp(async (t) => {
  t.createUser({ login: 'ala', pin: '1234' });
  const expected = [15, 30, 60, 120, 240, 240];
  for (const mins of expected) {
    const start = t.clock.now();
    await failN(t, 5);
    assert.equal(await lockUntil(t), new Date(start.getTime() + mins * 60_000).toISOString());
    t.clock.set(new Date(start.getTime() + mins * 60_000 + 1000));
  }
  assert.equal((await post(t, '/api/login', { login: 'ala', pin: '1234' })).status, 200);
  const start = t.clock.now();
  await failN(t, 5);
  assert.equal(await lockUntil(t), new Date(start.getTime() + 15 * 60_000).toISOString());
}));

test('purgeExpired keeps login rows with lock history until 24h after the lock', () => withApp(async (t) => {
  const now = t.clock.now();
  const iso = (ms) => new Date(now.getTime() + ms).toISOString();
  const a = t.db.prepare('INSERT INTO login_attempts (key, failed_count, first_failed_at, locked_until, lock_count) VALUES (?, 5, ?, ?, ?)');
  a.run('login:hist', iso(-2 * 3600_000), iso(-3600_000), 2);
  a.run('login:old', iso(-30 * 3600_000), iso(-25 * 3600_000), 2);
  a.run('login:clean', iso(-2 * 3600_000), iso(-3600_000), 0);
  purgeExpired(t.db, now);
  assert.deepEqual(t.db.prepare('SELECT key FROM login_attempts ORDER BY key').all().map((r) => r.key), ['login:hist']);
}));

test('clearLoginFailures removes the normalized login row', () => withApp(async (t) => {
  t.createUser({ login: 'ala', pin: '1234' });
  await failN(t, 5);
  clearLoginFailures(t.db, ' ALA ');
  assert.equal((await post(t, '/api/login', { login: 'ala', pin: '1234' })).status, 200);
}));

test('openDb migrates a login_attempts table lacking lock_count', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hypiak-'));
  const path = join(dir, 'old.db');
  try {
    const old = new DatabaseSync(path);
    old.exec('CREATE TABLE login_attempts (key TEXT PRIMARY KEY, failed_count INTEGER NOT NULL, first_failed_at TEXT, locked_until TEXT)');
    old.close();
    for (let i = 0; i < 2; i++) {
      const db = openDb(path);
      assert.ok(db.prepare('PRAGMA table_info(login_attempts)').all().some((c) => c.name === 'lock_count'));
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('purgeExpired deletes login rows with lock history but no lock once 24h stale', () => withApp(async (t) => {
  const now = t.clock.now();
  const iso = (ms) => new Date(now.getTime() + ms).toISOString();
  const a = t.db.prepare('INSERT INTO login_attempts (key, failed_count, first_failed_at, locked_until, lock_count) VALUES (?, 2, ?, NULL, 2)');
  a.run('login:stale', iso(-25 * 3600_000));
  a.run('login:recent', iso(-3600_000));
  purgeExpired(t.db, now);
  assert.deepEqual(t.db.prepare('SELECT key FROM login_attempts').all().map((r) => r.key), ['login:recent']);
}));
