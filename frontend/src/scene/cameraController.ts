import * as THREE from 'three';
import type { CameraMode, LayoutMode } from '../types/library';
import type { ArchitectureSpec, WorldBounds } from './layoutEngine';
import { CEILING_Y_HALL, CEILING_Y_ROTUNDA, ROOM_MARGIN } from './sceneConstants';
import { ArrivalFlight, markArrivalSeen, shouldPlayArrival } from './arrival';
import {
  CollisionWorld,
  EYE_HEIGHT,
  WalkController,
  easeInOutCubic,
  yawToward,
  type WalkPose,
} from './walkController';

/**
 * Silky critically-damped orbit / pan / dolly controller with cinematic
 * flights, WASD aisle gliding, and keyboard shortcuts — plus an eye-level
 * walk mode (see walkController.ts) and the once-per-session arrival
 * flythrough (arrival.ts). Pointer gestures are fed in by LibraryScene (which
 * owns raycasting); wheel + keyboard live here.
 */

interface Spherical {
  radius: number;
  theta: number;
  phi: number;
}

interface Flight {
  t: number;
  dur: number;
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
  fromSph: Spherical;
  toSph: Spherical;
}

/** A cross-fade of the camera pose from a frozen start pose into whatever the active mode computes. */
interface CamBlend {
  t: number;
  dur: number;
  fromPos: THREE.Vector3;
  fromQuat: THREE.Quaternion;
  /** 'down': travel across at height, then descend; 'up': rise first, then travel. */
  arc: 'down' | 'up' | 'none';
}

/** Keep the eye this far inside the walls / below the ceiling. */
const WALL_CLEARANCE = 0.6;
const MIN_EYE_Y = 0.9;

export class CameraController {
  readonly camera: THREE.PerspectiveCamera;
  onResetRequest: () => void = () => {};
  onEscape: () => void = () => {};
  onModeChange: (mode: CameraMode) => void = () => {};
  onArrivalChange: (active: boolean) => void = () => {};

  private dom: HTMLElement;
  private bounds: WorldBounds = { minX: -20, maxX: 20, minZ: -20, maxZ: 20 };
  private targetCur = new THREE.Vector3(0, 1.1, 0);
  private targetDes = new THREE.Vector3(0, 1.1, 0);
  private sphCur: Spherical = { radius: 26, theta: 0.35, phi: 1.02 };
  private sphDes: Spherical = { radius: 26, theta: 0.35, phi: 1.02 };
  private flight: Flight | null = null;
  private keys = new Set<string>();
  private overview: { pos: THREE.Vector3; target: THREE.Vector3 } | null = null;
  private disposed = false;
  private layoutMode: LayoutMode = 'stacks';
  private ceilingY = CEILING_Y_HALL;
  /** Longest orbit radius that keeps the eye inside the room along the current view direction. */
  private maxRadius = Infinity;
  private tmpDir = new THREE.Vector3();
  private tmpPos = new THREE.Vector3();
  private tmpQuat = new THREE.Quaternion();
  private tmpCtrl = new THREE.Vector3();

  private mode: CameraMode = 'orbit';
  private world: CollisionWorld | null = null;
  private walk = new WalkController();
  /** Where the walker stood before a book was pulled; closing the inspector glides back here. */
  private inspectReturn: { pose: WalkPose; walked: number } | null = null;
  private arrival: ArrivalFlight | null = null;
  private blend: CamBlend | null = null;

  constructor(camera: THREE.PerspectiveCamera, dom: HTMLElement) {
    this.camera = camera;
    this.dom = dom;
    dom.addEventListener('wheel', this.onWheel, { passive: false });
    dom.addEventListener('contextmenu', this.onContextMenu);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('pointerdown', this.onAnyPointerDown, true);
    this.applyCamera();
  }

  /** New floor plan (bounds + obstacles). The spec is optional for callers that only know bounds. */
  setBounds(bounds: WorldBounds, spec?: ArchitectureSpec): void {
    const layoutChanged = !this.world || this.world.layout !== this.layoutMode;
    this.bounds = bounds;
    this.world = new CollisionWorld(bounds, spec ?? null, this.layoutMode);
    this.walk.setWorld(this.world);
    this.rebuildOverview();
    if (this.arrival) this.skipArrival();
    this.inspectReturn = null;
    if (this.mode === 'walk') {
      if (layoutChanged) {
        // New room: re-enter at its entrance, cross-fading from wherever we were.
        this.startBlend(1.3, 'none');
        this.walk.setPose(this.entrancePose());
      } else if (!this.world.isFree(this.walk.pose.x, this.walk.pose.z)) {
        // Bays moved under our feet (new grouping): step into the nearest aisle.
        const p = this.walk.getPose();
        this.walk.glideTo(p, { minDur: 0.7 });
      }
    }
  }

  /** Extra floor obstacles placed by the architecture builder (if it exposes them). */
  setWalkObstacles(list: ReadonlyArray<{ x: number; z: number; rotY: number; hx: number; hz: number }>): void {
    if (!this.world || !list.length) return;
    this.world.addFootprints(list);
  }

  /** Room height depends on the layout (the rotunda dome is taller than the hall's coffers). */
  setLayoutMode(mode: LayoutMode): void {
    this.layoutMode = mode;
    this.ceilingY = mode === 'rotunda' ? CEILING_Y_ROTUNDA : CEILING_Y_HALL;
    this.rebuildOverview();
  }

  get cameraMode(): CameraMode {
    return this.mode;
  }

  get isArriving(): boolean {
    return !!this.arrival;
  }

  /** Current (smoothed) look-at point, e.g. for focusing the lamp light pool. */
  getTarget(): THREE.Vector3 {
    return this.mode === 'walk' ? this.walk.lookTarget : this.targetCur;
  }

  private rebuildOverview(): void {
    const b = this.bounds;
    const cx = (b.minX + b.maxX) / 2;
    const cz = (b.minZ + b.maxZ) / 2;
    const span = Math.max(b.maxX - b.minX, b.maxZ - b.minZ);
    const radius = THREE.MathUtils.clamp(span * 0.45 + 5, 12, 70);
    if (this.layoutMode === 'rotunda' && this.world && this.world.drumRadius > 0) {
      // Stand inside the drum (never outside the wall looking through it), high enough to read
      // the rings of cases, with the view tilted up enough to catch the dome springing.
      const rc = this.world.drumRadius - WALL_CLEARANCE - 0.3;
      const len = Math.hypot(0.26, 0.72);
      const r = rc * 0.86;
      const pos = new THREE.Vector3((0.26 / len) * r, Math.min(6.4, this.ceilingY - 2.2), (0.72 / len) * r);
      this.overview = { pos, target: new THREE.Vector3(0, 1.9, 0) };
      return;
    }
    const inset = ROOM_MARGIN - WALL_CLEARANCE - 0.25;
    const pos = new THREE.Vector3(
      Math.min(cx + radius * 0.26, b.maxX + inset),
      Math.min(radius * 0.4, this.ceilingY - WALL_CLEARANCE - 0.5),
      Math.min(cz + radius * 0.72, b.maxZ + inset),
    );
    this.overview = { pos, target: new THREE.Vector3(cx, 1.1, cz) };
  }

  /** Snap or fly to the grand overview (walk mode: glide back to the entrance). */
  reset(animate = true): void {
    if (this.mode === 'walk' && this.world) {
      const e = this.entrancePose();
      if (animate) this.walk.glideTo(e, { speed: 6, maxDur: 4 });
      else this.walk.setPose(e);
      return;
    }
    if (!this.overview) return;
    if (animate) this.flyTo(this.overview.pos, this.overview.target, 1.25);
    else {
      this.targetCur.copy(this.overview.target);
      this.targetDes.copy(this.overview.target);
      this.setSphFrom(this.overview.pos, this.overview.target, this.sphCur);
      this.sphDes = { ...this.sphCur };
      this.flight = null;
      this.applyCamera();
    }
  }

  flyTo(pos: THREE.Vector3, target: THREE.Vector3, dur = 1.2): void {
    if (this.arrival) this.skipArrival();
    if (this.mode === 'walk') {
      this.walkFlyTo(pos, target);
      return;
    }
    const toSph: Spherical = { radius: 20, theta: 0, phi: 1 };
    this.setSphFrom(pos, target, toSph);
    // Take the shortest angular path.
    const twoPi = Math.PI * 2;
    while (toSph.theta - this.sphCur.theta > Math.PI) toSph.theta -= twoPi;
    while (toSph.theta - this.sphCur.theta < -Math.PI) toSph.theta += twoPi;
    this.flight = {
      t: 0,
      dur,
      fromTarget: this.targetCur.clone(),
      toTarget: target.clone(),
      fromSph: { ...this.sphCur },
      toSph,
    };
  }

  cancelFlight(): void {
    if (this.arrival) {
      this.skipArrival();
      return;
    }
    if (this.mode === 'walk') {
      this.walk.cancelGlide();
      return;
    }
    if (this.flight) {
      this.targetDes.copy(this.targetCur);
      this.sphDes = { ...this.sphCur };
      this.flight = null;
    }
  }

  orbitBy(dx: number, dy: number): void {
    if (this.mode === 'walk') {
      this.walk.look(dx, dy);
      return;
    }
    this.cancelFlight();
    this.sphDes.theta -= dx * 0.0046;
    this.sphDes.phi = THREE.MathUtils.clamp(this.sphDes.phi - dy * 0.0046, 0.14, 1.52);
  }

  panBy(dx: number, dy: number): void {
    if (this.mode === 'walk') {
      this.walk.look(dx, dy);
      return;
    }
    this.cancelFlight();
    const scale = this.sphDes.radius * 0.0016;
    const theta = this.sphDes.theta;
    const right = new THREE.Vector3(Math.cos(theta), 0, -Math.sin(theta));
    const forward = new THREE.Vector3(-Math.sin(theta), 0, -Math.cos(theta));
    this.targetDes.addScaledVector(right, -dx * scale);
    this.targetDes.addScaledVector(forward, dy * scale);
    this.clampTarget(this.targetDes);
  }

  zoomBy(deltaY: number): void {
    if (this.mode === 'walk') {
      this.walk.nudge(deltaY);
      return;
    }
    this.cancelFlight();
    // Never let the desired radius run away behind a wall: zooming back in must respond at once.
    const from = Math.min(this.sphDes.radius, Math.max(1.1, this.maxRadius));
    this.sphDes.radius = THREE.MathUtils.clamp(from * Math.exp(deltaY * 0.0012), 1.1, 120);
  }

  /** Current azimuth for the minimap. */
  get yaw(): number {
    return this.mode === 'walk' ? this.walk.pose.yaw : this.sphCur.theta;
  }

  get target(): THREE.Vector3 {
    return this.getTarget();
  }

  // -------------------------------------------------------------------------
  // Walk mode
  // -------------------------------------------------------------------------

  setMode(mode: CameraMode): void {
    if (this.disposed || mode === this.mode) return;
    if (this.arrival) this.skipArrival();
    this.inspectReturn = null;
    if (mode === 'walk') {
      this.flight = null;
      this.walk.setPose(this.spawnFromOrbit());
      this.mode = 'walk';
      this.startBlend(1.5, 'down');
    } else {
      // Rise out of the aisle into an orbit around the spot we were looking at.
      const p = this.walk.pose;
      const fx = -Math.sin(p.yaw);
      const fz = -Math.cos(p.yaw);
      const t = new THREE.Vector3(p.x + fx * 3.5, 1.2, p.z + fz * 3.5);
      this.clampTarget(t);
      this.targetCur.copy(t);
      this.targetDes.copy(t);
      this.sphCur = { radius: 13, theta: p.yaw, phi: 0.98 };
      this.sphDes = { ...this.sphCur };
      this.flight = null;
      this.mode = 'orbit';
      this.startBlend(1.5, 'up');
    }
    this.onModeChange(mode);
  }

  /** A book is being pulled: remember where the walker stood (walk mode only). */
  beginInspect(): void {
    if (this.mode !== 'walk' || this.inspectReturn) return;
    this.inspectReturn = { pose: this.walk.getPose(), walked: this.walk.walked };
  }

  /** The inspector closed: glide back to where we were walking, unless we've since walked off. */
  endInspect(): void {
    const ret = this.inspectReturn;
    this.inspectReturn = null;
    if (this.mode !== 'walk' || !ret) return;
    if (this.walk.walked - ret.walked > 0.75) return;
    this.walk.glideTo(ret.pose, { minDur: 0.8 });
  }

  /** Eye-level equivalent of an orbit flight: walk to a stand-off point and face the target. */
  private walkFlyTo(pos: THREE.Vector3, target: THREE.Vector3): void {
    const world = this.world;
    const hx = pos.x - target.x;
    const hz = pos.z - target.z;
    const hd = Math.hypot(hx, hz);
    let ux = hx / Math.max(hd, 1e-6);
    let uz = hz / Math.max(hd, 1e-6);
    if (hd < 1e-3) {
      ux = Math.sin(this.walk.pose.yaw);
      uz = Math.cos(this.walk.pose.yaw);
    }
    const stand = THREE.MathUtils.clamp(hd * 0.5, 1.6, 3.2);
    const dest = world
      ? world.nearestFree(target.x + ux * stand, target.z + uz * stand)
      : { x: target.x + ux * stand, z: target.z + uz * stand };
    const dist = Math.hypot(target.x - dest.x, target.z - dest.z);
    const yaw = dist > 0.2 ? yawToward(dest.x, dest.z, target.x, target.z) : this.walk.pose.yaw;
    const pitch = THREE.MathUtils.clamp(Math.atan2(target.y - EYE_HEIGHT, Math.max(0.5, dist)), -0.7, 0.9);
    this.walk.glideTo({ x: dest.x, z: dest.z, yaw, pitch }, { speed: 5 });
  }

  /**
   * Drop from the orbit view to a standing spot near what we were looking at, facing the
   * longest open sight-line close to the orbit heading (so you land looking down an aisle,
   * not with your nose in a bookcase).
   */
  private spawnFromOrbit(): WalkPose {
    const t = this.targetCur;
    const world = this.world;
    const theta = this.sphCur.theta;
    if (!world) return { x: t.x + Math.sin(theta) * 3, z: t.z + Math.cos(theta) * 3, yaw: theta, pitch: 0 };
    const bx = Math.sin(theta);
    const bz = Math.cos(theta);
    const depth = (x: number, z: number, yaw: number) => {
      const fx = -Math.sin(yaw);
      const fz = -Math.cos(yaw);
      let d = 0;
      while (d < 24 && world.clearance(x + fx * d, z + fz * d) > 0.2) d += 0.35;
      return d;
    };
    let best: WalkPose | null = null;
    let bestScore = -Infinity;
    for (let back = 0; back <= 8; back += 1) {
      for (const side of [0, -1.6, 1.6, -3.2, 3.2]) {
        const x = t.x + bx * back + bz * side;
        const z = t.z + bz * back - bx * side;
        if (!world.isFree(x, z, 0.5)) continue;
        for (let k = -2; k <= 2; k++) {
          const yaw = theta + (k * Math.PI) / 4;
          const score = Math.min(depth(x, z, yaw), 18) - Math.abs(k) * 1.6 - Math.abs(back - 3) * 0.35 - Math.abs(side) * 0.5;
          if (score > bestScore) {
            bestScore = score;
            best = { x, z, yaw, pitch: 0.02 };
          }
        }
      }
    }
    if (best) return best;
    const p = world.nearestFree(t.x + bx * 2.4, t.z + bz * 2.4);
    return { x: p.x, z: p.z, yaw: theta, pitch: 0.02 };
  }

  /** Standing at the entrance, looking down the central aisle (or into the rotunda). */
  private entrancePose(): WalkPose {
    const world = this.world;
    if (!world) return { x: 0, z: 0, yaw: 0, pitch: 0 };
    const ov = this.overview?.pos;
    const a = world.centralAisle(ov ? { x: ov.x, z: ov.z } : undefined);
    const p = world.nearestFree(a.start.x + a.dir.x * 0.8, a.start.z + a.dir.z * 0.8);
    return { x: p.x, z: p.z, yaw: Math.atan2(-a.dir.x, -a.dir.z), pitch: 0.02 };
  }

  // -------------------------------------------------------------------------
  // Arrival flythrough
  // -------------------------------------------------------------------------

  /** Play the arrival cinematic if this session hasn't seen it (and motion is welcome). */
  startArrival(force = false): boolean {
    if (!this.world || !this.overview || this.mode !== 'orbit') return false;
    if (!force && !shouldPlayArrival()) return false;
    markArrivalSeen();
    this.flight = null;
    this.blend = null;
    this.arrival = new ArrivalFlight(this.world, this.overview);
    this.applyArrival();
    this.onArrivalChange(true);
    return true;
  }

  /** Any click / key: stop the cinematic now and settle quickly onto the overview. */
  skipArrival(): void {
    if (!this.arrival) return;
    this.arrival = null;
    this.startBlend(0.9, 'none');
    this.reset(false);
    this.onArrivalChange(false);
  }

  private applyArrival(): void {
    const a = this.arrival;
    if (!a) return;
    a.sample(this.tmpPos, this.targetCur);
    this.camera.position.copy(this.tmpPos);
    this.camera.lookAt(this.targetCur);
  }

  // -------------------------------------------------------------------------
  // Frame update
  // -------------------------------------------------------------------------

  update(dt: number): void {
    if (this.disposed) return;

    if (this.arrival) {
      this.arrival.update(dt);
      this.applyArrival();
      if (this.arrival.done) {
        this.arrival = null;
        this.reset(false);
        this.onArrivalChange(false);
      }
      return;
    }

    if (this.mode === 'walk') {
      this.walk.update(dt, this.keys);
      this.walk.computeCamera(this.camera.position, this.camera.quaternion);
      this.applyBlend(dt);
      return;
    }

    // WASD / arrow aisle glide.
    if (this.keys.size) {
      const fast = this.keys.has('shift');
      const speed = (fast ? 12 : 5.5) * dt;
      const theta = this.sphDes.theta;
      const forward = new THREE.Vector3(-Math.sin(theta), 0, -Math.cos(theta));
      const right = new THREE.Vector3(Math.cos(theta), 0, -Math.sin(theta));
      let moved = false;
      if (this.keys.has('w') || this.keys.has('arrowup')) { this.targetDes.addScaledVector(forward, speed); moved = true; }
      if (this.keys.has('s') || this.keys.has('arrowdown')) { this.targetDes.addScaledVector(forward, -speed); moved = true; }
      if (this.keys.has('a') || this.keys.has('arrowleft')) { this.targetDes.addScaledVector(right, -speed); moved = true; }
      if (this.keys.has('d') || this.keys.has('arrowright')) { this.targetDes.addScaledVector(right, speed); moved = true; }
      if (moved) {
        this.cancelFlight();
        this.clampTarget(this.targetDes);
      }
    }

    if (this.flight) {
      const f = this.flight;
      f.t = Math.min(1, f.t + dt / f.dur);
      const e = easeInOutCubic(f.t);
      this.targetCur.lerpVectors(f.fromTarget, f.toTarget, e);
      this.sphCur.radius = THREE.MathUtils.lerp(f.fromSph.radius, f.toSph.radius, e);
      this.sphCur.theta = THREE.MathUtils.lerp(f.fromSph.theta, f.toSph.theta, e);
      this.sphCur.phi = THREE.MathUtils.lerp(f.fromSph.phi, f.toSph.phi, e);
      this.targetDes.copy(this.targetCur);
      this.sphDes = { ...this.sphCur };
      if (f.t >= 1) this.flight = null;
    } else {
      const k = 1 - Math.exp(-dt * 7.5);
      this.targetCur.lerp(this.targetDes, k);
      this.sphCur.radius += (this.sphDes.radius - this.sphCur.radius) * k;
      this.sphCur.theta += (this.sphDes.theta - this.sphCur.theta) * k;
      this.sphCur.phi += (this.sphDes.phi - this.sphCur.phi) * k;
    }

    this.applyCamera();
    this.applyBlend(dt);
  }

  /** Freeze the current camera pose and cross-fade from it over `dur` seconds. */
  private startBlend(dur: number, arc: CamBlend['arc']): void {
    this.blend = {
      t: 0,
      dur,
      fromPos: this.camera.position.clone(),
      fromQuat: this.camera.quaternion.clone(),
      arc,
    };
  }

  private applyBlend(dt: number): void {
    const b = this.blend;
    if (!b) return;
    b.t = Math.min(1, b.t + dt / b.dur);
    const e = easeInOutCubic(b.t);
    const to = this.tmpPos.copy(this.camera.position);
    const from = b.fromPos;
    if (b.arc === 'none') {
      this.camera.position.lerpVectors(from, to, e);
    } else {
      const c = this.tmpCtrl;
      const top = Math.max(from.y, to.y);
      if (b.arc === 'down') c.set(to.x, top, to.z);
      else c.set(from.x, top, from.z);
      const u = 1 - e;
      this.camera.position.set(
        u * u * from.x + 2 * u * e * c.x + e * e * to.x,
        u * u * from.y + 2 * u * e * c.y + e * e * to.y,
        u * u * from.z + 2 * u * e * c.z + e * e * to.z,
      );
    }
    this.tmpQuat.copy(this.camera.quaternion);
    this.camera.quaternion.slerpQuaternions(b.fromQuat, this.tmpQuat, e);
    if (b.t >= 1) this.blend = null;
  }

  private applyCamera(): void {
    const { theta, phi } = this.sphCur;
    const sinPhi = Math.sin(phi);
    const dir = this.tmpDir.set(sinPhi * Math.sin(theta), Math.cos(phi), sinPhi * Math.cos(theta));
    // Spring-arm: shorten the boom so the eye stays inside the hall walls and under the ceiling.
    this.maxRadius = this.radiusInsideRoom(this.targetCur, dir);
    const radius = Math.min(this.sphCur.radius, this.maxRadius);
    const lo = this.roomMin();
    const hi = this.roomMax();
    this.camera.position.set(
      THREE.MathUtils.clamp(this.targetCur.x + radius * dir.x, lo.x, hi.x),
      THREE.MathUtils.clamp(this.targetCur.y + radius * dir.y, lo.y, hi.y),
      THREE.MathUtils.clamp(this.targetCur.z + radius * dir.z, lo.z, hi.z),
    );
    const rc = this.drumLimit();
    if (rc > 0) {
      const d = Math.hypot(this.camera.position.x, this.camera.position.z);
      if (d > rc) {
        this.camera.position.x *= rc / d;
        this.camera.position.z *= rc / d;
      }
    }
    this.camera.lookAt(this.targetCur);
  }

  /** Radius the orbit eye must stay within inside the rotunda drum (0 for halls). */
  private drumLimit(): number {
    if (this.layoutMode !== 'rotunda' || !this.world || this.world.drumRadius <= 0) return 0;
    return this.world.drumRadius - WALL_CLEARANCE - 0.3;
  }

  private roomMin(): THREE.Vector3 {
    const m = ROOM_MARGIN - WALL_CLEARANCE;
    return new THREE.Vector3(this.bounds.minX - m, MIN_EYE_Y, this.bounds.minZ - m);
  }

  private roomMax(): THREE.Vector3 {
    const m = ROOM_MARGIN - WALL_CLEARANCE;
    return new THREE.Vector3(this.bounds.maxX + m, this.ceilingY - WALL_CLEARANCE, this.bounds.maxZ + m);
  }

  /** Distance along `dir` from `origin` before leaving the room box (or rotunda drum). */
  private radiusInsideRoom(origin: THREE.Vector3, dir: THREE.Vector3): number {
    const lo = this.roomMin();
    const hi = this.roomMax();
    let t = Infinity;
    for (const axis of ['x', 'y', 'z'] as const) {
      const d = dir[axis];
      if (Math.abs(d) < 1e-6) continue;
      const exit = ((d > 0 ? hi[axis] : lo[axis]) - origin[axis]) / d;
      if (exit > 0) t = Math.min(t, exit);
    }
    const rc = this.drumLimit();
    if (rc > 0) {
      const a = dir.x * dir.x + dir.z * dir.z;
      if (a > 1e-8) {
        const b = 2 * (origin.x * dir.x + origin.z * dir.z);
        const c = origin.x * origin.x + origin.z * origin.z - rc * rc;
        const disc = b * b - 4 * a * c;
        if (disc >= 0) {
          const exit = (-b + Math.sqrt(disc)) / (2 * a);
          if (exit > 0) t = Math.min(t, exit);
        }
      }
    }
    return Math.max(0.5, t);
  }

  private setSphFrom(pos: THREE.Vector3, target: THREE.Vector3, out: Spherical): void {
    const off = pos.clone().sub(target);
    out.radius = Math.max(0.5, off.length());
    out.phi = THREE.MathUtils.clamp(Math.acos(THREE.MathUtils.clamp(off.y / out.radius, -1, 1)), 0.14, 1.52);
    out.theta = Math.atan2(off.x, off.z);
  }

  private clampTarget(t: THREE.Vector3): void {
    const m = 2;
    t.x = THREE.MathUtils.clamp(t.x, this.bounds.minX + m, this.bounds.maxX - m);
    t.z = THREE.MathUtils.clamp(t.z, this.bounds.minZ + m, this.bounds.maxZ - m);
    t.y = THREE.MathUtils.clamp(t.y, 0.3, 6);
  }

  private isTyping(): boolean {
    const el = document.activeElement;
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (el as HTMLElement).isContentEditable;
  }

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    if (this.arrival) {
      this.skipArrival();
      return;
    }
    this.zoomBy(e.deltaY);
  };

  private onContextMenu = (e: Event): void => {
    e.preventDefault();
  };

  /** Any click anywhere (canvas or HUD) skips the arrival cinematic. */
  private onAnyPointerDown = (): void => {
    if (this.arrival) this.skipArrival();
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (this.arrival) {
      this.skipArrival();
      return;
    }
    if (this.isTyping()) return;
    const key = e.key.toLowerCase();
    if (key === 'r') {
      this.onResetRequest();
      return;
    }
    if (key === 'escape') {
      this.onEscape();
      return;
    }
    if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift'].includes(key)) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      this.keys.add(key);
      if (key.startsWith('arrow')) e.preventDefault();
    }
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.key.toLowerCase());
  };

  private onBlur = (): void => {
    this.keys.clear();
  };

  dispose(): void {
    this.disposed = true;
    this.dom.removeEventListener('wheel', this.onWheel);
    this.dom.removeEventListener('contextmenu', this.onContextMenu);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    window.removeEventListener('pointerdown', this.onAnyPointerDown, true);
  }
}
