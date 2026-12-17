import { Router } from 'express';
import { requireUser } from '../auth.js';
import { findBlocked, hasSpecials, listWords, withMultipliers } from '../game/edition.js';
import { gameGala, galaStart } from '../game/gala.js';
import { advanceIfDue, getGame, requirePhase } from '../game/phases.js';
import { normalizeRanking, seededShuffle } from '../game/scoring.js';
import { getSettings } from '../game/settings.js';
import { eligibleFor, qualifiedCategories, songsForCategory, trackFromRow } from '../game/songs.js';
import { HttpError } from '../http-error.js';
import { manualTrack } from '../music/manual.js';

export const playerRouter = Router();

const MAX_NAME = 80;
const MAX_DESCRIPTION = 200;
const SCHEDULED = ['categories_submit', 'categories_vote', 'songs_submit', 'songs_vote'];

// Postęp wyłącznie własny gracza. Fazy 3-4 (Task 7) dopisują tu swoje gałęzie.
const PROGRESS = {
  categories_submit: (db, userId) => ({
    categories: db.prepare("SELECT COUNT(*) AS n FROM categories WHERE author_id = ? AND status = 'active'").get(userId).n,
  }),
  categories_vote: (db, userId) => ({
    voted: db
      .prepare(
        `SELECT COUNT(*) AS n FROM category_votes v JOIN categories c ON c.id = v.category_id
         WHERE v.voter_id = ? AND c.status = 'active' AND c.author_id != ?`,
      )
      .get(userId, userId).n,
    total: db.prepare("SELECT COUNT(*) AS n FROM categories WHERE status = 'active' AND author_id != ?").get(userId).n,
  }),
  // Wypełnione sloty (0..N-1) w zakwalifikowanych kategoriach / kategorie × N.
  songs_submit: (db, userId) => {
    const cats = qualifiedCategories(db);
    const n = getSettings(db).songsPerCategory;
    const filled = db.prepare('SELECT COUNT(*) AS n FROM submissions WHERE category_id = ? AND user_id = ? AND slot < ?');
    return { songs: cats.reduce((sum, c) => sum + filled.get(c.id, userId, n).n, 0), total: cats.length * n };
  },
  songs_vote: (db, userId) => {
    const saved = db.prepare('SELECT 1 FROM song_rankings WHERE voter_id = ? AND category_id = ?');
    const votable = qualifiedCategories(db).filter((c) => eligibleFor(songsForCategory(db, c.id), userId).length > 0);
    return { ranked: votable.filter((c) => saved.get(userId, c.id)).length, total: votable.length };
  },
};

function progressFor(db, phase, userId) {
  return PROGRESS[phase] ? PROGRESS[phase](db, userId) : null;
}

playerRouter.get('/state', requireUser, (req, res, next) => {
  try {
    const { db, clock } = req.app.locals;
    const now = clock.now();
    advanceIfDue(db, now);
    const { phase, schedule } = getGame(db);
    const body = {
      user: req.user,
      phase,
      endsAt: SCHEDULED.includes(phase) ? schedule[phase] : null,
      serverNow: now.toISOString(),
      progress: progressFor(db, phase, req.user.id),
      settings: getSettings(db),
    };
    if (phase === 'closed') body.revealAt = galaStart(db);
    res.json(body);
  } catch (err) {
    next(err);
  }
});

// Gala wyników: tylko to, co już odsłonięto (D17). Klient pyta ponownie o `nextAt`.
playerRouter.get('/gala', requireUser, requirePhase('closed'), (req, res, next) => {
  try {
    const { db, clock } = req.app.locals;
    res.set('cache-control', 'no-store').json(gameGala(db, clock.now()));
  } catch (err) {
    next(err);
  }
});

const listMine = (db, userId) =>
  db
    .prepare("SELECT id, name, description FROM categories WHERE author_id = ? AND status = 'active' ORDER BY id")
    .all(userId)
    .map((r) => ({ id: r.id, name: r.name, description: r.description }));

const mineView = (db, userId) => ({ categories: listMine(db, userId), blockedWords: listWords(db).map((w) => w.word) });

playerRouter.get('/categories/mine', requireUser, requirePhase('categories_submit'), (req, res, next) => {
  try {
    res.json(mineView(req.app.locals.db, req.user.id));
  } catch (err) {
    next(err);
  }
});

function parseCategories(body, max) {
  const list = body?.categories;
  if (!Array.isArray(list)) throw new HttpError(400, 'bad_body');
  if (list.length > max) throw new HttpError(400, 'too_many');
  return list.map((item) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) throw new HttpError(400, 'bad_body');
    if (typeof item.name !== 'string') throw new HttpError(400, 'bad_name');
    const name = item.name.trim();
    if (name.length < 1 || name.length > MAX_NAME) throw new HttpError(400, 'bad_name');
    let description = null;
    if (item.description !== undefined && item.description !== null) {
      if (typeof item.description !== 'string') throw new HttpError(400, 'bad_description');
      description = item.description.trim();
      if (description.length > MAX_DESCRIPTION) throw new HttpError(400, 'bad_description');
      if (description === '') description = null;
    }
    const hasId = item.id !== undefined && item.id !== null;
    return { id: hasId ? item.id : null, name, description };
  });
}

playerRouter.put('/categories/mine', requireUser, requirePhase('categories_submit'), (req, res, next) => {
  const { db, clock } = req.app.locals;
  try {
    const items = parseCategories(req.body, getSettings(db).categoriesPerPlayer);
    const userId = req.user.id;
    db.exec('BEGIN');
    try {
      const names = new Map(listMine(db, userId).map((c) => [c.id, c.name]));
      const own = new Set(names.keys());
      const keep = new Set();
      for (const it of items) {
        if (it.id === null) continue;
        if (!Number.isInteger(it.id) || !own.has(it.id) || keep.has(it.id)) throw new HttpError(400, 'bad_category');
        keep.add(it.id);
      }
      // Słowo dodane po zgłoszeniu nie blokuje zapisu niezmienionej nazwy (taką kategorię odrzuca admin).
      for (const it of items) {
        if (it.id !== null && names.get(it.id) === it.name) continue;
        const word = findBlocked(db, it.name);
        if (word) throw new HttpError(400, 'blocked_word', { word, name: it.name });
      }
      for (const id of own) {
        if (keep.has(id)) continue;
        // B11: nic, do czego odwołują się głosy/piosenki/rankingi, nie jest kasowane — kategoria jest odrzucana.
        const used = db.prepare(
          `SELECT 1 FROM category_votes WHERE category_id = ? UNION ALL SELECT 1 FROM submissions WHERE category_id = ?
           UNION ALL SELECT 1 FROM song_rankings WHERE category_id = ? LIMIT 1`,
        ).get(id, id, id);
        if (used) db.prepare("UPDATE categories SET status = 'rejected', qualified = NULL WHERE id = ?").run(id);
        else {
          db.prepare('DELETE FROM special_songs WHERE category_id = ?').run(id);
          db.prepare('DELETE FROM categories WHERE id = ?').run(id);
        }
      }
      const update = db.prepare('UPDATE categories SET name = ?, description = ? WHERE id = ? AND author_id = ?');
      const insert = db.prepare('INSERT INTO categories (author_id, name, description, created_at) VALUES (?, ?, ?, ?)');
      const at = clock.now().toISOString();
      for (const it of items) {
        if (it.id === null) insert.run(userId, it.name, it.description, at);
        else update.run(it.name, it.description, it.id, userId);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    res.json(mineView(db, userId));
  } catch (err) {
    next(err);
  }
});

playerRouter.get('/category-votes', requireUser, requirePhase('categories_vote'), (req, res, next) => {
  try {
    const { db } = req.app.locals;
    const userId = req.user.id;
    const rows = db
      .prepare(
        `SELECT c.id, c.name, c.description, v.points AS myPoints
         FROM categories c LEFT JOIN category_votes v ON v.category_id = c.id AND v.voter_id = ?
         WHERE c.status = 'active' AND c.author_id != ? ORDER BY c.id`,
      )
      .all(userId, userId)
      .map((r) => ({ id: r.id, name: r.name, description: r.description, myPoints: r.myPoints }));
    res.json({ categories: seededShuffle(rows, `cv:${userId}`) });
  } catch (err) {
    next(err);
  }
});

playerRouter.put('/category-votes/:id', requireUser, requirePhase('categories_vote'), (req, res, next) => {
  try {
    const { db } = req.app.locals;
    const points = req.body?.points;
    if (typeof points !== 'number' || ![0, 1, 3].includes(points)) throw new HttpError(400, 'bad_points');
    const id = /^\d+$/.test(req.params.id) ? Number(req.params.id) : NaN;
    const cat = Number.isSafeInteger(id)
      ? db.prepare("SELECT author_id FROM categories WHERE id = ? AND status = 'active'").get(id)
      : undefined;
    if (!cat || cat.author_id === req.user.id) throw new HttpError(400, 'bad_category');
    db.prepare(
      `INSERT INTO category_votes (voter_id, category_id, points) VALUES (?, ?, ?)
       ON CONFLICT(voter_id, category_id) DO UPDATE SET points = excluded.points`,
    ).run(req.user.id, id, points);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

const parseId = (raw) => (/^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : NaN);

function requireQualified(db, raw) {
  const id = parseId(raw);
  const cat = qualifiedCategories(db).find((c) => c.id === id);
  if (!cat) throw new HttpError(400, 'bad_category');
  return cat;
}

// Slot piosenki 0..n-1. Pominięty tylko przy jednej piosence na kategorię (zgodność ze starym klientem).
function parseSlot(value, n) {
  if (value === undefined && n === 1) return 0;
  if (!Number.isInteger(value) || value < 0 || value >= n) throw new HttpError(400, 'bad_slot');
  return value;
}

playerRouter.get('/songs/mine', requireUser, requirePhase('songs_submit'), (req, res, next) => {
  try {
    const { db } = req.app.locals;
    const n = getSettings(db).songsPerCategory;
    const mine = db.prepare(
      `SELECT s.slot, t.* FROM submissions s JOIN tracks t ON t.spotify_id = s.spotify_id
       WHERE s.category_id = ? AND s.user_id = ? AND s.slot < ?`,
    );
    const categories = qualifiedCategories(db).map((c) => {
      const tracks = Array.from({ length: n }, () => null);
      for (const row of mine.all(c.id, req.user.id, n)) tracks[row.slot] = trackFromRow(row);
      return { ...c, tracks: withMultipliers(db, c.id, tracks) };
    });
    res.json({ categories, hasSpecials: hasSpecials(db) });
  } catch (err) {
    next(err);
  }
});

playerRouter.put('/songs/:categoryId', requireUser, requirePhase('songs_submit'), async (req, res, next) => {
  try {
    const { db, music, clock } = req.app.locals;
    const cat = requireQualified(db, req.params.categoryId);
    const slot = parseSlot(req.body?.slot, getSettings(db).songsPerCategory);
    let track;
    const isManual = req.body?.manual !== undefined;
    if (isManual) {
      track = manualTrack(req.body.manual);
      if (!track) throw new HttpError(400, 'bad_manual');
    } else {
      const spotifyId = req.body?.spotifyId;
      if (typeof spotifyId !== 'string' || spotifyId === '') throw new HttpError(400, 'bad_body');
      track = await music.getTrack(spotifyId);
      if (!track) throw new HttpError(400, 'unknown_track');
    }
    db.exec('BEGIN');
    try {
      // Ręczny wpis: zostaje pisownia pierwszego zgłoszenia (ten sam utwór od kilku osób).
      // Utwór z wyszukiwarki: odświeżamy metadane z dostawcy.
      const onConflict = isManual
        ? 'DO NOTHING'
        : `DO UPDATE SET title = excluded.title, artists = excluded.artists,
           album = excluded.album, year = excluded.year, cover_url = excluded.cover_url`;
      db.prepare(
        `INSERT INTO tracks (spotify_id, title, artists, album, year, cover_url) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(spotify_id) ${onConflict}`,
      ).run(track.spotifyId, track.title, track.artists, track.album ?? null, track.year ?? null, track.coverUrl ?? null);
      if (isManual) track = trackFromRow(db.prepare('SELECT * FROM tracks WHERE spotify_id = ?').get(track.spotifyId));
      const elsewhere = db
        .prepare('SELECT 1 FROM submissions WHERE category_id = ? AND user_id = ? AND spotify_id = ? AND slot != ?')
        .get(cat.id, req.user.id, track.spotifyId, slot);
      if (elsewhere) throw new HttpError(400, 'duplicate_pick');
      db.prepare(
        `INSERT INTO submissions (category_id, user_id, spotify_id, created_at, slot) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(category_id, user_id, slot) DO UPDATE SET spotify_id = excluded.spotify_id, created_at = excluded.created_at`,
      ).run(cat.id, req.user.id, track.spotifyId, clock.now().toISOString(), slot);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    res.json({ track: withMultipliers(db, cat.id, [track])[0] });
  } catch (err) {
    next(err);
  }
});

playerRouter.delete('/songs/:categoryId/:slot', requireUser, requirePhase('songs_submit'), (req, res, next) => {
  try {
    const { db } = req.app.locals;
    const cat = requireQualified(db, req.params.categoryId);
    const raw = req.params.slot;
    const slot = parseSlot(/^\d+$/.test(raw) ? Number(raw) : NaN, getSettings(db).songsPerCategory);
    db.prepare('DELETE FROM submissions WHERE category_id = ? AND user_id = ? AND slot = ?').run(cat.id, req.user.id, slot);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

function eligibleIds(db, categoryId, userId) {
  return eligibleFor(songsForCategory(db, categoryId), userId);
}

playerRouter.get('/rankings', requireUser, requirePhase('songs_vote'), (req, res, next) => {
  try {
    const { db } = req.app.locals;
    const userId = req.user.id;
    const categories = [];
    for (const c of qualifiedCategories(db)) {
      const eligible = eligibleIds(db, c.id, userId);
      if (eligible.length === 0) continue;
      const ids = eligible.map((s) => s.spotifyId);
      const row = db.prepare('SELECT ranking FROM song_rankings WHERE voter_id = ? AND category_id = ?').get(userId, c.id);
      const order = row
        ? normalizeRanking(JSON.parse(row.ranking), ids)
        : seededShuffle(ids, `r:${userId}:${c.id}`);
      const byId = new Map(eligible.map((s) => [s.spotifyId, s.track]));
      categories.push({ id: c.id, name: c.name, description: c.description, saved: Boolean(row), songs: order.map((id) => byId.get(id)) });
    }
    res.json({ categories });
  } catch (err) {
    next(err);
  }
});

playerRouter.put('/rankings/:categoryId', requireUser, requirePhase('songs_vote'), (req, res, next) => {
  try {
    const { db, clock } = req.app.locals;
    const userId = req.user.id;
    const cat = requireQualified(db, req.params.categoryId);
    const ids = eligibleIds(db, cat.id, userId).map((s) => s.spotifyId);
    if (ids.length === 0) throw new HttpError(400, 'bad_category');
    const order = req.body?.order;
    if (!Array.isArray(order) || order.length !== ids.length || new Set(order).size !== order.length) {
      throw new HttpError(400, 'bad_ranking');
    }
    const allowed = new Set(ids);
    if (!order.every((id) => typeof id === 'string' && allowed.has(id))) throw new HttpError(400, 'bad_ranking');
    db.prepare(
      `INSERT INTO song_rankings (voter_id, category_id, ranking, saved_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(voter_id, category_id) DO UPDATE SET ranking = excluded.ranking, saved_at = excluded.saved_at`,
    ).run(userId, cat.id, JSON.stringify(order), clock.now().toISOString());
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});
