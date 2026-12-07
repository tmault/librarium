import * as THREE from 'three';
import { box, type Parts } from '../geomUtils';
import { prism } from './coffers';

/**
 * Second-storey gallery: a walnut slab with a moulded, gilt-banded fascia and
 * a modillion cornice beneath, edged by a wrought-iron balustrade (square bars,
 * cast rings, newel posts with gilt finials) under a polished brass handrail.
 * Defined by edges along the gallery's inner (room-side) line.
 */

export interface GalleryEdge {
  /** Inner (room-side) edge endpoints at floor level (y ignored). */
  a: THREE.Vector3;
  b: THREE.Vector3;
  /** Wall-side endpoints (the slab runs from the wall to the inner edge). */
  wa: THREE.Vector3;
  wb: THREE.Vector3;
  /** Unit horizontal normal pointing into the room. */
  inward: THREE.Vector3;
}

export interface GalleryOptions {
  /** Top of the walking surface. */
  floorY: number;
  /** World points along the inner edge where the balustrade opens (stair heads). */
  gaps?: THREE.Vector3[];
  /** Gap half-width along the edge. */
  gapHalf?: number;
  /** Column centres under the gallery (modillions are omitted where a capital sits). */
  columns?: THREE.Vector3[];
}

const SLAB_T = 0.3;
const RAIL_H = 1.0;
const BAR_PITCH = 0.125;

function at(p: THREE.Vector3, y: number): THREE.Vector3 {
  return new THREE.Vector3(p.x, y, p.z);
}

/** Horizontal rod (box) between two points at height y. */
function railBox(p0: THREE.Vector3, p1: THREE.Vector3, y: number, w: number, h: number): THREE.BufferGeometry {
  const len = p0.distanceTo(p1);
  const g = box(len, h, w);
  const ang = Math.atan2(p1.z - p0.z, p1.x - p0.x);
  g.rotateY(-ang);
  g.translate((p0.x + p1.x) / 2, y, (p0.z + p1.z) / 2);
  return g;
}

/** Horizontal round rail between two points. */
function railCyl(p0: THREE.Vector3, p1: THREE.Vector3, y: number, r: number): THREE.BufferGeometry {
  const len = p0.distanceTo(p1);
  const g = new THREE.CylinderGeometry(r, r, len, 8, 1, true);
  g.rotateZ(Math.PI / 2);
  const ang = Math.atan2(p1.z - p0.z, p1.x - p0.x);
  g.rotateY(-ang);
  g.translate((p0.x + p1.x) / 2, y, (p0.z + p1.z) / 2);
  return g;
}

export function buildGallery(parts: Parts, edges: GalleryEdge[], o: GalleryOptions): void {
  const Y = o.floorY;
  const gapHalf = o.gapHalf ?? 0.6;
  const wood: THREE.BufferGeometry[] = [];
  const gilt: THREE.BufferGeometry[] = [];
  const iron: THREE.BufferGeometry[] = [];
  const brass: THREE.BufferGeometry[] = [];

  for (const e of edges) {
    const n = e.inward;
    const dir = new THREE.Vector3().subVectors(e.b, e.a).setY(0);
    const len = dir.length();
    if (len < 0.3) continue;
    dir.normalize();
    const off = (p: THREE.Vector3, d: number, along = 0) => p.clone().addScaledVector(n, d).addScaledVector(dir, along);

    // --- Slab (wall → inner edge) ---
    wood.push(prism([e.wa, e.wb, e.b, e.a], Y - SLAB_T, Y, 0.55, 0.9));

    // --- Fascia: moulded bands stepping out from the inner edge ---
    const ext = 0.12;
    const band = (d0: number, d1: number, y0: number, y1: number, top = 1, bot = 0.75) =>
      prism([off(e.a, d0, -ext), off(e.b, d0, ext), off(e.b, d1, ext), off(e.a, d1, -ext)], y0, y1, bot, top);
    wood.push(band(-0.02, 0.1, Y - 0.62, Y - 0.06, 0.95, 0.7)); // frieze panel
    wood.push(band(-0.02, 0.15, Y - 0.06, Y + 0.04, 1, 0.85)); // nosing
    wood.push(band(-0.02, 0.14, Y - 0.72, Y - 0.62, 0.8, 0.6)); // bed moulding
    gilt.push(band(0.1, 0.115, Y - 0.5, Y - 0.47));
    gilt.push(band(0.1, 0.115, Y - 0.2, Y - 0.17));
    gilt.push(band(0.15, 0.162, Y - 0.03, Y - 0.01));
    // Raised panels on the frieze between modillions.
    const panelN = Math.max(1, Math.round(len / 1.1));
    for (let k = 0; k < panelN; k++) {
      const t0 = (k + 0.12) / panelN, t1 = (k + 0.88) / panelN;
      const p0 = e.a.clone().lerp(e.b, t0), p1 = e.a.clone().lerp(e.b, t1);
      wood.push(prism([off(p0, 0.1), off(p1, 0.1), off(p1, 0.13), off(p0, 0.13)], Y - 0.46, Y - 0.22, 0.85, 1));
    }
    // Modillions (brackets) under the slab.
    const modN = Math.max(2, Math.round(len / 0.62));
    for (let k = 0; k <= modN; k++) {
      const p = e.a.clone().lerp(e.b, k / modN);
      const c = off(p, -0.12);
      if ((o.columns ?? []).some((q) => Math.hypot(q.x - c.x, q.z - c.z) < 0.5)) continue;
      const g = box(0.09, 0.16, 0.34);
      const ang = Math.atan2(n.x, n.z);
      g.rotateY(ang);
      g.translate(c.x, Y - 0.8, c.z);
      wood.push(g);
    }

    // --- Balustrade on the slab, set back from the edge ---
    const railA = off(e.a, -0.14, 0.04);
    const railB = off(e.b, -0.14, -0.04);
    const railLen = railA.distanceTo(railB);
    // Open spans (skip gaps at stair heads).
    let spans: Array<[number, number]> = [[0, railLen]];
    for (const gp of o.gaps ?? []) {
      const rel = gp.clone().sub(railA);
      const t = rel.dot(dir);
      const dist = Math.abs(rel.dot(n));
      if (dist > 0.8 || t < -gapHalf || t > railLen + gapHalf) continue;
      const next: Array<[number, number]> = [];
      for (const [s0, s1] of spans) {
        if (t + gapHalf <= s0 || t - gapHalf >= s1) next.push([s0, s1]);
        else {
          if (t - gapHalf > s0 + 0.1) next.push([s0, t - gapHalf]);
          if (t + gapHalf < s1 - 0.1) next.push([t + gapHalf, s1]);
        }
      }
      spans = next;
    }
    const P = (t: number) => railA.clone().addScaledVector(dir, t);
    for (const [s0, s1] of spans) {
      const p0 = P(s0), p1 = P(s1);
      iron.push(railBox(p0, p1, Y + 0.07, 0.06, 0.05));
      iron.push(railBox(p0, p1, Y + RAIL_H - 0.08, 0.04, 0.03));
      brass.push(railCyl(p0, p1, Y + RAIL_H, 0.034));
      const nb = Math.max(1, Math.floor((s1 - s0) / BAR_PITCH));
      for (let k = 1; k < nb; k++) {
        const p = P(s0 + ((s1 - s0) * k) / nb);
        const bar = new THREE.CylinderGeometry(0.011, 0.011, RAIL_H - 0.18, 5, 1, true);
        bar.translate(p.x, Y + 0.1 + (RAIL_H - 0.18) / 2, p.z);
        iron.push(bar);
        if (k % 4 === 2) {
          // Cast ring between bars, plus a lower collar.
          const mid = P(s0 + ((s1 - s0) * (k + 0.5)) / nb);
          const ringG = new THREE.TorusGeometry(0.05, 0.008, 4, 10);
          ringG.rotateY(-Math.atan2(dir.z, dir.x));
          ringG.translate(mid.x, Y + 0.55, mid.z);
          iron.push(ringG);
        }
      }
      // Newel posts at each span end, with gilt ball finials.
      for (const p of [p0, p1]) {
        iron.push(box(0.075, RAIL_H + 0.06, 0.075, p.x, Y + (RAIL_H + 0.06) / 2, p.z));
        gilt.push(new THREE.SphereGeometry(0.045, 8, 6).translate(p.x, Y + RAIL_H + 0.1, p.z));
      }
    }
  }

  parts.gallery.push(...wood);
  parts.gilt.push(...gilt);
  parts.iron.push(...iron);
  parts.brassEnv.push(...brass);
}

/** Inward-offset helper for building straight gallery edges along a wall. */
export function wallEdge(
  w0: THREE.Vector3,
  w1: THREE.Vector3,
  inward: THREE.Vector3,
  depth: number,
): GalleryEdge {
  return {
    wa: at(w0, 0),
    wb: at(w1, 0),
    a: at(w0, 0).addScaledVector(inward, depth),
    b: at(w1, 0).addScaledVector(inward, depth),
    inward: inward.clone(),
  };
}
