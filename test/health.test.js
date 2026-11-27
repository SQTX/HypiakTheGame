import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/index.js';

test('GET /health zwraca ok', async () => {
  const { httpServer, io } = createApp();
  await new Promise((r) => httpServer.listen(0, '127.0.0.1', r));
  const { port } = httpServer.address();

  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'ok');
  } finally {
    io.close();
    await new Promise((r) => httpServer.close(r));
  }
});

test('GET / serwuje index.html', async () => {
  const { httpServer, io } = createApp();
  await new Promise((r) => httpServer.listen(0, '127.0.0.1', r));
  const { port } = httpServer.address();

  try {
    const res = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /Hypiak The Game/);
  } finally {
    io.close();
    await new Promise((r) => httpServer.close(r));
  }
});
