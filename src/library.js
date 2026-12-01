// What the user already knows (liked songs, playlist songs, top + recent tracks), and
// finding songs by their favourite artists that aren't in any of those.
import { norm, relatedFor, spotifyTrackFor, mapLimit } from './similar.js';
import { slimTrack } from './engine.js';
import { db } from './db.js';

// "Song - 2011 Remaster", "Song (feat. X)", "Song [Live]" all count as the same song.
const cleanTitle = (name) => String(name).replace(/\s*[([（【][^)\]）】]*[)\]）】]/g, '').replace(/\s+-\s+.*$/, '');
export const trackKey = (name, artist) => `${norm(cleanTitle(name))}|${norm(artist)}`;

// Saved copies of your liked songs and playlist contents, so only changes are fetched next time.
db.exec(`
  CREATE TABLE IF NOT EXISTS liked_tracks (
    user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    track_id TEXT NOT NULL,
    key      TEXT NOT NULL,
    PRIMARY KEY (user_id, track_id)
  );
  CREATE TABLE IF NOT EXISTS playlist_snapshots (
    playlist_id TEXT PRIMARY KEY,
    snapshot_id TEXT NOT NULL,
    tracks      TEXT NOT NULL      -- JSON [[trackId, key], ...]
  );
`);

const LIB_TTL = 20 * 60_000;
const libraries = new Map(); // userId -> { at, promise }

/** The user's library index, cached in memory for 20 minutes and synced incrementally. */
export function libraryFor(userId, client, profile, { force = false } = {}) {
  const hit = libraries.get(userId);
  if (hit && !force && Date.now() - hit.at < LIB_TTL) return hit.promise;
  const promise = buildLibrary(userId, client, profile).catch((err) => { libraries.delete(userId); throw err; });
  libraries.set(userId, { at: Date.now(), promise });
  return promise;
}
export const forgetLibrary = (userId) => libraries.delete(userId);

const likedRows = db.prepare('SELECT track_id, key FROM liked_tracks WHERE user_id = ?');
const insertLiked = db.prepare('INSERT OR IGNORE INTO liked_tracks (user_id, track_id, key) VALUES (?, ?, ?)');
const getSnap = db.prepare('SELECT snapshot_id, tracks FROM playlist_snapshots WHERE playlist_id = ?');
const putSnap = db.prepare('INSERT OR REPLACE INTO playlist_snapshots (playlist_id, snapshot_id, tracks) VALUES (?, ?, ?)');

function inTransaction(fn) {
  db.exec('BEGIN');
  try { fn(); db.exec('COMMIT'); } catch (err) { db.exec('ROLLBACK'); throw err; }
}

/**
 * Bring the saved copy of liked songs up to date. New likes appear first in Spotify's list, so
 * normally one request is enough. If the count doesn't add up (songs were unliked), re-read everything.
 */
async function syncLiked(userId, client) {
  const known = new Map(likedRows.all(userId).map((r) => [r.track_id, r.key]));
  const rowOf = (it) => (it?.track?.id ? [it.track.id, trackKey(it.track.name, it.track.artists?.[0]?.name || '')] : null);

  let offset = 0, total = 0;
  const fresh = [];
  for (;;) {
    const page = await client.savedTracksPage(50, offset);
    total = page.total ?? 0;
    const rows = (page.items || []).map(rowOf).filter(Boolean);
    const unseen = rows.filter(([id]) => !known.has(id));
    fresh.push(...unseen);
    offset += rows.length;
    if (!rows.length || unseen.length < rows.length || offset >= total) break; // reached songs we already have
  }
  if (fresh.length) inTransaction(() => fresh.forEach(([id, key]) => { insertLiked.run(userId, id, key); known.set(id, key); }));
  if (known.size === total) return { known, total };

  // Counts don't match: re-read the whole list, several pages at a time.
  const offsets = [];
  for (let o = 0; o < total; o += 50) offsets.push(o);
  const pages = await mapLimit(offsets, 5, (o) => client.savedTracksPage(50, o));
  const all = new Map();
  for (const p of pages) for (const it of p?.items || []) { const r = rowOf(it); if (r) all.set(r[0], r[1]); }
  inTransaction(() => {
    db.prepare('DELETE FROM liked_tracks WHERE user_id = ?').run(userId);
    for (const [id, key] of all) insertLiked.run(userId, id, key);
  });
  return { known: all, total };
}

/** Songs in a playlist as [id, key] pairs, re-read only when the playlist's version has changed. */
async function playlistRows(client, p) {
  const snap = getSnap.get(p.id);
  if (snap && snap.snapshot_id === p.snapshot_id) return JSON.parse(snap.tracks);
  const items = await client.playlistItems(p.id, 5000);
  const rows = items.map((it) => it.track || it.item).filter((t) => t?.id)
    .map((t) => [t.id, trackKey(t.name, t.artists?.[0]?.name || '')]);
  if (p.snapshot_id) putSnap.run(p.id, p.snapshot_id, JSON.stringify(rows));
  return rows;
}

async function buildLibrary(userId, client, profile) {
  const myId = client.spotifyId || (await client.me()).id;
  const [liked, playlists] = await Promise.all([syncLiked(userId, client), client.myPlaylists(300)]);
  const ids = new Set(profile.knownTrackIds);
  const keys = new Set();
  for (const [id, key] of liked.known) { ids.add(id); keys.add(key); }
  for (const r of Object.values(profile.ranges)) for (const t of r.tracks) keys.add(trackKey(t.name, t.artists[0] || ''));
  profile.recent.forEach((r) => keys.add(trackKey(r.name, r.artist)));

  // Spotify only lets new apps read playlists you own or collaborate on, so only those are indexed.
  const lists = playlists.filter(Boolean).map((p) => ({ raw: p, sum: summarizePlaylist(p, myId) }));
  await mapLimit(lists.filter((l) => l.sum.mine), 4, async ({ raw }) => {
    for (const [id, key] of await playlistRows(client, raw)) { ids.add(id); keys.add(key); }
  });

  return { userId: myId, ids, keys, likedCount: liked.total, playlists: lists.map((l) => l.sum) };
}

export function summarizePlaylist(p, myId) {
  return {
    id: p.id,
    name: p.name,
    description: p.description || '',
    image: p.images?.[0]?.url || null,
    count: p.items?.total ?? p.tracks?.total ?? 0,
    owner: p.owner?.display_name || p.owner?.id || '',
    mine: p.owner?.id === myId || Boolean(p.collaborative),
    url: p.external_urls?.spotify || null,
  };
}

export const isHeard = (lib, t) => lib.ids.has(t.id) || lib.keys.has(trackKey(t.name, t.artists?.[0]?.name || t.artists?.[0] || ''));

const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const FILLER = /\b(intro|interlude|outro|skit|commentary|instrumental)\b/i;

/**
 * Songs by artists you already listen to that aren't in your liked songs, playlists,
 * top tracks or recent plays. Digs through albums, not just the hits.
 */
export async function unheardFromArtists(client, profile, lib, { perArtist = 2, artists = 12 } = {}) {
  const seen = new Set();
  const pool = [...profile.ranges.short.artists.slice(0, 10), ...profile.ranges.medium.artists.slice(0, 10), ...profile.ranges.long.artists.slice(0, 6)]
    .filter((a) => !seen.has(a.id) && seen.add(a.id));
  const chosen = shuffle(pool).slice(0, artists);

  const perArtistTracks = await mapLimit(chosen, 4, async (artist) => {
    const albums = (await client.artistAlbums(artist.id))?.items || [];
    const picks = shuffle(albums.filter((al) => al.album_type !== 'compilation')).slice(0, 3);
    const found = [];
    for (const al of picks) {
      const tracks = await client.albumTracks(al.id);
      for (const t of tracks) {
        if (!t?.id || !t.artists?.some((x) => x.id === artist.id)) continue;
        const full = { ...t, album: al };
        if (isHeard(lib, full) || FILLER.test(t.name)) continue;
        found.push(full);
      }
    }
    return shuffle(found).slice(0, perArtist).map((t) => ({
      ...slimTrack(t),
      uri: t.uri,
      kind: 'unheard',
      genre: null,
      reason: `From ${t.album.name}${t.album.release_date ? ` (${String(t.album.release_date).slice(0, 4)})` : ''}. Not in your liked songs, playlists or recent plays.`,
    }));
  });

  // Interleave artists so one artist doesn't take the whole top row.
  const lists = perArtistTracks.filter(Boolean);
  const out = [];
  for (let i = 0; i < perArtist; i++) for (const l of lists) if (l[i]) out.push(l[i]);
  return out;
}

/** Suggestions for a playlist: artists similar to the ones in it, with songs you haven't saved. */
export async function suggestForPlaylist(client, items, lib, { count = 12 } = {}) {
  const tracks = items.map((it) => it.track || it.item).filter((t) => t?.id && t.type !== 'episode');
  const inPlaylist = new Set(tracks.map((t) => t.id));
  const artistCount = new Map();
  for (const t of tracks) {
    const name = t.artists?.[0]?.name;
    if (name) artistCount.set(name, (artistCount.get(name) || 0) + 1);
  }
  const seeds = [...artistCount].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([name, n]) => ({ name, w: n }));
  const playlistArtists = new Set([...artistCount.keys()].map(norm));

  const lists = await mapLimit(seeds, 4, (s) => relatedFor(s.name));
  const cands = new Map();
  seeds.forEach((s, i) => (lists[i] || []).forEach((r, j, arr) => {
    const k = norm(r.name);
    if (playlistArtists.has(k)) return;
    const c = cands.get(k) || { name: r.name, score: 0, via: [] };
    c.score += s.w * (1 - (j / arr.length) * 0.7);
    c.via.push(s.name);
    cands.set(k, c);
  }));
  const ranked = [...cands.values()].sort((a, b) => b.score - a.score).slice(0, count * 2);
  const known = new Set([...lib.ids, ...inPlaylist]);
  const found = await mapLimit(ranked, 6, (c) => spotifyTrackFor(client, c.name, known));
  const out = [];
  found.forEach((t, i) => {
    if (!t || out.length >= count || isHeard(lib, t)) return;
    const via = [...new Set(ranked[i].via)];
    out.push({
      ...slimTrack(t),
      uri: t.uri,
      kind: 'similar',
      genre: null,
      reason: via.length > 1 ? `Fits with ${via[0]} and ${via[1]} in this playlist` : `Fits with ${via[0]} in this playlist`,
    });
  });
  return out;
}
