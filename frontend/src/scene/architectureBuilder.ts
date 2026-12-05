import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { LightingMode } from '../types/library';
import type { ArchitectureSpec, WorldBounds } from './layoutEngine';
import { makeGlowTexture, mulberry32, type MaterialSet } from './materials';

/**
 * Builds the museum-grade reading hall around a LayoutResult's architecture
 * spec: parquet floor, panelled surround, walnut bookcases / oak tables,
 * brass rails & lamps, floating section signage, dust motes, and a two-mood
 * lighting rig with smooth transitions.
 */

const CEILING_Y = 15.5;

function makeSignTexture(name: string, count: number, accent: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas2D unavailable');

  // Dark wood plaque base.
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#332416');
  grad.addColorStop(0.5, '#241708');
  grad.addColorStop(1, '#1a1006');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1024, 256);
  const rand = mulberry32(name.length * 977 + count);
  ctx.globalAlpha = 0.1;
  for (let i = 0; i < 90; i++) {
    ctx.strokeStyle = rand() > 0.5 ? '#5c4126' : '#0d0703';
    ctx.lineWidth = 1;
    const y = rand() * 256;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.bezierCurveTo(340, y + (rand() - 0.5) * 10, 680, y + (rand() - 0.5) * 10, 1024, y);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // Brass double border.
  ctx.strokeStyle = '#c9a24a';
  ctx.lineWidth = 6;
  ctx.strokeRect(14, 14, 996, 228);
  ctx.lineWidth = 2;
  ctx.strokeRect(28, 28, 968, 200);

  // Section name + count, fitted.
  const label = `${name.toUpperCase()} · ${count}`;
  let fontSize = 66;
  ctx.font = `600 ${fontSize}px Georgia, "Times New Roman", serif`;
  while (ctx.measureText(label).width > 920 && fontSize > 26) {
    fontSize -= 3;
    ctx.font = `600 ${fontSize}px Georgia, "Times New Roman", serif`;
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#e8c877';
  ctx.shadowColor = 'rgba(0,0,0,0.7)';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 2;
  ctx.fillText(label, 512, 118);
  ctx.shadowColor = 'transparent';

  // Accent keel line.
  ctx.fillStyle = accent;
  ctx.fillRect(312, 196, 400, 7);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

interface MoodParams {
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

const MOODS: Record<LightingMode, MoodParams> = {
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

class LightingRig {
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

    // A handful of real point lights at the most central lamps; the rest
    // are emissive + additive floor pools (cheap and cozy).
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

function cloneMood(m: MoodParams): MoodParams {
  return {
    ...m,
    bg: m.bg.clone(),
    hemiSky: m.hemiSky.clone(),
    hemiGround: m.hemiGround.clone(),
    dirColor: m.dirColor.clone(),
    dirPos: m.dirPos.clone(),
  };
}

export class Architecture {
  readonly group = new THREE.Group();
  readonly signMeshes: THREE.Object3D[] = [];
  private rig: LightingRig;
  private dust: THREE.Points;
  private dustBase: Float32Array;
  private dustSpeed: Float32Array;
  private poolMat: THREE.MeshBasicMaterial;
  private glowTex: THREE.CanvasTexture;
  private signTextures: THREE.CanvasTexture[] = [];
  private extraMaterials: THREE.Material[] = [];
  private bulbMat: THREE.MeshStandardMaterial;
  private wallEvening = new THREE.Color('#6e5f4a');
  private wallDay = new THREE.Color('#ffffff');

  constructor(
    scene: THREE.Scene,
    spec: ArchitectureSpec,
    bounds: WorldBounds,
    private mats: MaterialSet,
    renderer: THREE.WebGLRenderer,
    mood: LightingMode,
  ) {
    this.group.name = 'architecture';
    scene.add(this.group);

    const cx = (bounds.minX + bounds.maxX) / 2;
    const cz = (bounds.minZ + bounds.maxZ) / 2;
    const spanX = bounds.maxX - bounds.minX;
    const spanZ = bounds.maxZ - bounds.minZ;
    const radius = Math.max(spanX, spanZ) / 2 + 14;

    // --- Floor ---
    const floorGeo = new THREE.PlaneGeometry(spanX + 46, spanZ + 46);
    floorGeo.rotateX(-Math.PI / 2);
    floorGeo.translate(cx, 0, cz);
    const floor = new THREE.Mesh(floorGeo, mats.floor);
    floor.receiveShadow = true;
    this.group.add(floor);
    if (mats.floor.map) mats.floor.map.repeat.set((spanX + 46) / 9, (spanZ + 46) / 9);

    // --- Surround: panelled drum + ceiling ---
    const wallGeo = new THREE.CylinderGeometry(radius, radius, CEILING_Y, 48, 1, true);
    wallGeo.translate(cx, CEILING_Y / 2, cz);
    const wall = new THREE.Mesh(wallGeo, mats.wall);
    wall.receiveShadow = true;
    this.group.add(wall);

    const wainscotGeo = new THREE.CylinderGeometry(radius - 0.06, radius - 0.06, 3.4, 48, 1, true);
    wainscotGeo.translate(cx, 1.7, cz);
    this.group.add(new THREE.Mesh(wainscotGeo, mats.darkWood));

    const ceilGeo = new THREE.CircleGeometry(radius, 48);
    ceilGeo.rotateX(Math.PI / 2);
    ceilGeo.translate(cx, CEILING_Y, cz);
    this.group.add(new THREE.Mesh(ceilGeo, mats.darkWood));

    // Brass trim ring above the wainscot.
    const trimGeo = new THREE.TorusGeometry(radius - 0.08, 0.035, 8, 96);
    trimGeo.rotateX(Math.PI / 2);
    trimGeo.translate(cx, 3.42, cz);
    this.group.add(new THREE.Mesh(trimGeo, mats.brass));

    // --- Merged wood & brass geometry for cases / tables / columns ---
    const woodParts: THREE.BufferGeometry[] = [];
    const oakParts: THREE.BufferGeometry[] = [];
    const brassParts: THREE.BufferGeometry[] = [];

    const box = (w: number, h: number, d: number, x: number, y: number, z: number, rotY = 0): THREE.BufferGeometry => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (rotY) g.rotateY(rotY);
      g.translate(x, y, z);
      return g;
    };

    const shelfYs = (n: number) => Array.from({ length: n }, (_, s) => 0.34 + s * 0.44);

    for (const bay of spec.bays) {
      const { x, z, rotY, width: W, height: H, depth: D } = bay;
      const local: THREE.BufferGeometry[] = [];
      const brassLocal: THREE.BufferGeometry[] = [];
      // Posts, cornice, plinth.
      local.push(box(0.09, H, D, -(W / 2 - 0.045), H / 2, 0));
      local.push(box(0.09, H, D, W / 2 - 0.045, H / 2, 0));
      local.push(box(W + 0.14, 0.13, D + 0.12, 0, H + 0.065, 0));
      local.push(box(W + 0.06, 0.18, D + 0.06, 0, 0.09, 0));
      // Back panel.
      if (bay.doubleSided) local.push(box(W - 0.1, H - 0.2, 0.04, 0, H / 2, 0));
      else local.push(box(W - 0.1, H - 0.2, 0.04, 0, H / 2, -D / 2 + 0.02));
      // Shelf boards + brass rails.
      for (const sy of shelfYs(bay.shelves)) {
        local.push(box(W - 0.12, 0.035, D - 0.05, 0, sy - 0.0175, 0));
        brassLocal.push(box(W - 0.12, 0.018, 0.018, 0, sy + 0.012, D / 2 - 0.03));
        if (bay.doubleSided) brassLocal.push(box(W - 0.12, 0.018, 0.018, 0, sy + 0.012, -(D / 2 - 0.03)));
      }
      // Brass corner brackets.
      brassLocal.push(box(0.1, 0.1, 0.1, -(W / 2 - 0.045), H - 0.06, D / 2 - 0.04));
      brassLocal.push(box(0.1, 0.1, 0.1, W / 2 - 0.045, H - 0.06, D / 2 - 0.04));
      for (const g of local) {
        g.rotateY(rotY);
        g.translate(x, 0, z);
        woodParts.push(g);
      }
      for (const g of brassLocal) {
        g.rotateY(rotY);
        g.translate(x, 0, z);
        brassParts.push(g);
      }
    }

    for (const t of spec.tables) {
      const { x, z, width: W, depth: D } = t;
      // Solid stepped oak display tiers (front tier lowest).
      for (let tier = 0; tier < t.tiers; tier++) {
        const surfaceY = t.baseY + tier * t.tierRise;
        const zLocal = D / 2 - 0.3 - tier * 0.42;
        oakParts.push(box(W, surfaceY, 0.46, x, surfaceY / 2, z + zLocal));
        brassParts.push(box(W, 0.02, 0.02, x, surfaceY + 0.008, z + zLocal + 0.235));
      }
      // Side cheeks.
      oakParts.push(box(0.06, t.baseY + (t.tiers - 1) * t.tierRise + 0.1, D, x - W / 2 - 0.03, (t.baseY + (t.tiers - 1) * t.tierRise) / 2, z));
      oakParts.push(box(0.06, t.baseY + (t.tiers - 1) * t.tierRise + 0.1, D, x + W / 2 + 0.03, (t.baseY + (t.tiers - 1) * t.tierRise) / 2, z));
    }

    // Rotunda: brass-inlaid reading floor, central table, colonnade.
    if (spec.layout === 'rotunda') {
      const inlayMat = mats.brass.clone();
      inlayMat.color.set('#8a6a38');
      inlayMat.roughness = 0.5;
      inlayMat.metalness = 0.55;
      const inlay = new THREE.CircleGeometry(spec.centerRadius, 64);
      inlay.rotateX(-Math.PI / 2);
      inlay.translate(0, 0.012, 0);
      const inlayMesh = new THREE.Mesh(inlay, inlayMat);
      inlayMesh.receiveShadow = true;
      this.group.add(inlayMesh);
      this.extraMaterials.push(inlayMat);
      for (const r of [2.2, 4.4, 6.2]) {
        const ring = new THREE.TorusGeometry(r, 0.03, 8, 96);
        ring.rotateX(Math.PI / 2);
        ring.translate(0, 0.02, 0);
        brassParts.push(ring);
      }
      // Central oak reading table.
      const top = new THREE.CylinderGeometry(1.5, 1.5, 0.08, 32);
      top.translate(0, 0.86, 0);
      oakParts.push(top);
      const ped = new THREE.CylinderGeometry(0.22, 0.42, 0.82, 16);
      ped.translate(0, 0.41, 0);
      oakParts.push(ped);
      // Colonnade beyond the outer ring.
      const outerR = (spec.rotundaRings[spec.rotundaRings.length - 1] ?? 9) + 4.2;
      const nCols = 18;
      for (let i = 0; i < nCols; i++) {
        const a = (i / nCols) * Math.PI * 2;
        const col = new THREE.CylinderGeometry(0.3, 0.36, 10.5, 14);
        col.translate(outerR * Math.cos(a), 5.25, outerR * Math.sin(a));
        woodParts.push(col);
        const cap = new THREE.CylinderGeometry(0.46, 0.34, 0.3, 14);
        cap.translate(outerR * Math.cos(a), 10.6, outerR * Math.sin(a));
        brassParts.push(cap);
        const base = new THREE.CylinderGeometry(0.44, 0.5, 0.3, 14);
        base.translate(outerR * Math.cos(a), 0.15, outerR * Math.sin(a));
        brassParts.push(base);
      }
    } else {
      // Wall pilasters for the rectangular halls.
      const nPil = 20;
      for (let i = 0; i < nPil; i++) {
        const a = (i / nPil) * Math.PI * 2;
        const px = cx + (radius - 0.35) * Math.cos(a);
        const pz = cz + (radius - 0.35) * Math.sin(a);
        woodParts.push(box(0.5, 12, 0.5, px, 6, pz, -a));
        brassParts.push(box(0.62, 0.16, 0.62, px, 3.5, pz, -a));
      }
    }

    const addMerged = (parts: THREE.BufferGeometry[], mat: THREE.Material, shadows: boolean) => {
      if (!parts.length) return;
      const merged = mergeGeometries(parts, false);
      for (const g of parts) g.dispose();
      if (!merged) return;
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = shadows;
      mesh.receiveShadow = true;
      this.group.add(mesh);
    };
    addMerged(woodParts, mats.walnut, true);
    addMerged(oakParts, mats.oak, true);
    addMerged(brassParts, mats.brass, false);

    // --- Floating section signage ---
    for (const sign of spec.signs) {
      const tex = makeSignTexture(sign.name, sign.count, sign.accent);
      this.signTextures.push(tex);
      const signGroup = new THREE.Group();
      signGroup.position.set(sign.x, sign.y, sign.z);
      signGroup.rotation.y = sign.rotY;

      const frame = new THREE.Mesh(new THREE.BoxGeometry(sign.width + 0.12, 0.66, 0.06), mats.brass);
      frame.userData.sectionId = sign.sectionId;
      frame.castShadow = true;
      signGroup.add(frame);
      this.signMeshes.push(frame);

      const faceMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5, metalness: 0.15 });
      const faceGeo = new THREE.PlaneGeometry(sign.width, 0.54);
      const front = new THREE.Mesh(faceGeo, faceMat);
      front.position.z = 0.033;
      front.userData.sectionId = sign.sectionId;
      const back = new THREE.Mesh(faceGeo, faceMat);
      back.position.z = -0.033;
      back.rotation.y = Math.PI;
      back.userData.sectionId = sign.sectionId;
      signGroup.add(front, back);
      this.signMeshes.push(front, back);

      // Suspension rods.
      const rodGeo = new THREE.CylinderGeometry(0.012, 0.012, 1.5, 6);
      const rodL = new THREE.Mesh(rodGeo, mats.brass);
      rodL.position.set(-sign.width / 2 + 0.2, 1.05, 0);
      const rodR = new THREE.Mesh(rodGeo, mats.brass);
      rodR.position.set(sign.width / 2 - 0.2, 1.05, 0);
      signGroup.add(rodL, rodR);
      this.group.add(signGroup);
    }

    // --- Lamps ---
    this.bulbMat = mats.bulb.clone();
    const lampPositions: THREE.Vector3[] = [];
    const cordGeo = new THREE.CylinderGeometry(0.012, 0.012, 1, 5);
    const shadeGeo = new THREE.CylinderGeometry(0.06, 0.34, 0.26, 20, 1, true);
    const bulbGeo = new THREE.SphereGeometry(0.06, 12, 10);
    for (const lamp of spec.lamps) {
      const lg = new THREE.Group();
      lg.position.set(lamp.x, lamp.y, lamp.z);
      if (lamp.kind === 'pendant') {
        const cordLen = Math.max(0.4, CEILING_Y - lamp.y - 0.13);
        const cord = new THREE.Mesh(cordGeo, mats.brass);
        cord.scale.y = cordLen;
        cord.position.y = cordLen / 2 + 0.13;
        lg.add(cord);
        const shade = new THREE.Mesh(shadeGeo, mats.lampShade);
        shade.position.y = 0.02;
        lg.add(shade);
        const bulb = new THREE.Mesh(bulbGeo, this.bulbMat);
        bulb.position.y = -0.08;
        lg.add(bulb);
        lampPositions.push(new THREE.Vector3(lamp.x, lamp.y, lamp.z));
      } else {
        const base = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 0.04, 14), mats.brass);
        lg.add(base);
        const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.3, 8), mats.brass);
        stem.position.y = 0.16;
        lg.add(stem);
        const shade = new THREE.Mesh(
          new THREE.CylinderGeometry(0.15, 0.15, 0.36, 16, 1, true, 0, Math.PI),
          mats.bankerGlass,
        );
        shade.rotation.z = Math.PI / 2;
        shade.rotation.y = Math.PI / 2;
        shade.position.y = 0.32;
        lg.add(shade);
        const bulb = new THREE.Mesh(bulbGeo, this.bulbMat);
        bulb.scale.setScalar(0.7);
        bulb.position.y = 0.28;
        lg.add(bulb);
        lampPositions.push(new THREE.Vector3(lamp.x, lamp.y + 0.3, lamp.z));
      }
      this.group.add(lg);
    }

    // --- Additive floor light pools (merged into one draw call) ---
    this.glowTex = makeGlowTexture('rgba(255,214,150,0.9)');
    this.poolMat = new THREE.MeshBasicMaterial({
      map: this.glowTex,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const poolParts: THREE.BufferGeometry[] = [];
    for (const lamp of spec.lamps.slice(0, 60)) {
      if (lamp.kind !== 'pendant') continue;
      const g = new THREE.PlaneGeometry(3.6, 3.6);
      g.rotateX(-Math.PI / 2);
      g.translate(lamp.x, 0.018, lamp.z);
      poolParts.push(g);
    }
    if (poolParts.length) {
      const merged = mergeGeometries(poolParts, false);
      for (const g of poolParts) g.dispose();
      if (merged) this.group.add(new THREE.Mesh(merged, this.poolMat));
    }

    // --- Golden dust motes ---
    const dustCount = 700;
    const rand = mulberry32(2026);
    const positions = new Float32Array(dustCount * 3);
    this.dustSpeed = new Float32Array(dustCount);
    for (let i = 0; i < dustCount; i++) {
      positions[i * 3] = bounds.minX + rand() * spanX;
      positions[i * 3 + 1] = 0.2 + rand() * 6.5;
      positions[i * 3 + 2] = bounds.minZ + rand() * spanZ;
      this.dustSpeed[i] = 0.04 + rand() * 0.12;
    }
    this.dustBase = positions.slice();
    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const dustMat = new THREE.PointsMaterial({
      size: 0.05,
      map: this.glowTex,
      color: '#ffcf8a',
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      sizeAttenuation: true,
    });
    this.dust = new THREE.Points(dustGeo, dustMat);
    this.dust.frustumCulled = false;
    this.group.add(this.dust);

    // --- Lighting rig ---
    this.rig = new LightingRig(scene, renderer, bounds, lampPositions, mood);
  }

  setMood(mode: LightingMode): void {
    this.rig.setMood(mode);
  }

  update(dt: number, time: number): void {
    this.rig.update(dt);
    this.poolMat.opacity = this.rig.poolOpacity;
    this.bulbMat.emissiveIntensity = this.rig.bulbEmissive;
    this.mats.wall.color.lerpColors(this.wallEvening, this.wallDay, this.rig.daylightMix);
    const dustMat = this.dust.material as THREE.PointsMaterial;
    dustMat.opacity = this.rig.dustOpacity;
    this.dust.visible = dustMat.opacity > 0.01;
    if (this.dust.visible) {
      const attr = this.dust.geometry.getAttribute('position') as THREE.BufferAttribute;
      const arr = attr.array as Float32Array;
      const spanY = 6.5;
      for (let i = 0; i < this.dustSpeed.length; i++) {
        const baseY = this.dustBase[i * 3 + 1];
        const y = 0.2 + ((baseY - 0.2 + time * this.dustSpeed[i]) % spanY);
        arr[i * 3] = this.dustBase[i * 3] + Math.sin(time * 0.3 + i * 1.7) * 0.35;
        arr[i * 3 + 1] = y;
        arr[i * 3 + 2] = this.dustBase[i * 3 + 2] + Math.cos(time * 0.23 + i * 2.3) * 0.35;
      }
      attr.needsUpdate = true;
    }
  }

  dispose(scene: THREE.Scene): void {
    this.rig.dispose();
    scene.remove(this.group);
    this.group.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
    });
    for (const t of this.signTextures) t.dispose();
    for (const m of this.extraMaterials) m.dispose();
    this.glowTex.dispose();
    this.poolMat.dispose();
    (this.dust.material as THREE.Material).dispose();
    this.bulbMat.dispose();
    // Sign face materials are unique per sign.
    for (const s of this.signMeshes) {
      const m = (s as THREE.Mesh).material;
      if (m && m !== this.mats.brass) (m as THREE.Material).dispose();
    }
  }
}