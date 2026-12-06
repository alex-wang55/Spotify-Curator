// Learning from what you keep.
// Every artist we recommend is logged along with the favourites that led to it ("via").
// Later, if that artist shows up in your liked songs or your own playlists, you kept it;
// if you hit "Not for me", you skipped it. Kept artists become seeds for future picks, and
// the favourites that led to keepers count for more (skips count against them).
import { db } from './db.js';
import { norm } from './similar.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS rec_log (
    user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    artist   TEXT NOT NULL,     -- normalized artist name
    name     TEXT NOT NULL,     -- display name
    via      TEXT NOT NULL,     -- JSON [seed name, ...]
    shown_at INTEGER NOT NULL,  -- last time we recommended them
    PRIMARY KEY (user_id, artist)
  );
`);

const getLog = db.prepare('SELECT artist, name, via, shown_at FROM rec_log WHERE user_id = ?');
const upsert = db.prepare(`
  INSERT INTO rec_log (user_id, artist, name, via, shown_at) VALUES (?, ?, ?, ?, ?)
  ON CONFLICT (user_id, artist) DO UPDATE SET via = excluded.via, shown_at = excluded.shown_at
`);
const KEEP_DAYS = 365; // forget picks after a year

/** Remember the similar-artist picks we just showed (or put in a playlist). */
export function logPicks(userId, tracks) {
  const now = Date.now();
  const saved = new Map(getLog.all(userId).map((r) => [r.artist, JSON.parse(r.via)]));
  db.exec('BEGIN');
  try {
    for (const t of tracks) {
      if (t.kind !== 'similar' || !t.artists?.[0]) continue;
      const k = norm(t.artists[0]);
      if (!k) continue;
      const via = [...new Set([...(t.via || []), ...(saved.get(k) || [])])].slice(0, 8);
      upsert.run(userId, k, t.artists[0], JSON.stringify(via), now);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.prepare('DELETE FROM rec_log WHERE user_id = ? AND shown_at < ?').run(userId, now - KEEP_DAYS * 86_400_000);
}

/**
 * What your reactions to past picks say: which recommended artists you kept, which you
 * skipped, and a weight multiplier for each favourite ("seed") that led to them.
 * `library` is the library index (artistNorms = every artist you've saved anything by).
 */
export function tasteSignals(userId, library, hiddenArtists = new Set()) {
  const rows = getLog.all(userId);
  const kept = [], skipped = [];
  const perSeed = new Map(); // normalized seed -> { kept, skipped }
  const bump = (seed, field) => {
    const k = norm(seed);
    const e = perSeed.get(k) || { kept: 0, skipped: 0 };
    e[field]++;
    perSeed.set(k, e);
  };
  const hearted = new Set(getKept.all(userId).map((k) => k.artist));
  for (const r of rows) {
    const via = JSON.parse(r.via);
    if (hiddenArtists.has(r.artist)) {
      skipped.push(r.name);
      via.forEach((s) => bump(s, 'skipped'));
    } else if (hearted.has(r.artist) || library?.artistNorms?.has(r.artist)) {
      kept.push(r.name);
      via.forEach((s) => bump(s, 'kept'));
    }
  }
  const logged = new Set(rows.map((r) => r.artist));
  for (const k of getKept.all(userId)) if (!logged.has(k.artist) && !hiddenArtists.has(k.artist)) kept.push(k.name);
  // Each keeper adds 25% to the favourites that led to it, each skip takes off 20%, within 0.4x-2x.
  const seedAdjust = new Map();
  for (const [k, e] of perSeed) seedAdjust.set(k, Math.max(0.4, Math.min(2, 1 + 0.25 * e.kept - 0.2 * e.skipped)));
  return { kept, skipped, seedAdjust, shown: rows.length };
}

// ---- "Keep": a heart on a pick says "more like this" straight away, without liking it on Spotify.
db.exec(`
  CREATE TABLE IF NOT EXISTS kept_artists (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    artist  TEXT NOT NULL,     -- normalized artist name
    name    TEXT NOT NULL,
    at      INTEGER NOT NULL,
    PRIMARY KEY (user_id, artist)
  );
`);
const putKept = db.prepare('INSERT OR REPLACE INTO kept_artists (user_id, artist, name, at) VALUES (?, ?, ?, ?)');
const delKept = db.prepare('DELETE FROM kept_artists WHERE user_id = ? AND artist = ?');
const getKept = db.prepare('SELECT artist, name FROM kept_artists WHERE user_id = ? ORDER BY at');

/** Mark (or unmark) an artist as one you want more like. */
export function keepArtist(userId, name, on = true) {
  const k = norm(name || '');
  if (!k) return false;
  if (on) putKept.run(userId, k, String(name).slice(0, 200), Date.now());
  else delKept.run(userId, k);
  return true;
}
export const keptArtists = (userId) => getKept.all(userId);
