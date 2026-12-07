import * as THREE from 'three';
import type { ArchitectureSpec, WorldBounds } from '../layoutEngine';
import { CEILING_Y_HALL, GALLERY_DEPTH, GALLERY_FLOOR_Y, ROOM_MARGIN } from '../sceneConstants';
import { bakeVertexShade, box, isClear, planarUV, pushXf, wallFrame, type Footprint, type Parts } from '../geomUtils';
import { addArchedWindow, type WindowInfo } from '../props/windows';
import { addWallSconce } from '../props/sconces';
import { windowShaftSource, type ShaftSource } from '../props/shafts';
import { WALL_CASE_DEPTH, WALL_CASE_TOP, buildPilaster, buildWallRun } from '../props/trim';
import { addHookRail, addLadder } from '../props/ladders';
import { addColumn } from './columns';
import { buildGallery, type GalleryEdge } from './gallery';
import { addSpiralStair } from './spiralStair';
import { addBust } from './busts';
import { buildCofferGrid, spaced, sweepBand, type CofferSurface } from './coffers';
import type { RoomResult } from './roomTypes';

/**
 * Grand Stacks & Bookstore halls, two storeys high: book-lined ground-floor
 * cases behind a marble colonnade carrying a walnut gallery with an iron
 * balustrade, a second tier of cases on the gallery, arched clerestory
 * windows, then — for the Stacks — a coffered oak barrel vault with
 * transverse arches and thermal windows in the end tympana (Long Room
 * homage, with marble busts at the bay ends), or — for the Bookstore — a
 * lighter cream coffered ceiling with a spine of leaded skylights.
 * A cast-iron spiral stair climbs to the gallery.
 */

const COL_R = 0.21;
const STAIR_R = 0.95;
const BAY = 4.4;
const CLERESTORY = { y0: 9.35, y1: 11.4 };
const UPPER_PILASTER_W = 0.46;

interface WallDef {
  key: 'px' | 'nx' | 'pz' | 'nz';
  m: THREE.Matrix4;
  /** Frame-local run length (px/nx are shortened by the corner cases). */
  len: number;
  /** Frame-local x of the wall's true corner start (−CD for px/nx). */
  off: number;
  /** Full corner-to-corner wall length. */
  full: number;
  inward: THREE.Vector3;
  /** Column stations (frame-local x), corners included at either end. */
  cols: number[];
}

function rowsOf(values: number[]): number[] {
  const out: number[] = [];
  for (const v of [...values].sort((a, b) => a - b)) {
    if (!out.length || Math.abs(out[out.length - 1] - v) > 0.05) out.push(v);
  }
  return out;
}

export function buildGrandHall(parts: Parts, spec: ArchitectureSpec, bounds: WorldBounds, obstacles: Footprint[]): RoomResult {
  const minX = bounds.minX - ROOM_MARGIN;
  const maxX = bounds.maxX + ROOM_MARGIN;
  const minZ = bounds.minZ - ROOM_MARGIN;
  const maxZ = bounds.maxZ + ROOM_MARGIN;
  const lenX = maxX - minX;
  const lenZ = maxZ - minZ;
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  const H = CEILING_Y_HALL;
  const GY = GALLERY_FLOOR_Y;
  const GD = GALLERY_DEPTH;
  const CD = WALL_CASE_DEPTH;
  const vaulted = spec.layout === 'stacks';
  const alongX = lenX >= lenZ;

  // --- Floor + plaster shell (outward normals; BackSide plaster) ---
  const floor = new THREE.PlaneGeometry(lenX, lenZ);
  floor.rotateX(-Math.PI / 2);
  floor.translate(cx, 0, cz);
  const shell: Array<[number, number, number, number]> = [
    [Math.PI / 2, maxX, cz, lenZ],
    [-Math.PI / 2, minX, cz, lenZ],
    [0, cx, maxZ, lenX],
    [Math.PI, cx, minZ, lenX],
  ];
  for (const [rot, x, z, w] of shell) {
    const g = new THREE.PlaneGeometry(w, H);
    g.rotateY(rot);
    g.translate(x, H / 2, z);
    parts.plaster.push(g);
  }

  // --- Wall definitions & column stations ---
  const stations = (full: number, off: number) => {
    const span = full - 2 * GD;
    const nb = Math.max(2, Math.round(span / BAY));
    return Array.from({ length: nb + 1 }, (_, k) => GD + (k * span) / nb - off);
  };
  const walls: WallDef[] = [
    { key: 'px', m: wallFrame(maxX, minZ + CD, -1, 0), len: lenZ - 2 * CD, off: CD, full: lenZ, inward: new THREE.Vector3(-1, 0, 0), cols: [] },
    { key: 'nx', m: wallFrame(minX, maxZ - CD, 1, 0), len: lenZ - 2 * CD, off: CD, full: lenZ, inward: new THREE.Vector3(1, 0, 0), cols: [] },
    { key: 'pz', m: wallFrame(maxX, maxZ, 0, -1), len: lenX, off: 0, full: lenX, inward: new THREE.Vector3(0, 0, -1), cols: [] },
    { key: 'nz', m: wallFrame(minX, minZ, 0, 1), len: lenX, off: 0, full: lenX, inward: new THREE.Vector3(0, 0, 1), cols: [] },
  ];
  for (const w of walls) w.cols = stations(w.full, w.off);
  const toWorld = (w: WallDef, x: number, z: number, y = 0) => new THREE.Vector3(x, y, z).applyMatrix4(w.m);
  const up = (m: THREE.Matrix4, y: number) => new THREE.Matrix4().makeTranslation(0, y, 0).multiply(m);

  // --- Spiral stair: mid-bay on the back wall first, then the others ---
  const colliders: Footprint[] = [];
  const gaps: THREE.Vector3[] = [];
  const stairBays: Array<{ w: WallDef; k: number }> = [];
  const order = ['nz', 'nx', 'px', 'pz'] as const;
  for (const key of order) {
    const w = walls.find((ww) => ww.key === key)!;
    const nb = w.cols.length - 1;
    const ks = Array.from({ length: nb }, (_, k) => k).sort((a, b) => Math.abs(a - 1) - Math.abs(b - 1));
    for (const k of ks) stairBays.push({ w, k });
  }
  for (const { w, k } of stairBays) {
    const mid = (w.cols[k] + w.cols[k + 1]) / 2;
    const c = toWorld(w, mid, GD + STAIR_R - 0.06);
    const fp: Footprint = { x: c.x, z: c.z, rotY: 0, hx: STAIR_R + 0.2, hz: STAIR_R + 0.2 };
    if (!isClear(fp, obstacles, 0.35)) continue;
    const exit = Math.atan2(-w.inward.z, -w.inward.x);
    colliders.push(addSpiralStair(parts, c.x, c.z, STAIR_R, GY, exit, 1.1, k % 2 === 1));
    gaps.push(toWorld(w, mid, GD));
    break;
  }

  // --- Ground floor: continuous cases, ladders mid-bay, colonnade ---
  const lamps: THREE.Vector3[] = [];
  const colPositions: THREE.Vector3[] = [];
  for (const w of walls) {
    buildWallRun(parts, w.m, w.len, { ladders: 0 });
    const nb = w.cols.length - 1;
    if (w.len > 3) addHookRail(parts, w.m, 0.15, w.len - 0.15, CD, WALL_CASE_TOP - 0.1, 'brassEnv');
    for (let k = 0; k < nb; k++) {
      if (k % 2 === 1) continue;
      const mid = (w.cols[k] + w.cols[k + 1]) / 2 + 0.4;
      if (gaps.some((g) => g.distanceTo(toWorld(w, mid, GD)) < 2.4)) continue;
      addLadder(parts, w.m, mid, CD, WALL_CASE_TOP - 0.1, { brassSlot: 'brassEnv' });
    }
    // Columns: px/nx skip the corners (pz/nz own them).
    const corners = w.key === 'pz' || w.key === 'nz';
    w.cols.forEach((x, k) => {
      if (!corners && (k === 0 || k === nb)) return;
      const p = toWorld(w, x, GD - 0.3);
      addColumn(parts, p.x, p.z, GY - 0.3, COL_R, { rotY: Math.atan2(w.inward.x, w.inward.z) });
      colPositions.push(p);
      colliders.push({ x: p.x, z: p.z, rotY: 0, hx: 0.32, hz: 0.32 });
      // Sconce on the room face of every second interior column.
      if (k > 0 && k < nb && k % 2 === 1) {
        const fm = new THREE.Matrix4().multiplyMatrices(w.m, new THREE.Matrix4().makeTranslation(x, 0, GD - 0.3 + COL_R + 0.02));
        lamps.push(addWallSconce(parts, fm, 0, 2.75));
      }
    });
  }

  // --- Gallery (mitred at the corners) ---
  const c00 = new THREE.Vector3(minX, 0, minZ), c10 = new THREE.Vector3(maxX, 0, minZ);
  const c11 = new THREE.Vector3(maxX, 0, maxZ), c01 = new THREE.Vector3(minX, 0, maxZ);
  const i00 = new THREE.Vector3(minX + GD, 0, minZ + GD), i10 = new THREE.Vector3(maxX - GD, 0, minZ + GD);
  const i11 = new THREE.Vector3(maxX - GD, 0, maxZ - GD), i01 = new THREE.Vector3(minX + GD, 0, maxZ - GD);
  const edges: GalleryEdge[] = [
    { wa: c00, wb: c10, a: i00, b: i10, inward: new THREE.Vector3(0, 0, 1) },
    { wa: c10, wb: c11, a: i10, b: i11, inward: new THREE.Vector3(-1, 0, 0) },
    { wa: c11, wb: c01, a: i11, b: i01, inward: new THREE.Vector3(0, 0, -1) },
    { wa: c01, wb: c00, a: i01, b: i00, inward: new THREE.Vector3(1, 0, 0) },
  ];
  buildGallery(parts, edges, { floorY: GY, gaps, columns: colPositions });

  // --- Upper storey: cases between pilasters, clerestory windows, sconces ---
  const windows: WindowInfo[] = [];
  for (const w of walls) {
    const mu = up(w.m, GY);
    const nb = w.cols.length - 1;
    const bounds = [0, ...w.cols.slice(1, nb), w.len];
    for (let b = 0; b < bounds.length - 1; b++) {
      const x0 = bounds[b] + (b === 0 ? 0 : UPPER_PILASTER_W / 2 + 0.05);
      const x1 = bounds[b + 1] - (b === bounds.length - 2 ? 0 : UPPER_PILASTER_W / 2 + 0.05);
      if (x1 - x0 > 0.8) {
        const runM = mu.clone().multiply(new THREE.Matrix4().makeTranslation(x0, 0, 0));
        buildWallRun(parts, runM, x1 - x0, { ladders: b % 3 === 1 ? 1 : 0 });
      }
      const mid = (bounds[b] + bounds[b + 1]) / 2;
      windows.push(addArchedWindow(parts, w.m, mid, { width: 1.45, ...CLERESTORY }));
    }
    for (let k = 1; k < nb; k++) {
      buildPilaster(parts, mu, w.cols[k], H - GY - 0.45, UPPER_PILASTER_W);
      if (k % 2 === 0) {
        const fm = mu.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0, 0.2));
        lamps.push(addWallSconce(parts, fm, w.cols[k], 3.55));
      }
    }
    // String course under the clerestory and the spring-line cornice with a concealed cove light.
    const L = w.len + 2 * CD + 0.6;
    const xm = w.len / 2;
    const dark = [
      box(L, 0.12, 0.2, xm, 9.08, 0.1),
      bakeVertexShade(box(L, 0.08, 0.3, xm, 9.18, 0.15), 0.85),
      box(L, 0.2, 0.3, xm, H - 0.4, 0.15),
      bakeVertexShade(box(L, 0.14, 0.5, xm, H - 0.23, 0.25), 0.85),
      box(L, 0.16, 0.72, xm, H - 0.08, 0.36),
    ];
    pushXf(parts.darkEnv, w.m, ...dark);
    pushXf(parts.gilt, w.m, box(L, 0.025, 0.02, xm, H - 0.3, 0.505), box(L, 0.02, 0.02, xm, 9.24, 0.3));
    pushXf(parts.ceilingWood, w.m, bakeVertexShade(box(L, 0.18, 0.06, xm, H + 0.09, 0.69), 0.9));
    pushXf(parts.bulb, w.m, box(L - 0.4, 0.025, 0.05, xm, H + 0.02, 0.5));
  }

  // --- Ceiling ---
  let topY = H + 0.6;
  let anchorY: (x: number, z: number) => number = () => H;
  const glowBands = vaulted
    ? { coveY0: H, coveY1: H + 6.5, topY0: H + 3, topY1: H + 8 }
    : { coveY0: H - 0.8, coveY1: H + 1.5, topY0: H - 1.5, topY1: H + 0.3 };
  if (vaulted) {
    const hw = (alongX ? lenZ : lenX) / 2;
    const c = alongX ? cz : cx;
    const a0 = alongX ? minX : minZ;
    const a1 = alongX ? maxX : maxZ;
    const rise = THREE.MathUtils.clamp(hw * 0.62, 4, 8);
    topY = H + rise;
    const surf: CofferSurface = {
      point(u, t, out) {
        const s = c + hw * Math.cos(t);
        const y = H + rise * Math.sin(t);
        return alongX ? out.set(u, y, s) : out.set(s, y, u);
      },
      inward(_u, t, out) {
        const gs = Math.cos(t) / hw;
        const gy = Math.sin(t) / rise;
        return (alongX ? out.set(0, -gy, -gs) : out.set(-gs, -gy, 0)).normalize();
      },
    };
    anchorY = (x, z) => {
      const s = ((alongX ? z : x) - c) / hw;
      return H + rise * Math.sqrt(Math.max(0, 1 - s * s)) - 0.3;
    };
    // Transverse arches over the long walls' column stations.
    const longWall = walls.find((w) => w.key === (alongX ? 'nz' : 'nx'))!;
    const archAt = longWall.cols.slice(1, -1).map((x) => (alongX ? toWorld(longWall, x, 0).x : toWorld(longWall, x, 0).z)).sort((p, q) => p - q);
    const AW = 0.56;
    const us: number[] = [a0];
    const gapCells = new Set<number>();
    const segs: Array<[number, number]> = [];
    let s0 = a0;
    for (const a of archAt) {
      segs.push([s0, a - AW / 2]);
      s0 = a + AW / 2;
    }
    segs.push([s0, a1]);
    segs.forEach(([p, q], si) => {
      const n = Math.max(1, Math.round((q - p) / 2.25));
      for (let k = 1; k <= n; k++) us.push(p + ((q - p) * k) / n);
      if (si < segs.length - 1) {
        gapCells.add(us.length - 1);
        us.push(segs[si + 1][0]);
      }
    });
    const per = (Math.PI * (3 * (hw + rise) - Math.sqrt((3 * hw + rise) * (hw + 3 * rise)))) / 2;
    const nv = Math.max(7, Math.round(per / 2.25) | 1);
    const grid = buildCofferGrid(surf, { us, vs: spaced(0, Math.PI, nv), depth: 0.3, rib: 0.085, rosette: 0.08, skip: (i) => gapCells.has(i) });
    if (grid.coffers) parts.vault.push(grid.coffers);
    parts.gilt.push(...grid.rosettes);
    const axis = alongX ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
    for (const a of archAt) {
      const path: THREE.Vector3[] = [];
      const nrm: THREE.Vector3[] = [];
      for (let k = 0; k <= 40; k++) {
        const t = (k / 40) * Math.PI;
        path.push(surf.point(a, t, new THREE.Vector3()));
        nrm.push(surf.inward(a, t, new THREE.Vector3()));
      }
      parts.ceilingWood.push(sweepBand(path, (k) => nrm[k], AW, 0.34, axis, 0.95));
      for (const sd of [-1, 1]) {
        const edgePath = path.map((p) => p.clone().addScaledVector(axis, sd * (AW / 2 + 0.012)));
        parts.gilt.push(sweepBand(edgePath, (k) => nrm[k], 0.024, 0.3, axis));
      }
      // Corbel brackets at the arch feet.
      for (const t of [0, Math.PI]) {
        const p = surf.point(a, t, new THREE.Vector3());
        const n = surf.inward(a, t, new THREE.Vector3());
        const g = box(alongX ? AW + 0.06 : 0.7, 0.55, alongX ? 0.7 : AW + 0.06);
        g.translate(p.x + n.x * 0.35, H - 0.62, p.z + n.z * 0.35);
        parts.ceilingWood.push(bakeVertexShade(g, 0.85));
      }
    }
    // End tympana: plaster lunette + a thermal (Diocletian) window.
    for (const end of [a0, a1]) {
      const outward = alongX ? new THREE.Vector3(Math.sign(end - cx), 0, 0) : new THREE.Vector3(0, 0, Math.sign(end - cz));
      const yAx = new THREE.Vector3(0, 1, 0);
      const xAx = new THREE.Vector3().crossVectors(yAx, outward);
      const base = alongX ? new THREE.Vector3(end, H, c) : new THREE.Vector3(c, H, end);
      const mOut = new THREE.Matrix4().makeBasis(xAx, yAx, outward).setPosition(base);
      const shape = new THREE.Shape();
      shape.absellipse(0, 0, hw + 0.05, rise + 0.05, 0, Math.PI, false, 0);
      const tym = new THREE.ShapeGeometry(shape, 40);
      tym.applyMatrix4(mOut);
      parts.plaster.push(tym);
      // Thermal window: glass faces inward (FrontSide), divided by two mullions.
      const inward = outward.clone().negate();
      const xIn = new THREE.Vector3().crossVectors(yAx, inward);
      const mIn = new THREE.Matrix4().makeBasis(xIn, yAx, inward).setPosition(base.clone().addScaledVector(inward, 0.03));
      const ww = hw * 0.56, wh = rise * 0.62;
      const wy0 = 0.25;
      const gShape = new THREE.Shape();
      gShape.absellipse(0, 0, ww, wh, 0, Math.PI, false, 0);
      const glass = new THREE.ShapeGeometry(gShape, 40);
      planarUV(glass, 'x', 'y');
      glass.translate(0, wy0, 0);
      glass.applyMatrix4(mIn);
      parts.glass.push(glass);
      const frame = new THREE.TorusGeometry(1, 0.06, 6, 40, Math.PI);
      frame.scale(ww + 0.06, wh + 0.06, 1);
      frame.translate(0, wy0, 0.05);
      const sill = box(ww * 2 + 0.4, 0.12, 0.3, 0, wy0 - 0.06, 0.12);
      const mullions = [-1, 1].map((sx) => box(0.12, wh * 0.94, 0.12, sx * ww * 0.34, wy0 + wh * 0.47, 0.06));
      const transom = box(ww * 2, 0.08, 0.1, 0, wy0 + wh * 0.42, 0.05);
      pushXf(parts.darkEnv, mIn, frame, sill, ...mullions, transom);
      pushXf(parts.gilt, mIn, box(0.34, 0.5, 0.12, 0, wy0 + wh + 0.1, 0.08));
      const bl = new THREE.Vector3(-ww, wy0, 0).applyMatrix4(mIn);
      const br = new THREE.Vector3(ww, wy0, 0).applyMatrix4(mIn);
      const tr = new THREE.Vector3(ww, wy0 + wh, 0).applyMatrix4(mIn);
      const tl = new THREE.Vector3(-ww, wy0 + wh, 0).applyMatrix4(mIn);
      windows.push({ corners: [bl, br, tr, tl], inward, center: new THREE.Vector3(0, wy0 + wh * 0.45, 0).applyMatrix4(mIn) });
    }
  } else {
    // Bookstore: cream coffered ceiling with a spine of leaded skylights along the long axis.
    const nX = Math.max(4, Math.round(lenX / 2.5));
    const nZ = Math.max(4, Math.round(lenZ / 2.5));
    const us = spaced(minX, maxX, nX);
    const vs = spaced(minZ, maxZ, nZ);
    const nShort = alongX ? nZ : nX;
    const nLong = alongX ? nX : nZ;
    const midA = Math.floor((nShort - 1) / 2);
    const midB = Math.ceil((nShort - 1) / 2);
    const isSky = (i: number, j: number) => {
      const s = alongX ? j : i;
      const l = alongX ? i : j;
      return (s === midA || s === midB) && l > 0 && l < nLong - 1 && l % 3 !== 0;
    };
    const surf: CofferSurface = {
      point: (u, v, out) => out.set(u, H, v),
      inward: (_u, _v, out) => out.set(0, -1, 0),
    };
    const grid = buildCofferGrid(surf, { us, vs, depth: 0.34, rib: 0.09, rosette: 0.08, skip: isSky });
    if (grid.coffers) parts.coffer.push(grid.coffers);
    parts.gilt.push(...grid.rosettes);
    for (const cell of grid.skipped) {
      const wx = cell.sizeU, wz = cell.sizeV;
      const c = cell.center;
      const glass = new THREE.PlaneGeometry(wx - 0.1, wz - 0.1);
      glass.rotateX(Math.PI / 2);
      glass.translate(c.x, H + 0.62, c.z);
      parts.glass.push(glass);
      // Light-well reveals and iron glazing bars.
      for (const [dx, dz, sx, sz] of [[0, wz / 2, wx, 0.05], [0, -wz / 2, wx, 0.05], [wx / 2, 0, 0.05, wz], [-wx / 2, 0, 0.05, wz]] as const) {
        parts.coffer.push(bakeVertexShade(box(sx, 0.64, sz, c.x + dx, H + 0.3, c.z + dz), 0.75));
      }
      for (const k of [-1, 0, 1]) {
        parts.iron.push(box(0.035, 0.04, wz - 0.1, c.x + (k * wx) / 3.2, H + 0.6, c.z));
        parts.iron.push(box(wx - 0.1, 0.04, 0.035, c.x, H + 0.6, c.z + (k * wz) / 3.2));
      }
      const y = H + 0.6;
      windows.push({
        corners: [
          new THREE.Vector3(c.x - wx / 2, y, c.z - wz / 2),
          new THREE.Vector3(c.x + wx / 2, y, c.z - wz / 2),
          new THREE.Vector3(c.x + wx / 2, y, c.z + wz / 2),
          new THREE.Vector3(c.x - wx / 2, y, c.z + wz / 2),
        ],
        inward: new THREE.Vector3(0, -1, 0),
        center: new THREE.Vector3(c.x, y, c.z),
      });
    }
    // Transverse beams every third cell, and two longitudinal beams flanking the skylights.
    for (let l = 0; l <= nLong; l += 3) {
      const g = alongX
        ? box(0.36, 0.42, lenZ, us[l], H - 0.21, cz)
        : box(lenX, 0.42, 0.36, cx, H - 0.21, vs[l]);
      parts.ceilingWood.push(bakeVertexShade(g, 0.9));
    }
    for (const s of [midA, midB + 1]) {
      const g = alongX ? box(lenX, 0.3, 0.3, cx, H - 0.15, vs[s]) : box(0.3, 0.3, lenZ, us[s], H - 0.15, cz);
      parts.ceilingWood.push(g);
    }
  }

  // --- Busts at the ends of the Stacks' bay rows (Long Room avenue) ---
  if (vaulted && spec.bays.length) {
    let seed = 1;
    const rows = rowsOf(spec.bays.map((b) => b.z));
    for (const z of rows) {
      const row = spec.bays.filter((b) => Math.abs(b.z - z) < 0.05 && Math.abs(Math.sin(b.rotY)) < 0.01);
      if (!row.length) continue;
      const lo = Math.min(...row.map((b) => b.x - b.width / 2));
      const hi = Math.max(...row.map((b) => b.x + b.width / 2));
      for (const [x, rot] of [[lo - 0.62, -Math.PI / 2], [hi + 0.62, Math.PI / 2]] as const) {
        const fp: Footprint = { x, z, rotY: rot, hx: 0.34, hz: 0.34 };
        if (!isClear(fp, [...obstacles, ...colliders], 0.08)) continue;
        if (x < minX + GD + 0.6 || x > maxX - GD - 0.6) continue;
        colliders.push(addBust(parts, x, z, rot, seed++));
      }
    }
  }

  // --- Shafts: sun-facing windows, nearest the centre first (bounded overdraw) ---
  const clip = (p: THREE.Vector3, d: THREE.Vector3) => {
    let t = Infinity;
    if (d.x < -1e-4) t = Math.min(t, (minX + 1 - p.x) / d.x);
    if (d.x > 1e-4) t = Math.min(t, (maxX - 1 - p.x) / d.x);
    if (d.z < -1e-4) t = Math.min(t, (minZ + 1 - p.z) / d.z);
    if (d.z > 1e-4) t = Math.min(t, (maxZ - 1 - p.z) / d.z);
    return t;
  };
  const shaftSources = windows
    .map((w) => ({ w, s: windowShaftSource(w, clip) }))
    .filter((e): e is { w: WindowInfo; s: ShaftSource } => !!e.s)
    .sort((a, b) => Math.hypot(a.w.center.x - cx, a.w.center.z - cz) - Math.hypot(b.w.center.x - cx, b.w.center.z - cz))
    .slice(0, 10)
    .map((e) => e.s);

  const inset = GD + 0.15;
  return {
    envelope: { kind: 'rect', minX, maxX, minZ, maxZ, ceilY: H, band: GD + 0.7, galleryCamY: GY - 0.6 },
    windows,
    lamps,
    shaftSources,
    anchorsFor: (x, z) => [new THREE.Vector3(x, anchorY(x, z), z)],
    inner: { minX: minX + inset, maxX: maxX - inset, minZ: minZ + inset, maxZ: maxZ - inset },
    floor,
    colliders,
    glowBands,
    topY,
  };
}
