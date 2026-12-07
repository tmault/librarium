import * as THREE from 'three';
import type { ArchitectureSpec } from '../layoutEngine';
import { CEILING_Y_ROTUNDA, GALLERY_DEPTH, GALLERY_FLOOR_Y, SUN_DIR } from '../sceneConstants';
import { bakeVertexShade, box, isClear, pushXf, wallFrame, type Footprint, type Parts } from '../geomUtils';
import { addArchedWindow, type WindowInfo } from '../props/windows';
import { addWallSconce } from '../props/sconces';
import { circularOutline, windowShaftSource, type ShaftSource } from '../props/shafts';
import { buildPilaster, buildWallRun } from '../props/trim';
import { addColumn } from './columns';
import { buildGallery, type GalleryEdge } from './gallery';
import { addSpiralStair } from './spiralStair';
import { buildCofferGrid, spaced, sweepBand, type CofferSurface } from './coffers';
import type { RoomResult } from './roomTypes';

/**
 * The Grand Rotunda, three tiers under a Pantheon dome: book-lined ground
 * cases behind a ring of marble columns carrying a walnut gallery (iron
 * balustrade, two spiral stairs), arched upper cases, an entablature, a
 * clerestory drum, then a coffered dome — real recessed coffers with gilt
 * rosettes diminishing toward the crown — whose cap is a painted sky with
 * gilt ribs, opening to a glazed oculus that shows the real sky (sun by day,
 * stars and moon by night) and admits a volumetric shaft of light.
 */

const COL_R = 0.22;
const STAIR_R = 0.95;
const ENT_Y = 10.1;

export function buildGrandRotunda(parts: Parts, spec: ArchitectureSpec, obstacles: Footprint[]): RoomResult {
  const outer = Math.max(
    spec.rotundaRings[spec.rotundaRings.length - 1] ?? 9,
    ...spec.bays.map((b) => Math.hypot(b.x, b.z)),
    spec.centerRadius + 2,
  );
  const GY = GALLERY_FLOOR_Y;
  const GD = GALLERY_DEPTH;
  const R = outer + 4.5; // apothem of the drum
  const N = Math.max(24, Math.round((2 * Math.PI * R) / 4.4));
  const faceW = 2 * R * Math.tan(Math.PI / N);
  const Rv = R / Math.cos(Math.PI / N);
  const SPRING = CEILING_Y_ROTUNDA;

  // Floor + marquetry compass rose.
  const floor = new THREE.CircleGeometry(Rv + 0.2, N * 2);
  floor.rotateX(-Math.PI / 2);
  const inlay = new THREE.CircleGeometry(spec.centerRadius, 128);
  inlay.rotateX(-Math.PI / 2);
  inlay.translate(0, 0.004, 0);
  parts.inlay.push(inlay);

  const ang = (j: number) => (j / N) * Math.PI * 2;
  const polar = (r: number, a: number, y = 0) => new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r);

  // --- Spiral stairs: two, flanking the back of the drum, on the first clear faces ---
  const colliders: Footprint[] = [];
  const gaps: THREE.Vector3[] = [];
  const rIn = R - GD;
  const usedFaces = new Set<number>();
  for (const target of [-Math.PI / 2 - 0.8, -Math.PI / 2 + 0.8]) {
    const faces = Array.from({ length: N }, (_, j) => j).sort((a, b) => {
      const da = Math.abs(Math.atan2(Math.sin(ang(a + 0.5) - target), Math.cos(ang(a + 0.5) - target)));
      const db = Math.abs(Math.atan2(Math.sin(ang(b + 0.5) - target), Math.cos(ang(b + 0.5) - target)));
      return da - db;
    });
    for (const j of faces.slice(0, 6)) {
      if (usedFaces.has(j)) continue;
      const phi = ang(j + 0.5);
      const c = polar(rIn - STAIR_R + 0.06, phi);
      const fp: Footprint = { x: c.x, z: c.z, rotY: 0, hx: STAIR_R + 0.2, hz: STAIR_R + 0.2 };
      if (!isClear(fp, obstacles, 0.35)) continue;
      colliders.push(addSpiralStair(parts, c.x, c.z, STAIR_R, GY, phi, 1.1, target > -Math.PI / 2));
      gaps.push(polar(rIn, phi));
      usedFaces.add(j);
      break;
    }
  }

  // --- Drum faces: ground cases, gallery-level cases, entablature, clerestory, cornice ---
  const windows: WindowInfo[] = [];
  const lamps: THREE.Vector3[] = [];
  const pilW = 0.52;
  const winW = Math.min(1.5, faceW * 0.4);
  const up = (m: THREE.Matrix4, y: number) => new THREE.Matrix4().makeTranslation(0, y, 0).multiply(m);
  const colPositions: THREE.Vector3[] = [];
  for (let j = 0; j < N; j++) {
    const phi = ang(j + 0.5);
    const c = Math.cos(phi);
    const s = Math.sin(phi);
    const wall = new THREE.PlaneGeometry(faceW + 0.04, SPRING);
    wall.rotateY(Math.PI / 2 - phi);
    wall.translate(R * c, SPRING / 2, R * s);
    parts.plaster.push(wall);

    const d = new THREE.Vector3(-s, 0, c);
    const start = new THREE.Vector3(R * c, 0, R * s).addScaledVector(d, -faceW / 2);
    const m = wallFrame(start.x, start.z, -c, -s);
    const inset = pilW / 2 + 0.1;
    const insetM = m.clone().multiply(new THREE.Matrix4().makeTranslation(inset, 0, 0));
    const stairHere = usedFaces.has(j);
    buildWallRun(parts, insetM, faceW - inset * 2, { ladders: !stairHere && j % 3 === 0 ? 1 : 0 });
    buildPilaster(parts, m, 0, GY - 0.3, pilW);
    // Gallery storey: arched cases between slimmer pilasters.
    const mu = up(m, GY);
    buildWallRun(parts, up(insetM, GY), faceW - inset * 2, { arched: true, ladders: j % 4 === 2 ? 1 : 0 });
    buildPilaster(parts, mu, 0, ENT_Y - 0.55 - GY, pilW * 0.9);
    if (j % 2 === 1) {
      const fm = mu.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0, 0.2));
      lamps.push(addWallSconce(parts, fm, 0, 3.4));
    }
    // Entablature.
    const ent = [
      box(faceW + 0.12, 0.22, 0.42, faceW / 2, ENT_Y - 0.51, 0.21),
      bakeVertexShade(box(faceW + 0.14, 0.18, 0.56, faceW / 2, ENT_Y - 0.31, 0.28), 0.85),
      box(faceW + 0.16, 0.22, 0.7, faceW / 2, ENT_Y - 0.11, 0.35),
    ];
    pushXf(parts.darkEnv, m, ...ent);
    pushXf(parts.gilt, m, box(faceW + 0.13, 0.03, 0.02, faceW / 2, ENT_Y - 0.41, 0.43));
    // Clerestory drum: window per face, pilaster strip per vertex.
    windows.push(addArchedWindow(parts, m, faceW / 2, { width: winW, y0: 10.55, y1: 12.75 }));
    const stripH = SPRING - 0.45 - ENT_Y;
    pushXf(parts.darkEnv, m, box(0.44, stripH, 0.14, 0, ENT_Y + stripH / 2, 0.07));
    pushXf(parts.gilt, m, box(0.5, 0.05, 0.03, 0, SPRING - 0.6, 0.15));
    // Spring-line cornice with dentils, gilt fillet and a concealed cove light.
    const corn = [
      box(faceW + 0.12, 0.2, 0.32, faceW / 2, SPRING - 0.38, 0.16),
      bakeVertexShade(box(faceW + 0.14, 0.14, 0.52, faceW / 2, SPRING - 0.21, 0.26), 0.85),
      box(faceW + 0.16, 0.14, 0.76, faceW / 2, SPRING - 0.07, 0.38),
    ];
    const nd = Math.max(6, Math.round(faceW / 0.2));
    for (let k = 0; k < nd; k++) {
      corn.push(box(0.08, 0.1, 0.1, ((k + 0.5) / nd) * faceW, SPRING - 0.33, 0.37));
    }
    pushXf(parts.darkEnv, m, ...corn);
    pushXf(parts.gilt, m, box(faceW + 0.15, 0.025, 0.02, faceW / 2, SPRING - 0.27, 0.53));
    pushXf(parts.ceilingWood, m, bakeVertexShade(box(faceW + 0.18, 0.2, 0.06, faceW / 2, SPRING + 0.1, 0.74), 0.9));
    pushXf(parts.bulb, m, box(faceW, 0.025, 0.05, faceW / 2, SPRING + 0.02, 0.52));

    // Colonnade: a column under every drum vertex.
    const ca = ang(j);
    const cp = polar((rIn + 0.3) / Math.cos(Math.PI / N), ca);
    addColumn(parts, cp.x, cp.z, GY - 0.3, COL_R, { rotY: Math.PI / 2 - ca });
    colPositions.push(cp);
    colliders.push({ x: cp.x, z: cp.z, rotY: 0, hx: 0.34, hz: 0.34 });
    if (j % 2 === 0) {
      const toC = cp.clone().negate().normalize();
      const face = cp.clone().addScaledVector(toC, COL_R + 0.02);
      const fm = wallFrame(face.x, face.z, toC.x, toC.z);
      lamps.push(addWallSconce(parts, fm, 0, 2.75));
    }
  }

  // --- Gallery ring ---
  const edges: GalleryEdge[] = [];
  const rInV = rIn / Math.cos(Math.PI / N);
  for (let j = 0; j < N; j++) {
    const phi = ang(j + 0.5);
    edges.push({
      wa: polar(Rv, ang(j)),
      wb: polar(Rv, ang(j + 1)),
      a: polar(rInV, ang(j)),
      b: polar(rInV, ang(j + 1)),
      inward: new THREE.Vector3(-Math.cos(phi), 0, -Math.sin(phi)),
    });
  }
  buildGallery(parts, edges, { floorY: GY, gaps, columns: colPositions });

  // --- Coffered dome ---
  const Rd = R - 0.35;
  const rise = Rd * 0.96;
  const ro = THREE.MathUtils.clamp(R * 0.11, 1.5, 2.4);
  const eOc = Math.acos(ro / Rd);
  const yOc = SPRING + rise * Math.sin(eOc);
  const M = N;
  const surf: CofferSurface = {
    point: (u, e, out) => out.set(Rd * Math.cos(e) * Math.cos(u), SPRING + rise * Math.sin(e), Rd * Math.cos(e) * Math.sin(u)),
    inward: (u, e, out) =>
      out.set((-Math.cos(e) * Math.cos(u)) / Rd, -Math.sin(e) / rise, (-Math.cos(e) * Math.sin(u)) / Rd).normalize(),
  };
  const vs: number[] = [0.0];
  while (vs.length < 7) {
    const e = vs[vs.length - 1];
    const de = ((Math.cos(e) * Math.PI * 2) / M) * (Rd / rise) * 0.97;
    if (e + de > 1.05) break;
    vs.push(e + de);
  }
  const eTop = vs[vs.length - 1];
  const grid = buildCofferGrid(surf, { us: spaced(0, Math.PI * 2, M), vs, depth: 0.5, rib: 0.075, rosette: 0.1, uvScale: 2.4 });
  if (grid.coffers) parts.coffer.push(grid.coffers);
  parts.gilt.push(...grid.rosettes);

  // Painted-sky cap from the last coffer row to the oculus, with gilt ribs.
  const cap = new THREE.SphereGeometry(Rd, Math.max(64, M * 3), 14, 0, Math.PI * 2, Math.PI / 2 - eOc, eOc - eTop);
  cap.scale(1, rise / Rd, 1);
  cap.translate(0, SPRING, 0);
  parts.fresco.push(cap);
  for (let k = 0; k < M; k += 2) {
    const u = ang(k);
    const side = new THREE.Vector3(-Math.sin(u), 0, Math.cos(u));
    const path: THREE.Vector3[] = [];
    const nrm: THREE.Vector3[] = [];
    for (let s = 0; s <= 18; s++) {
      const e = eTop + ((eOc - eTop) * s) / 18;
      path.push(surf.point(u, e, new THREE.Vector3()));
      nrm.push(surf.inward(u, e, new THREE.Vector3()));
    }
    parts.gilt.push(sweepBand(path, (i) => nrm[i], 0.16, 0.08, side));
  }
  const ringAt = (e: number, tube: number, slot: 'gilt' | 'ceilingWood', inset = 0.06) => {
    const r = Rd * Math.cos(e) - inset;
    const g = new THREE.TorusGeometry(r, tube, 6, Math.max(96, M * 4));
    g.rotateX(Math.PI / 2);
    g.translate(0, SPRING + rise * Math.sin(e) - 0.02, 0);
    parts[slot].push(slot === 'ceilingWood' ? bakeVertexShade(g, 0.8) : g);
  };
  ringAt(eTop, 0.2, 'ceilingWood', 0.1);
  ringAt(eTop, 0.07, 'gilt', 0.28);
  ringAt(0.004, 0.09, 'gilt', 0.45);

  // Oculus: gilt rim, a short lantern drum, glazing bars and the sky disc.
  const lanternH = 1.8;
  parts.gilt.push(new THREE.TorusGeometry(ro + 0.05, 0.17, 8, 64).rotateX(Math.PI / 2).translate(0, yOc, 0));
  parts.ceilingWood.push(bakeVertexShade(new THREE.TorusGeometry(ro + 0.42, 0.22, 6, 64).rotateX(Math.PI / 2).translate(0, yOc - 0.12, 0), 0.75));
  const lantern = new THREE.CylinderGeometry(ro, ro, lanternH, 48, 1, true);
  lantern.translate(0, yOc + lanternH / 2, 0);
  flipFaces(lantern);
  parts.coffer.push(bakeVertexShade(lantern, 0.85));
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * Math.PI * 2;
    parts.gilt.push(box(0.06, lanternH, 0.06, Math.cos(a) * (ro - 0.04), yOc + lanternH / 2, Math.sin(a) * (ro - 0.04)));
  }
  const skyY = yOc + lanternH;
  const sky = new THREE.CircleGeometry(ro + 0.02, 48);
  sky.rotateX(Math.PI / 2);
  sky.translate(0, skyY, 0);
  parts.sky.push(sky);
  parts.iron.push(new THREE.TorusGeometry(ro * 0.55, 0.03, 4, 40).rotateX(Math.PI / 2).translate(0, skyY - 0.06, 0));
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI;
    const bar = box(ro * 2, 0.05, 0.04, 0, skyY - 0.06, 0);
    bar.rotateY(a);
    parts.iron.push(bar);
  }

  // --- Light: an oculus beam (steep, toward the compass rose) + sunny clerestory windows ---
  const ocDir = new THREE.Vector3(-0.2, -1, 0.09).normalize();
  const ocTop = skyY - 0.2;
  const ocLen = (ocTop / -ocDir.y) * 1.01;
  const ocShaft: ShaftSource = { outline: circularOutline(0, ocTop, 0, ro * 0.95, 20), maxLength: ocLen, dir: ocDir, spread: 1.12 };
  const land = new THREE.Vector3(0, ocTop, 0).addScaledVector(ocDir, ocTop / -ocDir.y);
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
  const shaftSources = windows
    .map((w) => ({ w, dot: w.inward.dot(Ldir) }))
    .filter((e) => e.dot > 0.45)
    .sort((a, b) => b.dot - a.dot)
    .slice(0, 5)
    .map(({ w }) => windowShaftSource(w, (p, dd) => clip(p.clone().addScaledVector(dd, 0.5), dd)))
    .filter((s): s is ShaftSource => !!s);

  const domeY = (x: number, z: number) => {
    const r = Math.min(Math.hypot(x, z) / Rd, 0.999);
    return SPRING + rise * Math.sqrt(1 - r * r) - 0.55;
  };
  const inner = rIn - 0.35;
  return {
    envelope: { kind: 'circle', radius: R, springY: SPRING, band: GD + 0.7, galleryCamY: GY - 0.6 },
    windows,
    lamps,
    shaftSources,
    anchorsFor: (x, z) => {
      if (Math.hypot(x, z) < ro + 0.4) {
        return [0, 1, 2].map((i) => {
          const a = (i / 3) * Math.PI * 2 + Math.PI / 6;
          return new THREE.Vector3(Math.cos(a) * (ro + 0.3), yOc - 0.15, Math.sin(a) * (ro + 0.3));
        });
      }
      return [new THREE.Vector3(x, domeY(x, z), z)];
    },
    inner: { minX: -inner, maxX: inner, minZ: -inner, maxZ: inner },
    floor,
    colliders,
    glowBands: { coveY0: SPRING, coveY1: SPRING + rise * 0.7, topY0: SPRING + rise * 0.55, topY1: yOc + 0.4 },
    oculus: { shaft: ocShaft, poolX: land.x, poolZ: land.z, poolR: ro * 1.25 },
    topY: skyY,
  };
}

/** Reverse winding and normals so an outward-facing surface renders from inside (FrontSide). */
function flipFaces(g: THREE.BufferGeometry): void {
  const idx = g.getIndex();
  if (idx) {
    const a = idx.array as Uint16Array | Uint32Array;
    for (let i = 0; i < a.length; i += 3) {
      const t = a[i + 1];
      a[i + 1] = a[i + 2];
      a[i + 2] = t;
    }
    idx.needsUpdate = true;
  }
  const n = g.getAttribute('normal') as THREE.BufferAttribute;
  for (let i = 0; i < n.count; i++) n.setXYZ(i, -n.getX(i), -n.getY(i), -n.getZ(i));
  n.needsUpdate = true;
}
