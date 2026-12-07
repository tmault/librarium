import * as THREE from 'three';
import { cyl, type Footprint, type Parts } from '../geomUtils';
import { prism } from './coffers';

/**
 * Victorian cast-iron spiral staircase: a central newel with gilt finial,
 * pierced iron treads with oak caps, a baluster per tread and a continuous
 * polished-brass helical handrail. The top tread lands at `topY` pointing
 * along `exitAngle` (toward the gallery it serves).
 */
export function addSpiralStair(
  parts: Parts,
  cx: number,
  cz: number,
  radius: number,
  topY: number,
  exitAngle: number,
  turns = 1.15,
  clockwise = false,
): Footprint {
  const n = Math.max(12, Math.round(topY / 0.2));
  const rise = topY / n;
  const sweep = turns * Math.PI * 2;
  const dTh = (sweep / n) * (clockwise ? -1 : 1);
  const iron: THREE.BufferGeometry[] = [];
  const oak: THREE.BufferGeometry[] = [];
  const gilt: THREE.BufferGeometry[] = [];
  const brass: THREE.BufferGeometry[] = [];
  const r0 = 0.09;
  const railPts: THREE.Vector3[] = [];

  // Newel post (with collars) and a gilt finial above the landing.
  iron.push(cyl(0.075, 0.085, topY + 1.05, cx, (topY + 1.05) / 2, cz, 12));
  iron.push(cyl(0.16, 0.2, 0.08, cx, 0.04, cz, 14));
  gilt.push(new THREE.SphereGeometry(0.075, 12, 8).translate(cx, topY + 1.12, cz));

  for (let k = 0; k < n; k++) {
    const th = exitAngle - (n - 1 - k) * dTh;
    const y = (k + 1) * rise;
    const half = Math.abs(dTh) * 0.56;
    const corner = (a: number, r: number) => new THREE.Vector3(cx + Math.cos(a) * r, 0, cz + Math.sin(a) * r);
    const quad = [corner(th - half, r0), corner(th - half, radius), corner(th + half, radius), corner(th + half, r0)];
    // Iron tread with an oak cap.
    iron.push(prism(quad, y - 0.055, y - 0.02, 0.6, 0.8));
    oak.push(prism(quad, y - 0.02, y, 0.85, 1));
    // Bracket under the tread back to the newel.
    const under = [corner(th - half * 0.25, r0), corner(th - half * 0.25, radius * 0.92), corner(th + half * 0.25, radius * 0.92), corner(th + half * 0.25, r0)];
    iron.push(prism(under, y - 0.15, y - 0.055, 0.5, 0.7));
    // Baluster at the outer edge.
    const bp = corner(th, radius - 0.06);
    iron.push(cyl(0.012, 0.012, 0.9, bp.x, y + 0.45, bp.z, 5, true));
    iron.push(new THREE.TorusGeometry(0.04, 0.007, 4, 10).rotateY(-th).translate(bp.x, y + 0.45, bp.z));
    railPts.push(new THREE.Vector3(bp.x, y + 0.92, bp.z));
  }
  // Continuous helical handrail (sampled between treads for smoothness).
  const fine: THREE.Vector3[] = [];
  const steps = n * 4;
  for (let s = 0; s <= steps; s++) {
    const k = (s / steps) * (n - 1);
    const th = exitAngle - (n - 1 - k) * dTh;
    const y = (k + 1) * rise + 0.92;
    fine.push(new THREE.Vector3(cx + Math.cos(th) * (radius - 0.06), y, cz + Math.sin(th) * (radius - 0.06)));
  }
  const curve = new THREE.CatmullRomCurve3(fine);
  brass.push(new THREE.TubeGeometry(curve, steps, 0.028, 6, false));
  // Outer stringer band: a thin iron helix just below the tread nosings.
  const stringer = fine.map((p) => p.clone().setY(p.y - 0.92 - 0.09));
  iron.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(stringer), steps, 0.02, 4, false));

  parts.iron.push(...iron);
  parts.oak.push(...oak);
  parts.gilt.push(...gilt);
  parts.brassEnv.push(...brass);
  return { x: cx, z: cz, rotY: 0, hx: radius + 0.15, hz: radius + 0.15 };
}
