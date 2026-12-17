import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers.js';
import { fold, songKey } from '../server/game/text.js';
import { setPhase, setSchedule } from '../server/game/phases.js';
import { computeResults, withPlaces } from '../server/game/results.js';
import { addWord, findBlocked, listEditions } from '../server/game/edition.js';
import { resetGame } from '../server/game/reset.js';
import { gameGala } from '../server/game/gala.js';

const NOW = new Date('2026-12-01T12:00:00Z');

async function setup(opts) {
  const app = await startTestApp({ now: NOW, ...opts });
  const ids = {};
  const cookies = {};
  for (const login of ['admin', 'ala', 'bob', 'cyd']) {
    ids[login] = app.createUser({ login, pin: '1234', displayName: login.toUpperCase(), isAdmin: login === 'admin' });
    cookies[login] = await app.login(login, '1234');
  }
  const call = async (who, method, path, body) => {
    const res = await fetch(app.base + path, {
      method,
      headers: { cookie: cookies[who], 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* csv albo 204 */ }
    return { status: res.status, body: json, text };
  };
  const cat = (author, name, qualified = 'auto') =>
    Number(app.db.prepare("INSERT INTO categories (author_id, name, qualified, created_at) VALUES (?, ?, ?, 'x')").run(ids[author], name, qualified).lastInsertRowid);
  const pick = (who, categoryId, id, title, artists = 'Zespół') => {
    app.db.prepare('INSERT OR IGNORE INTO tracks (spotify_id, title, artists) VALUES (?, ?, ?)').run(id, title, artists);
    app.db.prepare("INSERT INTO submissions (category_id, user_id, spotify_id, created_at) VALUES (?, ?, ?, 'x')").run(categoryId, ids[who], id);
  };
  const rank = (who, categoryId, order) =>
    app.db.prepare("INSERT INTO song_rankings (voter_id, category_id, ranking, saved_at) VALUES (?, ?, ?, 'x')").run(ids[who], categoryId, JSON.stringify(order));
  return { app, ids, call, cat, pick, rank };
}

test('fold: case, Polish letters and punctuation do not matter', () => {
  assert.equal(fold('  Na WESELE!! '), 'na wesele');
  assert.equal(fold('Zażółć gęślą-jaźń Łódź'), 'zazolc gesla jazn lodz');
  assert.equal(fold('夜に駆ける'), fold('夜に駆ける '));
});

test('songKey: other releases match, different songs do not', () => {
  const key = (title, artists = 'Queen') => songKey({ title, artists });
  const base = key('Radio Ga Ga');
  for (const same of ['Radio Ga Ga - Remastered 2011', 'Radio Ga Ga (Live at Wembley)', 'radio ga ga', 'Radio Ga Ga - Single Version']) assert.equal(key(same), base, same);
  assert.equal(key('Radio Ga Ga', 'Queen, David Bowie'), base);
  assert.notEqual(key('Radio Ga Ga', 'Electric Six'), base);
  assert.notEqual(key('Another Brick in the Wall (Part 1)'), key('Another Brick in the Wall (Part 2)'));
  assert.notEqual(key('Radio Ga Ga - Tiësto Remix'), base);
  assert.notEqual(key('Live and Let Die'), key('Let Die'));
});

test('songKey: stacked suffixes, featured artists and punctuation match; remixes and real titles do not', () => {
  const key = (title, artists = 'Queen, David Bowie') => songKey({ title, artists });
  const base = key('Song');
  for (const t of ['Song - Live - Remastered 2011', 'Song – Remastered', 'Song - MTV Unplugged', 'Song (koncert)', 'Song - Extended', 'Song - Radio Mix', 'Song - Live at Wembley', 'Song - 2011 Remaster', 'Song feat. X', 'Song ft. Jay-Z - Remastered']) {
    assert.equal(key(t), base, t);
  }
  for (const t of ["Song - Armand's Star Trunk Funkin' Mix", 'Song - Tiësto Club Mix', 'Song (Remixed Version)', 'Song - Tiësto Remiks Radio Edit', 'Song feat. X - Tiësto Remix', 'Song (Bootleg)']) {
    assert.notEqual(key(t), base, t);
  }
  for (const a of ['Queen', 'Queen feat. David Bowie', 'Queen & David Bowie', 'queen ft. X']) assert.equal(key('Song', a), base, a);
  assert.equal(key("Don't Stop", 'R.E.M.'), key('Dont stop', 'REM'));
  assert.equal(key('Song', 'Lil Nas X feat. Y'), key('Song', 'Lil Nas X'));
  assert.equal(key('TNT', 'AC/DC'), key('T.N.T.', 'ACDC'));
  assert.notEqual(key('Bond - You Only Live Twice'), key('Bond - Live and Let Die'));
  assert.notEqual(key('Love (Long Live Love)'), key('Love'));
  assert.notEqual(key('???'), key('!!!'));
});

test('blocked words: multi-part words match at word starts only, short ones are refused', async () => {
  const { app } = await setup();
  try {
    assert.throws(() => addWord(app.db, 'R&B'), { code: 'bad_word' });
    addWord(app.db, 'hip-hop');
    addWord(app.db, 'na sen');
    for (const name of ['Hip hop', 'Polski HIPHOP', 'stary hip-hopowy klimat']) assert.equal(findBlocked(app.db, name), 'hip-hop', name);
    assert.equal(findBlocked(app.db, 'Kołysanki na sen'), 'na sen');
    for (const name of ['Piosenka o wiosna senna', 'Chip hopsa', 'Utwór bez słów']) assert.equal(findBlocked(app.db, name), null, name);
  } finally {
    await app.close();
  }
});

test('a category with a marked song can still be removed by its author', async () => {
  const { app, call, cat } = await setup();
  try {
    const id = cat('ala', 'Impreza');
    setPhase(app.db, 'categories_select', { now: NOW });
    assert.equal((await call('admin', 'POST', `/api/admin/edition/songs/${id}`, { manual: { artist: 'A', title: 'T' } })).status, 201);
    setPhase(app.db, 'categories_submit', { now: NOW });
    const r = await call('ala', 'PUT', '/api/categories/mine', { categories: [{ name: 'Inna' }] });
    assert.deepEqual([r.status, r.body.categories?.map((c) => c.name)], [200, ['Inna']]);
  } finally {
    await app.close();
  }
});

test('archive: a game past its voting deadline is archived, dated when it ended', async () => {
  const ctx = await setup();
  const { app, call } = ctx;
  try {
    await playedGame(ctx);
    assert.equal((await call('admin', 'GET', '/api/admin/edition')).body.phase, 'closed');
    app.clock.set(new Date('2027-06-01T12:00:00Z'));
    await resetGame(app.db, { now: app.clock.now() });
    assert.equal(listEditions(app.db)[0].finishedAt, NOW.toISOString());

    await playedGame(ctx);
    app.db.exec('DELETE FROM phase_schedule');
    setPhase(app.db, 'songs_vote', { now: NOW });
    setSchedule(app.db, { songs_vote: '2027-06-01T11:00:00.000Z' });
    await resetGame(app.db, { now: app.clock.now() }); // termin minął, ale faza jeszcze się nie przełączyła
    assert.equal(listEditions(app.db).length, 2);
  } finally {
    await app.close();
  }
});

test('blocked words: admin edits them, players cannot submit matching categories', async () => {
  const { app, call } = await setup();
  try {
    assert.equal((await call('ala', 'POST', '/api/admin/edition/words', { word: 'wesel' })).status, 403);
    assert.equal((await call('admin', 'POST', '/api/admin/edition/words', { word: ' Wesel ' })).status, 201);
    assert.deepEqual((await call('admin', 'POST', '/api/admin/edition/words', { word: 'wesel!' })).body, { error: 'word_exists' });
    for (const word of ['ab', '!!!', 'x'.repeat(41), 5, undefined]) assert.equal((await call('admin', 'POST', '/api/admin/edition/words', { word })).body.error, 'bad_word');

    setPhase(app.db, 'categories_submit', { now: NOW });
    const old = (await call('ala', 'PUT', '/api/categories/mine', { categories: [{ name: 'Na deszcz' }] })).body;
    assert.deepEqual(old.blockedWords, ['Wesel']);
    const r = await call('ala', 'PUT', '/api/categories/mine', { categories: [...old.categories, { name: 'Najlepsze WESELNE hity' }] });
    assert.deepEqual([r.status, r.body], [400, { error: 'blocked_word', word: 'Wesel', name: 'Najlepsze WESELNE hity' }]);
    assert.equal((await call('ala', 'GET', '/api/categories/mine')).body.categories.length, 1);

    // słowo dodane później nie blokuje zapisu reszty, ale zmiana nazwy na zablokowaną już tak
    assert.equal((await call('admin', 'POST', '/api/admin/edition/words', { word: 'deszcz' })).status, 201);
    const [rain] = old.categories;
    assert.equal((await call('ala', 'PUT', '/api/categories/mine', { categories: [rain, { name: 'Rower' }] })).status, 200);
    assert.equal((await call('ala', 'PUT', '/api/categories/mine', { categories: [{ ...rain, name: 'W deszczu i deszcz' }] })).body.error, 'blocked_word');
    const { words } = (await call('admin', 'GET', '/api/admin/edition')).body;
    assert.deepEqual(words.map((w) => [w.word, w.hits]), [['Wesel', []], ['deszcz', ['Na deszcz']]]);

    assert.equal((await call('admin', 'DELETE', `/api/admin/edition/words/${words[0].id}`)).status, 204);
    setPhase(app.db, 'categories_vote', { now: NOW });
    assert.deepEqual((await call('admin', 'POST', '/api/admin/edition/words', { word: 'rower' })).body, { error: 'words_locked' });
    assert.equal((await call('admin', 'DELETE', `/api/admin/edition/words/${words[1].id}`)).body.error, 'words_locked');
  } finally {
    await app.close();
  }
});

test('special songs: per category, editable from selection to the end of submissions', async () => {
  const { app, call, cat } = await setup();
  try {
    const party = cat('ala', 'Impreza');
    const rain = cat('bob', 'Deszcz');
    const path = `/api/admin/edition/songs/${party}`;
    assert.equal((await call('admin', 'POST', path, { spotifyId: 'mock-001' })).body.error, 'specials_locked');
    setPhase(app.db, 'categories_select', { now: NOW });
    assert.equal((await call('ala', 'POST', path, { spotifyId: 'mock-001' })).status, 403);
    assert.equal((await call('admin', 'GET', '/api/admin/edition/search?q=lorem')).status, 200);

    const track = (await app.music.search('lorem'))[0];
    let r = await call('admin', 'POST', path, { spotifyId: track.spotifyId });
    assert.equal(r.status, 201);
    assert.equal(r.body.multiplier, 0.5);
    for (const multiplier of [-0.1, 2.1, '1', null, NaN]) assert.equal((await call('admin', 'POST', path, { spotifyId: track.spotifyId, multiplier })).body.error, 'bad_multiplier', String(multiplier));
    assert.equal((await call('admin', 'POST', path, { spotifyId: 'nie-ma' })).body.error, 'unknown_track');
    assert.equal((await call('admin', 'POST', '/api/admin/edition/songs/999', { spotifyId: track.spotifyId })).body.error, 'bad_category');
    assert.equal((await call('admin', 'POST', path, { manual: { artist: 'Kapela', title: 'Nasza' }, multiplier: 0 })).status, 201);
    // ponowne oznaczenie tego samego utworu zmienia mnożnik, nie dubluje wpisu
    assert.equal((await call('admin', 'POST', path, { spotifyId: track.spotifyId, multiplier: 1.256 })).body.multiplier, 1.26);

    setPhase(app.db, 'songs_submit', { now: NOW });
    const view = (await call('admin', 'GET', '/api/admin/edition')).body;
    assert.deepEqual(view.categories.map((c) => [c.name, c.specials.map((s) => s.multiplier)]), [['Impreza', [1.26, 0]], ['Deszcz', []]]);
    const [first, second] = view.categories[0].specials;
    assert.equal((await call('admin', 'PATCH', `/api/admin/edition/specials/${first.id}`, { multiplier: 0.5 })).body.multiplier, 0.5);

    // gracz widzi mnożnik tylko w tej kategorii: w wyszukiwarce, po wyborze i na swojej liście
    const search = async (c) => (await call('ala', 'GET', `/api/music/search?q=lorem&category=${c}`)).body.tracks.find((t) => t.spotifyId === track.spotifyId).multiplier;
    assert.equal(await search(party), 0.5);
    assert.equal(await search(rain), undefined);
    assert.equal((await call('ala', 'PUT', `/api/songs/${party}`, { spotifyId: track.spotifyId })).body.track.multiplier, 0.5);
    assert.equal((await call('ala', 'PUT', `/api/songs/${rain}`, { manual: { artist: 'kapela', title: 'nasza' } })).body.track.multiplier, undefined);
    const { categories: mine, hasSpecials } = (await call('ala', 'GET', '/api/songs/mine')).body;
    assert.equal(hasSpecials, true);
    assert.deepEqual(mine.map((c) => c.tracks[0].multiplier), [0.5, undefined]);

    assert.equal((await call('admin', 'DELETE', `/api/admin/edition/specials/${second.id}`)).status, 204);
    setPhase(app.db, 'songs_vote', { now: NOW });
    for (const [method, p, body] of [['POST', path, { spotifyId: track.spotifyId }], ['PATCH', `/api/admin/edition/specials/${first.id}`, { multiplier: 1 }], ['DELETE', `/api/admin/edition/specials/${first.id}`]]) {
      assert.equal((await call('admin', method, p, body)).body.error, 'specials_locked', method);
    }
    // głosujący nie dowiadują się o mnożniku
    const votes = await call('bob', 'GET', '/api/rankings');
    assert.equal(votes.status, 200);
    assert.ok(votes.text.includes(track.title));
    assert.ok(!votes.text.includes('multiplier'));
  } finally {
    await app.close();
  }
});

// ala: A (hit), bob: B, cyd: C; wszyscy głosują A > B > C.
async function playedGame(ctx, multiplier) {
  const { app, call, cat, pick, rank } = ctx;
  const c = cat('ala', 'Impreza');
  pick('ala', c, 'A', 'Stary hit - Remastered 2009');
  pick('bob', c, 'B', 'Nowy');
  pick('cyd', c, 'C', 'Trzeci');
  rank('admin', c, ['A', 'B', 'C']);
  rank('ala', c, ['B', 'C']);
  rank('bob', c, ['A', 'C']);
  rank('cyd', c, ['A', 'B']);
  setPhase(app.db, 'songs_submit', { now: NOW });
  if (multiplier !== undefined) assert.equal((await call('admin', 'POST', `/api/admin/edition/songs/${c}`, { manual: { artist: 'Zespół', title: 'stary HIT' }, multiplier })).status, 201);
  setSchedule(app.db, { reveal: new Date(NOW.getTime() + 60_000).toISOString() });
  setPhase(app.db, 'closed', { now: NOW });
  return c;
}

test('results: the multiplier changes points, places, totals, CSV and the gala', async () => {
  const ctx = await setup();
  const { app, call } = ctx;
  try {
    await playedGame(ctx, 0.5);
    const res = computeResults(app.db);
    // bez mnożnika: A = 5+4+4 = 13, B = 2+4+1 = 7, C = 1+1+1 = 3
    assert.deepEqual(withPlaces(res.categories[0].songs).map((s) => [s.track.title, s.basePoints, s.multiplier, s.points, s.place]), [
      ['Nowy', 7, 1, 7, 1],
      ['Stary hit - Remastered 2009', 13, 0.5, 6.5, 2],
      ['Trzeci', 3, 1, 3, 3],
    ]);
    assert.deepEqual(res.players.map((p) => [p.displayName, p.points]), [['BOB', 7], ['ALA', 6.5], ['CYD', 3]]);
    const csv = (await call('admin', 'GET', '/api/admin/export/songs.csv')).text;
    assert.match(csv, /mnożnik/);
    assert.match(csv, /Stary hit[^\n]*;13;0,5;6,5;/);
    const gala = gameGala(app.db, new Date(NOW.getTime() + 86_400_000));
    assert.deepEqual(gala.categories[0].songs.map((s) => [s.points, s.basePoints, s.multiplier]), [[7, 7, 1], [6.5, 13, 0.5], [3, 3, 1]]);
    assert.deepEqual(gala.board.map((p) => p.points), [7, 6.5, 3]);
  } finally {
    await app.close();
  }
});

test('results: multiplier 0 gives no points but the song stays listed', async () => {
  const ctx = await setup();
  try {
    await playedGame(ctx, 0);
    const [{ songs }] = computeResults(ctx.app.db).categories;
    assert.deepEqual(songs.map((s) => [s.spotifyId ?? s.track.spotifyId, s.points]), [['B', 7], ['C', 3], ['A', 0]]);
  } finally {
    await ctx.app.close();
  }
});

test('archive: resetting a finished game keeps its songs for the next one; words survive', async () => {
  const ctx = await setup();
  const { app, call, cat } = ctx;
  try {
    await call('admin', 'POST', '/api/admin/edition/words', { word: 'wesel' });
    await playedGame(ctx, 0.5);
    assert.equal((await call('admin', 'POST', '/api/admin/game/reset', { confirm: 'RESET' })).status, 200);
    let view = (await call('admin', 'GET', '/api/admin/edition')).body;
    assert.deepEqual(view.words.map((w) => w.word), ['wesel']);
    assert.equal(view.editions.length, 1);
    assert.equal(view.editions[0].number, 1);
    assert.deepEqual(view.editions[0].songs.map((s) => [s.category, s.place, s.track.title, s.submitters, s.points]), [
      ['Impreza', 1, 'Nowy', 'BOB', 7],
      ['Impreza', 2, 'Stary hit - Remastered 2009', 'ALA', 6.5],
      ['Impreza', 3, 'Trzeci', 'CYD', 3],
    ]);
    // reset nieukończonej gry niczego nie archiwizuje
    setPhase(app.db, 'songs_submit', { now: NOW });
    const c = cat('bob', 'Nowa');
    const past = view.editions[0].songs[1];
    const marked = await call('admin', 'POST', `/api/admin/edition/songs/${c}`, { pastSongId: past.id, multiplier: 0.3 });
    assert.deepEqual([marked.status, marked.body.track.title, marked.body.multiplier], [201, 'Stary hit - Remastered 2009', 0.3]);
    assert.equal((await call('admin', 'POST', `/api/admin/edition/songs/${c}`, { pastSongId: 999 })).body.error, 'unknown_track');
    await call('admin', 'POST', '/api/admin/game/reset', { confirm: 'RESET' });
    view = (await call('admin', 'GET', '/api/admin/edition')).body;
    assert.equal(view.editions.length, 1);
    assert.deepEqual(view.categories, []);

    assert.equal((await call('ala', 'GET', '/api/admin/edition')).status, 403);
    assert.equal((await call('admin', 'DELETE', `/api/admin/edition/archive/${view.editions[0].id}`)).status, 204);
    assert.deepEqual((await call('admin', 'GET', '/api/admin/edition')).body.editions, []);
  } finally {
    await app.close();
  }
});
