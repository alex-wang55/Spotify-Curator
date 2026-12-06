// Listening history.
// Spotify only ever shows your last 50 plays, so the server saves them as they come in: once an
// hour for every connected account (one Spotify call each), and whenever your profile is rebuilt.
// Over a few weeks that adds up to a real record of what you've been playing, which the
// recommendations use in place of just the last 50 songs.
import { db } from './db.js';
import { norm } from './similar.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS play_history (
    user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    played_at INTEGER NOT NULL,   -- ms
    track_id  TEXT,
    name      TEXT NOT NULL,
    artist    TEXT NOT NULL,      -- main artist's display name
    PRIMARY KEY (user_id, played_at)
  );
  CREATE INDEX IF NOT EXISTS play_history_recent ON play_history (user_id, played_at DESC);
`);

const insert = db.prepare('INSERT OR IGNORE INTO play_history (user_id, played_at, track_id, name, artist) VALUES (?, ?, ?, ?, ?)');
const KEEP = 400 * 86_400_000; // a bit over a year

/**
 * Save plays: Spotify "recently played" items ({ played_at, track }) or the profile's
 * { playedAt, name, artist } rows. Already-saved plays are skipped. Returns how many were new.
 */
export function recordPlays(userId, items) {
  let added = 0;
  db.exec('BEGIN');
  try {
    for (const it of items || []) {
      const at = Date.parse(it.played_at || it.playedAt);
      const name = it.track?.name ?? it.name;
      const artist = it.track?.artists?.[0]?.name ?? it.artist;
      if (!at || !name || !artist) continue;
      added += insert.run(userId, at, it.track?.id || null, name, artist).changes;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return added;
}

/** How much history there is: { plays, since } (since = first saved play, ms, or null). */
export function historyStats(userId) {
  const r = db.prepare('SELECT COUNT(*) AS plays, MIN(played_at) AS since FROM play_history WHERE user_id = ?').get(userId);
  return { plays: r.plays, since: r.since };
}

/**
 * Artists you've been playing, most first: [{ name, plays, weight }]. Each play counts less the
 * older it is (halves every `halfLife` days), so last week matters most. Only covers `days`.
 */
export function playedArtists(userId, { days = 60, halfLife = 14 } = {}) {
  const now = Date.now();
  const rows = db.prepare('SELECT played_at, artist FROM play_history WHERE user_id = ? AND played_at > ?').all(userId, now - days * 86_400_000);
  const byArtist = new Map();
  for (const r of rows) {
    const k = norm(r.artist);
    if (!k) continue;
    const e = byArtist.get(k) || { name: r.artist, plays: 0, weight: 0 };
    e.plays++;
    e.weight += Math.pow(0.5, (now - r.played_at) / (halfLife * 86_400_000));
    byArtist.set(k, e);
  }
  return [...byArtist.values()].sort((a, b) => b.weight - a.weight);
}

// ---------- hourly collection ----------
let deps = null; // { clientFor(userId) }
let collecting = false;

export function initHistory(d) {
  deps = d;
  setTimeout(collectAll, 60_000).unref();
  setInterval(collectAll, 3_600_000).unref();
}

async function collectAll() {
  if (collecting || !deps) return;
  collecting = true;
  try {
    const users = db.prepare('SELECT user_id FROM spotify_links WHERE is_demo = 0').all();
    for (const { user_id: userId } of users) {
      try {
        const client = await deps.clientFor(userId);
        if (!client || client.isDemo) continue;
        const res = await client.recentlyPlayed();
        recordPlays(userId, res?.items || []);
      } catch (err) {
        console.error(`history (user ${userId}):`, err.message);
      }
    }
    db.prepare('DELETE FROM play_history WHERE played_at < ?').run(Date.now() - KEEP);
  } finally {
    collecting = false;
  }
}
