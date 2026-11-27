// Kopia zapasowa bazy SQLite: backups/hypiak-YYYY-MM-DD-HHmm.db, zostaje 14 najnowszych.
import { backup, DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const KEEP = 14;

const pad = (n) => String(n).padStart(2, '0');

export function stamp(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

export async function runBackup({ dbPath, dir, keep = KEEP, now = new Date() }) {
  if (!existsSync(dbPath)) throw new Error(`brak bazy: ${dbPath} (sprawdź DB_PATH)`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const dest = path.join(dir, `hypiak-${stamp(now)}.db`);
  const src = new DatabaseSync(dbPath, { readOnly: true });
  try {
    await backup(src, dest);
  } finally {
    src.close();
  }
  const files = readdirSync(dir).filter((f) => /^hypiak-\d{4}-\d{2}-\d{2}-\d{4}\.db$/.test(f)).sort();
  for (const f of files.slice(0, Math.max(0, files.length - keep))) rmSync(path.join(dir, f));
  return dest;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dbPath = process.env.DB_PATH ?? 'data/hypiak.db';
  const dir = process.env.BACKUP_DIR ?? 'backups';
  try {
    const dest = await runBackup({ dbPath, dir });
    console.log(`[backup] ${dest}`);
  } catch (err) {
    console.error('[backup] błąd:', err.message);
    process.exit(1);
  }
}
