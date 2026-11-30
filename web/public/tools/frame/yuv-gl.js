// RGB → YUV 4:2:0 (BT.709, video range) on the GPU: the same arithmetic as the reference rgbaToI420 in app.js, but run as a
// shader over a canvas, and read back already as the three planes (1.5 bytes a pixel instead of 4).
// The planes are packed four samples to an RGBA texel: Y fills the first H rows; then U, then V, each with two of its rows
// to a texel row (left half, right half), so the three planes lie one after another without overlapping.
(() => {
'use strict';

const VS = `#version 300 es
void main() { vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;

const FS = `#version 300 es
precision highp float; precision highp int;
uniform highp sampler2D src;
uniform int W, H, CW, HT, QH;   // width, height, chroma width, half the texels of a row, texel rows per chroma plane
out vec4 o;
// exact integer forms of the BT.709 video-range formulas (no float rounding at all):
//   Y = 16.5 + 219/255 · (.2126 R + .7152 G + .0722 B)              = (42075000 + 219·(2126R + 7152G + 722B)) / 2550000
//   U = 128.5 + 224/255 · (−.2126/1.8556 R − .7152/1.8556 G + .5 B)  = (304016865 + 28·(−2126R − 7152G + 9278B)) / 2365890
//   V = 128.5 + 224/255 · (.5 R − .7152/1.5748 G − .0722/1.5748 B)  = (258011295 + 28·(7874R − 7152G − 722B)) / 2007870
// (for U and V, R G B are sums of the four pixels of a 2 × 2 block), each rounded down
ivec3 px(int x, int y) { return ivec3(floor(texelFetch(src, ivec2(x, y), 0).rgb * 255.0 + 0.5)); }   // the exact 0–255 values
void main() {
  int tx = int(gl_FragCoord.x), ty = int(gl_FragCoord.y);
  vec4 r = vec4(0.0);
  if (ty < H) {
    for (int k = 0; k < 4; k++) { int x = tx * 4 + k; if (x < W) { ivec3 c = px(x, ty); r[k] = float((42075000 + 219 * (2126 * c.r + 7152 * c.g + 722 * c.b)) / 2550000); } }
  } else {
    int q = ty - H; bool v = q >= QH; int row = v ? q - QH : q; bool second = tx >= HT;
    int cy = row * 2 + (second ? 1 : 0), base = (second ? tx - HT : tx) * 4;
    for (int k = 0; k < 4; k++) {
      int cx = base + k; if (cx >= CW || cy >= H / 2) continue;
      ivec3 s = px(2 * cx, 2 * cy) + px(2 * cx + 1, 2 * cy) + px(2 * cx, 2 * cy + 1) + px(2 * cx + 1, 2 * cy + 1);
      r[k] = float(v ? (258011295 + 28 * (7874 * s.r - 7152 * s.g - 722 * s.b)) / 2007870 : (304016865 + 28 * (-2126 * s.r - 7152 * s.g + 9278 * s.b)) / 2365890);
    }
  }
  o = r / 255.0;
}`;

function create(W, H) {
  const CW = W >> 1, HT = Math.max(Math.ceil(CW / 4), Math.ceil(Math.ceil(W / 4) / 2)), TW = 2 * HT, QH = Math.ceil(H / 4), TH = H + 2 * QH;
  const canvas = new OffscreenCanvas(TW, TH);
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: true, premultipliedAlpha: false, depth: false, stencil: false, preserveDrawingBuffer: false });
  if (!gl) return null;
  const shader = (type, code) => { const s = gl.createShader(type); gl.shaderSource(s, code); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
  const prog = gl.createProgram();
  gl.attachShader(prog, shader(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  gl.useProgram(prog);
  gl.uniform1i(gl.getUniformLocation(prog, 'W'), W); gl.uniform1i(gl.getUniformLocation(prog, 'H'), H);
  gl.uniform1i(gl.getUniformLocation(prog, 'CW'), CW); gl.uniform1i(gl.getUniformLocation(prog, 'HT'), HT); gl.uniform1i(gl.getUniformLocation(prog, 'QH'), QH);

  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  for (const [p, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, p, v);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);

  const target = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, target);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, TW, TH);
  const fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
  gl.viewport(0, 0, TW, TH);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.uniform1i(gl.getUniformLocation(prog, 'src'), 0);

  const stride = TW * 4;
  const layout = [{ offset: 0, stride }, { offset: stride * H, stride: stride / 2 }, { offset: stride * (H + QH), stride: stride / 2 }];
  const bytes = stride * TH;

  // source: a canvas of W × H; out: a Uint8Array of `bytes`. Returns out, laid out as `layout` says.
  function convert(source, out) {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.readPixels(0, 0, TW, TH, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return out;
  }
  const lost = () => gl.isContextLost();
  return { convert, layout, bytes, lost };
}

window.YuvGL = { create };
})();
