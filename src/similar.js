// "Similar artists" discovery.
// Spotify closed its related-artists endpoint to new apps, so we use ListenBrainz and Deezer
// public related-artists data (no keys needed) and then find each artist's songs on Spotify.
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

// ---------------------------------------------------------------------------------------------
// ListenBrainz similar artists (free, no key). Built from what real listeners play in the same
// sessions, so it's usually a closer match than Deezer's lists. It works on MusicBrainz artist
// ids, which we look up slowly in the background (MusicBrainz allows about one request a second)
// and cache. Until an artist's id is known, its list is Deezer's alone.
// ---------------------------------------------------------------------------------------------
db.exec(`
  CREATE TABLE IF NOT EXISTS artist_mbids (
    artist     TEXT PRIMARY KEY,   -- normalized artist name
    mbid       TEXT,               -- null when MusicBrainz has no clear match
    fetched_at INTEGER NOT NULL
  );
`);
const getMbid = db.prepare('SELECT mbid, fetched_at FROM artist_mbids WHERE artist = ?');
const putMbid = db.prepare('INSERT OR REPLACE INTO artist_mbids (artist, mbid, fetched_at) VALUES (?, ?, ?)');
const NO_MATCH_RETRY = 30 * 86_400_000;
const LB_ALGORITHM = 'session_based_days_7500_session_300_contribution_5_threshold_10_limit_100_filter_True_skip_30';

const mbQueue = new Map(); // normalized name -> display name, waiting for an id lookup
let mbRunning = false;

/** The cached MusicBrainz id for an artist (undefined if not looked up yet, null if none). */
function cachedMbid(name) {
  const row = getMbid.get(norm(name));
  if (!row) return undefined;
  if (!row.mbid && Date.now() - row.fetched_at > NO_MATCH_RETRY) return undefined;
  return row.mbid;
}

/** Queue artists for a background MusicBrainz id lookup. */
export function requestMbids(names) {
  for (const n of names) {
    const k = norm(n);
    if (!k || mbQueue.has(k) || cachedMbid(n) !== undefined) continue;
    if (mbQueue.size >= 400) break;
    mbQueue.set(k, n);
  }
  if (!mbRunning && mbQueue.size) runMbQueue();
}

async function runMbQueue() {
  mbRunning = true;
  let failures = 0;
  try {
    while (mbQueue.size) {
      const [k, name] = mbQueue.entries().next().value;
      const started = Date.now();
      try {
        const res = await fetch(`https://musicbrainz.org/ws/2/artist?query=${encodeURIComponent(`artist:"${name.replace(/"/g, '')}"`)}&limit=5&fmt=json`, {
          headers: { 'User-Agent': `DeepCuts/1.0 ( ${process.env.MUSICBRAINZ_CONTACT || 'self-hosted app'} )`, Accept: 'application/json' },
        });
        if (res.status === 503 || res.status === 429) { await sleep(5000); continue; } // busy: retry the same artist
        if (!res.ok) throw new Error(`MusicBrainz ${res.status}`);
        const json = await res.json();
        const good = (json.artists || []).filter((a) => a.score >= 85);
        const match = good.find((a) => norm(a.name) === k) || (good[0]?.score === 100 ? good[0] : null);
        putMbid.run(k, match?.id || null, Date.now());
        failures = 0;
      } catch (err) {
        if (++failures >= 5) { console.error('MusicBrainz id lookups paused:', err.message); break; }
      }
      mbQueue.delete(k);
      // Gentle: the genre lookups share MusicBrainz's ~1 request/second allowance.
      await sleep(Math.max(0, 2000 - (Date.now() - started)));
    }
  } finally {
    mbRunning = false;
  }
}

/** ListenBrainz's similar artists for a MusicBrainz id, cached two weeks: [{ name, score }]. */
async function listenbrainzSimilar(mbid) {
  const key = `lb:${mbid}`;
  const row = getRow.get(key);
  if (row && Date.now() - row.fetched_at < TTL) return JSON.parse(row.related);
  const res = await fetch(`https://labs.api.listenbrainz.org/similar-artists/json?artist_mbids=${mbid}&algorithm=${LB_ALGORITHM}`);
  if (!res.ok) throw new Error(`ListenBrainz ${res.status}`);
  const json = await res.json().catch(() => []);
  const list = (Array.isArray(json) ? json : []).filter((a) => a?.name).slice(0, 60).map((a) => ({ name: a.name, score: a.score || 0 }));
  putRow.run(key, JSON.stringify(list), Date.now());
  return list;
}

/**
 * Related artists for an artist name, best first: [{ name, fans, id? }].
 * Once the artist's MusicBrainz id is known, ListenBrainz's list leads and Deezer's fills in
 * fan counts and extra names; before that, Deezer's list alone.
 */
export async function relatedFor(name) {
  const fromDeezer = await deezerRelated(name);
  const mbid = cachedMbid(name);
  if (mbid === undefined) { requestMbids([name]); return fromDeezer; }
  if (!mbid) return fromDeezer;
  let fromLb = [];
  try { fromLb = await listenbrainzSimilar(mbid); } catch (err) { console.error('ListenBrainz:', err.message); return fromDeezer; }
  if (!fromLb.length) return fromDeezer;
  const top = fromLb[0].score || 1;
  const merged = new Map();
  const add = (k, entry, s) => {
    const prev = merged.get(k);
    merged.set(k, { ...(prev || {}), ...entry, s: (prev?.s || 0) + s, fans: entry.fans || prev?.fans || 0 });
  };
  // Deezer's list leads; ListenBrainz mostly confirms (names on both move up). Its own extra names
  // count for less, because the top of its lists leans toward the biggest stars.
  fromDeezer.forEach((a, i) => add(norm(a.name), a, 1 - (i / fromDeezer.length) * 0.7));
  fromLb.forEach((a, i) => {
    const k = norm(a.name);
    const w = (0.4 + 0.6 * Math.sqrt(a.score / top)) * (1 - i / (fromLb.length * 2));
    add(k, { name: merged.get(k)?.name || a.name }, merged.has(k) ? 0.6 * w : 0.15 * w);
  });
  return [...merged.values()].sort((a, b) => b.s - a.s).slice(0, 40).map(({ s, ...a }) => a);
}

/**
 * How many fans an artist has on Deezer (a stand-in for how famous they are, since Spotify no
 * longer shares popularity). Cached two weeks; 0 if unknown.
 */
async function fansFor(name) {
  const key = norm(name);
  const row = getRow.get(`fans:${key}`);
  if (row && Date.now() - row.fetched_at < TTL) return JSON.parse(row.related);
  const found = await deezer(`/search/artist?q=${encodeURIComponent(name)}&limit=5`);
  const fans = (found.data || []).find((a) => norm(a.name) === key)?.nb_fan || 0;
  putRow.run(`fans:${key}`, JSON.stringify(fans), Date.now());
  return fans;
}

/** Deezer's related artists for an artist name, cached for two weeks. Returns [] if unknown. */
async function deezerRelated(name) {
  const key = norm(name);
  const row = getRow.get(key);
  if (row && Date.now() - row.fetched_at < TTL) return JSON.parse(row.related);
  const found = await deezer(`/search/artist?q=${encodeURIComponent(name)}&limit=5`);
  const match = (found.data || []).find((a) => norm(a.name) === key);
  let related = [];
  if (match) {
    putRow.run(`fans:${key}`, JSON.stringify(match.nb_fan || 0), Date.now());
    const rel = await deezer(`/artist/${match.id}/related?limit=25`);
    related = (rel.data || []).map((a) => ({ name: a.name, fans: a.nb_fan || 0, id: a.id }));
  }
  putRow.run(key, JSON.stringify(related), Date.now());
  return related;
}

db.exec(`
  CREATE TABLE IF NOT EXISTS artist_top (
    artist     TEXT PRIMARY KEY,   -- normalized artist name
    titles     TEXT NOT NULL,      -- JSON [title, ...] most popular first
    fetched_at INTEGER NOT NULL
  );
`);
const getTop = db.prepare('SELECT titles, fetched_at FROM artist_top WHERE artist = ?');
const putTop = db.prepare('INSERT OR REPLACE INTO artist_top (artist, titles, fetched_at) VALUES (?, ?, ?)');

/** An artist's most popular songs (Deezer's ranking), cached for two weeks. */
export async function topTitlesFor(name, deezerId = null) {
  const key = norm(name);
  const row = getTop.get(key);
  if (row && Date.now() - row.fetched_at < TTL) return JSON.parse(row.titles);
  let id = deezerId;
  if (!id) {
    const found = await deezer(`/search/artist?q=${encodeURIComponent(name)}&limit=5`);
    id = (found.data || []).find((a) => norm(a.name) === key)?.id;
  }
  let titles = [];
  if (id) {
    const top = await deezer(`/artist/${id}/top?limit=10`);
    titles = (top.data || []).filter((t) => norm(t.artist?.name || '') === key).map((t) => t.title_short || t.title);
  }
  putTop.run(key, JSON.stringify(titles), Date.now());
  return titles;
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
export async function similarCandidates(profile, { library = null, hidden = new Set(), taste = null, onlySeeds = null, played = null } = {}) {
  const seedW = new Map();
  const addSeed = (name, w) => {
    const k = norm(name);
    if (!k) return;
    const prev = seedW.get(k);
    seedW.set(k, { name: prev?.name || name, w: (prev?.w || 0) + w });
  };
  // What you're into *now* leads. All-time favourites you've drifted away from (say, a genre you
  // played a lot last year) barely count, so they don't flood the picks.
  // Last ~50 plays: the strongest signal of current taste.
  // With saved listening history (weeks of plays, recent ones counting most) that replaces the
  // last-50 list once it holds more than it does.
  const plays = new Map();
  for (const r of profile.recent || []) if (r.artist) plays.set(r.artist, (plays.get(r.artist) || 0) + 1);
  const histPlays = (played || []).reduce((n, a) => n + a.plays, 0);
  if (histPlays > (profile.recent?.length || 0)) {
    plays.clear();
    for (const a of played.slice(0, 40)) plays.set(a.name, a.weight);
  }
  const maxPlays = Math.max(1e-9, ...plays.values());
  for (const [name, n] of plays) addSeed(name, 0.6 + 0.9 * Math.sqrt(n / maxPlays));
  // Top artists: last 4 weeks most, last 6 months some, all-time only a touch...
  for (const [range, rw] of [['short', 1.5], ['medium', 1.0], ['long', 0.45]]) {
    profile.ranges[range].artists.slice(0, 12).forEach((a, i) => addSeed(a.name, rw * (1 - i / 12)));
  }
  // ...the rest of the top 50 with a lighter touch...
  for (const [range, rw] of [['short', 0.5], ['medium', 0.4], ['long', 0.2]]) {
    profile.ranges[range].artists.forEach((a, i) => { if (!seedW.has(norm(a.name))) addSeed(a.name, rw * (1 - i / 50)); });
  }
  // ...and artists you've been liking songs by lately (recent likes count far more than old ones).
  if (library?.artistCounts?.size) {
    const vals = [...library.artistCounts.values()];
    const dated = vals.some((v) => v.fresh > 0);
    const by = dated ? (v) => v.fresh : (v) => v.count;
    // A wide net (up to 80 artists, even ones liked a while back, lightly): more of your library
    // voting on each candidate measured clearly better than just the top two dozen.
    const most = vals.sort((a, b) => by(b) - by(a)).slice(0, 80).filter((v) => by(v) > (dated ? 0.1 : 0));
    const maxV = most.length ? by(most[0]) : 1;
    for (const v of most) addSeed(v.name, (dated ? 1 : 0.5) * (0.3 + 0.7 * Math.log(1 + by(v)) / Math.log(1 + maxV)));
  }
  // ...and what you did with earlier picks: artists you kept become seeds themselves, and the
  // favourites that led to keepers (or to "Not for me"s) count for more (or less).
  if (taste) {
    for (const name of taste.kept.slice(-15)) addSeed(name, 1.2);
    for (const [k, s] of seedW) s.w *= taste.seedAdjust.get(k) ?? 1;
  }
  let seeds = [...seedW.values()].sort((a, b) => b.w - a.w).slice(0, library ? 80 : 16);
  // Genre radio: only your artists in that genre seed the list (weighted as usual, with a floor so
  // ones you play less still count), and back-links are checked against them alone.
  let linkW = seedW;
  if (onlySeeds?.length) {
    linkW = new Map();
    for (const name of onlySeeds) {
      const k = norm(name);
      if (k && !linkW.has(k)) linkW.set(k, { name: seedW.get(k)?.name || name, w: Math.max(0.4, seedW.get(k)?.w || 0) });
    }
    seeds = [...linkW.values()].sort((a, b) => b.w - a.w).slice(0, 40);
  }
  requestMbids(seeds.map((x) => x.name)); // so ListenBrainz can join in (background, cached)

  const known = new Set([
    ...Object.values(profile.ranges).flatMap((r) => [...r.artists.map((a) => a.name), ...r.tracks.flatMap((t) => t.artists)]),
    ...profile.recent.map((r) => r.artist),
    ...(played || []).map((a) => a.name),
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
      const c = cands.get(k) || { name: r.name, fans: r.fans, id: r.id, score: 0, via: [] };
      c.score += seed.w * (1 - (j / list.length) * 0.7);
      c.via.push({ name: seed.name, w: seed.w });
      cands.set(k, c);
    });
  });
  // An artist several of your favourites point to is a safer bet than one only a single favourite
  // lists (that's how one pop star in your mix used to pull in a run of unrelated pop stars).
  for (const c of cands.values()) c.score *= 1 + 0.5 * Math.log(c.via.length);
  const ranked = [...cands.values()].sort((a, b) => b.score - a.score);

  // Two-way check on the strongest candidates: do *their* related artists include your favourites?
  const head = ranked.slice(0, 80);
  // ListenBrainz doesn't say how famous an artist is; fill that in from Deezer for the front-runners.
  const back = await mapLimit(head, 4, async (c) => {
    if (!c.fans) c.fans = await fansFor(c.name).catch(() => 0);
    return relatedFor(c.name);
  });
  head.forEach((c, i) => {
    // Weighted by how much you play each of those favourites now.
    const rel = back[i] || [];
    const links = rel.map((r) => linkW.get(norm(r.name))).filter(Boolean);
    // Any other artist you've saved or played in their list counts a little too.
    const others = rel.filter((r) => { const k = norm(r.name); return !linkW.has(k) && known.has(k) && !hidden.has(k); }).length;
    c.backLinks = links.length;
    // Capped: big names sit in everyone's lists, so they collect back-links without being a closer match.
    c.score *= Math.min(4, 1 + 0.25 * (links.reduce((s, l) => s + Math.min(l.w, 1.5), 0) + others));
    // A one-way link (none of the people you play list them back) is weaker evidence.
    if (!links.length && !others) c.score *= 0.6;
  });
  // Gently favour smaller artists: a huge star you've never saved a song by has probably been heard
  // and passed on. (A smooth lean measured better than the old hard cut-offs, which buried big
  // artists that fit your taste.) Unknown fan counts are treated as mid-sized.
  for (const c of ranked) c.score /= Math.log10((c.fans || 50_000) + 10);

  return ranked
    .sort((a, b) => b.score - a.score)
    .map((c) => ({ ...c, via: [...new Set(c.via.sort((a, b) => b.w - a.w).map((v) => v.name))] }));
}

// Remixes, sped-up/slowed edits, live and instrumental versions: we want the original recording.
const ALT = /\b(remix|sped up|slowed|reverb|live|instrumental|acapella|a cappella|karaoke|edit|mashup|colors show|session|cover)\b/i;
const titleKey = (s) => norm(String(s).replace(/\s*[([（【].*$/, '').replace(/\s+-\s+.*$/, ''));

/**
 * A playable Spotify track by this exact artist: one of their most popular songs (by Deezer's
 * chart of their listeners) that you haven't heard, falling back to Spotify's own search order.
 * `isHeard(track)` lets the caller skip songs you have in another version.
 */
export async function spotifyTrackFor(client, artistName, knownTrackIds, { deezerId = null, fans = 0, isHeard = () => false } = {}) {
  const key = norm(artistName);
  const artistQ = artistName.replace(/"/g, '');
  const fits = (t) => t && norm(t.artists?.[0]?.name || '') === key && !knownTrackIds.has(t.id) && !isHeard(t) && !ALT.test(t.name);

  let titles = [];
  try { titles = (await topTitlesFor(artistName, deezerId)).filter((x) => !ALT.test(x)); } catch { /* Deezer down: use search order */ }
  // Their biggest songs, with a little variety: one of the top three you haven't heard. For very
  // famous artists, skip the one or two hits you've almost certainly heard already.
  const candidates = titles.slice(fans > 1_000_000 ? 2 : fans > 400_000 ? 1 : 0, 8);
  if (candidates.length) { // one targeted search, then the plain search below (keeps Spotify calls low)
    const pick = candidates.splice(Math.floor(Math.random() * Math.min(candidates.length, 3)), 1)[0];
    const res = await client.searchTracks(`track:"${pick.replace(/"/g, '')}" artist:"${artistQ}"`, 0);
    const want = titleKey(pick);
    const items = (res?.tracks?.items || []).filter(fits);
    const hit = items.find((t) => titleKey(t.name) === want) || null;
    if (hit) return hit;
  }

  const res = await client.searchTracks(`artist:"${artistQ}"`, 0);
  const items = (res?.tracks?.items || []).filter(fits);
  if (!items.length) return null;
  return items[Math.floor(Math.random() * Math.min(items.length, 3))];
}

export { mapLimit };

/** This exact song on Spotify (same artist, same title), or null. One search. */
export async function spotifyMatch(client, artistName, title) {
  const key = norm(artistName), want = titleKey(title);
  const res = await client.searchTracks(`track:"${String(title).replace(/"/g, '')}" artist:"${String(artistName).replace(/"/g, '')}"`, 0);
  const items = (res?.tracks?.items || []).filter((t) => t && norm(t.artists?.[0]?.name || '') === key);
  return items.find((t) => titleKey(t.name) === want) || items.find((t) => { const k = titleKey(t.name); return k.startsWith(want) || want.startsWith(k); }) || null;
}

/**
 * A song for the Discover feed, straight from Deezer (no Spotify calls): one of the artist's most
 * played songs that has a 30-second clip and that you haven't saved. `isHeard(title, artist)` says
 * whether you have it. Returns null if Deezer has nothing suitable.
 */
export async function feedTrackFor(name, { deezerId = null, fans = 0, isHeard = () => false } = {}) {
  const key = norm(name);
  let id = deezerId;
  if (!id) {
    const found = await deezer(`/search/artist?q=${encodeURIComponent(name)}&limit=5`);
    id = (found.data || []).find((a) => norm(a.name) === key)?.id;
  }
  if (!id) return null;
  const top = await deezer(`/artist/${id}/top?limit=12`);
  const fits = (top.data || []).filter((t) => t.preview && t.readable !== false && norm(t.artist?.name || '') === key
    && !ALT.test(t.title || '') && !isHeard(t.title_short || t.title, t.artist.name));
  // Skip the one or two biggest hits of very famous artists (you've likely heard them), then a little variety.
  const from = fits.length > 3 ? (fans > 1_000_000 ? 2 : fans > 400_000 ? 1 : 0) : 0;
  const choice = fits.slice(from, from + 3);
  const t = choice[Math.floor(Math.random() * choice.length)];
  if (!t) return null;
  return toFeedTrack(t);
}

/** A Deezer track in the shape the feed uses. */
function toFeedTrack(t) {
  const title = t.title_short || t.title;
  return {
    id: `dz${t.id}`,
    name: title,
    artists: [t.artist.name],
    album: t.album?.title || '',
    image: t.album?.cover_xl || t.album?.cover_big || null,
    url: `https://open.spotify.com/search/${encodeURIComponent(`${t.artist.name} ${title}`)}`,
    preview: { url: t.preview, title: t.title, artist: t.artist.name, expiresAt: linkExpiry(t.preview) - 2 * 60_000 },
  };
}

/** Artists matching a search, for the feed's artist picker: [{ id, name, image, fans }]. */
export async function searchArtists(q) {
  const found = await deezer(`/search/artist?q=${encodeURIComponent(q)}&limit=8`);
  return (found.data || []).map((a) => ({ id: a.id, name: a.name, image: a.picture_medium || null, fans: a.nb_fan || 0 }));
}

/**
 * Songs by one artist for the feed, most played first: up to 100 from Deezer, one version of each
 * song (no remixes, live or sped-up versions), only ones with a clip. Songs `isHeard` says you
 * already have go to the end, marked `saved`.
 */
export async function artistSongs(name, { deezerId = null, isHeard = () => false } = {}) {
  let id = deezerId, display = name;
  if (!id) {
    const found = await deezer(`/search/artist?q=${encodeURIComponent(name)}&limit=5`);
    const match = (found.data || []).find((a) => norm(a.name) === norm(name)) || found.data?.[0];
    id = match?.id; display = match?.name || name;
  }
  if (!id) return { name: display, tracks: [] };
  const top = await deezer(`/artist/${id}/top?limit=100`);
  const seen = new Set();
  const fresh = [], saved = [];
  for (const t of top.data || []) {
    if (!t.preview || t.readable === false || ALT.test(t.title || '')) continue;
    const k = titleKey(t.title_short || t.title);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    if (t.artist?.id === Number(id)) display = t.artist.name;
    const track = toFeedTrack(t);
    if (isHeard(track.name, t.artist?.name || '')) saved.push({ ...track, saved: true });
    else fresh.push(track);
  }
  return { name: display, id: Number(id), tracks: [...fresh, ...saved] };
}

// 30-second previews. Spotify stopped giving new apps preview clips; Deezer still does.
// Deezer's clip links are signed and stop working after about 15 minutes, so a link is only reused
// until shortly before it expires. "No clip" answers are remembered for a few hours.
const previews = new Map(); // "artist|title" -> { until, value }
const NO_CLIP_TTL = 3 * 3_600_000;

/** When a signed Deezer clip link stops working (ms), from its "exp=" stamp; ~15 min if unknown. */
function linkExpiry(url) {
  const m = /exp=(\d{9,})/.exec(decodeURIComponent(url || ''));
  return m ? Number(m[1]) * 1000 : Date.now() + 15 * 60_000;
}

/** Pick the best match for this song from Deezer search results: same artist, original version. */
function bestClip(items, a, want) {
  const mine = items.filter((t) => t.preview && norm(t.artist?.name || '') === a);
  const orig = (t) => !ALT.test(t.title || '') || ALT.test(want);
  const sameTitle = (t) => titleKey(t.title_short || t.title) === want;
  const close = (t) => {
    const k = titleKey(t.title_short || t.title);
    return k && (k.startsWith(want) || want.startsWith(k));
  };
  return mine.find((t) => sameTitle(t) && orig(t)) || mine.find((t) => close(t) && orig(t))
    || mine.find(sameTitle) || mine.find(close) || null;
}

/**
 * A playable 30-second clip for this song, or null if Deezer doesn't have it.
 * `fresh` skips the saved link (used when the browser reports a link that no longer plays).
 */
export async function previewFor(artist, title, { fresh = false } = {}) {
  const a = norm(artist || ''), want = titleKey(title || '');
  if (!a || !want) return null;
  const key = `${a}|${want}`;
  const hit = previews.get(key);
  if (hit && !fresh && Date.now() < hit.until) return hit.value;

  const artistQ = String(artist).replace(/"/g, '');
  const titleQ = String(title).replace(/\s*[([（【].*$/, '').replace(/\s+-\s+.*$/, '').replace(/"/g, '');
  // Exact field search first, then a looser plain-text search (catches odd spellings and features).
  let best = bestClip((await deezer(`/search?q=${encodeURIComponent(`artist:"${artistQ}" track:"${titleQ}"`)}&limit=15`)).data || [], a, want);
  if (!best) best = bestClip((await deezer(`/search?q=${encodeURIComponent(`${artistQ} ${titleQ}`)}&limit=25`)).data || [], a, want);

  const value = best ? { url: best.preview, title: best.title, artist: best.artist.name } : null;
  // Reuse a link until a couple of minutes before it expires; remember "no clip" for longer.
  const until = value ? linkExpiry(value.url) - 2 * 60_000 : Date.now() + NO_CLIP_TTL;
  if (previews.size > 5000) previews.clear();
  previews.set(key, { until, value });
  if (value) value.expiresAt = until;
  return value;
}
