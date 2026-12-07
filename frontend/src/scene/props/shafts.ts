import * as THREE from 'three';
import { SUN_DIR } from '../sceneConstants';
import type { WindowInfo } from './windows';

/**
 * Volumetric daylight shafts: merged, soft-edged additive prisms streaming
 * from sun-facing windows (and the rotunda oculus) along −SUN_DIR. Opacity is
 * driven by the lighting rig's daylight mix, so they vanish in the evening
 * (or, for the oculus, fade to a faint cool moonbeam).
 */

const VERT = /* glsl */ `
attribute vec2 shaftUv;
varying vec2 vS;
varying vec3 vN;
varying vec3 vW;
void main() {
  vS = shaftUv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vW = wp.xyz;
  vN = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const FRAG = /* glsl */ `
uniform float uOpacity;
uniform float uTime;
uniform vec3 uColor;
varying vec2 vS;
varying vec3 vN;
varying vec3 vW;
void main() {
  // Every pow() base is clamped to >= 0 and the normal is guarded: sin(pi) is slightly
  // negative in float32 and a degenerate quad has a zero normal, either of which yields NaN.
  vec3 V = normalize(cameraPosition - vW);
  vec3 N = dot(vN, vN) > 1e-10 ? normalize(vN) : V;
  float edge = pow(max(sin(3.14159265 * clamp(vS.x, 0.0, 1.0)), 0.0), 1.6);
  float sy = clamp(vS.y, 0.0, 1.0);
  float along = pow(1.0 - sy, 1.25) * smoothstep(0.0, 0.05, sy);
  float fres = pow(clamp(abs(dot(N, V)), 0.0, 1.0), 1.4);
  float dust = 0.74 + 0.26 * sin(dot(vW, vec3(1.3, 2.1, 0.9)) * 2.2 + uTime * 0.45)
                     * sin(dot(vW, vec3(-0.7, 1.7, 1.9)) * 3.1 - uTime * 0.31);
  float nearFade = smoothstep(0.6, 4.0, distance(cameraPosition, vW));
  float a = uOpacity * edge * along * fres * dust * nearFade;
  a = clamp(a, 0.0, 1.0);
  gl_FragColor = vec4(uColor * a, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export interface ShaftSource {
  /** Ring of world-space points outlining the aperture (≥ 3, ordered). */
  outline: THREE.Vector3[];
  /** Max travel distance along the light direction. */
  maxLength: number;
  /** Override the light direction (unit, pointing down into the room); defaults to −SUN_DIR. */
  dir?: THREE.Vector3;
  /** Far-end widening factor (default 1.18). */
  spread?: number;
}

export interface LightShaftOptions {
  dayColor?: THREE.ColorRepresentation;
  nightColor?: THREE.ColorRepresentation;
  /** Peak opacity in daylight (default 0.09) and in the evening (default 0 = hidden). */
  dayOpacity?: number;
  nightOpacity?: number;
}

export function windowShaftSource(w: WindowInfo, clipLength: (p: THREE.Vector3, d: THREE.Vector3) => number): ShaftSource | null {
  const L = SUN_DIR.clone().negate();
  if (w.inward.dot(L) < 0.2) return null;
  const len = clipLength(w.center, L);
  if (len < 1) return null;
  return { outline: w.corners, maxLength: len };
}

export class LightShafts {
  readonly mesh: THREE.Mesh | null = null;
  private mat: THREE.ShaderMaterial;
  private dayColor: THREE.Color;
  private nightColor: THREE.Color;
  private dayOpacity: number;
  private nightOpacity: number;

  constructor(sources: ShaftSource[], opts: LightShaftOptions = {}) {
    this.dayColor = new THREE.Color(opts.dayColor ?? '#fff0d2').multiplyScalar(1.15);
    this.nightColor = new THREE.Color(opts.nightColor ?? '#9db2ff');
    this.dayOpacity = opts.dayOpacity ?? 0.09;
    this.nightOpacity = opts.nightOpacity ?? 0;
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        uOpacity: { value: 0 },
        uTime: { value: 0 },
        uColor: { value: this.dayColor.clone() },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      fog: false,
      toneMapped: false,
    });

    const sunL = SUN_DIR.clone().negate();
    const pos: number[] = [];
    const nrm: number[] = [];
    const suv: number[] = [];
    for (const s of sources) {
      const L = s.dir ?? sunL;
      const spread = s.spread ?? 1.18;
      const n = s.outline.length;
      const centroid = new THREE.Vector3();
      for (const p of s.outline) centroid.add(p);
      centroid.multiplyScalar(1 / n);
      // Travel until the aperture centre reaches the floor (or the clip length).
      const toFloor = L.y < -1e-3 ? centroid.y / -L.y : s.maxLength;
      const len = Math.min(s.maxLength, toFloor * 1.04);
      const far = s.outline.map((p) =>
        p.clone().sub(centroid).multiplyScalar(spread).add(centroid).addScaledVector(L, len),
      );
      for (let i = 0; i < n; i++) {
        const a0 = s.outline[i];
        const a1 = s.outline[(i + 1) % n];
        const b0 = far[i];
        const b1 = far[(i + 1) % n];
        const fn = new THREE.Vector3().subVectors(a1, a0).cross(new THREE.Vector3().subVectors(b0, a0));
        if (fn.lengthSq() < 1e-12) continue;
        fn.normalize();
        const quad: Array<[THREE.Vector3, number, number]> = [
          [a0, 0, 0], [a1, 1, 0], [b1, 1, 1],
          [a0, 0, 0], [b1, 1, 1], [b0, 0, 1],
        ];
        for (const [p, u, v] of quad) {
          pos.push(p.x, p.y, p.z);
          nrm.push(fn.x, fn.y, fn.z);
          suv.push(u, v);
        }
      }
    }
    if (pos.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
      geo.setAttribute('shaftUv', new THREE.Float32BufferAttribute(suv, 2));
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, this.mat);
      mesh.name = 'light-shafts';
      mesh.renderOrder = 5;
      mesh.frustumCulled = true;
      mesh.visible = false;
      this.mesh = mesh;
    }
  }

  update(time: number, daylightMix: number): void {
    const o = this.dayOpacity * daylightMix + this.nightOpacity * (1 - daylightMix);
    this.mat.uniforms.uColor.value.lerpColors(this.nightColor, this.dayColor, daylightMix);
    this.mat.uniforms.uOpacity.value = o;
    this.mat.uniforms.uTime.value = time;
    if (this.mesh) this.mesh.visible = o > 0.002;
  }

  dispose(): void {
    this.mesh?.geometry.dispose();
    this.mat.dispose();
  }
}

/** Octagonal outline for a circular aperture (rotunda oculus) facing down. */
export function circularOutline(cx: number, y: number, cz: number, radius: number, sides = 8): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    out.push(new THREE.Vector3(cx + Math.cos(a) * radius, y, cz + Math.sin(a) * radius));
  }
  return out;
}
