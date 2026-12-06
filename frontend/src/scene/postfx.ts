import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { LightingMode } from '../types/library';

/**
 * Warm cinema vignette operating on the linear HDR buffer (before OutputPass
 * applies tone mapping + sRGB), so the falloff is graded like real lens
 * vignetting rather than a flat black overlay.
 */
const VignetteShader = {
  name: 'LibrariumVignette',
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    offset: { value: 0.35 },
    darkness: { value: 0.38 },
    tint: { value: new THREE.Color(1.0, 0.93, 0.84) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float offset;
    uniform float darkness;
    uniform vec3 tint;
    varying vec2 vUv;
    void main() {
      vec4 texel = texture2D(tDiffuse, vUv);
      // 0 at centre, 1 at the corners (elliptical, follows the frame).
      float d = length(vUv - 0.5) * 1.41421356;
      float v = smoothstep(offset, 1.08, d);
      v *= v * (3.0 - 2.0 * v);
      vec3 graded = texel.rgb * mix(vec3(1.0), tint, v * darkness);
      graded *= 1.0 - darkness * v;
      gl_FragColor = vec4(graded, texel.a);
    }
  `,
};

interface MoodFx {
  threshold: number;
  strength: number;
  vignette: number;
}

const FX: Record<LightingMode, MoodFx> = {
  evening: { threshold: 1.05, strength: 0.38, vignette: 0.38 },
  daylight: { threshold: 2.2, strength: 0.18, vignette: 0.18 },
};
const INSPECT_VIGNETTE = 0.55;
const BLOOM_RADIUS = 0.55;
const VIGNETTE_OFFSET = 0.35;

/**
 * HDR post-processing chain: RenderPass → selective HDR bloom → vignette →
 * OutputPass (NeutralToneMapping + sRGB). Rendered into a HalfFloat target
 * with MSAA so only genuinely >1.0 emitters (bulbs, sunlit windows, brass
 * glints) bloom while book covers keep their true colour.
 */
export class PostFX {
  readonly composer: EffectComposer;
  private renderPass: RenderPass;
  private bloom: UnrealBloomPass;
  private vignette: ShaderPass;
  private output: OutputPass;
  private target: THREE.WebGLRenderTarget;

  private mood: MoodFx;
  private cur: MoodFx;
  private inspectTarget = 0;
  private inspectCur = 0;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, mode: LightingMode) {
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    const samples = Math.min(4, renderer.capabilities.maxSamples || 0);
    this.target = new THREE.WebGLRenderTarget(Math.max(1, size.x), Math.max(1, size.y), {
      type: THREE.HalfFloatType,
      samples,
    });
    this.composer = new EffectComposer(renderer, this.target);

    this.mood = FX[mode];
    this.cur = { ...this.mood };

    this.renderPass = new RenderPass(scene, camera);
    this.bloom = new UnrealBloomPass(size.clone(), this.cur.strength, BLOOM_RADIUS, this.cur.threshold);
    this.vignette = new ShaderPass(VignetteShader);
    this.vignette.uniforms.offset.value = VIGNETTE_OFFSET;
    this.vignette.uniforms.darkness.value = this.cur.vignette;
    this.output = new OutputPass();

    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.bloom);
    this.composer.addPass(this.vignette);
    this.composer.addPass(this.output);
  }

  setMood(mode: LightingMode): void {
    this.mood = FX[mode];
  }

  /** Tighten the vignette to frame a pulled-out hero book. */
  setInspecting(on: boolean): void {
    this.inspectTarget = on ? 1 : 0;
  }

  /** CSS-pixel size + device pixel ratio. */
  setSize(width: number, height: number, pixelRatio: number): void {
    this.composer.setPixelRatio(pixelRatio);
    this.composer.setSize(width, height);
  }

  update(dt: number): void {
    const k = 1 - Math.exp(-dt * 2.4);
    const c = this.cur;
    const m = this.mood;
    c.threshold += (m.threshold - c.threshold) * k;
    c.strength += (m.strength - c.strength) * k;
    c.vignette += (m.vignette - c.vignette) * k;
    const ik = 1 - Math.exp(-dt * 3.2);
    this.inspectCur += (this.inspectTarget - this.inspectCur) * ik;

    this.bloom.threshold = c.threshold;
    this.bloom.strength = c.strength;
    this.bloom.radius = BLOOM_RADIUS;
    this.vignette.uniforms.darkness.value = THREE.MathUtils.lerp(c.vignette, INSPECT_VIGNETTE, this.inspectCur);
  }

  render(dt: number): void {
    this.composer.render(dt);
  }

  dispose(): void {
    this.renderPass.dispose();
    this.bloom.dispose();
    this.vignette.dispose();
    this.output.dispose();
    // Disposes renderTarget1 (our HalfFloat target), its clone renderTarget2 and the copy pass.
    this.composer.dispose();
    this.target.dispose();
  }
}
