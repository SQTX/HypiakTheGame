import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers.js';

test('malformed JSON on /api yields 400 bad_request', async () => {
  const t = await startTestApp();
  try {
    const res = await fetch(`${t.base}/api/anything`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{oops',
    });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: 'bad_request' });
  } finally {
    await t.close();
  }
});
