import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import express from 'express';
import { Server } from 'socket.io';

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const isProd = process.env.NODE_ENV === 'production';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(__dirname, '..', 'public');

export function createApp() {
  const app = express();
  app.disable('x-powered-by');

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', uptime: process.uptime() });
  });

  app.use(express.static(publicDir, { maxAge: isProd ? '1h' : 0 }));

  const httpServer = createServer(app);
  const io = new Server(httpServer, {
    // W dev pozwalamy na dowolny origin; na produkcji nginx serwuje wszystko z jednej domeny.
    cors: isProd ? undefined : { origin: '*' },
  });

  const players = new Map();

  io.on('connection', (socket) => {
    players.set(socket.id, { id: socket.id, joinedAt: Date.now() });
    io.emit('players:count', players.size);

    socket.on('ping:client', (sentAt, ack) => {
      if (typeof ack === 'function') ack(sentAt);
    });

    socket.on('disconnect', () => {
      players.delete(socket.id);
      io.emit('players:count', players.size);
    });
  });

  return { app, httpServer, io };
}

// Uruchom serwer tylko gdy plik odpalony bezpośrednio (nie przy imporcie w testach)
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { httpServer, io } = createApp();

  httpServer.listen(PORT, HOST, () => {
    console.log(`[hypiak] serwer działa: http://${HOST}:${PORT} (${process.env.NODE_ENV || 'development'})`);
  });

  const shutdown = (signal) => {
    console.log(`[hypiak] ${signal} — zamykanie...`);
    io.close();
    httpServer.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
