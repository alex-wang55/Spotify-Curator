# Deep Cuts

A website where people create an account, connect Spotify, see their listening analyzed, and discover new songs and genres.

- **My listening**: listener type, mainstream and variety scores, top genres, genre families, how your taste is shifting, top artists and tracks (4 weeks / 6 months / all time), release eras, and a listening clock.
- **For you**: song picks from artists you haven't played. An adventure dial mixes genres you love, neighbouring genres, and wildcards.
- **Discover**: a full-screen feed of new songs you scroll through one at a time. It works through hundreds of new artists ranked for you, so it keeps going; songs and clips come from Deezer, and a song is only looked up on Spotify when you add it to a playlist. Keep (or K) saves the song to your Keeps and re-ranks the rest of the feed straight away. The Keeps button lists what you've kept and saves it to a private "Deep Cuts Keeps" playlist in your Spotify (only new keeps are looked up and added each time). The bar at the top shows what's playing and lets you tune the feed to one of your genres (your biggest ones with at least two of your artists in them); a genre's picks come from your artists in that genre, and widen out from what it has played when they run low. Each song shows its genre, and tapping it switches the feed to that genre. Left and right arrow keys switch genres too. The Artist button plays songs by any one artist instead (pick from your most played or search for anyone, including artists you already listen to): their most played songs you haven't saved come first, then the ones you have. Each song's 30-second preview plays as soon as it's on screen and moves on when it ends. Keep (or press K) for more like it, "Not for me" to skip that artist; arrow keys move and Space pauses.
- **Playlists**: browse your playlists, remove songs, rename, clean out duplicates, and get suggested additions that fit each playlist. A + button on any song adds it to a playlist, and For you picks can be saved as a new playlist.
- **From your artists** (in For you): songs by artists you already listen to that aren't in your liked songs, playlists or recent plays, dug out of their albums.
- **Explore**: 140+ genres in 12 families, with the ones you've never touched marked. Click any genre (or type one) to see its artists, starter tracks, and nearby genres.

## Run it

Requires Node.js 22.5 or newer.

```
npm install
npm start
```

Open **http://127.0.0.1:8888**. Use `127.0.0.1`, not `localhost`, so the login cookie and the Spotify redirect match.

Without Spotify keys, the site runs in **demo mode**: sign up, then click "Try with demo data" to explore with an invented listener and catalog.

## Connect real Spotify

1. Go to https://developer.spotify.com/dashboard and create an app. Choose the "Web API".
2. In the app's settings, add the Redirect URI `http://127.0.0.1:8888/callback`.
3. Copy `.env.example` to `.env` and fill in `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET`.
4. Restart the server.

If you connected Spotify before playlist features were added, reconnect once (Playlists page → Reconnect Spotify) so Deep Cuts gets permission to read your liked songs and read/edit your playlists.

**Development Mode limits:** new Spotify apps start in Development Mode. Only Spotify accounts you add under *User Management* in the dashboard can connect, and there's a small cap on how many. Opening it to everyone requires applying to Spotify for extended quota.

**Genres come from MusicBrainz or Last.fm:** Spotify no longer returns artist genres (or popularity scores) to new apps. The first time you connect, Deep Cuts looks up each of your artists on MusicBrainz (free, no key, about a minute for 80 artists) and caches the results, and the page fills in as they arrive. For faster lookups and better tags, add a free Last.fm key as `LASTFM_API_KEY` in `.env`. Because popularity is gone too, the Mainstream score is hidden for real accounts.

**Similar artists come from Deezer and ListenBrainz (no keys needed):** "For you" seeds mostly from what you play now (your last ~50 plays, your 4-week top artists and songs you've liked recently; all-time favourites count only a little), gathers their related artists, and ranks candidates by how many of your current favourites point to them, with a boost when the candidate's own related artists point back to your favourites or to anything else you've saved. Artists only one of your favourites points to count for less. Anyone you've already saved or marked "Not for me" is left out, and the bigger an artist is, the more gently they're ranked down (a huge star you've never saved has probably been heard and passed on). Seeds include up to 80 artists from your liked songs, weighted by how recently you liked them. Each pick is one of the artist's popular songs you haven't heard. Deezer's related artists lead, and ListenBrainz's similar artists (built from what real listeners play in the same sessions) confirm them: names on both lists move up. ListenBrainz needs MusicBrainz artist ids, which are looked up slowly in the background (about one every 2 seconds) and cached, so it joins in from the second visit on.

**Previews:** the play button on a song plays a 30-second clip from Deezer (Spotify no longer gives new apps preview clips). If Deezer has no clip, Spotify's own player opens under the song instead.

**Learns from what you keep:** every similar artist "For you" shows is remembered with the favourites that led to it. If that artist later turns up in your liked songs or your own playlists, it counts as kept: it becomes a seed for future picks and the favourites behind it count for more. Artists you mark "Not for me" count against the favourites that suggested them.

**Listening history:** Spotify only shows your last 50 plays, so the server saves them: once an hour for each connected account (one Spotify call each) and whenever your profile is rebuilt. Picks then seed from your last 60 days of plays, with recent ones counting most (a play from two weeks ago counts half as much), and skip artists you've played in that time. History older than about a year is deleted. My listening shows how much has been saved.

**Deep Cuts Weekly:** turn it on from the Playlists page and you get a private playlist in your Spotify with 30 fresh picks, swapped out every 7 days. The server checks hourly, so it updates as long as Deep Cuts is running (if the computer was off, it catches up shortly after the next start). Turning it off keeps the playlist; it just stops updating. If you delete it in Spotify, the next update makes a new one.

**Why recommendations are home-grown:** Spotify no longer gives new apps access to its `/recommendations`, related-artists, or audio-features endpoints. Deep Cuts builds picks itself from your top artists' genres, a genre-neighbour map, and Spotify search.

## Deploying

Set `APP_URL` to your public `https://` address and add `<APP_URL>/callback` as a Redirect URI in the Spotify dashboard. Cookies become `Secure` automatically over https. Data lives in `data/app.db` (SQLite), so use a host with a persistent disk.

## Structure

```
src/server.js   routes: accounts, sessions, Spotify OAuth, API
src/auth.js     scrypt password hashing, hashed session tokens, rate limiting
src/spotify.js  OAuth + Spotify Web API client (reads your music, edits your playlists)
src/engine.js   listening analysis, recommendations, genre map
src/genres.js   artist genre lookups (Last.fm / MusicBrainz) with a permanent cache
src/similar.js  similar artists (Deezer + ListenBrainz, cached two weeks), song choice, preview clips
src/taste.js    learning from picks you kept or skipped
src/weekly.js   the Deep Cuts Weekly playlist and its hourly refresh check
src/history.js  saved listening history (hourly recent-plays collection) and recency-weighted play counts
src/keeps.js    songs kept in Discover and the Deep Cuts Keeps playlist
src/demo.js     fake catalog for demo mode
src/db.js       SQLite schema (node:sqlite, no native deps)
public/         landing page, app page, styles, client script
```
