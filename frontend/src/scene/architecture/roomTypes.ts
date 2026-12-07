import type * as THREE from 'three';
import type { EnvelopeShape, Footprint } from '../geomUtils';
import type { ShaftSource } from '../props/shafts';
import type { WindowInfo } from '../props/windows';
import type { GlowBands } from './grandMaterials';

/** Everything a room envelope builder (hall or rotunda) hands back to the Architecture. */
export interface RoomResult {
  envelope: EnvelopeShape;
  windows: WindowInfo[];
  lamps: THREE.Vector3[];
  /** Sun shafts through windows / skylights (along −SUN_DIR). */
  shaftSources: ShaftSource[];
  /** Ceiling anchor(s) for a pendant cord above (x, z). */
  anchorsFor(x: number, z: number): THREE.Vector3[];
  /** Interior rectangle usable by free-standing props. */
  inner: { minX: number; maxX: number; minZ: number; maxZ: number };
  /** Floor geometry (rendered with the shared parquet material). */
  floor: THREE.BufferGeometry;
  /** Solid architecture on the ground floor: columns, stairs, busts (for prop placement / walk collision). */
  colliders: Footprint[];
  /** Emissive height bands for the coffered vault / dome. */
  glowBands: GlowBands;
  /** Rotunda oculus: shaft source + where its pool of light lands. */
  oculus?: { shaft: ShaftSource; poolX: number; poolZ: number; poolR: number };
  /** Highest interior point (for dust, etc.). */
  topY: number;
}
