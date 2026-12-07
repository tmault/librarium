import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';

/** Per-mood grade, all lerped together by PostFX. */
export interface GradeParams {
  /** Multiplicative tint for the shadows (luma < ~0.3, display-referred). */
  shadowTint: THREE.Color;
  /** Multiplicative tint for the highlights (luma > ~0.5). */
  highlightTint: THREE.Color;
  /** Additive lift into the very darkest tones (cool blue-black floor instead of brown). */
  lift: THREE.Color;
  /** Luma contrast around 18% grey (1 = none). */
  contrast: number;
  /** Extra saturation in the mids, scaled down for already-saturated pixels. */
  midSat: number;
  vignette: number;
  vignetteTint: THREE.Color;
}

export function cloneGrade(g: GradeParams): GradeParams {
  return {
    ...g,
    shadowTint: g.shadowTint.clone(),
    highlightTint: g.highlightTint.clone(),
    lift: g.lift.clone(),
    vignetteTint: g.vignetteTint.clone(),
  };
}

export function lerpGrade(cur: GradeParams, to: GradeParams, k: number): void {
  cur.shadowTint.lerp(to.shadowTint, k);
  cur.highlightTint.lerp(to.highlightTint, k);
  cur.lift.lerp(to.lift, k);
  cur.vignetteTint.lerp(to.vignetteTint, k);
  cur.contrast += (to.contrast - cur.contrast) * k;
  cur.midSat += (to.midSat - cur.midSat) * k;
  cur.vignette += (to.vignette - cur.vignette) * k;
}

/**
 * Final display pass — replaces OutputPass:
 *   radial chromatic aberration (ultra) → lens vignette (linear HDR) →
 *   exposure + Neutral tone mapping → split-tone / contrast / mid-saturation
 *   grade (display-referred, luma-preserving so cover art reads true) →
 *   sRGB encode → film grain + ½-LSB triangular dither (kills banding in the
 *   dark evening gradients).
 */
export class GradePass extends Pass {
  private material: THREE.ShaderMaterial;
  private quad: FullScreenQuad;
  grain = 0;
  chromatic = 0;
  /** 0 = ungraded (neutral tone map only), 1 = full mood grade. */
  gradeAmount = 1;
  private time = 0;

  constructor() {
    super();
    this.material = new THREE.ShaderMaterial({
      name: 'LibrariumGrade',
      defines: { USE_CA: 0 },
      uniforms: {
        tDiffuse: { value: null },
        toneMappingExposure: { value: 1 },
        shadowTint: { value: new THREE.Color(1, 1, 1) },
        highlightTint: { value: new THREE.Color(1, 1, 1) },
        lift: { value: new THREE.Color(0, 0, 0) },
        contrast: { value: 1 },
        midSat: { value: 0 },
        vignette: { value: 0.3 },
        vignetteOffset: { value: 0.35 },
        vignetteTint: { value: new THREE.Color(1, 0.93, 0.84) },
        grain: { value: 0 },
        gradeAmount: { value: 1 },
        chromatic: { value: 0 },
        time: { value: 0 },
        resolution: { value: new THREE.Vector2(1, 1) },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform vec3 shadowTint;
        uniform vec3 highlightTint;
        uniform vec3 lift;
        uniform float contrast;
        uniform float midSat;
        uniform float vignette;
        uniform float vignetteOffset;
        uniform vec3 vignetteTint;
        uniform float grain;
        uniform float gradeAmount;
        uniform float chromatic;
        uniform float time;
        uniform vec2 resolution;
        varying vec2 vUv;

        // colorspace_pars_fragment (sRGBTransferOETF) is already in the ShaderMaterial prefix;
        // tone-mapping helpers are not, because toneMapped = false.
        #include <tonemapping_pars_fragment>

        float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

        float hash(vec3 p) {
          p = fract(p * vec3(443.897, 441.423, 437.195));
          p += dot(p, p.yzx + 19.19);
          return fract((p.x + p.y) * p.z);
        }

        void main() {
          vec2 d = vUv - 0.5;
        #if USE_CA == 1
          vec2 ca = d * dot(d, d) * chromatic * 4.0;
          vec3 hdr = vec3(
            texture2D(tDiffuse, vUv - ca).r,
            texture2D(tDiffuse, vUv).g,
            texture2D(tDiffuse, vUv + ca).b);
        #else
          vec3 hdr = texture2D(tDiffuse, vUv).rgb;
        #endif
          hdr = any(isnan(hdr)) || any(isinf(hdr)) ? vec3(0.0) : hdr;

          // Lens vignette on linear light: elliptical, warm-tinted falloff.
          float r = length(d) * 1.41421356;
          float v = smoothstep(vignetteOffset, 1.08, r);
          v *= v * (3.0 - 2.0 * v);
          hdr *= mix(vec3(1.0), vignetteTint, v * vignette);
          hdr *= 1.0 - vignette * v;

          vec3 c = NeutralToneMapping(hdr); // applies toneMappingExposure
          vec3 ungraded = c;

          // --- Grade (display-referred linear 0..1) ---
          float l = luma(c);
          // Contrast around mid grey, on luma only (hue / saturation of covers untouched).
          float lc = 0.18 * pow(max(l, 1e-5) / 0.18, contrast);
          lc = mix(lc, l, smoothstep(0.75, 1.0, l)); // keep the shoulder soft
          c *= lc / max(l, 1e-5);
          l = lc;
          // Split-tone: cool shadows, warm highlights; mids stay neutral.
          float ws = 1.0 - smoothstep(0.0, 0.3, l);
          float wh = smoothstep(0.42, 0.95, l);
          vec3 tint = mix(vec3(1.0), shadowTint, ws) * mix(vec3(1.0), highlightTint, wh);
          // Preserve luma so the split-tone shifts hue, not exposure.
          vec3 tinted = c * tint;
          c = tinted * (l / max(luma(tinted), 1e-5));
          c += lift * ws * ws;
          // Mid-tone saturation, protecting already-rich colours (cover art).
          float mx = max(c.r, max(c.g, c.b));
          float mn = min(c.r, min(c.g, c.b));
          float sat = (mx - mn) / max(mx, 1e-5);
          float wm = smoothstep(0.02, 0.2, l) * (1.0 - smoothstep(0.55, 0.9, l));
          c = max(mix(vec3(l), c, 1.0 + midSat * wm * (1.0 - sat)), 0.0);
          // Inspecting a book eases toward a neutral studio grade so its cover reads true.
          c = mix(ungraded, c, gradeAmount);

          vec4 outc = sRGBTransferOETF(vec4(clamp(c, 0.0, 1.0), 1.0));

          // Film grain (luma-shaped, stronger in shadows/mids) + triangular dither.
          vec2 fc = gl_FragCoord.xy;
          float t = fract(time * 0.61803);
          float n1 = hash(vec3(fc, t * 97.0));
          float n2 = hash(vec3(fc + 17.0, t * 131.0 + 3.0));
          float tri = (n1 + n2 - 1.0);
          float g = grain * (1.0 - 0.7 * smoothstep(0.2, 0.9, l));
          outc.rgb += tri * (g + 0.5 / 255.0);

          gl_FragColor = vec4(outc.rgb, 1.0);
        }
      `,
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.quad = new FullScreenQuad(this.material);
  }

  setGrade(g: GradeParams): void {
    const u = this.material.uniforms;
    (u.shadowTint.value as THREE.Color).copy(g.shadowTint);
    (u.highlightTint.value as THREE.Color).copy(g.highlightTint);
    (u.lift.value as THREE.Color).copy(g.lift);
    (u.vignetteTint.value as THREE.Color).copy(g.vignetteTint);
    u.contrast.value = g.contrast;
    u.midSat.value = g.midSat;
    u.vignette.value = g.vignette;
  }

  set vignetteOffset(v: number) {
    this.material.uniforms.vignetteOffset.value = v;
  }

  setSize(width: number, height: number): void {
    (this.material.uniforms.resolution.value as THREE.Vector2).set(width, height);
  }

  render(renderer: THREE.WebGLRenderer, write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget, dt: number): void {
    this.time += dt || 0.016;
    const u = this.material.uniforms;
    const ca = this.chromatic > 0 ? 1 : 0;
    if (this.material.defines.USE_CA !== ca) {
      this.material.defines.USE_CA = ca;
      this.material.needsUpdate = true;
    }
    u.tDiffuse.value = read.texture;
    u.toneMappingExposure.value = renderer.toneMappingExposure;
    u.grain.value = this.grain;
    u.gradeAmount.value = this.gradeAmount;
    u.chromatic.value = this.chromatic;
    u.time.value = this.time;
    renderer.setRenderTarget(this.renderToScreen ? null : write);
    this.quad.render(renderer);
  }

  dispose(): void {
    this.material.dispose();
    this.quad.dispose();
  }
}
