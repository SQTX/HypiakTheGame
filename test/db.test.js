import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';

test('openDb tworzy wiersz game z fazą setup', () => {
  const db = openDb(':memory:');
  const row = db.prepare('SELECT phase FROM game WHERE id = 1').get();
  assert.equal(row.phase, 'setup');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM game').get().n, 1);
});

test('schemat jest idempotentny (ponowne otwarcie tej samej bazy)', async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'hypiak-'));
  const file = join(dir, 'sub', 'test.db');
  const a = openDb(file);
  a.close();
  const b = openDb(file);
  assert.equal(b.prepare('SELECT COUNT(*) AS n FROM game').get().n, 1);
  b.close();
});

test('klucze obce są włączone', () => {
  const db = openDb(':memory:');
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
});

test('category_votes.points = 2 jest odrzucane', () => {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO users (login, pin, display_name, created_at) VALUES ('a','x','A','now')").run();
  db.prepare("INSERT INTO categories (author_id, name, created_at) VALUES (1,'c','now')").run();
  assert.throws(() => db.prepare('INSERT INTO category_votes (voter_id, category_id, points) VALUES (1,1,2)').run());
  db.prepare('INSERT INTO category_votes (voter_id, category_id, points) VALUES (1,1,3)').run();
});
