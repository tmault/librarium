import * as THREE from 'three';
import type { LayoutResult } from '../layoutEngine';
import { CURIO_DIMS, type DressingPlan } from './planDressing';

/**
 * Dev-time overlap audit for a computed layout: real books, brass bookends,
 * ambient dressing volumes and curios as oriented boxes, tested pairwise with
 * the separating-axis theorem inside a coarse spatial hash. Pure / DOM-free.
 */

export interface Obb {
  label: string;
  center: THREE.Vector3;
  axes: [THREE.Vector3, THREE.Vector3, THREE.Vector3];
  half: THREE.Vector3;
}

export interface Overlap {
  a: string;
  b: string;
  depth: number;
}

function obb(label: string, center: THREE.Vector3, q: THREE.Quaternion, half: THREE.Vector3): Obb {
  return {
    label,
    center,
    axes: [
      new THREE.Vector3(1, 0, 0).applyQuaternion(q),
      new THREE.Vector3(0, 1, 0).applyQuaternion(q),
      new THREE.Vector3(0, 0, 1).applyQuaternion(q),
    ],
    half,
  };
}

const tmpAxis = new THREE.Vector3();
const tmpD = new THREE.Vector3();

function radius(o: Obb, axis: THREE.Vector3): number {
  return (
    o.half.x * Math.abs(o.axes[0].dot(axis)) +
    o.half.y * Math.abs(o.axes[1].dot(axis)) +
    o.half.z * Math.abs(o.axes[2].dot(axis))
  );
}

/** Penetration depth along the least-overlapping SAT axis (≤ 0 = separated). */
export function obbPenetration(a: Obb, b: Obb): number {
  tmpD.subVectors(b.center, a.center);
  let minPen = Infinity;
  const test = (axis: THREE.Vector3): boolean => {
    const len = axis.length();
    if (len < 1e-6) return true;
    tmpAxis.copy(axis).divideScalar(len);
    const pen = radius(a, tmpAxis) + radius(b, tmpAxis) - Math.abs(tmpD.dot(tmpAxis));
    if (pen <= 0) return false;
    minPen = Math.min(minPen, pen);
    return true;
  };
  for (const ax of a.axes) if (!test(ax)) return 0;
  for (const ax of b.axes) if (!test(ax)) return 0;
  const cross = new THREE.Vector3();
  for (const x of a.axes) for (const y of b.axes) if (!test(cross.crossVectors(x, y))) return 0;
  return minPen;
}

export function layoutObbs(result: LayoutResult, plan: DressingPlan): Obb[] {
  const out: Obb[] = [];
  for (const [id, p] of result.placements) {
    out.push(obb(`book:${id}`, p.position.clone(), p.quaternion, p.scale.clone().multiplyScalar(0.5)));
  }
  const up = new THREE.Vector3(0, 1, 0);
  result.architecture.bookends.forEach((b, i) => {
    const q = new THREE.Quaternion().setFromAxisAngle(up, b.rotY);
    // Upright plate (+ rolled edge / boss) toward local −X; the 3 mm tongue toward +X.
    const plate = new THREE.Vector3(-0.004, 0.0875, 0).applyQuaternion(q).add(new THREE.Vector3(b.x, b.y, b.z));
    out.push(obb(`bookend:${i}`, plate, q, new THREE.Vector3(0.004, 0.0875, 0.07)));
    const tongue = new THREE.Vector3(0.055, 0.0015, 0).applyQuaternion(q).add(new THREE.Vector3(b.x, b.y, b.z));
    out.push(obb(`bookend-tongue:${i}`, tongue, q, new THREE.Vector3(0.055, 0.0015, 0.065)));
  });
  plan.volumes.forEach((v, i) => {
    out.push(obb(`dress:${i}`, v.position.clone(), v.quaternion, v.scale.clone().multiplyScalar(0.5)));
  });
  plan.curios.forEach((c, i) => {
    const d = CURIO_DIMS[c.kind];
    const q = new THREE.Quaternion().setFromAxisAngle(up, c.rotY);
    out.push(obb(`curio:${c.kind}:${i}`, c.position.clone().add(new THREE.Vector3(0, d.h / 2, 0)), q, new THREE.Vector3(d.w / 2, d.h / 2, d.d / 2)));
  });
  return out;
}

/** All pairwise overlaps deeper than `tolerance` metres (bookend tongue vs. bookend plate pairs skipped). */
export function findOverlaps(boxes: Obb[], tolerance = 0.0005): Overlap[] {
  const CELL = 0.5;
  const grid = new Map<string, number[]>();
  const keysOf = (o: Obb): string[] => {
    const r = Math.hypot(o.half.x, o.half.y, o.half.z);
    const keys: string[] = [];
    for (let gx = Math.floor((o.center.x - r) / CELL); gx <= Math.floor((o.center.x + r) / CELL); gx++) {
      for (let gz = Math.floor((o.center.z - r) / CELL); gz <= Math.floor((o.center.z + r) / CELL); gz++) {
        for (let gy = Math.floor((o.center.y - r) / CELL); gy <= Math.floor((o.center.y + r) / CELL); gy++) {
          keys.push(`${gx},${gy},${gz}`);
        }
      }
    }
    return keys;
  };
  boxes.forEach((o, i) => {
    for (const k of keysOf(o)) {
      const arr = grid.get(k) ?? [];
      arr.push(i);
      grid.set(k, arr);
    }
  });
  const seen = new Set<string>();
  const out: Overlap[] = [];
  for (const arr of grid.values()) {
    for (let i = 0; i < arr.length; i++) {
      for (let j = i + 1; j < arr.length; j++) {
        const a = arr[i];
        const b = arr[j];
        const key = a < b ? `${a}|${b}` : `${b}|${a}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const A = boxes[a];
        const B = boxes[b];
        const ia = A.label.split(':').pop();
        const ib = B.label.split(':').pop();
        if (A.label.startsWith('bookend') && B.label.startsWith('bookend') && ia === ib) continue;
        // Two 3 mm tongues meeting under a very short row are coplanar and hidden by the books.
        if (A.label.startsWith('bookend-tongue') && B.label.startsWith('bookend-tongue')) continue;
        const pen = obbPenetration(A, B);
        if (pen > tolerance) out.push({ a: A.label, b: B.label, depth: pen });
      }
    }
  }
  return out;
}
