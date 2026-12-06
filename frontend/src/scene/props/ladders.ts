import * as THREE from 'three';
import { box, cyl, pushXf, type Parts } from '../geomUtils';

/**
 * Rolling library ladders: walnut stiles + 9 turned rungs (camera-dither
 * faded so they never block the foreground), brass hooks over a brass rail
 * and brass casters. Everything lands in merged buckets → 0 extra draw calls.
 */

export const LADDER_LEAN = THREE.MathUtils.degToRad(11);
const STILE_GAP = 0.44;
const RUNGS = 9;

export interface LadderOptions {
  /** Bucket for the hook rail / hooks / casters (brass or brassEnv). */
  brassSlot?: 'brass' | 'brassEnv';
}

/**
 * Lean a ladder against a case face. Frame: local +Z points out of the case
 * face (into the aisle), +Y up. `faceZ` is the case's front plane, `topY` the
 * hook-rail height, `x` the ladder's centre along the case.
 */
export function addLadder(parts: Parts, frame: THREE.Matrix4, x: number, faceZ: number, topY: number, opts: LadderOptions = {}): void {
  const brassSlot = opts.brassSlot ?? 'brass';
  const length = topY / Math.cos(LADDER_LEAN);
  const railZ = faceZ + 0.05;
  const footZ = railZ + topY * Math.tan(LADDER_LEAN);
  const dir = new THREE.Vector3(0, Math.cos(LADDER_LEAN), -Math.sin(LADDER_LEAN));
  const foot = new THREE.Vector3(x, 0.07, footZ);
  const at = (s: number) => foot.clone().addScaledVector(dir, s);

  const wood: THREE.BufferGeometry[] = [];
  const brass: THREE.BufferGeometry[] = [];

  for (const sx of [-1, 1]) {
    const stile = box(0.045, length - 0.04, 0.065, 0, 0, 0, 1.4);
    stile.rotateX(-LADDER_LEAN);
    const mid = at((length - 0.04) / 2);
    stile.translate(mid.x + (sx * STILE_GAP) / 2, mid.y, mid.z);
    wood.push(stile);

    // Brass hook over the rail.
    const top = at(length - 0.06);
    const hook = new THREE.TorusGeometry(0.028, 0.008, 6, 12, Math.PI);
    hook.rotateY(Math.PI / 2);
    hook.translate(top.x + (sx * STILE_GAP) / 2, top.y - 0.005, railZ - 0.0);
    brass.push(hook);

    // Brass caster: fork + wheel.
    const fork = box(0.05, 0.05, 0.06, foot.x + (sx * STILE_GAP) / 2, 0.055, foot.z);
    brass.push(fork);
    const wheel = cyl(0.03, 0.03, 0.022, 0, 0, 0, 12);
    wheel.rotateZ(Math.PI / 2);
    wheel.translate(foot.x + (sx * STILE_GAP) / 2, 0.03, foot.z);
    brass.push(wheel);
  }

  for (let i = 0; i < RUNGS; i++) {
    const s = 0.28 + (i / (RUNGS - 1)) * (length - 0.6);
    const p = at(s);
    const rung = cyl(0.017, 0.017, STILE_GAP, 0, 0, 0, 8);
    rung.rotateZ(Math.PI / 2);
    rung.translate(p.x, p.y, p.z + 0.005);
    wood.push(rung);
  }

  pushXf(parts.walnutFade, frame, ...wood);
  pushXf(parts[brassSlot], frame, ...brass);
}

/** Brass hook rail with stand-off brackets running along a case face. */
export function addHookRail(parts: Parts, frame: THREE.Matrix4, x0: number, x1: number, faceZ: number, y: number, slot: 'brass' | 'brassEnv' = 'brass'): void {
  const len = x1 - x0;
  if (len <= 0.2) return;
  const rail = cyl(0.012, 0.012, len, 0, 0, 0, 8);
  rail.rotateZ(Math.PI / 2);
  rail.translate((x0 + x1) / 2, y, faceZ + 0.05);
  const geos = [rail];
  const n = Math.max(2, Math.round(len / 1.2) + 1);
  for (let i = 0; i < n; i++) {
    const bx = x0 + 0.05 + (i / (n - 1)) * (len - 0.1);
    geos.push(box(0.02, 0.02, 0.06, bx, y, faceZ + 0.025));
  }
  pushXf(parts[slot], frame, ...geos);
}
