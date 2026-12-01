// Genre lookup for artists.
// Spotify no longer returns artist genres to new (development-mode) apps, so we fill them in
// from Last.fm (if LASTFM_API_KEY is set) or MusicBrainz (free, no key). Results are cached
// permanently per Spotify artist id, so each artist is looked up only once.
import { db } from './db.js';
import { familyOf, FAMILIES } from './engine.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS artist_genres (
    artist_id  TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    genres     TEXT NOT NULL,
    source     TEXT NOT NULL,
    fetched_at INTEGER NOT NULL
  );
`);

const CURATED = new Set(FAMILIES.flatMap((f) => f.genres));
// Tags people use that look genre-ish to the keyword matcher but aren't genres.
const NOT_GENRES = new Set(['seen live', 'favorites', 'favourite', 'love', 'awesome', 'beautiful', 'all', 'albums i own', 'spotify']);

export const sourceName = () => (process.env.LASTFM_API_KEY ? 'Last.fm' : 'MusicBrainz');

/** Turn raw community tags into a short list of real genre names. */
export function cleanTags(tags) {
  const out = [];
  for (const raw of tags) {
    const t = String(raw).toLowerCase().trim().replace(/\s+/g, ' ');
    if (!t || t.length > 32 || NOT_GENRES.has(t) || /^\d{2,4}s$/.test(t) || out.includes(t)) continue;
    if (CURATED.has(t) || familyOf(t).name !== 'Other') out.push(t);
    if (out.length >= 4) break;
  }
  return out;
}

const getCached = db.prepare('SELECT genres FROM artist_genres WHERE artist_id = ?');
const putCached = db.prepare('INSERT OR REPLACE INTO artist_genres (artist_id, name, genres, source, fetched_at) VALUES (?, ?, ?, ?, ?)');

/** Cached genres for an artist, or null if it has never been looked up. */
export function cached(artistId) {
  const row = getCached.get(artistId);
  return row ? JSON.parse(row.genres) : null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (s) => String(s).toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]/gu, '');

class RetryLater extends Error {}

async function fromMusicBrainz(name) {
  const q = `artist:"${name.replace(/"/g, '')}"`;
  const res = await fetch(`https://musicbrainz.org/ws/2/artist?query=${encodeURIComponent(q)}&limit=5&fmt=json`, {
    headers: {
      // MusicBrainz asks clients to identify themselves. Set MUSICBRAINZ_CONTACT in .env to add yours.
      'User-Agent': `DeepCuts/1.0 ( ${process.env.MUSICBRAINZ_CONTACT || 'self-hosted app'} )`,
      Accept: 'application/json',
    },
  });
  if (res.status === 503 || res.status === 429) throw new RetryLater('MusicBrainz rate limit');
  if (!res.ok) throw new Error(`MusicBrainz ${res.status}`);
  const json = await res.json();
  const candidates = (json.artists || []).filter((a) => a.score >= 85);
  const match = candidates.find((a) => norm(a.name) === norm(name)) || (candidates[0]?.score === 100 ? candidates[0] : null);
  if (!match) return [];
  return (match.tags || []).sort((a, b) => b.count - a.count).map((t) => t.name);
}

async function fromLastfm(name) {
  const params = new URLSearchParams({
    method: 'artist.gettoptags', artist: name, autocorrect: '1', api_key: process.env.LASTFM_API_KEY, format: 'json',
  });
  const res = await fetch(`https://ws.audioscrobbler.com/2.0/?${params}`);
  if (res.status === 429) throw new RetryLater('Last.fm rate limit');
  const json = await res.json().catch(() => ({}));
  if (json.error === 29) throw new RetryLater('Last.fm rate limit');
  if (json.error === 6) return []; // artist not found
  if (json.error) throw new Error(`Last.fm: ${json.message}`);
  return (json.toptags?.tag || []).filter((t) => Number(t.count) >= 5).map((t) => t.name);
}

/**
 * Look up genres for many artists, caching each result as it arrives.
 * MusicBrainz allows ~1 request per second; Last.fm is fine with a few in parallel.
 */
export async function lookupMany(artists, onProgress = () => {}) {
  const useLastfm = Boolean(process.env.LASTFM_API_KEY);
  const lookup = useLastfm ? fromLastfm : fromMusicBrainz;
  const source = sourceName();
  const queue = artists.slice();
  // MusicBrainz answers slowly (~2-3 s) but only limits how often requests *start* (about 1/s),
  // so keep 3 in flight, each worker starting one every 3 s, staggered by 1 s.
  const concurrency = useLastfm ? 4 : 3;
  const gap = useLastfm ? 120 : 3000;
  let failures = 0;

  async function worker(i) {
    if (!useLastfm) await sleep(i * 1000);
    while (queue.length) {
      const started = Date.now();
      const a = queue.shift();
      if (getCached.get(a.id)) { onProgress(); continue; }
      let attempt = 0;
      for (;;) {
        try {
          const genres = cleanTags(await lookup(a.name));
          putCached.run(a.id, a.name, JSON.stringify(genres), source, Date.now());
          failures = 0;
          break;
        } catch (err) {
          if (err instanceof RetryLater && attempt++ < 3) { await sleep(2000 * attempt); continue; }
          // Repeated errors in a row usually mean the service is down: stop and let the caller retry later.
          if (++failures >= 5) throw new Error(`Genre lookup stopped after repeated errors: ${err.message}`);
          // A one-off failure: record "no genres" so this artist doesn't restart the job forever.
          putCached.run(a.id, a.name, '[]', `${source} (failed)`, Date.now());
          break;
        }
      }
      onProgress();
      await sleep(Math.max(0, gap - (Date.now() - started)));
    }
  }
  await Promise.all(Array.from({ length: concurrency }, (_, i) => worker(i)));
}
