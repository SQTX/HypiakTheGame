// songs[].multiplier (domyślnie 1) przelicza punkty piosenki przed ustaleniem miejsc i podziałem (D18).
// Pure scoring rules (D8, S6, D7, S7, S8, S5, D5, B7, B11). No I/O.

export function rankPoints(x) {
  return Array.from({ length: x }, (_, i) => (i === 0 ? x + 2 : x - i));
}

export function normalizeRanking(saved, eligible) {
  const set = new Set(eligible);
  const kept = [...new Set(saved)].filter((id) => set.has(id));
  const keptSet = new Set(kept);
  const missing = eligible.filter((id) => !keptSet.has(id)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return [...kept, ...missing];
}

export function scoreCategory({ songs, rankings }) {
  const points = new Map(songs.map((s) => [s.spotifyId, 0]));
  for (const { voterId, order } of rankings) {
    const eligible = songs.filter((s) => !s.submitters.includes(voterId)).map((s) => s.spotifyId);
    if (eligible.length === 0) continue;
    const ranked = normalizeRanking(order, eligible);
    const pts = rankPoints(eligible.length);
    ranked.slice(0, pts.length).forEach((id, i) => points.set(id, points.get(id) + pts[i]));
  }
  return songs
    .map((s) => {
      const basePoints = points.get(s.spotifyId);
      const multiplier = s.multiplier ?? 1;
      const p = basePoints * multiplier;
      return {
        spotifyId: s.spotifyId,
        submitters: s.submitters,
        basePoints,
        multiplier,
        points: p,
        pointsPerSubmitter: p / s.submitters.length,
      };
    })
    .sort((a, b) => b.points - a.points || (a.spotifyId < b.spotifyId ? -1 : a.spotifyId > b.spotifyId ? 1 : 0));
}

export function playerTotals(categoryResults) {
  const totals = new Map();
  for (const category of categoryResults) {
    for (const song of category) {
      for (const userId of song.submitters) {
        totals.set(userId, (totals.get(userId) ?? 0) + song.pointsPerSubmitter);
      }
    }
  }
  return [...totals.entries()]
    .map(([userId, points]) => ({ userId, points }))
    .sort((a, b) => b.points - a.points || (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0));
}

export function qualifyCategories(categories, votes) {
  const rows = categories.map((c) => {
    const mine = votes.filter((v) => v.categoryId === c.id);
    return {
      id: c.id,
      authorId: c.authorId,
      total: mine.reduce((n, v) => n + v.points, 0),
      threes: mine.filter((v) => v.points === 3).length,
      ones: mine.filter((v) => v.points === 1).length,
      qualification: null,
    };
  });
  const byAuthor = new Map();
  for (const r of rows) {
    if (!byAuthor.has(r.authorId)) byAuthor.set(r.authorId, []);
    byAuthor.get(r.authorId).push(r);
  }
  for (const group of byAuthor.values()) {
    const best = group.reduce((m, r) => (r.total > m.total || (r.total === m.total && r.threes > m.threes) ? r : m));
    const top = group.filter((r) => r.total === best.total && r.threes === best.threes);
    for (const r of top) r.qualification = top.length === 1 ? 'auto' : 'tie';
  }
  return rows;
}

function hashString(str) {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^ (h >>> 16)) >>> 0;
}

function mulberry32(a) {
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seededShuffle(items, seed) {
  const out = [...items];
  const rand = mulberry32(hashString(String(seed)));
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
