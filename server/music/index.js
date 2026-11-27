import { createMockProvider } from './mock.js';
import { createSpotifyProvider } from './spotify.js';

export function createMusicProvider(env = process.env) {
  const clientId = env.SPOTIFY_CLIENT_ID?.trim();
  const clientSecret = env.SPOTIFY_CLIENT_SECRET?.trim();
  if (clientId && clientSecret) return createSpotifyProvider({ clientId, clientSecret });
  return createMockProvider();
}
