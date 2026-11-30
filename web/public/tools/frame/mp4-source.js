// Reads the video track of an MP4 or MOV and decodes it in order with WebCodecs, so an export reads each frame once
// instead of seeking for every one (a seek decodes again from the last key frame). Only for files it fully understands:
// anything unusual returns null and the export falls back to seeking a <video>, which is slower but always right.
(() => {
'use strict';

const text = (v, o) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
const u64 = (v, o) => v.getUint32(o) * 2 ** 32 + v.getUint32(o + 4);

// the boxes directly inside [start, end) of a DataView
function boxes(v, start, end) {
  const out = [];
  for (let o = start; o + 8 <= end;) {
    let size = v.getUint32(o), head = 8;
    const type = text(v, o + 4);
    if (size === 1) { size = u64(v, o + 8); head = 16; } else if (size === 0) size = end - o;
    if (size < head || o + size > end) break;
    out.push({ type, start: o + head, end: o + size });
    o += size;
  }
  return out;
}
const child = (v, box, type, skip = 0) => boxes(v, box.start + skip, box.end).find(b => b.type === type);
const path = (v, box, ...types) => types.reduce((b, t) => b && child(v, b, t), box);

// find moov among the top-level boxes without reading the whole file (it may sit at the start or at the end)
async function readMoov(file) {
  for (let o = 0; o + 8 <= file.size;) {
    const h = new DataView(await file.slice(o, o + 16).arrayBuffer());
    let size = h.getUint32(0), head = 8;
    if (size === 1) { size = u64(h, 8); head = 16; } else if (size === 0) size = file.size - o;
    if (size < head) return null;
    if (text(h, 4) === 'moov') {
      if (size > 256e6) return null;
      return new DataView(await file.slice(o, o + size).arrayBuffer());
    }
    o += size;
  }
  return null;
}

const hex = n => n.toString(16).toUpperCase().padStart(2, '0');
function hevcCodec(type, c) {   // ISO 14496-15 annex E, from the hvcC record
  const b = c.getUint8(1), space = b >> 6, tier = (b >> 5) & 1, profile = b & 31;
  let compat = c.getUint32(2), rev = 0;
  for (let i = 0; i < 32; i++) { rev = (rev << 1) | (compat & 1); compat >>>= 1; }
  const cons = []; for (let i = 0; i < 6; i++) cons.push(c.getUint8(6 + i));
  while (cons.length && cons[cons.length - 1] === 0) cons.pop();
  return [`${type}`, `${['', 'A', 'B', 'C'][space]}${profile}`, (rev >>> 0).toString(16).toUpperCase(), `${tier ? 'H' : 'L'}${c.getUint8(12)}`, ...cons.map(hex)].join('.');
}

const PRIMARIES = { 1: 'bt709', 5: 'bt470bg', 6: 'smpte170m', 9: 'bt2020', 12: 'smpte432' };
const TRANSFER = { 1: 'bt709', 6: 'smpte170m', 8: 'linear', 13: 'iec61966-2-1', 16: 'pq', 18: 'hlg' };
const MATRIX = { 0: 'rgb', 1: 'bt709', 5: 'bt470bg', 6: 'smpte170m', 9: 'bt2020-ncl' };

async function parse(file) {
  const v = await readMoov(file);
  if (!v) return null;
  const moov = { start: 8, end: v.byteLength };
  for (const trak of boxes(v, moov.start, moov.end).filter(b => b.type === 'trak')) {
    const mdia = child(v, trak, 'mdia'), hdlr = mdia && child(v, mdia, 'hdlr');
    if (!hdlr || text(v, hdlr.start + 8) !== 'vide') continue;
    const mdhd = child(v, mdia, 'mdhd'), stbl = path(v, mdia, 'minf', 'stbl'), tkhd = child(v, trak, 'tkhd');
    if (!mdhd || !stbl || !tkhd) return null;
    const timescale = v.getUint32(mdhd.start + (v.getUint8(mdhd.start) === 1 ? 20 : 12));

    // orientation: a quarter turn is fine (drawn turned), a mirror is not
    const m = tkhd.start + (v.getUint8(tkhd.start) === 1 ? 52 : 40);
    const a = v.getInt32(m) / 65536, b = v.getInt32(m + 4) / 65536, c = v.getInt32(m + 12) / 65536, d = v.getInt32(m + 16) / 65536;
    if (a * d - b * c < 0) return null;
    const rotation = (Math.round(Math.atan2(b, a) * 180 / Math.PI / 90) * 90 + 360) % 360;

    // one plain edit at most: where the media starts
    let offset = 0;
    const elst = path(v, trak, 'edts', 'elst');
    if (elst) {
      const ver = v.getUint8(elst.start), n = v.getUint32(elst.start + 4), size = ver === 1 ? 20 : 12;
      const edits = [];
      for (let i = 0; i < n; i++) {
        const o = elst.start + 8 + i * size;
        edits.push({ time: ver === 1 ? Number(v.getBigInt64(o + 8)) : v.getInt32(o + 4), rate: v.getInt16(o + (ver === 1 ? 16 : 8)) });
      }
      if (edits.length > 1 || edits.some(e => e.time < 0 || e.rate !== 1)) return null;
      if (edits.length) offset = edits[0].time;
    }

    // the sample description: codec, its configuration, colour and pixel shape
    const stsd = child(v, stbl, 'stsd');
    const entry = stsd && boxes(v, stsd.start + 8, stsd.end)[0];
    if (!entry || !/^(avc1|avc3|hvc1|hev1)$/.test(entry.type)) return null;
    const inner = boxes(v, entry.start + 78, entry.end), find = t => inner.find(x => x.type === t);
    const width = v.getUint16(entry.start + 24), height = v.getUint16(entry.start + 26);
    const cfgBox = find(entry.type.startsWith('avc') ? 'avcC' : 'hvcC');
    if (!cfgBox) return null;
    const description = new Uint8Array(v.buffer, v.byteOffset + cfgBox.start, cfgBox.end - cfgBox.start).slice();
    const cv = new DataView(description.buffer);
    const codec = entry.type.startsWith('avc') ? `${entry.type}.${hex(cv.getUint8(1))}${hex(cv.getUint8(2))}${hex(cv.getUint8(3))}` : hevcCodec(entry.type, cv);
    const pasp = find('pasp');
    if (pasp && v.getUint32(pasp.start) !== v.getUint32(pasp.start + 4)) return null;
    let colorSpace;
    const colr = find('colr');
    if (colr && text(v, colr.start) === 'nclx') {
      colorSpace = { primaries: PRIMARIES[v.getUint16(colr.start + 4)], transfer: TRANSFER[v.getUint16(colr.start + 6)], matrix: MATRIX[v.getUint16(colr.start + 8)], fullRange: !!(v.getUint8(colr.start + 10) >> 7) };
      for (const k of Object.keys(colorSpace)) if (colorSpace[k] === undefined) delete colorSpace[k];
    }

    // the tables: when each sample is decoded and shown, where it is, how big, which are key frames
    const table = (type, cb) => { const bx = child(v, stbl, type); if (bx) cb(bx.start, v.getUint8(bx.start)); return !!bx; };
    const sizes = [];
    if (!table('stsz', s => { const fixed = v.getUint32(s + 4), n = v.getUint32(s + 8); for (let i = 0; i < n; i++) sizes.push(fixed || v.getUint32(s + 12 + i * 4)); })) return null;
    const count = sizes.length;
    if (!count) return null;
    const dts = new Float64Array(count), cts = new Float64Array(count);
    table('stts', s => { const n = v.getUint32(s + 4); let k = 0, t = 0; for (let i = 0; i < n; i++) { const c = v.getUint32(s + 8 + i * 8), dl = v.getUint32(s + 12 + i * 8); for (let j = 0; j < c && k < count; j++) { dts[k++] = t; t += dl; } } });
    table('ctts', s => { const n = v.getUint32(s + 4); let k = 0; for (let i = 0; i < n; i++) { const c = v.getUint32(s + 8 + i * 8), o = v.getInt32(s + 12 + i * 8); for (let j = 0; j < c && k < count; j++) cts[k++] = o; } });
    const chunkOffsets = [];
    if (!table('stco', s => { const n = v.getUint32(s + 4); for (let i = 0; i < n; i++) chunkOffsets.push(v.getUint32(s + 8 + i * 4)); })
      && !table('co64', s => { const n = v.getUint32(s + 4); for (let i = 0; i < n; i++) chunkOffsets.push(u64(v, s + 8 + i * 8)); })) return null;
    const offsets = new Float64Array(count);
    table('stsc', s => {
      const n = v.getUint32(s + 4), runs = [];
      for (let i = 0; i < n; i++) runs.push([v.getUint32(s + 8 + i * 12) - 1, v.getUint32(s + 12 + i * 12)]);
      let k = 0;
      for (let r = 0; r < runs.length; r++) {
        const last = r + 1 < runs.length ? runs[r + 1][0] : chunkOffsets.length;
        for (let ch = runs[r][0]; ch < last && k < count; ch++) {
          let o = chunkOffsets[ch];
          for (let j = 0; j < runs[r][1] && k < count; j++) { offsets[k] = o; o += sizes[k]; k++; }
        }
      }
    });
    const key = new Uint8Array(count);
    if (!table('stss', s => { const n = v.getUint32(s + 4); for (let i = 0; i < n; i++) key[v.getUint32(s + 8 + i * 4) - 1] = 1; })) key.fill(1);
    if (!key[0]) return null;

    const samples = [];
    for (let i = 0; i < count; i++) samples.push({ offset: offsets[i], size: sizes[i], key: !!key[i], pts: (dts[i] + cts[i] - offset) / timescale });
    if (samples.some(s => !(s.size > 0) || s.offset + s.size > file.size)) return null;
    return { codec, description, width, height, rotation, colorSpace, samples };
  }
  return null;
}

// reads sample data from the file in large blocks, as samples mostly sit in order
function reader(file) {
  const BLOCK = 16 << 20;
  let at = -1, data = null;
  return async (offset, size) => {
    if (data && offset >= at && offset + size <= at + data.byteLength) return data.subarray(offset - at, offset - at + size);
    if (size > BLOCK) return new Uint8Array(await file.slice(offset, offset + size).arrayBuffer());
    at = offset; data = new Uint8Array(await file.slice(offset, Math.min(file.size, offset + BLOCK)).arrayBuffer());
    return data.subarray(0, size);
  };
}

// open(file) → null, or a source whose frameAt(t) gives the frame a <video> would show at time t, for t that only grows
async function open(file) {
  if (!('VideoDecoder' in window)) return null;
  let track;
  try { track = await parse(file); } catch (e) { return null; }
  if (!track) return null;
  const config = { codec: track.codec, description: track.description, codedWidth: track.width, codedHeight: track.height };
  if (track.colorSpace) config.colorSpace = track.colorSpace;
  try { if (!(await VideoDecoder.isConfigSupported(config)).supported) return null; } catch (e) { return null; }

  const read = reader(file), samples = track.samples;
  let decoder, next = 0, flushed = false, failed = null, wake = null;
  const ready = [];   // decoded frames, in the order they are shown
  const signal = () => { if (wake) { const w = wake; wake = null; w(); } };

  function start(t0) {
    // from the key frame before the one that precedes t0 (frames just after a key frame can depend on the one before)
    let k = 0, prev = 0;
    for (let i = 0; i < samples.length; i++) if (samples[i].key) { if (samples[i].pts <= t0 + 1e-6) { prev = k; k = i; } else break; }
    next = prev;
    decoder = new VideoDecoder({ output: f => { ready.push(f); ready.sort((a, b) => a.timestamp - b.timestamp); signal(); }, error: e => { failed = e; signal(); } });
    decoder.configure(config);
  }

  async function feed() {
    while (next < samples.length && decoder.decodeQueueSize < 8 && ready.length < 6) {
      const s = samples[next++];
      decoder.decode(new EncodedVideoChunk({ type: s.key ? 'key' : 'delta', timestamp: Math.round(s.pts * 1e6), data: await read(s.offset, s.size) }));
    }
    if (next >= samples.length && !flushed) { flushed = 'pending'; decoder.flush().then(() => { flushed = true; signal(); }, e => { failed = e; signal(); }); }
  }

  async function frameAt(t) {
    const us = t * 1e6;
    for (;;) {
      if (failed) throw failed;
      while (ready.length >= 2 && ready[1].timestamp <= us) ready.shift().close();
      if (ready.length >= 2 || (ready.length && (ready[0].timestamp > us || flushed === true))) return ready[0];
      if (flushed === true) throw new Error('The video ended early.');
      const waiting = new Promise(r => { wake = r; });
      await feed();
      if (!ready.length || ready.length < 2) await Promise.race([waiting, new Promise(r => setTimeout(r, 50))]);
    }
  }

  function close() {
    ready.splice(0).forEach(f => f.close());
    try { if (decoder && decoder.state !== 'closed') decoder.close(); } catch (e) {}
  }

  return { rotation: track.rotation, start, frameAt, close, codec: track.codec };
}

window.Mp4Source = { open, parse };
})();
