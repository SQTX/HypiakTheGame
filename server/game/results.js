// Wyniki (admin only): punktacja kategorii, sumy graczy, status głosowania. Czyste zapytania DB, bez Express.
import { normalizeRanking, playerTotals, rankPoints, scoreCategory } from './scoring.js';
import { multiplierLookup } from './edition.js';
import { eligibleFor, qualifiedCategories, songsForCategory } from './songs.js';

const loadUsers = (db) => new Map(db.prepare('SELECT id, login, display_name, active FROM users ORDER BY id').all().map((u) => [u.id, u]));

// Rankingi WSZYSTKICH głosujących, także zdezaktywowanych (B11).
const rankingsFor = (db, categoryId) =>
  db
    .prepare('SELECT voter_id, ranking FROM song_rankings WHERE category_id = ? ORDER BY voter_id')
    .all(categoryId)
    .map((r) => ({ voterId: r.voter_id, order: JSON.parse(r.ranking) }));

const cents = (x) => Math.round(x * 100);

export function computeResults(db) {
  const users = loadUsers(db);
  const name = (id) => users.get(id).display_name;
  const cats = qualifiedCategories(db);
  const scored = [];
  const categories = cats.map((c) => {
    const multiplierOf = multiplierLookup(db, c.id);
    const songs = songsForCategory(db, c.id).map((s) => ({ ...s, multiplier: multiplierOf(s.track) }));
    const byId = new Map(songs.map((s) => [s.spotifyId, s]));
    const result = scoreCategory({ songs, rankings: rankingsFor(db, c.id) });
    scored.push(result);
    return {
      id: c.id,
      name: c.name,
      songs: result.map((s) => ({
        track: byId.get(s.spotifyId).track,
        submitters: s.submitters.map((id) => ({ id, displayName: name(id) })),
        basePoints: s.basePoints,
        multiplier: s.multiplier,
        points: s.points,
        pointsPerSubmitter: s.pointsPerSubmitter,
      })),
    };
  });
  // Sumy ułamkowe porównujemy po zaokrągleniu do 2 miejsc (tak jak są wyświetlane).
  const players = playerTotals(scored)
    .map((p) => ({ userId: p.userId, displayName: name(p.userId), points: p.points }))
    .sort((a, b) => cents(b.points) - cents(a.points) || a.userId - b.userId);
  const voted = votedStatus(db, cats, users);
  return { categories, players, voted };
}

// done = zapisany ranking w każdej zakwalifikowanej kategorii, w której gracz ma ≥1 piosenkę do oceny.
function votedStatus(db, cats, users) {
  const saved = db.prepare('SELECT 1 FROM song_rankings WHERE voter_id = ? AND category_id = ?');
  const songsByCat = cats.map((c) => ({ id: c.id, songs: songsForCategory(db, c.id) }));
  return [...users.values()]
    .filter((u) => u.active === 1)
    .map((u) => ({
      userId: u.id,
      displayName: u.display_name,
      done: songsByCat.filter((c) => eligibleFor(c.songs, u.id).length > 0).every((c) => saved.get(u.id, c.id)),
    }));
}

export function votedList(db) {
  return votedStatus(db, qualifiedCategories(db), loadUsers(db));
}

// Kto widzi wyniki: zamknięta gra albo songs_vote po własnym zagłosowaniu admina (D13).
export function resultsAccess(db, phase, adminId) {
  if (phase === 'closed') return { locked: false };
  if (phase === 'songs_vote') {
    const voted = votedList(db);
    return voted.find((v) => v.userId === adminId)?.done ? { locked: false } : { locked: true, voted };
  }
  return { locked: true, voted: [] };
}

export function adminSongs(db) {
  const users = loadUsers(db);
  return qualifiedCategories(db).map((c) => ({
    category: { id: c.id, name: c.name },
    songs: songsForCategory(db, c.id).map((s) => ({ track: s.track, submitters: s.submitters.map((id) => users.get(id).display_name) })),
  }));
}

// Wiersze do eksportu song-rankings: punkty przyznane przez głosującego wg znormalizowanego rankingu.
export function rankingRows(db) {
  const users = loadUsers(db);
  const rows = [];
  for (const c of qualifiedCategories(db)) {
    const songs = songsForCategory(db, c.id);
    const byId = new Map(songs.map((s) => [s.spotifyId, s]));
    for (const { voterId, order } of rankingsFor(db, c.id)) {
      const eligible = eligibleFor(songs, voterId).map((s) => s.spotifyId);
      if (eligible.length === 0) continue;
      const pts = rankPoints(eligible.length);
      normalizeRanking(order, eligible).forEach((id, i) => {
        const { track } = byId.get(id);
        rows.push({ voter: users.get(voterId).display_name, category: c.name, position: i + 1, title: track.title, artists: track.artists, spotifyId: id, points: pts[i] });
      });
    }
  }
  return rows;
}

// Miejsca z remisami (1,1,3): równe punkty = to samo miejsce.
export function withPlaces(items, key = 'points') {
  return items.map((it) => ({ ...it, place: items.findIndex((o) => cents(o[key]) === cents(it[key])) + 1 }));
}
