import * as THREE from 'three';
import type { CollisionWorld } from './walkController';

/**
 * Arrival flythrough: a once-per-session, ~9–10 s cinematic that enters low at
 * the hall entrance, glides down the central aisle (or a radial rotunda aisle),
 * cranes up to reveal the space — up into the dome in the Rotunda — and settles
 * exactly on the default orbit overview. Keyframes derive from the collision
 * world, so the path adapts to whatever layout / grouping is active.
 */

const SEEN_KEY = 'librarium.arrival.seen';

export interface CameraPose {
  pos: THREE.Vector3;
  target: THREE.Vector3;
}

/** Once per session, never with reduced motion; `?arrival=1|0` overrides for testing. */
export function shouldPlayArrival(): boolean {
  try {
    const q = new URLSearchParams(window.location.search).get('arrival');
    if (q === '1') return true;
    if (q === '0') return false;
  } catch {
    /* ignore */
  }
  try {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return false;
  } catch {
    /* ignore */
  }
  try {
    if (window.sessionStorage.getItem(SEEN_KEY)) return false;
  } catch {
    /* storage blocked: play it (it's skippable) */
  }
  return true;
}

export function markArrivalSeen(): void {
  try {
    window.sessionStorage.setItem(SEEN_KEY, '1');
  } catch {
    /* ignore */
  }
}

interface Key {
  t: number;
  pos: THREE.Vector3;
  look: THREE.Vector3;
}

/** Keyframe with the gaze as (yaw, pitch, distance) so turns sweep smoothly instead of swinging a target through the camera. */
interface GazeKey {
  t: number;
  pos: THREE.Vector3;
  gaze: THREE.Vector3;
}

function toGazeKeys(keys: Key[]): GazeKey[] {
  let prevYaw = 0;
  return keys.map((k, i) => {
    const d = k.look.clone().sub(k.pos);
    const hd = Math.hypot(d.x, d.z);
    let yaw = Math.atan2(-d.x, -d.z);
    if (i > 0) {
      while (yaw - prevYaw > Math.PI) yaw -= Math.PI * 2;
      while (yaw - prevYaw < -Math.PI) yaw += Math.PI * 2;
    }
    prevYaw = yaw;
    return { t: k.t, pos: k.pos, gaze: new THREE.Vector3(yaw, Math.atan2(d.y, Math.max(1e-4, hd)), Math.max(1, d.length())) };
  });
}

/** A look-at point from a position and yaw / pitch (yaw convention: forward = (−sin, −cos)). */
function gazePoint(pos: THREE.Vector3, yaw: number, pitch: number, dist: number): THREE.Vector3 {
  const cp = Math.cos(pitch);
  return new THREE.Vector3(
    pos.x - Math.sin(yaw) * cp * dist,
    pos.y + Math.sin(pitch) * dist,
    pos.z - Math.cos(yaw) * cp * dist,
  );
}

/** Non-uniform Catmull-Rom (cubic Hermite with time-scaled finite-difference tangents, zero at the ends). */
function hermite(keys: GazeKey[], field: 'pos' | 'gaze', t: number, out: THREE.Vector3): THREE.Vector3 {
  const n = keys.length;
  if (t <= keys[0].t) return out.copy(keys[0][field]);
  if (t >= keys[n - 1].t) return out.copy(keys[n - 1][field]);
  let i = 0;
  while (i < n - 2 && t > keys[i + 1].t) i++;
  const k0 = keys[i];
  const k1 = keys[i + 1];
  const h = k1.t - k0.t;
  const u = (t - k0.t) / h;
  const tangent = (j: number, o: THREE.Vector3) => {
    if (j <= 0 || j >= n - 1) return o.set(0, 0, 0);
    return o.subVectors(keys[j + 1][field], keys[j - 1][field]).divideScalar(keys[j + 1].t - keys[j - 1].t);
  };
  const m0 = tangent(i, new THREE.Vector3()).multiplyScalar(h);
  const m1 = tangent(i + 1, new THREE.Vector3()).multiplyScalar(h);
  const u2 = u * u;
  const u3 = u2 * u;
  const h00 = 2 * u3 - 3 * u2 + 1;
  const h10 = u3 - 2 * u2 + u;
  const h01 = -2 * u3 + 3 * u2;
  const h11 = u3 - u2;
  return out
    .copy(k0[field]).multiplyScalar(h00)
    .addScaledVector(m0, h10)
    .addScaledVector(k1[field], h01)
    .addScaledVector(m1, h11);
}

export class ArrivalFlight {
  readonly duration: number;
  private keys: GazeKey[];
  private t = 0;
  private gaze = new THREE.Vector3();

  constructor(world: CollisionWorld, end: CameraPose) {
    this.keys = toGazeKeys(world.room.kind === 'circle' ? rotundaKeys(world, end) : hallKeys(world, end));
    this.duration = this.keys[this.keys.length - 1].t;
  }

  get time(): number {
    return this.t;
  }

  get progress(): number {
    return this.t / this.duration;
  }

  get done(): boolean {
    return this.t >= this.duration;
  }

  seek(t: number): void {
    this.t = THREE.MathUtils.clamp(t, 0, this.duration);
  }

  update(dt: number): void {
    this.t = Math.min(this.duration, this.t + dt);
  }

  sample(outPos: THREE.Vector3, outTarget: THREE.Vector3): void {
    hermite(this.keys, 'pos', this.t, outPos);
    const g = hermite(this.keys, 'gaze', this.t, this.gaze);
    outTarget.copy(gazePoint(outPos, g.x, g.y, g.z));
  }
}

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** Hall: low at the aisle entrance → glide the central aisle → crane up and swing to the overview. */
function hallKeys(world: CollisionWorld, end: CameraPose): Key[] {
  const aisle = world.centralAisle({ x: end.pos.x, z: end.pos.z });
  const { start, end: aEnd, dir } = aisle;
  const at = (f: number) => ({ x: start.x + (aEnd.x - start.x) * f, z: start.z + (aEnd.z - start.z) * f });
  const len = Math.hypot(aEnd.x - start.x, aEnd.z - start.z);
  const p1 = at(0.42);
  const p2 = at(0.8);
  const craneY = THREE.MathUtils.clamp(world.ceilingY * 0.5, 3.4, end.pos.y);
  // Crane point: the far end of the aisle (the open perimeter walkway), drifting toward the overview.
  const p3 = { x: aEnd.x + (end.pos.x - aEnd.x) * 0.22, z: aEnd.z + (end.pos.z - aEnd.z) * 0.22 };
  const ahead = (p: { x: number; z: number }, d: number, y: number) => v(p.x + dir.x * d, y, p.z + dir.z * d);
  // Crane gaze: half-way through the turn from "down the aisle" to the overview's view, tilted down.
  const aheadYaw = Math.atan2(-dir.x, -dir.z);
  const endD = end.target.clone().sub(end.pos);
  let endYaw = Math.atan2(-endD.x, -endD.z);
  while (endYaw - aheadYaw > Math.PI) endYaw -= Math.PI * 2;
  while (endYaw - aheadYaw < -Math.PI) endYaw += Math.PI * 2;
  const craneYaw = THREE.MathUtils.lerp(aheadYaw, endYaw, 0.5);

  // Aisle cruise ~3 m/s, never rushed on short halls.
  const cruise = THREE.MathUtils.clamp(len / 3.1, 4.2, 6.2);
  const t1 = cruise * 0.48;
  const t2 = cruise;
  const t3 = t2 + 2.0;
  const t4 = t3 + 2.6;
  return [
    { t: 0, pos: v(start.x, 1.38, start.z), look: ahead(start, 14, 1.75) },
    { t: t1, pos: v(p1.x, 1.62, p1.z), look: ahead(p1, 14, 1.95) },
    { t: t2, pos: v(p2.x, 2.15, p2.z), look: ahead(p2, 12, 2.35) },
    { t: t3, pos: v(p3.x, craneY, p3.z), look: gazePoint(v(p3.x, craneY, p3.z), craneYaw, -0.26, 10) },
    { t: t4, pos: end.pos.clone(), look: end.target.clone() },
  ];
}

/** Rotunda: radial aisle from the drum wall → toward the centrepiece → rise and look up into the dome → pull back. */
function rotundaKeys(world: CollisionWorld, end: CameraPose): Key[] {
  const aisle = world.centralAisle({ x: end.pos.x, z: end.pos.z });
  // Unit vector from the centre toward the entrance.
  const ux = -aisle.dir.x;
  const uz = -aisle.dir.z;
  const R = Math.hypot(aisle.start.x, aisle.start.z);
  const springY = world.ceilingY;
  const domeTop = springY + THREE.MathUtils.clamp(world.drumRadius * 0.42, 5, 14);
  const at = (r: number, y: number) => v(ux * r, y, uz * r);
  const riseY = Math.max(4.5, springY - 1.6);
  return [
    { t: 0, pos: at(R, 1.4), look: at(0, 1.9) },
    { t: 2.6, pos: at(R * 0.55, 1.65), look: at(-2.5, 2.3) },
    { t: 4.9, pos: at(3.0, 2.5), look: at(-4.5, 4.8) },
    // Crane straight up beside the centrepiece, gazing up into the coffers and oculus.
    { t: 7.2, pos: at(2.3, riseY), look: at(-3.2, domeTop + 2) },
    { t: 9.8, pos: end.pos.clone(), look: end.target.clone() },
  ];
}
