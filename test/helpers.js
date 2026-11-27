import { openDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createMusicProvider } from '../server/music/index.js';

export async function startTestApp({ now = new Date('2026-12-01T12:00:00Z'), music = createMusicProvider({}), backupDir = null } = {}) {
  const db = openDb(':memory:');
  let current = now;
  const clock = {
    now: () => new Date(current),
    set: (date) => { current = new Date(date); },
  };
  const app = createApp({ db, music, clock, backupDir });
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

const LEAK_KEYS = new Set(['authorId', 'author_id', 'author', 'total', 'threes', 'ones', 'points', 'submitters', 'userId', 'user_id']);

// Przechodzi po JSON-ie odpowiedzi i zgłasza błąd, gdy trafi na klucz zdradzający tożsamość lub punkty.
// Wyjątki: top-level `user` (własny profil z /api/state), `myPoints`, `progress.total` (własny licznik postępu).
// `allowLogin` — login własny; `otherLogins` — loginy innych graczy, które nie mogą pojawić się nigdzie w treści.
export function assertNoLeaks(body, { allowLogin = null, otherLogins = [] } = {}) {
  const walk = (value, path) => {
    if (Array.isArray(value)) return value.forEach((v, i) => walk(v, `${path}[${i}]`));
    if (value && typeof value === 'object') {
      for (const [key, v] of Object.entries(value)) {
        const here = path ? `${path}.${key}` : key;
        if (path === '' && key === 'user') {
          if (allowLogin !== null && v?.login !== allowLogin) throw new Error(`leak: foreign user object at ${here}`);
          continue;
        }
        if (LEAK_KEYS.has(key) && here !== 'progress.total') throw new Error(`leak: forbidden key "${here}"`);
        walk(v, here);
      }
    }
  };
  walk(body, '');
  const text = JSON.stringify(body);
  for (const l of otherLogins) {
    if (text.includes(l)) throw new Error(`leak: other login "${l}" present`);
  }
}
