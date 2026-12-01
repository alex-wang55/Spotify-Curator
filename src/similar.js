// "Similar artists" discovery.
// Spotify closed its related-artists endpoint to new apps, so we use Deezer's public
// related-artists data (no key needed) and then find each artist's songs on Spotify.
import { db } from './db.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS related_artists (
    seed       TEXT PRIMARY KEY,   -- normalized artist name
    related    TEXT NOT NULL,      -- JSON [{ name, fans }]
    fetched_at INTEGER NOT NULL
  );
`);

const TTL = 14 * 86_400_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Keeps letters and digits in every script (so Japanese, Korean, Chinese names still match).
export const norm = (s) => String(s).toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/^the /, '').replace(/[^\p{L}\p{N}]/gu, '');

const getRow = db.prepare('SELECT related, fetched_at FROM related_artists WHERE seed = ?');
const putRow = db.prepare('INSERT OR REPLACE INTO related_artists (seed, related, fetched_at) VALUES (?, ?, ?)');

async function deezer(path) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(`https://api.deezer.com${path}`);
    const json = await res.json().catch(() => ({}));
    if (json.error?.code === 4) { await sleep(1500 * (attempt + 1)); continue; } // quota: back off
    if (json.error) throw new Error(`Deezer: ${json.error.message}`);
    return json;
  }
  throw new Error('Deezer: rate limited');
}

/** Related artists for an artist name, cached for two weeks. Returns [] if unknown. */
export async function relatedFor(name) {
  const key = norm(name);
  const row = getRow.get(key);
  if (row && Date.now() - row.fetched_at < TTL) return JSON.parse(row.related);
  const found = await deezer(`/search/artist?q=${encodeURIComponent(name)}&limit=5`);
  const match = (found.data || []).find((a) => norm(a.name) === key);
  let related = [];
  if (match) {
    const rel = await deezer(`/artist/${match.id}/related?limit=25`);
    related = (rel.data || []).map((a) => ({ name: a.name, fans: a.nb_fan || 0 }));
  }
  putRow.run(key, JSON.stringify(related), Date.now());
  return related;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: limit }, async () => {
    while (i < items.length) {
      const idx = i++;
      try { out[idx] = await fn(items[idx], idx); } catch { out[idx] = null; }
    }
  }));
  return out;
}

/**
 * Candidate artists similar to the user's taste, best first.
 *
 * Tuned against the user's own saved music (hide half the artists they've saved, see how many the
 * ranking finds again). What helped: seeding from liked-song artists as well as top artists, and a
 * two-way check that boosts candidates whose own related artists include the user's favourites.
 *
 * Excludes every artist the user already listens to or has saved, and any they've hidden.
 */
export async function similarCandidates(profile, { library = null, hidden = new Set() } = {}) {
  const seedW = new Map();
  const addSeed = (name, w) => {
    const k = norm(name);
    if (!k) return;
    const prev = seedW.get(k);
    seedW.set(k, { name: prev?.name || name, w: (prev?.w || 0) + w });
  };
  // Top artists, weighted toward recent listening...
  for (const [range, rw] of [['short', 1.2], ['medium', 1.0], ['long', 0.6]]) {
    profile.ranges[range].artists.slice(0, 12).forEach((a, i) => addSeed(a.name, rw * (1 - i / 12)));
  }
  // ...the rest of the top 50 with a lighter touch...
  for (const [range, rw] of [['short', 0.5], ['medium', 0.4], ['long', 0.3]]) {
    profile.ranges[range].artists.forEach((a, i) => { if (!seedW.has(norm(a.name))) addSeed(a.name, rw * (1 - i / 50)); });
  }
  // ...and the artists you've saved the most songs by.
  if (library?.artistCounts?.size) {
    const most = [...library.artistCounts.values()].sort((a, b) => b.count - a.count).slice(0, 24);
    const maxC = most[0].count;
    for (const v of most) addSeed(v.name, 0.35 + 0.65 * Math.log(1 + v.count) / Math.log(1 + maxC));
  }
  const seeds = [...seedW.values()].sort((a, b) => b.w - a.w).slice(0, library ? 40 : 16);

  const known = new Set([
    ...Object.values(profile.ranges).flatMap((r) => [...r.artists.map((a) => a.name), ...r.tracks.flatMap((t) => t.artists)]),
    ...profile.recent.map((r) => r.artist),
  ].map(norm));
  for (const k of library?.artistNorms || []) known.add(k);
  for (const k of hidden) known.add(k);

  const lists = await mapLimit(seeds, 4, (s) => relatedFor(s.name));
  const cands = new Map();
  seeds.forEach((seed, si) => {
    const list = lists[si] || [];
    list.forEach((r, j) => {
      const k = norm(r.name);
      if (!k || known.has(k)) return;
      const c = cands.get(k) || { name: r.name, fans: r.fans, score: 0, via: [] };
      c.score += seed.w * (1 - (j / list.length) * 0.7);
      c.via.push({ name: seed.name, w: seed.w });
      cands.set(k, c);
    });
  });
  const ranked = [...cands.values()].sort((a, b) => b.score - a.score);

  // Two-way check on the strongest candidates: do *their* related artists include your favourites?
  const head = ranked.slice(0, 60);
  const back = await mapLimit(head, 4, (c) => relatedFor(c.name));
  head.forEach((c, i) => {
    c.backLinks = (back[i] || []).filter((r) => seedW.has(norm(r.name))).length;
    c.score *= 1 + 0.25 * c.backLinks;
  });

  return ranked
    .sort((a, b) => b.score - a.score)
    .map((c) => ({ ...c, via: c.via.sort((a, b) => b.w - a.w).map((v) => v.name) }));
}

/** Find a playable Spotify track by this exact artist. */
export async function spotifyTrackFor(client, artistName, knownTrackIds) {
  const res = await client.searchTracks(`artist:"${artistName.replace(/"/g, '')}"`, 0);
  const key = norm(artistName);
  const items = (res?.tracks?.items || []).filter((t) => t && norm(t.artists?.[0]?.name) === key && !knownTrackIds.has(t.id));
  if (!items.length) return null;
  // Prefer the original recording over remixes, sped-up/slowed edits, live and instrumental versions.
  const alt = /\b(remix|sped up|slowed|reverb|live|instrumental|acapella|a cappella|karaoke|edit)\b/i;
  const originals = items.filter((t) => !alt.test(t.name));
  const pool = originals.length ? originals : items;
  // Spotify orders by relevance (roughly popularity): pick from the top few for some variety.
  return pool[Math.floor(Math.random() * Math.min(pool.length, 3))];
}

export { mapLimit };
