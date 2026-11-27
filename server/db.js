import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const schemaSql = readFileSync(fileURLToPath(new URL('./schema.sql', import.meta.url)), 'utf8');

export function openDb(path = process.env.DB_PATH ?? 'data/hypiak.db') {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA journal_mode = WAL');
  db.exec(schemaSql);
  if (!db.prepare('PRAGMA table_info(login_attempts)').all().some((c) => c.name === 'lock_count')) {
    db.exec('ALTER TABLE login_attempts ADD COLUMN lock_count INTEGER NOT NULL DEFAULT 0');
  }
  db.prepare("INSERT OR IGNORE INTO game (id, phase, updated_at) VALUES (1, 'setup', ?)").run(
    new Date().toISOString(),
  );
  return db;
}

// Owija fn w transakcję, chyba że wywołanie już jest w transakcji (wtedy tylko wykonuje fn).
export function inTransaction(db, fn) {
  if (db.isTransaction) return fn();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
