// Seed: czyści bazę i wypełnia ją przykładowymi danymi do wybranej fazy gry (tylko dev).
// Użycie: npm run seed -- [--phase=<faza>] [--db=<ścieżka>] [--categories=<1-10>] [--songs=<1-5>] [--gala=<sekundy>]
//   --gala=<sekundy> — tylko z --phase=closed: gala wyników zaczyna się po tylu sekundach (domyślnie za 3 dni).
//   --categories — kategorii na gracza (categoriesPerPlayer), --songs — piosenek na kategorię (songsPerCategory).
import { closeSync, existsSync, openSync, readSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createUser } from '../server/auth.js';
import { inTransaction, openDb } from '../server/db.js';
import { PHASES, getGame, setPhase, setSchedule } from '../server/game/phases.js';
import { computeResults } from '../server/game/results.js';
import { LIMITS, getSettings, setSettings } from '../server/game/settings.js';
import { qualifyCategories, seededShuffle } from '../server/game/scoring.js';
import { eligibleFor, qualifiedCategories, songsForCategory } from '../server/game/songs.js';
import { MOCK_TRACKS } from '../server/music/mock-tracks.js';

const DAY_MS = 86_400_000;
const SEED = 'hypiak-seed-v1';
const SCHEDULE_PHASE = { categories_submit: 1, categories_vote: 2, songs_submit: 4, songs_vote: 5 };

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => a.match(/^--([^=]+)=(.*)$/)?.slice(1, 3) ?? [a.replace(/^--/, ''), '']),
);

if (process.env.NODE_ENV === 'production') {
  console.error('Seed jest wyłączony w środowisku produkcyjnym (NODE_ENV=production) — nic nie zrobiono.');
  process.exit(1);
}
const target = args.phase ?? 'categories_submit';
if (!PHASES.includes(target)) {
  console.error(`Nieznana faza "${target}". Dostępne fazy: ${PHASES.join(', ')}`);
  process.exit(1);
}
const level = PHASES.indexOf(target);

// --categories / --songs sprawdzamy przed usunięciem starej bazy.
const SETTING_ARGS = { categories: 'categoriesPerPlayer', songs: 'songsPerCategory' };
const settingArgs = {};
for (const [arg, key] of Object.entries(SETTING_ARGS)) {
  if (!(arg in args)) continue;
  const value = /^\d+$/.test(args[arg]) ? Number(args[arg]) : NaN;
  const [min, max] = LIMITS[key];
  if (!(value >= min && value <= max)) {
    console.error(`--${arg}: podaj liczbę od ${min} do ${max}.`);
    process.exit(1);
  }
  settingArgs[key] = value;
}

if ('gala' in args && (target !== 'closed' || !/^\d+$/.test(args.gala))) {
  console.error('--gala: podaj liczbę sekund do startu gali; działa tylko z --phase=closed.');
  process.exit(1);
}
const galaDelayMs = 'gala' in args ? Number(args.gala) * 1000 : 3 * DAY_MS;

if ('db' in args && !args.db) {
  console.error('Podaj ścieżkę do bazy: --db=<ścieżka>.');
  process.exit(1);
}
const dbPath = args.db ?? process.env.DB_PATH ?? 'data/hypiak.db';

function isSqliteFile(path) {
  const buf = Buffer.alloc(16);
  const fd = openSync(path, 'r');
  try {
    return readSync(fd, buf, 0, 16, 0) === 16 && buf.equals(Buffer.from('SQLite format 3\0'));
  } finally {
    closeSync(fd);
  }
}

function hasSeedMarker(path) {
  try {
    const old = new DatabaseSync(path, { readOnly: true });
    try {
      return !!old.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'seed_marker'").get();
    } finally {
      old.close();
    }
  } catch {
    return false;
  }
}

if (dbPath !== ':memory:' && existsSync(dbPath)) {
  if (!isSqliteFile(dbPath)) {
    console.error(`Plik ${dbPath} nie jest bazą SQLite — nic nie zrobiono.`);
    process.exit(1);
  }
  if (!hasSeedMarker(dbPath) && !('force' in args)) {
    console.error(`Baza ${dbPath} wygląda na prawdziwe dane gry (brak znacznika seed) — nic nie zrobiono. Jeśli naprawdę chcesz ją wyczyścić, użyj --force.`);
    process.exit(1);
  }
  for (const suffix of ['', '-wal', '-shm']) {
    if (existsSync(dbPath + suffix)) rmSync(dbPath + suffix);
  }
}
const db = openDb(dbPath);
const now = new Date();

// Zasady gry: baza jest świeża (faza setup), więc można je ustawić przed resztą danych.
setSettings(db, settingArgs);
const { categoriesPerPlayer: perPlayer, songsPerCategory: perCategory } = getSettings(db);
const iso = (d) => new Date(d).toISOString();

function buildSchedule() {
  if (target === 'setup') {
    return Object.fromEntries(Object.keys(SCHEDULE_PHASE).concat('reveal').map((k, i) => [k, iso(now.getTime() + 7 * DAY_MS * (i + 1))]));
  }
  const keys = Object.keys(SCHEDULE_PHASE);
  const past = keys.filter((k) => SCHEDULE_PHASE[k] < level);
  const future = keys.filter((k) => SCHEDULE_PHASE[k] >= level);
  const schedule = {};
  past.forEach((k, i) => (schedule[k] = iso(now.getTime() - 7 * DAY_MS * (past.length - i))));
  future.forEach((k, i) => (schedule[k] = iso(now.getTime() + 3 * DAY_MS + 7 * DAY_MS * i)));
  schedule.reveal = target === 'closed' ? iso(now.getTime() + galaDelayMs) : iso(Date.parse(schedule.songs_vote) + 7 * DAY_MS);
  return schedule;
}

// Konta: admin też gra (D13). Stałe PIN-y testowe — ponowne seedowanie ich nie zmienia
// (to tylko baza deweloperska; seed odmawia pracy na produkcji). admin 0000, graczN: N powtórzone do 4 cyfr.
const devPin = (n) => String(n).repeat(4).slice(0, 4);
const accounts = [{ login: 'admin', displayName: 'Admin', isAdmin: true, pin: '0000' }];
for (let i = 1; i <= 10; i++) accounts.push({ login: `gracz${i}`, displayName: `Gracz ${i}`, isAdmin: false, pin: devPin(i) });
for (const a of accounts) {
  const { id, pin } = createUser(db, a, now);
  a.id = id;
  a.pin = pin;
}
const users = accounts.map((a) => a.id);
const adminId = users[0];
const share = (list, n = 0.7) => list.slice(0, Math.round(list.length * n));

const LOREM = ['Lorem na lato', 'Ipsum do auta', 'Dolor na imprezę', 'Sit amet w deszczu', 'Consectetur po północy', 'Adipiscing na rower', 'Elit dla babci', 'Tempor w pociągu', 'Magna na plażę', 'Aliqua pod prysznic', 'Veniam na siłownię'];
const DESC = ['Ut enim ad minim veniam.', 'Quis nostrud exercitation.', null];

inTransaction(db, () => {
  setSchedule(db, buildSchedule());

  // Kategorie: categoriesPerPlayer na gracza (przy categories_submit tylko ~6 graczy).
  if (level >= 1) {
    const authors = level === 1 ? users.slice(0, 6) : users;
    const ins = db.prepare('INSERT INTO categories (author_id, name, description, created_at) VALUES (?, ?, ?, ?)');
    authors.forEach((uid, ui) => {
      for (let k = 0; k < perPlayer; k++) {
        ins.run(uid, `${LOREM[(ui + k * 4) % LOREM.length]} #${ui * perPlayer + k + 1}`, DESC[(ui + k) % DESC.length], iso(now.getTime() - 20 * DAY_MS));
      }
    });
  }

  // Głosy na kategorie: 0/1/3 na każdą cudzą (przy categories_vote ~70 % graczy).
  if (level >= 2) {
    const voters = level === 2 ? share(users) : users;
    const cats = db.prepare("SELECT id, author_id FROM categories WHERE status = 'active'").all();
    const ins = db.prepare('INSERT INTO category_votes (voter_id, category_id, points) VALUES (?, ?, ?)');
    for (const v of voters) {
      for (const c of cats) if (c.author_id !== v) ins.run(v, c.id, seededShuffle([0, 1, 3], `${SEED}-vote-${v}-${c.id}`)[0]);
    }
  }

  // Kwalifikacja (od categories_select w górę; sama categories_select zostaje bez — admin potwierdza w UI).
  if (level >= 4) {
    const cats = db.prepare("SELECT id, author_id AS authorId FROM categories WHERE status = 'active'").all();
    const votes = db.prepare('SELECT category_id AS categoryId, points FROM category_votes').all();
    const rows = qualifyCategories(cats, votes);
    const mark = db.prepare('UPDATE categories SET qualified = ? WHERE id = ?');
    const chosen = new Set();
    const byAuthor = new Map();
    for (const r of rows) {
      if (r.qualification === 'auto') chosen.add(r.id);
      if (r.qualification === 'tie') {
        const cur = byAuthor.get(r.authorId);
        if (cur === undefined || r.id < cur) byAuthor.set(r.authorId, r.id);
      }
    }
    for (const id of byAuthor.values()) chosen.add(id);
    for (const id of chosen) mark.run('auto', id);
    rows
      .filter((r) => !chosen.has(r.id))
      .sort((a, b) => b.total - a.total || b.threes - a.threes || a.id - b.id)
      .slice(0, 2)
      .forEach((r) => mark.run('extra', r.id));

    // Zgłoszenia piosenek: songsPerCategory utworów na gracza w kategorii, w każdej dokładnie jeden duplikat.
    // 11 graczy × 5 slotów = 55 ≤ 60 utworów mock, więc poza tym jednym duplikatem wszystkie są różne.
    {
      const submitters = level === 4 ? share(users) : users;
      const insTrack = db.prepare('INSERT OR IGNORE INTO tracks (spotify_id, title, artists, album, year, cover_url) VALUES (?, ?, ?, ?, ?, ?)');
      const insSub = db.prepare('INSERT INTO submissions (category_id, user_id, spotify_id, created_at, slot) VALUES (?, ?, ?, ?, ?)');
      for (const cat of qualifiedCategories(db)) {
        const picks = seededShuffle(MOCK_TRACKS, `${SEED}-songs-${cat.id}`).slice(0, submitters.length * perCategory);
        picks[perCategory] = picks[0]; // admin i gracz1 wybierają ten sam utwór w swoim pierwszym slocie
        submitters.forEach((uid, i) => {
          for (let slot = 0; slot < perCategory; slot++) {
            const t = picks[i * perCategory + slot];
            insTrack.run(t.spotifyId, t.title, t.artists, t.album, t.year, t.coverUrl);
            insSub.run(cat.id, uid, t.spotifyId, iso(now.getTime() - 2 * DAY_MS), slot);
          }
        });
      }
    }
  }

  // Rankingi: przy songs_vote ~70 % graczy bez admina (wyniki zablokowane), przy closed wszyscy.
  if (level >= 5) {
    const voters = level === 5 ? share(users.slice(1)) : users;
    const ins = db.prepare('INSERT INTO song_rankings (voter_id, category_id, ranking, saved_at) VALUES (?, ?, ?, ?)');
    for (const cat of qualifiedCategories(db)) {
      const songs = songsForCategory(db, cat.id);
      for (const v of voters) {
        const ids = eligibleFor(songs, v).map((s) => s.spotifyId);
        if (ids.length === 0) continue;
        ins.run(v, cat.id, JSON.stringify(seededShuffle(ids, `${SEED}-rank-${v}-${cat.id}`)), iso(now));
      }
    }
  }

  setPhase(db, target, { now });
  db.exec('CREATE TABLE seed_marker (created_at TEXT)');
  db.prepare('INSERT INTO seed_marker (created_at) VALUES (?)').run(now.toISOString());
});

const table = accounts.map((a) => `${a.login} ${a.pin}`).join('\n');
// Domyślna baza -> seed-accounts.txt w korzeniu repo; własna --db -> plik obok tej bazy (nie nadpisujemy cudzych kont).
const isDefaultDb = !('db' in args) && !process.env.DB_PATH;
const accountsFile = isDefaultDb
  ? fileURLToPath(new URL('../seed-accounts.txt', import.meta.url))
  : `${dbPath}.accounts.txt`;
if (dbPath !== ':memory:') writeFileSync(accountsFile, `${table}\n`);
console.log(`Konta testowe${dbPath !== ':memory:' ? ` (zapisane też w ${accountsFile})` : ''}:`);
console.table(accounts.map((a) => ({ login: a.login, nazwa: a.displayName, PIN: a.pin })));
console.log(`Faza: ${getGame(db).phase}; kategorii na gracza: ${perPlayer}, piosenek na kategorię: ${perCategory}`);
if (target === 'closed') {
  console.log('Top 3:');
  computeResults(db).players.slice(0, 3).forEach((p, i) => console.log(`  ${i + 1}. ${p.displayName} — ${p.points.toFixed(2)}`));
}
db.close();
