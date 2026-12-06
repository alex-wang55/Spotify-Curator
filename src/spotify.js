// Spotify Web API: OAuth (Authorization Code flow) + a small client.
const ACCOUNTS = 'https://accounts.spotify.com';
const API = 'https://api.spotify.com/v1';

export const SCOPES = [
  'user-top-read',
  'user-read-recently-played',
  'user-library-read',            // liked songs, to know what you've already heard
  'playlist-read-private',        // your playlists
  'playlist-read-collaborative',
  'playlist-modify-private',      // editing your playlists
  'playlist-modify-public',
];
// Scopes needed for the playlist features (accounts connected before they existed lack them).
export const PLAYLIST_SCOPES = ['user-library-read', 'playlist-read-private', 'playlist-modify-private', 'playlist-modify-public'];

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
  return json; // { access_token, refresh_token?, expires_in, scope }
}

export const exchangeCode = (code) =>
  tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirectUri() });

export const refreshAccessToken = (refreshToken) =>
  tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken });

export class SpotifyError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function createClient(accessToken) {
  async function call(method, pathname, { params = {}, body } = {}, retried = false) {
    const url = new URL(API + pathname);
    for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v);
    const res = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${accessToken}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 429) {
      const retryAfter = Number(res.headers.get('retry-after') || 1);
      // Short limits: wait and retry once. Long ones (Spotify can block an endpoint for hours): give up now.
      if (!retried && retryAfter <= 10) {
        await new Promise((r) => setTimeout(r, retryAfter * 1000));
        return call(method, pathname, { params, body }, true);
      }
      const hours = retryAfter / 3600;
      const when = hours >= 1.5 ? `about ${Math.round(hours)} hours` : retryAfter >= 90 ? `about ${Math.round(retryAfter / 60)} minutes` : 'a moment';
      const err = new SpotifyError(429, `Spotify is limiting requests from this app right now. Try again in ${when}.`);
      err.retryAfter = retryAfter;
      throw err;
    }
    if (res.status === 204 || res.status === 201 && res.headers.get('content-length') === '0') return null;
    if (!res.ok) {
      const json = await res.json().catch(() => ({}));
      let msg = json?.error?.message || `Spotify request failed (${res.status})`;
      if (res.status === 403 && /scope/i.test(msg)) msg = 'Spotify needs extra permission for this. Reconnect Spotify to allow playlist access.';
      else if (res.status === 403) msg += ' (If your Spotify app is in Development Mode, add this account under "User Management" in the developer dashboard.)';
      throw new SpotifyError(res.status, msg);
    }
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }
  const get = (pathname, params) => call('GET', pathname, { params });

  // Spotify renamed playlist "tracks" to "items" in 2026: try the new path, fall back to the old one.
  async function playlistCall(method, id, opts) {
    try {
      return await call(method, `/playlists/${encodeURIComponent(id)}/items`, opts);
    } catch (err) {
      if (err.status !== 404 && err.status !== 405) throw err;
      return call(method, `/playlists/${encodeURIComponent(id)}/tracks`, opts);
    }
  }

  // Page through a list endpoint. Some endpoints cap `limit` lower for new apps, so shrink it if refused.
  async function paginate(fetchPage, max) {
    let limit = 50, offset = 0;
    const out = [];
    while (out.length < max) {
      let page;
      try {
        page = await fetchPage(limit, offset);
      } catch (err) {
        if (err.status === 400 && /limit/i.test(err.message) && limit > 10) { limit = limit > 20 ? 20 : 10; continue; }
        throw err;
      }
      const items = page?.items || [];
      out.push(...items);
      offset += items.length;
      if (!items.length || !page.next || offset >= (page.total ?? Infinity)) break;
    }
    return out.slice(0, max);
  }

  return {
    me: () => get('/me'),
    topArtists: (time_range) => get('/me/top/artists', { time_range, limit: 50 }),
    topTracks: (time_range) => get('/me/top/tracks', { time_range, limit: 50 }),
    recentlyPlayed: () => get('/me/player/recently-played', { limit: 50 }),
    searchTracks: (q, offset = 0) => get('/search', { q, type: 'track', limit: 10, offset }),
    searchArtists: (q, offset = 0) => get('/search', { q, type: 'artist', limit: 10, offset }),

    // library + playlists
    myPlaylists: (max = 200) => paginate((limit, offset) => get('/me/playlists', { limit, offset }), max),
    playlist: (id) => get(`/playlists/${encodeURIComponent(id)}`, { fields: 'id,name,description,public,collaborative,images,owner(id,display_name),external_urls,snapshot_id' }),
    playlistItems: (id, max = 1000) => paginate((limit, offset) => playlistCall('GET', id, { params: { limit, offset } }), max),
    savedTracksPage: (limit, offset) => get('/me/tracks', { limit, offset }),
    artistAlbums: (id) => get(`/artists/${encodeURIComponent(id)}/albums`, { include_groups: 'album,single', limit: 10 }),
    albumTracks: (id) => paginate((limit, offset) => get(`/albums/${encodeURIComponent(id)}/tracks`, { limit, offset }), 60),

    addToPlaylist: (id, uris, position) => playlistCall('POST', id, { body: position === undefined ? { uris } : { uris, position } }),
    async removeFromPlaylist(id, uris) {
      const entries = uris.map((uri) => ({ uri }));
      try {
        return await playlistCall('DELETE', id, { body: { items: entries } });
      } catch (err) {
        if (err.status !== 400) throw err;
        return playlistCall('DELETE', id, { body: { tracks: entries } }); // older body shape
      }
    },
    /** Swap a playlist's whole contents for these songs (up to 100). */
    async replacePlaylistItems(id, uris) {
      try {
        return await playlistCall('PUT', id, { body: { uris } });
      } catch (err) {
        if (![400, 403, 405].includes(err.status)) throw err;
        // Replacing in one go was refused: remove what's there, then add the new songs.
        const current = (await this.playlistItems(id, 500)).map((it) => (it.track || it.item)?.uri).filter(Boolean);
        for (let i = 0; i < current.length; i += 100) await this.removeFromPlaylist(id, current.slice(i, i + 100));
        return uris.length ? this.addToPlaylist(id, uris) : null;
      }
    },
    // "Deleting" a playlist on Spotify means removing it from your library (unfollowing it).
    async unfollowPlaylist(id) {
      try {
        return await call('DELETE', '/me/library', { params: { uris: `spotify:playlist:${id}` } });
      } catch (err) {
        if (![400, 404, 405].includes(err.status)) throw err;
        return call('DELETE', `/playlists/${encodeURIComponent(id)}/followers`);
      }
    },
    updatePlaylist: (id, details) => call('PUT', `/playlists/${encodeURIComponent(id)}`, { body: details }),
    async createPlaylist(userId, details) {
      try {
        return await call('POST', '/me/playlists', { body: details });
      } catch (err) {
        if (err.status !== 404 && err.status !== 405) throw err;
        return call('POST', `/users/${encodeURIComponent(userId)}/playlists`, { body: details });
      }
    },
  };
}
