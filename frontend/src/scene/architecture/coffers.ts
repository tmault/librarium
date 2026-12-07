import * as THREE from 'three';

/**
 * Real-geometry coffering on any parametric surface (dome, barrel vault, flat
 * ceiling): each cell is a stepped, recessed panel — flat rib band, sloped
 * outer reveal, ledge, sloped inner reveal, sunk back panel — with baked
 * vertex-colour AO deepening toward the back, plus a gilt rosette per cell.
 * All quads are emitted into one indexed geometry (one draw call per material).
 */

export interface CofferSurface {
  /** Point on the rib plane at parameters (u, v). */
  point(u: number, v: number, out: THREE.Vector3): THREE.Vector3;
  /** Unit normal pointing into the room at (u, v). */
  inward(u: number, v: number, out: THREE.Vector3): THREE.Vector3;
}

export interface CofferGridOptions {
  /** Cell boundaries along u and v (n+1 values each for n cells). */
  us: number[];
  vs: number[];
  /** Recess depth in metres. */
  depth: number;
  /** Rib half-width as a fraction of the cell (each side). */
  rib?: number;
  /** Skip a cell (e.g. a skylight pane goes there instead). */
  skip?: (i: number, j: number) => boolean;
  /** Rosette radius as a fraction of the smaller cell side (0 = none). */
  rosette?: number;
  /** World metres per texture repeat. */
  uvScale?: number;
}

export interface CofferCell {
  i: number;
  j: number;
  /** Centre of the cell on the rib plane, its inward normal and metric size. */
  center: THREE.Vector3;
  normal: THREE.Vector3;
  sizeU: number;
  sizeV: number;
  /** Corners on the rib plane (u0v0, u1v0, u1v1, u0v1). */
  corners: THREE.Vector3[];
}

export interface CofferGridResult {
  coffers: THREE.BufferGeometry | null;
  rosettes: THREE.BufferGeometry[];
  cells: CofferCell[];
  skipped: CofferCell[];
}

class QuadWriter {
  pos: number[] = [];
  nrm: number[] = [];
  col: number[] = [];
  uv: number[] = [];
  idx: number[] = [];
  private e1 = new THREE.Vector3();
  private e2 = new THREE.Vector3();
  private n = new THREE.Vector3();

  constructor(private uvScale: number) {}

  /** Quad a-b-c-d (any winding) facing `want`; shade per corner. */
  quad(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, want: THREE.Vector3, shade: [number, number, number, number]): void {
    this.e1.subVectors(b, a);
    this.e2.subVectors(d, a);
    this.n.crossVectors(this.e1, this.e2);
    if (this.n.lengthSq() < 1e-12) {
      this.e1.subVectors(c, b);
      this.e2.subVectors(a, b);
      this.n.crossVectors(this.e2, this.e1);
    }
    this.n.normalize();
    let verts = [a, b, c, d];
    let shades = shade;
    if (this.n.dot(want) < 0) {
      verts = [a, d, c, b];
      shades = [shade[0], shade[3], shade[2], shade[1]];
      this.n.negate();
    }
    const base = this.pos.length / 3;
    const s = 1 / this.uvScale;
    // Planar UVs in the quad's own tangent frame (metres).
    const t1 = this.e1.subVectors(verts[1], verts[0]).normalize();
    const t2 = this.e2.crossVectors(this.n, t1);
    for (let k = 0; k < 4; k++) {
      const p = verts[k];
      this.pos.push(p.x, p.y, p.z);
      this.nrm.push(this.n.x, this.n.y, this.n.z);
      this.col.push(shades[k], shades[k], shades[k]);
      this.uv.push((p.dot(t1) + p.y * 0.13) * s, (p.dot(t2) + p.x * 0.07) * s);
    }
    this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  build(): THREE.BufferGeometry | null {
    if (!this.pos.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

/** Stepped recess profile: [inset fraction of the cell, depth fraction, AO shade]. */
const LEVELS: Array<[number, number, number]> = [
  [0, 0, 1.0],
  [1, 0, 0.98], // rib edge (inset = rib)
  [1.55, 0.45, 0.78],
  [2.05, 0.45, 0.74],
  [2.6, 1, 0.6],
];

export function buildCofferGrid(surface: CofferSurface, o: CofferGridOptions): CofferGridResult {
  const rib = o.rib ?? 0.07;
  const w = new QuadWriter(o.uvScale ?? 1.6);
  const rosettes: THREE.BufferGeometry[] = [];
  const cells: CofferCell[] = [];
  const skipped: CofferCell[] = [];
  const tmpN = new THREE.Vector3();
  const nu = o.us.length - 1;
  const nv = o.vs.length - 1;

  const P = (u: number, v: number, depth: number) => {
    const p = surface.point(u, v, new THREE.Vector3());
    surface.inward(u, v, tmpN);
    return p.addScaledVector(tmpN, -depth);
  };

  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      const u0 = o.us[i], u1 = o.us[i + 1];
      const v0 = o.vs[j], v1 = o.vs[j + 1];
      const uc = (u0 + u1) / 2, vc = (v0 + v1) / 2;
      const center = surface.point(uc, vc, new THREE.Vector3());
      const normal = surface.inward(uc, vc, new THREE.Vector3());
      const corners = [P(u0, v0, 0), P(u1, v0, 0), P(u1, v1, 0), P(u0, v1, 0)];
      const sizeU = corners[0].distanceTo(corners[1]);
      const sizeV = corners[0].distanceTo(corners[3]);
      const cell: CofferCell = { i, j, center, normal, sizeU, sizeV, corners };
      if (o.skip?.(i, j)) {
        skipped.push(cell);
        continue;
      }
      cells.push(cell);
      // Rings of corner points per level.
      const rings: THREE.Vector3[][] = LEVELS.map(([f, df]) => {
        const iu = Math.min(0.45, f * rib) * (u1 - u0);
        const iv = Math.min(0.45, f * rib * (sizeU / Math.max(sizeV, 1e-3))) * (v1 - v0);
        const d = df * o.depth;
        return [P(u0 + iu, v0 + iv, d), P(u1 - iu, v0 + iv, d), P(u1 - iu, v1 - iv, d), P(u0 + iu, v1 - iv, d)];
      });
      for (let l = 0; l < rings.length - 1; l++) {
        const a = rings[l], b = rings[l + 1];
        const sa = LEVELS[l][2], sb = LEVELS[l + 1][2];
        for (let k = 0; k < 4; k++) {
          const k1 = (k + 1) % 4;
          w.quad(a[k], a[k1], b[k1], b[k], normal, [sa, sa, sb, sb]);
        }
      }
      const back = rings[rings.length - 1];
      const sBack = LEVELS[LEVELS.length - 1][2] * 0.92;
      w.quad(back[0], back[1], back[2], back[3], normal, [sBack, sBack, sBack, sBack]);

      if (o.rosette && o.rosette > 0) {
        const r = Math.min(sizeU, sizeV) * o.rosette;
        const bc = P(uc, vc, o.depth);
        const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal);
        const disc = new THREE.CylinderGeometry(r, r * 0.82, r * 0.22, 10);
        disc.translate(0, r * 0.11, 0);
        const boss = new THREE.ConeGeometry(r * 0.42, r * 0.5, 8);
        boss.translate(0, r * 0.45, 0);
        for (const g of [disc, boss]) {
          g.applyQuaternion(q);
          g.translate(bc.x, bc.y, bc.z);
          rosettes.push(g);
        }
      }
    }
  }
  return { coffers: w.build(), rosettes, cells, skipped };
}

/** Evenly spaced boundaries a..b in n cells. */
export function spaced(a: number, b: number, n: number): number[] {
  return Array.from({ length: n + 1 }, (_, k) => a + ((b - a) * k) / n);
}

/** Closed quad-section prism between four bottom corners (CCW from above) and a height span. Indexed, flat normals. */
export function prism(corners: THREE.Vector3[], y0: number, y1: number, shadeBottom = 0.7, shadeTop = 1): THREE.BufferGeometry {
  const w = new QuadWriter(1.2);
  const lo = corners.map((c) => new THREE.Vector3(c.x, y0, c.z));
  const hi = corners.map((c) => new THREE.Vector3(c.x, y1, c.z));
  const ctr = new THREE.Vector3();
  for (const c of lo) ctr.add(c);
  ctr.multiplyScalar(1 / lo.length);
  ctr.y = (y0 + y1) / 2;
  const n = corners.length;
  for (let k = 0; k < n; k++) {
    const k1 = (k + 1) % n;
    const mid = lo[k].clone().add(lo[k1]).multiplyScalar(0.5);
    const out = mid.sub(ctr).setY(0).normalize();
    w.quad(lo[k], lo[k1], hi[k1], hi[k], out, [shadeBottom, shadeBottom, shadeTop, shadeTop]);
  }
  if (n === 4) {
    w.quad(hi[0], hi[1], hi[2], hi[3], new THREE.Vector3(0, 1, 0), [shadeTop, shadeTop, shadeTop, shadeTop]);
    w.quad(lo[0], lo[1], lo[2], lo[3], new THREE.Vector3(0, -1, 0), [shadeBottom, shadeBottom, shadeBottom, shadeBottom]);
  }
  return w.build()!;
}

/**
 * Sweep a rectangular section (width across the path, depth along `inward`)
 * along a polyline — used for transverse arches and dome ribs. Indexed.
 */
export function sweepBand(
  path: THREE.Vector3[],
  inwardAt: (k: number) => THREE.Vector3,
  width: number,
  depth: number,
  side: THREE.Vector3,
  shade = 1,
): THREE.BufferGeometry {
  const w = new QuadWriter(1.2);
  const hw = width / 2;
  const ring = (k: number) => {
    const p = path[k];
    const n = inwardAt(k);
    const a = p.clone().addScaledVector(side, -hw);
    const b = p.clone().addScaledVector(side, hw);
    return [a, b, b.clone().addScaledVector(n, depth), a.clone().addScaledVector(n, depth)];
  };
  let prev = ring(0);
  for (let k = 1; k < path.length; k++) {
    const cur = ring(k);
    const n = inwardAt(k);
    // Soffit (facing inward), and the two sides.
    w.quad(prev[3], prev[2], cur[2], cur[3], n, [shade, shade, shade, shade]);
    w.quad(prev[0], prev[3], cur[3], cur[0], side.clone().negate(), [shade * 0.8, shade * 0.9, shade * 0.9, shade * 0.8]);
    w.quad(prev[1], prev[2], cur[2], cur[1], side, [shade * 0.8, shade * 0.9, shade * 0.9, shade * 0.8]);
    prev = cur;
  }
  return w.build()!;
}
