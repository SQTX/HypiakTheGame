import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers.js';
import { setPhase, setSchedule, getGame } from '../server/game/phases.js';

async function setup() {
  const app = await startTestApp();
  const admin = app.createUser({ login: 'boss', pin: '1111', isAdmin: true });
  const bob = app.createUser({ login: 'bobby', pin: '2222' });
  const cookie = await app.login('boss', '1111');
  const call = async (method, path, body, ck = cookie) => {
    const res = await fetch(app.base + path, {
      method,
      headers: { cookie: ck, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  return { app, admin, bob, call, cookie };
}

test('non-admin gets 403, anonymous 401', async () => {
  const { app, call } = await setup();
  try {
    const ck = await app.login('bobby', '2222');
    assert.equal((await call('GET', '/api/admin/users', undefined, ck)).status, 403);
    assert.equal((await call('GET', '/api/admin/users', undefined, '')).status, 401);
  } finally { await app.close(); }
});

test('create user returns 4-digit pin; duplicate login 400; list shape', async () => {
  const { app, call, admin } = await setup();
  try {
    let r = await call('POST', '/api/admin/users', { login: 'newbie', displayName: ' Nowy ' });
    assert.equal(r.status, 200);
    assert.match(r.body.pin, /^\d{4}$/);
    r = await call('POST', '/api/admin/users', { login: 'newbie' });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, 'login_taken');
    r = await call('POST', '/api/admin/users', { login: 'zzz', displayName: 'x'.repeat(41) });
    assert.equal(r.body.error, 'bad_name');
    r = await call('GET', '/api/admin/users');
    assert.equal(r.body.users.length, 3);
    assert.deepEqual(r.body.users[0], { id: admin, login: 'boss', displayName: 'boss', pin: '1111', isAdmin: true, active: true });
    assert.equal(r.body.users[2].displayName, 'Nowy');
  } finally { await app.close(); }
});

test('patch: validation, self protection, 404', async () => {
  const { app, call, admin, bob } = await setup();
  try {
    assert.equal((await call('PATCH', `/api/admin/users/${admin}`, { active: false })).body.error, 'self');
    assert.equal((await call('PATCH', `/api/admin/users/${admin}`, { isAdmin: false })).body.error, 'self');
    assert.equal((await call('PATCH', `/api/admin/users/${bob}`, { pin: '12' })).body.error, 'bad_pin');
    assert.equal((await call('PATCH', `/api/admin/users/${bob}`, { active: 'no' })).body.error, 'bad_body');
    assert.equal((await call('PATCH', '/api/admin/users/999', { active: true })).status, 404);
    const r = await call('PATCH', `/api/admin/users/${bob}`, { displayName: 'Bob', isAdmin: true });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { id: bob, login: 'bobby', displayName: 'Bob', pin: '2222', isAdmin: true, active: true });
  } finally { await app.close(); }
});

test('deactivate kills sessions; reactivate allows login', async () => {
  const { app, call, bob } = await setup();
  try {
    const ck = await app.login('bobby', '2222');
    assert.equal((await call('GET', '/api/me', undefined, ck)).status, 200);
    assert.equal((await call('PATCH', `/api/admin/users/${bob}`, { active: false })).status, 200);
    assert.equal((await call('GET', '/api/me', undefined, ck)).status, 401);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').get(bob).n, 0);
    await call('PATCH', `/api/admin/users/${bob}`, { active: true });
    await app.login('bobby', '2222');
  } finally { await app.close(); }
});

test('PIN change unlocks a locked login', async () => {
  const { app, call, bob } = await setup();
  try {
    const bad = () => fetch(`${app.base}/api/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: 'bobby', pin: '0000' }),
    });
    for (let i = 0; i < 5; i++) await bad();
    assert.equal((await bad()).status, 423);
    assert.equal((await call('PATCH', `/api/admin/users/${bob}`, { pin: '5555' })).status, 200);
    assert.equal((await app.login('bobby', '5555')).startsWith('sid='), true);
  } finally { await app.close(); }
});

test('schedule: GET game, out of order 400, bad date, unknown key, null deletes', async () => {
  const { app, call } = await setup();
  try {
    let r = await call('GET', '/api/admin/game');
    assert.equal(r.body.phase, 'setup');
    assert.ok(r.body.defaults.reveal);
    r = await call('PUT', '/api/admin/game/schedule', { categories_submit: '2026-12-10T00:00:00Z', categories_vote: '2026-12-09T00:00:00Z' });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, 'schedule_order');
    assert.equal((await call('PUT', '/api/admin/game/schedule', { categories_submit: 'nope' })).body.error, 'bad_date');
    assert.equal((await call('PUT', '/api/admin/game/schedule', { foo: null })).body.error, 'bad_body');
    assert.equal((await call('PUT', '/api/admin/game/schedule', { categories_submit: '2026-12-10T00:00:00Z' })).status, 204);
    assert.equal(getGame(app.db).schedule.categories_submit, '2026-12-10T00:00:00.000Z');
    assert.equal((await call('PUT', '/api/admin/game/schedule', { categories_submit: null })).status, 204);
    assert.equal(getGame(app.db).schedule.categories_submit, null);
  } finally { await app.close(); }
});

test('phase: bad_phase, schedule_missing, use_confirm forward vs back, B11 keeps rankings', async () => {
  const { app, call, bob, admin } = await setup();
  try {
    assert.equal((await call('POST', '/api/admin/game/phase', { phase: 'x' })).body.error, 'bad_phase');
    assert.equal((await call('POST', '/api/admin/game/phase', { phase: 'categories_vote' })).body.error, 'schedule_missing');
    assert.equal((await call('POST', '/api/admin/game/phase', { phase: 'songs_submit' })).body.error, 'use_confirm');
    assert.equal((await call('POST', '/api/admin/game/phase', { phase: 'categories_select' })).body.phase, 'categories_select');

    const cat = Number(app.db.prepare("INSERT INTO categories (author_id, name, status, qualified, created_at) VALUES (?, 'c', 'active', 'auto', ?) RETURNING id").get(admin, 'now').id);
    app.db.prepare("INSERT INTO song_rankings (voter_id, category_id, ranking, saved_at) VALUES (?, ?, '[]', 'now')").run(bob, cat);
    setSchedule(app.db, { songs_submit: '2026-12-10T00:00:00.000Z', songs_vote: '2026-12-11T00:00:00.000Z' });
    setPhase(app.db, 'songs_vote');
    const r = await call('POST', '/api/admin/game/phase', { phase: 'songs_submit' });
    assert.equal(r.status, 200);
    assert.equal(getGame(app.db).phase, 'songs_submit');
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM song_rankings').get().n, 1);
    const log = app.db.prepare('SELECT by_user_id FROM phase_log ORDER BY id DESC LIMIT 1').get();
    assert.equal(log.by_user_id, admin);
  } finally { await app.close(); }
});

test('progress counts match seeded actions', async () => {
  const { app, call, bob, admin } = await setup();
  try {
    const ins = (author, name, status, q) => Number(app.db.prepare('INSERT INTO categories (author_id, name, status, qualified, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id').get(author, name, status, q, 'now').id);
    const c1 = ins(bob, 'a', 'active', 'auto');
    const c2 = ins(bob, 'b', 'active', null);
    ins(bob, 'c', 'rejected', null);
    app.db.prepare("INSERT INTO category_votes (voter_id, category_id, points) VALUES (?, ?, 3)").run(admin, c1);
    app.db.prepare("INSERT INTO tracks (spotify_id, title, artists) VALUES ('t1', 't', 'a')").run();
    app.db.prepare("INSERT INTO submissions (category_id, user_id, spotify_id, created_at) VALUES (?, ?, 't1', 'now')").run(c1, bob);
    app.db.prepare("INSERT INTO submissions (category_id, user_id, spotify_id, created_at) VALUES (?, ?, 't1', 'now')").run(c2, bob);
    app.db.prepare("INSERT INTO song_rankings (voter_id, category_id, ranking, saved_at) VALUES (?, ?, '[]', 'now')").run(bob, c1);
    app.db.prepare("UPDATE users SET active = 0 WHERE id = ?").run(bob);
    const r = await call('GET', '/api/admin/progress');
    assert.equal(r.status, 200);
    assert.equal(r.body.phase, 'setup');
    assert.deepEqual(r.body.totals, { categories: 2, qualified: 1, players: 1, songsPerCategory: 1 });
    const [a, b] = r.body.players;
    assert.deepEqual(a, { id: admin, displayName: 'boss', active: true, categories: 0, categoryVotes: 1, songs: 0, rankings: 0 });
    assert.deepEqual(b, { id: bob, displayName: 'bobby', active: false, categories: 2, categoryVotes: 0, songs: 1, rankings: 1 });
  } finally { await app.close(); }
});

test('PIN change revokes sessions, keeping the acting admin own session', async () => {
  const { app, call, bob, admin, cookie } = await setup();
  try {
    const old = await app.login('bobby', '2222');
    assert.equal((await call('GET', '/api/me', undefined, old)).status, 200);
    assert.equal((await call('PATCH', `/api/admin/users/${bob}`, { pin: '3333' })).status, 200);
    assert.equal((await call('GET', '/api/me', undefined, old)).status, 401);
    assert.equal((await call('PATCH', `/api/admin/users/${admin}`, { pin: '4444' })).status, 200);
    assert.equal((await call('GET', '/api/me', undefined, cookie)).status, 200);
  } finally { await app.close(); }
});
