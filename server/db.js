import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const schemaSql = readFileSync(fileURLToPath(new URL('./schema.sql', import.meta.url)), 'utf8');

export function openDb(path = process.env.DB_PATH ?? 'data/hypiak.db') {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout = 1000'); // krótko czekamy na blokadę innego procesu (seed, backup) zamiast SQLITE_BUSY; dłużej blokowałoby serwer
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA journal_mode = WAL');
  db.exec(schemaSql);
  if (!db.prepare('PRAGMA table_info(login_attempts)').all().some((c) => c.name === 'lock_count')) {
    db.exec('ALTER TABLE login_attempts ADD COLUMN lock_count INTEGER NOT NULL DEFAULT 0');
  }
  migrateSubmissionsSlot(db);
  db.prepare("INSERT OR IGNORE INTO game (id, phase, updated_at) VALUES (1, 'setup', ?)").run(
    new Date().toISOString(),
  );
  return db;
}

// Stare bazy: submissions bez kolumny `slot` i z UNIQUE(category_id, user_id). SQLite nie zmienia ograniczeń
// przez ALTER, więc tabela jest przebudowywana (procedura z dokumentacji SQLite: nowa tabela → kopia → drop → rename),
// z wyłączonymi kluczami obcymi i sprawdzeniem foreign_key_check przed COMMIT. Definicja pochodzi ze schema.sql.
const hasSlot = (db) => db.prepare('PRAGMA table_info(submissions)').all().some((c) => c.name === 'slot');

export function migrateSubmissionsSlot(db) {
  if (hasSlot(db)) return;
  const ddl = /CREATE TABLE IF NOT EXISTS submissions \(([\s\S]*?)\n\);/.exec(schemaSql);
  if (!ddl) throw new Error('schema.sql: brak definicji tabeli submissions');
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    inTransaction(db, () => {
      // Ponowne sprawdzenie pod blokadą: inny proces mógł zmigrować bazę między sprawdzeniem a BEGIN IMMEDIATE.
      if (hasSlot(db)) return;
      db.exec(`CREATE TABLE submissions_new (${ddl[1]}\n)`);
      db.exec(
        `INSERT INTO submissions_new (id, category_id, user_id, spotify_id, created_at, slot)
         SELECT id, category_id, user_id, spotify_id, created_at, 0 FROM submissions`,
      );
      db.exec('DROP TABLE submissions');
      db.exec('ALTER TABLE submissions_new RENAME TO submissions');
      if (db.prepare('PRAGMA foreign_key_check(submissions)').all().length) throw new Error('migracja submissions: naruszone klucze obce');
    });
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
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
