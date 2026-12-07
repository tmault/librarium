import * as THREE from 'three';
import type { LightingMode } from '../types/library';
import type { WorldBounds } from './layoutEngine';
import { QUALITY_SETTINGS, getQualityTier, type QualityTier } from './fx/quality';
import { getMoodEnvironments } from './materials';
import { CEILING_Y_ROTUNDA, ROOM_MARGIN, SUN_DIR } from './sceneConstants';

export interface MoodParams {
  /** 0 = deep evening, 1 = full daylight. Lerped alongside everything else. */
  mix: number;
  bg: THREE.Color;
  fogDensity: number;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  hemiInt: number;
  dirColor: THREE.Color;
  dirInt: number;
  /** Intensity of each lamp in the dynamic point-light pool. */
  pointInt: number;
  exposure: number;
  envInt: number;
  dustOpacity: number;
  poolOpacity: number;
  bulbEmissive: number;
}

/**
 * Warm-against-cool moods.
 * Evening: a genuinely dark room — cool blue-black ambient and fog, a
 * moonlit key through the windows (directional, shadowed) and tungsten lamp
 * pools as the only warm light, for a > 4:1 key/fill split with true darks.
 * Daylight: warm raking sun against a crisp neutral-cool sky fill with a
 * subdued timber ground bounce (so the hall doesn't go honey-orange).
 */
export const MOODS: Record<LightingMode, MoodParams> = {
  evening: {
    mix: 0,
    bg: new THREE.Color('#06080c'),
    fogDensity: 0.026,
    hemiSky: new THREE.Color('#2c4068'),
    hemiGround: new THREE.Color('#0b0806'),
    hemiInt: 0.42,
    dirColor: new THREE.Color('#7fa4e6'),
    dirInt: 1.1,
    pointInt: 52,
    exposure: 1.1,
    envInt: 0.11,
    dustOpacity: 0.5,
    poolOpacity: 0.24,
    bulbEmissive: 2.8,
  },
  daylight: {
    mix: 1,
    bg: new THREE.Color('#dfe0de'),
    fogDensity: 0.0042,
    hemiSky: new THREE.Color('#dde8f7'),
    hemiGround: new THREE.Color('#5f5244'),
    hemiInt: 0.6,
    dirColor: new THREE.Color('#ffefd6'),
    dirInt: 3.4,
    pointInt: 0,
    exposure: 1.04,
    envInt: 0.74,
    dustOpacity: 0.08,
    poolOpacity: 0.0,
    bulbEmissive: 0.25,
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
  };
}

/** Number of real point lights kept alive permanently (fixed → no shader recompiles). */
const POOL_SIZE = 8;
/** ~2700 K tungsten: warm but not saturated orange, so covers under lamps still read true. */
const LAMP_COLOR = '#ffc07e';
const LAMP_DISTANCE = 22;
const LAMP_DROP = 0.15;
const REASSIGN_INTERVAL = 0.25;
const REASSIGN_MOVE = 1.5;
const FADE_TIME = 0.15;
const HERO_INTENSITY = 1.2;
const SUN_DISTANCE = 38;

interface PoolSlot {
  light: THREE.PointLight;
  /** Lamp index currently lit by this slot (-1 = idle). */
  anchor: number;
  /** Lamp index to move to once faded out (-1 = none pending). */
  pending: number;
  /** 0..1 crossfade multiplier. */
  fade: number;
}

export class LightingRig {
  readonly hemi: THREE.HemisphereLight;
  readonly dir: THREE.DirectionalLight;
  /** The permanent dynamic lamp pool (always POOL_SIZE lights). */
  readonly points: THREE.PointLight[] = [];
  readonly heroLight: THREE.PointLight;
  private current: MoodParams;
  private target: MoodParams;
  private settling = true;

  private lamps: THREE.Vector3[];
  private slots: PoolSlot[] = [];
  private focus = new THREE.Vector3();
  private hasFocus = false;
  private lastAssignFocus = new THREE.Vector3(Infinity, Infinity, Infinity);
  private assignTimer = REASSIGN_INTERVAL;

  private shadowSpan = 0;

  private heroCur = 0;
  private heroTarget = 0;
  private heroPos = new THREE.Vector3();

  constructor(
    private scene: THREE.Scene,
    private renderer: THREE.WebGLRenderer,
    bounds: WorldBounds,
    lampPositions: THREE.Vector3[],
    mood: LightingMode,
  ) {
    this.current = cloneMood(MOODS[mood]);
    this.target = MOODS[mood];
    this.lamps = lampPositions.map((p) => p.clone().add(new THREE.Vector3(0, -LAMP_DROP, 0)));

    this.hemi = new THREE.HemisphereLight('#fff', '#222', 1);
    scene.add(this.hemi);

    // --- Sun / moon: one directional light along SUN_DIR, shadow fitted tightly to the room. ---
    this.dir = new THREE.DirectionalLight('#fff', 1);
    this.dir.castShadow = true;
    const minX = bounds.minX - ROOM_MARGIN;
    const maxX = bounds.maxX + ROOM_MARGIN;
    const minZ = bounds.minZ - ROOM_MARGIN;
    const maxZ = bounds.maxZ + ROOM_MARGIN;
    const center = new THREE.Vector3((minX + maxX) / 2, 0, (minZ + maxZ) / 2);
    this.dir.position.copy(center).addScaledVector(SUN_DIR, SUN_DISTANCE);
    this.dir.target.position.copy(center);
    this.fitShadowCamera(minX, maxX, minZ, maxZ, center);
    this.shadowSpan = Math.max(maxX - minX, maxZ - minZ);
    this.applyShadowMapSize(getQualityTier());
    this.dir.shadow.bias = -0.0003;
    this.dir.shadow.normalBias = 0.02;
    scene.add(this.dir);
    scene.add(this.dir.target);

    // --- Dynamic lamp pool: created once, re-anchored to the lamps nearest the focus. ---
    for (let i = 0; i < POOL_SIZE; i++) {
      const light = new THREE.PointLight(LAMP_COLOR, 0, LAMP_DISTANCE, 2);
      light.castShadow = false;
      light.position.set(center.x, -50, center.z);
      scene.add(light);
      this.points.push(light);
      this.slots.push({ light, anchor: -1, pending: -1, fade: 0 });
    }

    // --- Hero studio key light for a pulled-out book. ---
    this.heroLight = new THREE.PointLight('#fff6ea', 0, 3.0, 2);
    this.heroLight.castShadow = false;
    this.heroLight.position.set(center.x, -50, center.z);
    scene.add(this.heroLight);

    scene.fog = new THREE.FogExp2('#000', 0.02);
    scene.background = new THREE.Color('#000');

    // Seed the pool around the room centre so the first frame is already lit.
    this.focus.set(center.x, 1.2, center.z);
    this.assignPool(true);
    this.apply(this.current);
  }

  setMood(mode: LightingMode): void {
    this.target = MOODS[mode];
    this.settling = true;
  }

  /** Resize the sun/moon shadow map for a quality tier (re-allocated on the next shadow render). */
  setQuality(tier: QualityTier): void {
    if (this.applyShadowMapSize(tier)) this.renderer.shadowMap.needsUpdate = true;
  }

  private applyShadowMapSize(tier: QualityTier): boolean {
    const maxTex = this.renderer.capabilities.maxTextureSize || 2048;
    const wanted = this.shadowSpan > 40 ? 4096 : 2048;
    const size = Math.min(wanted, QUALITY_SETTINGS[tier].shadowMapSize, maxTex);
    if (this.dir.shadow.mapSize.x === size) return false;
    this.dir.shadow.mapSize.set(size, size);
    if (this.dir.shadow.map) {
      this.dir.shadow.map.dispose();
      this.dir.shadow.map = null;
    }
    return true;
  }

  /** Point the dynamic lamp pool at whatever the user is exploring. */
  setFocus(target: THREE.Vector3): void {
    this.focus.copy(target);
    this.hasFocus = true;
  }

  /** Place the hero key light beside a pulled-out book, or fade it out with `null`. */
  setHero(pose: HeroLightPose | null): void {
    if (!pose) {
      this.heroTarget = 0;
      return;
    }
    this.heroPos
      .copy(pose.pos)
      .addScaledVector(pose.cameraRight, 0.45)
      .addScaledVector(pose.cameraUp, 0.35)
      .addScaledVector(pose.towardCamera, 0.65);
    this.heroLight.position.copy(this.heroPos);
    this.heroTarget = HERO_INTENSITY;
  }

  /** True while a mood crossfade is still settling (used to invalidate on-demand shadows). */
  get isTransitioning(): boolean {
    return this.settling;
  }

  update(dt: number): void {
    const k = 1 - Math.exp(-dt * 2.4);
    const c = this.current;
    const t = this.target;
    if (this.settling) {
      c.bg.lerp(t.bg, k);
      c.hemiSky.lerp(t.hemiSky, k);
      c.hemiGround.lerp(t.hemiGround, k);
      c.dirColor.lerp(t.dirColor, k);
      c.mix += (t.mix - c.mix) * k;
      c.fogDensity += (t.fogDensity - c.fogDensity) * k;
      c.hemiInt += (t.hemiInt - c.hemiInt) * k;
      c.dirInt += (t.dirInt - c.dirInt) * k;
      c.pointInt += (t.pointInt - c.pointInt) * k;
      c.exposure += (t.exposure - c.exposure) * k;
      c.envInt += (t.envInt - c.envInt) * k;
      c.dustOpacity += (t.dustOpacity - c.dustOpacity) * k;
      c.poolOpacity += (t.poolOpacity - c.poolOpacity) * k;
      c.bulbEmissive += (t.bulbEmissive - c.bulbEmissive) * k;
      if (Math.abs(t.mix - c.mix) < 0.002) {
        // Snap the tail so we stop invalidating shadows / re-uploading uniforms.
        this.current = cloneMood(t);
        this.settling = false;
      }
    }

    // Lamp pool re-anchoring (throttled) + crossfades.
    this.assignTimer += dt;
    if (
      this.hasFocus &&
      (this.assignTimer >= REASSIGN_INTERVAL || this.focus.distanceTo(this.lastAssignFocus) > REASSIGN_MOVE)
    ) {
      this.assignPool(false);
    }
    const fadeStep = dt / FADE_TIME;
    for (const s of this.slots) {
      if (s.pending >= 0) {
        s.fade = Math.max(0, s.fade - fadeStep);
        if (s.fade <= 0) {
          s.anchor = s.pending;
          s.pending = -1;
          s.light.position.copy(this.lamps[s.anchor]);
        }
      } else if (s.anchor >= 0) {
        s.fade = Math.min(1, s.fade + fadeStep);
      } else {
        s.fade = Math.max(0, s.fade - fadeStep);
      }
    }

    // Hero light ramp.
    const hk = 1 - Math.exp(-dt * 6);
    this.heroCur += (this.heroTarget - this.heroCur) * hk;
    if (this.heroTarget === 0 && this.heroCur < 0.01) this.heroCur = 0;

    this.apply(this.current);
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
    return THREE.MathUtils.clamp(this.current.mix, 0, 1);
  }
  /** Clerestory window glow intensity for architectureBuilder. */
  get windowGlow(): number {
    // Evening glass keeps a faint moonlit glow (cool counterpoint to the tungsten pools).
    return THREE.MathUtils.lerp(0.9, 2.2, this.daylightMix);
  }

  /** Re-anchor the pool to the POOL_SIZE lamps nearest the focus. */
  private assignPool(immediate: boolean): void {
    this.assignTimer = 0;
    this.lastAssignFocus.copy(this.focus);
    const n = this.lamps.length;
    if (!n) return;

    const fx = this.focus.x;
    const fz = this.focus.z;
    const fy = this.focus.y;
    const scored: Array<{ i: number; d: number }> = new Array(n);
    for (let i = 0; i < n; i++) {
      const p = this.lamps[i];
      const dx = p.x - fx;
      const dz = p.z - fz;
      const dy = (p.y - fy) * 0.35;
      scored[i] = { i, d: dx * dx + dz * dz + dy * dy };
    }
    scored.sort((a, b) => a.d - b.d);
    const wanted = new Set<number>();
    for (let j = 0; j < Math.min(POOL_SIZE, n); j++) wanted.add(scored[j].i);

    // Keep slots already lighting (or heading to) a wanted lamp.
    const free: PoolSlot[] = [];
    for (const s of this.slots) {
      const dest = s.pending >= 0 ? s.pending : s.anchor;
      if (dest >= 0 && wanted.has(dest)) {
        wanted.delete(dest);
      } else {
        free.push(s);
      }
    }
    for (const idx of wanted) {
      const s = free.shift();
      if (!s) break;
      if (idx === s.anchor) {
        // Was fading away from this lamp; just fade back up.
        s.pending = -1;
      } else if (immediate || s.anchor < 0 || s.fade <= 0) {
        s.anchor = idx;
        s.pending = -1;
        s.light.position.copy(this.lamps[idx]);
        if (immediate) s.fade = 1;
      } else {
        s.pending = idx;
      }
    }
    // Leftover free slots (fewer lamps than slots) fade out to idle.
    for (const s of free) {
      s.pending = -1;
      s.anchor = -1;
    }
  }

  private fitShadowCamera(minX: number, maxX: number, minZ: number, maxZ: number, center: THREE.Vector3): void {
    const cam = this.dir.shadow.camera;
    cam.position.copy(this.dir.position);
    cam.lookAt(center);
    cam.updateMatrixWorld(true);
    const inv = cam.matrixWorldInverse;
    const topY = CEILING_Y_ROTUNDA;
    let lx = Infinity, hx = -Infinity, ly = Infinity, hy = -Infinity, lz = Infinity, hz = -Infinity;
    const v = new THREE.Vector3();
    for (const x of [minX, maxX]) {
      for (const y of [0, topY]) {
        for (const z of [minZ, maxZ]) {
          v.set(x, y, z).applyMatrix4(inv);
          lx = Math.min(lx, v.x); hx = Math.max(hx, v.x);
          ly = Math.min(ly, v.y); hy = Math.max(hy, v.y);
          lz = Math.min(lz, v.z); hz = Math.max(hz, v.z);
        }
      }
    }
    const pad = 0.5;
    cam.left = lx - pad;
    cam.right = hx + pad;
    cam.bottom = ly - pad;
    cam.top = hy + pad;
    // View space looks down -Z.
    cam.near = Math.max(0.1, -hz - pad);
    cam.far = -lz + pad;
    cam.updateProjectionMatrix();
  }

  private apply(m: MoodParams): void {
    (this.scene.background as THREE.Color).copy(m.bg);
    const fog = this.scene.fog as THREE.FogExp2 | null;
    if (fog) {
      fog.color.copy(m.bg);
      fog.density = m.fogDensity;
    }
    this.hemi.color.copy(m.hemiSky);
    this.hemi.groundColor.copy(m.hemiGround);
    this.hemi.intensity = m.hemiInt;
    this.dir.color.copy(m.dirColor);
    this.dir.intensity = m.dirInt;
    for (const s of this.slots) s.light.intensity = m.pointInt * s.fade;
    this.heroLight.intensity = this.heroCur;
    this.renderer.toneMappingExposure = m.exposure;
    this.scene.environmentIntensity = m.envInt;
    // Swap the reflection environment with the mood (both are mean-normalised, so only structure changes).
    const envs = getMoodEnvironments(this.renderer);
    if (envs && (this.scene.environment === envs.evening || this.scene.environment === envs.daylight)) {
      const want = m.mix > 0.5 ? envs.daylight : envs.evening;
      if (this.scene.environment !== want) this.scene.environment = want;
    }
  }

  dispose(): void {
    this.scene.remove(this.hemi, this.dir, this.dir.target, this.heroLight);
    for (const p of this.points) {
      this.scene.remove(p);
      p.dispose();
    }
    this.heroLight.dispose();
    this.hemi.dispose();
    this.dir.dispose();
  }
}
