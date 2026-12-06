// Listening analysis + discovery engine.
// Works only from endpoints still open to new Spotify apps (top items, recently played, search),
// so it does its own recommending instead of relying on Spotify's retired /recommendations API.
import { similarCandidates, spotifyTrackFor, mapLimit, norm } from './similar.js';
import { trackKey } from './library.js';

export const FAMILIES = [
  { name: 'Metal', color: '#5c5a57', keywords: ['metal', 'djent', 'doom', 'sludge', 'thrash'],
    genres: ['heavy metal', 'thrash metal', 'death metal', 'black metal', 'doom metal', 'metalcore', 'progressive metal', 'nu metal', 'power metal', 'sludge metal', 'djent'] },
  { name: 'Punk & Emo', color: '#b8326b', keywords: ['punk', 'emo', 'hardcore', 'screamo', 'riot grrrl'],
    genres: ['punk', 'pop punk', 'post-punk', 'hardcore punk', 'emo', 'midwest emo', 'skate punk', 'riot grrrl', 'screamo', 'garage punk'] },
  { name: 'Hip-Hop & Rap', color: '#e3a033', keywords: ['hip hop', 'rap', 'trap', 'drill', 'grime', 'boom bap'],
    genres: ['hip hop', 'conscious hip hop', 'trap', 'drill', 'boom bap', 'alternative hip hop', 'jazz rap', 'grime', 'lo-fi hip hop', 'southern hip hop', 'cloud rap', 'phonk'] },
  { name: 'R&B & Soul', color: '#7d62c9', keywords: ['r&b', 'soul', 'funk', 'motown', 'gospel', 'quiet storm', 'new jack'],
    genres: ['r&b', 'alternative r&b', 'neo soul', 'soul', 'funk', 'motown', 'quiet storm', 'gospel', 'new jack swing', 'northern soul'] },
  { name: 'Jazz & Blues', color: '#3049d1', keywords: ['jazz', 'blues', 'swing', 'bebop', 'bop'],
    genres: ['jazz', 'bebop', 'cool jazz', 'jazz fusion', 'nu jazz', 'spiritual jazz', 'vocal jazz', 'swing', 'blues', 'delta blues', 'electric blues'] },
  { name: 'Folk & Country', color: '#a7894f', keywords: ['folk', 'country', 'bluegrass', 'americana', 'singer-songwriter', 'outlaw', 'honky'],
    genres: ['folk', 'indie folk', 'americana', 'country', 'alt-country', 'bluegrass', 'singer-songwriter', 'outlaw country', 'freak folk', 'chamber folk'] },
  { name: 'Latin', color: '#ef7a3c', keywords: ['latin', 'reggaeton', 'salsa', 'bachata', 'cumbia', 'bossa', 'samba', 'mpb', 'corrido', 'tango', 'urbano', 'dembow', 'mariachi'],
    genres: ['reggaeton', 'latin pop', 'salsa', 'bachata', 'cumbia', 'bossa nova', 'samba', 'mpb', 'corridos tumbados', 'tango', 'latin alternative'] },
  { name: 'Global', color: '#2f7a57', keywords: ['afro', 'amapiano', 'highlife', 'bhangra', 'bollywood', 'reggae', 'dancehall', 'ska', 'fado', 'flamenco', 'celtic', 'arabic', 'turkish', 'desi', 'soukous', 'gqom', 'qawwali'],
    genres: ['afrobeats', 'afrobeat', 'amapiano', 'highlife', 'reggae', 'dub', 'dancehall', 'ska', 'bhangra', 'fado', 'flamenco', 'celtic', 'desert blues', 'qawwali'] },
  { name: 'Classical & Ambient', color: '#8fa3b8', keywords: ['classical', 'ambient', 'orchestra', 'baroque', 'romantic', 'opera', 'soundtrack', 'score', 'neoclassical', 'minimalism', 'new age', 'drone', 'piano', 'choral', 'chamber music'],
    genres: ['classical', 'baroque', 'neoclassical', 'minimalism', 'opera', 'ambient', 'drone', 'new age', 'soundtrack', 'modern classical', 'choral'] },
  { name: 'Electronic & Dance', color: '#1f9e9a', keywords: ['house', 'techno', 'edm', 'electro', 'dubstep', 'drum and bass', 'dnb', 'trance', 'jungle', 'garage', 'idm', 'breakbeat', 'downtempo', 'trip hop', 'synthwave', 'chillwave', 'vaporwave', 'disco', 'electronic', 'dance', 'footwork', 'hardstyle', 'bass'],
    genres: ['house', 'deep house', 'techno', 'drum and bass', 'uk garage', 'dubstep', 'trance', 'idm', 'trip hop', 'downtempo', 'synthwave', 'disco', 'nu disco', 'breakbeat', 'chillwave', 'footwork'] },
  { name: 'Pop', color: '#e58fa8', keywords: ['pop', 'idol', 'boy band', 'girl group'],
    genres: ['pop', 'dance pop', 'synth-pop', 'indie pop', 'dream pop', 'bedroom pop', 'art pop', 'hyperpop', 'k-pop', 'j-pop', 'city pop', 'electropop', 'chamber pop'] },
  { name: 'Rock & Alt', color: '#d9573b', keywords: ['rock', 'indie', 'alternative', 'grunge', 'shoegaze', 'psych', 'britpop', 'new wave', 'post-', 'slowcore', 'noise', 'surf', 'math'],
    genres: ['rock', 'indie rock', 'alternative rock', 'classic rock', 'psychedelic rock', 'garage rock', 'shoegaze', 'grunge', 'post-rock', 'math rock', 'britpop', 'new wave', 'slowcore', 'krautrock', 'stoner rock', 'surf rock'] },
];
const OTHER = { name: 'Other', color: '#a39c90' };
const ALL_CURATED = [...new Set(FAMILIES.flatMap((f) => f.genres))];

export function familyOf(genre) {
  const g = genre.toLowerCase();
  // Exact curated membership wins, then keyword match in priority order.
  return FAMILIES.find((f) => f.genres.includes(g)) || FAMILIES.find((f) => f.keywords.some((k) => g.includes(k))) || OTHER;
}

const tokens = (g) => g.toLowerCase().split(/[\s-]+/).filter(Boolean);

// ---------- small helpers ----------
const RANGES = { short: 'short_term', medium: 'medium_term', long: 'long_term' };
const RANGE_WEIGHT = { short: 1.0, medium: 1.2, long: 0.8 };

const imageOf = (obj) => obj?.images?.[1]?.url || obj?.images?.[0]?.url || null;
const yearOf = (album) => (album?.release_date ? Number(String(album.release_date).slice(0, 4)) || null : null);

const slimArtist = (a) => ({
  id: a.id, name: a.name, image: imageOf(a), genres: a.genres || [],
  popularity: a.popularity ?? null, url: a.external_urls?.spotify || null,
});
export const slimTrack = (t) => ({
  id: t.id, name: t.name, uri: t.uri || (t.id ? `spotify:track:${t.id}` : null),
  artists: (t.artists || []).map((a) => a.name), artistIds: (t.artists || []).map((a) => a.id),
  album: t.album?.name || '', image: imageOf(t.album), year: yearOf(t.album),
  popularity: t.popularity ?? null, url: t.external_urls?.spotify || null,
  demo: Boolean(t.demo),
});

async function safe(promise, fallback) {
  try { return await promise; } catch (err) {
    if (err.status === 401 || err.status === 403) throw err; // auth problems should surface
    return fallback;
  }
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function genreShares(artists) {
  const w = new Map();
  artists.forEach((a, i) => {
    const rankWeight = (artists.length - i) / artists.length;
    for (const g of a.genres) w.set(g, (w.get(g) || 0) + rankWeight);
  });
  const total = [...w.values()].reduce((s, v) => s + v, 0) || 1;
  return new Map([...w].map(([g, v]) => [g, v / total]));
}

// ---------- analysis ----------
// genresFor(artistId) returns cached genres for an artist (array), or null if never looked up.
// Used when Spotify returns artists without genre tags.
export async function buildProfile(client, { genresFor = () => null } = {}) {
  const [me, ...results] = await Promise.all([
    safe(client.me(), {}),
    ...Object.values(RANGES).map((r) => client.topArtists(r)),
    ...Object.values(RANGES).map((r) => client.topTracks(r)),
    safe(client.recentlyPlayed(), { items: [] }),
  ]);
  const keys = Object.keys(RANGES);
  const ranges = {};
  keys.forEach((k, i) => {
    ranges[k] = {
      artists: (results[i]?.items || []).filter(Boolean).map(slimArtist),
      tracks: (results[i + 3]?.items || []).filter(Boolean).map(slimTrack),
    };
  });
  const recentItems = results[6]?.items || [];

  // Fill in genres Spotify left out, and note which artists still need a lookup
  // (most important first: 6 months, then 4 weeks, then all time, by rank).
  const missing = new Map();
  for (const k of ['medium', 'short', 'long']) {
    for (const a of ranges[k].artists) {
      if (a.genres.length) continue;
      const found = genresFor(a.id);
      if (found) a.genres = found;
      else if (!missing.has(a.id)) missing.set(a.id, { id: a.id, name: a.name });
    }
  }

  // Weighted genre totals across all time ranges.
  const weights = new Map();
  for (const k of keys) {
    const list = ranges[k].artists;
    list.forEach((a, i) => {
      const w = RANGE_WEIGHT[k] * (list.length - i) / list.length;
      for (const g of a.genres) weights.set(g, (weights.get(g) || 0) + w);
    });
  }
  const totalW = [...weights.values()].reduce((s, v) => s + v, 0) || 1;
  const genres = [...weights]
    .map(([name, w]) => ({ name, weight: w, share: w / totalW, family: familyOf(name).name }))
    .sort((a, b) => b.weight - a.weight);

  // Family breakdown.
  const famMap = new Map();
  for (const g of genres) famMap.set(g.family, (famMap.get(g.family) || 0) + g.share);
  const families = [...famMap]
    .map(([name, share]) => ({ name, share, color: (FAMILIES.find((f) => f.name === name) || OTHER).color }))
    .sort((a, b) => b.share - a.share);

  // Taste shift: last 4 weeks vs. all time.
  const shortS = genreShares(ranges.short.artists);
  const longS = genreShares(ranges.long.artists);
  const deltas = [...new Set([...shortS.keys(), ...longS.keys()])]
    .map((g) => ({ name: g, delta: (shortS.get(g) || 0) - (longS.get(g) || 0) }));
  const rising = deltas.filter((d) => d.delta > 0.015).sort((a, b) => b.delta - a.delta).slice(0, 5).map((d) => d.name);
  const fading = deltas.filter((d) => d.delta < -0.015).sort((a, b) => a.delta - b.delta).slice(0, 5).map((d) => d.name);

  // Stats.
  const allTracks = keys.flatMap((k) => ranges[k].tracks);
  const allArtists = keys.flatMap((k) => ranges[k].artists);
  const pops = allTracks.map((t) => t.popularity).filter((p) => typeof p === 'number');
  const mainstream = pops.length ? Math.round(pops.reduce((s, p) => s + p, 0) / pops.length) : null;
  const H = families.reduce((s, f) => s - (f.share > 0 ? f.share * Math.log(f.share) : 0), 0);
  const diversity = families.length > 1 ? Math.round((100 * H) / Math.log(FAMILIES.length)) : (families.length ? 5 : 0);

  const decadeCounts = new Map();
  for (const t of allTracks) if (t.year) {
    const d = `${Math.floor(t.year / 10) * 10}s`;
    decadeCounts.set(d, (decadeCounts.get(d) || 0) + 1);
  }
  const decades = [...decadeCounts].map(([decade, count]) => ({ decade, count })).sort((a, b) => a.decade.localeCompare(b.decade));
  const years = allTracks.map((t) => t.year).filter(Boolean);

  const knownArtistIds = [...new Set([
    ...allArtists.map((a) => a.id),
    ...allTracks.flatMap((t) => t.artistIds),
    ...recentItems.flatMap((it) => (it.track?.artists || []).map((a) => a.id)),
  ])];
  const knownTrackIds = [...new Set([...allTracks.map((t) => t.id), ...recentItems.map((it) => it.track?.id)].filter(Boolean))];

  return {
    generatedAt: Date.now(),
    displayName: me.display_name || null,
    ranges,
    genres: genres.slice(0, 60),
    families,
    shifts: { rising, fading },
    decades,
    recent: recentItems.filter((it) => it.track).map((it) => ({
      playedAt: it.played_at, name: it.track.name, artist: it.track.artists?.[0]?.name || '',
    })),
    stats: {
      mainstream, diversity,
      uniqueArtists: new Set(allArtists.map((a) => a.id)).size,
      uniqueGenres: genres.length,
      medianYear: years.length ? years.sort((a, b) => a - b)[Math.floor(years.length / 2)] : null,
      personality: personality(diversity, mainstream, genres.length),
    },
    knownArtistIds,
    knownTrackIds,
    missingArtists: [...missing.values()],
  };
}

function personality(diversity, mainstream, genreCount) {
  if (!genreCount) return { title: 'The Mystery', blurb: "Spotify didn't share genre tags for your artists, so we'll lean on the explorer to learn your taste." };
  const wide = diversity >= 55;
  if (mainstream === null) {
    return wide
      ? { title: 'The Omnivore', blurb: 'You roam across many corners of music without settling in one place.' }
      : { title: 'The Specialist', blurb: 'You know what you love and you go deep on it.' };
  }
  const niche = mainstream < 50;
  if (wide && niche) return { title: 'The Crate Digger', blurb: 'Wide-ranging and off the beaten path. You find things before your friends do.' };
  if (wide) return { title: 'The Omnivore', blurb: 'You sample a bit of everything, and you like the songs everyone else knows too.' };
  if (niche) return { title: 'The Specialist', blurb: 'Deep in a few scenes, and comfortable well away from the charts.' };
  return { title: 'The Hitmaker', blurb: 'You love a hook. Your rotation is close to the pulse of what is big right now.' };
}

export function publicProfile(p) {
  const { knownArtistIds, knownTrackIds, missingArtists, ...rest } = p;
  return rest;
}

// ---------- discovery ----------
function adjacentGenres(profile, exclude) {
  const userSet = new Set(profile.genres.map((g) => g.name));
  const top = profile.genres.slice(0, 10);
  const scored = [];
  for (const c of ALL_CURATED) {
    if (userSet.has(c) || exclude.has(c)) continue;
    const cTok = tokens(c);
    const cFam = familyOf(c).name;
    let score = 0, best = null, bestScore = 0;
    for (const t of top) {
      const shared = tokens(t.name).filter((x) => cTok.includes(x)).length;
      const rel = (t.family === cFam ? 1 : 0) + 1.5 * shared;
      const s = rel * t.weight;
      score += s;
      if (s > bestScore) { bestScore = s; best = t.name; }
    }
    if (score > 0) scored.push({ name: c, score, relatedTo: best });
  }
  return scored.sort((a, b) => b.score - a.score);
}

function wildcardGenres(profile) {
  const famShare = new Map(profile.families.map((f) => [f.name, f.share]));
  return shuffle(FAMILIES.filter((f) => (famShare.get(f.name) || 0) < 0.05))
    .map((f) => ({ name: f.genres[Math.floor(Math.random() * f.genres.length)], family: f.name }));
}

async function recommendByGenre(client, profile, { adventure = 40, limit = 24, noComfort = false, avoidNames = new Set() } = {}) {
  const a = adventure;
  const comfortP = a <= 50 ? 1 - 1.5 * a / 100 : 0.25 - 0.5 * (a - 50) / 100;
  const wildP = a <= 50 ? 0.3 * a / 100 : 0.15 + 1.1 * (a - 50) / 100;
  const SEEDS = 8;
  let nComfort = Math.round(SEEDS * comfortP);
  let nWild = Math.round(SEEDS * wildP);
  let nAdj = SEEDS - nComfort - nWild;

  if (noComfort) { nAdj += nComfort; nComfort = 0; }
  const hasGenres = profile.genres.length > 0;
  if (!hasGenres) { nWild += nComfort + nAdj; nComfort = 0; nAdj = 0; }

  // Comfort: sample from the user's top genres, favouring the biggest.
  const comfortPool = profile.genres.slice(0, 12);
  const picked = new Set();
  const seeds = [];
  const weightedPick = (pool) => {
    const avail = pool.filter((g) => !picked.has(g.name));
    const total = avail.reduce((s, g) => s + g.weight, 0);
    let r = Math.random() * total;
    for (const g of avail) { r -= g.weight; if (r <= 0) return g; }
    return avail[0];
  };
  for (let i = 0; i < nComfort && comfortPool.length > picked.size; i++) {
    const g = weightedPick(comfortPool);
    picked.add(g.name);
    seeds.push({ genre: g.name, kind: 'comfort', reason: `New to you, from ${g.name}, one of your top genres` });
  }

  const adj = adjacentGenres(profile, picked).slice(0, Math.max(nAdj * 2, 6));
  for (const g of shuffle(adj).slice(0, nAdj)) {
    picked.add(g.name);
    seeds.push({ genre: g.name, kind: 'adjacent', reason: `${cap(g.name)} sits right next to ${g.relatedTo}, which you play a lot` });
  }

  for (const g of wildcardGenres(profile)) {
    if (seeds.filter((s) => s.kind === 'wildcard').length >= nWild) break;
    if (picked.has(g.name)) continue;
    picked.add(g.name);
    seeds.push({ genre: g.name, kind: 'wildcard', reason: `Wildcard: ${g.family} is a corner you barely touch` });
  }

  const knownA = new Set(profile.knownArtistIds);
  const knownT = new Set(profile.knownTrackIds);
  const target = profile.stats.mainstream;
  const maxOffset = 20 + Math.round(a * 0.6);

  const perSeed = await Promise.all(seeds.map(async (seed) => {
    const res = await safe(client.searchTracks(`genre:"${seed.genre}"`, Math.floor(Math.random() * maxOffset)), null);
    let items = (res?.tracks?.items || []).filter(Boolean);
    if (!items.length) {
      const retry = await safe(client.searchTracks(`genre:"${seed.genre}"`, 0), null);
      items = (retry?.tracks?.items || []).filter(Boolean);
    }
    const fresh = items
      .filter((t) => !knownT.has(t.id) && !(t.artists || []).some((ar) => knownA.has(ar.id) || avoidNames.has(norm(ar.name))))
      .map(slimTrack);
    if (target !== null) {
      fresh.sort((x, y) => (Math.abs((x.popularity ?? target) - target) + Math.random() * 15)
        - (Math.abs((y.popularity ?? target) - target) + Math.random() * 15));
    }
    return fresh.map((t) => ({ ...t, genre: seed.genre, kind: seed.kind, reason: seed.reason }));
  }));

  // Round-robin across seeds, max one track per artist.
  const out = [];
  const usedArtists = new Set();
  const perGenreCap = 3;
  const counts = new Map();
  let progress = true;
  while (progress && out.length < limit) {
    progress = false;
    for (const list of perSeed) {
      const t = list.shift();
      if (!t) continue;
      progress = true;
      if (t.artistIds.some((id) => usedArtists.has(id))) continue;
      if ((counts.get(t.genre) || 0) >= perGenreCap) continue;
      t.artistIds.forEach((id) => usedArtists.add(id));
      counts.set(t.genre, (counts.get(t.genre) || 0) + 1);
      out.push(t);
      if (out.length >= limit) break;
    }
  }

  return {
    adventure: a,
    mix: countKinds(out),
    seeds: seeds.map((s) => ({ genre: s.genre, kind: s.kind })),
    tracks: out,
    note: hasGenres ? null : "Spotify didn't return genre tags for your artists, so these are all wildcards. Try the Explore tab to steer things.",
  };
}

function countKinds(tracks) {
  const mix = { similar: 0, comfort: 0, adjacent: 0, wildcard: 0 };
  for (const t of tracks) mix[t.kind] = (mix[t.kind] || 0) + 1;
  return mix;
}

export function similarReason(via) {
  if (via.length === 1) return `Because you listen to ${via[0]}`;
  if (via.length === 2) return `Because you like ${via[0]} and ${via[1]}`;
  return `Fans of ${via[0]}, ${via[1]} and ${via.length - 2} more of your artists listen to them`;
}

// Weighted random sample without replacement.
export function weightedSample(items, n, weightOf) {
  const pool = items.slice();
  const out = [];
  while (out.length < n && pool.length) {
    const total = pool.reduce((s, x) => s + weightOf(x), 0);
    let r = Math.random() * total;
    let i = 0;
    for (; i < pool.length - 1; i++) { r -= weightOf(pool[i]); if (r <= 0) break; }
    out.push(pool.splice(i, 1)[0]);
  }
  return out;
}

/**
 * Picks for the user. Real accounts lead with artists similar to their favourites
 * (via Deezer's related-artists data); the adventure dial trades those for deeper cuts,
 * neighbouring genres and wildcards. Demo accounts use genre search only.
 */
export async function recommend(client, profile, { adventure = 40, library = null, hidden = new Set(), taste = null, played = null } = {}) {
  const a = adventure;
  const TOTAL = 24;
  const avoidNames = new Set([...(library?.artistNorms || []), ...hidden]);
  if (client.isDemo) return recommendByGenre(client, profile, { adventure: a });

  let cands = [];
  try { cands = await similarCandidates(profile, { library, hidden, taste, played }); } catch (err) { console.error('similar artists:', err.message); }
  if (cands.length < 8) return recommendByGenre(client, profile, { adventure: a, avoidNames });

  // How many slots go to similar artists: all of them up to the middle of the dial, ~40% at the far end.
  // Genre-search picks are the least accurate source, so they only come in at the far end:
  // all similar artists up to 70, about half by 100.
  const nSim = a <= 70 ? TOTAL : Math.round(TOTAL * (1 - ((a - 70) / 30) * 0.5));
  let chosen;
  if (a <= 50) {
    // Stay close to the best matches; a little variety from a slightly wider pool as the dial rises.
    // (Measured: the old "skip ahead + shuffle" here found ~3x fewer artists you'd actually like.)
    const pool = cands.slice(0, Math.round(nSim * (1.25 + a / 50)) + 8);
    chosen = weightedSample(pool, nSim + 8, (c) => c.score ** 2);
  } else {
    // Past the middle: skip the most obvious matches and favour less famous artists, more so further out.
    const t = (a - 50) / 50;
    const skip = Math.min(Math.round(t * cands.length * 0.5), Math.max(cands.length - nSim * 2, 0));
    const pool = cands.slice(skip, skip + nSim * 3);
    const fameDamp = (c) => Math.pow((c.fans || 0) + 100, t * 0.45);
    chosen = weightedSample(pool, nSim + 8, (c) => c.score / fameDamp(c));
  }
  // Keep best-ranked first among the chosen, so the top row is the strongest.
  chosen.sort((x, y) => y.score - x.score);

  const knownT = new Set([...profile.knownTrackIds, ...(library?.ids || [])]);
  const knownA = new Set(profile.knownArtistIds);
  const heard = (t) => !!library?.keys?.has(trackKey(t.name, t.artists?.[0]?.name || ''));
  const found = await mapLimit(chosen, 6, (c) => spotifyTrackFor(client, c.name, knownT, { deezerId: c.id, fans: c.fans, isHeard: heard }));
  const simTracks = [];
  found.forEach((t, i) => {
    if (!t || simTracks.length >= nSim || (t.artists || []).some((ar) => knownA.has(ar.id))) return;
    const via = chosen[i].via;
    simTracks.push({ ...slimTrack(t), genre: null, via: via.slice(0, 3), kind: 'similar', reason: similarReason(via) });
  });

  // Fill the rest from neighbouring genres and wildcards.
  const rest = TOTAL - simTracks.length;
  const genreRecs = rest > 0
    ? await recommendByGenre(client, profile, { adventure: Math.max(a, 50), limit: rest, noComfort: true, avoidNames })
    : { tracks: [] };
  const seen = new Set(simTracks.flatMap((t) => t.artistIds));
  const extra = genreRecs.tracks.filter((t) => !t.artistIds.some((id) => seen.has(id)));

  // Interleave: genre picks spread evenly through the similar ones.
  const tracks = [];
  const step = extra.length ? Math.max(1, Math.round(simTracks.length / extra.length)) : Infinity;
  let e = 0;
  simTracks.forEach((t, i) => {
    tracks.push(t);
    if ((i + 1) % step === 0 && e < extra.length) tracks.push(extra[e++]);
  });
  while (e < extra.length) tracks.push(extra[e++]);

  return { adventure: a, mix: countKinds(tracks), tracks, note: null };
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export function genreMap(profile) {
  const share = new Map(profile.genres.map((g) => [g.name, g.share]));
  const curated = new Set(ALL_CURATED);
  return {
    families: FAMILIES.map((f) => ({
      name: f.name, color: f.color,
      yourShare: profile.families.find((x) => x.name === f.name)?.share || 0,
      genres: f.genres.map((g) => ({ name: g, yours: share.has(g), share: share.get(g) || 0 })),
    })),
    yourOtherGenres: profile.genres.filter((g) => !curated.has(g.name)).slice(0, 30).map((g) => g.name),
  };
}

export async function exploreGenre(client, profile, genre) {
  const q = `genre:"${genre}"`;
  const [ar, tr] = await Promise.all([
    safe(client.searchArtists(q, 0), null),
    safe(client.searchTracks(q, Math.floor(Math.random() * 20)), null),
  ]);
  const knownA = new Set(profile.knownArtistIds);
  const artists = (ar?.artists?.items || []).filter(Boolean).map((a) => ({ ...slimArtist(a), known: knownA.has(a.id) }));
  const tracks = (tr?.tracks?.items || []).filter(Boolean).map((t) => ({ ...slimTrack(t), known: t.artists?.some((x) => knownA.has(x.id)) }));

  const fam = familyOf(genre);
  const gTok = tokens(genre);
  const related = ALL_CURATED
    .filter((c) => c !== genre)
    .map((c) => ({ c, s: (familyOf(c).name === fam.name ? 1 : 0) + 1.5 * tokens(c).filter((x) => gTok.includes(x)).length }))
    .filter((x) => x.s > 0)
    .sort((x, y) => y.s - x.s || Math.random() - 0.5)
    .slice(0, 8)
    .map((x) => x.c);

  const mine = profile.genres.find((g) => g.name === genre);
  return {
    genre, family: fam.name, color: fam.color,
    yourShare: mine ? mine.share : 0,
    artists, tracks, related,
  };
}
