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

function toTexture(canvas: HTMLCanvasElement, repeatX = 1, repeatY = 1): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 8;
  return tex;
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

/** Warm wood grain with subtle cathedral figure + knots. */
export function makeWoodTexture(opts: WoodOptions): THREE.CanvasTexture {
  const size = opts.size ?? 512;
  const { canvas, ctx } = canvas2d(size);
  const rand = mulberry32(opts.seed ?? 7);
  ctx.fillStyle = opts.base;
  ctx.fillRect(0, 0, size, size);

  const density = opts.grainDensity ?? 150;
  for (let i = 0; i < density; i++) {
    const x = rand() * size;
    const wobble = 2 + rand() * 7;
    const phase = rand() * Math.PI * 2;
    const alpha = 0.04 + rand() * 0.1;
    ctx.strokeStyle = rand() > 0.5 ? opts.dark : opts.light;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = 0.6 + rand() * 2.2;
    ctx.beginPath();
    for (let y = 0; y <= size; y += 8) {
      const xx = x + Math.sin(y * 0.018 + phase) * wobble + Math.sin(y * 0.05 + phase * 2) * 1.5;
      if (y === 0) ctx.moveTo(xx, y);
      else ctx.lineTo(xx, y);
    }
    ctx.stroke();
  }

  // A few subtle knots.
  for (let k = 0; k < 3; k++) {
    const kx = rand() * size;
    const ky = rand() * size;
    const r = 5 + rand() * 9;
    for (let ring = 0; ring < 5; ring++) {
      ctx.globalAlpha = 0.08;
      ctx.strokeStyle = opts.dark;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.ellipse(kx, ky, r + ring * 3, (r + ring * 3) * 1.7, 0.2, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
  return toTexture(canvas);
}

/** Herringbone parquet with per-plank tone variation and fine grain. */
export function makeParquetTexture(): THREE.CanvasTexture {
  const size = 1024;
  const { canvas, ctx } = canvas2d(size);
  const rand = mulberry32(42);
  ctx.fillStyle = '#3a2a1c';
  ctx.fillRect(0, 0, size, size);

  const plankW = 128;
  const plankH = 32;
  const step = 64;
  const tones = ['#7a5a38', '#8a6844', '#6e4f30', '#93704a', '#7d5c3a', '#86603c'];

  const drawPlank = (x: number, y: number, angle: number) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.fillStyle = tones[Math.floor(rand() * tones.length)];
    ctx.fillRect(0, 0, plankW, plankH);
    // grain
    ctx.globalAlpha = 0.16;
    for (let g = 0; g < 7; g++) {
      ctx.strokeStyle = rand() > 0.5 ? '#4a3018' : '#a8845c';
      ctx.lineWidth = 0.8;
      const gy = 3 + rand() * (plankH - 6);
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.bezierCurveTo(plankW * 0.3, gy + (rand() - 0.5) * 4, plankW * 0.7, gy + (rand() - 0.5) * 4, plankW, gy);
      ctx.stroke();
    }
    ctx.globalAlpha = 0.35;
    ctx.strokeStyle = '#2a1c10';
    ctx.lineWidth = 1.4;
    ctx.strokeRect(0.5, 0.5, plankW - 1, plankH - 1);
    ctx.restore();
    ctx.globalAlpha = 1;
  };

  for (let ry = -2; ry < size / step + 2; ry++) {
    for (let rx = -2; rx < size / step + 2; rx++) {
      const x = rx * step;
      const y = ry * step;
      drawPlank(x, y, Math.PI / 4);
      drawPlank(x + plankH * Math.SQRT1_2 * 2, y, -Math.PI / 4);
    }
  }
  return toTexture(canvas, 10, 10);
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

/** Build the shared architectural material set (walnut cases, oak tables, brass, floor…). */
export function createMaterials(): MaterialSet {
  const walnutTex = makeWoodTexture({ base: '#4a3120', dark: '#2b1a0e', light: '#6b4a2e', seed: 11 });
  const oakTex = makeWoodTexture({ base: '#8a6844', dark: '#5c4126', light: '#a8845c', seed: 23 });
  const darkTex = makeWoodTexture({ base: '#2c1e12', dark: '#170e07', light: '#463020', seed: 35 });
  const parquet = makeParquetTexture();
  const plaster = makePlasterTexture('#b8a88e');
  const paper = makePaperTexture();

  const walnut = new THREE.MeshStandardMaterial({ map: walnutTex, roughness: 0.62, metalness: 0.04 });
  const oak = new THREE.MeshStandardMaterial({ map: oakTex, roughness: 0.55, metalness: 0.03 });
  const darkWood = new THREE.MeshStandardMaterial({ map: darkTex, roughness: 0.7, metalness: 0.02 });
  const brass = new THREE.MeshStandardMaterial({ color: '#a07d42', roughness: 0.32, metalness: 0.88 });
  const floor = new THREE.MeshStandardMaterial({ map: parquet, roughness: 0.34, metalness: 0.06 });
  const wall = new THREE.MeshStandardMaterial({ map: plaster, roughness: 0.9, metalness: 0.0, side: THREE.BackSide });
  const paperMat = new THREE.MeshStandardMaterial({ map: paper, roughness: 0.85, metalness: 0.0 });
  const lampShade = new THREE.MeshStandardMaterial({ color: '#8a6d3b', roughness: 0.4, metalness: 0.75, side: THREE.DoubleSide });
  const bankerGlass = new THREE.MeshStandardMaterial({
    color: '#1f5c3a',
    roughness: 0.25,
    metalness: 0.1,
    emissive: '#0d3a22',
    emissiveIntensity: 0.35,
    side: THREE.DoubleSide,
  });
  const bulb = new THREE.MeshStandardMaterial({ color: '#fff2d0', emissive: '#ffca7a', emissiveIntensity: 2.2 });

  const all = [walnut, oak, darkWood, brass, floor, wall, paperMat, lampShade, bankerGlass, bulb];
  const textures = [walnutTex, oakTex, darkTex, parquet, plaster, paper];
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

/** Small warm equirect environment so brass & sheen have something to reflect. */
export function createEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const { canvas, ctx } = canvas2d(256, 128);
  const grad = ctx.createLinearGradient(0, 0, 0, 128);
  grad.addColorStop(0, '#ffe6bd');
  grad.addColorStop(0.45, '#8a7458');
  grad.addColorStop(0.6, '#3a2e22');
  grad.addColorStop(1, '#171009');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 128);
  // A few bright "window" blobs for lively specular hits.
  const rand = mulberry32(5);
  for (let i = 0; i < 6; i++) {
    const x = rand() * 256;
    const y = 14 + rand() * 34;
    const g = ctx.createRadialGradient(x, y, 0, x, y, 22);
    g.addColorStop(0, 'rgba(255,240,210,0.95)');
    g.addColorStop(1, 'rgba(255,240,210,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - 24, y - 24, 48, 48);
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