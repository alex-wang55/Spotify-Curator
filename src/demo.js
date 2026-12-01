// Demo mode: a fake, deterministic music catalog that mimics the Spotify client's interface,
// so the whole app can be tried without Spotify credentials. All names are invented.

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (r, arr) => arr[Math.floor(r() * arr.length)];

const ADJ = ['Velvet', 'Paper', 'Neon', 'Quiet', 'Golden', 'Hollow', 'Electric', 'Silver', 'Wild', 'Tender', 'Lunar', 'Static', 'Copper', 'Glass', 'Midnight', 'Saffron', 'Low', 'Bright', 'Faded', 'Northern', 'Coral', 'Indigo', 'Slow', 'Distant'];
const NOUN = ['Harbor', 'Moth', 'Signal', 'Garden', 'Comet', 'River', 'Parade', 'Lantern', 'Engine', 'Orchard', 'Tide', 'Echo', 'Satellite', 'Fern', 'Cassette', 'Mirror', 'Valley', 'Cloud', 'Ember', 'Atlas', 'Window', 'Sparrow', 'Motel', 'Arcade'];
const FIRST = ['Mira', 'Theo', 'June', 'Kai', 'Ines', 'Rafa', 'Lena', 'Omar', 'Yuki', 'Sol', 'Ada', 'Nico', 'Zara', 'Felix', 'Noor', 'Ivo', 'Tess', 'Ravi', 'Lou', 'Ama'];
const LAST = ['Vale', 'Okafor', 'Lind', 'Moreau', 'Castillo', 'Hart', 'Nakamura', 'Quinn', 'Sato', 'Rivers', 'Bloom', 'Adeyemi', 'Kowalski', 'Ferreira', 'Shah', 'Marlowe'];
const WORDS = ['Afterglow', 'Slow Motion', 'Northbound', 'Paper Planes', 'Glow', 'Weightless', 'Sunday Light', 'Ocean Drive', 'Lost Signal', 'Honey', 'Night Bus', 'Daydream', 'Little Fires', 'Undertow', 'Postcards', 'Static Hearts', 'Blue Hour', 'Satellites', 'Gravity', 'Small Talk', 'Overgrown', 'Echo Park', 'Rearview', 'Fever', 'Halcyon', 'Low Tide', 'Wildflower', 'Kerosene', 'Moonlit', 'Room Tone'];

function artistName(r) {
  const style = r();
  if (style < 0.35) return `${pick(r, FIRST)} ${pick(r, LAST)}`;
  if (style < 0.65) return `The ${pick(r, ADJ)} ${pick(r, NOUN)}s`;
  if (style < 0.85) return `${pick(r, ADJ)} ${pick(r, NOUN)}`;
  return `${pick(r, NOUN)} & ${pick(r, FIRST)}`;
}

// Rough era centre per genre keyword, so the decade chart looks plausible.
function eraFor(genre) {
  if (/classic|motown|swing|bebop|cool jazz|delta|northern|outlaw|surf/.test(genre)) return 1968;
  if (/new wave|post-punk|disco|city pop|krautrock|quiet storm/.test(genre)) return 1981;
  if (/grunge|britpop|boom bap|trip hop|new jack|shoegaze|riot/.test(genre)) return 1994;
  return 2016;
}

const catalogCache = new Map();
function artistsForGenre(genre) {
  if (catalogCache.has(genre)) return catalogCache.get(genre);
  const r = rng(hash(genre));
  const era = eraFor(genre);
  const artists = Array.from({ length: 40 }, (_, i) => {
    const id = `demo${hash(genre + ':' + i).toString(36)}`;
    const name = artistName(r);
    const popularity = Math.round(15 + r() * 75);
    const tracks = Array.from({ length: 4 }, (_, j) => {
      const year = Math.min(2026, Math.max(1955, Math.round(era + (r() - 0.4) * 22)));
      return {
        id: `${id}t${j}`,
        name: r() < 0.5 ? pick(r, WORDS) : `${pick(r, ADJ)} ${pick(r, NOUN)}`,
        artists: [{ id, name }],
        album: { name: `${pick(r, ADJ)} ${pick(r, NOUN)}`, release_date: `${year}-01-01`, images: [] },
        popularity: Math.max(1, Math.min(100, popularity + Math.round((r() - 0.5) * 20))),
        external_urls: {},
        demo: true,
      };
    });
    return { id, name, genres: [genre], popularity, images: [], external_urls: {}, tracks };
  });
  catalogCache.set(genre, artists);
  return artists;
}

// The demo listener's taste, per time range (genre -> number of top artists from it).
const TASTE = {
  long_term: { 'indie pop': 9, shoegaze: 7, 'neo soul': 7, 'classic rock': 6, 'indie folk': 6, 'dream pop': 5, 'alternative r&b': 4, 'trip hop': 3, 'jazz rap': 3 },
  medium_term: { 'indie pop': 9, 'alternative r&b': 8, 'bedroom pop': 7, 'neo soul': 6, shoegaze: 5, 'dream pop': 5, 'jazz rap': 4, 'indie folk': 3, 'city pop': 3 },
  short_term: { 'alternative r&b': 9, 'city pop': 8, 'bedroom pop': 7, 'nu jazz': 6, 'indie pop': 5, 'neo soul': 5, 'jazz rap': 4, 'dream pop': 3, house: 3 },
};

function topArtistsFor(range) {
  const r = rng(hash(range));
  const list = [];
  for (const [genre, n] of Object.entries(TASTE[range])) {
    const pool = artistsForGenre(genre);
    // Use the first few artists of each genre so the ranges overlap, like real listening.
    pool.slice(0, n).forEach((a) => list.push(a));
  }
  return list.sort(() => r() - 0.5).slice(0, 50);
}

const strip = ({ tracks, ...a }) => a;
const page = (items, offset, limit = 10) => items.slice(offset, offset + limit);
const parseGenre = (q) => (q.match(/genre:"([^"]+)"/)?.[1] || q).toLowerCase();

export function createDemoClient() {
  return {
    isDemo: true,
    me: async () => ({ id: 'demo', display_name: 'Demo listener' }),
    topArtists: async (range) => ({ items: topArtistsFor(range).map(strip) }),
    topTracks: async (range) => {
      const r = rng(hash('tracks' + range));
      const tracks = topArtistsFor(range).flatMap((a) => a.tracks.slice(0, 1 + Math.floor(r() * 2)));
      return { items: tracks.sort(() => r() - 0.5).slice(0, 50) };
    },
    recentlyPlayed: async () => {
      const r = rng(hash('recent' + new Date().toDateString()));
      const pool = topArtistsFor('short_term').flatMap((a) => a.tracks);
      const now = Date.now();
      const items = Array.from({ length: 50 }, (_, i) => {
        const daysAgo = Math.floor(i / 12);
        // Mostly evenings, some mornings and commutes.
        const hour = r() < 0.6 ? 18 + Math.floor(r() * 6) : r() < 0.6 ? 7 + Math.floor(r() * 3) : Math.floor(r() * 24);
        const d = new Date(now - daysAgo * 86_400_000);
        d.setHours(hour, Math.floor(r() * 60), 0, 0);
        return { played_at: d.toISOString(), track: pick(r, pool) };
      });
      return { items: items.sort((a, b) => b.played_at.localeCompare(a.played_at)) };
    },
    searchTracks: async (q, offset = 0) => {
      const tracks = artistsForGenre(parseGenre(q)).flatMap((a) => a.tracks);
      return { tracks: { items: page(tracks, offset) } };
    },
    searchArtists: async (q, offset = 0) => ({
      artists: { items: page(artistsForGenre(parseGenre(q)).map(strip), offset) },
    }),
  };
}
