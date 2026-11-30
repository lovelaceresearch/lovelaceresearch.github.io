// Runs the AVIF encoder (libavif, from @jsquash/avif 2.1.1 in ./codec) off the main thread.
// Several cores when the page is cross-origin isolated (COOP + COEP headers), one otherwise.
async function load() {
  if (self.crossOriginIsolated) {
    try {
      const { default: factory } = await import('./codec/avif_enc_mt.js');
      return { codec: await factory(), threads: navigator.hardwareConcurrency || 1 };
    } catch (e) { console.warn('Multi-core encoder unavailable, using one core.', e); }
  }
  const { default: factory } = await import('./codec/avif_enc.js');
  return { codec: await factory(), threads: 1 };
}
const ready = load();
ready.then(r => postMessage({ type: 'ready', threads: r.threads }), e => postMessage({ type: 'failed', error: String(e && e.message || e) }));

// The encoder writes pixels as they are and leaves their colour space unsaid, which readers take as sRGB. For Display P3
// pixels, name it in the file's colour box (primaries 12 = P3 D65, transfer 13 = sRGB curve; the matrix stays as written)
function tagP3(file) {
  const text = i => String.fromCharCode(file[i], file[i + 1], file[i + 2], file[i + 3]);
  for (let i = 0; i < Math.min(file.length - 12, 4096); i++) {
    if (text(i) !== 'colr' || text(i + 4) !== 'nclx') continue;
    file.set([0, 12, 0, 13], i + 8);
    return file;
  }
  throw new Error('Could not mark the file as Display P3.');
}

onmessage = async ({ data: { id, pixels, width, height, options, p3 } }) => {
  try {
    const { codec } = await ready;
    let bytes = new Uint8Array(pixels);
    if (options.bitDepth > 8) {   // the encoder takes 16-bit samples for 10 and 12 bit: stretch the 8-bit ones over that range
      const max = (1 << options.bitDepth) - 1, wide = new Uint16Array(bytes.length);
      for (let i = 0; i < bytes.length; i++) wide[i] = Math.round(bytes[i] * max / 255);
      bytes = new Uint8Array(wide.buffer);
    }
    const start = performance.now(), out = codec.encode(bytes, width, height, options);
    if (!out) throw new Error('The encoder could not encode this image.');
    const copy = out.slice();   // out is a view into the encoder's memory
    if (p3) tagP3(copy);
    postMessage({ type: 'done', id, data: copy.buffer, ms: performance.now() - start }, [copy.buffer]);
  } catch (e) {
    postMessage({ type: 'error', id, error: String(e && e.message || e) });
  }
};
