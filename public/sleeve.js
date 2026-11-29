// Generated "record sleeve" artwork for items with no cover image.
// Flat, poster-style compositions built from the site palette, picked deterministically from the name.

export function hash(s) {
  let h = 2166136261;
  for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// [background, shape A, shape B, label colour]
const PALETTES = [
  ['#3049d1', '#f5f2ec', '#e3a033', '#ffffff'],
  ['#e2492f', '#1c1a17', '#f5f2ec', '#ffffff'],
  ['#e3a033', '#1c1a17', '#e2492f', '#1c1a17'],
  ['#2f7a57', '#e58fa8', '#f5f2ec', '#ffffff'],
  ['#1c1a17', '#e2492f', '#e3a033', '#f5f2ec'],
  ['#e58fa8', '#3049d1', '#1c1a17', '#1c1a17'],
  ['#e4ded2', '#3049d1', '#e2492f', '#1c1a17'],
  ['#7d62c9', '#e3a033', '#f5f2ec', '#ffffff'],
  ['#c9d6ea', '#1c1a17', '#e2492f', '#1c1a17'],
  ['#f0c9a8', '#2f7a57', '#1c1a17', '#1c1a17'],
];

const LAYOUTS = [
  (a, b) => [`left:14%;top:9%;width:68%;aspect-ratio:1;border-radius:50%;background:${a}`, `right:9%;bottom:18%;width:27%;aspect-ratio:1;border-radius:50%;background:${b}`],
  (a, b) => [`left:0;top:48%;width:100%;aspect-ratio:1;border-radius:50%;background:${a}`, `left:0;top:20%;width:100%;height:9%;background:${b}`],
  (a, b) => [`left:-55%;top:-55%;width:120%;aspect-ratio:1;border-radius:50%;background:${a}`, `right:-28%;bottom:-28%;width:62%;aspect-ratio:1;border-radius:50%;background:${b}`],
  (a, b) => [
    `left:14%;top:16%;width:72%;height:11%;border-radius:99px;background:${a}`,
    `left:14%;top:34%;width:52%;height:11%;border-radius:99px;background:${b}`,
    `left:14%;top:52%;width:62%;height:11%;border-radius:99px;background:${a}`,
  ],
  (a, b) => [`left:20%;bottom:0;width:60%;height:66%;border-radius:999px 999px 0 0;background:${a}`, `left:39%;top:11%;width:22%;aspect-ratio:1;border-radius:50%;background:${b}`],
  (a, b) => [`inset:0;clip-path:polygon(0 0,100% 0,0 100%);background:${a}`, `right:12%;bottom:14%;width:34%;aspect-ratio:1;border-radius:50%;background:${b}`],
];

export function sleeve(name, label = true) {
  const h = hash(name);
  const [bg, a, b, fg] = PALETTES[h % PALETTES.length];
  const shapes = LAYOUTS[(h >>> 7) % LAYOUTS.length](a, b);
  return `<div class="slv" style="--b:${bg};--fg:${fg}">${shapes.map((s) => `<i style="${s}"></i>`).join('')}${label ? `<em>${esc(name)}</em>` : ''}</div>`;
}
