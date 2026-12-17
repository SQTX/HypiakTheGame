// Reset gry z panelu admina: kasuje wszystkie dane rozgrywki i wraca do fazy „setup”.
// Konta graczy, PIN-y i sesje zostają. Przed kasowaniem robimy kopię bazy (jeśli podano katalog),
// żeby pomyłkowy reset dało się odwrócić.
import { backup } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { chmodSync, closeSync, mkdirSync, openSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { inTransaction } from '../db.js';
import { HttpError } from '../http-error.js';
import { archiveEdition } from './edition.js';
import { advanceIfDue } from './phases.js';
import { stamp } from '../../scripts/backup.js';

export const RESET_CONFIRM = 'RESET';

// Kolejność ważna przez klucze obce: najpierw tabele zależne. Celowo zostają: settings (zasady gry),
// blocked_words oraz archiwum edycji (editions, past_songs).
const GAME_TABLES = ['special_songs', 'song_rankings', 'submissions', 'category_votes', 'categories', 'tracks', 'phase_schedule', 'phase_log'];

// Kopie przed resetem: hypiak-przed-resetem-RRRR-MM-DD-GGmmss-<6 hex>.db. Zawierają jawne PIN-y,
// więc plik 0600, katalog 0700. Zostaje KEEP_RESET_BACKUPS najnowszych (tylko pliki dokładnie w tym formacie).
export const KEEP_RESET_BACKUPS = 10;
const BACKUP_RE = /^hypiak-przed-resetem-(\d{4}-\d{2}-\d{2}-\d{6})-[0-9a-f]{6}\.db$/;
const pad = (n) => String(n).padStart(2, '0');
const randomSuffix = () => randomBytes(3).toString('hex');

async function writeBackup(db, dir, now, suffix) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700); // także gdy katalog już istniał
  const name = `hypiak-przed-resetem-${stamp(now)}${pad(now.getSeconds())}-${suffix()}.db`;
  const dest = path.join(dir, name);
  // Plik zakładamy wyłącznie ('wx'): istniejąca kopia nigdy nie zostanie nadpisana.
  let fd;
  try {
    fd = openSync(dest, 'wx', 0o600);
  } catch (err) {
    if (err.code === 'EEXIST') throw new HttpError(409, 'backup_exists');
    throw err;
  }
  closeSync(fd);
  try {
    await backup(db, dest);
    chmodSync(dest, 0o600);
  } catch (err) {
    rmSync(dest, { force: true });
    throw err;
  }
  return dest;
}

function pruneBackups(dir, keepName) {
  const files = readdirSync(dir)
    .map((f) => ({ f, m: BACKUP_RE.exec(f) }))
    .filter((x) => x.m)
    .map(({ f, m }) => {
      try {
        const st = statSync(path.join(dir, f));
        return st.isFile() ? { f, at: m[1], mtime: st.mtimeMs } : null;
      } catch {
        return null; // plik zniknął w międzyczasie albo brak dostępu — pomijamy
      }
    })
    .filter(Boolean)
    // najnowsze na początku: znacznik czasu z nazwy, potem czas modyfikacji; właśnie zrobiona kopia zawsze zostaje
    .sort((a, b) => (a.f === keepName) - (b.f === keepName) || (a.at < b.at ? -1 : a.at > b.at ? 1 : a.mtime - b.mtime))
    .reverse();
  // Każdy plik osobno: jeden problematyczny wpis nie blokuje usunięcia reszty.
  for (const { f } of files.slice(KEEP_RESET_BACKUPS)) {
    try {
      rmSync(path.join(dir, f));
    } catch (err) {
      console.error(`[hypiak] nie udało się usunąć starej kopii ${f}:`, err.message);
    }
  }
}

/** @returns {Promise<string|null>} ścieżka kopii albo null, gdy kopii nie robiono */
export async function resetGame(db, { now = new Date(), backupDir = null, suffix = randomSuffix } = {}) {
  const backupPath = backupDir ? await writeBackup(db, backupDir, now, suffix) : null;
  try {
    inTransaction(db, () => {
      advanceIfDue(db, now); // termin głosowania mógł minąć przed chwilą — wtedy gra jest już zakończona
      archiveEdition(db, now); // tylko zakończona gra
      for (const t of GAME_TABLES) db.prepare(`DELETE FROM ${t}`).run();
      db.prepare("UPDATE game SET phase = 'setup', updated_at = ? WHERE id = 1").run(now.toISOString());
    });
  } catch (err) {
    // Reset się nie udał. Świeżą kopię usuwamy tylko, gdy transakcja na pewno została wycofana (dane nietknięte);
    // inaczej zostaje jako zabezpieczenie. Starych kopii nie ruszamy. Błąd sprzątania nie przykrywa błędu resetu.
    if (backupPath && !db.isTransaction) {
      try {
        rmSync(backupPath, { force: true });
      } catch (cleanupErr) {
        console.error('[hypiak] nie udało się usunąć zbędnej kopii po nieudanym resecie:', cleanupErr.message);
      }
    }
    throw err;
  }
  // Udany reset: dopiero teraz przycinamy stare kopie (błąd sprzątania nie cofa resetu).
  if (backupPath) {
    try {
      pruneBackups(backupDir, path.basename(backupPath));
    } catch (err) {
      console.error('[hypiak] nie udało się usunąć starych kopii przed resetem:', err);
    }
  }
  return backupPath;
}
