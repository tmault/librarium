import * as THREE from 'three';
import type { Parts } from '../geomUtils';

/**
 * Woven Persian rugs: seamless runners along walkways (UV U repeats along the
 * length so the medallion pattern keeps its proportions) and a round
 * medallion rug for the rotunda. Raised to y = 0.008 with polygon offset.
 */

export const RUG_Y = 0.008;

/** Runner centred at (x, z), long axis along local X after `rotY`. */
export function addRunner(parts: Parts, x: number, z: number, length: number, width: number, rotY = 0): void {
  const g = new THREE.PlaneGeometry(length, width);
  const uv = g.getAttribute('uv') as THREE.BufferAttribute;
  const tiles = length / (width * 2);
  const off = 0.5 - ((tiles % 1) / 2);
  for (let i = 0; i < uv.count; i++) uv.setXY(i, off + uv.getX(i) * tiles, uv.getY(i));
  g.rotateX(-Math.PI / 2);
  g.rotateY(rotY);
  g.translate(x, RUG_Y, z);
  parts.rug.push(g);
}

/** Round medallion rug (uses the medallion rug material). */
export function addMedallionRug(parts: Parts, x: number, z: number, radius: number): void {
  const g = new THREE.CircleGeometry(radius, 72);
  g.rotateX(-Math.PI / 2);
  g.translate(x, RUG_Y + 0.004, z);
  parts.rug.push(g);
}
