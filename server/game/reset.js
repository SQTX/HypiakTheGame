// Reset gry z panelu admina: kasuje wszystkie dane rozgrywki i wraca do fazy „setup”.
// Konta graczy, PIN-y i sesje zostają. Przed kasowaniem robimy kopię bazy (jeśli podano katalog),
// żeby pomyłkowy reset dało się odwrócić.
import { backup } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { inTransaction } from '../db.js';
import { stamp } from '../../scripts/backup.js';

export const RESET_CONFIRM = 'RESET';

// Kolejność ważna przez klucze obce: najpierw tabele zależne. Tabela settings (zasady gry) celowo zostaje.
const GAME_TABLES = ['song_rankings', 'submissions', 'category_votes', 'categories', 'tracks', 'phase_schedule', 'phase_log'];

/** @returns {Promise<string|null>} ścieżka kopii albo null, gdy kopii nie robiono */
export async function resetGame(db, { now = new Date(), backupDir = null } = {}) {
  let backupPath = null;
  if (backupDir) {
    mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    backupPath = path.join(backupDir, `hypiak-przed-resetem-${stamp(now)}.db`);
    await backup(db, backupPath);
  }
  inTransaction(db, () => {
    for (const t of GAME_TABLES) db.prepare(`DELETE FROM ${t}`).run();
    db.prepare("UPDATE game SET phase = 'setup', updated_at = ? WHERE id = 1").run(now.toISOString());
  });
  return backupPath;
}
