// AVIF converter. Everything happens in the browser: images are decoded on the page, encoded in a worker, and never sent anywhere.
(() => {
  UI.topBar('avif');
  const $ = s => document.querySelector(s);

  // ---------------- settings: one object, mirrored by the panel
  const DEFAULTS = { lossless: false, quality: 60, alphaSame: true, alpha: 60,   // defaults sit in the recommended ranges shown in the panel
    target: false, targetKB: 200,
    space: 'srgb', resize: 'none', sizes: { long: 2048, width: 1600, height: 1600, percent: 50 },
    effort: 4, tileRows: 0, tileCols: 0, subsample: 1, sharpYUV: false, chromaDeltaQ: false, bitDepth: 8,
    sharpness: 0, denoise: 0, auto: true };
  let S = structuredClone(DEFAULTS);

  const isLossless = s => s.lossless && !s.target;   // a size target needs a quality to move, so it wins over lossless
  // every field the encoder takes. tune stays automatic: in this build Auto, PSNR and SSIM give byte-identical files
  function options(s, quality) {
    const lossless = isLossless(s), subsample = lossless ? 3 : s.subsample;
    return { quality: lossless ? 100 : quality, qualityAlpha: lossless || s.alphaSame ? -1 : s.alpha, speed: 10 - s.effort,
      subsample, enableSharpYUV: subsample === 1 && s.sharpYUV, chromaDeltaQ: s.chromaDeltaQ, sharpness: s.sharpness,
      denoiseLevel: s.denoise, tune: 0, tileRowsLog2: s.tileRows, tileColsLog2: s.tileCols, bitDepth: s.bitDepth };
  }
  // what a result was made with: it is out of date once this differs
  const keyOf = s => JSON.stringify([options(s, s.target ? 0 : s.quality), s.space, s.target && s.targetKB, s.resize !== 'none' && [s.resize, s.sizes[s.resize]]]);

  function outputSize(w, h, s = S) {
    const v = s.sizes[s.resize];
    let k = s.resize === 'long' ? v / Math.max(w, h) : s.resize === 'width' ? v / w : s.resize === 'height' ? v / h : s.resize === 'percent' ? v / 100 : 1;
    if (!(k > 0) || k > 1) k = 1;
    return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
  }

  // ---------------- pixels: the picture at its output size (the last one is kept, so the preview and the encoder share it)
  const decode = file => createImageBitmap(file, { imageOrientation: 'from-image' });
  // every canvas a picture passes through has to be in the output's colour space, or colours beyond sRGB are lost on the way
  const CAN_P3 = (() => { try { return document.createElement('canvas').getContext('2d', { colorSpace: 'display-p3' }).getContextAttributes().colorSpace === 'display-p3'; } catch (e) { return false; } })();
  const colorSpace = s => s.space === 'p3' ? 'display-p3' : 'srgb';
  function canvasOf(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
  // how much of a picture lies outside sRGB (looked at small): that is what choosing Display P3 would keep
  function beyondSrgb(bitmap) {
    if (!CAN_P3) return 0;
    const k = Math.min(1, 256 / Math.max(bitmap.width, bitmap.height)), c = canvasOf(Math.max(1, Math.round(bitmap.width * k)), Math.max(1, Math.round(bitmap.height * k)));
    const g = c.getContext('2d', { colorSpace: 'display-p3', willReadFrequently: true }); g.drawImage(bitmap, 0, 0, c.width, c.height);
    const d = g.getImageData(0, 0, c.width, c.height).data, lin = v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
    let out = 0, seen = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 8) continue;
      seen++;
      const r = lin(d[i]), gr = lin(d[i + 1]), b = lin(d[i + 2]);
      const rgb = [1.2249 * r - .2247 * gr, -.0420 * r + 1.0419 * gr, -.0197 * r - .0786 * gr + 1.0979 * b];   // linear P3 → linear sRGB
      if (rgb.some(v => v < -.004 || v > 1.004)) out++;
    }
    return seen ? out / seen : 0;
  }
  let kept = null;
  function pixels(item, s = S) {
    const [w, h] = outputSize(item.width, item.height, s), space = colorSpace(s), key = `${item.id}:${w}x${h}:${space}`;
    if (kept?.key === key) return kept.data;
    const data = (async () => {
      const bitmap = await decode(item.file);
      let source = bitmap, sw = bitmap.width, sh = bitmap.height;
      while (sw > w * 2 && sh > h * 2) {   // large reductions go in halves, which keeps fine detail from shimmering
        sw = Math.ceil(sw / 2); sh = Math.ceil(sh / 2);
        const step = canvasOf(sw, sh), g = step.getContext('2d', { colorSpace: space }); g.imageSmoothingQuality = 'high'; g.drawImage(source, 0, 0, sw, sh); source = step;
      }
      const out = canvasOf(w, h), g = out.getContext('2d', { colorSpace: space, willReadFrequently: true });
      if (!g) throw new Error('This image is too large for the browser.');
      g.imageSmoothingQuality = 'high'; g.drawImage(source, 0, 0, w, h); bitmap.close();
      return g.getImageData(0, 0, w, h);
    })();
    kept = { key, data };
    data.catch(() => { if (kept?.key === key) kept = null; });
    return data;
  }

  // ---------------- the encoder, in a worker. Encoding cannot be interrupted, so cancelling ends the worker and starts another
  class Cancelled extends Error {}
  let worker = null, waiting = null, sent = 0;
  function spawn() {
    worker = new Worker('/tools/avif/worker.js', { type: 'module' });
    worker.onmessage = ({ data }) => {
      if (data.type === 'ready') $('#threads').textContent = data.threads > 1 ? `Using ${data.threads} threads.` : 'Using one thread: this browser or server doesn’t allow more.';
      else if (data.type === 'failed') { $('#threads').textContent = 'The encoder could not start in this browser.'; fail(new Error(`The encoder could not start: ${data.error}`)); }
      else if (waiting && data.id === waiting.id) { if (data.type === 'done') { const w = waiting; waiting = null; w.resolve(data); } else fail(new Error(data.error)); }
    };
    worker.onerror = e => { e.preventDefault(); fail(new Error(e.message || 'The encoder stopped.')); };
  }
  const kill = () => { worker?.terminate(); worker = null; };
  function fail(error) { const w = waiting; waiting = null; kill(); w?.reject(error); }   // an encoder that failed once is not reused
  function encode(image, opts, p3) {
    if (!worker) spawn();
    return new Promise((resolve, reject) => {
      const id = ++sent, buffer = image.data.slice().buffer;
      waiting = { id, resolve, reject };
      worker.postMessage({ id, pixels: buffer, width: image.width, height: image.height, options: opts, p3 }, [buffer]);
    });
  }

  // ---------------- files and the queue
  let items = [], selected = null, queue = [], job = null, ids = 0;

  async function convert(item, work) {
    const s = work.settings, image = await pixels(item, s);
    const attempt = async quality => {
      if (work.cancelled) throw new Cancelled();
      return { quality, ...await encode(image, options(s, quality), s.space === 'p3') };
    };
    let best, total = 0, fit = true;
    if (!s.target) { best = await attempt(s.quality); total = best.ms; }
    else {   // the highest quality whose file is no larger than the target
      const limit = s.targetKB * 1000; let lo = 0, hi = 100, smallest = null; best = null;
      while (lo <= hi) {
        const q = (lo + hi) >> 1; work.label = `Searching quality ${q}`;
        const r = await attempt(q); total += r.ms;
        if (!smallest || r.data.byteLength < smallest.data.byteLength) smallest = r;
        if (r.data.byteLength <= limit) { best = r; lo = q + 1; } else hi = q - 1;
      }
      if (!best) { best = smallest; fit = false; }
    }
    if (work.cancelled) throw new Cancelled();
    const blob = new Blob([best.data], { type: 'image/avif' });
    return { key: work.key, blob, url: URL.createObjectURL(blob), bytes: blob.size, ms: total, width: image.width, height: image.height,
      quality: isLossless(s) ? null : best.quality, fit, targetKB: s.target ? s.targetKB : null };
  }

  const fresh = (item, key = keyOf(S)) => item.result?.key === key;
  function enqueue(item, { front = false, batch = false } = {}) {
    if (batch) item.batch = true;
    queue = queue.filter(id => id !== item.id);
    front ? queue.unshift(item.id) : queue.push(item.id);
    pump();
  }
  async function pump() {
    if (job || !queue.length) return render();
    const next = queue.shift(), item = items.find(i => i.id === next), key = keyOf(S);
    if (!item || fresh(item, key)) { if (item) item.batch = false; return pump(); }
    const work = job = { item, key, settings: structuredClone(S), label: 'Encoding', since: performance.now(), cancelled: false };
    item.failed = null; render();
    try {
      const result = await convert(item, work);
      if (items.includes(item)) { if (item.result) URL.revokeObjectURL(item.result.url); item.result = result; item.batch = false; }
      else URL.revokeObjectURL(result.url);
    } catch (e) {
      if (!(e instanceof Cancelled)) { console.warn(e); item.failed = { key, message: e.message || 'Could not encode this image.' }; item.batch = false; UI.toast(item.failed.message, 4000); }
    } finally {
      job = null;
      if (item === selected) showPreview();
      pump();
    }
  }
  function cancelJob() {
    if (!job) return;
    job.cancelled = true;
    if (waiting) fail(new Cancelled());
  }
  function stopAll() { queue = []; items.forEach(i => i.batch = false); cancelJob(); render(); }

  // settings or selection moved: drop work that no longer matters, and convert the picture on show
  function apply() {
    if (S.auto) {
      const key = keyOf(S);
      if (job && (job.key !== key || (!job.item.batch && job.item !== selected))) {
        const item = job.item; cancelJob();
        if (item.batch) queue.unshift(item.id);
      }
      if (selected && !fresh(selected, key) && selected.failed?.key !== key && !(job && job.item === selected && job.key === key && !job.cancelled)) enqueue(selected, { front: true });
    }
    render();
  }

  async function add(files) {
    const added = [];
    for (const file of files) {
      const heic = /\.(heic|heif)$/i.test(file.name) || /hei[cf]/.test(file.type);
      if (!heic && file.type && !file.type.startsWith('image/')) { UI.toast(`${file.name} isn’t an image`); continue; }
      try {
        const bitmap = await decode(file);
        added.push({ id: ++ids, file, name: file.name || `pasted-${ids}.png`, width: bitmap.width, height: bitmap.height, wide: beyondSrgb(bitmap), thumb: URL.createObjectURL(file), result: null, failed: null, batch: false });
        bitmap.close();
      } catch (e) {
        UI.toast(heic ? 'HEIC isn’t supported in this browser. Export it as JPG or PNG first.' : `Couldn’t read ${file.name}`, 4000);
      }
    }
    if (!added.length) return;
    items.push(...added);
    select(selected && items.includes(selected) ? selected : added[0]);
  }
  function select(item) { selected = item; showPreview(); apply(); }
  function release(item) { URL.revokeObjectURL(item.thumb); if (item.result) URL.revokeObjectURL(item.result.url); item.el?.remove(); }
  function remove(item) {
    const at = items.indexOf(item);
    items.splice(at, 1); queue = queue.filter(id => id !== item.id);
    if (job?.item === item) cancelJob();
    if (kept?.key.startsWith(`${item.id}:`)) kept = null;
    release(item);
    if (selected === item) select(items[Math.min(at, items.length - 1)] || null); else render();
  }
  function clear() { stopAll(); items.forEach(release); items = []; selected = null; kept = null; showPreview(); render(); }

  // ---------------- downloads
  function save(blob, name) { const url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1500); }
  function outName(item) {   // photo.jpg → photo.avif; a repeated name gets a number
    const base = n => n.replace(/\.[^.]+$/, '') || 'image', mine = base(item.name);
    const before = items.slice(0, items.indexOf(item)).filter(i => base(i.name) === mine).length;
    return `${mine}${before ? `-${before + 1}` : ''}.avif`;
  }
  const CRC = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
  const crc32 = bytes => { let c = 0xffffffff; for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  // a .zip that only stores: AVIF is already compressed
  async function zipOf(files) {
    const parts = [], index = []; let offset = 0;
    const record = (size, fields) => { const v = new DataView(new ArrayBuffer(size)); let at = 0; for (const [bytes, value] of fields) { bytes === 2 ? v.setUint16(at, value, true) : v.setUint32(at, value, true); at += bytes; } return v.buffer; };
    for (const { name, blob } of files) {
      const data = new Uint8Array(await blob.arrayBuffer()), label = new TextEncoder().encode(name), crc = crc32(data);
      const shared = [[2, 20], [2, 0x0800], [2, 0], [2, 0], [2, 0x21], [4, crc], [4, data.length], [4, data.length], [2, label.length], [2, 0]];
      parts.push(record(30, [[4, 0x04034b50], ...shared]), label, data);
      index.push(record(46, [[4, 0x02014b50], [2, 20], ...shared, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]), label);
      offset += 30 + label.length + data.length;
    }
    const size = index.reduce((t, p) => t + p.byteLength, 0);
    return new Blob([...parts, ...index, record(22, [[4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, size], [4, offset], [2, 0]])], { type: 'application/zip' });
  }

  // ---------------- what is on screen
  const bytes = n => n < 1000 ? `${n} B` : n < 1e6 ? `${(n / 1e3).toFixed(n < 1e5 ? 1 : 0)} KB` : `${(n / 1e6).toFixed(2)} MB`;
  const saving = (out, input) => { const p = Math.round(100 * (out / input - 1)); return p > 0 ? `+${p}%` : `−${-p}%`; };
  const seconds = ms => ms < 950 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;

  let zoom = 'fit', at = 50, previewSeq = 0, frameSize = [1, 1];
  async function showPreview() {
    const item = selected, seq = ++previewSeq;
    $('#drop').hidden = !!item; $('#viewer').hidden = !item;
    if (!item) return render();
    render();
    let image;
    try { image = await pixels(item); } catch (e) { if (seq === previewSeq) UI.toast(e.message || 'Couldn’t show this image', 4000); return; }
    if (seq !== previewSeq) return;
    let before = $('#before');
    if (before.dataset.space && before.dataset.space !== image.colorSpace) { const fresh = before.cloneNode(); before.replaceWith(fresh); before = fresh; }   // a canvas keeps its colour space for life
    before.dataset.space = image.colorSpace || 'srgb';
    before.width = image.width; before.height = image.height; before.getContext('2d', { colorSpace: before.dataset.space }).putImageData(image, 0, 0);
    frameSize = [image.width, image.height]; fit(); render();
  }
  function fit() {
    const view = $('#view'), [w, h] = frameSize, k = zoom === 'full' ? 1 : Math.min(1, view.clientWidth / w, view.clientHeight / h);
    $('#frame').style.width = `${Math.max(1, Math.floor(w * k))}px`; $('#frame').style.height = `${Math.max(1, Math.floor(h * k))}px`;
    divide(at);
  }
  // left of the divider is the original, right of it the AVIF
  function divide(percent) {
    at = Math.max(0, Math.min(100, percent));
    const shown = !$('#after').hidden;
    $('#divider').style.setProperty('--at', `${at}%`);
    $('#after').style.clipPath = `inset(0 0 0 ${at}%)`;
    $('#before').style.clipPath = shown ? `inset(0 ${100 - at}% 0 0)` : 'none';
    $('#handle').setAttribute('aria-valuenow', Math.round(at));
  }

  function renderStrip(key) {
    const strip = $('#strip'); strip.hidden = !items.length;
    for (const item of items) {
      if (!item.el) {
        item.el = document.createElement('div'); item.el.className = 'file';
        item.el.innerHTML = '<button type="button" class="pick"><img alt=""><span><b></b><small></small></span></button><button type="button" class="remove" aria-label="Remove">×</button>';
        item.el.querySelector('img').src = item.thumb; item.el.querySelector('b').textContent = item.name;
        item.el.querySelector('.pick').onclick = () => select(item); item.el.querySelector('.remove').onclick = () => remove(item);
        strip.append(item.el);
      }
      const r = item.result, line = item.el.querySelector('small');
      const state = job?.item === item ? 'encoding…' : queue.includes(item.id) ? 'waiting' : item.failed?.key === key ? 'failed' : r && r.key !== key ? 'out of date' : '';
      line.textContent = r && !state ? `${bytes(item.file.size)} → ${bytes(r.bytes)} ${saving(r.bytes, item.file.size)}` : `${bytes(item.file.size)}${state ? ` · ${state}` : ''}`;
      line.classList.toggle('bad', state === 'failed' || (!state && !!r && !r.fit));
      item.el.classList.toggle('on', item === selected); item.el.querySelector('.pick').setAttribute('aria-pressed', item === selected);
    }
  }
  function render() {
    const key = keyOf(S), item = selected, r = item?.result, current = !!item && fresh(item, key), working = !!item && job?.item === item && !job.cancelled;
    renderStrip(key);
    // the compared picture: the latest result, even while a newer one is being made
    const after = $('#after'), show = !!r;
    if (show && after.getAttribute('src') !== r.url) after.src = r.url;
    after.hidden = !show; $('#divider').hidden = !show; $('#tagAfter').hidden = !show;
    if (show) $('#tagAfter').textContent = `AVIF · ${bytes(r.bytes)}${current ? '' : ' · out of date'}`;
    if (item) $('#tagBefore').textContent = `Original · ${bytes(item.file.size)}`;
    divide(at);

    $('#statIn').textContent = item ? `${bytes(item.file.size)} · ${item.width} × ${item.height}` : '—';
    $('#statOut').textContent = current ? `${bytes(r.bytes)} · ${saving(r.bytes, item.file.size)}${r.width !== item.width ? ` · ${r.width} × ${r.height}` : ''}` : r ? 'Out of date' : '—';
    $('#statTime').textContent = current ? `${seconds(r.ms)}${r.targetKB ? ` · quality ${r.quality}` : ''}` : '—';

    const main = $('#main'); main.disabled = !item;
    $('#mainText').textContent = working ? 'Cancel' : current ? 'Download' : 'Convert';
    $('#mainNote').textContent = working ? seconds(performance.now() - job.since) : current ? bytes(r.bytes) : '';

    const batch = items.filter(i => i.batch).length, stale = items.filter(i => !fresh(i, key)).length, done = items.length - stale;
    $('#all').disabled = !batch && !stale; $('#all').textContent = batch ? `Stop · ${batch} left` : 'Convert all';
    $('#zip').disabled = !done; $('#zip').textContent = done ? `Download .zip (${done})` : 'Download .zip';
    $('#clear').hidden = !items.length;
    $('#pick').classList.toggle('primary', !items.length);   // the main thing to do until there are pictures
    describeSpace();

    const busy = $('#busy'), failed = item?.failed?.key === key, missed = current && !r.fit;
    busy.hidden = !(working || failed || missed); busy.classList.toggle('warn', !working && (failed || missed));
    busy.textContent = working ? `${job.label}… ${seconds(performance.now() - job.since)}` : failed ? item.failed.message : missed ? `Can’t reach ${r.targetKB} KB. This is the smallest.` : '';
  }
  setInterval(() => { if (job) { const t = seconds(performance.now() - job.since); if (job.item === selected && !job.cancelled) { $('#busy').textContent = `${job.label}… ${t}`; $('#mainNote').textContent = t; } } }, 200);

  // ---------------- the panel
  function describeSpace() {
    const wide = selected?.wide || 0, share = wide >= .01 ? `${Math.round(wide * 100)}%` : 'a little';
    $('#spaceNote').textContent = !CAN_P3 ? 'Display P3 isn’t available in this browser.'
      : wide > .001 ? (S.space === 'p3' ? `Keeps the colours beyond sRGB (${share} of this picture). They show on P3 screens.` : `${share} of this picture is beyond sRGB and will be dulled. Display P3 keeps it.`)
      : selected ? 'This picture stays within sRGB, so Display P3 would add nothing.'
      : 'sRGB is safest for the web. Display P3 keeps the richer colours of P3 originals.';
  }
  const SEGMENTS = { resize: 'resize', subsample: 'subsample', depth: 'bitDepth', space: 'space' };
  const SUBSAMPLING = ['Greyscale: all colour is dropped.',
    'Recommended. Brightness stays sharp and colour is kept at a quarter of the resolution, which the eye hardly notices.',
    'Colour at half the resolution. Files about 10% larger than 4:2:0.',
    'Full colour, about 25% larger than 4:2:0. For small coloured text, screenshots and line art.'];
  function sync() {
    const lossless = isLossless(S);
    document.querySelectorAll('[data-set]').forEach(el => {
      const k = el.dataset.set;
      if (el.type === 'checkbox') el.checked = k === 'lossless' ? lossless : S[k];
      else if (document.activeElement !== el || el.type === 'range') el.value = k === 'quality' && lossless ? 100 : S[k];
    });
    const out = { quality: lossless ? 100 : S.target ? 'automatic' : S.quality, alpha: lossless ? 100 : S.alphaSame ? 'same' : S.alpha, effort: S.effort,
      tileRows: 1 << S.tileRows, tileCols: 1 << S.tileCols, sharpness: S.sharpness, denoise: S.denoise };
    document.querySelectorAll('[data-out]').forEach(el => el.textContent = out[el.dataset.out]);
    for (const [id, k] of Object.entries(SEGMENTS)) UI.choose($(`#${id}`), k === 'subsample' && lossless ? 3 : S[k]);
    const off = (selector, state) => document.querySelectorAll(selector).forEach(el => el.disabled = state);
    off('[data-set=lossless]', S.target);
    off('[data-set=quality]', lossless || S.target);
    off('[data-set=alphaSame]', lossless);
    off('[data-set=alpha]', lossless || S.alphaSame);
    $('[data-set=alpha]').closest('.field').hidden = lossless || S.alphaSame;   // nothing to set while it follows
    $('#subsampleNote').textContent = lossless ? 'Lossless always keeps full colour.' : SUBSAMPLING[S.subsample];
    off('[data-set=targetKB]', !S.target);
    off('#subsample button', lossless);
    off('[data-set=sharpYUV]', lossless || S.subsample !== 1);
    const size = $('#resizeValue'); size.disabled = S.resize === 'none';
    if (document.activeElement !== size) size.value = S.resize === 'none' ? '' : S.sizes[S.resize];
    $('#resizeUnit').textContent = S.resize === 'percent' ? '%' : 'px';
    UI.fillAll();
  }
  let settle = 0;
  function changed({ resized = false } = {}) {
    sync(); render();
    clearTimeout(settle); settle = setTimeout(() => { if (resized) showPreview(); apply(); }, 450);   // wait for a slider to come to rest
  }
  document.querySelectorAll('[data-set]').forEach(el => el.addEventListener('input', () => {
    const k = el.dataset.set;
    if (el.type === 'checkbox') S[k] = el.checked;
    else { const n = Number(el.value); if (el.value === '' || !Number.isFinite(n) || (el.type === 'number' && n <= 0)) return; S[k] = n; }
    changed();
  }));
  $('#resizeValue').addEventListener('input', e => { const n = Number(e.target.value); if (S.resize !== 'none' && n > 0) { S.sizes[S.resize] = Math.round(n); changed({ resized: true }); } });
  document.querySelectorAll('.text').forEach(el => el.addEventListener('blur', sync));
  UI.segment($('#resize'), v => { S.resize = v; changed({ resized: true }); });
  UI.segment($('#space'), v => { S.space = v; changed({ resized: true }); });
  if (!CAN_P3) $('#space button[data-value=p3]').disabled = true;
  UI.segment($('#subsample'), v => { S.subsample = Number(v); changed(); });
  UI.segment($('#depth'), v => { S.bitDepth = Number(v); changed(); });
  $('#reset').onclick = () => { S = structuredClone(DEFAULTS); changed({ resized: true }); UI.toast('Settings reset'); };

  // ---------------- buttons, files, comparison
  $('#pick').onclick = $('#pickBig').onclick = () => $('#file').click();
  $('#file').onchange = e => { const files = [...e.target.files]; e.target.value = ''; add(files); };
  $('#clear').onclick = clear;
  $('#main').onclick = () => {
    const item = selected; if (!item) return;
    if (job?.item === item && !job.cancelled) { item.batch = false; queue = queue.filter(id => id !== item.id); cancelJob(); render(); }
    else if (fresh(item)) save(item.result.blob, outName(item));
    else { if (job && !job.item.batch) cancelJob(); enqueue(item, { front: true }); }
  };
  $('#all').onclick = () => {
    if (items.some(i => i.batch)) return stopAll();
    const key = keyOf(S);
    items.filter(i => !fresh(i, key)).forEach(i => { i.failed = null; enqueue(i, { batch: true }); });
  };
  $('#zip').onclick = async () => {
    const ready = items.filter(i => fresh(i));
    if (ready.length < items.length) UI.toast(`${ready.length} of ${items.length} converted: only those are included`, 3000);
    save(await zipOf(ready.map(i => ({ name: outName(i), blob: i.result.blob }))), 'avif.zip');
  };

  addEventListener('dragover', e => { if (![...e.dataTransfer.types].includes('Files')) return; e.preventDefault(); document.body.classList.add('dragging'); });
  addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
  addEventListener('drop', e => { e.preventDefault(); document.body.classList.remove('dragging'); add([...e.dataTransfer.files]); });
  addEventListener('paste', e => { const files = [...e.clipboardData.files]; if (files.length) { e.preventDefault(); add(files); } });

  UI.segment($('#zoom'), v => {
    zoom = v; $('#viewer').classList.toggle('zoomed', v === 'full'); fit();
    const view = $('#view'); view.scrollLeft = (view.scrollWidth - view.clientWidth) / 2; view.scrollTop = (view.scrollHeight - view.clientHeight) / 2;
    if (v === 'full') { const f = $('#frame').getBoundingClientRect(), b = view.getBoundingClientRect(); divide(100 * (b.left + b.width / 2 - f.left) / f.width); }
    else divide(50);
  });
  // fitted: press or drag anywhere to move the divider. At 100%: drag the handle for the divider, anywhere else to look around
  $('#frame').addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    const frame = $('#frame'), view = $('#view'), pan = zoom === 'full' && !e.target.closest('#handle');
    const start = { x: e.clientX, y: e.clientY, left: view.scrollLeft, top: view.scrollTop };
    const move = ev => {
      if (pan) { view.scrollLeft = start.left - (ev.clientX - start.x); view.scrollTop = start.top - (ev.clientY - start.y); }
      else if (!$('#divider').hidden) { const f = frame.getBoundingClientRect(); divide(100 * (ev.clientX - f.left) / f.width); }
    };
    const end = () => { frame.classList.remove('panning'); frame.removeEventListener('pointermove', move); frame.removeEventListener('pointerup', end); frame.removeEventListener('pointercancel', end); };
    e.preventDefault(); frame.setPointerCapture(e.pointerId); frame.classList.toggle('panning', pan);
    frame.addEventListener('pointermove', move); frame.addEventListener('pointerup', end); frame.addEventListener('pointercancel', end);
    if (!pan) move(e);
  });
  $('#handle').addEventListener('keydown', e => {
    const to = { ArrowLeft: at - 2, ArrowRight: at + 2, Home: 0, End: 100 }[e.key];
    if (to !== undefined) { e.preventDefault(); divide(to); }
  });
  new ResizeObserver(() => { if (selected) fit(); }).observe($('#view'));

  sync(); render(); spawn();
})();
