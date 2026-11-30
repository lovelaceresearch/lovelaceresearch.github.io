// Frame: a video placed on a larger canvas (rounded corners, a shadow, a colour or gradient behind it), exported as an MP4 at full size.
// Preview and export draw with the same function; the export does its own RGB → YUV step so the colours come out as they look here.
(() => {
'use strict';
UI.topBar('frame');
const $ = id => document.getElementById(id);

/* ---------- state ---------- */
const DEFAULT = {
  cw: 1800, ch: 2400,
  bg: { type: 'linear', c1: '#000000', c2: '#3a3a3a', angle: 180 },
  v: { x: 0, y: 0, w: 1080, radius: 24 },
  sh: { on: false, color: '#000000', opacity: 30, x: 0, y: 24, blur: 80 },
  out: { fps: 60, mbps: 40, tin: 0, tout: '' }
};
const KEY = 'frame-tool';
let S = structuredClone(DEFAULT);
try {   // one level deep, so a setting added later still gets its default
  const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
  for (const k of Object.keys(S)) if (k in saved) S[k] = typeof S[k] === 'object' ? { ...S[k], ...saved[k] } : saved[k];
} catch (e) {}
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} };

const video = document.createElement('video');
video.muted = true; video.loop = true; video.playsInline = true;
let src = null;        // { url, name }
let aspect = 16 / 9;   // the video's width / height
const vh = () => Math.round(S.v.w / aspect);

/* ---------- drawing (shared by preview and export) ---------- */
const hexToRgb = hex => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };

function paintBackground(ctx, W, H) {
  const { type, c1, c2, angle } = S.bg;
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

// ctx is scaled so that 1 unit = 1 canvas pixel, by k; shadows ignore the transform, so they get k by hand
function paint(ctx, source, k) {
  paintStill(ctx, k);
  if (!source) return;
  ctx.save();
  ctx.beginPath(); ctx.roundRect(S.v.x, S.v.y, S.v.w, vh(), radius()); ctx.clip();
  drawVideo(ctx, source, 0);
  ctx.restore();
}
const radius = () => Math.max(0, Math.min(S.v.radius, S.v.w / 2, vh() / 2));
// what does not move: the background and the video's shadow
function paintStill(ctx, k) {
  paintBackground(ctx, S.cw, S.ch);
  if (!src || !(S.sh.on && S.sh.opacity > 0)) return;
  const { x, y, w } = S.v, h = vh(), [R, G, B] = hexToRgb(S.sh.color);
  ctx.save();
  ctx.shadowColor = `rgba(${R},${G},${B},${S.sh.opacity / 100})`;
  ctx.shadowBlur = S.sh.blur * k; ctx.shadowOffsetX = S.sh.x * k; ctx.shadowOffsetY = S.sh.y * k;
  ctx.fillStyle = '#000'; ctx.beginPath(); ctx.roundRect(x, y, w, h, radius()); ctx.fill();
  ctx.restore();
}
// the video in its place; a decoder frame comes unturned, so it is turned here as a <video> would show it
function drawVideo(ctx, source, rotation) {
  const { x, y, w } = S.v, h = vh();
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  if (!rotation) { ctx.drawImage(source, x, y, w, h); return; }
  ctx.save();
  ctx.translate(x + w / 2, y + h / 2); ctx.rotate(rotation * Math.PI / 180);
  const side = rotation % 180 ? [h, w] : [w, h];
  ctx.drawImage(source, -side[0] / 2, -side[1] / 2, side[0], side[1]);
  ctx.restore();
}

/* ---------- the stage ---------- */
const stage = $('stage'), board = $('board'), view = $('view'), vctx = view.getContext('2d');
let scale = 1;   // screen px per canvas px
let selected = false;   // the video shows its frame, handles and size only while selected
function select(on) { selected = on && !!src; $('sel').classList.toggle('on', selected); }

function layout() {
  const r = stage.getBoundingClientRect(), pad = 48, foot = src ? 56 : 0;   // keep clear of the transport
  scale = Math.max(.01, Math.min((r.width - pad * 2) / S.cw, (r.height - pad * 2 - foot) / S.ch));
  const w = S.cw * scale, h = S.ch * scale;
  Object.assign(board.style, { width: `${w}px`, height: `${h}px`, left: `${(r.width - w) / 2}px`, top: `${(r.height - foot - h) / 2}px` });
  const dpr = devicePixelRatio || 1;
  view.width = Math.round(w * dpr); view.height = Math.round(h * dpr);
  $('boardLabel').textContent = `${S.cw} × ${S.ch} · ${Math.round(scale * 100)}%`;
  draw();
}

function draw() {
  const k = view.width / S.cw;
  vctx.setTransform(k, 0, 0, k, 0, 0);
  paint(vctx, src && video.readyState >= 2 ? video : null, k);
  const sel = $('sel');
  sel.hidden = !src;
  if (!src) return;
  Object.assign(sel.style, { left: `${S.v.x * scale}px`, top: `${S.v.y * scale}px`, width: `${S.v.w * scale}px`, height: `${vh() * scale}px` });
  $('sizeTag').textContent = `${Math.round(S.v.w)} × ${vh()}`;
}

/* ---------- the panel ---------- */
const refreshers = [];
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// a number field; its label drags the value sideways (Shift: ×10)
function num(id, get, set) {
  const el = $(id);
  el.addEventListener('input', () => { if (el.value === '' || isNaN(+el.value)) return; set(+el.value); changed(); });
  el.addEventListener('change', refresh);
  const label = el.parentElement.querySelector('span');
  label?.addEventListener('pointerdown', e => {
    if (el.disabled) return;
    e.preventDefault(); label.setPointerCapture(e.pointerId);
    const x0 = e.clientX, v0 = get();
    const move = ev => { set(Math.round(v0 + (ev.clientX - x0) * (ev.shiftKey ? 10 : 1))); changed(); refresh(); };
    const up = () => { label.removeEventListener('pointermove', move); label.removeEventListener('pointerup', up); label.removeEventListener('pointercancel', up); };
    label.addEventListener('pointermove', move); label.addEventListener('pointerup', up); label.addEventListener('pointercancel', up);
  });
  refreshers.push(() => { if (document.activeElement !== el) el.value = Math.round(get() * 100) / 100; });
}

// a slider with its value written beside it
function slider(id, get, set, fmt = v => v) {
  const el = $(id), out = $(`${id}Out`);
  el.addEventListener('input', () => { set(+el.value); out.textContent = fmt(get()); changed(); });
  refreshers.push(() => { el.value = get(); out.textContent = fmt(get()); UI.fill(el); });
}

// a colour: the swatch and the hex stay in step
function color(pickId, hexId, get, set) {
  const pick = $(pickId), hex = $(hexId);
  pick.addEventListener('input', () => { set(pick.value); hex.value = pick.value.toUpperCase(); changed(); });
  hex.addEventListener('input', () => {
    let v = hex.value.trim();
    if (!v.startsWith('#')) v = `#${v}`;
    if (/^#[0-9a-f]{3}$/i.test(v)) v = `#${[...v.slice(1)].map(c => c + c).join('')}`;
    if (/^#[0-9a-f]{6}$/i.test(v)) { set(v.toLowerCase()); pick.value = v.toLowerCase(); changed(); }
  });
  hex.addEventListener('change', refresh);
  refreshers.push(() => { pick.value = get(); if (document.activeElement !== hex) hex.value = get().toUpperCase(); });
}

function seg(id, get, set) {
  const el = $(id);
  UI.segment(el, v => { set(v); changed(); refresh(); });
  refreshers.push(() => UI.choose(el, get()));
}

const even = n => clamp(Math.round(n / 2) * 2, 16, 8192);   // H.264 with 4:2:0 wants even sides
num('cw', () => S.cw, v => { S.cw = even(v); });
num('ch', () => S.ch, v => { S.ch = even(v); });
seg('bgType', () => S.bg.type, v => { S.bg.type = v; });
color('c1p', 'c1', () => S.bg.c1, v => { S.bg.c1 = v; });
color('c2p', 'c2', () => S.bg.c2, v => { S.bg.c2 = v; });
slider('angle', () => S.bg.angle, v => { S.bg.angle = v; }, v => `${v}°`);
num('vx', () => S.v.x, v => { S.v.x = v; });
num('vy', () => S.v.y, v => { S.v.y = v; });
num('vw', () => S.v.w, v => { resizeKeepCentre(Math.max(2, v)); });
num('vh', vh, v => { resizeKeepCentre(Math.max(2, v) * aspect); });
slider('radius', () => S.v.radius, v => { S.v.radius = Math.max(0, v); }, v => `${v} px`);
color('shcp', 'shc', () => S.sh.color, v => { S.sh.color = v; });
slider('sho', () => S.sh.opacity, v => { S.sh.opacity = clamp(v, 0, 100); }, v => `${v}%`);
slider('shb', () => S.sh.blur, v => { S.sh.blur = Math.max(0, v); }, v => `${v} px`);
num('shx', () => S.sh.x, v => { S.sh.x = v; });
num('shy', () => S.sh.y, v => { S.sh.y = v; });
seg('fps', () => S.out.fps, v => { S.out.fps = +v; });
slider('mbps', () => S.out.mbps, v => { S.out.mbps = clamp(v, 4, 120); }, v => `${v} Mbps`);
num('tin', () => S.out.tin, v => { S.out.tin = Math.max(0, v); });
// Out may be left empty: to the end
$('tout').addEventListener('input', () => { S.out.tout = $('tout').value === '' ? '' : Math.max(0, +$('tout').value); save(); refresh(); });

$('shOn').addEventListener('change', () => { S.sh.on = $('shOn').checked; changed(); refresh(); });
$('rotate').addEventListener('click', () => {
  const ox = S.v.x + S.v.w / 2 - S.cw / 2, oy = S.v.y + vh() / 2 - S.ch / 2;
  [S.cw, S.ch] = [S.ch, S.cw];
  S.v.w = Math.min(S.v.w, S.cw);
  S.v.x = Math.round(S.cw / 2 + ox - S.v.w / 2); S.v.y = Math.round(S.ch / 2 + oy - vh() / 2);
  changed(); refresh();
});
$('swap').addEventListener('click', () => { [S.bg.c1, S.bg.c2] = [S.bg.c2, S.bg.c1]; changed(); refresh(); });
UI.segment($('preset'), v => {
  if (v === 'custom') { $('cw').focus(); $('cw').select(); return; }
  const [w, h] = v.split('x').map(Number);
  const ox = S.v.x + S.v.w / 2 - S.cw / 2, oy = S.v.y + vh() / 2 - S.ch / 2;   // keep the offset from the centre
  S.cw = w; S.ch = h;
  S.v.x = Math.round(S.cw / 2 + ox - S.v.w / 2);
  S.v.y = Math.round(S.ch / 2 + oy - vh() / 2);
  changed(); refresh();
});

function resizeKeepCentre(w) {
  const cx = S.v.x + S.v.w / 2, cy = S.v.y + vh() / 2;
  S.v.w = Math.round(w);
  S.v.x = Math.round(cx - S.v.w / 2);
  S.v.y = Math.round(cy - vh() / 2);
}
function centre(h, v) {
  if (h) S.v.x = Math.round((S.cw - S.v.w) / 2);
  if (v) S.v.y = Math.round((S.ch - vh()) / 2);
  changed(); refresh();
}
$('centerH').addEventListener('click', () => centre(true, false));
$('centerV').addEventListener('click', () => centre(false, true));
$('centerBoth').addEventListener('click', () => centre(true, true));
$('native').addEventListener('click', () => { if (video.videoWidth) { resizeKeepCentre(video.videoWidth); changed(); refresh(); } });

let lastSize = '';
function changed() {
  save();
  const size = `${S.cw}x${S.ch}`;
  if (size !== lastSize) { lastSize = size; layout(); } else draw();
}

function refresh() {
  refreshers.forEach(f => f());
  const size = `${S.cw}x${S.ch}`, preset = $('preset');
  UI.choose(preset, [...preset.querySelectorAll('button')].some(b => b.dataset.value === size) ? size : 'custom');
  if (document.activeElement !== $('tout')) $('tout').value = S.out.tout;
  $('shOn').checked = S.sh.on;
  $('shadow').hidden = !S.sh.on;
  document.querySelectorAll('.grad').forEach(el => { el.hidden = S.bg.type === 'solid'; });
  document.querySelectorAll('.lin').forEach(el => { el.hidden = S.bg.type !== 'linear'; });
  $('swap').disabled = S.bg.type === 'solid';
  ['vx', 'vy', 'vw', 'vh', 'centerH', 'centerV', 'centerBoth', 'native'].forEach(id => { $(id).disabled = !src; });
  const info = $('nativeInfo');
  if (video.videoWidth && src) {
    const k = S.v.w / video.videoWidth, up = k > 1.001;
    info.textContent = `The video is ${video.videoWidth} × ${video.videoHeight}; it is shown at ${Math.round(k * 100)}%.` + (up ? ' Larger than its own size, so it will look softer.' : '');
    info.classList.toggle('warn', up);
  }
  const fpsNote = $('fpsNote');
  if (sourceFps) {
    const off = Math.abs(S.out.fps - sourceFps) / sourceFps > 0.03;
    fpsNote.textContent = `The video runs at ${Math.round(sourceFps * 100) / 100} fps.` + (off ? (S.out.fps > sourceFps ? ' A higher rate repeats frames: a larger file, no smoother.' : ' A lower rate drops frames: less smooth.') : ' Exported at the same rate.');
    fpsNote.classList.toggle('warn', off);
  }
  $('exportNote').textContent = '';
  $('output').textContent = `${S.cw} × ${S.ch} · ${S.out.fps} fps · ${S.out.mbps} Mbps`;
}

/* ---------- moving and resizing on the canvas ---------- */
const SNAP = 6;   // screen px
function showGuides(gx, gy) {
  $('guideV').hidden = gx == null; $('guideH').hidden = gy == null;
  if (gx != null) $('guideV').style.left = `${gx * scale}px`;
  if (gy != null) $('guideH').style.top = `${gy * scale}px`;
}

$('sel').addEventListener('pointerdown', e => {
  e.preventDefault(); e.stopPropagation(); select(true);
  const sel = $('sel'); sel.setPointerCapture(e.pointerId);
  const corner = e.target.dataset.c, x0 = e.clientX, y0 = e.clientY;
  const start = { x: S.v.x, y: S.v.y, w: S.v.w, h: vh() };
  const move = ev => {
    const dx = (ev.clientX - x0) / scale, dy = (ev.clientY - y0) / scale;
    let gx = null, gy = null;
    if (!corner) {
      let x = start.x + dx, y = start.y + dy;
      if (!ev.metaKey && !ev.ctrlKey) {
        // snap the centre or an edge to the canvas's centre lines and edges
        const t = SNAP / scale;
        const snap = (pos, size, total) => {
          for (const [edge, target] of [[size / 2, total / 2], [0, 0], [size, total], [0, total / 2], [size, total / 2]])
            if (Math.abs(pos + edge - target) < t) return [target - edge, target];
          return [pos, null];
        };
        [x, gx] = snap(x, start.w, S.cw);
        [y, gy] = snap(y, start.h, S.ch);
      }
      S.v.x = Math.round(x); S.v.y = Math.round(y);
    } else {
      // a corner keeps the shape; Alt resizes around the centre
      const sx = corner.includes('e') ? 1 : -1, sy = corner.includes('s') ? 1 : -1, f = ev.altKey ? 2 : 1;
      const w = Math.max(20, Math.round(Math.max(start.w + sx * dx * f, (start.h + sy * dy * f) * aspect))), h = w / aspect;
      if (ev.altKey) { S.v.x = Math.round(start.x + start.w / 2 - w / 2); S.v.y = Math.round(start.y + start.h / 2 - h / 2); }
      else { S.v.x = Math.round(sx > 0 ? start.x : start.x + start.w - w); S.v.y = Math.round(sy > 0 ? start.y : start.y + start.h - h); }
      S.v.w = w;
    }
    showGuides(gx, gy);
    changed(); refresh();
  };
  const up = () => { showGuides(null, null); sel.removeEventListener('pointermove', move); sel.removeEventListener('pointerup', up); sel.removeEventListener('pointercancel', up); };
  sel.addEventListener('pointermove', move); sel.addEventListener('pointerup', up); sel.addEventListener('pointercancel', up);
});

addEventListener('keydown', e => {
  if (e.target.closest('input:not([type=range]):not([type=checkbox]),textarea,select') || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.code === 'Space') { if (!src) return; e.preventDefault(); togglePlay(); return; }
  const step = e.shiftKey ? 10 : 1;
  const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
  if (e.key === 'Escape') { select(false); return; }
  if (d && selected && e.target.type !== 'range') { e.preventDefault(); S.v.x += d[0]; S.v.y += d[1]; changed(); refresh(); }
});

// pressing anywhere else on the stage lets go of it (the panel does not, so its fields can still be changed)
stage.addEventListener('pointerdown', e => { if (!e.target.closest('#sel, .transport, .invite')) select(false); });

/* ---------- loading ---------- */
function load(file) {
  if (!file || (!file.type.startsWith('video/') && !/\.(mp4|mov|m4v|webm)$/i.test(file.name))) { if (file) UI.toast('That is not a video'); return; }
  if (exporting) return;
  if (src) URL.revokeObjectURL(src.url);
  src = { url: URL.createObjectURL(file), name: file.name.replace(/\.[^.]+$/, ''), file };
  video.src = src.url;
  video.addEventListener('loadedmetadata', () => {
    aspect = video.videoWidth / video.videoHeight;
    S.v.w = Math.min(S.v.w || 1080, S.cw);
    $('invite').hidden = true; $('transport').hidden = false;
    $('fileName').hidden = false; $('fileName').textContent = file.name; $('fileName').title = file.name;
    $('clear').hidden = false; $('export').disabled = false; $('still').disabled = false; $('pick').classList.remove('primary');
    layout(); centre(true, true); select(true);
    video.play().catch(() => {});
    detectRate();
  }, { once: true });
  video.addEventListener('error', () => { UI.toast('This browser cannot play that video'); clear(); }, { once: true });
}
// the video's own frame rate, from the times of the frames as they are shown; export then uses it, so no frame is dropped or repeated
let sourceFps = 0;
function detectRate() {
  sourceFps = 0;
  if (!('requestVideoFrameCallback' in HTMLVideoElement.prototype)) return;
  const times = [], mine = src;
  const step = (now, meta) => {
    if (src !== mine) return;
    times.push(meta.mediaTime);
    if (times.length < 16) { video.requestVideoFrameCallback(step); return; }
    const d = times.slice(1).map((t, i) => t - times[i]).filter(x => x > 0.004 && x < 0.2).sort((a, b) => a - b);
    if (!d.length) return;
    const fps = 1 / d[d.length >> 1];
    sourceFps = fps;
    const pick = [24, 25, 30, 50, 60].reduce((a, b) => Math.abs(b - fps) < Math.abs(a - fps) ? b : a);
    if (Math.abs(pick - fps) / pick < 0.03) { S.out.fps = pick; save(); }
    refresh();
  };
  video.requestVideoFrameCallback(step);
}

function clear() {
  if (exporting) return;
  video.pause(); video.removeAttribute('src'); video.load();
  if (src) URL.revokeObjectURL(src.url);
  src = null; result = null; sourceFps = 0; select(false);
  $('invite').hidden = false; $('transport').hidden = true; $('fileName').hidden = true; $('clear').hidden = true;
  $('export').disabled = true; $('still').disabled = true; $('again').disabled = true; $('pick').classList.add('primary'); $('status').hidden = true; $('progress').hidden = true;
  $('nativeInfo').textContent = 'Drag it on the canvas; drag a corner to resize (Alt from the centre). It snaps to the centre and edges; hold ⌘ to place freely. Arrow keys nudge it, Shift by 10.';
  $('nativeInfo').classList.remove('warn');
  layout(); refresh();
}
$('pick').addEventListener('click', () => $('file').click());
$('pickBig').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', () => { load($('file').files[0]); $('file').value = ''; });
$('clear').addEventListener('click', clear);
addEventListener('dragover', e => { if (![...e.dataTransfer.types].includes('Files')) return; e.preventDefault(); document.body.classList.add('dragging'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
addEventListener('drop', e => { e.preventDefault(); document.body.classList.remove('dragging'); load(e.dataTransfer.files[0]); });

/* ---------- transport ---------- */
const fmt = t => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
function togglePlay() { if (src) video.paused ? video.play() : video.pause(); }
$('play').addEventListener('click', togglePlay);
video.addEventListener('play', () => { $('play').textContent = '❚❚'; $('play').setAttribute('aria-label', 'Pause'); });
video.addEventListener('pause', () => { $('play').textContent = '▶'; $('play').setAttribute('aria-label', 'Play'); });
let scrubbing = false;
$('scrub').addEventListener('input', () => { scrubbing = true; video.currentTime = $('scrub').value / 1000 * (video.duration || 0); });
$('scrub').addEventListener('change', () => { scrubbing = false; });
video.addEventListener('seeked', draw);

(function tick() {
  if (src && video.readyState >= 2 && !exporting) {
    draw();
    if (!scrubbing && video.duration) { $('scrub').value = video.currentTime / video.duration * 1000; UI.fill($('scrub')); }
    $('time').textContent = `${fmt(video.currentTime)} / ${fmt(video.duration || 0)}`;
  }
  requestAnimationFrame(tick);
})();

/* ---------- export ---------- */
// The RGB → YUV step is done here, with the BT.709 matrix and video range, so the colours do not depend on how a
// browser's encoder converts them; the file is tagged with the same colour space, so players decode it back exactly.
const CS = { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false };

// The reference conversion, in exact integers (see yuv-gl.js, which does the same on the GPU); used only without WebGL 2
function rgbaToI420(rgba, W, H, out) {
  const Y = out.subarray(0, W * H), U = out.subarray(W * H, W * H * 5 / 4), V = out.subarray(W * H * 5 / 4), cw = W >> 1;
  for (let j = 0; j < H; j += 2) for (let i = 0; i < W; i += 2) {
    let R = 0, G = 0, B = 0;
    for (let dj = 0; dj < 2; dj++) for (let di = 0; di < 2; di++) {
      const q = (j + dj) * W + i + di, p = q * 4, r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
      Y[q] = Math.floor((42075000 + 219 * (2126 * r + 7152 * g + 722 * b)) / 2550000);
      R += r; G += g; B += b;
    }
    const c = (j >> 1) * cw + (i >> 1);
    U[c] = Math.floor((304016865 + 28 * (-2126 * R - 7152 * G + 9278 * B)) / 2365890);
    V[c] = Math.floor((258011295 + 28 * (7874 * R - 7152 * G - 722 * B)) / 2007870);
  }
}

// H.264 High profile at the lowest level that holds this frame size and rate, then higher ones
const LEVELS = [[0x28, 8192, 245760], [0x2a, 8704, 522240], [0x32, 22080, 589824], [0x33, 36864, 983040], [0x34, 36864, 2073600], [0x3c, 139264, 4177920], [0x3d, 139264, 8355840], [0x3e, 139264, 16711680]];
async function pickCodec(W, H, fps, bitrate) {
  const mbs = Math.ceil(W / 16) * Math.ceil(H / 16);
  const levels = LEVELS.filter(([, fs, rate]) => mbs <= fs && mbs * fps <= rate).map(([l]) => l.toString(16).padStart(2, '0'));
  for (const codec of [...levels.map(l => `avc1.6400${l}`), ...levels.map(l => `avc1.4d00${l}`)]) {
    const cfg = { codec, width: W, height: H, bitrate, framerate: fps, latencyMode: 'quality', avc: { format: 'avc' } };
    try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) return cfg; } catch (e) {}
  }
  return null;
}

// Where the frames come from: the file decoded in order (fast), or else a <video> sought frame by frame (slow, always works).
// Either way, frameAt(t) is the picture a <video> shows at time t.
async function frameSource(file, t0) {
  const fast = await Mp4Source.open(file);
  if (fast) { fast.start(t0); return { kind: 'decoder', rotation: fast.rotation, frameAt: t => fast.frameAt(t), close: fast.close }; }
  const ev = document.createElement('video');
  ev.muted = true; ev.playsInline = true; ev.preload = 'auto'; ev.src = src.url;
  await new Promise((res, rej) => { ev.onloadeddata = res; ev.onerror = () => rej(new Error('Could not read the video.')); });
  return {
    kind: 'seek', rotation: 0,
    frameAt: t => new Promise(res => { ev.addEventListener('seeked', () => res(ev), { once: true }); ev.currentTime = t; }),
    close: () => { ev.removeAttribute('src'); ev.load(); }
  };
}

// Builds each frame. What does not move (background, shadow) and the rounded edge's coverage are drawn once on the CPU,
// exactly as before; each frame only lays the video over them on the GPU and turns the result into YUV there.
function compositor(W, H, rotation) {
  const cpu = () => { const c = document.createElement('canvas'); c.width = W; c.height = H; return c; };
  const still = cpu(); paintStill(still.getContext('2d', { willReadFrequently: true, alpha: false, colorSpace: 'srgb' }), 1);
  const mask = cpu(), mctx = mask.getContext('2d', { willReadFrequently: true, colorSpace: 'srgb' });
  mctx.fillStyle = '#fff'; mctx.beginPath(); mctx.roundRect(S.v.x, S.v.y, S.v.w, vh(), radius()); mctx.fill();
  const layer = new OffscreenCanvas(W, H), lctx = layer.getContext('2d', { colorSpace: 'srgb' });
  const out = new OffscreenCanvas(W, H), octx = out.getContext('2d', { alpha: false, colorSpace: 'srgb' });
  const gpu = (() => { try { return YuvGL.create(W, H); } catch (e) { return null; } })();
  const cpuOut = gpu ? null : (() => { const c = cpu(); return c.getContext('2d', { willReadFrequently: true, alpha: false, colorSpace: 'srgb' }); })();
  const buffers = [0, 1, 2].map(() => new Uint8Array(gpu ? gpu.bytes : W * H * 3 / 2));
  let turn = 0;
  return {
    gpu: !!gpu,
    // the frame as I420 planes, in a buffer that stays untouched for the next two calls
    frame(source) {
      const buf = buffers[turn++ % 3];
      if (!gpu) {   // the old way: everything on the CPU
        cpuOut.setTransform(1, 0, 0, 1, 0, 0); cpuOut.drawImage(still, 0, 0);
        cpuOut.save(); cpuOut.beginPath(); cpuOut.roundRect(S.v.x, S.v.y, S.v.w, vh(), radius()); cpuOut.clip(); drawVideo(cpuOut, source, rotation); cpuOut.restore();
        rgbaToI420(cpuOut.getImageData(0, 0, W, H).data, W, H, buf);
        return { buf, layout: undefined };
      }
      lctx.globalCompositeOperation = 'source-over'; lctx.clearRect(0, 0, W, H);
      drawVideo(lctx, source, rotation);
      lctx.globalCompositeOperation = 'destination-in'; lctx.drawImage(mask, 0, 0);
      octx.drawImage(still, 0, 0); octx.drawImage(layer, 0, 0);
      gpu.convert(out, buf);
      if (gpu.lost()) throw new Error('The graphics context was lost. Try again.');
      return { buf, layout: gpu.layout };
    }
  };
}

let exporting = false, cancel = false, result = null;
const status = text => { $('status').hidden = false; $('status').textContent = text; };

async function exportVideo() {
  if (!src || exporting) return;
  if (!('VideoEncoder' in window)) { status('This browser cannot encode video. Open the page in a recent Chrome, or Safari 17 or later.'); return; }
  const W = S.cw, H = S.ch, fps = S.out.fps, bitrate = S.out.mbps * 1e6, dur = video.duration;
  const t0 = Math.min(S.out.tin || 0, dur), t1 = S.out.tout === '' ? dur : clamp(+S.out.tout, t0, dur);
  const total = Math.max(1, Math.round((t1 - t0) * fps));

  exporting = true; cancel = false; result = null;
  video.pause();
  $('exportText').textContent = 'Cancel'; $('exportNote').textContent = '';
  $('again').disabled = true; $('progress').hidden = false; $('bar').style.width = '0%';
  status(`${W} × ${H} · ${fps} fps · ${S.out.mbps} Mbps · ${fmt(t1 - t0)}`);
  const started = performance.now();

  let encoder, err = null, source;
  try {
    const cfg = await pickCodec(W, H, fps, bitrate);
    if (!cfg) throw new Error(`This browser cannot encode ${W} × ${H} H.264 at ${fps} fps.`);
    source = await frameSource(src.file, t0);
    const build = compositor(W, H, source.rotation);
    exportInfo = { source: source.kind, gpu: build.gpu };

    const muxer = new Mp4Muxer.Muxer({ target: new Mp4Muxer.ArrayBufferTarget(), video: { codec: 'avc', width: W, height: H, frameRate: fps }, fastStart: 'in-memory', firstTimestampBehavior: 'offset' });
    let room = null;   // resolves when the encoder has taken a frame off its queue
    encoder = new VideoEncoder({
      output: (chunk, meta) => {
        if (meta?.decoderConfig) meta = { ...meta, decoderConfig: { ...meta.decoderConfig, colorSpace: CS } };
        muxer.addVideoChunk(chunk, meta);
      },
      error: e => { err = e; room?.(); }
    });
    encoder.addEventListener?.('dequeue', () => { const r = room; room = null; r?.(); });
    encoder.configure(cfg);

    let shown = 0;
    for (let i = 0; i < total; i++) {
      if (cancel) throw new Error('cancelled');
      if (err) throw err;
      // a hair past the frame's start, so it is that frame and not the one before
      const picture = await source.frameAt(Math.min(t0 + i / fps + 0.002, dur - 0.001));
      const { buf, layout } = build.frame(picture);
      const frame = new VideoFrame(buf, { format: 'I420', codedWidth: W, codedHeight: H, layout, timestamp: Math.round(i * 1e6 / fps), duration: Math.round(1e6 / fps), colorSpace: CS });
      encoder.encode(frame, { keyFrame: i % (fps * 2) === 0 });
      frame.close();
      // keep the encoder busy, but not too far ahead
      while (encoder.encodeQueueSize > 4 && !err) await new Promise(r => { room = r; setTimeout(r, 20); });
      const now = performance.now();
      if (now - shown > 150 || i === total - 1) {
        shown = now;
        const p = (i + 1) / total, el = (now - started) / 1000;
        $('bar').style.width = `${p * 100}%`;
        status(`Frame ${i + 1} of ${total} · about ${Math.max(0, Math.round(el / p - el))} s left`);
        await new Promise(r => setTimeout(r));
      }
    }
    await encoder.flush();
    encoder.close();
    muxer.finalize();
    result = { blob: new Blob([muxer.target.buffer], { type: 'video/mp4' }), name: `${src.name}-${W}x${H}.mp4` };
    const secs = (performance.now() - started) / 1000;
    status(`${(result.blob.size / 1e6).toFixed(1)} MB · took ${secs < 10 ? secs.toFixed(1) : Math.round(secs)} s`);
    $('again').disabled = false;
    download();
    UI.toast('Saved');
  } catch (e) {
    try { if (encoder && encoder.state !== 'closed') encoder.close(); } catch (x) {}
    if (e.message === 'cancelled') { $('status').hidden = true; UI.toast('Cancelled'); }
    else status(`Failed: ${e.message || e}`);
  } finally {
    source?.close();
    exporting = false;
    $('progress').hidden = true;
    $('exportText').textContent = 'Export MP4';
    refresh();
  }
}
let exportInfo = null;

function download() {
  if (!result) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(result.blob); a.download = result.name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

$('export').addEventListener('click', () => { if (exporting) cancel = true; else exportVideo(); });
$('again').addEventListener('click', download);

/* ---------- a frame as an image ---------- */
// Drawn at the full canvas size the same way as the video's frames, but kept as RGB (no YUV, no chroma subsampling).
// PNG is lossless, so it never looks broken; JPEG at quality 95 is taken only where it clearly pays: when the PNG comes out
// more than 2.5 times as large and over 4 MB (noisy, photo-like frames, where the difference cannot be seen).
// Flat colour, gradients and sharp edges keep PNG: small there, and where JPEG would fringe or band.
const JPEG_QUALITY = 0.95, PNG_RATIO = 2.5, PNG_FREE = 4e6;
const toBlob = (canvas, type, q) => new Promise((res, rej) => canvas.toBlob(b => b ? res(b) : rej(new Error('Could not encode the image.')), type, q));
async function saveStill() {
  if (!src || exporting) return;
  video.pause();
  const btn = $('still'); btn.disabled = true;
  try {
    const W = S.cw, H = S.ch, canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    paint(canvas.getContext('2d', { willReadFrequently: true, alpha: false, colorSpace: 'srgb' }), video, 1);
    const [png, jpg] = await Promise.all([toBlob(canvas, 'image/png'), toBlob(canvas, 'image/jpeg', JPEG_QUALITY)]);
    const useJpg = png.size > PNG_FREE && png.size > PNG_RATIO * jpg.size;
    const blob = useJpg ? jpg : png, mb = b => `${(b.size / 1e6).toFixed(1)} MB`;
    const t = video.currentTime, stamp = `${Math.floor(t / 60)}m${(t % 60).toFixed(2).padStart(5, '0')}s`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `${src.name}-${stamp}-${W}x${H}.${useJpg ? 'jpg' : 'png'}`;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    lastStill = { type: useJpg ? 'jpeg' : 'png', png: png.size, jpg: jpg.size };
    status(useJpg
      ? `Saved as JPEG (${mb(jpg)}): the PNG would be ${mb(png)}, ${(png.size / jpg.size).toFixed(1)} times larger, for no difference you can see.`
      : `Saved as PNG (${mb(png)}), every pixel exact` + (png.size <= PNG_FREE ? ': small enough that nothing needs to be given up.' : `. JPEG would only be ${(png.size / jpg.size).toFixed(1)} times smaller (${mb(jpg)}), not worth the loss.`));
    UI.toast(`Saved ${useJpg ? 'JPEG' : 'PNG'}`);
  } catch (e) {
    status(`Failed: ${e.message || e}`);
  } finally { btn.disabled = !src; }
}
let lastStill = null;
$('still').addEventListener('click', saveStill);

// for automated checks
window.__frameTool = { S, load, exportVideo, get result() { return result?.blob; }, get exporting() { return exporting; }, get info() { return exportInfo; }, saveStill, get lastStill() { return lastStill; } };

/* ---------- start ---------- */
new ResizeObserver(layout).observe(stage);
lastSize = `${S.cw}x${S.ch}`;
refresh();
layout();
})();
