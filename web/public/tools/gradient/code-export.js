// Export as code: the frame on screen as a CSS background, or one HTML file that keeps moving.

// ---- CSS. A column has hundreds of rows, far too many to write out, so it is reduced to a few dozen stops
const CSS_BANDS = 160, CSS_STOPS = 96;
const spread = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
// flat bands (no blur): every row starts as its own band, and the two neighbours that differ least are joined, one pair
// at a time, until few enough are left
function bandsOf(colours, limit) {
  const bands = colours.map((c, i) => ({ from: i, to: i + 1, mean: c.slice() }));
  // what joining two bands costs: how much further their rows end up from the shared average
  const cost = (a, b) => { const n = a.to - a.from, m = b.to - b.from; return n * m / (n + m) * a.mean.reduce((sum, v, k) => sum + (v - b.mean[k]) ** 2, 0); };
  const costs = bands.slice(1).map((b, i) => cost(bands[i], b));
  while (bands.length > 1) {
    let at = 0; for (let i = 1; i < costs.length; i++) if (costs[i] < costs[at]) at = i;
    if (bands.length <= limit && costs[at] > 0) break;
    const a = bands[at], b = bands[at + 1], n = a.to - a.from, m = b.to - b.from;
    a.mean = a.mean.map((v, k) => (v * n + b.mean[k] * m) / (n + m)); a.to = b.to; bands.splice(at + 1, 1); costs.splice(at, 1);
    if (at < costs.length) costs[at] = cost(a, bands[at + 1]);
    if (at > 0) costs[at - 1] = cost(bands[at - 1], a);
  }
  return bands;
}
// a blend: the fewest rows whose straight lines stay within the tolerance of every row (split at the worst one)
function cornersOf(colours, tolerance) {
  const keep = new Set([0, colours.length - 1]), todo = [[0, colours.length - 1]];
  while (todo.length) {
    const [a, b] = todo.pop(); let worst = tolerance, at = -1;
    for (let i = a + 1; i < b; i++) { const f = (i - a) / (b - a), e = spread(colours[i], colours[a].map((v, k) => v + (colours[b][k] - v) * f)); if (e > worst) { worst = e; at = i; } }
    if (at >= 0) { keep.add(at); todo.push([a, at], [at, b]); }
  }
  return [...keep].sort((a, b) => a - b);
}
const atMost = (make, limit) => { for (let tolerance = 1.5; ; tolerance *= 1.15) { const list = make(tolerance); if (list.length <= limit || tolerance > 255) return list; } };
const percent = v => `${+(v * 100).toFixed(2)}%`;
function cssCode() {
  const column = blurColumn(movingColumn(state.clock, 0)), round = state.shape === 'sweep';
  const listOf = data => round ? M.ring(data, state.join) : M.triples(data);
  const flat = listOf(inSrgb(column)), n = flat.length;
  // where the stops go is decided once, on the sRGB colours; the Display P3 line uses the same places
  const places = state.blur === 0
    ? bandsOf(flat, CSS_BANDS).map(b => ({ from: b.from, to: b.to }))
    : atMost(t => cornersOf(flat, t), CSS_STOPS).map(i => ({ from: i, to: i + 1 }));
  const mean = (list, { from, to }) => [0, 1, 2].map(k => { let sum = 0; for (let i = from; i < to; i++) sum += list[i][k]; return sum / (to - from); });
  const stopsText = (list, text) => places.map(p => `${text(mean(list, p))} ${state.blur === 0 ? `${percent(p.from / n)} ${percent(p.to / n)}` : percent((p.from + .5) / n)}`).join(', ');
  const degrees = +((M.spin(state.clock, 0, state.spin) * 180 / Math.PI) % 360).toFixed(1);
  const head = { linear: 'linear-gradient(to bottom, ', rings: 'radial-gradient(circle farthest-corner at 50% 50%, ', sweep: `conic-gradient(from ${degrees}deg at 50% 50%, ` }[state.shape];
  let css = `/* Ambient gradient: one still frame */\nbackground: ${head}${stopsText(flat, hexOf)});\n`;
  if (state.p3) css += `/* wider colour where it is supported; the line above is the fallback */\nbackground: ${head}${stopsText(listOf(column), M.p3Text)});\n`;
  return { css, count: places.length };
}

// ---- HTML. Colours go in as numbers, the motion as the same function the tool runs (motion.js)
const toBase64 = bytes => { let text = ''; for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(text); };
const squeeze = async bytes => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
// Time Axis keeps a curve of colours for every row. Once smoothed, half the points along each are enough (with little
// smoothing all are kept). Each point is stored as the step from the one before, which packs small
async function packTable(table) {
  const { height, shares, curves } = table, kept = Math.min(state.flow < 10 ? shares : 96, shares), bands = M.bandCount(height, state.detail), bytes = new Uint8Array(height * kept * 3);
  const read = new Set(Array.from({ length: height }, (_, y) => M.bandRow(y, height, bands)));
  let i = 0, row = Math.min(...read);
  for (let y = 0; y < height; y++) {
    if (read.has(y)) row = y;   // rows that are never read (low detail) repeat one that is, and pack to almost nothing
    for (let c = 0; c < 3; c++) {
      let last = 0;
      for (let s = 0; s < kept; s++) {
        const from = Math.floor(s * shares / kept), to = Math.floor((s + 1) * shares / kept); let sum = 0;
        for (let k = from; k < to; k++) sum += curves[(row * shares + k) * 3 + c];
        const value = Math.round(sum / (to - from)); bytes[i++] = value - last & 255; last = value;
      }
    }
  }
  return { rows: height, shares: kept, data: toBase64(await squeeze(bytes)) };
}
// runs in the exported file. It is written into it as text, so it uses only what it is given
function ambientPlayer(canvas, M, s, source) {
  const ctx = canvas.getContext('2d', s.p3 ? { colorSpace: 'display-p3' } : {}), p3 = s.p3 && ctx.getContextAttributes?.().colorSpace === 'display-p3';
  const bytesOf = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
  async function unpack() {
    if (!source.shares) { const rgb = bytesOf(source.data), column = new Uint8ClampedArray(rgb.length / 3 * 4); for (let y = 0; y < rgb.length / 3; y++) column.set([rgb[y * 3], rgb[y * 3 + 1], rgb[y * 3 + 2], 255], y * 4); return column; }
    const packed = new Blob([bytesOf(source.data)]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    const steps = new Uint8Array(await new Response(packed).arrayBuffer()), { rows: height, shares } = source, curves = new Uint8Array(height * shares * 3);
    let i = 0;
    for (let y = 0; y < height; y++) for (let c = 0; c < 3; c++) for (let k = 0, value = 0; k < shares; k++) { value = value + steps[i++] & 255; curves[(y * shares + k) * 3 + c] = value; }
    return { height, shares, curves };
  }
  unpack().then(colours => {
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches, keep = {};
    let clock = s.start, last = performance.now();
    const paint = () => {
      const { width, height } = canvas;
      const column = M.blur(source.shares ? M.travelling(colours, clock, 0, s) : M.drifting(colours, clock, 0, s), s.blur);
      M.draw(ctx, width, height, column, s, { t: clock, loop: 0, centre: [width / 2, height / 2], p3, keep });
    };
    const fit = () => { const k = Math.min(devicePixelRatio || 1, 2); canvas.width = Math.max(1, Math.round(canvas.clientWidth * k)); canvas.height = Math.max(1, Math.round(canvas.clientHeight * k)); paint(); };
    fit(); new ResizeObserver(fit).observe(canvas);
    if (still) return;
    const tick = now => { clock += Math.max(0, Math.min(.1, (now - last) / 1000)); last = now; paint(); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
}
async function htmlCode() {
  const keys = ['method', 'shape', 'blur', 'detail', 'motionSpeed', 'drift', 'shimmer', 'wave', 'join', 'spin', 'p3'];
  const settings = Object.fromEntries(keys.map(k => [k, state[k]])); settings.start = +state.clock.toFixed(3);
  let source;
  if (state.method === 'time') source = await packTable(softenedTable());
  else { const column = baseColumn(), rgb = new Uint8Array(column.length / 4 * 3); for (let y = 0; y < column.length / 4; y++) rgb.set(column.subarray(y * 4, y * 4 + 3), y * 3); source = { data: toBase64(rgb) }; }
  return `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Ambient gradient</title>
<style>html,body{margin:0;height:100%}</style>
<!-- To use it in another page, copy the canvas and the script below it, into an element that has a size. -->
<canvas style="display:block;width:100%;height:100%"></canvas>
<script>
(() => {
const canvas = document.currentScript.previousElementSibling;
const settings = ${JSON.stringify(settings)};
const colours = ${JSON.stringify(source)};
${ambientMotion}
${ambientPlayer}
ambientPlayer(canvas, ambientMotion(), settings, colours);
})();
</script>
`;
}

$('#copyCss').onclick = () => { const { css, count } = cssCode(); copy(css, `CSS · ${count} ${state.blur === 0 ? 'bands' : 'colour stops'}`); };
$('#exportCode').onclick = async () => {
  const button = $('#exportCode'); button.disabled = true;
  try { download(new Blob([await htmlCode()], { type: 'text/html;charset=utf-8' }), 'ambient-gradient.html'); }
  catch (e) { toast('Could not write the code in this browser', 4000); }
  finally { button.disabled = !state.imageProfile; }
};
