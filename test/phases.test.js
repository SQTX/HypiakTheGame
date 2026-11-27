import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { openDb } from '../server/db.js';
import {
  PHASES, SCHEDULE_KEYS, getGame, setPhase, advanceIfDue, validateSchedule,
  setSchedule, defaultSchedule, requirePhase,
} from '../server/game/phases.js';
import { HttpError } from '../server/http-error.js';

const T0 = new Date('2026-12-01T12:00:00Z');
const later = (days) => new Date(T0.getTime() + days * 86_400_000);

test('constants', () => {
  assert.equal(PHASES.length, 7);
  assert.deepEqual(SCHEDULE_KEYS, ['categories_submit', 'categories_vote', 'songs_submit', 'songs_vote', 'reveal']);
});

test('getGame returns setup phase and null schedule initially', () => {
  const db = openDb(':memory:');
  const g = getGame(db);
  assert.equal(g.phase, 'setup');
  assert.deepEqual(g.schedule, Object.fromEntries(SCHEDULE_KEYS.map((k) => [k, null])));
});

test('defaultSchedule spaces keys 7 days apart', () => {
  const s = defaultSchedule(T0);
  SCHEDULE_KEYS.forEach((k, i) => assert.equal(s[k], later(7 * (i + 1)).toISOString()));
});

test('setPhase writes game and phase_log', () => {
  const db = openDb(':memory:');
  setPhase(db, 'categories_submit', { byUserId: null, now: T0 });
  assert.equal(getGame(db).phase, 'categories_submit');
  const row = db.prepare('SELECT from_phase, to_phase, by_user_id, at FROM phase_log').get();
  assert.equal(row.from_phase, 'setup');
  assert.equal(row.to_phase, 'categories_submit');
  assert.equal(row.by_user_id, null);
  assert.equal(row.at, T0.toISOString());
});

test('advanceIfDue stops at categories_select', () => {
  const db = openDb(':memory:');
  setSchedule(db, defaultSchedule(T0));
  setPhase(db, 'categories_submit', { now: T0 });
  assert.equal(advanceIfDue(db, later(100)), 'categories_select');
  assert.equal(getGame(db).phase, 'categories_select');
  const log = db.prepare('SELECT to_phase, by_user_id FROM phase_log ORDER BY id').all();
  assert.deepEqual(log.map((r) => r.to_phase), ['categories_submit', 'categories_vote', 'categories_select']);
  assert.equal(log[2].by_user_id, null);
});

test('advanceIfDue does not advance before deadline', () => {
  const db = openDb(':memory:');
  setSchedule(db, defaultSchedule(T0));
  setPhase(db, 'categories_submit', { now: T0 });
  assert.equal(advanceIfDue(db, later(6)), 'categories_submit');
});

test('songs_vote past deadline goes to closed', () => {
  const db = openDb(':memory:');
  setSchedule(db, defaultSchedule(T0));
  setPhase(db, 'songs_submit', { now: T0 });
  assert.equal(advanceIfDue(db, later(100)), 'closed');
});

test('setup, categories_select and closed never auto-advance', () => {
  const db = openDb(':memory:');
  setSchedule(db, defaultSchedule(T0));
  for (const p of ['setup', 'categories_select', 'closed']) {
    setPhase(db, p, { now: T0 });
    assert.equal(advanceIfDue(db, later(100)), p);
  }
});

test('validateSchedule', () => {
  assert.equal(validateSchedule(defaultSchedule(T0)), null);
  assert.equal(validateSchedule({ categories_vote: later(10).toISOString(), songs_submit: later(5).toISOString() }), 'schedule_order');
  assert.equal(validateSchedule({ categories_vote: later(5).toISOString(), categories_submit: later(5).toISOString() }), 'schedule_order');
  assert.equal(validateSchedule({ songs_vote: later(9).toISOString() }), null);
});

test('setSchedule merges and rejects bad order', () => {
  const db = openDb(':memory:');
  setSchedule(db, { categories_submit: later(7).toISOString(), categories_vote: later(14).toISOString() });
  setSchedule(db, { songs_submit: later(21).toISOString() });
  assert.equal(getGame(db).schedule.songs_submit, later(21).toISOString());
  assert.equal(getGame(db).schedule.categories_submit, later(7).toISOString());
  assert.throws(() => setSchedule(db, { songs_submit: later(1).toISOString() }), (e) => e instanceof HttpError && e.status === 400 && e.code === 'schedule_order');
  assert.equal(getGame(db).schedule.songs_submit, later(21).toISOString());
});

test('requirePhase returns 409 one second after the deadline, 200 before', async () => {
  const db = openDb(':memory:');
  setSchedule(db, defaultSchedule(T0));
  setPhase(db, 'categories_submit', { now: T0 });
  let current = T0;
  const app = express();
  app.locals.db = db;
  app.locals.clock = { now: () => current };
  app.post('/x', requirePhase('categories_submit'), (_req, res) => res.json({ ok: true }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => res.status(err.status ?? 500).json({ error: err.code }));
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const url = `http://127.0.0.1:${server.address().port}/x`;
  try {
    assert.equal((await fetch(url, { method: 'POST' })).status, 200);
    current = new Date(Date.parse(defaultSchedule(T0).categories_submit) + 1000);
    const res = await fetch(url, { method: 'POST' });
    assert.equal(res.status, 409);
    assert.deepEqual(await res.json(), { error: 'wrong_phase', phase: 'categories_vote' });
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});
