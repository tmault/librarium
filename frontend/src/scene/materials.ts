import * as THREE from 'three';

/**
 * Procedural material & texture factory for the Librarium reading hall.
 * Everything is generated on offscreen Canvas2D — no external image assets.
 */

function canvas2d(size: number, height?: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = height ?? size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas2D unavailable');
  return { canvas, ctx };
}

function toTexture(canvas: HTMLCanvasElement, repeatX = 1, repeatY = 1, srgb = true): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 8;
  return tex;
}

function gray(v: number, alpha = 1): string {
  const g = Math.round(THREE.MathUtils.clamp(v, 0, 1) * 255);
  return alpha >= 1 ? `rgb(${g},${g},${g})` : `rgba(${g},${g},${g},${alpha})`;
}

/** Deterministic PRNG so textures are stable across rebuilds. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface WoodOptions {
  base: string;
  dark: string;
  light: string;
  seed?: number;
  size?: number;
  grainDensity?: number;
}

export interface SurfaceMaps {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
}

/**
 * Warm wood grain with cathedral figure + knots, plus matching roughness
 * (glossier latewood, rougher open pores) and bump (recessed dark grain) maps
 * drawn from the same strokes so highlights follow the figure exactly.
 */
export function makeWoodMaps(opts: WoodOptions): SurfaceMaps {
  const size = opts.size ?? 512;
  const col = canvas2d(size);
  const rough = canvas2d(size);
  const bump = canvas2d(size);
  const rand = mulberry32(opts.seed ?? 7);
  col.ctx.fillStyle = opts.base;
  col.ctx.fillRect(0, 0, size, size);
  rough.ctx.fillStyle = gray(0.9);
  rough.ctx.fillRect(0, 0, size, size);
  bump.ctx.fillStyle = gray(0.6);
  bump.ctx.fillRect(0, 0, size, size);

  const density = opts.grainDensity ?? 170;
  for (let i = 0; i < density; i++) {
    const x = rand() * size;
    const wobble = 2 + rand() * 7;
    const phase = rand() * Math.PI * 2;
    const alpha = 0.04 + rand() * 0.1;
    const dark = rand() > 0.5;
    const width = 0.6 + rand() * 2.2;
    const path = new Path2D();
    for (let y = -8; y <= size + 8; y += 8) {
      // Periodic in y (size is a multiple of the wobble periods' sampling) → seamless vertically.
      const yy = (y / size) * Math.PI * 2;
      const xx = x + Math.sin(yy * 3 + phase) * wobble + Math.sin(yy * 9 + phase * 2) * 1.5;
      if (y === -8) path.moveTo(xx, y);
      else path.lineTo(xx, y);
    }
    for (const { ctx } of [col, rough, bump]) ctx.lineWidth = width;
    col.ctx.globalAlpha = alpha;
    col.ctx.strokeStyle = dark ? opts.dark : opts.light;
    rough.ctx.strokeStyle = dark ? gray(1, alpha * 1.6) : gray(0.72, alpha * 1.6);
    bump.ctx.strokeStyle = dark ? gray(0.25, alpha * 2.2) : gray(0.85, alpha * 1.4);
    // Wrap lines that touch the left/right edge so the texture tiles horizontally too.
    const margin = wobble + 4;
    const shifts = [0];
    if (x < margin) shifts.push(size);
    if (x > size - margin) shifts.push(-size);
    for (const dx of shifts) {
      for (const { ctx } of [col, rough, bump]) {
        ctx.save();
        ctx.translate(dx, 0);
        ctx.stroke(path);
        ctx.restore();
      }
    }
  }
  col.ctx.globalAlpha = 1;

  // Fine pores.
  for (let i = 0; i < 1800; i++) {
    const px = rand() * size;
    const py = rand() * size;
    const len = 2 + rand() * 6;
    col.ctx.fillStyle = 'rgba(0,0,0,0.05)';
    col.ctx.fillRect(px, py, 0.8, len);
    bump.ctx.fillStyle = gray(0.35, 0.25);
    bump.ctx.fillRect(px, py, 0.8, len);
  }

  // A few subtle knots.
  for (let k = 0; k < 3; k++) {
    const kx = 20 + rand() * (size - 40);
    const ky = 30 + rand() * (size - 60);
    const r = 5 + rand() * 9;
    for (let ring = 0; ring < 5; ring++) {
      const rr = r + ring * 3;
      const path = new Path2D();
      path.ellipse(kx, ky, rr, rr * 1.7, 0.2, 0, Math.PI * 2);
      col.ctx.globalAlpha = 0.08;
      col.ctx.strokeStyle = opts.dark;
      col.ctx.lineWidth = 1;
      col.ctx.stroke(path);
      col.ctx.globalAlpha = 1;
      rough.ctx.strokeStyle = gray(1, 0.2);
      rough.ctx.lineWidth = 1;
      rough.ctx.stroke(path);
      bump.ctx.strokeStyle = gray(0.3, 0.25);
      bump.ctx.lineWidth = 1;
      bump.ctx.stroke(path);
    }
  }
  return {
    map: toTexture(col.canvas),
    roughnessMap: toTexture(rough.canvas, 1, 1, false),
    bumpMap: toTexture(bump.canvas, 1, 1, false),
  };
}

/** Colour-only wood texture (kept for callers that only need a map). */
export function makeWoodTexture(opts: WoodOptions): THREE.CanvasTexture {
  const maps = makeWoodMaps(opts);
  maps.roughnessMap.dispose();
  maps.bumpMap.dispose();
  return maps.map;
}

/** World-space size (metres) of one herringbone texture tile. */
export const PARQUET_TILE_METERS = 5;

/**
 * Seamless herringbone parquet: colour + roughness + bump.
 *
 * Planks are 4W×W. The zigzag lattice generated by (W, W) and (4W, −4W)
 * contains (8W, 0) and (0, 8W), so the pattern is exactly 8W-periodic; the
 * 1024px canvas is 4 periods wide. Every plank's tone and grain is seeded from
 * its origin taken modulo the canvas size, so planks clipped at one edge are
 * redrawn identically at the opposite edge → zero seams, zero background gaps.
 * Joints are drawn only on each plank's top + left edge: in a gap-free tiling
 * every boundary is the top/left edge of exactly one plank, giving true 1px
 * hairlines.
 */
export function makeParquetMaps(): SurfaceMaps {
  const size = 1024;
  const W = 32;
  const col = canvas2d(size);
  const rough = canvas2d(size);
  const bump = canvas2d(size);
  const base = { r: 0x6e, g: 0x50, b: 0x34 };
  // Background never shows (tiling is gap-free) but match the base tone just in case.
  col.ctx.fillStyle = '#6e5034';
  col.ctx.fillRect(0, 0, size, size);
  rough.ctx.fillStyle = gray(0.38);
  rough.ctx.fillRect(0, 0, size, size);
  bump.ctx.fillStyle = gray(0.6);
  bump.ctx.fillRect(0, 0, size, size);

  const wrap = (v: number) => ((v % size) + size) % size;

  const plank = (x: number, y: number, w: number, h: number) => {
    if (x >= size || y >= size || x + w <= 0 || y + h <= 0) return;
    const horizontal = w > h;
    const seed = (wrap(x) * 73856093) ^ (wrap(y) * 19349663) ^ (horizontal ? 83492791 : 0);
    const rand = mulberry32(seed);
    const lum = 1 + (rand() - 0.5) * 0.16; // ±8%
    const warm = (rand() - 0.5) * 0.06;
    const r = Math.round(THREE.MathUtils.clamp(base.r * lum * (1 + warm), 0, 255));
    const g = Math.round(THREE.MathUtils.clamp(base.g * lum, 0, 255));
    const b = Math.round(THREE.MathUtils.clamp(base.b * lum * (1 - warm * 1.4), 0, 255));
    const plankRough = 0.3 + rand() * 0.14;

    for (const { ctx } of [col, rough, bump]) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      ctx.clip();
    }
    col.ctx.fillStyle = `rgb(${r},${g},${b})`;
    col.ctx.fillRect(x, y, w, h);
    rough.ctx.fillStyle = gray(plankRough);
    rough.ctx.fillRect(x, y, w, h);
    bump.ctx.fillStyle = gray(0.6);
    bump.ctx.fillRect(x, y, w, h);

    // Fine grain along the plank's long axis.
    const long = horizontal ? w : h;
    const short = horizontal ? h : w;
    const strokes = 9 + Math.floor(rand() * 5);
    for (let s = 0; s < strokes; s++) {
      const off = 1.5 + rand() * (short - 3);
      const amp = (rand() - 0.5) * 3;
      const dark = rand() > 0.45;
      const alpha = 0.05 + rand() * 0.1;
      const lw = 0.5 + rand() * 1.1;
      const path = new Path2D();
      const steps = 8;
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const along = t * long;
        const across = off + Math.sin(t * Math.PI * (1 + s * 0.13)) * amp;
        const px = horizontal ? x + along : x + across;
        const py = horizontal ? y + across : y + along;
        if (i === 0) path.moveTo(px, py);
        else path.lineTo(px, py);
      }
      col.ctx.lineWidth = lw;
      col.ctx.strokeStyle = dark ? `rgba(48,30,16,${alpha})` : `rgba(176,140,98,${alpha})`;
      col.ctx.stroke(path);
      rough.ctx.lineWidth = lw;
      rough.ctx.strokeStyle = dark ? gray(plankRough + 0.05, 0.6) : gray(plankRough - 0.04, 0.6);
      rough.ctx.stroke(path);
      bump.ctx.lineWidth = lw;
      bump.ctx.strokeStyle = dark ? gray(0.42, 0.5) : gray(0.7, 0.35);
      bump.ctx.stroke(path);
    }

    // Hairline joints: top + left edges only.
    const joint = new Path2D();
    joint.moveTo(x, y + 0.5);
    joint.lineTo(x + w, y + 0.5);
    joint.moveTo(x + 0.5, y);
    joint.lineTo(x + 0.5, y + h);
    col.ctx.lineWidth = 1;
    col.ctx.strokeStyle = 'rgba(26,16,8,0.22)';
    col.ctx.stroke(joint);
    rough.ctx.lineWidth = 1;
    rough.ctx.strokeStyle = gray(0.85);
    rough.ctx.stroke(joint);
    bump.ctx.lineWidth = 1;
    bump.ctx.strokeStyle = gray(0.22);
    bump.ctx.stroke(joint);

    for (const { ctx } of [col, rough, bump]) ctx.restore();
  };

  for (let m = -6; m <= 6; m++) {
    for (let k = -40; k <= 40; k++) {
      const ox = (k + 4 * m) * W;
      const oy = (k - 4 * m) * W;
      plank(ox, oy, 4 * W, W);
      plank(ox + 4 * W, oy - 3 * W, W, 4 * W);
    }
  }

  const repeat = 1;
  const maps: SurfaceMaps = {
    map: toTexture(col.canvas, repeat, repeat),
    roughnessMap: toTexture(rough.canvas, repeat, repeat, false),
    bumpMap: toTexture(bump.canvas, repeat, repeat, false),
  };
  // Share one transform so the three maps can never drift out of register.
  const sharedRepeat = maps.map.repeat;
  const sharedCenter = maps.map.center;
  sharedCenter.set(0.5, 0.5);
  for (const t of [maps.map, maps.roughnessMap, maps.bumpMap]) {
    t.repeat = sharedRepeat;
    t.center = sharedCenter;
    t.rotation = Math.PI / 4;
  }
  return maps;
}

/** Colour-only parquet texture (kept for callers that only need a map). */
export function makeParquetTexture(): THREE.CanvasTexture {
  const maps = makeParquetMaps();
  maps.roughnessMap.dispose();
  maps.bumpMap.dispose();
  return maps.map;
}

/**
 * Floor shader patch: world-projected herringbone UVs (1 tile per
 * PARQUET_TILE_METERS, rotated 45°) so plank scale is constant on any floor
 * size, plus ~12% low-frequency world noise on tone and sheen so large open
 * floors read as organic timber rather than a repeating tile.
 */
function patchParquetFloor(mat: THREE.MeshStandardMaterial): void {
  const uvTransform = new THREE.Matrix3().setUvTransform(
    0, 0, 1 / PARQUET_TILE_METERS, 1 / PARQUET_TILE_METERS, Math.PI / 4, 0.5, 0.5,
  );
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.parquetUvTransform = { value: uvTransform };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nuniform mat3 parquetUvTransform;\nvarying vec3 vParquetWorld;',
      )
      .replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
        vec4 parquetWorld = modelMatrix * vec4(position, 1.0);
        vParquetWorld = parquetWorld.xyz;
        vec2 parquetUv = (parquetUvTransform * vec3(parquetWorld.xz, 1.0)).xy;
        #ifdef USE_MAP
          vMapUv = parquetUv;
        #endif
        #ifdef USE_ROUGHNESSMAP
          vRoughnessMapUv = parquetUv;
        #endif
        #ifdef USE_BUMPMAP
          vBumpMapUv = parquetUv;
        #endif`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vParquetWorld;
        float parquetHash(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }
        float parquetNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(parquetHash(i), parquetHash(i + vec2(1.0, 0.0)), u.x),
            mix(parquetHash(i + vec2(0.0, 1.0)), parquetHash(i + vec2(1.0, 1.0)), u.x),
            u.y);
        }
        float parquetFbm(vec2 p) {
          return 0.6 * parquetNoise(p) + 0.3 * parquetNoise(p * 2.03 + 3.1) + 0.1 * parquetNoise(p * 4.01 + 7.7);
        }`,
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        float parquetMacro = parquetFbm(vParquetWorld.xz * 0.14);
        diffuseColor.rgb *= 1.0 + 0.24 * (parquetMacro - 0.5);`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        float parquetSheen = parquetFbm(vParquetWorld.xz * 0.31 + 17.0);
        roughnessFactor = clamp(roughnessFactor * (0.88 + 0.24 * parquetSheen), 0.04, 1.0);`,
      );
  };
  mat.customProgramCacheKey = () => 'librarium-parquet-v2';
}

/** Subtle warm plaster / limestone for the architectural surround. */
export function makePlasterTexture(tint: string): THREE.CanvasTexture {
  const size = 512;
  const { canvas, ctx } = canvas2d(size);
  const rand = mulberry32(99);
  ctx.fillStyle = tint;
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 5200; i++) {
    const v = rand();
    ctx.fillStyle = v > 0.5 ? 'rgba(255,255,255,0.028)' : 'rgba(0,0,0,0.03)';
    ctx.fillRect(rand() * size, rand() * size, 1 + rand() * 2, 1 + rand() * 2);
  }
  return toTexture(canvas, 6, 3);
}

/** Fine stacked-paper texture for hero book page blocks. */
export function makePaperTexture(): THREE.CanvasTexture {
  const size = 256;
  const { canvas, ctx } = canvas2d(size);
  const rand = mulberry32(1234);
  ctx.fillStyle = '#ece4d3';
  ctx.fillRect(0, 0, size, size);
  for (let y = 0; y < size; y += 2) {
    ctx.fillStyle = `rgba(120,104,80,${0.05 + rand() * 0.09})`;
    ctx.fillRect(0, y, size, 1);
  }
  for (let i = 0; i < 900; i++) {
    ctx.fillStyle = 'rgba(90,76,56,0.05)';
    ctx.fillRect(rand() * size, rand() * size, 1, 1);
  }
  return toTexture(canvas, 1, 1);
}

export interface MaterialSet {
  walnut: THREE.MeshStandardMaterial;
  oak: THREE.MeshStandardMaterial;
  darkWood: THREE.MeshStandardMaterial;
  brass: THREE.MeshStandardMaterial;
  floor: THREE.MeshStandardMaterial;
  wall: THREE.MeshStandardMaterial;
  paper: THREE.MeshStandardMaterial;
  lampShade: THREE.MeshStandardMaterial;
  bankerGlass: THREE.MeshStandardMaterial;
  bulb: THREE.MeshStandardMaterial;
  dispose(): void;
}

/**
 * Build the shared architectural material set (walnut cases, oak tables, brass, floor…).
 * Pass the renderer so every texture gets the GPU's maximum anisotropy.
 */
export function createMaterials(renderer?: THREE.WebGLRenderer): MaterialSet {
  const walnutMaps = makeWoodMaps({ base: '#4a3120', dark: '#2b1a0e', light: '#6b4a2e', seed: 11 });
  const oakMaps = makeWoodMaps({ base: '#8a6844', dark: '#5c4126', light: '#a8845c', seed: 23 });
  const darkMaps = makeWoodMaps({ base: '#2c1e12', dark: '#170e07', light: '#463020', seed: 35 });
  const parquet = makeParquetMaps();
  const plaster = makePlasterTexture('#b8a88e');
  const paper = makePaperTexture();

  const walnut = new THREE.MeshStandardMaterial({
    ...walnutMaps, bumpScale: 0.005, roughness: 0.62, metalness: 0.04,
  });
  const oak = new THREE.MeshStandardMaterial({
    ...oakMaps, bumpScale: 0.005, roughness: 0.52, metalness: 0.03,
  });
  const darkWood = new THREE.MeshStandardMaterial({
    ...darkMaps, bumpScale: 0.004, roughness: 0.7, metalness: 0.02,
  });
  const brass = new THREE.MeshStandardMaterial({ color: '#b08d4f', roughness: 0.3, metalness: 0.9 });
  const floor = new THREE.MeshStandardMaterial({
    map: parquet.map,
    roughnessMap: parquet.roughnessMap,
    bumpMap: parquet.bumpMap,
    bumpScale: 0.008,
    roughness: 1.0, // absolute values live in the roughness map (0.30–0.44 wood, 0.85 seams)
    metalness: 0.0,
  });
  patchParquetFloor(floor);
  const wall = new THREE.MeshStandardMaterial({ map: plaster, roughness: 0.9, metalness: 0.0, side: THREE.BackSide });
  const paperMat = new THREE.MeshStandardMaterial({ map: paper, roughness: 0.85, metalness: 0.0 });
  const lampShade = new THREE.MeshStandardMaterial({ color: '#8a6d3b', roughness: 0.38, metalness: 0.78, side: THREE.DoubleSide });
  const bankerGlass = new THREE.MeshStandardMaterial({
    color: '#1f5c3a',
    roughness: 0.22,
    metalness: 0.1,
    emissive: '#13573a',
    emissiveIntensity: 0.55,
    side: THREE.DoubleSide,
  });
  const bulb = new THREE.MeshStandardMaterial({ color: '#fff2d0', emissive: '#ffca7a', emissiveIntensity: 2.2 });

  const all = [walnut, oak, darkWood, brass, floor, wall, paperMat, lampShade, bankerGlass, bulb];
  const textures: THREE.Texture[] = [
    walnutMaps.map, walnutMaps.roughnessMap, walnutMaps.bumpMap,
    oakMaps.map, oakMaps.roughnessMap, oakMaps.bumpMap,
    darkMaps.map, darkMaps.roughnessMap, darkMaps.bumpMap,
    parquet.map, parquet.roughnessMap, parquet.bumpMap,
    plaster, paper,
  ];
  const aniso = renderer ? Math.max(1, renderer.capabilities.getMaxAnisotropy()) : 8;
  for (const t of textures) t.anisotropy = aniso;
  return {
    walnut,
    oak,
    darkWood,
    brass,
    floor,
    wall,
    paper: paperMat,
    lampShade,
    bankerGlass,
    bulb,
    dispose() {
      for (const m of all) m.dispose();
      for (const t of textures) t.dispose();
    },
  };
}

/**
 * Neutral architectural environment for PMREM: a cool clerestory skylight
 * band overhead, neutral limestone horizon and a soft warm studio bounce from
 * the timber below — so covers and brass reflect cleanly instead of going
 * muddy orange.
 */
export function createEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const w = 512;
  const h = 256;
  const { canvas, ctx } = canvas2d(w, h);
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, '#c9d3df');
  grad.addColorStop(0.28, '#dcdcd8');
  grad.addColorStop(0.46, '#a39a8f');
  grad.addColorStop(0.52, '#6f6356');
  grad.addColorStop(0.7, '#3b322a');
  grad.addColorStop(1, '#1a1612');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Clerestory windows: a ring of tall soft cool-white panes high up.
  const panes = 10;
  for (let i = 0; i < panes; i++) {
    const cx = ((i + 0.5) / panes) * w;
    const cy = h * 0.2;
    const pw = 16;
    const ph = 30;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(1, ph / pw);
    const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, pw * 1.6);
    glow.addColorStop(0, 'rgba(236,243,255,0.55)');
    glow.addColorStop(1, 'rgba(236,243,255,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(-pw * 1.6, -pw * 1.6, pw * 3.2, pw * 3.2);
    ctx.restore();
    ctx.fillStyle = 'rgba(246,249,255,0.92)';
    ctx.fillRect(cx - pw / 2, cy - ph / 2, pw, ph);
  }

  // Soft warm studio bounce panels near the horizon.
  const rand = mulberry32(5);
  for (let i = 0; i < 3; i++) {
    const x = (i + 0.2 + rand() * 0.6) * (w / 3);
    const y = h * (0.52 + rand() * 0.06);
    const r = 46 + rand() * 20;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(255,214,168,0.32)');
    g.addColorStop(1, 'rgba(255,214,168,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const rt = pmrem.fromEquirectangular(tex);
  tex.dispose();
  pmrem.dispose();
  return rt.texture;
}

/** Soft radial glow sprite used for lamp light pools & dust motes. */
export function makeGlowTexture(inner: string, outer = 'rgba(255,190,110,0)'): THREE.CanvasTexture {
  const { canvas, ctx } = canvas2d(128);
  const g = ctx.createRadialGradient(64, 64, 2, 64, 64, 62);
  g.addColorStop(0, inner);
  g.addColorStop(0.5, 'rgba(255,200,120,0.28)');
  g.addColorStop(1, outer);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}