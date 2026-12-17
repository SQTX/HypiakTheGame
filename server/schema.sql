CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  login TEXT UNIQUE NOT NULL,
  pin TEXT NOT NULL,
  display_name TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS login_attempts (
  key TEXT PRIMARY KEY,           -- 'login:<l>' | 'ip:<ip>'
  failed_count INTEGER NOT NULL,
  first_failed_at TEXT,
  locked_until TEXT,
  lock_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS game (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  phase TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS phase_schedule (
  key TEXT PRIMARY KEY,           -- categories_submit, categories_vote, songs_submit, songs_vote, reveal
  at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY,
  author_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'rejected')),
  qualified TEXT CHECK (qualified IN ('auto', 'extra')),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS category_votes (
  voter_id INTEGER NOT NULL REFERENCES users(id),
  category_id INTEGER NOT NULL REFERENCES categories(id),
  points INTEGER NOT NULL CHECK (points IN (0, 1, 3)),
  PRIMARY KEY (voter_id, category_id)
);

CREATE TABLE IF NOT EXISTS tracks (
  spotify_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  artists TEXT NOT NULL,
  album TEXT,
  year INTEGER,
  cover_url TEXT
);

CREATE TABLE IF NOT EXISTS submissions (
  id INTEGER PRIMARY KEY,
  category_id INTEGER NOT NULL REFERENCES categories(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  spotify_id TEXT NOT NULL REFERENCES tracks(spotify_id),
  created_at TEXT NOT NULL,
  slot INTEGER NOT NULL DEFAULT 0,  -- 0..songsPerCategory-1 (kilka piosenek gracza w jednej kategorii)
  UNIQUE (category_id, user_id, slot),
  UNIQUE (category_id, user_id, spotify_id)
);
-- Uwaga: starsze bazy mają submissions bez `slot` — przebudowuje je migracja w server/db.js (ta sama definicja).

CREATE TABLE IF NOT EXISTS song_rankings (
  voter_id INTEGER NOT NULL REFERENCES users(id),
  category_id INTEGER NOT NULL REFERENCES categories(id),
  ranking TEXT NOT NULL,          -- JSON array of spotify_id
  saved_at TEXT NOT NULL,
  PRIMARY KEY (voter_id, category_id)
);

CREATE TABLE IF NOT EXISTS phase_log (
  id INTEGER PRIMARY KEY,
  from_phase TEXT NOT NULL,
  to_phase TEXT NOT NULL,
  by_user_id INTEGER REFERENCES users(id),
  at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,           -- categoriesPerPlayer, songsPerCategory (server/game/settings.js)
  value TEXT NOT NULL
);

-- Kolejna edycja (server/game/edition.js): blokada kategorii po słowach, piosenki inaczej punktowane, archiwum.
CREATE TABLE IF NOT EXISTS blocked_words (
  id INTEGER PRIMARY KEY,
  key TEXT UNIQUE NOT NULL,       -- fold(word)
  word TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS special_songs (
  id INTEGER PRIMARY KEY,
  category_id INTEGER NOT NULL REFERENCES categories(id),
  song_key TEXT NOT NULL,         -- songKey(track): tytuł bez dopisku wydania + pierwszy wykonawca
  multiplier REAL NOT NULL CHECK (multiplier BETWEEN 0 AND 2),
  spotify_id TEXT NOT NULL,
  title TEXT NOT NULL,
  artists TEXT NOT NULL,
  album TEXT,
  year INTEGER,
  cover_url TEXT,
  UNIQUE (category_id, song_key)
);

CREATE TABLE IF NOT EXISTS editions (
  id INTEGER PRIMARY KEY,
  finished_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS past_songs (
  id INTEGER PRIMARY KEY,
  edition_id INTEGER NOT NULL REFERENCES editions(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  place INTEGER NOT NULL,
  points REAL NOT NULL,
  submitters TEXT NOT NULL,       -- nazwy graczy z tamtej gry, po przecinku
  spotify_id TEXT NOT NULL,
  title TEXT NOT NULL,
  artists TEXT NOT NULL,
  album TEXT,
  year INTEGER,
  cover_url TEXT
);
