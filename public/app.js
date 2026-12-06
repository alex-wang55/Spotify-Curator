import { sleeve } from '/sleeve.js';

// =========================================================
// helpers
// =========================================================
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (x) => `${Math.round(x * 100)}%`;
const safeUrl = (u) => (typeof u === 'string' && u.startsWith('https://') ? u : null);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const KIND = {
  similar: { c: 'var(--forest)', label: 'similar to your artists' },
  comfort: { c: 'var(--ochre)', label: 'from genres you love' },
  adjacent: { c: 'var(--adjacent)', label: 'from neighbouring genres' },
  wildcard: { c: 'var(--wildcard)', label: 'wildcards' },
  unheard: { c: 'var(--violet)', label: 'from your artists' },
};

const icon = {
  play: '<svg class="i" viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z"/></svg>',
  stop: '<svg class="i" viewBox="0 0 24 24"><rect x="6.5" y="6.5" width="11" height="11" rx="2"/></svg>',
  x: '<svg class="i" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  out: '<svg class="i" viewBox="0 0 24 24"><path d="M7 17 17 7M8 7h9v9"/></svg>',
  search: '<svg class="i" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  shuffle: '<svg class="i" viewBox="0 0 24 24"><path d="M3 7h3c5 0 7 10 12 10h3M3 17h3c2 0 3.3-1.6 4.5-3.5M13.5 10.5C14.7 8.6 16 7 18 7h3M18 4l3 3-3 3M18 14l3 3-3 3"/></svg>',
  plus: '<svg class="i" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  refresh: '<svg class="i" viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/></svg>',
};

async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: opts.body ? { 'Content-Type': 'application/json' } : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.data = data; err.status = res.status;
    throw err;
  }
  return data;
}
const post = (path, body = {}) => api(path, { method: 'POST', body: JSON.stringify(body) });

function toast(msg) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2700);
}
function showBanner(msg) {
  const b = $('#banner');
  b.textContent = msg;
  b.classList.toggle('hidden', !msg);
}
const loading = (label) => `<div class="loading"><div class="eq"><i></i><i></i><i></i><i></i></div><div>${esc(label)}</div></div>`;
const art = (url, name, label = true) => (safeUrl(url) ? `<img src="${esc(url)}" alt="" loading="lazy">` : sleeve(name, label));

// ---------- motion ----------
function countUp(el) {
  const target = Number(el.dataset.count);
  if (!Number.isFinite(target) || reduceMotion) return (el.textContent = el.dataset.count);
  const start = performance.now(), dur = 1100;
  const tick = (now) => {
    const t = Math.min(1, (now - start) / dur);
    el.textContent = Math.round(target * (1 - Math.pow(1 - t, 3)));
    if (t < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
const io = new IntersectionObserver((entries) => entries.forEach((e) => {
  if (!e.isIntersecting) return;
  const el = e.target;
  el.classList.add('in');
  $$('[data-count]', el).forEach(countUp);
  io.unobserve(el);
}), { threshold: 0.1 });
function reveal(root) {
  $$('.rv', root).forEach((n, i) => { n.style.setProperty('--d', `${Math.min(i, 8) * 60}ms`); io.observe(n); });
}

// =========================================================
// state & boot
// =========================================================
const state = { me: null, profile: null, range: 'medium', adventure: 40, view: 'overview', genres: null, dismissed: new Set() };

async function boot() {
  const params = new URLSearchParams(location.search);
  if (params.get('error')) { showBanner(params.get('error')); history.replaceState(null, '', '/app'); }
  state.me = await api('/api/me');
  if (!state.me.user) return (location.href = '/');
  renderAccount();
  if (!state.me.spotify.connected) return showConnect();
  $('#nav').classList.remove('hidden');
  $('#navLabel').classList.remove('hidden');
  $('#cmdBtn').classList.remove('hidden');
  state.ready = true;
  const fromHash = location.hash.slice(1);
  switchView(['overview', 'discover', 'feed', 'explore', 'playlists'].includes(fromHash) ? fromHash : 'overview');
}

function renderAccount() {
  const { user, spotify } = state.me;
  $('#avatar').textContent = (user.name[0] || '?').toUpperCase();
  $('#meName').textContent = user.name;
  $('#meSpotify').innerHTML = spotify?.connected ? `<i></i>${esc(spotify.demo ? 'Demo data' : spotify.displayName)}` : 'Spotify not connected';
  $('#refreshBtn').classList.toggle('hidden', !spotify?.connected);
  $('#disconnectBtn').classList.toggle('hidden', !spotify?.connected);
}

function showConnect() {
  const v = $('#connectView');
  v.classList.remove('hidden');
  $('#previewStack').innerHTML = ['Honey', 'Undertow', 'Room Tone'].map((n) => `<div class="sl">${sleeve(n, false)}</div>`).join('');
  if (!state.me.spotifyConfigured) {
    const btn = $('#connectBtn');
    btn.removeAttribute('href');
    btn.setAttribute('aria-disabled', 'true');
    btn.style.opacity = '.4';
    btn.style.pointerEvents = 'none';
    $('#connectNote').textContent = "Spotify sign-in isn't set up on this server yet (see README.md). Demo data lets you try everything in the meantime.";
  }
  reveal(v);
}

// ---------- account menu ----------
$('#accountBtn').addEventListener('click', (e) => {
  e.stopPropagation();
  const menu = $('#accountMenu');
  menu.classList.toggle('hidden');
  $('#accountBtn').setAttribute('aria-expanded', String(!menu.classList.contains('hidden')));
});
document.addEventListener('click', (e) => { if (!e.target.closest('.side-foot')) $('#accountMenu').classList.add('hidden'); });
$('#resetHiddenBtn').addEventListener('click', async () => {
  $('#accountMenu').classList.add('hidden');
  if (!confirm('Bring back all artists and songs you marked "Not for me"?')) return;
  const r = await post('/api/feedback/reset').catch(handleError);
  if (r) toast(r.cleared ? `Unhid ${r.cleared} item${r.cleared === 1 ? '' : 's'}` : 'Nothing was hidden');
});
$('#logoutBtn').addEventListener('click', async () => { await post('/api/logout'); location.href = '/'; });
$('#disconnectBtn').addEventListener('click', async () => { await post('/api/spotify/disconnect'); location.href = '/app'; });
$('#deleteBtn').addEventListener('click', async () => {
  if (!confirm('Delete your account and all saved data? This cannot be undone.')) return;
  await api('/api/account', { method: 'DELETE', body: '{}' });
  location.href = '/';
});
$('#refreshBtn').addEventListener('click', refreshData);
$('#demoBtn').addEventListener('click', async () => { await post('/api/spotify/demo'); location.href = '/app'; });

async function refreshData() {
  $('#accountMenu').classList.add('hidden');
  state.genres = null;
  $$('.view').forEach((v) => delete v.dataset.ready);
  $(`#view-${state.view}`).innerHTML = loading('Pulling fresh data from Spotify');
  state.profile = await api('/api/profile?refresh=1').catch(handleError);
  switchView(state.view);
  watchEnrich();
  toast('Your data is up to date');
}

// ---------- background genre lookup (Spotify no longer shares genres with new apps) ----------
let enrichTimer = null;
function renderEnrichNote() {
  const e = state.profile?.enrich;
  const note = $('#enrichNote');
  if (!e?.running) { note.classList.add('hidden'); return; }
  note.classList.remove('hidden');
  const pctDone = e.total ? Math.round((e.done / e.total) * 100) : 0;
  note.innerHTML = `<div class="eq"><i></i><i></i><i></i><i></i></div>
    <div><b>Finding your genres… ${e.done} of ${e.total} artists</b>
    <p>Spotify doesn't share genres with new apps, so we're looking your artists up on ${esc(e.source)}. This only happens once, and the page fills in as results arrive.</p>
    <div class="tr"><i style="width:${pctDone}%"></i></div></div>`;
}
function watchEnrich() {
  clearTimeout(enrichTimer);
  renderEnrichNote();
  if (!state.profile?.enrich?.running) return;
  enrichTimer = setTimeout(async () => {
    const next = await api('/api/profile').catch(() => null);
    if (!next) return watchEnrich();
    const changed = next.genres.length !== state.profile.genres.length || next.generatedAt !== state.profile.generatedAt;
    state.profile = next;
    if (changed) {
      // New genres arrived: redraw the current page and let the others rebuild when opened.
      state.genres = null;
      $$('.view').forEach((v) => { if (v.id !== `view-${state.view}` || state.view !== 'discover') delete v.dataset.ready; });
      if (state.view !== 'discover') {
        const y = scrollY;
        switchView(state.view).then(() => scrollTo(0, y));
      }
    }
    watchEnrich();
  }, 3000);
}

function handleError(err) {
  showBanner(err.message);
  if (err.data?.needsSpotify) location.href = '/app';
  return null;
}

// =========================================================
// navigation
// =========================================================
function moveIndicator() {
  const b = $('#nav [aria-selected="true"]');
  const ind = $('#navInd');
  if (!b || !ind) return;
  ind.style.width = `${b.offsetWidth}px`;
  ind.style.height = `${b.offsetHeight}px`;
  ind.style.transform = `translate(${b.offsetLeft}px, ${b.offsetTop}px)`;
}
addEventListener('resize', moveIndicator);
document.fonts?.ready.then(moveIndicator);
$$('[data-view]').forEach((b) => b.addEventListener('click', () => {
  // Clicking Playlists again from inside a playlist goes back to the list.
  if (b.dataset.view === 'playlists' && state.view === 'playlists') { state.openPlaylist = null; delete $('#view-playlists').dataset.ready; }
  switchView(b.dataset.view);
}));

async function switchView(view) {
  if (state.view !== view) stopPreview(); // leaving a page stops its preview
  state.view = view;
  history.replaceState(null, '', `#${view}`);
  $$('[data-view]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === view)));
  moveIndicator();
  $$('.view').forEach((v) => v.classList.toggle('hidden', v.id !== `view-${view}`));
  scrollTo({ top: 0 });
  const el = $(`#view-${view}`);
  if (!state.profile) {
    el.innerHTML = loading('Analyzing your listening');
    state.profile = await api('/api/profile').catch(handleError);
    if (!state.profile) return (el.innerHTML = '');
    watchEnrich();
  }
  if (view === 'overview') renderOverview(el);
  if (view === 'discover' && !el.dataset.ready) renderDiscover(el);
  if (view === 'feed') { if (!el.dataset.ready) renderFeed(el); else resumeFeed(); }
  if (view === 'explore' && !el.dataset.ready) renderExplore(el);
  if (view === 'playlists' && !el.dataset.ready) renderPlaylists(el);
}

// =========================================================
// overview
// =========================================================
function greeting() {
  const h = new Date().getHours();
  return h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}
const titleCase = (g) => String(g).replace(/(^|[\s&-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
function isLight(hex) {
  const n = parseInt(String(hex).replace('#', ''), 16);
  if (!Number.isFinite(n)) return false;
  return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 > 0.62;
}

function renderOverview(el) {
  const p = state.profile, s = p.stats;
  const famColor = Object.fromEntries(p.families.map((f) => [f.name, f.color]));
  const maxGenre = p.genres[0]?.share || 1;
  const first = esc(state.me.user.name.split(' ')[0]);
  const tint = p.families[0]?.color || '#3049d1';
  const topGenre = p.genres[0]?.name;
  const rising = p.shifts.rising[0];
  const covers = [...p.ranges.short.tracks, ...p.ranges.medium.tracks].slice(0, 3);
  const r = p.ranges[state.range];

  el.innerHTML = `
    <div class="page-head rv">
      <div><h1>${greeting()}, ${first}</h1><p>Your listening report, built from the last 4 weeks, 6 months and all time.${p.history?.plays ? ` Saving your plays since ${new Date(p.history.since).toLocaleDateString('en', { month: 'short', day: 'numeric' })} (${p.history.plays.toLocaleString()} so far), so picks follow what you play.` : ''}</p></div>
      <button class="btn sm" id="refreshInline">${icon.refresh} Refresh</button>
    </div>

    <section class="story rv ${isLight(tint) ? 'light' : ''}" style="--tc:${tint};--tf:${isLight(tint) ? 'var(--ink)' : '#fff'}">
      <div class="art-stack" aria-hidden="true">${covers.map((t) => `<div class="sl">${art(t.image, t.album || t.name, false)}</div>`).join('')}</div>
      <div class="lbl">Your listener type</div>
      <h2>${esc(s.personality.title)}</h2>
      <p class="sent">${topGenre
        ? `Across <em><span data-count="${s.uniqueArtists}">0</span> artists</em> and <em>${s.uniqueGenres} genres</em>, your sound leans <em>${esc(titleCase(topGenre))}</em>.${rising && rising !== topGenre ? ` Lately you've been drifting toward <em>${esc(titleCase(rising))}</em>.` : ''}`
        : esc(s.personality.blurb)}</p>
      <div class="meters">
        ${meter('Mainstream', s.mainstream)}
        ${meter('Variety', s.diversity)}
      </div>
    </section>

    <div class="secs">
      <section class="sec rv">
        <div class="sec-l"><h2>Genres</h2><p>What you play most, ranked. Pick one to dig into it.</p></div>
        <div class="split">
          ${p.genres.length ? `<div class="rank">${p.genres.slice(0, 8).map((g, i) => `
            <button data-genre="${esc(g.name)}" style="--c:${famColor[g.family] || '#a39c90'};--w:${(g.share / maxGenre) * 100}%;--bd:${i * 70 + 150}ms">
              <span class="n">${String(i + 1).padStart(2, '0')}</span><span class="nm">${esc(g.name)}</span><span class="pc">${pct(g.share)}</span>
              <span class="tr"><i></i></span>
            </button>`).join('')}</div>` : `<p class="t2">Spotify didn't share genre tags for your artists.</p>`}
          <div>
            <h3 class="sub-h">By family</h3>
            <div class="pstrip">${p.families.map((f) => `<span title="${esc(f.name)} ${pct(f.share)}" style="--c:${f.color};--w:${f.share}"></span>`).join('')}</div>
            <div class="fam-list">${p.families.slice(0, 8).map((f) => `<div style="--c:${f.color}"><i></i>${esc(f.name)}<b>${pct(f.share)}</b></div>`).join('')}</div>
          </div>
        </div>
      </section>

      <section class="sec rv">
        <div class="sec-l"><h2>Artists</h2><p>Who you've had on repeat.</p>${rangeToggle()}</div>
        <div class="row">${r.artists.slice(0, 15).map((a) => `
          <a class="artist" ${safeUrl(a.url) ? `href="${esc(a.url)}" target="_blank" rel="noopener"` : ''}>
            <div class="pic">${art(a.image, a.name, false)}</div>
            <div class="nm">${esc(a.name)}</div>
            <div class="meta">${esc(a.genres[0] || '')}</div>
          </a>`).join('') || '<p class="t2">No top artists for this period yet.</p>'}
        </div>
      </section>

      <section class="sec rv">
        <div class="sec-l"><h2>Tracks</h2><p>Your most played songs, and where your taste is heading.</p>${rangeToggle()}</div>
        <div class="split">
          <div class="tlist">${r.tracks.slice(0, 8).map((t, i) => `
            <a class="trk" ${safeUrl(t.url) ? `href="${esc(t.url)}" target="_blank" rel="noopener"` : ''}>
              <span class="n">${i + 1}</span>
              <span class="art">${art(t.image, t.album || t.name, false)}</span>
              <span style="min-width:0"><div class="t">${esc(t.name)}</div><div class="a">${esc(t.artists.join(', '))}</div></span>
              <span class="y">${t.year || ''}</span>
            </a>`).join('') || '<p class="t2">No top tracks for this period yet.</p>'}
          </div>
          <div>
            <h3 class="sub-h">Rising lately</h3>
            <div class="shift-list" style="margin-bottom:26px">${p.shifts.rising.map((g) => `<button class="up" data-genre="${esc(g)}"><span class="ar">↑</span>${esc(g)}</button>`).join('') || '<p class="t3">Nothing new lately.</p>'}</div>
            <h3 class="sub-h">Cooling off</h3>
            <div class="shift-list">${p.shifts.fading.map((g) => `<button class="down" data-genre="${esc(g)}"><span class="ar">↓</span>${esc(g)}</button>`).join('') || '<p class="t3">All steady.</p>'}</div>
          </div>
        </div>
      </section>

      <section class="sec rv">
        <div class="sec-l"><h2>Habits</h2><p>When you press play, and which decades you go back to.</p></div>
        <div class="split">
          ${p.recent.length ? radialClock(p.recent) : '<p class="t2">No recent plays to chart.</p>'}
          <div>
            <h3 class="sub-h">Release decades of your top tracks</h3>
            ${columns(p.decades.map((d) => ({ label: d.decade, value: d.count, title: `${d.decade}: ${d.count} tracks` })))}
          </div>
        </div>
      </section>
    </div>`;

  $$('[data-range]', el).forEach((b) => b.addEventListener('click', () => {
    state.range = b.dataset.range;
    const y = scrollY;
    renderOverview(el);
    $$('.rv', el).forEach((n) => n.classList.add('in'));
    scrollTo(0, y);
  }));
  $$('[data-genre]', el).forEach((b) => b.addEventListener('click', () => openGenre(b.dataset.genre)));
  $('#refreshInline', el).addEventListener('click', refreshData);
  reveal(el);
}

function meter(label, value) {
  if (value === null || value === undefined) return '';
  return `<div class="meter"><div class="k"><span>${esc(label)}</span><span>${value}/100</span></div><div class="tr"><i style="--w:${value}%"></i></div></div>`;
}

function rangeToggle() {
  const opts = [['short', '4 weeks'], ['medium', '6 months'], ['long', 'All time']];
  return `<span class="seg">${opts.map(([k, l]) => `<button data-range="${k}" aria-pressed="${state.range === k}">${l}</button>`).join('')}</span>`;
}

function columns(items) {
  if (!items.length) return '<p class="t2">Not enough data yet.</p>';
  const max = Math.max(...items.map((i) => i.value)) || 1;
  return `<div class="cols">${items.map((it, i) => `
    <div class="c ${it.value === max ? 'top' : ''}" title="${esc(it.title)}"><i style="--h:${(it.value / max) * 100}%;--bd:${i * 30 + 100}ms"></i><span>${esc(it.label)}</span></div>`).join('')}</div>`;
}

function radialClock(recent) {
  const hours = new Array(24).fill(0);
  for (const r of recent) hours[new Date(r.playedAt).getHours()]++;
  const max = Math.max(...hours) || 1;
  const peak = hours.indexOf(max);
  const fmt = (h) => `${h % 12 || 12}${h < 12 ? 'am' : 'pm'}`;
  const vibe = peak < 5 ? "You're a night owl." : peak < 12 ? "You're a morning listener." : peak < 17 ? 'Afternoons are your time.' : peak < 21 ? "You're an evening listener." : 'Late nights are your time.';
  const cx = 100, cy = 100, r0 = 44, L = 50;
  const lines = hours.map((v, h) => {
    const a = (h / 24) * Math.PI * 2 - Math.PI / 2;
    const len = v ? 8 + (v / max) * L : 3;
    const [c, s] = [Math.cos(a), Math.sin(a)];
    const col = h === peak ? 'var(--tomato)' : v ? 'var(--ink)' : 'var(--surface-3)';
    return `<line pathLength="1" x1="${(cx + r0 * c).toFixed(1)}" y1="${(cy + r0 * s).toFixed(1)}" x2="${(cx + (r0 + len) * c).toFixed(1)}" y2="${(cy + (r0 + len) * s).toFixed(1)}" stroke="${col}" style="--bd:${h * 25}ms"><title>${fmt(h)}: ${v} plays</title></line>`;
  }).join('');
  const labels = [[0, '12a'], [6, '6a'], [12, '12p'], [18, '6p']].map(([h, t]) => {
    const a = (h / 24) * Math.PI * 2 - Math.PI / 2;
    return `<text x="${cx + (r0 - 14) * Math.cos(a)}" y="${cy + (r0 - 14) * Math.sin(a)}">${t}</text>`;
  }).join('');
  return `<div class="clock">
    <svg viewBox="0 0 200 200" role="img" aria-label="Plays by hour of day">${lines}${labels}</svg>
    <div><h3 class="sub-h">Peak listening hour</h3><div class="big">${fmt(peak)}</div><p>${vibe} Based on your last ${recent.length} plays.</p></div>
  </div>`;
}

// =========================================================
// for you
// =========================================================
const dialWord = (a) => (a < 20 ? 'Familiar' : a < 45 ? 'Balanced' : a < 70 ? 'Adventurous' : 'Wild card');

function renderDiscover(el) {
  el.dataset.ready = '1';
  state.forMode = state.forMode || 'new';
  const canLibrary = state.me.spotify.playlists;
  el.innerHTML = `
    <div class="page-head rv">
      <div><h1>For you</h1><p id="forSub"></p></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        ${canLibrary ? `<button class="btn" id="saveAll">${icon.plus} Save as playlist</button>` : ''}
        <button class="btn dark" id="reroll">${icon.shuffle} New picks</button>
      </div>
    </div>
    ${state.me.spotify.demo ? '' : `<div class="seg mode-seg rv" role="tablist">
      <button data-mode="new" aria-pressed="${state.forMode === 'new'}">New artists</button>
      <button data-mode="unheard" aria-pressed="${state.forMode === 'unheard'}">From your artists</button>
    </div>`}
    <div class="panel rv" id="dialPanel">
      <div class="dial-h"><b>How adventurous?</b><span id="advWord"><strong>${dialWord(state.adventure)}</strong></span></div>
      <input type="range" id="adv" min="0" max="100" step="1" value="${state.adventure}" style="--v:${state.adventure}%" aria-label="Adventure level">
      <div class="ticks"><span>Stay close to home</span><span>Next door</span><span>Surprise me</span></div>
      <div class="mix" id="mix"></div>
    </div>
    <div id="recs"></div>`;

  const adv = $('#adv', el);
  let t;
  adv.addEventListener('input', () => {
    const v = Number(adv.value);
    adv.style.setProperty('--v', `${v}%`);
    $('#advWord', el).innerHTML = `<strong>${dialWord(v)}</strong>`;
    clearTimeout(t);
    t = setTimeout(() => { state.adventure = v; loadRecs(); }, 450);
  });
  $$('[data-mode]', el).forEach((b) => b.addEventListener('click', () => {
    state.forMode = b.dataset.mode;
    $$('[data-mode]', el).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    loadRecs();
  }));
  $('#reroll', el).addEventListener('click', loadRecs);
  $('#saveAll', el)?.addEventListener('click', async () => {
    const uris = (state.currentRecs || []).filter((x) => x.uri && !state.dismissed.has(x.id)).map((x) => x.uri);
    if (!uris.length) return toast('Nothing to save yet');
    const label = state.forMode === 'unheard' ? 'From my artists' : 'New artists';
    const name = await askText('Save these picks as a playlist', `Deep Cuts: ${label}, ${new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`, 'Create playlist');
    if (!name) return;
    const { playlist } = await post('/api/playlists', { name, uris: uris.slice(0, 100) }).catch((e) => (handleError(e), {}));
    if (playlist) { state.playlists = null; toast(`Saved ${uris.length} songs to "${playlist.name}"`); }
  });
  reveal(el);
  loadRecs();
}

async function loadRecs() {
  const box = $('#recs');
  const unheard = state.forMode === 'unheard';
  $('#dialPanel').classList.toggle('hidden', unheard);
  $('#forSub').textContent = unheard
    ? "Songs by artists you already love that aren't in your liked songs, playlists or recent plays."
    : 'Artists that fans of your favourites love, all new to you. Turn up the dial to wander further.';
  box.innerHTML = unheard
    ? `${loading('Checking your liked songs and playlists. The first time can take a few seconds')}`
    : `<div class="skel">${'<div></div>'.repeat(8)}</div>`;
  const data = await api(unheard ? '/api/unheard' : `/api/recommendations?adventure=${state.adventure}`).catch((e) => {
    if (e.data?.needsScopes) return { needsScopes: true };
    return handleError(e);
  });
  if (!data) return (box.innerHTML = '');
  if (data.needsScopes) return (box.innerHTML = reconnectPanel('To find songs you haven\'t heard, Deep Cuts needs to see your liked songs and playlists.'));
  if (!unheard) {
    $('#mix').innerHTML = Object.entries(KIND).filter(([k]) => data.mix[k]).map(([k, v]) =>
      `<span><span class="dot" style="--c:${v.c}"></span><b>${data.mix[k]}</b> ${v.label}</span>`).join('') +
      (data.learned && (data.learned.kept || data.learned.skipped)
        ? `<span class="learned" title="Artists from earlier picks that you liked or added to a playlist, or marked Not for me">Learning from ${[
          data.learned.kept ? `<b>${data.learned.kept}</b> you kept` : '',
          data.learned.skipped ? `<b>${data.learned.skipped}</b> you skipped` : '',
        ].filter(Boolean).join(' and ')}</span>`
        : '');
  }
  const tracks = data.tracks.filter((t) => !state.dismissed.has(t.id));
  state.currentRecs = tracks;
  if (!tracks.length) {
    box.innerHTML = `<div class="panel empty" style="margin-top:24px">${unheard
      ? "Looks like you've already saved everything we found from your top artists. Try again for different albums."
      : 'Nothing new came back this time. Try new picks or move the slider.'}</div>`;
    return;
  }
  box.innerHTML = (data.note ? `<div class="banner" style="margin:24px 0 0;background:var(--surface);border-color:var(--line);color:var(--text-2)">${esc(data.note)}</div>` : '') +
    `<div class="recs">${tracks.map(recCard).join('')}</div>`;
  $$('.rec', box).forEach((c, i) => { c.classList.add('rv'); c.style.setProperty('--d', `${Math.min(i, 12) * 45}ms`); io.observe(c); });
  wireRecs(box);
}

function reconnectPanel(why) {
  return `<div class="panel reconnect" style="margin-top:24px">
    <div><h3>Allow playlist access</h3><p>${esc(why)} You'll be sent to Spotify to approve it, then right back here.</p></div>
    <a class="btn dark" href="/auth/spotify">Reconnect Spotify</a>
  </div>`;
}

function tagFor(t) {
  if (t.genre) return `<button class="gtag" data-genre="${esc(t.genre)}"><span class="dot" style="--c:${KIND[t.kind].c}"></span>${esc(t.genre)}</button>`;
  const label = t.kind === 'unheard' ? `New from ${t.artists[0]}` : 'Similar artist';
  return `<span class="gtag static"><span class="dot" style="--c:${KIND[t.kind]?.c || 'var(--ink)'}"></span>${esc(label)}</span>`;
}

function recCard(t) {
  const url = safeUrl(t.url);
  const canAdd = state.me.spotify.playlists && t.uri;
  return `<article class="rec">
    <div class="cover">
      ${art(t.image, t.album || t.name)}
      <button class="x" data-dismiss="${esc(t.id)}" data-artist="${esc(t.artists[0] || '')}" data-title="${esc(t.name)}" aria-label="Not for me" title="Not for me">${icon.x}</button>
      ${canAdd ? `<button class="add" data-add="${esc(t.uri)}" data-title="${esc(t.name)}" aria-label="Add ${esc(t.name)} to a playlist" title="Add to playlist">${icon.plus}</button>` : ''}
      ${!t.demo && t.id ? `<button class="play" data-play="${esc(t.id)}" data-artist="${esc(t.artists[0] || '')}" data-title="${esc(t.name)}" aria-label="Preview ${esc(t.name)}">${icon.play}</button>` : ''}
    </div>
    <div class="meta">
      <div class="title" title="${esc(t.name)}">${esc(t.name)}</div>
      <div class="by">${esc(t.artists.join(', '))}${t.year ? ` · ${t.year}` : ''}</div>
      ${tagFor(t)}
      <div class="why">${esc(t.reason)}</div>
      ${url ? `<a class="open" href="${esc(url)}" target="_blank" rel="noopener">Open in Spotify ${icon.out.replace('class="i"', 'class="i" style="width:13px;height:13px"')}</a>` : ''}
      <div class="player"></div>
    </div>
  </article>`;
}

function embed(id) {
  return `<iframe src="https://open.spotify.com/embed/track/${encodeURIComponent(id)}?theme=0" allow="autoplay; clipboard-write; encrypted-media; picture-in-picture" loading="lazy" title="Spotify player"></iframe>`;
}

// ---------------------------------------------------------
// previews: one 30-second clip at a time (from Deezer), with a progress ring on the button.
// If there's no clip, fall back to Spotify's own player under the song.
// ---------------------------------------------------------
const preview = { audio: new Audio(), btn: null, embedBox: null, cache: new Map() };
preview.audio.preload = 'none';
preview.audio.volume = 0.85;

function playBtnState(b, on) {
  if (on) {
    b.dataset.idle = b.dataset.idle || b.innerHTML;
    b.innerHTML = b.classList.contains('play') ? icon.stop : icon.stop.replace('class="i"', 'class="i" style="fill:currentColor;stroke:none"');
  } else if (b.dataset.idle) {
    b.innerHTML = b.dataset.idle;
  }
  b.classList.toggle('on', on);
  b.classList.remove('pv-wait');
  b.style.removeProperty('--p');
  b.setAttribute('aria-pressed', String(on));
}

function stopPreview() {
  preview.audio.pause();
  if (preview.btn) playBtnState(preview.btn, false);
  if (preview.embedBox) preview.embedBox.innerHTML = '';
  preview.btn = null;
  preview.embedBox = null;
}

// Clip links from Deezer stop working after ~15 minutes, so a saved one is only reused until
// the server says it expires; `fresh` asks the server for a brand-new link.
async function clipFor(b, fresh = false) {
  const key = `${b.dataset.artist}|${b.dataset.title}`;
  const saved = preview.cache.get(key);
  if (!fresh && saved !== undefined && (!saved || Date.now() < saved.expiresAt)) return saved;
  const q = new URLSearchParams({ artist: b.dataset.artist || '', title: b.dataset.title || '' });
  if (fresh) q.set('fresh', '1');
  const clip = (await api(`/api/preview?${q}`).catch(() => null))?.preview || null;
  if (clip && !clip.expiresAt) clip.expiresAt = Date.now() + 10 * 60_000;
  preview.cache.set(key, clip);
  return clip;
}

function playClip(url) {
  preview.audio.src = url;
  return preview.audio.play();
}

async function togglePreview(b) {
  if (preview.btn === b) return stopPreview();
  stopPreview();
  preview.btn = b;
  playBtnState(b, true);
  b.classList.add('pv-wait');
  let clip = await clipFor(b);
  if (preview.btn !== b) return; // another song was started meanwhile
  if (!clip) {
    b.classList.remove('pv-wait');
    const box = b.closest('.rec, .rv, .trk-wrap, .fcard')?.querySelector('.player');
    if (box && b.dataset.play) { box.innerHTML = embed(b.dataset.play); preview.embedBox = box; }
    else { stopPreview(); toast('No preview for this one.'); }
    return;
  }
  try {
    await playClip(clip.url);
  } catch {
    // The link may have just expired: get a fresh one and try once more.
    clip = await clipFor(b, true);
    if (preview.btn !== b) return;
    try { if (!clip) throw new Error('none'); await playClip(clip.url); } catch { stopPreview(); toast("Couldn't play the preview."); return; }
  }
  if (preview.btn === b) b.classList.remove('pv-wait');
}

preview.audio.addEventListener('timeupdate', () => {
  const b = preview.btn;
  if (!b) return;
  if (!b.isConnected) return stopPreview(); // its card was removed or the view changed
  const d = preview.audio.duration || 30;
  b.style.setProperty('--p', String(Math.min(1, preview.audio.currentTime / d)));
});
preview.audio.addEventListener('ended', stopPreview);
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-play]');
  if (b) { e.preventDefault(); togglePreview(b); }
});

function wireRecs(root) {
  $$('[data-dismiss]', root).forEach((b) => b.addEventListener('click', () => {
    state.dismissed.add(b.dataset.dismiss);
    const card = b.closest('.rec');
    card.classList.add('gone');
    setTimeout(() => card.remove(), 300);
    // Remember it on the server: hide the artist for new-artist picks, just the song otherwise.
    const byArtist = state.forMode !== 'unheard' && b.dataset.artist && !state.me.spotify.demo;
    post('/api/feedback', byArtist
      ? { kind: 'artist', value: b.dataset.artist, label: b.dataset.artist }
      : { kind: 'track', value: b.dataset.dismiss, label: b.dataset.title }).catch(() => {});
    toast(byArtist ? `Got it. No more ${b.dataset.artist}.` : "Got it. We'll skip that one.");
  }));
  wireAddButtons(root);
  $$('[data-genre]', root).forEach((b) => b.addEventListener('click', () => openGenre(b.dataset.genre)));
}


// =========================================================
// discover feed: scroll through songs, each plays its preview when it's on screen
// =========================================================
const feed = { tracks: [], loading: false, active: -1, kept: new Set(), ended: false, settle: 0, genre: localStorage.getItem('dc.feedGenre') || '', genres: null, req: 0 };
const capWords = (g) => String(g).replace(/(^|[\s-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase()).replace(/\bR&b\b/, 'R&B');
const saveFeedGenre = (name) => { try { if (name) localStorage.setItem('dc.feedGenre', name); else localStorage.removeItem('dc.feedGenre'); } catch { /* private mode */ } };
// Artist mode: songs by one artist ({ name, id } or null), remembered like the genre.
feed.artist = (() => { try { return JSON.parse(localStorage.getItem('dc.feedArtist')) || null; } catch { return null; } })();
const saveFeedArtist = (a) => { try { if (a) localStorage.setItem('dc.feedArtist', JSON.stringify(a)); else localStorage.removeItem('dc.feedArtist'); } catch { /* private mode */ } };
const feedLabel = () => feed.artist ? feed.artist.name : feed.genre ? capWords(feed.genre) : 'All my taste';
const feedLoadingText = () => feed.artist ? `Finding songs by ${feed.artist.name}` : feed.genre ? `Finding ${capWords(feed.genre)} songs for you` : 'Finding songs for you';
const searchIcon = '<svg class="i" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
const heartIcon = '<svg class="i" viewBox="0 0 24 24"><path d="M12 20.5s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.6a4.3 4.3 0 0 1 7.5 2.7c0 5.6-7.5 10.2-7.5 10.2z"/></svg>';

async function renderFeed(el) {
  el.dataset.ready = '1';
  if (state.me.spotify.demo) {
    el.innerHTML = `<div class="page-head"><div><h1>Discover</h1></div></div>
      <div class="panel empty">The feed plays real song previews, so it needs a real Spotify account. Disconnect demo data from the account menu, then connect Spotify.</div>`;
    return;
  }
  feed.tracks = []; feed.active = -1; feed.ended = false; feed.loading = false;
  el.innerHTML = `
    <div class="feed-wrap">
      <div class="fgenres" id="fgenres">
        <div class="fnow"><span>Now playing</span><strong id="fnowName">${esc(feedLabel())}</strong></div>
        <button class="fchip fartist-btn" id="fartistBtn" aria-haspopup="dialog" aria-expanded="false">${searchIcon}<span>Artist</span></button>
        <button class="fchip fartist-btn" id="fkeepsBtn" aria-haspopup="dialog" aria-expanded="false">${heartIcon}<span>Keeps <b id="fkeepsN">${feed.keeps?.length || ''}</b></span></button>
        <div class="fchips" id="fchips" role="tablist" aria-label="Genre"></div>
      </div>
      <div class="feed" id="feed" tabindex="-1" aria-label="Song feed"></div>
      <div class="feed-help" aria-hidden="true"><kbd>↑</kbd><kbd>↓</kbd> move · <kbd>←</kbd><kbd>→</kbd> genre · <kbd>Space</kbd> pause · <kbd>K</kbd> keep</div>
    </div>`;
  if (feed.genres) renderFeedGenres();
  $('#fartistBtn', el).addEventListener('click', (e) => { e.stopPropagation(); openArtistPicker(); });
  $('#fkeepsBtn', el).addEventListener('click', (e) => { e.stopPropagation(); openKeeps(); });
  // Songs you've kept before (so their hearts show, and the Keeps list is ready).
  api('/api/keeps').then((k) => { setKeeps(k); }).catch(() => {});
  $('#feed', el).innerHTML = `<div class="fcard fload">${loading(feedLoadingText())}</div>`;
  // Whichever card the scroll has settled on is the one playing.
  $('#feed', el).addEventListener('scroll', () => { clearTimeout(feed.settle); feed.settle = setTimeout(syncFeed, 120); }, { passive: true });
  await loadFeed(true);
}

async function loadFeed(fresh = false) {
  if (feed.loading || feed.ended) return;
  feed.loading = true;
  const req = ++feed.req;
  const box = $('#feed');
  const q = new URLSearchParams();
  if (fresh) q.set('fresh', '1');
  if (feed.artist) { q.set('artist', feed.artist.name); if (feed.artist.id) q.set('artistId', feed.artist.id); }
  else if (feed.genre) q.set('genre', feed.genre);
  const data = await api(`/api/feed?${q}`).catch((err) => { if (fresh) handleError(err); return null; });
  if (req !== feed.req) return; // the genre changed while this was loading
  feed.loading = false;
  if (!box?.isConnected) return;
  if (data?.genres) {
    feed.genres = data.genres;
    // A genre that's no longer one of yours falls back to everything.
    if (!feed.artist && feed.genre && data.genre !== feed.genre) { feed.genre = ''; saveFeedGenre(''); }
    if (data.yourArtists) feed.yourArtists = data.yourArtists;
    // Deezer's spelling of the artist's name.
    if (feed.artist && data.artist?.name) { feed.artist = { name: data.artist.name, id: data.artist.id || feed.artist.id || null }; saveFeedArtist(feed.artist); }
    renderFeedGenres();
  }
  $('.fload', box)?.remove();
  if (!data) {
    if (fresh) box.innerHTML = '<div class="panel empty" style="margin:auto">Couldn\'t load the feed. Try again in a minute.</div>';
    return;
  }
  const fresh_ = data.tracks.filter((t) => !state.dismissed.has(t.id));
  if (!fresh_.length) {
    feed.ended = true;
    const where = feed.genre ? `in ${esc(capWords(feed.genre))} ` : '';
    const msg = feed.artist
      ? (feed.tracks.length ? `That's every ${esc(feed.artist.name)} song we have a preview for.` : `We couldn't find previews for ${esc(feed.artist.name)}. Try another artist.`)
      : `You've scrolled past every new artist ${where}we could find for now. Try another genre, or start again for a fresh set.`;
    box.insertAdjacentHTML('beforeend', `<div class="fcard fend"><div><h2>${feed.artist ? 'That\'s all of them' : 'That\'s everything for now'}</h2><p>${msg}</p><button class="btn dark" id="feedAgain">${feed.artist ? 'Back to my taste' : 'Start a fresh batch'}</button></div></div>`);
    if (feed.artist) { $('#feedAgain', box).addEventListener('click', () => setFeedGenre('')); return; }
    $('#feedAgain', box).addEventListener('click', () => renderFeed($('#view-feed')));
    return;
  }
  const start = feed.tracks.length;
  for (const t of fresh_) {
    // The feed already knows each clip, so playing it needs no extra lookup.
    preview.cache.set(`${t.artists[0] || ''}|${t.name}`, t.preview);
    feed.tracks.push(t);
  }
  box.insertAdjacentHTML('beforeend', fresh_.map((t, j) => feedCard(t, start + j)).join(''));
  $$('.fcard[data-i]', box).forEach((c) => { if (Number(c.dataset.i) >= start) wireFeedCard(c); });
  if (feed.active < 0) syncFeed();
}

function renderFeedGenres() {
  const box = $('#fchips');
  if (!box) return;
  const all = [{ name: '', label: 'All my taste' }, ...(feed.genres || []).map((g) => ({ name: g.name, label: capWords(g.name) }))];
  const isOn = (g) => !feed.artist && g.name === feed.genre;
  box.innerHTML = (feed.artist ? `<button class="fchip on" role="tab" aria-selected="true" data-clear-artist title="Back to genres">${esc(feed.artist.name)} <span aria-hidden="true">×</span></button>` : '')
    + all.map((g) => `<button class="fchip ${isOn(g) ? 'on' : ''}" role="tab" aria-selected="${isOn(g)}" data-genre="${esc(g.name)}">${esc(g.label)}</button>`).join('');
  $$('[data-genre]', box).forEach((b) => b.addEventListener('click', () => setFeedGenre(b.dataset.genre)));
  $('[data-clear-artist]', box)?.addEventListener('click', () => setFeedGenre(feed.genre, true));
  $('#fnowName').textContent = feedLabel();
  const on = $('.fchip.on', box);
  if (on) box.scrollTo({ left: on.offsetLeft - box.clientWidth / 2 + on.clientWidth / 2, behavior: reduceMotion ? 'auto' : 'smooth' });
}

/** Switch the feed to songs from one genre ('' = everything), starting from the top. */
function setFeedGenre(name, force = false) {
  if (!force && !feed.artist && name === feed.genre && feed.tracks.length) return;
  feed.genre = name;
  saveFeedGenre(name);
  feed.artist = null;
  saveFeedArtist(null);
  restartFeed();
}

/** Switch the feed to songs by one artist (any artist, including ones you already play). */
function setFeedArtist(a) {
  feed.artist = { name: a.name, id: a.id || null };
  saveFeedArtist(feed.artist);
  restartFeed();
}

function restartFeed() {
  stopPreview();
  feed.tracks = []; feed.active = -1; feed.ended = false; feed.loading = false;
  renderFeedGenres();
  const box = $('#feed');
  box.innerHTML = `<div class="fcard fload">${loading(feedLoadingText())}</div>`;
  box.scrollTop = 0;
  loadFeed();
}

/** The artist picker: your most played artists, or search for anyone. */
function openArtistPicker() {
  closeArtistPicker();
  const btn = $('#fartistBtn');
  const pop = document.createElement('div');
  pop.className = 'fpick';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'Play songs by an artist');
  pop.innerHTML = `<input type="search" placeholder="Search any artist" aria-label="Search any artist" autocomplete="off" spellcheck="false">
    <div class="fpick-h" id="fpickH">Your artists</div><div class="fpick-list" id="fpickList"></div>`;
  $('#fgenres').appendChild(pop);
  btn.setAttribute('aria-expanded', 'true');
  const input = $('input', pop), list = $('#fpickList', pop), head = $('#fpickH', pop);
  const show = (items, title) => {
    head.textContent = title;
    list.innerHTML = items.length
      ? items.map((a, i) => `<button class="fpick-item" data-i="${i}"><span class="mini">${art(a.image, a.name, false)}</span><span>${esc(a.name)}</span></button>`).join('')
      : '<div class="fpick-empty">No artists found.</div>';
    $$('.fpick-item', list).forEach((b) => b.addEventListener('click', () => { closeArtistPicker(); setFeedArtist(items[Number(b.dataset.i)]); }));
  };
  show(feed.yourArtists || [], 'Your artists');
  let timer = 0, seq = 0;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (!q) { show(feed.yourArtists || [], 'Your artists'); return; }
    timer = setTimeout(async () => {
      const mine = ++seq;
      const data = await api(`/api/feed/artists?q=${encodeURIComponent(q)}`).catch(() => null);
      if (mine === seq && pop.isConnected) show(data?.artists || [], 'Artists');
    }, 250);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); closeArtistPicker(); btn.focus(); }
    if (e.key === 'Enter') { e.preventDefault(); $('.fpick-item', list)?.click(); }
  });
  input.focus();
  setTimeout(() => document.addEventListener('click', onOutside), 0);
  function onOutside(e) { if (!pop.contains(e.target)) closeArtistPicker(); }
  pop.close = () => { document.removeEventListener('click', onOutside); pop.remove(); btn.setAttribute('aria-expanded', 'false'); };
}
function closeArtistPicker() { $('.fpick')?.close(); }

function stepFeedGenre(dir) {
  const names = ['', ...(feed.genres || []).map((g) => g.name)];
  const i = Math.max(0, names.indexOf(feed.genre));
  setFeedGenre(names[(i + dir + names.length) % names.length]);
}

function syncFeed() {
  const box = $('#feed');
  if (!box) return;
  const wait = (feed.lockUntil || 0) - Date.now();
  if (wait > 0) { clearTimeout(feed.settle); feed.settle = setTimeout(syncFeed, wait + 50); return; }
  let best = null, dist = Infinity;
  for (const c of $$('.fcard[data-i]', box)) {
    const d = Math.abs(c.offsetTop - box.offsetTop - box.scrollTop);
    if (d < dist) { dist = d; best = c; }
  }
  if (best) activateFeedCard(Number(best.dataset.i));
}

function feedCard(t, i) {
  const url = safeUrl(t.url);
  const canAdd = state.me.spotify.playlists;
  const kept = feed.kept.has(t.id);
  return `<article class="fcard" data-i="${i}" style="--bg:url('${esc(safeUrl(t.image) || '')}')">
    <div class="fbg" aria-hidden="true"></div>
    <div class="fcover">
      ${art(t.image, t.album || t.name)}
      <button class="play fplay" data-play="${esc(t.id)}" data-artist="${esc(t.artists[0] || '')}" data-title="${esc(t.name)}" aria-label="Play or pause ${esc(t.name)}">${icon.play}</button>
    </div>
    <div class="finfo">
      <div class="fkind">${t.genre && t.genre !== feed.genre && feed.genres?.some((g) => g.name === t.genre)
        ? `<button class="fgenre" data-switch="${esc(t.genre)}" title="Play more ${esc(capWords(t.genre))}">${esc(capWords(t.genre))} ›</button>`
        : t.genre ? `<span class="fgenre-txt">${esc(capWords(t.genre))}</span>` : ''}<span>${t.kind === 'artist' ? (t.saved ? 'In your liked songs' : 'New to you') : 'New artist for you'}</span></div>
      <h2 class="ftitle">${esc(t.name)}</h2>
      <div class="fby">${esc(t.artists.join(', '))}${t.year ? ` · ${t.year}` : ''}</div>
      <p class="fwhy">${esc(t.reason || '')}</p>
      <div class="fbar" aria-hidden="true"><i></i></div>
      <div class="facts">
        <button class="fbtn keep ${kept ? 'on' : ''}" data-keep="${esc(t.artists[0] || '')}" data-song="${esc(t.id)}" aria-pressed="${kept}" title="Keep this song (K): saves it for your Keeps playlist and gets you more like it">${heartIcon}<span>${kept ? 'Kept' : 'Keep'}</span></button>
        ${t.kind === 'artist'
          ? `<button class="fbtn" data-next title="Next song">${icon.x}<span>Skip</span></button>`
          : `<button class="fbtn" data-skip="${esc(t.id)}" data-artist="${esc(t.artists[0] || '')}" title="Not for me">${icon.x}<span>Not for me</span></button>`}
        ${canAdd ? `<button class="fbtn" data-feedadd data-artist="${esc(t.artists[0] || '')}" data-title="${esc(t.name)}" title="Add to a playlist">${icon.plus}<span>Add</span></button>` : ''}
        ${url ? `<a class="fbtn" href="${esc(url)}" target="_blank" rel="noopener" title="Open in Spotify">${icon.out}<span>Spotify</span></a>` : ''}
      </div>
      <div class="player"></div>
    </div>
  </article>`;
}

function wireFeedCard(c) {
  $('[data-switch]', c)?.addEventListener('click', (e) => setFeedGenre(e.currentTarget.dataset.switch));
  // Feed songs come from Deezer; the Spotify version is looked up only when you add one.
  const add = $('[data-feedadd]', c);
  add?.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (!add.dataset.uri) {
      add.disabled = true;
      const q = new URLSearchParams({ artist: add.dataset.artist, title: add.dataset.title });
      const found = await api(`/api/feed/track?${q}`).catch((err) => { toast(err.message || "Couldn't find that song on Spotify."); return null; });
      add.disabled = false;
      if (!found?.uri) return;
      add.dataset.uri = found.uri;
    }
    openAddMenu(add, add.dataset.uri, add.dataset.title);
  });
  const keepBtn = $('[data-keep]', c);
  keepBtn.addEventListener('click', () => toggleKeep(keepBtn));
  $('[data-next]', c)?.addEventListener('click', () => feedStep(1));
  const skip = $('[data-skip]', c);
  skip?.addEventListener('click', () => {
    state.dismissed.add(skip.dataset.skip);
    post('/api/feedback', { kind: 'artist', value: skip.dataset.artist, label: skip.dataset.artist }).catch(() => {});
    toast(`Got it. No more ${skip.dataset.artist}.`);
    c.classList.add('gone');
    feedStep(1);
  });
}

function toggleKeep(b) {
  const artist = b.dataset.keep, id = b.dataset.song;
  const t = feed.tracks.find((x) => x.id === id);
  const on = !feed.kept.has(id);
  markKept(id, on);
  const song = { id, title: t?.name || '', image: t?.image || null };
  if (on) feed.keeps = [{ id, title: song.title, artist, image: song.image, inPlaylist: false }, ...(feed.keeps || []).filter((k) => k.id !== id)];
  else feed.keeps = (feed.keeps || []).filter((k) => k.id !== id);
  updateKeepsCount();
  post('/api/keep', { artist, on, song }).catch(() => {});
  if (on) toast(`Kept. It's in your Keeps, and you'll get more like ${artist}.`);
}

function markKept(id, on) {
  on ? feed.kept.add(id) : feed.kept.delete(id);
  $$('[data-keep]').forEach((x) => {
    if (x.dataset.song !== id) return;
    x.classList.toggle('on', on);
    x.setAttribute('aria-pressed', String(on));
    $('span', x).textContent = on ? 'Kept' : 'Keep';
  });
}

function setKeeps(k) {
  feed.keeps = k.songs || [];
  feed.keepsPlaylist = k.playlist || null;
  feed.kept = new Set(feed.keeps.map((x) => x.id));
  $$('[data-keep]').forEach((x) => markKept(x.dataset.song, feed.kept.has(x.dataset.song)));
  updateKeepsCount();
}

function updateKeepsCount() {
  const n = $('#fkeepsN');
  if (n) n.textContent = feed.keeps?.length || '';
}

/** Your kept songs, with a button that saves them to a "Deep Cuts Keeps" playlist in Spotify. */
function openKeeps() {
  closeArtistPicker();
  const btn = $('#fkeepsBtn');
  const pop = document.createElement('div');
  pop.className = 'fpick fkeeps';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'Songs you kept');
  $('#fgenres').appendChild(pop);
  btn.setAttribute('aria-expanded', 'true');
  const draw = () => {
    const songs = feed.keeps || [];
    const fresh = songs.filter((s) => !s.inPlaylist && !s.notOnSpotify).length;
    const pl = feed.keepsPlaylist;
    const canSave = state.me.spotify.playlists;
    pop.innerHTML = `<div class="fpick-h">Songs you kept${songs.length ? ` · ${songs.length}` : ''}</div>
      <div class="fpick-list">${songs.length ? songs.map((k) => `<div class="fkeep-row">
          <span class="mini">${art(k.image, k.title, false)}</span>
          <span class="fkeep-txt"><b>${esc(k.title)}</b><small>${esc(k.artist)}${k.inPlaylist ? ' · in playlist' : k.notOnSpotify ? " · not on Spotify" : ''}</small></span>
          <button class="btn icon plain" data-unkeep="${esc(k.id)}" data-artist="${esc(k.artist)}" aria-label="Remove ${esc(k.title)} from Keeps" title="Remove">${icon.x}</button>
        </div>`).join('') : '<div class="fpick-empty">Press Keep (or K) on a song you like and it shows up here.</div>'}</div>
      ${songs.length && canSave ? `<div class="fkeep-foot">
        <button class="btn dark" id="fkeepSave" ${fresh ? '' : 'disabled'}>${pl ? (fresh ? `Add ${fresh} to playlist` : 'All in your playlist') : 'Save as Spotify playlist'}</button>
        ${pl ? `<a class="btn" href="${esc(pl.url)}" target="_blank" rel="noopener">Open</a>` : ''}
      </div>` : ''}`;
    $$('[data-unkeep]', pop).forEach((b) => b.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = b.dataset.unkeep;
      markKept(id, false);
      feed.keeps = feed.keeps.filter((k) => k.id !== id);
      updateKeepsCount();
      post('/api/keep', { artist: b.dataset.artist, on: false, song: { id } }).catch(() => {});
      draw();
    }));
    $('#fkeepSave', pop)?.addEventListener('click', async (e) => {
      const b = e.currentTarget;
      b.disabled = true;
      b.textContent = 'Saving…';
      const res = await post('/api/keeps/playlist', {}).catch((err) => { handleError(err); return null; });
      if (!res) { draw(); return; }
      setKeeps(res);
      toast(res.added
        ? `Added ${res.added} song${res.added === 1 ? '' : 's'} to Deep Cuts Keeps.${res.missing ? ` ${res.missing} aren't on Spotify.` : ''}`
        : "Couldn't find those songs on Spotify.");
      if (pop.isConnected) draw();
    });
  };
  draw();
  setTimeout(() => document.addEventListener('click', onOutside), 0);
  function onOutside(e) { if (!pop.contains(e.target)) closeArtistPicker(); }
  const onKey = (e) => { if (e.key === 'Escape') { closeArtistPicker(); btn.focus(); } };
  document.addEventListener('keydown', onKey);
  pop.close = () => { document.removeEventListener('click', onOutside); document.removeEventListener('keydown', onKey); pop.remove(); btn.setAttribute('aria-expanded', 'false'); };
}

function activateFeedCard(i) {
  if (state.view !== 'feed' || i === feed.active) return;
  feed.active = i;
  $$('.fcard.active').forEach((c) => c.classList.remove('active'));
  const card = $(`.fcard[data-i="${i}"]`);
  if (!card) return;
  card.classList.add('active');
  const btn = $('.fplay', card);
  if (preview.btn !== btn) togglePreview(btn);
  if (i >= feed.tracks.length - 4) loadFeed();
}

// Coming back to the tab picks up where you were.
function resumeFeed() {
  const card = $(`.fcard[data-i="${feed.active}"]`);
  const btn = card && $('.fplay', card);
  if (btn && preview.btn !== btn) togglePreview(btn);
}

function feedStep(dir) {
  const box = $('#feed');
  const cards = $$('.fcard[data-i]', box).filter((c) => !c.classList.contains('gone') || Number(c.dataset.i) === feed.active);
  const pos = cards.findIndex((c) => Number(c.dataset.i) === feed.active);
  const next = cards[Math.max(0, Math.min(cards.length - 1, pos + dir))];
  if (!next) return;
  // While we scroll there ourselves, don't let the passing songs take over.
  feed.lockUntil = Date.now() + 1000;
  next.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  activateFeedCard(Number(next.dataset.i)); // start the next song now, not when the scroll finishes
}

// When a feed song's clip ends, move on to the next one.
preview.audio.addEventListener('ended', () => {
  if (state.view === 'feed' && feed.active >= 0) feedStep(1);
});
// The bar under the song shows how far the clip has played.
preview.audio.addEventListener('timeupdate', () => {
  const card = preview.btn?.closest('.fcard');
  if (card) card.style.setProperty('--p', String(Math.min(1, preview.audio.currentTime / (preview.audio.duration || 30))));
});

addEventListener('keydown', (e) => {
  if (state.view !== 'feed' || e.target?.closest?.('input, textarea, select, [contenteditable]') || e.ctrlKey || e.metaKey || e.altKey) return;
  if (document.querySelector('.cmd-scrim, .add-menu, .fpick, #drawerRoot .drawer:not(.out)')) return; // a dialog or menu is open
  const card = $(`.fcard[data-i="${feed.active}"]`);
  if (['ArrowDown', 'j', 'J'].includes(e.key)) { e.preventDefault(); feedStep(1); }
  else if (['ArrowUp'].includes(e.key)) { e.preventDefault(); feedStep(-1); }
  else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); stepFeedGenre(e.key === 'ArrowRight' ? 1 : -1); }
  else if (e.key === ' ' && card) { e.preventDefault(); togglePreview($('.fplay', card)); }
  else if ((e.key === 'k' || e.key === 'K') && card) { e.preventDefault(); toggleKeep($('[data-keep]', card)); }
});

// =========================================================
// explore
// =========================================================
async function renderExplore(el) {
  el.dataset.ready = '1';
  el.innerHTML = loading('Loading genres');
  state.genres = state.genres || await api('/api/genres').catch(handleError);
  if (!state.genres) return (el.innerHTML = '');
  const { families, yourOtherGenres } = state.genres;
  // Most-listened families first; within each, the genres you play most lead.
  const sorted = families.slice().sort((a, b) => b.yourShare - a.yourShare);
  const byShare = (gs) => gs.slice().sort((a, b) => (b.share || 0) - (a.share || 0));
  const total = families.reduce((n, f) => n + f.genres.length, 0);

  el.innerHTML = `
    <div class="page-head rv">
      <div><h1>Explore genres</h1><p>${total} genres across ${families.length} families. Sorted by how much you listen to them; ones you already play have a green dot.</p></div>
      <button class="btn" id="surprise">${icon.shuffle} Surprise me</button>
    </div>
    <form class="search rv" id="genreSearch">
      ${icon.search}
      <input id="genreInput" placeholder="Search any genre, like vaporwave, zouk or gqom" maxlength="60" aria-label="Genre" autocomplete="off">
      <button class="btn dark" type="submit">Explore</button>
    </form>
    <div class="fam-index">
      ${sorted.map((f) => `
        <div class="fam-row rv" style="--c:${f.color}">
          <div>
            <h3><i></i>${esc(f.name)}</h3>
            <div class="sub">${f.yourShare < 0.005 ? '<span class="new">New to you</span>' : f.yourShare < 0.02 ? `<span class="new">Barely touched</span> · ${pct(f.yourShare)}` : `${pct(f.yourShare)} of your listening`}</div>
          </div>
          <div class="chips">${byShare(f.genres).map((g) => `<button class="chip ${g.yours ? 'yours' : ''}" data-genre="${esc(g.name)}">${esc(g.name)}</button>`).join('')}</div>
        </div>`).join('')}
      ${yourOtherGenres.length ? `
        <div class="fam-row rv" style="--c:var(--ink)">
          <div><h3><i></i>Your niche tags</h3><div class="sub">Pulled from your own listening</div></div>
          <div class="chips">${yourOtherGenres.map((g) => `<button class="chip yours" data-genre="${esc(g)}">${esc(g)}</button>`).join('')}</div>
        </div>` : ''}
    </div>`;

  $$('[data-genre]', el).forEach((b) => b.addEventListener('click', () => openGenre(b.dataset.genre)));
  $('#genreSearch', el).addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('#genreInput', el).value.trim();
    if (v) openGenre(v);
  });
  $('#surprise', el).addEventListener('click', () => {
    const pool = families.flatMap((f) => f.genres.filter((g) => !g.yours).map((g) => g.name));
    openGenre(pool[Math.floor(Math.random() * pool.length)]);
  });
  reveal(el);
}

// ---------- genre drawer ----------
async function openGenre(name) {
  const root = $('#drawerRoot');
  const fresh = !root.innerHTML;
  root.innerHTML = `<div class="scrim" style="${fresh ? '' : 'animation:none'}"></div>
    <aside class="drawer" role="dialog" aria-modal="true" aria-label="${esc(name)}" style="${fresh ? '' : 'animation:none'}">${loading(`Finding ${name}`)}</aside>`;
  const drawer = $('.drawer', root);
  const close = () => {
    document.removeEventListener('keydown', onKey);
    drawer.classList.add('out');
    $('.scrim', root).style.opacity = '0';
    $('.scrim', root).style.transition = 'opacity .3s';
    setTimeout(() => (root.innerHTML = ''), 300);
  };
  const onKey = (e) => e.key === 'Escape' && close();
  document.addEventListener('keydown', onKey);
  $('.scrim', root).addEventListener('click', close);

  const data = await api(`/api/genre?name=${encodeURIComponent(name)}`).catch((e) => ({ error: e.message }));
  if (!drawer.isConnected) return;
  if (data.error) {
    drawer.innerHTML = `<div class="d-body" style="padding-top:28px"><button class="btn sm close">Close</button><p class="error" style="margin-top:16px">${esc(data.error)}</p></div>`;
    $('.close', drawer).onclick = close;
    return;
  }
  const light = ['#d7ff3d', '#e9e4ff', '#7dffb0', '#ffd23d', '#e3a033', '#e58fa8', '#8fa3b8'].includes(String(data.color).toLowerCase());

  drawer.innerHTML = `
    <div class="d-head" style="--c:${data.color};${light ? 'color:var(--ink)' : ''}">
      <span class="orb a"></span><span class="orb b"></span>
      <button class="btn icon close" aria-label="Close" style="${light ? 'color:var(--ink)' : ''}">${icon.x}</button>
      <div class="fam">${esc(data.family)}</div>
      <h2>${esc(data.genre)}</h2>
      <p>${data.yourShare > 0 ? `About ${pct(data.yourShare)} of your listening.` : "You haven't explored this one yet."}</p>
    </div>
    <div class="d-body">
      <h4>Artists to know</h4>
      ${data.artists.length ? `<div class="row">${data.artists.slice(0, 10).map((a) => `
        <a class="artist" ${safeUrl(a.url) ? `href="${esc(a.url)}" target="_blank" rel="noopener"` : ''}>
          <div class="pic">${art(a.image, a.name, false)}</div>
          <div class="nm">${esc(a.name)}</div>
          ${a.known ? '<span class="known">You listen</span>' : ''}
        </a>`).join('')}</div>` : `<p class="t2">Spotify didn't return artists for that name. Try a nearby genre below.</p>`}

      <h4>Where to start</h4>
      ${data.tracks.length ? `<div class="tlist">${data.tracks.map((t, i) => `
        <div class="rv">
          <div class="trk">
            <span class="n">${i + 1}</span>
            <span class="art">${art(t.image, t.album || t.name, false)}</span>
            <span style="min-width:0"><div class="t">${esc(t.name)}</div><div class="a">${esc(t.artists.join(', '))}${t.year ? ` · ${t.year}` : ''}</div></span>
            <span class="acts">
              ${state.me.spotify.playlists && t.uri ? `<button class="btn icon plain" data-add="${esc(t.uri)}" data-title="${esc(t.name)}" aria-label="Add to a playlist" title="Add to playlist">${icon.plus}</button>` : ''}
              ${!t.demo ? `<button class="btn icon plain" data-play="${esc(t.id)}" data-artist="${esc(t.artists[0] || '')}" data-title="${esc(t.name)}" aria-label="Preview ${esc(t.name)}">${icon.play.replace('class="i"', 'class="i" style="fill:currentColor;stroke:none"')}</button>` : ''}
              ${safeUrl(t.url) ? `<a class="btn icon plain" href="${esc(t.url)}" target="_blank" rel="noopener" aria-label="Open in Spotify">${icon.out}</a>` : ''}
            </span>
          </div>
          <div class="player"></div>
        </div>`).join('')}</div>` : '<p class="t2">No tracks found.</p>'}

      ${data.related.length ? `<h4>Nearby genres</h4><div class="chips" style="margin-top:0">${data.related.map((g) => `<button class="chip" data-genre="${esc(g)}">${esc(g)}</button>`).join('')}</div>` : ''}
    </div>`;

  $('.close', drawer).addEventListener('click', close);
  wireAddButtons(drawer);
  $$('[data-genre]', drawer).forEach((b) => b.addEventListener('click', () => { drawer.scrollTo({ top: 0 }); openGenre(b.dataset.genre); }));
  reveal(drawer);
}

// =========================================================
// playlists
// =========================================================
async function getPlaylists(force = false) {
  if (!state.playlists || force) {
    const data = await api(`/api/playlists${force ? '?refresh=1' : ''}`);
    state.playlists = data.playlists;
    state.likedCount = data.likedCount;
    state.playlistNotice = data.notice;
  }
  return state.playlists;
}

async function renderPlaylists(el) {
  el.dataset.ready = '1';
  if (state.openPlaylist) return openPlaylist(state.openPlaylist);
  if (state.me.spotify.demo) {
    el.innerHTML = `<div class="page-head"><div><h1>Playlists</h1></div></div>
      <div class="panel empty">Playlists work with a real Spotify account. Disconnect demo data from the account menu, then connect Spotify.</div>`;
    return;
  }
  if (!state.me.spotify.playlists) {
    el.innerHTML = `<div class="page-head rv"><div><h1>Playlists</h1><p>See, clean up and grow your playlists with picks that fit.</p></div></div>
      ${reconnectPanel('Your Spotify connection was made before playlist features existed, so it needs one more permission.')}`;
    return reveal(el);
  }
  el.innerHTML = loading('Loading your playlists');
  const lists = await getPlaylists().catch(handleError);
  if (!lists) return (el.innerHTML = '');
  const mine = lists.filter((p) => p.mine), others = lists.filter((p) => !p.mine);
  const card = (p) => p.mine ? `
    <button class="pl rv" data-open="${esc(p.id)}">
      <span class="pl-art">${art(p.image, p.name)}</span>
      <span class="pl-name">${esc(p.name)}</span>
      <span class="pl-meta">${p.count} songs</span>
    </button>` : `
    <a class="pl rv" ${safeUrl(p.url) ? `href="${esc(p.url)}" target="_blank" rel="noopener"` : ''} title="Opens in Spotify">
      <span class="pl-art">${art(p.image, p.name)}</span>
      <span class="pl-name">${esc(p.name)}</span>
      <span class="pl-meta">by ${esc(p.owner)} · opens in Spotify ↗</span>
    </a>`;
  el.innerHTML = `
    <div class="page-head rv">
      <div><h1>Playlists</h1><p>${lists.length} playlists and ${state.likedCount} liked songs. Open one to clean it up or find songs that fit.</p>${state.playlistNotice ? `<p class="soft-note">${esc(state.playlistNotice)}</p>` : ''}</div>
      <button class="btn dark" id="newPl">${icon.plus} New playlist</button>
    </div>
    <div id="weeklyBox" class="rv"></div>
    ${mine.length ? `<h3 class="sub-h rv">Made by you</h3><div class="pl-grid">${mine.map(card).join('')}</div>` : ''}
    ${others.length ? `<h3 class="sub-h rv" style="margin-top:34px">Following</h3><p class="t3 rv" style="margin:-2px 0 0;font-size:13.5px">Spotify only lets apps like this one read playlists you made, so these open in Spotify.</p><div class="pl-grid">${others.map(card).join('')}</div>` : ''}
    ${!lists.length ? '<div class="panel empty">No playlists yet. Make one, or save picks from For you.</div>' : ''}`;
  $$('[data-open]', el).forEach((b) => b.addEventListener('click', () => openPlaylist(b.dataset.open)));
  $('#newPl', el).addEventListener('click', async () => {
    const name = await askText('New playlist', '', 'Create playlist', 'Give it a name');
    if (!name) return;
    const res = await post('/api/playlists', { name }).catch(handleError);
    if (res) { toast(`Created "${res.playlist.name}"`); state.playlists = null; openPlaylist(res.playlist.id); }
  });
  renderWeekly($('#weeklyBox', el));
  reveal(el);
}

// "Deep Cuts Weekly": a playlist in your Spotify with fresh picks every week.
async function renderWeekly(box, status = null) {
  if (!box) return;
  status = status || await api('/api/weekly').catch(() => null);
  if (!status) return (box.innerHTML = '');
  const day = (t) => new Date(t).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  const url = safeUrl(status.url);
  const busy = status.running;
  const info = !status.enabled
    ? 'A playlist in your Spotify with 30 fresh picks, swapped out every week. Changes as your listening does.'
    : busy ? 'Picking songs and updating it now…'
    : status.refreshedAt ? `Updated ${day(status.refreshedAt)}. Next update ${day(status.nextAt)}, while Deep Cuts is running.`
    : 'Turned on. The first picks are on the way.';
  box.innerHTML = `
    <div class="weekly ${status.enabled ? 'on' : ''}">
      <div class="wk-mark" aria-hidden="true">${icon.shuffle}</div>
      <div class="wk-txt">
        <h3>Deep Cuts Weekly</h3>
        <p>${esc(info)}</p>
        ${status.error ? `<p class="wk-err">Last update failed: ${esc(status.error)}</p>` : ''}
      </div>
      <div class="wk-acts">
        ${status.enabled ? `
          ${url ? `<a class="btn" href="${esc(url)}" target="_blank" rel="noopener">Open in Spotify ${icon.out}</a>` : ''}
          <button class="btn" data-wk="refresh" ${busy ? 'disabled' : ''}>Refresh now</button>
          <button class="btn plain" data-wk="off" ${busy ? 'disabled' : ''}>Turn off</button>`
        : `<button class="btn dark" data-wk="on">Turn on</button>`}
      </div>
    </div>`;
  $$('[data-wk]', box).forEach((b) => b.addEventListener('click', async () => {
    const act = b.dataset.wk;
    $$('[data-wk]', box).forEach((x) => (x.disabled = true));
    if (act !== 'off') renderWeekly(box, { ...status, enabled: true, running: true, error: null });
    const res = await (act === 'refresh' ? post('/api/weekly/refresh', {}) : post('/api/weekly', { enabled: act === 'on' })).catch(handleError);
    if (res) {
      toast(act === 'off' ? 'Weekly playlist turned off. It stays in Spotify, it just stops updating.'
        : act === 'on' ? 'Deep Cuts Weekly is in your Spotify.' : 'Fresh picks are in.');
      state.playlists = null;
    }
    renderWeekly(box, res || null);
  }));
}

async function openPlaylist(id) {
  const el = $('#view-playlists');
  state.openPlaylist = id;
  scrollTo({ top: 0 });
  el.innerHTML = loading('Opening playlist');
  const data = await api(`/api/playlists/${encodeURIComponent(id)}`).catch(handleError);
  if (!data) { state.openPlaylist = null; return renderPlaylists(el); }
  const { playlist: p, tracks, duplicates, versions } = data;
  const url = safeUrl(p.url);

  el.innerHTML = `
    <button class="btn plain sm back" id="plBack">← All playlists</button>
    <div class="pl-head rv">
      <div class="pl-cover">${art(p.image, p.name, false)}</div>
      <div>
        <div class="t3" style="font-size:13px;font-weight:600">${p.mine ? 'Your playlist' : `Playlist by ${esc(p.owner)}`}</div>
        <h1 id="plName">${esc(p.name)}</h1>
        ${p.description ? `<p class="t2" style="margin:6px 0 0">${esc(p.description.replace(/<[^>]*>/g, ''))}</p>` : ''}
        <p class="t3" style="margin:8px 0 14px">${tracks.length} songs</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          ${p.mine ? `<button class="btn sm" id="plRename">Rename</button><button class="btn sm plain danger-text" id="plDelete">Delete</button>` : ''}
          ${url ? `<a class="btn sm" href="${esc(url)}" target="_blank" rel="noopener">Open in Spotify ${icon.out.replace('class="i"', 'class="i" style="width:14px;height:14px"')}</a>` : ''}
        </div>
      </div>
    </div>
    ${p.mine && duplicates ? `<div class="dupes rv"><div><b>${duplicates} duplicate ${duplicates === 1 ? 'song' : 'songs'}</b><span>The exact same track was added more than once. Removing keeps the first copy where it is.${versions ? ` ${versions} other ${versions === 1 ? 'song is' : 'songs are'} a different version of something already here (marked below); those stay unless you remove them.` : ''}</span></div><button class="btn sm dark" id="plDedupe">Remove duplicates</button></div>` : ''}
    <div class="split pl-body">
      <div>
        <h3 class="sub-h">Songs</h3>
        <div class="tlist" id="plTracks">${tracks.map((t, i) => `
          <div class="trk${t.duplicateOf !== undefined ? ' dupe' : ''}">
            <span class="n">${i + 1}</span>
            <span class="art">${art(t.image, t.album || t.name, false)}</span>
            <span style="min-width:0"><div class="t">${esc(t.name)}${t.duplicateOf !== undefined ? ' <span class="dupe-tag">Duplicate</span>' : ''}${t.versionOf !== undefined ? ` <span class="ver-tag">Other version of #${t.versionOf + 1}</span>` : ''}</div><div class="a">${esc(t.artists.join(', '))}</div></span>
            <span class="acts">${p.mine ? `<button class="btn icon plain" data-remove="${esc(t.uri)}" data-title="${esc(t.name)}" aria-label="Remove ${esc(t.name)}" title="Remove from playlist">${icon.x}</button>` : ''}</span>
          </div>`).join('') || '<p class="t3">This playlist is empty. Add songs from the suggestions.</p>'}
        </div>
      </div>
      <div>
        <h3 class="sub-h">${p.mine ? 'Suggested additions' : 'If you like this playlist'}</h3>
        <div id="plSuggest">${loading('Finding songs that fit')}</div>
      </div>
    </div>`;

  $('#plBack', el).addEventListener('click', () => { state.openPlaylist = null; renderPlaylists(el); });
  $('#plDelete', el)?.addEventListener('click', async () => {
    if (!confirm(`Delete "${p.name}"? It's removed from your Spotify library. (Spotify lets you restore deleted playlists for a while at spotify.com/account.)`)) return;
    if (await post(`/api/playlists/${id}/delete`).catch(handleError)) {
      toast(`Deleted "${p.name}"`);
      state.playlists = null;
      state.openPlaylist = null;
      renderPlaylists(el);
    }
  });
  $('#plRename', el)?.addEventListener('click', async () => {
    const name = await askText('Rename playlist', p.name, 'Save');
    if (!name || name === p.name) return;
    if (await post(`/api/playlists/${id}/details`, { name }).catch(handleError)) {
      p.name = name; $('#plName', el).textContent = name; state.playlists = null; toast('Renamed');
    }
  });
  $('#plDedupe', el)?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    const res = await post(`/api/playlists/${id}/dedupe`).catch(handleError);
    if (res) { toast(`Removed ${res.removed} duplicate${res.removed === 1 ? '' : 's'}`); state.playlists = null; openPlaylist(id); }
    else e.target.disabled = false;
  });
  $$('[data-remove]', el).forEach((b) => b.addEventListener('click', async () => {
    const row = b.closest('.trk');
    row.style.opacity = '.4';
    const res = await post(`/api/playlists/${id}/remove`, { uris: [b.dataset.remove] }).catch(handleError);
    if (res) {
      // Spotify removes every copy of a song, so drop all matching rows.
      $$(`[data-remove="${CSS.escape(b.dataset.remove)}"]`, el).forEach((x) => x.closest('.trk').remove());
      state.playlists = null;
      toast(`Removed "${b.dataset.title}"`);
    } else row.style.opacity = '';
  }));
  reveal(el);

  const sug = await api(`/api/playlists/${encodeURIComponent(id)}/suggestions`).catch(() => null);
  const box = $('#plSuggest', el);
  if (!box) return;
  if (!sug?.tracks?.length) { box.innerHTML = '<p class="t3">No suggestions this time. Playlists with more artists give better results.</p>'; return; }
  box.innerHTML = `<div class="tlist">${sug.tracks.map((t) => `
    <div class="trk-wrap">
      <div class="trk">
        <span class="art">${art(t.image, t.album || t.name, false)}</span>
        <span style="min-width:0"><div class="t">${esc(t.name)}</div><div class="a">${esc(t.artists.join(', '))} · <span class="t3">${esc(t.reason)}</span></div></span>
        <span class="acts">
          <button class="btn icon plain" data-play="${esc(t.id)}" data-artist="${esc(t.artists[0] || '')}" data-title="${esc(t.name)}" aria-label="Preview ${esc(t.name)}">${icon.play.replace('class="i"', 'class="i" style="fill:currentColor;stroke:none"')}</button>
          ${p.mine ? `<button class="btn sm" data-quickadd="${esc(t.uri)}" data-title="${esc(t.name)}">${icon.plus} Add</button>`
            : `<button class="btn icon plain add-inline" data-add="${esc(t.uri)}" data-title="${esc(t.name)}" aria-label="Add to a playlist">${icon.plus}</button>`}
        </span>
      </div>
      <div class="player"></div>
    </div>`).join('')}</div>`;
  $$('[data-quickadd]', box).forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    const res = await post(`/api/playlists/${id}/add`, { uris: [b.dataset.quickadd] }).catch(handleError);
    if (res) { b.innerHTML = 'Added'; state.playlists = null; toast(`Added "${b.dataset.title}"`); }
    else b.disabled = false;
  }));
  wireAddButtons(box);
}

// ---------- "+ add to playlist" menu, usable on any song ----------
function wireAddButtons(root) {
  $$('[data-add]', root).forEach((b) => b.addEventListener('click', (e) => {
    e.stopPropagation();
    openAddMenu(b, b.dataset.add, b.dataset.title);
  }));
}

async function openAddMenu(anchor, uri, title) {
  closeAddMenu();
  const menu = document.createElement('div');
  menu.className = 'add-menu';
  menu.innerHTML = `<div class="add-h">Add to playlist</div><div class="add-list">${loading('')}</div>`;
  document.body.appendChild(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.top = `${Math.min(r.bottom + 6, innerHeight - 340) + scrollY}px`;
  menu.style.left = `${Math.max(12, Math.min(r.right - 260, innerWidth - 272)) + scrollX}px`;
  setTimeout(() => document.addEventListener('click', onOutside), 0);
  function onOutside(e) { if (!menu.contains(e.target)) closeAddMenu(); }
  menu.close = () => { document.removeEventListener('click', onOutside); menu.remove(); };

  const lists = await getPlaylists().catch((e) => { if (e.data?.needsScopes) return null; handleError(e); return null; });
  if (!menu.isConnected) return;
  if (!lists) { menu.close(); return; }
  const mine = lists.filter((p) => p.mine);
  $('.add-list', menu).innerHTML = `
    <button class="add-item new" data-new>${icon.plus}<span>New playlist…</span></button>
    ${mine.map((p) => `<button class="add-item" data-to="${esc(p.id)}"><span class="mini">${art(p.image, p.name, false)}</span><span>${esc(p.name)}</span></button>`).join('')}`;
  $$('[data-to]', menu).forEach((b) => b.addEventListener('click', async () => {
    const p = mine.find((x) => x.id === b.dataset.to);
    menu.close();
    const res = await post(`/api/playlists/${p.id}/add`, { uris: [uri] }).catch(handleError);
    if (res) { toast(res.added ? `Added "${title}" to ${p.name}` : `"${title}" is already in ${p.name}`); state.playlists = null; }
  }));
  $('[data-new]', menu).addEventListener('click', async () => {
    menu.close();
    const name = await askText('New playlist', '', 'Create and add', `Starting with "${title}"`);
    if (!name) return;
    const res = await post('/api/playlists', { name, uris: [uri] }).catch(handleError);
    if (res) { toast(`Created "${res.playlist.name}" with "${title}"`); state.playlists = null; }
  });
}
function closeAddMenu() { $('.add-menu')?.close?.(); }

// ---------- small text prompt ----------
function askText(title, initial = '', action = 'Save', hint = '') {
  return new Promise((resolve) => {
    const root = document.createElement('div');
    root.className = 'cmd-scrim';
    root.innerHTML = `<form class="cmd ask" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <h3>${esc(title)}</h3>${hint ? `<p class="t3">${esc(hint)}</p>` : ''}
      <input maxlength="100" value="${esc(initial)}" aria-label="${esc(title)}" required>
      <div class="ask-actions"><button type="button" class="btn plain" data-cancel>Cancel</button><button class="btn dark">${esc(action)}</button></div>
    </form>`;
    document.body.appendChild(root);
    const input = $('input', root);
    const done = (v) => { root.remove(); resolve(v); };
    $('form', root).addEventListener('submit', (e) => { e.preventDefault(); const v = input.value.trim(); if (v) done(v); });
    $('[data-cancel]', root).addEventListener('click', () => done(null));
    root.addEventListener('click', (e) => { if (e.target === root) done(null); });
    root.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(null); } });
    input.focus();
    input.select();
  });
}

// =========================================================
// command bar (Ctrl/⌘ K)
// =========================================================
const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
$('#cmdKbd').textContent = isMac ? '⌘K' : 'Ctrl K';
$('#cmdBtn').addEventListener('click', openCommand);
document.addEventListener('keydown', (e) => {
  const typing = /INPUT|TEXTAREA/.test(document.activeElement?.tagName);
  if (((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') || (e.key === '/' && !typing)) {
    e.preventDefault();
    if (state.ready && !$('.cmd-scrim')) openCommand();
  }
});

async function openCommand() {
  if (!state.genres) state.genres = await api('/api/genres').catch(() => null);
  const go = (v) => () => switchView(v);
  const pages = [
    { group: 'Go to', label: 'My listening', run: go('overview'), icon: '<svg class="i" viewBox="0 0 24 24"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>' },
    { group: 'Go to', label: 'Discover (scroll and listen)', run: go('feed'), icon: '<svg class="i" viewBox="0 0 24 24"><path d="M3 12h2M7 8v8M11 4v16M15 8v8M19 10.5v3"/></svg>' },
    { group: 'Go to', label: 'For you', run: go('discover'), icon: '<svg class="i" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.5"/></svg>' },
    { group: 'Go to', label: 'Playlists', run: () => { state.openPlaylist = null; delete $('#view-playlists').dataset.ready; switchView('playlists'); }, icon: icon.plus },
    { group: 'Go to', label: 'Explore genres', run: go('explore'), icon: '<svg class="i" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5z"/></svg>' },
    { group: 'Actions', label: 'Get new picks', run: async () => { await switchView('discover'); loadRecs(); }, icon: icon.shuffle },
    { group: 'Actions', label: 'Take me somewhere new', run: () => {
      const pool = (state.genres?.families || []).flatMap((f) => f.genres.filter((g) => !g.yours).map((g) => g.name));
      if (pool.length) openGenre(pool[Math.floor(Math.random() * pool.length)]);
    }, icon: '<svg class="i" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5z"/></svg>' },
    { group: 'Actions', label: 'Refresh Spotify data', run: refreshData, icon: icon.refresh },
  ];
  const genres = [
    ...(state.genres?.yourOtherGenres || []).map((g) => ({ name: g, fam: 'Your genre', c: 'var(--ink)', yours: true })),
    ...(state.genres?.families || []).flatMap((f) => f.genres.map((g) => ({ name: g.name, fam: f.name, c: f.color, yours: g.yours }))),
  ].map((g) => ({ group: 'Genres', label: g.name, meta: g.yours ? 'In your listening' : g.fam, c: g.c, run: () => openGenre(g.name) }));

  const root = document.createElement('div');
  root.className = 'cmd-scrim';
  root.innerHTML = `<div class="cmd" role="dialog" aria-modal="true" aria-label="Command bar">
    <div class="cmd-in">${icon.search}<input placeholder="Search genres, pages and actions…" aria-label="Search" autocomplete="off" spellcheck="false"><kbd>Esc</kbd></div>
    <div class="cmd-list" role="listbox"></div>
    <div class="cmd-foot"><span><kbd>↑</kbd> <kbd>↓</kbd> to move</span><span><kbd>Enter</kbd> to open</span><span><kbd>Esc</kbd> to close</span></div>
  </div>`;
  document.body.appendChild(root);
  const input = $('input', root), list = $('.cmd-list', root);
  let items = [], sel = 0;

  const close = () => { root.remove(); document.removeEventListener('keydown', onKey, true); };
  const run = (it) => { close(); it?.run(); };

  function render() {
    const q = input.value.trim().toLowerCase();
    const match = (it) => !q || it.label.toLowerCase().includes(q);
    const gs = genres.filter(match).sort((a, b) => (q ? a.label.toLowerCase().indexOf(q) - b.label.toLowerCase().indexOf(q) : 0)).slice(0, q ? 12 : 6);
    items = [...pages.filter(match), ...gs];
    if (q && !genres.some((g) => g.label.toLowerCase() === q)) {
      items.push({ group: 'Genres', label: `Explore "${input.value.trim()}"`, meta: 'Any genre name works', run: () => openGenre(q), icon: icon.search });
    }
    sel = Math.min(sel, Math.max(items.length - 1, 0));
    let last = '';
    list.innerHTML = items.length ? items.map((it, i) => {
      const head = it.group !== last ? `<div class="cmd-group">${esc(it.group)}</div>` : '';
      last = it.group;
      return `${head}<button class="cmd-item" role="option" data-i="${i}" aria-selected="${i === sel}">
        <span class="sw" style="${it.c ? `--c:${it.c}` : ''}">${it.icon || ''}</span><span class="lab">${esc(it.label)}</span>${it.meta ? `<span class="meta">${esc(it.meta)}</span>` : ''}</button>`;
    }).join('') : '<div class="cmd-empty">No matches</div>';
  }
  function move(d) {
    if (!items.length) return;
    sel = (sel + d + items.length) % items.length;
    $$('.cmd-item', list).forEach((b) => b.setAttribute('aria-selected', String(Number(b.dataset.i) === sel)));
    $(`.cmd-item[data-i="${sel}"]`, list)?.scrollIntoView({ block: 'nearest' });
  }
  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Enter') { e.preventDefault(); run(items[sel]); }
  }
  input.addEventListener('input', () => { sel = 0; render(); });
  list.addEventListener('click', (e) => { const b = e.target.closest('.cmd-item'); if (b) run(items[Number(b.dataset.i)]); });
  list.addEventListener('pointermove', (e) => {
    const b = e.target.closest('.cmd-item');
    if (b && Number(b.dataset.i) !== sel) { sel = Number(b.dataset.i); move(0); }
  });
  root.addEventListener('click', (e) => { if (e.target === root) close(); });
  document.addEventListener('keydown', onKey, true);
  render();
  input.focus();
}

boot().catch((e) => showBanner(e.message));
