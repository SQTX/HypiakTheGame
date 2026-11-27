// Song lookups shared by player phases 3-4 and admin scoring. Pure DB helpers, no Express.

export function qualifiedCategories(db) {
  return db
    .prepare("SELECT id, name, description FROM categories WHERE status = 'active' AND qualified IS NOT NULL ORDER BY id")
    .all()
    .map((r) => ({ id: r.id, name: r.name, description: r.description }));
}

export const trackFromRow = (r) => ({
  spotifyId: r.spotify_id,
  title: r.title,
  artists: r.artists,
  album: r.album,
  year: r.year,
  coverUrl: r.cover_url,
});

// Grouped by spotify_id (D7); counts submissions from ALL users, including deactivated (B11).
export function songsForCategory(db, categoryId) {
  const rows = db
    .prepare(
      `SELECT s.spotify_id, s.user_id, t.title, t.artists, t.album, t.year, t.cover_url
       FROM submissions s JOIN tracks t ON t.spotify_id = s.spotify_id
       WHERE s.category_id = ? ORDER BY s.spotify_id, s.user_id`,
    )
    .all(categoryId);
  const byId = new Map();
  for (const r of rows) {
    if (!byId.has(r.spotify_id)) byId.set(r.spotify_id, { spotifyId: r.spotify_id, submitters: [], track: trackFromRow(r) });
    byId.get(r.spotify_id).submitters.push(r.user_id);
  }
  return [...byId.values()];
}

export const eligibleFor = (songs, userId) => songs.filter((s) => !s.submitters.includes(userId));
