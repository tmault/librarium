import * as THREE from 'three';
import type { BaySpec, TableSpec } from '../layoutEngine';
import {
  bakeGradientY,
  bakeShelfRecessAO,
  bakeVertexShade,
  box,
  cyl,
  frameY,
  pushXf,
  type Parts,
} from '../geomUtils';
import { addHookRail, addLadder } from './ladders';

/**
 * Heirloom joinery: sculpted walnut bookcase bays, oak bookstore display
 * tables, and the recessed perimeter wall cases that line the hall / drum.
 * All parts are pushed (in world space) into the shared merge buckets.
 */

export const shelfYs = (n: number): number[] => Array.from({ length: n }, (_, s) => 0.34 + s * 0.44);

/** Bullnose (half-round) moulding running along local X, rounded toward +Z. */
function nosing(len: number, r: number, x: number, y: number, z: number, flip = false): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r, r, len, 8, 1, false, -Math.PI / 2, Math.PI);
  g.rotateZ(Math.PI / 2);
  if (flip) g.rotateY(Math.PI);
  g.translate(x, y, z);
  return g;
}

export interface BookcaseOptions {
  /** Add a rolling ladder to this bay (on its +Z face, or −Z if `ladderBack`). */
  ladder?: boolean;
  ladderBack?: boolean;
}

/** One heirloom walnut bay: crown cornice, toe-kick plinth, fluted end pilasters, nosed shelves with brass inlay. */
export function buildBookcase(parts: Parts, bay: BaySpec, opts: BookcaseOptions = {}): void {
  const { width: W, height: H, depth: D, doubleSided: ds } = bay;
  const m = frameY(bay.x, 0, bay.z, bay.rotY);
  const wood: THREE.BufferGeometry[] = [];
  const brass: THREE.BufferGeometry[] = [];
  const fronts = ds ? [1, -1] : [1];
  const backZ = ds ? 0 : -D / 2 + 0.02;
  const ys = shelfYs(bay.shelves);
  const recess = { frontZ: D / 2, backZ: ds ? 0 : -D / 2, symmetric: ds };

  // --- End posts as fluted pilasters with raised end panels ---
  for (const sx of [-1, 1]) {
    const px = sx * (W / 2 - 0.045);
    wood.push(box(0.09, H, D, px, H / 2, 0));
    wood.push(bakeVertexShade(box(0.014, H - 0.75, D - 0.16, sx * (W / 2 + 0.007), H / 2 + 0.06, 0), 0.92));
    wood.push(box(0.02, H - 0.62, D - 0.08, sx * (W / 2 + 0.004), H / 2 + 0.06, 0));
    for (const fz of fronts) {
      const baseTop = 0.36;
      const capBot = H - 0.16;
      wood.push(box(0.12, 0.13, 0.03, px, 0.295, fz * (D / 2 + 0.012)));
      wood.push(box(0.13, 0.1, 0.035, px, H - 0.11, fz * (D / 2 + 0.014)));
      for (let k = -1; k <= 1; k++) {
        const reed = cyl(0.0085, 0.0085, capBot - baseTop, px + k * 0.026, (baseTop + capBot) / 2, fz * (D / 2 + 0.002), 6);
        wood.push(bakeVertexShade(reed, 0.94));
      }
      // Brass rosette on the frieze ends.
      const ros = cyl(0.03, 0.03, 0.012, 0, 0, 0, 14);
      ros.rotateX(Math.PI / 2);
      ros.translate(px, H - 0.24, fz * (D / 2 + 0.02));
      brass.push(ros);
    }
  }

  // --- Plinth: recessed toe-kick, plinth band, bead, bottom rail ---
  const kickDepth = ds ? D - 0.12 : D - 0.07;
  wood.push(bakeVertexShade(box(W - 0.04, 0.1, kickDepth, 0, 0.05, ds ? 0 : -0.035), 0.5));
  wood.push(bakeGradientY(box(W + 0.06, 0.12, D + 0.06, 0, 0.16, 0), 0.1, 0.22, 0.82, 1));
  wood.push(box(W + 0.09, 0.025, D + 0.09, 0, 0.2325, 0));
  wood.push(box(W - 0.12, 0.08, D - 0.04, 0, 0.285, 0));

  // --- Back panels per cubby (darker toward the shadowed top) ---
  for (let s = 0; s < ys.length; s++) {
    const y0 = ys[s];
    const y1 = s + 1 < ys.length ? ys[s + 1] - 0.035 : H - 0.14;
    const panel = box(W - 0.1, y1 - y0, 0.04, 0, (y0 + y1) / 2, backZ);
    wood.push(bakeGradientY(panel, y0, y1, 0.62, 0.45));
  }

  // --- Shelf boards with recess AO, bullnose front and brass inlay ---
  for (const sy of ys) {
    const board = box(W - 0.12, 0.035, D - 0.05, 0, sy - 0.0175, 0);
    wood.push(bakeShelfRecessAO(board, recess));
    for (const fz of fronts) {
      wood.push(nosing(W - 0.12, 0.0175, 0, sy - 0.0175, fz * (D / 2 - 0.025), fz < 0));
      brass.push(box(W - 0.12, 0.006, 0.006, 0, sy - 0.0175, fz * (D / 2 - 0.006)));
    }
  }

  // --- Frieze + stepped three-tier crown cornice ---
  wood.push(bakeShelfRecessAO(box(W - 0.1, 0.14, D + 0.01, 0, H - 0.07, 0), { ...recess, underside: 0.7 }));
  wood.push(box(W + 0.08, 0.06, D + 0.06, 0, H + 0.03, 0));
  wood.push(bakeVertexShade(box(W + 0.16, 0.05, D + 0.14, 0, H + 0.085, 0), 0.9));
  wood.push(box(W + 0.24, 0.06, D + 0.22, 0, H + 0.14, 0));
  for (const fz of fronts) {
    brass.push(box(W + 0.17, 0.008, 0.008, 0, H + 0.06, fz * (D / 2 + 0.07)));
  }

  pushXf(parts.walnut, m, ...wood);
  pushXf(parts.brass, m, ...brass);

  if (opts.ladder) {
    const face = opts.ladderBack && ds ? -1 : 1;
    const lm = face > 0 ? m : m.clone().multiply(new THREE.Matrix4().makeRotationY(Math.PI));
    addHookRail(parts, lm, -W / 2 + 0.1, W / 2 - 0.1, D / 2, H - 0.2);
    addLadder(parts, lm, W * 0.18, D / 2, H - 0.2);
  }
}

/** Oak bookstore display table with recessed kickplates, nosed tiers and moulded cheeks. */
export function buildDisplayTable(parts: Parts, t: TableSpec): void {
  const m = frameY(t.x, 0, t.z, t.rotY);
  const oak: THREE.BufferGeometry[] = [];
  const brass: THREE.BufferGeometry[] = [];
  const W = t.width;
  const D = t.depth;
  for (let tier = 0; tier < t.tiers; tier++) {
    const surfaceY = t.baseY + tier * t.tierRise;
    const zl = D / 2 - 0.3 - tier * 0.42;
    oak.push(bakeVertexShade(box(W - 0.06, 0.08, 0.4, 0, 0.04, zl - 0.03), 0.5));
    const body = box(W, surfaceY - 0.08, 0.46, 0, 0.08 + (surfaceY - 0.08) / 2, zl);
    oak.push(bakeGradientY(body, 0.08, surfaceY, 0.7, 1));
    oak.push(nosing(W + 0.01, 0.014, 0, surfaceY - 0.014, zl + 0.23));
    oak.push(box(W + 0.012, 0.022, 0.012, 0, surfaceY - 0.06, zl + 0.236));
    brass.push(box(W, 0.02, 0.02, 0, surfaceY + 0.008, zl + 0.235));
  }
  const topY = t.baseY + (t.tiers - 1) * t.tierRise;
  const cheekH = topY + 0.1;
  for (const sx of [-1, 1]) {
    const cx = sx * (W / 2 + 0.03);
    oak.push(box(0.06, cheekH, D, cx, cheekH / 2, 0));
    oak.push(box(0.09, 0.03, D + 0.03, cx, cheekH + 0.015, 0));
    oak.push(bakeVertexShade(box(0.09, 0.1, D + 0.03, cx, 0.05, 0), 0.85));
    oak.push(bakeVertexShade(box(0.01, cheekH - 0.32, D - 0.26, cx + sx * 0.032, cheekH / 2 + 0.02, 0), 0.9));
  }
  pushXf(parts.oak, m, ...oak);
  pushXf(parts.brass, m, ...brass);
}

// ---------------------------------------------------------------------------
// Perimeter wall cases
// ---------------------------------------------------------------------------

export const WALL_CASE_DEPTH = 0.42;
export const WALL_CASE_ROWS = 7;
export const WALL_CASE_ROW_H = 0.44;
export const WALL_CASE_Y0 = 0.22;
export const WALL_CASE_TOP = WALL_CASE_Y0 + WALL_CASE_ROWS * WALL_CASE_ROW_H + 0.06;
/** Physical width of one book-row texture tile. */
const BOOK_TILE_W = 1.76;

export interface WallRunOptions {
  /** Arched lunette hoods above each module (rotunda) instead of a panelled frieze. */
  arched?: boolean;
  /** Ladders per run (0 = none). */
  ladders?: number;
}

/**
 * A run of recessed library cases along a wall. Frame: local +X along the
 * wall from 0 to `len`, +Z into the room, wall plane at z = 0. Painted book
 * rows (one texture) sit behind real shelf boards, between fluted stiles.
 */
export function buildWallRun(parts: Parts, frame: THREE.Matrix4, len: number, opts: WallRunOptions = {}): void {
  if (len < 0.8) return;
  const CD = WALL_CASE_DEPTH;
  const top = WALL_CASE_TOP;
  const stileW = 0.12;
  const n = Math.max(1, Math.round(len / 2.3));
  const mw = (len - (n + 1) * stileW) / n;
  const dark: THREE.BufferGeometry[] = [];
  const brass: THREE.BufferGeometry[] = [];
  const books: THREE.BufferGeometry[] = [];
  const recess = { frontZ: CD, backZ: CD - 0.12 };

  dark.push(bakeVertexShade(box(len, 0.1, CD - 0.06, len / 2, 0.05, (CD - 0.06) / 2), 0.5));
  dark.push(bakeGradientY(box(len, 0.12, CD, len / 2, 0.16, CD / 2), 0.1, 0.22, 0.82, 1));

  for (let k = 0; k <= n; k++) {
    const sx = stileW / 2 + k * (mw + stileW);
    const h = top - 0.22;
    dark.push(box(stileW, h, CD + 0.02, sx, 0.22 + h / 2, (CD + 0.02) / 2));
    for (const dx of [-0.025, 0.025]) {
      dark.push(bakeVertexShade(cyl(0.009, 0.009, h - 0.3, sx + dx, 0.22 + h / 2, CD + 0.022, 6), 0.95));
    }
  }

  for (let i = 0; i < n; i++) {
    const x0 = stileW + i * (mw + stileW);
    const xm = x0 + mw / 2;
    const plane = new THREE.PlaneGeometry(mw, WALL_CASE_ROWS * WALL_CASE_ROW_H);
    const uv = plane.getAttribute('uv') as THREE.BufferAttribute;
    const off = (i * 0.618 + len * 0.37) % 1;
    for (let v = 0; v < uv.count; v++) {
      uv.setXY(v, off + uv.getX(v) * (mw / BOOK_TILE_W), uv.getY(v) * (WALL_CASE_ROWS / 2));
    }
    plane.translate(xm, WALL_CASE_Y0 + (WALL_CASE_ROWS * WALL_CASE_ROW_H) / 2, CD - 0.1);
    books.push(plane);
    // Back + sides of the recess behind the painted rows.
    dark.push(bakeVertexShade(box(mw, top - 0.22, 0.03, xm, (top + 0.22) / 2, 0.015), 0.4));
    for (let r = 0; r <= WALL_CASE_ROWS; r++) {
      const y = WALL_CASE_Y0 + r * WALL_CASE_ROW_H;
      dark.push(bakeShelfRecessAO(box(mw, 0.03, CD - 0.02, xm, y - 0.015, (CD + 0.02) / 2), recess));
      brass.push(box(mw, 0.005, 0.005, xm, y - 0.015, CD + 0.001));
    }

    if (opts.arched) {
      const r = mw / 2 - 0.02;
      const base = top + 0.2;
      const lunette = new THREE.CircleGeometry(r - 0.05, 24, 0, Math.PI);
      lunette.translate(xm, base, 0.03);
      dark.push(bakeVertexShade(lunette, 0.7));
      const rim = new THREE.TorusGeometry(r, 0.055, 6, 28, Math.PI);
      rim.translate(xm, base, 0.06);
      dark.push(rim);
      dark.push(box(0.16, 0.24, 0.12, xm, base + r + 0.02, 0.07));
      const fan = new THREE.TorusGeometry(r * 0.45, 0.02, 5, 18, Math.PI);
      fan.translate(xm, base, 0.045);
      brass.push(fan);
    } else {
      dark.push(bakeVertexShade(box(mw - 0.1, 0.5, 0.02, xm, top + 0.2 + 0.375, 0.04), 0.9));
      dark.push(box(mw - 0.22, 0.36, 0.03, xm, top + 0.2 + 0.375, 0.05));
    }
  }

  // Cornice (three steps) and, for the hall, a panelled frieze with brass picture rail.
  dark.push(box(len, 0.07, CD + 0.04, len / 2, top + 0.035, (CD + 0.04) / 2));
  dark.push(bakeVertexShade(box(len, 0.06, CD + 0.1, len / 2, top + 0.1, (CD + 0.1) / 2), 0.9));
  dark.push(box(len, 0.07, CD + 0.16, len / 2, top + 0.165, (CD + 0.16) / 2));
  if (!opts.arched) {
    dark.push(box(len, 0.75, 0.03, len / 2, top + 0.2 + 0.375, 0.015));
    dark.push(box(len, 0.05, 0.07, len / 2, top + 0.975, 0.035));
    brass.push(box(len, 0.02, 0.02, len / 2, top + 1.02, 0.06));
  }

  pushXf(parts.darkEnv, frame, ...dark);
  pushXf(parts.brassEnv, frame, ...brass);
  pushXf(parts.bookRows, frame, ...books);

  const ladders = opts.ladders ?? 0;
  if (ladders > 0 && len > 3) {
    addHookRail(parts, frame, 0.15, len - 0.15, CD, top - 0.1, 'brassEnv');
    for (let i = 0; i < ladders; i++) {
      addLadder(parts, frame, (len * (i + 0.5)) / ladders + 0.35, CD, top - 0.1, { brassSlot: 'brassEnv' });
    }
  }
}

/** Classical fluted pilaster (reeded shaft, moulded base & capital) against a wall. Frame as buildWallRun. */
export function buildPilaster(parts: Parts, frame: THREE.Matrix4, x: number, height: number, width = 0.56): void {
  const dark: THREE.BufferGeometry[] = [];
  const brass: THREE.BufferGeometry[] = [];
  dark.push(box(width + 0.16, 0.42, 0.34, x, 0.21, 0.17));
  dark.push(box(width + 0.1, 0.06, 0.3, x, 0.45, 0.15));
  const shaftH = height - 0.95;
  dark.push(box(width, shaftH, 0.2, x, 0.48 + shaftH / 2, 0.1));
  const flutes = 5;
  for (let i = 0; i < flutes; i++) {
    const fx = x - width / 2 + 0.07 + (i / (flutes - 1)) * (width - 0.14);
    dark.push(bakeVertexShade(cyl(0.022, 0.022, shaftH - 0.3, fx, 0.48 + shaftH / 2, 0.2, 8), 0.8));
  }
  const capY = 0.48 + shaftH;
  dark.push(box(width + 0.06, 0.08, 0.26, x, capY + 0.04, 0.13));
  dark.push(box(width + 0.16, 0.16, 0.32, x, capY + 0.16, 0.16));
  dark.push(box(width + 0.26, 0.08, 0.38, x, capY + 0.28, 0.19));
  brass.push(box(width + 0.07, 0.025, 0.012, x, capY + 0.085, 0.265));
  brass.push(box(width + 0.17, 0.02, 0.012, x, 0.42, 0.345));
  pushXf(parts.darkEnv, frame, ...dark);
  pushXf(parts.brassEnv, frame, ...brass);
}
