import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import type { LibrariumAOPass } from './aoPass';

/**
 * HDR composite: multiplies the (bilaterally upsampled) GTAO term into the
 * linear image and, while a book is being inspected, applies a golden-angle
 * bokeh gather focused on the hero book. Both read the same resolved beauty
 * depth as the AO pass, so cut-away walls and dithered fades never smear in.
 *
 * Foreground→background leakage is suppressed by weighting each tap by its
 * own circle of confusion relative to the centre's (a sharp hero book never
 * bleeds into the melted shelves behind it), and bright taps are boosted a
 * little so lamp bulbs and brass glints open into soft discs.
 */
export class CompositePass extends Pass {
  private material: THREE.ShaderMaterial;
  private quad: FullScreenQuad;
  private ao: LibrariumAOPass;
  private camera: THREE.PerspectiveCamera;
  aoEnabled = true;
  dofTaps = 0;
  /** 0..1 ramp of the inspect DOF. */
  dofAmount = 0;
  /** Positive view distance (metres) to the focus plane. */
  focusDistance = 2;
  /** Dev aid: show the AO term only (window.__librarium.postfx.composite.debugAO = true). */
  debugAO = false;

  constructor(ao: LibrariumAOPass, camera: THREE.PerspectiveCamera) {
    super();
    this.ao = ao;
    this.camera = camera;
    this.material = new THREE.ShaderMaterial({
      name: 'LibrariumComposite',
      defines: { USE_AO: 1, DOF_TAPS: 0 },
      uniforms: {
        tDiffuse: { value: null },
        tAO: { value: null },
        tDepth: { value: null },
        aoTexel: { value: new THREE.Vector2(1, 1) },
        aoIntensity: { value: 0.95 },
        cameraNear: { value: 0.1 },
        cameraFar: { value: 400 },
        resolution: { value: new THREE.Vector2(1, 1) },
        dofAmount: { value: 0 },
        focusZ: { value: 2 },
        aperture: { value: 1.6 },
        maxBlur: { value: 12 },
        debugAO: { value: 0 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
      `,
      fragmentShader: /* glsl */ `
        #include <packing>
        uniform sampler2D tDiffuse;
        uniform sampler2D tAO;
        uniform highp sampler2D tDepth;
        uniform vec2 aoTexel;
        uniform float aoIntensity;
        uniform float cameraNear;
        uniform float cameraFar;
        uniform vec2 resolution;
        uniform float dofAmount;
        uniform float focusZ;
        uniform float aperture;
        uniform float maxBlur;
        uniform float debugAO;
        varying vec2 vUv;

        float sceneZ(vec2 uv) {
          return -perspectiveDepthToViewZ(textureLod(tDepth, uv, 0.0).x, cameraNear, cameraFar);
        }

        float lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
        // Non-finite HDR values (a bad shader upstream) must not poison the gather / grade.
        vec3 clean(vec3 c) { return any(isnan(c)) || any(isinf(c)) ? vec3(0.0) : min(c, vec3(6.0e4)); }

        // Depth-aware bilinear upsample of the (possibly half-res) AO buffer.
        float sampleAO(vec2 uv, float z) {
        #if USE_AO == 1
          vec2 p = uv / aoTexel - 0.5;
          vec2 f = fract(p);
          vec2 b = (floor(p) + 0.5) * aoTexel;
          vec2 s00 = textureLod(tAO, b, 0.0).rg;
          vec2 s10 = textureLod(tAO, b + vec2(aoTexel.x, 0.0), 0.0).rg;
          vec2 s01 = textureLod(tAO, b + vec2(0.0, aoTexel.y), 0.0).rg;
          vec2 s11 = textureLod(tAO, b + aoTexel, 0.0).rg;
          float tol = 0.02 + z * 0.03;
          vec4 w = vec4((1.0 - f.x) * (1.0 - f.y), f.x * (1.0 - f.y), (1.0 - f.x) * f.y, f.x * f.y);
          w *= vec4(
            exp(-abs(-s00.g - z) / tol), exp(-abs(-s10.g - z) / tol),
            exp(-abs(-s01.g - z) / tol), exp(-abs(-s11.g - z) / tol)) + 1e-4;
          float ao = dot(w, vec4(s00.r, s10.r, s01.r, s11.r)) / dot(w, vec4(1.0));
          return ao;
        #else
          return 1.0;
        #endif
        }

        vec3 applyAO(vec3 c, float ao) {
          // Emitters (bulbs, sunlit glass) are light sources, not receivers.
          float k = aoIntensity * (1.0 - smoothstep(1.5, 6.0, lum(c)));
          return c * mix(1.0, ao, k);
        }

        float coc(float z) {
          float c = (z - focusZ) / max(z, 1e-3);
          // Background melts away; foreground blurs a little less.
          c = c > 0.0 ? c : c * 0.6;
          return clamp(abs(c) * aperture, 0.0, 1.0) * dofAmount;
        }

        void main() {
          float zc = sceneZ(vUv);
          vec3 col = clean(textureLod(tDiffuse, vUv, 0.0).rgb);
          float ao0 = sampleAO(vUv, zc);
          if (debugAO > 0.5) { gl_FragColor = vec4(vec3(ao0 * 0.6), 1.0); return; }
          col = applyAO(col, ao0);

        #if DOF_TAPS > 0
          float cc = coc(zc);
          if (cc > 0.015) {
            vec3 acc = col;
            float wsum = 1.0;
            vec2 px = cc * maxBlur / resolution;
            for (int i = 1; i < DOF_TAPS; i++) {
              float fi = float(i);
              float r = sqrt((fi + 0.5) / float(DOF_TAPS));
              float th = fi * 2.39996323;
              vec2 uv = vUv + vec2(cos(th), sin(th)) * r * px;
              float zs = sceneZ(uv);
              float cs = coc(zs);
              // Taps nearer than the centre only count if they are themselves blurred enough to reach us.
              float w = zs >= zc - 0.08 ? 1.0 : smoothstep(r * 0.6, r, cs / max(cc, 1e-3));
              vec3 s = clean(textureLod(tDiffuse, uv, 0.0).rgb);
              s *= mix(1.0, textureLod(tAO, uv, 0.0).r, aoIntensity * 0.85);
              w *= 1.0 + 1.5 * smoothstep(0.9, 4.0, lum(s));
              acc += s * w;
              wsum += w;
            }
            col = acc / wsum;
          }
        #endif
          gl_FragColor = vec4(col, 1.0);
        }
      `,
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.material);
  }

  setSize(width: number, height: number): void {
    (this.material.uniforms.resolution.value as THREE.Vector2).set(width, height);
    // ~1.4% of frame height at full CoC — gentle, photographic.
    this.material.uniforms.maxBlur.value = Math.max(6, height * 0.014);
  }

  render(renderer: THREE.WebGLRenderer, write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget): void {
    const u = this.material.uniforms;
    const d = this.material.defines;
    // Defines only change with the quality tier (no recompile hitch when inspect starts).
    const useAo = this.aoEnabled ? 1 : 0;
    const taps = this.dofTaps;
    if (d.USE_AO !== useAo || d.DOF_TAPS !== taps) {
      d.USE_AO = useAo;
      d.DOF_TAPS = taps;
      this.material.needsUpdate = true;
    }
    u.tDiffuse.value = read.texture;
    u.tDepth.value = read.depthTexture;
    u.tAO.value = this.ao.aoTexture;
    (u.aoTexel.value as THREE.Vector2).copy(this.ao.texelSize);
    u.cameraNear.value = this.camera.near;
    u.cameraFar.value = this.camera.far;
    u.dofAmount.value = this.dofAmount;
    u.debugAO.value = this.debugAO ? 1 : 0;
    u.focusZ.value = this.focusDistance;
    renderer.setRenderTarget(this.renderToScreen ? null : write);
    this.quad.render(renderer);
  }

  dispose(): void {
    this.material.dispose();
    this.quad.dispose();
  }
}
