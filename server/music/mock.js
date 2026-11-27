import { MOCK_TRACKS } from './mock-tracks.js';

const ID_RE = /^mock-\d{3}$/;

export function createMockProvider() {
  return {
    name: 'mock',
    async search(q) {
      const needle = String(q).trim().toLowerCase();
      if (!needle) return [];
      return MOCK_TRACKS
        .filter((t) => t.title.toLowerCase().includes(needle) || t.artists.toLowerCase().includes(needle))
        .slice(0, 10)
        .map((t) => ({ ...t }));
    },
    async getTrack(id) {
      if (typeof id !== 'string' || !ID_RE.test(id)) return null;
      const t = MOCK_TRACKS.find((x) => x.spotifyId === id);
      return t ? { ...t } : null;
    },
  };
}
