import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers.js';
import { createMusicProvider } from '../server/music/index.js';
import { createMockProvider } from '../server/music/mock.js';
import { createSpotifyProvider } from '../server/music/spotify.js';
import { setPhase } from '../server/game/phases.js';
import { purgeExpired } from '../server/auth.js';

const TRACK_KEYS = ['album', 'artists', 'coverUrl', 'spotifyId', 'title', 'year'];

test('factory picks mock without keys and spotify with both keys', () => {
  assert.equal(createMusicProvider({}).name, 'mock');
  assert.equal(createMusicProvider({ SPOTIFY_CLIENT_ID: 'a' }).name, 'mock');
  assert.equal(createMusicProvider({ SPOTIFY_CLIENT_ID: 'a', SPOTIFY_CLIENT_SECRET: 'b' }).name, 'spotify');
});

test('mock search: shape, limit 10, case-insensitive, artists, UTF-8', async () => {
  const m = createMockProvider();
  const res = await m.search('LOREM');
  assert.ok(res.length > 0 && res.length <= 10);
  for (const t of res) {
    assert.deepEqual(Object.keys(t).sort(), TRACK_KEYS);
    assert.match(t.spotifyId, /^mock-\d{3}$/);
    assert.equal(t.coverUrl, null);
    assert.equal(typeof t.artists, 'string');
  }
  assert.ok((await m.search('sit amet')).length > 0);
  assert.ok((await m.search('żółw')).length > 0 || (await m.search('ł')).length > 0);
  assert.deepEqual(await m.search('zzzz-nothing'), []);
});

test('mock getTrack: valid id, unknown, malformed', async () => {
  const m = createMockProvider();
  assert.equal((await m.getTrack('mock-001')).spotifyId, 'mock-001');
  assert.equal((await m.getTrack('mock-060')).spotifyId, 'mock-060');
  assert.equal(await m.getTrack('mock-999'), null);
  assert.equal(await m.getTrack('nope'), null);
});

function fakeFetch(handler) {
  const calls = [];
  const f = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    const { status = 200, body = {} } = handler(String(url), opts);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  f.calls = calls;
  return f;
}

const sample = {
  id: 'abc123',
  name: 'Song',
  artists: [{ name: 'A' }, { name: 'B' }],
  album: {
    name: 'Alb',
    release_date: '1999-05-01',
    images: [{ url: 'big', width: 640 }, { url: 'tiny', width: 32 }, { url: 'small', width: 64 }, { url: 'mid', width: 300 }],
  },
};

test('spotify: token cached across searches, request format, mapping', async () => {
  let t = 1_000_000;
  const f = fakeFetch((url) =>
    url.includes('accounts.spotify.com')
      ? { body: { access_token: 'TOK', expires_in: 3600 } }
      : { body: { tracks: { items: [sample] } } });
  const p = createSpotifyProvider({ clientId: 'id', clientSecret: 'sec', fetch: f, now: () => t });
  const r1 = await p.search('żółw & co');
  await p.search('other');
  const tokenCalls = f.calls.filter((c) => c.url.includes('accounts.spotify.com'));
  assert.equal(tokenCalls.length, 1);
  assert.equal(tokenCalls[0].url, 'https://accounts.spotify.com/api/token');
  assert.equal(tokenCalls[0].opts.method, 'POST');
  assert.equal(tokenCalls[0].opts.headers.Authorization, `Basic ${Buffer.from('id:sec').toString('base64')}`);
  assert.equal(String(tokenCalls[0].opts.body), 'grant_type=client_credentials');
  const search = f.calls.find((c) => c.url.includes('/v1/search'));
  assert.equal(search.url, `https://api.spotify.com/v1/search?type=track&market=PL&limit=10&q=${encodeURIComponent('żółw & co')}`);
  assert.equal(search.opts.headers.Authorization, 'Bearer TOK');
  assert.deepEqual(r1, [{ spotifyId: 'abc123', title: 'Song', artists: 'A, B', album: 'Alb', year: 1999, coverUrl: 'small' }]);

  t += (3600 - 60) * 1000 + 1; // token expired
  await p.search('again');
  assert.equal(f.calls.filter((c) => c.url.includes('accounts.spotify.com')).length, 2);
});

test('spotify: no suitable image -> null cover, bad date -> null year', async () => {
  const f = fakeFetch((url) =>
    url.includes('accounts.spotify.com')
      ? { body: { access_token: 'T', expires_in: 3600 } }
      : { body: { tracks: { items: [{ ...sample, album: { name: 'x', release_date: '', images: [{ url: 'u', width: 10 }] } }] } } });
  const [tr] = await createSpotifyProvider({ clientId: 'i', clientSecret: 's', fetch: f }).search('q');
  assert.equal(tr.coverUrl, null);
  assert.equal(tr.year, null);
});

test('spotify: errors -> 502 music_unavailable; getTrack 404/400 -> null; bad id no request', async () => {
  const bad = createSpotifyProvider({ clientId: 'i', clientSecret: 's', fetch: fakeFetch(() => ({ status: 500 })) });
  await assert.rejects(bad.search('abc'), { status: 502, code: 'music_unavailable' });

  for (const status of [404, 400]) {
    const f = fakeFetch((url) => (url.includes('accounts') ? { body: { access_token: 'T', expires_in: 3600 } } : { status }));
    const p = createSpotifyProvider({ clientId: 'i', clientSecret: 's', fetch: f });
    assert.equal(await p.getTrack('abc123'), null);
    assert.equal(f.calls.at(-1).url, 'https://api.spotify.com/v1/tracks/abc123?market=PL');
  }
  const f = fakeFetch(() => ({}));
  const p = createSpotifyProvider({ clientId: 'i', clientSecret: 's', fetch: f });
  assert.equal(await p.getTrack('../evil'), null);
  assert.equal(await p.getTrack(''), null);
  assert.equal(f.calls.length, 0);

  const ok = fakeFetch((url) => (url.includes('accounts') ? { body: { access_token: 'T', expires_in: 3600 } } : { body: sample }));
  assert.equal((await createSpotifyProvider({ clientId: 'i', clientSecret: 's', fetch: ok }).getTrack('abc123')).title, 'Song');
});

async function withApp(fn) {
  const t = await startTestApp();
  try { await fn(t); } finally { await t.close(); }
}

test('GET /api/music/search: auth, phase, validation, result', () => withApp(async (t) => {
  t.createUser({ login: 'ala', pin: '1234' });
  const cookie = await t.login('ala', '1234');
  const get = (q, c = cookie) => fetch(`${t.base}/api/music/search?q=${encodeURIComponent(q)}`, { headers: c ? { cookie: c } : {} });

  assert.equal((await get('lorem', null)).status, 401);
  const wrong = await get('lorem');
  assert.equal(wrong.status, 409);
  assert.equal((await wrong.json()).error, 'wrong_phase');

  setPhase(t.db, 'songs_submit', { now: t.clock.now() });
  for (const q of ['', ' a ', 'x'.repeat(101)]) {
    const r = await get(q);
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error, 'bad_query');
  }
  assert.equal((await fetch(`${t.base}/api/music/search`, { headers: { cookie } })).status, 400);
  const ok = await get('  lorem ');
  assert.equal(ok.status, 200);
  const { tracks } = await ok.json();
  assert.ok(tracks.length > 0 && tracks.length <= 10);
}));

test('purgeExpired removes expired sessions and stale login attempts only', () => withApp(async (t) => {
  const now = new Date('2026-12-01T12:00:00Z');
  const uid = t.createUser({ login: 'u', pin: '1111' });
  const iso = (ms) => new Date(now.getTime() + ms).toISOString();
  const s = t.db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)');
  s.run('old', uid, iso(-1000));
  s.run('new', uid, iso(1000));
  const a = t.db.prepare('INSERT INTO login_attempts (key, failed_count, first_failed_at, locked_until) VALUES (?, 1, ?, ?)');
  a.run('stale', iso(-16 * 60_000), null);
  a.run('fresh', iso(-60_000), null);
  a.run('locked', iso(-20 * 60_000), iso(60_000));
  a.run('expiredlock', iso(-20 * 60_000), iso(-1000));
  purgeExpired(t.db, now);
  assert.deepEqual(t.db.prepare('SELECT token FROM sessions').all().map((r) => r.token), ['new']);
  assert.deepEqual(t.db.prepare('SELECT key FROM login_attempts ORDER BY key').all().map((r) => r.key), ['fresh', 'locked']);
}));

const tokenOrItems = (items = [sample]) => (url) =>
  url.includes('accounts.spotify.com') ? { body: { access_token: 'T', expires_in: 3600 } } : { body: { tracks: { items } } };

test('spotify: every request carries an abort signal; timeout/network error -> 502 music_unavailable', async () => {
  const f = fakeFetch(tokenOrItems());
  await createSpotifyProvider({ clientId: 'i', clientSecret: 's', fetch: f }).search('abc');
  assert.equal(f.calls.length, 2);
  for (const c of f.calls) assert.ok(c.opts.signal instanceof AbortSignal);

  const hang = (url, opts) => new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(opts.signal.reason)));
  const slow = createSpotifyProvider({ clientId: 'i', clientSecret: 's', fetch: hang, timeoutMs: 20 });
  await assert.rejects(slow.search('abc'), { status: 502, code: 'music_unavailable' });
});

test('spotify: 401 from API clears token and retries once with a fresh one', async () => {
  let tokens = 0;
  const seen = [];
  const f = fakeFetch((url, opts) => {
    if (url.includes('accounts.spotify.com')) return { body: { access_token: `T${++tokens}`, expires_in: 3600 } };
    seen.push(opts.headers.Authorization);
    return seen.length === 1 ? { status: 401 } : { body: { tracks: { items: [sample] } } };
  });
  const p = createSpotifyProvider({ clientId: 'i', clientSecret: 's', fetch: f });
  const r = await p.search('abc');
  assert.equal(r.length, 1);
  assert.deepEqual(seen, ['Bearer T1', 'Bearer T2']);

  const always401 = fakeFetch((url) => (url.includes('accounts') ? { body: { access_token: 'T', expires_in: 3600 } } : { status: 401 }));
  await assert.rejects(createSpotifyProvider({ clientId: 'i', clientSecret: 's', fetch: always401 }).search('abc'), { status: 502 });
  assert.equal(always401.calls.filter((c) => c.url.includes('/v1/search')).length, 2);
});

test('spotify: non-numeric expires_in falls back to 3600 s (token still cached)', async () => {
  let t = 0;
  const f = fakeFetch((url) =>
    url.includes('accounts.spotify.com') ? { body: { access_token: 'T', expires_in: 'soon' } } : { body: { tracks: { items: [] } } });
  const p = createSpotifyProvider({ clientId: 'i', clientSecret: 's', fetch: f, now: () => t });
  await p.search('abc');
  t += 1000;
  await p.search('abc');
  assert.equal(f.calls.filter((c) => c.url.includes('accounts')).length, 1);
});

test('spotify: failures are logged with status only', async () => {
  const logged = [];
  const orig = console.error;
  console.error = (...a) => logged.push(a);
  try {
    const f = fakeFetch((url) => (url.includes('accounts') ? { body: { access_token: 'SECRET', expires_in: 3600 } } : { status: 503, body: { error: 'x' } }));
    await assert.rejects(createSpotifyProvider({ clientId: 'i', clientSecret: 'topsecret', fetch: f }).search('abc'));
  } finally { console.error = orig; }
  assert.deepEqual(logged, [['[hypiak] spotify', 503]]);
});

test('factory treats whitespace-only keys as unset', () => {
  assert.equal(createMusicProvider({ SPOTIFY_CLIENT_ID: '  ', SPOTIFY_CLIENT_SECRET: 'b' }).name, 'mock');
  assert.equal(createMusicProvider({ SPOTIFY_CLIENT_ID: 'a', SPOTIFY_CLIENT_SECRET: '\t\n' }).name, 'mock');
  assert.equal(createMusicProvider({ SPOTIFY_CLIENT_ID: ' a ', SPOTIFY_CLIENT_SECRET: ' b ' }).name, 'spotify');
});
