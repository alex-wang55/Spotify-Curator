// Spotify Web API: OAuth (Authorization Code flow) + a small read-only client.
const ACCOUNTS = 'https://accounts.spotify.com';
const API = 'https://api.spotify.com/v1';
const SCOPES = ['user-top-read', 'user-read-recently-played'];

export const isConfigured = () => Boolean(process.env.SPOTIFY_CLIENT_ID && process.env.SPOTIFY_CLIENT_SECRET);
const redirectUri = () => `${process.env.APP_URL}/callback`;

export function authorizeUrl(state) {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: process.env.SPOTIFY_CLIENT_ID,
    scope: SCOPES.join(' '),
    redirect_uri: redirectUri(),
    state,
    show_dialog: 'true',
  });
  return `${ACCOUNTS}/authorize?${params}`;
}

async function tokenRequest(body) {
  const basic = Buffer.from(`${process.env.SPOTIFY_CLIENT_ID}:${process.env.SPOTIFY_CLIENT_SECRET}`).toString('base64');
  const res = await fetch(`${ACCOUNTS}/api/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Basic ${basic}` },
    body: new URLSearchParams(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Spotify token error: ${json.error_description || json.error || res.status}`);
  return json; // { access_token, refresh_token?, expires_in }
}

export const exchangeCode = (code) =>
  tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirectUri() });

export const refreshAccessToken = (refreshToken) =>
  tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken });

export class SpotifyError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function createClient(accessToken) {
  async function get(pathname, params = {}, retried = false) {
    const url = new URL(API + pathname);
    for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v);
    const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (res.status === 429 && !retried) {
      const wait = Math.min(Number(res.headers.get('retry-after') || 1), 5) * 1000;
      await new Promise((r) => setTimeout(r, wait));
      return get(pathname, params, true);
    }
    if (res.status === 204) return null;
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      let msg = body?.error?.message || `Spotify request failed (${res.status})`;
      if (res.status === 403) {
        msg += ' — if your Spotify app is in Development Mode, add this Spotify account under "Users Management" in the developer dashboard.';
      }
      throw new SpotifyError(res.status, msg);
    }
    return res.json();
  }

  return {
    me: () => get('/me'),
    topArtists: (time_range) => get('/me/top/artists', { time_range, limit: 50 }),
    topTracks: (time_range) => get('/me/top/tracks', { time_range, limit: 50 }),
    recentlyPlayed: () => get('/me/player/recently-played', { limit: 50 }),
    searchTracks: (q, offset = 0) => get('/search', { q, type: 'track', limit: 10, offset }),
    searchArtists: (q, offset = 0) => get('/search', { q, type: 'artist', limit: 10, offset }),
  };
}
