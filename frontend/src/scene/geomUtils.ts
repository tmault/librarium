import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Geometry helpers for the heirloom architecture: world-scaled box UVs,
 * baked vertex-colour ambient occlusion, safe merging, and two tiny shader
 * injections (camera-distance dither fade and an outside-the-room cutaway).
 */

// ---------------------------------------------------------------------------
// UVs
// ---------------------------------------------------------------------------

let uvSeed = 1;
function nextOffset(): [number, number] {
  uvSeed = (uvSeed * 16807) % 2147483647;
  const a = uvSeed / 2147483647;
  uvSeed = (uvSeed * 16807) % 2147483647;
  return [a, uvSeed / 2147483647];
}

const AXES = ['x', 'y', 'z'] as const;

/**
 * Rewrite a box-like (axis-aligned) geometry's UVs in metres so the wood grain
 * keeps a constant physical scale. Grain (texture V) runs along the box's
 * longest axis; end-grain faces use the other two axes. Call before rotating.
 */
export function boxUV(geo: THREE.BufferGeometry, metersPerRepeat = 1.2): THREE.BufferGeometry {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const nrm = geo.getAttribute('normal') as THREE.BufferAttribute;
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute | undefined;
  if (!pos || !nrm || !uv) return geo;
  geo.computeBoundingBox();
  const size = geo.boundingBox!.getSize(new THREE.Vector3());
  const dims = [size.x, size.y, size.z];
  const grain = dims[0] >= dims[1] && dims[0] >= dims[2] ? 0 : dims[1] >= dims[2] ? 1 : 2;
  const [ou, ov] = nextOffset();
  const inv = 1 / metersPerRepeat;
  const p = [0, 0, 0];
  for (let i = 0; i < pos.count; i++) {
    p[0] = pos.getX(i);
    p[1] = pos.getY(i);
    p[2] = pos.getZ(i);
    const ax = Math.abs(nrm.getX(i));
    const ay = Math.abs(nrm.getY(i));
    const az = Math.abs(nrm.getZ(i));
    const n = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
    const t0 = (n + 1) % 3;
    const t1 = (n + 2) % 3;
    let u: number;
    let v: number;
    if (grain === t0) {
      v = p[t0];
      u = p[t1];
    } else if (grain === t1) {
      v = p[t1];
      u = p[t0];
    } else {
      u = p[t0];
      v = p[t1];
    }
    uv.setXY(i, u * inv + ou, v * inv + ov);
  }
  uv.needsUpdate = true;
  return geo;
}

/** Scale existing UVs (e.g. cylinder / lathe parts) so textures stay in proportion. */
export function scaleUV(geo: THREE.BufferGeometry, su: number, sv: number): THREE.BufferGeometry {
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute | undefined;
  if (!uv) return geo;
  const [ou, ov] = nextOffset();
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * su + ou, uv.getY(i) * sv + ov);
  uv.needsUpdate = true;
  return geo;
}

/** Remap 0..1 UVs into a sub-rectangle of an atlas. */
export function remapUV(geo: THREE.BufferGeometry, u0: number, v0: number, u1: number, v1: number): THREE.BufferGeometry {
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute | undefined;
  if (!uv) return geo;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
  }
  uv.needsUpdate = true;
  return geo;
}

/** Planar UVs from a geometry's bounding box in the given plane (0..1). */
export function planarUV(geo: THREE.BufferGeometry, a: 'x' | 'y' | 'z' = 'x', b: 'x' | 'y' | 'z' = 'y'): THREE.BufferGeometry {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  geo.computeBoundingBox();
  const bb = geo.boundingBox!;
  const ia = AXES.indexOf(a);
  const ib = AXES.indexOf(b);
  const minA = bb.min.getComponent(ia);
  const minB = bb.min.getComponent(ib);
  const spanA = Math.max(1e-6, bb.max.getComponent(ia) - minA);
  const spanB = Math.max(1e-6, bb.max.getComponent(ib) - minB);
  const arr = new Float32Array(pos.count * 2);
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    arr[i * 2] = (v.getComponent(ia) - minA) / spanA;
    arr[i * 2 + 1] = (v.getComponent(ib) - minB) / spanB;
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(arr, 2));
  return geo;
}

// ---------------------------------------------------------------------------
// Baked vertex-colour shading (cheap ambient occlusion)
// ---------------------------------------------------------------------------

function ensureColor(geo: THREE.BufferGeometry): THREE.BufferAttribute {
  let col = geo.getAttribute('color') as THREE.BufferAttribute | undefined;
  if (!col) {
    const n = geo.getAttribute('position').count;
    col = new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3);
    geo.setAttribute('color', col);
  }
  return col;
}

/** Multiply (or initialise) a uniform grey vertex shade. */
export function bakeVertexShade(geo: THREE.BufferGeometry, multiplier: number): THREE.BufferGeometry {
  const col = ensureColor(geo);
  for (let i = 0; i < col.count; i++) {
    col.setXYZ(i, col.getX(i) * multiplier, col.getY(i) * multiplier, col.getZ(i) * multiplier);
  }
  col.needsUpdate = true;
  return geo;
}

/** Vertical shade gradient: c0 at y0 → c1 at y1 (clamped), multiplied in. */
export function bakeGradientY(geo: THREE.BufferGeometry, y0: number, y1: number, c0: number, c1: number): THREE.BufferGeometry {
  const col = ensureColor(geo);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const t = THREE.MathUtils.clamp((pos.getY(i) - y0) / (y1 - y0 || 1), 0, 1);
    const m = c0 + (c1 - c0) * t;
    col.setXYZ(i, col.getX(i) * m, col.getY(i) * m, col.getZ(i) * m);
  }
  col.needsUpdate = true;
  return geo;
}

export interface RecessAOOptions {
  /** Local Z of the open (front) face. */
  frontZ: number;
  /** Local Z of the back panel. */
  backZ: number;
  /** Mirror about z = 0 (double-sided bays share a central back). */
  symmetric?: boolean;
  /** Shade at the back of the recess. */
  back?: number;
  /** Extra multiplier on downward-facing faces (shelf undersides). */
  underside?: number;
}

/**
 * Recess occlusion for shelf boards / inner posts, evaluated in the bay's
 * local frame before it is rotated into place: full brightness on the front
 * trim fading to `back` (≈0.55) against the back panel, with shelf undersides
 * further darkened (≈0.72) to read as the shadowed top of each cubby.
 */
export function bakeShelfRecessAO(geo: THREE.BufferGeometry, o: RecessAOOptions): THREE.BufferGeometry {
  const col = ensureColor(geo);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const nrm = geo.getAttribute('normal') as THREE.BufferAttribute;
  const back = o.back ?? 0.58;
  const under = o.underside ?? 0.72;
  const span = Math.abs(o.frontZ - o.backZ) || 1;
  for (let i = 0; i < pos.count; i++) {
    const z = o.symmetric ? Math.abs(pos.getZ(i)) : pos.getZ(i);
    const t = THREE.MathUtils.clamp(Math.abs(o.frontZ - z) / span, 0, 1);
    let m = 1 + (back - 1) * Math.pow(t, 0.8);
    if (nrm && nrm.getY(i) < -0.5) m *= under;
    col.setXYZ(i, col.getX(i) * m, col.getY(i) * m, col.getZ(i) * m);
  }
  col.needsUpdate = true;
  return geo;
}

// ---------------------------------------------------------------------------
// Merging
// ---------------------------------------------------------------------------

const KEEP = new Set(['position', 'normal', 'uv', 'color']);

/**
 * Merge geometries after normalising them to one attribute layout
 * (position, normal, uv[, color]) and one index mode. Inputs are disposed.
 */
export function mergeClean(geos: THREE.BufferGeometry[], withColor = false): THREE.BufferGeometry | null {
  if (!geos.length) return null;
  const anyNonIndexed = geos.some((g) => !g.index);
  const prepared: THREE.BufferGeometry[] = [];
  for (const g of geos) {
    let out = g;
    if (anyNonIndexed && g.index) {
      out = g.toNonIndexed();
      g.dispose();
    }
    const n = out.getAttribute('position').count;
    if (!out.getAttribute('normal')) out.computeVertexNormals();
    if (!out.getAttribute('uv')) out.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
    if (withColor) ensureColor(out);
    for (const name of Object.keys(out.attributes)) {
      if (!KEEP.has(name) || (name === 'color' && !withColor)) out.deleteAttribute(name);
    }
    out.morphAttributes = {};
    out.clearGroups();
    prepared.push(out);
  }
  const merged = mergeGeometries(prepared, false);
  for (const g of prepared) g.dispose();
  if (merged) {
    merged.computeBoundingSphere();
    merged.computeBoundingBox();
  }
  return merged;
}

// ---------------------------------------------------------------------------
// Part buckets: one merged mesh per material slot
// ---------------------------------------------------------------------------

export type PartSlot =
  | 'walnut'
  | 'walnutFade'
  | 'oak'
  | 'darkEnv'
  | 'brass'
  | 'brassEnv'
  | 'brassFade'
  | 'plaster'
  | 'bookRows'
  | 'glass'
  | 'shade'
  | 'bulb'
  | 'bankerGlass'
  | 'leather'
  | 'paper'
  | 'rug'
  | 'inlay'
  | 'dome'
  | 'signFace'
  // Grand architecture (dome, vault, galleries, columns, busts).
  | 'marble'
  | 'gilt'
  | 'iron'
  | 'coffer'
  | 'vault'
  | 'gallery'
  /** Vault arches, dome rings, beams, cove lips: gallery walnut that never casts sun shadows. */
  | 'ceilingWood'
  | 'fresco'
  | 'sky';

export type Parts = Record<PartSlot, THREE.BufferGeometry[]>;

export function createParts(): Parts {
  return {
    walnut: [], walnutFade: [], oak: [], darkEnv: [], brass: [], brassEnv: [], brassFade: [],
    plaster: [], bookRows: [], glass: [], shade: [], bulb: [], bankerGlass: [], leather: [],
    paper: [], rug: [], inlay: [], dome: [], signFace: [],
    marble: [], gilt: [], iron: [], coffer: [], vault: [], gallery: [], ceilingWood: [], fresco: [], sky: [],
  };
}

/** Axis-aligned box with world-scaled UVs (before any rotation). */
export function box(w: number, h: number, d: number, x = 0, y = 0, z = 0, mpr = 1.2): THREE.BufferGeometry {
  const g = boxUV(new THREE.BoxGeometry(w, h, d), mpr);
  g.translate(x, y, z);
  return g;
}

/** Vertical cylinder centred at (x, y, z). */
export function cyl(rTop: number, rBot: number, h: number, x = 0, y = 0, z = 0, seg = 12, open = false): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(rTop, rBot, h, seg, 1, open);
  g.translate(x, y, z);
  return g;
}

/** Push copies of `geos` transformed by `m` into a bucket (inputs are consumed). */
export function pushXf(bucket: THREE.BufferGeometry[], m: THREE.Matrix4, ...geos: THREE.BufferGeometry[]): void {
  for (const g of geos) {
    g.applyMatrix4(m);
    bucket.push(g);
  }
}

/** Frame matrix: rotate about Y then translate. */
export function frameY(x: number, y: number, z: number, rotY: number): THREE.Matrix4 {
  return new THREE.Matrix4().makeRotationY(rotY).setPosition(x, y, z);
}

/**
 * Wall frame: local +X runs along the wall, +Y up, +Z points into the room.
 * `cx, cz` is the wall-plane point at local x = 0.
 */
export function wallFrame(cx: number, cz: number, inwardX: number, inwardZ: number): THREE.Matrix4 {
  const n = new THREE.Vector3(inwardX, 0, inwardZ).normalize();
  const d = new THREE.Vector3(n.z, 0, -n.x);
  const m = new THREE.Matrix4().makeBasis(d, new THREE.Vector3(0, 1, 0), n);
  m.setPosition(cx, 0, cz);
  return m;
}

// ---------------------------------------------------------------------------
// Shader injections
// ---------------------------------------------------------------------------

function chainCompile(
  mat: THREE.Material,
  key: string,
  fn: (shader: THREE.WebGLProgramParametersWithUniforms) => void,
): void {
  const prev = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey.bind(mat);
  mat.onBeforeCompile = (shader, renderer) => {
    prev.call(mat, shader, renderer);
    fn(shader);
  };
  mat.customProgramCacheKey = () => `${prevKey()}|${key}`;
  mat.needsUpdate = true;
}

const DITHER_HASH = 'fract(sin(dot(floor(gl_FragCoord.xy), vec2(12.9898, 78.233))) * 43758.5453)';

/**
 * Stochastic camera-proximity fade for thin vertical rods (lamp cords, sign
 * posts, ladder stiles): fragments closer than `near` metres vanish, fully
 * solid beyond `far`, dithered in between — so nothing slender ever cuts
 * across the foreground or a pulled hero book. Requires a lit standard /
 * physical material (uses the built-in vViewPosition varying).
 */
export function applyCameraDitherFade(mat: THREE.Material, near = 1.2, far = 3.2): THREE.Material {
  chainCompile(mat, `dither:${near}:${far}`, (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <clipping_planes_fragment>',
      `#include <clipping_planes_fragment>
      {
        float camFade = smoothstep(${near.toFixed(3)}, ${far.toFixed(3)}, length(vViewPosition));
        if (camFade < ${DITHER_HASH}) discard;
      }`,
    );
  });
  return mat;
}

export type EnvelopeShape =
  | { kind: 'rect'; minX: number; maxX: number; minZ: number; maxZ: number; ceilY: number; band: number; galleryCamY?: number }
  | { kind: 'circle'; radius: number; springY: number; band: number; galleryCamY?: number };

/**
 * Dollhouse cutaway for wall- and ceiling-mounted trim: when the camera is
 * outside the room envelope, any fragment in the wall band on the camera's
 * side is discarded (the plaster shell itself is back-face culled already),
 * so perimeter cases, frames and beams never block the view into the room.
 */
export function applyEnvelopeCutaway(mat: THREE.Material, env: EnvelopeShape): THREE.Material {
  const f = (v: number) => v.toFixed(3);
  let test: string;
  if (env.kind === 'rect') {
    // An orbit camera hovering inside the gallery band above gallery level counts as
    // "outside" for that wall, so the near gallery, balustrade and colonnade never fill
    // the foreground. Eye-level walkers stay below galleryCamY and see the full room.
    const gy = f(env.galleryCamY ?? 1e4);
    test = `
      bool hi = cameraPosition.y > ${gy};
      bool cut =
        ((cameraPosition.x > ${f(env.maxX)} || (hi && cameraPosition.x > ${f(env.maxX - env.band)})) && vCutWorld.x > ${f(env.maxX - env.band)}) ||
        ((cameraPosition.x < ${f(env.minX)} || (hi && cameraPosition.x < ${f(env.minX + env.band)})) && vCutWorld.x < ${f(env.minX + env.band)}) ||
        ((cameraPosition.z > ${f(env.maxZ)} || (hi && cameraPosition.z > ${f(env.maxZ - env.band)})) && vCutWorld.z > ${f(env.maxZ - env.band)}) ||
        ((cameraPosition.z < ${f(env.minZ)} || (hi && cameraPosition.z < ${f(env.minZ + env.band)})) && vCutWorld.z < ${f(env.minZ + env.band)}) ||
        (cameraPosition.y > ${f(env.ceilY)} && vCutWorld.y > ${f(env.ceilY - 1.2)});
      if (cut) discard;`;
  } else {
    test = `
      vec2 cutCam = cameraPosition.xz;
      float cutCamR = length(cutCam);
      vec2 cutFrag = vCutWorld.xz;
      float cutFragR = length(cutFrag);
      vec2 cutN = cutFrag / max(cutFragR, 1e-4);
      if (cutCamR > ${f(env.radius)}) {
        bool inBand = cutFragR > ${f(env.radius - env.band)} && dot(cutCam, cutN) > ${f(env.radius - 0.05)};
        bool inDome = vCutWorld.y > ${f(env.springY - 0.6)} && dot(cutN, cutCam / cutCamR) > 0.15;
        if (inBand || inDome) discard;
      } else if (cutCamR > ${f(env.radius - env.band)} && cameraPosition.y > ${f(env.galleryCamY ?? 1e4)}) {
        // Orbit camera up in the gallery band: drop the near arc of gallery + colonnade.
        if (cutFragR > ${f(env.radius - env.band)} && vCutWorld.y < ${f(env.springY - 0.6)} && dot(cutN, cutCam / cutCamR) > 0.8) discard;
      }`;
  }
  chainCompile(mat, `cutaway:${JSON.stringify(env)}`, (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCutWorld;')
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        #ifdef USE_INSTANCING
          vCutWorld = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
        #else
          vCutWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
        #endif`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCutWorld;')
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>\n{${test}\n}`);
  });
  return mat;
}

// ---------------------------------------------------------------------------
// 2D footprint obstacles (for prop placement that must never overlap)
// ---------------------------------------------------------------------------

export interface Footprint {
  x: number;
  z: number;
  /** Half extents in the footprint's local frame. */
  hx: number;
  hz: number;
  rotY: number;
}

function axesOf(f: Footprint): Array<[number, number]> {
  const c = Math.cos(f.rotY);
  const s = Math.sin(f.rotY);
  // Local X / Z axes after a Y rotation (three.js convention).
  return [
    [c, -s],
    [s, c],
  ];
}

function project(f: Footprint, ax: [number, number]): [number, number] {
  const [a, b] = axesOf(f);
  const center = f.x * ax[0] + f.z * ax[1];
  const r = Math.abs(a[0] * ax[0] + a[1] * ax[1]) * f.hx + Math.abs(b[0] * ax[0] + b[1] * ax[1]) * f.hz;
  return [center - r, center + r];
}

/** Separating-axis overlap test between two oriented rectangles. */
export function footprintsOverlap(a: Footprint, b: Footprint, pad = 0): boolean {
  for (const ax of [...axesOf(a), ...axesOf(b)]) {
    const [a0, a1] = project(a, ax);
    const [b0, b1] = project(b, ax);
    if (a1 + pad < b0 || b1 + pad < a0) return false;
  }
  return true;
}

export function isClear(f: Footprint, obstacles: Footprint[], pad = 0.15): boolean {
  for (const o of obstacles) if (footprintsOverlap(f, o, pad)) return false;
  return true;
}
