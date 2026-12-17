import { HttpError } from '../http-error.js';

const ID_RE = /^[A-Za-z0-9]{1,64}$/;

// Okładka 300 px: wystarcza na dużą kartę w gali, a listy i tak ją pomniejszają. Bez takiej — największa dostępna.
function mapTrack(t) {
  const images = (t.album?.images ?? []).filter((i) => i.width >= 64).sort((a, b) => a.width - b.width);
  return {
    spotifyId: t.id,
    title: t.name,
    artists: (t.artists ?? []).map((a) => a.name).join(', '),
    album: t.album?.name ?? '',
    year: Number(String(t.album?.release_date ?? '').slice(0, 4)) || null,
    coverUrl: (images.find((i) => i.width >= 300) ?? images.at(-1))?.url ?? null,
  };
}

export function createSpotifyProvider({ clientId, clientSecret, fetch = globalThis.fetch, now = () => Date.now(), timeoutMs = 8000 }) {
  let token = null;
  let tokenExpiresAt = 0;

  // Loguje wyłącznie status (nigdy nagłówków, treści ani sekretów).
  function fail(status) {
    console.error('[hypiak] spotify', status);
    return new HttpError(502, 'music_unavailable');
  }

  async function call(url, init) {
    try {
      return await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      throw fail(err?.name === 'TimeoutError' || err?.name === 'AbortError' ? 'timeout' : 'network');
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
    if (!res.ok) throw fail(res.status);
    const data = await res.json().catch(() => null);
    if (!data?.access_token) throw fail(res.status);
    const ttl = Number(data.expires_in);
    token = data.access_token;
    tokenExpiresAt = now() + ((Number.isFinite(ttl) && ttl > 0 ? ttl : 3600) - 60) * 1000;
    return token;
  }

  async function api(url) {
    let res = await call(url, { headers: { Authorization: `Bearer ${await getToken()}` } });
    if (res.status === 401) {
      // Token mógł zostać unieważniony — jedna ponowna próba ze świeżym tokenem.
      token = null;
      res = await call(url, { headers: { Authorization: `Bearer ${await getToken()}` } });
    }
    return res;
  }

  return {
    name: 'spotify',
    async search(q) {
      const res = await api(`https://api.spotify.com/v1/search?type=track&market=PL&limit=10&q=${encodeURIComponent(q)}`);
      if (!res.ok) throw fail(res.status);
      const data = await res.json().catch(() => null);
      if (!data) throw fail(res.status);
      return (data.tracks?.items ?? []).map(mapTrack);
    },
    async getTrack(id) {
      if (typeof id !== 'string' || !ID_RE.test(id)) return null;
      const res = await api(`https://api.spotify.com/v1/tracks/${id}?market=PL`);
      if (res.status === 404 || res.status === 400) return null;
      if (!res.ok) throw fail(res.status);
      const data = await res.json().catch(() => null);
      if (!data) throw fail(res.status);
      return mapTrack(data);
    },
  };
}
