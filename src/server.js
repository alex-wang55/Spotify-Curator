import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';

try { process.loadEnvFile(); } catch { /* no .env file: demo mode only */ }
process.env.PORT ||= '8888';
process.env.APP_URL ||= `http://127.0.0.1:${process.env.PORT}`;

const { db } = await import('./db.js');
const { hashPassword, verifyPassword, startSession, endSession, loadUser, requireUser, rateLimit } = await import('./auth.js');
const spotify = await import('./spotify.js');
const { createDemoClient } = await import('./demo.js');
const engine = await import('./engine.js');
const genreLookup = await import('./genres.js');
const library = await import('./library.js');
const similar = await import('./similar.js');
const taste = await import('./taste.js');
const weekly = await import('./weekly.js');

const app = express();
app.set('trust proxy', 'loopback');
app.disable('x-powered-by');
app.use(express.json({ limit: '20kb' }));
app.use(loadUser);
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

// CSRF guard: state-changing API calls must be JSON (cross-site forms can't send that).
app.use('/api', (req, res, next) => {
  if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method) && !req.is('application/json')) {
    return res.status(415).json({ error: 'Expected JSON.' });
  }
  next();
});

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ---------- Accounts ----------
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

app.post('/api/signup', rateLimit(), (req, res) => {
  const email = String(req.body.email || '').trim();
  const name = String(req.body.name || '').trim().slice(0, 60);
  const password = String(req.body.password || '');
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
  if (!name) return res.status(400).json({ error: 'Tell us what to call you.' });
  if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) {
    return res.status(409).json({ error: 'An account with that email already exists. Try logging in.' });
  }
  const { lastInsertRowid } = db.prepare('INSERT INTO users (email, name, password_hash, created_at) VALUES (?, ?, ?, ?)')
    .run(email, name, hashPassword(password), Date.now());
  startSession(res, Number(lastInsertRowid));
  res.json({ ok: true });
});

app.post('/api/login', rateLimit(), (req, res) => {
  const email = String(req.body.email || '').trim();
  const password = String(req.body.password || '');
  const user = db.prepare('SELECT id, password_hash FROM users WHERE email = ?').get(email);
  if (!user || !verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ error: 'Email or password is incorrect.' });
  }
  startSession(res, user.id);
  res.json({ ok: true });
});

app.post('/api/logout', (req, res) => {
  endSession(req, res);
  res.json({ ok: true });
});

app.delete('/api/account', requireUser, (req, res) => {
  db.prepare('DELETE FROM users WHERE id = ?').run(req.user.id); // cascades to sessions, links, cache
  endSession(req, res);
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => {
  if (!req.user) return res.json({ user: null, spotifyConfigured: spotify.isConfigured() });
  const link = db.prepare('SELECT is_demo, display_name, scopes FROM spotify_links WHERE user_id = ?').get(req.user.id);
  const granted = new Set(String(link?.scopes || '').split(' '));
  res.json({
    user: { name: req.user.name, email: req.user.email },
    spotifyConfigured: spotify.isConfigured(),
    spotify: link ? {
      connected: true,
      demo: Boolean(link.is_demo),
      displayName: link.display_name,
      playlists: !link.is_demo && spotify.PLAYLIST_SCOPES.every((s) => granted.has(s)),
    } : { connected: false },
  });
});

// ---------- Spotify connection ----------
app.get('/auth/spotify', (req, res) => {
  if (!req.user) return res.redirect('/');
  if (!spotify.isConfigured()) return res.redirect('/app?error=' + encodeURIComponent('Spotify keys are not set up on the server yet. See README.md.'));
  const state = crypto.randomBytes(16).toString('hex');
  db.prepare('INSERT INTO oauth_states (state, user_id, created_at) VALUES (?, ?, ?)').run(state, req.user.id, Date.now());
  res.redirect(spotify.authorizeUrl(state));
});

app.get('/callback', wrap(async (req, res) => {
  const fail = (msg) => res.redirect('/app?error=' + encodeURIComponent(msg));
  if (!req.user) return res.redirect('/');
  if (req.query.error) return fail(req.query.error === 'access_denied' ? 'Spotify connection was cancelled.' : String(req.query.error));

  const state = String(req.query.state || '');
  const row = db.prepare('SELECT user_id, created_at FROM oauth_states WHERE state = ?').get(state);
  db.prepare('DELETE FROM oauth_states WHERE state = ?').run(state);
  if (!row || row.user_id !== req.user.id || Date.now() - row.created_at > 10 * 60_000) {
    return fail('That Spotify login link expired. Please try connecting again.');
  }

  try {
    const tokens = await spotify.exchangeCode(String(req.query.code || ''));
    const me = await spotify.createClient(tokens.access_token).me();
    db.prepare(`INSERT OR REPLACE INTO spotify_links
      (user_id, is_demo, spotify_id, display_name, access_token, refresh_token, expires_at, scopes)
      VALUES (?, 0, ?, ?, ?, ?, ?, ?)`)
      .run(req.user.id, me.id, me.display_name || me.id, tokens.access_token, tokens.refresh_token,
        Date.now() + tokens.expires_in * 1000, tokens.scope || spotify.SCOPES.join(' '));
    db.prepare('DELETE FROM profile_cache WHERE user_id = ?').run(req.user.id);
    library.forgetLibrary(req.user.id);
    res.redirect('/app');
  } catch (err) {
    fail(err.message);
  }
}));

app.post('/api/spotify/demo', requireUser, (req, res) => {
  db.prepare(`INSERT OR REPLACE INTO spotify_links (user_id, is_demo, display_name) VALUES (?, 1, 'Demo listener')`).run(req.user.id);
  db.prepare('DELETE FROM profile_cache WHERE user_id = ?').run(req.user.id);
  res.json({ ok: true });
});

app.post('/api/spotify/disconnect', requireUser, (req, res) => {
  db.prepare('DELETE FROM spotify_links WHERE user_id = ?').run(req.user.id);
  db.prepare('DELETE FROM profile_cache WHERE user_id = ?').run(req.user.id);
  res.json({ ok: true });
});

// Returns an API client for the user's linked account, refreshing the token if needed.
async function clientFor(userId) {
  const link = db.prepare('SELECT * FROM spotify_links WHERE user_id = ?').get(userId);
  if (!link) return null;
  if (link.is_demo) return createDemoClient();
  if (link.expires_at - Date.now() < 60_000) {
    const t = await spotify.refreshAccessToken(link.refresh_token);
    link.access_token = t.access_token;
    db.prepare('UPDATE spotify_links SET access_token = ?, refresh_token = ?, expires_at = ?, scopes = COALESCE(?, scopes) WHERE user_id = ?')
      .run(t.access_token, t.refresh_token || link.refresh_token, Date.now() + t.expires_in * 1000, t.scope || null, userId);
  }
  const client = spotify.createClient(link.access_token);
  client.spotifyId = link.spotify_id;
  client.scopes = new Set(String(link.scopes || '').split(' '));
  return client;
}

const PROFILE_TTL = 15 * 60_000;

// Background genre lookups, one per user: { done, total, source, builtAt }.
const genreJobs = new Map();
const genreCooldown = new Map(); // userId -> time a failed job may be retried
const REBUILD_EVERY = 12; // rebuild the profile after this many new lookups, so results fill in as they arrive

function startGenreJob(userId, artists) {
  if (genreJobs.has(userId) || (genreCooldown.get(userId) || 0) > Date.now()) return;
  const job = { done: 0, total: artists.length, source: genreLookup.sourceName(), builtAt: 0 };
  genreJobs.set(userId, job);
  genreLookup.lookupMany(artists, () => job.done++)
    .catch((err) => {
      console.error(err.message);
      genreCooldown.set(userId, Date.now() + 10 * 60_000);
    })
    .finally(() => {
      genreJobs.delete(userId);
      db.prepare('DELETE FROM profile_cache WHERE user_id = ?').run(userId); // next request picks up the new genres
    });
}

async function profileFor(userId, client, force = false) {
  const job = genreJobs.get(userId);
  if (job && job.done - job.builtAt >= REBUILD_EVERY) force = true;
  const cached = db.prepare('SELECT json, fetched_at FROM profile_cache WHERE user_id = ?').get(userId);
  if (cached && !force && Date.now() - cached.fetched_at < PROFILE_TTL) return JSON.parse(cached.json);
  const profile = await engine.buildProfile(client, { genresFor: genreLookup.cached });
  if (job) job.builtAt = job.done;
  if (profile.missingArtists.length) startGenreJob(userId, profile.missingArtists);
  db.prepare('INSERT OR REPLACE INTO profile_cache (user_id, json, fetched_at) VALUES (?, ?, ?)')
    .run(userId, JSON.stringify(profile), Date.now());
  return profile;
}

function enrichStatus(userId) {
  const job = genreJobs.get(userId);
  return job ? { running: true, done: job.done, total: job.total, source: job.source } : null;
}

const requireSpotify = wrap(async (req, res, next) => {
  req.spotify = await clientFor(req.user.id);
  if (!req.spotify) return res.status(409).json({ error: 'Connect Spotify first.', needsSpotify: true });
  next();
});

// ---------- Analysis & discovery ----------
app.get('/api/profile', requireUser, requireSpotify, wrap(async (req, res) => {
  const profile = await profileFor(req.user.id, req.spotify, req.query.refresh === '1');
  res.json({ ...engine.publicProfile(profile), enrich: enrichStatus(req.user.id) });
}));

/** Picks for a user: shared by "For you" and the weekly playlist. Logs them so we can learn what you keep. */
async function picksFor(userId, client, { adventure = 40 } = {}) {
  const profile = await profileFor(userId, client);
  // Your saved music makes picks noticeably better, but picks still work without it.
  let lib = null;
  if (!client.isDemo && client.scopes?.has('user-library-read')) {
    lib = await library.libraryFor(userId, client, profile).catch((err) => { console.error('library:', err.message); return null; });
  }
  const hidden = library.hiddenFor(userId);
  const signals = client.isDemo ? null : taste.tasteSignals(userId, lib, hidden.artists);
  const result = await engine.recommend(client, profile, { adventure, library: lib, hidden: hidden.artists, taste: signals });
  if (!client.isDemo) {
    try { taste.logPicks(userId, result.tracks); } catch (err) { console.error('rec log:', err.message); }
  }
  return { ...result, learned: signals ? { kept: signals.kept.length, skipped: signals.skipped.length } : null };
}

app.get('/api/recommendations', requireUser, requireSpotify, wrap(async (req, res) => {
  const adventure = Math.max(0, Math.min(100, Number(req.query.adventure ?? 40)));
  res.json(await picksFor(req.user.id, req.spotify, { adventure }));
}));

// "Not for me": hide an artist (from New artists) or a single song (from From your artists).
app.post('/api/feedback', requireUser, (req, res) => {
  const kind = req.body.kind;
  const value = String(req.body.value || '').trim().slice(0, 200);
  if (!['artist', 'track'].includes(kind) || !value) return res.status(400).json({ error: 'Nothing to hide.' });
  library.hideForUser(req.user.id, kind, value, req.body.label);
  res.json({ ok: true });
});
app.post('/api/feedback/reset', requireUser, (req, res) => {
  res.json({ cleared: library.clearHidden(req.user.id) });
});

// 30-second preview clip for a song (from Deezer), or { preview: null } if there isn't one.
app.get('/api/preview', requireUser, wrap(async (req, res) => {
  const artist = String(req.query.artist || '').slice(0, 200);
  const title = String(req.query.title || '').slice(0, 300);
  if (!artist || !title) return res.status(400).json({ error: 'Need an artist and a title.' });
  let preview = null;
  try { preview = await similar.previewFor(artist, title, { fresh: req.query.fresh === '1' }); } catch (err) { console.error('preview:', err.message); }
  res.set('Cache-Control', 'no-store').json({ preview }); // clip links expire after ~15 min
}));

app.get('/api/genres', requireUser, requireSpotify, wrap(async (req, res) => {
  const profile = await profileFor(req.user.id, req.spotify);
  res.json(engine.genreMap(profile));
}));

app.get('/api/genre', requireUser, requireSpotify, wrap(async (req, res) => {
  const name = String(req.query.name || '').trim().toLowerCase().slice(0, 60);
  if (!name) return res.status(400).json({ error: 'Pick a genre.' });
  const profile = await profileFor(req.user.id, req.spotify);
  res.json(await engine.exploreGenre(req.spotify, profile, name));
}));

// ---------- Playlists & library ----------
// These need a real account connected with the playlist permissions.
const requirePlaylistAccess = (req, res, next) => {
  if (req.spotify.isDemo) return res.status(409).json({ error: 'Playlists need a real Spotify account.', demo: true });
  if (!spotify.PLAYLIST_SCOPES.every((s) => req.spotify.scopes.has(s))) {
    return res.status(409).json({ error: 'Reconnect Spotify to let Deep Cuts see and edit your playlists.', needsScopes: true });
  }
  next();
};
const playlistApi = [requireUser, requireSpotify, requirePlaylistAccess];

const PLAYLIST_ID = /^[A-Za-z0-9]{10,40}$/;
const TRACK_URI = /^spotify:track:[A-Za-z0-9]{22}$/;
const validUris = (list) => Array.isArray(list) && list.length > 0 && list.length <= 100 && list.every((u) => typeof u === 'string' && TRACK_URI.test(u));
function playlistId(req, res) {
  if (PLAYLIST_ID.test(req.params.id)) return req.params.id;
  res.status(400).json({ error: 'That playlist ID looks wrong.' });
  return null;
}
async function libraryOf(req, force = false) {
  const profile = await profileFor(req.user.id, req.spotify);
  return { profile, lib: await library.libraryFor(req.user.id, req.spotify, profile, { force }) };
}
const myId = async (client) => client.spotifyId || (await client.me()).id;
const itemTrack = (it) => {
  const t = it?.track || it?.item;
  return t?.id && t.type !== 'episode' ? t : null;
};

app.get('/api/playlists', ...playlistApi, wrap(async (req, res) => {
  const { lib } = await libraryOf(req, req.query.refresh === '1');
  res.json({ playlists: lib.playlists, likedCount: lib.likedCount, notice: lib.notice });
}));

app.get('/api/playlists/:id', ...playlistApi, wrap(async (req, res) => {
  const id = playlistId(req, res); if (!id) return;
  const [meta, items, me] = await Promise.all([req.spotify.playlist(id), req.spotify.playlistItems(id, 5000), myId(req.spotify)]);
  const tracks = [];
  const byId = new Map(), byKey = new Map();
  for (const it of items) {
    const t = itemTrack(it);
    if (!t) continue;
    const s = { ...engine.slimTrack(t), addedAt: it.added_at || null };
    const key = library.trackKey(t.name, t.artists?.[0]?.name || '');
    // Exact copy of the same track: a true duplicate. Same song but a different release
    // (remaster, live, single vs album): only labelled, since you may want both.
    if (byId.has(t.id)) s.duplicateOf = byId.get(t.id);
    else {
      if (byKey.has(key)) s.versionOf = byKey.get(key);
      else byKey.set(key, tracks.length);
      byId.set(t.id, tracks.length);
    }
    tracks.push(s);
  }
  res.json({
    playlist: { ...library.summarizePlaylist(meta, me), count: tracks.length },
    tracks,
    duplicates: tracks.filter((t) => t.duplicateOf !== undefined).length,
    versions: tracks.filter((t) => t.versionOf !== undefined).length,
  });
}));

app.get('/api/playlists/:id/suggestions', ...playlistApi, wrap(async (req, res) => {
  const id = playlistId(req, res); if (!id) return;
  const [{ lib }, items] = await Promise.all([libraryOf(req), req.spotify.playlistItems(id, 5000)]);
  res.json({ tracks: await library.suggestForPlaylist(req.spotify, items, lib) });
}));

app.post('/api/playlists/:id/add', ...playlistApi, wrap(async (req, res) => {
  const id = playlistId(req, res); if (!id) return;
  if (!validUris(req.body.uris)) return res.status(400).json({ error: 'Pick 1 to 100 songs to add.' });
  const existing = new Set((await req.spotify.playlistItems(id, 5000)).map((it) => itemTrack(it)?.uri).filter(Boolean));
  const uris = [...new Set(req.body.uris)].filter((u) => !existing.has(u));
  if (uris.length) await req.spotify.addToPlaylist(id, uris);
  library.forgetLibrary(req.user.id);
  res.json({ added: uris.length, skipped: req.body.uris.length - uris.length });
}));

app.post('/api/playlists/:id/remove', ...playlistApi, wrap(async (req, res) => {
  const id = playlistId(req, res); if (!id) return;
  if (!validUris(req.body.uris)) return res.status(400).json({ error: 'Pick 1 to 100 songs to remove.' });
  await req.spotify.removeFromPlaylist(id, [...new Set(req.body.uris)]);
  library.forgetLibrary(req.user.id);
  res.json({ removed: req.body.uris.length });
}));

// Remove exact duplicate songs (the same track added twice), keeping the first copy in place.
// Other versions of a song are left alone; the playlist view labels them so you can decide.
app.post('/api/playlists/:id/dedupe', ...playlistApi, wrap(async (req, res) => {
  const id = playlistId(req, res); if (!id) return;
  const uriCount = new Map();
  for (const t of (await req.spotify.playlistItems(id, 5000)).map(itemTrack)) {
    if (t) uriCount.set(t.uri, (uriCount.get(t.uri) || 0) + 1);
  }
  let removed = 0;
  // Spotify removes every copy of a URI at once, so remove them all and put one back where the
  // first copy was. Re-read the playlist each time so the position is always current.
  const exact = [...uriCount].filter(([, n]) => n > 1).map(([u]) => u).slice(0, 25);
  for (const uri of exact) {
    const now = (await req.spotify.playlistItems(id, 5000)).map((it) => itemTrack(it)?.uri);
    const first = now.indexOf(uri);
    const copies = now.filter((u) => u === uri).length;
    if (first < 0 || copies < 2) continue;
    await req.spotify.removeFromPlaylist(id, [uri]);
    await req.spotify.addToPlaylist(id, [uri], first);
    removed += copies - 1;
  }
  library.forgetLibrary(req.user.id);
  res.json({ removed });
}));

// "Delete" = remove from your library, which is what Spotify's own Delete does.
app.post('/api/playlists/:id/delete', ...playlistApi, wrap(async (req, res) => {
  const id = playlistId(req, res); if (!id) return;
  await req.spotify.unfollowPlaylist(id);
  library.forgetLibrary(req.user.id);
  res.json({ ok: true });
}));

app.post('/api/playlists/:id/details', ...playlistApi, wrap(async (req, res) => {
  const id = playlistId(req, res); if (!id) return;
  const details = {};
  if (req.body.name !== undefined) {
    const name = String(req.body.name).trim();
    if (!name || name.length > 100) return res.status(400).json({ error: 'Playlist names need 1 to 100 characters.' });
    details.name = name;
  }
  if (req.body.description !== undefined) details.description = String(req.body.description).trim().slice(0, 300);
  if (!Object.keys(details).length) return res.status(400).json({ error: 'Nothing to change.' });
  await req.spotify.updatePlaylist(id, details);
  library.forgetLibrary(req.user.id);
  res.json({ ok: true });
}));

app.post('/api/playlists', ...playlistApi, wrap(async (req, res) => {
  const name = String(req.body.name || '').trim();
  if (!name || name.length > 100) return res.status(400).json({ error: 'Give the playlist a name (up to 100 characters).' });
  const uris = req.body.uris === undefined ? [] : req.body.uris;
  if (uris.length && !validUris(uris)) return res.status(400).json({ error: 'Pick up to 100 songs.' });
  const created = await req.spotify.createPlaylist(await myId(req.spotify), {
    name, description: String(req.body.description || 'Made with Deep Cuts').slice(0, 300), public: false,
  });
  if (uris.length) await req.spotify.addToPlaylist(created.id, [...new Set(uris)]);
  library.forgetLibrary(req.user.id);
  res.json({ playlist: { ...library.summarizePlaylist(created, created.owner?.id), count: uris.length, mine: true } });
}));

// ---------- Deep Cuts Weekly ----------
app.get('/api/weekly', requireUser, (req, res) => res.json(weekly.weeklyStatus(req.user.id)));
app.post('/api/weekly', ...playlistApi, wrap(async (req, res) => {
  const status = await weekly.setWeekly(req.user.id, req.body.enabled === true);
  library.forgetLibrary(req.user.id);
  res.json(status);
}));
app.post('/api/weekly/refresh', ...playlistApi, wrap(async (req, res) => {
  const status = await weekly.refreshWeekly(req.user.id);
  library.forgetLibrary(req.user.id);
  res.json(status);
}));

// Songs by artists you already listen to that aren't in your library yet.
app.get('/api/unheard', ...playlistApi, wrap(async (req, res) => {
  const { profile, lib } = await libraryOf(req);
  const hidden = library.hiddenFor(req.user.id).tracks;
  const tracks = await library.unheardFromArtists(req.spotify, profile, lib);
  res.json({ tracks: tracks.filter((t) => !hidden.has(t.id)), notice: lib.notice });
}));

// ---------- Pages ----------
const pub = path.resolve('public');
const page = (file) => (req, res) => res.set('Cache-Control', 'no-cache').sendFile(path.join(pub, file));
app.get('/', (req, res, next) => (req.user ? res.redirect('/app') : page('index.html')(req, res, next)));
app.get('/app', (req, res, next) => (req.user ? page('app.html')(req, res, next) : res.redirect('/')));
app.use(express.static(pub, { index: false, setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(err.status && err.status < 600 ? err.status : 500).json({ error: err.message || 'Something went wrong.' });
});

const server = app.listen(Number(process.env.PORT), '127.0.0.1', () => {
  console.log(`Deep Cuts running at ${process.env.APP_URL}`);
  if (!spotify.isConfigured()) console.log('Spotify keys not set: only demo mode is available. See README.md.');
  // Weekly playlists refresh in the background while the server runs.
  weekly.initWeekly({
    clientFor,
    picksFor: async (userId, client) => (await picksFor(userId, client)).tracks,
    // Is this playlist still in your library? null when we can't tell (then we keep using it).
    inLibrary: async (userId, client, id) => {
      const lib = await library.libraryFor(userId, client, await profileFor(userId, client), { force: true });
      if (lib.notice || !lib.playlists.length) return null; // list is an older saved copy, or empty: can't tell
      return lib.playlists.some((p) => p.id === id);
    },
  });
});
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${process.env.PORT} is already in use, probably by another copy of Deep Cuts.`);
    console.error('Stop that one first, or set a different PORT (and matching APP_URL) in .env.');
    process.exit(1);
  }
  throw err;
});
