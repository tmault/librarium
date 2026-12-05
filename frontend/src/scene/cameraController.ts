import * as THREE from 'three';
import type { WorldBounds } from './layoutEngine';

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
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cz = (bounds.minZ + bounds.maxZ) / 2;
    const span = Math.max(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ);
    const radius = THREE.MathUtils.clamp(span * 0.45 + 5, 12, 70);
    this.overview = {
      pos: new THREE.Vector3(cx + radius * 0.26, radius * 0.4, cz + radius * 0.72),
      target: new THREE.Vector3(cx, 1.1, cz),
    };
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
    this.sphDes.radius = THREE.MathUtils.clamp(this.sphDes.radius * Math.exp(deltaY * 0.0012), 1.1, 120);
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
    const { radius, theta, phi } = this.sphCur;
    const sinPhi = Math.sin(phi);
    this.camera.position.set(
      this.targetCur.x + radius * sinPhi * Math.sin(theta),
      Math.max(0.28, this.targetCur.y + radius * Math.cos(phi)),
      this.targetCur.z + radius * sinPhi * Math.cos(theta),
    );
    this.camera.lookAt(this.targetCur);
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