import * as THREE from 'three';
import { box, scaleUV, type Parts } from '../geomUtils';

/**
 * Free-standing marble columns for the gallery colonnades: square plinth,
 * Attic base (torus–scotia–torus), a fluted shaft with entasis and a
 * Composite-style capital (acanthus bell, gilt astragal and corner volutes,
 * moulded abacus). Marble parts go to `parts.marble`, gilding to `parts.gilt`.
 */

const FLUTES = 20;

/** Fluted, tapering shaft as one indexed grid (concave channels, narrow fillets). */
function flutedShaft(r: number, h: number, segPerFlute = 4): THREE.BufferGeometry {
  const S = FLUTES * segPerFlute;
  const rings = 5;
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let j = 0; j <= rings; j++) {
    const t = j / rings;
    const y = t * h;
    const R = r * (1 - 0.13 * Math.pow(t, 1.6));
    for (let i = 0; i <= S; i++) {
      const th = (i / S) * Math.PI * 2;
      const ch = Math.pow(Math.abs(Math.sin((FLUTES * th) / 2)), 0.55);
      const rr = R * (1 - 0.07 * ch);
      pos.push(Math.cos(th) * rr, y, Math.sin(th) * rr);
      uv.push(((i / S) * Math.PI * 2 * r) / 1.6, y / 1.6);
    }
  }
  for (let j = 0; j < rings; j++) {
    for (let i = 0; i < S; i++) {
      const a = j * (S + 1) + i;
      const b = a + S + 1;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function ring(r: number, tube: number, y: number, seg = 24): THREE.BufferGeometry {
  return new THREE.TorusGeometry(r, tube, 6, seg).rotateX(Math.PI / 2).translate(0, y, 0);
}

export interface ColumnOptions {
  /** Orientation of the square plinth / abacus. */
  rotY?: number;
}

/**
 * Add a column standing on y = 0 at (x, z), `height` to the top of the abacus.
 * Returns the column's shaft radius (for footprints / sconce mounting).
 */
export function addColumn(parts: Parts, x: number, z: number, height: number, r = 0.22, o: ColumnOptions = {}): number {
  const marble: THREE.BufferGeometry[] = [];
  const gilt: THREE.BufferGeometry[] = [];
  const W = r * 2.7;

  // Plinth + Attic base.
  marble.push(box(W, 0.26, W, 0, 0.13, 0, 1.6));
  marble.push(box(W * 0.94, 0.04, W * 0.94, 0, 0.28, 0, 1.6));
  marble.push(ring(r * 1.14, r * 0.17, 0.36));
  marble.push(scaleUV(new THREE.CylinderGeometry(r * 1.02, r * 1.1, 0.1, 24, 1, true).translate(0, 0.45, 0), 1, 0.1));
  marble.push(ring(r * 1.04, r * 0.12, 0.53));
  gilt.push(ring(r * 1.02, 0.012, 0.6, 28));

  // Capital block.
  const capH = Math.min(0.62, height * 0.13);
  const shaftY0 = 0.6;
  const shaftY1 = height - capH;
  const shaft = flutedShaft(r, shaftY1 - shaftY0);
  shaft.translate(0, shaftY0, 0);
  marble.push(shaft);
  const rTop = r * 0.87;
  gilt.push(ring(rTop * 1.04, 0.022, shaftY1 + 0.01, 28)); // astragal
  // Bell (kalathos).
  const bell = new THREE.LatheGeometry(
    [
      new THREE.Vector2(rTop, 0),
      new THREE.Vector2(rTop * 1.02, capH * 0.35),
      new THREE.Vector2(rTop * 1.14, capH * 0.62),
      new THREE.Vector2(rTop * 1.32, capH * 0.78),
    ],
    20,
  );
  bell.translate(0, shaftY1, 0);
  marble.push(scaleUV(bell, 1, 0.3));
  // Two tiers of acanthus leaves: flattened half-ellipsoids leaning outward.
  for (let tier = 0; tier < 2; tier++) {
    const n = 8;
    for (let k = 0; k < n; k++) {
      const a = ((k + tier * 0.5) / n) * Math.PI * 2;
      const leaf = new THREE.SphereGeometry(1, 6, 5, 0, Math.PI * 2, 0, Math.PI / 2);
      const lh = capH * (tier === 0 ? 0.5 : 0.62);
      leaf.scale(rTop * 0.42, lh, rTop * 0.16);
      leaf.rotateX(0.28 + tier * 0.1);
      leaf.translate(0, 0, rTop * (0.98 + tier * 0.05));
      leaf.rotateY(-a + Math.PI / 2);
      leaf.translate(0, shaftY1 + 0.02 + tier * capH * 0.18, 0);
      marble.push(leaf);
    }
  }
  // Corner volutes (gilt spirals approximated by two nested tori).
  const abY = shaftY1 + capH * 0.8;
  for (let k = 0; k < 4; k++) {
    const a = Math.PI / 4 + (k * Math.PI) / 2;
    const d = rTop * 1.42;
    for (const [rv, tb] of [[0.075, 0.018], [0.038, 0.014]] as const) {
      const vol = new THREE.TorusGeometry(rv * (r / 0.22), tb, 5, 14);
      vol.rotateY(-a + Math.PI / 2);
      vol.translate(Math.cos(a) * d, abY - 0.04, Math.sin(a) * d);
      gilt.push(vol);
    }
  }
  // Abacus: concave-ish moulded slab (two tiers) with a gilt fillet.
  marble.push(box(W * 1.08, capH * 0.12, W * 1.08, 0, abY + capH * 0.06, 0, 1.6));
  marble.push(box(W * 1.16, capH * 0.1, W * 1.16, 0, abY + capH * 0.17, 0, 1.6));
  gilt.push(box(W * 1.1, 0.014, W * 1.1, 0, abY + capH * 0.12, 0));

  const m = new THREE.Matrix4().makeRotationY(o.rotY ?? 0).setPosition(x, 0, z);
  for (const g of marble) parts.marble.push(g.applyMatrix4(m));
  for (const g of gilt) parts.gilt.push(g.applyMatrix4(m));
  return r;
}
