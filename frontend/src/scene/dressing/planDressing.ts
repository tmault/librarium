import * as THREE from 'three';
import type { DressingSlot, DressingSpec } from '../layoutEngine';
import { mulberry32 } from '../materials';

/**
 * Pure (DOM-free) planner for ambient shelf dressing: turns the layout's free
 * shelf runs into matched leather-bound sets, flat stacks, leaning folios and
 * the occasional curio. Everything is deterministic per slot seed, and every
 * item stays inside its slot's box, so it can never touch a real book.
 *
 * Volume convention: a unit box scaled (thickness, height, depth); the spine
 * is the local +Z face, which faces the reader on the shelf.
 */

export type CurioKind = 'bust' | 'hourglass' | 'globe' | 'candlestick' | 'fern' | 'docbox';

/** Curio bounding boxes in curio-local space: x ∈ ±w/2, z ∈ ±d/2, y ∈ [0, h]. */
export const CURIO_DIMS: Record<CurioKind, { w: number; d: number; h: number }> = {
  bust: { w: 0.15, d: 0.13, h: 0.25 },
  hourglass: { w: 0.09, d: 0.09, h: 0.17 },
  globe: { w: 0.17, d: 0.17, h: 0.27 },
  candlestick: { w: 0.07, d: 0.07, h: 0.25 },
  fern: { w: 0.19, d: 0.19, h: 0.24 },
  docbox: { w: 0.09, d: 0.21, h: 0.29 },
};
const CURIO_KINDS = Object.keys(CURIO_DIMS) as CurioKind[];

export interface DressVolume {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  /** (thickness, height, depth) of the unit box. */
  scale: THREE.Vector3;
  /** Leather / cloth colour, sRGB hex. */
  color: number;
  /** Spine-design tile in the dressing atlas. */
  tile: number;
}

export interface DressCurio {
  kind: CurioKind;
  position: THREE.Vector3;
  rotY: number;
  seed: number;
}

export interface DressingPlan {
  volumes: DressVolume[];
  curios: DressCurio[];
}

/** Antique bindings: oxblood, bottle green, navy, tan, chestnut, black, plum, olive, vellum. */
const LEATHER = [
  0x6e2019, 0x5c1c16, 0x7a2a22, 0x2a4a35, 0x203d2a, 0x26345a, 0x2c3a5e, 0x9c6a3c, 0x82552f,
  0x74402a, 0x262120, 0x4c2838, 0x5a5530, 0xc0a97e, 0x3e4a5a,
];
/** Bookstore house stock: muted modern cloth. */
const CLOTH = [0x7a3b2e, 0x2f4a3c, 0x2b3a5c, 0xb59b6e, 0x5c2f3f, 0x3b3b38, 0x8c6a3c, 0x41566b, 0xcab996];
export const DRESS_TILES = 32;

const SEAT = 0.003;
const Y_UP = new THREE.Vector3(0, 1, 0);
const Z_AX = new THREE.Vector3(0, 0, 1);

type Item =
  | { kind: 'run'; w: number; n: number; t: number; h: number; d: number; color: number; tile: number }
  | { kind: 'lean'; w: number; t: number; h: number; d: number; color: number; tile: number; angle: number }
  | { kind: 'stack'; w: number; books: Array<{ t: number; h: number; d: number; color: number; tile: number }> }
  | { kind: 'curio'; w: number; curio: CurioKind }
  | { kind: 'gap'; w: number };

function pick<T>(rand: () => number, arr: T[]): T {
  return arr[Math.floor(rand() * arr.length) % arr.length];
}

function planShelf(slot: DressingSlot, rand: () => number): Item[] {
  const L = slot.length;
  const C = slot.clearance;
  const D = slot.depth;
  const items: Item[] = [];
  const target = L * (slot.whole ? 0.9 + rand() * 0.07 : 0.9 + rand() * 0.08);
  let used = 0;
  let curios = 0;
  const maxCurios = slot.whole ? (L > 2 ? 2 : 1) : L > 0.8 ? 1 : 0;
  const hMax = Math.min(0.335, C - 0.02);
  if (hMax < 0.16) return items;
  let guard = 0;
  while (guard++ < 200) {
    const rem = target - used;
    if (rem < 0.03) break;
    const r = rand();
    const allowCurio = curios < maxCurios && items.length > 0 && rem > 0.28;
    if (allowCurio && r < (slot.whole ? 0.22 : 0.16)) {
      const kind = pick(rand, CURIO_KINDS);
      const dims = CURIO_DIMS[kind];
      if (dims.h <= C - 0.015 && dims.d <= D - 0.02 && dims.w + 0.08 <= rem) {
        items.push({ kind: 'gap', w: 0.03 + rand() * 0.02 });
        items.push({ kind: 'curio', w: dims.w, curio: kind });
        items.push({ kind: 'gap', w: 0.03 + rand() * 0.02 });
        used += dims.w + 0.1;
        curios++;
        continue;
      }
    }
    if (r > 0.88 && rem > 0.26) {
      // Flat stack of 2–4 odd volumes, largest at the bottom.
      const k = 2 + Math.floor(rand() * 3);
      const books: Array<{ t: number; h: number; d: number; color: number; tile: number }> = [];
      let h = Math.min(rem - 0.01, 0.2 + rand() * 0.1);
      let stackH = 0;
      for (let i = 0; i < k; i++) {
        const t = 0.03 + rand() * 0.035;
        if (stackH + t > C - 0.03) break;
        const d = Math.min(D - 0.01, h * (0.66 + rand() * 0.06));
        books.push({ t, h, d, color: pick(rand, LEATHER), tile: Math.floor(rand() * DRESS_TILES) });
        stackH += t + 0.001;
        h *= 0.9 + rand() * 0.07;
      }
      if (books.length) {
        items.push({ kind: 'stack', w: books[0].h, books });
        used += books[0].h;
        const g = 0.006 + rand() * 0.014;
        items.push({ kind: 'gap', w: g });
        used += g;
        continue;
      }
    }
    // A matched set — encyclopaedia-style run of identical volumes.
    const t = 0.032 + rand() * 0.03;
    const h = Math.min(hMax, 0.22 + rand() * 0.115);
    const d = Math.min(D - 0.008, h * (0.64 + rand() * 0.08));
    const want = 4 + Math.floor(rand() * 11);
    const n = Math.min(want, Math.floor((rem + 0.0005) / (t + 0.0015)));
    if (n < 1) break;
    const color = pick(rand, LEATHER);
    const tile = Math.floor(rand() * DRESS_TILES);
    const w = n * t + (n - 1) * 0.0015;
    items.push({ kind: 'run', w, n, t, h, d, color, tile });
    used += w;
    // Occasionally a taller folio leans on the end of the run.
    const angle = THREE.MathUtils.degToRad(8 + rand() * 6);
    const lh = Math.min(C - 0.03, h + 0.02 + rand() * 0.05);
    const lt = 0.03 + rand() * 0.025;
    const lfoot = lt * Math.cos(angle) + lh * Math.sin(angle);
    if (rand() < 0.14 && target - used > lfoot + 0.02 && lh * Math.cos(angle) + lt * Math.sin(angle) < C - 0.01) {
      const ld = Math.min(D - 0.008, lh * 0.7);
      items.push({ kind: 'lean', w: lfoot + 0.004, t: lt, h: lh, d: ld, color: pick(rand, LEATHER), tile: Math.floor(rand() * DRESS_TILES), angle });
      used += lfoot + 0.004;
    }
    const g = rand() < 0.5 ? 0.002 : 0.004 + rand() * 0.012;
    items.push({ kind: 'gap', w: g });
    used += g;
  }
  while (items.length && items[items.length - 1].kind === 'gap') items.pop();
  return items;
}

function planTable(slot: DressingSlot, rand: () => number): Item[] {
  const items: Item[] = [];
  const L = slot.length;
  let used = 0;
  let guard = 0;
  while (guard++ < 50) {
    const h = 0.19 + rand() * 0.07;
    if (used + h > L - 0.02) break;
    const k = 2 + Math.floor(rand() * 4);
    const books: Array<{ t: number; h: number; d: number; color: number; tile: number }> = [];
    const color = pick(rand, CLOTH);
    const d = Math.min(slot.depth - 0.03, h * (0.66 + rand() * 0.05));
    const tile = Math.floor(rand() * DRESS_TILES);
    let stackH = 0;
    for (let i = 0; i < k; i++) {
      const t = 0.022 + rand() * 0.02;
      if (stackH + t > slot.clearance) break;
      // Same title stacked: one colour, matching size.
      books.push({ t, h, d, color, tile });
      stackH += t + 0.001;
    }
    if (rand() < 0.35 && items.length) {
      items.push({ kind: 'gap', w: 0.05 + rand() * 0.08 });
      used += items[items.length - 1].w;
      continue;
    }
    items.push({ kind: 'stack', w: h, books });
    used += h;
    items.push({ kind: 'gap', w: 0.06 + rand() * 0.06 });
    used += items[items.length - 1].w;
  }
  while (items.length && items[items.length - 1].kind === 'gap') items.pop();
  return items;
}

/** Expand a slot's item sequence into world-space volumes / curios. */
function emit(slot: DressingSlot, items: Item[], rand: () => number, plan: DressingPlan): void {
  const used = items.reduce((n, it) => n + it.w, 0);
  const slack = Math.max(0, slot.length - used);
  // Pack against the real books' bookend (slack ends up by the bay post);
  // whole shelves get a random offset. Leaners always follow their run, so
  // they rest on it whichever end is packed.
  let cursor: number;
  if (slot.abuts === 1) cursor = slot.length / 2 - used;
  else if (slot.abuts === -1) cursor = -slot.length / 2;
  else if (slot.abuts === 2) cursor = -used / 2;
  else cursor = -slot.length / 2 + slack * (0.2 + rand() * 0.6);

  const origin = new THREE.Vector3(slot.x, slot.y, slot.z);
  const qSlot = new THREE.Quaternion().setFromAxisAngle(Y_UP, slot.rotY);
  const toWorld = (lx: number, ly: number, lz: number) =>
    new THREE.Vector3(lx, ly, lz).applyQuaternion(qSlot).add(origin);
  const flat = new THREE.Quaternion().setFromAxisAngle(Z_AX, Math.PI / 2);

  for (const it of items) {
    if (it.kind === 'gap') {
      cursor += it.w;
      continue;
    }
    if (it.kind === 'run') {
      for (let i = 0; i < it.n; i++) {
        const cx = cursor + it.t / 2 + i * (it.t + 0.0015);
        plan.volumes.push({
          position: toWorld(cx, SEAT + it.h / 2, -it.d / 2),
          quaternion: qSlot.clone(),
          scale: new THREE.Vector3(it.t, it.h, it.d),
          color: it.color,
          tile: it.tile,
        });
      }
    } else if (it.kind === 'lean') {
      // Tips back onto the run on its left (top toward local −x).
      const a = it.angle;
      const foot = it.t * Math.cos(a) + it.h * Math.sin(a);
      const cx = cursor + 0.004 + foot / 2;
      const cy = SEAT + (it.t / 2) * Math.sin(a) + (it.h / 2) * Math.cos(a);
      const q = qSlot.clone().multiply(new THREE.Quaternion().setFromAxisAngle(Z_AX, a));
      plan.volumes.push({
        position: toWorld(cx, cy, -it.d / 2),
        quaternion: q,
        scale: new THREE.Vector3(it.t, it.h, it.d),
        color: it.color,
        tile: it.tile,
      });
    } else if (it.kind === 'stack') {
      let y = SEAT;
      const yaw = slot.surface === 'table' ? (rand() - 0.5) * 0.08 : 0;
      const cx = cursor + it.w / 2;
      for (const b of it.books) {
        const q = qSlot.clone()
          .multiply(new THREE.Quaternion().setFromAxisAngle(Y_UP, yaw))
          .multiply(flat);
        const zc = slot.surface === 'table' ? -slot.depth / 2 : -b.d / 2;
        plan.volumes.push({
          position: toWorld(cx, y + b.t / 2, zc),
          quaternion: q,
          scale: new THREE.Vector3(b.t, b.h, b.d),
          color: b.color,
          tile: b.tile,
        });
        y += b.t + 0.001;
      }
    } else if (it.kind === 'curio') {
      const dims = CURIO_DIMS[it.curio];
      const zc = -Math.min(slot.depth - dims.d / 2 - 0.01, 0.125);
      plan.curios.push({
        kind: it.curio,
        position: toWorld(cursor + it.w / 2, 0.002, zc),
        rotY: slot.rotY + (rand() - 0.5) * 0.3,
        seed: Math.floor(rand() * 1e9),
      });
    }
    cursor += it.w;
  }
}

export function planDressing(spec: DressingSpec | undefined): DressingPlan {
  const plan: DressingPlan = { volumes: [], curios: [] };
  if (!spec) return plan;
  for (const slot of spec.slots) {
    const rand = mulberry32(slot.seed * 2654435761 + 977);
    const items = slot.surface === 'table' ? planTable(slot, rand) : planShelf(slot, rand);
    if (items.length) emit(slot, items, rand, plan);
  }
  return plan;
}
