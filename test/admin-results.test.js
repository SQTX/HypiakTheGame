import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers.js';
import { setPhase, setSchedule } from '../server/game/phases.js';
import { withPlaces } from '../server/game/results.js';

async function setup() {
  const app = await startTestApp();
  const ids = {};
  for (const [n, isAdmin] of [['admin', true], ['alice', false], ['bobby', false], ['carol', false]]) {
    ids[n] = app.createUser({ login: n, pin: '1234', isAdmin, displayName: n.toUpperCase() });
  }
  const cookie = await app.login('admin', '1234');
  const call = async (method, path, body) => {
    const res = await fetch(app.base + path, {
      method,
      headers: { cookie, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await res.arrayBuffer()); // fetch().text() would strip the BOM
    let json = null;
    try { json = JSON.parse(text); } catch { /* csv */ }
    return { status: res.status, body: json, text, headers: res.headers };
  };
  const cat = (author, name, extra = {}) =>
    Number(
      app.db
        .prepare('INSERT INTO categories (author_id, name, description, status, qualified, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(ids[author], name, extra.description ?? null, extra.status ?? 'active', extra.qualified ?? null, 'x').lastInsertRowid,
    );
  const vote = (voter, categoryId, points) =>
    app.db.prepare('INSERT INTO category_votes (voter_id, category_id, points) VALUES (?, ?, ?)').run(ids[voter], categoryId, points);
  return { app, ids, call, cat, vote };
}

test('admin categories: scores only from categories_select (D13), patch, reject', async () => {
  const { app, call, cat, vote, ids } = await setup();
  try {
    const c1 = cat('alice', 'Jedna', { description: 'opis' });
    const c2 = cat('alice', 'Dwa', { status: 'rejected' });
    vote('bobby', c1, 3);
    setPhase(app.db, 'categories_vote');
    let r = await call('GET', '/api/admin/categories');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.categories[0], {
      id: c1, name: 'Jedna', description: 'opis', author: { id: ids.alice, displayName: 'ALICE' }, status: 'active', qualified: null,
    });
    assert.equal('total' in r.body.categories[0], false);

    setPhase(app.db, 'categories_select');
    r = await call('GET', '/api/admin/categories');
    assert.deepEqual(r.body.categories.map((c) => [c.id, c.total, c.threes, c.ones, c.qualification]), [
      [c1, 3, 1, 0, 'auto'],
      [c2, undefined, undefined, undefined, undefined],
    ]);

    r = await call('PATCH', `/api/admin/categories/${c1}`, { name: ' Nowa ', description: '' });
    assert.equal(r.status, 200);
    assert.equal(r.body.name, 'Nowa');
    assert.equal(r.body.description, null);
    assert.equal((await call('PATCH', `/api/admin/categories/${c1}`, { name: '' })).body.error, 'bad_name');
    assert.equal((await call('PATCH', `/api/admin/categories/${c1}`, { description: 'x'.repeat(201) })).body.error, 'bad_description');
    assert.equal((await call('PATCH', '/api/admin/categories/999', { name: 'a' })).status, 404);

    assert.equal((await call('DELETE', `/api/admin/categories/${c1}`)).status, 204);
    assert.deepEqual({ ...app.db.prepare('SELECT status, qualified FROM categories WHERE id = ?').get(c1) }, { status: 'rejected', qualified: null });
    assert.equal((await call('DELETE', '/api/admin/categories/999')).status, 404);
  } finally {
    await app.close();
  }
});

test('confirm: validation, qualification, re-confirm clears previous', async () => {
  const { app, call, cat, vote } = await setup();
  try {
    const a1 = cat('alice', 'A1');
    const a2 = cat('alice', 'A2');
    const b1 = cat('bobby', 'B1');
    const b2 = cat('bobby', 'B2');
    const c1 = cat('carol', 'C1');
    vote('bobby', a1, 3); vote('carol', a1, 1);
    vote('bobby', a2, 3); vote('carol', a2, 1); // a1 and a2 tie
    vote('alice', b1, 3);
    const confirm = (body) => call('POST', '/api/admin/categories/confirm', body);
    const deadline = '2026-12-20T12:00:00Z';

    setPhase(app.db, 'categories_vote');
    assert.equal((await confirm({ extraIds: [], tieWinners: [] })).status, 409);
    setPhase(app.db, 'categories_select');

    let r = await confirm({ extraIds: [], tieWinners: [], songsSubmitEndsAt: deadline });
    assert.deepEqual([r.status, r.body.error], [400, 'tie_unresolved']);
    r = await confirm({ extraIds: [], tieWinners: [a1, a2], songsSubmitEndsAt: deadline });
    assert.equal(r.body.error, 'tie_unresolved');
    r = await confirm({ extraIds: [], tieWinners: [a1, b1], songsSubmitEndsAt: deadline });
    assert.equal(r.body.error, 'bad_tie');
    r = await confirm({ extraIds: [a1], tieWinners: [a1], songsSubmitEndsAt: deadline });
    assert.equal(r.body.error, 'bad_extra'); // a1 becomes auto
    r = await confirm({ extraIds: [999], tieWinners: [a1], songsSubmitEndsAt: deadline });
    assert.equal(r.body.error, 'bad_extra');
    r = await confirm({ extraIds: [], tieWinners: [a1], songsSubmitEndsAt: 'nope' });
    assert.equal(r.body.error, 'bad_date');
    r = await confirm({ extraIds: [], tieWinners: [a1] }); // no schedule yet
    assert.equal(r.body.error, 'needs_new_deadline');
    r = await confirm({ extraIds: [], tieWinners: [a1], songsSubmitEndsAt: '2026-12-01T12:30:00Z' }); // < now + 1h
    assert.equal(r.body.error, 'needs_new_deadline');
    // failures rolled back
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM categories WHERE qualified IS NOT NULL').get().n, 0);
    assert.equal((await call('GET', '/api/admin/game')).body.phase, 'categories_select');

    r = await confirm({ extraIds: [b2], tieWinners: [a1], songsSubmitEndsAt: deadline });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { phase: 'songs_submit', qualified: [a1, b1, b2, c1] });
    const q = () => app.db.prepare('SELECT id, qualified FROM categories ORDER BY id').all().map((x) => [x.id, x.qualified]);
    assert.deepEqual(q(), [[a1, 'auto'], [a2, null], [b1, 'auto'], [b2, 'extra'], [c1, 'auto']]);

    // go back, pick differently: previous qualification is cleared; existing deadline suffices
    setPhase(app.db, 'categories_select');
    r = await confirm({ extraIds: [a2], tieWinners: [a2] });
    assert.equal(r.body.error, 'bad_extra');
    r = await confirm({ extraIds: [], tieWinners: [a2] });
    assert.equal(r.status, 200);
    assert.deepEqual(q(), [[a1, null], [a2, 'auto'], [b1, 'auto'], [b2, null], [c1, 'auto']]);
  } finally {
    await app.close();
  }
});

test('songs, results lock/unlock with duplicate split, CSV export lock', async () => {
  const { app, call, cat, vote, ids } = await setup();
  try {
    const c1 = cat('alice', 'Jedna', { qualified: 'auto' });
    cat('alice', 'Nie', { qualified: null });
    vote('bobby', c1, 3);
    for (const [i, t] of ['mock-001', 'mock-002'].entries()) {
      app.db.prepare('INSERT INTO tracks (spotify_id, title, artists, album, year) VALUES (?, ?, ?, ?, ?)').run(t, `Tytuł ${i + 1}`, 'Art; X', 'Alb', 2000 + i);
    }
    const sub = (u, t) => app.db.prepare('INSERT INTO submissions (category_id, user_id, spotify_id, created_at) VALUES (?, ?, ?, ?)').run(c1, ids[u], t, 'x');

    assert.deepEqual((await call('GET', '/api/admin/songs')).body, { categories: [] });
    setPhase(app.db, 'songs_submit');
    sub('alice', 'mock-001'); sub('bobby', 'mock-001'); sub('carol', 'mock-002');
    let r = await call('GET', '/api/admin/songs');
    assert.equal(r.body.categories.length, 1);
    assert.deepEqual(r.body.categories[0].category, { id: c1, name: 'Jedna' });
    assert.deepEqual(r.body.categories[0].songs.map((s) => [s.track.spotifyId, s.submitters]), [['mock-001', ['ALICE', 'BOBBY']], ['mock-002', ['CAROL']]]);

    r = await call('GET', '/api/admin/results');
    assert.deepEqual(r.body, { locked: true, voted: [] });
    assert.equal((await call('GET', '/api/admin/export/songs.csv')).status, 409);
    assert.equal((await call('GET', '/api/admin/export/songs.csv')).body.error, 'export_locked');

    setPhase(app.db, 'songs_vote');
    r = await call('GET', '/api/admin/results');
    assert.equal(r.body.locked, true);
    assert.deepEqual(r.body.voted.map((v) => [v.displayName, v.done]), [['ADMIN', false], ['ALICE', false], ['BOBBY', false], ['CAROL', false]]);
    assert.equal((await call('GET', '/api/admin/export/players.csv')).body.error, 'export_locked');
    assert.equal((await call('GET', '/api/admin/export/categories.csv')).status, 200);

    const rank = (u, order) => app.db.prepare('INSERT INTO song_rankings (voter_id, category_id, ranking, saved_at) VALUES (?, ?, ?, ?)').run(ids[u], c1, JSON.stringify(order), 'x');
    rank('carol', ['mock-001']); // 3 points
    rank('admin', ['mock-001', 'mock-002']); // 4 + 1
    r = await call('GET', '/api/admin/results');
    assert.equal(r.body.locked, false);
    assert.deepEqual(r.body.categories[0].songs.map((s) => [s.track.spotifyId, s.points, s.pointsPerSubmitter, s.submitters.map((x) => x.displayName)]), [
      ['mock-001', 7, 3.5, ['ALICE', 'BOBBY']],
      ['mock-002', 1, 1, ['CAROL']],
    ]);
    assert.deepEqual(r.body.players, [
      { userId: ids.alice, displayName: 'ALICE', points: 3.5 },
      { userId: ids.bobby, displayName: 'BOBBY', points: 3.5 },
      { userId: ids.carol, displayName: 'CAROL', points: 1 },
    ]);
    assert.equal(r.body.voted.find((v) => v.displayName === 'ADMIN').done, true);
    assert.equal(r.body.voted.find((v) => v.displayName === 'CAROL').done, true);
    assert.equal(r.body.voted.find((v) => v.displayName === 'ALICE').done, false);

    r = await call('GET', '/api/admin/export/players.csv');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'text/csv; charset=utf-8');
    assert.equal(r.headers.get('content-disposition'), 'attachment; filename="hypiak-players.csv"');
    assert.equal(r.text, '﻿miejsce;gracz;login;punkty\r\n1;ALICE;alice;3,5\r\n1;BOBBY;bobby;3,5\r\n3;CAROL;carol;1\r\n');
    r = await call('GET', '/api/admin/export/songs.csv');
    assert.equal(r.text.split('\r\n')[1], 'Jedna;1;Tytuł 1;"Art; X";Alb;2000;mock-001;ALICE, BOBBY;7;1;7;3,5');
    r = await call('GET', '/api/admin/export/song-rankings.csv');
    assert.deepEqual(r.text.split('\r\n').slice(0, 3), [
      '﻿głosujący;kategoria;pozycja;tytuł;wykonawcy;spotify_id;punkty',
      'ADMIN;Jedna;1;Tytuł 1;"Art; X";mock-001;4',
      'ADMIN;Jedna;2;Tytuł 2;"Art; X";mock-002;1',
    ]);
    r = await call('GET', '/api/admin/export/category-votes.csv');
    assert.equal(r.text, '﻿głosujący;kategoria;autor kategorii;punkty\r\nBOBBY;Jedna;ALICE;3\r\n');
    r = await call('GET', '/api/admin/export/categories.csv');
    assert.equal(r.text.split('\r\n')[0], '﻿id;nazwa;opis;autor;status;kwalifikacja;suma;trójki;jedynki');
    assert.equal((await call('GET', '/api/admin/export/nope.csv')).status, 404);
    assert.equal((await call('GET', '/api/admin/export/players')).status, 404);

    setPhase(app.db, 'closed');
    assert.equal((await call('GET', '/api/admin/results')).body.locked, false);
  } finally {
    await app.close();
  }
});

test('deactivated voter ranking still counts (B11); D13 needs every category ranked', async () => {
  const { app, call, cat, ids } = await setup();
  try {
    const c1 = cat('alice', 'Jedna', { qualified: 'auto' });
    const c2 = cat('alice', 'Dwa', { qualified: 'auto' });
    for (const t of ['mock-001', 'mock-002']) app.db.prepare('INSERT INTO tracks (spotify_id, title, artists) VALUES (?, ?, ?)').run(t, t, 'a');
    const sub = (c, u, t) => app.db.prepare('INSERT INTO submissions (category_id, user_id, spotify_id, created_at) VALUES (?, ?, ?, ?)').run(c, ids[u], t, 'x');
    const rank = (c, u, order) => app.db.prepare('INSERT INTO song_rankings (voter_id, category_id, ranking, saved_at) VALUES (?, ?, ?, ?)').run(ids[u], c, JSON.stringify(order), 'x');
    for (const c of [c1, c2]) { sub(c, 'alice', 'mock-001'); sub(c, 'bobby', 'mock-002'); }
    setPhase(app.db, 'songs_vote');
    rank(c1, 'admin', ['mock-001', 'mock-002']);
    let r = await call('GET', '/api/admin/results');
    assert.equal(r.body.locked, true); // ranked only one of two categories
    rank(c2, 'admin', ['mock-002', 'mock-001']);
    // carol has ranked c1 and is then deactivated; her ranking must still count
    rank(c1, 'carol', ['mock-002', 'mock-001']);
    app.db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(ids.carol);
    r = await call('GET', '/api/admin/results');
    assert.equal(r.body.locked, false);
    const c1songs = r.body.categories.find((c) => c.id === c1).songs;
    assert.deepEqual(c1songs.map((s) => [s.track.spotifyId, s.points]), [['mock-001', 5], ['mock-002', 5]]); // 4/1 from admin + 1/4 from deactivated carol
    assert.equal(r.body.voted.some((v) => v.userId === ids.carol), false);
  } finally {
    await app.close();
  }
});

test('withPlaces compares totals rounded to 2 decimals', () => {
  const placed = withPlaces([{ points: 2 }, { points: 1.9999999999999998 }, { points: 1 }]);
  assert.deepEqual(placed.map((p) => p.place), [1, 1, 3]);
});
