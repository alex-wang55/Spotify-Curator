# Deep Cuts

A website where people create an account, connect Spotify, see their listening analyzed, and discover new songs and genres.

- **My listening**: listener type, mainstream and variety scores, top genres, genre families, how your taste is shifting, top artists and tracks (4 weeks / 6 months / all time), release eras, and a listening clock.
- **For you**: song picks from artists you haven't played. An adventure dial mixes genres you love, neighbouring genres, and wildcards.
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

**Development Mode limits:** new Spotify apps start in Development Mode. Only Spotify accounts you add under *User Management* in the dashboard can connect, and there's a small cap on how many. Opening it to everyone requires applying to Spotify for extended quota.

**Genres come from MusicBrainz or Last.fm:** Spotify no longer returns artist genres (or popularity scores) to new apps. The first time you connect, Deep Cuts looks up each of your artists on MusicBrainz (free, no key, about a minute for 80 artists) and caches the results, and the page fills in as they arrive. For faster lookups and better tags, add a free Last.fm key as `LASTFM_API_KEY` in `.env`. Because popularity is gone too, the Mainstream score is hidden for real accounts.

**Why recommendations are home-grown:** Spotify no longer gives new apps access to its `/recommendations`, related-artists, or audio-features endpoints. Deep Cuts builds picks itself from your top artists' genres, a genre-neighbour map, and Spotify search.

## Deploying

Set `APP_URL` to your public `https://` address and add `<APP_URL>/callback` as a Redirect URI in the Spotify dashboard. Cookies become `Secure` automatically over https. Data lives in `data/app.db` (SQLite), so use a host with a persistent disk.

## Structure

```
src/server.js   routes: accounts, sessions, Spotify OAuth, API
src/auth.js     scrypt password hashing, hashed session tokens, rate limiting
src/spotify.js  OAuth + read-only Spotify Web API client
src/engine.js   listening analysis, recommendations, genre map
src/genres.js   artist genre lookups (Last.fm / MusicBrainz) with a permanent cache
src/demo.js     fake catalog for demo mode
src/db.js       SQLite schema (node:sqlite, no native deps)
public/         landing page, app page, styles, client script
```
