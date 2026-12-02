// Opening: the same short intro for every student's video. They type the words, add their agent's 1:1 greeting,
// arrange the boxes on the grid, and export a 1920 × 1080 MP4 with the greeting's sound. The design and the motion live in scene.js.
(() => {
'use strict';
UI.topBar('opening');
const $ = id => document.getElementById(id);
const { W, H, G, T } = Scene;
const FPS = 30, MBPS = 16, RATE = 48000;

/* ---------- state ---------- */
const FIELDS = ['title', 'line', 'by'];
const SAMPLE = { title: 'Project title', line: 'One line about what your agent does.', by: 'Your name' };
const KEY = 'opening-tool';
const boxes = structuredClone(Scene.DEFAULT_BOXES);   // the grid cells each part takes
const onGrid = (id, b) => b && [b.c, b.r, b.w, b.h].every(Number.isInteger) && b.c >= 0 && b.r >= 0 && b.w >= 1 && b.h >= 1
  && b.c + b.w <= G.cols && b.r + b.h <= G.rows && (id !== 'agent' || (b.w === b.h && b.w >= 2));
try {
  const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
  for (const k of FIELDS) if (typeof saved[k] === 'string') $(k).value = saved[k];
  for (const id in boxes) if (onGrid(id, saved.boxes?.[id])) boxes[id] = saved.boxes[id];
  $('gridOn').checked = saved.grid === true;
} catch (e) {}
const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ ...Object.fromEntries(FIELDS.map(k => [k, $(k).value])), boxes, grid: $('gridOn').checked })); } catch (e) {} };

const video = document.createElement('video');
video.playsInline = true; video.preload = 'auto';
let src = null;          // { url, file, name, duration, width, height, audio }
let fontsAt = 0;         // counts font arrivals, so the text is measured again
let exporting = false, cancel = false, result = null, exportInfo = null;

const total = () => Scene.duration(src?.duration);
// what is shown: in the preview an empty field shows a sample, in the export it is never empty (export waits for all of them)
const content = (source, rotation = 0) => ({ ...Object.fromEntries(FIELDS.map(k => [k, $(k).value.trim() || SAMPLE[k]])), source, rotation, boxes, duration: total(), fontsAt });
const REST = 4.5;        // a time at which everything has arrived: shown while nothing plays

/* ---------- preview ---------- */
const stage = $('stage'), board = $('board'), view = $('view'), vctx = view.getContext('2d', { alpha: false });
let time = REST, playing = false, last = 0;

function layout() {
  const r = stage.getBoundingClientRect(), pad = Math.min(48, r.width * .04), foot = 56;
  const scale = Math.max(.01, Math.min((r.width - pad * 2) / W, (r.height - pad * 2 - foot) / H));
  const w = W * scale, h = H * scale;
  Object.assign(board.style, { width: `${w}px`, height: `${h}px`, left: `${(r.width - w) / 2}px`, top: `${(r.height - foot - h) / 2}px` });
  const dpr = devicePixelRatio || 1;
  view.width = Math.round(w * dpr); view.height = Math.round(h * dpr);
  $('boardLabel').textContent = `${W} × ${H} · ${Math.round(scale * 100)}%`;
  draw();
}
function draw() {
  const k = view.width / W;
  vctx.setTransform(k, 0, 0, k, 0, 0);
  Scene.draw(vctx, time, content(src && video.readyState >= 2 ? video : null));
  place();
  $('scrub').value = time / total() * 1000; UI.fill($('scrub'));
  $('time').textContent = `${time.toFixed(1)} / ${total().toFixed(1)} s`;
}

// the video follows the timeline: it waits until its start, plays along, and holds its last frame
function follow() {
  if (!src) return;
  const at = time - T.clip, inside = at >= 0 && at < src.duration - 0.05;
  const target = Math.max(0, Math.min(at, src.duration - 0.05));
  if (playing && inside) {
    if (Math.abs(video.currentTime - target) > 0.2) video.currentTime = target;
    if (video.paused) video.play().catch(() => { video.muted = true; showMute(); video.play().catch(() => {}); });
    // fade the sound with the picture
    video.volume = Math.max(0, Math.min(1, (total() - time) / T.exit));
  } else {
    if (!video.paused) video.pause();
    if (!video.seeking && Math.abs(video.currentTime - target) > 0.02) video.currentTime = target;
  }
}
function setPlaying(on) {
  playing = on && !exporting;
  if (playing) select(null);
  board.classList.toggle('playing', playing);
  $('play').textContent = playing ? '❚❚' : '▶';
  $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  last = performance.now();
  follow();
}
function replay() { time = 0; if (src) video.currentTime = 0; setPlaying(true); }
function togglePlay() { if (playing) setPlaying(false); else { if (time >= total() - 0.05 || time === REST) time = 0; setPlaying(true); } }
const showMute = () => { $('mute').textContent = video.muted ? 'Sound off' : 'Sound on'; $('mute').setAttribute('aria-pressed', String(!video.muted)); };

(function tick(now) {
  if (playing && !exporting) {
    time += Math.min(0.1, Math.max(0, (now - last) / 1000)); last = now;
    if (time >= total()) { time = 0; if (src) video.currentTime = 0; }
    follow(); draw();
  }
  requestAnimationFrame(tick);
})(performance.now());

video.addEventListener('seeked', () => { if (!playing && !exporting) draw(); });
$('play').addEventListener('click', togglePlay);
$('replay').addEventListener('click', replay);
$('mute').addEventListener('click', () => { video.muted = !video.muted; showMute(); });
$('scrub').addEventListener('input', () => { setPlaying(false); time = $('scrub').value / 1000 * total(); follow(); draw(); });
addEventListener('keydown', e => {
  if (e.target.closest('input:not([type=range]):not([type=checkbox]),textarea') || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.code === 'Space' && !e.target.closest('button,input')) { e.preventDefault(); togglePlay(); return; }
  if (e.code === 'KeyG' && !e.repeat) { $('gridOn').checked = !$('gridOn').checked; showGrid(); return; }
  if (e.key === 'Escape') { select(null); return; }
  const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (!d || !selected || exporting || e.target.type === 'range') return;
  e.preventDefault();
  const b = boxes[selected];
  if (!e.shiftKey) shape(selected, b, '', d[0], d[1]);
  else if (selected === 'agent') shape(selected, b, 'se', d[0] || d[1], d[0] || d[1]);
  else shape(selected, b, 'se', d[0], d[1]);
});

/* ---------- the grid and the boxes on it ---------- */
const NS = 'http://www.w3.org/2000/svg';
for (let r = 0; r < G.rows; r++) for (let c = 0; c < G.cols; c++) {
  const cell = document.createElementNS(NS, 'rect'), a = Scene.rect({ c, r, w: 1, h: 1 });
  for (const [k, v] of Object.entries({ x: a.x, y: a.y, width: a.w, height: a.h })) cell.setAttribute(k, v);
  $('grid').append(cell);
}
const showGrid = () => { board.classList.toggle('grid-on', $('gridOn').checked); save(); };
$('gridOn').addEventListener('change', showGrid);

let selected = null;
const boxEls = Object.fromEntries([...board.querySelectorAll('.box')].map(el => [el.dataset.box, el]));
function place() {
  for (const [id, el] of Object.entries(boxEls)) {
    const a = Scene.rect(boxes[id]);
    Object.assign(el.style, { left: `${a.x / W * 100}%`, top: `${a.y / H * 100}%`, width: `${a.w / W * 100}%`, height: `${a.h / H * 100}%` });
  }
}
function select(id) {
  selected = id;
  for (const [key, el] of Object.entries(boxEls)) el.classList.toggle('on', key === id);
}
// moves a box (no handle) or pulls its handle (n, s, e, w or a corner) by whole cells from where it started
function shape(id, from, handle, dc, dr) {
  const clip = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const b = { ...from };
  if (!handle) { b.c = clip(from.c + dc, 0, G.cols - from.w); b.r = clip(from.r + dr, 0, G.rows - from.h); }
  else if (id === 'agent') {   // stays square: the opposite corner holds still
    const east = handle.includes('e'), south = handle.includes('s');
    const gx = east ? dc : -dc, gy = south ? dr : -dr;
    const most = Math.min(east ? G.cols - from.c : from.c + from.w, south ? G.rows - from.r : from.r + from.h);
    const n = clip(from.w + (Math.abs(gx) > Math.abs(gy) ? gx : gy), 2, most);
    b.w = b.h = n;
    if (!east) b.c = from.c + from.w - n;
    if (!south) b.r = from.r + from.h - n;
  } else {
    if (handle.includes('e')) b.w = clip(from.w + dc, 1, G.cols - from.c);
    if (handle.includes('s')) b.h = clip(from.h + dr, 1, G.rows - from.r);
    if (handle.includes('w')) { b.c = clip(from.c + dc, 0, from.c + from.w - 1); b.w = from.c + from.w - b.c; }
    if (handle.includes('n')) { b.r = clip(from.r + dr, 0, from.r + from.h - 1); b.h = from.r + from.h - b.r; }
  }
  const now = boxes[id];
  if (b.c === now.c && b.r === now.r && b.w === now.w && b.h === now.h) return;
  boxes[id] = b;
  edited();
}
// a change to the words or the layout: show the settled frame, and forget the last export
function settle() { setPlaying(false); time = REST; follow(); }
function edited() { save(); result = null; $('again').disabled = true; settle(); refresh(); draw(); }

for (const [id, el] of Object.entries(boxEls)) {
  for (const h of id === 'agent' ? ['nw', 'ne', 'sw', 'se'] : ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
    const handle = document.createElement('i'); handle.className = 'handle'; handle.dataset.h = h; el.append(handle);
  }
  el.addEventListener('focus', () => { if (!exporting) { settle(); select(id); draw(); } });
  el.addEventListener('pointerdown', e => {
    if (exporting || e.button) return;
    e.preventDefault(); el.focus({ preventScroll: true }); settle(); select(id); draw();
    el.setPointerCapture(e.pointerId);
    const from = { ...boxes[id] }, handle = e.target.dataset.h || '', x0 = e.clientX, y0 = e.clientY;
    const cell = G.unit * board.clientWidth / W;   // one grid step, on screen
    board.classList.add('moving');
    const move = ev => shape(id, from, handle, Math.round((ev.clientX - x0) / cell), Math.round((ev.clientY - y0) / cell));
    const up = () => { board.classList.remove('moving'); for (const type of ['pointermove', 'pointerup', 'pointercancel']) el.removeEventListener(type, type === 'pointermove' ? move : up); };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  });
}
// pressing elsewhere on the stage lets go
stage.addEventListener('pointerdown', e => { if (!e.target.closest('.box, .transport')) { select(null); document.activeElement?.blur?.(); } });
$('reset').addEventListener('click', () => { Object.assign(boxes, structuredClone(Scene.DEFAULT_BOXES)); edited(); });

/* ---------- words ---------- */
// Canvas text does not ask for a font by itself, so it is loaded for the characters in use (Latin and Hangul alike)
async function loadFont() {
  try { await document.fonts.load(`400 100px "Favorit Book"`, FIELDS.map(k => $(k).value).join(' ') + 'H한'); } catch (e) {}
  fontsAt++; draw();
}
FIELDS.forEach(k => $(k).addEventListener('input', edited));

/* ---------- the panel ---------- */
function refresh() {
  const missing = [[!src, 'agent video'], [!$('title').value.trim(), 'title'], [!$('line').value.trim(), 'one-liner'], [!$('by').value.trim(), 'maker']].filter(([m]) => m).map(([, n]) => n);
  $('export').disabled = !exporting && missing.length > 0;
  $('missing').hidden = !missing.length;
  $('missing').textContent = `Still needed: ${missing.join(', ')}.`;
  $('output').textContent = `${W} × ${H} · ${FPS} fps · ${total().toFixed(1)} s`;
  const info = $('clipInfo');
  info.classList.remove('warn');
  if (!src) { info.textContent = 'A short square clip of your agent saying hello, about 3–8 seconds. Its sound is kept.'; return; }
  const notes = [`${src.width} × ${src.height} · ${src.duration.toFixed(1)} s · ${src.audio ? 'with sound' : 'no sound'}`];
  if (Math.abs(src.width / src.height - 1) > 0.01) { notes.push('Not square, so the sides are cropped.'); info.classList.add('warn'); }
  if (src.duration > T.max - T.clip - T.tail + 0.05) { notes.push(`Too long: only the first ${(T.max - T.clip - T.exit).toFixed(0)} seconds are used.`); info.classList.add('warn'); }
  info.textContent = notes.join('. ').replaceAll('..', '.');
}

/* ---------- loading ---------- */
async function readAudio(file) {
  try { return await new OfflineAudioContext(2, 1, RATE).decodeAudioData(await file.arrayBuffer()); } catch (e) { return null; }
}
let loading = 0;
async function load(file) {
  if (!file) return;
  if (!file.type.startsWith('video/') && !/\.(mp4|mov|m4v|webm)$/i.test(file.name)) { UI.toast('That is not a video'); return; }
  if (exporting) return;
  const mine = ++loading, url = URL.createObjectURL(file);
  try {
    const probe = document.createElement('video');
    probe.muted = true; probe.preload = 'auto'; probe.src = url;
    await new Promise((res, rej) => { probe.onloadeddata = res; probe.onerror = () => rej(new Error('This browser cannot play that video')); });
    if (!isFinite(probe.duration)) await new Promise(res => { probe.ondurationchange = () => { if (isFinite(probe.duration)) res(); }; probe.currentTime = 1e9; });   // recorded WebM files
    if (!probe.videoWidth) throw new Error('That file has no picture');
    const next = { url, file, name: file.name, duration: probe.duration, width: probe.videoWidth, height: probe.videoHeight };
    probe.removeAttribute('src'); probe.load();
    next.audio = await readAudio(file);
    if (mine !== loading) { URL.revokeObjectURL(url); return; }
    setPlaying(false);
    if (src) URL.revokeObjectURL(src.url);
    src = next; result = null;
    video.src = url; video.muted = false;
    await new Promise(res => video.addEventListener('loadeddata', res, { once: true }));
    $('invite').hidden = true; $('fileName').hidden = false; $('fileName').textContent = file.name; $('fileName').title = file.name;
    $('clear').hidden = false; $('pick').classList.remove('primary'); $('again').disabled = true; $('status').hidden = true;
    showMute(); refresh(); replay();
  } catch (e) {
    URL.revokeObjectURL(url);
    UI.toast(e.message || 'Could not read that video');
  }
}
function clear() {
  if (exporting) return;
  loading++; setPlaying(false);
  video.removeAttribute('src'); video.load();
  if (src) URL.revokeObjectURL(src.url);
  src = null; result = null; time = REST;
  $('invite').hidden = false; $('fileName').hidden = true; $('clear').hidden = true; $('pick').classList.add('primary');
  $('again').disabled = true; $('status').hidden = true;
  refresh(); draw();
}
$('pick').addEventListener('click', () => $('file').click());
$('invite').addEventListener('click', () => { if (!exporting) $('file').click(); });
$('file').addEventListener('change', () => { load($('file').files[0]); $('file').value = ''; });
$('clear').addEventListener('click', clear);
addEventListener('dragover', e => { if (![...e.dataTransfer.types].includes('Files')) return; e.preventDefault(); document.body.classList.add('dragging'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
addEventListener('drop', e => { if (![...e.dataTransfer.types].includes('Files')) return; e.preventDefault(); document.body.classList.remove('dragging'); load(e.dataTransfer.files[0]); });

/* ---------- export ---------- */
const CS = { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false };

async function videoConfig() {
  for (const codec of ['avc1.640028', 'avc1.64002a', 'avc1.4d0028', 'avc1.42002a']) {
    const cfg = { codec, width: W, height: H, bitrate: MBPS * 1e6, framerate: FPS, latencyMode: 'quality', avc: { format: 'avc' } };
    try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) return cfg; } catch (e) {}
  }
  return null;
}
async function audioConfig() {
  if (!('AudioEncoder' in window)) return null;
  const cfg = { codec: 'mp4a.40.2', sampleRate: RATE, numberOfChannels: 2, bitrate: 192000 };
  try { return (await AudioEncoder.isConfigSupported(cfg)).supported ? cfg : null; } catch (e) { return null; }
}

// The whole sound track: the greeting from its start time, faded out with the picture. A clip without sound gives silence,
// so every opening has the same tracks and joins to a video the same way.
async function soundtrack(seconds) {
  const ctx = new OfflineAudioContext(2, Math.round(seconds * RATE), RATE);
  if (src.audio) {
    const node = ctx.createBufferSource(), gain = ctx.createGain();
    node.buffer = src.audio;
    gain.gain.setValueAtTime(1, Math.max(0, seconds - T.exit));
    gain.gain.linearRampToValueAtTime(0, seconds);
    node.connect(gain).connect(ctx.destination);
    node.start(T.clip);
  }
  return ctx.startRendering();
}
async function encodeSound(muxer, cfg, seconds) {
  const buffer = await soundtrack(seconds);
  let err = null;
  const encoder = new AudioEncoder({ output: (chunk, meta) => { if (chunk.timestamp < seconds * 1e6 - 21333) muxer.addAudioChunk(chunk, meta); }, error: e => { err = e; } });
  encoder.configure(cfg);
  const STEP = 4096;
  for (let at = 0; at < buffer.length; at += STEP) {
    const n = Math.min(STEP, buffer.length - at), data = new Float32Array(n * 2);
    for (let ch = 0; ch < 2; ch++) data.set(buffer.getChannelData(ch).subarray(at, at + n), ch * n);
    const piece = new AudioData({ format: 'f32-planar', sampleRate: RATE, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round(at * 1e6 / RATE), data });
    encoder.encode(piece); piece.close();
  }
  await encoder.flush(); encoder.close();
  if (err) throw err;
}

// the agent's frames: the file decoded in order (fast), or else a <video> sought frame by frame (always works)
async function frameSource() {
  const fast = await Mp4Source.open(src.file);
  if (fast) { fast.start(0); return { kind: 'decoder', rotation: fast.rotation, frameAt: fast.frameAt, close: fast.close }; }
  const el = document.createElement('video');
  el.muted = true; el.playsInline = true; el.preload = 'auto'; el.src = src.url;
  await new Promise((res, rej) => { el.onloadeddata = res; el.onerror = () => rej(new Error('Could not read the video.')); });
  let at = null;
  return {
    kind: 'seek', rotation: 0,
    frameAt: t => t === at ? el : new Promise(res => { el.addEventListener('seeked', () => { at = t; res(el); }, { once: true }); el.currentTime = t; }),
    close: () => { el.removeAttribute('src'); el.load(); }
  };
}

const status = text => { $('status').hidden = false; $('status').textContent = text; };
const lock = on => { ['title', 'line', 'by', 'pick', 'clear', 'play', 'replay', 'scrub', 'reset'].forEach(id => { $(id).disabled = on; }); if (on) select(null); board.classList.toggle('locked', on); };

async function exportVideo() {
  if (!src || exporting) return;
  if (!('VideoEncoder' in window)) { status('This browser cannot encode video. Open the page in a recent Chrome.'); return; }
  setPlaying(false);
  exporting = true; cancel = false; result = null; lock(true);
  $('exportText').textContent = 'Cancel'; $('again').disabled = true; $('progress').hidden = false; $('bar').style.width = '0%';
  status('Preparing…');
  const started = performance.now();
  let encoder, err = null, source;
  try {
    await loadFont();
    const seconds = total(), frames = Math.round(seconds * FPS);
    const cfg = await videoConfig();
    if (!cfg) throw new Error('This browser cannot encode 1920 × 1080 H.264.');
    const sound = await audioConfig();
    if (!sound && src.audio && !confirm('This browser cannot save the sound. Export without sound? (A recent Chrome on Mac or Windows keeps it.)')) throw new Error('cancelled');
    source = await frameSource();
    const canvas = new OffscreenCanvas(W, H), ctx = canvas.getContext('2d', { alpha: false, colorSpace: 'srgb' });
    const gpu = (() => { try { return YuvGL.create(W, H); } catch (e) { return null; } })();
    const planes = gpu && new Uint8Array(gpu.bytes);
    exportInfo = { source: source.kind, gpu: !!gpu, audio: !!sound };

    const muxer = new Mp4Muxer.Muxer({
      target: new Mp4Muxer.ArrayBufferTarget(), fastStart: 'in-memory', firstTimestampBehavior: 'offset',
      video: { codec: 'avc', width: W, height: H, frameRate: FPS },
      ...(sound ? { audio: { codec: 'aac', sampleRate: RATE, numberOfChannels: 2 } } : {})
    });
    if (sound) await encodeSound(muxer, sound, seconds);
    encoder = new VideoEncoder({
      output: (chunk, meta) => {
        if (gpu && meta?.decoderConfig) meta = { ...meta, decoderConfig: { ...meta.decoderConfig, colorSpace: CS } };
        muxer.addVideoChunk(chunk, meta);
      },
      error: e => { err = e; }
    });
    encoder.configure(cfg);

    for (let i = 0; i < frames; i++) {
      if (cancel) throw new Error('cancelled');
      if (err) throw err;
      const t = i / FPS;
      const picture = await source.frameAt(Math.max(0, Math.min(t - T.clip + 0.002, src.duration - 0.001)));
      Scene.draw(ctx, t, content(picture, source.rotation));
      const at = { timestamp: Math.round(i * 1e6 / FPS), duration: Math.round(1e6 / FPS) };
      let frame;
      if (gpu) {   // our own BT.709 conversion, as in Frame, so the colours come out as they look here
        gpu.convert(canvas, planes);
        if (gpu.lost()) throw new Error('The graphics context was lost. Try again.');
        frame = new VideoFrame(planes, { format: 'I420', codedWidth: W, codedHeight: H, layout: gpu.layout, colorSpace: CS, ...at });
      } else frame = new VideoFrame(canvas, at);
      encoder.encode(frame, { keyFrame: i % FPS === 0 });
      frame.close();
      while (encoder.encodeQueueSize > 4 && !err) await new Promise(r => setTimeout(r, 4));
      if (i % 5 === 0 || i === frames - 1) {
        $('bar').style.width = `${(i + 1) / frames * 100}%`;
        status(`Frame ${i + 1} of ${frames}`);
        time = t; draw();
        await new Promise(r => setTimeout(r));
      }
    }
    await encoder.flush(); encoder.close();
    if (err) throw err;
    muxer.finalize();
    const who = $('by').value.trim().replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40);
    result = { blob: new Blob([muxer.target.buffer], { type: 'video/mp4' }), name: `opening-${who || 'video'}.mp4` };
    status(`${(result.blob.size / 1e6).toFixed(1)} MB · took ${((performance.now() - started) / 1000).toFixed(1)} s${sound ? '' : ' · no sound'}`);
    $('again').disabled = false;
    download();
    UI.toast('Saved');
  } catch (e) {
    try { if (encoder && encoder.state !== 'closed') encoder.close(); } catch (x) {}
    if (e.message === 'cancelled') { $('status').hidden = true; UI.toast('Cancelled'); }
    else status(`Failed: ${e.message || e}`);
  } finally {
    source?.close();
    exporting = false; lock(false);
    $('progress').hidden = true; $('exportText').textContent = 'Export MP4';
    time = REST; follow(); refresh(); draw();
  }
}
function download() {
  if (!result) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(result.blob); a.download = result.name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
$('export').addEventListener('click', () => { if (exporting) cancel = true; else exportVideo(); });
$('again').addEventListener('click', download);

// for automated checks
window.__openingTool = { load, exportVideo, seek: t => { setPlaying(false); time = t; follow(); draw(); }, get result() { return result?.blob; }, get exporting() { return exporting; }, get info() { return exportInfo; }, boxes };

/* ---------- start ---------- */
new ResizeObserver(layout).observe(stage);
showGrid(); refresh(); layout(); loadFont();
document.fonts?.addEventListener?.('loadingdone', () => { fontsAt++; draw(); });
FIELDS.forEach(k => $(k).addEventListener('change', loadFont));
})();
