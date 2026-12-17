// „Kolejna edycja” (D18): słowa blokujące kategorie, piosenki inaczej punktowane w wybranych kategoriach
// i archiwum zakończonych gier. Czyste operacje na bazie, bez Expressa.
import { inTransaction } from '../db.js';
import { HttpError } from '../http-error.js';
import { computeResults, withPlaces } from './results.js';
import { trackFromRow } from './songs.js';
import { fold, songKey } from './text.js';

export const WORDS_PHASES = ['setup', 'categories_submit'];
export const SPECIALS_PHASES = ['categories_select', 'songs_submit'];
export const DEFAULT_MULTIPLIER = 0.5;
export const MULTIPLIER_RANGE = [0, 2];
const WORD_LENGTH = [3, 40];

// ---------- zablokowane kategorie ----------

export const listWords = (db) => db.prepare('SELECT id, key, word FROM blocked_words ORDER BY id').all().map((r) => ({ id: r.id, key: r.key, word: r.word }));

export function addWord(db, value) {
  const word = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  const key = fold(word);
  if (key.replaceAll(' ', '').length < WORD_LENGTH[0] || word.length > WORD_LENGTH[1]) throw new HttpError(400, 'bad_word');
  if (db.prepare('SELECT 1 FROM blocked_words WHERE key = ?').get(key)) throw new HttpError(409, 'word_exists');
  const { lastInsertRowid } = db.prepare('INSERT INTO blocked_words (key, word) VALUES (?, ?)').run(key, word);
  return { id: Number(lastInsertRowid), word };
}

export function removeWord(db, id) {
  if (!db.prepare('DELETE FROM blocked_words WHERE id = ?').run(id).changes) throw new HttpError(404, 'not_found');
}

// Pojedyncze słowo pasuje wszędzie („wesel” w „przedweselne”); złożone tylko od początku wyrazu, ze spacją lub bez
// („hip-hop” łapie „hiphop”, ale „na sen” nie łapie „wiosna senna”). Klucz ma same litery, cyfry i spacje.
const containsWord = (text, key) => (key.includes(' ') ? new RegExp(`(^| )${key.replaceAll(' ', ' ?')}`, 'u').test(text) : text.includes(key));

/** Słowo, które blokuje tę nazwę kategorii, albo null. */
export function findBlocked(db, name) {
  const text = fold(name);
  return listWords(db).find((w) => containsWord(text, w.key))?.word ?? null;
}

/** Słowa wraz z już zgłoszonymi kategoriami, które je zawierają (admin odrzuca je ręcznie). */
export function wordsWithHits(db) {
  const names = db.prepare("SELECT name FROM categories WHERE status = 'active' ORDER BY id").all().map((r) => r.name);
  return listWords(db).map(({ id, key, word }) => ({ id, word, hits: names.filter((n) => containsWord(fold(n), key)) }));
}

// ---------- piosenki inaczej punktowane ----------

const specialFromRow = (r) => ({ id: r.id, multiplier: r.multiplier, track: trackFromRow(r) });

export const listSpecials = (db, categoryId) =>
  db.prepare('SELECT * FROM special_songs WHERE category_id = ? ORDER BY id').all(categoryId).map(specialFromRow);

export function parseMultiplier(value) {
  const [min, max] = MULTIPLIER_RANGE;
  if (typeof value !== 'number' || !(value >= min && value <= max)) throw new HttpError(400, 'bad_multiplier');
  return Math.round(value * 100) / 100;
}

/** Oznacza utwór w kategorii; ponowne oznaczenie (także innego wydania) zmienia mnożnik. */
export function setSpecial(db, categoryId, track, multiplier) {
  const row = db
    .prepare(
      `INSERT INTO special_songs (category_id, song_key, multiplier, spotify_id, title, artists, album, year, cover_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(category_id, song_key) DO UPDATE SET multiplier = excluded.multiplier
       RETURNING *`,
    )
    .get(categoryId, songKey(track), multiplier, track.spotifyId, track.title, track.artists, track.album ?? null, track.year ?? null, track.coverUrl ?? null);
  return specialFromRow(row);
}

export function updateSpecial(db, id, multiplier) {
  const row = db.prepare('UPDATE special_songs SET multiplier = ? WHERE id = ? RETURNING *').get(multiplier, id);
  if (!row) throw new HttpError(404, 'not_found');
  return specialFromRow(row);
}

export function removeSpecial(db, id) {
  if (!db.prepare('DELETE FROM special_songs WHERE id = ?').run(id).changes) throw new HttpError(404, 'not_found');
}

/** Czy w kategoriach będących w grze jest jakaś piosenka inaczej punktowana (wyjaśnienie dla gracza). */
export const hasSpecials = (db) =>
  Boolean(db.prepare('SELECT 1 FROM special_songs s JOIN categories c ON c.id = s.category_id WHERE c.qualified IS NOT NULL AND s.multiplier != 1').get());

/** Funkcja (track) → mnożnik w tej kategorii; 1 = zwykła piosenka. */
export function multiplierLookup(db, categoryId) {
  const byKey = new Map(db.prepare('SELECT song_key, multiplier FROM special_songs WHERE category_id = ?').all(categoryId).map((r) => [r.song_key, r.multiplier]));
  return (track) => (byKey.size ? byKey.get(songKey(track)) ?? 1 : 1);
}

/** Dla gracza przy wybieraniu: dopisuje `multiplier` tylko piosenkom inaczej punktowanym. Puste miejsca (null) zostają. */
export function withMultipliers(db, categoryId, tracks) {
  const multiplierOf = multiplierLookup(db, categoryId);
  return tracks.map((t) => {
    const multiplier = t ? multiplierOf(t) : 1;
    return multiplier === 1 ? t : { ...t, multiplier };
  });
}

// ---------- archiwum ----------

/** Zapisuje zakończoną grę przed resetem. Gra w innej fazie albo bez piosenek nie trafia do archiwum. */
export function archiveEdition(db, now) {
  if (db.prepare('SELECT phase FROM game WHERE id = 1').get().phase !== 'closed') return;
  const categories = computeResults(db).categories.filter((c) => c.songs.length > 0);
  if (categories.length === 0) return;
  const closed = db.prepare("SELECT at FROM phase_log WHERE to_phase = 'closed' ORDER BY id DESC LIMIT 1").get();
  inTransaction(db, () => {
    const editionId = db.prepare('INSERT INTO editions (finished_at) VALUES (?)').run(closed?.at ?? now.toISOString()).lastInsertRowid;
    const insert = db.prepare(
      `INSERT INTO past_songs (edition_id, category, place, points, submitters, spotify_id, title, artists, album, year, cover_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const c of categories) {
      for (const s of withPlaces(c.songs)) {
        const t = s.track;
        insert.run(editionId, c.name, s.place, s.points, s.submitters.map((u) => u.displayName).join(', '), t.spotifyId, t.title, t.artists, t.album, t.year, t.coverUrl);
      }
    }
  });
}

export function listEditions(db) {
  const songs = db.prepare('SELECT * FROM past_songs WHERE edition_id = ? ORDER BY id');
  return db
    .prepare('SELECT id, finished_at FROM editions ORDER BY id')
    .all()
    .map((e, i) => ({
      id: e.id,
      number: i + 1,
      finishedAt: e.finished_at,
      songs: songs.all(e.id).map((r) => ({ id: r.id, category: r.category, place: r.place, points: r.points, submitters: r.submitters, track: trackFromRow(r) })),
    }));
}

export function pastSong(db, id) {
  const row = Number.isInteger(id) ? db.prepare('SELECT * FROM past_songs WHERE id = ?').get(id) : undefined;
  return row ? trackFromRow(row) : null;
}

export function removeEdition(db, id) {
  if (!db.prepare('DELETE FROM editions WHERE id = ?').run(id).changes) throw new HttpError(404, 'not_found');
}
