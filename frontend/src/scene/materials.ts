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
  const base = { r: 0x5e, g: 0x42, b: 0x2c };
  // Background never shows (tiling is gap-free) but match the base tone just in case.
  col.ctx.fillStyle = '#5e422c';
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
  /** Bookcase carcasses: deep red-brown mahogany/walnut under a satin varnish (clearcoat). */
  walnut: THREE.MeshStandardMaterial;
  /** Trim, tables, ladders: pale satinwood / golden oak for value contrast against the carcasses. */
  oak: THREE.MeshStandardMaterial;
  /** Ebonised timber for plinths, envelope panelling and crevices: near-black. */
  darkWood: THREE.MeshStandardMaterial;
  /** Polished brass: fully metallic, low roughness, reflects the window/lamp environment. */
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
 *
 * Value structure (the cure for "everything is one honey-orange band"):
 * near-black ebonised plinths → deep mahogany carcasses → mid parquet →
 * pale satinwood trim → cream stone walls, with polished brass and bottle-green
 * enamel as accents. Varnished woods get a cheap clearcoat lobe so they pick up
 * crisp window / lamp reflections from the PMREM environment instead of a
 * uniform orange sheen.
 */
export function createMaterials(renderer?: THREE.WebGLRenderer): MaterialSet {
  const walnutMaps = makeWoodMaps({ base: '#43271a', dark: '#1a0b06', light: '#6a412b', seed: 11 });
  const oakMaps = makeWoodMaps({ base: '#8c6c4a', dark: '#57402a', light: '#ae8d64', seed: 23 });
  const darkMaps = makeWoodMaps({ base: '#1c120c', dark: '#0a0604', light: '#2e1f15', seed: 35 });
  const parquet = makeParquetMaps();
  const plaster = makePlasterTexture('#cdc4b4');
  const paper = makePaperTexture();

  const walnut = new THREE.MeshPhysicalMaterial({
    ...walnutMaps,
    bumpScale: 0.005,
    roughness: 0.58,
    metalness: 0.0,
    clearcoat: 0.55,
    clearcoatRoughness: 0.3,
  });
  const oak = new THREE.MeshPhysicalMaterial({
    ...oakMaps,
    bumpScale: 0.005,
    roughness: 0.5,
    metalness: 0.0,
    clearcoat: 0.45,
    clearcoatRoughness: 0.22,
  });
  const darkWood = new THREE.MeshPhysicalMaterial({
    ...darkMaps,
    bumpScale: 0.004,
    roughness: 0.62,
    metalness: 0.0,
    clearcoat: 0.3,
    clearcoatRoughness: 0.35,
  });
  const brass = new THREE.MeshStandardMaterial({ color: '#d9b46c', roughness: 0.2, metalness: 1.0 });
  const floor = new THREE.MeshPhysicalMaterial({
    map: parquet.map,
    roughnessMap: parquet.roughnessMap,
    bumpMap: parquet.bumpMap,
    bumpScale: 0.008,
    roughness: 1.0, // absolute values live in the roughness map (0.30–0.44 wood, 0.85 seams)
    metalness: 0.0,
    clearcoat: 0.3,
    clearcoatRoughness: 0.16,
  });
  patchParquetFloor(floor);
  const wall = new THREE.MeshStandardMaterial({ map: plaster, roughness: 0.88, metalness: 0.0, side: THREE.BackSide });
  const paperMat = new THREE.MeshStandardMaterial({ map: paper, roughness: 0.85, metalness: 0.0 });
  // Classic library pendant: bottle-green enamel shade (deep green accent, not more brass).
  const lampShade = new THREE.MeshPhysicalMaterial({
    color: '#1b3a2a',
    roughness: 0.34,
    metalness: 0.15,
    clearcoat: 0.8,
    clearcoatRoughness: 0.12,
    side: THREE.DoubleSide,
  });
  const bankerGlass = new THREE.MeshStandardMaterial({
    color: '#1f5c3a',
    roughness: 0.22,
    metalness: 0.1,
    emissive: '#13573a',
    emissiveIntensity: 0.55,
    side: THREE.DoubleSide,
  });
  const bulb = new THREE.MeshStandardMaterial({ color: '#fff4dc', emissive: '#ffd49c', emissiveIntensity: 2.2 });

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

// ---------------------------------------------------------------------------
// Procedural HDR reading-room environments (one per mood) for PMREM.
// ---------------------------------------------------------------------------

export interface MoodEnvironments {
  evening: THREE.Texture;
  daylight: THREE.Texture;
}

const moodEnvCache = new WeakMap<THREE.WebGLRenderer, MoodEnvironments>();

/** The pair built by createEnvironment() for this renderer (null before it ran / after dispose). */
export function getMoodEnvironments(renderer: THREE.WebGLRenderer): MoodEnvironments | null {
  return moodEnvCache.get(renderer) ?? null;
}

type Rgb = [number, number, number];

interface EnvRecipe {
  ceiling: Rgb;
  ceilingTop: Rgb;
  /** Upper wall / gallery band (cream stone). */
  stone: Rgb;
  /** Book-lined lower walls (dark carcasses with dim coloured spines). */
  shelves: Rgb;
  floor: Rgb;
  /** Tall arched windows around the horizon. */
  window: Rgb;
  windowGlow: Rgb;
  /** Oculus / skylight at the zenith. */
  skylight: Rgb;
  /** Warm pendant-lamp hotspots (two rings). */
  lamp: Rgb;
  /** Light pools on the floor beneath the lamps / sun patches. */
  pool: Rgb;
}

const ENV_RECIPES: Record<'evening' | 'daylight', EnvRecipe> = {
  evening: {
    ceiling: [0.018, 0.02, 0.028],
    ceilingTop: [0.03, 0.034, 0.05],
    stone: [0.05, 0.045, 0.04],
    shelves: [0.022, 0.014, 0.01],
    floor: [0.035, 0.024, 0.016],
    window: [0.42, 0.58, 0.95], // moonlit glass — the cool counterpoint in every varnish reflection
    windowGlow: [0.06, 0.09, 0.16],
    skylight: [0.25, 0.34, 0.6],
    lamp: [16, 10.5, 5.6],
    pool: [0.35, 0.22, 0.11],
  },
  daylight: {
    ceiling: [0.62, 0.6, 0.56],
    ceilingTop: [0.85, 0.86, 0.88],
    stone: [0.72, 0.68, 0.6],
    shelves: [0.11, 0.075, 0.055],
    floor: [0.24, 0.17, 0.11],
    window: [5.2, 4.9, 4.4],
    windowGlow: [0.9, 0.9, 0.95],
    skylight: [6.5, 6.6, 7.0],
    lamp: [0.5, 0.42, 0.3],
    pool: [1.6, 1.3, 0.95],
  },
};

/**
 * Paint an equirectangular HDR room: shelves below the horizon line, cream
 * stone above, six tall arched windows, a ring of pendant hotspots and an
 * oculus overhead. Values are linear radiance (lamps/windows well above 1),
 * so polished brass and clearcoat varnish reflect real window + lamp structure.
 */
function paintRoomEnv(r: EnvRecipe, w: number, h: number, seed: number): Float32Array {
  const data = new Float32Array(w * h * 4);
  const rand = mulberry32(seed);
  // Per-column spine tint variation for the shelf band.
  const spineTint: Rgb[] = [];
  const palette: Rgb[] = [[1.5, 0.5, 0.45], [0.5, 1.1, 0.7], [0.55, 0.7, 1.4], [1.3, 1.1, 0.6], [1, 1, 1], [0.8, 0.6, 0.5]];
  for (let i = 0; i < w; i++) spineTint.push(palette[Math.floor(rand() * palette.length)]);
  const windows = 6;
  const lampsA = 8;
  const lampsB = 5;
  const smooth = (a: number, b: number, x: number) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  for (let y = 0; y < h; y++) {
    // Elevation: +90° at top row, −90° at bottom.
    const el = 90 - ((y + 0.5) / h) * 180;
    for (let x = 0; x < w; x++) {
      const az = ((x + 0.5) / w) * 360;
      let c: Rgb;
      if (el > 0) {
        // Stone gallery band → coffered ceiling → zenith.
        const t = smooth(18, 60, el);
        const ceil: Rgb = [
          r.ceiling[0] + (r.ceilingTop[0] - r.ceiling[0]) * smooth(60, 85, el),
          r.ceiling[1] + (r.ceilingTop[1] - r.ceiling[1]) * smooth(60, 85, el),
          r.ceiling[2] + (r.ceilingTop[2] - r.ceiling[2]) * smooth(60, 85, el),
        ];
        c = [
          r.stone[0] + (ceil[0] - r.stone[0]) * t,
          r.stone[1] + (ceil[1] - r.stone[1]) * t,
          r.stone[2] + (ceil[2] - r.stone[2]) * t,
        ];
        // Coffer grid shading.
        const cof = (Math.abs(((az / 15) % 1) - 0.5) < 0.06 || Math.abs(((el / 8) % 1) - 0.5) < 0.08) && el > 40 ? 0.7 : 1;
        c = [c[0] * cof, c[1] * cof, c[2] * cof];
        // Oculus.
        if (el > 78) {
          const k = smooth(78, 84, el);
          c = [c[0] + r.skylight[0] * k, c[1] + r.skylight[1] * k, c[2] + r.skylight[2] * k];
        }
        // Tall arched windows from 4° to 42° elevation.
        for (let i = 0; i < windows; i++) {
          const ca = (i + 0.5) * (360 / windows) + 12;
          let da = Math.abs(az - ca);
          da = Math.min(da, 360 - da);
          const halfW = 9;
          const archTop = 34 + Math.sqrt(Math.max(0, 1 - (da / halfW) ** 2)) * 8;
          const glow = Math.exp(-Math.max(0, da - halfW) / 6) * Math.exp(-Math.max(0, el - archTop) / 6);
          if (da < halfW && el > 4 && el < archTop) {
            // Leaded mullions: one vertical, two transoms.
            const mull = Math.abs(da) < 0.7 || Math.abs(el - 16) < 0.7 || Math.abs(el - 28) < 0.7 ? 0.08 : 1;
            const grad = 0.75 + 0.25 * smooth(4, 40, el);
            c = [r.window[0] * mull * grad, r.window[1] * mull * grad, r.window[2] * mull * grad];
          } else {
            c = [c[0] + r.windowGlow[0] * glow, c[1] + r.windowGlow[1] * glow, c[2] + r.windowGlow[2] * glow];
          }
        }
        // Pendant lamp hotspots: two rings (near ~50°, far ~22°).
        for (const [count, elev, size, off] of [[lampsA, 52, 3.2, 0], [lampsB, 24, 2.0, 20]] as const) {
          for (let i = 0; i < count; i++) {
            const ca = (i + 0.5) * (360 / count) + off;
            let da = Math.abs(az - ca);
            da = Math.min(da, 360 - da);
            const dd = Math.hypot(da * Math.cos((el * Math.PI) / 180), el - elev);
            if (dd < size * 4) {
              const core = Math.exp(-((dd / size) ** 2) * 2.2);
              c = [c[0] + r.lamp[0] * core, c[1] + r.lamp[1] * core, c[2] + r.lamp[2] * core];
            }
          }
        }
      } else if (el > -14) {
        // Book-lined lower walls: dark carcass with dim coloured spines and shelf lines.
        const shelfLine = Math.abs(((el + 14) / 3.5) % 1 - 0.02) < 0.06 ? 0.45 : 1;
        const tint = spineTint[x];
        const spine = 0.55 + 0.45 * ((x * 7919) % 13) / 13;
        c = [r.shelves[0] * tint[0] * spine * shelfLine, r.shelves[1] * tint[1] * spine * shelfLine, r.shelves[2] * tint[2] * spine * shelfLine];
        // Lamp spill on the shelves just under each lamp.
        for (let i = 0; i < lampsA; i++) {
          const ca = (i + 0.5) * (360 / lampsA);
          let da = Math.abs(az - ca);
          da = Math.min(da, 360 - da);
          const k = Math.exp(-((da / 14) ** 2)) * smooth(-14, 0, el) * 0.35;
          c = [c[0] + r.pool[0] * k, c[1] + r.pool[1] * k, c[2] + r.pool[2] * k];
        }
      } else {
        // Floor with pools.
        c = [r.floor[0], r.floor[1], r.floor[2]];
        for (let i = 0; i < lampsA; i++) {
          const ca = (i + 0.5) * (360 / lampsA);
          let da = Math.abs(az - ca);
          da = Math.min(da, 360 - da);
          const k = Math.exp(-((da / 10) ** 2) - (((el + 40) / 14) ** 2));
          c = [c[0] + r.pool[0] * k, c[1] + r.pool[1] * k, c[2] + r.pool[2] * k];
        }
      }
      const o = (y * w + x) * 4;
      data[o] = c[0];
      data[o + 1] = c[1];
      data[o + 2] = c[2];
      data[o + 3] = 1;
    }
  }
  return data;
}

function envMean(data: Float32Array): number {
  let s = 0;
  const n = data.length / 4;
  for (let i = 0; i < data.length; i += 4) s += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
  return s / n;
}

/**
 * Build both mood environments (procedural HDR → PMREM) and return the
 * evening one. The pair is cached per renderer so the lighting rig can swap
 * `scene.environment` with the mood (see getMoodEnvironments). Both maps are
 * normalised to the same mean radiance (so the swap mid-crossfade changes
 * reflection structure / colour, not overall exposure; MoodParams.envInt sets
 * the absolute level). Disposing the returned texture frees both.
 *
 * Why procedural rather than a Poly Haven HDRI: a real interior HDRI bakes one
 * time of day and someone else's room into every reflection; this one matches
 * our own architecture (arched windows, pendant rings, oculus) in both moods,
 * costs ~0 bytes of download and builds in a few ms.
 */
export function createEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const w = 512;
  const h = 256;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const build = (recipe: EnvRecipe, seed: number, norm: number): THREE.WebGLRenderTarget => {
    const data = paintRoomEnv(recipe, w, h, seed);
    const scale = norm / Math.max(1e-6, envMean(data));
    const half = new Uint16Array(data.length);
    for (let i = 0; i < data.length; i++) half[i] = THREE.DataUtils.toHalfFloat(i % 4 === 3 ? 1 : data[i] * scale);
    const tex = new THREE.DataTexture(half, w, h, THREE.RGBAFormat, THREE.HalfFloatType);
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.colorSpace = THREE.LinearSRGBColorSpace;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    const rt = pmrem.fromEquirectangular(tex);
    tex.dispose();
    return rt;
  };
  const ENV_MEAN = 0.5;
  const evening = build(ENV_RECIPES.evening, 5, ENV_MEAN);
  const daylight = build(ENV_RECIPES.daylight, 5, ENV_MEAN);
  pmrem.dispose();
  moodEnvCache.set(renderer, { evening: evening.texture, daylight: daylight.texture });
  const onDispose = () => {
    evening.texture.removeEventListener('dispose', onDispose);
    moodEnvCache.delete(renderer);
    daylight.dispose();
    evening.dispose();
  };
  evening.texture.addEventListener('dispose', onDispose);
  return evening.texture;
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