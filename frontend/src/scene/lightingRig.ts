import * as THREE from 'three';
import type { LightingMode } from '../types/library';
import type { WorldBounds } from './layoutEngine';

export interface MoodParams {
  bg: THREE.Color;
  fogDensity: number;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  hemiInt: number;
  dirColor: THREE.Color;
  dirInt: number;
  dirPos: THREE.Vector3;
  pointInt: number;
  exposure: number;
  envInt: number;
  dustOpacity: number;
  poolOpacity: number;
  bulbEmissive: number;
}

export const MOODS: Record<LightingMode, MoodParams> = {
  evening: {
    bg: new THREE.Color('#0f0c09'),
    fogDensity: 0.02,
    hemiSky: new THREE.Color('#4a3826'),
    hemiGround: new THREE.Color('#140d07'),
    hemiInt: 0.55,
    dirColor: new THREE.Color('#ffd9a0'),
    dirInt: 0.6,
    dirPos: new THREE.Vector3(14, 20, 9),
    pointInt: 18,
    exposure: 1.05,
    envInt: 0.32,
    dustOpacity: 0.55,
    poolOpacity: 0.5,
    bulbEmissive: 2.6,
  },
  daylight: {
    bg: new THREE.Color('#ede7dc'),
    fogDensity: 0.0075,
    hemiSky: new THREE.Color('#fff6e8'),
    hemiGround: new THREE.Color('#b0a08c'),
    hemiInt: 1.2,
    dirColor: new THREE.Color('#fff2dd'),
    dirInt: 2.5,
    dirPos: new THREE.Vector3(22, 30, 14),
    pointInt: 0,
    exposure: 1.12,
    envInt: 0.9,
    dustOpacity: 0.0,
    poolOpacity: 0.0,
    bulbEmissive: 0.35,
  },
};

export interface HeroLightPose {
  pos: THREE.Vector3;
  cameraRight: THREE.Vector3;
  cameraUp: THREE.Vector3;
  towardCamera: THREE.Vector3;
}

export function cloneMood(m: MoodParams): MoodParams {
  return {
    ...m,
    bg: m.bg.clone(),
    hemiSky: m.hemiSky.clone(),
    hemiGround: m.hemiGround.clone(),
    dirColor: m.dirColor.clone(),
    dirPos: m.dirPos.clone(),
  };
}

export class LightingRig {
  readonly hemi: THREE.HemisphereLight;
  readonly dir: THREE.DirectionalLight;
  readonly points: THREE.PointLight[] = [];
  private current: MoodParams;
  private target: MoodParams;

  constructor(
    private scene: THREE.Scene,
    private renderer: THREE.WebGLRenderer,
    bounds: WorldBounds,
    lampPositions: THREE.Vector3[],
    mood: LightingMode,
  ) {
    this.current = cloneMood(MOODS[mood]);
    this.target = MOODS[mood];

    this.hemi = new THREE.HemisphereLight('#fff', '#222', 1);
    scene.add(this.hemi);

    this.dir = new THREE.DirectionalLight('#fff', 1);
    this.dir.castShadow = true;
    this.dir.shadow.mapSize.set(2048, 2048);
    const span = Math.max(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ) * 0.55 + 8;
    const cam = this.dir.shadow.camera;
    cam.left = -span;
    cam.right = span;
    cam.top = span;
    cam.bottom = -span;
    cam.near = 1;
    cam.far = 90;
    this.dir.shadow.bias = -0.0004;
    this.dir.shadow.normalBias = 0.025;
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cz = (bounds.minZ + bounds.maxZ) / 2;
    this.dir.target.position.set(cx, 0, cz);
    scene.add(this.dir);
    scene.add(this.dir.target);

    const sorted = [...lampPositions].sort((a, b) => a.lengthSq() - b.lengthSq());
    for (const p of sorted.slice(0, 6)) {
      const light = new THREE.PointLight('#ffb45e', 0, 16, 2);
      light.position.copy(p).add(new THREE.Vector3(0, -0.15, 0));
      scene.add(light);
      this.points.push(light);
    }

    scene.fog = new THREE.FogExp2('#000', 0.02);
    scene.background = new THREE.Color('#000');
    this.apply(this.current);
  }

  setMood(mode: LightingMode): void {
    this.target = MOODS[mode];
  }

  setFocus(_target: THREE.Vector3): void {
    // Implemented by dynamic 8-light pool in Group A.
  }

  setHero(_pose: HeroLightPose | null): void {
    // Implemented by hero key/rim light in Group A.
  }

  update(dt: number): void {
    const k = 1 - Math.exp(-dt * 2.4);
    const c = this.current;
    const t = this.target;
    c.bg.lerp(t.bg, k);
    c.hemiSky.lerp(t.hemiSky, k);
    c.hemiGround.lerp(t.hemiGround, k);
    c.dirColor.lerp(t.dirColor, k);
    c.dirPos.lerp(t.dirPos, k);
    c.fogDensity += (t.fogDensity - c.fogDensity) * k;
    c.hemiInt += (t.hemiInt - c.hemiInt) * k;
    c.dirInt += (t.dirInt - c.dirInt) * k;
    c.pointInt += (t.pointInt - c.pointInt) * k;
    c.exposure += (t.exposure - c.exposure) * k;
    c.envInt += (t.envInt - c.envInt) * k;
    c.dustOpacity += (t.dustOpacity - c.dustOpacity) * k;
    c.poolOpacity += (t.poolOpacity - c.poolOpacity) * k;
    c.bulbEmissive += (t.bulbEmissive - c.bulbEmissive) * k;
    this.apply(c);
  }

  get poolOpacity(): number {
    return this.current.poolOpacity;
  }
  get dustOpacity(): number {
    return this.current.dustOpacity;
  }
  get bulbEmissive(): number {
    return this.current.bulbEmissive;
  }
  /** 0 = deep evening, 1 = full daylight (for material tinting). */
  get daylightMix(): number {
    return THREE.MathUtils.clamp((this.current.dirInt - 0.6) / 1.9, 0, 1);
  }
  /** Clerestory window glow intensity for architectureBuilder. */
  get windowGlow(): number {
    return THREE.MathUtils.lerp(0.15, 2.2, this.daylightMix);
  }

  private apply(m: MoodParams): void {
    (this.scene.background as THREE.Color).copy(m.bg);
    const fog = this.scene.fog as THREE.FogExp2;
    fog.color.copy(m.bg);
    fog.density = m.fogDensity;
    this.hemi.color.copy(m.hemiSky);
    this.hemi.groundColor.copy(m.hemiGround);
    this.hemi.intensity = m.hemiInt;
    this.dir.color.copy(m.dirColor);
    this.dir.intensity = m.dirInt;
    this.dir.position.copy(m.dirPos);
    for (const p of this.points) p.intensity = m.pointInt;
    this.renderer.toneMappingExposure = m.exposure;
    this.scene.environmentIntensity = m.envInt;
  }

  dispose(): void {
    this.scene.remove(this.hemi, this.dir, this.dir.target);
    for (const p of this.points) this.scene.remove(p);
    this.dir.shadow.map?.dispose();
  }
}
