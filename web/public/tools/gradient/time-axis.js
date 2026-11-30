// Time Axis (prototype). The other methods throw away what happens across a picture’s width. This one plays it back as
// time: every row goes, and comes back, through the colours it holds from edge to edge.
//
// 1. One path through the picture’s colours. A few dozen representative colours (k-means in OKLab) are joined in a short
//    open tour, so neighbours on the path look alike. The path is shared by all rows, which keeps rows moving together.
// 2. Each row’s pixels are sorted by their place on that path and read off as equal shares: its quantile curve Q(s).
// 3. At time t a row shows Q(s) with s running evenly 0 → 1 → 0 (played in motion.js). Even speed means a row spends as long on a colour as
//    that colour takes up of its width, so over one cycle the row’s colour proportions are the picture’s own (exactly
//    so with no smoothing, up to the share size). A phase that shifts with height turns this into a slow vertical wave.
(function (root) {
  const SHARES = 192, COLOURS = 48;
  const dist2 = (a, i, b, j) => (a[i] - b[j]) ** 2 + (a[i + 1] - b[j + 1]) ** 2 + (a[i + 2] - b[j + 2]) ** 2;

  // representative colours: farthest-point start (no randomness, so a picture always gives the same result), then k-means
  function representatives(lab, count) {
    const step = Math.max(1, Math.floor(count / 12000)), sample = [];
    for (let i = 0; i < count; i += step) sample.push(lab[i * 3], lab[i * 3 + 1], lab[i * 3 + 2]);
    const n = sample.length / 3, k = Math.min(COLOURS, n), centre = new Float64Array(k * 3), near = new Float64Array(n).fill(Infinity);
    let pick = 0; for (let i = 1; i < n; i++) if (sample[i * 3] < sample[pick * 3]) pick = i;   // begin with the darkest
    for (let c = 0; c < k; c++) {
      centre.set(sample.slice(pick * 3, pick * 3 + 3), c * 3);
      let far = -1; for (let i = 0; i < n; i++) { near[i] = Math.min(near[i], dist2(sample, i * 3, centre, c * 3)); if (near[i] > far) { far = near[i]; pick = i; } }
    }
    for (let round = 0; round < 8; round++) {
      const sum = new Float64Array(k * 3), mass = new Float64Array(k);
      for (let i = 0; i < n; i++) {
        let best = 0, d = Infinity;
        for (let c = 0; c < k; c++) { const e = dist2(sample, i * 3, centre, c * 3); if (e < d) { d = e; best = c; } }
        for (let j = 0; j < 3; j++) sum[best * 3 + j] += sample[i * 3 + j];
        mass[best]++;
      }
      for (let c = 0; c < k; c++) if (mass[c]) for (let j = 0; j < 3; j++) centre[c * 3 + j] = sum[c * 3 + j] / mass[c];
    }
    return centre;
  }

  // a short open path through them: nearest neighbour from the darkest, then 2-opt until no reversal shortens it
  function tour(centre) {
    const k = centre.length / 3, d = (a, b) => Math.sqrt(dist2(centre, a * 3, centre, b * 3));
    let start = 0; for (let c = 1; c < k; c++) if (centre[c * 3] < centre[start * 3]) start = c;
    const order = [start], left = new Set(Array.from({ length: k }, (_, c) => c)); left.delete(start);
    while (left.size) { const last = order[order.length - 1]; let best = -1, near = Infinity; for (const c of left) { const e = d(last, c); if (e < near) { near = e; best = c; } } order.push(best); left.delete(best); }
    for (let better = true, pass = 0; better && pass < 40; pass++) {
      better = false;
      for (let i = 1; i < k - 1; i++) for (let j = i + 1; j < k; j++) {   // the first stays the darkest
        const before = d(order[i - 1], order[i]) + (j + 1 < k ? d(order[j], order[j + 1]) : 0);
        const after = d(order[i - 1], order[j]) + (j + 1 < k ? d(order[i], order[j + 1]) : 0);
        if (after < before - 1e-9) { order.splice(i, j - i + 1, ...order.slice(i, j + 1).reverse()); better = true; }
      }
    }
    return order;
  }

  // pixels: RGBA of a w × h picture; toLab: [r, g, b] → OKLab. Returns each row’s quantile curve
  function build(pixels, width, height, toLab) {
    const count = width * height, rgb = new Float32Array(count * 3), lab = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const a = pixels[i * 4 + 3] / 255;
      for (let c = 0; c < 3; c++) rgb[i * 3 + c] = pixels[i * 4 + c] * a + 255 * (1 - a);
      lab.set(toLab([rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]]), i * 3);
    }
    const centre = representatives(lab, count), order = tour(centre), k = order.length;
    const path = new Float64Array(k * 3), at = new Float64Array(k);
    order.forEach((c, p) => path.set(centre.slice(c * 3, c * 3 + 3), p * 3));
    for (let p = 1; p < k; p++) at[p] = at[p - 1] + Math.sqrt(dist2(path, p * 3, path, (p - 1) * 3));
    // a pixel’s place: its nearest colour, moved towards whichever neighbour it leans to
    const place = i => {
      let p = 0, near = Infinity;
      for (let c = 0; c < k; c++) { const e = dist2(lab, i * 3, path, c * 3); if (e < near) { near = e; p = c; } }
      let move = 0;
      for (const q of [p - 1, p + 1]) {
        if (q < 0 || q >= k) continue;
        let dot = 0, len = 0; for (let j = 0; j < 3; j++) { const v = path[q * 3 + j] - path[p * 3 + j]; dot += (lab[i * 3 + j] - path[p * 3 + j]) * v; len += v * v; }
        const f = len ? Math.max(0, Math.min(.5, dot / len)) : 0, step = f * Math.sqrt(len) * (q > p ? 1 : -1);
        if (Math.abs(step) > Math.abs(move)) move = step;
      }
      return at[p] + move;
    };
    const shares = Math.min(SHARES, width), curves = new Float32Array(height * shares * 3), key = new Float64Array(width), index = new Array(width);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) { key[x] = place(y * width + x); index[x] = x; }
      index.sort((a, b) => key[a] - key[b]);
      for (let s = 0; s < shares; s++) {
        const from = Math.floor(s * width / shares), to = Math.max(from + 1, Math.floor((s + 1) * width / shares));
        for (let c = 0; c < 3; c++) { let sum = 0; for (let x = from; x < to; x++) sum += rgb[(y * width + index[x]) * 3 + c]; curves[(y * shares + s) * 3 + c] = sum / (to - from); }
      }
    }
    return { height, shares, curves };
  }

  // softer curves: each point averaged with its neighbours along the row’s own path (amount 0–100)
  function smooth(table, amount) {
    const { height, shares, curves } = table, radius = Math.round(shares * .12 * amount / 100);
    if (!radius) return table;
    const out = new Float32Array(curves.length), run = new Float64Array(shares + 1);
    for (let y = 0; y < height; y++) for (let c = 0; c < 3; c++) {
      for (let s = 0; s < shares; s++) run[s + 1] = run[s] + curves[(y * shares + s) * 3 + c];
      for (let s = 0; s < shares; s++) { const a = Math.max(0, s - radius), b = Math.min(shares, s + radius + 1); out[(y * shares + s) * 3 + c] = (run[b] - run[a]) / (b - a); }
    }
    return { height, shares, curves: out };
  }

  const api = { build, smooth };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.TimeAxis = api;
})(typeof globalThis === 'undefined' ? this : globalThis);
