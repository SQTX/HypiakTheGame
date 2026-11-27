import { Router } from 'express';
import { requireUser } from '../auth.js';
import { advanceIfDue, getGame, requirePhase } from '../game/phases.js';
import { seededShuffle } from '../game/scoring.js';
import { HttpError } from '../http-error.js';

export const playerRouter = Router();

const MAX_CATEGORIES = 3;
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
    };
    if (phase === 'closed') body.revealAt = schedule.reveal;
    res.json(body);
  } catch (err) {
    next(err);
  }
});

const listMine = (db, userId) =>
  db
    .prepare("SELECT id, name, description FROM categories WHERE author_id = ? AND status = 'active' ORDER BY id")
    .all(userId)
    .map((r) => ({ id: r.id, name: r.name, description: r.description }));

playerRouter.get('/categories/mine', requireUser, requirePhase('categories_submit'), (req, res, next) => {
  try {
    res.json({ categories: listMine(req.app.locals.db, req.user.id) });
  } catch (err) {
    next(err);
  }
});

function parseCategories(body) {
  const list = body?.categories;
  if (!Array.isArray(list)) throw new HttpError(400, 'bad_body');
  if (list.length > MAX_CATEGORIES) throw new HttpError(400, 'too_many');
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
    const items = parseCategories(req.body);
    const userId = req.user.id;
    db.exec('BEGIN');
    try {
      const own = new Set(listMine(db, userId).map((c) => c.id));
      const keep = new Set();
      for (const it of items) {
        if (it.id === null) continue;
        if (!Number.isInteger(it.id) || !own.has(it.id) || keep.has(it.id)) throw new HttpError(400, 'bad_category');
        keep.add(it.id);
      }
      for (const id of own) {
        if (!keep.has(id)) db.prepare('DELETE FROM categories WHERE id = ?').run(id);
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
    res.json({ categories: listMine(db, userId) });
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
        `SELECT c.id, c.name, c.description, COALESCE(v.points, 0) AS myPoints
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
