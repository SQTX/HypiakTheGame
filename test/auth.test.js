import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { startTestApp } from './helpers.js';
import { loadUser, requireAdmin, createUser, generatePin } from '../server/auth.js';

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
