import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import { GTAOShader, generateMagicSquareNoise } from 'three/examples/jsm/shaders/GTAOShader.js';

/**
 * Ground-truth ambient occlusion computed from the *beauty pass* depth buffer.
 *
 * three's stock GTAOPass re-renders the whole scene with a MeshNormalMaterial
 * override. That would (a) double the draw calls and (b) ignore every
 * `onBeforeCompile` discard in this project — the envelope cut-away walls and
 * camera dither-fade would then occlude things the viewer can actually see.
 * Instead we read the depth the RenderPass just resolved out of the MSAA
 * HalfFloat target (so instanced books, custom shaders and cut-aways are all
 * exactly what's on screen), reconstruct normals from depth, and run the GTAO
 * kernel at `scale` × resolution followed by a 5×5 depth-aware blur that
 * cancels GTAO's 5×5 magic-square noise.
 *
 * The pass itself writes nothing to the composer buffers (needsSwap = false);
 * the composite pass reads `aoTexture` (R = AO, G = view Z for a bilateral
 * upsample) and multiplies it into the HDR image.
 */
export class LibrariumAOPass extends Pass {
  /** R = occlusion (1 = open), G = view-space Z of the AO texel. */
  get aoTexture(): THREE.Texture {
    return this.blurTarget.texture;
  }
  /** Depth texture captured from the read buffer this frame. */
  depthTexture: THREE.DepthTexture | null = null;

  private camera: THREE.PerspectiveCamera;
  private aoTarget: THREE.WebGLRenderTarget;
  private blurTarget: THREE.WebGLRenderTarget;
  private gtaoMaterial: THREE.ShaderMaterial;
  private blurMaterial: THREE.ShaderMaterial;
  private noise: THREE.DataTexture;
  private quad = new FullScreenQuad();
  private scale: number;
  private clearColor = new THREE.Color();

  constructor(camera: THREE.PerspectiveCamera, samples: number, scale: number) {
    super();
    this.camera = camera;
    this.scale = scale;
    this.needsSwap = false;
    const rtOpts: THREE.RenderTargetOptions = {
      type: THREE.HalfFloatType,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: false,
    };
    this.aoTarget = new THREE.WebGLRenderTarget(1, 1, rtOpts);
    this.blurTarget = new THREE.WebGLRenderTarget(1, 1, rtOpts);

    this.noise = generateMagicSquareNoise();
    this.noise.magFilter = THREE.NearestFilter;
    this.noise.minFilter = THREE.NearestFilter;

    this.gtaoMaterial = new THREE.ShaderMaterial({
      name: 'LibrariumGTAO',
      defines: {
        ...GTAOShader.defines,
        NORMAL_VECTOR_TYPE: 0, // reconstruct from depth
        DEPTH_SWIZZLING: 'x',
        SAMPLES: samples,
      },
      uniforms: THREE.UniformsUtils.clone(GTAOShader.uniforms),
      vertexShader: GTAOShader.vertexShader,
      fragmentShader: GTAOShader.fragmentShader,
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
    });
    const u = this.gtaoMaterial.uniforms;
    u.tNoise.value = this.noise;
    // Room scale is metres: half a metre catches cubby backs, under-book
    // contact, table-leg and rug-edge grounding without dirtying open walls.
    u.radius.value = 0.7;
    u.thickness.value = 0.8;
    u.distanceExponent.value = 1.8;
    u.distanceFallOff.value = 1.0;
    u.scale.value = 1.7;

    this.blurMaterial = new THREE.ShaderMaterial({
      name: 'LibrariumAOBlur',
      uniforms: {
        tAO: { value: this.aoTarget.texture },
        tDepth: { value: null },
        texel: { value: new THREE.Vector2() },
        cameraNear: { value: 0.1 },
        cameraFar: { value: 400 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
      `,
      fragmentShader: /* glsl */ `
        #include <packing>
        uniform sampler2D tAO;
        uniform highp sampler2D tDepth;
        uniform vec2 texel;
        uniform float cameraNear;
        uniform float cameraFar;
        varying vec2 vUv;
        float viewZ(vec2 uv) {
          return perspectiveDepthToViewZ(textureLod(tDepth, uv, 0.0).x, cameraNear, cameraFar);
        }
        void main() {
          float zc = viewZ(vUv);
          float tol = 0.02 + abs(zc) * 0.035;
          float sum = 0.0;
          float wsum = 0.0;
          for (int y = -2; y <= 2; y++) {
            for (int x = -2; x <= 2; x++) {
              vec2 uv = vUv + vec2(float(x), float(y)) * texel;
              float z = viewZ(uv);
              float a = textureLod(tAO, uv, 0.0).r;
              float w = exp(-abs(z - zc) / tol);
              sum += a * w;
              wsum += w;
            }
          }
          gl_FragColor = vec4(sum / max(wsum, 1e-4), zc, 0.0, 1.0);
        }
      `,
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
    });
  }

  setSamples(samples: number): void {
    if (this.gtaoMaterial.defines.SAMPLES !== samples) {
      this.gtaoMaterial.defines.SAMPLES = samples;
      this.gtaoMaterial.needsUpdate = true;
    }
  }

  setScale(scale: number, fullWidth: number, fullHeight: number): void {
    this.scale = scale;
    this.setSize(fullWidth, fullHeight);
  }

  /** Composer calls this with drawing-buffer pixels. */
  setSize(width: number, height: number): void {
    const w = Math.max(1, Math.round(width * this.scale));
    const h = Math.max(1, Math.round(height * this.scale));
    this.aoTarget.setSize(w, h);
    this.blurTarget.setSize(w, h);
    this.gtaoMaterial.uniforms.resolution.value.set(w, h);
    (this.blurMaterial.uniforms.texel.value as THREE.Vector2).set(1 / w, 1 / h);
  }

  get texelSize(): THREE.Vector2 {
    return this.blurMaterial.uniforms.texel.value as THREE.Vector2;
  }

  render(renderer: THREE.WebGLRenderer, _write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget): void {
    const depth = read.depthTexture;
    this.depthTexture = depth;
    if (!depth) return;
    const cam = this.camera;
    const g = this.gtaoMaterial.uniforms;
    g.tDepth.value = depth;
    g.cameraNear.value = cam.near;
    g.cameraFar.value = cam.far;
    g.cameraProjectionMatrix.value.copy(cam.projectionMatrix);
    g.cameraProjectionMatrixInverse.value.copy(cam.projectionMatrixInverse);
    const b = this.blurMaterial.uniforms;
    b.tDepth.value = depth;
    b.cameraNear.value = cam.near;
    b.cameraFar.value = cam.far;

    const prevAlpha = renderer.getClearAlpha();
    renderer.getClearColor(this.clearColor);
    const prevAuto = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setClearColor(0xffffff, 1);

    renderer.setRenderTarget(this.aoTarget);
    renderer.clear(true, false, false); // sky / background pixels are discarded → stay unoccluded
    this.quad.material = this.gtaoMaterial;
    this.quad.render(renderer);

    renderer.setRenderTarget(this.blurTarget);
    this.quad.material = this.blurMaterial;
    this.quad.render(renderer);

    renderer.setClearColor(this.clearColor, prevAlpha);
    renderer.autoClear = prevAuto;
  }

  dispose(): void {
    this.aoTarget.dispose();
    this.blurTarget.dispose();
    this.gtaoMaterial.dispose();
    this.blurMaterial.dispose();
    this.noise.dispose();
    this.quad.dispose();
  }
}
