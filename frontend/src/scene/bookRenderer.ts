import * as THREE from 'three';
import type { BookSummary, LibraryPayload, LightingMode } from '../types/library';
import type { BookPlacement } from './layoutEngine';
import { createSpineAtlas, spineTileUv, SPINE_BATCH } from './spineAtlas';

/**
 * The 60 FPS book engine: one InstancedMesh per cover-atlas batch (~7 draw
 * calls for the whole library). A MeshStandardMaterial.onBeforeCompile hook
 * maps each instance's faces to its cover atlas tile, typographic spine atlas
 * tile, cloth back cover, or cream page block, and animates hover / highlight
 * state entirely on the GPU.
 */

const TRANSITION_TIME = 0.55;
/** three.js clamps this to the GPU's real limit (renderer.capabilities.getMaxAnisotropy()). */
const MAX_ANISOTROPY = 16;
/** Inset each cover atlas tile by 1.5% so mip filtering never bleeds neighbours. */
const COVER_INSET = 0.015;
const COVER_LIFT: Record<LightingMode, number> = { evening: 0.09, daylight: 0.0 };

interface BookRecord {
  book: BookSummary;
  batchIndex: number;
  slot: number;
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  scale: THREE.Vector3;
  outward: THREE.Vector3;
  fromPos: THREE.Vector3;
  fromQuat: THREE.Quaternion;
  fromScale: THREE.Vector3;
  fromOutward: THREE.Vector3;
  toPos: THREE.Vector3;
  toQuat: THREE.Quaternion;
  toScale: THREE.Vector3;
  toOutward: THREE.Vector3;
  hover: number;
  hoverTarget: number;
  hidden: number;
  hiddenTarget: number;
}

interface Batch {
  mesh: THREE.InstancedMesh;
  material: THREE.MeshStandardMaterial;
  books: BookSummary[];
  spineTex: THREE.CanvasTexture;
  stateAttr: THREE.InstancedBufferAttribute;
  outwardAttr: THREE.InstancedBufferAttribute;
  stateArr: Float32Array;
  outwardArr: Float32Array;
}

export interface BookHit {
  book: BookSummary;
  point: THREE.Vector3;
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

const VERT_PARS = /* glsl */ `
attribute vec4 aCoverUv;
attribute vec4 aSpineUv;
attribute vec3 aBookColor;
attribute vec3 aState;
attribute vec3 aOutward;
varying vec2 vCoverUv;
varying vec2 vSpineUv;
varying vec3 vBookColor;
varying vec3 vState;
varying vec3 vFaceNormal;
varying vec2 vFaceUv;
`;

const VERT_BODY = /* glsl */ `
#include <begin_vertex>
vFaceNormal = normal;
vFaceUv = uv;
vCoverUv = aCoverUv.xy + uv * aCoverUv.zw;
vSpineUv = aSpineUv.xy + uv * aSpineUv.zw;
vBookColor = aBookColor;
vState = aState;
transformed *= (1.0 - aState.z);
`;

const VERT_PROJECT = /* glsl */ `
vec4 mvPosition = vec4( transformed, 1.0 );
#ifdef USE_INSTANCING
	mvPosition = instanceMatrix * mvPosition;
#endif
float slideAmt = aState.x * 0.10 + step(1.5, aState.y) * 0.06;
mvPosition.xyz += aOutward * slideAmt;
mvPosition.y += aState.x * 0.02;
mvPosition = modelViewMatrix * mvPosition;
gl_Position = projectionMatrix * mvPosition;
`;

const FRAG_PARS = /* glsl */ `
uniform sampler2D uCoverAtlas;
uniform sampler2D uSpineAtlas;
uniform float uTime;
uniform float uCoverLift;
varying vec2 vCoverUv;
varying vec2 vSpineUv;
varying vec3 vBookColor;
varying vec3 vState;
varying vec3 vFaceNormal;
varying vec2 vFaceUv;
float bookHash(vec2 p) {
	return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}
`;

const FRAG_MAP = /* glsl */ `
vec3 faceN = normalize(vFaceNormal);
vec3 bookCoverLift = vec3(0.0);
float bookGilt = 0.0;
if (faceN.z > 0.5) {
	// Front cover: real atlas tile (+ evening self-illumination lift).
	vec3 coverTex = texture2D(uCoverAtlas, vCoverUv).rgb;
	diffuseColor.rgb *= coverTex;
	bookCoverLift = coverTex * uCoverLift;
} else if (faceN.x < -0.5) {
	// Spine: typographic atlas tile with fake shelf-recess AO — darker under
	// the overhanging shelf above (top) and along the shelf contact line.
	float ao = mix(0.68, 1.0, 1.0 - smoothstep(0.84, 1.0, vFaceUv.y))
		* mix(0.84, 1.0, smoothstep(0.0, 0.06, vFaceUv.y));
	vec3 spineTex = texture2D(uSpineAtlas, vSpineUv).rgb;
	// Gilt foil rules (#d8b25a, linear ≈ 0.69/0.44/0.10) catch the light:
	// a tight colour key drives metalness / gloss below.
	bookGilt = 1.0 - smoothstep(0.05, 0.11, distance(spineTex, vec3(0.69, 0.44, 0.10)));
	diffuseColor.rgb *= spineTex * ao;
} else if (faceN.z < -0.5) {
	// Back cover: woven cloth in the book's dominant color.
	float cloth = bookHash(floor(vFaceUv * 180.0));
	diffuseColor.rgb *= vBookColor * (0.60 + 0.22 * cloth);
} else {
	// Page block: warm cream with fine stacked-paper lines.
	float coord = abs(faceN.y) > 0.5 ? vFaceUv.y : vFaceUv.x;
	float lines = smoothstep(0.35, 0.65, fract(coord * 46.0));
	float speck = bookHash(floor(vFaceUv * 220.0));
	diffuseColor.rgb *= vec3(0.925, 0.894, 0.827) * (0.84 + 0.13 * lines + 0.05 * speck);
	// Top page edges sit deep in the cubby shadow.
	if (faceN.y > 0.5) diffuseColor.rgb *= 0.58;
}
`;

const FRAG_STATE = /* glsl */ `
outgoingLight += bookCoverLift;
float hstate = vState.y;
if (hstate < 0.5) {
	float gray = dot(outgoingLight, vec3(0.299, 0.587, 0.114));
	outgoingLight = mix(outgoingLight, vec3(gray), 0.65) * 0.28;
} else if (hstate > 1.5) {
	outgoingLight = outgoingLight * 1.1 + vec3(0.95, 0.68, 0.28) * (0.09 + 0.04 * sin(uTime * 2.2));
}
vec3 bookN = normalize(vNormal);
vec3 bookV = normalize(vViewPosition);
float rim = pow(1.0 - clamp(dot(bookN, bookV), 0.0, 1.0), 2.6);
outgoingLight += vec3(1.0, 0.78, 0.4) * rim * vState.x * 0.85;
#include <opaque_fragment>
`;

/** Load one backend cover atlas; falls back to a typographic canvas on error. */
export async function loadCoverAtlas(index: number, version: string): Promise<THREE.Texture> {
  const loader = new THREE.TextureLoader();
  try {
    const tex = await loader.loadAsync(`/api/atlases/${index}?v=${encodeURIComponent(version)}`);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = MAX_ANISOTROPY;
    return tex;
  } catch {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#6b563e';
      ctx.fillRect(0, 0, 64, 64);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }
}

export class BookRenderer {
  readonly meshes: THREE.InstancedMesh[] = [];
  private batches: Batch[] = [];
  private records = new Map<number, BookRecord>();
  private scene: THREE.Scene;
  private timeUniform = { value: 0 };
  private coverLiftUniform = { value: COVER_LIFT.evening };
  private animT = 1;
  private transitioning = false;
  private stateDirty = false;
  private matrixDirty = false;
  private activeStates = new Set<number>();
  private tmpMat = new THREE.Matrix4();
  private tmpScale = new THREE.Vector3();

  constructor(scene: THREE.Scene, payload: LibraryPayload, coverTextures: Map<number, THREE.Texture>) {
    this.scene = scene;
    const atlas = payload.meta.atlas;
    const byAtlas = new Map<number, BookSummary[]>();
    for (const book of payload.books) {
      const idx = Math.min(Math.max(0, book.atlasIndex ?? 0), Math.max(0, atlas.count - 1));
      const arr = byAtlas.get(idx) ?? [];
      arr.push(book);
      byAtlas.set(idx, arr);
    }

    for (const [atlasIndex, books] of byAtlas) {
      // Split into ≤256-book batches so spine atlases stay 2048×2048.
      for (let start = 0; start < books.length; start += SPINE_BATCH) {
        const chunk = books.slice(start, start + SPINE_BATCH);
        this.buildBatch(atlasIndex, chunk, coverTextures.get(atlasIndex), atlas.cols, atlas.rows);
      }
    }
  }

  private buildBatch(
    atlasIndex: number,
    books: BookSummary[],
    coverTex: THREE.Texture | undefined,
    cols: number,
    rows: number,
  ): void {
    const count = books.length;
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const coverUv = new Float32Array(count * 4);
    const spineUv = new Float32Array(count * 4);
    const bookColor = new Float32Array(count * 3);
    const stateArr = new Float32Array(count * 3);
    const outwardArr = new Float32Array(count * 3);
    const color = new THREE.Color();

    books.forEach((book, slot) => {
      const tileU = 1 / Math.max(1, cols);
      const tileV = 1 / Math.max(1, rows);
      const cu = {
        uOffset: (book.atlasCol ?? 0) * tileU + tileU * COVER_INSET,
        vOffset: 1 - ((book.atlasRow ?? 0) + 1) * tileV + tileV * COVER_INSET,
        uScale: tileU * (1 - 2 * COVER_INSET),
        vScale: tileV * (1 - 2 * COVER_INSET),
      };
      coverUv.set([cu.uOffset, cu.vOffset, cu.uScale, cu.vScale], slot * 4);
      const su = spineTileUv(slot);
      spineUv.set([su.uOffset, su.vOffset, su.uScale, su.vScale], slot * 4);
      color.set(book.color?.primary ?? '#6b563e');
      bookColor.set([color.r, color.g, color.b], slot * 3);
      stateArr.set([0, 1, 0], slot * 3);
      outwardArr.set([0, 0, 1], slot * 3);
    });

    geometry.setAttribute('aCoverUv', new THREE.InstancedBufferAttribute(coverUv, 4));
    geometry.setAttribute('aSpineUv', new THREE.InstancedBufferAttribute(spineUv, 4));
    geometry.setAttribute('aBookColor', new THREE.InstancedBufferAttribute(bookColor, 3));
    const stateAttr = new THREE.InstancedBufferAttribute(stateArr, 3);
    stateAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('aState', stateAttr);
    const outwardAttr = new THREE.InstancedBufferAttribute(outwardArr, 3);
    outwardAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('aOutward', outwardAttr);

    const spineTex = createSpineAtlas(books);
    const material = new THREE.MeshStandardMaterial({ roughness: 0.62, metalness: 0.02 });
    const fallbackCover = coverTex ?? spineTex;
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uCoverAtlas = { value: fallbackCover };
      shader.uniforms.uSpineAtlas = { value: spineTex };
      shader.uniforms.uTime = this.timeUniform;
      shader.uniforms.uCoverLift = this.coverLiftUniform;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\n' + VERT_PARS)
        .replace('#include <begin_vertex>', VERT_BODY)
        .replace('#include <project_vertex>', VERT_PROJECT);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\n' + FRAG_PARS)
        .replace('#include <map_fragment>', FRAG_MAP)
        .replace(
          '#include <roughnessmap_fragment>',
          '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.3, bookGilt);',
        )
        .replace(
          '#include <metalnessmap_fragment>',
          '#include <metalnessmap_fragment>\nmetalnessFactor = mix(metalnessFactor, 0.7, bookGilt);',
        )
        .replace('#include <opaque_fragment>', FRAG_STATE);
    };
    material.customProgramCacheKey = () => 'librarium-book-v3';

    const mesh = new THREE.InstancedMesh(geometry, material, count);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.name = `books-atlas-${atlasIndex}-${this.batches.length}`;
    this.scene.add(mesh);
    this.meshes.push(mesh);

    const batchIndex = this.batches.length;
    const batch: Batch = {
      mesh, material, books, spineTex, stateAttr, outwardAttr, stateArr, outwardArr,
    };
    this.batches.push(batch);

    books.forEach((book, slot) => {
      const rec: BookRecord = {
        book,
        batchIndex,
        slot,
        pos: new THREE.Vector3(),
        quat: new THREE.Quaternion(),
        scale: new THREE.Vector3(0.15, 0.24, 0.035),
        outward: new THREE.Vector3(0, 0, 1),
        fromPos: new THREE.Vector3(),
        fromQuat: new THREE.Quaternion(),
        fromScale: new THREE.Vector3(),
        fromOutward: new THREE.Vector3(),
        toPos: new THREE.Vector3(),
        toQuat: new THREE.Quaternion(),
        toScale: new THREE.Vector3(),
        toOutward: new THREE.Vector3(),
        hover: 0,
        hoverTarget: 0,
        hidden: 0,
        hiddenTarget: 0,
      };
      this.records.set(book.id, rec);
      this.writeMatrix(rec);
    });
    mesh.instanceMatrix.needsUpdate = true;
  }

  private writeMatrix(rec: BookRecord): void {
    const batch = this.batches[rec.batchIndex];
    this.tmpScale.copy(rec.scale).multiplyScalar(Math.max(0.0001, 1 - rec.hidden));
    this.tmpMat.compose(rec.pos, rec.quat, this.tmpScale);
    batch.mesh.setMatrixAt(rec.slot, this.tmpMat);
    batch.outwardArr.set([rec.outward.x, rec.outward.y, rec.outward.z], rec.slot * 3);
  }

  /** Retarget every book to a new layout; animate with ease-out cubic. */
  setPlacements(placements: Map<number, BookPlacement>, animate: boolean): void {
    for (const rec of this.records.values()) {
      const p = placements.get(rec.book.id);
      if (!p) continue;
      rec.fromPos.copy(rec.pos);
      rec.fromQuat.copy(rec.quat);
      rec.fromScale.copy(rec.scale);
      rec.fromOutward.copy(rec.outward);
      rec.toPos.copy(p.position);
      rec.toQuat.copy(p.quaternion);
      rec.toScale.copy(p.scale);
      rec.toOutward.copy(p.outward);
      if (!animate) {
        rec.pos.copy(p.position);
        rec.quat.copy(p.quaternion);
        rec.scale.copy(p.scale);
        rec.outward.copy(p.outward);
        this.writeMatrix(rec);
      }
    }
    if (animate) {
      this.animT = 0;
      this.transitioning = true;
    } else {
      for (const b of this.batches) {
        b.mesh.instanceMatrix.needsUpdate = true;
        b.mesh.boundingSphere = null;
        b.outwardAttr.needsUpdate = true;
      }
    }
  }

  setHover(bookId: number | null): void {
    for (const rec of this.records.values()) {
      const target = rec.book.id === bookId ? 1 : 0;
      if (rec.hoverTarget !== target) {
        rec.hoverTarget = target;
        this.activeStates.add(rec.book.id);
      }
    }
  }

  setHighlight(ids: Set<number> | null): void {
    for (const rec of this.records.values()) {
      const v = ids ? (ids.has(rec.book.id) ? 2 : 0) : 1;
      const batch = this.batches[rec.batchIndex];
      if (batch.stateArr[rec.slot * 3 + 1] !== v) {
        batch.stateArr[rec.slot * 3 + 1] = v;
        this.stateDirty = true;
      }
    }
  }

  setHidden(bookId: number | null): void {
    for (const rec of this.records.values()) {
      const target = rec.book.id === bookId ? 1 : 0;
      if (rec.hiddenTarget !== target) {
        rec.hiddenTarget = target;
        this.activeStates.add(rec.book.id);
      }
    }
  }

  /** Evening: gentle self-illumination on covers so they stay legible without blooming. */
  setLightingMood(mode: LightingMode): void {
    this.coverLiftUniform.value = COVER_LIFT[mode] ?? 0;
  }

  getRecord(bookId: number): BookRecord | undefined {
    return this.records.get(bookId);
  }

  get books(): BookSummary[] {
    return [...this.records.values()].map((r) => r.book);
  }

  get isTransitioning(): boolean {
    return this.transitioning;
  }

  raycast(ray: THREE.Raycaster): BookHit | null {
    const hits = ray.intersectObjects(this.meshes, false);
    for (const hit of hits) {
      const mesh = hit.object as THREE.InstancedMesh;
      const batch = this.batches.find((b) => b.mesh === mesh);
      if (!batch || hit.instanceId == null) continue;
      const book = batch.books[hit.instanceId];
      if (!book) continue;
      const rec = this.records.get(book.id);
      if (rec && rec.hiddenTarget > 0.5) continue;
      // A gap on a half-filled shelf can expose the back face of the same
      // double-sided bay: never pick a book whose spine faces away.
      if (rec && rec.outward.dot(ray.ray.direction) > 0.15) continue;
      return { book, point: hit.point };
    }
    return null;
  }

  update(dt: number, time: number): void {
    this.timeUniform.value = time;

    if (this.transitioning) {
      this.animT = Math.min(1, this.animT + dt / TRANSITION_TIME);
      const e = easeOutCubic(this.animT);
      for (const rec of this.records.values()) {
        rec.pos.lerpVectors(rec.fromPos, rec.toPos, e);
        rec.quat.slerpQuaternions(rec.fromQuat, rec.toQuat, e);
        rec.scale.lerpVectors(rec.fromScale, rec.toScale, e);
        rec.outward.lerpVectors(rec.fromOutward, rec.toOutward, e).normalize();
        this.writeMatrix(rec);
      }
      this.matrixDirty = true;
      if (this.animT >= 1) this.transitioning = false;
    }

    if (this.activeStates.size) {
      const k = 1 - Math.exp(-dt * 11);
      for (const id of [...this.activeStates]) {
        const rec = this.records.get(id);
        if (!rec) {
          this.activeStates.delete(id);
          continue;
        }
        let settled = true;
        if (Math.abs(rec.hover - rec.hoverTarget) > 0.002) {
          rec.hover += (rec.hoverTarget - rec.hover) * k;
          settled = false;
        } else rec.hover = rec.hoverTarget;
        if (Math.abs(rec.hidden - rec.hiddenTarget) > 0.002) {
          rec.hidden += (rec.hiddenTarget - rec.hidden) * k;
          settled = false;
          this.writeMatrix(rec);
          this.matrixDirty = true;
        } else if (rec.hidden !== rec.hiddenTarget) {
          rec.hidden = rec.hiddenTarget;
          this.writeMatrix(rec);
          this.matrixDirty = true;
        }
        const batch = this.batches[rec.batchIndex];
        batch.stateArr[rec.slot * 3] = rec.hover;
        batch.stateArr[rec.slot * 3 + 2] = rec.hidden;
        this.stateDirty = true;
        if (settled) this.activeStates.delete(id);
      }
    }

    if (this.matrixDirty) {
      for (const b of this.batches) {
        b.mesh.instanceMatrix.needsUpdate = true;
        b.mesh.boundingSphere = null;
        b.outwardAttr.needsUpdate = true;
      }
      this.matrixDirty = false;
    }
    if (this.stateDirty) {
      for (const b of this.batches) b.stateAttr.needsUpdate = true;
      this.stateDirty = false;
    }
  }

  dispose(): void {
    for (const batch of this.batches) {
      this.scene.remove(batch.mesh);
      batch.mesh.geometry.dispose();
      batch.material.dispose();
      batch.spineTex.dispose();
      batch.mesh.dispose();
    }
    this.batches = [];
    this.meshes.length = 0;
    this.records.clear();
    this.activeStates.clear();
  }
}