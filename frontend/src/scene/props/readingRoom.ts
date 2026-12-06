import * as THREE from 'three';
import { bakeVertexShade, box, cyl, frameY, pushXf, remapUV, scaleUV, type Footprint, type Parts } from '../geomUtils';
import { addBankerLamp } from './sconces';

/**
 * Walnut reading tables with turned legs, oxblood leather blotters, an open
 * reference book and a banker's lamp, flanked by leather-seated library
 * chairs. Merged into the walnut / leather / paper / brass buckets.
 */

export const READING_TABLE = { length: 1.8, depth: 0.95, height: 0.76 };

const LEG_PROFILE: Array<[number, number]> = [
  [0.026, 0], [0.032, 0.015], [0.026, 0.04], [0.02, 0.1], [0.028, 0.17], [0.036, 0.24], [0.03, 0.29],
  [0.022, 0.38], [0.03, 0.46], [0.038, 0.52], [0.038, 0.6], [0.034, 0.62],
];

function turnedLeg(x: number, z: number, height: number): THREE.BufferGeometry {
  const scale = height / 0.62;
  const g = new THREE.LatheGeometry(LEG_PROFILE.map(([r, y]) => new THREE.Vector2(r, y * scale)), 10);
  scaleUV(g, 0.25, height / 1.2);
  g.translate(x, 0, z);
  return g;
}

/** Library chair facing local +Z (the sitter looks toward +Z). */
function addChair(parts: Parts, m: THREE.Matrix4): void {
  const wood: THREE.BufferGeometry[] = [];
  const leather: THREE.BufferGeometry[] = [];
  const seatY = 0.46;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const leg = cyl(0.016, 0.022, seatY - 0.05, sx * 0.2, (seatY - 0.05) / 2, sz * 0.19, 8);
      wood.push(scaleUV(leg, 0.3, 0.4));
    }
    // Raked back posts.
    const post = box(0.035, 0.52, 0.035, 0, 0, 0, 1.2);
    post.rotateX(-0.1);
    post.translate(sx * 0.2, seatY + 0.24, -0.215);
    wood.push(post);
  }
  wood.push(box(0.46, 0.05, 0.44, 0, seatY - 0.04, 0));
  wood.push(box(0.4, 0.025, 0.025, 0, 0.14, 0.19));
  wood.push(box(0.4, 0.025, 0.025, 0, 0.14, -0.19));
  const rail = box(0.46, 0.08, 0.03, 0, 0, 0);
  rail.rotateX(-0.1);
  rail.translate(0, seatY + 0.47, -0.24);
  wood.push(rail);
  const seat = new THREE.BoxGeometry(0.42, 0.05, 0.4);
  remapUV(seat, 0.0, 0.25, 0.22, 0.6);
  seat.translate(0, seatY + 0.01, 0.01);
  leather.push(seat);
  const back = new THREE.BoxGeometry(0.36, 0.3, 0.025);
  remapUV(back, 0.25, 0.3, 0.45, 0.62);
  back.rotateX(-0.1);
  back.translate(0, seatY + 0.27, -0.205);
  leather.push(back);
  pushXf(parts.walnut, m, ...wood);
  pushXf(parts.leather, m, ...leather);
}

export interface ReadingTableResult {
  footprint: Footprint;
  lamp: THREE.Vector3;
}

/** Footprint (table + chairs) used for clearance checks before placing. */
export function readingTableFootprint(x: number, z: number, rotY: number): Footprint {
  return { x, z, rotY, hx: READING_TABLE.length / 2 + 0.12, hz: READING_TABLE.depth / 2 + 0.72 };
}

/** Walnut reading table (long axis = local X) with chairs on both long sides. */
export function addReadingTable(parts: Parts, x: number, z: number, rotY: number, seed = 0): ReadingTableResult {
  const { length: L, depth: D, height: H } = READING_TABLE;
  const m = frameY(x, 0, z, rotY);
  const wood: THREE.BufferGeometry[] = [];
  wood.push(box(L, 0.045, D, 0, H - 0.0225, 0));
  wood.push(bakeVertexShade(box(L + 0.03, 0.022, D + 0.03, 0, H - 0.056, 0), 0.85));
  for (const sz of [-1, 1]) wood.push(bakeVertexShade(box(L - 0.14, 0.1, 0.025, 0, H - 0.115, sz * (D / 2 - 0.07)), 0.8));
  for (const sx of [-1, 1]) wood.push(bakeVertexShade(box(0.025, 0.1, D - 0.14, sx * (L / 2 - 0.07), H - 0.115, 0), 0.8));
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) wood.push(turnedLeg(sx * (L / 2 - 0.08), sz * (D / 2 - 0.08), H - 0.07));
  }
  wood.push(box(0.035, 0.035, D - 0.16, -(L / 2 - 0.08), 0.13, 0));
  wood.push(box(0.035, 0.035, D - 0.16, L / 2 - 0.08, 0.13, 0));
  wood.push(box(L - 0.16, 0.035, 0.035, 0, 0.13, 0));
  pushXf(parts.walnut, m, ...wood);

  // Leather blotter (tooled half of the leather atlas).
  const blotter = new THREE.BoxGeometry(1.05, 0.006, 0.56);
  remapUV(blotter, 0.5, 0, 1, 1);
  blotter.translate(-0.12, H + 0.003, 0.08);
  pushXf(parts.leather, m, blotter);

  // Open reference book on the blotter.
  const flip = seed % 2 ? 1 : -1;
  const bx = -0.2 + flip * 0.05;
  const cover = new THREE.BoxGeometry(0.46, 0.008, 0.31);
  remapUV(cover, 0.5, 0.1, 0.6, 0.2);
  cover.translate(bx, H + 0.01, 0.14);
  const paper: THREE.BufferGeometry[] = [];
  for (const sx of [-1, 1]) {
    const page = box(0.215, 0.022, 0.29, 0, 0, 0, 0.5);
    page.rotateZ(sx * -0.07);
    page.translate(bx + sx * 0.108, H + 0.024, 0.14);
    paper.push(page);
  }
  // A closed volume beside it.
  const closed = new THREE.BoxGeometry(0.17, 0.05, 0.24);
  remapUV(closed, 0.5, 0.4, 0.62, 0.55);
  closed.rotateY(0.3 * flip);
  closed.translate(0.42, H + 0.031, -0.12);
  pushXf(parts.leather, m, cover, closed);
  pushXf(parts.paper, m, ...paper);
  const pages = box(0.16, 0.038, 0.22, 0, 0, 0, 0.5);
  pages.rotateY(0.3 * flip);
  pages.translate(0.42, H + 0.031, -0.12);
  pushXf(parts.paper, m, pages);

  // Banker's lamp at the far corner, facing the reader.
  const lamp = new THREE.Vector3(L / 2 - 0.32, H, -D / 2 + 0.24).applyMatrix4(m);
  const lampPos = addBankerLamp(parts, lamp.x, lamp.y, lamp.z, rotY);

  // Chairs on both long sides, facing the table.
  addChair(parts, m.clone().multiply(new THREE.Matrix4().makeTranslation(-0.3, 0, -(D / 2 + 0.34))));
  addChair(parts, m.clone().multiply(new THREE.Matrix4().makeRotationY(Math.PI).setPosition(0.3, 0, D / 2 + 0.34)));

  return { footprint: readingTableFootprint(x, z, rotY), lamp: lampPos };
}
