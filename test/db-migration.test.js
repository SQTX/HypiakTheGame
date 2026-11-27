import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrateSubmissionsSlot, openDb } from '../server/db.js';

test('openDb sets busy_timeout to 5000 ms', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hypiak-'));
  try {
    const db = openDb(join(dir, 'x.db'));
    assert.equal(db.prepare('PRAGMA busy_timeout').get().timeout, 5000);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function migratedDbWithSlots() {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO users (id, login, pin, display_name, created_at) VALUES (1, 'a', '1111', 'A', 'now');
    INSERT INTO categories (id, author_id, name, qualified, created_at) VALUES (1, 1, 'K', 'auto', 'now');
    INSERT INTO tracks (spotify_id, title, artists) VALUES ('mock-001', 'T1', 'A'), ('mock-002', 'T2', 'A');
    INSERT INTO submissions (id, category_id, user_id, spotify_id, created_at, slot) VALUES (5, 1, 1, 'mock-001', 't', 0), (6, 1, 1, 'mock-002', 't', 1);
  `);
  return db;
}
const snapshot = (db) => ({
  rows: db.prepare('SELECT * FROM submissions ORDER BY id').all().map((r) => ({ ...r })),
  sql: db.prepare("SELECT sql FROM sqlite_master WHERE name = 'submissions'").get().sql,
  tables: db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => r.name),
});

test('migrateSubmissionsSlot on an already migrated DB is a no-op (slots kept)', () => {
  const db = migratedDbWithSlots();
  const before = snapshot(db);
  migrateSubmissionsSlot(db);
  migrateSubmissionsSlot(db);
  assert.deepEqual(snapshot(db), before);
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  db.close();
});

test('migrateSubmissionsSlot re-checks inside the transaction (another process already migrated)', () => {
  const db = migratedDbWithSlots();
  const before = snapshot(db);
  // Pierwsze sprawdzenie (przed zablokowaniem bazy) widzi jeszcze starą tabelę — jak przy wyścigu dwóch procesów.
  let stale = true;
  const racy = new Proxy(db, {
    get(target, prop) {
      if (prop === 'prepare') {
        return (sql) => {
          if (stale && sql === 'PRAGMA table_info(submissions)') {
            stale = false;
            return { all: () => [{ name: 'id' }, { name: 'category_id' }, { name: 'user_id' }, { name: 'spotify_id' }, { name: 'created_at' }] };
          }
          return target.prepare(sql);
        };
      }
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  migrateSubmissionsSlot(racy);
  assert.equal(stale, false);
  assert.deepEqual(snapshot(db), before); // slot 1 nie został wyzerowany, tabela nie przebudowana
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  db.close();
});
