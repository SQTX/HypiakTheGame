import { Router } from 'express';
import { clearLoginFailures, createUser } from '../auth.js';
import { PHASES, SCHEDULE_KEYS, defaultSchedule, getGame, setPhase, setSchedule } from '../game/phases.js';
import { HttpError } from '../http-error.js';

export const adminRouter = Router();

const adminUser = (r) => ({
  id: r.id, login: r.login, displayName: r.display_name, pin: r.pin, isAdmin: r.is_admin === 1, active: r.active === 1,
});

function parseName(value) {
  if (typeof value !== 'string') throw new HttpError(400, 'bad_name');
  const name = value.trim();
  if (name.length < 1 || name.length > 40) throw new HttpError(400, 'bad_name');
  return name;
}

adminRouter.get('/users', (req, res) => {
  const rows = req.app.locals.db.prepare('SELECT * FROM users ORDER BY id').all();
  res.json({ users: rows.map(adminUser) });
});

adminRouter.post('/users', (req, res) => {
  const { db, clock } = req.app.locals;
  const body = req.body ?? {};
  const displayName = body.displayName === undefined ? undefined : parseName(body.displayName);
  const created = createUser(db, { login: body.login, displayName, pin: body.pin, isAdmin: body.isAdmin === true }, clock.now());
  res.json(created);
});

adminRouter.patch('/users/:id', (req, res) => {
  const { db } = req.app.locals;
  const id = Number(req.params.id);
  const row = Number.isInteger(id) ? db.prepare('SELECT * FROM users WHERE id = ?').get(id) : undefined;
  if (!row) throw new HttpError(404, 'not_found');
  const body = req.body ?? {};
  const changes = {};
  if (body.displayName !== undefined) changes.display_name = parseName(body.displayName);
  if (body.pin !== undefined) {
    if (typeof body.pin !== 'string' || !/^\d{4}$/.test(body.pin)) throw new HttpError(400, 'bad_pin');
    changes.pin = body.pin;
  }
  for (const [key, col] of [['isAdmin', 'is_admin'], ['active', 'active']]) {
    if (body[key] === undefined) continue;
    if (typeof body[key] !== 'boolean') throw new HttpError(400, 'bad_body');
    if (!body[key] && id === req.user.id) throw new HttpError(400, 'self');
    changes[col] = body[key] ? 1 : 0;
  }
  const cols = Object.keys(changes);
  if (cols.length) {
    db.prepare(`UPDATE users SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...Object.values(changes), id);
    if (changes.active === 0) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    if (changes.pin !== undefined) clearLoginFailures(db, row.login);
  }
  res.json(adminUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id)));
});

adminRouter.get('/game', (req, res) => {
  const { db, clock } = req.app.locals;
  res.json({ ...getGame(db), defaults: defaultSchedule(clock.now()) });
});

adminRouter.put('/game/schedule', (req, res) => {
  const { db } = req.app.locals;
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'bad_body');
  const partial = {};
  for (const [key, value] of Object.entries(body)) {
    if (!SCHEDULE_KEYS.includes(key)) throw new HttpError(400, 'bad_body');
    if (value === null) partial[key] = null;
    else {
      if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) throw new HttpError(400, 'bad_date');
      partial[key] = new Date(value).toISOString();
    }
  }
  setSchedule(db, partial);
  res.status(204).end();
});

adminRouter.post('/game/phase', (req, res) => {
  const { db, clock } = req.app.locals;
  const phase = req.body?.phase;
  if (typeof phase !== 'string' || !PHASES.includes(phase)) throw new HttpError(400, 'bad_phase');
  const { phase: current, schedule } = getGame(db);
  if (phase === 'songs_submit' && PHASES.indexOf(current) < PHASES.indexOf('songs_submit')) throw new HttpError(400, 'use_confirm');
  if (SCHEDULE_KEYS.includes(phase) && !schedule[phase]) throw new HttpError(400, 'schedule_missing');
  setPhase(db, phase, { byUserId: req.user.id, now: clock.now() });
  res.json({ phase });
});

adminRouter.get('/progress', (req, res) => {
  const { db } = req.app.locals;
  const count = (sql, id) => db.prepare(sql).get(id).n;
  const QUALIFIED = "category_id IN (SELECT id FROM categories WHERE status = 'active' AND qualified IS NOT NULL)";
  const players = db.prepare('SELECT id, display_name, active FROM users ORDER BY id').all().map((u) => ({
    id: u.id,
    displayName: u.display_name,
    active: u.active === 1,
    categories: count("SELECT COUNT(*) AS n FROM categories WHERE author_id = ? AND status = 'active'", u.id),
    categoryVotes: count('SELECT COUNT(*) AS n FROM category_votes WHERE voter_id = ?', u.id),
    songs: count(`SELECT COUNT(*) AS n FROM submissions WHERE user_id = ? AND ${QUALIFIED}`, u.id),
    rankings: count(`SELECT COUNT(*) AS n FROM song_rankings WHERE voter_id = ? AND ${QUALIFIED}`, u.id),
  }));
  const one = (sql) => db.prepare(sql).get().n;
  res.json({
    phase: getGame(db).phase,
    players,
    totals: {
      categories: one("SELECT COUNT(*) AS n FROM categories WHERE status = 'active'"),
      qualified: one("SELECT COUNT(*) AS n FROM categories WHERE status = 'active' AND qualified IS NOT NULL"),
      players: one('SELECT COUNT(*) AS n FROM users WHERE active = 1'),
    },
  });
});
