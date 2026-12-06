import * as THREE from 'three';
import type { BookendSpec } from '../layoutEngine';
import { box, cyl, mergeClean } from '../geomUtils';

/**
 * Brushed-brass L bookends, one InstancedMesh (1 draw call) for every
 * `spec.bookends` entry. Local frame per BookendSpec: origin = centre of the
 * upright's inner face at shelf height; +X points into the books (the ≤3 mm
 * tongue slides under them); plate thickness extends toward −X; symmetric in Z.
 */

const PLATE_T = 0.005;
const HEIGHT = 0.17;
const DEPTH = 0.14;

export function buildBookendGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(box(PLATE_T, HEIGHT, DEPTH, -PLATE_T / 2, HEIGHT / 2, 0, 0.3));
  parts.push(box(0.11, 0.003, DEPTH - 0.01, 0.055, 0.0015, 0, 0.3));
  // Rolled top edge + a small engraved roundel on the outer face.
  const roll = cyl(0.0045, 0.0045, DEPTH, 0, 0, 0, 8);
  roll.rotateX(Math.PI / 2);
  roll.translate(-PLATE_T / 2, HEIGHT, 0);
  parts.push(roll);
  const boss = cyl(0.026, 0.026, 0.003, 0, 0, 0, 18);
  boss.rotateZ(Math.PI / 2);
  boss.translate(-PLATE_T - 0.0015, HEIGHT * 0.62, 0);
  parts.push(boss);
  return mergeClean(parts)!;
}

export function buildBookends(specs: BookendSpec[], material: THREE.Material): THREE.InstancedMesh | null {
  if (!specs.length) return null;
  const geo = buildBookendGeometry();
  const mesh = new THREE.InstancedMesh(geo, material, specs.length);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3(1, 1, 1);
  const p = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  specs.forEach((b, i) => {
    q.setFromAxisAngle(up, b.rotY);
    p.set(b.x, b.y, b.z);
    m.compose(p, q, s);
    mesh.setMatrixAt(i, m);
  });
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.name = 'bookends';
  return mesh;
}
