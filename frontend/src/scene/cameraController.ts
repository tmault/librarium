import * as THREE from 'three';
import type { LayoutMode } from '../types/library';
import type { WorldBounds } from './layoutEngine';
import { CEILING_Y_HALL, CEILING_Y_ROTUNDA, ROOM_MARGIN } from './sceneConstants';

/**
 * Silky critically-damped orbit / pan / dolly controller with cinematic
 * flights, WASD aisle gliding, and keyboard shortcuts. Pointer gestures are
 * fed in by LibraryScene (which owns raycasting); wheel + keyboard live here.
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

/** Keep the eye this far inside the walls / below the ceiling. */
const WALL_CLEARANCE = 0.6;
const MIN_EYE_Y = 0.9;

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

export class CameraController {
  readonly camera: THREE.PerspectiveCamera;
  onResetRequest: () => void = () => {};
  onEscape: () => void = () => {};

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
  private ceilingY = CEILING_Y_HALL;
  /** Longest orbit radius that keeps the eye inside the room along the current view direction. */
  private maxRadius = Infinity;
  private tmpDir = new THREE.Vector3();

  constructor(camera: THREE.PerspectiveCamera, dom: HTMLElement) {
    this.camera = camera;
    this.dom = dom;
    dom.addEventListener('wheel', this.onWheel, { passive: false });
    dom.addEventListener('contextmenu', this.onContextMenu);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    this.applyCamera();
  }

  setBounds(bounds: WorldBounds): void {
    this.bounds = bounds;
    this.rebuildOverview();
  }

  /** Room height depends on the layout (the rotunda dome is taller than the hall's coffers). */
  setLayoutMode(mode: LayoutMode): void {
    this.ceilingY = mode === 'rotunda' ? CEILING_Y_ROTUNDA : CEILING_Y_HALL;
    this.rebuildOverview();
  }

  /** Current (smoothed) look-at point, e.g. for focusing the lamp light pool. */
  getTarget(): THREE.Vector3 {
    return this.targetCur;
  }

  private rebuildOverview(): void {
    const b = this.bounds;
    const cx = (b.minX + b.maxX) / 2;
    const cz = (b.minZ + b.maxZ) / 2;
    const span = Math.max(b.maxX - b.minX, b.maxZ - b.minZ);
    const radius = THREE.MathUtils.clamp(span * 0.45 + 5, 12, 70);
    const inset = ROOM_MARGIN - WALL_CLEARANCE - 0.25;
    const pos = new THREE.Vector3(
      Math.min(cx + radius * 0.26, b.maxX + inset),
      Math.min(radius * 0.4, this.ceilingY - WALL_CLEARANCE - 0.5),
      Math.min(cz + radius * 0.72, b.maxZ + inset),
    );
    this.overview = { pos, target: new THREE.Vector3(cx, 1.1, cz) };
  }

  /** Snap or fly to the grand overview. */
  reset(animate = true): void {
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
    if (this.flight) {
      this.targetDes.copy(this.targetCur);
      this.sphDes = { ...this.sphCur };
      this.flight = null;
    }
  }

  orbitBy(dx: number, dy: number): void {
    this.cancelFlight();
    this.sphDes.theta -= dx * 0.0046;
    this.sphDes.phi = THREE.MathUtils.clamp(this.sphDes.phi - dy * 0.0046, 0.14, 1.52);
  }

  panBy(dx: number, dy: number): void {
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
    this.cancelFlight();
    // Never let the desired radius run away behind a wall: zooming back in must respond at once.
    const from = Math.min(this.sphDes.radius, Math.max(1.1, this.maxRadius));
    this.sphDes.radius = THREE.MathUtils.clamp(from * Math.exp(deltaY * 0.0012), 1.1, 120);
  }

  /** Current azimuth for the minimap. */
  get yaw(): number {
    return this.sphCur.theta;
  }

  get target(): THREE.Vector3 {
    return this.targetCur;
  }

  update(dt: number): void {
    if (this.disposed) return;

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
    this.camera.lookAt(this.targetCur);
  }

  private roomMin(): THREE.Vector3 {
    const m = ROOM_MARGIN - WALL_CLEARANCE;
    return new THREE.Vector3(this.bounds.minX - m, MIN_EYE_Y, this.bounds.minZ - m);
  }

  private roomMax(): THREE.Vector3 {
    const m = ROOM_MARGIN - WALL_CLEARANCE;
    return new THREE.Vector3(this.bounds.maxX + m, this.ceilingY - WALL_CLEARANCE, this.bounds.maxZ + m);
  }

  /** Distance along `dir` from `origin` before leaving the room box. */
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
    this.zoomBy(e.deltaY);
  };

  private onContextMenu = (e: Event): void => {
    e.preventDefault();
  };

  private onKeyDown = (e: KeyboardEvent): void => {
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
  }
}