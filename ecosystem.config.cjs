// Konfiguracja PM2 (produkcja na VPS).
// Jedna instancja: stan gry (Socket.io) trzymany w pamięci procesu — bez trybu cluster.
module.exports = {
  apps: [
    {
      name: 'hypiak',
      script: 'server/index.js',
      node_args: '--env-file-if-exists=.env',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_memory_restart: '300M',
      time: true,
      env: {
        NODE_ENV: 'production',
        HOST: '127.0.0.1',
        PORT: 3000,
      },
    },
  ],
};
