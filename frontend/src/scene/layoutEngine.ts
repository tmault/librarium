import * as THREE from 'three';
import type {
  BookSummary,
  GroupingMode,
  LayoutMode,
  LibraryPayload,
  SceneSectionInfo,
  SectionFootprint,
} from '../types/library';
import { mulberry32 } from './materials';
import { CEILING_Y_HALL, CEILING_Y_ROTUNDA } from './sceneConstants';

/**
 * Pure layout math: grouping modes → ordered sections, and three spatial
 * arrangements (Grand Stacks, Bookstore Tables, Grand Rotunda) producing
 * per-book world transforms plus an architecture spec for the builder.
 */

export interface BookPlacement {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  /** (coverWidth, height, thickness) applied to a unit box. */
  scale: THREE.Vector3;
  /** World-space direction the book slides when hovered / highlighted. */
  outward: THREE.Vector3;
}

export interface BaySpec {
  x: number;
  z: number;
  rotY: number;
  width: number;
  height: number;
  depth: number;
  shelves: number;
  doubleSided: boolean;
}

export interface TableSpec {
  x: number;
  z: number;
  rotY: number;
  width: number;
  depth: number;
  tiers: number;
  baseY: number;
  tierRise: number;
}

/** Single-faced sign spec: front face points along +Z after applying rotY. */
export interface SignSpec {
  sectionId: string;
  name: string;
  count: number;
  accent: string;
  x: number;
  y: number;
  z: number;
  rotY: number;
  width: number;
}

export interface LampSpec {
  x: number;
  y: number;
  z: number;
  kind: 'pendant' | 'banker';
}

/**
 * Brass L-bookend flanking an under-filled shelf row.
 * (x, z) is the centre of the upright plate's INNER face (the face touching
 * the books) at mid book-depth; y is the shelf-board top surface. After
 * applying rotY, the bookend's local +X points along the shelf toward the
 * books it supports (so the base tongue slides under them, ≤ 3 mm thick);
 * extend the plate's thickness toward local −X. The pair in a row is
 * mirrored by a π yaw, so keep the bookend symmetric about its local XY plane.
 */
export interface BookendSpec {
  x: number;
  y: number;
  z: number;
  rotY: number;
}

/**
 * A free run of shelf / table-tier surface not used by real books, to be
 * dressed with non-interactive ambient volumes and curios (shelfDressing.ts).
 * Slot-local frame (apply rotY about +Y): +X runs along the shelf (reader's
 * right), +Z points out toward the reader, +Y up. The origin is the centre of
 * the run, on the surface (y), at the spine line: dressing occupies local
 * x ∈ [−length/2, length/2], z ∈ [−depth, 0], y ∈ [0, clearance].
 */
export interface DressingSlot {
  x: number;
  y: number;
  z: number;
  rotY: number;
  length: number;
  depth: number;
  clearance: number;
  /** 'shelf' = bookcase shelf (upright runs); 'table' = bookstore tier (flat stacks). */
  surface: 'shelf' | 'table';
  /** Which ends abut real books / a bookend: −1 left, 1 right, 0 neither, 2 both. */
  abuts: -1 | 0 | 1 | 2;
  /** True when no real books share this shelf (a fully dressed shelf). */
  whole: boolean;
  seed: number;
}

export interface DressingSpec {
  slots: DressingSlot[];
}

export interface ArchitectureSpec {
  layout: LayoutMode;
  bays: BaySpec[];
  tables: TableSpec[];
  signs: SignSpec[];
  lamps: LampSpec[];
  bookends: BookendSpec[];
  rotundaRings: number[];
  centerRadius: number;
  /** Ambient shelf dressing (optional; absent = bare shelves). */
  dressing?: DressingSpec;
}

export interface WorldBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface LayoutResult {
  placements: Map<number, BookPlacement>;
  sections: SceneSectionInfo[];
  worldBounds: WorldBounds;
  architecture: ArchitectureSpec;
}

interface Group {
  id: string;
  name: string;
  accent: string;
  books: BookSummary[];
}

// ---------------------------------------------------------------------------
// Book dimensions (pages + deterministic seed → realistic, non-overlapping)
// ---------------------------------------------------------------------------

export function bookDimensions(book: BookSummary): { width: number; height: number; thickness: number } {
  const rand = mulberry32(book.id * 2654435761 + 17);
  const pages = Math.min(1400, Math.max(60, book.pages ?? 240));
  const height = 0.205 + (pages / 1400) * 0.095 + rand() * 0.014;
  const width = height * (0.64 + rand() * 0.07);
  const thickness = 0.02 + pages * 0.000034 + rand() * 0.006;
  return { width, height, thickness };
}

// ---------------------------------------------------------------------------
// Grouping
// ---------------------------------------------------------------------------

function hashAccent(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  const hue = (h % 360) / 360;
  return '#' + new THREE.Color().setHSL(hue, 0.52, 0.56).getHexString();
}

function hueAccent(hue: number): string {
  return '#' + new THREE.Color().setHSL(((hue % 360) + 360) % 360 / 360, 0.6, 0.55).getHexString();
}

function roman(n: number): string {
  const table: Array<[number, string]> = [
    [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I'],
  ];
  let out = '';
  let v = n;
  for (const [val, sym] of table) {
    while (v >= val) {
      out += sym;
      v -= val;
    }
  }
  return out || 'I';
}

function eraOf(year: number | null): string {
  if (year == null || year <= 0) return 'Undated';
  if (year < 1980) return 'Pre-1980';
  if (year < 1990) return '1980s';
  if (year < 2000) return '1990s';
  if (year < 2010) return '2000s';
  if (year < 2015) return '2010–2014';
  if (year < 2020) return '2015–2019';
  if (year < 2023) return '2020–2022';
  return '2023–2026';
}

const ERA_ORDER = [
  'Pre-1980', '1980s', '1990s', '2000s', '2010–2014', '2015–2019', '2020–2022', '2023–2026', 'Undated',
];

const COLOR_BANDS: Array<{ id: string; name: string; from: number; to: number }> = [
  { id: 'reds', name: 'Crimson & Reds', from: 345, to: 15 },
  { id: 'ambers', name: 'Ambers & Oranges', from: 15, to: 45 },
  { id: 'yellows', name: 'Golds & Yellows', from: 45, to: 70 },
  { id: 'greens', name: 'Greens', from: 70, to: 160 },
  { id: 'teals', name: 'Teals & Cyans', from: 160, to: 200 },
  { id: 'blues', name: 'Blues', from: 200, to: 250 },
  { id: 'violets', name: 'Violets & Indigos', from: 250, to: 290 },
  { id: 'magentas', name: 'Magentas & Pinks', from: 290, to: 345 },
];

function inBand(hue: number, from: number, to: number): boolean {
  const h = ((hue % 360) + 360) % 360;
  return from > to ? h >= from || h < to : h >= from && h < to;
}

export function buildGroups(payload: LibraryPayload, grouping: GroupingMode): Group[] {
  const books = payload.books;
  const groups: Group[] = [];

  if (grouping === 'genre') {
    const wings = [...payload.meta.wings].sort((a, b) => {
      const aGen = /general/i.test(a.name) ? 1 : 0;
      const bGen = /general/i.test(b.name) ? 1 : 0;
      return aGen - bGen || b.count - a.count;
    });
    const byWing = new Map<string, BookSummary[]>();
    for (const b of books) {
      const arr = byWing.get(b.wingId) ?? [];
      arr.push(b);
      byWing.set(b.wingId, arr);
    }
    for (const w of wings) {
      const arr = byWing.get(w.id);
      if (arr && arr.length) {
        arr.sort((a, b) => a.sortTitle.localeCompare(b.sortTitle));
        groups.push({ id: `genre:${w.id}`, name: w.name, accent: w.accent || hashAccent(w.name), books: arr });
        byWing.delete(w.id);
      }
    }
    const leftovers = [...byWing.values()].flat();
    if (leftovers.length) {
      groups.push({ id: 'genre:other', name: 'General Collection', accent: hashAccent('General'), books: leftovers });
    }
  } else if (grouping === 'shelf') {
    const shelfOrder = [...payload.meta.shelves].sort((a, b) => b.count - a.count);
    const byName = new Map<string, BookSummary[]>();
    const unshelved: BookSummary[] = [];
    for (const b of books) {
      if (b.shelves && b.shelves.length) {
        const key = b.shelves[0];
        const arr = byName.get(key) ?? [];
        arr.push(b);
        byName.set(key, arr);
      } else unshelved.push(b);
    }
    for (const s of shelfOrder) {
      const arr = byName.get(s.name);
      if (arr && arr.length) {
        arr.sort((a, b) => a.sortTitle.localeCompare(b.sortTitle));
        groups.push({ id: `shelf:${s.id}`, name: s.name, accent: hashAccent(s.name), books: arr });
        byName.delete(s.name);
      }
    }
    for (const [name, arr] of byName) {
      groups.push({ id: `shelf:x:${name}`, name, accent: hashAccent(name), books: arr });
    }
    if (unshelved.length) {
      groups.push({ id: 'shelf:unshelved', name: 'Unshelved Library', accent: hashAccent('Unshelved'), books: unshelved });
    }
  } else if (grouping === 'author') {
    const buckets = new Map<string, BookSummary[]>();
    for (const b of books) {
      const c = (b.authorSort || b.authors[0] || '#').trim().charAt(0).toUpperCase();
      const key = /[A-Z]/.test(c) ? c : '#';
      const arr = buckets.get(key) ?? [];
      arr.push(b);
      buckets.set(key, arr);
    }
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    for (let i = 0; i < 26; i += 2) {
      const a = letters[i];
      const b = letters[i + 1];
      const arr = [...(buckets.get(a) ?? []), ...(buckets.get(b) ?? [])];
      if (arr.length) {
        arr.sort((x, y) => x.authorSort.localeCompare(y.authorSort) || x.sortTitle.localeCompare(y.sortTitle));
        groups.push({ id: `author:${a}${b}`, name: `${a}–${b}`, accent: hashAccent(a + b), books: arr });
      }
    }
    const rest = buckets.get('#');
    if (rest && rest.length) {
      groups.push({ id: 'author:#', name: 'Anonymous & Other', accent: hashAccent('#'), books: rest });
    }
  } else if (grouping === 'year') {
    const buckets = new Map<string, BookSummary[]>();
    for (const b of books) {
      const era = eraOf(b.pubYear);
      const arr = buckets.get(era) ?? [];
      arr.push(b);
      buckets.set(era, arr);
    }
    for (const era of ERA_ORDER) {
      const arr = buckets.get(era);
      if (arr && arr.length) {
        arr.sort((a, b) => (a.pubYear ?? 0) - (b.pubYear ?? 0) || a.sortTitle.localeCompare(b.sortTitle));
        groups.push({ id: `year:${era}`, name: era, accent: hashAccent(era), books: arr });
      }
    }
  } else if (grouping === 'color') {
    const neutrals: BookSummary[] = [];
    const bandBooks = new Map<string, BookSummary[]>();
    for (const b of books) {
      const sat = b.color?.saturation ?? 0;
      const hue = b.color?.hue ?? 0;
      if (sat < 0.12) {
        neutrals.push(b);
        continue;
      }
      const band = COLOR_BANDS.find((band) => inBand(hue, band.from, band.to)) ?? COLOR_BANDS[0];
      const arr = bandBooks.get(band.id) ?? [];
      arr.push(b);
      bandBooks.set(band.id, arr);
    }
    for (const band of COLOR_BANDS) {
      const arr = bandBooks.get(band.id);
      if (arr && arr.length) {
        arr.sort((a, b) => (a.color.hue - b.color.hue) || (a.color.lightness - b.color.lightness));
        const mid = band.from > band.to ? (band.from + band.to + 360) / 2 : (band.from + band.to) / 2;
        groups.push({ id: `color:${band.id}`, name: band.name, accent: hueAccent(mid), books: arr });
      }
    }
    if (neutrals.length) {
      neutrals.sort((a, b) => a.color.lightness - b.color.lightness);
      groups.push({ id: 'color:neutrals', name: 'Neutrals & Monochrome', accent: '#9c9488', books: neutrals });
    }
  } else {
    // recent — newest acquisitions first.
    const sorted = [...books].sort((a, b) => {
      const ta = a.addedAt ? Date.parse(a.addedAt) : -Infinity;
      const tb = b.addedAt ? Date.parse(b.addedAt) : -Infinity;
      return tb - ta;
    });
    const chunks: Array<{ name: string; size: number }> = [
      { name: 'Newest Arrivals', size: 120 },
      { name: 'Recent Additions', size: 240 },
    ];
    let idx = 0;
    let archive = 1;
    for (const chunk of chunks) {
      const arr = sorted.slice(idx, idx + chunk.size);
      if (arr.length) groups.push({ id: `recent:${groups.length}`, name: chunk.name, accent: hashAccent(chunk.name), books: arr });
      idx += chunk.size;
    }
    while (idx < sorted.length) {
      const arr = sorted.slice(idx, idx + 300);
      groups.push({
        id: `recent:${groups.length}`,
        name: `Archive ${roman(archive)}`,
        accent: hashAccent('Archive' + archive),
        books: arr,
      });
      idx += 300;
      archive++;
    }
  }

  return groups.filter((g) => g.books.length > 0);
}

// ---------------------------------------------------------------------------
// Shared constants
// ---------------------------------------------------------------------------

const BAY_W = 3.4;
const BAY_H = 3.0;
const BAY_D = 0.62;
const SHELVES = 6;
const AISLE = 3.6;
const shelfY = (s: number) => 0.34 + s * 0.44;

/** Usable shelf run between the bay posts. */
const USABLE = BAY_W - 0.24;
/** Eye-level shelves fill first, then the ones just above/below, then floor/top. */
const SHELF_ORDER = [2, 3, 1, 4, 0, 5];
/** A row shorter than this share of USABLE is "under-filled": centred + bookends. */
const UNDERFILL = 0.88;
const BOOK_GAP = 0.005;
/** Spines sit behind the brass shelf-edge rail. */
const SPINE_INSET = 0.045;
/** Books float this far above the shelf board (clears a ≤3 mm bookend tongue). */
const SEAT = 0.004;
const BOOKEND_CLEAR = 0.002;
/** Bookend outer extent beyond its inner face (plate + rolled edge + boss) plus air. */
const BOOKEND_FOOT = 0.016;
/** Gap a row needs on each side before it gets bookends (and dressing beside it). */
const BOOKEND_SLACK = 0.03;
/** Small sections keep at least this many books per row instead of one per shelf. */
const MIN_PER_ROW = 5;
/** Inner span between a bay's end posts available to dressing. */
const DRESS_SPAN = BAY_W - 0.21;
/** Dressing depth from the spine line back toward the bay's centre panel. */
const DRESS_DEPTH = 0.235;
/** Vertical clearance above each shelf board (top cubby is shallower). */
const shelfClearance = (s: number) => (s < SHELVES - 1 ? 0.44 - 0.035 : BAY_H - 0.14 - shelfY(s)) - 0.012;
const LEAN_ANGLE = THREE.MathUtils.degToRad(9);
const LEAN_GAP = 0.006;
const STACK_GAP = 0.014;
const JITTER = 0.024;

/** Pendant shade-rim heights, kept near the ceiling so they clear the views. */
const PENDANT_Y_HALL = CEILING_Y_HALL - 1.7;
const PENDANT_Y_ROTUNDA = CEILING_Y_ROTUNDA - 4.0;
const PENDANT_Y_ROTUNDA_CENTRE = CEILING_Y_ROTUNDA - 3.0;

const TILT = THREE.MathUtils.degToRad(18);
const TABLE_W = 3.4;
const TABLE_D = 1.9;
const TIERS = 4;
const PER_TIER = 9;
const TABLE_BASE_Y = 0.52;
const TIER_RISE = 0.24;
const TIER_PITCH = 0.04;

const Y_AXIS = new THREE.Vector3(0, 1, 0);
const X_AXIS = new THREE.Vector3(1, 0, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);

function makePlacement(
  book: BookSummary,
  position: THREE.Vector3,
  quaternion: THREE.Quaternion,
  outward: THREE.Vector3,
): BookPlacement {
  const d = bookDimensions(book);
  return {
    position,
    quaternion,
    scale: new THREE.Vector3(d.width, d.height, d.thickness),
    outward: outward.clone().normalize(),
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** Union of rotated footprint rectangles (exact, no padding). */
function boundsOf(footprints: SectionFootprint[]): SceneSectionInfo['bounds'] {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const f of footprints) {
    const c = Math.cos(f.rotY);
    const s = Math.sin(f.rotY);
    for (const [lx, lz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const px = (lx * f.w) / 2;
      const pz = (lz * f.d) / 2;
      // THREE rotation about +Y: (x, z) → (x·cos + z·sin, −x·sin + z·cos)
      const x = f.x + px * c + pz * s;
      const z = f.z - px * s + pz * c;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
  }
  if (!isFinite(minX)) return { minX: 0, maxX: 0, minZ: 0, maxZ: 0 };
  return { minX, maxX, minZ, maxZ };
}

// ---------------------------------------------------------------------------
// Shelf-face packing (shared by Grand Stacks & Grand Rotunda)
// ---------------------------------------------------------------------------

/**
 * One readable side of a bookcase bay. Books are seated in face-local
 * coordinates: s along the shelf (reader's left → right), o out of the bay
 * toward the reader, y up. Book local −X (spine) faces `out`; local +Z
 * (thickness) runs along `along`.
 */
interface Face {
  cx: number;
  cz: number;
  out: THREE.Vector3;
  along: THREE.Vector3;
  /** Book base yaw: maps local +Z → along and local −X → out. */
  yaw: number;
}

function makeFace(cx: number, cz: number, out: THREE.Vector3): Face {
  const o = out.clone().normalize();
  // along = (−out) × up → reader's right-hand direction.
  const along = o.clone().negate().cross(Y_AXIS).normalize();
  return { cx, cz, out: o, along, yaw: Math.atan2(along.x, along.z) };
}

function faceToWorld(face: Face, s: number, y: number, o: number): THREE.Vector3 {
  return new THREE.Vector3(face.cx, y, face.cz)
    .addScaledVector(face.along, s)
    .addScaledVector(face.out, o);
}

interface ShelfItem {
  book: BookSummary;
  d: { width: number; height: number; thickness: number };
  yaw: number;
  lean: number;
  /** Conservative along-shelf extent of the jittered upright book. */
  ext: number;
}

function shelfItem(book: BookSummary): ShelfItem {
  const d = bookDimensions(book);
  const rand = mulberry32(book.id * 6971 + 3);
  const yaw = (rand() - 0.5) * JITTER;
  const lean = (rand() - 0.5) * JITTER;
  const ext = d.thickness + d.height * Math.abs(Math.sin(lean)) + d.width * Math.abs(Math.sin(yaw));
  return { book, d, yaw, lean, ext };
}

const rowWidth = (items: ShelfItem[]) =>
  items.reduce((n, it) => n + it.ext, 0) + BOOK_GAP * Math.max(0, items.length - 1);

/** Sequential, width-balanced split of sorted books into `rows` rows. */
function partitionRows(items: ShelfItem[], rows: number): ShelfItem[][] {
  const total = items.reduce((n, it) => n + it.ext + BOOK_GAP, 0);
  const per = total / rows;
  const out: ShelfItem[][] = Array.from({ length: rows }, () => []);
  let cum = 0;
  for (const it of items) {
    const w = it.ext + BOOK_GAP;
    const idx = Math.min(rows - 1, Math.floor((cum + w / 2) / per));
    out[idx].push(it);
    cum += w;
  }
  return out.filter((r) => r.length > 0);
}

/**
 * Balanced plan: rows-per-face for one section. Never over-allocates faces.
 * Books spread over every shelf of their face(s) (≥ MIN_PER_ROW per row), so a
 * small section reads as a short run on each shelf rather than two rows on a
 * bare bay; the slack either side is dressed with ambient volumes.
 */
function planSection(books: BookSummary[]): ShelfItem[][][] {
  const items = books.map(shelfItem);
  const total = items.reduce((n, it) => n + it.ext + BOOK_GAP, 0);
  let faces = Math.max(1, Math.ceil(total / (USABLE * SHELVES * UNDERFILL)));
  let rows = clamp(Math.floor(items.length / MIN_PER_ROW), Math.ceil(total / (USABLE * 0.92)), SHELVES * faces);
  rows = Math.max(1, Math.min(rows, items.length));
  for (let guard = 0; guard < 64; guard++) {
    const parts = partitionRows(items, rows);
    if (parts.every((r) => rowWidth(r) <= USABLE)) {
      // Spread rows evenly over the faces (each face ≤ 6 rows, ≥ 1 row).
      const n = parts.length;
      const f = Math.min(faces, n);
      const plan: ShelfItem[][][] = [];
      for (let i = 0; i < f; i++) {
        plan.push(parts.slice(Math.floor((i * n) / f), Math.floor(((i + 1) * n) / f)));
      }
      return plan;
    }
    rows++;
    faces = Math.max(faces, Math.ceil(rows / SHELVES));
  }
  throw new Error('layoutEngine: shelf packing failed to converge');
}

interface ShelfOutput {
  placements: Map<number, BookPlacement>;
  bookends: BookendSpec[];
  dressing: DressingSlot[];
}

const newShelfOutput = (): ShelfOutput => ({ placements: new Map(), bookends: [], dressing: [] });

/** Slot yaw mapping local +X → along, +Z → out. */
const slotYaw = (out: THREE.Vector3) => Math.atan2(out.x, out.z);

function pushSlot(
  out: DressingSlot[],
  base: { cx: number; cz: number; along: THREE.Vector3; out: THREE.Vector3; y: number; o: number },
  s0: number,
  s1: number,
  rest: Omit<DressingSlot, 'x' | 'y' | 'z' | 'rotY' | 'length'>,
): void {
  const length = s1 - s0;
  if (length < 0.03) return;
  const sm = (s0 + s1) / 2;
  out.push({
    x: base.cx + base.along.x * sm + base.out.x * base.o,
    y: base.y,
    z: base.cz + base.along.z * sm + base.out.z * base.o,
    rotY: slotYaw(base.out),
    length,
    ...rest,
  });
}

/**
 * Seat one face's rows onto eye-level-first shelves, then hand every unused
 * run of shelf (beside each row's bookends, and whole empty shelves) to the
 * dressing planner.
 */
function placeFace(face: Face, rows: ShelfItem[][], out: ShelfOutput, seed: number): void {
  const shelves = SHELF_ORDER.slice(0, rows.length).sort((a, b) => b - a); // read top → bottom
  const used = new Map<number, { s0: number; s1: number }>();
  rows.forEach((row, i) => used.set(shelves[i], placeRow(face, shelves[i], row, out)));
  const half = DRESS_SPAN / 2;
  for (let shelf = 0; shelf < SHELVES; shelf++) {
    const base = { cx: face.cx, cz: face.cz, along: face.along, out: face.out, y: shelfY(shelf), o: BAY_D / 2 - SPINE_INSET };
    const common = { depth: DRESS_DEPTH, clearance: shelfClearance(shelf), surface: 'shelf' as const };
    const ext = used.get(shelf);
    const sd = (seed * 31 + shelf * 7919) >>> 0;
    if (!ext) {
      pushSlot(out.dressing, base, -half, half, { ...common, abuts: 0, whole: true, seed: sd });
      continue;
    }
    pushSlot(out.dressing, base, -half, ext.s0, { ...common, abuts: 1, whole: false, seed: sd + 1 });
    pushSlot(out.dressing, base, ext.s1, half, { ...common, abuts: -1, whole: false, seed: sd + 2 });
  }
}

/** Seat one row; returns the occupied along-shelf extent (books + bookends). */
function placeRow(face: Face, shelf: number, items: ShelfItem[], out: ShelfOutput): { s0: number; s1: number } {
  const shelfTop = shelfY(shelf);
  const qFace = new THREE.Quaternion().setFromAxisAngle(Y_AXIS, face.yaw);
  const oSpine = (w: number) => BAY_D / 2 - SPINE_INSET - w / 2;
  const fullW = rowWidth(items);
  const underfilled = fullW < USABLE * UNDERFILL;
  const rng = mulberry32((items[0].book.id * 2246822519 + shelf * 97 + items.length) >>> 0);
  const r1 = rng();
  const r2 = rng();

  let uprights = items;
  let stack: ShelfItem[] = [];
  let leaner: ShelfItem | null = null;

  if (underfilled && items.length >= 5 && r1 < 0.2) {
    const cand = items.slice(-3);
    const foot = Math.max(...cand.map((c) => c.d.height));
    const w = rowWidth(items.slice(0, -3)) + STACK_GAP + foot;
    if (w < USABLE * UNDERFILL) {
      uprights = items.slice(0, -3);
      stack = [...cand].sort((a, b) => b.d.width * b.d.height - a.d.width * a.d.height);
    }
  }
  if (underfilled && !stack.length && items.length >= 3 && r2 < Math.min(0.75, items.length / 24)) {
    leaner = items[items.length - 1];
    uprights = items.slice(0, -1);
  }

  const leanFoot = leaner
    ? leaner.d.thickness * Math.cos(LEAN_ANGLE) + leaner.d.height * Math.sin(LEAN_ANGLE)
    : 0;
  const stackFoot = stack.length ? Math.max(...stack.map((c) => c.d.height)) : 0;
  const total = rowWidth(uprights)
    + (leaner ? LEAN_GAP + leanFoot : 0)
    + (stack.length ? STACK_GAP + stackFoot : 0);

  // Centre every row (under-filled rows get bookends; full rows have ≤12% slack).
  let cursor = -total / 2;
  const sStart = cursor;

  for (const it of uprights) {
    const { d } = it;
    const s = cursor + it.ext / 2;
    const yHalf = (d.height * Math.cos(it.lean) + d.thickness * Math.abs(Math.sin(it.lean))) / 2;
    const q = qFace.clone()
      .multiply(new THREE.Quaternion().setFromAxisAngle(Y_AXIS, it.yaw))
      .multiply(new THREE.Quaternion().setFromAxisAngle(X_AXIS, it.lean));
    const pos = faceToWorld(face, s, shelfTop + SEAT + yHalf, oSpine(d.width));
    out.placements.set(it.book.id, makePlacement(it.book, pos, q, face.out));
    cursor += it.ext + BOOK_GAP;
  }
  cursor -= uprights.length ? BOOK_GAP : 0;

  if (leaner) {
    // Tip the last book ~9° so its top rests on the right-hand bookend.
    const { d } = leaner;
    cursor += LEAN_GAP;
    const contact = cursor + leanFoot; // rightmost point (top corner)
    const s = contact - (d.thickness / 2) * Math.cos(LEAN_ANGLE) - (d.height / 2) * Math.sin(LEAN_ANGLE);
    const y = shelfTop + SEAT + (d.thickness / 2) * Math.sin(LEAN_ANGLE) + (d.height / 2) * Math.cos(LEAN_ANGLE);
    const q = qFace.clone().multiply(new THREE.Quaternion().setFromAxisAngle(X_AXIS, LEAN_ANGLE));
    out.placements.set(leaner.book.id, makePlacement(leaner.book, faceToWorld(face, s, y, oSpine(d.width)), q, face.out));
    cursor = contact;
  }

  if (stack.length) {
    // Neat horizontal stack, largest at the bottom, spines facing out.
    cursor += STACK_GAP;
    const sMid = cursor + stackFoot / 2;
    const qFlat = qFace.clone().multiply(new THREE.Quaternion().setFromAxisAngle(X_AXIS, -Math.PI / 2));
    let y = shelfTop + SEAT;
    for (const it of stack) {
      const { d } = it;
      const pos = faceToWorld(face, sMid, y + d.thickness / 2, oSpine(d.width));
      out.placements.set(it.book.id, makePlacement(it.book, pos, qFlat.clone(), face.out));
      y += d.thickness + 0.001;
    }
    cursor += stackFoot;
  }

  // Any row with real slack gets bookends: they also part the section's books
  // from the ambient dressing beside them.
  const bookended = underfilled || total < USABLE - 2 * BOOKEND_SLACK;
  if (bookended) {
    const oMid = BAY_D / 2 - SPINE_INSET - 0.1;
    const left = faceToWorld(face, sStart - BOOKEND_CLEAR, shelfTop, oMid);
    // Bookend local +X → +along: yaw = atan2(−along.z, along.x).
    const yawLeft = Math.atan2(-face.along.z, face.along.x);
    out.bookends.push({ x: left.x, y: shelfTop, z: left.z, rotY: yawLeft });
    if (!stack.length) {
      // The flat stack doubles as the right-hand bookend.
      const right = faceToWorld(face, cursor + (leaner ? 0 : BOOKEND_CLEAR), shelfTop, oMid);
      out.bookends.push({ x: right.x, y: shelfTop, z: right.z, rotY: yawLeft + Math.PI });
    }
  }
  const pad = bookended ? BOOKEND_FOOT : 0.008;
  return { s0: sStart - pad, s1: cursor + pad };
}

function sectionInfo(group: Group, center: { x: number; z: number }, footprints: SectionFootprint[]): SceneSectionInfo {
  return {
    id: group.id,
    name: group.name,
    count: group.books.length,
    accent: group.accent,
    center,
    bounds: boundsOf(footprints),
    footprints,
  };
}

// ---------------------------------------------------------------------------
// Grand Stacks — double-sided bays, sections share opposite faces
// ---------------------------------------------------------------------------

function layoutStacks(groups: Group[]): LayoutResult {
  const out = newShelfOutput();
  const bays: BaySpec[] = [];
  const signs: SignSpec[] = [];
  const lamps: LampSpec[] = [];
  const sections: SceneSectionInfo[] = [];

  const plans = groups.map((g) => planSection(g.books));
  const totalFaces = plans.reduce((n, p) => n + p.length, 0);
  const nBays = Math.max(1, Math.ceil(totalFaces / 2));
  const baysPerRow = nBays > 20 ? 5 : Math.min(4, nBays);
  const rows = Math.max(1, Math.ceil(nBays / baysPerRow));
  const rowPitch = BAY_D + AISLE;
  const colPitch = BAY_W + 0.5;
  const zOffset = -((rows - 1) * rowPitch) / 2;

  const bayCenter = (i: number) => {
    const row = Math.floor(i / baysPerRow);
    const col = i % baysPerRow;
    const inRow = Math.min(baysPerRow, nBays - row * baysPerRow);
    return { x: (col - (inRow - 1) / 2) * colPitch, z: row * rowPitch + zOffset };
  };

  for (let i = 0; i < nBays; i++) {
    const c = bayCenter(i);
    const doubleSided = i * 2 + 1 < totalFaces;
    bays.push({ x: c.x, z: c.z, rotY: 0, width: BAY_W, height: BAY_H, depth: BAY_D, shelves: SHELVES, doubleSided });
  }

  // Face f → bay ⌊f/2⌋; even = front (+Z aisle), odd = back (−Z aisle).
  let faceCursor = 0;
  groups.forEach((group, gi) => {
    const footprints: SectionFootprint[] = [];
    let cx = 0;
    let cz = 0;
    for (const rowsOnFace of plans[gi]) {
      const f = faceCursor++;
      const c = bayCenter(Math.floor(f / 2));
      const side = f % 2 === 0 ? 1 : -1;
      const face = makeFace(c.x, c.z, new THREE.Vector3(0, 0, side));
      placeFace(face, rowsOnFace, out, f + 1);
      footprints.push({ x: c.x, z: c.z + (side * BAY_D) / 4, w: BAY_W, d: BAY_D / 2, rotY: 0 });
      signs.push({
        sectionId: group.id,
        name: group.name,
        count: group.books.length,
        accent: group.accent,
        x: c.x,
        y: BAY_H + 0.62,
        z: c.z + side * (BAY_D / 2 + 0.08),
        rotY: side > 0 ? 0 : Math.PI,
        width: 2.7,
      });
      cx += c.x;
      cz += c.z + (side * BAY_D) / 2;
    }
    const n = plans[gi].length;
    sections.push(sectionInfo(group, { x: cx / n, z: cz / n }, footprints));
  });

  // Pendants hang high over the aisles (never over bay tops), staggered
  // between neighbouring aisles and spaced wide so the views down each aisle
  // stay open; the reading desks' banker lamps add warmth at eye level.
  const halfSpan = ((baysPerRow - 1) * colPitch) / 2 + BAY_W / 2;
  const n = Math.max(2, Math.round((halfSpan * 2) / 7.5) + 1);
  for (let row = -1; row < rows; row++) {
    const z = row * rowPitch + zOffset + rowPitch / 2;
    const stagger = row % 2 === 0 ? 0.5 : 0;
    const count = stagger ? n - 1 : n;
    for (let i = 0; i < count; i++) {
      const t = n > 1 ? (i + stagger) / (n - 1) : 0.5;
      lamps.push({ x: -halfSpan + 1.0 + t * (halfSpan * 2 - 2.0), y: PENDANT_Y_HALL, z, kind: 'pendant' });
    }
  }

  return finish(layouts('stacks', out.placements, sections, bays, [], signs, lamps, [], 0, out.bookends, out.dressing));
}

// ---------------------------------------------------------------------------
// Bookstore Tables — evenly filled tiers, back tier first
// ---------------------------------------------------------------------------

function layoutBookstore(groups: Group[]): LayoutResult {
  const placements = new Map<number, BookPlacement>();
  const tables: TableSpec[] = [];
  const signs: SignSpec[] = [];
  const lamps: LampSpec[] = [];
  const sections: SceneSectionInfo[] = [];
  const perRow = 5;
  const pitchX = TABLE_W + 1.3;
  const pitchZ = TABLE_D + 2.6;
  const capacity = TIERS * PER_TIER;

  const totalTables = groups.reduce((n, g) => n + Math.max(1, Math.ceil(g.books.length / capacity)), 0);
  const rows = Math.max(1, Math.ceil(totalTables / perRow));
  const zOffset = -((rows - 1) * pitchZ) / 2;

  const tableCenter = (i: number) => {
    const row = Math.floor(i / perRow);
    const col = i % perRow;
    return { x: (col - (perRow - 1) / 2) * pitchX, z: row * pitchZ + zOffset };
  };

  const dressing: DressingSlot[] = [];
  const TIER_SPAN = TABLE_W / 2 - 0.05;
  let tableIndex = 0;
  const tiltQuat = new THREE.Quaternion().setFromAxisAngle(X_AXIS, -TILT);

  for (const group of groups) {
    const nTables = Math.max(1, Math.ceil(group.books.length / capacity));
    const first = tableIndex;
    const footprints: SectionFootprint[] = [];

    for (let ti = 0; ti < nTables; ti++) {
      const c = tableCenter(first + ti);
      const chunk = group.books.slice(
        Math.floor((ti * group.books.length) / nTables),
        Math.floor(((ti + 1) * group.books.length) / nTables),
      );
      const used = Math.min(TIERS, Math.max(1, Math.ceil(chunk.length / PER_TIER)));
      const tierRows = new Map<number, number>();
      for (let k = 0; k < used; k++) {
        const tier = TIERS - 1 - k; // back (highest) tier first
        const tierBooks = chunk.slice(Math.floor((k * chunk.length) / used), Math.floor(((k + 1) * chunk.length) / used));
        const widths = tierBooks.map((b) => bookDimensions(b).width);
        const rowW = widths.reduce((n, w) => n + w, 0) + TIER_PITCH * Math.max(0, tierBooks.length - 1);
        tierRows.set(tier, rowW);
        let x = c.x - rowW / 2;
        const surfaceY = TABLE_BASE_Y + tier * TIER_RISE;
        const zLocal = TABLE_D / 2 - 0.3 - tier * 0.42;
        tierBooks.forEach((book, i) => {
          const d = bookDimensions(book);
          const rand = mulberry32(book.id * 7919 + 11);
          const yaw = THREE.MathUtils.degToRad((rand() - 0.5) * 3);
          const q = new THREE.Quaternion().setFromAxisAngle(Y_AXIS, yaw).multiply(tiltQuat);
          const outward = new THREE.Vector3(0, Math.sin(TILT), Math.cos(TILT)).applyAxisAngle(Y_AXIS, yaw);
          const pos = new THREE.Vector3(
            x + widths[i] / 2,
            surfaceY + (d.height / 2) * Math.cos(TILT) + 0.012,
            c.z + zLocal + (d.thickness / 2) * Math.sin(TILT),
          );
          placements.set(book.id, makePlacement(book, pos, q, outward));
          x += widths[i] + TIER_PITCH;
        });
      }
      // Flat stacks of house stock either side of each tier's facing row.
      for (let tier = 0; tier < TIERS; tier++) {
        const zLocal = TABLE_D / 2 - 0.3 - tier * 0.42;
        const base = { cx: c.x, cz: c.z, along: X_AXIS, out: Z_AXIS, y: TABLE_BASE_Y + tier * TIER_RISE, o: zLocal + 0.1 };
        const common = { depth: 0.28, clearance: 0.22, surface: 'table' as const };
        const sd = (tableIndex * 131 + ti * 17 + tier * 7 + 5) >>> 0;
        const rowW = tierRows.get(tier);
        if (rowW == null) {
          pushSlot(dressing, base, -TIER_SPAN, TIER_SPAN, { ...common, abuts: 0, whole: true, seed: sd });
        } else {
          pushSlot(dressing, base, -TIER_SPAN, -rowW / 2 - 0.05, { ...common, abuts: 1, whole: false, seed: sd + 1 });
          pushSlot(dressing, base, rowW / 2 + 0.05, TIER_SPAN, { ...common, abuts: -1, whole: false, seed: sd + 2 });
        }
      }
      tables.push({
        x: c.x, z: c.z, rotY: 0, width: TABLE_W, depth: TABLE_D,
        tiers: TIERS, baseY: TABLE_BASE_Y, tierRise: TIER_RISE,
      });
      footprints.push({ x: c.x, z: c.z, w: TABLE_W + 0.12, d: TABLE_D, rotY: 0 });
    }
    tableIndex += nTables;

    const mid = tableCenter(first + Math.floor((nTables - 1) / 2));
    signs.push({
      sectionId: group.id, name: group.name, count: group.books.length, accent: group.accent,
      x: mid.x, y: 2.75, z: mid.z - TABLE_D / 2 - 0.4, rotY: 0, width: 2.8,
    });
    const cx = footprints.reduce((n, f) => n + f.x, 0) / footprints.length;
    const cz = footprints.reduce((n, f) => n + f.z, 0) / footprints.length;
    sections.push(sectionInfo(group, { x: cx, z: cz }, footprints));
  }

  // High pendants over the cross-aisles between table rows, at the gaps
  // between table columns (never over a table), alternating per aisle.
  for (let row = -1; row < rows; row++) {
    const z = row * pitchZ + zOffset + pitchZ / 2;
    const xs = row % 2 === 0 ? [-1.5, 0.5] : [-0.5, 1.5];
    for (const k of xs) lamps.push({ x: k * pitchX, y: PENDANT_Y_HALL, z, kind: 'pendant' });
  }
  // A couple of banker lamps on the front corners for bookshop warmth.
  lamps.push({ x: -(perRow * pitchX) / 2 - 1, y: 0.95, z: zOffset - 2.2, kind: 'banker' });
  lamps.push({ x: (perRow * pitchX) / 2 + 1, y: 0.95, z: zOffset - 2.2, kind: 'banker' });

  return finish(layouts('bookstore', placements, sections, [], tables, signs, lamps, [], 0, [], dressing));
}

// ---------------------------------------------------------------------------
// Grand Rotunda — one fit-to-content ring of inward-facing bays
// ---------------------------------------------------------------------------

function layoutRotunda(groups: Group[]): LayoutResult {
  const out = newShelfOutput();
  const bays: BaySpec[] = [];
  const signs: SignSpec[] = [];
  const lamps: LampSpec[] = [];
  const sections: SceneSectionInfo[] = [];

  const plans = groups.map((g) => planSection(g.books));
  const nBays = plans.reduce((n, p) => n + p.length, 0);
  const nSec = Math.max(1, groups.length);
  const SECTION_GAP = 1.0;
  const BAY_GAP = 0.14;

  // Angular width of a flat bay so neighbouring inner front corners never touch.
  const bayStep = (r: number) => 2 * Math.atan(BAY_W / 2 / (r - BAY_D / 2)) + BAY_GAP / r;
  let r = Math.max(7.5, (nBays * (BAY_W + BAY_GAP) + nSec * SECTION_GAP) / (2 * Math.PI * 0.84));
  while (nBays * bayStep(r) + (nSec * SECTION_GAP) / r > 2 * Math.PI * 0.84) r += 0.1;
  const step = bayStep(r);
  // Spread the remaining circumference evenly between sections: no big voids.
  const sectionGap = (2 * Math.PI - nBays * step) / nSec;

  let a = -Math.PI / 2 + sectionGap / 2;
  groups.forEach((group, gi) => {
    const footprints: SectionFootprint[] = [];
    const aStart = a;
    const bayAngles: number[] = [];
    for (const rowsOnFace of plans[gi]) {
      const ac = a + step / 2;
      const bx = r * Math.cos(ac);
      const bz = r * Math.sin(ac);
      const rotY = -Math.PI / 2 - ac; // bay front (+Z) faces the centre
      bayAngles.push(ac);
      bays.push({ x: bx, z: bz, rotY, width: BAY_W, height: BAY_H, depth: BAY_D, shelves: SHELVES, doubleSided: false });
      // Book rotY resolves to −ac: local −X (spine) → (−cos ac, 0, −sin ac) = inward,
      // local +Z (thickness) → (−sin ac, 0, cos ac) = tangent along the shelf.
      const face = makeFace(bx, bz, new THREE.Vector3(-Math.cos(ac), 0, -Math.sin(ac)));
      placeFace(face, rowsOnFace, out, bays.length);
      footprints.push({ x: bx, z: bz, w: BAY_W, d: BAY_D, rotY });
      a += step;
    }
    // The plaque sits low on the middle bay's cornice, just proud of its face
    // (post-mounted like the Stacks), instead of floating a metre into the
    // walkway on brackets where it blocked the view across the rotunda.
    const am = (aStart + a) / 2;
    const mid = bayAngles[Math.floor((bayAngles.length - 1) / 2)];
    const lim = (BAY_W / 2 - 0.2) / r;
    const as = clamp(am, mid - lim, mid + lim);
    const signR = r - BAY_D / 2 - 0.08;
    const sx = signR * Math.cos(as);
    const sz = signR * Math.sin(as);
    signs.push({
      sectionId: group.id, name: group.name, count: group.books.length, accent: group.accent,
      x: sx, y: BAY_H + 0.5, z: sz, rotY: -Math.PI / 2 - as, width: 2.7,
    });
    const cr = r - 1.0;
    sections.push(sectionInfo(group, { x: cr * Math.cos(am), z: cr * Math.sin(am) }, footprints));
    a += sectionGap;
  });

  // Central chandelier high under the oculus, a banker on the reading floor,
  // and a sparse ring of pendants lifted well above the bay cornices over the
  // walkway, offset half a step so none hangs straight in front of a sign.
  lamps.push({ x: 0, y: PENDANT_Y_ROTUNDA_CENTRE, z: 0, kind: 'pendant' });
  lamps.push({ x: 0, y: 0.92, z: 0, kind: 'banker' });
  const nLamps = Math.max(6, Math.floor(r / 2.6));
  for (let i = 0; i < nLamps; i++) {
    const la = ((i + 0.5) / nLamps) * Math.PI * 2;
    lamps.push({ x: (r - 2.2) * Math.cos(la), y: PENDANT_Y_ROTUNDA, z: (r - 2.2) * Math.sin(la), kind: 'pendant' });
  }

  return finish(layouts('rotunda', out.placements, sections, bays, [], signs, lamps, [r], Math.min(6.5, r - 1.2), out.bookends, out.dressing));
}

// ---------------------------------------------------------------------------

function layouts(
  layout: LayoutMode,
  placements: Map<number, BookPlacement>,
  sections: SceneSectionInfo[],
  bays: BaySpec[],
  tables: TableSpec[],
  signs: SignSpec[],
  lamps: LampSpec[],
  rotundaRings: number[],
  centerRadius: number,
  bookends: BookendSpec[] = [],
  dressing: DressingSlot[] = [],
): LayoutResult {
  return {
    placements,
    sections,
    worldBounds: { minX: -1, maxX: 1, minZ: -1, maxZ: 1 },
    architecture: { layout, bays, tables, signs, lamps, bookends, rotundaRings, centerRadius, dressing: { slots: dressing } },
  };
}

function finish(result: LayoutResult): LayoutResult {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  const consider = (x: number, z: number) => {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  };
  for (const p of result.placements.values()) consider(p.position.x, p.position.z);
  for (const b of result.architecture.bays) consider(b.x, b.z);
  for (const t of result.architecture.tables) consider(t.x, t.z);
  for (const r of result.architecture.rotundaRings) {
    consider(-r - 3, -r - 3);
    consider(r + 3, r + 3);
  }
  if (!isFinite(minX)) {
    minX = -5; maxX = 5; minZ = -5; maxZ = 5;
  }
  const margin = 5;
  result.worldBounds = {
    minX: minX - margin,
    maxX: maxX + margin,
    minZ: minZ - margin,
    maxZ: maxZ + margin,
  };
  return result;
}

export function computeLayout(payload: LibraryPayload, layout: LayoutMode, grouping: GroupingMode): LayoutResult {
  const groups = buildGroups(payload, grouping);
  if (layout === 'bookstore') return layoutBookstore(groups);
  if (layout === 'rotunda') return layoutRotunda(groups);
  return layoutStacks(groups);
}
