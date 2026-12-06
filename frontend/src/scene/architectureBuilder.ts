import * as THREE from 'three';
import type { LightingMode } from '../types/library';
import type { ArchitectureSpec, WorldBounds } from './layoutEngine';
import { LightingRig } from './lightingRig';
import { makeGlowTexture, mulberry32, type MaterialSet } from './materials';
import { CEILING_Y_HALL, CEILING_Y_ROTUNDA, ROOM_MARGIN, SUN_DIR } from './sceneConstants';
import {
  applyCameraDitherFade,
  applyEnvelopeCutaway,
  bakeVertexShade,
  box,
  createParts,
  isClear,
  mergeClean,
  pushXf,
  wallFrame,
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
import { addBankerLamp, addPendant, addWallSconce } from './props/sconces';
import { LightShafts, circularOutline, windowShaftSource, type ShaftSource } from './props/shafts';
import { buildSigns } from './props/signs';
import { WALL_CASE_DEPTH, buildBookcase, buildDisplayTable, buildPilaster, buildWallRun } from './props/trim';
import { addArchedWindow, type WindowInfo } from './props/windows';

/**
 * Builds the heirloom reading room around a LayoutResult's architecture spec:
 * a properly scaled hall (coffered timber ceiling, clerestory windows,
 * book-lined perimeter cases) or a domed rotunda (fluted pilasters, arched
 * cases, coffered dome + oculus), sculpted walnut bays with baked AO, rolling
 * ladders, reading tables, rugs, lamps, a rotating armillary centrepiece,
 * daylight god-rays, one-atlas section signs and brass bookends.
 *
 * Almost everything merges into one mesh per material slot, keeping the
 * architecture's main-pass draw calls in the mid-20s for every layout.
 */

interface RoomResult {
  envelope: EnvelopeShape;
  windows: WindowInfo[];
  lamps: THREE.Vector3[];
  shaftSources: ShaftSource[];
  /** Ceiling anchor for a pendant cord above (x, z). */
  anchorsFor(x: number, z: number): THREE.Vector3[];
  /** Interior rectangle usable by free-standing props. */
  inner: { minX: number; maxX: number; minZ: number; maxZ: number };
}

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
  private domeMat: THREE.MeshStandardMaterial | null = null;
  private shafts: LightShafts;
  private centrepiece: RotundaCentrepiece | null = null;
  private bookends: THREE.InstancedMesh | null = null;
  private wallEvening = new THREE.Color('#6e5f4a');
  private wallDay = new THREE.Color('#ffffff');
  private domeEvening = new THREE.Color('#5c4e3c');
  private domeDay = new THREE.Color('#fff8ec');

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

    // --- Room envelope ---
    this.glassMat = this.props.windowGlass();
    const room = isRotunda ? this.buildRotunda(parts, spec) : this.buildHall(parts, bounds);
    lampPositions.push(...room.lamps);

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

    const obstacles: Footprint[] = [...bayFootprints, ...ladderFootprints, ...tableFootprints, ...floorSigns];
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
    }

    // --- Pendants: lifted to 4.6–5.2 m on dither-faded cords ---
    const poolParts: THREE.BufferGeometry[] = [];
    for (const lamp of spec.lamps) {
      if (lamp.kind !== 'pendant') continue;
      const y = THREE.MathUtils.clamp(lamp.y + 1.0, 4.6, 5.2);
      lampPositions.push(addPendant(parts, lamp.x, y, lamp.z, room.anchorsFor(lamp.x, lamp.z)));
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
      dome: this.domeMat,
      signFace: this.signFaceMat,
    };
    const colorSlots = new Set<PartSlot>(['walnut', 'oak', 'darkEnv']);
    const shadowSlots = new Set<PartSlot>(['walnut', 'walnutFade', 'oak', 'leather', 'paper']);
    const noReceive = new Set<PartSlot>(['bulb', 'glass', 'signFace']);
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
  // Rectangular reading hall (Grand Stacks & Bookstore)
  // -------------------------------------------------------------------------

  private buildHall(parts: Parts, bounds: WorldBounds): RoomResult {
    const minX = bounds.minX - ROOM_MARGIN;
    const maxX = bounds.maxX + ROOM_MARGIN;
    const minZ = bounds.minZ - ROOM_MARGIN;
    const maxZ = bounds.maxZ + ROOM_MARGIN;
    const lenX = maxX - minX;
    const lenZ = maxZ - minZ;
    const cx = (minX + maxX) / 2;
    const cz = (minZ + maxZ) / 2;
    const H = CEILING_Y_HALL;
    const CD = WALL_CASE_DEPTH;

    // Floor.
    const floorGeo = new THREE.PlaneGeometry(lenX, lenZ);
    floorGeo.rotateX(-Math.PI / 2);
    floorGeo.translate(cx, 0, cz);
    this.addStatic(floorGeo, this.mats.floor, { receive: true });

    // Plaster shell (outward normals + BackSide material = visible from inside only).
    const walls: Array<[number, number, number, number]> = [
      // [rotY, x, z, width]
      [Math.PI / 2, maxX, cz, lenZ],
      [-Math.PI / 2, minX, cz, lenZ],
      [0, cx, maxZ, lenX],
      [Math.PI, cx, minZ, lenX],
    ];
    for (const [rot, x, z, w] of walls) {
      const g = new THREE.PlaneGeometry(w, H);
      g.rotateY(rot);
      g.translate(x, H / 2, z);
      parts.plaster.push(g);
    }
    const ceil = new THREE.PlaneGeometry(lenX, lenZ);
    ceil.rotateX(-Math.PI / 2);
    ceil.translate(cx, H, cz);
    parts.plaster.push(ceil);

    // Wall frames: local +X along the wall, +Z inward.
    const frames = {
      px: { m: wallFrame(maxX, minZ + CD, -1, 0), len: lenZ - 2 * CD },
      nx: { m: wallFrame(minX, maxZ - CD, 1, 0), len: lenZ - 2 * CD },
      pz: { m: wallFrame(maxX, maxZ, 0, -1), len: lenX },
      nz: { m: wallFrame(minX, minZ, 0, 1), len: lenX },
    };
    for (const f of Object.values(frames)) {
      buildWallRun(parts, f.m, f.len, { ladders: Math.max(1, Math.floor(f.len / 9)) });
    }

    // Arched clerestory windows on ±X walls with sconces between them.
    const windows: WindowInfo[] = [];
    const lamps: THREE.Vector3[] = [];
    for (const key of ['px', 'nx'] as const) {
      const f = frames[key];
      const n = Math.max(1, Math.floor((f.len - 1.5) / 4.4));
      const step = f.len / n;
      for (let i = 0; i < n; i++) {
        windows.push(addArchedWindow(parts, f.m, step * (i + 0.5), { width: 1.5, y0: 5.2, y1: 7.4 }));
        if (i > 0) lamps.push(addWallSconce(parts, f.m, step * i, 4.75));
      }
      if (n === 1) for (const t of [0.2, 0.8]) lamps.push(addWallSconce(parts, f.m, f.len * t, 4.75));
    }
    for (const key of ['pz', 'nz'] as const) {
      const f = frames[key];
      const n = Math.max(2, Math.round(f.len / 6));
      for (let i = 0; i < n; i++) lamps.push(addWallSconce(parts, f.m, (f.len * (i + 0.5)) / n, 4.75));
    }

    // Coffered timber ceiling: main beams along Z, cross beams along X, perimeter crown.
    const dark: THREE.BufferGeometry[] = [];
    const nMain = Math.max(2, Math.round(lenX / 4.2));
    for (let i = 1; i < nMain; i++) {
      const x = minX + (i * lenX) / nMain;
      dark.push(bakeVertexShade(box(0.34, 0.5, lenZ, x, H - 0.25, cz, 2.4), 0.92));
      dark.push(box(0.4, 0.06, lenZ, x, H - 0.52, cz, 2.4));
      // Corbels where the beam meets the ±Z walls.
      for (const sz of [-1, 1]) {
        dark.push(box(0.4, 0.7, 0.6, x, H - 0.85, sz > 0 ? maxZ - 0.3 : minZ + 0.3));
      }
    }
    const nCross = Math.max(2, Math.round(lenZ / 4.2));
    for (let j = 1; j < nCross; j++) {
      const z = minZ + (j * lenZ) / nCross;
      dark.push(bakeVertexShade(box(lenX, 0.34, 0.24, cx, H - 0.17, z, 2.4), 0.88));
    }
    for (const f of Object.values(frames)) {
      const L = f.len + 2 * CD + 0.4;
      const local = [
        box(L, 0.16, 0.18, f.len / 2, H - 0.08, 0.09),
        bakeVertexShade(box(L, 0.1, 0.3, f.len / 2, H - 0.21, 0.15), 0.85),
        box(L, 0.08, 0.4, f.len / 2, H - 0.3, 0.2),
      ];
      pushXf(dark, f.m, ...local);
    }
    parts.darkEnv.push(...dark);

    const clip = (p: THREE.Vector3, d: THREE.Vector3) => {
      let t = Infinity;
      if (d.x < -1e-4) t = Math.min(t, (minX + 1 - p.x) / d.x);
      if (d.x > 1e-4) t = Math.min(t, (maxX - 1 - p.x) / d.x);
      if (d.z < -1e-4) t = Math.min(t, (minZ + 1 - p.z) / d.z);
      if (d.z > 1e-4) t = Math.min(t, (maxZ - 1 - p.z) / d.z);
      return t;
    };
    const shaftSources = windows
      .map((w) => windowShaftSource(w, clip))
      .filter((s): s is ShaftSource => !!s);

    return {
      envelope: { kind: 'rect', minX, maxX, minZ, maxZ, ceilY: H, band: 1.3 },
      windows,
      lamps,
      shaftSources,
      anchorsFor: (x, z) => [new THREE.Vector3(x, H, z)],
      inner: { minX: minX + 1.4, maxX: maxX - 1.4, minZ: minZ + 1.4, maxZ: maxZ - 1.4 },
    };
  }

  // -------------------------------------------------------------------------
  // Grand Rotunda: N-gon drum, arched cases, fluted pilasters, coffered dome
  // -------------------------------------------------------------------------

  private buildRotunda(parts: Parts, spec: ArchitectureSpec): RoomResult {
    const outer = Math.max(
      spec.rotundaRings[spec.rotundaRings.length - 1] ?? 9,
      ...spec.bays.map((b) => Math.hypot(b.x, b.z)),
      spec.centerRadius + 2,
    );
    const R = outer + 4.5; // apothem of the drum
    const N = Math.max(24, Math.round((2 * Math.PI * R) / 4.4));
    const faceW = 2 * R * Math.tan(Math.PI / N);
    const Rv = R / Math.cos(Math.PI / N);
    const SPRING = CEILING_Y_ROTUNDA;
    const rise = THREE.MathUtils.clamp(R * 0.42, 5, 14);
    const ro = THREE.MathUtils.clamp(R * 0.09, 1.4, 3);
    const thetaOc = Math.asin(ro / Rv);
    const yOc = SPRING + rise * Math.cos(thetaOc);

    // Floor + marquetry compass rose.
    const floorGeo = new THREE.CircleGeometry(Rv + 0.2, N * 2);
    floorGeo.rotateX(-Math.PI / 2);
    this.addStatic(floorGeo, this.mats.floor, { receive: true });
    const inlay = new THREE.CircleGeometry(spec.centerRadius, 128);
    inlay.rotateX(-Math.PI / 2);
    inlay.translate(0, 0.004, 0);
    parts.inlay.push(inlay);

    const windows: WindowInfo[] = [];
    const lamps: THREE.Vector3[] = [];
    const pilW = 0.56;
    const winW = Math.min(1.5, faceW * 0.42);
    for (let j = 0; j < N; j++) {
      const phi = ((j + 0.5) / N) * Math.PI * 2;
      const c = Math.cos(phi);
      const s = Math.sin(phi);
      // Plaster face (outward normal; BackSide material).
      const wall = new THREE.PlaneGeometry(faceW + 0.04, SPRING);
      wall.rotateY(Math.PI / 2 - phi);
      wall.translate(R * c, SPRING / 2, R * s);
      parts.plaster.push(wall);

      // Face frame: start vertex at local x = 0.
      const d = new THREE.Vector3(-s, 0, c);
      const start = new THREE.Vector3(R * c, 0, R * s).addScaledVector(d, -faceW / 2);
      const m = wallFrame(start.x, start.z, -c, -s);
      const inset = pilW / 2 + 0.1;
      buildWallRun(parts, m.clone().multiply(new THREE.Matrix4().makeTranslation(inset, 0, 0)), faceW - inset * 2, {
        arched: true,
        ladders: j % 3 === 0 ? 1 : 0,
      });
      buildPilaster(parts, m, 0, SPRING - 0.47, pilW);
      windows.push(addArchedWindow(parts, m, faceW / 2, { width: winW, y0: 6.4, y1: 9.5 }));
      if (j % 2 === 0) lamps.push(addWallSconce(parts, m, faceW / 2, 5.35));
      // Entablature below the dome's spring line.
      const ent = [
        box(faceW + 0.12, 0.22, 0.42, faceW / 2, SPRING - 0.51, 0.21),
        bakeVertexShade(box(faceW + 0.14, 0.18, 0.56, faceW / 2, SPRING - 0.31, 0.28), 0.85),
        box(faceW + 0.16, 0.22, 0.7, faceW / 2, SPRING - 0.11, 0.35),
      ];
      pushXf(parts.darkEnv, m, ...ent);
      pushXf(parts.brassEnv, m, box(faceW + 0.13, 0.03, 0.02, faceW / 2, SPRING - 0.41, 0.43));
    }

    // Coffered dome (BackSide) + oculus lantern.
    const domeGeo = new THREE.SphereGeometry(Rv, Math.max(64, N * 2), 20, 0, Math.PI * 2, thetaOc, Math.PI / 2 - thetaOc);
    domeGeo.scale(1, rise / Rv, 1);
    domeGeo.translate(0, SPRING, 0);
    parts.dome.push(domeGeo);
    const lantern = new THREE.CylinderGeometry(ro, ro, 0.6, 48, 1, true);
    lantern.translate(0, yOc + 0.3, 0);
    parts.dome.push(lantern);
    this.domeMat = this.props.domeCoffer(N);

    const sky = new THREE.CircleGeometry(ro, 48);
    sky.rotateX(Math.PI / 2);
    sky.translate(0, yOc + 0.6, 0);
    parts.glass.push(sky);
    parts.brassEnv.push(new THREE.TorusGeometry(ro, 0.1, 8, 64).rotateX(Math.PI / 2).translate(0, yOc, 0));
    parts.brassEnv.push(new THREE.TorusGeometry(ro + 0.25, 0.05, 6, 64).rotateX(Math.PI / 2).translate(0, yOc - 0.05, 0));

    // Dome ribs: meridians on every second pilaster, three latitude rings.
    const eMax = Math.PI / 2 - thetaOc;
    for (let k = 0; k < N; k += 2) {
      const rib = new THREE.TorusGeometry(Rv - 0.12, 0.1, 5, 28, eMax);
      rib.scale(1, rise / Rv, 1);
      rib.rotateY(-(k / N) * Math.PI * 2);
      rib.translate(0, SPRING, 0);
      parts.darkEnv.push(rib);
    }
    for (const t of [0.3, 0.58, 0.82]) {
      const e = eMax * t;
      const ringG = new THREE.TorusGeometry(Rv * Math.cos(e) - 0.12, 0.08, 5, Math.max(64, N * 2));
      ringG.rotateX(Math.PI / 2);
      ringG.translate(0, SPRING + rise * Math.sin(e) - 0.02, 0);
      parts.darkEnv.push(ringG);
    }

    // Daylight: oculus shaft + the most sun-facing drum windows.
    const clip = (p: THREE.Vector3, dir: THREE.Vector3) => {
      const a = dir.x * dir.x + dir.z * dir.z;
      if (a < 1e-6) return 100;
      const b = 2 * (p.x * dir.x + p.z * dir.z);
      const cc = p.x * p.x + p.z * p.z - (R - 1) * (R - 1);
      const disc = b * b - 4 * a * cc;
      if (disc < 0) return 0;
      return (-b + Math.sqrt(disc)) / (2 * a);
    };
    const Ldir = SUN_DIR.clone().negate();
    const shaftSources: ShaftSource[] = [];
    const oc = new THREE.Vector3(0, yOc, 0);
    shaftSources.push({ outline: circularOutline(0, yOc, 0, ro * 0.92, 10), maxLength: clip(oc, Ldir) });
    const sunny = windows
      .map((w) => ({ w, dot: w.inward.dot(Ldir) }))
      .filter((e) => e.dot > 0.45)
      .sort((a, b) => b.dot - a.dot)
      .slice(0, 5);
    for (const { w } of sunny) {
      const src = windowShaftSource(w, (p, dd) => clip(p.clone().addScaledVector(dd, 0.5), dd));
      if (src) shaftSources.push(src);
    }

    const domeY = (x: number, z: number) => {
      const r = Math.min(Math.hypot(x, z) / Rv, 0.999);
      return SPRING + rise * Math.sqrt(1 - r * r);
    };
    const inner = R - 1.6;
    return {
      envelope: { kind: 'circle', radius: R, springY: SPRING, band: 1.4 },
      windows,
      lamps,
      shaftSources,
      anchorsFor: (x, z) => {
        if (Math.hypot(x, z) < ro + 0.4) {
          // Centre pendant: three cords splayed to the oculus rim.
          return [0, 1, 2].map((i) => {
            const a = (i / 3) * Math.PI * 2 + Math.PI / 6;
            return new THREE.Vector3(Math.cos(a) * (ro + 0.25), yOc - 0.05, Math.sin(a) * (ro + 0.25));
          });
        }
        return [new THREE.Vector3(x, domeY(x, z) - 0.15, z)];
      },
      inner: { minX: -inner, maxX: inner, minZ: -inner, maxZ: inner },
    };
  }

  // -------------------------------------------------------------------------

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
    if (this.domeMat) this.domeMat.color.lerpColors(this.domeEvening, this.domeDay, mix);
    this.glassMat.emissive.lerpColors(GLASS_NIGHT, GLASS_DAY, mix);
    this.glassMat.emissiveIntensity = this.rig.windowGlow;
    if (this.signFaceMat) this.signFaceMat.emissiveIntensity = THREE.MathUtils.lerp(0.22, 0.05, mix);
    this.shafts.update(time, mix);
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
    this.centrepiece?.dispose();
    for (const m of this.ownedMaterials) m.dispose();
    for (const t of this.ownedTextures) t.dispose();
    this.props.dispose();
    this.signMeshes.length = 0;
  }
}
