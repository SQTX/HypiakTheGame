import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../server/db.js';
import { DEFAULTS, LIMITS, getSettings, setSettings } from '../server/game/settings.js';
import { setPhase } from '../server/game/phases.js';
import { resetGame } from '../server/game/reset.js';
import { startTestApp, assertNoLeaks } from './helpers.js';

async function setup() {
  const app = await startTestApp();
  app.createUser({ login: 'boss', pin: '1111', isAdmin: true });
  app.createUser({ login: 'bobby', pin: '2222' });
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
  return { app, adminCk, bobCk, call };
}

test('settings: defaults and limits', () => {
  const db = openDb(':memory:');
  assert.deepEqual(DEFAULTS, { categoriesPerPlayer: 3, songsPerCategory: 1 });
  assert.deepEqual(LIMITS, { categoriesPerPlayer: [1, 10], songsPerCategory: [1, 5] });
  assert.deepEqual(getSettings(db), { categoriesPerPlayer: 3, songsPerCategory: 1 });
  // brak / zepsuty wiersz → wartość domyślna
  db.prepare("INSERT INTO settings (key, value) VALUES ('songsPerCategory', 'abc')").run();
  assert.deepEqual(getSettings(db), DEFAULTS);
  db.close();
});

test('settings: setSettings validates bounds and merges partial updates', () => {
  const db = openDb(':memory:');
  assert.deepEqual(setSettings(db, { songsPerCategory: 2 }), { categoriesPerPlayer: 3, songsPerCategory: 2 });
  assert.deepEqual(setSettings(db, { categoriesPerPlayer: 10 }), { categoriesPerPlayer: 10, songsPerCategory: 2 });
  assert.deepEqual(setSettings(db, { categoriesPerPlayer: 1, songsPerCategory: 5 }), { categoriesPerPlayer: 1, songsPerCategory: 5 });
  for (const bad of [
    { categoriesPerPlayer: 0 }, { categoriesPerPlayer: 11 }, { songsPerCategory: 0 }, { songsPerCategory: 6 },
    { songsPerCategory: 1.5 }, { songsPerCategory: '2' }, { songsPerCategory: null }, { other: 1 }, null, [], 'x',
  ]) {
    assert.throws(() => setSettings(db, bad), (e) => e.status === 400 && e.code === 'bad_settings', JSON.stringify(bad));
  }
  assert.deepEqual(getSettings(db), { categoriesPerPlayer: 1, songsPerCategory: 5 });
  db.close();
});

test('settings: locked outside setup; reset keeps settings', async () => {
  const db = openDb(':memory:');
  setSettings(db, { categoriesPerPlayer: 2, songsPerCategory: 3 });
  setPhase(db, 'categories_submit');
  assert.throws(() => setSettings(db, { songsPerCategory: 1 }), (e) => e.status === 409 && e.code === 'settings_locked');
  await resetGame(db);
  assert.deepEqual(getSettings(db), { categoriesPerPlayer: 2, songsPerCategory: 3 });
  assert.deepEqual(setSettings(db, { songsPerCategory: 1 }), { categoriesPerPlayer: 2, songsPerCategory: 1 });
  db.close();
});

test('admin settings API: get, put, validation, lock, admin only', async () => {
  const { app, call, bobCk } = await setup();
  try {
    assert.equal((await call('GET', '/api/admin/settings', undefined, bobCk)).status, 403);
    assert.equal((await call('PUT', '/api/admin/settings', { songsPerCategory: 2 }, bobCk)).status, 403);
    let r = await call('GET', '/api/admin/settings');
    assert.deepEqual(r, {
      status: 200,
      body: { settings: { categoriesPerPlayer: 3, songsPerCategory: 1 }, limits: { categoriesPerPlayer: [1, 10], songsPerCategory: [1, 5] }, editable: true },
    });
    r = await call('PUT', '/api/admin/settings', { songsPerCategory: 2, categoriesPerPlayer: 2 });
    assert.deepEqual(r, { status: 200, body: { settings: { categoriesPerPlayer: 2, songsPerCategory: 2 } } });
    r = await call('PUT', '/api/admin/settings', { songsPerCategory: 9 });
    assert.deepEqual(r, { status: 400, body: { error: 'bad_settings' } });
    setPhase(app.db, 'categories_submit');
    r = await call('GET', '/api/admin/settings');
    assert.equal(r.body.editable, false);
    assert.deepEqual(r.body.settings, { categoriesPerPlayer: 2, songsPerCategory: 2 });
    r = await call('PUT', '/api/admin/settings', { songsPerCategory: 1 });
    assert.deepEqual(r, { status: 409, body: { error: 'settings_locked' } });
  } finally {
    await app.close();
  }
});

test('state exposes settings to players without leaks', async () => {
  const { app, call, bobCk } = await setup();
  try {
    setSettings(app.db, { categoriesPerPlayer: 4, songsPerCategory: 2 });
    for (const phase of ['setup', 'categories_submit', 'songs_submit', 'closed']) {
      setPhase(app.db, phase);
      const r = await call('GET', '/api/state', undefined, bobCk);
      assert.deepEqual(r.body.settings, { categoriesPerPlayer: 4, songsPerCategory: 2 });
      assertNoLeaks(r.body, { allowLogin: 'bobby', otherLogins: ['boss'] });
    }
  } finally {
    await app.close();
  }
});

test('phase 1 honours categoriesPerPlayer', async () => {
  const { app, call, bobCk } = await setup();
  try {
    setSettings(app.db, { categoriesPerPlayer: 2 });
    setPhase(app.db, 'categories_submit');
    const put = (n) => call('PUT', '/api/categories/mine', { categories: Array.from({ length: n }, (_, i) => ({ name: `k${i}` })) }, bobCk);
    assert.deepEqual(await put(3), { status: 400, body: { error: 'too_many' } });
    assert.equal((await put(2)).status, 200);
    app.db.prepare("UPDATE game SET phase = 'setup'").run();
    setSettings(app.db, { categoriesPerPlayer: 5 });
    setPhase(app.db, 'categories_submit');
    assert.equal((await put(5)).status, 200);
    assert.deepEqual(await put(6), { status: 400, body: { error: 'too_many' } });
  } finally {
    await app.close();
  }
});

test('openDb migrates an old submissions table (no slot) keeping all rows, idempotent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hypiak-'));
  const path = join(dir, 'old.db');
  try {
    const old = new DatabaseSync(path);
    old.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY, login TEXT UNIQUE NOT NULL, pin TEXT NOT NULL, display_name TEXT NOT NULL,
        is_admin INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
      CREATE TABLE categories (id INTEGER PRIMARY KEY, author_id INTEGER NOT NULL REFERENCES users(id), name TEXT NOT NULL,
        description TEXT, status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'rejected')),
        qualified TEXT CHECK (qualified IN ('auto', 'extra')), created_at TEXT NOT NULL);
      CREATE TABLE tracks (spotify_id TEXT PRIMARY KEY, title TEXT NOT NULL, artists TEXT NOT NULL, album TEXT, year INTEGER, cover_url TEXT);
      CREATE TABLE submissions (id INTEGER PRIMARY KEY, category_id INTEGER NOT NULL REFERENCES categories(id),
        user_id INTEGER NOT NULL REFERENCES users(id), spotify_id TEXT NOT NULL REFERENCES tracks(spotify_id),
        created_at TEXT NOT NULL, UNIQUE (category_id, user_id));
      INSERT INTO users (id, login, pin, display_name, created_at) VALUES (1, 'a', '1111', 'A', 'now'), (2, 'b', '2222', 'B', 'now');
      INSERT INTO categories (id, author_id, name, qualified, created_at) VALUES (1, 1, 'K1', 'auto', 'now'), (2, 2, 'K2', 'auto', 'now');
      INSERT INTO tracks (spotify_id, title, artists) VALUES ('mock-001', 'T1', 'A1'), ('mock-002', 'T2', 'A2');
      INSERT INTO submissions (id, category_id, user_id, spotify_id, created_at) VALUES
        (7, 1, 1, 'mock-001', 't1'), (8, 1, 2, 'mock-001', 't2'), (9, 2, 1, 'mock-002', 't3');
    `);
    old.close();
    for (let i = 0; i < 2; i++) {
      const db = openDb(path);
      const cols = db.prepare('PRAGMA table_info(submissions)').all();
      const slot = cols.find((c) => c.name === 'slot');
      assert.ok(slot, 'slot column');
      assert.equal(slot.notnull, 1);
      assert.deepEqual(
        db.prepare('SELECT id, category_id, user_id, spotify_id, created_at, slot FROM submissions ORDER BY id').all().map((r) => ({ ...r })),
        [
          { id: 7, category_id: 1, user_id: 1, spotify_id: 'mock-001', created_at: 't1', slot: 0 },
          { id: 8, category_id: 1, user_id: 2, spotify_id: 'mock-001', created_at: 't2', slot: 0 },
          { id: 9, category_id: 2, user_id: 1, spotify_id: 'mock-002', created_at: 't3', slot: 0 },
        ],
      );
      assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
      // nowe ograniczenia: drugi slot dozwolony, ta sama piosenka / ten sam slot nie
      db.prepare("INSERT INTO submissions (category_id, user_id, spotify_id, created_at, slot) VALUES (1, 1, 'mock-002', 'x', 1)").run();
      assert.throws(() => db.prepare("INSERT INTO submissions (category_id, user_id, spotify_id, created_at, slot) VALUES (1, 1, 'mock-001', 'x', 2)").run());
      assert.throws(() => db.prepare("INSERT INTO submissions (category_id, user_id, spotify_id, created_at, slot) VALUES (2, 1, 'mock-001', 'x', 0)").run());
      assert.throws(() => db.prepare("INSERT INTO submissions (category_id, user_id, spotify_id, created_at, slot) VALUES (2, 1, 'ghost', 'x', 3)").run());
      db.prepare('DELETE FROM submissions WHERE slot = 1').run();
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('settings: refuses lowering limits below existing data (409 settings_conflict)', async () => {
  const db = openDb(':memory:');
  const user = (login) => Number(db.prepare("INSERT INTO users (login, pin, display_name, created_at) VALUES (?, '1111', ?, 'now')").run(login, login).lastInsertRowid);
  const a = user('a');
  const b = user('b');
  const cat = (author, status = 'active') => Number(db.prepare("INSERT INTO categories (author_id, name, status, qualified, created_at) VALUES (?, 'k', ?, 'auto', 'now')").run(author, status).lastInsertRowid);
  setSettings(db, { categoriesPerPlayer: 5, songsPerCategory: 3 });
  const c1 = cat(a);
  cat(a);
  cat(a);
  cat(a, 'rejected'); // odrzucone się nie liczą
  cat(b);
  db.prepare("INSERT INTO tracks (spotify_id, title, artists) VALUES ('mock-001', 'T', 'A'), ('mock-002', 'T', 'A')").run();
  db.prepare("INSERT INTO submissions (category_id, user_id, spotify_id, created_at, slot) VALUES (?, ?, 'mock-001', 'now', 0), (?, ?, 'mock-002', 'now', 2)").run(c1, b, c1, b);
  const conflict = (partial) => assert.throws(() => setSettings(db, partial), (e) => e.status === 409 && e.code === 'settings_conflict', JSON.stringify(partial));
  conflict({ categoriesPerPlayer: 2 });
  conflict({ songsPerCategory: 2 });
  conflict({ songsPerCategory: 1, categoriesPerPlayer: 3 }); // jedna zła wartość blokuje całość
  assert.deepEqual(getSettings(db), { categoriesPerPlayer: 5, songsPerCategory: 3 });
  assert.deepEqual(setSettings(db, { categoriesPerPlayer: 3, songsPerCategory: 3 }), { categoriesPerPlayer: 3, songsPerCategory: 3 });
  assert.deepEqual(setSettings(db, { categoriesPerPlayer: 10, songsPerCategory: 5 }), { categoriesPerPlayer: 10, songsPerCategory: 5 }); // podnoszenie zawsze ok
  db.prepare('DELETE FROM submissions WHERE slot = 2').run();
  assert.deepEqual(setSettings(db, { songsPerCategory: 1 }).songsPerCategory, 1);
  db.close();
});

test('admin: switching the phase back to setup is refused (400 use_reset); API maps settings_conflict', async () => {
  const { app, call, bobCk } = await setup();
  try {
    setPhase(app.db, 'categories_submit');
    let r = await call('POST', '/api/admin/game/phase', { phase: 'setup' });
    assert.deepEqual(r, { status: 400, body: { error: 'use_reset' } });
    assert.equal(app.db.prepare('SELECT phase FROM game').get().phase, 'categories_submit');
    app.db.prepare("UPDATE game SET phase = 'setup'").run();
    r = await call('POST', '/api/admin/game/phase', { phase: 'setup' });
    assert.deepEqual(r, { status: 400, body: { error: 'use_reset' } });
    // settings_conflict przez API
    const bob = app.db.prepare("SELECT id FROM users WHERE login = 'bobby'").get().id;
    for (let i = 0; i < 3; i++) app.db.prepare("INSERT INTO categories (author_id, name, created_at) VALUES (?, 'k', 'now')").run(bob);
    r = await call('PUT', '/api/admin/settings', { categoriesPerPlayer: 2 });
    assert.deepEqual(r, { status: 409, body: { error: 'settings_conflict' } });
    assert.equal((await call('PUT', '/api/admin/settings', { categoriesPerPlayer: 2 }, bobCk)).status, 403);
  } finally {
    await app.close();
  }
});

test('stale submissions with slot >= songsPerCategory never show up or score', async () => {
  const { app, call, bobCk } = await setup();
  try {
    const { songsForCategory } = await import('../server/game/songs.js');
    const { adminSongs, computeResults, rankingRows } = await import('../server/game/results.js');
    const ids = Object.fromEntries(app.db.prepare('SELECT login, id FROM users').all().map((u) => [u.login, u.id]));
    const c = Number(app.db.prepare("INSERT INTO categories (author_id, name, qualified, created_at) VALUES (?, 'K', 'auto', 'now')").run(ids.boss).lastInsertRowid);
    app.db.prepare("INSERT INTO tracks (spotify_id, title, artists) VALUES ('mock-001', 'T1', 'A'), ('mock-002', 'T2', 'A')").run();
    // N = 1 (domyślnie); slot 1 to pozostałość po wyższym limicie
    app.db.prepare("INSERT INTO submissions (category_id, user_id, spotify_id, created_at, slot) VALUES (?, ?, 'mock-001', 'now', 0), (?, ?, 'mock-002', 'now', 1)").run(c, ids.boss, c, ids.boss);
    assert.deepEqual(songsForCategory(app.db, c).map((s) => s.spotifyId), ['mock-001']);
    assert.deepEqual(adminSongs(app.db)[0].songs.map((s) => s.track.spotifyId), ['mock-001']);
    setPhase(app.db, 'songs_vote');
    const r = await call('GET', '/api/rankings', undefined, bobCk);
    assert.deepEqual(r.body.categories[0].songs.map((s) => s.spotifyId), ['mock-001']);
    // stary ranking z nieaktualną piosenką: ignorowana przy liczeniu
    app.db.prepare("INSERT INTO song_rankings (voter_id, category_id, ranking, saved_at) VALUES (?, ?, '[\"mock-002\",\"mock-001\"]', 'now')").run(ids.bobby, c);
    const res = computeResults(app.db);
    assert.deepEqual(res.categories[0].songs.map((s) => [s.track.spotifyId, s.points]), [['mock-001', 3]]);
    assert.deepEqual(rankingRows(app.db).map((x) => x.spotifyId), ['mock-001']);
    const admin = await call('GET', '/api/admin/songs');
    assert.deepEqual(admin.body.categories[0].songs.map((s) => s.track.spotifyId), ['mock-001']);
  } finally {
    await app.close();
  }
});
