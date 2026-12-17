import path from 'node:path';
import { Router } from 'express';
import { clearLoginFailures, createUser, parseCookies } from '../auth.js';
import { inTransaction } from '../db.js';
import { toCsv, formatNumber } from '../csv.js';
import { PHASES, SCHEDULE_KEYS, advanceIfDue, defaultSchedule, getGame, requirePhase, setPhase, setSchedule } from '../game/phases.js';
import { adminSongs, computeResults, rankingRows, resultsAccess, withPlaces } from '../game/results.js';
import { qualifyCategories } from '../game/scoring.js';
import { HttpError } from '../http-error.js';
import { RESET_CONFIRM, resetGame } from '../game/reset.js';
import { LIMITS, getSettings, setSettings } from '../game/settings.js';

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
    if (changes.pin !== undefined) {
      // Zmiana PIN-u unieważnia sesje użytkownika; własną bieżącą sesję admin zachowuje.
      const keep = id === req.user.id ? parseCookies(req.headers.cookie).sid ?? '' : '';
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(id, keep);
      clearLoginFailures(db, row.login);
    }
  }
  res.json(adminUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id)));
});

adminRouter.get('/game', (req, res) => {
  const { db, clock } = req.app.locals;
  res.json({ ...getGame(db), defaults: defaultSchedule(clock.now()) });
});

adminRouter.put('/game/schedule', (req, res) => {
  const { db, clock } = req.app.locals;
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
  // Data gali z przeszłości odsłoniłaby od razu wszystkie wyniki, bez odliczania.
  if (partial.reveal && partial.reveal !== getGame(db).schedule.reveal && Date.parse(partial.reveal) <= clock.now().getTime()) {
    throw new HttpError(400, 'reveal_past');
  }
  setSchedule(db, partial);
  res.status(204).end();
});

// Zasady gry (limity) — edytowalne tylko w fazie setup.
adminRouter.get('/settings', (req, res) => {
  const { db } = req.app.locals;
  res.json({ settings: getSettings(db), limits: LIMITS, editable: currentPhase(req) === 'setup' });
});

adminRouter.put('/settings', (req, res) => {
  res.json({ settings: setSettings(req.app.locals.db, req.body) });
});

// Reset gry: wymaga { confirm: 'RESET' }. Konta zostają, dane gry znikają, faza → setup. Najpierw kopia bazy.
adminRouter.post('/game/reset', async (req, res, next) => {
  try {
    if (req.body?.confirm !== RESET_CONFIRM) throw new HttpError(400, 'confirm_required');
    const { db, clock, backupDir } = req.app.locals;
    const backupPath = await resetGame(db, { now: clock.now(), backupDir });
    console.log(`[hypiak] reset gry przez ${req.user.login}${backupPath ? `, kopia: ${backupPath}` : ''}`);
    res.json({ phase: 'setup', backup: backupPath ? path.basename(backupPath) : null });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/game/phase', (req, res) => {
  const { db, clock } = req.app.locals;
  const phase = req.body?.phase;
  if (typeof phase !== 'string' || !PHASES.includes(phase)) throw new HttpError(400, 'bad_phase');
  // Do „setup” wraca się tylko resetem — inaczej dałoby się zmienić zasady przy istniejących danych.
  if (phase === 'setup') throw new HttpError(400, 'use_reset');
  const { phase: current, schedule } = getGame(db);
  const songsStart = PHASES.indexOf('songs_submit');
  // Skok z faz przed songs_submit do songs_submit/songs_vote/closed omija kwalifikację — tylko przez potwierdzenie.
  if (PHASES.indexOf(phase) >= songsStart && PHASES.indexOf(current) < songsStart) throw new HttpError(400, 'use_confirm');
  if (SCHEDULE_KEYS.includes(phase) && !schedule[phase]) throw new HttpError(400, 'schedule_missing');
  // Termin już minął — advanceIfDue od razu cofnąłby ręczną zmianę.
  if (SCHEDULE_KEYS.includes(phase) && phase !== 'reveal' && Date.parse(schedule[phase]) <= clock.now().getTime()) throw new HttpError(400, 'deadline_passed');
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
      songsPerCategory: getSettings(db).songsPerCategory,
    },
  });
});

const MAX_NAME = 80;
const MAX_DESCRIPTION = 200;
const SCORE_PHASES = ['categories_select', 'songs_submit', 'songs_vote', 'closed'];

const currentPhase = (req) => advanceIfDue(req.app.locals.db, req.app.locals.clock.now());

function qualification(db) {
  const cats = db.prepare("SELECT id, author_id FROM categories WHERE status = 'active' ORDER BY id").all();
  const votes = db
    .prepare("SELECT v.category_id, v.points FROM category_votes v JOIN categories c ON c.id = v.category_id WHERE c.status = 'active'")
    .all();
  return qualifyCategories(
    cats.map((c) => ({ id: c.id, authorId: c.author_id })),
    votes.map((v) => ({ categoryId: v.category_id, points: v.points })),
  );
}

function listCategories(db, withScores) {
  const scores = new Map(withScores ? qualification(db).map((q) => [q.id, q]) : []);
  const rows = db
    .prepare('SELECT c.*, u.display_name FROM categories c JOIN users u ON u.id = c.author_id ORDER BY c.id')
    .all();
  return rows.map((r) => {
    const out = {
      id: r.id,
      name: r.name,
      description: r.description,
      author: { id: r.author_id, displayName: r.display_name },
      status: r.status,
      qualified: r.qualified,
    };
    const q = scores.get(r.id);
    if (q) Object.assign(out, { total: q.total, threes: q.threes, ones: q.ones, qualification: q.qualification });
    return out;
  });
}

adminRouter.get('/categories', (req, res) => {
  const { db } = req.app.locals;
  res.json({ categories: listCategories(db, SCORE_PHASES.includes(currentPhase(req))) });
});

const categoryId = (db, req) => {
  const id = Number(req.params.id);
  const row = Number.isInteger(id) ? db.prepare('SELECT id FROM categories WHERE id = ?').get(id) : undefined;
  if (!row) throw new HttpError(404, 'not_found');
  return id;
};

adminRouter.patch('/categories/:id', (req, res) => {
  const { db } = req.app.locals;
  const id = categoryId(db, req);
  const body = req.body ?? {};
  const changes = {};
  if (body.name !== undefined) {
    if (typeof body.name !== 'string') throw new HttpError(400, 'bad_name');
    const name = body.name.trim();
    if (name.length < 1 || name.length > MAX_NAME) throw new HttpError(400, 'bad_name');
    changes.name = name;
  }
  if (body.description !== undefined) {
    let description = null;
    if (body.description !== null) {
      if (typeof body.description !== 'string') throw new HttpError(400, 'bad_description');
      description = body.description.trim();
      if (description.length > MAX_DESCRIPTION) throw new HttpError(400, 'bad_description');
      if (description === '') description = null;
    }
    changes.description = description;
  }
  const cols = Object.keys(changes);
  if (cols.length) db.prepare(`UPDATE categories SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...Object.values(changes), id);
  res.json(listCategories(db, false).find((c) => c.id === id));
});

adminRouter.delete('/categories/:id', (req, res) => {
  const { db } = req.app.locals;
  const id = categoryId(db, req);
  db.prepare("UPDATE categories SET status = 'rejected', qualified = NULL WHERE id = ?").run(id);
  res.status(204).end();
});

const idList = (value) => {
  if (!Array.isArray(value) || !value.every(Number.isInteger)) throw new HttpError(400, 'bad_body');
  return value;
};

adminRouter.post('/categories/confirm', requirePhase('categories_select'), (req, res) => {
  const { db, clock } = req.app.locals;
  const body = req.body ?? {};
  const extraIds = idList(body.extraIds ?? []);
  const tieWinners = idList(body.tieWinners ?? []);
  let deadline;
  if (body.songsSubmitEndsAt !== undefined && body.songsSubmitEndsAt !== null) {
    if (typeof body.songsSubmitEndsAt !== 'string' || Number.isNaN(Date.parse(body.songsSubmitEndsAt))) throw new HttpError(400, 'bad_date');
    deadline = new Date(body.songsSubmitEndsAt).toISOString();
  }
  const now = clock.now();
  const qualified = inTransaction(db, () => {
    db.exec('UPDATE categories SET qualified = NULL');
    const rows = qualification(db);
    const tied = new Set(rows.filter((r) => r.qualification === 'tie').map((r) => r.id));
    if (!tieWinners.every((id) => tied.has(id))) throw new HttpError(400, 'bad_tie');
    const setQualified = db.prepare('UPDATE categories SET qualified = ? WHERE id = ?');
    for (const r of rows.filter((x) => x.qualification === 'auto')) setQualified.run('auto', r.id);
    const authors = new Set(rows.filter((r) => tied.has(r.id)).map((r) => r.authorId));
    for (const author of authors) {
      const winners = rows.filter((r) => r.authorId === author && tied.has(r.id) && tieWinners.includes(r.id));
      if (winners.length !== 1) throw new HttpError(400, 'tie_unresolved');
      setQualified.run('auto', winners[0].id);
    }
    for (const id of new Set(extraIds)) {
      const row = db.prepare("SELECT qualified FROM categories WHERE id = ? AND status = 'active'").get(id);
      if (!row || row.qualified !== null) throw new HttpError(400, 'bad_extra');
      setQualified.run('extra', id);
    }
    if (deadline) setSchedule(db, { songs_submit: deadline });
    const { songs_submit: ends } = getGame(db).schedule;
    if (!ends || !(Date.parse(ends) > now.getTime() + 3_600_000)) throw new HttpError(400, 'needs_new_deadline');
    setPhase(db, 'songs_submit', { byUserId: req.user.id, now });
    return db.prepare('SELECT id FROM categories WHERE qualified IS NOT NULL ORDER BY id').all().map((r) => r.id);
  });
  res.json({ phase: 'songs_submit', qualified });
});

adminRouter.get('/songs', (req, res) => {
  const { db } = req.app.locals;
  const phase = currentPhase(req);
  res.json({ categories: PHASES.indexOf(phase) >= PHASES.indexOf('songs_submit') ? adminSongs(db) : [] });
});

adminRouter.get('/results', (req, res) => {
  const { db } = req.app.locals;
  const access = resultsAccess(db, currentPhase(req), req.user.id);
  res.json(access.locked ? { locked: true, voted: access.voted } : { locked: false, ...computeResults(db) });
});

const CSV_KINDS = {
  categories: {
    gate: (phase) => SCORE_PHASES.includes(phase),
    columns: [['id', 'id'], ['nazwa', 'nazwa'], ['opis', 'opis'], ['autor', 'autor'], ['status', 'status'], ['kwalifikacja', 'kwalifikacja'], ['suma', 'suma'], ['trójki', 'trojki'], ['jedynki', 'jedynki']],
    rows: (db) =>
      listCategories(db, true).map((c) => ({
        id: c.id, nazwa: c.name, opis: c.description, autor: c.author.displayName, status: c.status, kwalifikacja: c.qualified,
        suma: c.total, trojki: c.threes, jedynki: c.ones,
      })),
  },
  'category-votes': {
    gate: (phase) => SCORE_PHASES.includes(phase),
    columns: [['głosujący', 'voter'], ['kategoria', 'category'], ['autor kategorii', 'author'], ['punkty', 'points']],
    rows: (db) =>
      db
        .prepare(
          `SELECT vu.display_name AS voter, c.name AS category, au.display_name AS author, v.points
           FROM category_votes v JOIN categories c ON c.id = v.category_id
           JOIN users vu ON vu.id = v.voter_id JOIN users au ON au.id = c.author_id
           WHERE c.status = 'active' ORDER BY v.voter_id, c.id`,
        )
        .all(),
  },
  songs: {
    results: true,
    columns: [['kategoria', 'category'], ['miejsce', 'place'], ['tytuł', 'title'], ['wykonawcy', 'artists'], ['album', 'album'], ['rok', 'year'], ['spotify_id', 'spotifyId'], ['zgłaszający', 'submitters'], ['punkty przed mnożnikiem', 'basePoints'], ['mnożnik', 'multiplier'], ['punkty', 'points'], ['punkty na osobę', 'perSubmitter']],
    rows: (db) =>
      computeResults(db).categories.flatMap((c) =>
        withPlaces(c.songs).map((s) => ({
          category: c.name, place: s.place, title: s.track.title, artists: s.track.artists, album: s.track.album, year: s.track.year,
          spotifyId: s.track.spotifyId, submitters: s.submitters.map((x) => x.displayName).join(', '),
          basePoints: formatNumber(s.basePoints), multiplier: formatNumber(s.multiplier), points: formatNumber(s.points), perSubmitter: formatNumber(s.pointsPerSubmitter),
        })),
      ),
  },
  players: {
    results: true,
    columns: [['miejsce', 'place'], ['gracz', 'name'], ['login', 'login'], ['punkty', 'points']],
    rows: (db) => {
      const logins = new Map(db.prepare('SELECT id, login FROM users').all().map((u) => [u.id, u.login]));
      return withPlaces(computeResults(db).players).map((p) => ({ place: p.place, name: p.displayName, login: logins.get(p.userId), points: formatNumber(p.points) }));
    },
  },
  'song-rankings': {
    results: true,
    columns: [['głosujący', 'voter'], ['kategoria', 'category'], ['pozycja', 'position'], ['tytuł', 'title'], ['wykonawcy', 'artists'], ['spotify_id', 'spotifyId'], ['punkty', 'points']],
    rows: (db) => rankingRows(db),
  },
};

adminRouter.get('/export/:file', (req, res) => {
  const { db } = req.app.locals;
  const match = /^([a-z-]+)\.csv$/.exec(req.params.file);
  const kind = match && Object.hasOwn(CSV_KINDS, match[1]) ? match[1] : null;
  if (!kind) throw new HttpError(404, 'not_found');
  const spec = CSV_KINDS[kind];
  const phase = currentPhase(req);
  const open = spec.results ? !resultsAccess(db, phase, req.user.id).locked : spec.gate(phase);
  if (!open) throw new HttpError(409, 'export_locked');
  const columns = spec.columns.map(([header, key]) => ({ header, key }));
  res
    .set('Content-Type', 'text/csv; charset=utf-8')
    .set('Content-Disposition', `attachment; filename="hypiak-${kind}.csv"`)
    .send(toCsv(spec.rows(db), columns));
});
