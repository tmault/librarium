import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { BookSummary } from '../types/library';
import { bookDimensions } from './layoutEngine';
import { makePaperTexture } from './materials';
import { createHeroBackTexture, createHeroSpineTexture } from './spineAtlas';

/**
 * The pulled-book inspection experience: a dedicated high-detail hardcover
 * (cover boards, recessed cream page block, hi-res canvas spine & back) that
 * flies out of its shelf slot, levitates left-of-center in front of the
 * camera, upgrades to the full-resolution cover on demand, and can be
 * click-dragged through a full 360° spin with inertia.
 */

export interface ShelfTransform {
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
}

type Phase = 'out' | 'idle' | 'in' | 'gone';

const HERO_SCALE = 1.9;
const BASE_TILT = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.06, -0.34, 0.015));

const BEVEL_RADIUS = 0.0028;
const BOARD_T = 0.006;
const MAX_ANISOTROPY = 16;

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

/**
 * Neutral studio reflections for the hero cover, shared per renderer and
 * built lazily (outside the render pass) so cover colours stay true in any
 * scene mood.
 */
const studioEnvCache = new WeakMap<THREE.WebGLRenderer, THREE.Texture>();
function studioEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  let tex = studioEnvCache.get(renderer);
  if (!tex) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    tex = pmrem.fromScene(room, 0.04).texture;
    room.dispose();
    pmrem.dispose();
    studioEnvCache.set(renderer, tex);
  }
  return tex;
}

/** Woven crimson silk with gold selvedge threads and a swallowtail-cut end. */
function makeRibbonTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas2D unavailable');
  ctx.fillStyle = '#8c1a2b';
  ctx.fillRect(0, 0, 32, 256);
  // Fine weft rows give the silk its woven sheen.
  for (let y = 0; y < 256; y += 2) {
    ctx.fillStyle = y % 4 === 0 ? 'rgba(255,214,150,0.10)' : 'rgba(40,0,8,0.16)';
    ctx.fillRect(0, y, 32, 1);
  }
  // Gold selvedge stripes.
  ctx.fillStyle = '#d6aa4f';
  ctx.fillRect(2, 0, 3, 256);
  ctx.fillRect(27, 0, 3, 256);
  ctx.fillStyle = 'rgba(255,236,170,0.55)';
  ctx.fillRect(3, 0, 1, 256);
  ctx.fillRect(28, 0, 1, 256);
  // Swallowtail notch at the bottom (transparent → alphaTest).
  ctx.globalCompositeOperation = 'destination-out';
  ctx.beginPath();
  ctx.moveTo(0, 256);
  ctx.lineTo(16, 226);
  ctx.lineTo(32, 256);
  ctx.closePath();
  ctx.fill();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = MAX_ANISOTROPY;
  return tex;
}

export class HeroBook {
  readonly group = new THREE.Group();
  onReturned: () => void = () => {};

  private book: BookSummary;
  private phase: Phase = 'out';
  private t = 0;
  private fromPos = new THREE.Vector3();
  private fromQuat = new THREE.Quaternion();
  private fromScale = 1;
  private shelfPos = new THREE.Vector3();
  private shelfQuat = new THREE.Quaternion();
  private userQuat = new THREE.Quaternion();
  private angVelX = 0;
  private angVelY = 0;
  private lastDragTime = -10;
  private geometries: THREE.BufferGeometry[] = [];
  private materials: THREE.Material[] = [];
  private textures: THREE.Texture[] = [];
  private coverMat: THREE.MeshPhysicalMaterial;
  private renderer: THREE.WebGLRenderer | null = null;
  private disposed = false;
  private scene: THREE.Scene;

  private tmpFwd = new THREE.Vector3();
  private tmpRight = new THREE.Vector3();
  private tmpUp = new THREE.Vector3(0, 1, 0);
  private tmpXAxis = new THREE.Vector3(1, 0, 0);
  private anchorPos = new THREE.Vector3();
  private anchorQuat = new THREE.Quaternion();
  private tmpQuat = new THREE.Quaternion();

  constructor(scene: THREE.Scene, book: BookSummary, shelf: ShelfTransform) {
    this.scene = scene;
    this.book = book;
    this.shelfPos.copy(shelf.pos);
    this.shelfQuat.copy(shelf.quat);
    this.fromPos.copy(shelf.pos);
    this.fromQuat.copy(shelf.quat);
    this.group.position.copy(shelf.pos);
    this.group.quaternion.copy(shelf.quat);

    const d = bookDimensions(book);
    const w = d.width;
    const h = d.height;
    const th = d.thickness;
    const primary = new THREE.Color(book.color?.primary ?? '#5a4632');

    const cloth = new THREE.MeshStandardMaterial({ color: primary, roughness: 0.72, metalness: 0.02 });
    // Jacket: soft clearcoat sheen + neutral studio reflections.
    this.coverMat = new THREE.MeshPhysicalMaterial({
      color: primary,
      roughness: 0.48,
      metalness: 0.0,
      clearcoat: 0.45,
      clearcoatRoughness: 0.35,
      envMapIntensity: 0.65,
    });
    const spineTex = createHeroSpineTexture(book);
    const backTex = createHeroBackTexture(book);
    const paperTex = makePaperTexture();
    this.textures.push(spineTex, backTex, paperTex);
    const spineMat = new THREE.MeshStandardMaterial({ map: spineTex, roughness: 0.6, metalness: 0.04 });
    const backMat = new THREE.MeshStandardMaterial({ map: backTex, roughness: 0.7, metalness: 0.02 });
    const paperMat = new THREE.MeshStandardMaterial({ map: paperTex, roughness: 0.88 });
    const ribbonTex = makeRibbonTexture();
    this.textures.push(ribbonTex);
    const ribbonMat = new THREE.MeshPhysicalMaterial({
      map: ribbonTex,
      roughness: 0.42,
      sheen: 0.9,
      sheenRoughness: 0.32,
      sheenColor: new THREE.Color('#f2c66d'),
      alphaTest: 0.5,
      side: THREE.DoubleSide,
    });
    this.materials.push(cloth, this.coverMat, spineMat, backMat, paperMat, ribbonMat);

    const addBox = (
      bw: number, bh: number, bd: number,
      x: number, y: number, z: number,
      mats: THREE.Material | THREE.Material[],
      rounded = false,
    ) => {
      const geo = rounded
        ? new RoundedBoxGeometry(bw, bh, bd, 3, BEVEL_RADIUS)
        : new THREE.BoxGeometry(bw, bh, bd);
      this.geometries.push(geo);
      const mesh = new THREE.Mesh(geo, mats);
      mesh.position.set(x, y, z);
      mesh.castShadow = true;
      this.group.add(mesh);
      return mesh;
    };

    // Bevelled cover boards with slight overhang; +Z front face carries the cover.
    const front = addBox(w + 0.008, h + 0.008, BOARD_T, 0, 0, th / 2 + BOARD_T / 2, [cloth, cloth, cloth, cloth, this.coverMat, cloth], true);
    addBox(w + 0.008, h + 0.008, BOARD_T, 0, 0, -(th / 2 + BOARD_T / 2), [cloth, cloth, cloth, cloth, cloth, backMat], true);
    // Rounded spine board; −X face carries the hi-res spine.
    addBox(0.008, h + 0.008, th + BOARD_T * 2, -(w / 2 + 0.002), 0, 0, [cloth, spineMat, cloth, cloth, cloth, cloth], true);
    // Recessed cream page block, shifted toward the fore-edge.
    addBox(w - 0.012, h - 0.006, Math.max(0.008, th - 0.004), 0.005, 0, 0, paperMat);

    // Silk ribbon bookmark peeking 2.5 cm out of the bottom page edge.
    const tail = 0.025;
    const tucked = 0.03;
    const ribbonGeo = new THREE.PlaneGeometry(0.0065, tail + tucked);
    this.geometries.push(ribbonGeo);
    const ribbon = new THREE.Mesh(ribbonGeo, ribbonMat);
    const pageBottom = -(h - 0.006) / 2;
    ribbon.position.set(-w * 0.06, pageBottom - tail + (tail + tucked) / 2, th * 0.12);
    ribbon.rotation.z = 0.1;
    ribbon.castShadow = true;
    this.group.add(ribbon);

    // Capture the renderer on first draw; the studio env is built in update().
    front.onBeforeRender = (renderer) => {
      this.renderer = renderer;
    };

    scene.add(this.group);

    // Seamless full-resolution cover upgrade.
    const loader = new THREE.TextureLoader();
    loader
      .loadAsync(book.coverUrl)
      .then((tex) => {
        if (this.disposed) {
          tex.dispose();
          return;
        }
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = MAX_ANISOTROPY;
        this.textures.push(tex);
        this.coverMat.map = tex;
        this.coverMat.color.set('#ffffff');
        this.coverMat.needsUpdate = true;
      })
      .catch(() => {
        /* keep the cloth-toned placeholder */
      });
  }

  get isGone(): boolean {
    return this.phase === 'gone';
  }

  get isIdle(): boolean {
    return this.phase === 'idle';
  }

  get bookId(): number {
    return this.book.id;
  }

  /** Click-drag spin & tilt with inertia. */
  drag(dx: number, dy: number, time: number): void {
    if (this.phase !== 'idle' && this.phase !== 'out') return;
    this.lastDragTime = time;
    this.angVelY = dx * 0.008;
    this.angVelX = dy * 0.008;
    this.tmpQuat.setFromAxisAngle(this.tmpUp, this.angVelY);
    this.userQuat.premultiply(this.tmpQuat);
    this.tmpQuat.setFromAxisAngle(this.tmpXAxis, this.angVelX);
    this.userQuat.premultiply(this.tmpQuat);
  }

  /** Fly back onto the shelf; fires onReturned when seated. */
  returnToShelf(): void {
    if (this.phase === 'in' || this.phase === 'gone') return;
    this.fromPos.copy(this.group.position);
    this.fromQuat.copy(this.group.quaternion);
    this.fromScale = this.group.scale.x;
    this.phase = 'in';
    this.t = 0;
  }

  update(dt: number, time: number, camera: THREE.PerspectiveCamera): void {
    if (this.phase === 'gone') return;

    if (this.renderer && !this.coverMat.envMap) {
      this.coverMat.envMap = studioEnvironment(this.renderer);
      this.coverMat.needsUpdate = true;
    }

    // Camera-relative anchor: slightly left-of-center to balance the drawer.
    camera.getWorldDirection(this.tmpFwd);
    this.tmpRight.crossVectors(this.tmpFwd, this.tmpUp).normalize();
    this.anchorPos
      .copy(camera.position)
      .addScaledVector(this.tmpFwd, 1.18)
      .addScaledVector(this.tmpRight, -0.3)
      .addScaledVector(this.tmpUp, -0.02);
    this.anchorQuat.copy(camera.quaternion).multiply(BASE_TILT);

    if (this.phase === 'out') {
      this.t = Math.min(1, this.t + dt / 0.75);
      const e = easeOutCubic(this.t);
      this.group.position.lerpVectors(this.fromPos, this.anchorPos, e);
      this.tmpQuat.copy(this.anchorQuat).multiply(this.userQuat);
      this.group.quaternion.slerpQuaternions(this.fromQuat, this.tmpQuat, e);
      const s = THREE.MathUtils.lerp(this.fromScale, HERO_SCALE, e);
      this.group.scale.setScalar(s);
      if (this.t >= 1) this.phase = 'idle';
    } else if (this.phase === 'idle') {
      // Inertia + gentle levitation.
      const decay = Math.exp(-dt * 3.2);
      if (time - this.lastDragTime > 0.08 && (Math.abs(this.angVelX) > 1e-4 || Math.abs(this.angVelY) > 1e-4)) {
        this.tmpQuat.setFromAxisAngle(this.tmpUp, this.angVelY);
        this.userQuat.premultiply(this.tmpQuat);
        this.tmpQuat.setFromAxisAngle(this.tmpXAxis, this.angVelX);
        this.userQuat.premultiply(this.tmpQuat);
        this.angVelX *= decay;
        this.angVelY *= decay;
      }
      const bob = Math.sin(time * 1.35) * 0.012;
      const sway = time - this.lastDragTime > 2 ? Math.sin(time * 0.55) * 0.05 : 0;
      this.group.position.copy(this.anchorPos).addScaledVector(this.tmpUp, bob);
      this.tmpQuat.setFromAxisAngle(this.tmpUp, sway);
      this.group.quaternion.copy(this.anchorQuat).multiply(this.tmpQuat).multiply(this.userQuat);
      this.group.scale.setScalar(HERO_SCALE);
    } else if (this.phase === 'in') {
      this.t = Math.min(1, this.t + dt / 0.6);
      const e = easeOutCubic(this.t);
      this.group.position.lerpVectors(this.fromPos, this.shelfPos, e);
      this.group.quaternion.slerpQuaternions(this.fromQuat, this.shelfQuat, e);
      const s = THREE.MathUtils.lerp(this.fromScale, 1, e);
      this.group.scale.setScalar(s);
      if (this.t >= 1) {
        this.phase = 'gone';
        this.group.visible = false;
        this.onReturned();
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.scene.remove(this.group);
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
  }
}