import { HttpError } from '../http-error.js';

export const PHASES = ['setup', 'categories_submit', 'categories_vote', 'categories_select', 'songs_submit', 'songs_vote', 'closed'];
export const SCHEDULE_KEYS = ['categories_submit', 'categories_vote', 'songs_submit', 'songs_vote', 'reveal'];

// Fazy z terminem -> faza następna (categories_vote zatrzymuje się na categories_select, bo wybór robi admin).
const AUTO_NEXT = {
  categories_submit: 'categories_vote',
  categories_vote: 'categories_select',
  songs_submit: 'songs_vote',
  songs_vote: 'closed',
};

const DAY_MS = 86_400_000;

function readSchedule(db) {
  const schedule = Object.fromEntries(SCHEDULE_KEYS.map((k) => [k, null]));
  for (const row of db.prepare('SELECT key, at FROM phase_schedule').all()) {
    if (row.key in schedule) schedule[row.key] = row.at;
  }
  return schedule;
}

export function getGame(db) {
  const { phase } = db.prepare('SELECT phase FROM game WHERE id = 1').get();
  return { phase, schedule: readSchedule(db) };
}

export function setPhase(db, phase, { byUserId = null, now = new Date() } = {}) {
  const at = now.toISOString();
  const { phase: from } = db.prepare('SELECT phase FROM game WHERE id = 1').get();
  const write = () => {
    db.prepare('UPDATE game SET phase = ?, updated_at = ? WHERE id = 1').run(phase, at);
    db.prepare('INSERT INTO phase_log (from_phase, to_phase, by_user_id, at) VALUES (?, ?, ?, ?)').run(from, phase, byUserId, at);
  };
  inTransaction(db, write);
}

// Owija fn w transakcję, chyba że wywołanie już jest w transakcji (wtedy tylko wykonuje fn).
function inTransaction(db, fn) {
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

export function advanceIfDue(db, now) {
  const due = ({ phase, schedule }) => AUTO_NEXT[phase] && schedule[phase] && Date.parse(schedule[phase]) <= now.getTime();
  if (!due(getGame(db))) return getGame(db).phase;
  return inTransaction(db, () => {
    let game = getGame(db);
    while (due(game)) {
      setPhase(db, AUTO_NEXT[game.phase], { byUserId: null, now });
      game = getGame(db);
    }
    return game.phase;
  });
}

export function validateSchedule(schedule) {
  let prev = -Infinity;
  for (const key of SCHEDULE_KEYS) {
    if (schedule[key] == null) continue;
    const t = Date.parse(schedule[key]);
    if (!(t > prev)) return 'schedule_order';
    prev = t;
  }
  return null;
}

export function setSchedule(db, partial) {
  const merged = { ...readSchedule(db) };
  for (const key of SCHEDULE_KEYS) if (partial[key] !== undefined) merged[key] = partial[key];
  const err = validateSchedule(merged);
  if (err) throw new HttpError(400, err);
  const upsert = db.prepare('INSERT INTO phase_schedule (key, at) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET at = excluded.at');
  const del = db.prepare('DELETE FROM phase_schedule WHERE key = ?');
  for (const key of SCHEDULE_KEYS) {
    if (partial[key] === undefined) continue;
    if (partial[key] === null) del.run(key);
    else upsert.run(key, partial[key]);
  }
}

export function defaultSchedule(start) {
  return Object.fromEntries(SCHEDULE_KEYS.map((key, i) => [key, new Date(start.getTime() + 7 * DAY_MS * (i + 1)).toISOString()]));
}

export function requirePhase(...allowed) {
  return (req, res, next) => {
    try {
      const { db, clock } = req.app.locals;
      const phase = advanceIfDue(db, clock.now());
      if (!allowed.includes(phase)) return res.status(409).json({ error: 'wrong_phase', phase });
      next();
    } catch (err) {
      next(err);
    }
  };
}
