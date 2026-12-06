// "Deep Cuts Weekly": a playlist in your Spotify that gets fresh picks every week.
// The server checks once an hour (and shortly after it starts) and refreshes any weekly playlist
// that's 7 days old, so it keeps updating as long as the server is running.
import { db } from './db.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS weekly_playlists (
    user_id      INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    playlist_id  TEXT,
    enabled      INTEGER NOT NULL DEFAULT 1,
    refreshed_at INTEGER,
    last_error   TEXT
  );
`);

const WEEK = 7 * 86_400_000;
const NAME = 'Deep Cuts Weekly';
const get = db.prepare('SELECT * FROM weekly_playlists WHERE user_id = ?');
const save = db.prepare(`
  INSERT INTO weekly_playlists (user_id, playlist_id, enabled, refreshed_at, last_error) VALUES (?, ?, ?, ?, ?)
  ON CONFLICT (user_id) DO UPDATE SET playlist_id = excluded.playlist_id, enabled = excluded.enabled,
    refreshed_at = excluded.refreshed_at, last_error = excluded.last_error
`);

let deps = null; // { clientFor(userId), picksFor(userId, client) -> tracks, inLibrary?(userId, client, playlistId) -> bool|null }
const running = new Set();
const failedAt = new Map(); // userId -> last failed scheduled refresh (wait 6 h before retrying)

export function initWeekly(d) {
  deps = d;
  setTimeout(refreshDue, 30_000).unref();
  setInterval(refreshDue, 3_600_000).unref();
}

export function weeklyStatus(userId) {
  const r = get.get(userId);
  if (!r) return { enabled: false, playlistId: null, refreshedAt: null, nextAt: null, error: null, running: running.has(userId) };
  return {
    enabled: !!r.enabled,
    playlistId: r.playlist_id,
    url: r.playlist_id ? `https://open.spotify.com/playlist/${r.playlist_id}` : null,
    refreshedAt: r.refreshed_at,
    nextAt: r.enabled && r.refreshed_at ? r.refreshed_at + WEEK : null,
    error: r.last_error,
    running: running.has(userId),
  };
}

/** Turn the weekly playlist on (filling it now) or off (it stays in Spotify, it just stops updating). */
export async function setWeekly(userId, enabled) {
  const r = get.get(userId);
  save.run(userId, r?.playlist_id || null, enabled ? 1 : 0, r?.refreshed_at || null, null);
  if (enabled) await refreshWeekly(userId);
  return weeklyStatus(userId);
}

const fmtDate = (t) => new Date(t).toLocaleDateString('en', { month: 'short', day: 'numeric' });

/** Fill the weekly playlist with fresh picks now, creating it if it's missing. */
export async function refreshWeekly(userId) {
  if (running.has(userId)) return weeklyStatus(userId);
  running.add(userId);
  const r = get.get(userId);
  try {
    const client = await deps.clientFor(userId);
    if (!client || client.isDemo) throw new Error('Connect a real Spotify account to use the weekly playlist.');
    const tracks = (await deps.picksFor(userId, client)).filter((t) => t.uri).slice(0, 30);
    if (!tracks.length) throw new Error('No new picks came back this time.');
    const uris = tracks.map((t) => t.uri);
    const now = Date.now();
    const description = `Fresh picks from Deep Cuts, based on what you've been playing. Updated ${fmtDate(now)}, refreshes every week.`;

    let id = r?.playlist_id || null;
    // Deleting a playlist in Spotify only removes it from your library (you could still edit it),
    // so if it's no longer in your library, make a new one rather than fill one you can't see.
    if (id && (await deps.inLibrary?.(userId, client, id).catch(() => null)) === false) id = null;
    if (id) {
      try {
        await client.replacePlaylistItems(id, uris);
        await client.updatePlaylist(id, { description }).catch(() => {});
      } catch (err) {
        if (![403, 404].includes(err.status)) throw err;
        id = null; // the playlist was deleted (or isn't yours any more): make a new one
      }
    }
    if (!id) {
      const me = client.spotifyId || (await client.me()).id;
      const created = await client.createPlaylist(me, { name: NAME, description, public: false });
      id = created.id;
      await client.addToPlaylist(id, uris);
    }
    save.run(userId, id, 1, now, null);
    deps.onRefreshed?.(userId, tracks);
  } catch (err) {
    console.error(`weekly playlist (user ${userId}):`, err.message);
    save.run(userId, r?.playlist_id || null, r ? r.enabled : 1, r?.refreshed_at || null, err.message);
    throw err;
  } finally {
    running.delete(userId);
  }
  return weeklyStatus(userId);
}

async function refreshDue() {
  if (!deps) return;
  const due = db.prepare('SELECT user_id FROM weekly_playlists WHERE enabled = 1 AND (refreshed_at IS NULL OR refreshed_at < ?)')
    .all(Date.now() - WEEK);
  for (const { user_id: userId } of due) {
    if (Date.now() - (failedAt.get(userId) || 0) < 6 * 3_600_000) continue;
    // One at a time, to go easy on Spotify.
    await refreshWeekly(userId).then(() => failedAt.delete(userId), () => failedAt.set(userId, Date.now()));
  }
}
