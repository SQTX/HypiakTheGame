// Konfiguracja PM2 (produkcja na VPS).
// Jedna instancja: SQLite (jeden zapis naraz) + scheduler w procesie (ticker) — bez trybu cluster.
const path = require('node:path');

module.exports = {
  apps: [
    {
      name: 'hypiak',
      script: 'server/index.js',
      node_args: '--no-warnings=ExperimentalWarning --env-file-if-exists=.env',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_memory_restart: '300M',
      time: true,
      env: {
        NODE_ENV: 'production',
        HOST: '127.0.0.1',
        PORT: 3000,
        DB_PATH: path.join(__dirname, 'data', 'hypiak.db'),
      },
    },
  ],
};
