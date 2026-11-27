# Hypiak The Game — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the 5-phase music-category game (login + PIN, categories → category vote → songs → song ranking → closed) with an admin panel, mock Spotify search, SQLite storage and CSV export.

**Architecture:** Express JSON API + static HTML/CSS/vanilla-JS pages (W1). All game rules (phase checks, scoring, visibility) live on the server in small pure modules (`server/game/*`) that route handlers call. SQLite via built-in `node:sqlite`. Clock is injected so phase deadlines are testable.

**Tech Stack:** Node.js 24, Express 5, `node:sqlite`, `node:test`, SortableJS (npm package, served as ES module), no bundler.

**Spec:** `docs/superpowers/specs/2026-11-27-hypiak-game-design.md` — read it first; D#/S#/B# ids below refer to it.

## Global Constraints

- Node `>=24` (`package.json` engines, `.nvmrc` = 24). No native npm modules.
- Runtime deps only: `express`, `sortablejs`. Remove `socket.io` (S2).
- All UI text in Polish; dates shown in `Europe/Warsaw`.
- Mobile-first layout (S11); every screen usable at 360 px width.
- PIN = exactly 4 digits, stored as string (leading zeros kept), stored in plain text (S3).
- Session cookie `sid`: `HttpOnly`, `SameSite=Lax`, **no** `Secure` (D15 — HTTP only), 30 days.
- A player-facing response must never contain other users' identities, any points totals, or another player's submissions (anti-goal #1, D11).
- Nothing is hard-deleted by admins (B11): categories → `status='rejected'`, users → `active=0`.
- Data file path from env `DB_PATH`, default `data/hypiak.db`; `data/` is git-ignored.

## Review Focus

1. **Player snooping via API** — a player calling any `/api/*` endpoint in any phase gets no `authorId`, no foreign `userId`, no `points`/`total` fields except their own votes. → test in Task 6 and Task 7 (`no leaks` tests).
2. **Request right after a deadline** — a write arriving after `ends_at` but before the 60 s ticker runs must be rejected as wrong phase. → test in Task 3 (`advanceIfDue` runs per request) and Task 6.
3. **Malformed ranking** — order with a missing song, duplicate, foreign id or the voter's own song → 400. → test in Task 7.
4. **Song set changes after a ranking was saved** (admin rejects a category's song via category reject / user deactivated) — removed ids skipped, new ids appended, X recomputed (B11). → test in Task 2.
5. **Polish text and separators in CSV** — names with `;`, `"`, newline, `ąęłóśźż` round-trip in Excel (B8). → test in Task 9.

---

### Task 0: Baseline commit

- [ ] **Step 1:** `git add -A && git commit -m "chore: project scaffold, design spec and plan"` (repo has no commits yet).

### Task 1: Database, app factory, test harness

**Files:**
- Create: `server/db.js`, `server/schema.sql`, `server/app.js`, `test/helpers.js`
- Modify: `server/index.js` (bootstrap only; drop socket.io), `package.json` (engines `>=24`, remove `socket.io`, add `sortablejs`), `.gitignore` (`data/`, `seed-accounts.txt`), `.env.example` (`DB_PATH`, `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`), `public/js/main.js` + `public/index.html` (remove socket code — replaced fully in Task 11)
- Delete: `public/js/game.js`
- Test: `test/health.test.js` (adapt), `test/db.test.js`

**Interfaces:**
- Produces:
  - `openDb(path: string = process.env.DB_PATH ?? 'data/hypiak.db'): DatabaseSync` — creates dir, enables `PRAGMA foreign_keys=ON`, `journal_mode=WAL`, runs `schema.sql` (idempotent `CREATE TABLE IF NOT EXISTS`), inserts the single `game` row (`phase='setup'`) if missing. `':memory:'` allowed.
  - `createApp({ db, music, clock = { now: () => new Date() } }): express.Application` — `trust proxy = 'loopback'`, `express.json()`, `/health`, static `public/`, `/vendor/sortable.esm.js` → `node_modules/sortablejs/modular/sortable.esm.js`, mounts routers added in later tasks, JSON error handler `{ error: code }`.
  - `test/helpers.js`: `startTestApp({ now?: Date }) → { base, db, clock, music, close(), login(login, pin) → cookie string, createUser({ login, pin, displayName?, isAdmin? }) → id }`. `clock.set(date)` changes time.

Schema (tables from spec §7, refined):

```
users(id INTEGER PK, login TEXT UNIQUE NOT NULL, pin TEXT NOT NULL, display_name TEXT NOT NULL,
      is_admin INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL)
sessions(token TEXT PK, user_id INTEGER NOT NULL REFERENCES users, expires_at TEXT NOT NULL)
login_attempts(key TEXT PK, failed_count INTEGER NOT NULL, first_failed_at TEXT, locked_until TEXT)   -- key = 'login:<l>' | 'ip:<ip>'
game(id INTEGER PK CHECK(id=1), phase TEXT NOT NULL, updated_at TEXT NOT NULL)
phase_schedule(key TEXT PK, at TEXT NOT NULL)        -- keys: categories_submit, categories_vote, songs_submit, songs_vote, reveal
categories(id INTEGER PK, author_id INTEGER NOT NULL REFERENCES users, name TEXT NOT NULL, description TEXT,
           status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','rejected')),
           qualified TEXT CHECK(qualified IN ('auto','extra')), created_at TEXT NOT NULL)
category_votes(voter_id, category_id, points INTEGER CHECK(points IN (0,1,3)), PRIMARY KEY(voter_id, category_id))
tracks(spotify_id TEXT PK, title, artists, album, year INTEGER, cover_url)
submissions(id INTEGER PK, category_id, user_id, spotify_id REFERENCES tracks, created_at, UNIQUE(category_id, user_id))
song_rankings(voter_id, category_id, ranking TEXT NOT NULL /* JSON array of spotify_id */, saved_at, PRIMARY KEY(voter_id, category_id))
phase_log(id INTEGER PK, from_phase, to_phase, by_user_id NULL, at)
```

(Plan refinement of spec §7: `status` split into `status` + `qualified`; `phase_schedule` keyed table; `setup` phase added before phase 1 — players see "Gra jeszcze się nie rozpoczęła".)

- [ ] **Step 1: Write failing tests** — `test/db.test.js`: `openDb(':memory:')` twice-run schema is idempotent; `game` row exists with `phase === 'setup'`; inserting `category_votes.points = 2` throws. `test/health.test.js`: rewrite to use `startTestApp()`; `/health` 200, `/` contains `Hypiak The Game`, `/vendor/sortable.esm.js` 200.
- [ ] **Step 2:** `npm test` → FAIL (modules missing).
- [ ] **Step 3:** `npm uninstall socket.io && npm install sortablejs`; implement `db.js`, `schema.sql`, `app.js`, `helpers.js`; `index.js` = `openDb()` + `createMusicProvider` placeholder (`null` until Task 5) + `createApp` + listen + graceful shutdown + `setInterval(() => advanceIfDue(db, new Date()), 60_000)` (wired in Task 3).
- [ ] **Step 4:** `npm test` → PASS.
- [ ] **Step 5:** Commit `feat: sqlite storage and app factory, drop socket.io`.

### Task 2: Scoring (pure functions)

**Files:** Create `server/game/scoring.js`; Test `test/scoring.test.js`

**Interfaces — Produces:**
- `rankPoints(x: number): number[]` — length `x`; index 0 = `x + 2`, index i ≥ 1 = `x − i` (D8). `x = 0 → []`.
- `normalizeRanking(saved: string[], eligible: string[]): string[]` — keep saved ids present in `eligible` in saved order, then append eligible ids missing from saved, sorted by id (B11).
- `scoreCategory({ songs: { spotifyId, submitters: number[] }[], rankings: { voterId, order: string[] }[] }) → { spotifyId, submitters, points, pointsPerSubmitter }[]` sorted by `points` desc then `spotifyId`. For each ranking: eligible = songs where `!submitters.includes(voterId)` (S4); order = `normalizeRanking`; X = eligible.length (S6); add `rankPoints(X)[i]`. `pointsPerSubmitter = points / submitters.length` (D7, S7, S8).
- `playerTotals(categoryResults: ReturnType<scoreCategory>[]) → { userId, points }[]` desc.
- `qualifyCategories(categories: { id, authorId }[], votes: { categoryId, points }[]) → { id, authorId, total, threes, ones, qualification: 'auto' | 'tie' | null }[]` — per author best by `total`, then `threes` (S5); still tied → all tied get `'tie'`; a lone best with total 0 is still `'auto'` (D5).
- `seededShuffle<T>(items: T[], seed: string): T[]` — deterministic (e.g. mulberry32 over a string hash), does not mutate input (B7).

- [ ] **Step 1: Failing tests:**
  - `rankPoints(8)` → `[10,7,6,5,4,3,2,1]`; `rankPoints(1)` → `[3]`; `rankPoints(2)` → `[4,1]`; `rankPoints(0)` → `[]`.
  - `scoreCategory`: 3 songs A(u1), B(u2), C(u3, u4 duplicate); voter u1 order [C,B] → X=2 → C+4, B+1; voter u3 order [A,B] (C excluded as own) → A+4, B+1; result C.points=4, C.pointsPerSubmitter=2.
  - Review Focus 4: saved `[A,B,C]`, eligible `[B,C,D]` → `normalizeRanking` = `[B,C,D]`; scored with X=3.
  - `playerTotals` sums `pointsPerSubmitter` across categories, u3 and u4 each get 2 from C.
  - `qualifyCategories`: author 1 has cats with totals 5 and 5, threes 1 and 0 → first `'auto'`, second `null`; author 2 totals 3/3 threes 1/1 → both `'tie'`; author 3 single cat total 0 → `'auto'`.
  - `seededShuffle([1..10],'a')` equals itself on re-run, differs from `'b'`, input untouched.
- [ ] **Step 2:** `node --test test/scoring.test.js` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** → PASS.
- [ ] **Step 5:** Commit `feat: scoring and qualification rules`.

### Task 3: Phase state machine and schedule

**Files:** Create `server/game/phases.js`; Test `test/phases.test.js`

**Interfaces — Produces:**
- `PHASES = ['setup','categories_submit','categories_vote','categories_select','songs_submit','songs_vote','closed']`
- `SCHEDULE_KEYS = ['categories_submit','categories_vote','songs_submit','songs_vote','reveal']`
- `getGame(db) → { phase, schedule: Record<key, string /*ISO*/ | null> }`
- `setPhase(db, phase, { byUserId = null, now }) → void` — writes `game` + `phase_log`.
- `advanceIfDue(db, now: Date) → string /* phase after */` — loop: if phase ∈ {categories_submit, categories_vote, songs_submit, songs_vote} and `schedule[phase] <= now` → next phase, except `categories_vote → categories_select` (never auto past `categories_select`), `songs_vote → closed`. Logged with `byUserId=null`.
- `validateSchedule(schedule) → string | null` — error code `'schedule_order'` unless all present keys strictly increase in `SCHEDULE_KEYS` order.
- `setSchedule(db, partial) → void` — merge, validate, throw `HttpError(400,'schedule_order')`.
- `defaultSchedule(start: Date) → Record<key, ISO>` — each key +7 days after the previous (D14 hint); `reveal` = songs_vote + 7 days.
- `requirePhase(...phases)` Express middleware — calls `advanceIfDue(db, clock.now())` first, then 409 `{ error: 'wrong_phase', phase }` if not allowed. `HttpError(status, code)` class exported from `server/http-error.js`.

- [ ] **Step 1: Failing tests:** auto chain — phase `categories_submit` with both `categories_submit` and `categories_vote` deadlines in the past → `advanceIfDue` returns `'categories_select'` and stops; `songs_vote` past → `'closed'`; `setup` never auto-advances; `validateSchedule` rejects `songs_submit` earlier than `categories_vote`; Review Focus 2: with `startTestApp`, clock set 1 s after `categories_submit` deadline, a request through a dummy route guarded by `requirePhase('categories_submit')` → 409.
- [ ] **Step 2:** FAIL. **Step 3:** Implement; wire ticker in `server/index.js`. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: phase state machine with deadlines`.

### Task 4: Auth — login, sessions, lockout, create-admin

**Files:** Create `server/auth.js`, `server/routes/auth.js`, `scripts/create-admin.js`; Modify `package.json` (`"create-admin": "node --env-file-if-exists=.env scripts/create-admin.js"`); Test `test/auth.test.js`

**Interfaces — Produces:**
- `POST /api/login { login, pin }` → 200 `{ user }` + `Set-Cookie: sid=…`; login normalized `trim().toLowerCase()`; 401 `{error:'bad_credentials'}`; 423 `{error:'locked', until}`.
- `POST /api/logout` → 204.
- `GET /api/me` → `{ user }` (401 `unauthenticated` without valid session).
- Lockout (B9): key `login:<login>` 5 failures → `locked_until = now + 15 min`; key `ip:<ip>` 30 failures within 15 min → locked 15 min. Success resets the login key.
- `loadUser` middleware (sets `req.user = { id, login, displayName, isAdmin }` or null; inactive users → null and session deleted), `requireUser`, `requireAdmin` (403 `forbidden`).
- `generatePin(): string` — 4 random digits via `crypto.randomInt`.
- `createUser(db, { login, displayName, pin?, isAdmin? }) → { id, pin }` (400 `login_taken`, `bad_pin`).
- `scripts/create-admin.js <login> [displayName]` — prints `Login: … PIN: ….`

- [ ] **Step 1: Failing tests:** login with `pin: '0042'` works and cookie has no `Secure`; wrong PIN ×5 → 6th attempt with correct PIN → 423; after clock +15 min → 200; deactivated user's existing cookie → `/api/me` 401; `requireAdmin` mounted on a test-only route in the test file → non-admin 403, admin 200.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: login with PIN, sessions and lockout`.

### Task 5: Music provider (mock + Spotify) and search

**Files:** Create `server/music/index.js`, `server/music/mock.js`, `server/music/mock-tracks.js`, `server/music/spotify.js`, `server/routes/music.js`; Test `test/music.test.js`

**Interfaces — Produces:**
- Track shape: `{ spotifyId, title, artists: string, album, year: number|null, coverUrl: string|null }`.
- `createMusicProvider(env = process.env) → { name: 'mock'|'spotify', search(q: string): Promise<Track[]>, getTrack(id: string): Promise<Track|null> }` — Spotify when both `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET` set.
- Mock: ~60 tracks (`mock-` prefixed ids, lorem-style titles/artists, `coverUrl` = `null`); case-insensitive substring on title/artists; max 10.
- Spotify: Client Credentials token (`POST https://accounts.spotify.com/api/token`) cached until `expires_in − 60 s`; `GET /v1/search?type=track&market=PL&limit=10&q=`; `GET /v1/tracks/{id}`; maps smallest image ≥ 64 px to `coverUrl`; `fetch` injectable for tests.
- `GET /api/music/search?q=` — `requireUser`, `requirePhase('songs_submit')`, `q` trimmed length 2–100 else 400; returns `{ tracks }`.

- [ ] **Step 1: Failing tests:** mock search `'lorem'` returns ≤10 tracks with Track shape; `getTrack('nope')` → null; Spotify provider with fake `fetch` requests token once for two searches and maps a sample payload; endpoint → 409 outside `songs_submit`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement; wire into `server/index.js`. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: music search with mock and Spotify providers`.

### Task 6: Player API — state, phase 1, phase 2

**Files:** Create `server/routes/player.js`; Test `test/player-categories.test.js`

**Interfaces — Produces:**
- `GET /api/state` → `{ user, phase, endsAt /* schedule[phase] or null */, revealAt /* only when phase==='closed' */, serverNow, progress }` — `progress` per phase: own counts only (e.g. `{ categories: 2 }`, `{ voted: 14, total: 20 }`, `{ songs: 3, total: 12 }`, `{ ranked: 5, total: 12 }`).
- Phase 1 (`categories_submit`): `GET /api/categories/mine` → `{ categories: { id, name, description }[] }` (own, active). `PUT /api/categories/mine { categories: { id?, name, description? }[] }` — ≤3 items (D4), name 1–80 chars, description ≤200; replaces the player's own set (own rows not in payload are hard-deleted — no votes exist yet in this phase).
- Phase 2 (`categories_vote`): `GET /api/category-votes` → `{ categories: { id, name, description, myPoints }[] }` — active, not own (S4), sorted by `seededShuffle(…, 'cv:'+userId)` (anonymous, B4). `PUT /api/category-votes/:id { points: 0|1|3 }` → 204; 400 for own/rejected/unknown/invalid points.
- `categories_select`, `setup`, `closed`: only `/api/state` works; others 409.

- [ ] **Step 1: Failing tests:** 4 items → 400; edit keeps ids; vote on own category → 400; `points: 2` → 400; Review Focus 1 (`no leaks`): JSON of every player response in phases 1–2 contains no `authorId`, `author`, `total`, `login` of another user; `/api/state` in `closed` has `revealAt` and nothing else game-related.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: player API for categories phases`.

### Task 7: Player API — phase 3, phase 4

**Files:** Modify `server/routes/player.js`; Create `server/game/songs.js`; Test `test/player-songs.test.js`

**Interfaces:**
- Consumes: `scoring.normalizeRanking`, `scoring.seededShuffle`, music `getTrack`.
- Produces (`server/game/songs.js`):
  - `qualifiedCategories(db) → { id, name, description }[]` — `status='active' AND qualified IS NOT NULL`.
  - `songsForCategory(db, categoryId) → { spotifyId, submitters: number[], track }[]` — grouped by `spotify_id` (D7).
  - `eligibleFor(songs, userId) → songs` — excludes songs where user is a submitter.
- Phase 3 (`songs_submit`): `GET /api/songs/mine` → `{ categories: { id, name, description, track: Track|null }[] }`. `PUT /api/songs/:categoryId { spotifyId }` → upserts `tracks` from `music.getTrack` (400 `unknown_track` if null) and own `submissions` row → 200 `{ track }`. Never returns others' picks (B6).
- Phase 4 (`songs_vote`): `GET /api/rankings` → `{ categories: { id, name, saved: boolean, songs: Track[] /* order: normalized saved or seededShuffle(eligible,'r:'+userId+':'+catId) */ }[] }`. `PUT /api/rankings/:categoryId { order: string[] }` → 204; 400 `bad_ranking` unless `order` is an exact permutation of eligible ids.

- [ ] **Step 1: Failing tests:** two players pick the same track in one category → phase 4 list for a third player shows it once; player's own (shared) song absent from their list; Review Focus 3 — order missing an id / duplicated id / foreign id / own id → 400 each; valid order → 204 and `GET` returns `saved: true` in that order; `no leaks` for phase 3–4 responses (no `submitters`, no `points`).
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: player API for songs phases`.

### Task 8: Admin API — users, game control, progress

**Files:** Create `server/routes/admin.js`; Test `test/admin-game.test.js`

**Interfaces — Produces** (all under `requireAdmin`):
- `GET /api/admin/users` → `{ users: { id, login, displayName, pin, isAdmin, active }[] }` (S3).
- `POST /api/admin/users { login, displayName, pin?, isAdmin? }` → `{ id, pin }` (random PIN if absent).
- `PATCH /api/admin/users/:id { displayName?, pin?, isAdmin?, active? }` — deactivate deletes sessions (B11). Admin cannot deactivate or un-admin themself (400 `self`).
- `GET /api/admin/game` → `{ phase, schedule, defaults: defaultSchedule(now) }`.
- `PUT /api/admin/game/schedule { categories_submit?, …, reveal? }` → 204 / 400 `schedule_order`.
- `POST /api/admin/game/phase { phase }` → manual set to any phase (S1; going back keeps data, B11); `songs_submit` only via confirm endpoint in Task 9 (400 `use_confirm`) unless coming back from a later phase.
- `GET /api/admin/progress` → `{ phase, players: { id, displayName, categories, categoryVotes, songs, rankings }[], totals }` (B2).

- [ ] **Step 1: Failing tests:** create user returns 4-digit pin; duplicate login → 400; deactivate self → 400; schedule out of order → 400; manual phase back from `songs_vote` to `songs_submit` keeps saved rankings rows; progress counts match seeded actions.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: admin API for users and game control`.

### Task 9: Admin API — categories, songs, results, CSV

**Files:** Modify `server/routes/admin.js`; Create `server/game/results.js`, `server/csv.js`; Test `test/admin-results.test.js`, `test/csv.test.js`

**Interfaces:**
- Consumes: `qualifyCategories`, `scoreCategory`, `playerTotals`, `songsForCategory`.
- Produces:
  - `GET /api/admin/categories` → all categories with `author`, `status`, `qualified`; plus `total/threes/ones/qualification` **only** when phase ∈ {categories_select, songs_submit, songs_vote, closed} (D13).
  - `PATCH /api/admin/categories/:id { name?, description? }`; `DELETE /api/admin/categories/:id` → `status='rejected'` (B11).
  - `POST /api/admin/categories/confirm { extraIds: number[], tieWinners: number[], songsSubmitEndsAt?: ISO }` — only in `categories_select`; sets `qualified='auto'` for computed `'auto'` + `tieWinners` (400 `tie_unresolved` if an author with `'tie'` has no winner, or more than one), `'extra'` for `extraIds` (must be active, non-qualified); requires `schedule.songs_submit > now + 1h` after applying `songsSubmitEndsAt` (400 `needs_new_deadline`); then `setPhase('songs_submit')`.
  - `GET /api/admin/songs` → per qualified category: `{ category, songs: { track, submitters: displayName[] }[] }`.
  - `computeResults(db) → { categories: { id, name, songs: { track, submitters, points, pointsPerSubmitter }[] }[], players: { userId, displayName, points }[], voted: { userId, displayName, done: boolean }[] }`.
  - `GET /api/admin/results` → in `songs_vote`: if requesting admin has not saved a ranking in every qualified category where they have ≥1 eligible song → `{ locked: true, voted }` (D13); otherwise full `computeResults`. Before `songs_vote`: `{ locked: true, voted: [] }`.
  - `toCsv(rows: object[], columns: { key, header }[]) → string` — `﻿` BOM, `;` separator, CRLF, quote fields containing `;` `"` CR LF, double inner quotes (B8).
  - `GET /api/admin/export/:kind.csv`, kind ∈ `categories | songs | players | category-votes | song-rankings`; `Content-Type: text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="hypiak-<kind>.csv"`.

- [ ] **Step 1: Failing tests:** in `categories_vote` admin categories response has no `total`; in `categories_select` it has; confirm without resolving a tie → 400; confirm with past `songs_submit` and no new date → 400; with date → phase `songs_submit` and `qualified` set; admin who has not ranked sees `locked: true`, after ranking all sees results with duplicate song split (`pointsPerSubmitter`); Review Focus 5 — `toCsv` on `Zażółć; "gęślą"\njaźń` produces a single quoted field and BOM prefix.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: admin categories, results and CSV export`.

### Task 10: Seed script

**Files:** Create `scripts/seed.js`; Modify `package.json` (`"seed": "node --env-file-if-exists=.env scripts/seed.js"`)

**Interfaces:** `npm run seed -- [--phase=<PHASES item>] [--db=path]` — refuses if `NODE_ENV=production`; wipes and recreates DB; creates admin `admin` + players `gracz1`…`gracz10` (random PINs, written to console and `seed-accounts.txt`; admin also plays per D13); sets `defaultSchedule(now − offset)` so the requested phase is current; fills data for all phases before the target (lorem categories, random 0/1/3 votes, qualification confirm with 2 extras, mock-track submissions incl. one duplicate per category, rankings for ~70 % of players).

- [ ] **Step 1:** Implement.
- [ ] **Step 2:** Verify: for each phase run `npm run seed -- --phase=<p> --db=/tmp/x.db` then `node -e` query → `game.phase === <p>`; for `closed`, `computeResults` returns non-empty players.
- [ ] **Step 3:** Commit `feat: seed script with phase fast-forward`.

### Task 11: Frontend — shared, login, player phases 1/2/2a/5

**Files:**
- Create: `public/login.html`, `public/js/api.js`, `public/js/ui.js`, `public/js/player/app.js`, `public/js/player/phase-categories.js`, `public/js/player/phase-category-vote.js`, `public/js/player/phase-waiting.js`
- Replace: `public/index.html`, `public/css/style.css`; Delete `public/js/main.js`

**Interfaces — Produces:**
- `api.js`: `api(method, path, body?) → Promise<any>` — JSON, `credentials: 'same-origin'`, 401 → redirect `/login.html`, throws `ApiError { status, code }`.
- `ui.js`: `h(tag, props, ...children)` element helper; `formatDate(iso)` (pl-PL, Europe/Warsaw); `countdown(el, iso)`; `toast(msg)`; Polish phase labels `PHASE_LABELS`.
- `player/app.js`: loads `/api/state`, renders header (name, phase label, countdown to `endsAt`, link „Panel admina” if `isAdmin`, „Wyloguj”), then mounts the view for `phase`: `setup`/`categories_select` → waiting text, `closed` → big countdown to `revealAt`, then „Wyniki ogłoszone” (S10).
- Phase 1: three name+description fields, „Zapisz”. Phase 2: list of cards with segmented control 0/1/3 saving on tap, counter „Oceniono X z Y”.
- Login: login field + PIN field `inputmode="numeric" pattern="\d{4}" maxlength=4`; error messages for 401/423.

- [ ] **Step 1:** Implement.
- [ ] **Step 2:** Verify in browser (preview `hypiak-dev`, viewport mobile 375×812) after `npm run seed -- --phase=categories_submit` and `--phase=categories_vote`, `--phase=categories_select`, `--phase=closed`: login as `gracz1`, each screen renders, saves persist after reload, no horizontal scroll; Network tab shows no foreign data.
- [ ] **Step 3:** Commit `feat: player UI for login and category phases`.

### Task 12: Frontend — player phases 3 and 4

**Files:** Create `public/js/player/phase-songs.js`, `public/js/player/phase-ranking.js`

**Interfaces:** Consumes `/api/songs/mine`, `/api/music/search`, `/api/rankings`; `import Sortable from '/vendor/sortable.esm.js'`.
- Phase 3: per category card; search input (debounce 300 ms, min 2 chars) → result rows (cover or placeholder, title, artists, year) → tap selects → card shows chosen track with „Zmień”.
- Phase 4: per category accordion with „zapisano / do zrobienia” badge; list with drag handle (`handle: '.drag'`, `animation: 150`, touch-friendly), position number and points hint from a client copy of `rankPoints` formula; „Zapisz ranking”.

- [ ] **Step 1:** Implement.
- [ ] **Step 2:** Verify in browser (mobile viewport) with `--phase=songs_submit` and `--phase=songs_vote`: search returns mock tracks, selection persists; drag reorders by touch-emulated drag, save → reload keeps order; own song absent.
- [ ] **Step 3:** Commit `feat: player UI for song submission and ranking`.

### Task 13: Frontend — admin panel

**Files:** Create `public/admin.html`, `public/js/admin/app.js`, `public/js/admin/users.js`, `public/js/admin/game.js`, `public/js/admin/progress.js`, `public/js/admin/categories.js`, `public/js/admin/songs.js`, `public/js/admin/results.js`

**Interfaces:** Consumes all `/api/admin/*` from Tasks 8–9. Tabs: Gracze · Gra · Postęp · Kategorie · Piosenki · Wyniki · Eksport. Non-admin → redirect `/`.
- Gra: phase + manual switch (confirm dialog), schedule form with `datetime-local` per key and „Wypełnij co 7 dni” using `defaults`.
- Kategorie: list with edit/remove; in `categories_select` table with totals, `auto`/`tie` badges, radio per tied author, checkboxes for extras, date for phase 3 if needed, „Zatwierdź i uruchom fazę 3”.
- Wyniki: locked notice with who voted, else per-category tables + player ranking; Eksport: five download links.

- [ ] **Step 1:** Implement.
- [ ] **Step 2:** Verify in browser as `admin` across seeded phases: create user and log in with its PIN in a private tab; schedule validation error shows; confirm flow starts phase 3; results locked until admin ranks; CSV opens with Polish characters.
- [ ] **Step 3:** Commit `feat: admin panel UI`.

### Task 14: Deployment and docs

**Files:** Modify `ecosystem.config.cjs` (`DB_PATH: '/var/www/hypiak/data/hypiak.db'`), `deploy/setup-vps.sh` (`install -d -m 700 -o $APP_USER $APP_DIR/data`; final message: `DOMAIN` may be the server IP, how to run `create-admin`; certbot only with a domain), `deploy/post-receive` (unchanged logic, verify `data/` survives `checkout -f`), `README.md` (game overview, seed, create-admin, Spotify keys, backup = copy `data/hypiak.db`), `.claude/launch.json` (unchanged).

- [ ] **Step 1:** Edit files.
- [ ] **Step 2:** Verify: `bash -n deploy/*.sh deploy/post-receive`; `npm test` all PASS; `NODE_ENV=production npm start` with temp `DB_PATH` serves `/health`.
- [ ] **Step 3:** Commit `chore: deployment config for sqlite game`.
