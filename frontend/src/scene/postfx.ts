import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { LightingMode } from '../types/library';
import { LibrariumAOPass } from './fx/aoPass';
import { CompositePass } from './fx/compositePass';
import { cloneGrade, GradePass, lerpGrade, type GradeParams } from './fx/gradePass';
import { QUALITY_SETTINGS, type QualityTier } from './fx/quality';

interface MoodFx {
  threshold: number;
  strength: number;
}

const FX: Record<LightingMode, MoodFx> = {
  evening: { threshold: 1.25, strength: 0.28 },
  daylight: { threshold: 2.2, strength: 0.2 },
};

/**
 * Per-mood colour grade.
 * Evening: deep blue-black shadows against amber tungsten pools, firm contrast.
 * Daylight: crisp neutral-cool shade against warm sun, lighter touch.
 */
const GRADES: Record<LightingMode, GradeParams> = {
  evening: {
    shadowTint: new THREE.Color(0.84, 0.92, 1.18),
    highlightTint: new THREE.Color(1.05, 1.0, 0.92),
    lift: new THREE.Color(0.0, 0.0035, 0.009),
    contrast: 1.1,
    midSat: 0.06,
    vignette: 0.4,
    vignetteTint: new THREE.Color(0.9, 0.95, 1.06),
  },
  daylight: {
    shadowTint: new THREE.Color(0.93, 0.98, 1.07),
    highlightTint: new THREE.Color(1.035, 1.01, 0.955),
    lift: new THREE.Color(0.0, 0.001, 0.003),
    contrast: 1.06,
    midSat: 0.1,
    vignette: 0.2,
    vignetteTint: new THREE.Color(1.0, 0.97, 0.93),
  },
};
const INSPECT_VIGNETTE = 0.55;
const BLOOM_RADIUS = 0.42;
const VIGNETTE_OFFSET = 0.35;

/**
 * HDR post-processing chain, all in a HalfFloat MSAA target with a resolved
 * depth texture:
 *
 *   RenderPass → GTAO (from beauty depth, tier-scaled) → selective HDR bloom
 *   → composite (AO multiply + inspect bokeh) → grade (vignette, Neutral tone
 *   map, split-tone grade, sRGB, grain / CA) → screen.
 *
 * Only genuinely >1.0 emitters bloom, so book covers keep their true colour.
 */
/**
 * A single NaN / Inf pixel in the HDR buffer (e.g. a shader doing pow() of a
 * negative) gets smeared by the bloom mip chain into huge black rectangles.
 * Scrub non-finite values at the bloom's high-pass input so one bad fragment
 * stays one (black) pixel instead of blacking out the frame.
 */
function sanitizeBloomInput(bloom: UnrealBloomPass): void {
  const mat = bloom.materialHighPassFilter;
  const from = 'vec4 texel = texture2D( tDiffuse, vUv );';
  if (!mat.fragmentShader.includes(from)) return;
  mat.fragmentShader = mat.fragmentShader.replace(
    from,
    `vec4 texel = texture2D( tDiffuse, vUv );
      texel.rgb = any( isnan( texel.rgb ) ) || any( isinf( texel.rgb ) ) ? vec3( 0.0 ) : min( texel.rgb, vec3( 6.0e4 ) );`,
  );
  mat.needsUpdate = true;
}

export class PostFX {
  readonly composer: EffectComposer;
  private renderer: THREE.WebGLRenderer;
  private camera: THREE.PerspectiveCamera;
  private renderPass: RenderPass;
  private ao: LibrariumAOPass;
  private bloom: UnrealBloomPass;
  readonly composite: CompositePass;
  private grade: GradePass;
  private target: THREE.WebGLRenderTarget;

  private tier: QualityTier;
  private mood: MoodFx;
  private cur: MoodFx;
  private gradeTarget: GradeParams;
  private gradeCur: GradeParams;
  private gradeOut: GradeParams;
  private inspectTarget = 0;
  private inspectCur = 0;
  private focusWorld = new THREE.Vector3();
  private hasFocus = false;
  private tracking = false;
  private focusDist = 2;
  private tmp = new THREE.Vector3();
  private size = new THREE.Vector2(1, 1);

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    mode: LightingMode,
    tier: QualityTier = 'high',
  ) {
    this.renderer = renderer;
    this.camera = camera;
    this.tier = tier;
    const q = QUALITY_SETTINGS[tier];
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    this.size.copy(size);
    const w = Math.max(1, size.x);
    const h = Math.max(1, size.y);
    this.target = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      samples: this.msaaFor(tier),
      // Resolved from the MSAA buffer each frame; feeds GTAO and the bokeh.
      depthTexture: new THREE.DepthTexture(w, h),
    });
    this.composer = new EffectComposer(renderer, this.target);

    this.mood = FX[mode];
    this.cur = { ...this.mood };
    this.gradeTarget = GRADES[mode];
    this.gradeCur = cloneGrade(this.gradeTarget);
    this.gradeOut = cloneGrade(this.gradeTarget);

    this.renderPass = new RenderPass(scene, camera);
    this.ao = new LibrariumAOPass(camera, Math.max(4, q.aoSamples), q.aoScale);
    this.ao.enabled = q.ao;
    this.bloom = new UnrealBloomPass(size.clone(), this.cur.strength, BLOOM_RADIUS, this.cur.threshold);
    sanitizeBloomInput(this.bloom);
    this.composite = new CompositePass(this.ao, camera);
    this.composite.aoEnabled = q.ao;
    this.composite.dofTaps = q.dof ? q.dofTaps : 0;
    this.composite.enabled = q.ao || q.dof;
    this.grade = new GradePass();
    this.grade.vignetteOffset = VIGNETTE_OFFSET;
    this.grade.grain = q.grain;
    this.grade.chromatic = q.chromatic;
    this.grade.setGrade(this.gradeCur);

    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.ao);
    this.composer.addPass(this.bloom);
    this.composer.addPass(this.composite);
    this.composer.addPass(this.grade);
  }

  get quality(): QualityTier {
    return this.tier;
  }

  private msaaFor(tier: QualityTier): number {
    return Math.min(QUALITY_SETTINGS[tier].msaa, this.renderer.capabilities.maxSamples || 0);
  }

  /** Switch quality tier live (AO / bokeh / grain / CA / MSAA). */
  setQuality(tier: QualityTier): void {
    if (tier === this.tier) return;
    this.tier = tier;
    const q = QUALITY_SETTINGS[tier];
    this.ao.enabled = q.ao;
    if (q.ao) {
      this.ao.setSamples(q.aoSamples);
      this.ao.setScale(q.aoScale, this.size.x, this.size.y);
    }
    this.composite.aoEnabled = q.ao;
    this.composite.dofTaps = q.dof ? q.dofTaps : 0;
    this.composite.enabled = q.ao || q.dof;
    this.grade.grain = q.grain;
    this.grade.chromatic = q.chromatic;
    const samples = this.msaaFor(tier);
    for (const rt of [this.composer.renderTarget1, this.composer.renderTarget2]) {
      if (rt.samples !== samples) {
        rt.samples = samples;
        rt.dispose(); // re-allocated with the new sample count on next use
      }
    }
  }

  setMood(mode: LightingMode): void {
    this.mood = FX[mode];
    this.gradeTarget = GRADES[mode];
  }

  /**
   * Frame a pulled-out hero book: tighter vignette and (high/ultra) a gentle
   * bokeh focused at `focus` (world position of the book).
   */
  setInspecting(on: boolean, focus?: THREE.Vector3 | null): void {
    this.inspectTarget = on ? 1 : 0;
    // While off we keep the last focus so the bokeh eases out instead of snapping.
    this.tracking = on && !!focus;
    if (on && focus) {
      this.focusWorld.copy(focus);
      this.hasFocus = true;
    }
  }

  /** CSS-pixel size + device pixel ratio. */
  setSize(width: number, height: number, pixelRatio: number): void {
    this.composer.setPixelRatio(pixelRatio);
    this.composer.setSize(width, height);
    this.size.set(Math.max(1, Math.floor(width * pixelRatio)), Math.max(1, Math.floor(height * pixelRatio)));
  }

  update(dt: number): void {
    const k = 1 - Math.exp(-dt * 2.4);
    const c = this.cur;
    const m = this.mood;
    c.threshold += (m.threshold - c.threshold) * k;
    c.strength += (m.strength - c.strength) * k;
    lerpGrade(this.gradeCur, this.gradeTarget, k);
    const ik = 1 - Math.exp(-dt * 3.2);
    this.inspectCur += (this.inspectTarget - this.inspectCur) * ik;
    if (this.inspectTarget === 0 && this.inspectCur < 0.002) this.inspectCur = 0;

    this.bloom.threshold = c.threshold;
    this.bloom.strength = c.strength;
    this.bloom.radius = BLOOM_RADIUS;

    const out = this.gradeOut;
    lerpGrade(out, this.gradeCur, 1);
    out.vignette = THREE.MathUtils.lerp(this.gradeCur.vignette, INSPECT_VIGNETTE, this.inspectCur);
    this.grade.setGrade(out);
    this.grade.gradeAmount = 1 - 0.7 * this.inspectCur;

    // Bokeh focus: view-space distance to the hero book, eased so the pull-out reads as a rack focus.
    if (this.tracking) {
      this.camera.updateMatrixWorld();
      this.tmp.copy(this.focusWorld).applyMatrix4(this.camera.matrixWorldInverse);
      const target = Math.max(0.3, -this.tmp.z);
      this.focusDist += (target - this.focusDist) * (1 - Math.exp(-dt * 8));
    }
    this.composite.focusDistance = this.focusDist;
    this.composite.dofAmount = this.composite.dofTaps > 0 && this.hasFocus ? this.inspectCur : 0;
  }

  render(dt: number): void {
    this.composer.render(dt);
  }

  dispose(): void {
    this.renderPass.dispose();
    this.ao.dispose();
    this.bloom.dispose();
    this.composite.dispose();
    this.grade.dispose();
    // Disposes renderTarget1 (our HalfFloat target), its clone renderTarget2 and the copy pass.
    this.composer.dispose();
    this.target.dispose();
  }
}
