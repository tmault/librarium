import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { DressingSpec } from './layoutEngine';
import { mulberry32 } from './materials';
import { DRESS_TILES, planDressing, type CurioKind, type DressCurio } from './dressing/planDressing';

/**
 * Ambient shelf dressing: the house's own antique volumes and curios that
 * fill every shelf run the user's books don't use, so bays read as full from
 * a distance. Two draw calls in total:
 *  - one InstancedMesh of leather-bound volumes (matched sets, flat stacks,
 *    leaning folios) sharing a small procedural spine atlas whose channels
 *    encode leather relief (R), gilt tooling (G) and title labels (B);
 *  - one merged mesh of low-poly curios (busts, hourglasses, globes,
 *    candlesticks, ferns, document boxes) with per-vertex colour + metalness.
 * Neither is raycastable, searchable or on the minimap, and both dim with
 * the real books while a search highlight is active.
 */

const TILE_W = 64;
const TILE_H = 256;
const ATLAS_COLS = 16;
const ATLAS_ROWS = Math.ceil(DRESS_TILES / ATLAS_COLS);
const GUTTER = 2;
/** Grow-in after a layout change: starts once the books are mostly in flight. */
const GROW_DELAY = 0.35;
const GROW_TIME = 0.7;

// ---------------------------------------------------------------------------
// Spine atlas (R = leather relief, G = gilt mask, B = label mask)
// ---------------------------------------------------------------------------

function drawTile(ctx: CanvasRenderingContext2D, i: number, x0: number, y0: number): void {
  const rand = mulberry32(i * 7349 + 101);
  const w = TILE_W - GUTTER * 2;
  const h = TILE_H - GUTTER * 2;
  const X = x0 + GUTTER;
  const Y = y0 + GUTTER;
  const style = i % 4;
  const red = (v: number) => `rgb(${Math.round(v)},0,0)`;

  // Leather base + grain.
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = red(200);
  ctx.fillRect(x0, y0, TILE_W, TILE_H);
  for (let k = 0; k < 140; k++) {
    ctx.fillStyle = red(180 + rand() * 45);
    ctx.fillRect(X + rand() * w, Y + rand() * h, 1 + rand() * 3, 1 + rand() * 2);
  }
  // Scuffed head & tail caps.
  ctx.fillStyle = red(150);
  ctx.fillRect(X, Y, w, 4);
  ctx.fillRect(X, Y + h - 4, w, 4);

  const nBands = style === 1 ? 0 : style === 3 ? 2 : 4 + (rand() < 0.5 ? 1 : 0);
  const top = 22;
  const bot = h - 22;
  const bandYs: number[] = [];
  for (let b = 0; b < nBands; b++) bandYs.push(Math.round(top + ((b + 0.5) * (bot - top)) / nBands));
  const panels: Array<[number, number]> = [];
  const edges = [top - 10, ...bandYs, bot + 10];
  for (let p = 0; p + 1 < edges.length; p++) panels.push([edges[p] + 6, edges[p + 1] - 6]);

  // Raised bands: highlight / body / shadow relief.
  for (const by of bandYs) {
    ctx.fillStyle = red(255);
    ctx.fillRect(X, Y + by - 5, w, 3);
    ctx.fillStyle = red(222);
    ctx.fillRect(X, Y + by - 2, w, 4);
    ctx.fillStyle = red(105);
    ctx.fillRect(X, Y + by + 2, w, 3);
  }

  // Labels (B) — usually the second panel, sometimes a second lower label.
  ctx.globalCompositeOperation = 'lighter';
  const labelPanels: number[] = [];
  if (panels.length >= 3) {
    labelPanels.push(1);
    if (rand() < 0.45) labelPanels.push(panels.length - 2);
  } else if (panels.length) {
    labelPanels.push(0);
  }
  const gilt = (x: number, y: number, ww: number, hh: number) => {
    ctx.fillStyle = 'rgb(0,255,0)';
    ctx.fillRect(X + x, Y + y, ww, hh);
  };
  if (style === 1) {
    // Cloth binding: a single label set between gilt rule groups.
    const ly = Math.round(h * (0.2 + rand() * 0.08));
    ctx.fillStyle = 'rgb(0,0,255)';
    ctx.fillRect(X + 5, Y + ly, w - 10, 34);
    gilt(5, ly - 1, w - 10, 1);
    gilt(5, ly + 34, w - 10, 1);
    for (const gy of [14, 18, h - 20, h - 16]) gilt(2, gy, w - 4, 2);
    for (let d = 0; d < 2; d++) gilt(w / 2 - 12 + rand() * 6, ly + 11 + d * 9, 18 + rand() * 10, 3);
  } else {
    for (const lp of labelPanels) {
      const [a, b] = panels[lp];
      if (b - a < 16) continue;
      ctx.fillStyle = 'rgb(0,0,255)';
      ctx.fillRect(X + 4, Y + a, w - 8, b - a);
      gilt(4, a, w - 8, 1);
      gilt(4, b - 1, w - 8, 1);
      // Illegible gilt "lettering" dashes.
      const lines = Math.max(1, Math.min(3, Math.floor((b - a - 6) / 9)));
      for (let d = 0; d < lines; d++) {
        const lw = 16 + rand() * 22;
        gilt((w - lw) / 2, a + (b - a) / 2 - (lines * 9) / 2 + d * 9 + 3, lw, 3);
      }
    }
    // Gilt fillets either side of every band, heavier for style 2.
    for (const by of bandYs) {
      gilt(0, by - 7, w, 1);
      gilt(0, by + 6, w, 1);
      if (style === 2) {
        gilt(0, by - 10, w, 2);
        gilt(0, by + 9, w, 2);
      }
    }
    // Panel ornaments: a small lozenge with four dots.
    panels.forEach(([a, b], p) => {
      if (labelPanels.includes(p) || b - a < 18 || (style === 3 && rand() < 0.5)) return;
      const cx = w / 2;
      const cy = (a + b) / 2;
      ctx.save();
      ctx.translate(X + cx, Y + cy);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = 'rgb(0,255,0)';
      const s = style === 2 ? 9 : 6;
      ctx.fillRect(-s / 2, -s / 2, s, s);
      ctx.restore();
      for (const [dx, dy] of [[-9, 0], [9, 0], [0, -9], [0, 9]]) gilt(cx + dx - 1, cy + dy - 1, 2, 2);
      if (style === 2) {
        gilt(5, a + 2, w - 10, 1);
        gilt(5, b - 3, w - 10, 1);
      }
    });
    gilt(0, 9, w, 2);
    gilt(0, h - 11, w, 2);
  }
  ctx.globalCompositeOperation = 'source-over';
}

function createDressAtlas(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = ATLAS_COLS * TILE_W;
  canvas.height = ATLAS_ROWS * TILE_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas2D unavailable');
  for (let i = 0; i < DRESS_TILES; i++) {
    drawTile(ctx, i, (i % ATLAS_COLS) * TILE_W, Math.floor(i / ATLAS_COLS) * TILE_H);
  }
  const tex = new THREE.CanvasTexture(canvas);
  // Data channels, not colour: keep them linear.
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = 8;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  return tex;
}

// ---------------------------------------------------------------------------
// Volume shader
// ---------------------------------------------------------------------------

const VOL_VERT_PARS = /* glsl */ `
attribute vec2 aDress;
uniform float uGrow;
varying vec3 vDNormal;
varying vec2 vDUv;
varying vec2 vTileUv;
`;

const VOL_VERT_BODY = /* glsl */ `
#include <begin_vertex>
vDNormal = normal;
vDUv = uv;
float dTile = aDress.x;
vec2 dCell = vec2(mod(dTile, ${ATLAS_COLS}.0), floor(dTile / ${ATLAS_COLS}.0));
vec2 dInset = vec2(${GUTTER}.5 / ${TILE_W}.0, ${GUTTER}.5 / ${TILE_H}.0);
vec2 dLocal = dInset + uv * (1.0 - 2.0 * dInset);
vTileUv = vec2((dCell.x + dLocal.x) / ${ATLAS_COLS}.0, 1.0 - (dCell.y + 1.0 - dLocal.y) / ${ATLAS_ROWS}.0);
float dGrow = clamp(uGrow * 1.35 - aDress.y, 0.0, 1.0);
dGrow = 1.0 - pow(1.0 - dGrow, 3.0);
transformed *= max(dGrow, 0.0001);
`;

const VOL_FRAG_PARS = /* glsl */ `
uniform sampler2D uDressAtlas;
uniform float uDim;
varying vec3 vDNormal;
varying vec2 vDUv;
varying vec2 vTileUv;
`;

const VOL_FRAG_COLOR = /* glsl */ `
#include <color_fragment>
vec3 dN = normalize(vDNormal);
float dGilt = 0.0;
vec3 dLeather = diffuseColor.rgb;
if (dN.z > 0.5) {
	// Spine: atlas relief, morocco title labels, gilt tooling; rounded-spine falloff.
	vec3 sp = texture2D(uDressAtlas, vTileUv).rgb;
	float roundSpine = 0.58 + 0.42 * sin(3.14159 * clamp(vDUv.x, 0.0, 1.0));
	vec3 labelCol = mix(vec3(0.045, 0.028, 0.02), vec3(0.22, 0.04, 0.03), step(0.5, fract(dLeather.g * 37.0)));
	vec3 base = mix(dLeather * (sp.r * 1.15), labelCol, sp.b * 0.9);
	// Head/tail of the spine sit deeper in the cubby shadow.
	float ao = mix(0.62, 1.0, 1.0 - smoothstep(0.86, 1.0, vDUv.y)) * mix(0.8, 1.0, smoothstep(0.0, 0.05, vDUv.y));
	dGilt = sp.g;
	diffuseColor.rgb = mix(base * roundSpine * ao, vec3(0.80, 0.58, 0.27) * (0.75 + 0.25 * roundSpine), dGilt);
} else if (abs(dN.y) > 0.5) {
	// Head / tail: aged page block between the boards.
	float board = 1.0 - step(0.1, vDUv.x) * step(vDUv.x, 0.9);
	float leaves = 0.85 + 0.15 * smoothstep(0.3, 0.7, fract(vDUv.x * 24.0));
	vec3 pages = vec3(0.62, 0.56, 0.45) * 0.3 * leaves;
	diffuseColor.rgb = mix(pages, dLeather * 0.7, board);
} else if (abs(dN.x) > 0.5) {
	diffuseColor.rgb = dLeather * 0.82;
} else {
	diffuseColor.rgb = dLeather * 0.55;
}
`;

const VOL_FRAG_ROUGH = /* glsl */ `
#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.32, dGilt);
`;

const VOL_FRAG_METAL = /* glsl */ `
#include <metalnessmap_fragment>
metalnessFactor = mix(metalnessFactor, 0.85, dGilt);
`;

const DIM_FRAG = /* glsl */ `
float dGray = dot(outgoingLight, vec3(0.299, 0.587, 0.114));
outgoingLight = mix(outgoingLight, mix(outgoingLight, vec3(dGray), 0.65) * 0.28, uDim);
#include <opaque_fragment>
`;

// ---------------------------------------------------------------------------
// Curio geometry (per-vertex colour + aMat = (metalness, roughness))
// ---------------------------------------------------------------------------

interface Paint {
  color: THREE.ColorRepresentation;
  metal?: number;
  rough?: number;
}

function painted(geo: THREE.BufferGeometry, paint: Paint, colorFn?: (p: THREE.Vector3) => THREE.Color): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  g.deleteAttribute('uv');
  const n = g.getAttribute('position').count;
  const col = new Float32Array(n * 3);
  const mat = new Float32Array(n * 2);
  const c = new THREE.Color(paint.color);
  const p = new THREE.Vector3();
  const pos = g.getAttribute('position');
  for (let i = 0; i < n; i++) {
    const cc = colorFn ? colorFn(p.fromBufferAttribute(pos, i)) : c;
    col.set([cc.r, cc.g, cc.b], i * 3);
    mat.set([paint.metal ?? 0, paint.rough ?? 0.6], i * 2);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aMat', new THREE.BufferAttribute(mat, 2));
  return g;
}

const BRASS: Paint = { color: '#b88a3e', metal: 0.9, rough: 0.34 };
const MARBLE: Paint = { color: '#e6e0d4', metal: 0, rough: 0.32 };

function cylinder(rt: number, rb: number, h: number, y: number, seg = 14, x = 0, z = 0): THREE.BufferGeometry {
  return new THREE.CylinderGeometry(rt, rb, h, seg).translate(x, y + h / 2, z);
}

function buildCurio(kind: CurioKind, seed: number): THREE.BufferGeometry {
  const rand = mulberry32(seed);
  const parts: THREE.BufferGeometry[] = [];
  switch (kind) {
    case 'bust': {
      parts.push(painted(new THREE.BoxGeometry(0.11, 0.035, 0.1).translate(0, 0.0175, 0), { color: '#3a3430', rough: 0.3 }));
      parts.push(painted(cylinder(0.028, 0.036, 0.03, 0.035), MARBLE));
      parts.push(painted(new THREE.SphereGeometry(0.06, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.62).scale(1.15, 1.0, 0.72).translate(0, 0.075, 0), MARBLE));
      parts.push(painted(cylinder(0.019, 0.022, 0.05, 0.125), MARBLE));
      parts.push(painted(new THREE.SphereGeometry(0.04, 16, 12).scale(0.9, 1.12, 0.98).translate(0, 0.198, 0.004), MARBLE));
      break;
    }
    case 'hourglass': {
      parts.push(painted(cylinder(0.042, 0.042, 0.012, 0), { color: '#4a2c18', rough: 0.5 }));
      parts.push(painted(cylinder(0.042, 0.042, 0.012, 0.158), { color: '#4a2c18', rough: 0.5 }));
      for (let k = 0; k < 3; k++) {
        const a = (k / 3) * Math.PI * 2;
        parts.push(painted(cylinder(0.004, 0.004, 0.146, 0.012, 6, Math.cos(a) * 0.034, Math.sin(a) * 0.034), BRASS));
      }
      const glass: Paint = { color: '#7c8a86', metal: 0.1, rough: 0.08 };
      parts.push(painted(cylinder(0.004, 0.027, 0.07, 0.085, 14), glass));
      parts.push(painted(cylinder(0.027, 0.004, 0.073, 0.012, 14), glass));
      parts.push(painted(cylinder(0.012, 0.026, 0.03, 0.013, 14), { color: '#c9a466', rough: 0.9 }));
      break;
    }
    case 'globe': {
      parts.push(painted(cylinder(0.05, 0.06, 0.016, 0), { color: '#3a2414', rough: 0.45 }));
      parts.push(painted(cylinder(0.008, 0.011, 0.07, 0.016, 8), BRASS));
      const tilt = new THREE.Matrix4().makeRotationZ(THREE.MathUtils.degToRad(23));
      const sphere = new THREE.SphereGeometry(0.066, 22, 16).applyMatrix4(tilt).translate(0, 0.16, 0);
      const ocean = new THREE.Color('#2c4c55');
      const land = new THREE.Color('#b39864');
      const off = rand() * 10;
      parts.push(painted(sphere, { color: '#2c4c55', rough: 0.4 }, (p) => {
        const v = Math.sin(p.x * 60 + off) * Math.sin(p.y * 47 - off) + Math.sin(p.z * 71 + off * 2) * 0.6;
        return v > 0.35 ? land : ocean;
      }));
      const meridian = new THREE.TorusGeometry(0.074, 0.0045, 6, 32, Math.PI * 1.15)
        .rotateZ(-Math.PI * 0.075)
        .applyMatrix4(tilt)
        .translate(0, 0.16, 0);
      parts.push(painted(meridian, BRASS));
      break;
    }
    case 'candlestick': {
      parts.push(painted(cylinder(0.026, 0.033, 0.014, 0, 16), BRASS));
      parts.push(painted(cylinder(0.008, 0.012, 0.03, 0.014, 12), BRASS));
      parts.push(painted(new THREE.SphereGeometry(0.014, 12, 8).translate(0, 0.05, 0), BRASS));
      parts.push(painted(cylinder(0.007, 0.009, 0.07, 0.06, 10), BRASS));
      parts.push(painted(cylinder(0.02, 0.01, 0.014, 0.13, 14), BRASS));
      parts.push(painted(cylinder(0.0105, 0.0105, 0.095, 0.144, 12), { color: '#eee5cc', rough: 0.7 }));
      parts.push(painted(cylinder(0.0012, 0.0012, 0.008, 0.239, 4), { color: '#1a1410', rough: 0.9 }));
      break;
    }
    case 'fern': {
      parts.push(painted(cylinder(0.058, 0.045, 0.085, 0, 16), { color: '#97502f', rough: 0.85 }));
      parts.push(painted(cylinder(0.064, 0.062, 0.016, 0.075, 16), { color: '#a35a36', rough: 0.85 }));
      parts.push(painted(cylinder(0.054, 0.054, 0.004, 0.084, 14), { color: '#2a1c12', rough: 1 }));
      const fronds = 9 + Math.floor(rand() * 4);
      for (let k = 0; k < fronds; k++) {
        const a = (k / fronds) * Math.PI * 2 + rand() * 0.4;
        const lean = 0.55 + rand() * 0.5;
        const len = 0.1 + rand() * 0.05;
        const leaf = new THREE.ConeGeometry(0.014, len, 4, 1).scale(1, 1, 0.25).translate(0, len / 2, 0);
        leaf.applyMatrix4(new THREE.Matrix4().makeRotationX(lean));
        leaf.applyMatrix4(new THREE.Matrix4().makeRotationY(a));
        leaf.translate(0, 0.088, 0);
        const g = new THREE.Color('#3d6a2c').offsetHSL((rand() - 0.5) * 0.04, 0, (rand() - 0.5) * 0.08);
        parts.push(painted(leaf, { color: g, rough: 0.7 }));
      }
      break;
    }
    case 'docbox': {
      const cloth = rand() < 0.5 ? '#22372b' : '#1d1b1a';
      parts.push(painted(new THREE.BoxGeometry(0.085, 0.285, 0.2).translate(0, 0.1425, 0), { color: cloth, rough: 0.85 }));
      parts.push(painted(new THREE.BoxGeometry(0.052, 0.034, 0.003).translate(0, 0.215, 0.1015), BRASS));
      parts.push(painted(new THREE.BoxGeometry(0.044, 0.026, 0.002).translate(0, 0.215, 0.103), { color: '#e3d7b8', rough: 0.9 }));
      parts.push(painted(new THREE.TorusGeometry(0.012, 0.0025, 6, 16).translate(0, 0.07, 0.101), BRASS));
      break;
    }
  }
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  return merged ?? new THREE.BufferGeometry();
}

const CURIO_VERT_PARS = /* glsl */ `
attribute vec2 aMat;
attribute vec3 aBase;
uniform float uGrow;
varying vec2 vMat;
`;

const CURIO_VERT_BODY = /* glsl */ `
#include <begin_vertex>
vMat = aMat;
float cGrow = clamp(uGrow * 1.35 - 0.35, 0.0, 1.0);
cGrow = 1.0 - pow(1.0 - cGrow, 3.0);
transformed = aBase + (transformed - aBase) * max(cGrow, 0.0001);
`;

function buildCurioMesh(curios: DressCurio[]): THREE.BufferGeometry | null {
  if (!curios.length) return null;
  const geos: THREE.BufferGeometry[] = [];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const one = new THREE.Vector3(1, 1, 1);
  for (const c of curios) {
    const g = buildCurio(c.kind, c.seed);
    q.setFromAxisAngle(up, c.rotY);
    m.compose(c.position, q, one);
    g.applyMatrix4(m);
    const n = g.getAttribute('position').count;
    const base = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) base.set([c.position.x, c.position.y, c.position.z], i * 3);
    g.setAttribute('aBase', new THREE.BufferAttribute(base, 3));
    geos.push(g);
  }
  const merged = mergeGeometries(geos, false);
  for (const g of geos) g.dispose();
  return merged;
}

// ---------------------------------------------------------------------------

export class ShelfDressing {
  readonly group = new THREE.Group();
  private volumes: THREE.InstancedMesh | null = null;
  private curios: THREE.Mesh | null = null;
  private atlas: THREE.CanvasTexture | null = null;
  private materials: THREE.Material[] = [];
  private grow = { value: 1 };
  private dim = { value: 0 };
  private dimTarget = 0;
  private growT = 1;
  private elapsed = 0;

  /** Volume / curio counts (for budgeting & debugging). */
  readonly stats = { volumes: 0, curios: 0 };

  constructor(private scene: THREE.Scene, spec: DressingSpec | undefined, animate = false) {
    this.group.name = 'shelf-dressing';
    const plan = planDressing(spec);
    this.stats.volumes = plan.volumes.length;
    this.stats.curios = plan.curios.length;
    if (animate) {
      this.growT = 0;
      this.grow.value = 0;
    }

    if (plan.volumes.length) {
      this.atlas = createDressAtlas();
      const geo = new THREE.BoxGeometry(1, 1, 1);
      const info = new Float32Array(plan.volumes.length * 2);
      const mat = new THREE.MeshStandardMaterial({ roughness: 0.74, metalness: 0.0 });
      const atlas = this.atlas;
      mat.onBeforeCompile = (shader) => {
        shader.uniforms.uDressAtlas = { value: atlas };
        shader.uniforms.uGrow = this.grow;
        shader.uniforms.uDim = this.dim;
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\n' + VOL_VERT_PARS)
          .replace('#include <begin_vertex>', VOL_VERT_BODY);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\n' + VOL_FRAG_PARS)
          .replace('#include <color_fragment>', VOL_FRAG_COLOR)
          .replace('#include <roughnessmap_fragment>', VOL_FRAG_ROUGH)
          .replace('#include <metalnessmap_fragment>', VOL_FRAG_METAL)
          .replace('#include <opaque_fragment>', DIM_FRAG);
      };
      mat.customProgramCacheKey = () => 'librarium-dress-volume-v1';
      this.materials.push(mat);

      const mesh = new THREE.InstancedMesh(geo, mat, plan.volumes.length);
      const m4 = new THREE.Matrix4();
      const color = new THREE.Color();
      const jitter = mulberry32(plan.volumes.length * 31 + 7);
      plan.volumes.forEach((v, i) => {
        m4.compose(v.position, v.quaternion, v.scale);
        mesh.setMatrixAt(i, m4);
        // Slight per-volume wear so a matched set isn't perfectly flat.
        color.setHex(v.color).multiplyScalar(0.9 + jitter() * 0.14);
        mesh.setColorAt(i, color);
        info[i * 2] = v.tile;
        info[i * 2 + 1] = jitter() * 0.35;
      });
      geo.setAttribute('aDress', new THREE.InstancedBufferAttribute(info, 2));
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.raycast = () => {};
      mesh.name = 'dressing-volumes';
      this.volumes = mesh;
      this.group.add(mesh);
    }

    const curioGeo = buildCurioMesh(plan.curios);
    if (curioGeo) {
      const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 1 });
      mat.onBeforeCompile = (shader) => {
        shader.uniforms.uGrow = this.grow;
        shader.uniforms.uDim = this.dim;
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\n' + CURIO_VERT_PARS)
          .replace('#include <begin_vertex>', CURIO_VERT_BODY);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nuniform float uDim;\nvarying vec2 vMat;')
          .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = vMat.y;')
          .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = vMat.x;')
          .replace('#include <opaque_fragment>', DIM_FRAG);
      };
      mat.customProgramCacheKey = () => 'librarium-dress-curio-v1';
      this.materials.push(mat);
      const mesh = new THREE.Mesh(curioGeo, mat);
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.raycast = () => {};
      mesh.name = 'dressing-curios';
      this.curios = mesh;
      this.group.add(mesh);
    }

    scene.add(this.group);
  }

  /** Dim alongside the real books while a search / filter highlight is active. */
  setDimmed(dimmed: boolean): void {
    this.dimTarget = dimmed ? 1 : 0;
  }

  update(dt: number): void {
    if (this.growT < 1) {
      this.elapsed += dt;
      this.growT = THREE.MathUtils.clamp((this.elapsed - GROW_DELAY) / GROW_TIME, 0, 1);
      this.grow.value = this.growT;
    }
    if (this.dim.value !== this.dimTarget) {
      const k = 1 - Math.exp(-dt * 9);
      this.dim.value += (this.dimTarget - this.dim.value) * k;
      if (Math.abs(this.dim.value - this.dimTarget) < 0.002) this.dim.value = this.dimTarget;
    }
  }

  dispose(): void {
    this.scene.remove(this.group);
    if (this.volumes) {
      this.volumes.geometry.dispose();
      this.volumes.dispose();
    }
    if (this.curios) this.curios.geometry.dispose();
    for (const m of this.materials) m.dispose();
    this.atlas?.dispose();
    this.volumes = null;
    this.curios = null;
    this.atlas = null;
  }
}
