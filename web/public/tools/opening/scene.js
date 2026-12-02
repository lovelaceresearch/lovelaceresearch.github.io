// The opening itself: 1920 × 1080 on a 12-column grid. draw(ctx, t, content) paints the frame at time t;
// preview and export both use it. content.boxes says which grid cells each part takes.
// The story: the agent arrives in the middle and says hello, moves to its place, and the words come in.
(() => {
'use strict';

/* ---------- the grid ---------- */
// 12 columns × 6 rows of square cells, with the same margin on all four sides:
// 132 + 12 × 116 + 11 × 24 + 132 = 1920, and 132 + 6 × 116 + 5 × 24 + 132 = 1080
const W = 1920, H = 1080;
const G = { cols: 12, rows: 6, margin: 132, cell: 116, gutter: 24, unit: 140 };
// a box in cells (c, r: the first column and row, from 0; w, h: how many) → pixels
const rect = b => ({ x: G.margin + b.c * G.unit, y: G.margin + b.r * G.unit, w: b.w * G.unit - G.gutter, h: b.h * G.unit - G.gutter });
const DEFAULT_BOXES = {
  agent: { c: 6, r: 0, w: 6, h: 6 },
  title: { c: 0, r: 0, w: 5, h: 3 },
  line: { c: 0, r: 3, w: 5, h: 2 },
  by: { c: 0, r: 5, w: 5, h: 1 }
};
const HELLO = rect({ c: 3, r: 0, w: 6, h: 6 });   // where the agent says hello: the middle

/* ---------- the look (change it here, for everyone) ---------- */
const C = { bg: '#f3f2ee', empty: '#e4e3dd', ink: '#0b0b0b', second: '#52514e', muted: '#86857f' };
const FACE = '"Favorit Book","Helvetica Neue",Helvetica,Arial,sans-serif';
// size: the type size in the default box (it grows and shrinks with the box); words stand at the box's top, or on its foot
const TYPE = {
  title: { size: 112, min: 40, leading: 1.12, tracking: -0.02, foot: false, color: C.ink },
  line: { size: 48, min: 24, leading: 1.4, tracking: 0, foot: false, color: C.second },
  by: { size: 56, min: 24, leading: 1.25, tracking: 0, foot: true, color: C.ink }
};

/* ---------- time (seconds) ---------- */
const T = {
  clip: 0.4,                 // the agent's video starts
  move: [1.5, 2.4],          // the agent moves to its place
  title: 2.2, line: 2.55, by: 2.85,
  exit: 0.6,                 // everything leaves, over the last this many seconds
  min: 6, max: 12, tail: 0.8
};
// long enough for the whole greeting, within the limits
const duration = clip => Math.round(Math.min(T.max, Math.max(T.min, (clip || 0) + T.clip + T.tail)) * 30) / 30;

const clamp = v => Math.max(0, Math.min(1, v));
const prog = (t, from, len) => clamp((t - from) / len);
const outQuint = p => 1 - (1 - p) ** 5;
const inOut = p => p < .5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2;
const outBack = p => 1 + 2.4 * (p - 1) ** 3 + 1.4 * (p - 1) ** 2;
const mix = (a, b, p) => a + (b - a) * p;

/* ---------- fitting the words into their box ---------- */
const font = size => `400 ${size}px ${FACE}`;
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
// the largest size, up to the box's own, at which the words fit its width and height without splitting a word
function fit(ctx, text, role, box, base) {
  const style = TYPE[role], area = rect(box);
  const grow = Math.sqrt(box.w * box.h / (base.w * base.h));
  for (let size = Math.max(style.min, Math.round(style.size * Math.min(2, grow))); ; size = Math.max(style.min, size - 2)) {
    ctx.font = font(size); ctx.letterSpacing = `${size * style.tracking}px`;
    const lines = wrap(ctx, text, area.w), lh = Math.round(size * style.leading);
    // the height of the first line: capitals, or the taller Hangul
    const asc = ctx.measureText(/[ㄱ-힣]/.test(text) ? '한' : 'H').actualBoundingBoxAscent;
    const drop = style.foot ? 0 : size * 0.22;
    const most = Math.max(1, Math.floor((area.h - asc - drop) / lh) + 1);
    const whole = text.split(/\s+/).every(w => ctx.measureText(w).width <= area.w);
    const out = { size, lines, lh, asc, area, tracking: style.tracking };
    if (lines.length <= most && whole) return out;
    if (size <= style.min) {
      if (lines.length > most) { out.lines = lines.slice(0, most); out.lines[most - 1] = out.lines[most - 1].replace(/.{1}$/, '…'); }
      return out;
    }
  }
}

let cache = { key: null };
function setText(ctx, c) {
  const key = JSON.stringify([c.title, c.line, c.by, c.boxes, c.fontsAt]);
  if (cache.key === key) return cache;
  ctx.save();
  cache = { key };
  for (const role of Object.keys(TYPE)) cache[role] = fit(ctx, c[role], role, c.boxes[role], DEFAULT_BOXES[role]);
  ctx.restore();
  return cache;
}

// each line rises into place from behind an edge, one after another
function reveal(ctx, role, block, t) {
  const { area, size, lh, asc, lines } = block, style = TYPE[role];
  ctx.font = font(size); ctx.letterSpacing = `${size * block.tracking}px`; ctx.fillStyle = style.color;
  const first = style.foot ? area.y + area.h - (lines.length - 1) * lh : area.y + asc;   // the first baseline
  lines.forEach((text, i) => {
    const p = outQuint(prog(t, T[role] + i * 0.1, 0.9));
    if (p <= 0) return;
    const base = first + i * lh, above = size * 0.98, below = size * 0.3;
    ctx.save();
    ctx.beginPath(); ctx.rect(area.x - 20, base - above, area.w + 40, above + below); ctx.clip();
    ctx.globalAlpha *= clamp(p * 1.6);
    ctx.fillText(text, area.x, base + (1 - p) * (above + below));
    ctx.restore();
  });
}

/* ---------- the agent ---------- */
// the video, cropped to the square; a decoder frame comes unturned, so it is turned here
function cover(ctx, source, rotation, s) {
  const w = source.displayWidth || source.videoWidth || source.width, h = source.displayHeight || source.videoHeight || source.height;
  if (!w || !h) return;
  const k = s / Math.min(w, h);
  ctx.save();
  ctx.translate(s / 2, s / 2); ctx.rotate((rotation || 0) * Math.PI / 180);
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, -w * k / 2, -h * k / 2, w * k, h * k);
  ctx.restore();
}

function agent(ctx, t, c) {
  const inP = prog(t, 0.05, 0.75);
  if (inP <= 0) return;
  const to = rect(c.boxes.agent), m = inOut(prog(t, T.move[0], T.move[1] - T.move[0]));
  const x = mix(HELLO.x, to.x, m), y = mix(HELLO.y, to.y, m), s = mix(HELLO.w, to.w, m);
  const scale = mix(0.72, 1, outBack(inP));

  // two outlines spread from the square as it arrives, like a wave of the hand
  for (const delay of [0.35, 0.6]) {
    const p = prog(t, delay, 1.1);
    if (p <= 0 || p >= 1) continue;
    const grow = outQuint(p) * G.margin;
    ctx.save();
    ctx.globalAlpha *= (1 - p) * 0.5 * (1 - m);
    ctx.strokeStyle = C.ink; ctx.lineWidth = 2;
    ctx.strokeRect(x - grow, y - grow, s + 2 * grow, s + 2 * grow);
    ctx.restore();
  }

  ctx.save();
  ctx.globalAlpha *= clamp(inP * 2.5);
  ctx.translate(x + s / 2, y + s / 2); ctx.rotate((1 - outBack(inP)) * -0.07); ctx.scale(scale, scale); ctx.translate(-s / 2, -s / 2);
  ctx.beginPath(); ctx.rect(0, 0, s, s); ctx.clip();
  ctx.fillStyle = C.empty; ctx.fillRect(0, 0, s, s);
  if (c.source) cover(ctx, c.source, c.rotation, s);
  else {
    ctx.fillStyle = C.muted; ctx.font = font(Math.round(s / 20)); ctx.textAlign = 'center';
    ctx.fillText('Your agent’s video (1:1)', s / 2, s / 2 + s / 60);
  }
  ctx.restore();
}

function draw(ctx, t, c) {
  const D = c.duration;
  ctx.save();
  ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left'; ctx.fontKerning = 'normal';
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);

  // leaving: up and out, ending on the plain background
  const out = inOut(prog(t, D - T.exit, T.exit - 1 / 30));
  ctx.globalAlpha = 1 - out;
  ctx.translate(0, -48 * out);

  agent(ctx, t, c);
  const text = setText(ctx, c);
  for (const role of Object.keys(TYPE)) reveal(ctx, role, text[role], t);
  ctx.restore();
}

window.Scene = { W, H, G, T, FACE, DEFAULT_BOXES, rect, duration, draw };
})();
