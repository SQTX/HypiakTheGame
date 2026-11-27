import { createMockProvider } from './mock.js';
import { createSpotifyProvider } from './spotify.js';

export function createMusicProvider(env = process.env) {
  const clientId = env.SPOTIFY_CLIENT_ID;
  const clientSecret = env.SPOTIFY_CLIENT_SECRET;
  if (clientId && clientSecret) return createSpotifyProvider({ clientId, clientSecret });
  return createMockProvider();
}
