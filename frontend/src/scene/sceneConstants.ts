import * as THREE from 'three';

/** Shared architectural & solar constants used across lighting, room builder, and camera clamping. */
export const SUN_DIR = new THREE.Vector3(0.74, 0.6, -0.3).normalize();
export const CEILING_Y_HALL = 8.2;
export const CEILING_Y_ROTUNDA = 11.0;
export const ROOM_MARGIN = 3.5;
