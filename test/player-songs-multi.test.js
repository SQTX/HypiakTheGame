// Faza 3-4 przy songsPerCategory = 2: sloty, walidacja, usuwanie, postęp, ranking bez własnych piosenek, wyniki.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, assertNoLeaks } from './helpers.js';
import { setPhase } from '../server/game/phases.js';
import { setSettings } from '../server/game/settings.js';
import { computeResults, rankingRows } from '../server/game/results.js';
import { songsForCategory } from '../server/game/songs.js';

const LOGINS = ['alice', 'bobby', 'carol'];
const T = (n) => `mock-${String(n).padStart(3, '0')}`;

async function setup() {
  const app = await startTestApp();
  const ids = {};
  const cookies = {};
  LOGINS.forEach((n, i) => { ids[n] = app.createUser({ login: n, pin: String(i + 1).repeat(4) }); });
  for (const [i, n] of LOGINS.entries()) cookies[n] = await app.login(n, String(i + 1).repeat(4));
  const cat = (name) =>
    Number(app.db.prepare("INSERT INTO categories (author_id, name, status, qualified, created_at) VALUES (?, ?, 'active', 'auto', 'now')").run(ids.alice, name).lastInsertRowid);
  const c1 = cat('Jedna');
  const c2 = cat('Dwa');
  try {
    setSettings(app.db, { songsPerCategory: 2 });
  } catch (err) {
    await app.close();
    throw err;
  }
  const call = async (who, method, path, body) => {
    const res = await fetch(app.base + path, {
      method,
      headers: { cookie: cookies[who], 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  return { app, ids, call, c1, c2 };
}
const noLeak = (r, who) => assertNoLeaks(r.body, { allowLogin: who, otherLogins: LOGINS.filter((l) => l !== who) });
const trackIds = (cat) => cat.tracks.map((t) => t?.spotifyId ?? null);

test('N=2: slots, bad_slot, duplicate_pick, delete, progress', async () => {
  const { app, call, c1, c2 } = await setup();
  try {
    assert.equal((await call('alice', 'DELETE', `/api/songs/${c1}/0`)).status, 409);
    setPhase(app.db, 'songs_submit');

    let r = await call('alice', 'GET', '/api/songs/mine');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.categories.map((c) => [c.id, c.tracks]), [[c1, [null, null]], [c2, [null, null]]]);
    assert.equal('track' in r.body.categories[0], false);
    noLeak(r, 'alice');

    for (const slot of [undefined, 2, -1, 1.5, '0', null]) {
      r = await call('alice', 'PUT', `/api/songs/${c1}`, { spotifyId: T(1), slot });
      assert.deepEqual([r.status, r.body], [400, { error: 'bad_slot' }], String(slot));
    }

    r = await call('alice', 'PUT', `/api/songs/${c1}`, { spotifyId: T(1), slot: 0 });
    assert.equal(r.status, 200);
    assert.equal(r.body.track.spotifyId, T(1));
    noLeak(r, 'alice');
    r = await call('alice', 'PUT', `/api/songs/${c1}`, { spotifyId: T(1), slot: 1 });
    assert.deepEqual([r.status, r.body], [400, { error: 'duplicate_pick' }]);
    assert.equal((await call('alice', 'PUT', `/api/songs/${c1}`, { spotifyId: T(1), slot: 0 })).status, 200); // ten sam slot — ok
    assert.equal((await call('alice', 'PUT', `/api/songs/${c1}`, { spotifyId: T(2), slot: 1 })).status, 200);
    // ta sama piosenka w innej kategorii — dozwolona
    assert.equal((await call('alice', 'PUT', `/api/songs/${c2}`, { spotifyId: T(1), slot: 1 })).status, 200);
    // ręczny wpis per slot, duplikat ręczny też blokowany
    r = await call('alice', 'PUT', `/api/songs/${c2}`, { manual: { artist: 'Kult', title: 'Arahja' }, slot: 0 });
    assert.equal(r.status, 200);
    r = await call('alice', 'PUT', `/api/songs/${c2}`, { manual: { artist: 'KULT', title: ' arahja ' }, slot: 1 });
    assert.deepEqual([r.status, r.body], [400, { error: 'duplicate_pick' }]);
    // bad_category ma pierwszeństwo, unknown_track nadal działa
    assert.equal((await call('alice', 'PUT', '/api/songs/9999', { spotifyId: T(1), slot: 0 })).body.error, 'bad_category');
    assert.equal((await call('alice', 'PUT', `/api/songs/${c1}`, { spotifyId: 'nope', slot: 0 })).body.error, 'unknown_track');

    r = await call('alice', 'GET', '/api/songs/mine');
    const manualId = r.body.categories[1].tracks[0].spotifyId;
    assert.deepEqual(r.body.categories.map(trackIds), [[T(1), T(2)], [manualId, T(1)]]);
    noLeak(r, 'alice');

    let st = await call('alice', 'GET', '/api/state');
    assert.deepEqual(st.body.progress, { songs: 4, total: 4 });
    assertNoLeaks(st.body, { allowLogin: 'alice', otherLogins: ['bobby', 'carol'] });

    // usuwanie slotu
    assert.equal((await call('alice', 'DELETE', `/api/songs/${c1}/1`)).status, 204);
    assert.equal((await call('alice', 'DELETE', `/api/songs/${c1}/1`)).status, 204); // idempotentne
    for (const [path, code] of [[`/api/songs/${c1}/2`, 'bad_slot'], [`/api/songs/${c1}/x`, 'bad_slot'], [`/api/songs/${c1}/-1`, 'bad_slot'], ['/api/songs/9999/0', 'bad_category']]) {
      r = await call('alice', 'DELETE', path);
      assert.deepEqual([r.status, r.body], [400, { error: code }], path);
    }
    r = await call('alice', 'GET', '/api/songs/mine');
    assert.deepEqual(trackIds(r.body.categories[0]), [T(1), null]);
    st = await call('alice', 'GET', '/api/state');
    assert.deepEqual(st.body.progress, { songs: 3, total: 4 });
    // po usunięciu można wybrać tę piosenkę w drugim slocie
    assert.equal((await call('alice', 'DELETE', `/api/songs/${c1}/0`)).status, 204);
    assert.equal((await call('alice', 'PUT', `/api/songs/${c1}`, { spotifyId: T(1), slot: 1 })).status, 200);
    r = await call('alice', 'GET', '/api/songs/mine');
    assert.deepEqual(trackIds(r.body.categories[0]), [null, T(1)]);

    st = await call('carol', 'GET', '/api/state');
    assert.deepEqual(st.body.progress, { songs: 0, total: 4 });
  } finally {
    await app.close();
  }
});

test('N=2: ranking excludes all own songs, shared song once, results split', async () => {
  const { app, ids, call, c1 } = await setup();
  try {
    setPhase(app.db, 'songs_submit');
    const pick = async (who, slot, n) => assert.equal((await call(who, 'PUT', `/api/songs/${c1}`, { spotifyId: T(n), slot })).status, 200);
    await pick('alice', 0, 1);
    await pick('alice', 1, 2);
    await pick('bobby', 0, 3);
    await pick('bobby', 1, 1); // wspólna z alice
    await pick('carol', 0, 4);
    await pick('carol', 1, 5);
    const songs = songsForCategory(app.db, c1);
    assert.equal(songs.length, 5);
    assert.deepEqual(songs.find((s) => s.spotifyId === T(1)).submitters, [ids.alice, ids.bobby]);

    setPhase(app.db, 'songs_vote');
    const seen = {};
    for (const who of LOGINS) {
      const r = await call(who, 'GET', '/api/rankings');
      assert.equal(r.status, 200);
      noLeak(r, who);
      assert.deepEqual(r.body.categories.map((c) => c.id), [c1]); // c2 bez piosenek — pominięta
      seen[who] = r.body.categories[0].songs.map((s) => s.spotifyId).sort();
    }
    assert.deepEqual(seen, { alice: [T(3), T(4), T(5)], bobby: [T(2), T(4), T(5)], carol: [T(1), T(2), T(3)] });

    // własna piosenka w rankingu → bad_ranking
    assert.equal((await call('alice', 'PUT', `/api/rankings/${c1}`, { order: [T(3), T(4), T(1)] })).body.error, 'bad_ranking');
    for (const [who, order] of [['alice', [T(3), T(4), T(5)]], ['bobby', [T(2), T(4), T(5)]], ['carol', [T(1), T(2), T(3)]]]) {
      assert.equal((await call(who, 'PUT', `/api/rankings/${c1}`, { order })).status, 204);
    }
    const st = await call('alice', 'GET', '/api/state');
    assert.deepEqual(st.body.progress, { ranked: 1, total: 1 });

    // X = 3 → punkty 5, 2, 1
    const res = computeResults(app.db);
    const c = res.categories.find((x) => x.id === c1);
    assert.deepEqual(
      c.songs.map((s) => [s.track.spotifyId, s.points, s.pointsPerSubmitter, s.submitters.map((u) => u.id)]),
      [[T(2), 7, 7, [ids.alice]], [T(3), 6, 6, [ids.bobby]], [T(1), 5, 2.5, [ids.alice, ids.bobby]], [T(4), 4, 4, [ids.carol]], [T(5), 2, 2, [ids.carol]]],
    );
    assert.deepEqual(res.players.map((p) => [p.userId, p.points]), [[ids.alice, 9.5], [ids.bobby, 8.5], [ids.carol, 6]]);
    assert.ok(res.voted.every((v) => v.done));
    assert.equal(rankingRows(app.db).length, 9);
  } finally {
    await app.close();
  }
});
