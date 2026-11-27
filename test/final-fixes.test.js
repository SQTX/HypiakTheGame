import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers.js';
import { setPhase, setSchedule, getGame } from '../server/game/phases.js';
import { HttpError } from '../server/http-error.js';

async function setup(opts) {
  const app = await startTestApp(opts);
  const admin = app.createUser({ login: 'boss', pin: '1111', isAdmin: true });
  const bob = app.createUser({ login: 'bobby', pin: '2222' });
  const adminCk = await app.login('boss', '1111');
  const bobCk = await app.login('bobby', '2222');
  const call = async (method, path, body, ck = adminCk) => {
    const res = await fetch(app.base + path, {
      method,
      headers: { cookie: ck, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  return { app, admin, bob, adminCk, bobCk, call };
}

test('manual switch into a phase whose deadline passed -> 400 deadline_passed; ok after moving deadline', async () => {
  const { app, call, bobCk } = await setup();
  try {
    setSchedule(app.db, { categories_submit: '2026-11-30T12:00:00.000Z', categories_vote: '2026-12-10T12:00:00.000Z' });
    setPhase(app.db, 'categories_vote');
    const r = await call('POST', '/api/admin/game/phase', { phase: 'categories_submit' });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, 'deadline_passed');
    assert.equal(getGame(app.db).phase, 'categories_vote');
    setSchedule(app.db, { categories_submit: '2026-12-05T12:00:00.000Z' });
    assert.equal((await call('POST', '/api/admin/game/phase', { phase: 'categories_submit' })).status, 200);
    const st = await call('GET', '/api/state', undefined, bobCk);
    assert.equal(st.body.phase, 'categories_submit');
  } finally { await app.close(); }
});

test('player removing a voted category soft-deletes it instead of 500', async () => {
  const { app, call, bob, admin, bobCk } = await setup();
  try {
    setSchedule(app.db, { categories_submit: '2026-12-05T12:00:00.000Z', categories_vote: '2026-12-10T12:00:00.000Z' });
    setPhase(app.db, 'categories_submit');
    const ins = (name) => Number(app.db.prepare("INSERT INTO categories (author_id, name, qualified, created_at) VALUES (?, ?, 'auto', 'now') RETURNING id").get(bob, name).id);
    const voted = ins('voted');
    const plain = ins('plain');
    app.db.prepare('INSERT INTO category_votes (voter_id, category_id, points) VALUES (?, ?, 3)').run(admin, voted);
    const r = await call('PUT', '/api/categories/mine', { categories: [] }, bobCk);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.categories, []);
    const row = app.db.prepare('SELECT status, qualified FROM categories WHERE id = ?').get(voted);
    assert.equal(row.status, 'rejected');
    assert.equal(row.qualified, null);
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM category_votes').get().n, 1);
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM categories WHERE id = ?').get(plain).n, 0);
  } finally { await app.close(); }
});

test('HttpError with string code from a provider reaches the client (502 music_unavailable)', async () => {
  const music = { name: 'x', async search() { throw new HttpError(502, 'music_unavailable'); }, async getTrack() { return null; } };
  const { app, call, bobCk } = await setup({ music });
  try {
    setPhase(app.db, 'songs_submit');
    const r = await call('GET', '/api/music/search?q=abc', undefined, bobCk);
    assert.equal(r.status, 502);
    assert.equal(r.body.error, 'music_unavailable');
  } finally { await app.close(); }
});

test('forward jump from before songs_submit into songs_submit/songs_vote/closed -> use_confirm', async () => {
  const { app, call } = await setup();
  try {
    setSchedule(app.db, { songs_submit: '2026-12-10T00:00:00.000Z', songs_vote: '2026-12-11T00:00:00.000Z' });
    for (const from of ['setup', 'categories_select']) {
      for (const to of ['songs_submit', 'songs_vote', 'closed']) {
        setPhase(app.db, from);
        const r = await call('POST', '/api/admin/game/phase', { phase: to });
        assert.equal(r.body.error, 'use_confirm', `${from} -> ${to}`);
        assert.equal(getGame(app.db).phase, from);
      }
    }
    setPhase(app.db, 'songs_submit');
    assert.equal((await call('POST', '/api/admin/game/phase', { phase: 'songs_vote' })).status, 200);
  } finally { await app.close(); }
});

test('writes with a body require application/json (415); bodyless writes pass', async () => {
  const { app, bobCk } = await setup();
  try {
    const r = await fetch(`${app.base}/api/login`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{"login":"bobby","pin":"2222"}' });
    assert.equal(r.status, 415);
    assert.equal((await r.json()).error, 'unsupported_media_type');
    const r2 = await fetch(`${app.base}/api/login`, { method: 'POST', body: '{"login":"bobby","pin":"2222"}' });
    assert.equal(r2.status, 415);
    const ok = await fetch(`${app.base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify({ login: 'bobby', pin: '2222' }) });
    assert.equal(ok.status, 200);
    const out = await fetch(`${app.base}/api/logout`, { method: 'POST', headers: { cookie: bobCk } });
    assert.ok(out.status < 300);
    assert.equal((await fetch(`${app.base}/api/health`)).status, 404);
  } finally { await app.close(); }
});
