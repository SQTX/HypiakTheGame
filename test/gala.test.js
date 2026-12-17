import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers.js';
import { openDb } from '../server/db.js';
import { STEP_MS, buildTimeline, galaStart, gameGala } from '../server/game/gala.js';
import { setPhase, setSchedule } from '../server/game/phases.js';
import { computeResults } from '../server/game/results.js';

const START = Date.parse('2026-12-20T19:00:00.000Z');
const CLOSED = new Date('2026-12-13T19:00:00.000Z');
const NAMES = ['Ola', 'Kuba', 'Iza', 'Tomek', 'Ewa', 'Piotr', 'Zosia'];

// Siedmioro graczy, dwie kategorie. W „Lato” każdy ma swoją piosenkę, w „Noc” Ola i Kuba tę samą.
function fill(db) {
  const user = db.prepare('INSERT INTO users (login, pin, display_name, created_at) VALUES (?, ?, ?, ?)');
  const ids = NAMES.map((n, i) => Number(user.run(`gala${i}`, '1234', n, 'x').lastInsertRowid));
  const cat = db.prepare("INSERT INTO categories (author_id, name, qualified, created_at) VALUES (?, ?, 'auto', 'x')");
  const track = db.prepare('INSERT OR IGNORE INTO tracks (spotify_id, title, artists) VALUES (?, ?, ?)');
  const sub = db.prepare("INSERT INTO submissions (category_id, user_id, spotify_id, created_at) VALUES (?, ?, ?, 'x')");
  const rank = db.prepare("INSERT INTO song_rankings (voter_id, category_id, ranking, saved_at) VALUES (?, ?, ?, 'x')");
  for (const name of ['Lato', 'Noc']) {
    const c = Number(cat.run(ids[0], name).lastInsertRowid);
    const songs = ids.map((_, i) => (name === 'Noc' && i === 1 ? `${name}-0` : `${name}-${i}`));
    ids.forEach((id, i) => {
      track.run(songs[i], `Tytuł ${songs[i]}`, `Autor ${songs[i]}`);
      sub.run(c, id, songs[i]);
    });
    const order = [...new Set(songs)];
    if (name === 'Noc') order.reverse();
    ids.forEach((id, i) => rank.run(id, c, JSON.stringify(order.filter((s) => s !== songs[i]))));
  }
  return ids;
}

function closedGame({ reveal = new Date(START).toISOString() } = {}) {
  const db = openDb(':memory:');
  fill(db);
  setPhase(db, 'closed', { now: CLOSED });
  if (reveal) setSchedule(db, { reveal });
  return db;
}

const song = (id, points, ...submitters) => ({
  track: { spotifyId: id, title: id, artists: 'a' },
  submitters: submitters.map((s) => ({ id: s, displayName: `G${s}` })),
  points,
  pointsPerSubmitter: points / submitters.length,
});
const types = (categories, players = []) => buildTimeline({ categories, players }).steps.map((s) => s.type);

test('timeline: each category goes title, 5+4, bronze, silver, gold, table; then the podium', () => {
  const songs = [9, 8, 7, 6, 5, 4].map((p, i) => song(`s${i}`, p, i + 1));
  const players = songs.map((s, i) => ({ userId: i + 1, displayName: `G${i + 1}`, points: s.points }));
  const tl = buildTimeline({ categories: [{ id: 1, name: 'A', songs }, { id: 2, name: 'Pusta', songs: [] }, { id: 3, name: 'B', songs }], players });
  const one = ['title', 'low', 'bronze', 'silver', 'gold', 'table'];
  assert.deepEqual(tl.steps.map((s) => s.type), ['intro', ...one, ...one, 'podium3', 'podium2', 'podium1']);
  assert.equal(tl.steps[0].at, 0);
  assert.equal(tl.steps[1].at, STEP_MS.intro);
  assert.equal(tl.duration, tl.steps.reduce((sum, s) => sum + STEP_MS[s.type], 0));
});

test('timeline: ties and short categories leave no empty steps', () => {
  // dwa złota → brak srebra (miejsca 1, 1, 3)
  assert.deepEqual(types([{ id: 1, name: 'A', songs: [song('a', 5, 1), song('b', 5, 2), song('c', 1, 3)] }]), ['intro', 'title', 'bronze', 'gold', 'table']);
  assert.deepEqual(types([{ id: 1, name: 'A', songs: [song('a', 0, 1)] }]), ['intro', 'title', 'gold', 'table']);
  assert.deepEqual(types([]), []);
});

test('snapshot: nothing is revealed before its moment', () => {
  const db = closedGame();
  const results = computeResults(db);
  const { steps, duration } = buildTimeline(results);
  const at = (ms) => gameGala(db, new Date(START + ms));

  const before = at(-1);
  assert.deepEqual(Object.keys(before).sort(), ['serverNow', 'startsAt', 'status']);
  assert.equal(before.status, 'waiting');

  const seen = { title: 0, low: 5, bronze: 3, silver: 2, gold: 1, table: 1 }; // najlepsze odsłonięte miejsce
  steps.forEach((step, i) => {
    const end = steps[i + 1]?.at ?? duration;
    for (const ms of [step.at, end - 1]) {
      const snap = at(ms);
      assert.equal(snap.status, 'live');
      assert.equal(snap.type, step.type);
      assert.equal(snap.nextAt, new Date(START + end).toISOString());
      const text = JSON.stringify(snap);
      results.categories.forEach((cat, ci) => {
        const past = step.category === undefined ? step.type !== 'intro' : ci < step.category;
        if (!past && ci !== step.category) assert.ok(!text.includes(cat.name), `${step.type}: nazwa przyszłej kategorii`);
      });
      for (const s of snap.songs) {
        if (step.type === 'low') assert.ok(s.place === 4 || s.place === 5);
        else assert.ok(s.place >= seen[step.type] && s.place <= 5);
      }
      if (step.type === 'title' || step.type === 'intro') assert.deepEqual(snap.songs, []);
      if (step.type !== 'table') assert.ok(snap.board.every((p) => p.gain === 0));
      if (step.category === 0 && step.type !== 'table') assert.ok(snap.board.every((p) => p.points === 0));
      const podiumMin = { podium3: 3, podium2: 2, podium1: 1 }[step.type];
      assert.ok(podiumMin ? snap.podium.every((p) => p.place >= podiumMin) : snap.podium.length === 0);
      assert.equal('categories' in snap, false);
    }
  });
  db.close();
});

test('snapshot: the board adds up to the final ranking; shared songs split points', () => {
  const db = closedGame();
  const results = computeResults(db);
  const { steps, duration } = buildTimeline(results);
  const tables = steps.filter((s) => s.type === 'table').map((s) => gameGala(db, new Date(START + s.at)));
  for (const p of tables[0].board) assert.equal(p.points, p.gain);
  for (const p of tables[1].board) assert.equal(p.points, tables[0].board.find((o) => o.id === p.id).points + p.gain);
  assert.deepEqual(tables[1].board.map((p) => [p.id, p.points]), results.players.map((p) => [p.userId, p.points]));
  const shared = results.categories[1].songs.find((s) => s.submitters.length === 2);
  assert.equal(tables[1].board.find((p) => p.name === 'Ola').gain, shared.points / 2);

  const done = gameGala(db, new Date(START + duration));
  assert.equal(done.status, 'done');
  assert.equal(done.nextAt, null);
  assert.deepEqual(done.categories.map((c) => [c.name, c.songs.length]), [['Lato', 7], ['Noc', 6]]);
  assert.deepEqual([...new Set(done.podium.map((p) => p.place))].every((p) => p <= 3), true);
  assert.equal(new Set(done.board.map((p) => p.hue)).size, NAMES.length);
  db.close();
});

test('galaStart: no date, or closed by hand after the date, means no gala until a new date', () => {
  const none = closedGame({ reveal: null });
  assert.equal(galaStart(none), null);
  assert.equal(gameGala(none, new Date(START)).status, 'none');
  none.close();

  const late = openDb(':memory:');
  const [admin] = fill(late);
  setSchedule(late, { reveal: new Date(START).toISOString() });
  setPhase(late, 'closed', { byUserId: admin, now: new Date(START + 60_000) });
  assert.equal(galaStart(late), null);
  const next = new Date(START + 3_600_000).toISOString();
  setSchedule(late, { reveal: next });
  assert.equal(galaStart(late), next);
  late.close();

  // automatyczne zamknięcie po przestoju serwera nie gubi gali
  const auto = openDb(':memory:');
  setSchedule(auto, { reveal: new Date(START).toISOString() });
  setPhase(auto, 'closed', { now: new Date(START + 60_000) });
  assert.equal(galaStart(auto), new Date(START).toISOString());
  auto.close();
});

test('podium: nobody scored means no podium, not eleven winners', () => {
  const db = openDb(':memory:');
  fill(db);
  db.exec('DELETE FROM song_rankings');
  setSchedule(db, { reveal: new Date(START).toISOString() });
  setPhase(db, 'closed', { now: CLOSED });
  const { steps, duration } = buildTimeline(computeResults(db));
  assert.equal(steps.some((s) => s.type.startsWith('podium')), false);
  assert.deepEqual(gameGala(db, new Date(START + duration)).podium, []);
  db.close();
});

test('schedule: a new gala date in the past is refused (it would reveal everything at once)', async () => {
  const app = await startTestApp({ now: CLOSED });
  try {
    app.createUser({ login: 'szef', pin: '1234', isAdmin: true });
    const cookie = await app.login('szef', '1234');
    const put = async (reveal) => {
      const res = await fetch(`${app.base}/api/admin/game/schedule`, { method: 'PUT', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ reveal }) });
      return [res.status, res.status === 204 ? null : (await res.json()).error];
    };
    const start = new Date(START).toISOString();
    assert.deepEqual(await put(new Date(CLOSED.getTime() - 1).toISOString()), [400, 'reveal_past']);
    assert.deepEqual(await put(start), [204, null]);
    app.clock.set(new Date(START + 1000));
    assert.deepEqual(await put(start), [204, null]); // bez zmiany — wolno zapisać ponownie
    assert.deepEqual(await put(null), [204, null]);
  } finally {
    await app.close();
  }
});

test('GET /api/gala: login, phase, countdown, live, postponed, done', async () => {
  const app = await startTestApp({ now: CLOSED });
  try {
    fill(app.db);
    const cookie = await app.login('gala1', '1234');
    const get = async (path, headers = { cookie }) => {
      const res = await fetch(app.base + path, { headers });
      return { status: res.status, body: await res.json() };
    };
    assert.equal((await get('/api/gala', {})).status, 401);
    let r = await get('/api/gala');
    assert.deepEqual([r.status, r.body.error], [409, 'wrong_phase']);

    setSchedule(app.db, { reveal: new Date(START).toISOString() });
    setPhase(app.db, 'closed', { now: CLOSED });
    r = await get('/api/gala');
    assert.deepEqual([r.status, r.body.status, r.body.startsAt], [200, 'waiting', new Date(START).toISOString()]);
    assert.equal((await get('/api/state')).body.revealAt, new Date(START).toISOString());

    app.clock.set(new Date(START));
    r = await get('/api/gala');
    assert.deepEqual([r.body.status, r.body.type], ['live', 'intro']);
    assert.equal(r.body.serverNow, new Date(START).toISOString());

    setSchedule(app.db, { reveal: new Date(START + 600_000).toISOString() });
    assert.equal((await get('/api/gala')).body.status, 'waiting');

    app.clock.set(new Date(START + 86_400_000));
    assert.equal((await get('/api/gala')).body.status, 'done');
  } finally {
    await app.close();
  }
});
