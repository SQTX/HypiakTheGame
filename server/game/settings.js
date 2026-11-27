// Zasady gry ustawiane przez admina przed startem (faza „setup”): ile kategorii zgłasza gracz (faza 1)
// i ile piosenek wybiera do każdej kategorii (faza 3). Reset gry ich nie kasuje.
import { inTransaction } from '../db.js';
import { HttpError } from '../http-error.js';

export const DEFAULTS = Object.freeze({ categoriesPerPlayer: 3, songsPerCategory: 1 });
export const LIMITS = Object.freeze({ categoriesPerPlayer: Object.freeze([1, 10]), songsPerCategory: Object.freeze([1, 5]) });

const inRange = (key, value) => Number.isInteger(value) && value >= LIMITS[key][0] && value <= LIMITS[key][1];

/** @returns {{ categoriesPerPlayer: number, songsPerCategory: number }} — brakujące/zepsute wartości = domyślne */
export function getSettings(db) {
  const out = { ...DEFAULTS };
  for (const { key, value } of db.prepare('SELECT key, value FROM settings').all()) {
    if (!Object.hasOwn(DEFAULTS, key)) continue;
    const n = /^\d+$/.test(value) ? Number(value) : NaN;
    if (inRange(key, n)) out[key] = n;
  }
  return out;
}

/** Zmienia podane klucze. 400 bad_settings przy złych danych, 409 settings_locked poza fazą setup. */
export function setSettings(db, partial) {
  if (!partial || typeof partial !== 'object' || Array.isArray(partial)) throw new HttpError(400, 'bad_settings');
  const entries = Object.entries(partial);
  for (const [key, value] of entries) {
    if (!Object.hasOwn(DEFAULTS, key) || !inRange(key, value)) throw new HttpError(400, 'bad_settings');
  }
  return inTransaction(db, () => {
    const { phase } = db.prepare('SELECT phase FROM game WHERE id = 1').get();
    if (phase !== 'setup') throw new HttpError(409, 'settings_locked');
    const upsert = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    for (const [key, value] of entries) upsert.run(key, String(value));
    return getSettings(db);
  });
}
