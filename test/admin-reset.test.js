import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startTestApp } from './helpers.js';
import { setPhase, setSchedule, defaultSchedule } from '../server/game/phases.js';

async function seeded(opts) {
  const app = await startTestApp(opts);
  const adminId = app.createUser({ login: 'admin', pin: '0000', isAdmin: true });
  const bobId = app.createUser({ login: 'bob', pin: '1111' });
  const admin = await app.login('admin', '0000');
  const bob = await app.login('bob', '1111');
  const now = app.clock.now();
  const catId = Number(
    app.db.prepare("INSERT INTO categories (author_id, name, status, qualified, created_at) VALUES (?, 'K', 'active', 'auto', ?)").run(bobId, now.toISOString()).lastInsertRowid,
  );
  app.db.prepare('INSERT INTO category_votes (voter_id, category_id, points) VALUES (?, ?, 3)').run(adminId, catId);
  app.db.prepare("INSERT INTO tracks (spotify_id, title, artists) VALUES ('mock-001', 'T', 'A')").run();
  app.db.prepare("INSERT INTO submissions (category_id, user_id, spotify_id, created_at) VALUES (?, ?, 'mock-001', ?)").run(catId, bobId, now.toISOString());
  app.db.prepare("INSERT INTO song_rankings (voter_id, category_id, ranking, saved_at) VALUES (?, ?, '[\"mock-001\"]', ?)").run(adminId, catId, now.toISOString());
  setSchedule(app.db, defaultSchedule(now));
  setPhase(app.db, 'songs_vote', { now });
  const call = (cookie, body) =>
    fetch(`${app.base}/api/admin/game/reset`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { app, admin, bob, call };
}

const count = (db, t) => db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n;
const GAME = ['categories', 'category_votes', 'tracks', 'submissions', 'song_rankings', 'phase_schedule', 'phase_log'];

test('reset: requires admin and exact confirmation, changes nothing otherwise', async () => {
  const { app, admin, bob, call } = await seeded();
  try {
    assert.equal((await call(bob, { confirm: 'RESET' })).status, 403);
    for (const body of [{}, { confirm: 'reset' }, { confirm: 'tak' }]) {
      const r = await call(admin, body);
      assert.deepEqual([r.status, await r.json()], [400, { error: 'confirm_required' }]);
    }
    for (const t of GAME) assert.ok(count(app.db, t) > 0, t);
    assert.equal(app.db.prepare('SELECT phase FROM game').get().phase, 'songs_vote');
  } finally {
    await app.close();
  }
});

test('reset: wipes game data, keeps accounts and sessions, phase → setup', async () => {
  const { app, admin, call } = await seeded();
  try {
    const r = await call(admin, { confirm: 'RESET' });
    assert.deepEqual([r.status, await r.json()], [200, { phase: 'setup', backup: null }]);
    for (const t of GAME) assert.equal(count(app.db, t), 0, t);
    assert.equal(app.db.prepare('SELECT phase FROM game').get().phase, 'setup');
    assert.equal(count(app.db, 'users'), 2);
    const me = await fetch(`${app.base}/api/me`, { headers: { cookie: admin } });
    assert.equal(me.status, 200); // sesja admina przetrwała
    const st = await (await fetch(`${app.base}/api/state`, { headers: { cookie: admin } })).json();
    assert.equal(st.phase, 'setup');
  } finally {
    await app.close();
  }
});

test('reset: writes a backup copy with the old data first', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hypiak-reset-'));
  const { app, admin, call } = await seeded({ backupDir: dir });
  try {
    const body = await (await call(admin, { confirm: 'RESET' })).json();
    assert.match(body.backup, /^hypiak-przed-resetem-\d{4}-\d{2}-\d{2}-\d{4}\.db$/);
    assert.deepEqual(readdirSync(dir), [body.backup]);
    const copy = new DatabaseSync(path.join(dir, body.backup), { readOnly: true });
    assert.equal(count(copy, 'categories'), 1);
    assert.equal(copy.prepare('SELECT phase FROM game').get().phase, 'songs_vote');
    copy.close();
    assert.equal(count(app.db, 'categories'), 0);
  } finally {
    await app.close();
    if (existsSync(dir)) rmSync(dir, { recursive: true });
  }
});
