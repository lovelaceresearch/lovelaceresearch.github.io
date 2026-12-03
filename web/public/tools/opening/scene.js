// The opening itself: 1920 × 1080 on a 12-column grid. draw(ctx, t, content) paints the frame at time t;
// preview and export both use it. content.boxes says which grid cells each part takes, content.styles how each text looks,
// content.anim how the words come in.
(() => {
'use strict';

/* ---------- the grid ---------- */
// 12 columns, 40 px of margin and 40 px between: 40 + 12 × 116.67 + 11 × 40 + 40 = 1920. Eight rows of 90 px, the same 40 px between:
// 40 + 8 × 90 + 7 × 40 + 40 = 1080. A step across is 156.67 px, a step down 130 px; edges are rounded to whole pixels.
const W = 1920, H = 1080;
const G = { cols: 12, rows: 8, margin: 40, gutter: 40, colW: 1400 / 12, rowH: 90 };
G.ux = G.colW + G.gutter; G.uy = G.rowH + G.gutter;
// a box in cells (c, r: the first column and row, from 0; w, h: how many) → pixels. A box that reaches the edge of the
// picture can run on to it (bleed), through the margin
const rect = (b, bleed = false) => {
  let x0 = G.margin + b.c * G.ux, x1 = x0 + b.w * G.ux - G.gutter, y0 = G.margin + b.r * G.uy, y1 = y0 + b.h * G.uy - G.gutter;
  if (bleed) { if (b.c === 0) x0 = 0; if (b.c + b.w === G.cols) x1 = W; if (b.r === 0) y0 = 0; if (b.r + b.h === G.rows) y1 = H; }
  x0 = Math.round(x0); y0 = Math.round(y0);
  return { x: x0, y: y0, w: Math.round(x1) - x0, h: Math.round(y1) - y0 };
};
const DEFAULT_BOXES = {
  agent: { c: 0, r: 0, w: 6, h: 8 },   // the left six columns, top to bottom, out to the edges
  title: { c: 6, r: 0, w: 6, h: 3 },
  line: { c: 6, r: 3, w: 6, h: 3 },
  by: { c: 6, r: 7, w: 6, h: 1 }
};

/* ---------- the look (change it here, for everyone) ---------- */
// the words and the empty picture are dark on a light background and light on a dark one
const PALETTES = {
  light: { ink: '#0b0b0b', second: '#52514e', muted: '#86857f', empty: '#e4e3dd' },
  dark: { ink: '#f0efec', second: '#c3c2b7', muted: '#8d8c85', empty: '#2a2a28' }
};
const luma = hex => { const n = parseInt(hex.slice(1), 16), f = v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }; return .2126 * f(n >> 16 & 255) + .7152 * f(n >> 8 & 255) + .0722 * f(n & 255); };
const paletteFor = bg => PALETTES[(bg.type === 'solid' ? luma(bg.c1) : (luma(bg.c1) + luma(bg.c2)) / 2) < 0.18 ? 'dark' : 'light'];
// Pretendard (SIL Open Font License, in fonts/); a font the student adds comes first, and takes over
const FACE = '"Student Font","Pretendard",-apple-system,"Apple SD Gothic Neo","Helvetica Neue",Arial,sans-serif';
// How each text starts out; a student can change any of it. size: in the default box, from which it grows and shrinks with the box
// (while "fit" is on); leading: line height, tracking: letter spacing, both in times the size; color: a name in the palette, or a hex
const TYPE = {
  title: { size: 96, min: 40, weight: 600, leading: 1.18, tracking: -0.02, halign: 'left', valign: 'bottom', color: 'ink', opacity: 100 },   // stands on the foot of its box, just above the one-liner
  line: { size: 44, min: 24, weight: 400, leading: 1.45, tracking: 0, halign: 'left', valign: 'top', color: 'second', opacity: 100 },
  by: { size: 44, min: 24, weight: 400, leading: 1.45, tracking: 0, halign: 'left', valign: 'bottom', color: 'ink', opacity: 100 }   // the credit: the one-liner's size and leading
};
const styleOf = (role, c) => { const s = { ...TYPE[role] }; for (const [k, v] of Object.entries(c.styles?.[role] || {})) if (v != null) s[k] = v; return s; };
const colorOf = (role, c) => { const v = styleOf(role, c).color; return String(v).startsWith('#') ? v : paletteFor(c.bg || DEFAULT_BG)[v]; };

// the background, as in the Frame tool: a colour, or a gradient between two
function paintBackground(ctx, bg) {
  const { type, c1, c2, angle } = bg;
  if (type === 'solid') ctx.fillStyle = c1;
  else if (type === 'linear') {
    // as in CSS: 0° points up, 90° right, and the line spans the whole box
    const a = angle * Math.PI / 180, dx = Math.sin(a), dy = -Math.cos(a);
    const half = (Math.abs(W * dx) + Math.abs(H * dy)) / 2;
    const g = ctx.createLinearGradient(W / 2 - dx * half, H / 2 - dy * half, W / 2 + dx * half, H / 2 + dy * half);
    g.addColorStop(0, c1); g.addColorStop(1, c2); ctx.fillStyle = g;
  } else {
    const g = ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, Math.hypot(W, H) / 2);
    g.addColorStop(0, c1); g.addColorStop(1, c2); ctx.fillStyle = g;
  }
  ctx.fillRect(0, 0, W, H);
}
const DEFAULT_BG = { type: 'solid', c1: '#f3f2ee', c2: '#d9d7cf', angle: 180 };

/* ---------- time (seconds) ---------- */
const T = {
  title: 0.5, line: 0.85, by: 1.15,   // when each text starts to come in
  lines: 0.1,                          // a line follows the one before it by this much
  words: 0.07,                         // and, in "by word", a word follows the word before it
  exit: 0.6,                           // everything fades out over the last this many seconds
  min: 6, max: 12, tail: 0.8
};
// long enough for the whole greeting, within the limits
const duration = clip => Math.round(Math.min(T.max, Math.max(T.min, (clip || 0) + T.tail)) * 30) / 30;

const clamp = v => Math.max(0, Math.min(1, v));
const prog = (t, from, len) => clamp((t - from) / len);
const outQuint = p => 1 - (1 - p) ** 5;
const outCubic = p => 1 - (1 - p) ** 3;
const inOut = p => p < .5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2;

/* ---------- fitting the words into their box ---------- */
const font = (size, weight = 400) => `${weight} ${size}px ${FACE}`;
// breaks at spaces (so Korean words stay whole); only a word wider than the line is split
function wrap(ctx, text, width) {
  const lines = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.trim().split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (ctx.measureText(next).width <= width) { line = next; continue; }
      if (line) lines.push(line);
      line = '';
      for (const ch of word) {
        if (line && ctx.measureText(line + ch).width > width) { lines.push(line); line = ''; }
        line += ch;
      }
    }
    if (line) lines.push(line);
  }
  return lines;
}
// With "fit" on (the start): the largest size, up to the box's own, at which the words fit its width and height without
// splitting a word. With it off: the size that was asked for, whatever the box.
function fit(ctx, text, role, box, style) {
  const area = rect(box), home = rect(DEFAULT_BOXES[role]), auto = style.fit !== false;
  const grow = Math.sqrt(area.w * area.h / (home.w * home.h));
  const set = size => { ctx.font = font(size, style.weight); ctx.letterSpacing = `${size * style.tracking}px`; };
  const measure = size => {
    set(size);
    const lines = wrap(ctx, text, area.w), lh = Math.round(size * style.leading);
    // the height of the first line: capitals, or the taller Hangul
    const asc = ctx.measureText(/[ㄱ-힣]/.test(text) ? '한' : 'H').actualBoundingBoxAscent;
    return { size, lines, lh, asc, area, tracking: style.tracking };
  };
  if (!auto) return measure(Math.max(1, Math.round(style.size)));
  const min = TYPE[role].min;
  for (let size = Math.max(min, Math.round(TYPE[role].size * Math.min(2, grow))); ; size = Math.max(min, size - 2)) {
    const out = measure(size);
    const drop = style.valign === 'top' ? size * 0.22 : 0;
    const most = Math.max(1, Math.floor((area.h - out.asc - drop) / out.lh) + 1);
    const whole = text.split(/\s+/).every(w => ctx.measureText(w).width <= area.w);
    if (out.lines.length <= most && whole) return out;
    if (size <= min) {
      if (out.lines.length > most) { out.lines = out.lines.slice(0, most); out.lines[most - 1] = out.lines[most - 1].replace(/.{1}$/, '…'); }
      return out;
    }
  }
}

let cache = { key: null };
function setText(ctx, c) {
  const key = JSON.stringify([c.title, c.line, c.by, c.boxes, c.styles, c.fontsAt]);
  if (cache.key === key) return cache;
  ctx.save();
  cache = { key };
  for (const role of Object.keys(TYPE)) cache[role] = fit(ctx, c[role], role, c.boxes[role], styleOf(role, c));
  ctx.restore();
  return cache;
}
// the size each text has been given, for the panel
const sizes = () => Object.fromEntries(Object.keys(TYPE).map(r => [r, cache[r]?.size]));

/* ---------- how the words come in ---------- */
// GSAP (in vendor/): SplitText cuts each line into letters or words, a GSAP timeline moves them (eases, stagger), and each frame is a seek into
// that timeline. GSAP moves page elements and cannot draw into this canvas, so the pieces live in a hidden copy of the words on the page, and
// what GSAP has done to each of them (shift, scale, turn, skew, blur, opacity) is read off it and painted here.
//   reveal: each line rises out of a mask (expo.out)     skew: words rise out of a mask, skewed, and straighten (power4.out)
//   scramble: random characters settle, one by one, into the words
const ANIMS = ['reveal', 'skew', 'scramble'];
// unit: what is moved (line, word or letter); mask: what hides the piece until it is in place; from/to: GSAP properties; stagger: seconds between pieces
const RECIPES = {
  reveal:  { unit: 'line', mask: 'line', from: { yPercent: 115 }, to: { yPercent: 0 }, ease: 'expo.out', dur: 1.5, each: 0.12 },
  skew:    { unit: 'word', mask: 'word', from: { yPercent: 115, skewY: 9 }, to: { yPercent: 0, skewY: 0 }, ease: 'power4.out', dur: 1.2, each: 0.07 },
  scramble: { unit: 'line', mask: null, from: { p: 0 }, to: { p: 1 }, ease: 'none', dur: 1.5, each: 0 }
};
// the fixed pseudo-random number from two integers: the same in the preview and in the export
const hash = (a, b) => { let h = (a * 374761393 + b * 668265263) | 0; h = (h ^ (h >>> 13)) * 1274126177 | 0; return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
const SCRAMBLE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789#%&*+<>/=?', HANGUL = '가나다라마바사아자차카타파하고노도로모보소오조초코토포호';
const canBlur = typeof CanvasRenderingContext2D !== 'undefined' && 'filter' in CanvasRenderingContext2D.prototype;

let motion = { key: null };
// the hidden copy of the words, one block per line; its elements are what GSAP moves
function replica() {
  let box = document.getElementById('gsapReplica');
  if (!box) { box = document.createElement('div'); box.id = 'gsapReplica'; box.setAttribute('aria-hidden', 'true');
    box.style.cssText = 'position:fixed;left:-99999px;top:0;visibility:hidden;pointer-events:none;white-space:pre;font:100px sans-serif'; document.body.appendChild(box); }
  return box;
}
// one timeline for all the pieces of all the texts; rebuilt only when the words, their sizes or the way in change
function timeline(c, text) {
  const anim = ANIMS.includes(c.anim) ? c.anim : 'reveal', rec = RECIPES[anim];
  const key = JSON.stringify([anim, Object.keys(TYPE).map(r => [text[r].lines, text[r].size])]);
  if (motion.key === key) return motion;
  motion.tl?.kill(); motion.splits?.forEach(sp => sp.revert());
  const g = window.gsap, ST = window.SplitText, box = replica(); box.replaceChildren();
  const tl = g ? g.timeline({ paused: true }) : null;
  motion = { key, anim, rec, tl, splits: [], units: {} };
  if (!g) return motion;
  if (ST) g.registerPlugin(ST);
  for (const role of Object.keys(TYPE)) {
    motion.units[role] = text[role].lines.map((ln, i) => {
      const row = document.createElement('div'); row.textContent = ln; box.appendChild(row);
      let els = [row], pieces;
      if (rec.unit !== 'line' && ST) { const sp = ST.create(row, { type: rec.unit === 'char' ? 'chars' : 'words', aria: 'none' }); motion.splits.push(sp); els = rec.unit === 'char' ? sp.chars : sp.words; }
      // which letters of the line each element stands for (spaces are not elements)
      let ptr = 0; pieces = els.map(el => { const str = rec.unit === 'line' ? ln : el.textContent, at = rec.unit === 'line' ? 0 : ln.indexOf(str, ptr); ptr = at + str.length; return { el, str, at: Math.max(0, at) }; });
      const start = T[role] + i * T.lines, each = Math.min(rec.each, 0.9 / Math.max(1, els.length)), targets = rec.unit === 'scramble' ? [] : els;
      if (anim === 'scramble') { pieces[0].p = { p: 0 }; tl.fromTo(pieces[0].p, rec.from, { ...rec.to, duration: rec.dur, ease: rec.ease }, start); }
      else tl.fromTo(targets, rec.from, { ...rec.to, duration: rec.dur, ease: rec.ease, stagger: each ? { each, from: rec.random ? 'random' : 'start' } : 0 }, start);
      return pieces;
    });
  }
  return motion;
}
// what GSAP has done to an element
const gp = (el, k) => window.gsap.getProperty(el, k);
function state(el) {
  const f = /blur\(([\d.]+)px\)/.exec(el.style.filter || '');
  return { x: gp(el, 'x') || 0, y: gp(el, 'y') || 0, xp: gp(el, 'xPercent') || 0, yp: gp(el, 'yPercent') || 0, r: gp(el, 'rotation') || 0,
    sx: gp(el, 'scaleX'), sy: gp(el, 'scaleY'), kx: gp(el, 'skewX') || 0, ky: gp(el, 'skewY') || 0, o: gp(el, 'opacity'), b: f ? +f[1] : 0 };
}

function animate(ctx, role, block, t, c, M) {
  const style = styleOf(role, c), { area, size, lh, asc, lines } = block;
  if (!lines.length || !M.tl) return;
  const alpha = ctx.globalAlpha * clamp(style.opacity / 100), sc = ctx.getTransform().a || 1, above = size * 0.98, below = size * 0.3;
  ctx.font = font(size, style.weight); ctx.letterSpacing = `${size * block.tracking}px`; ctx.fillStyle = colorOf(role, c);
  // the first baseline: the words stand at the box's top, middle or foot
  const total = asc + (lines.length - 1) * lh;
  const first = style.valign === 'bottom' ? area.y + area.h - (lines.length - 1) * lh : style.valign === 'middle' ? area.y + (area.h - total) / 2 + asc : area.y + asc;
  const side = { left: 0, center: .5, right: 1 }[style.halign] ?? 0;
  lines.forEach((text, i) => {
    const base = first + i * lh, lw = ctx.measureText(text).width, x = area.x + (area.w - lw) * side;
    for (const u of M.units[role][i] || []) {
      if (u.str.trim() === '') continue;
      const left = x + (u.at ? ctx.measureText(text.slice(0, u.at)).width : 0), wd = ctx.measureText(u.str).width;
      ctx.save();
      if (M.anim === 'scramble') {
        // each letter has its turn along the line; before it, a random one stands in its place
        const p = u.p.p, n = text.length;
        for (let k = 0; k < n; k++) {
          const ch = text[k]; if (ch === ' ') continue;
          const lx = x + (k ? ctx.measureText(text.slice(0, k)).width : 0), cw = ctx.measureText(ch).width;
          if (p >= 0.12 + 0.88 * (k + 1) / n) { ctx.globalAlpha = alpha; ctx.fillText(ch, lx, base); continue; }
          const pool = /[ㄱ-힣]/.test(ch) ? HANGUL : SCRAMBLE, gl = pool[Math.floor(hash(k + i * 97, Math.floor(t * 18)) * pool.length)];
          ctx.globalAlpha = alpha * 0.55 * clamp(p * 8);
          ctx.fillText(gl, lx + (cw - ctx.measureText(gl).width) / 2, base);
        }
        ctx.restore(); continue;
      }
      const s = state(u.el);
      if (s.o <= 0.004) { ctx.restore(); continue; }
      // the mask: the line's own band, or the band of the word
      if (M.rec.mask === 'line') { ctx.beginPath(); ctx.rect(area.x - 20, base - above, area.w + 40, above + below); ctx.clip(); }
      else if (M.rec.mask === 'word') { ctx.beginPath(); ctx.rect(left - 6, base - above, wd + 12, above + below); ctx.clip(); }
      ctx.globalAlpha = alpha * clamp(s.o);
      if (s.b > 0.3 && canBlur) ctx.filter = `blur(${s.b * sc}px)`;
      const kw = M.rec.unit === 'line' ? lw : wd;
      // shifts in percent are of the piece's own size (its width across, the line's height down); it turns, scales and skews about its middle
      ctx.translate(left + kw / 2 + s.x + s.xp * kw / 100, base - asc * 0.5 + s.y + s.yp * lh / 100);
      ctx.rotate(s.r * Math.PI / 180); ctx.transform(1, Math.tan(s.ky * Math.PI / 180), Math.tan(s.kx * Math.PI / 180), 1, 0, 0); ctx.scale(s.sx, s.sy);
      ctx.translate(-kw / 2, asc * 0.5);
      ctx.fillText(M.rec.unit === 'line' ? text : u.str, 0, 0);
      ctx.restore();
    }
  });
}

/* ---------- the agent ---------- */
// the video fills the box, cropped at the sides or the top and foot as needed; a decoder frame comes unturned, so it is turned here
function cover(ctx, source, rotation, w, h) {
  const sw = source.displayWidth || source.videoWidth || source.width, sh = source.displayHeight || source.videoHeight || source.height;
  if (!sw || !sh) return;
  const turned = (rotation || 0) % 180 !== 0, k = Math.max(w / (turned ? sh : sw), h / (turned ? sw : sh));
  ctx.save();
  ctx.translate(w / 2, h / 2); ctx.rotate((rotation || 0) * Math.PI / 180);
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, -sw * k / 2, -sh * k / 2, sw * k, sh * k);
  ctx.restore();
}

// the video stays where it is from the first frame; whatever the agent does, it does inside it
function agent(ctx, c, pal) {
  const a = rect(c.boxes.agent, true);
  ctx.save();
  ctx.translate(a.x, a.y);
  ctx.beginPath(); ctx.rect(0, 0, a.w, a.h); ctx.clip();
  ctx.fillStyle = pal.empty; ctx.fillRect(0, 0, a.w, a.h);
  if (c.source) cover(ctx, c.source, c.rotation, a.w, a.h);
  else {
    ctx.fillStyle = pal.muted; ctx.font = font(32); ctx.textAlign = 'center';
    ctx.fillText('Your agent’s video', a.w / 2, a.h / 2 + 10);
  }
  ctx.restore();
}

function draw(ctx, t, c) {
  const D = c.duration, bg = c.bg || DEFAULT_BG, pal = paletteFor(bg);
  ctx.save();
  ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left'; ctx.fontKerning = 'normal';
  paintBackground(ctx, bg);

  // leaving: a fade to the plain background
  ctx.globalAlpha = 1 - inOut(clamp((t - (D - T.exit)) / (T.exit - 1 / 30)));

  agent(ctx, c, pal);
  const text = setText(ctx, c), M = timeline(c, text);
  if (M.tl) M.tl.time(t, false);
  for (const role of Object.keys(TYPE)) animate(ctx, role, text[role], t, c, M);
  ctx.restore();
}

window.Scene = { W, H, G, T, FACE, TYPE, ANIMS, DEFAULT_BOXES, DEFAULT_BG, rect, duration, draw, styleOf, colorOf, sizes };
})();
