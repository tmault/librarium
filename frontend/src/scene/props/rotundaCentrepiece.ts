import * as THREE from 'three';
import { box, cyl, mergeClean, scaleUV, type Parts } from '../geomUtils';

/**
 * Rotunda centrepiece: a turned dark-walnut pedestal carrying a fixed brass
 * horizon ring and stand, an antique-map terrestrial globe spinning on its
 * tilted axis, and a slowly rotating brass armillary (meridian, equator,
 * ecliptic + tiny celestial spheres). Static parts merge into the shared
 * buckets; the globe and armillary are the only 2 extra draw calls.
 */

const OBLIQUITY = THREE.MathUtils.degToRad(23.44);
const PEDESTAL_TOP = 0.95;
const GLOBE_Y = 1.78;
const GLOBE_R = 0.42;

const PEDESTAL_PROFILE: Array<[number, number]> = [
  [0.001, 0], [0.62, 0], [0.62, 0.1], [0.58, 0.12], [0.6, 0.16], [0.5, 0.2], [0.36, 0.24], [0.3, 0.3],
  [0.26, 0.42], [0.24, 0.55], [0.27, 0.66], [0.3, 0.72], [0.26, 0.76], [0.3, 0.8], [0.44, 0.86],
  [0.5, 0.9], [0.5, PEDESTAL_TOP], [0.001, PEDESTAL_TOP],
];

function ring(radius: number, tube: number, rotate: (g: THREE.BufferGeometry) => void): THREE.BufferGeometry {
  const g = new THREE.TorusGeometry(radius, tube, 8, 96);
  rotate(g);
  return g;
}

export class RotundaCentrepiece {
  readonly group = new THREE.Group();
  private globePivot = new THREE.Group();
  private globe: THREE.Mesh;
  private armillary: THREE.Mesh;

  constructor(parts: Parts, globeMat: THREE.Material, brassMat: THREE.Material, x = 0, z = 0) {
    this.group.name = 'rotunda-centrepiece';
    this.group.position.set(x, 0, z);

    // --- Static: pedestal (walnut) + stand & horizon ring (brass) ---
    const ped = new THREE.LatheGeometry(PEDESTAL_PROFILE.map(([r, y]) => new THREE.Vector2(r, y)), 36);
    scaleUV(ped, 2, 0.8);
    ped.translate(x, 0, z);
    parts.walnut.push(ped);

    const brass: THREE.BufferGeometry[] = [];
    brass.push(cyl(0.52, 0.52, 0.02, 0, PEDESTAL_TOP + 0.01, 0, 40));
    brass.push(new THREE.TorusGeometry(0.5, 0.012, 6, 48).rotateX(Math.PI / 2).translate(0, PEDESTAL_TOP + 0.02, 0));
    // Baluster stem up to the globe's south pole.
    brass.push(new THREE.LatheGeometry(
      ([[0.08, 0], [0.06, 0.05], [0.035, 0.12], [0.05, 0.22], [0.03, 0.3], [0.022, 0.4]] as Array<[number, number]>)
        .map(([r, y]) => new THREE.Vector2(r, y)),
      16,
    ).translate(0, PEDESTAL_TOP + 0.02, 0));
    // Horizon ring with engraved band, carried by four curved legs.
    const horizonR = 0.86;
    brass.push(ring(horizonR, 0.02, (g) => g.rotateX(Math.PI / 2).translate(0, GLOBE_Y, 0)));
    brass.push(cyl(horizonR + 0.05, horizonR + 0.05, 0.012, 0, GLOBE_Y, 0, 64, true));
    brass.push(cyl(horizonR - 0.02, horizonR - 0.02, 0.012, 0, GLOBE_Y, 0, 64, true));
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      const p0 = new THREE.Vector3(Math.cos(a) * 0.44, PEDESTAL_TOP + 0.02, Math.sin(a) * 0.44);
      const p1 = new THREE.Vector3(Math.cos(a) * horizonR, GLOBE_Y - 0.01, Math.sin(a) * horizonR);
      const curve = new THREE.QuadraticBezierCurve3(p0, new THREE.Vector3(Math.cos(a) * 0.95, PEDESTAL_TOP + 0.25, Math.sin(a) * 0.95), p1);
      brass.push(new THREE.TubeGeometry(curve, 16, 0.016, 6, false));
      brass.push(new THREE.SphereGeometry(0.03, 10, 8).translate(p1.x, p1.y, p1.z));
    }
    // Fixed meridian half-ring holding the globe axis.
    const meridianR = GLOBE_R + 0.05;
    const meridian = new THREE.TorusGeometry(meridianR, 0.014, 6, 64, Math.PI);
    meridian.rotateZ(-Math.PI / 2 + OBLIQUITY);
    meridian.translate(0, GLOBE_Y, 0);
    brass.push(meridian);
    for (const g of brass) {
      g.translate(x, 0, z);
      parts.brass.push(g);
    }

    // --- Globe on its tilted axis ---
    this.globePivot.position.set(0, GLOBE_Y, 0);
    this.globePivot.rotation.z = OBLIQUITY;
    this.globe = new THREE.Mesh(new THREE.SphereGeometry(GLOBE_R, 64, 40), globeMat);
    this.globe.castShadow = true;
    this.globe.receiveShadow = true;
    this.globePivot.add(this.globe);
    // Axis pins.
    this.group.add(this.globePivot);

    // --- Rotating armillary: equator, ecliptic, colures, celestial spheres ---
    const arm: THREE.BufferGeometry[] = [];
    const R = 0.7;
    arm.push(ring(R, 0.012, (g) => g.rotateX(Math.PI / 2)));
    arm.push(ring(R + 0.02, 0.016, (g) => g.rotateX(Math.PI / 2).rotateZ(OBLIQUITY)));
    arm.push(ring(R - 0.02, 0.01, () => undefined));
    arm.push(ring(R - 0.02, 0.01, (g) => g.rotateY(Math.PI / 2)));
    // Polar axis rod through the armillary.
    arm.push(cyl(0.008, 0.008, R * 2 + 0.16, 0, 0, 0, 6));
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2;
      const p = new THREE.Vector3(Math.cos(a) * (R + 0.02), 0, Math.sin(a) * (R + 0.02));
      p.applyAxisAngle(new THREE.Vector3(0, 0, 1), OBLIQUITY);
      arm.push(new THREE.SphereGeometry(i === 0 ? 0.05 : 0.028, 12, 8).translate(p.x, p.y, p.z));
    }
    // Zodiac band ticks on the ecliptic.
    for (let i = 0; i < 12; i++) {
      const tick = box(0.006, 0.05, 0.012);
      tick.translate(R + 0.02, 0, 0);
      tick.rotateY((i / 12) * Math.PI * 2);
      tick.rotateZ(OBLIQUITY);
      arm.push(tick);
    }
    const armGeo = mergeClean(arm)!;
    this.armillary = new THREE.Mesh(armGeo, brassMat);
    this.armillary.position.set(0, GLOBE_Y, 0);
    this.armillary.castShadow = true;
    this.group.add(this.armillary);
  }

  update(dt: number): void {
    this.globe.rotation.y += dt * 0.22;
    this.armillary.rotation.y -= dt * 0.08;
  }

  dispose(): void {
    this.globe.geometry.dispose();
    this.armillary.geometry.dispose();
  }
}
