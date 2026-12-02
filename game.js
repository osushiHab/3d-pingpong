/* ============================================================
   PING PONG ARENA — 3D Table Tennis
   Three.js r170 (local, offline) + Web Audio API, no build step.
   ============================================================ */
import * as THREE from './vendor/three.module.min.js';

/* ---------------------------------------------------------
   0. utils
--------------------------------------------------------- */
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const rnd = (a, b) => a + Math.random() * (b - a);
const other = (s) => (s === 'me' ? 'cpu' : 'me');
const damp = (a, b, l, dt) => lerp(a, b, 1 - Math.exp(-l * dt));
const $ = (id) => document.getElementById(id);

/* ---------------------------------------------------------
   1. constants
--------------------------------------------------------- */
const CFG = {
  g: 9.81,
  ballR: 0.030,
  tableY: 0.76,
  halfW: 1.525 / 2,
  halfL: 2.74 / 2,
  netH: 0.1525,
  netOver: 0.1525,
  paddleR: 0.098,
  paddleZ: 1.62,
  aiZ: -1.62,
  xMin: -1.02, xMax: 1.02,
  yMin: 0.72, yMax: 1.86,
  reach: 0.152,
};
CFG.netTop = CFG.tableY + CFG.netH;

const DIFF = {
  easy:   { label: 'かんたん',  speed: 1.75, react: 0.28, err: 0.20, power: 0.90, smash: 0.04, miss: 0.13, assist: 0.30, land: 0.9 },
  normal: { label: 'ふつう',    speed: 2.95, react: 0.155, err: 0.12, power: 1.02, smash: 0.20, miss: 0.06, assist: 0.22, land: 0.8 },
  hard:   { label: 'むずかしい', speed: 3.90, react: 0.09, err: 0.06, power: 1.16, smash: 0.34, miss: 0.02, assist: 0.13, land: 0.6 },
};

/* ---------------------------------------------------------
   2. audio — procedural table-tennis sounds
--------------------------------------------------------- */
class SoundEngine {
  constructor() {
    this.ctx = null; this.master = null; this.noiseBuf = null;
    this.muted = false; this.startAmb = null;
  }
  ensure() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return this.ctx;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    let ctx;
    try { ctx = new AC(); } catch (e) { return null; }
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.knee.value = 20; comp.ratio.value = 4;
    comp.attack.value = 0.003; comp.release.value = 0.22;
    const g = ctx.createGain();
    g.gain.value = 0.9;
    g.connect(comp); comp.connect(ctx.destination);
    this.ctx = ctx; this.master = g;
    const len = Math.floor(ctx.sampleRate * 1.2);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this.noiseBuf = buf;
    this.ambience();
    return ctx;
  }
  ambience() {
    const ctx = this.ctx;
    if (!ctx) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf; src.loop = true;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 420; lp.Q.value = 0.6;
    const g = ctx.createGain(); g.gain.value = 0.035;
    const lfo = ctx.createOscillator(); lfo.frequency.value = 0.13;
    const lg = ctx.createGain(); lg.gain.value = 0.018;
    lfo.connect(lg); lg.connect(g.gain);
    src.connect(lp); lp.connect(g); g.connect(this.master);
    src.start(); lfo.start();
    this.startAmb = { src, g };
    // distant shimmer
    const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = 210;
    const og = ctx.createGain(); og.gain.value = 0.006;
    o.connect(og); og.connect(this.master); o.start();
  }
  setMuted(m) {
    this.muted = m;
    if (this.master) this.master.gain.setTargetAtTime(m ? 0 : 0.9, this.ctx.currentTime, 0.02);
  }
  _noise(t, dur, type, freq, q, vol, dest) {
    const ctx = this.ctx; if (!ctx) return;
    const s = ctx.createBufferSource(); s.buffer = this.noiseBuf;
    s.playbackRate.value = rnd(0.9, 1.1);
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f); f.connect(g); g.connect(dest || this.master);
    s.start(t, rnd(0, 0.5)); s.stop(t + dur + 0.03);
  }
  _osc(t, type, f0, f1, dur, vol, dest) {
    const ctx = this.ctx; if (!ctx) return;
    const o = ctx.createOscillator(); o.type = type;
    o.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(dest || this.master);
    o.start(t); o.stop(t + dur + 0.02);
  }
  /* カコン — paddle hit. power 0..1 */
  hit(power = 0.5, smash = false) {
    const ctx = this.ensure(); if (!ctx) return;
    const t = ctx.currentTime + 0.001;
    const p = clamp(power, 0, 1);
    this._noise(t, 0.035 + 0.05 * (1 - p), 'bandpass', 1500 + p * 2900, 1.1 + p * 1.6, 0.20 + p * 0.42);
    this._osc(t, 'sine', 300 + p * 200, 110, 0.075 + 0.03 * (1 - p), 0.22 + p * 0.30);
    this._osc(t, 'square', 880 + p * 700, 620, 0.018, 0.05 + p * 0.10);
    if (smash) {
      this._noise(t + 0.004, 0.16, 'highpass', 2600, 0.7, 0.26);
      this._osc(t + 0.01, 'triangle', 180, 60, 0.22, 0.30);
    }
  }
  /* ポコン — table bounce */
  bounce(strength = 0.5) {
    const ctx = this.ensure(); if (!ctx) return;
    const t = ctx.currentTime + 0.001;
    const s = clamp(strength, 0, 1);
    this._osc(t, 'sine', 520 + s * 260, 330, 0.085, 0.16 + s * 0.22);
    this._noise(t, 0.03, 'bandpass', 2400, 1.4, 0.06 + s * 0.10);
  }
  /* net */
  net() {
    const ctx = this.ensure(); if (!ctx) return;
    const t = ctx.currentTime + 0.001;
    this._noise(t, 0.14, 'lowpass', 800, 0.8, 0.20);
    this._osc(t, 'sine', 190, 120, 0.10, 0.10);
  }
  /* toss */
  toss() {
    const ctx = this.ensure(); if (!ctx) return;
    const t = ctx.currentTime + 0.001;
    this._noise(t, 0.14, 'bandpass', 1200, 2.6, 0.05);
  }
  /* scoring jingle */
  point(win) {
    const ctx = this.ensure(); if (!ctx) return;
    const t = ctx.currentTime + 0.02;
    const notes = win ? [880, 1108.7, 1318.5, 1760] : [392, 349.2, 293.7];
    notes.forEach((f, i) => {
      const tt = t + i * (win ? 0.085 : 0.10);
      this._osc(tt, 'triangle', f, f, 0.16, 0.11);
      this._osc(tt, 'sine', f * 2, f * 2, 0.10, 0.035);
    });
    // crowd swell
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(win ? 0.10 : 0.05, t + 0.06);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.85);
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = win ? 1300 : 700; f.Q.value = 0.5;
    const s = ctx.createBufferSource(); s.buffer = this.noiseBuf; s.loop = true;
    s.connect(f); f.connect(g); g.connect(this.master);
    s.start(t); s.stop(t + 0.9);
  }
  ui() {
    const ctx = this.ensure(); if (!ctx) return;
    this._osc(ctx.currentTime, 'sine', 1200, 1600, 0.05, 0.05);
  }
  win() {
    const ctx = this.ensure(); if (!ctx) return;
    const t = ctx.currentTime + 0.05;
    [523.3, 659.3, 784, 1046.5, 1318.5].forEach((f, i) => {
      this._osc(t + i * 0.11, 'triangle', f, f, 0.42, 0.14);
    });
  }
  lose() {
    const ctx = this.ensure(); if (!ctx) return;
    const t = ctx.currentTime + 0.05;
    [440, 415.3, 349.2, 261.6].forEach((f, i) => {
      this._osc(t + i * 0.13, 'sine', f, f * 0.98, 0.4, 0.13);
    });
  }
}
const sfx = new SoundEngine();

/* ---------------------------------------------------------
   3. three.js setup
--------------------------------------------------------- */
const canvas = $('scene');
let renderer, scene, camera;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
} catch (e) {
  document.body.innerHTML = '<div style="color:#fff;font:14px sans-serif;padding:40px">WebGL を初期化できませんでした。ブラウザを更新してください。</div>';
  throw e;
}
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

scene = new THREE.Scene();
scene.background = new THREE.Color(0x04070d);
scene.fog = new THREE.Fog(0x04070d, 9, 26);

camera = new THREE.PerspectiveCamera(38, 1, 0.05, 80);
camera.position.set(0, 2.6, 4.1);

const clock = new THREE.Clock();
let time = 0;

/* ---------------------------------------------------------
   4. textures
--------------------------------------------------------- */
function canvasTex(w, h, draw, srgb = true) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 1;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  return t;
}
function radialTexture(inner = 'rgba(255,255,255,1)', outer = 'rgba(255,255,255,0)') {
  return canvasTex(128, 128, (g) => {
    const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grd.addColorStop(0, inner);
    grd.addColorStop(0.35, 'rgba(255,255,255,0.55)');
    grd.addColorStop(1, outer);
    g.fillStyle = grd; g.fillRect(0, 0, 128, 128);
  });
}
const glowTex = radialTexture('rgba(255,255,255,1)', 'rgba(255,255,255,0)');

const tableTex = canvasTex(1024, 512, (g, w, h) => {
  const grd = g.createLinearGradient(0, 0, 0, h);
  grd.addColorStop(0, '#1a5cb7'); grd.addColorStop(0.45, '#124d99'); grd.addColorStop(1, '#0b3878');
  g.fillStyle = grd; g.fillRect(0, 0, w, h);
  // subtle grain
  for (let i = 0; i < 14000; i++) {
    g.fillStyle = `rgba(255,255,255,${Math.random() * 0.022})`;
    g.fillRect(Math.random() * w, Math.random() * h, 2, 2);
  }
  // white lines
  g.strokeStyle = '#eef7ff';
  g.lineWidth = 15; g.strokeRect(8, 8, w - 16, h - 16);
  g.lineWidth = 9; g.beginPath(); g.moveTo(w / 2, 8); g.lineTo(w / 2, h - 8); g.stroke();
  // glare
  const gl = g.createLinearGradient(0, 0, w, h);
  gl.addColorStop(0, 'rgba(255,255,255,0.055)');
  gl.addColorStop(0.35, 'rgba(255,255,255,0.012)');
  gl.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gl; g.fillRect(0, 0, w, h);
});

const netTex = canvasTex(512, 128, (g, w, h) => {
  g.clearRect(0, 0, w, h);
  g.fillStyle = 'rgba(8,16,26,0.42)'; g.fillRect(0, 0, w, h);
  g.strokeStyle = 'rgba(226,242,255,0.62)'; g.lineWidth = 2;
  for (let x = 0; x <= w; x += 16) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); }
  for (let y = 0; y <= h; y += 16) { g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }
});

const ledTex = canvasTex(2048, 256, (g, w, h) => {
  g.fillStyle = '#03070c'; g.fillRect(0, 0, w, h);
  const items = ['PING PONG ARENA', '3D TABLE TENNIS', 'SMASH!', 'RALLY KING', 'PING PONG ARENA', 'NET IN', '11 POINTS', 'PING PONG ARENA'];
  g.textBaseline = 'middle'; g.textAlign = 'center';
  const wd = w / items.length;
  items.forEach((t, i) => {
    g.font = '900 46px "PPA Sans", Arial, sans-serif';
    const col = i % 2 === 0 ? '#5ff0ff' : '#ff6fa4';
    g.fillStyle = col;
    g.shadowColor = col; g.shadowBlur = 18;
    g.fillText(t, wd * i + wd / 2, h / 2 - 4);
    g.shadowBlur = 0;
    g.fillStyle = 'rgba(8,16,26,0.95)';
    g.fillRect(wd * (i + 1) - 3, 16, 6, h - 32);
  });
});

const bannerTex = canvasTex(1024, 256, (g, w, h) => {
  g.fillStyle = '#04080f'; g.fillRect(0, 0, w, h);
  g.strokeStyle = 'rgba(79,227,255,0.55)'; g.lineWidth = 5; g.strokeRect(16, 16, w - 32, h - 32);
  g.font = '900 92px "PPA Sans", Arial, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  const grd = g.createLinearGradient(120, 0, w - 120, 0);
  grd.addColorStop(0, '#5ff0ff'); grd.addColorStop(0.5, '#ffffff'); grd.addColorStop(1, '#ff5fa2');
  g.shadowColor = '#38e1ff'; g.shadowBlur = 30;
  g.fillStyle = grd;
  g.fillText('PING PONG ARENA', w / 2, h / 2 + 4);
  g.shadowBlur = 0;
  g.font = '700 20px "PPA Sans", Arial, sans-serif';
  g.fillStyle = 'rgba(160,210,235,0.75)';
  g.fillText('3D TABLE TENNIS', w / 2, h - 42);
});

/* ---------------------------------------------------------
   5. scene: lights, table, net, arena
--------------------------------------------------------- */
const tableTopY = CFG.tableY;

function buildLights() {
  const hemi = new THREE.HemisphereLight(0x9fc6ff, 0x0a1018, 0.42);
  scene.add(hemi);

  const key = new THREE.DirectionalLight(0xffffff, 1.35);
  key.position.set(3.2, 6.5, 5);
  scene.add(key);

  const front = new THREE.DirectionalLight(0xbcd8ff, 0.55);
  front.position.set(-1.5, 2.4, 8);
  scene.add(front);

  const rimL = new THREE.DirectionalLight(0x4fd6ff, 0.55);
  rimL.position.set(-6, 3.5, -2);
  scene.add(rimL);
  const rimR = new THREE.DirectionalLight(0xff5f8f, 0.45);
  rimR.position.set(6, 3.0, -3);
  scene.add(rimR);

  const spot = new THREE.SpotLight(0xe6f4ff, 118, 14, 0.72, 0.82, 1.7);
  spot.position.set(0, 6.0, 0.3);
  spot.target.position.set(0, 0.7, 0);
  spot.castShadow = true;
  spot.shadow.mapSize.set(1024, 1024);
  spot.shadow.bias = -0.0006;
  spot.shadow.camera.near = 1; spot.shadow.camera.far = 12;
  scene.add(spot); scene.add(spot.target);

  const spot2 = new THREE.SpotLight(0x9fd8ff, 34, 18, 0.8, 0.95, 1.7);
  spot2.position.set(-4.2, 5.6, -3.5);
  spot2.target.position.set(0, 0.7, 0);
  scene.add(spot2); scene.add(spot2.target);

  const p1 = new THREE.PointLight(0x3fe0ff, 18, 10, 2);
  p1.position.set(-4.6, 2.4, 1.5); scene.add(p1);
  const p2 = new THREE.PointLight(0xff4f87, 16, 10, 2);
  p2.position.set(4.6, 2.2, -1.5); scene.add(p2);

  // fixtures
  const fixtureMat = new THREE.MeshStandardMaterial({ color: 0x0d1520, roughness: 0.5, metalness: 0.8 });
  const bulbMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff4e0, emissiveIntensity: 4.5 });
  const fixGeo = new THREE.CylinderGeometry(0.16, 0.22, 0.34, 12, 1, true);
  const bulbs = [];
  for (let i = -1; i <= 1; i++) {
    const f = new THREE.Mesh(fixGeo, fixtureMat);
    f.position.set(i * 2.4, 5.9, 0.3);
    f.rotation.x = Math.PI;
    scene.add(f);
    const b = new THREE.Mesh(new THREE.SphereGeometry(0.075, 12, 10), bulbMat);
    b.position.set(i * 2.4, 5.72, 0.3);
    scene.add(b); bulbs.push(b);
  }

  // light shafts (fake volumetric)
  const shaftMat = new THREE.MeshBasicMaterial({
    color: 0xbfe9ff, transparent: true, opacity: 0.022,
    blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  });
  for (let i = -1; i <= 1; i++) {
    const g = new THREE.ConeGeometry(1.85, 5.1, 28, 1, true);
    const shaft = new THREE.Mesh(g, shaftMat);
    shaft.position.set(i * 2.4, 3.1, 0.3);
    scene.add(shaft);
  }
}

function buildTable() {
  const g = new THREE.Group();

  const topMats = [];
  const sideMat = new THREE.MeshStandardMaterial({ color: 0x0a1626, roughness: 0.55, metalness: 0.35 });
  const topMat = new THREE.MeshStandardMaterial({ map: tableTex, roughness: 0.38, metalness: 0.12 });
  // box face order: +x, -x, +y, -y, +z, -z
  topMats.push(sideMat, sideMat, topMat, sideMat, sideMat, sideMat);
  const top = new THREE.Mesh(new THREE.BoxGeometry(1.525, 0.06, 2.74), topMats);
  top.position.y = CFG.tableY - 0.03;
  top.receiveShadow = true;
  top.castShadow = true;
  g.add(top);

  // dark trim under the top
  const trim = new THREE.Mesh(
    new THREE.BoxGeometry(1.57, 0.025, 2.79),
    new THREE.MeshStandardMaterial({ color: 0x121c2b, roughness: 0.7, metalness: 0.3 })
  );
  trim.position.y = CFG.tableY - 0.075;
  g.add(trim);

  // frame + legs
  const metal = new THREE.MeshStandardMaterial({ color: 0x2a3444, roughness: 0.4, metalness: 0.8 });
  const legGeo = new THREE.BoxGeometry(0.07, 0.68, 0.07);
  const legXs = [-0.58, 0.58], legZs = [-1.16, 1.16];
  for (const x of legXs) for (const z of legZs) {
    const leg = new THREE.Mesh(legGeo, metal);
    leg.position.set(x, 0.34, z);
    leg.castShadow = true;
    g.add(leg);
  }
  // cross bars
  const barGeo = new THREE.BoxGeometry(1.2, 0.05, 0.05);
  for (const z of legZs) {
    const b = new THREE.Mesh(barGeo, metal);
    b.position.set(0, 0.22, z);
    g.add(b);
  }
  const longBar = new THREE.BoxGeometry(0.05, 0.05, 2.4);
  for (const x of legXs) {
    const b = new THREE.Mesh(longBar, metal);
    b.position.set(x, 0.22, 0);
    g.add(b);
  }
  // wheels
  const wheelGeo = new THREE.CylinderGeometry(0.05, 0.05, 0.035, 12);
  const wheelMat = new THREE.MeshStandardMaterial({ color: 0x0b0f16, roughness: 0.8 });
  for (const x of legXs) for (const z of legZs) {
    const w = new THREE.Mesh(wheelGeo, wheelMat);
    w.rotation.z = Math.PI / 2;
    w.position.set(x, 0.05, z);
    g.add(w);
  }
  scene.add(g);
}

function buildNet() {
  const g = new THREE.Group();
  const w = 1.83;
  const h = CFG.netH;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(w, h),
    new THREE.MeshStandardMaterial({
      map: netTex, transparent: true, side: THREE.DoubleSide,
      roughness: 0.95, metalness: 0.0, depthWrite: false, opacity: 0.95,
    })
  );
  mesh.position.set(0, CFG.tableY + h / 2, 0);
  g.add(mesh);

  // white top band
  const band = new THREE.Mesh(
    new THREE.BoxGeometry(w, 0.014, 0.012),
    new THREE.MeshStandardMaterial({ color: 0xf2f8ff, roughness: 0.6, emissive: 0x223344, emissiveIntensity: 0.4 })
  );
  band.position.set(0, CFG.netTop, 0);
  g.add(band);

  // posts
  const postMat = new THREE.MeshStandardMaterial({ color: 0x1a2433, roughness: 0.35, metalness: 0.85 });
  for (const s of [-1, 1]) {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.016, h + 0.03, 10), postMat);
    post.position.set((w / 2) * s, CFG.tableY + h / 2, 0);
    g.add(post);
    const clampM = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.03, 0.09), postMat);
    clampM.position.set((w / 2) * s, CFG.tableY + 0.01, 0);
    g.add(clampM);
  }
  scene.add(g);
}

function buildArena() {
  // floor
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(44, 44),
    new THREE.MeshStandardMaterial({ color: 0x070b12, roughness: 0.95, metalness: 0.05 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  // court mat
  const matTex = canvasTex(1024, 1024, (g, w, h) => {
    g.fillStyle = '#0a2431'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 9000; i++) {
      g.fillStyle = `rgba(255,255,255,${Math.random() * 0.012})`;
      g.fillRect(Math.random() * w, Math.random() * h, 3, 3);
    }
    g.strokeStyle = 'rgba(120,220,255,0.24)'; g.lineWidth = 4;
    g.strokeRect(60, 60, w - 120, h - 120);
    g.strokeStyle = 'rgba(120,220,255,0.10)'; g.lineWidth = 2;
    g.strokeRect(110, 110, w - 220, h - 220);
  });
  const mat = new THREE.Mesh(
    new THREE.PlaneGeometry(7.4, 9.4),
    new THREE.MeshStandardMaterial({ map: matTex, roughness: 0.9, metalness: 0.05 })
  );
  mat.rotation.x = -Math.PI / 2;
  mat.position.y = 0.004;
  mat.receiveShadow = true;
  scene.add(mat);


  // court-side LED sponsor barrier
  const led = new THREE.Mesh(
    new THREE.PlaneGeometry(12.4, 0.78),
    new THREE.MeshBasicMaterial({ map: ledTex, transparent: false, color: 0x9fb3c6 })
  );
  led.position.set(0, 0.52, -4.9);
  scene.add(led);
  const ledGlow = new THREE.Mesh(
    new THREE.PlaneGeometry(13.0, 1.5),
    new THREE.MeshBasicMaterial({ color: 0x2ec8ff, transparent: true, opacity: 0.055, blending: THREE.AdditiveBlending, depthWrite: false })
  );
  ledGlow.position.set(0, 0.52, -4.94);
  scene.add(ledGlow);
  const ledBase = new THREE.Mesh(
    new THREE.BoxGeometry(12.6, 0.18, 0.22),
    new THREE.MeshStandardMaterial({ color: 0x0a1119, roughness: 0.6, metalness: 0.5 })
  );
  ledBase.position.set(0, 0.09, -4.92);
  ledBase.castShadow = true;
  scene.add(ledBase);

  // soft wall wash behind the court
  const wash = new THREE.Mesh(
    new THREE.PlaneGeometry(14, 4.2),
    new THREE.MeshBasicMaterial({ color: 0x1f7fa8, transparent: true, opacity: 0.055, blending: THREE.AdditiveBlending, depthWrite: false })
  );
  wash.position.set(0, 1.7, -10.1);
  scene.add(wash);

  // side walls
  const wallMat = new THREE.MeshStandardMaterial({ color: 0x060a11, roughness: 1, metalness: 0 });
  for (const s of [-1, 1]) {
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(26, 12), wallMat);
    wall.position.set(s * 10, 5, -2);
    wall.rotation.y = -s * Math.PI / 2;
    scene.add(wall);
    // LED strip
    const strip = new THREE.Mesh(
      new THREE.BoxGeometry(0.06, 0.10, 12),
      new THREE.MeshBasicMaterial({ color: s > 0 ? 0xff4f87 : 0x3fe0ff })
    );
    strip.position.set(s * 6.4, 1.5, 0);
    scene.add(strip);
    const strip2 = strip.clone();
    strip2.position.y = 3.4;
    strip2.material = new THREE.MeshBasicMaterial({ color: s > 0 ? 0x3fe0ff : 0xff4f87 });
    scene.add(strip2);
  }

  // back wall with a soft vertical gradient
  const wallTex = canvasTex(512, 512, (g, w, h) => {
    const grd = g.createLinearGradient(0, h, 0, 0);
    grd.addColorStop(0, '#0a1b2b');
    grd.addColorStop(0.28, '#071019');
    grd.addColorStop(1, '#02050a');
    g.fillStyle = grd; g.fillRect(0, 0, w, h);
    // faint vertical light wash
    for (let i = 0; i < 7; i++) {
      const x = 40 + i * 72;
      const lg = g.createLinearGradient(x, h, x, 0);
      lg.addColorStop(0, 'rgba(90,180,230,0.06)');
      lg.addColorStop(1, 'rgba(90,180,230,0)');
      g.fillStyle = lg; g.fillRect(x, 0, 26, h);
    }
  });
  const back = new THREE.Mesh(
    new THREE.PlaneGeometry(26, 14),
    new THREE.MeshBasicMaterial({ map: wallTex })
  );
  back.position.set(0, 6, -10.2);
  scene.add(back);

  // truss
  const trussMat = new THREE.MeshStandardMaterial({ color: 0x18202c, roughness: 0.55, metalness: 0.8 });
  const trussGeo = new THREE.CylinderGeometry(0.05, 0.05, 16, 6);
  for (const z of [-4.5, -1.5, 1.5, 4.5]) {
    const t = new THREE.Mesh(trussGeo, trussMat);
    t.rotation.z = Math.PI / 2;
    t.position.set(0, 5.55, z);
    scene.add(t);
  }
  const crossGeo = new THREE.CylinderGeometry(0.04, 0.04, 9, 6);
  for (const x of [-7, 7]) {
    for (const z of [-4.5, 1.5, 4.5]) {
      const c = new THREE.Mesh(crossGeo, trussMat);
      c.position.set(x, 5.55, z);
      c.rotation.x = Math.PI / 2;
      scene.add(c);
    }
  }

  // crowd silhouettes
  const N = 220;
  const crowdGeo = new THREE.CapsuleGeometry(0.15, 0.36, 3, 8);
  const crowdMat = new THREE.MeshStandardMaterial({ color: 0x04070b, roughness: 1.0, metalness: 0.0, emissive: 0x02070c, emissiveIntensity: 0.6 });
  const crowd = new THREE.InstancedMesh(crowdGeo, crowdMat, N);
  crowd.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const dummy = new THREE.Object3D();
  const crowdData = [];
  let ci = 0;
  const pushRow = (x0, z0, dx, dz, n, face) => {
    for (let i = 0; i < n && ci < N; i++, ci++) {
      const x = x0 + dx * i + rnd(-0.08, 0.08);
      const z = z0 + dz * i + rnd(-0.08, 0.08);
      dummy.position.set(x, 0.52 + rnd(0, 0.1), z);
      dummy.scale.setScalar(rnd(0.8, 1.05));
      dummy.rotation.y = face;
      dummy.updateMatrix();
      crowd.setMatrixAt(ci, dummy.matrix);
      crowdData.push({ x, z, y: dummy.position.y, ph: Math.random() * 6.28, sp: rnd(0.6, 1.4), rot: face, sc: dummy.scale.x });
    }
  };
  for (let r = 0; r < 3; r++) {
    pushRow(-6.2, -6.6 - r * 0.95, 0.62, 0, 18, 0);            // back left
    pushRow(0.8, -6.6 - r * 0.95, 0.62, 0, 18, 0);             // back right
  }
  for (let r = 0; r < 3; r++) {
    pushRow(-5.9 - r * 0.9, -4.2, 0, 0.9, 11, Math.PI / 2);    // left side
    pushRow(5.9 + r * 0.9, -4.2, 0, 0.9, 11, -Math.PI / 2);    // right side
  }
  crowd.count = ci;
  crowd.castShadow = false;
  scene.add(crowd);

  // scattered phone screens / small lights in the audience
  const pl = new THREE.BufferGeometry();
  const pArr = new Float32Array(crowdData.length * 3);
  const pCol = new Float32Array(crowdData.length * 3);
  crowdData.forEach((d, i) => {
    pArr[i * 3] = d.x + rnd(-0.2, 0.2);
    pArr[i * 3 + 1] = d.y + rnd(0.12, 0.4);
    pArr[i * 3 + 2] = d.z + rnd(-0.1, 0.1);
    const c = Math.random();
    pCol[i * 3] = c < 0.6 ? 0.35 : 1.0;
    pCol[i * 3 + 1] = c < 0.6 ? 0.6 : 0.75;
    pCol[i * 3 + 2] = c < 0.6 ? 1.0 : 0.45;
  });
  pl.setAttribute('position', new THREE.BufferAttribute(pArr, 3));
  pl.setAttribute('color', new THREE.BufferAttribute(pCol, 3));
  const phonePts = new THREE.Points(pl, new THREE.PointsMaterial({
    size: 0.10, map: glowTex, transparent: true, opacity: 0.55, vertexColors: true,
    blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true,
  }));
  scene.add(phonePts);
  scene.userData.phones = phonePts;
  scene.userData.crowd = crowd;
  scene.userData.crowdData = crowdData;
  scene.userData.dummy = dummy;
}

/* ---------------------------------------------------------
   6. paddles / ball
--------------------------------------------------------- */
function makePaddle(isPlayer) {
  const grp = new THREE.Group();

  const bladeMat = new THREE.MeshStandardMaterial({
    color: isPlayer ? 0xe2483f : 0x1d2a3d,
    roughness: 0.45, metalness: 0.1,
    transparent: isPlayer, opacity: isPlayer ? 0.46 : 1.0,
    depthWrite: !isPlayer,
    side: THREE.DoubleSide,
    emissive: isPlayer ? 0x2a0503 : 0x04101c,
    emissiveIntensity: 1.0,
  });
  const blade = new THREE.Mesh(new THREE.CylinderGeometry(CFG.paddleR, CFG.paddleR, 0.014, 44), bladeMat);
  blade.rotation.x = Math.PI / 2;
  blade.castShadow = !isPlayer;
  grp.add(blade);

  // rim
  const rimMat = new THREE.MeshBasicMaterial({
    color: isPlayer ? 0xff8a72 : 0x63d6ff,
    transparent: true, opacity: isPlayer ? 0.95 : 0.8, depthWrite: false,
  });
  const rim = new THREE.Mesh(new THREE.TorusGeometry(CFG.paddleR, 0.0045, 8, 56), rimMat);
  grp.add(rim);

  // sweet-spot ring
  const spot = new THREE.Mesh(
    new THREE.RingGeometry(CFG.paddleR * 0.55, CFG.paddleR * 0.62, 40),
    new THREE.MeshBasicMaterial({ color: isPlayer ? 0xffd9cf : 0x9fe6ff, transparent: true, opacity: isPlayer ? 0.28 : 0.18, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending })
  );
  spot.position.z = 0.009;
  grp.add(spot);

  // handle
  const handleMat = new THREE.MeshStandardMaterial({ color: isPlayer ? 0x2b1a16 : 0x121a26, roughness: 0.75, metalness: 0.15 });
  const handle = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.115, 0.022), handleMat);
  handle.position.set(0, -CFG.paddleR - 0.052, 0);
  handle.castShadow = !isPlayer;
  grp.add(handle);
  const butt = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.02, 0.024), handleMat);
  butt.position.set(0, -CFG.paddleR - 0.112, 0);
  grp.add(butt);

  grp.userData = { blade, rim, spot, bladeMat, rimMat };
  return grp;
}

const playerPaddle = makePaddle(true);
const cpuPaddle = makePaddle(false);
scene.add(playerPaddle, cpuPaddle);

const ballMesh = new THREE.Mesh(
  new THREE.SphereGeometry(CFG.ballR, 28, 20),
  new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.42, metalness: 0.0, emissive: 0x9fb8c8, emissiveIntensity: 0.35 })
);
ballMesh.castShadow = false;
scene.add(ballMesh);

const ballGlow = new THREE.Sprite(new THREE.SpriteMaterial({
  map: glowTex, color: 0xdff6ff, transparent: true, opacity: 0.5,
  blending: THREE.AdditiveBlending, depthWrite: false, depthTest: true,
}));
ballGlow.scale.setScalar(0.085);
scene.add(ballGlow);

// soft contact shadow
const ballShadow = new THREE.Mesh(
  new THREE.PlaneGeometry(1, 1),
  new THREE.MeshBasicMaterial({ map: glowTex, color: 0x000000, transparent: true, opacity: 0.45, depthWrite: false })
);
ballShadow.rotation.x = -Math.PI / 2;
scene.add(ballShadow);

// trail
const TRAIL_N = 26;
const trailGeo = new THREE.BufferGeometry();
const trailPos = new Float32Array(TRAIL_N * 3);
const trailCol = new Float32Array(TRAIL_N * 3);
trailGeo.setAttribute('position', new THREE.BufferAttribute(trailPos, 3));
trailGeo.setAttribute('color', new THREE.BufferAttribute(trailCol, 3));
const trail = new THREE.Points(trailGeo, new THREE.PointsMaterial({
  size: 0.105, map: glowTex, transparent: true, depthWrite: false,
  blending: THREE.AdditiveBlending, vertexColors: true, sizeAttenuation: true,
}));
trail.frustumCulled = false;
scene.add(trail);
const trailHist = [];
for (let i = 0; i < TRAIL_N; i++) trailHist.push(new THREE.Vector3(0, -10, 0));

// landing marker (hidden; used only as a soft guide on easy)
const marker = new THREE.Mesh(
  new THREE.RingGeometry(0.07, 0.095, 32),
  new THREE.MeshBasicMaterial({ color: 0x54e9ff, transparent: true, opacity: 0.0, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending })
);
marker.rotation.x = -Math.PI / 2;
marker.visible = false;
scene.add(marker);

/* ---------------------------------------------------------
   7. effects
--------------------------------------------------------- */
const effects = [];
function spawnRing(pos, color, size, life = 0.4, width = 0.014) {
  const m = new THREE.Mesh(
    new THREE.RingGeometry(size * 0.55, size * 0.55 + width, 40),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending })
  );
  m.position.copy(pos);
  m.lookAt(camera.position);
  scene.add(m);
  effects.push({
    obj: m, life, max: life,
    update(dt) {
      this.life -= dt;
      const k = 1 - this.life / this.max;
      m.scale.setScalar(1 + k * 4.2);
      m.material.opacity = 0.95 * (1 - k) ** 1.6;
      m.lookAt(camera.position);
      return this.life > 0;
    },
  });
}
function spawnSparks(pos, dir, power) {
  const n = 14 + Math.floor(power * 10);
  const geo = new THREE.BufferGeometry();
  const p = new Float32Array(n * 3);
  const c = new Float32Array(n * 3);
  const vel = [];
  for (let i = 0; i < n; i++) {
    p[i * 3] = pos.x; p[i * 3 + 1] = pos.y; p[i * 3 + 2] = pos.z;
    const v = new THREE.Vector3(
      rnd(-1, 1), rnd(-0.6, 1), rnd(-1, 1)
    ).normalize().multiplyScalar(rnd(0.7, 2.6 + power * 2));
    v.addScaledVector(dir, rnd(0.5, 1.6));
    vel.push(v);
    c[i * 3] = 1; c[i * 3 + 1] = rnd(0.85, 1); c[i * 3 + 2] = rnd(0.8, 1);
  }
  geo.setAttribute('position', new THREE.BufferAttribute(p, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
  const pts = new THREE.Points(geo, new THREE.PointsMaterial({
    size: 0.045, map: glowTex, transparent: true, depthWrite: false,
    blending: THREE.AdditiveBlending, vertexColors: true, sizeAttenuation: true,
  }));
  pts.frustumCulled = false;
  scene.add(pts);
  effects.push({
    obj: pts, life: 0.45, max: 0.45,
    update(dt) {
      this.life -= dt;
      const a = geo.attributes.position.array;
      for (let i = 0; i < n; i++) {
        vel[i].y -= 6 * dt;
        a[i * 3] += vel[i].x * dt;
        a[i * 3 + 1] += vel[i].y * dt;
        a[i * 3 + 2] += vel[i].z * dt;
      }
      geo.attributes.position.needsUpdate = true;
      pts.material.opacity = clamp(this.life / this.max, 0, 1);
      return this.life > 0;
    },
  });
}
function spawnStrikeLines(pos, dir, power) {
  const n = 9;
  const geo = new THREE.BufferGeometry();
  const p = new Float32Array(n * 6);
  const base = [];
  for (let i = 0; i < n; i++) {
    const v = new THREE.Vector3(rnd(-1, 1), rnd(-1, 1), rnd(-1, 1)).normalize();
    v.addScaledVector(dir, 1.3).normalize();
    base.push(v);
    for (let k = 0; k < 2; k++) {
      p[i * 6 + k * 3] = pos.x; p[i * 6 + k * 3 + 1] = pos.y; p[i * 6 + k * 3 + 2] = pos.z;
    }
  }
  geo.setAttribute('position', new THREE.BufferAttribute(p, 3));
  const line = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({
    color: 0xffffff, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false,
  }));
  line.frustumCulled = false;
  scene.add(line);
  effects.push({
    obj: line, life: 0.2, max: 0.2,
    update(dt) {
      this.life -= dt;
      const k = 1 - this.life / this.max;
      const a = geo.attributes.position.array;
      for (let i = 0; i < n; i++) {
        const d = 0.05 + k * (0.3 + power * 0.55);
        a[i * 6 + 3] = pos.x + base[i].x * d;
        a[i * 6 + 4] = pos.y + base[i].y * d;
        a[i * 6 + 5] = pos.z + base[i].z * d;
      }
      geo.attributes.position.needsUpdate = true;
      line.material.opacity = 0.9 * (1 - k);
      return this.life > 0;
    },
  });
}
function spawnFlash(pos, color, size) {
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({
    map: glowTex, color, transparent: true, opacity: 0.95,
    blending: THREE.AdditiveBlending, depthWrite: false,
  }));
  sp.position.copy(pos);
  sp.scale.setScalar(size);
  scene.add(sp);
  effects.push({
    obj: sp, life: 0.2, max: 0.2,
    update(dt) {
      this.life -= dt;
      const k = 1 - this.life / this.max;
      sp.scale.setScalar(size * (1 + k * 1.6));
      sp.material.opacity = 0.95 * (1 - k) ** 2;
      return this.life > 0;
    },
  });
}
function spawnTableRipple(pos, impact) {
  spawnRing(new THREE.Vector3(pos.x, CFG.tableY + 0.004, pos.z), 0x86e8ff, 0.045 + impact * 0.045, 0.3, 0.009);
}
function updateEffects(dt) {
  for (let i = effects.length - 1; i >= 0; i--) {
    const e = effects[i];
    if (!e.update(dt)) {
      scene.remove(e.obj);
      e.obj.geometry?.dispose?.();
      // NOTE: never dispose material.map — glowTex is shared by many objects.
      if (e.obj.material) e.obj.material.dispose();
      effects.splice(i, 1);
    }
  }
}

/* ---------------------------------------------------------
   8. game state
--------------------------------------------------------- */
const G = {
  state: 'menu',          // menu | serve | toss | rally | point | over
  diff: 'normal',
  score: { me: 0, cpu: 0 },
  server: 'me',
  firstServer: 'me',
  rally: 0, bestRally: 0, maxSpeed: 0,
  serveStage: 0,
  serveAimX: 0,
  tossT: 0,
  pointT: 0,
  canScore: false,
  lastHit: null,
  lastBounce: null,
  netIn: false,
  shake: 0, shakeT: 0,
  hitFlash: 0,
  target: 11,
  menuT: 0,
  started: false,
};

const paddle = {
  x: 0, y: 1.02, tx: 0, ty: 1.02, vx: 0, vy: 0,
  punch: 0, tilt: 0,
};
const ai = {
  x: 0, y: 1.02, tx: 0, ty: 1.02, vx: 0, vy: 0,
  errX: 0, errY: 0, errT: 0, trackT: 0, timer: 1.0,
  punch: 0, tilt: 0,
};
const ball = {
  pos: new THREE.Vector3(0, 1.5, 1.4),
  vel: new THREE.Vector3(),
  spin: new THREE.Vector3(),
  lastHit: null,
  active: false,
};

for (let i = 0; i < trailHist.length; i++) trailHist[i].set(0, -20, 0);

/* ---------------------------------------------------------
   9. physics
--------------------------------------------------------- */
const ev = { bounce: null, net: null, floor: false, bounceImpact: 0 };

function stepPhysics(b, dt) {
  ev.bounce = null; ev.net = null; ev.floor = false; ev.bounceImpact = 0;
  const px = b.pos.x, py = b.pos.y, pz = b.pos.z;

  b.vel.y -= CFG.g * dt;
  b.vel.x += b.spin.x * dt;
  b.vel.z += b.spin.z * dt;
  b.spin.multiplyScalar(Math.max(0, 1 - 1.6 * dt));

  b.pos.x += b.vel.x * dt;
  b.pos.y += b.vel.y * dt;
  b.pos.z += b.vel.z * dt;

  // --- table top ---
  const surf = CFG.tableY + CFG.ballR;
  if (py > surf - 0.0005 && b.pos.y <= surf && b.vel.y < 0 &&
      Math.abs(b.pos.x) < CFG.halfW + CFG.ballR * 0.5 &&
      Math.abs(b.pos.z) < CFG.halfL + CFG.ballR * 0.5) {
    b.pos.y = surf;
    const impact = -b.vel.y;
    b.vel.y = impact * 0.695;
    b.vel.x *= 0.986;
    b.vel.z *= 0.982;
    ev.bounce = b.pos.z > 0 ? 'me' : 'cpu';
    ev.bounceImpact = impact;
  }

  // --- net ---
  if ((pz < 0 && b.pos.z >= 0) || (pz > 0 && b.pos.z <= 0)) {
    const denom = Math.abs(pz) + Math.abs(b.pos.z) + 1e-6;
    const f = Math.abs(pz) / denom;
    const yc = py + (b.pos.y - py) * f;
    const xc = px + (b.pos.x - px) * f;
    if (Math.abs(xc) < CFG.halfW + CFG.netOver + 0.02 && yc < CFG.netTop + CFG.ballR) {
      if (yc > CFG.netTop - 0.058) {
        // net cord → dribbles over
        ev.net = 'in';
        b.pos.z = (pz >= 0 ? -1 : 1) * 0.02;
        b.vel.z *= 0.58;
        b.vel.y *= 0.6;
      } else {
        // blocked by the net
        ev.net = 'hit';
        b.pos.z = pz >= 0 ? 0.028 : -0.028;
        b.vel.z *= -0.16;
        b.vel.y = Math.min(b.vel.y, 0) * 0.4 - 0.15;
        b.vel.x *= 0.55;
      }
    }
  }

  if (b.pos.y - CFG.ballR <= 0) ev.floor = true;
  return ev;
}

/* ballistic: exact landing at target with guaranteed net clearance */
function solveShot(from, target, speed) {
  const dx = target.x - from.x, dy = target.y - from.y, dz = target.z - from.z;
  const dist = Math.max(0.001, Math.hypot(dx, dy, dz));
  let T = clamp(dist / Math.max(2.2, speed), 0.13, 1.35);
  const k = (0 - from.z) / (dz || 1e-6);
  const need = CFG.netTop + CFG.ballR + 0.035;
  if (k > 0.02 && k < 0.98) {
    const denom = 0.5 * CFG.g * k * (1 - k);
    const num = need - from.y - k * dy;
    if (denom > 1e-6 && num > 0) {
      const Tmin = Math.sqrt(num / denom);
      T = Math.max(T, Tmin);
    }
  }
  const v = new THREE.Vector3(dx / T, dy / T + 0.5 * CFG.g * T, dz / T);
  v.x += rnd(-0.02, 0.02);
  v.z += rnd(-0.02, 0.02);
  return v;
}

/* predict where the ball crosses a z plane (used by AI + assist) */
const _pb = { pos: new THREE.Vector3(), vel: new THREE.Vector3(), spin: new THREE.Vector3() };
function predictCrossing(zPlane, maxT = 2.4) {
  if (Math.abs(ball.vel.z) < 0.25) return null;
  _pb.pos.copy(ball.pos); _pb.vel.copy(ball.vel); _pb.spin.copy(ball.spin);
  const dt = 1 / 120;
  let prevX = _pb.pos.x, prevY = _pb.pos.y, prevZ = _pb.pos.z;
  for (let t = 0; t < maxT; t += dt) {
    const e = stepPhysics(_pb, dt);
    if ((prevZ < zPlane && _pb.pos.z >= zPlane) || (prevZ > zPlane && _pb.pos.z <= zPlane)) {
      const f = Math.abs(zPlane - prevZ) / (Math.abs(_pb.pos.z - prevZ) + 1e-9);
      return {
        x: lerp(prevX, _pb.pos.x, f),
        y: lerp(prevY, _pb.pos.y, f),
        t,
      };
    }
    if (e.floor || e.net === 'hit') return null;
    prevX = _pb.pos.x; prevY = _pb.pos.y; prevZ = _pb.pos.z;
  }
  return null;
}

/* predict the first table bounce on a side */
const _pb2 = { pos: new THREE.Vector3(), vel: new THREE.Vector3(), spin: new THREE.Vector3() };
function predictBounce(side) {
  if (ball.vel.y > 0 && ball.pos.y > CFG.tableY + 0.02) return null;
  _pb2.pos.copy(ball.pos); _pb2.vel.copy(ball.vel); _pb2.spin.copy(ball.spin);
  const dt = 1 / 120;
  for (let t = 0; t < 2.0; t += dt) {
    const e = stepPhysics(_pb2, dt);
    if (e.bounce === side) return { x: _pb2.pos.x, z: _pb2.pos.z, t };
    if (e.floor) return null;
  }
  return null;
}

/* ---------------------------------------------------------
   10. scoring / flow
--------------------------------------------------------- */
let uiCache = {};
function setText(id, v) {
  if (uiCache[id] === v) return;
  uiCache[id] = v;
  const el = $(id);
  if (el) el.textContent = v;
}
function updateHUD() {
  setText('sMe', String(G.score.me));
  setText('sCpu', String(G.score.cpu));
  setText('srvTxt', 'サーブ: ' + (G.server === 'me' ? 'YOU' : 'CPU'));
  const dot = $('serveDot');
  if (dot) dot.classList.toggle('cpu', G.server === 'cpu');
  const deuce = $('deuceTag');
  if (deuce) deuce.classList.toggle('hidden', !(G.score.me >= 10 && G.score.cpu >= 10));
  setText('rallyNum', String(G.rally));
  setText('bestNum', String(G.bestRally));
  setText('speedNum', String(G.lastSpeedKmh || 0));
  setText('diffNum', DIFF[G.diff].label);
  if (uiCache._best !== G.bestRally) {
    uiCache._best = G.bestRally;
    $('bestNum').textContent = String(G.bestRally);
  }
}
let speedTimer = 0;
let toastTimer = 0;
function showToast(main, sub, cls = '') {
  const t = $('toast');
  $('toastMain').textContent = main;
  $('toastSub').textContent = sub || '';
  t.className = '';
  void t.offsetWidth;
  t.className = 'show ' + cls;
  toastTimer = 1.25;
}

function updateSpeed(v) {
  const kmh = Math.round(v * 3.6);
  G.lastSpeedKmh = kmh;
  if (kmh > G.maxSpeed) {
    G.maxSpeed = kmh;
    try { localStorage.setItem('ppa_best_speed', String(kmh)); } catch (e) {}
  }
  setText('speedNum', String(kmh));
}

function awardPoint(side, reason) {
  if (!G.canScore) return;
  G.lastReason = reason + (side === 'me' ? ' / YOU' : ' / CPU');
  G.canScore = false;
  G.state = 'point';
  G.pointT = 0;
  G.score[side]++;
  if (G.rally > G.bestRally) {
    G.bestRally = G.rally;
    try { localStorage.setItem('ppa_best_rally', String(G.bestRally)); } catch (e) {}
  }
  const win = side === 'me';
  sfx.point(win);
  shakeCamera(win ? 0.11 : 0.07, 0.35);
  showToast(win ? 'ポイント！' : '失点',
    `${G.score.me} - ${G.score.cpu}　${reason || ''}`, win ? '' : 'lose');
  updateHUD();
  const done = (G.score.me >= G.target || G.score.cpu >= G.target) &&
               Math.abs(G.score.me - G.score.cpu) >= 2;
  G.pendingEnd = done ? (G.score.me > G.score.cpu ? 'me' : 'cpu') : null;
}

function checkGameEnd() {
  if (G.pendingEnd) {
    endGame(G.pendingEnd);
    return true;
  }
  return false;
}

function computeServer(me = G.score.me, cpu = G.score.cpu) {
  const total = me + cpu;
  const deuce = me >= 10 && cpu >= 10;
  if (deuce) return total % 2 === 0 ? G.firstServer : other(G.firstServer);
  return Math.floor(total / 2) % 2 === 0 ? G.firstServer : other(G.firstServer);
}

function nextServe() {
  G.rally = 0;
  G.serveStage = 0;
  G.lastHit = null;
  G.lastBounce = null;
  G.netIn = false;
  G.canScore = false;
  ball.lastHit = null;
  G.server = computeServer();
  G.state = 'serve';
  ai.timer = 0.95;
  ai.trackT = 0;
  placeServeBall();
  updateHUD();
  $('prompt').classList.toggle('hidden', G.server !== 'me');
  $('serveBtn').classList.toggle('hidden', G.server !== 'me');
  $('serveBtn').textContent = 'サーブ';
  if (G.server === 'cpu') {
    showToast('CPUのサーブ', '', 'small');
  }
}

function placeServeBall() {
  const who = G.server;
  const px = who === 'me' ? paddle.x : ai.x;
  const py = who === 'me' ? paddle.y : ai.y;
  const pz = who === 'me' ? CFG.paddleZ : CFG.aiZ;
  ball.pos.set(px, py + 0.235, pz + (who === 'me' ? -0.03 : 0.03));
  ball.vel.set(0, 0, 0);
  ball.spin.set(0, 0, 0);
  ball.active = true;
  trailHist.forEach(v => v.copy(ball.pos));
}

function playerServe() {
  if (G.state !== 'serve' || G.server !== 'me') return;
  startServe('me');
}
function startServe(who) {
  sfx.ensure();
  G.state = 'toss';
  G.tossT = 0;
  G.serveStage = 0;
  G.lastHit = who;
  G.lastBounce = null;
  G.canScore = false;
  ball.lastHit = who;
  ball.vel.set(0, who === 'me' ? 2.35 : 2.35, who === 'me' ? -0.35 : 0.35);
  ball.spin.set(0, 0, 0);
  sfx.toss();
  $('prompt').classList.add('hidden');
  $('serveBtn').classList.add('hidden');
  if (who === 'me') paddle.punch = 0.7; else ai.punch = 0.7;
}
function strikeServe() {
  const who = G.state === 'toss' ? G.lastHit : G.server;
  const sign = who === 'me' ? 1 : -1;  // own court direction
  const baseX = who === 'me' ? paddle.x : ai.x;
  G.serveAimX = clamp(baseX * 0.7 + rnd(-0.07, 0.07), -0.58, 0.58);
  G.state = 'rally';
  G.serveStage = 1;
  G.rally = 0;
  G.canScore = true;
  G.lastHit = who;
  ball.lastHit = who;
  G.lastBounce = null;

  const from = ball.pos.clone();
  const target = new THREE.Vector3(G.serveAimX, CFG.tableY, sign * rnd(0.46, 0.70));
  ball.vel.copy(solveShot(from, target, who === 'me' ? 4.3 : 4.1));
  ball.spin.set(0, 0, 0);

  const p = who === 'me' ? paddle : ai;
  p.punch = 1;
  setTimeout(() => {
    sfx.hit(0.28, false);
    spawnRing(ball.pos.clone(), 0x9fe8ff, 0.05, 0.3, 0.008);
  }, 12);
  $('prompt').classList.add('hidden');
  $('serveBtn').classList.add('hidden');
  updateHUD();
}

function secondServeStage(bounceSide) {
  // ball has bounced on the server's own side → send it over
  const who = G.server;
  const sign = who === 'me' ? -1 : 1;  // now toward the opponent
  G.serveStage = 2;
  const aimX = clamp(G.serveAimX + rnd(-0.08, 0.08), -0.62, 0.62);
  const target = new THREE.Vector3(aimX, CFG.tableY, sign * rnd(0.85, 1.12));
  const from = ball.pos.clone();
  const v = solveShot(from, target, 5.1);
  ball.vel.copy(v);
  ball.spin.set(rnd(-0.4, 0.4), 0, 0);
  sfx.hit(0.34, false);
  spawnRing(from, 0xa8ecff, 0.055, 0.32, 0.009);
}

function onBounce(side, impact) {
  if (!G.canScore && G.state !== 'toss') return;
  if (G.state === 'rally') G.rally += 0;
  if (G.serveStage === 1) {
    if (side === G.server) { secondServeStage(side); }
    else { awardPoint(other(G.server), 'サーブアウト'); }
    return;
  }
  // normal bounce
  sfx.bounce(clamp(impact / 7, 0.15, 1));
  spawnTableRipple(ball.pos, clamp(impact / 8, 0.2, 1));
  const hitter = ball.lastHit;
  if (hitter && side === hitter && G.serveStage !== 1) {
    awardPoint(other(hitter), '自陣バウンド');
    return;
  }
  ball.lastBounce = side;
}

function onNet(kind) {
  if (kind === 'hit') {
    sfx.net();
    if (G.canScore && Math.random() < 0.5) showToast('ネット！', '', 'small');
  } else {
    sfx.net();
    G.netIn = true;
  }
}

function onFloor() {
  if (!G.canScore) return;
  const hitter = ball.lastHit;
  if (!hitter) { awardPoint(other(G.server), 'サーブミス'); return; }
  if (ball.lastBounce && ball.lastBounce !== hitter) {
    awardPoint(hitter, ball.lastBounce === 'cpu' ? '相手陣バウンド' : 'ナイスコース');
  } else {
    awardPoint(other(hitter), 'アウト');
  }
}

/* ---------------------------------------------------------
   11. hits
--------------------------------------------------------- */
function doPlayerHit(x, y, dx, dy) {
  const swingMag = Math.min(Math.hypot(paddle.vx, paddle.vy), 6);
  const isSmash = (y > 1.24 && swingMag > 1.15) || (paddle.vy < -2.2 && y > 1.05);

  let power = (7.6 + swingMag * 1.55) * (1 + Math.min(G.rally, 40) * 0.018);
  let targetX = clamp(paddle.vx * 0.30 + dx * 1.7 + rnd(-0.045, 0.045), -0.66, 0.66);
  let targetZ = rnd(0.78, 1.16);

  if (isSmash) {
    power = 11.6 + Math.min(swingMag, 5) * 0.95;
    targetZ = rnd(0.52, 0.95);
    targetX = clamp(paddle.vx * 0.34 + dx * 1.2 + rnd(-0.10, 0.10), -0.62, 0.62);
  } else if (y < 0.94) {
    // low ball → lift it
    power *= 0.92;
    targetZ = rnd(1.0, 1.22);
  }
  power = clamp(power, 4.6, 19.0);

  const from = new THREE.Vector3(x, y, CFG.paddleZ - 0.035);
  const target = new THREE.Vector3(targetX, CFG.tableY, -targetZ);
  const v = solveShot(from, target, power);
  ball.pos.set(x, y, CFG.paddleZ - 0.02);
  ball.vel.copy(v);
  ball.spin.set(clamp(-paddle.vx * 0.55, -2.2, 2.2), 0, clamp(paddle.vy * 0.18, -1.2, 1.2));
  ball.lastHit = 'me';
  ball.lastBounce = null;

  G.lastHit = 'me';
  G.serveStage = 0;
  G.netIn = false;
  G.rally++;
  if (G.rally > G.bestRally) { G.bestRally = G.rally; }
  updateSpeed(ball.vel.length());
  updateHUD();

  paddle.punch = 1;
  paddle.tilt = clamp(paddle.vx * 0.035, -0.4, 0.4);

  const power01 = clamp(power / 15, 0.15, 1);
  sfx.hit(power01, isSmash);
  spawnRing(ball.pos.clone(), isSmash ? 0xfff0a8 : 0xbfefff, isSmash ? 0.08 : 0.055, 0.38, 0.012);
  spawnFlash(ball.pos.clone(), isSmash ? 0xffe9a0 : 0xcfeeff, isSmash ? 0.42 : 0.26);
  spawnSparks(ball.pos.clone(), v.clone().normalize(), power01);
  if (isSmash) {
    spawnStrikeLines(ball.pos.clone(), v.clone().normalize(), power01);
    shakeCamera(0.09 + power01 * 0.10, 0.3);
    flashScreen();
    showToast('スマッシュ！', `${Math.round(ball.vel.length() * 3.6)} km/h`, 'small');
  }
}

function doCpuHit(x, y) {
  const d = DIFF[G.diff];
  const swingMag = Math.min(Math.hypot(ai.vx, ai.vy), 5);
  const isSmash = y > 1.22 && Math.random() < d.smash;
  let power = (6.6 + swingMag * 0.9 + rnd(-0.4, 0.6)) * d.power * (1 + Math.min(G.rally, 40) * 0.018);
  let targetX = clamp(rnd(-0.68, 0.68) + ai.vx * 0.12, -0.72, 0.72);
  let targetZ = rnd(0.72, 1.14);
  if (isSmash) {
    power = (11.2 + rnd(0, 3.2)) * d.power;
    targetZ = rnd(0.5, 0.9);
    targetX = clamp(rnd(-0.55, 0.55), -0.62, 0.62);
  }
  // error → sometimes wide / short
  const err = d.err;
  if (Math.random() < err * 0.85) targetX = clamp(targetX + rnd(-0.5, 0.5) * (err > 0.15 ? 1.7 : 1.0), -0.95, 0.95);
  if (Math.random() < err * 0.5) targetZ = rnd(1.18, 1.42);
  // the odd unforced error keeps points moving
  if (Math.random() < d.miss) {
    if (Math.random() < 0.55) targetX = (Math.random() < 0.5 ? -1 : 1) * rnd(1.02, 1.25);
    else targetZ = rnd(1.5, 1.75);
    power *= rnd(0.9, 1.15);
  }
  power = clamp(power, 4.0, 18.0);

  const from = new THREE.Vector3(x, y, CFG.aiZ + 0.035);
  const target = new THREE.Vector3(targetX, CFG.tableY, targetZ);
  const v = solveShot(from, target, power);
  ball.pos.set(x, y, CFG.aiZ + 0.02);
  ball.vel.copy(v);
  ball.spin.set(clamp(-ai.vx * 0.4, -2, 2), 0, 0);
  ball.lastHit = 'cpu';
  ball.lastBounce = null;

  G.lastHit = 'cpu';
  G.serveStage = 0;
  G.netIn = false;
  G.rally++;
  updateSpeed(ball.vel.length());
  updateHUD();

  ai.punch = 1;
  ai.tilt = clamp(ai.vx * 0.04, -0.4, 0.4);
  sfx.hit(clamp(power / 15, 0.15, 1), isSmash);
  spawnRing(ball.pos.clone(), isSmash ? 0xffc8a8 : 0xcfeaff, isSmash ? 0.075 : 0.05, 0.36, 0.011);
  spawnFlash(ball.pos.clone(), isSmash ? 0xffbfa0 : 0xd8f0ff, isSmash ? 0.36 : 0.22);
  spawnSparks(ball.pos.clone(), v.clone().normalize(), clamp(power / 15, 0.2, 1));
  if (isSmash) {
    spawnStrikeLines(ball.pos.clone(), v.clone().normalize(), 0.8);
    shakeCamera(0.055, 0.25);
  }
}

/* ---------------------------------------------------------
   12. update: paddles / AI / ball
--------------------------------------------------------- */
const keys = {};
function updatePaddle(dt) {
  const sp = 1.55 * dt;
  if (keys.ArrowLeft || keys.KeyA) paddle.tx = clamp(paddle.tx - sp, CFG.xMin, CFG.xMax);
  if (keys.ArrowRight || keys.KeyD) paddle.tx = clamp(paddle.tx + sp, CFG.xMin, CFG.xMax);
  if (keys.ArrowUp || keys.KeyW) paddle.ty = clamp(paddle.ty + sp, CFG.yMin, CFG.yMax);
  if (keys.ArrowDown || keys.KeyS) paddle.ty = clamp(paddle.ty - sp, CFG.yMin, CFG.yMax);

  const prevX = paddle.x, prevY = paddle.y;
  const k = 1 - Math.exp(-30 * dt);
  paddle.x += (paddle.tx - paddle.x) * k;
  paddle.y += (paddle.ty - paddle.y) * k;

  // soft assist: nudge toward incoming ball when close
  const assist = DIFF[G.diff].assist;
  if (G.canScore && ball.vel.z > 0.4) {
    const c = predictCrossing(CFG.paddleZ, 1.2);
    if (c && c.t < 0.6) {
      const dx = c.x - paddle.x, dy = c.y - paddle.y;
      const dd = Math.hypot(dx, dy);
      if (dd < assist && dd > 0.002) {
        const pull = Math.min(dd, 1.5 * dt);
        paddle.x += (dx / dd) * pull;
        paddle.y += (dy / dd) * pull;
      }
    }
  }

  paddle.vx = (paddle.x - prevX) / Math.max(dt, 1e-4);
  paddle.vy = (paddle.y - prevY) / Math.max(dt, 1e-4);
  paddle.punch = Math.max(0, paddle.punch - dt * 4.5);
  paddle.tilt *= (1 - Math.min(1, dt * 8));

  // visual
  const punchZ = -paddle.punch * 0.10;
  playerPaddle.position.set(paddle.x, paddle.y, CFG.paddleZ + punchZ);
  playerPaddle.rotation.set(-0.46 + paddle.punch * 0.26, paddle.tilt * 0.6, paddle.tilt * 0.5);

  // fade the blade when the ball is behind it (never hide the ball)
  const near = ball.active ? ball.pos.distanceTo(new THREE.Vector3(paddle.x, paddle.y, CFG.paddleZ)) : 9;
  const targetOpacity = near < 0.45 ? 0.16 : 0.46;
  playerPaddle.userData.bladeMat.opacity = damp(playerPaddle.userData.bladeMat.opacity, targetOpacity, 8, dt);
}

function updateAI(dt) {
  const d = DIFF[G.diff];
  const prevX = ai.x, prevY = ai.y;

  if (G.state === 'serve' && G.server === 'cpu') {
    ai.tx = Math.sin(time * 1.1) * 0.2;
    ai.ty = 1.04;
    ai.timer -= dt;
    if (ai.timer <= 0) startServe('cpu');
  } else if (G.state === 'toss' && G.lastHit === 'cpu') {
    ai.ty = 1.15;
  } else if (G.canScore && ball.vel.z < -0.25) {
    ai.trackT += dt;
    if (ai.trackT > d.react) {
      const c = predictCrossing(CFG.aiZ, 2.0);
      if (c) {
        ai.errT -= dt;
        if (ai.errT <= 0) {
          ai.errT = rnd(0.35, 0.7);
          ai.errX = rnd(-1, 1) * d.err;
          ai.errY = rnd(-0.45, 1) * d.err * 1.3;
        }
        ai.tx = clamp(c.x + ai.errX, -1.05, 1.05);
        ai.ty = clamp(c.y + ai.errY, 0.64, 1.86);
      }
    }
  } else {
    ai.tx = 0;
    ai.ty = 1.06;
    ai.trackT = 0;
  }

  const dx = ai.tx - ai.x, dy = ai.ty - ai.y;
  const dist = Math.hypot(dx, dy);
  const spd = d.speed * (G.state === 'serve' || G.state === 'toss' ? 0.7 : 1);
  const step = Math.min(dist, spd * dt);
  if (dist > 1e-5) {
    ai.x += (dx / dist) * step;
    ai.y += (dy / dist) * step;
  }
  ai.vx = (ai.x - prevX) / Math.max(dt, 1e-4);
  ai.vy = (ai.y - prevY) / Math.max(dt, 1e-4);
  ai.punch = Math.max(0, ai.punch - dt * 4.5);
  ai.tilt *= (1 - Math.min(1, dt * 8));

  cpuPaddle.position.set(ai.x, ai.y, CFG.aiZ + ai.punch * 0.10);
  cpuPaddle.rotation.set(0.46 - ai.punch * 0.26, ai.tilt * 0.6, ai.tilt * 0.5);
}

/* detects a paddle-plane crossing for one side */
function tryHit(prev, cur, side) {
  const pz = side === 'me' ? CFG.paddleZ : CFG.aiZ;
  const crossed = side === 'me' ? (prev.z < pz && cur.z >= pz) : (prev.z > pz && cur.z <= pz);
  if (!crossed) return;
  const f = Math.abs(pz - prev.z) / (Math.abs(cur.z - prev.z) + 1e-9);
  const x = lerp(prev.x, cur.x, f);
  const y = lerp(prev.y, cur.y, f);
  const p = side === 'me' ? paddle : ai;
  const dx = x - p.x, dy = y - p.y;
  if (Math.hypot(dx, dy) > CFG.reach) return;
  if (ball.lastHit === side) return;
  if (side === 'me') doPlayerHit(x, y, dx, dy);
  else doCpuHit(x, y);
}

/* ---------------------------------------------------------
   13. ball update
--------------------------------------------------------- */
const _prev = new THREE.Vector3();
function updateBall(dt) {
  if (G.state === 'serve') {
    const who = G.server;
    const px = who === 'me' ? paddle.x : ai.x;
    const py = who === 'me' ? paddle.y : ai.y;
    const pz = who === 'me' ? CFG.paddleZ : CFG.aiZ;
    const bob = Math.sin(time * 2.4) * 0.012;
    ball.pos.set(px, py + 0.235 + bob, pz + (who === 'me' ? -0.03 : 0.03));
    ball.vel.set(0, 0, 0);
    ball.active = true;
    return;
  }
  if (G.state === 'toss') {
    G.tossT += dt;
    // simple ballistic toss (no scoring)
    ball.vel.y -= CFG.g * dt;
    ball.pos.addScaledVector(ball.vel, dt);
    // follow the paddle horizontally a bit
    const p = G.lastHit === 'me' ? paddle : ai;
    ball.pos.x = lerp(ball.pos.x, p.x, 1 - Math.exp(-6 * dt));
    if (G.tossT > 0.30) strikeServe();
    return;
  }
  if (G.state !== 'rally' && G.state !== 'point') return;

  const speed = ball.vel.length();
  const steps = clamp(Math.ceil((speed * dt) / 0.007), 1, 26);
  const h = dt / steps;

  for (let i = 0; i < steps; i++) {
    _prev.copy(ball.pos);
    stepPhysics(ball, h);
    if (G.state === 'rally') {
      tryHit(_prev, ball.pos, 'me');
      if (G.state === 'rally') tryHit(_prev, ball.pos, 'cpu');
    }
    if (ev.bounce) onBounce(ev.bounce, ev.bounceImpact);
    if (ev.net) onNet(ev.net);
    if (G.state !== 'rally' && G.state !== 'point') break;
    if (ev.floor) { onFloor(); break; }
    if (ball.pos.y > 8 || Math.abs(ball.pos.x) > 7 || Math.abs(ball.pos.z) > 9) {
      if (G.canScore) onFloor();
      break;
    }
  }
  // spin-driven visual rotation
  ballMesh.rotation.x += ball.vel.z * dt * 2.2;
  ballMesh.rotation.z -= ball.vel.x * dt * 2.2;
}

/* ---------------------------------------------------------
   14. visuals each frame
--------------------------------------------------------- */
let trailAcc = 0;
function updateBallVisual(dt) {
  ballMesh.position.copy(ball.pos);
  ballMesh.visible = ball.active;
  ballGlow.position.copy(ball.pos);
  const sp = ball.vel.length();
  ballGlow.scale.setScalar(0.062 + clamp(sp / 70, 0, 0.04));

  // shadow blob
  const overTable = Math.abs(ball.pos.x) < CFG.halfW && Math.abs(ball.pos.z) < CFG.halfL;
  const groundY = overTable ? CFG.tableY + 0.003 : 0.006;
  ballShadow.position.set(ball.pos.x, groundY, ball.pos.z);
  const hgt = clamp((ball.pos.y - groundY) / 2.2, 0, 1);
  ballShadow.scale.setScalar(0.11 + hgt * 0.2);
  ballShadow.material.opacity = 0.27 * (1 - hgt * 0.8);

  // trail (interpolated so it stays smooth even on slow frames)
  trailAcc += dt;
  if (trailAcc > 1 / 120) {
    trailAcc = 0;
    const fx = trailHist[0].x, fy = trailHist[0].y, fz = trailHist[0].z;
    const dx = ball.pos.x - fx, dy = ball.pos.y - fy, dz = ball.pos.z - fz;
    const seg = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const n = clamp(Math.ceil(seg / 0.045), 1, 10);
    for (let k = 0; k < n; k++) {
      for (let i = trailHist.length - 1; i > 0; i--) trailHist[i].copy(trailHist[i - 1]);
      const t = (k + 1) / n;
      trailHist[0].set(fx + dx * t, fy + dy * t, fz + dz * t);
    }
  }
  const showTrail = ball.active && sp > 3.2 && (G.state === 'rally' || G.state === 'point');
  for (let i = 0; i < TRAIL_N; i++) {
    trailPos[i * 3] = trailHist[i].x;
    trailPos[i * 3 + 1] = trailHist[i].y;
    trailPos[i * 3 + 2] = trailHist[i].z;
    const a = showTrail ? Math.pow(1 - i / TRAIL_N, 1.55) * clamp((sp - 2.2) / 7, 0, 1) * 1.25 : 0;
    trailCol[i * 3] = a; trailCol[i * 3 + 1] = a * 0.96; trailCol[i * 3 + 2] = a;
  }
  trailGeo.attributes.position.needsUpdate = true;
  trailGeo.attributes.color.needsUpdate = true;

  // soft landing guide only on easy
  if (G.diff === 'easy' && G.canScore && ball.vel.z > 0.5 && ball.pos.z < 0.6) {
    const b = predictBounce('me');
    if (b && b.t < 1.6) {
      marker.position.set(b.x, CFG.tableY + 0.006, b.z);
      marker.material.opacity = 0.16 + Math.sin(time * 6) * 0.06;
      marker.visible = true;
    } else marker.visible = false;
  } else marker.visible = false;
}

/* ---------------------------------------------------------
   15. camera
--------------------------------------------------------- */
let camTarget = new THREE.Vector3(0, 0.86, -0.25);
const camPos = new THREE.Vector3(0, 2.6, 4.1);
let shakeAmp = 0, shakeT = 0;
function shakeCamera(amp, dur) {
  shakeAmp = Math.max(shakeAmp, amp);
  shakeT = Math.max(shakeT, dur);
}
function flashScreen() {
  const f = $('flash');
  f.classList.remove('on'); void f.offsetWidth; f.classList.add('on');
}
function playCamera(dt) {
  const a = window.innerWidth / Math.max(1, window.innerHeight);
  let pos, look, fov;
  if (G.state === 'menu' || !G.started) {
    G.menuT += dt;
    const ang = Math.sin(G.menuT * 0.16) * 0.42;
    const r = 4.35;
    pos = new THREE.Vector3(Math.sin(ang) * r, 2.25 + Math.sin(G.menuT * 0.23) * 0.08, Math.cos(ang) * r);
    look = new THREE.Vector3(0, 0.92, -0.35);
    fov = a < 0.8 ? 56 : 40;
  } else if (a < 0.72) {
    pos = new THREE.Vector3(0, 2.62, 4.55);
    look = new THREE.Vector3(0, 0.87, -0.3);
    fov = 58;
  } else if (a < 1.05) {
    pos = new THREE.Vector3(0, 2.95, 4.25);
    look = new THREE.Vector3(0, 0.9, -0.22);
    fov = 52;
  } else {
    pos = new THREE.Vector3(0, 2.52, 3.92);
    look = new THREE.Vector3(0, 0.9, -0.26);
    fov = 39;
    if (a > 2.0) { pos.z = 3.55; pos.y = 2.35; fov = 35; }
  }
  const k = 1 - Math.exp(-(G.state === 'menu' ? 3.0 : 5.5) * dt);
  camPos.lerp(pos, k);
  camTarget.lerp(look, k);
  camera.fov = damp(camera.fov, fov, 4, dt);
  camera.updateProjectionMatrix();

  shakeT = Math.max(0, shakeT - dt);
  shakeAmp *= Math.exp(-6 * dt);
  const sx = shakeAmp * (Math.sin(time * 97) + Math.sin(time * 61) * 0.6);
  const sy = shakeAmp * (Math.sin(time * 83) * 0.7 + Math.sin(time * 41) * 0.5);
  camera.position.set(camPos.x + sx, camPos.y + sy, camPos.z);
  camera.lookAt(camTarget);
}

/* ---------------------------------------------------------
   16. crowd idle animation
--------------------------------------------------------- */
function updateCrowd(dt) {
  const crowd = scene.userData.crowd;
  const data = scene.userData.crowdData;
  const dummy = scene.userData.dummy;
  if (!crowd || !data) return;
  const excite = G.state === 'rally' ? 1 : 0.35;
  for (let i = 0; i < data.length; i++) {
    const d = data[i];
    const bob = Math.sin(time * d.sp * 2.2 + d.ph) * 0.035 * excite;
    dummy.position.set(d.x, d.y + bob, d.z);
    dummy.rotation.set(0, d.rot, 0);
    dummy.scale.setScalar(d.sc);
    dummy.updateMatrix();
    crowd.setMatrixAt(i, dummy.matrix);
  }
  crowd.instanceMatrix.needsUpdate = true;
}

/* ---------------------------------------------------------
   17. input
--------------------------------------------------------- */
const pointer = { down: false, id: null, sx: 0, sy: 0, moved: 0, t0: 0, startTx: 0, startTy: 0 };
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
const planeZ = new THREE.Plane(new THREE.Vector3(0, 0, 1), -CFG.paddleZ);
const hitPt = new THREE.Vector3();

function mapAbsolute(e) {
  const r = canvas.getBoundingClientRect();
  ndc.x = ((e.clientX - r.left) / r.width) * 2 - 1;
  ndc.y = -((e.clientY - r.top) / r.height) * 2 + 1;
  raycaster.setFromCamera(ndc, camera);
  if (raycaster.ray.intersectPlane(planeZ, hitPt)) {
    paddle.tx = clamp(hitPt.x, CFG.xMin, CFG.xMax);
    paddle.ty = clamp(hitPt.y, CFG.yMin, CFG.yMax);
  }
}

canvas.addEventListener('pointerdown', (e) => {
  sfx.ensure();
  if (e.pointerType === 'mouse') {
    mapAbsolute(e);
    pointer.down = true; pointer.moved = 0; pointer.t0 = performance.now();
  } else {
    pointer.down = true; pointer.id = e.pointerId;
    pointer.sx = e.clientX; pointer.sy = e.clientY;
    pointer.moved = 0; pointer.t0 = performance.now();
    pointer.startTx = paddle.tx; pointer.startTy = paddle.ty;
    try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
  }
}, { passive: true });

canvas.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'mouse') { mapAbsolute(e); return; }
  if (!pointer.down || e.pointerId !== pointer.id) return;
  const r = canvas.getBoundingClientRect();
  const dx = e.clientX - pointer.sx;
  const dy = e.clientY - pointer.sy;
  pointer.moved = Math.max(pointer.moved, Math.hypot(dx, dy));
  paddle.tx = clamp(pointer.startTx + (dx / r.width) * 2.25, CFG.xMin, CFG.xMax);
  paddle.ty = clamp(pointer.startTy - (dy / r.height) * 1.75, CFG.yMin, CFG.yMax);
}, { passive: true });

function endPointer(e) {
  if (G.state === 'serve' && G.server === 'me') {
    const dt = performance.now() - pointer.t0;
    if (pointer.moved < 14 && dt < 420) playerServe();
  }
  pointer.down = false; pointer.id = null;
}
canvas.addEventListener('pointerup', (e) => {
  if (e.pointerType === 'mouse') {
    const dt = performance.now() - pointer.t0;
    if (G.state === 'serve' && G.server === 'me' && pointer.moved < 10 && dt < 420) playerServe();
    pointer.down = false;
  } else if (e.pointerId === pointer.id) endPointer(e);
}, { passive: true });
canvas.addEventListener('pointercancel', () => { pointer.down = false; pointer.id = null; });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

window.addEventListener('keydown', (e) => {
  keys[e.code] = true;
  if (e.code === 'Space') {
    e.preventDefault();
    sfx.ensure();
    if (G.state === 'menu') startGame();
    else if (G.state === 'serve' && G.server === 'me') playerServe();
  }
  if (e.code === 'Enter' || e.code === 'NumpadEnter') {
    if (G.state === 'menu') startGame();
    else if (G.state === 'over') startGame();
  }
});
window.addEventListener('keyup', (e) => { keys[e.code] = false; });

/* ---------------------------------------------------------
   18. UI wiring
--------------------------------------------------------- */
let selectedDiff = 'normal';

function selectDiff(d) {
  selectedDiff = d;
  G.diff = d;
  document.querySelectorAll('.diff-btn').forEach(b => b.classList.toggle('active', b.dataset.diff === d));
  setText('diffNum', DIFF[d].label);
}

document.querySelectorAll('.diff-btn').forEach(btn => {
  btn.addEventListener('click', () => { selectDiff(btn.dataset.diff); sfx.ui(); });
});

function startGame() {
  sfx.ensure();
  G.diff = selectedDiff;
  G.score.me = 0; G.score.cpu = 0;
  G.rally = 0; G.lastSpeedKmh = 0;
  G.firstServer = 'me';
  G.pendingEnd = null;
  G.started = true;
  G.state = 'serve';
  G.server = 'me';
  // reset
  paddle.x = 0; paddle.y = 1.02; paddle.tx = 0; paddle.ty = 1.02;
  ai.x = 0; ai.y = 1.02;
  try { G.bestRally = Number(localStorage.getItem('ppa_best_rally')) || 0; } catch (e) { G.bestRally = 0; }
  $('title').classList.add('hidden');
  $('result').classList.add('hidden');
  $('hud').classList.remove('hidden');
  placeServeBall();
  nextServe();
  updateHUD();
  showToast('試合開始', '11点マッチ / ' + DIFF[G.diff].label, 'small');
  sfx.ui();
}
$('startBtn').addEventListener('click', startGame);
$('retryBtn').addEventListener('click', () => { $('result').classList.add('hidden'); startGame(); });
$('menuBtn').addEventListener('click', () => {
  $('result').classList.add('hidden');
  $('hud').classList.add('hidden');
  $('title').classList.remove('hidden');
  $('prompt').classList.add('hidden');
  $('serveBtn').classList.add('hidden');
  G.state = 'menu';
  G.started = false;
  ball.active = false;
});
$('serveBtn').addEventListener('click', (e) => { e.stopPropagation(); playerServe(); });
$('muteBtn').addEventListener('click', () => {
  sfx.ensure();
  sfx.setMuted(!sfx.muted);
  $('muteIcon').textContent = sfx.muted ? '✕' : '♪';
  $('muteBtn').classList.toggle('off', sfx.muted);
});

function endGame(winner) {
  G.state = 'over';
  ball.active = false;
  $('result').classList.remove('hidden');
  $('hud').classList.add('hidden');
  $('prompt').classList.add('hidden');
  $('serveBtn').classList.add('hidden');
  const win = winner === 'me';
  $('resTitle').textContent = win ? 'WIN' : 'LOSE';
  $('resTitle').classList.toggle('lose', !win);
  $('resKicker').textContent = win ? 'MATCH WON' : 'MATCH LOST';
  $('resMe').textContent = String(G.score.me);
  $('resCpu').textContent = String(G.score.cpu);
  $('resRally').textContent = String(G.bestRally);
  $('resSpeed').innerHTML = String(G.maxSpeed) + '<i>km/h</i>';
  $('resDiff').textContent = DIFF[G.diff].label;
  if (win) sfx.win(); else sfx.lose();
  if (win) { spawnRing(new THREE.Vector3(0, 1.2, 0), 0xfff0a8, 0.4, 0.9, 0.05); }
}

/* ---------------------------------------------------------
   19. main loop
--------------------------------------------------------- */
let lastFrame = performance.now();
function update(dt) {
  time += dt;
  updatePaddle(dt);
  updateAI(dt);
  updateBall(dt);
  updateBallVisual(dt);
  updateEffects(dt);
  updateCrowd(dt);
  playCamera(dt);

  if (G.state === 'point') {
    G.pointT += dt;
    if (G.pointT > 1.15) {
      if (!checkGameEnd()) nextServe();
      G.pointT = -999;
    }
  }
}

let renderEnabled = true;
let timeScale = 1;
function frame() {
  requestAnimationFrame(frame);
  const now = performance.now();
  let dt = (now - lastFrame) / 1000;
  lastFrame = now;
  if (!(dt > 0)) dt = 0.016;
  dt = Math.min(dt, 0.05) * timeScale;
  if (dt > 0.12) dt = 0.12;
  update(dt);
  if (renderEnabled) renderer.render(scene, camera);
}

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', () => setTimeout(resize, 120));

/* ---------------------------------------------------------
   20. boot
--------------------------------------------------------- */
function boot() {
  buildLights();
  buildTable();
  buildNet();
  buildArena();
  resize();
  updateHUD();
  try { G.bestRally = Number(localStorage.getItem('ppa_best_rally')) || 0; } catch (e) { G.bestRally = 0; }
  try { G.maxSpeed = Number(localStorage.getItem('ppa_best_speed')) || 0; } catch (e) { G.maxSpeed = 0; }
  $('bestNum').textContent = String(G.bestRally);
  frame();
  setTimeout(() => {
    const el = $('loading');
    if (el) el.classList.add('done');
  }, 200);
}
(function startBoot() {
  const go = () => boot();
  if (document.fonts && document.fonts.load) {
    Promise.race([
      Promise.all([
        document.fonts.load('700 46px "PPA Sans"'),
        document.fonts.load('400 14px "PPA Sans"'),
      ]).catch(() => {}),
      new Promise((r) => setTimeout(r, 1800)),
    ]).then(go, go);
  } else go();
})();

/* ---------------------------------------------------------
   21. debug hook (read-only + test helpers)
--------------------------------------------------------- */
window.__pp = {
  get state() { return G.state; },
  get canScore() { return G.canScore; },
  get scores() { return { me: G.score.me, cpu: G.score.cpu }; },
  get rally() { return G.rally; },
  get bestRally() { return G.bestRally; },
  get server() { return G.server; },
  get ball() { return { p: ball.pos.toArray(), v: ball.vel.toArray() }; },
  get paddle() { return { x: paddle.x, y: paddle.y, tx: paddle.tx, ty: paddle.ty }; },
  get lastSpeed() { return G.lastSpeedKmh || 0; },
  get lastReason() { return G.lastReason || ''; },
  get options() { return { xMin: CFG.xMin, xMax: CFG.xMax, yMin: CFG.yMin, yMax: CFG.yMax }; },
  predict(z = CFG.paddleZ) { return predictCrossing(z, 1.2); },
  screenFor(x, y) {
    const v = new THREE.Vector3(x, y, CFG.paddleZ).project(camera);
    return { x: (v.x * 0.5 + 0.5) * window.innerWidth, y: (-v.y * 0.5 + 0.5) * window.innerHeight };
  },
  start() { startGame(); },
  serve() { playerServe(); },
  setDiff(d) { selectDiff(d); },
  setRender(v) { renderEnabled = !!v; },
  setTimeScale(v) { timeScale = Math.max(0.2, Math.min(6, Number(v) || 1)); },
  rules(me, cpu) {
    return {
      server: computeServer(me, cpu),
      over: (me >= G.target || cpu >= G.target) && Math.abs(me - cpu) >= 2,
    };
  },
  setMatchTarget(n) { G.target = Math.max(2, Math.min(21, Number(n) || 11)); },
  refreshTextures() {
    let n = 0;
    scene.traverse(o => {
      const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
      mats.forEach(m => { if (m.map) { m.map.needsUpdate = true; n++; } if (m.emissiveMap) m.emissiveMap.needsUpdate = true; });
    });
    return n;
  },
  setShadows(v) { renderer.shadowMap.enabled = !!v; scene.traverse(o => { if (o.material) o.material.needsUpdate = true; }); },
  info() { const i = renderer.info; return { calls: i.render.calls, tris: i.render.triangles, geos: i.memory.geometries, tex: i.memory.textures, progs: i.programs ? i.programs.length : -1 }; },
};
