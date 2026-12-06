import * as THREE from 'three';
import { box, cyl, frameY, pushXf, scaleUV, type Parts } from '../geomUtils';

/**
 * Library lighting fixtures, all merged into shared buckets: brass ceiling
 * pendants on dither-faded cords, green-glass banker's lamps, and curved
 * brass wall sconces. Each builder returns the bulb's world position so the
 * lighting rig's dynamic lamp pool can anchor real lights to it.
 */

/** Cylinder rod between two points. */
export function rod(a: THREE.Vector3, b: THREE.Vector3, radius: number, seg = 5): THREE.BufferGeometry {
  const len = a.distanceTo(b);
  const g = new THREE.CylinderGeometry(radius, radius, len, seg, 1, true);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  g.applyQuaternion(q);
  const mid = a.clone().add(b).multiplyScalar(0.5);
  g.translate(mid.x, mid.y, mid.z);
  return g;
}

function lathe(points: Array<[number, number]>, seg = 20): THREE.BufferGeometry {
  return new THREE.LatheGeometry(points.map(([r, y]) => new THREE.Vector2(r, y)), seg);
}

const PENDANT_SHADE: Array<[number, number]> = [
  [0.36, -0.1], [0.345, -0.07], [0.3, -0.02], [0.22, 0.04], [0.13, 0.09], [0.07, 0.12], [0.05, 0.14],
];

/**
 * Brass dome pendant whose shade rim sits at `y`; cords run up to each
 * anchor (usually one point on the ceiling directly above).
 */
export function addPendant(parts: Parts, x: number, y: number, z: number, anchors: THREE.Vector3[]): THREE.Vector3 {
  const shade = lathe(PENDANT_SHADE, 22);
  shade.translate(x, y, z);
  parts.shade.push(shade);
  parts.brass.push(cyl(0.05, 0.05, 0.012, x, y + 0.145, z, 16));
  parts.brass.push(cyl(0.022, 0.03, 0.12, x, y + 0.21, z, 12));
  parts.brass.push(new THREE.TorusGeometry(0.362, 0.008, 4, 28).rotateX(Math.PI / 2).translate(x, y - 0.1, z));
  const bulb = new THREE.SphereGeometry(0.075, 10, 7);
  bulb.translate(x, y - 0.06, z);
  parts.bulb.push(bulb);
  const top = new THREE.Vector3(x, y + 0.27, z);
  for (const a of anchors) {
    parts.brassFade.push(rod(top, a, 0.0075));
    parts.brass.push(cyl(0.055, 0.075, 0.05, a.x, a.y - 0.025, a.z, 16));
  }
  return new THREE.Vector3(x, y - 0.06, z);
}

/** Green-glass banker's lamp standing on a surface at `y`; local +Z faces the reader. */
export function addBankerLamp(parts: Parts, x: number, y: number, z: number, rotY = 0): THREE.Vector3 {
  const m = frameY(x, y, z, rotY);
  const brass: THREE.BufferGeometry[] = [];
  brass.push(scaleUV(lathe([[0.001, 0], [0.12, 0], [0.125, 0.012], [0.11, 0.03], [0.05, 0.045], [0.02, 0.06]], 24), 1, 1));
  brass.push(cyl(0.012, 0.012, 0.26, 0, 0.18, -0.02, 10));
  brass.push(box(0.03, 0.05, 0.08, 0, 0.32, 0.0));
  // Rim caps on the shade ends.
  for (const sx of [-1, 1]) {
    const cap = new THREE.CircleGeometry(0.135, 14, 0, Math.PI);
    cap.rotateY((sx * Math.PI) / 2);
    cap.translate(sx * 0.18, 0.37, 0.02);
    brass.push(cap);
  }
  // Pull chain.
  brass.push(cyl(0.003, 0.003, 0.1, 0.1, 0.27, 0.12, 4));
  brass.push(new THREE.SphereGeometry(0.01, 6, 4).translate(0.1, 0.215, 0.12));
  const shade = new THREE.CylinderGeometry(0.135, 0.135, 0.36, 18, 1, true, 0, Math.PI);
  shade.rotateZ(Math.PI / 2);
  shade.translate(0, 0.37, 0.02);
  const bulb = new THREE.SphereGeometry(0.045, 10, 8);
  bulb.translate(0, 0.33, 0.02);
  pushXf(parts.brass, m, ...brass);
  pushXf(parts.bankerGlass, m, shade);
  pushXf(parts.bulb, m, bulb);
  return new THREE.Vector3(0, 0.33, 0.02).applyMatrix4(m);
}

/** Curved brass wall sconce on a wall frame (+Z into the room). */
export function addWallSconce(parts: Parts, frame: THREE.Matrix4, x: number, y: number): THREE.Vector3 {
  const brass: THREE.BufferGeometry[] = [];
  brass.push(box(0.12, 0.22, 0.02, x, y, 0.01));
  brass.push(new THREE.SphereGeometry(0.025, 8, 6).translate(x, y, 0.03));
  // Swan-neck arm: quarter torus out of the plate, rising to the cup.
  const arm = new THREE.TorusGeometry(0.16, 0.011, 6, 16, Math.PI / 2);
  arm.rotateX(Math.PI);
  arm.rotateY(-Math.PI / 2);
  arm.translate(x, y + 0.16, 0.02);
  brass.push(arm);
  const cupZ = 0.18;
  const cupY = y + 0.16;
  brass.push(lathe([[0.012, -0.03], [0.045, 0.0], [0.05, 0.02], [0.03, 0.03]], 14).translate(x, cupY, cupZ));
  const shade = lathe([[0.11, 0.06], [0.095, 0.1], [0.07, 0.16], [0.05, 0.2]], 18);
  shade.translate(x, cupY, cupZ);
  const bulb = new THREE.SphereGeometry(0.04, 10, 8).translate(x, cupY + 0.08, cupZ);
  pushXf(parts.brassEnv, frame, ...brass);
  pushXf(parts.shade, frame, shade);
  pushXf(parts.bulb, frame, bulb);
  return new THREE.Vector3(x, cupY + 0.08, cupZ).applyMatrix4(frame);
}
