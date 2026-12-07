import * as THREE from 'three';
import { mulberry32 } from '../materials';

/**
 * Materials for the grand architecture (dome, vault, galleries, columns,
 * busts): cream veined marble, water-gilt mouldings, wrought iron, coffered
 * plaster / oak with concealed cove up-lighting, a painted-sky fresco for the
 * dome cap and a day/night sky disc for the oculus. Everything is procedural
 * (Canvas2D) and owned by GrandMaterials, so dispose() frees it all.
 */

type Ctx = CanvasRenderingContext2D;

function canvas2d(w: number, h = w): { canvas: HTMLCanvasElement; ctx: Ctx } {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas2D unavailable');
  return { canvas, ctx };
}

function tex(canvas: HTMLCanvasElement, srgb = true, repeat = true): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  if (repeat) {
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
  }
  t.anisotropy = 8;
  return t;
}

// --- periodic 2D value noise (tiles in both axes at the given period) ------

function hash2(x: number, y: number, seed: number): number {
  let h = (x * 374761393 + y * 668265263 + seed * 144665) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function pnoise(x: number, y: number, px: number, py: number, seed: number): number {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const sx = xf * xf * (3 - 2 * xf), sy = yf * yf * (3 - 2 * yf);
  const w = (i: number, j: number) => hash2(((i % px) + px) % px, ((j % py) + py) % py, seed);
  const a = w(xi, yi), b = w(xi + 1, yi), c = w(xi, yi + 1), d = w(xi + 1, yi + 1);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

function pfbm(x: number, y: number, px: number, py: number, seed: number, oct = 5): number {
  let a = 0.5, f = 1, s = 0, n = 0;
  for (let i = 0; i < oct; i++) {
    s += a * pnoise(x * f, y * f, px * f, py * f, seed + i * 31);
    n += a;
    a *= 0.5;
    f *= 2;
  }
  return s / n;
}

// --- textures ---------------------------------------------------------------

/** Cream Carrara-ish marble: warm ground, soft cloudy body, thin grey-gold veins. Tiles seamlessly. */
function drawMarble(ctx: Ctx, size: number): void {
  const img = ctx.createImageData(size, size);
  const P = 4;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x / size) * P;
      const v = (y / size) * P;
      const body = pfbm(u, v, P, P, 7, 4);
      const turb = pfbm(u * 1.5 + 3, v * 1.5, P * 1.5, P * 1.5, 13, 5);
      const vein = Math.abs(Math.sin((u * 0.9 + v * 0.55 + turb * 3.2) * Math.PI));
      const fine = Math.abs(Math.sin((u * 2.1 - v * 1.3 + turb * 5.0) * Math.PI));
      const vv = Math.pow(1 - vein, 14) * 0.55 + Math.pow(1 - fine, 22) * 0.3;
      const base = 0.9 + (body - 0.5) * 0.12;
      const r = 236 * base - vv * 70;
      const g = 226 * base - vv * 72;
      const b = 206 * base - vv * 62;
      const i = (y * size + x) * 4;
      img.data[i] = Math.max(0, Math.min(255, r));
      img.data[i + 1] = Math.max(0, Math.min(255, g));
      img.data[i + 2] = Math.max(0, Math.min(255, b));
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
}

/**
 * Painted-sky fresco for the dome cap. U wraps around the dome (seamless),
 * V runs from the coffered band (v = 0, bottom of the canvas) up to the
 * oculus (v = 1). Warm horizon haze → luminous azure, drifting cumulus,
 * golden glory radiating from the oculus, gilt Greek-key border at the base.
 */
function drawFresco(ctx: Ctx, W: number, H: number): void {
  const img = ctx.createImageData(W, H);
  const PX = 6;
  for (let y = 0; y < H; y++) {
    const v = 1 - y / H; // 0 at the bottom (cap base) → 1 at the oculus
    for (let x = 0; x < W; x++) {
      const u = x / W;
      // Sky gradient: warm cream haze at the base → soft azure → pale golden glory at the oculus.
      const t = v;
      let r = 228 - 110 * t + 130 * Math.pow(t, 6);
      let g = 214 - 62 * t + 70 * Math.pow(t, 6);
      let b = 182 + 36 * t - 10 * Math.pow(t, 6);
      // Cumulus: periodic fbm, thinned toward the oculus.
      const n = pfbm(u * PX, v * 3, PX, 64, 101, 6);
      const n2 = pfbm(u * PX * 2 + 7, v * 6, PX * 2, 64, 77, 4);
      const cloud = THREE.MathUtils.smoothstep(n * 0.85 + n2 * 0.25, 0.5, 0.78) * (1 - Math.pow(t, 2.2) * 0.85);
      const shade = 0.82 + 0.18 * n2;
      r = r * (1 - cloud) + 250 * shade * cloud;
      g = g * (1 - cloud) + 242 * shade * cloud;
      b = b * (1 - cloud) + 226 * shade * cloud;
      // Faint golden rays from the oculus.
      const ray = Math.pow(Math.abs(Math.sin(u * Math.PI * 32)), 18) * Math.pow(t, 1.5) * 0.22;
      r += 40 * ray;
      g += 28 * ray;
      const i = (y * W + x) * 4;
      img.data[i] = Math.max(0, Math.min(255, r));
      img.data[i + 1] = Math.max(0, Math.min(255, g));
      img.data[i + 2] = Math.max(0, Math.min(255, b));
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  // Gilt border at the base: rules + a Greek key band.
  const bh = Math.round(H * 0.07);
  const y0 = H - bh;
  ctx.fillStyle = '#4a3420';
  ctx.fillRect(0, y0, W, bh);
  ctx.fillStyle = '#d6ac55';
  ctx.fillRect(0, y0, W, 3);
  ctx.fillRect(0, H - 3, W, 3);
  ctx.strokeStyle = '#d6ac55';
  ctx.lineWidth = 3;
  const k = bh - 12;
  for (let x = 0; x < W; x += k * 1.25) {
    const yy = y0 + 6;
    ctx.beginPath();
    ctx.moveTo(x, yy + k);
    ctx.lineTo(x, yy);
    ctx.lineTo(x + k, yy);
    ctx.lineTo(x + k, yy + k * 0.75);
    ctx.lineTo(x + k * 0.3, yy + k * 0.75);
    ctx.lineTo(x + k * 0.3, yy + k * 0.3);
    ctx.lineTo(x + k * 0.65, yy + k * 0.3);
    ctx.stroke();
  }
  // Stars of gilt scattered in the upper sky (Admont-style accents).
  const rand = mulberry32(41);
  ctx.fillStyle = 'rgba(232,196,110,0.85)';
  for (let s = 0; s < 70; s++) {
    const x = rand() * W;
    const y = H * (0.05 + rand() * 0.45);
    const r = 2 + rand() * 2.5;
    ctx.beginPath();
    for (let p = 0; p < 10; p++) {
      const a = (p / 10) * Math.PI * 2 - Math.PI / 2;
      const rr = p % 2 === 0 ? r : r * 0.42;
      ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
    }
    ctx.closePath();
    ctx.fill();
  }
}

/** Oculus sky — day: luminous zenith blue with high cloud wisps. */
function drawSkyDay(ctx: Ctx, S: number): void {
  const img = ctx.createImageData(S, S);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = x / S, v = y / S;
      const d = Math.hypot(u - 0.5, v - 0.5) * 2;
      const n = pfbm(u * 4, v * 4, 4, 4, 5, 6);
      const wisp = THREE.MathUtils.smoothstep(n, 0.52, 0.8) * 0.85;
      let r = 150 + 60 * d, g = 196 + 36 * d, b = 246 + 6 * d;
      r = r * (1 - wisp) + 255 * wisp;
      g = g * (1 - wisp) + 252 * wisp;
      b = b * (1 - wisp) + 248 * wisp;
      const i = (y * S + x) * 4;
      img.data[i] = Math.min(255, r);
      img.data[i + 1] = Math.min(255, g);
      img.data[i + 2] = Math.min(255, b);
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
}

/** Oculus sky — evening: deep indigo, a scatter of stars and a crescent moon. */
function drawSkyNight(ctx: Ctx, S: number): void {
  const g = ctx.createRadialGradient(S * 0.5, S * 0.5, 0, S * 0.5, S * 0.5, S * 0.72);
  g.addColorStop(0, '#16224a');
  g.addColorStop(1, '#070b1d');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  const rand = mulberry32(1789);
  for (let i = 0; i < 260; i++) {
    const x = rand() * S, y = rand() * S;
    const m = rand();
    const r = m > 0.97 ? 1.8 : m > 0.85 ? 1.1 : 0.6;
    ctx.fillStyle = `rgba(${220 + rand() * 35},${225 + rand() * 30},255,${0.45 + rand() * 0.55})`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  // Milky haze band.
  ctx.save();
  ctx.translate(S / 2, S / 2);
  ctx.rotate(-0.6);
  const band = ctx.createLinearGradient(0, -S * 0.12, 0, S * 0.12);
  band.addColorStop(0, 'rgba(120,140,210,0)');
  band.addColorStop(0.5, 'rgba(150,165,230,0.16)');
  band.addColorStop(1, 'rgba(120,140,210,0)');
  ctx.fillStyle = band;
  ctx.fillRect(-S, -S * 0.12, S * 2, S * 0.24);
  ctx.restore();
  // Crescent moon with a soft halo.
  const mx = S * 0.68, my = S * 0.34, mr = S * 0.075;
  const halo = ctx.createRadialGradient(mx, my, mr * 0.8, mx, my, mr * 3.2);
  halo.addColorStop(0, 'rgba(210,220,255,0.35)');
  halo.addColorStop(1, 'rgba(210,220,255,0)');
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, S, S);
  ctx.fillStyle = '#f4f1e4';
  ctx.beginPath();
  ctx.arc(mx, my, mr, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.beginPath();
  ctx.arc(mx + mr * 0.45, my - mr * 0.2, mr * 0.92, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalCompositeOperation = 'source-over';
  // Re-fill the cut-out with the night sky colour (destination-out left transparency).
  ctx.globalCompositeOperation = 'destination-over';
  ctx.fillStyle = '#0f1838';
  ctx.fillRect(0, 0, S, S);
  ctx.globalCompositeOperation = 'source-over';
}

// --- shader injections ------------------------------------------------------

export interface GlowBands {
  /** World Y where the cove glow is strongest (concealed up-lights on the cornice). */
  coveY0: number;
  /** World Y where the cove glow has faded out. */
  coveY1: number;
  /** World Y where the oculus glow starts (fades in toward topY1). */
  topY0: number;
  topY1: number;
}

export interface GlowUniforms {
  uCove: { value: THREE.Color };
  uTop: { value: THREE.Color };
}

/**
 * Height-banded emissive: a warm cove up-light washing the lower vault /
 * dome from its cornice, and daylight bouncing down from the oculus. Multiplied
 * by the baked vertex AO so coffers keep their depth.
 */
function applyGlowBands(mat: THREE.MeshStandardMaterial, b: GlowBands, key: string): GlowUniforms {
  const uniforms: GlowUniforms = { uCove: { value: new THREE.Color(0, 0, 0) }, uTop: { value: new THREE.Color(0, 0, 0) } };
  const f = (v: number) => v.toFixed(3);
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prev.call(mat, shader, renderer);
    shader.uniforms.uCove = uniforms.uCove;
    shader.uniforms.uTop = uniforms.uTop;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vGlowY;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvGlowY = (modelMatrix * vec4(transformed, 1.0)).y;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vGlowY;\nuniform vec3 uCove;\nuniform vec3 uTop;')
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        {
          float coveT = 1.0 - smoothstep(${f(b.coveY0)}, ${f(b.coveY1)}, vGlowY);
          float topT = smoothstep(${f(b.topY0)}, ${f(b.topY1)}, vGlowY);
          totalEmissiveRadiance += (uCove * coveT * coveT + uTop * topT) * diffuseColor.rgb;
        }`,
      );
  };
  const prevKey = mat.customProgramCacheKey.bind(mat);
  mat.customProgramCacheKey = () => `${prevKey()}|glow:${key}:${JSON.stringify(b)}`;
  mat.needsUpdate = true;
  return uniforms;
}

const SKY_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SKY_FRAG = /* glsl */ `
uniform sampler2D uDay;
uniform sampler2D uNight;
uniform float uMix;
uniform float uDayGain;
varying vec2 vUv;
void main() {
  vec3 day = texture2D(uDay, vUv).rgb * uDayGain;
  vec3 night = texture2D(uNight, vUv).rgb * 1.15;
  gl_FragColor = vec4(mix(night, day, uMix), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// --- material set -------------------------------------------------------------

export class GrandMaterials {
  private owned: Array<{ dispose(): void }> = [];
  private cache = new Map<string, THREE.Material>();
  private glow = new Map<string, GlowUniforms>();
  private skyMat: THREE.ShaderMaterial | null = null;
  private frescoMat: THREE.MeshStandardMaterial | null = null;
  private marbleTex: THREE.CanvasTexture | null = null;

  private memo<T extends THREE.Material>(key: string, make: () => T): T {
    let m = this.cache.get(key) as T | undefined;
    if (!m) {
      m = make();
      this.cache.set(key, m);
      this.owned.push(m);
    }
    return m;
  }

  private own<T extends { dispose(): void }>(t: T): T {
    this.owned.push(t);
    return t;
  }

  private marbleTexture(): THREE.CanvasTexture {
    if (!this.marbleTex) {
      const c = canvas2d(512);
      drawMarble(c.ctx, 512);
      this.marbleTex = this.own(tex(c.canvas));
    }
    return this.marbleTex;
  }

  /** Polished cream marble (columns, plinths, busts). UVs in metres (≈1.6 m repeat). */
  marble(): THREE.MeshStandardMaterial {
    return this.memo('marble', () => {
      const map = this.marbleTexture();
      return new THREE.MeshStandardMaterial({ map, color: '#f4ede0', roughness: 0.3, metalness: 0 });
    });
  }

  /** Water gilding — warmer and paler than the polished brass, a touch satin. */
  gilt(): THREE.MeshStandardMaterial {
    return this.memo('gilt', () => new THREE.MeshStandardMaterial({ color: '#e2b45a', roughness: 0.26, metalness: 1 }));
  }

  /** Black wrought iron with a faint satin sheen. */
  iron(): THREE.MeshStandardMaterial {
    return this.memo('iron', () => new THREE.MeshStandardMaterial({ color: '#1a1816', roughness: 0.42, metalness: 0.7 }));
  }

  /** Cream coffered plaster (dome coffers, bookstore ceiling) with cove / oculus glow. Vertex-colour AO. */
  coffer(bands: GlowBands): THREE.MeshStandardMaterial {
    return this.memo('coffer', () => {
      const map = this.marbleTexture();
      const m = new THREE.MeshStandardMaterial({
        map,
        color: '#e6dccb',
        roughness: 0.82,
        metalness: 0,
        vertexColors: true,
        fog: false,
      });
      this.glow.set('coffer', applyGlowBands(m, bands, 'coffer'));
      return m;
    });
  }

  /** Coffered oak barrel vault (Long Room homage). Clones the shared oak so it tracks the palette. */
  vault(oak: THREE.MeshStandardMaterial, bands: GlowBands): THREE.MeshStandardMaterial {
    return this.memo('vault', () => {
      const m = oak.clone();
      m.vertexColors = true;
      m.fog = false;
      this.glow.set('vault', applyGlowBands(m, bands, 'vault'));
      return m;
    });
  }

  /** Painted-sky fresco for the dome cap (rendered from inside: BackSide). */
  fresco(): THREE.MeshStandardMaterial {
    return this.memo('fresco', () => {
      const c = canvas2d(1024, 512);
      drawFresco(c.ctx, 1024, 512);
      const map = this.own(tex(c.canvas));
      map.wrapT = THREE.ClampToEdgeWrapping;
      const m = new THREE.MeshStandardMaterial({
        map,
        emissiveMap: map,
        emissive: '#ffffff',
        emissiveIntensity: 0.1,
        roughness: 0.92,
        metalness: 0,
        side: THREE.BackSide,
        fog: false,
      });
      this.frescoMat = m;
      return m;
    });
  }

  /** Oculus sky disc: day / night textures blended by the daylight mix. */
  sky(): THREE.ShaderMaterial {
    return this.memo('sky', () => {
      const d = canvas2d(256);
      drawSkyDay(d.ctx, 256);
      const n = canvas2d(512);
      drawSkyNight(n.ctx, 512);
      const day = this.own(tex(d.canvas));
      const night = this.own(tex(n.canvas, true, false));
      const m = new THREE.ShaderMaterial({
        vertexShader: SKY_VERT,
        fragmentShader: SKY_FRAG,
        uniforms: {
          uDay: { value: day },
          uNight: { value: night },
          uMix: { value: 0 },
          uDayGain: { value: 1.6 },
        },
        fog: false,
        side: THREE.DoubleSide,
      });
      this.skyMat = m;
      return m;
    });
  }

  /**
   * Per-frame mood drive. `mix` = 0 evening → 1 daylight; `lamp` ≈ how bright
   * the practical lamps are (cove up-lights share the lamp circuit).
   */
  update(mix: number, lamp: number): void {
    const cove = new THREE.Color('#ffb46a').multiplyScalar(0.55 * lamp * (1 - mix) + 0.04);
    const top = new THREE.Color('#fff1d6').multiplyScalar(0.05 + 0.4 * mix);
    for (const [key, u] of this.glow) {
      u.uCove.value.copy(cove).multiplyScalar(key === 'vault' ? 0.9 : 1);
      u.uTop.value.copy(top).multiplyScalar(key === 'vault' ? 0.5 : 1);
    }
    if (this.skyMat) this.skyMat.uniforms.uMix.value = mix;
    if (this.frescoMat) this.frescoMat.emissiveIntensity = 0.06 + 0.07 * lamp * (1 - mix) + 0.32 * mix;
  }

  adopt<T extends { dispose(): void }>(item: T): T {
    return this.own(item);
  }

  dispose(): void {
    for (const o of this.owned) o.dispose();
    this.owned = [];
    this.cache.clear();
    this.glow.clear();
    this.marbleTex = null;
  }
}
