import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, assertNoLeaks } from './helpers.js';
import { setPhase, setSchedule } from '../server/game/phases.js';

async function setup() {
  const app = await startTestApp();
  const ids = { a: app.createUser({ login: 'alice', pin: '1111' }), b: app.createUser({ login: 'bobby', pin: '2222' }) };
  const ca = await app.login('alice', '1111');
  const cb = await app.login('bobby', '2222');
  const call = async (cookie, method, path, body) => {
    const res = await fetch(app.base + path, {
      method,
      headers: { cookie, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  return { app, ids, ca, cb, call };
}
const others = ['bobby'];

test('state: unauthenticated 401; shape per phase, no leaks', async () => {
  const { app, ca, call } = await setup();
  try {
    const anon = await fetch(`${app.base}/api/state`);
    assert.equal(anon.status, 401);
    const iso = '2026-12-10T12:00:00.000Z';
    setSchedule(app.db, { categories_submit: iso, categories_vote: '2026-12-20T12:00:00.000Z', reveal: '2027-01-30T12:00:00.000Z' });
    const expectProgress = {
      setup: null,
      categories_submit: { categories: 0 },
      categories_vote: { voted: 0, total: 0 },
      categories_select: null,
      closed: null,
    };
    for (const [phase, progress] of Object.entries(expectProgress)) {
      setPhase(app.db, phase);
      const r = await call(ca, 'GET', '/api/state');
      assert.equal(r.status, 200);
      assert.equal(r.body.phase, phase);
      assert.equal(r.body.user.login, 'alice');
      assert.deepEqual(r.body.progress, progress);
      assert.equal(r.body.serverNow, '2026-12-01T12:00:00.000Z');
      assert.equal('revealAt' in r.body, phase === 'closed');
      if (phase === 'closed') assert.equal(r.body.revealAt, '2027-01-30T12:00:00.000Z');
      assert.equal(r.body.endsAt, phase === 'categories_submit' ? iso : phase === 'categories_vote' ? '2026-12-20T12:00:00.000Z' : null);
      assertNoLeaks(r.body, { allowLogin: 'alice', otherLogins: others });
    }
    const closed = await call(ca, 'GET', '/api/state');
    assert.deepEqual(Object.keys(closed.body).sort(), ['endsAt', 'phase', 'progress', 'revealAt', 'serverNow', 'settings', 'user']);
  } finally {
    await app.close();
  }
});

test('state advances phase when deadline passed', async () => {
  const { app, ca, call } = await setup();
  try {
    setPhase(app.db, 'categories_submit');
    setSchedule(app.db, { categories_submit: '2026-12-01T11:00:00.000Z' });
    const r = await call(ca, 'GET', '/api/state');
    assert.equal(r.body.phase, 'categories_vote');
  } finally {
    await app.close();
  }
});

test('phase 1: submit, edit keeps ids, delete missing, validation', async () => {
  const { app, ca, cb, call } = await setup();
  try {
    assert.equal((await call(ca, 'GET', '/api/categories/mine')).status, 409);
    setPhase(app.db, 'categories_submit');
    assert.deepEqual((await call(ca, 'GET', '/api/categories/mine')).body, { categories: [], blockedWords: [] });

    let r = await call(ca, 'PUT', '/api/categories/mine', { categories: [{ name: ' Rock ', description: ' loud ' }, { name: 'Pop', description: '' }] });
    assert.equal(r.status, 200);
    assert.equal(r.body.categories.length, 2);
    assert.deepEqual(r.body.categories.map((c) => [c.name, c.description]), [['Rock', 'loud'], ['Pop', null]]);
    assertNoLeaks(r.body, { otherLogins: others });
    const [rock, pop] = r.body.categories;
    assert.deepEqual(Object.keys(rock).sort(), ['description', 'id', 'name']);
    assert.equal((await call(ca, 'GET', '/api/state')).body.progress.categories, 2);

    r = await call(ca, 'PUT', '/api/categories/mine', { categories: [{ id: rock.id, name: 'Rock!' }, { name: 'Jazz' }] });
    assert.equal(r.status, 200);
    assert.equal(r.body.categories.find((c) => c.id === rock.id).name, 'Rock!');
    assert.equal(r.body.categories.some((c) => c.name === 'Pop'), false);
    assert.equal(r.body.categories.length, 2);
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM categories WHERE name = ?').get('Pop').n, 0);
    assert.deepEqual((await call(ca, 'GET', '/api/categories/mine')).body, r.body);

    // cudza kategoria / nieistniejąca -> bad_category, nic się nie zmienia
    const bobCat = (await call(cb, 'PUT', '/api/categories/mine', { categories: [{ name: 'Bob' }] })).body.categories[0];
    for (const id of [bobCat.id, 99999, 'x']) {
      r = await call(ca, 'PUT', '/api/categories/mine', { categories: [{ id, name: 'hack' }] });
      assert.deepEqual([r.status, r.body], [400, { error: 'bad_category' }]);
    }
    assert.equal((await call(ca, 'GET', '/api/categories/mine')).body.categories.length, 2);

    r = await call(ca, 'PUT', '/api/categories/mine', { categories: [] });
    assert.deepEqual(r.body, { categories: [], blockedWords: [] });
  } finally {
    await app.close();
  }
});

test('phase 1: invalid payloads', async () => {
  const { app, ca, call } = await setup();
  try {
    setPhase(app.db, 'categories_submit');
    const put = (b) => call(ca, 'PUT', '/api/categories/mine', b);
    const four = [1, 2, 3, 4].map((n) => ({ name: `c${n}` }));
    assert.deepEqual((await put({ categories: four })).body, { error: 'too_many' });
    assert.equal((await put({ categories: four })).status, 400);
    for (const b of [{}, { categories: 'x' }, { categories: [1] }, { categories: [null] }, { categories: [[]] }]) {
      assert.deepEqual((await put(b)).body, { error: 'bad_body' }, JSON.stringify(b));
    }
    for (const name of ['', '   ', 'x'.repeat(81), 5, undefined]) {
      assert.deepEqual((await put({ categories: [{ name }] })).body, { error: 'bad_name' });
    }
    assert.equal((await put({ categories: [{ name: 'x'.repeat(80) }] })).status, 200);
    for (const description of ['x'.repeat(201), 5]) {
      assert.deepEqual((await put({ categories: [{ name: 'ok', description }] })).body, { error: 'bad_description' });
    }
    assert.equal((await put({ categories: [{ name: 'ok', description: 'x'.repeat(200) }] })).status, 200);
    assert.equal((await put({ categories: [{ name: 'ok', description: null }] })).status, 200);
    // nieudane żądanie nie psuje stanu
    assert.equal((await call(ca, 'GET', '/api/categories/mine')).body.categories.length, 1);
  } finally {
    await app.close();
  }
});

test('review focus: PUT 1s after categories_submit deadline -> 409 wrong_phase', async () => {
  const { app, ca, call } = await setup();
  try {
    setPhase(app.db, 'categories_submit');
    setSchedule(app.db, { categories_submit: '2026-12-02T12:00:00.000Z' });
    app.clock.set(new Date('2026-12-02T12:00:01.000Z'));
    const r = await call(ca, 'PUT', '/api/categories/mine', { categories: [{ name: 'late' }] });
    assert.deepEqual([r.status, r.body], [409, { error: 'wrong_phase', phase: 'categories_vote' }]);
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM categories').get().n, 0);
  } finally {
    await app.close();
  }
});

test('phase 2: list excludes own/rejected, shuffled per user, votes upsert', async () => {
  const { app, ids, ca, cb, call } = await setup();
  try {
    const ins = app.db.prepare('INSERT INTO categories (author_id, name, description, status, created_at) VALUES (?, ?, ?, ?, ?)');
    const now = new Date().toISOString();
    const aliceCat = Number(ins.run(ids.a, 'Alice own', null, 'active', now).lastInsertRowid);
    const rejected = Number(ins.run(ids.b, 'Rejected', null, 'rejected', now).lastInsertRowid);
    const bobIds = [];
    for (let i = 0; i < 8; i++) bobIds.push(Number(ins.run(ids.b, `Bob ${i}`, i % 2 ? 'd' : null, 'active', now).lastInsertRowid));
    assert.equal((await call(ca, 'GET', '/api/category-votes')).status, 409);
    setPhase(app.db, 'categories_vote');

    const r = await call(ca, 'GET', '/api/category-votes');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.categories.map((c) => c.id).sort((x, y) => x - y), bobIds);
    for (const c of r.body.categories) {
      assert.deepEqual(Object.keys(c).sort(), ['description', 'id', 'myPoints', 'name']);
      assert.equal(c.myPoints, null); // brak głosu ≠ 0 pkt
    }
    assertNoLeaks(r.body, { otherLogins: others });
    assert.deepEqual((await call(ca, 'GET', '/api/category-votes')).body, r.body); // deterministyczne
    // własna kolejność: ten sam seed daje tę samą permutację
    const mine = r.body.categories.map((c) => c.id);
    assert.notDeepEqual(mine, bobIds);

    assert.equal((await call(ca, 'GET', '/api/state')).body.progress.total, 8);
    let v = await call(ca, 'PUT', `/api/category-votes/${bobIds[0]}`, { points: 3 });
    assert.deepEqual([v.status, v.body], [204, null]);
    v = await call(ca, 'PUT', `/api/category-votes/${bobIds[1]}`, { points: 1 });
    assert.equal(v.status, 204);
    v = await call(ca, 'PUT', `/api/category-votes/${bobIds[1]}`, { points: 0 });
    assert.equal(v.status, 204);
    const after = (await call(ca, 'GET', '/api/category-votes')).body;
    assert.equal(after.categories.find((c) => c.id === bobIds[0]).myPoints, 3);
    assert.equal(after.categories.find((c) => c.id === bobIds[1]).myPoints, 0);
    assertNoLeaks(after, { otherLogins: others });
    const st = await call(ca, 'GET', '/api/state');
    assert.deepEqual(st.body.progress, { voted: 2, total: 8 });
    assertNoLeaks(st.body, { allowLogin: 'alice', otherLogins: others });
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM category_votes').get().n, 2);

    for (const points of [2, -1, '3', null, 1.5, undefined]) {
      v = await call(ca, 'PUT', `/api/category-votes/${bobIds[2]}`, points === undefined ? {} : { points });
      assert.deepEqual([v.status, v.body], [400, { error: 'bad_points' }], String(points));
    }
    for (const id of [aliceCat, rejected, 99999, 'abc']) {
      v = await call(ca, 'PUT', `/api/category-votes/${id}`, { points: 1 });
      assert.deepEqual([v.status, v.body], [400, { error: 'bad_category' }], String(id));
    }
    // bob widzi inną listę (nie ma własnych kategorii bobIds)
    const bobList = (await call(cb, 'GET', '/api/category-votes')).body.categories;
    assert.deepEqual(bobList.map((c) => c.id), [aliceCat]);
    assert.equal(bobList[0].myPoints, null);

    setPhase(app.db, 'categories_select');
    assert.equal((await call(ca, 'PUT', `/api/category-votes/${bobIds[3]}`, { points: 1 })).status, 409);
  } finally {
    await app.close();
  }
});

test('phases without player endpoints return 409', async () => {
  const { app, ca, call } = await setup();
  try {
    for (const phase of ['setup', 'categories_select', 'closed']) {
      setPhase(app.db, phase);
      assert.equal((await call(ca, 'GET', '/api/categories/mine')).status, 409);
      assert.equal((await call(ca, 'GET', '/api/category-votes')).status, 409);
    }
    const anon = await fetch(`${app.base}/api/category-votes`);
    assert.equal(anon.status, 401);
  } finally {
    await app.close();
  }
});
