// Render: a path-traced product studio for the LOVELACE AS-008 case and its board.
// three.js + three-gpu-pathtracer (WebGPU wavefront tracer with OIDN and FSR on Apple Metal, or WebGL),
// a procedural softbox environment, PCB textures composed from layer masks, FDM layer lines and
// ISO 4762 / 4032 fasteners built in the page. Source: audiostream-esp32/hardware/lovelace-as-008/case/studio.
UI.topBar('render');
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { toCreasedNormals, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { WebGLPathTracer, PhysicalCamera, DenoiseMaterial } from 'three-gpu-pathtracer';
// WebGPU modules (three/webgpu, the WebGPU path tracer, OIDN, FSR) load only when that backend is used

const $ = id => document.getElementById(id);
const view = $('view');
const S = {            // studio state (also saved to localStorage)
  mode: 'pt', aspect: '16:9', focal: 85, dof: true, fstopT: 0.78, focusDist: 240, blades: 7,
  envRot: 0, envInt: 1, ambient: 0.06, hdri: '', rig: 'product',
  part: 'all', explode: 0, bg: 'sweep', stageColor: '#a9a49c', stageRough: 0.7, bgBlur: 0.35,
  tone: 'agx', exposure: -0.2, bounces: 8, tbounces: 10, scale: 1, glossy: 0.6, denoise: false, maxSamples: 1024,
  mask: 'green', silk: 'auto', finish: 'enig', relief: 0.5, screw: 'steel',
  layers: true, layerH: 0.2, layerAmp: 0.45, backend: null, paused: false, res: 'css', frameMs: 16, oidn: false, gpuSamples: 128, smudge: 0.5, v: 2,
  cases: {
    top: { preset: 'pla', color: '#e9e4da' }, bottom: { preset: 'pla', color: '#e9e4da' },
    key: { preset: 'pla', color: '#ff6a2b' },
  },
  lights: null,
};
try {
  const saved = JSON.parse(localStorage.getItem('lovelace-render') || '{}');
  if (!(saved.v >= 2)) { delete saved.oidn; delete saved.denoise; }   // v2: denoise off by default (it smears surface detail)
  Object.assign(S, saved, { v: 2 });
} catch { }
S.paused = false;   // pause is per session, never restored
let pendingResize = false, cancelFinal = false;   // declared early: resize() may run during top-level awaits
const save = () => { try { localStorage.setItem('lovelace-render', JSON.stringify(S)); } catch { } };

// ------------------------------------------------------------------ renderer / backend
// WebGPU talks to Metal directly on Apple GPUs (no ANGLE GLSL->MSL layer) and runs the path
// tracer as compute kernels (wavefront), with OIDN denoising and FSR upscaling on the GPU.
const qs = new URLSearchParams(location.search);
const wantGPU = (qs.get('backend') || S.backend || 'webgpu') === 'webgpu';
let GPU = wantGPU && !!navigator.gpu;
let W = null, PTW = null;
if (GPU) {
  try {
    [W, PTW] = await Promise.all([import('three/webgpu'), import('three-gpu-pathtracer/webgpu')]);
  } catch (e) { console.error(e); GPU = false; }
}
const DPR = Math.min(window.devicePixelRatio || 1, 2);
let renderer;
if (GPU) {
  // The default WebGPU device caps a storage buffer at 128 MB; a fine case mesh (1 M+ triangles)
  // overflows the path tracer's attribute buffers and every compute pass then fails validation.
  // Apple GPUs allow far more, so request what the adapter offers.
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  const L = adapter?.limits || {};
  const requiredLimits = {};
  for (const k of ['maxStorageBufferBindingSize', 'maxBufferSize', 'maxStorageBuffersPerShaderStage'])
    if (L[k]) requiredLimits[k] = L[k];
  renderer = new W.WebGPURenderer({ antialias: true, alpha: true, trackTimestamp: true,
                                    powerPreference: 'high-performance', requiredLimits });
  await renderer.init();
  // surface GPU validation errors once instead of a silent black viewport
  let gpuErrShown = false;
  renderer.backend.device.addEventListener('uncapturederror', e => {
    if (gpuErrShown) return; gpuErrShown = true;
    console.error('WebGPU', e.error);
    setTimeout(() => toast('A GPU error stopped the path tracer: ' + (e.error?.message || '').split('\n')[0].slice(0, 140) +
                           '. Try the WebGL backend (Film › Engine) or a lighter model.', 12000), 0);
  });
} else {
  renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: true,
                                       powerPreference: 'high-performance' });
}
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.VSMShadowMap;
view.appendChild(renderer.domElement);
function gpuName() {
  try {
    if (GPU) {
      const i = renderer.backend?.adapter?.info || renderer.backend?.device?.adapterInfo || {};
      return `WebGPU (Metal) · ${i.vendor || ''} ${i.architecture || ''}`.trim();
    }
    const gl = renderer.getContext(), dbg = gl.getExtension('WEBGL_debug_renderer_info');
    return 'WebGL2 · ' + (dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : '');
  } catch { return GPU ? 'WebGPU' : 'WebGL2'; }
}

const scene = new THREE.Scene();
const camera = new PhysicalCamera(30, 16 / 9, 2, 6000);
camera.filmGauge = 36;
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true; controls.dampingFactor = 0.12;
controls.minDistance = 30; controls.maxDistance = 2000;

let pt, denoiser = null, upscaler = null;
let ptSamples = 0, ptStage = '';
let denoiseNow = false, displayMat = null, displayQuad = null, denoiseQuad = null;
if (GPU) {
  pt = new PTW.WebGPUPathTracer(renderer);
  pt.dynamicLowRes = true;           // low-res preview while the camera moves
  pt.adaptiveFrameBudget = true;     // keep each frame near targetFrameTime of GPU time
  pt.targetFrameTime = S.frameMs;
  pt.addEventListener('progress', e => {
    ptStage = e.stage;
    if (e.samples) ptSamples = typeof e.samples === 'number' ? e.samples : e.samples.avg;
  });
} else {
  pt = new WebGLPathTracer(renderer);
  pt.renderDelay = 0; pt.minSamples = 1; pt.fadeDuration = 0;
  pt.dynamicLowRes = false; pt.rasterizeScene = true;
  pt.textureSize.set(2048, 2048);
  pt.tiles.set(1, 1);
  // display pass: tone mapping, exposure, colour space, optional smart denoise
  displayMat = new THREE.ShaderMaterial({
    uniforms: { map: { value: null }, opacity: { value: 1 } },
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }`,
    fragmentShader: `uniform sampler2D map; uniform float opacity; varying vec2 vUv;
      void main(){ gl_FragColor = texture2D(map, vUv);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <premultiplied_alpha_fragment>
        gl_FragColor.a *= opacity; }`,
    blending: THREE.NoBlending, depthTest: false, depthWrite: false, transparent: true, premultipliedAlpha: true,
  });
  displayMat.toneMapped = true;
  displayQuad = new FullScreenQuad(displayMat);
  denoiseQuad = new FullScreenQuad(new DenoiseMaterial({ map: null, blending: THREE.NoBlending,
                                                         premultipliedAlpha: true, transparent: true }));
  denoiseQuad.material.toneMapped = true;
  pt.renderToCanvasCallback = (target, r, quad) => {
    const q = denoiseNow ? denoiseQuad : displayQuad;
    q.material.uniforms.map.value = target.texture;
    q.material.uniforms.opacity.value = quad.material.opacity;
    const ac = r.autoClear; r.autoClear = false; q.render(r); r.autoClear = ac;
  };
}
// GPU: the HUD count must drop to 0 on every reset (the update* calls reset internally)
if (GPU) { const reset = pt.reset.bind(pt); pt.reset = () => { ptSamples = 0; reset(); }; }
const samplesNow = () => GPU ? ptSamples : pt.samples;
const viewSamples = () => GPU ? S.gpuSamples : S.maxSamples;

// OIDN (neural denoiser, guided by albedo + normal) and FSR, both on the GPU, loaded on demand
async function getDenoiser() {
  if (denoiser) return denoiser;
  const { initUNetFromURL } = await import('oidn-webgpu');
  denoiser = new PTW.OIDNDenoiser({ initUNetFromURL, auxWeightsUrl: new URL('/tools/render/vendor/oidn/rt_hdr_alb_nrm.tza', location.href).href,
                                    maxTileSize: 512, dynamicTile: false });
  denoiser.addEventListener('error', e => toast('OIDN denoiser error: ' + (e.error?.message || e.error), 6000));
  return denoiser;
}
async function getUpscaler() {
  if (upscaler) return upscaler;
  const { Upscaler } = await import('@pmndrs/upscaler');
  upscaler = new PTW.FSRUpscaler({ Upscaler });
  return upscaler;
}
async function applyGpuExtras() {
  if (!GPU) return;
  pt.maxSamples = S.gpuSamples;
  pt.setDenoiser(S.oidn ? await getDenoiser() : null);
  const up = S.res === 'css' && DPR > 1;
  try { pt.setUpscaler(up ? await getUpscaler() : null); } catch (e) { console.warn('FSR', e); pt.setUpscaler(null); }
}

// ------------------------------------------------------------------ environment (procedural softbox rig)
const RIGS = {
  product: { name: 'Product', amb: 0.06, sky: '#cfd6e0', ground: '#3a3734', lights: [
    { name: 'Key', az: -40, el: 42, w: 46, h: 34, int: 14, k: 5600, soft: 0.35 },
    { name: 'Fill', az: 62, el: 14, w: 34, h: 46, int: 3.2, k: 6200, soft: 0.5 },
    { name: 'Rim', az: 165, el: 28, w: 12, h: 58, int: 12, k: 5200, soft: 0.3 },
    { name: 'Top', az: 0, el: 84, w: 54, h: 54, int: 4, k: 6000, soft: 0.5 },
  ] },
  highkey: { name: 'High key', amb: 0.35, sky: '#f4f4f4', ground: '#bdbdbd', lights: [
    { name: 'Overhead', az: 0, el: 70, w: 90, h: 60, int: 9, k: 6000, soft: 0.6 },
    { name: 'Front', az: -20, el: 20, w: 70, h: 40, int: 4, k: 6000, soft: 0.6 },
    { name: 'Back', az: 180, el: 25, w: 80, h: 40, int: 5, k: 6000, soft: 0.6 },
  ] },
  lowkey: { name: 'Low key', amb: 0.008, sky: '#20242a', ground: '#060606', lights: [
    { name: 'Rim L', az: 125, el: 18, w: 6, h: 70, int: 40, k: 5000, soft: 0.2 },
    { name: 'Rim R', az: -130, el: 18, w: 6, h: 70, int: 30, k: 7000, soft: 0.2 },
    { name: 'Key', az: -35, el: 55, w: 24, h: 18, int: 10, k: 4800, soft: 0.3 },
  ] },
  window: { name: 'Window', amb: 0.12, sky: '#b9cbe3', ground: '#4b443c', lights: [
    { name: 'Window', az: -75, el: 22, w: 60, h: 48, int: 16, k: 5200, soft: 0.15, panes: true },
    { name: 'Bounce', az: 95, el: 10, w: 40, h: 50, int: 1.5, k: 4200, soft: 0.6 },
  ] },
  sunset: { name: 'Golden hour', amb: 0.05, sky: '#c27f5a', ground: '#2d211b', lights: [
    { name: 'Sun', az: -100, el: 8, w: 6, h: 6, int: 520, k: 3000, soft: 0.6 },
    { name: 'Sky', az: 70, el: 40, w: 120, h: 50, int: 1.2, k: 9500, soft: 0.8 },
  ] },
};
if (!S.lights) applyRigState('product');
function applyRigState(key) {
  const R = RIGS[key]; S.rig = key; S.ambient = R.amb;
  S.lights = R.lights.map(l => ({ ...l }));
  S.sky = R.sky; S.ground = R.ground;
}
function kelvin(k) {            // blackbody approximation -> linear RGB
  const t = k / 100; let r, g, b;
  if (t <= 66) { r = 255; g = 99.47 * Math.log(t) - 161.12; b = t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04; }
  else { r = 329.7 * Math.pow(t - 60, -0.1332); g = 288.12 * Math.pow(t - 60, -0.0755); b = 255; }
  const c = new THREE.Color(Math.min(255, Math.max(0, r)) / 255, Math.min(255, Math.max(0, g)) / 255,
                            Math.min(255, Math.max(0, b)) / 255);
  return c.convertSRGBToLinear();
}
const ENV_W = 2048, ENV_H = 1024;
let envTex = null, hdriTex = null;
function buildEnv() {
  const data = new Float32Array(ENV_W * ENV_H * 4);
  const sky = new THREE.Color(S.sky || '#cfd6e0'), ground = new THREE.Color(S.ground || '#3a3734');
  const L = S.lights.filter(l => l.on !== false).map(l => {
    const az = THREE.MathUtils.degToRad(l.az), el = THREE.MathUtils.degToRad(l.el);
    // light centre direction (Y up; az 0 = toward +Z = camera front, positive = to the right)
    const c = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
    const right = new THREE.Vector3(0, 1, 0).cross(c).normalize();
    if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
    const up = c.clone().cross(right).normalize();
    return { c, right, up, hw: Math.tan(THREE.MathUtils.degToRad(l.w / 2)), hh: Math.tan(THREE.MathUtils.degToRad(l.h / 2)),
             col: kelvin(l.k).multiplyScalar(l.int), soft: Math.max(0.02, l.soft), panes: l.panes };
  });
  const d = new THREE.Vector3();
  for (let y = 0; y < ENV_H; y++) {
    // three.js / path tracer equirect: v = 0 is straight down, u = atan2(z, x) / 2π + 0.5
    const v = (y + 0.5) / ENV_H, lat = (v - 0.5) * Math.PI;
    const sy = Math.sin(lat), sr = Math.cos(lat);
    // horizon gradient
    const t = THREE.MathUtils.smoothstep(sy, -0.25, 0.45);
    const br = sky.r * t + ground.r * (1 - t), bg = sky.g * t + ground.g * (1 - t), bb = sky.b * t + ground.b * (1 - t);
    for (let x = 0; x < ENV_W; x++) {
      const th = ((x + 0.5) / ENV_W - 0.5) * 2 * Math.PI;
      d.set(Math.cos(th) * sr, sy, Math.sin(th) * sr);
      let r = br * S.ambient, g = bg * S.ambient, b = bb * S.ambient;
      for (const l of L) {
        const dc = d.dot(l.c);
        if (dc <= 0.05) continue;
        const px = d.dot(l.right) / dc, py = d.dot(l.up) / dc;
        const ex = Math.abs(px) / l.hw, ey = Math.abs(py) / l.hh;
        if (ex > 1 + l.soft || ey > 1 + l.soft) continue;
        const s = l.soft;
        let f = (1 - THREE.MathUtils.smoothstep(ex, 1 - s * 0.5, 1 + s * 0.5)) *
                (1 - THREE.MathUtils.smoothstep(ey, 1 - s * 0.5, 1 + s * 0.5));
        // softbox hot centre falloff (diffusion fabric)
        f *= 0.82 + 0.18 * (1 - Math.min(1, Math.hypot(ex, ey) * 0.7));
        if (l.panes) { const gx = Math.abs(((px / l.hw) * 1.5 + 10) % 1 - 0.5), gy = Math.abs(((py / l.hh) * 1.5 + 10) % 1 - 0.5);
                       if (gx > 0.46 || gy > 0.46) f *= 0.05; }
        r += l.col.r * f; g += l.col.g * f; b += l.col.b * f;
      }
      const i = (y * ENV_W + x) * 4;
      data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 1;
    }
  }
  if (envTex) envTex.dispose();
  envTex = new THREE.DataTexture(data, ENV_W, ENV_H, THREE.RGBAFormat, THREE.FloatType);
  envTex.mapping = THREE.EquirectangularReflectionMapping;
  envTex.minFilter = THREE.LinearFilter; envTex.magFilter = THREE.LinearFilter;
  envTex.generateMipmaps = false;
  envTex.colorSpace = THREE.LinearSRGBColorSpace;
  envTex.flipY = false;
  envTex.needsUpdate = true;
}
async function loadHdri(name) {
  toast(`Fetching ${name}…`);
  const url = `https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/2k/${name}_2k.hdr`;
  const tex = await new HDRLoader().loadAsync(url);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  if (hdriTex) hdriTex.dispose();
  hdriTex = tex;
  toast('');
}
function applyEnvironment() {
  const tex = S.hdri && hdriTex ? hdriTex : envTex;
  scene.environment = tex;
  scene.environmentIntensity = S.envInt;
  const rot = THREE.MathUtils.degToRad(S.envRot);
  scene.environmentRotation.set(0, rot, 0);
  scene.backgroundRotation.set(0, rot, 0);
  scene.backgroundIntensity = S.envInt;
  scene.backgroundBlurriness = S.bgBlur;
  if (S.bg === 'env') scene.background = tex;
  else if (S.bg === 'transparent') scene.background = null;
  else scene.background = new THREE.Color(S.stageColor).multiplyScalar(S.bg === 'sweep' ? 0.9 : 0.75);
  updateKeyLight();
  pt.updateEnvironment();
}

// ------------------------------------------------------------------ stage
const stage = new THREE.Group(); scene.add(stage);
const stageMat = new THREE.MeshPhysicalMaterial({ color: S.stageColor, roughness: S.stageRough });
function sweepGeometry(floorDepth, radius, wall, width) {
  // profile in (z, y): floor from +floorDepth to 0, quarter circle up to wall
  const pts = [];
  pts.push(new THREE.Vector2(floorDepth, 0));
  for (let i = 0; i <= 24; i++) {
    const a = (i / 24) * Math.PI / 2;
    pts.push(new THREE.Vector2(-Math.sin(a) * radius, radius - Math.cos(a) * radius));
  }
  pts.push(new THREE.Vector2(-radius, radius + wall));
  const pos = [], idx = [], nseg = 2;
  for (let s = 0; s <= nseg; s++) for (const p of pts) pos.push(-width / 2 + width * s / nseg, p.y, p.x);
  const n = pts.length;
  for (let s = 0; s < nseg; s++) for (let i = 0; i < n - 1; i++) {
    const a = s * n + i, b = a + 1, c = a + n, d = c + 1;
    idx.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}
const sweep = new THREE.Mesh(sweepGeometry(900, 260, 700, 2400), stageMat);
sweep.receiveShadow = true;
const floor = new THREE.Mesh(new THREE.CircleGeometry(1500, 96).rotateX(-Math.PI / 2), stageMat);
floor.receiveShadow = true;
stage.add(sweep, floor);
// raster-only key light for preview shadows
const keyLight = new THREE.DirectionalLight(0xffffff, 2);
keyLight.castShadow = true; keyLight.shadow.mapSize.set(2048, 2048);
keyLight.shadow.radius = 8; keyLight.shadow.blurSamples = 16; keyLight.shadow.bias = -0.0004;
Object.assign(keyLight.shadow.camera, { left: -120, right: 120, top: 120, bottom: -120, near: 1, far: 1200 });
scene.add(keyLight, keyLight.target);
function updateKeyLight() {
  const l = S.lights.filter(l => l.on !== false).sort((a, b) => b.int * b.w * b.h - a.int * a.w * a.h)[0];
  if (!l) return;
  const az = THREE.MathUtils.degToRad(l.az + S.envRot), el = THREE.MathUtils.degToRad(Math.max(10, l.el));
  keyLight.position.set(center.x + Math.sin(az) * Math.cos(el) * 400, center.y + Math.sin(el) * 400,
                        center.z + Math.cos(az) * Math.cos(el) * 400);
  keyLight.target.position.copy(center);
  keyLight.intensity = 0.9 * S.envInt;
}

// ------------------------------------------------------------------ models
const model = new THREE.Group(); scene.add(model);
const groups = { top: new THREE.Group(), bottom: new THREE.Group(), key: new THREE.Group(),
                 pcb: new THREE.Group(), screws: new THREE.Group(), nuts: new THREE.Group() };
for (const g of Object.values(groups)) model.add(g);
const center = new THREE.Vector3(18.5, 4, 20);
let modelBox = new THREE.Box3(), tris = 0, floorY = 0;
const loader = new GLTFLoader();
const DEFAULT_MODEL = '/tools/render/assembly.glb';

// Surface textures for printed parts. One UV set in millimetres (walls: arc length around the part x
// height; flat tops/bottoms: a 45-degree planar projection), so each map picks its own scale through
// its texture transform and the layer-height slider only changes a repeat, not the geometry.
const LAYER_TILE = 64, U_TILE_MM = 32, SMUDGE_MM = 60, FLAT_SCALE = 0.5, SMUDGE_BASE = 0.85;
function mulberry32(a) {
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
// layer lines: 64 layers per tile, every layer with its own bead height, a slow wobble (Z-axis/
// extrusion drift) and a faint fast ripple, so no two layers are the same
const layerTex = (() => {
  const W = 512, RPL = 8, L = LAYER_TILE, H = L * RPL, rnd = mulberry32(7);
  const amp = [], waves = [];
  for (let i = 0; i < L; i++) {
    amp.push(0.78 + 0.4 * rnd() + (rnd() < 0.06 ? 0.3 : 0));          // the odd fat layer
    const w = [];
    for (let k = 0; k < 3; k++) w.push([1 + Math.floor(rnd() * 4), 0.035 * rnd() * (1 + (i % 7 === 0)), rnd() * 6.283]);
    w.push([20 + Math.floor(rnd() * 40), 0.008 * rnd(), rnd() * 6.283]);
    waves.push(w);
  }
  const off = new Float32Array(L * W);
  for (let i = 0; i < L; i++) for (let x = 0; x < W; x++) {
    let d = 0; for (const [k, a, ph] of waves[i]) d += a * Math.sin(6.283185 * k * x / W + ph);
    off[i * W + x] = d;
  }
  const h = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const li = Math.floor(y / RPL), f = (y % RPL + 0.5) / RPL;
    for (let x = 0; x < W; x++) {
      let best = 0;
      for (let j = -1; j <= 1; j++) {
        const l = (li + j + L) % L, q = 2 * (f - j - 0.5 - off[l * W + x]);
        const b = amp[l] * Math.sqrt(Math.max(0, 1 - q * q));
        if (b > best) best = b;
      }
      h[y * W + x] = best;
    }
  }
  const data = new Uint8Array(4 * W * H), du = (U_TILE_MM / W) / 0.2, dv = 1 / RPL;
  const cl = v => Math.max(-3.5, Math.min(3.5, v));
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const hu = h[y * W + (x + 1) % W] - h[y * W + (x + W - 1) % W];
    const hv = h[((y + 1) % H) * W + x] - h[((y + H - 1) % H) * W + x];
    const n = new THREE.Vector3(-0.25 * cl(hu / (2 * du)), -0.25 * cl(hv / (2 * dv)), 1).normalize();
    const o = (y * W + x) * 4;
    data[o] = (n.x * 0.5 + 0.5) * 255; data[o + 1] = (n.y * 0.5 + 0.5) * 255; data[o + 2] = (n.z * 0.5 + 0.5) * 255; data[o + 3] = 255;
  }
  const t = new THREE.DataTexture(data, W, H, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.needsUpdate = true;
  return t;
})();
function setLayerRepeat() { layerTex.repeat.set(1 / U_TILE_MM, 1 / (LAYER_TILE * S.layerH)); layerTex.updateMatrix(); }
// roughness variation (three reads .g as a multiplier on material.roughness): soft blotches, oily
// fingerprints (shinier), wipe streaks and fine scratches (rougher). strength 0 = uniform.
function makeSmudgeTex(strength) {
  const W = 512, rnd = mulberry32(11), g = new Float32Array(W * W);
  const lattice = (n, seed) => { const r = mulberry32(seed), a = new Float32Array(n * n); for (let i = 0; i < a.length; i++) a[i] = r(); return a; };
  const smooth = t => t * t * (3 - 2 * t);
  for (const [n, a, seed] of [[4, 0.5, 1], [9, 0.3, 2], [22, 0.15, 3], [60, 0.07, 4]]) {
    const lat = lattice(n, seed);
    for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
      const fx = x / W * n, fy = y / W * n, ix = Math.floor(fx), iy = Math.floor(fy), tx = smooth(fx - ix), ty = smooth(fy - iy);
      const v00 = lat[(iy % n) * n + ix % n], v10 = lat[(iy % n) * n + (ix + 1) % n];
      const v01 = lat[((iy + 1) % n) * n + ix % n], v11 = lat[((iy + 1) % n) * n + (ix + 1) % n];
      g[y * W + x] += a * ((v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty - 0.5);
    }
  }
  const oil = new Float32Array(W * W), scr = new Float32Array(W * W);
  const wrap = (x, y) => ((y % W + W) % W) * W + ((x % W + W) % W);
  for (let k = 0; k < 7; k++) {                       // fingerprints: elliptical ridge whorls, ~10-14 mm
    const cx = rnd() * W, cy = rnd() * W, r = 38 + rnd() * 22, ang = rnd() * 3.14, e = 0.62 + rnd() * 0.2;
    const ca = Math.cos(ang), sa = Math.sin(ang), dens = 0.6 + 0.4 * rnd();
    for (let y = -r * 1.3; y < r * 1.3; y++) for (let x = -r * 1.3; x < r * 1.3; x++) {
      const u = (x * ca + y * sa) * e, v = -x * sa + y * ca, d = Math.hypot(u, v) / r;
      if (d > 1.3) continue;
      const ridge = 0.5 + 0.5 * Math.cos(6.283 * (Math.hypot(u, v * 1.1) + 2 * Math.sin(u * 0.05)) / 3.9);
      const m = Math.exp(-Math.pow(d, 4) * 2.5) * dens;
      const i = wrap(Math.round(cx + x), Math.round(cy + y)); oil[i] = Math.max(oil[i], m * (0.35 + 0.65 * ridge));
    }
  }
  for (let k = 0; k < 4; k++) {                       // wipe streaks: long soft arcs
    let x = rnd() * W, y = rnd() * W, a = rnd() * 6.283; const len = 150 + rnd() * 200, wdt = 8 + rnd() * 10;
    for (let s = 0; s < len; s++) {
      a += (rnd() - 0.5) * 0.04; x += Math.cos(a); y += Math.sin(a);
      for (let o = -wdt; o <= wdt; o++) { const i = wrap(Math.round(x - Math.sin(a) * o), Math.round(y + Math.cos(a) * o));
        oil[i] = Math.max(oil[i], 0.35 * (1 - Math.abs(o) / wdt) * (0.6 + 0.4 * Math.sin(o * 1.7))); }
    }
  }
  for (let k = 0; k < 70; k++) {                      // hairline scratches
    let x = rnd() * W, y = rnd() * W; const a = rnd() * 6.283, len = 15 + rnd() * 110, str = 0.4 + 0.6 * rnd();
    for (let s = 0; s < len; s++) { x += Math.cos(a); y += Math.sin(a); const i = wrap(Math.round(x), Math.round(y)); scr[i] = Math.max(scr[i], str * Math.sin(Math.PI * s / len)); }
  }
  const data = new Uint8Array(4 * W * W);
  for (let i = 0; i < W * W; i++) {
    const v = SMUDGE_BASE + strength * (0.22 * g[i] - 0.4 * oil[i] + 0.15 * scr[i]);
    const b = Math.max(0, Math.min(1, v)) * 255;
    data[i * 4] = 255; data[i * 4 + 1] = b; data[i * 4 + 2] = 255; data[i * 4 + 3] = 255;
  }
  const t = new THREE.DataTexture(data, W, W, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.needsUpdate = true;
  t.repeat.set(1 / SMUDGE_MM, 1 / SMUDGE_MM); t.updateMatrix();
  return t;
}
let smudgeTex = makeSmudgeTex(S.smudge);
// Build the mm UV set + tangent frame. Each face picks wall or flat projection as a whole, and faces
// across the wrap seam (the Z-seam, at the back) get their own vertices, so no triangle stretches a
// texture across a projection change. Returns a (possibly) new geometry.
function addLayerFrame(geo) {
  if (geo.userData.layerFrame) return geo;
  if (!geo.index) geo = mergeVertices(geo, 1e-4);
  const P = geo.attributes.position, Nm = geo.attributes.normal, idx = geo.index.array;
  geo.computeBoundingBox();
  const bb = geo.boundingBox, cx = (bb.min.x + bb.max.x) / 2, cz = (bb.min.z + bb.max.z) / 2;
  const R = Math.max(1, (bb.max.x - bb.min.x + bb.max.z - bb.min.z) / Math.PI);
  const pos = [], nor = [], uv = [], tan = [], seen = new Map(), out = new Uint32Array(idx.length);
  const N = new THREE.Vector3(), T = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  const SQ = Math.SQRT1_2, ang = v => Math.atan2(P.getZ(v) - cz, P.getX(v) - cx);
  for (let f = 0; f < idx.length; f += 3) {
    const ny = (Nm.getY(idx[f]) + Nm.getY(idx[f + 1]) + Nm.getY(idx[f + 2])) / 3;
    const cls = Math.abs(ny) > 0.985 ? (ny > 0 ? 1 : 2) : 0;
    let wrap = 0;
    if (!cls) { const a0 = ang(idx[f]), a1 = ang(idx[f + 1]), a2 = ang(idx[f + 2]);
      if (Math.max(a0, a1, a2) - Math.min(a0, a1, a2) > Math.PI) wrap = 1; }
    for (let k = 0; k < 3; k++) {
      const v = idx[f + k], key = v * 6 + cls * 2 + wrap;
      let o = seen.get(key);
      if (o === undefined) {
        o = pos.length / 3; seen.set(key, o);
        const x = P.getX(v), y = P.getY(v), z = P.getZ(v);
        N.fromBufferAttribute(Nm, v);
        pos.push(x, y, z); nor.push(N.x, N.y, N.z);
        if (cls) {
          uv.push((x + z) * SQ * FLAT_SCALE, (x - z) * SQ * FLAT_SCALE);
          tan.push(SQ, 0, SQ, cls === 1 ? 1 : -1);
        } else {
          let a = ang(v); if (wrap && a < 0) a += 2 * Math.PI;
          uv.push(a * R, y);
          T.set(-(z - cz), 0, x - cx).addScaledVector(N, -N.dot(T.set(-(z - cz), 0, x - cx)));
          if (T.lengthSq() < 1e-8) T.set(1, 0, 0);
          T.normalize();
          B.copy(up).addScaledVector(N, -N.dot(up));
          const w = C.crossVectors(N, T).dot(B) >= 0 ? 1 : -1;
          tan.push(T.x, T.y, T.z, w);
        }
      }
      out[f + k] = o;
    }
  }
  const g2 = new THREE.BufferGeometry();
  g2.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g2.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g2.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g2.setAttribute('tangent', new THREE.Float32BufferAttribute(tan, 4));
  g2.setIndex(new THREE.BufferAttribute(out, 1));
  g2.userData.layerFrame = true;
  geo.dispose();
  return g2;
}

const MAT_PRESETS = {
  pla:     { name: 'Matte PLA', rough: 0.62, coat: 0, sheen: 0.15, trans: 0, metal: 0, layers: true },
  petg:    { name: 'Satin PETG', rough: 0.36, coat: 0.25, sheen: 0, trans: 0, metal: 0, layers: true },
  silk:    { name: 'Silk PLA', rough: 0.24, coat: 0.15, sheen: 0.6, trans: 0, metal: 0.12, layers: true, irid: 0.25 },
  soft:    { name: 'Soft touch', rough: 0.88, coat: 0, sheen: 0.55, trans: 0, metal: 0, layers: false },
  resin:   { name: 'SLA resin', rough: 0.2, coat: 0.55, sheen: 0, trans: 0, metal: 0, layers: false },
  ceramic: { name: 'Gloss ceramic', rough: 0.06, coat: 1, sheen: 0, trans: 0, metal: 0, layers: false },
  alu:     { name: 'Anodised aluminium', rough: 0.34, coat: 0, sheen: 0, trans: 0, metal: 1, layers: false },
  frost:   { name: 'Frosted', rough: 0.42, coat: 0, sheen: 0, trans: 0.92, metal: 0, layers: true },
  clear:   { name: 'Clear PETG', rough: 0.08, coat: 0.3, sheen: 0, trans: 1, metal: 0, layers: true },
};
const SWATCHES = ['#e9e4da', '#d9cfc2', '#cbbfb0', '#9ba88f', '#a9c4d8', '#e5541b', '#ff6a2b', '#d8b24a',
                  '#c43c3c', '#3b4a6b', '#2b2b2d', '#121212', '#f4f4f2'];
const caseMats = {};
function makeCaseMat(part) {
  const c = S.cases[part], P = MAT_PRESETS[c.preset] || MAT_PRESETS.pla;
  const m = caseMats[part] || new THREE.MeshPhysicalMaterial();
  m.color.set(c.color);
  const rough = c.rough ?? P.rough;
  m.roughnessMap = S.smudge > 0 ? smudgeTex : null;
  m.roughness = m.roughnessMap ? Math.min(1, rough / SMUDGE_BASE) : rough;
  m.metalness = P.metal;
  m.clearcoat = c.coat ?? P.coat; m.clearcoatRoughness = 0.12;
  m.sheen = c.sheen ?? P.sheen; m.sheenRoughness = 0.6; m.sheenColor.set(c.color).lerp(new THREE.Color(1, 1, 1), 0.5);
  m.transmission = c.trans ?? P.trans; m.thickness = 2.2; m.ior = 1.52;
  m.attenuationColor.set(c.color).lerp(new THREE.Color(1, 1, 1), 0.35); m.attenuationDistance = 24;
  m.iridescence = P.irid || 0; m.iridescenceIOR = 1.6; m.iridescenceThicknessMinimum = 180; m.iridescenceThicknessMaximum = 420;
  m.side = THREE.DoubleSide;
  const useLayers = S.layers && P.layers;
  setLayerRepeat();
  m.normalMap = useLayers ? layerTex : null;
  m.normalScale.set(S.layerAmp * 1.6, S.layerAmp * 1.6);
  m.needsUpdate = true;
  caseMats[part] = m;
  return m;
}

// PCB textures from the exported layer masks
const MASKS = {
  green: { name: 'Green', c: '#0d5a2c', rough: 0.3, silk: '#f2f2ee' },
  black: { name: 'Matte black', c: '#151515', rough: 0.58, silk: '#f2f2ee' },
  white: { name: 'White', c: '#ecebe6', rough: 0.36, silk: '#111111' },
  blue: { name: 'Blue', c: '#11397a', rough: 0.3, silk: '#f2f2ee' },
  purple: { name: 'Purple', c: '#3e1d63', rough: 0.3, silk: '#f2f2ee' },
  red: { name: 'Red', c: '#8c1a1a', rough: 0.3, silk: '#f2f2ee' },
  yellow: { name: 'Yellow', c: '#c9a227', rough: 0.32, silk: '#111111' },
};
const maskImgs = {};
const pcbMats = {};
async function loadMaskImage(name) {
  const img = new Image(); img.src = name; await img.decode();
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
  const x = c.getContext('2d'); x.drawImage(img, 0, 0);
  return x.getImageData(0, 0, img.width, img.height);
}
function composePcb(side) {
  const src = maskImgs[side]; if (!src) return null;
  const { width: W, height: H, data } = src, n = W * H;
  const M = MASKS[S.mask], mask = new THREE.Color(M.c), silk = new THREE.Color(S.silk === 'auto' ? M.silk : S.silk);
  const fin = S.finish === 'enig' ? new THREE.Color('#d6b06a') : new THREE.Color('#c9c9c6');
  const fr4 = new THREE.Color('#b9a77a');
  const alb = new ImageData(W, H), orm = new ImageData(W, H), nrm = new ImageData(W, H);
  const h = new Float32Array(n);
  const lerp = (a, b, t) => a + (b - a) * t;
  for (let i = 0; i < n; i++) {
    const cu = data[i * 4] / 255, op = data[i * 4 + 1] / 255, sk = data[i * 4 + 2] / 255;
    // solder mask over copper reads lighter; over bare laminate darker
    const k = 0.72 + 0.42 * cu;
    let r = mask.r * k, g = mask.g * k, b = mask.b * k;
    let rough = M.rough, metal = 0;
    // openings: copper finish where copper, laminate otherwise
    const fr = cu > 0.5 ? fin : fr4;
    r = lerp(r, fr.r, op); g = lerp(g, fr.g, op); b = lerp(b, fr.b, op);
    rough = lerp(rough, cu > 0.5 ? (S.finish === 'enig' ? 0.22 : 0.34) : 0.7, op);
    metal = lerp(0, cu > 0.5 ? 1 : 0, op);
    r = lerp(r, silk.r, sk); g = lerp(g, silk.g, sk); b = lerp(b, silk.b, sk);
    rough = lerp(rough, 0.72, sk); metal = lerp(metal, 0, sk);
    const c = new THREE.Color(r, g, b).convertLinearToSRGB();
    alb.data[i * 4] = c.r * 255; alb.data[i * 4 + 1] = c.g * 255; alb.data[i * 4 + 2] = c.b * 255; alb.data[i * 4 + 3] = 255;
    orm.data[i * 4] = 255; orm.data[i * 4 + 1] = rough * 255; orm.data[i * 4 + 2] = metal * 255; orm.data[i * 4 + 3] = 255;
    h[i] = 0.55 * cu * (1 - op) + 0.9 * sk - 0.6 * op;
  }
  // height -> tangent-space normal (35 µm copper under mask, 15 µm silk, mask step at openings)
  const s = S.relief * 2.5;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    const hx = h[y * W + Math.min(W - 1, x + 1)] - h[y * W + Math.max(0, x - 1)];
    const hy = h[Math.min(H - 1, y + 1) * W + x] - h[Math.max(0, y - 1) * W + x];
    let nx = -hx * s, ny = -hy * s, nz = 1; const L = Math.hypot(nx, ny, nz);
    nrm.data[i * 4] = (nx / L * 0.5 + 0.5) * 255; nrm.data[i * 4 + 1] = (ny / L * 0.5 + 0.5) * 255;
    nrm.data[i * 4 + 2] = (nz / L * 0.5 + 0.5) * 255; nrm.data[i * 4 + 3] = 255;
  }
  const tex = (im, srgb) => {
    const c = document.createElement('canvas'); c.width = W; c.height = H; c.getContext('2d').putImageData(im, 0, 0);
    const t = new THREE.CanvasTexture(c); t.flipY = false; t.anisotropy = 8;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; return t;
  };
  return { map: tex(alb, true), orm: tex(orm, false), normal: tex(nrm, false) };
}
function applyPcbMaterials() {
  for (const side of ['top', 'bottom']) {
    const m = pcbMats[side]; if (!m) continue;
    const t = composePcb(side); if (!t) continue;
    for (const k of ['map', 'roughnessMap', 'normalMap']) if (m[k]) m[k].dispose();
    m.map = t.map; m.roughnessMap = t.orm; m.metalnessMap = t.orm; m.normalMap = t.normal;
    m.roughness = 1; m.metalness = 1; m.color.set(0xffffff); m.normalScale.set(1, 1);
    m.needsUpdate = true;
  }
  if (pcbMats.edge) pcbMats.edge.color.set(new THREE.Color(MASKS[S.mask].c).lerp(new THREE.Color('#b9a77a'), 0.65));
}
const SCREWS = { steel: ['#c9c9c7', 0.24], black: ['#1b1b1d', 0.38], brass: ['#c9a25a', 0.26] };
const screwMat = new THREE.MeshPhysicalMaterial({ metalness: 1 });
function applyScrewMat() { const [c, r] = SCREWS[S.screw]; screwMat.color.set(c); screwMat.roughness = r; }

async function loadPcba() {
  const [gltf, top, bottom] = await Promise.all([
    loader.loadAsync('/tools/render/pcba.glb'), loadMaskImage('/tools/render/board-top.png'), loadMaskImage('/tools/render/board-bottom.png')]);
  maskImgs.top = top; maskImgs.bottom = bottom;
  const root = gltf.scene; root.scale.multiplyScalar(1000);      // metres -> mm
  root.traverse(o => {
    if (!o.isMesh) return;
    o.castShadow = o.receiveShadow = true;
    const m = o.material, kind = m.userData?.kind;
    if (m.name === 'pcb_top' || m.name === 'pcb_bottom' || m.name === 'pcb_edge') {
      const side = m.name.slice(4);
      pcbMats[side] = pcbMats[side] || new THREE.MeshPhysicalMaterial({ name: m.name, roughness: 0.6 });
      o.material = pcbMats[side];
      if (side === 'edge') o.material.roughness = 0.75;
      return;
    }
    const pm = new THREE.MeshPhysicalMaterial({ color: m.color, roughness: m.roughness, metalness: m.metalness, name: m.name });
    if (kind === 'gold') { pm.color.set('#e2b36a'); pm.roughness = 0.24; }
    if (kind === 'metal') { pm.roughness = 0.3; }
    if (kind === 'plastic_black') { pm.roughness = 0.46; pm.clearcoat = 0.15; }
    if (kind === 'plastic') { pm.roughness = 0.42; }
    o.material = pm;
  });
  groups.pcb.add(root);
  applyPcbMaterials();
}
// ------------------------------------------------------------------ fastener detail (ISO 4762 / ISO 4032)
// The designer exports placeholder screws (plain cylinder + extruded hex). Here each one is
// re-modelled from its measured position and size: knurled socket-head cap screw with a hex
// socket and drill-point bottom, helical ISO metric thread with a 45° tip chamfer, and a hex nut
// with 30° chamfer arcs and an internal thread. Every surface is one profile swept around the
// axis with an angle-dependent radius, so thread, knurl and hex all come out of one generator.
const ISO = {   // d: [pitch, head dk, head k, socket s, socket t, nut s, nut m]
  2: [0.4, 3.8, 2.0, 1.5, 1.0, 4.0, 1.6], 2.5: [0.45, 4.5, 2.5, 2.0, 1.1, 5.0, 2.0],
  3: [0.5, 5.5, 3.0, 2.5, 1.3, 5.5, 2.4], 4: [0.7, 7.0, 4.0, 3.0, 2.0, 7.0, 3.2],
};
const HW_N = 192;                                   // angular segments (multiple of 6 for hex corners)
const hexR = (th, s) => {                           // hex with a corner at θ = 0, across flats s
  const a = (((th * 180 / Math.PI) % 60) + 60) % 60 - 30;
  return (s / 2) / Math.cos(a * Math.PI / 180);
};
// ISO 68-1 basic profile over one pitch: crest flat p/8, root flat p/4, 60° flanks
function threadProfile(f) {
  f = ((f % 1) + 1) % 1;
  if (f < 0.125) return 1;
  if (f < 0.4375) return 1 - (f - 0.125) / 0.3125;
  if (f < 0.6875) return 0;
  return (f - 0.6875) / 0.3125;
}
// rings: each ring is n [r, y] pairs (θ = i/n·2π). Consecutive rings are stitched with outward
// normals when the (r, y) profile runs counter-clockwise around the material.
function sweepRings(rings, n, closed = false) {
  const R = closed ? [...rings, rings[0]] : rings;
  const pos = new Float32Array(R.length * n * 3), idx = [];
  R.forEach((ring, j) => {
    for (let i = 0; i < n; i++) {
      const th = i / n * 2 * Math.PI, [r, y] = ring[i];
      pos[(j * n + i) * 3] = r * Math.cos(th); pos[(j * n + i) * 3 + 1] = y; pos[(j * n + i) * 3 + 2] = r * Math.sin(th);
    }
  });
  for (let j = 0; j < R.length - 1; j++) for (let i = 0; i < n; i++) {
    const a = j * n + i, b = j * n + (i + 1) % n, c = (j + 1) * n + i, d = (j + 1) * n + (i + 1) % n;
    idx.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(idx);
  const flat = g.toNonIndexed(); g.dispose();
  // sharp at hex, flank and chamfer edges; then weld the shared vertices back (≈ 6x fewer)
  return mergeVertices(toCreasedNormals(flat, THREE.MathUtils.degToRad(38)), 1e-5);
}
const ring = (n, fn) => Array.from({ length: n }, (_, i) => fn(i / n * 2 * Math.PI));
// Socket-head cap screw, origin at the underside of the head, head toward +y, shank toward -y.
function capScrewGeometry(d, L, dk, k) {
  const [p, , , s, t] = ISO[d] || ISO[2];
  const n = HW_N, rMaj = d / 2, rMin = d / 2 - 0.5413 * p, R = dk / 2;   // H·5/8 thread depth
  const rings = [];
  const yTip = -L, ch = rMaj - rMin * 0.92;                     // 45° chamfer down to below the minor
  rings.push(ring(n, () => [0, yTip]));                         // tip centre
  rings.push(ring(n, () => [rMaj - ch, yTip]));
  const dy = p / 12;
  for (let y = yTip + 0.02; y <= -0.0001; y += dy) {     // first ring above the cap: no zero-area band
    const yy = Math.min(y, 0);
    rings.push(ring(n, th => {
      let r = rMin + (rMaj - rMin) * threadProfile(th / (2 * Math.PI) - yy / p);
      r = Math.min(r, rMaj - ch + (yy - yTip));                // tip chamfer
      const runout = THREE.MathUtils.smoothstep(yy, -0.6 * p, -0.05);   // thread fades into the head fillet
      return [r + (rMaj * 1.0 - r) * runout, yy];
    }));
  }
  // under-head fillet and bearing face
  for (let i = 0; i <= 4; i++) { const a = i / 4 * Math.PI / 2, rf = 0.1;
    rings.push(ring(n, () => [rMaj + rf - rf * Math.cos(a), rf - rf * Math.sin(a)])); }
  rings.push(ring(n, () => [R - 0.12, 0]));
  for (let i = 1; i <= 3; i++) { const a = i / 3 * Math.PI / 2;                       // bottom edge round
    rings.push(ring(n, () => [R - 0.12 + 0.12 * Math.sin(a), 0.12 - 0.12 * Math.cos(a)])); }
  // knurled side (DIN 912 style straight knurl), fading into the top round
  const N = 32, kn = Math.min(0.05, R * 0.025);
  const knurl = (th, f) => R - kn * f * (0.5 - 0.5 * Math.cos(N * th));
  for (const y of [0.18, k * 0.5, k - 0.3]) rings.push(ring(n, th => [knurl(th, 1), y]));
  for (let i = 1; i <= 5; i++) { const a = i / 5 * Math.PI / 2, rr = 0.3;              // top edge round
    rings.push(ring(n, th => [knurl(th, 1 - i / 5) - rr + rr * Math.cos(a), k - rr + rr * Math.sin(a)])); }
  // top face, socket countersink, hex walls, 118° drill-point bottom
  const rc = s / Math.sqrt(3);                                  // hex corner radius
  rings.push(ring(n, () => [rc * 1.12, k]));
  rings.push(ring(n, th => [hexR(th, s), k - 0.12]));
  rings.push(ring(n, th => [hexR(th, s), k - t]));
  rings.push(ring(n, th => [hexR(th, s) * 0.35, k - t - rc * 0.65 * Math.tan(THREE.MathUtils.degToRad(31))]));
  rings.push(ring(n, () => [0, k - t - rc * Math.tan(THREE.MathUtils.degToRad(31))]));
  return sweepRings(rings, n);
}
// ISO 4032 hex nut, origin at the bottom face centre, corner at θ = 0.
function hexNutGeometry(d, s, m) {
  const [p] = ISO[d] || ISO[2];
  const n = HW_N, rMaj = d / 2, rMin = d / 2 - 0.5413 * p;
  const rw = 0.94 * s / 2;                                      // bearing circle where the 30° chamfer starts
  const outer = (th, y) => Math.min(hexR(th, s), rw + Math.min(y, m - y) / Math.tan(Math.PI / 6));
  const rings = [];
  const cs = rMaj * 1.12;                                       // bore countersink
  rings.push(ring(n, () => [cs, 0]));
  rings.push(ring(n, th => [outer(th, 0), 0]));                 // bottom face
  const rows = 28;
  for (let j = 1; j < rows; j++) { const y = j / rows * m; rings.push(ring(n, th => [outer(th, y), y])); }
  rings.push(ring(n, th => [outer(th, m), m]));                 // top face edge
  rings.push(ring(n, () => [cs, m]));
  // internal thread, top to bottom (material is outside, so this runs downward)
  const dy = p / 12;
  for (let y = m - 0.12; y >= 0.12; y -= dy)
    rings.push(ring(n, th => [rMin + (rMaj - rMin) * (1 - threadProfile(th / (2 * Math.PI) - y / p + 0.5)) * 0.92 + 0.02, y]));
  return sweepRings(rings, n, true);
}
// Split a merged placeholder mesh into one cluster per fastener (they sit > 10 mm apart).
function clusterXZ(geo) {
  const p = geo.attributes.position, cl = [];
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    let c = cl.find(c => Math.hypot(c.sx / c.n - x, c.sz / c.n - z) < 5);
    if (!c) cl.push(c = { sx: 0, sz: 0, n: 0, v: [] });
    c.sx += x; c.sz += z; c.n++; c.v.push(x, y, z);
  }
  return cl.map(c => {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < c.v.length; i += 3) {
      x0 = Math.min(x0, c.v[i]); x1 = Math.max(x1, c.v[i]); y0 = Math.min(y0, c.v[i + 1]);
      y1 = Math.max(y1, c.v[i + 1]); z0 = Math.min(z0, c.v[i + 2]); z1 = Math.max(z1, c.v[i + 2]);
    }
    return { cx: (x0 + x1) / 2, cz: (z0 + z1) / 2, y0, y1, v: c.v };
  });
}
const snapD = d => [2, 2.5, 3, 4].reduce((a, b) => Math.abs(b - d) < Math.abs(a - d) ? b : a);
function detailScrews(geo) {
  const out = [];
  for (const c of clusterXZ(geo)) {
    const rs = [];
    for (let i = 0; i < c.v.length; i += 3) rs.push([Math.hypot(c.v[i] - c.cx, c.v[i + 2] - c.cz), c.v[i + 1]]);
    const R = Math.max(...rs.map(r => r[0]));
    const shank = rs.filter(r => r[0] < 0.7 * R), head = rs.filter(r => r[0] > 0.8 * R);
    if (!shank.length || !head.length) return null;
    const d = snapD(2 * Math.max(...shank.map(r => r[0])) / 0.98);
    const headUp = head.reduce((a, r) => a + r[1], 0) / head.length > shank.reduce((a, r) => a + r[1], 0) / shank.length;
    const yHead = headUp ? Math.min(...head.map(r => r[1])) : Math.max(...head.map(r => r[1]));
    const L = headUp ? yHead - c.y0 : c.y1 - yHead;
    const k = headUp ? c.y1 - yHead : yHead - c.y0;
    const g = capScrewGeometry(d, L, (ISO[d] || ISO[2])[1], k);   // ISO head Ø (the placeholder bevel adds 0.3)
    if (!headUp) g.rotateX(Math.PI);
    g.translate(c.cx, yHead, c.cz);
    out.push(g);
  }
  return out;
}
function detailNuts(geo) {
  const out = [];
  for (const c of clusterXZ(geo)) {
    let R = 0, thC = 0, rMinV = Infinity;
    for (let i = 0; i < c.v.length; i += 3) {
      const dx = c.v[i] - c.cx, dz = c.v[i + 2] - c.cz, r = Math.hypot(dx, dz);
      if (r > R) { R = r; thC = Math.atan2(dz, dx); }
      rMinV = Math.min(rMinV, r);
    }
    const d = snapD(2 * rMinV), iso = ISO[d] || ISO[2];
    const g = hexNutGeometry(d, iso[5], Math.min(iso[6], c.y1 - c.y0));
    g.rotateY(-thC);                       // put a corner where the placeholder had one
    g.translate(c.cx, c.y0, c.cz);
    out.push(g);
  }
  return out;
}
async function loadAssembly(src) {
  for (const k of ['top', 'bottom', 'key', 'screws', 'nuts']) groups[k].clear();
  let gltf;
  try { gltf = typeof src === 'string' ? await loader.loadAsync(src)
                                       : await loader.parseAsync(src, ''); }
  catch (e) {
    toast('Could not read that model. Drop an assembly GLB, or press Reset.', 9000);
    return false;
  }
  const root = gltf.scene; root.updateMatrixWorld(true);
  const pick = { case_top: 'top', case_bottom: 'bottom', key_cap: 'key', m2_screws: 'screws', m2_nuts: 'nuts' };
  const found = [];
  root.traverse(o => { if (o.isMesh) found.push(o); });
  for (const o of found) {
    const g = pick[o.name] || pick[o.parent?.name];
    if (!g) continue;                       // pcb_board / pcb_parts: replaced by the detailed PCBA
    let geo = o.geometry.clone().applyMatrix4(new THREE.Matrix4().makeScale(1000, 1000, 1000).multiply(o.matrixWorld));
    if (!geo.attributes.normal) geo.computeVertexNormals();
    // the designer exports unwelded triangles (3 vertices each); weld identical position+normal
    // pairs so the path tracer's buffers shrink ~6x (creased edges keep their split normals)
    for (const k of Object.keys(geo.attributes)) if (k !== 'position' && k !== 'normal') geo.deleteAttribute(k);
    if (!geo.index) geo = mergeVertices(geo, 1e-4);
    let mat, geos = [geo];
    if (g === 'top' || g === 'bottom' || g === 'key') { geo = addLayerFrame(geo); geos = [geo]; mat = makeCaseMat(g); }
    else {
      mat = screwMat;
      try { geos = (g === 'screws' ? detailScrews(geo) : detailNuts(geo)) || [geo]; }
      catch (e) { console.warn('fastener detail', e); geos = [geo]; }
    }
    for (const gg of geos) {
      const mesh = new THREE.Mesh(gg, mat); mesh.castShadow = mesh.receiveShadow = true;
      groups[g].add(mesh);
    }
  }
  return true;
}
function frameModel() {
  const saved = groups;
  modelBox.makeEmpty();
  model.traverse(o => { if (o.isMesh && o.visible) modelBox.expandByObject(o); });
  if (modelBox.isEmpty()) modelBox.set(new THREE.Vector3(0, 0, 0), new THREE.Vector3(37, 10, 41));
  modelBox.getCenter(center);
  floorY = modelBox.min.y;
  stage.position.set(center.x, floorY, center.z);
  tris = 0; model.traverse(o => { if (o.isMesh) tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3; });
}

// ------------------------------------------------------------------ explode + visibility
function applyAssembly() {
  const e = S.explode;
  groups.top.position.y = e * 34; groups.key.position.y = e * 46; groups.screws.position.y = e * 60;
  groups.pcb.position.y = e * 14; groups.nuts.position.y = -e * 10;
  groups.top.visible = $('vTop').checked; groups.bottom.visible = $('vBottom').checked;
  groups.key.visible = $('vKey').checked; groups.pcb.visible = $('vPcb').checked;
  groups.screws.visible = groups.nuts.visible = $('vHw').checked;
  stage.position.y = floorY - e * 10;
  sweep.visible = S.bg === 'sweep'; floor.visible = S.bg === 'floor';
}

// ------------------------------------------------------------------ camera presets
const CAMS = {
  hero: { name: 'Hero', az: -38, el: 24, f: 85, dist: 1.0 },
  low: { name: 'Low', az: -22, el: 7, f: 100, dist: 1.0 },
  front: { name: 'Front', az: 0, el: 4, f: 135, dist: 1.0 },
  top: { name: 'Top down', az: 0, el: 89, f: 85, dist: 1.0 },
  side: { name: 'Side', az: 90, el: 10, f: 100, dist: 1.0 },
  back: { name: 'Back', az: 150, el: 26, f: 85, dist: 1.0 },
  macro: { name: 'Macro', az: -18, el: 12, f: 180, dist: 0.48 },
  wide: { name: 'Wide', az: -45, el: 32, f: 28, dist: 1.0 },
};
let lastCam = 'hero';
function setCam(key) {
  const C = CAMS[key]; lastCam = key; S.focal = C.f; camera.setFocalLength(C.f);
  // distance that fits the visible (possibly exploded) model in the frame
  applyAssembly(); model.updateMatrixWorld(true);
  const box = new THREE.Box3();
  model.traverse(o => { if (o.isMesh && o.visible && o.parent.visible) box.expandByObject(o); });
  if (box.isEmpty()) box.copy(modelBox);
  const sph = box.getBoundingSphere(new THREE.Sphere()), r = sph.radius || 40;
  const fov = THREE.MathUtils.degToRad(camera.getEffectiveFOV());
  const hfov = 2 * Math.atan(Math.tan(fov / 2) * camera.aspect);   // portrait frames are width-limited
  const fit = Math.min(fov, hfov);
  const dist = (r * (camera.aspect < 1 ? 0.9 : 0.78) / Math.sin(fit / 2)) * C.dist;
  const az = THREE.MathUtils.degToRad(C.az), el = THREE.MathUtils.degToRad(C.el);
  const tgt = sph.center.clone();
  if (key === 'macro') tgt.set(center.x - 8, floorY + 6, modelBox.max.z - 4);
  controls.target.copy(tgt);
  camera.position.set(tgt.x + Math.sin(az) * Math.cos(el) * dist, tgt.y + Math.sin(el) * dist,
                      tgt.z + Math.cos(az) * Math.cos(el) * dist);
  if (key === 'top') camera.up.set(0, 0, -1); else camera.up.set(0, 1, 0);
  camera.lookAt(tgt);
  S.focusDist = camera.position.distanceTo(tgt);
  syncUI(); applyCamera();
}
const F_MIN = 1.4, F_MAX = 32;
const fstopOf = t => F_MIN * Math.pow(F_MAX / F_MIN, t);
function applyCamera() {
  camera.setFocalLength(S.focal);
  // both tracers scale the aperture by 1e-3 (they assume metres); this scene is in mm
  camera.fStop = (S.dof ? fstopOf(S.fstopT) : 1e9) * 1e-3;
  camera.focusDistance = S.focusDist;
  camera.apertureBlades = S.blades; camera.apertureRotation = 0.3;
  camera.updateProjectionMatrix();
  pt.updateCamera();
}

// ------------------------------------------------------------------ sizing (viewport letterboxed to output aspect)
// "css": trace one sample per CSS pixel (1/4 of the Retina pixels) and upscale (FSR on WebGPU)
const viewScale = () => S.scale * (S.res === 'css' ? 1 / DPR : 1);
function aspectValue() { const [a, b] = S.aspect.split(':').map(Number); return a / b; }
let renderingFinal = false;
function resize() {
  if (renderingFinal) return;
  // never clear the canvas while stopped (it holds the path traced frame); apply on resume
  if (S.paused) { pendingResize = true; return; }
  renderer.domElement.style.width = ''; renderer.domElement.style.height = '';
  const r = view.getBoundingClientRect(), pad = 24, foot = 64, A = aspectValue();
  let w = r.width - pad * 2, h = r.height - pad - foot;
  if (w / h > A) w = h * A; else h = w / A;
  renderer.setPixelRatio(DPR);
  renderer.setSize(Math.floor(w), Math.floor(h));
  camera.aspect = A; camera.updateProjectionMatrix();
  pt.renderScale = viewScale();
  pt.updateCamera();
}
new ResizeObserver(resize).observe(view);

// ------------------------------------------------------------------ scene sync
let sceneDirty = true, matDirty = false, xformDirty = false;
async function rebuildPT() {
  applyAssembly();
  scene.updateMatrixWorld(true);
  keyLight.visible = false;           // path tracer: environment only
  pt.setScene(scene, camera);          // sync BVH build (workers can't load cross-origin)
  keyLight.visible = true;
  sceneDirty = false; matDirty = false;
}
function markScene() { sceneDirty = true; }
function markXform() { if (GPU) xformDirty = true; else sceneDirty = true; }
function markMat() { matDirty = true; }

// ------------------------------------------------------------------ render loop
let t0 = performance.now(), building = false;
// Stop = freeze: no more samples, the canvas keeps the last path traced frame (nothing is drawn
// over it), the camera is locked, and setting changes are applied when rendering resumes.
let pausedAt = 0, pausedTime = 0;
function setPaused(v) {
  S.paused = v;
  if (GPU) pt.pause = v;
  controls.enabled = !v;
  const b = $('stopBtn');
  b.textContent = v ? 'Resume' : 'Pause'; b.setAttribute('aria-pressed', String(v));
  if (v) { pausedAt = samplesNow(); pausedTime = (performance.now() - t0) / 1000; }
  else {
    t0 = performance.now();
    if (pendingResize) { pendingResize = false; resize(); }
  }
}
function hud() {
  const s = samplesNow(), ms = performance.now() - t0, max = viewSamples();
  if (S.paused) {
    const changed = sceneDirty || matDirty || xformDirty || pendingResize || samplesNow() < pausedAt;
    $('hud').innerHTML = `<b>Paused</b> · ${Math.floor(pausedAt)} spp, ${pausedTime.toFixed(1)} s · Space resumes\nCamera held${changed ? ' · changes apply on resume' : ''}`;
    $('bar').firstElementChild.style.width = '0';
    return;
  }
  const w = renderer.domElement.width, h = renderer.domElement.height;
  $('hud').innerHTML = S.mode === 'pt'
    ? `<b>${Math.floor(s)}</b> / ${max} spp   ${(ms / 1000).toFixed(1)} s   ${GPU ? (ptStage === 'denoising' ? 'OIDN…' : ptStage) : ''}\n${Math.round(w * viewScale())}×${Math.round(h * viewScale())} → ${w}×${h}   ${(tris / 1000).toFixed(0)}k tris   ${GPU ? 'WebGPU' : 'WebGL'}\nf/${fstopOf(S.fstopT).toFixed(1)}  ${S.focal} mm  focus ${S.focusDist.toFixed(0)} mm`
    : `Preview (raster)\n${w}×${h}   ${(tris / 1000).toFixed(0)}k tris`;
  $('bar').firstElementChild.style.width = S.mode === 'pt' ? Math.min(100, s / max * 100) + '%' : '0';
}
async function frame() {
  requestAnimationFrame(frame);
  if (renderingFinal) return;
  if (S.paused) { hud(); return; }     // frozen: draw nothing, the canvas keeps the last frame
  if ($('turn').checked) { controls.autoRotate = true; controls.autoRotateSpeed = 0.8; } else controls.autoRotate = false;
  if (controls.update()) { pt.updateCamera(); t0 = performance.now(); }
  if (S.mode === 'raster') {
    keyLight.visible = true;
    renderer.toneMapping = toneOf(); renderer.toneMappingExposure = Math.pow(2, S.exposure);
    renderer.render(scene, camera);
    hud(); return;
  }
  if (building) return;
  if (sceneDirty) { building = true; try { await rebuildPT(); } finally { building = false; } t0 = performance.now(); }
  if (matDirty) { pt.updateMaterials(); matDirty = false; t0 = performance.now(); }
  if (xformDirty) { scene.updateMatrixWorld(true); pt.updateTransforms(); xformDirty = false; t0 = performance.now(); }
  keyLight.visible = false;
  if (GPU) pt.renderSample();          // stops by itself at maxSamples, then OIDN runs
  else {
    denoiseNow = S.denoise;
    if (pt.samples < S.maxSamples) pt.renderSample();
    else pt.renderToCanvasCallback(pt.target, renderer, { material: { opacity: 1 } });
  }
  hud();
}
function toneOf() {
  return { agx: THREE.AgXToneMapping, neutral: THREE.NeutralToneMapping, aces: THREE.ACESFilmicToneMapping }[S.tone];
}
function applyFilm() {
  renderer.toneMapping = toneOf();
  renderer.toneMappingExposure = Math.pow(2, S.exposure);
  if (GPU) {
    pt.maxBounces = S.bounces; pt.filterGlossyFactor = S.glossy; pt.targetFrameTime = S.frameMs;
  } else {
    displayMat.needsUpdate = true; denoiseQuad.material.needsUpdate = true;
    pt.bounces = S.bounces; pt.transmissiveBounces = S.tbounces; pt.filterGlossyFactor = S.glossy;
  }
  pt.renderScale = viewScale();
  pt.reset();
}

// ------------------------------------------------------------------ fixed-size render sessions (final PNG, benchmark)
async function withFixedSize(w, h, fn) {
  renderingFinal = true;
  if (GPU) pt.pause = false;
  const css = renderer.getSize(new THREE.Vector2());
  renderer.setPixelRatio(1);
  renderer.setSize(w, h, false);
  renderer.domElement.style.width = css.x + 'px'; renderer.domElement.style.height = css.y + 'px';
  pt.renderScale = 1;
  if (GPU) { pt.setUpscaler(null); pt.dynamicLowRes = false; }
  if (sceneDirty) await rebuildPT();
  if (matDirty) { pt.updateMaterials(); matDirty = false; }
  if (xformDirty) { scene.updateMatrixWorld(true); pt.updateTransforms(); xformDirty = false; }
  keyLight.visible = false;
  pt.updateCamera();
  try { return await fn(); }
  finally {
    if (GPU) { pt.dynamicLowRes = true; pt.targetFrameTime = S.frameMs; await applyGpuExtras(); }
    else pt.tiles.set(1, 1);
    renderingFinal = false;
    if (GPU) pt.pause = S.paused;
    if (S.paused) pendingResize = true;   // stopped: leave the finished render on the canvas until resume
    else { renderer.domElement.style.width = ''; renderer.domElement.style.height = ''; resize(); }
  }
}
const nextFrame = () => new Promise(r => requestAnimationFrame(r));
async function finalRender() {
  const scale = Number(outScale), spp = Number(outSpp), useDenoise = $('outDenoise').checked;
  const A = aspectValue(), long = Math.round(1920 * scale);
  const w = A >= 1 ? long : Math.round(long * A), h = A >= 1 ? Math.round(long / A) : long;
  $('renderBtn').disabled = true; $('outProgress').hidden = false;
  cancelFinal = false;
  const onKey = e => { if (e.key === 'Escape') cancelFinal = true; };
  const sb = $('stopBtn'), sbText = sb.textContent;
  sb.textContent = 'Stop render'; sb.setAttribute('aria-pressed', 'true');
  window.addEventListener('keydown', onKey);
  const start = performance.now();
  let blob, doneSpp = 0;
  await withFixedSize(w, h, async () => {
    let tiles = 1;
    if (GPU) {
      pt.maxSamples = spp;
      pt.setDenoiser(useDenoise ? await getDenoiser() : null);
      pt.targetFrameTime = 80;          // throughput over interactivity while the final renders
      ptSamples = 0; pt.reset();
    } else {
      tiles = w * h > 6e6 ? 3 : w * h > 2.5e6 ? 2 : 1;
      pt.tiles.set(tiles, tiles);
      denoiseNow = useDenoise;
    }
    for (;;) {
      await nextFrame();
      if (GPU) pt.renderSample(); else for (let i = 0; i < tiles * tiles; i++) pt.renderSample();
      const s = samplesNow();
      const done = GPU ? pt.complete : s >= spp;
      $('bar').firstElementChild.style.width = $('outProgress').firstElementChild.style.width = Math.min(100, s / spp * 100) + '%';
      const el = (performance.now() - start) / 1000, eta = s > 0 ? el / s * (spp - s) : 0;
      $('hud').innerHTML = `<b>Rendering</b> ${w}×${h}  ${GPU ? 'WebGPU' : 'WebGL'}${useDenoise ? (GPU ? ' + OIDN' : ' + denoise') : ''}\n<b>${Math.floor(s)}</b> / ${spp} spp   ${el.toFixed(0)} s   ~${Math.max(0, eta).toFixed(0)} s left ${GPU && ptStage === 'denoising' ? '(denoising)' : ''}\nEsc or Stop render saves what is there`;
      if (done || cancelFinal) {
        if (!GPU) pt.renderToCanvasCallback(pt.target, renderer, { material: { opacity: 1 } });
        doneSpp = Math.floor(s);
        // grab the canvas in the same task as the draw (WebGPU canvases are not preserved)
        blob = await new Promise(r => renderer.domElement.toBlob(r, 'image/png'));
        break;
      }
    }
  });
  window.removeEventListener('keydown', onKey);
  sb.textContent = sbText; sb.setAttribute('aria-pressed', String(S.paused));
  $('renderBtn').disabled = false; $('outProgress').hidden = true;
  const a = document.createElement('a');
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  a.href = URL.createObjectURL(blob); a.download = `lovelace-as-008-${stamp}-${w}x${h}.png`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast(`Saved ${w}×${h}, ${doneSpp} spp, ${((performance.now() - start) / 1000).toFixed(0)} s`, 5000);
}
// Throughput at a fixed 1280×720 with no denoiser / upscaler: samples per pixel per second and
// megapixel-samples per second, comparable across backends and machines.
async function bench(sec = 8, w = 1280, h = 720, frameMs = 33) {
  return withFixedSize(w, h, async () => {
    if (GPU) { pt.setDenoiser(null); pt.maxSamples = 0; pt.targetFrameTime = frameMs; ptSamples = 0; pt.reset(); }
    else { denoiseNow = false; pt.tiles.set(1, 1); pt.reset(); }
    const tc = performance.now();
    // wait out BVH upload / kernel compile and the first samples
    while (performance.now() - tc < 60000) {
      await nextFrame(); pt.renderSample();
      if (GPU ? (ptStage === 'rendering' && (await pt.getSampleCountsAsync()).avg >= 2) : pt.samples >= 2) break;
    }
    const s0 = GPU ? (await pt.getSampleCountsAsync()).avg : pt.samples;
    const t0b = performance.now(); let frames = 0;
    while (performance.now() - t0b < sec * 1000) { await nextFrame(); pt.renderSample(); frames++; }
    const s1 = GPU ? (await pt.getSampleCountsAsync()).avg : pt.samples;
    const dt = (performance.now() - t0b) / 1000, spp = s1 - s0;
    return { backend: GPU ? 'webgpu' : 'webgl', w, h, sec: +dt.toFixed(2), spp: +spp.toFixed(1),
             sppPerSec: +(spp / dt).toFixed(2), mpixSamplesPerSec: +(w * h * spp / dt / 1e6).toFixed(1),
             fps: +(frames / dt).toFixed(1), compileSec: +((t0b - tc) / 1000).toFixed(1) };
  });
}
window.__studio = { S, pt, scene, camera, controls, renderer, finalRender, setCam, bench, applyCamera, syncUI, get GPU() { return GPU; }, samplesNow };

// ------------------------------------------------------------------ UI
let toastTimer;
function toast(msg, ms = 2500) {
  const el = $('toast'); clearTimeout(toastTimer);
  if (!msg) { el.classList.remove('show'); return; }
  el.textContent = msg; el.classList.add('show');
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}
const press = (host, on) => { for (const b of host.children) if (b.dataset) b.setAttribute('aria-pressed', String(on(b))); };
function seg(id, key, cb) {
  const el = $(id);
  const set = v => { for (const b of el.children) if (b.dataset.v !== undefined) b.setAttribute('aria-pressed', String(b.dataset.v === v)); };
  el.addEventListener('click', e => { const b = e.target.closest('button[data-v]'); if (!b) return;
    set(b.dataset.v); cb(b.dataset.v); save(); });
  if (key) set(S[key]);
  return set;
}
function range(id, key, fmt, cb) {
  const el = $(id), out = el.parentElement.querySelector('output');
  const show = () => { if (out) out.textContent = fmt ? fmt(Number(el.value)) : el.value; UI.fill(el); };
  if (key && S[key] !== undefined) el.value = S[key];
  show();
  el.addEventListener('input', () => { if (key) S[key] = Number(el.value); show(); cb && cb(Number(el.value)); save(); });
  return { el, show };
}
const ui = {};
function syncUI() {
  if (ui.focusDist) ui.focusDist.el.max = Math.max(800, Math.ceil(S.focusDist * 1.5));
  for (const [k, r] of Object.entries(ui)) if (S[k] !== undefined && r.el) { r.el.value = S[k]; r.show(); }
  for (const [id, k] of [['bgSeg', 'bg'], ['toneSeg', 'tone'], ['resSeg', 'res'], ['aspectSeg', 'aspect'], ['modeSeg', 'mode'], ['partSeg', 'part']]) press($(id), b => b.dataset.v === S[k]);
}
seg('modeSeg', 'mode', v => { S.mode = v; t0 = performance.now(); if (v === 'pt') pt.reset(); });
seg('backendSeg', null, v => { S.backend = v; save(); const q = new URLSearchParams(location.search); q.set('backend', v); location.search = q.toString(); })(GPU ? 'webgpu' : 'webgl');
seg('aspectSeg', 'aspect', v => { S.aspect = v; resize(); });
ui.focal = range('focal', 'focal', v => v + ' mm', () => applyCamera());
$('dof').checked = S.dof; $('dof').onchange = e => { S.dof = e.target.checked; applyCamera(); save(); };
ui.fstopT = range('fstop', 'fstopT', v => 'f/' + fstopOf(v).toFixed(1), () => applyCamera());
ui.focusDist = range('focusDist', 'focusDist', v => v.toFixed(0) + ' mm', () => applyCamera());
ui.blades = range('blades', 'blades', v => v ? v : 'round', () => applyCamera());
for (const [k, C] of Object.entries(CAMS)) {
  const b = document.createElement('button'); b.type = 'button'; b.textContent = C.name; b.dataset.k = k;
  b.onclick = () => { setCam(k); press($('camPresets'), x => x.dataset.k === k); }; $('camPresets').appendChild(b);
}
// lights
function lightsUI() {
  const host = $('lights'); host.innerHTML = '';
  S.lights.forEach((l, i) => {
    const d = document.createElement('details'); d.className = 'light';
    d.innerHTML = `<summary><span class="name"></span><span class="meta">${l.int}</span><label class="switch" title="On"><input type="checkbox" ${l.on === false ? '' : 'checked'} aria-label="On"></label><button type="button" class="mini quiet" title="Remove">Remove</button></summary><div class="body"></div>`;
    d.querySelector('.name').textContent = l.name;
    const fields = [['az', 'Azimuth', -180, 180, 1, '°'], ['el', 'Elevation', -10, 90, 1, '°'], ['w', 'Width', 1, 150, 1, '°'], ['h', 'Height', 1, 150, 1, '°'],
                    ['int', 'Intensity', 0, 60, 0.1, ''], ['k', 'Colour temperature', 2000, 12000, 100, ' K'], ['soft', 'Edge softness', 0.02, 1, 0.01, '']];
    for (const [k, lab, mn, mx, st, unit] of fields) {
      const r = document.createElement('div'); r.className = 'field';
      const max = k === 'int' && l.int > mx ? Math.ceil(l.int * 1.5) : mx;
      r.innerHTML = `<label class="row"><span>${lab}</span><output>${l[k]}${unit}</output></label><input type="range" min="${mn}" max="${max}" step="${st}" value="${l[k]}">`;
      const inp = r.querySelector('input'), out = r.querySelector('output');
      UI.fill(inp);
      inp.oninput = () => { l[k] = Number(inp.value); out.textContent = inp.value + unit; if (k === 'int') d.querySelector('.meta').textContent = inp.value; envDirty(); };
      d.querySelector('.body').appendChild(r);
    }
    const sw = d.querySelector('summary input'), rm = d.querySelector('summary button');
    for (const el of [sw.parentElement, rm]) el.addEventListener('click', e => e.stopPropagation());
    sw.onchange = e => { l.on = e.target.checked; envDirty(); };
    rm.onclick = e => { e.preventDefault(); S.lights.splice(i, 1); lightsUI(); envDirty(); };
    host.appendChild(d);
  });
}
let envTimer;
function envDirty() {
  clearTimeout(envTimer);
  envTimer = setTimeout(() => { buildEnv(); applyEnvironment(); save(); }, 60);
}
$('addLight').onclick = () => { S.lights.push({ name: 'Softbox ' + (S.lights.length + 1), az: 30, el: 30, w: 30, h: 30, int: 6, k: 5600, soft: 0.4 }); lightsUI(); envDirty(); };
for (const [k, R] of Object.entries(RIGS)) {
  const b = document.createElement('button'); b.type = 'button'; b.textContent = R.name; b.dataset.k = k;
  b.onclick = () => { applyRigState(k); S.hdri = ''; $('hdri').value = ''; ui.ambient.el.value = S.ambient; ui.ambient.show(); lightsUI(); envDirty();
    press($('rigPresets'), c => c.dataset.k === k); };
  $('rigPresets').appendChild(b);
}
press($('rigPresets'), c => c.dataset.k === S.rig);
ui.envRot = range('envRot', 'envRot', v => v + '°', () => applyEnvironment());
ui.envInt = range('envInt', 'envInt', v => v.toFixed(2) + '×', () => applyEnvironment());
ui.ambient = range('ambient', 'ambient', v => v.toFixed(3), () => envDirty());
$('hdri').value = S.hdri;
$('hdri').onchange = async e => {
  S.hdri = e.target.value; save();
  press($('rigPresets'), () => false);   // an environment map replaces the rig
  if (S.hdri) { try { await loadHdri(S.hdri); } catch (err) { toast('Could not fetch that environment: ' + err.message, 5000); S.hdri = ''; } }
  applyEnvironment();
};
// case materials
function currentParts() { return S.part === 'all' ? ['top', 'bottom', 'key'] : [S.part]; }
function caseUI() {
  const c = S.cases[S.part === 'all' ? 'top' : S.part], P = MAT_PRESETS[c.preset];
  $('caseColor').value = c.color;
  for (const [id, k, d] of [['caseRough', 'rough', P.rough], ['caseCoat', 'coat', P.coat], ['caseSheen', 'sheen', P.sheen], ['caseTrans', 'trans', P.trans]]) {
    $(id).value = c[k] ?? d; $(id).parentElement.querySelector('output').textContent = Number($(id).value).toFixed(2); UI.fill($(id));
  }
  $('caseColorHex').textContent = c.color;
  press($('matPresets'), b => b.dataset.k === c.preset);
  press($('swatches'), b => b.dataset.c === c.color);
}
function caseChanged() { for (const p of ['top', 'bottom', 'key']) makeCaseMat(p); markMat(); save(); }
seg('partSeg', 'part', v => { S.part = v; caseUI(); });
for (const [k, P] of Object.entries(MAT_PRESETS)) {
  const b = document.createElement('button'); b.type = 'button'; b.textContent = P.name; b.dataset.k = k;
  b.onclick = () => { for (const p of currentParts()) S.cases[p] = { preset: k, color: S.cases[p].color }; caseUI(); caseChanged(); };
  $('matPresets').appendChild(b);
}
for (const c of SWATCHES) {
  const b = document.createElement('button'); b.type = 'button'; b.className = 'sw'; b.style.background = c; b.dataset.c = c; b.title = c; b.setAttribute('aria-label', c);
  b.onclick = () => { for (const p of currentParts()) S.cases[p].color = c; caseUI(); caseChanged(); };
  $('swatches').appendChild(b);
}
$('caseColor').oninput = e => { for (const p of currentParts()) S.cases[p].color = e.target.value; caseUI(); caseChanged(); };
for (const [id, k] of [['caseRough', 'rough'], ['caseCoat', 'coat'], ['caseSheen', 'sheen'], ['caseTrans', 'trans']])
  $(id).oninput = e => { for (const p of currentParts()) S.cases[p][k] = Number(e.target.value);
    $(id).parentElement.querySelector('output').textContent = Number(e.target.value).toFixed(2); caseChanged(); };
$('layers').checked = S.layers;
$('layers').onchange = e => { S.layers = e.target.checked; caseChanged(); };
ui.layerH = range('layerH', 'layerH', v => v.toFixed(2) + ' mm', () => caseChanged());
let smudgeTimer = 0;
ui.smudge = range('smudge', 'smudge', v => v.toFixed(2), () => {
  clearTimeout(smudgeTimer);
  smudgeTimer = setTimeout(() => { const old = smudgeTex; smudgeTex = makeSmudgeTex(S.smudge); caseChanged(); old.dispose(); }, 180);
});
ui.layerAmp = range('layerAmp', 'layerAmp', v => v.toFixed(2), () => caseChanged());
// pcb
for (const [k, M] of Object.entries(MASKS)) {
  const b = document.createElement('button'); b.type = 'button'; b.className = 'sw'; b.style.background = M.c; b.title = M.name; b.dataset.k = k; b.setAttribute('aria-label', M.name);
  b.onclick = () => { S.mask = k; press($('maskSw'), c => c.dataset.k === k); applyPcbMaterials(); markMat(); save(); };
  $('maskSw').appendChild(b);
}
press($('maskSw'), c => c.dataset.k === S.mask);
seg('silkSeg', 'silk', v => { S.silk = v; applyPcbMaterials(); markMat(); });
seg('finishSeg', 'finish', v => { S.finish = v; applyPcbMaterials(); markMat(); });
let reliefTimer;
ui.relief = range('pcbRelief', 'relief', v => v.toFixed(2), () => { clearTimeout(reliefTimer); reliefTimer = setTimeout(() => { applyPcbMaterials(); markMat(); }, 150); });
seg('screwSeg', 'screw', v => { S.screw = v; applyScrewMat(); markMat(); });
// assembly / stage
ui.explode = range('explode', 'explode', v => (v * 100).toFixed(0) + '%', () => { applyAssembly(); markXform(); });
ui.explode.el.addEventListener('change', () => { if (lastCam) setCam(lastCam); });
for (const id of ['vTop', 'vBottom', 'vKey', 'vPcb', 'vHw']) $(id).onchange = () => { applyAssembly(); markScene(); };
seg('bgSeg', 'bg', v => { S.bg = v; applyAssembly(); applyEnvironment(); markScene(); });
$('stageColor').value = S.stageColor; $('stageColorHex').textContent = S.stageColor;
$('stageColor').oninput = e => { S.stageColor = e.target.value; stageMat.color.set(S.stageColor);
  $('stageColorHex').textContent = S.stageColor; applyEnvironment(); markMat(); save(); };
ui.stageRough = range('stageRough', 'stageRough', v => v.toFixed(2), v => { stageMat.roughness = v; markMat(); });
ui.bgBlur = range('bgBlur', 'bgBlur', v => v.toFixed(2), () => applyEnvironment());
// film / engine
seg('toneSeg', 'tone', v => { S.tone = v; applyFilm(); });
ui.exposure = range('exposure', 'exposure', v => (v > 0 ? '+' : '') + v.toFixed(2) + ' EV', () => applyFilm());
ui.bounces = range('bounces', 'bounces', null, () => applyFilm());
ui.tbounces = range('tbounces', 'tbounces', null, () => applyFilm());
ui.scale = range('scale', 'scale', v => v.toFixed(2) + '×', () => applyFilm());
ui.glossy = range('glossy', 'glossy', v => v.toFixed(2), () => applyFilm());
if (GPU) {
  $('denoiseLabel').textContent = 'OIDN denoise when the samples are in';
  $('denoise').checked = S.oidn;
  $('denoise').onchange = async e => { S.oidn = e.target.checked; save(); await applyGpuExtras(); };
  ui.gpuSamples = range('maxSamples', 'gpuSamples', null, v => { pt.maxSamples = v; });
  $('tbounces').closest('.field').hidden = true;
} else {
  $('denoise').checked = S.denoise; $('denoise').onchange = e => { S.denoise = e.target.checked; save(); };
  ui.maxSamples = range('maxSamples', 'maxSamples', null, () => { });
  $('frameMs').closest('.field').hidden = true;
}
ui.frameMs = range('frameMs', 'frameMs', v => v + ' ms', () => { if (GPU) pt.targetFrameTime = S.frameMs; });
seg('resSeg', 'res', async v => { S.res = v; save(); await applyGpuExtras(); resize(); });
$('benchBtn').onclick = async () => {
  $('benchBtn').disabled = true; $('benchOut').textContent = 'Measuring… keep this tab in front';
  try {
    const r = await bench();
    $('benchOut').textContent = `${r.backend} ${r.w}×${r.h}: ${r.sppPerSec} spp/s · ${r.mpixSamplesPerSec} Mpx·spp/s · ${r.fps} fps (warm-up ${r.compileSec} s)`;
    console.log('bench', r);
  } catch (err) { $('benchOut').textContent = 'Failed: ' + err.message; }
  $('benchBtn').disabled = false;
};
// focus picking
let picking = false;
const ray = new THREE.Raycaster();
function setPicking(v) { picking = v; $('focusHint').hidden = !v; $('focusBtn').setAttribute('aria-pressed', String(v)); }
$('focusBtn').onclick = () => setPicking(!picking);
$('stopBtn').onclick = () => { if (renderingFinal) cancelFinal = true; else setPaused(!S.paused); };
window.addEventListener('keydown', e => {
  if (e.code !== 'Space' || e.target.closest?.('input, select, textarea, button')) return;
  e.preventDefault(); if (renderingFinal) cancelFinal = true; else setPaused(!S.paused);
});
window.addEventListener('keydown', e => {
  if ((e.key === 'f' || e.key === 'F') && !e.target.closest?.('input, select, textarea') && !e.metaKey && !e.ctrlKey) setPicking(!picking);
});
renderer.domElement.addEventListener('pointerdown', () => { if (S.paused && !picking) toast('The camera holds still while paused. Space resumes.', 1800); });
renderer.domElement.addEventListener('click', e => {
  if (!picking) return;
  const r = renderer.domElement.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1), camera);
  const hit = ray.intersectObject(model, true).find(h => h.object.visible);
  if (hit) {
    const dir = camera.getWorldDirection(new THREE.Vector3());
    S.focusDist = hit.point.clone().sub(camera.position).dot(dir);
    ui.focusDist.el.max = Math.max(800, Math.ceil(S.focusDist * 1.5));
    syncUI(); applyCamera(); save();
    toast(`Focus ${S.focusDist.toFixed(1)} mm`);
  }
  setPicking(false);
});
// render (the dock card)
let outScale = '2', outSpp = '1024';
function outUpdate() {
  const A = aspectValue(), long = Math.round(1920 * Number(outScale));
  const w = A >= 1 ? long : Math.round(long * A), h = A >= 1 ? Math.round(long / A) : long;
  $('outInfo').textContent = `${w} × ${h} px`;
}
seg('outRes', null, v => { outScale = v; outUpdate(); })(outScale);
seg('outSamples', null, v => { outSpp = v; })(outSpp);
$('aspectSeg').addEventListener('click', () => setTimeout(outUpdate));
$('outDenoise').checked = GPU ? S.oidn : S.denoise;
$('outDenoiseLabel').textContent = GPU ? 'OIDN denoise the render' : 'Denoise the render';
$('renderBtn').onclick = () => { if (!renderingFinal) finalRender(); };
outUpdate();
// reload + drag-drop
$('reloadBtn').onclick = async () => { if (S.paused) setPaused(false); toast('Reading the model…', 30000); if (await loadAssembly(DEFAULT_MODEL)) modelLoaded('LOVELACE AS-008'); };
async function openFile(f) {
  if (!f) return;
  if (!/\.glb$/i.test(f.name)) { toast('Only GLB files can be read', 5000); return; }
  if (S.paused) setPaused(false);
  toast(`Reading ${f.name}… (${(f.size / 1e6).toFixed(0)} MB)`, 30000);
  await new Promise(r => setTimeout(r, 30));   // let the toast paint before the heavy work
  if (await loadAssembly(await f.arrayBuffer())) modelLoaded(f.name);
}
$('upload').onclick = () => $('file').click();
$('file').onchange = e => { openFile(e.target.files[0]); e.target.value = ''; };
function modelLoaded(msg) {
  frameModel(); applyAssembly(); updateKeyLight(); markScene();
  setCam(lastCam || 'hero');          // re-aim: the previous view may not contain the new model
  toast(`${msg} · ${(tris / 1e6).toFixed(2)} M triangles`, 4000);
}
// drop anywhere: a GLB dropped outside the stage must not make the browser open the file
window.addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('dragging'); });
window.addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
window.addEventListener('drop', e => { e.preventDefault(); document.body.classList.remove('dragging'); openFile(e.dataTransfer.files[0]); });
controls.addEventListener('end', () => save());
controls.addEventListener('start', () => { lastCam = null; press($('camPresets'), () => false); });   // user framing wins over preset re-fit

// ------------------------------------------------------------------ boot

(async () => {
  toast('Reading the model…', 20000);
  applyScrewMat();
  stageMat.color.set(S.stageColor); stageMat.roughness = S.stageRough;
  await Promise.all([loadPcba(), loadAssembly(DEFAULT_MODEL)]);
  frameModel();
  applyAssembly();
  lightsUI();
  buildEnv();
  if (S.hdri) { try { await loadHdri(S.hdri); } catch { S.hdri = ''; } }
  await applyGpuExtras();
  $('gpuInfo').textContent = `${gpuName()} · device pixel ratio ${window.devicePixelRatio}`;
  resize();
  applyFilm();
  applyEnvironment();
  setCam('hero');
  caseUI();
  UI.fillAll();
  setPaused(false);
  toast('');
  frame();
})();
