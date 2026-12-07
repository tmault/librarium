import * as THREE from 'three';
import type { LayoutMode } from '../types/library';
import type { ArchitectureSpec, WorldBounds } from './layoutEngine';
import { CEILING_Y_HALL, CEILING_Y_ROTUNDA, ROOM_MARGIN } from './sceneConstants';

/**
 * Eye-level walk mode: a first-person glider that moves at human scale through
 * the stacks with smooth acceleration, 2D sliding collision against the
 * layout's bays / tables / rotunda centrepiece, and A*-planned glides for
 * minimap jumps, book inspection and returning to where you were walking.
 */

export const EYE_HEIGHT = 1.6;
/** Collision radius of the walker's "body" on the floor plan. */
export const BODY_RADIUS = 0.34;
const WALK_SPEED = 2.6;
const RUN_SPEED = 6.2;
const MAX_SPEED = 8;
const LOOK_SENSITIVITY = 0.0034;
const PITCH_MIN = -1.25;
/** ~80° up: enough to look straight into the rotunda dome / hall coffers. */
const PITCH_MAX = 1.4;
const GRID_CELL = 0.4;

export interface WalkPose {
  x: number;
  z: number;
  /** Heading; forward = (−sin yaw, 0, −cos yaw) — same convention as the orbit azimuth. */
  yaw: number;
  /** Positive looks up. */
  pitch: number;
}

export interface FloorPoint {
  x: number;
  z: number;
}

interface Box {
  x: number;
  z: number;
  c: number;
  s: number;
  hx: number;
  hz: number;
}

interface Circle {
  x: number;
  z: number;
  r: number;
}

type Room =
  | { kind: 'rect'; minX: number; maxX: number; minZ: number; maxZ: number }
  | { kind: 'circle'; r: number };

export function smoothstep(a: number, b: number, x: number): number {
  const t = THREE.MathUtils.clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

export function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/** Shortest-path angle interpolation. */
export function lerpAngle(a: number, b: number, t: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

/** Yaw that faces from (x, z) toward (tx, tz). */
export function yawToward(x: number, z: number, tx: number, tz: number): number {
  return Math.atan2(-(tx - x), -(tz - z));
}

// ---------------------------------------------------------------------------
// Collision world (floor plan)
// ---------------------------------------------------------------------------

export class CollisionWorld {
  readonly layout: LayoutMode;
  readonly bounds: WorldBounds;
  readonly ceilingY: number;
  readonly room: Room;
  /** Radius of the rotunda drum's inner wall (0 for halls). */
  readonly drumRadius: number;
  private boxes: Box[] = [];
  /** Boxes that come from the layout spec (bays / tables) — these define the aisles. */
  private specBoxes = 0;
  private circles: Circle[] = [];
  private grid: { nx: number; nz: number; x0: number; z0: number; free: Uint8Array } | null = null;

  constructor(bounds: WorldBounds, spec: ArchitectureSpec | null, layout: LayoutMode) {
    this.layout = layout;
    this.bounds = bounds;
    this.ceilingY = layout === 'rotunda' ? CEILING_Y_ROTUNDA : CEILING_Y_HALL;
    for (const b of spec?.bays ?? []) {
      this.boxes.push({
        x: b.x, z: b.z, c: Math.cos(b.rotY), s: Math.sin(b.rotY),
        hx: b.width / 2 + 0.05, hz: b.depth / 2 + 0.06,
      });
    }
    for (const t of spec?.tables ?? []) {
      this.boxes.push({
        x: t.x, z: t.z, c: Math.cos(t.rotY), s: Math.sin(t.rotY),
        hx: t.width / 2 + 0.08, hz: t.depth / 2 + 0.08,
      });
    }
    this.specBoxes = this.boxes.length;
    if (layout === 'rotunda') {
      const rings = spec?.rotundaRings ?? [];
      // Mirrors the architecture builder's drum apothem (outermost ring / bay + 4.5 m).
      const outer = Math.max(
        rings.length ? rings[rings.length - 1] : 9,
        ...(spec?.bays ?? []).map((b) => Math.hypot(b.x, b.z)),
        (spec?.centerRadius ?? 4) + 2,
      );
      this.drumRadius = outer + 4.5;
      this.room = { kind: 'circle', r: this.drumRadius - 0.9 };
      // Pedestal + armillary of the centrepiece.
      this.circles.push({ x: 0, z: 0, r: 1.05 });
    } else {
      this.drumRadius = 0;
      const m = ROOM_MARGIN - 0.55;
      this.room = {
        kind: 'rect',
        minX: bounds.minX - m,
        maxX: bounds.maxX + m,
        minZ: bounds.minZ - m,
        maxZ: bounds.maxZ + m,
      };
    }
  }

  /**
   * Extra solid footprints the architecture places on its own (reading desks, lamp tables…),
   * in the builder's Footprint shape: centre, yaw, half extents.
   */
  addFootprints(list: ReadonlyArray<{ x: number; z: number; rotY: number; hx: number; hz: number }>): void {
    for (const f of list) {
      this.boxes.push({ x: f.x, z: f.z, c: Math.cos(f.rotY), s: Math.sin(f.rotY), hx: f.hx, hz: f.hz });
    }
    this.grid = null;
  }

  get obstacleCount(): number {
    return this.boxes.length + this.circles.length;
  }

  /** Bounding rectangle of everything solid (or the room centre when empty). */
  obstacleExtent(): { minX: number; maxX: number; minZ: number; maxZ: number } {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const b of this.boxes.slice(0, this.specBoxes)) {
      const ex = Math.abs(b.c) * b.hx + Math.abs(b.s) * b.hz;
      const ez = Math.abs(b.s) * b.hx + Math.abs(b.c) * b.hz;
      minX = Math.min(minX, b.x - ex); maxX = Math.max(maxX, b.x + ex);
      minZ = Math.min(minZ, b.z - ez); maxZ = Math.max(maxZ, b.z + ez);
    }
    if (!isFinite(minX)) {
      const c = this.center();
      return { minX: c.x, maxX: c.x, minZ: c.z, maxZ: c.z };
    }
    return { minX, maxX, minZ, maxZ };
  }

  center(): FloorPoint {
    if (this.room.kind === 'circle') return { x: 0, z: 0 };
    return { x: (this.room.minX + this.room.maxX) / 2, z: (this.room.minZ + this.room.maxZ) / 2 };
  }

  /** Distance from (x, z) to the nearest solid surface or wall; negative when inside one. */
  clearance(x: number, z: number): number {
    let d = this.wallDistance(x, z);
    for (const b of this.boxes) {
      const dx = x - b.x;
      const dz = z - b.z;
      const lx = b.c * dx - b.s * dz;
      const lz = b.s * dx + b.c * dz;
      const ox = Math.abs(lx) - b.hx;
      const oz = Math.abs(lz) - b.hz;
      const bd = ox > 0 || oz > 0 ? Math.hypot(Math.max(ox, 0), Math.max(oz, 0)) : Math.max(ox, oz);
      if (bd < d) d = bd;
    }
    for (const c of this.circles) {
      const cd = Math.hypot(x - c.x, z - c.z) - c.r;
      if (cd < d) d = cd;
    }
    return d;
  }

  private wallDistance(x: number, z: number): number {
    const r = this.room;
    if (r.kind === 'circle') return r.r - Math.hypot(x, z);
    return Math.min(x - r.minX, r.maxX - x, z - r.minZ, r.maxZ - z);
  }

  isFree(x: number, z: number, radius = BODY_RADIUS): boolean {
    return this.clearance(x, z) >= radius;
  }

  /** Push a disc of `radius` out of every obstacle and back inside the room (sliding response). */
  resolve(p: FloorPoint, radius = BODY_RADIUS): void {
    for (let iter = 0; iter < 4; iter++) {
      let moved = false;
      for (const b of this.boxes) {
        const dx = p.x - b.x;
        const dz = p.z - b.z;
        const lx = b.c * dx - b.s * dz;
        const lz = b.s * dx + b.c * dz;
        const qx = THREE.MathUtils.clamp(lx, -b.hx, b.hx);
        const qz = THREE.MathUtils.clamp(lz, -b.hz, b.hz);
        let nx = lx - qx;
        let nz = lz - qz;
        const d = Math.hypot(nx, nz);
        let push = 0;
        if (d > 1e-6) {
          if (d >= radius) continue;
          nx /= d;
          nz /= d;
          push = radius - d;
        } else {
          // Centre is inside the box: leave through the nearest face.
          const px = b.hx - Math.abs(lx);
          const pz = b.hz - Math.abs(lz);
          if (px < pz) { nx = Math.sign(lx) || 1; nz = 0; push = px + radius; }
          else { nx = 0; nz = Math.sign(lz) || 1; push = pz + radius; }
        }
        // Local → world (inverse of the rotation above).
        p.x += (b.c * nx + b.s * nz) * push;
        p.z += (-b.s * nx + b.c * nz) * push;
        moved = true;
      }
      for (const c of this.circles) {
        const dx = p.x - c.x;
        const dz = p.z - c.z;
        const d = Math.hypot(dx, dz);
        const min = c.r + radius;
        if (d >= min) continue;
        const ux = d > 1e-6 ? dx / d : 0;
        const uz = d > 1e-6 ? dz / d : 1;
        p.x = c.x + ux * min;
        p.z = c.z + uz * min;
        moved = true;
      }
      this.clampToRoom(p, radius);
      if (!moved) break;
    }
  }

  clampToRoom(p: FloorPoint, radius = BODY_RADIUS): void {
    const r = this.room;
    if (r.kind === 'circle') {
      const d = Math.hypot(p.x, p.z);
      const max = r.r - radius;
      if (d > max) {
        p.x *= max / d;
        p.z *= max / d;
      }
    } else {
      p.x = THREE.MathUtils.clamp(p.x, r.minX + radius, r.maxX - radius);
      p.z = THREE.MathUtils.clamp(p.z, r.minZ + radius, r.maxZ - radius);
    }
  }

  /** Nearest walkable point to (x, z). */
  nearestFree(x: number, z: number, radius = BODY_RADIUS): FloorPoint {
    const p = { x, z };
    this.resolve(p, radius);
    if (this.isFree(p.x, p.z, radius - 0.02)) return p;
    // Spiral search for an open spot (e.g. deep inside a cluster of bays).
    for (let ring = 1; ring < 60; ring++) {
      const rr = ring * 0.3;
      const n = Math.max(8, Math.round(rr * 8));
      let best: FloorPoint | null = null;
      let bestC = -Infinity;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        const q = { x: x + Math.cos(a) * rr, z: z + Math.sin(a) * rr };
        const c = this.clearance(q.x, q.z);
        if (c >= radius && c > bestC) {
          best = q;
          bestC = c;
        }
      }
      if (best) return best;
    }
    return p;
  }

  /** True when a disc can slide straight from a to b. */
  lineOfSight(a: FloorPoint, b: FloorPoint, radius = BODY_RADIUS): boolean {
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const steps = Math.max(1, Math.ceil(len / 0.18));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      if (this.clearance(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t) < radius) return false;
    }
    return true;
  }

  /** Minimum clearance sampled along a segment. */
  segmentClearance(a: FloorPoint, b: FloorPoint): number {
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const steps = Math.max(1, Math.ceil(len / 0.25));
    let m = Infinity;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      m = Math.min(m, this.clearance(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t));
    }
    return m;
  }

  private buildGrid(): NonNullable<CollisionWorld['grid']> {
    if (this.grid) return this.grid;
    const r = this.room;
    const x0 = r.kind === 'circle' ? -r.r : r.minX;
    const z0 = r.kind === 'circle' ? -r.r : r.minZ;
    const x1 = r.kind === 'circle' ? r.r : r.maxX;
    const z1 = r.kind === 'circle' ? r.r : r.maxZ;
    const nx = Math.max(2, Math.ceil((x1 - x0) / GRID_CELL));
    const nz = Math.max(2, Math.ceil((z1 - z0) / GRID_CELL));
    const free = new Uint8Array(nx * nz);
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const x = x0 + (i + 0.5) * GRID_CELL;
        const z = z0 + (j + 0.5) * GRID_CELL;
        free[j * nx + i] = this.clearance(x, z) >= BODY_RADIUS + 0.04 ? 1 : 0;
      }
    }
    this.grid = { nx, nz, x0, z0, free };
    return this.grid;
  }

  /**
   * A* over a 40 cm occupancy grid, then string-pulled into a short list of
   * waypoints (start and goal included). Falls back to a straight line.
   */
  findPath(from: FloorPoint, to: FloorPoint): FloorPoint[] {
    if (this.lineOfSight(from, to, BODY_RADIUS - 0.04)) return [from, to];
    const g = this.buildGrid();
    const cellOf = (p: FloorPoint) => {
      const i = THREE.MathUtils.clamp(Math.floor((p.x - g.x0) / GRID_CELL), 0, g.nx - 1);
      const j = THREE.MathUtils.clamp(Math.floor((p.z - g.z0) / GRID_CELL), 0, g.nz - 1);
      return j * g.nx + i;
    };
    const nearestOpen = (c: number) => {
      if (g.free[c]) return c;
      const ci = c % g.nx;
      const cj = (c / g.nx) | 0;
      for (let r = 1; r < 12; r++) {
        for (let dj = -r; dj <= r; dj++) {
          for (let di = -r; di <= r; di++) {
            if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
            const i = ci + di;
            const j = cj + dj;
            if (i < 0 || j < 0 || i >= g.nx || j >= g.nz) continue;
            if (g.free[j * g.nx + i]) return j * g.nx + i;
          }
        }
      }
      return c;
    };
    const start = nearestOpen(cellOf(from));
    const goal = nearestOpen(cellOf(to));
    const n = g.nx * g.nz;
    const gScore = new Float32Array(n).fill(Infinity);
    const came = new Int32Array(n).fill(-1);
    const closed = new Uint8Array(n);
    const gi = goal % g.nx;
    const gj = (goal / g.nx) | 0;
    const h = (c: number) => {
      const dx = Math.abs((c % g.nx) - gi);
      const dz = Math.abs(((c / g.nx) | 0) - gj);
      return Math.max(dx, dz) + (Math.SQRT2 - 1) * Math.min(dx, dz);
    };
    const heap = new MinHeap();
    gScore[start] = 0;
    heap.push(start, h(start));
    let found = false;
    while (heap.size) {
      const c = heap.pop();
      if (c === goal) { found = true; break; }
      if (closed[c]) continue;
      closed[c] = 1;
      const ci = c % g.nx;
      const cj = (c / g.nx) | 0;
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          if (!di && !dj) continue;
          const i = ci + di;
          const j = cj + dj;
          if (i < 0 || j < 0 || i >= g.nx || j >= g.nz) continue;
          const nc = j * g.nx + i;
          if (!g.free[nc] || closed[nc]) continue;
          // No corner cutting.
          if (di && dj && (!g.free[cj * g.nx + i] || !g.free[j * g.nx + ci])) continue;
          const cost = gScore[c] + (di && dj ? Math.SQRT2 : 1);
          if (cost < gScore[nc]) {
            gScore[nc] = cost;
            came[nc] = c;
            heap.push(nc, cost + h(nc));
          }
        }
      }
    }
    if (!found) return [from, to];
    const cells: FloorPoint[] = [];
    for (let c = goal; c !== -1; c = came[c]) {
      cells.push({ x: g.x0 + ((c % g.nx) + 0.5) * GRID_CELL, z: g.z0 + (((c / g.nx) | 0) + 0.5) * GRID_CELL });
    }
    cells.reverse();
    cells[0] = from;
    cells[cells.length - 1] = to;
    // String pulling: keep only the waypoints needed for line of sight (with slack for curve smoothing).
    const out: FloorPoint[] = [from];
    let anchor = 0;
    while (anchor < cells.length - 1) {
      let next = anchor + 1;
      for (let k = cells.length - 1; k > anchor + 1; k--) {
        if (this.lineOfSight(cells[anchor], cells[k], BODY_RADIUS + 0.12)) { next = k; break; }
      }
      out.push(cells[next]);
      anchor = next;
    }
    return out;
  }

  /**
   * The hall's central aisle (or the rotunda's best radial aisle): a walkable
   * line through the bookcases with clearance on both sides, oriented so it
   * starts at the end farther from `towards` (usually the overview camera).
   */
  centralAisle(towards?: FloorPoint): { start: FloorPoint; end: FloorPoint; dir: FloorPoint } {
    const c = this.center();
    if (this.room.kind === 'circle') {
      const R = this.room.r;
      const base = towards ? Math.atan2(towards.z, towards.x) : Math.PI / 2;
      let best = base;
      let bestScore = -Infinity;
      for (let k = -36; k <= 36; k++) {
        const a = base + THREE.MathUtils.degToRad(k * 1.25);
        const p0 = { x: Math.cos(a) * (R - 0.6), z: Math.sin(a) * (R - 0.6) };
        const p1 = { x: Math.cos(a) * 2.2, z: Math.sin(a) * 2.2 };
        const score = Math.min(1.6, this.segmentClearance(p0, p1)) * 4 - Math.abs(k) * 0.01;
        if (score > bestScore) { bestScore = score; best = a; }
      }
      const start = { x: Math.cos(best) * (R - 0.7), z: Math.sin(best) * (R - 0.7) };
      const end = { x: Math.cos(best) * 2.4, z: Math.sin(best) * 2.4 };
      return { start, end, dir: { x: -Math.cos(best), z: -Math.sin(best) } };
    }
    const r = this.room;
    const ext = this.obstacleExtent();
    const pad = 1.2;
    type Cand = { axis: 'x' | 'z'; off: number; score: number };
    let best: Cand | null = null;
    for (const axis of ['x', 'z'] as const) {
      // A line running along `axis` at fixed offset on the other axis.
      const lo = axis === 'x' ? ext.minZ : ext.minX;
      const hi = axis === 'x' ? ext.maxZ : ext.maxX;
      const mid = axis === 'x' ? c.z : c.x;
      const spanAlong = axis === 'x' ? r.maxX - r.minX : r.maxZ - r.minZ;
      for (let off = lo; off <= hi + 1e-6; off += 0.1) {
        const a = axis === 'x' ? { x: ext.minX, z: off } : { x: off, z: ext.minZ };
        const b = axis === 'x' ? { x: ext.maxX, z: off } : { x: off, z: ext.maxZ };
        const cl = this.segmentClearance(a, b);
        if (cl < 0.9) continue;
        // Prefer wide, central aisles along the long axis that are genuinely flanked by shelving.
        const score = Math.min(cl, 2.2) * 3 - Math.abs(off - mid) * 0.35 + spanAlong * 0.04;
        if (!best || score > best.score) best = { axis, off, score };
      }
    }
    if (!best) {
      const longX = r.maxX - r.minX >= r.maxZ - r.minZ;
      best = { axis: longX ? 'x' : 'z', off: longX ? c.z : c.x, score: 0 };
    }
    // Begin / end at the aisle mouths, just clear of the shelving: the perimeter walkway beyond
    // holds reading desks that aren't part of the layout spec.
    const mouth = 1.5;
    let start: FloorPoint;
    let end: FloorPoint;
    if (best.axis === 'x') {
      start = { x: Math.max(r.minX + pad, ext.minX - mouth), z: best.off };
      end = { x: Math.min(r.maxX - pad, ext.maxX + mouth), z: best.off };
    } else {
      start = { x: best.off, z: Math.max(r.minZ + pad, ext.minZ - mouth) };
      end = { x: best.off, z: Math.min(r.maxZ - pad, ext.maxZ + mouth) };
    }
    if (towards) {
      const ds = Math.hypot(start.x - towards.x, start.z - towards.z);
      const de = Math.hypot(end.x - towards.x, end.z - towards.z);
      if (ds < de) [start, end] = [end, start];
    }
    const len = Math.max(1e-6, Math.hypot(end.x - start.x, end.z - start.z));
    return { start, end, dir: { x: (end.x - start.x) / len, z: (end.z - start.z) / len } };
  }
}

class MinHeap {
  private ids: number[] = [];
  private keys: number[] = [];

  get size(): number {
    return this.ids.length;
  }

  push(id: number, key: number): void {
    const ids = this.ids;
    const keys = this.keys;
    let i = ids.length;
    ids.push(id);
    keys.push(key);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] <= key) break;
      ids[i] = ids[p];
      keys[i] = keys[p];
      i = p;
    }
    ids[i] = id;
    keys[i] = key;
  }

  pop(): number {
    const ids = this.ids;
    const keys = this.keys;
    const top = ids[0];
    const lastId = ids.pop()!;
    const lastKey = keys.pop()!;
    if (ids.length) {
      let i = 0;
      const n = ids.length;
      for (;;) {
        const l = i * 2 + 1;
        if (l >= n) break;
        const r = l + 1;
        const m = r < n && keys[r] < keys[l] ? r : l;
        if (keys[m] >= lastKey) break;
        ids[i] = ids[m];
        keys[i] = keys[m];
        i = m;
      }
      ids[i] = lastId;
      keys[i] = lastKey;
    }
    return top;
  }
}

// ---------------------------------------------------------------------------
// Walker
// ---------------------------------------------------------------------------

interface Glide {
  t: number;
  dur: number;
  curve: THREE.CatmullRomCurve3 | null;
  from: FloorPoint;
  to: FloorPoint;
  fromYaw: number;
  toYaw: number;
  fromPitch: number;
  toPitch: number;
  /** Turn to look along the path while travelling (long, multi-waypoint glides). */
  lookAlong: boolean;
}

export class WalkController {
  readonly pose: WalkPose = { x: 0, z: 0, yaw: 0, pitch: 0 };
  /** Smoothed look-at point a few metres ahead (lighting focus, minimap). */
  readonly lookTarget = new THREE.Vector3();
  private world: CollisionWorld | null = null;
  private yawDes = 0;
  private pitchDes = 0;
  private vel = new THREE.Vector2();
  private glide: Glide | null = null;
  private tmpEye = new THREE.Vector3();
  private tmpDir = new THREE.Vector3();
  private tmpTangent = new THREE.Vector3();
  private tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  /** Metres travelled under direct keyboard / wheel control since the last reset. */
  walked = 0;

  setWorld(world: CollisionWorld): void {
    this.world = world;
    this.glide = null;
  }

  getPose(): WalkPose {
    return { ...this.pose };
  }

  get isGliding(): boolean {
    return !!this.glide;
  }

  /** Teleport (no glide). */
  setPose(p: WalkPose): void {
    this.pose.x = p.x;
    this.pose.z = p.z;
    this.pose.yaw = p.yaw;
    this.pose.pitch = THREE.MathUtils.clamp(p.pitch, PITCH_MIN, PITCH_MAX);
    if (this.world) this.world.resolve(this.pose);
    this.yawDes = this.pose.yaw;
    this.pitchDes = this.pose.pitch;
    this.vel.set(0, 0);
    this.glide = null;
    this.updateLookTarget();
  }

  /** Drag-to-look ("grab the world": the view follows the pointer like Street View). */
  look(dx: number, dy: number): void {
    this.cancelGlide();
    this.yawDes += dx * LOOK_SENSITIVITY;
    this.pitchDes = THREE.MathUtils.clamp(this.pitchDes + dy * LOOK_SENSITIVITY, PITCH_MIN, PITCH_MAX);
  }

  /** Mouse wheel / pinch: a gentle push forward (negative deltaY) or back. */
  nudge(deltaY: number): void {
    this.cancelGlide();
    const push = THREE.MathUtils.clamp(-deltaY * 0.011, -2.6, 2.6);
    this.vel.x += -Math.sin(this.pose.yaw) * push;
    this.vel.y += -Math.cos(this.pose.yaw) * push;
    const sp = this.vel.length();
    if (sp > MAX_SPEED) this.vel.multiplyScalar(MAX_SPEED / sp);
  }

  cancelGlide(): void {
    if (!this.glide) return;
    this.glide = null;
    this.yawDes = this.pose.yaw;
    this.pitchDes = this.pose.pitch;
  }

  /** Walk (A*-planned, eased) to a floor point and finish facing yaw / pitch. */
  glideTo(target: WalkPose, opts: { speed?: number; minDur?: number; maxDur?: number } = {}): void {
    const world = this.world;
    const to = world ? world.nearestFree(target.x, target.z) : { x: target.x, z: target.z };
    const from = { x: this.pose.x, z: this.pose.z };
    const pts = world ? world.findPath(from, to) : [from, to];
    let len = 0;
    for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
    const turn = Math.abs(lerpAngle(0, target.yaw - this.pose.yaw, 1));
    const dur = THREE.MathUtils.clamp(
      Math.max(len / (opts.speed ?? 4.2), turn * 0.45),
      opts.minDur ?? 0.9,
      opts.maxDur ?? 5,
    );
    let curve: THREE.CatmullRomCurve3 | null = null;
    if (pts.length > 2) {
      curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(p.x, 0, p.z)), false, 'centripetal', 0.5);
    }
    this.vel.set(0, 0);
    this.glide = {
      t: 0,
      dur,
      curve,
      from,
      to,
      fromYaw: this.pose.yaw,
      toYaw: target.yaw,
      fromPitch: this.pose.pitch,
      toPitch: THREE.MathUtils.clamp(target.pitch, PITCH_MIN, PITCH_MAX),
      lookAlong: len > 5 && pts.length > 2,
    };
  }

  update(dt: number, keys: ReadonlySet<string>): void {
    const p = this.pose;
    let fx = 0;
    let fz = 0;
    if (keys.has('w') || keys.has('arrowup')) fz += 1;
    if (keys.has('s') || keys.has('arrowdown')) fz -= 1;
    if (keys.has('d') || keys.has('arrowright')) fx += 1;
    if (keys.has('a') || keys.has('arrowleft')) fx -= 1;
    const wantsMove = fx !== 0 || fz !== 0;
    if (wantsMove) this.cancelGlide();

    if (this.glide) {
      const g = this.glide;
      g.t = Math.min(1, g.t + dt / g.dur);
      const e = easeInOutCubic(g.t);
      if (g.curve) {
        const pt = g.curve.getPointAt(e);
        p.x = pt.x;
        p.z = pt.z;
      } else {
        p.x = THREE.MathUtils.lerp(g.from.x, g.to.x, e);
        p.z = THREE.MathUtils.lerp(g.from.z, g.to.z, e);
      }
      if (g.lookAlong && g.curve) {
        g.curve.getTangentAt(Math.min(0.999, e), this.tmpTangent);
        const along = Math.atan2(-this.tmpTangent.x, -this.tmpTangent.z);
        const into = smoothstep(0, 0.22, g.t);
        const out = smoothstep(0.62, 1, g.t);
        p.yaw = lerpAngle(lerpAngle(g.fromYaw, along, into), g.toYaw, out);
        p.pitch = THREE.MathUtils.lerp(THREE.MathUtils.lerp(g.fromPitch, -0.04, into), g.toPitch, out);
      } else {
        p.yaw = lerpAngle(g.fromYaw, g.toYaw, e);
        p.pitch = THREE.MathUtils.lerp(g.fromPitch, g.toPitch, e);
      }
      this.yawDes = p.yaw;
      this.pitchDes = p.pitch;
      if (g.t >= 1) this.glide = null;
      this.updateLookTarget();
      return;
    }

    // Smooth acceleration toward the wished velocity; friction glides to rest when released.
    const speed = keys.has('shift') ? RUN_SPEED : WALK_SPEED;
    let wx = 0;
    let wz = 0;
    if (wantsMove) {
      const inv = 1 / Math.hypot(fx, fz);
      const sy = Math.sin(this.yawDes);
      const cy = Math.cos(this.yawDes);
      // forward = (−sin, −cos), right = (cos, −sin)
      wx = (-sy * fz + cy * fx) * inv * speed;
      wz = (-cy * fz - sy * fx) * inv * speed;
    }
    const k = 1 - Math.exp(-dt * (wantsMove ? 5.5 : 3.8));
    this.vel.x += (wx - this.vel.x) * k;
    this.vel.y += (wz - this.vel.y) * k;
    if (this.vel.lengthSq() > 1e-6) {
      const ox = p.x;
      const oz = p.z;
      p.x += this.vel.x * dt;
      p.z += this.vel.y * dt;
      if (this.world) this.world.resolve(p);
      const moved = Math.hypot(p.x - ox, p.z - oz);
      this.walked += moved;
      // Bleed velocity into walls so releasing a key never "sticks" against a bay.
      if (dt > 0) {
        const ax = (p.x - ox) / dt;
        const az = (p.z - oz) / dt;
        if (Math.hypot(ax, az) < this.vel.length() * 0.98) {
          this.vel.x += (ax - this.vel.x) * 0.5;
          this.vel.y += (az - this.vel.y) * 0.5;
        }
      }
    } else {
      this.vel.set(0, 0);
    }

    const kl = 1 - Math.exp(-dt * 16);
    p.yaw += (this.yawDes - p.yaw) * kl;
    p.pitch += (this.pitchDes - p.pitch) * kl;
    this.updateLookTarget();
  }

  /** Eye position + orientation for the walker. */
  computeCamera(outPos: THREE.Vector3, outQuat: THREE.Quaternion): void {
    const p = this.pose;
    outPos.set(p.x, EYE_HEIGHT, p.z);
    // YXZ Euler: yaw about world up, then pitch — no roll, ever.
    this.tmpEuler.set(p.pitch, p.yaw, 0, 'YXZ');
    outQuat.setFromEuler(this.tmpEuler);
  }

  private updateLookTarget(): void {
    const p = this.pose;
    const cp = Math.cos(p.pitch);
    this.tmpDir.set(-Math.sin(p.yaw) * cp, Math.sin(p.pitch), -Math.cos(p.yaw) * cp);
    this.tmpEye.set(p.x, EYE_HEIGHT, p.z);
    this.lookTarget.copy(this.tmpEye).addScaledVector(this.tmpDir, 4);
  }
}
