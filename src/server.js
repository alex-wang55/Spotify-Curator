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
  const link = db.prepare('SELECT is_demo, display_name FROM spotify_links WHERE user_id = ?').get(req.user.id);
  res.json({
    user: { name: req.user.name, email: req.user.email },
    spotifyConfigured: spotify.isConfigured(),
    spotify: link ? { connected: true, demo: Boolean(link.is_demo), displayName: link.display_name } : { connected: false },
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
      (user_id, is_demo, spotify_id, display_name, access_token, refresh_token, expires_at)
      VALUES (?, 0, ?, ?, ?, ?, ?)`)
      .run(req.user.id, me.id, me.display_name || me.id, tokens.access_token, tokens.refresh_token, Date.now() + tokens.expires_in * 1000);
    db.prepare('DELETE FROM profile_cache WHERE user_id = ?').run(req.user.id);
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
    db.prepare('UPDATE spotify_links SET access_token = ?, refresh_token = ?, expires_at = ? WHERE user_id = ?')
      .run(t.access_token, t.refresh_token || link.refresh_token, Date.now() + t.expires_in * 1000, userId);
  }
  return spotify.createClient(link.access_token);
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

app.get('/api/recommendations', requireUser, requireSpotify, wrap(async (req, res) => {
  const profile = await profileFor(req.user.id, req.spotify);
  const adventure = Math.max(0, Math.min(100, Number(req.query.adventure ?? 40)));
  res.json(await engine.recommend(req.spotify, profile, { adventure }));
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

// ---------- Pages ----------
const pub = path.resolve('public');
app.get('/', (req, res) => (req.user ? res.redirect('/app') : res.sendFile(path.join(pub, 'index.html'))));
app.get('/app', (req, res) => (req.user ? res.sendFile(path.join(pub, 'app.html')) : res.redirect('/')));
app.use(express.static(pub, { index: false, setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(err.status && err.status < 600 ? err.status : 500).json({ error: err.message || 'Something went wrong.' });
});

const server = app.listen(Number(process.env.PORT), '127.0.0.1', () => {
  console.log(`Deep Cuts running at ${process.env.APP_URL}`);
  if (!spotify.isConfigured()) console.log('Spotify keys not set: only demo mode is available. See README.md.');
});
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${process.env.PORT} is already in use, probably by another copy of Deep Cuts.`);
    console.error('Stop that one first, or set a different PORT (and matching APP_URL) in .env.');
    process.exit(1);
  }
  throw err;
});
