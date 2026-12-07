import * as THREE from 'three';
import type { LightingMode } from '../types/library';
import type { ArchitectureSpec, WorldBounds } from './layoutEngine';
import { LightingRig } from './lightingRig';
import { makeGlowTexture, mulberry32, type MaterialSet } from './materials';
import {
  applyCameraDitherFade,
  applyEnvelopeCutaway,
  bakeVertexShade,
  box,
  createParts,
  isClear,
  mergeClean,
  type EnvelopeShape,
  type Footprint,
  type PartSlot,
  type Parts,
} from './geomUtils';
import { PropMaterials } from './propMaterials';
import { buildBookends } from './props/bookends';
import { addReadingTable, readingTableFootprint } from './props/readingRoom';
import { RotundaCentrepiece } from './props/rotundaCentrepiece';
import { addMedallionRug, addRunner } from './props/rugs';
import { addBankerLamp, addPendant } from './props/sconces';
import { LightShafts } from './props/shafts';
import { buildSigns } from './props/signs';
import { buildBookcase, buildDisplayTable } from './props/trim';
import { GrandMaterials, type GlowBands } from './architecture/grandMaterials';
import { buildGrandHall } from './architecture/grandHall';
import { buildGrandRotunda } from './architecture/grandRotunda';

/**
 * Builds the heirloom reading room around a LayoutResult's architecture spec:
 * a two-storey hall (marble colonnade + iron-railed gallery, upper cases,
 * clerestory, and a coffered oak barrel vault for the Stacks or a skylit
 * coffered ceiling for the Bookstore) or a three-tier rotunda under a
 * coffered Pantheon dome with a painted-sky cap and a glazed oculus; sculpted
 * walnut bays with baked AO, rolling ladders, spiral stairs, marble busts,
 * reading tables, rugs, lamps, a rotating armillary centrepiece, daylight
 * god-rays, one-atlas section signs and brass bookends.
 *
 * Almost everything merges into one mesh per material slot, keeping the
 * architecture's main-pass draw calls in the mid-30s for every layout.
 */

const GLASS_NIGHT = new THREE.Color('#2b3652');
const GLASS_DAY = new THREE.Color('#fff2d8');

function footprintAABB(f: Footprint): { minX: number; maxX: number; minZ: number; maxZ: number } {
  const c = Math.abs(Math.cos(f.rotY));
  const s = Math.abs(Math.sin(f.rotY));
  const ex = c * f.hx + s * f.hz;
  const ez = s * f.hx + c * f.hz;
  return { minX: f.x - ex, maxX: f.x + ex, minZ: f.z - ez, maxZ: f.z + ez };
}

/** Unique sorted values (rounded) — used to find rows of bays / tables. */
function uniqueSorted(values: number[]): number[] {
  const out: number[] = [];
  for (const v of [...values].sort((a, b) => a - b)) {
    if (!out.length || Math.abs(out[out.length - 1] - v) > 0.05) out.push(v);
  }
  return out;
}

export class Architecture {
  readonly group = new THREE.Group();
  readonly signMeshes: THREE.Object3D[] = [];
  readonly rig: LightingRig;
  /** Main-pass draw calls & vertices of the architecture (for budgeting / debugging). */
  readonly stats = { drawCalls: 0, vertices: 0 };

  private scene: THREE.Scene;
  private props = new PropMaterials();
  private ownedMaterials: THREE.Material[] = [];
  private ownedTextures: THREE.Texture[] = [];
  private ownedGeometries: THREE.BufferGeometry[] = [];
  private dust: THREE.Points;
  private dustBase: Float32Array;
  private dustSpeed: Float32Array;
  private dustSpanY = 6.2;
  private poolMat: THREE.MeshBasicMaterial;
  private bulbMat: THREE.MeshStandardMaterial;
  private glassMat: THREE.MeshStandardMaterial;
  private signFaceMat: THREE.MeshStandardMaterial | null = null;
  private grand = new GrandMaterials();
  private ocShaft: LightShafts | null = null;
  private ocPoolMat: THREE.MeshBasicMaterial | null = null;
  private shafts: LightShafts;
  private centrepiece: RotundaCentrepiece | null = null;
  private bookends: THREE.InstancedMesh | null = null;
  private wallEvening = new THREE.Color('#6e5f4a');
  private wallDay = new THREE.Color('#ffffff');
  /** Ground-floor architecture footprints (columns, spiral stairs, busts). */
  readonly colliders: Footprint[] = [];
  /** Everything solid on the ground floor (bays, ladders, tables, signs, columns, stairs, busts, desks) for walk-mode collision. */
  readonly walkObstacles: Footprint[] = [];

  constructor(
    scene: THREE.Scene,
    spec: ArchitectureSpec,
    bounds: WorldBounds,
    private mats: MaterialSet,
    renderer: THREE.WebGLRenderer,
    mood: LightingMode,
  ) {
    this.scene = scene;
    this.group.name = 'architecture';
    scene.add(this.group);

    const parts = createParts();
    const isRotunda = spec.layout === 'rotunda';
    const lampPositions: THREE.Vector3[] = [];

    // --- Obstacles (bays / display tables) for clearance-checked prop placement ---
    const bayFootprints: Footprint[] = spec.bays.map((b) => ({
      x: b.x, z: b.z, rotY: b.rotY, hx: b.width / 2 + 0.14, hz: b.depth / 2 + 0.12,
    }));
    const tableFootprints: Footprint[] = spec.tables.map((t) => ({
      x: t.x, z: t.z, rotY: t.rotY, hx: t.width / 2 + 0.1, hz: t.depth / 2 + 0.05,
    }));

    // --- Heirloom bays (+ rolling ladders on roughly every second bay) ---
    const ladderFootprints: Footprint[] = [];
    spec.bays.forEach((bay, i) => {
      const ladder = i % 2 === 0;
      const ladderBack = bay.doubleSided && Math.floor(i / 2) % 2 === 1;
      buildBookcase(parts, bay, { ladder, ladderBack });
      if (ladder) {
        ladderFootprints.push({ x: bay.x, z: bay.z, rotY: bay.rotY, hx: bay.width / 2, hz: bay.depth / 2 + 1.0 });
      }
    });
    for (const t of spec.tables) buildDisplayTable(parts, t);

    // --- Section signs: one atlas, merged faces, invisible click proxies ---
    const signs = buildSigns(parts, spec.signs, spec.bays, spec.layout);
    this.ownedTextures.push(signs.atlas.texture);
    this.ownedGeometries.push(signs.proxyGeometry);
    this.ownedMaterials.push(signs.proxyMaterial);
    for (const p of signs.proxies) {
      this.group.add(p);
      this.signMeshes.push(p);
    }
    const signFootprints: Footprint[] = spec.signs.map((s) => ({
      x: s.x, z: s.z, rotY: s.rotY, hx: s.width / 2 + 0.15, hz: 0.25,
    }));
    const floorSigns = spec.layout === 'bookstore' ? signFootprints : [];

    // --- Room envelope: colonnade + gallery, upper storey, vault / dome, stairs, busts ---
    this.glassMat = this.props.windowGlass();
    const baseObstacles: Footprint[] = [...bayFootprints, ...ladderFootprints, ...tableFootprints, ...floorSigns];
    const room = isRotunda
      ? buildGrandRotunda(parts, spec, baseObstacles)
      : buildGrandHall(parts, spec, bounds, baseObstacles);
    lampPositions.push(...room.lamps);
    this.addStatic(room.floor, this.mats.floor, { receive: true });
    this.colliders.push(...room.colliders);
    this.dustSpanY = Math.min(room.topY - 1, 11);

    const obstacles: Footprint[] = [...baseObstacles, ...room.colliders];
    const inner = room.inner;
    const insideRoom = (f: Footprint) => {
      const a = footprintAABB(f);
      return a.minX > inner.minX && a.maxX < inner.maxX && a.minZ > inner.minZ && a.maxZ < inner.maxZ;
    };

    // --- Rugs ---
    if (isRotunda) {
      addMedallionRug(parts, 0, 0, 1.9);
    } else {
      this.placeRunners(parts, spec, [...bayFootprints, ...tableFootprints, ...floorSigns], inner);
    }

    // --- Reading tables (with chairs, blotters, open books & banker lamps) ---
    const tableSpots: Array<{ x: number; z: number; rotY: number }> = [];
    if (isRotunda) {
      for (let k = 0; k < 4; k++) {
        const a = Math.PI / 4 + (k * Math.PI) / 2;
        tableSpots.push({ x: Math.cos(a) * 3.7, z: Math.sin(a) * 3.7, rotY: -Math.PI / 2 - a });
      }
    } else if (spec.bays.length) {
      // Grand Stacks: desks at the heads of the aisles, nearest the centre first.
      const rows = uniqueSorted(spec.bays.map((b) => b.z));
      const reach = Math.max(...spec.bays.map((b) => Math.abs(b.x) + b.width / 2));
      const pitch = rows.length > 1 ? rows[1] - rows[0] : 4.2;
      const aisles: number[] = [rows[0] - pitch / 2];
      for (let i = 0; i < rows.length - 1; i++) aisles.push((rows[i] + rows[i + 1]) / 2);
      aisles.push(rows[rows.length - 1] + pitch / 2);
      const cz = (rows[0] + rows[rows.length - 1]) / 2;
      aisles.sort((a, b) => Math.abs(a - cz) - Math.abs(b - cz));
      for (const z of aisles) for (const sx of [-1, 1]) tableSpots.push({ x: sx * (reach + 3.2), z, rotY: Math.PI / 2 });
    } else if (spec.tables.length) {
      // Bookstore: honour the layout's banker-lamp alcoves, then add foreground alcoves.
      for (const l of spec.lamps) if (l.kind === 'banker') tableSpots.push({ x: l.x, z: l.z, rotY: 0 });
      const maxZ = Math.max(...spec.tables.map((t) => t.z + t.depth / 2));
      const reach = Math.max(...spec.tables.map((t) => Math.abs(t.x) + t.width / 2));
      for (const sx of [-1, 1]) tableSpots.push({ x: sx * (reach - 1.2), z: maxZ + 2.9, rotY: 0 });
    }
    const placedTables: Footprint[] = [];
    let tableCount = 0;
    for (const s of tableSpots) {
      if (tableCount >= 10) break;
      const fp = readingTableFootprint(s.x, s.z, s.rotY);
      if (!insideRoom(fp) || !isClear(fp, [...obstacles, ...placedTables], 0.2)) continue;
      const res = addReadingTable(parts, s.x, s.z, s.rotY, tableCount);
      placedTables.push(res.footprint);
      lampPositions.push(res.lamp);
      tableCount++;
    }
    const lampTables: Footprint[] = [];
    // Any spec banker lamp that didn't get a table (and isn't the rotunda centre) stands on a small walnut lamp table.
    for (const l of spec.lamps) {
      if (l.kind !== 'banker') continue;
      if (isRotunda && Math.hypot(l.x, l.z) < 2.5) continue;
      if (placedTables.some((f) => Math.hypot(f.x - l.x, f.z - l.z) < 0.5)) continue;
      const fp: Footprint = { x: l.x, z: l.z, rotY: 0, hx: 0.35, hz: 0.35 };
      if (!isClear(fp, [...obstacles, ...placedTables], 0.1)) continue;
      parts.walnut.push(box(0.6, 0.04, 0.6, l.x, 0.74, l.z));
      parts.walnut.push(bakeVertexShade(box(0.12, 0.72, 0.12, l.x, 0.36, l.z), 0.9));
      parts.walnut.push(box(0.46, 0.05, 0.46, l.x, 0.025, l.z));
      lampPositions.push(addBankerLamp(parts, l.x, 0.76, l.z, 0));
      lampTables.push(fp);
    }

    // Floor-standing solids for walk-mode collision (ladder clearances are deliberately left walkable).
    this.walkObstacles.push(...bayFootprints, ...tableFootprints, ...floorSigns, ...room.colliders, ...placedTables, ...lampTables);
    if (isRotunda) this.walkObstacles.push({ x: 0, z: 0, rotY: 0, hx: 0.75, hz: 0.75 });

    // --- Pendants: shade rim at the spec height (layoutEngine derives it from the ceiling), kept just under the anchor ---
    const poolParts: THREE.BufferGeometry[] = [];
    for (const lamp of spec.lamps) {
      if (lamp.kind !== 'pendant') continue;
      const anchors = room.anchorsFor(lamp.x, lamp.z);
      const ceil = Math.min(...anchors.map((a) => a.y));
      const y = THREE.MathUtils.clamp(lamp.y, 2.4, ceil - 0.6);
      lampPositions.push(addPendant(parts, lamp.x, y, lamp.z, anchors));
      if (poolParts.length < 60) {
        const g = new THREE.PlaneGeometry(3.6, 3.6);
        g.rotateX(-Math.PI / 2);
        g.translate(lamp.x, 0.02, lamp.z);
        poolParts.push(g);
      }
    }

    // --- Rotunda centrepiece ---
    if (isRotunda) {
      this.centrepiece = new RotundaCentrepiece(parts, this.props.globe(), mats.brass);
      this.group.add(this.centrepiece.group);
    }

    // --- Materials per merge bucket ---
    const env = room.envelope;
    const own = <T extends THREE.Material>(m: T): T => {
      this.ownedMaterials.push(m);
      return m;
    };
    const walnutAO = own(mats.walnut.clone());
    walnutAO.vertexColors = true;
    const oakAO = own(mats.oak.clone());
    oakAO.vertexColors = true;
    const walnutFade = own(mats.walnut.clone());
    applyCameraDitherFade(walnutFade);
    applyEnvelopeCutaway(walnutFade, env);
    const darkEnv = own(mats.darkWood.clone());
    darkEnv.vertexColors = true;
    applyEnvelopeCutaway(darkEnv, env);
    const brassEnv = own(mats.brass.clone());
    applyEnvelopeCutaway(brassEnv, env);
    const brassFade = own(mats.brass.clone());
    applyCameraDitherFade(brassFade);
    applyEnvelopeCutaway(brassFade, env);
    const shadeMat = own(mats.lampShade.clone());
    applyEnvelopeCutaway(shadeMat, env);
    this.bulbMat = own(mats.bulb.clone());
    applyEnvelopeCutaway(this.bulbMat, env);
    const bookRowsMat = this.props.bookRows();
    applyEnvelopeCutaway(bookRowsMat, env);
    this.signFaceMat = own(
      new THREE.MeshStandardMaterial({
        map: signs.atlas.texture,
        emissiveMap: signs.atlas.texture,
        emissive: new THREE.Color('#ffe2a8'),
        emissiveIntensity: 0.22,
        roughness: 0.5,
        metalness: 0.15,
      }),
    );

    const slotMaterial: Record<PartSlot, THREE.Material | null> = {
      walnut: walnutAO,
      walnutFade,
      oak: oakAO,
      darkEnv,
      brass: mats.brass,
      brassEnv,
      brassFade,
      plaster: mats.wall,
      bookRows: bookRowsMat,
      glass: this.glassMat,
      shade: shadeMat,
      bulb: this.bulbMat,
      bankerGlass: mats.bankerGlass,
      leather: parts.leather.length ? this.props.leather() : null,
      paper: mats.paper,
      rug: parts.rug.length ? this.props.rug(isRotunda ? 'medallion' : 'runner') : null,
      inlay: parts.inlay.length ? this.props.compassInlay() : null,
      dome: null,
      signFace: this.signFaceMat,
      ...this.grandSlotMaterials(parts, room.glowBands, env),
    };
    const colorSlots = new Set<PartSlot>(['walnut', 'oak', 'darkEnv', 'coffer', 'vault', 'gallery', 'ceilingWood']);
    const shadowSlots = new Set<PartSlot>(['walnut', 'walnutFade', 'oak', 'leather', 'paper', 'marble', 'iron', 'gallery']);
    const noReceive = new Set<PartSlot>(['bulb', 'glass', 'signFace', 'sky', 'fresco', 'coffer', 'vault']);
    (Object.keys(parts) as PartSlot[]).forEach((slot) => {
      const mat = slotMaterial[slot];
      const geos = parts[slot];
      if (!geos.length) return;
      if (!mat) {
        for (const g of geos) g.dispose();
        return;
      }
      const merged = mergeClean(geos, colorSlots.has(slot));
      if (!merged) return;
      const mesh = new THREE.Mesh(merged, mat);
      mesh.name = `arch:${slot}`;
      mesh.castShadow = shadowSlots.has(slot);
      mesh.receiveShadow = !noReceive.has(slot);
      if (slot === 'bulb') mesh.renderOrder = 1;
      this.group.add(mesh);
    });

    // --- Brass bookends (one InstancedMesh) ---
    this.bookends = buildBookends(spec.bookends ?? [], mats.brass);
    if (this.bookends) this.group.add(this.bookends);

    // --- Daylight god-ray shafts ---
    this.shafts = new LightShafts(room.shaftSources);
    if (this.shafts.mesh) this.group.add(this.shafts.mesh);

    // --- Rotunda oculus: a stronger beam (sunlight by day, a faint moonbeam by night) + its pool on the floor ---
    if (room.oculus) {
      const oc = room.oculus;
      this.ocShaft = new LightShafts([oc.shaft], { dayOpacity: 0.15, nightOpacity: 0.045, nightColor: '#8ea6ff' });
      if (this.ocShaft.mesh) this.group.add(this.ocShaft.mesh);
      const ocTex = makeGlowTexture('rgba(255,255,255,0.95)', 'rgba(255,255,255,0)');
      this.ownedTextures.push(ocTex);
      this.ocPoolMat = own(
        new THREE.MeshBasicMaterial({ map: ocTex, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }),
      );
      const g = new THREE.PlaneGeometry(oc.poolR * 2.6, oc.poolR * 2.6);
      g.rotateX(-Math.PI / 2);
      g.translate(oc.poolX, 0.03, oc.poolZ);
      const pool = new THREE.Mesh(g, this.ocPoolMat);
      pool.name = 'arch:oculusPool';
      pool.renderOrder = 2;
      this.group.add(pool);
    }

    // --- Additive floor light pools (one draw call) ---
    const glowTex = makeGlowTexture('rgba(255,214,150,0.9)');
    this.ownedTextures.push(glowTex);
    this.poolMat = own(
      new THREE.MeshBasicMaterial({
        map: glowTex,
        transparent: true,
        opacity: 0.5,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    const pools = mergeClean(poolParts);
    if (pools) {
      const m = new THREE.Mesh(pools, this.poolMat);
      m.name = 'arch:pools';
      this.group.add(m);
    }

    // --- Golden dust motes (inside the room) ---
    const dustCount = 700;
    const rand = mulberry32(2026);
    const positions = new Float32Array(dustCount * 3);
    this.dustSpeed = new Float32Array(dustCount);
    const dx0 = inner.minX + 1, dx1 = inner.maxX - 1, dz0 = inner.minZ + 1, dz1 = inner.maxZ - 1;
    for (let i = 0; i < dustCount; i++) {
      positions[i * 3] = dx0 + rand() * (dx1 - dx0);
      positions[i * 3 + 1] = 0.2 + rand() * this.dustSpanY;
      positions[i * 3 + 2] = dz0 + rand() * (dz1 - dz0);
      this.dustSpeed[i] = 0.04 + rand() * 0.12;
    }
    this.dustBase = positions.slice();
    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const dustMat = own(
      new THREE.PointsMaterial({
        size: 0.05,
        map: glowTex,
        color: '#ffcf8a',
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        sizeAttenuation: true,
      }),
    );
    this.dust = new THREE.Points(dustGeo, dustMat);
    this.dust.frustumCulled = false;
    this.group.add(this.dust);

    // --- Lighting rig: pendants, bankers and sconces all feed the dynamic lamp pool ---
    this.rig = new LightingRig(scene, renderer, bounds, lampPositions, mood);

    this.group.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh && !(o as THREE.Points).isPoints) return;
      if (!o.visible && o !== this.shafts.mesh) return;
      this.stats.drawCalls++;
      this.stats.vertices += mesh.geometry.getAttribute('position').count;
    });
  }

  // -------------------------------------------------------------------------

  /** Materials for the grand-architecture slots (with the dollhouse cutaway where they touch the envelope). */
  private grandSlotMaterials(
    parts: Parts,
    bands: GlowBands,
    env: EnvelopeShape,
  ): Pick<Record<PartSlot, THREE.Material | null>, 'marble' | 'gilt' | 'iron' | 'coffer' | 'vault' | 'gallery' | 'ceilingWood' | 'fresco' | 'sky'> {
    const g = this.grand;
    const cut = <T extends THREE.Material>(m: T): T => applyEnvelopeCutaway(m, env) as T;
    const has = (slot: PartSlot) => parts[slot].length > 0;
    const gallery = this.mats.walnut.clone();
    gallery.vertexColors = true;
    this.ownedMaterials.push(gallery);
    return {
      marble: has('marble') ? cut(g.marble()) : null,
      gilt: has('gilt') ? cut(g.gilt()) : null,
      iron: has('iron') ? cut(applyCameraDitherFade(g.iron(), 0.5, 1.4)) : null,
      coffer: has('coffer') ? cut(g.coffer(bands)) : null,
      vault: has('vault') ? cut(g.vault(this.mats.oak, bands)) : null,
      gallery: cut(gallery),
      ceilingWood: gallery,
      fresco: has('fresco') ? cut(g.fresco()) : null,
      sky: has('sky') ? g.sky() : null,
    };
  }

  /** Woven runners down the walkways between rows of bays / tables. */
  private placeRunners(
    parts: Parts,
    spec: ArchitectureSpec,
    obstacles: Footprint[],
    inner: { minX: number; maxX: number; minZ: number; maxZ: number },
  ): void {
    const items = spec.bays.length
      ? spec.bays.map((b) => ({ x: b.x, z: b.z, hx: b.width / 2, rot: b.rotY }))
      : spec.tables.map((t) => ({ x: t.x, z: t.z, hx: t.width / 2, rot: t.rotY }));
    if (!items.length || items.some((i) => Math.abs(Math.sin(i.rot)) > 0.01)) return;
    const rows = uniqueSorted(items.map((i) => i.z));
    const x0 = Math.max(inner.minX + 0.6, Math.min(...items.map((i) => i.x - i.hx)) - 0.4);
    const x1 = Math.min(inner.maxX - 0.6, Math.max(...items.map((i) => i.x + i.hx)) + 0.4);
    const pitch = rows.length > 1 ? rows[1] - rows[0] : 4.4;
    const candidates = [rows[0] - pitch / 2];
    for (let i = 0; i < rows.length - 1; i++) candidates.push((rows[i] + rows[i + 1]) / 2);
    candidates.push(rows[rows.length - 1] + pitch / 2);
    const boxes = obstacles.map(footprintAABB).filter((a) => a.maxX > x0 && a.minX < x1);
    for (const zc of candidates) {
      let lo = inner.minZ + 0.4;
      let hi = inner.maxZ - 0.4;
      let blocked = false;
      for (const a of boxes) {
        if (a.minZ <= zc && a.maxZ >= zc) {
          blocked = true;
          break;
        }
        if (a.maxZ < zc) lo = Math.max(lo, a.maxZ);
        if (a.minZ > zc) hi = Math.min(hi, a.minZ);
      }
      if (blocked) continue;
      const width = Math.min(1.5, hi - lo - 0.3);
      if (width < 0.8) continue;
      addRunner(parts, (x0 + x1) / 2, (lo + hi) / 2, x1 - x0, width);
    }
  }

  private addStatic(geo: THREE.BufferGeometry, mat: THREE.Material, o: { receive?: boolean; cast?: boolean } = {}): THREE.Mesh {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = o.receive ?? true;
    mesh.castShadow = o.cast ?? false;
    this.group.add(mesh);
    return mesh;
  }

  setMood(mode: LightingMode): void {
    this.rig.setMood(mode);
  }

  update(dt: number, time: number): void {
    this.rig.update(dt);
    const mix = this.rig.daylightMix;
    this.poolMat.opacity = this.rig.poolOpacity;
    this.bulbMat.emissiveIntensity = this.rig.bulbEmissive;
    this.mats.wall.color.lerpColors(this.wallEvening, this.wallDay, mix);
    this.glassMat.emissive.lerpColors(GLASS_NIGHT, GLASS_DAY, mix);
    this.glassMat.emissiveIntensity = this.rig.windowGlow;
    if (this.signFaceMat) this.signFaceMat.emissiveIntensity = THREE.MathUtils.lerp(0.22, 0.05, mix);
    this.shafts.update(time, mix);
    this.ocShaft?.update(time, mix);
    if (this.ocPoolMat) {
      this.ocPoolMat.opacity = 0.34 * mix + 0.09 * (1 - mix);
      this.ocPoolMat.color.setRGB(1, THREE.MathUtils.lerp(0.82, 0.95, mix), THREE.MathUtils.lerp(1.0, 0.82, mix));
    }
    this.grand.update(mix, THREE.MathUtils.clamp(this.rig.bulbEmissive / 2.8, 0, 1));
    this.centrepiece?.update(dt);

    const dustMat = this.dust.material as THREE.PointsMaterial;
    dustMat.opacity = this.rig.dustOpacity;
    this.dust.visible = dustMat.opacity > 0.01;
    if (this.dust.visible) {
      const attr = this.dust.geometry.getAttribute('position') as THREE.BufferAttribute;
      const arr = attr.array as Float32Array;
      const spanY = this.dustSpanY;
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

  /** Frees every geometry, owned material and CanvasTexture. Shared MaterialSet entries are left alone. */
  dispose(scene?: THREE.Scene): void {
    this.rig.dispose();
    (scene ?? this.scene).remove(this.group);
    const geos = new Set<THREE.BufferGeometry>(this.ownedGeometries);
    this.group.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) geos.add(mesh.geometry);
    });
    for (const g of geos) g.dispose();
    this.bookends?.dispose();
    this.shafts.dispose();
    this.ocShaft?.dispose();
    this.centrepiece?.dispose();
    this.grand.dispose();
    for (const m of this.ownedMaterials) m.dispose();
    for (const t of this.ownedTextures) t.dispose();
    this.props.dispose();
    this.signMeshes.length = 0;
  }
}
