import * as THREE from 'three';

/** Shared architectural & solar constants used across lighting, room builder, and camera clamping. */
export const SUN_DIR = new THREE.Vector3(0.74, 0.6, -0.3).normalize();
/**
 * Halls: spring line of the Grand Stacks barrel vault / underside of the
 * Bookstore's skylit coffered ceiling (the vault itself rises above this).
 */
export const CEILING_Y_HALL = 12.0;
/** Rotunda: spring line of the coffered dome (the dome + lantern rise far above this). */
export const CEILING_Y_ROTUNDA = 13.4;
export const ROOM_MARGIN = 3.5;
/** Walking surface of the second-storey gallery ring (halls and rotunda). */
export const GALLERY_FLOOR_Y = 4.6;
/** Gallery depth measured from the wall plane to the balustrade. */
export const GALLERY_DEPTH = 1.9;
