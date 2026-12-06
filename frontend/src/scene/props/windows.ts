import * as THREE from 'three';
import { bakeVertexShade, box, planarUV, pushXf, type Parts } from '../geomUtils';

/**
 * Arched clerestory windows: one leaded-glass shape (emissive, driven by the
 * lighting rig) framed by dark timber jambs, sill, arch and keystone.
 */

export interface WindowInfo {
  /** World-space corners of the glazed opening's bounding rectangle: BL, BR, TR, TL. */
  corners: THREE.Vector3[];
  /** World-space inward normal (into the room). */
  inward: THREE.Vector3;
  center: THREE.Vector3;
}

export interface ArchedWindowOptions {
  width: number;
  /** Sill (bottom of glass) height. */
  y0: number;
  /** Top of the arch. */
  y1: number;
}

/** Add an arched window centred at local x on a wall frame (+Z into the room, wall plane z = 0). */
export function addArchedWindow(parts: Parts, frame: THREE.Matrix4, x: number, o: ArchedWindowOptions): WindowInfo {
  const r = o.width / 2;
  const springY = o.y1 - r;
  const rectH = springY - o.y0;

  const shape = new THREE.Shape();
  shape.moveTo(-r, 0);
  shape.lineTo(r, 0);
  shape.lineTo(r, rectH);
  shape.absarc(0, rectH, r, 0, Math.PI, false);
  shape.lineTo(-r, 0);
  const glass = new THREE.ShapeGeometry(shape, 20);
  planarUV(glass, 'x', 'y');
  glass.translate(x, o.y0, 0.025);
  pushXf(parts.glass, frame, glass);

  const dark: THREE.BufferGeometry[] = [];
  // Deep reveal / jambs.
  for (const sx of [-1, 1]) {
    dark.push(box(0.12, rectH + 0.02, 0.16, x + sx * (r + 0.06), o.y0 + rectH / 2, 0.08));
    dark.push(bakeVertexShade(box(0.05, rectH, 0.1, x + sx * (r - 0.01), o.y0 + rectH / 2, 0.05), 0.7));
  }
  const arch = new THREE.TorusGeometry(r + 0.06, 0.07, 6, 28, Math.PI);
  arch.translate(x, springY, 0.08);
  dark.push(arch);
  const inner = new THREE.TorusGeometry(r - 0.01, 0.03, 5, 28, Math.PI);
  inner.translate(x, springY, 0.05);
  dark.push(bakeVertexShade(inner, 0.7));
  dark.push(box(0.18, 0.26, 0.16, x, o.y1 + 0.06, 0.1));
  dark.push(box(o.width + 0.4, 0.09, 0.26, x, o.y0 - 0.045, 0.13));
  dark.push(bakeVertexShade(box(o.width + 0.26, 0.12, 0.08, x, o.y0 - 0.15, 0.04), 0.8));
  pushXf(parts.darkEnv, frame, ...dark);

  const corners = [
    new THREE.Vector3(x - r, o.y0, 0.03),
    new THREE.Vector3(x + r, o.y0, 0.03),
    new THREE.Vector3(x + r, o.y1, 0.03),
    new THREE.Vector3(x - r, o.y1, 0.03),
  ].map((v) => v.applyMatrix4(frame));
  const inward = new THREE.Vector3(0, 0, 1).transformDirection(frame);
  const center = new THREE.Vector3(x, (o.y0 + o.y1) / 2, 0.03).applyMatrix4(frame);
  return { corners, inward, center };
}
