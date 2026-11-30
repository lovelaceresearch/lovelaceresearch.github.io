// How a moment of the gradient is worked out and drawn: one column of colours, moved in time, laid out as a shape.
// The tool and the exported code (code-export.js writes this function into the file) both run it, so keep it
// self-contained: nothing from outside the function may be used in it.
function ambientMotion() {
  const period = speed => 40 * Math.pow(6 / 40, speed / 100);   // seconds: 40 at the slowest, 6 at the fastest
  const shimmerBase = method => method === 'stripes' ? 7 : method === 'zen' ? 4 : 5;
  // low detail holds the column in fewer, thicker bands, each showing its middle row
  const bandCount = (rows, detail) => detail >= 100 ? rows : Math.max(6, Math.round(rows * (detail / 100) ** 2));
  const bandRow = (y, rows, bands) => Math.min(rows - 1, Math.floor((Math.floor(y * bands / rows) + .5) * rows / bands));
  // phases at t seconds. With a loop length, every wave makes a whole number of turns in it, so the end meets the start
  function phases(t, loop, T) {
    const turn = length => 2 * Math.PI * t * (loop ? Math.max(1, Math.round(loop / length)) / loop : 1 / length);
    return { fast: turn(T), slow: turn(T * 1.64), tint: turn(T * 2.05), driftA: turn(T * 1.2), driftB: turn(T * 1.9) };
  }

  // the scan methods: bands drift up and down (the column is read from a row a little above or below, which never folds a
  // band over), and six zones brighten and cool
  function drifting(pixels, t, loop, s) {
    const rows = pixels.length / 4, out = new Uint8ClampedArray(rows * 4);
    const ph = phases(t, loop, period(s.motionSpeed)), reach = .065 * rows * s.drift / 100, amount = shimmerBase(s.method) * 4 * s.shimmer / 100, warm = (s.method === 'stripes' ? 1.2 : .6) * 4 * s.shimmer / 100;
    for (let y = 0; y < rows; y++) {
      const u = y / rows, offset = reach * Math.sin(Math.PI * u) * (.7 * Math.sin(2 * Math.PI * 1.3 * u + ph.driftA) + .3 * Math.sin(2 * Math.PI * 2.9 * u - ph.driftB));
      const from = Math.max(0, Math.min(rows - 1, y + offset)), i0 = Math.floor(from), i1 = Math.min(rows - 1, i0 + 1), f = from - i0;
      const band = u * 6, index = Math.min(5, Math.floor(band)), blend = band - index, smooth = blend * blend * (3 - 2 * blend);
      const a = Math.sin(ph.fast + index * 1.91), b = Math.sin(ph.fast + (index + 1) * 1.91), slowA = Math.sin(ph.slow + index * 2.37), slowB = Math.sin(ph.slow + (index + 1) * 2.37);
      const light = amount * ((a * (1 - smooth) + b * smooth) * .72 + (slowA * (1 - smooth) + slowB * smooth) * .28), tint = warm * Math.sin(ph.tint + index * 2.1);
      for (let c = 0; c < 3; c++) { const base = pixels[i0 * 4 + c] * (1 - f) + pixels[i1 * 4 + c] * f, gain = c === 0 ? 1 : c === 1 ? .92 : .82; out[y * 4 + c] = base + light * gain + (c === 0 ? tint : c === 2 ? -tint : 0); }
      out[y * 4 + 3] = 255;
    }
    return out;
  }

  // Time Axis: each row runs along its own curve of colours (time-axis.js) and back, evenly, with a phase that shifts with
  // height. A full cycle takes twice the other methods’ period
  function travelling(table, t, loop, s) {
    const { height: rows, shares, curves } = table, out = new Uint8ClampedArray(rows * 4), bands = bandCount(rows, s.detail);
    const length = period(s.motionSpeed) * 2, turns = loop ? t * Math.max(1, Math.round(loop / length)) / loop : t / length, wave = s.wave / 50;
    for (let y = 0; y < rows; y++) {
      const row = bandRow(y, rows, bands), u = turns + wave * row / rows, frac = u - Math.floor(u), way = 1 - Math.abs(2 * frac - 1);
      const at = Math.max(0, Math.min(shares - 1, way * shares - .5)), i = Math.floor(at), j = Math.min(shares - 1, i + 1), f = at - i;
      for (let c = 0; c < 3; c++) out[y * 4 + c] = curves[(row * shares + i) * 3 + c] * (1 - f) + curves[(row * shares + j) * 3 + c] * f;
      out[y * 4 + 3] = 255;
    }
    return out;
  }

  // blur along the column. Done on the colours rather than on the canvas, so it works for every shape and in every browser
  function blur(data, amount) {
    const rows = data.length / 4, sigma = rows * .03 * (amount / 100) ** 2; if (sigma < .3) return data;
    const radius = Math.ceil(sigma * 3), weights = Array.from({ length: radius * 2 + 1 }, (_, i) => Math.exp(-.5 * ((i - radius) / sigma) ** 2)), total = weights.reduce((sum, v) => sum + v, 0), out = new Uint8ClampedArray(data.length);
    for (let y = 0; y < rows; y++) { let r = 0, g = 0, b = 0; for (let k = -radius; k <= radius; k++) { const i = Math.max(0, Math.min(rows - 1, y + k)) * 4, w = weights[k + radius]; r += data[i] * w; g += data[i + 1] * w; b += data[i + 2] * w; } out[y * 4] = r / total; out[y * 4 + 1] = g / total; out[y * 4 + 2] = b / total; out[y * 4 + 3] = 255; }
    return out;
  }

  const triples = column => Array.from({ length: column.length / 4 }, (_, y) => [column[y * 4], column[y * 4 + 1], column[y * 4 + 2]]);
  // a sweep goes once round, so its end has to meet its start: fade the last stretch into the first colour, or run there and back
  function ring(column, join) {
    const rows = column.length / 4, list = triples(column);
    if (join === 'mirror') return list.concat(list.slice().reverse()).filter((_, i) => i % 2 === 0);
    const tail = Math.max(2, Math.round(rows * .08));
    for (let k = 0; k < tail; k++) { const y = rows - tail + k, m = (k + 1) / tail, mix = m * m * (3 - 2 * m); list[y] = list[y].map((v, c) => v * (1 - mix) + list[0][c] * mix); }
    return list;
  }
  // turns a second: 0 at spin 0, one turn in 12 s at 100. A loop holds a whole number of turns
  function spin(t, loop, amount) { const rate = amount / 100 / 12; if (!rate) return 0; return 2 * Math.PI * t * (loop ? Math.max(1, Math.round(loop * rate)) / loop : rate); }

  const rgbText = c => `rgb(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])})`;
  const p3Text = c => `color(display-p3 ${(c[0] / 255).toFixed(4)} ${(c[1] / 255).toFixed(4)} ${(c[2] / 255).toFixed(4)})`;
  // gradient stops, as [offset, colour]: blended, or in flat steps when there is no blur
  function stops(colours, hard, text) {
    const n = colours.length, list = [];
    if (hard) { let last = ''; colours.forEach((c, i) => { const colour = text(c); if (colour !== last) { if (last) list.push([i / n, last]); list.push([i / n, colour]); last = colour; } }); list.push([1, last]); }
    else colours.forEach((c, i) => list.push([(i + .5) / n, text(c)]));
    return list;
  }

  // draws a column over the whole canvas. s: shape, blur, join; at: time and loop (for the spin), the centre of the round
  // shapes, whether the canvas is Display P3, and `keep`, an object in which the one-pixel-wide canvas is kept
  function draw(ctx, width, height, column, s, at) {
    const rows = column.length / 4, space = at.p3 ? 'display-p3' : 'srgb';
    ctx.clearRect(0, 0, width, height);
    if (s.shape === 'linear') {
      let strip = at.keep.strip;
      if (!strip || strip.height !== rows) { strip = at.keep.strip = document.createElement('canvas'); strip.width = 1; strip.height = rows; }
      strip.getContext('2d', { colorSpace: space }).putImageData(new ImageData(column, 1, rows, { colorSpace: space }), 0, 0);
      ctx.imageSmoothingEnabled = s.blur > 0; ctx.drawImage(strip, 0, 0, width, height); return;
    }
    const [cx, cy] = at.centre; let gradient, colours;
    if (s.shape === 'rings') { gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.hypot(Math.max(cx, width - cx), Math.max(cy, height - cy))); colours = triples(column); }
    else { gradient = ctx.createConicGradient(spin(at.t, at.loop, s.spin) - Math.PI / 2, cx, cy); colours = ring(column, s.join); }
    for (const [offset, colour] of stops(colours, s.blur === 0, at.p3 ? p3Text : rgbText)) gradient.addColorStop(offset, colour);
    ctx.fillStyle = gradient; ctx.fillRect(0, 0, width, height);
  }

  return { period, shimmerBase, bandCount, bandRow, drifting, travelling, blur, triples, ring, spin, rgbText, p3Text, stops, draw };
}
