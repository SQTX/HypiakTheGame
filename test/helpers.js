import { openDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createMusicProvider } from '../server/music/index.js';

export async function startTestApp({ now = new Date('2026-12-01T12:00:00Z'), music = createMusicProvider({}) } = {}) {
  const db = openDb(':memory:');
  let current = now;
  const clock = {
    now: () => new Date(current),
    set: (date) => { current = new Date(date); },
  };
  const app = createApp({ db, music, clock });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  async function login(loginName, pin) {
    const res = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ login: loginName, pin }),
    });
    const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c.startsWith('sid='));
    if (!cookie) throw new Error(`login failed: ${res.status} ${await res.text()}`);
    return cookie;
  }

  function createUser({ login: loginName, pin, displayName = loginName, isAdmin = false }) {
    const r = db
      .prepare('INSERT INTO users (login, pin, display_name, is_admin, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(loginName, pin, displayName, isAdmin ? 1 : 0, new Date().toISOString());
    return Number(r.lastInsertRowid);
  }

  async function close() {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    db.close();
  }

  return { base, db, clock, music, close, login, createUser };
}
