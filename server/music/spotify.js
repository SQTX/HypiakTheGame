import { HttpError } from '../http-error.js';

const ID_RE = /^[A-Za-z0-9]{1,64}$/;

function mapTrack(t) {
  const images = (t.album?.images ?? []).filter((i) => i.width >= 64).sort((a, b) => a.width - b.width);
  return {
    spotifyId: t.id,
    title: t.name,
    artists: (t.artists ?? []).map((a) => a.name).join(', '),
    album: t.album?.name ?? '',
    year: Number(String(t.album?.release_date ?? '').slice(0, 4)) || null,
    coverUrl: images[0]?.url ?? null,
  };
}

export function createSpotifyProvider({ clientId, clientSecret, fetch = globalThis.fetch, now = () => Date.now() }) {
  let token = null;
  let tokenExpiresAt = 0;

  async function call(url, init) {
    try {
      return await fetch(url, init);
    } catch {
      throw new HttpError(502, 'music_unavailable');
    }
  }

  async function getToken() {
    if (token && now() < tokenExpiresAt) return token;
    const res = await call('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    });
    if (!res.ok) throw new HttpError(502, 'music_unavailable');
    const data = await res.json().catch(() => null);
    if (!data?.access_token) throw new HttpError(502, 'music_unavailable');
    token = data.access_token;
    tokenExpiresAt = now() + (Number(data.expires_in) - 60) * 1000;
    return token;
  }

  async function api(url) {
    const res = await call(url, { headers: { Authorization: `Bearer ${await getToken()}` } });
    if (res.status === 401) token = null;
    return res;
  }

  return {
    name: 'spotify',
    async search(q) {
      const res = await api(`https://api.spotify.com/v1/search?type=track&market=PL&limit=10&q=${encodeURIComponent(q)}`);
      if (!res.ok) throw new HttpError(502, 'music_unavailable');
      const data = await res.json().catch(() => null);
      if (!data) throw new HttpError(502, 'music_unavailable');
      return (data.tracks?.items ?? []).map(mapTrack);
    },
    async getTrack(id) {
      if (typeof id !== 'string' || !ID_RE.test(id)) return null;
      const res = await api(`https://api.spotify.com/v1/tracks/${id}?market=PL`);
      if (res.status === 404 || res.status === 400) return null;
      if (!res.ok) throw new HttpError(502, 'music_unavailable');
      const data = await res.json().catch(() => null);
      if (!data) throw new HttpError(502, 'music_unavailable');
      return mapTrack(data);
    },
  };
}
