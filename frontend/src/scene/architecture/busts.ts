import * as THREE from 'three';
import { mulberry32 } from '../materials';
import { box, frameY, type Footprint, type Parts } from '../geomUtils';

/**
 * Stylised marble busts of scholars on panelled plinths — the Long Room's
 * avenue of philosophers. Each bust varies (head tilt and turn, beard, laurel
 * or short hair) from a seed. Marble → parts.marble, gilt fillets → parts.gilt,
 * the plinth die → parts.gallery (walnut).
 */
export function addBust(parts: Parts, x: number, z: number, rotY: number, seed: number): Footprint {
  const rand = mulberry32(seed * 7919 + 3);
  const marble: THREE.BufferGeometry[] = [];
  const gilt: THREE.BufferGeometry[] = [];
  const wood: THREE.BufferGeometry[] = [];

  // Plinth: marble base, walnut die with a marble raised panel, marble cap.
  marble.push(box(0.6, 0.14, 0.6, 0, 0.07, 0, 1.6));
  marble.push(box(0.54, 0.06, 0.54, 0, 0.17, 0, 1.6));
  wood.push(box(0.44, 0.96, 0.44, 0, 0.68, 0));
  for (const [dx, dz, w, d] of [[0, 0.225, 0.3, 0.02], [0, -0.225, 0.3, 0.02], [0.225, 0, 0.02, 0.3], [-0.225, 0, 0.02, 0.3]] as const) {
    marble.push(box(w, 0.66, d, dx, 0.68, dz, 1.6));
  }
  gilt.push(box(0.47, 0.018, 0.47, 0, 1.17, 0));
  marble.push(box(0.54, 0.05, 0.54, 0, 1.19, 0, 1.6));
  marble.push(box(0.6, 0.07, 0.6, 0, 1.25, 0, 1.6));

  // Socle.
  const y0 = 1.285;
  marble.push(new THREE.LatheGeometry([
    new THREE.Vector2(0.13, 0), new THREE.Vector2(0.13, 0.03), new THREE.Vector2(0.07, 0.07),
    new THREE.Vector2(0.06, 0.13), new THREE.Vector2(0.1, 0.16), new THREE.Vector2(0.0, 0.165),
  ], 16).translate(0, y0, 0));

  // Chest & shoulders: lathe, flattened front-to-back.
  const chest = new THREE.LatheGeometry([
    new THREE.Vector2(0.0, 0), new THREE.Vector2(0.12, 0.0), new THREE.Vector2(0.2, 0.05),
    new THREE.Vector2(0.235, 0.14), new THREE.Vector2(0.22, 0.22), new THREE.Vector2(0.15, 0.27),
    new THREE.Vector2(0.06, 0.29), new THREE.Vector2(0.0, 0.295),
  ], 18);
  chest.scale(1, 1, 0.55);
  chest.translate(0, y0 + 0.16, 0);
  marble.push(chest);
  // Toga drape: a diagonal fold across the chest.
  const fold = new THREE.CylinderGeometry(0.035, 0.03, 0.42, 6);
  fold.rotateZ(0.95);
  fold.translate(0.02, y0 + 0.31, 0.1);
  marble.push(fold);

  // Neck + head.
  const neckY = y0 + 0.16 + 0.29;
  marble.push(new THREE.CylinderGeometry(0.052, 0.062, 0.1, 10).translate(0, neckY + 0.03, -0.005));
  const hg: THREE.BufferGeometry[] = [];
  const s = 0.95 + rand() * 0.1;
  hg.push(new THREE.SphereGeometry(0.105, 14, 10).scale(0.88 * s, 1.12 * s, 1.0 * s).translate(0, 0.12, 0));
  // Jaw / chin.
  hg.push(new THREE.SphereGeometry(0.07, 10, 6).scale(1.0, 0.85, 0.9).translate(0, 0.055, 0.035));
  // Brow ridge and nose.
  hg.push(new THREE.BoxGeometry(0.13, 0.02, 0.03).translate(0, 0.15, 0.085));
  hg.push(new THREE.ConeGeometry(0.018, 0.055, 4).rotateX(Math.PI / 2 + 0.5).translate(0, 0.115, 0.1));
  // Ears.
  for (const sx of [-1, 1]) hg.push(new THREE.SphereGeometry(0.022, 6, 4).scale(0.5, 1.1, 0.8).translate(sx * 0.09, 0.12, -0.005));
  const style = rand();
  if (style < 0.45) {
    // Full beard.
    hg.push(new THREE.SphereGeometry(0.075, 10, 6, 0, Math.PI * 2, Math.PI * 0.35, Math.PI * 0.65).scale(1.05, 1.15, 0.95).translate(0, 0.06, 0.03));
  }
  if (style > 0.7) {
    // Laurel wreath (gilt).
    gilt.push(new THREE.TorusGeometry(0.097, 0.012, 5, 18).rotateX(Math.PI / 2 + 0.2).translate(0, neckY + 0.07 + 0.17, -0.01));
  }
  // Hair cap.
  hg.push(new THREE.SphereGeometry(0.112, 12, 6, 0, Math.PI * 2, 0, Math.PI * 0.48).scale(0.92 * s, 1.0 * s, 1.04 * s).translate(0, 0.14, -0.012));
  const hm = new THREE.Matrix4()
    .makeRotationFromEuler(new THREE.Euler((rand() - 0.6) * 0.25, (rand() - 0.5) * 0.7, (rand() - 0.5) * 0.12))
    .setPosition(0, neckY + 0.07, 0);
  for (const g of hg) marble.push(g.applyMatrix4(hm));

  const m = frameY(x, 0, z, rotY);
  for (const g of marble) parts.marble.push(g.applyMatrix4(m));
  for (const g of gilt) parts.gilt.push(g.applyMatrix4(m));
  for (const g of wood) parts.gallery.push(g.applyMatrix4(m));
  return { x, z, rotY, hx: 0.34, hz: 0.34 };
}
