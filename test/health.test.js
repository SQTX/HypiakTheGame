import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers.js';

test('GET /health zwraca ok', async () => {
  const t = await startTestApp();
  try {
    const res = await fetch(`${t.base}/health`);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).status, 'ok');
  } finally {
    await t.close();
  }
});

test('GET / serwuje index.html', async () => {
  const t = await startTestApp();
  try {
    const res = await fetch(`${t.base}/`);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /Hypiak The Game/);
  } finally {
    await t.close();
  }
});

test('GET /vendor/sortable.esm.js jest serwowany', async () => {
  const t = await startTestApp();
  try {
    const res = await fetch(`${t.base}/vendor/sortable.esm.js`);
    assert.equal(res.status, 200);
    await res.text();
  } finally {
    await t.close();
  }
});

test('nieznany endpoint API zwraca JSON z błędem', async () => {
  const t = await startTestApp();
  try {
    const res = await fetch(`${t.base}/api/nope`);
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { error: 'not_found' });
  } finally {
    await t.close();
  }
});
