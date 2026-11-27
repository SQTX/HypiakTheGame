import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startTestApp } from './helpers.js';
import { setPhase, setSchedule, defaultSchedule } from '../server/game/phases.js';
import { resetGame } from '../server/game/reset.js';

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
    assert.match(body.backup, /^hypiak-przed-resetem-\d{4}-\d{2}-\d{2}-\d{6}-[0-9a-f]{6}\.db$/);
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

const BACKUP_RE = /^hypiak-przed-resetem-\d{4}-\d{2}-\d{2}-\d{6}-[0-9a-f]{6}\.db$/;
const isWindows = process.platform === 'win32';

test('reset: two resets in the same minute keep two distinct backups, the first with the real data', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hypiak-reset-'));
  const { app, admin, call } = await seeded({ backupDir: dir });
  try {
    const first = (await (await call(admin, { confirm: 'RESET' })).json()).backup;
    const second = (await (await call(admin, { confirm: 'RESET' })).json()).backup; // ten sam zegar testowy
    assert.notEqual(first, second);
    assert.match(first, BACKUP_RE);
    assert.match(second, BACKUP_RE);
    assert.deepEqual(readdirSync(dir).sort(), [first, second].sort());
    const a = new DatabaseSync(path.join(dir, first), { readOnly: true });
    assert.equal(count(a, 'categories'), 1);
    assert.equal(a.prepare('SELECT phase FROM game').get().phase, 'songs_vote');
    a.close();
    const b = new DatabaseSync(path.join(dir, second), { readOnly: true });
    assert.equal(count(b, 'categories'), 0);
    b.close();
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('reset: backup file 0600 and backup dir 0700 (also an existing dir)', { skip: isWindows }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'hypiak-reset-'));
  const dir = path.join(root, 'backups');
  mkdirSync(dir);
  chmodSync(dir, 0o755);
  const { app, admin, call } = await seeded({ backupDir: dir });
  try {
    const name = (await (await call(admin, { confirm: 'RESET' })).json()).backup;
    assert.equal(statSync(path.join(dir, name)).mode & 0o777, 0o600);
    assert.equal(statSync(dir).mode & 0o777, 0o700);
  } finally {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('reset: never overwrites an existing backup (409 backup_exists, nothing deleted)', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hypiak-reset-'));
  const { app } = await seeded();
  try {
    const now = new Date(2026, 11, 1, 13, 5, 9);
    const taken = 'hypiak-przed-resetem-2026-12-01-130509-abcdef.db';
    writeFileSync(path.join(dir, taken), 'keep me');
    await assert.rejects(resetGame(app.db, { now, backupDir: dir, suffix: () => 'abcdef' }), (e) => e.status === 409 && e.code === 'backup_exists');
    assert.equal(count(app.db, 'categories'), 1);
    assert.equal(app.db.prepare('SELECT phase FROM game').get().phase, 'songs_vote');
    assert.deepEqual(readdirSync(dir), [taken]);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('reset: retention keeps the 10 newest reset backups, other files untouched', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hypiak-reset-'));
  const { app } = await seeded();
  try {
    const old = Array.from({ length: 12 }, (_, i) => `hypiak-przed-resetem-2026-11-${String(i + 10).padStart(2, '0')}-120000-00000${i % 10}.db`);
    const others = ['hypiak-2026-11-01-1200.db', 'hypiak-przed-resetem-2026-11-01-1200.db', 'notes.txt'];
    for (const f of [...old, ...others]) writeFileSync(path.join(dir, f), 'x');
    const created = await resetGame(app.db, { now: new Date(2026, 11, 1, 13, 0, 0), backupDir: dir });
    const left = readdirSync(dir);
    const resets = left.filter((f) => BACKUP_RE.test(f)).sort();
    assert.equal(resets.length, 10);
    assert.ok(resets.includes(path.basename(created)));
    assert.deepEqual(resets.filter((f) => f !== path.basename(created)), old.slice(-9).sort());
    for (const f of others) assert.ok(left.includes(f), f);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('reset: odd entries in the backup dir never abort the reset; retention still applies', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hypiak-reset-'));
  const { app, admin, call } = await seeded({ backupDir: dir });
  try {
    // 11 starych „kopii”; najstarsza jest katalogiem, więc jej usunięcie (rmSync bez recursive) rzuca błąd
    const old = Array.from({ length: 11 }, (_, i) => `hypiak-przed-resetem-2026-11-${String(i + 10).padStart(2, '0')}-120000-00000${i % 10}.db`);
    mkdirSync(path.join(dir, old[0]));
    for (const f of old.slice(1)) writeFileSync(path.join(dir, f), 'x');
    const errors = [];
    const orig = console.error;
    console.error = (...args) => errors.push(args.join(' '));
    let r;
    try {
      r = await call(admin, { confirm: 'RESET' });
    } finally {
      console.error = orig;
    }
    const body = await r.json();
    assert.equal(r.status, 200, JSON.stringify(body));
    assert.match(body.backup, BACKUP_RE);
    for (const t of GAME) assert.equal(count(app.db, t), 0, t);
    assert.equal(app.db.prepare('SELECT phase FROM game').get().phase, 'setup');
    const copy = new DatabaseSync(path.join(dir, body.backup), { readOnly: true });
    assert.equal(count(copy, 'categories'), 1);
    copy.close();
    // wpis-katalog jest pomijany (nie jest plikiem), zwykłe pliki przycięte do 10 najnowszych
    assert.ok(existsSync(path.join(dir, old[0])));
    const files = readdirSync(dir).filter((f) => BACKUP_RE.test(f) && f !== old[0]);
    assert.equal(files.length, 10);
    assert.ok(files.includes(body.backup));
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('reset: when wiping fails, data stays, the fresh backup is removed and old backups are untouched', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hypiak-reset-'));
  const { app, admin, call } = await seeded({ backupDir: dir });
  try {
    const old = Array.from({ length: 10 }, (_, i) => `hypiak-przed-resetem-2026-11-${String(i + 10).padStart(2, '0')}-120000-00000${i}.db`);
    for (const f of old) writeFileSync(path.join(dir, f), 'x');
    app.db.exec("CREATE TRIGGER block_reset BEFORE DELETE ON categories BEGIN SELECT RAISE(ABORT, 'blocked'); END;");
    const orig = console.error;
    console.error = () => {};
    let r;
    try {
      r = await call(admin, { confirm: 'RESET' });
    } finally {
      console.error = orig;
    }
    assert.equal(r.status, 500);
    assert.equal(count(app.db, 'categories'), 1);
    assert.equal(app.db.prepare('SELECT phase FROM game').get().phase, 'songs_vote');
    assert.deepEqual(readdirSync(dir).sort(), [...old].sort());
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
