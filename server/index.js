import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { createApp } from './app.js';
import { advanceIfDue } from './game/phases.js';

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';

// Uruchom serwer tylko gdy plik odpalony bezpośrednio
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const db = openDb();
  const music = null; // TODO (Task 5): createMusicProvider()
  const app = createApp({ db, music });

  advanceIfDue(db, new Date());
  setInterval(() => advanceIfDue(db, new Date()), 60_000).unref();

  const server = app.listen(PORT, HOST, () => {
    console.log(`[hypiak] serwer działa: http://${HOST}:${PORT} (${process.env.NODE_ENV || 'development'})`);
  });

  const shutdown = (signal) => {
    console.log(`[hypiak] ${signal} — zamykanie...`);
    server.close(() => {
      db.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 5000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
