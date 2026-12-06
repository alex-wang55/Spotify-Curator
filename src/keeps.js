// Songs you kept in the Discover feed, and the Spotify playlist they can be saved to.
// Keeping a song also keeps its artist (more like them in your picks); un-keeping the last song by
// an artist lets the artist go too.
import { db } from './db.js';
import { norm, spotifyMatch, mapLimit } from './similar.js';
import { keepArtist } from './taste.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS kept_songs (
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    song_id     TEXT NOT NULL,     -- the feed's id (Deezer based)
    title       TEXT NOT NULL,
    artist      TEXT NOT NULL,
    image       TEXT,
    spotify_uri TEXT,              -- filled in when found on Spotify
    in_playlist INTEGER NOT NULL DEFAULT 0,
    at          INTEGER NOT NULL,
    PRIMARY KEY (user_id, song_id)
  );
  CREATE TABLE IF NOT EXISTS keeps_playlists (
    user_id     INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    playlist_id TEXT NOT NULL
  );
`);

const NAME = 'Deep Cuts Keeps';
const MAX_SAVE = 50; // songs looked up on Spotify per save, to go easy on it

const put = db.prepare(`
  INSERT INTO kept_songs (user_id, song_id, title, artist, image, at) VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT (user_id, song_id) DO NOTHING
`);
const del = db.prepare('DELETE FROM kept_songs WHERE user_id = ? AND song_id = ?');
const all = db.prepare('SELECT * FROM kept_songs WHERE user_id = ? ORDER BY at DESC');
const getPl = db.prepare('SELECT playlist_id FROM keeps_playlists WHERE user_id = ?');
const setPl = db.prepare('INSERT OR REPLACE INTO keeps_playlists (user_id, playlist_id) VALUES (?, ?)');

/** Keep (or un-keep) one song from the feed. */
export function keepSong(userId, song, on = true) {
  const artist = String(song.artist || '').slice(0, 200);
  const id = String(song.id || '').slice(0, 80);
  if (!artist || !id) return false;
  if (on) {
    put.run(userId, id, String(song.title || '').slice(0, 300), artist, typeof song.image === 'string' && song.image.startsWith('https://') ? song.image : null, Date.now());
    keepArtist(userId, artist, true);
  } else {
    del.run(userId, id);
    const k = norm(artist);
    if (!all.all(userId).some((s) => norm(s.artist) === k)) keepArtist(userId, artist, false);
  }
  return true;
}

export function keepsFor(userId) {
  const pl = getPl.get(userId)?.playlist_id || null;
  return {
    songs: all.all(userId).map((s) => ({ id: s.song_id, title: s.title, artist: s.artist, image: s.image, inPlaylist: !!s.in_playlist, notOnSpotify: s.spotify_uri === '' })),
    playlist: pl ? { id: pl, url: `https://open.spotify.com/playlist/${pl}` } : null,
  };
}

/**
 * Put your kept songs into the "Deep Cuts Keeps" playlist in your Spotify, making it the first
 * time. Only songs not already added are looked up and added, so running it again is cheap.
 * Returns { added, missing, playlist }.
 */
export async function saveKeepsPlaylist(userId, client) {
  // '' marks a song we looked for and Spotify doesn't have, so it isn't searched for again.
  const pending = all.all(userId).filter((s) => !s.in_playlist && s.spotify_uri !== '').slice(0, MAX_SAVE);
  const found = await mapLimit(pending, 3, async (s) => s.spotify_uri || (await spotifyMatch(client, s.artist, s.title))?.uri || null);
  const uris = [], done = [];
  pending.forEach((s, i) => { if (found[i]) { uris.push(found[i]); done.push([s.song_id, found[i]]); } });

  let id = getPl.get(userId)?.playlist_id || null;
  const add = async () => { for (let i = 0; i < uris.length; i += 100) await client.addToPlaylist(id, uris.slice(i, i + 100)); };
  if (id && uris.length) {
    try { await add(); } catch (err) {
      if (![403, 404].includes(err.status)) throw err;
      id = null; // deleted or not yours any more: make a new one below
    }
  }
  if (!id) {
    if (!uris.length) return { added: 0, missing: pending.length, playlist: null };
    const me = client.spotifyId || (await client.me()).id;
    const created = await client.createPlaylist(me, { name: NAME, description: 'Songs you kept while scrolling Discover in Deep Cuts.', public: false });
    id = created.id;
    setPl.run(userId, id);
    // A fresh playlist gets everything you've kept that we've found before, not just the new ones.
    const earlier = all.all(userId).filter((s) => s.in_playlist && s.spotify_uri).map((s) => s.spotify_uri);
    uris.unshift(...earlier.filter((u) => !uris.includes(u)));
    await add();
  }
  const mark = db.prepare('UPDATE kept_songs SET spotify_uri = ?, in_playlist = 1 WHERE user_id = ? AND song_id = ?');
  for (const [songId, uri] of done) mark.run(uri, userId, songId);
  const none = db.prepare("UPDATE kept_songs SET spotify_uri = '' WHERE user_id = ? AND song_id = ?");
  pending.forEach((s, i) => { if (!found[i]) none.run(userId, s.song_id); });
  return { added: done.length, missing: pending.length - done.length, playlist: { id, url: `https://open.spotify.com/playlist/${id}` } };
}
