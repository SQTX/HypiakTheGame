import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, assertNoLeaks } from './helpers.js';
import { setPhase } from '../server/game/phases.js';

async function setup() {
  const app = await startTestApp();
  const names = ['alice', 'bobby', 'carol'];
  const ids = {};
  const cookies = {};
  names.forEach((n, i) => { ids[n] = app.createUser({ login: n, pin: `${i + 1}${i + 1}${i + 1}${i + 1}` }); });
  for (const [i, n] of names.entries()) cookies[n] = await app.login(n, `${i + 1}${i + 1}${i + 1}${i + 1}`);
  const cat = (name, status = 'active', qualified = 'auto') =>
    Number(
      app.db
        .prepare('INSERT INTO categories (author_id, name, description, status, qualified, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(ids.alice, name, 'opis', status, qualified, new Date().toISOString()).lastInsertRowid,
    );
  const c1 = cat('Jedna');
  const c2 = cat('Dwa');
  const cRejected = cat('Odrzucona', 'rejected', null);
  const cUnqualified = cat('Niekwalifikowana', 'active', null);
  const call = async (who, method, path, body) => {
    const res = await fetch(app.base + path, {
      method,
      headers: { cookie: cookies[who], 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  return { app, ids, call, c1, c2, cRejected, cUnqualified };
}
const T = (n) => `mock-${String(n).padStart(3, '0')}`;
const noLeak = (r, who) => assertNoLeaks(r.body, { allowLogin: who, otherLogins: ['alice', 'bobby', 'carol'].filter((l) => l !== who) });

test('phase 3: pick, replace, validation, no leaks, gating', async () => {
  const { app, call, c1, c2, cRejected, cUnqualified } = await setup();
  try {
    assert.equal((await call('alice', 'GET', '/api/songs/mine')).status, 409);
    assert.equal((await call('alice', 'PUT', `/api/songs/${c1}`, { spotifyId: T(1) })).status, 409);
    setPhase(app.db, 'songs_submit');

    let r = await call('alice', 'GET', '/api/songs/mine');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.categories.map((c) => [c.id, c.tracks]), [[c1, [null]], [c2, [null]]]);
    noLeak(r, 'alice');

    r = await call('alice', 'PUT', `/api/songs/${c1}`, { spotifyId: T(1) });
    assert.equal(r.status, 200);
    assert.equal(r.body.track.spotifyId, T(1));
    noLeak(r, 'alice');
    r = await call('bobby', 'PUT', `/api/songs/${c1}`, { spotifyId: T(2) });
    assert.equal(r.status, 200);
    // replace + same song in another category allowed (B5)
    await call('alice', 'PUT', `/api/songs/${c1}`, { spotifyId: T(3) });
    r = await call('alice', 'PUT', `/api/songs/${c2}`, { spotifyId: T(3) });
    assert.equal(r.status, 200);

    r = await call('alice', 'GET', '/api/songs/mine');
    assert.deepEqual(r.body.categories.map((c) => c.tracks.map((t) => t.spotifyId)), [[T(3)], [T(3)]]);
    noLeak(r, 'alice');
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM submissions WHERE user_id = ? AND category_id = ?').get(1, c1).n, 1);

    for (const [id, body, code] of [
      [cRejected, { spotifyId: T(1) }, 'bad_category'],
      [cUnqualified, { spotifyId: T(1) }, 'bad_category'],
      [9999, { spotifyId: T(1) }, 'bad_category'],
      ['abc', { spotifyId: T(1) }, 'bad_category'],
      [c1, { spotifyId: 'nope' }, 'unknown_track'],
      [c1, { spotifyId: 5 }, 'bad_body'],
      [c1, {}, 'bad_body'],
    ]) {
      r = await call('alice', 'PUT', `/api/songs/${id}`, body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.body.error, code);
    }

    const st = await call('alice', 'GET', '/api/state');
    assert.deepEqual(st.body.progress, { songs: 2, total: 2 });
    assertNoLeaks(st.body, { allowLogin: 'alice', otherLogins: ['bobby', 'carol'] });
    const st2 = await call('carol', 'GET', '/api/state');
    assert.deepEqual(st2.body.progress, { songs: 0, total: 2 });
  } finally {
    await app.close();
  }
});

test('phase 4: dedupe, own songs hidden, ranking validation, saved order, no leaks, gating', async () => {
  const { app, call, c1, c2 } = await setup();
  try {
    setPhase(app.db, 'songs_submit');
    await call('alice', 'PUT', `/api/songs/${c1}`, { spotifyId: T(5) });
    await call('bobby', 'PUT', `/api/songs/${c1}`, { spotifyId: T(5) });
    await call('carol', 'PUT', `/api/songs/${c1}`, { spotifyId: T(6) });
    await call('alice', 'PUT', `/api/songs/${c2}`, { spotifyId: T(7) });
    assert.equal((await call('carol', 'GET', '/api/rankings')).status, 409);
    setPhase(app.db, 'songs_vote');

    // third player: shared track appears once
    let r = await call('carol', 'GET', '/api/rankings');
    assert.equal(r.status, 200);
    noLeak(r, 'carol');
    assert.deepEqual(r.body.categories.map((c) => c.id), [c1, c2]);
    assert.deepEqual(r.body.categories[0].songs.map((s) => s.spotifyId).sort(), [T(5)]); // own T6 hidden, T5 once
    assert.equal(r.body.categories[0].saved, false);
    assert.equal(r.body.categories[0].name, 'Jedna');

    // alice: own shared song absent; c2 has no eligible songs -> category omitted
    r = await call('alice', 'GET', '/api/rankings');
    assert.deepEqual(r.body.categories.map((c) => [c.id, c.songs.map((s) => s.spotifyId)]), [[c1, [T(6)]]]);
    noLeak(r, 'alice');
    assert.equal((await call('alice', 'PUT', `/api/rankings/${c2}`, { order: [] })).status, 400);
    assert.equal((await call('alice', 'PUT', `/api/rankings/${c2}`, { order: [] })).body.error, 'bad_category');

    let st = await call('alice', 'GET', '/api/state');
    assert.deepEqual(st.body.progress, { ranked: 0, total: 1 });
    assertNoLeaks(st.body, { allowLogin: 'alice', otherLogins: ['bobby', 'carol'] });

    // add more songs so ordering is meaningful: dave-like extra via carol in c2
    await call('carol', 'GET', '/api/state');
    app.db.prepare('INSERT INTO tracks (spotify_id, title, artists, album, year, cover_url) VALUES (?,?,?,?,?,?)').run('x-1', 't', 'a', 'al', 2000, null);
    app.db.prepare('INSERT INTO tracks (spotify_id, title, artists, album, year, cover_url) VALUES (?,?,?,?,?,?)').run('x-2', 't', 'a', 'al', 2000, null);
    const dave = app.createUser({ login: 'dave', pin: '4444' });
    const erin = app.createUser({ login: 'erin', pin: '5555' });
    app.db.prepare('INSERT INTO submissions (category_id, user_id, spotify_id, created_at) VALUES (?,?,?,?)').run(c1, dave, 'x-1', 'now');
    app.db.prepare('INSERT INTO submissions (category_id, user_id, spotify_id, created_at) VALUES (?,?,?,?)').run(c1, erin, 'x-2', 'now');
    r = await call('carol', 'GET', '/api/rankings');
    const eligible = r.body.categories[0].songs.map((s) => s.spotifyId);
    assert.equal(eligible.length, 3);
    const own = T(6);

    const bad = [
      eligible.slice(1), // missing
      [...eligible, eligible[0]], // duplicate
      [...eligible.slice(0, 2), 'ghost'], // foreign id
      [...eligible, own], // own id
      [eligible[0], eligible[0], eligible[1]], // dup same length
      'nope',
    ];
    for (const order of bad) {
      const b = await call('carol', 'PUT', `/api/rankings/${c1}`, { order });
      assert.equal(b.status, 400, JSON.stringify(order));
      assert.equal(b.body.error, 'bad_ranking');
    }
    assert.equal((await call('carol', 'PUT', `/api/rankings/${c1}`, {})).status, 400);
    assert.equal((await call('carol', 'PUT', '/api/rankings/9999', { order: [] })).body.error, 'bad_category');

    const order = [...eligible].reverse();
    const ok = await call('carol', 'PUT', `/api/rankings/${c1}`, { order });
    assert.equal(ok.status, 204);
    r = await call('carol', 'GET', '/api/rankings');
    assert.equal(r.body.categories[0].saved, true);
    assert.deepEqual(r.body.categories[0].songs.map((s) => s.spotifyId), order);
    noLeak(r, 'carol');
    st = await call('carol', 'GET', '/api/state');
    assert.deepEqual(st.body.progress, { ranked: 1, total: 2 });
    assertNoLeaks(st.body, { allowLogin: 'carol', otherLogins: ['alice', 'bobby'] });

    // deactivated submitter's song still shown (B11)
    app.db.prepare('UPDATE users SET active = 0 WHERE id = 1').run();
    r = await call('carol', 'GET', '/api/rankings');
    assert.equal(r.body.categories[0].songs.length, 3);

    setPhase(app.db, 'closed');
    assert.equal((await call('carol', 'PUT', `/api/rankings/${c1}`, { order })).status, 409);
    st = await call('carol', 'GET', '/api/state');
    assert.equal(st.body.revealAt, null);
  } finally {
    await app.close();
  }
});

test('phase 3: manual artist + title pick, duplicates merge, validation', async () => {
  const { app, call, c1 } = await setup();
  try {
    setPhase(app.db, 'songs_submit');
    let r = await call('bobby', 'PUT', `/api/songs/${c1}`, { manual: { artist: '  Kult ', title: 'Arahja' } });
    assert.equal(r.status, 200);
    assert.equal(r.body.track.artists, 'Kult');
    assert.equal(r.body.track.title, 'Arahja');
    assert.match(r.body.track.spotifyId, /^manual-[0-9a-f]{20}$/);
    noLeak(r, 'bobby');
    // ta sama piosenka wpisana inaczej (wielkość liter, spacje) = ten sam utwór → wspólna (D7)
    const r2 = await call('carol', 'PUT', `/api/songs/${c1}`, { manual: { artist: 'KULT', title: '  arahja  ' } });
    assert.equal(r2.status, 200);
    assert.equal(r2.body.track.spotifyId, r.body.track.spotifyId);
    const mine = (await call('bobby', 'GET', '/api/songs/mine')).body.categories.find((c) => c.id === c1);
    assert.equal(mine.tracks[0].title, 'Arahja');
    for (const manual of [{ artist: '', title: 'x' }, { artist: 'x', title: '   ' }, { artist: 'x'.repeat(101), title: 'y' }, { artist: 1, title: 'y' }, null, 'Kult']) {
      r = await call('bobby', 'PUT', `/api/songs/${c1}`, { manual });
      assert.deepEqual([r.status, r.body], [400, { error: 'bad_manual' }], JSON.stringify(manual));
    }
    setPhase(app.db, 'songs_vote');
    const alice = (await call('alice', 'GET', '/api/rankings')).body.categories.find((c) => c.id === c1);
    assert.equal(alice.songs.filter((s) => s.spotifyId === r2.body.track.spotifyId).length, 1);
  } finally {
    await app.close();
  }
});
