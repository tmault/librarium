import * as THREE from 'three';
import type {
  BookSummary,
  GroupingMode,
  LayoutMode,
  LibraryPayload,
  SceneSectionInfo,
} from '../types/library';
import { mulberry32 } from './materials';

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

export interface BookendSpec {
  x: number;
  y: number;
  z: number;
  rotY: number;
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
const PER_SHELF = 52;
const AISLE = 3.6;
const shelfY = (s: number) => 0.34 + s * 0.44;

const TILT = THREE.MathUtils.degToRad(18);
const TABLE_W = 3.4;
const TABLE_D = 1.9;
const TIERS = 4;
const PER_TIER = 9;
const TABLE_BASE_Y = 0.52;
const TIER_RISE = 0.24;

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
    outward: outward.normalize(),
  };
}

// ---------------------------------------------------------------------------
// Grand Stacks
// ---------------------------------------------------------------------------

function layoutStacks(groups: Group[]): LayoutResult {
  const placements = new Map<number, BookPlacement>();
  const bays: BaySpec[] = [];
  const signs: SignSpec[] = [];
  const lamps: LampSpec[] = [];
  const sections: SceneSectionInfo[] = [];
  const baysPerRow = 4;
  const rowPitch = BAY_D + AISLE;

  const totalBays = groups.reduce((n, g) => n + Math.max(1, Math.ceil(g.books.length / (SHELVES * 2 * PER_SHELF))), 0);
  const rows = Math.max(1, Math.ceil(totalBays / baysPerRow));
  const zOffset = -((rows - 1) * rowPitch) / 2;

  let bayIndex = 0;
  const qLean = new THREE.Quaternion();
  const qY = new THREE.Quaternion();
  const zAxis = new THREE.Vector3(0, 0, 1);

  for (const group of groups) {
    const nBays = Math.max(1, Math.ceil(group.books.length / (SHELVES * 2 * PER_SHELF)));
    const firstBay = bayIndex;
    let bi = 0;
    let side = 0;
    let shelf = 0;
    let cursor = -BAY_W / 2 + 0.12;

    const bayCenter = (i: number) => {
      const row = Math.floor(i / baysPerRow);
      const col = i % baysPerRow;
      return {
        x: (col - (baysPerRow - 1) / 2) * (BAY_W + 0.5),
        z: row * rowPitch + zOffset,
      };
    };

    for (const book of group.books) {
      const d = bookDimensions(book);
      if (cursor + d.thickness > BAY_W / 2 - 0.12) {
        cursor = -BAY_W / 2 + 0.12;
        shelf++;
        if (shelf >= SHELVES) {
          shelf = 0;
          side++;
          if (side >= 2) {
            side = 0;
            bi++;
          }
        }
      }
      const idx = firstBay + Math.min(bi, nBays - 1);
      const c = bayCenter(idx);
      const rand = mulberry32(book.id * 6971 + 3);
      const lean = (rand() - 0.5) * 0.05;
      const yawJitter = (rand() - 0.5) * 0.03;
      const sideSign = side === 0 ? 1 : -1;
      const rotY = sideSign * Math.PI / 2 + yawJitter;
      qY.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotY);
      qLean.setFromAxisAngle(zAxis, lean);
      const quat = qLean.clone().multiply(qY);
      const pos = new THREE.Vector3(
        c.x + cursor + d.thickness / 2,
        shelfY(shelf) + d.height / 2 + 0.006,
        c.z + sideSign * (BAY_D / 2 - 0.02 - d.width / 2),
      );
      placements.set(book.id, makePlacement(book, pos, quat, new THREE.Vector3(0, 0, sideSign)));
      cursor += d.thickness + 0.005;
    }

    for (let i = firstBay; i < firstBay + nBays; i++) {
      const c = bayCenter(i);
      bays.push({ x: c.x, z: c.z, rotY: 0, width: BAY_W, height: BAY_H, depth: BAY_D, shelves: SHELVES, doubleSided: true });
    }
    bayIndex += nBays;

    const midBay = bayCenter(firstBay + Math.floor((nBays - 1) / 2));
    signs.push({
      sectionId: group.id,
      name: group.name,
      count: group.books.length,
      accent: group.accent,
      x: midBay.x,
      y: BAY_H + 0.62,
      z: midBay.z,
      rotY: 0,
      width: 2.7,
    });

    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const b of group.books) {
      const p = placements.get(b.id)!.position;
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
    }
    sections.push({
      id: group.id,
      name: group.name,
      count: group.books.length,
      accent: group.accent,
      center: { x: midBay.x, z: midBay.z },
      bounds: { minX: minX - 1.8, maxX: maxX + 1.8, minZ: minZ - 0.6, maxZ: maxZ + 0.6 },
    });
  }

  // Pendant lamps down every aisle.
  for (let row = 0; row < rows; row++) {
    const z = row * rowPitch + zOffset + rowPitch / 2;
    for (let x = -6; x <= 6; x += 4.5) {
      lamps.push({ x, y: 3.9, z, kind: 'pendant' });
    }
  }

  return finish(layouts('stacks', placements, sections, bays, [], signs, lamps, [], 0));
}

// ---------------------------------------------------------------------------
// Bookstore Tables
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

  let tableIndex = 0;
  const tiltQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -TILT);
  const outward = new THREE.Vector3(0, Math.sin(TILT), Math.cos(TILT));

  for (const group of groups) {
    const nTables = Math.max(1, Math.ceil(group.books.length / capacity));
    const first = tableIndex;
    let ti = 0;
    let tier = 0;
    let slot = 0;

    for (const book of group.books) {
      const d = bookDimensions(book);
      if (slot >= PER_TIER) {
        slot = 0;
        tier++;
        if (tier >= TIERS) {
          tier = 0;
          ti++;
        }
      }
      const idx = first + Math.min(ti, nTables - 1);
      const c = tableCenter(idx);
      const stepX = (TABLE_W - 0.5) / PER_TIER;
      const x = c.x - (TABLE_W - 0.5) / 2 + (slot + 0.5) * stepX;
      const surfaceY = TABLE_BASE_Y + tier * TIER_RISE;
      const zLocal = TABLE_D / 2 - 0.3 - tier * 0.42;
      const pos = new THREE.Vector3(
        x,
        surfaceY + (d.height / 2) * Math.cos(TILT) + 0.012,
        c.z + zLocal + (d.thickness / 2) * Math.sin(TILT),
      );
      placements.set(book.id, makePlacement(book, pos, tiltQuat.clone(), outward.clone()));
      slot++;
    }

    for (let i = first; i < first + nTables; i++) {
      const c = tableCenter(i);
      tables.push({
        x: c.x, z: c.z, rotY: 0, width: TABLE_W, depth: TABLE_D,
        tiers: TIERS, baseY: TABLE_BASE_Y, tierRise: TIER_RISE,
      });
    }
    tableIndex += nTables;

    const mid = tableCenter(first + Math.floor((nTables - 1) / 2));
    signs.push({
      sectionId: group.id, name: group.name, count: group.books.length, accent: group.accent,
      x: mid.x, y: 2.75, z: mid.z - TABLE_D / 2 - 0.4, rotY: 0, width: 2.8,
    });

    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const b of group.books) {
      const p = placements.get(b.id)!.position;
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
    }
    sections.push({
      id: group.id, name: group.name, count: group.books.length, accent: group.accent,
      center: { x: mid.x, z: mid.z },
      bounds: { minX: minX - 1.9, maxX: maxX + 1.9, minZ: minZ - 1.2, maxZ: maxZ + 1.2 },
    });
  }

  for (let row = 0; row < rows; row++) {
    const z = row * pitchZ + zOffset + pitchZ / 2;
    for (let x = -8; x <= 8; x += 5.5) lamps.push({ x, y: 3.6, z, kind: 'pendant' });
  }
  // A couple of banker lamps on the front corners for bookshop warmth.
  lamps.push({ x: -(perRow * pitchX) / 2 - 1, y: 0.95, z: zOffset - 2.2, kind: 'banker' });
  lamps.push({ x: (perRow * pitchX) / 2 + 1, y: 0.95, z: zOffset - 2.2, kind: 'banker' });

  return finish(layouts('bookstore', placements, sections, [], tables, signs, lamps, [], 0));
}

// ---------------------------------------------------------------------------
// Grand Rotunda
// ---------------------------------------------------------------------------

function layoutRotunda(groups: Group[]): LayoutResult {
  const placements = new Map<number, BookPlacement>();
  const bays: BaySpec[] = [];
  const signs: SignSpec[] = [];
  const lamps: LampSpec[] = [];
  const sections: SceneSectionInfo[] = [];
  const rings = [9, 13.5, 18, 22.5, 27];
  const capacity = SHELVES * PER_SHELF;
  const qLean = new THREE.Quaternion();
  const qY = new THREE.Quaternion();
  const zAxis = new THREE.Vector3(0, 0, 1);
  const yAxis = new THREE.Vector3(0, 1, 0);

  const ringCount = (r: number) => Math.max(6, Math.floor((2 * Math.PI * r) / 3.9));
  const totalBays = groups.reduce((n, g) => n + Math.max(1, Math.ceil(g.books.length / capacity)), 0);

  // Distribute bays into concentric rings; a partially-filled ring spreads
  // evenly around the full 360° for a true panoramic amphitheater.
  const baySlotsAll: Array<{ r: number; a: number }> = [];
  let remaining = totalBays;
  let lastRing = 0;
  for (let ri = 0; ri < rings.length && remaining > 0; ri++) {
    const cap = ringCount(rings[ri]);
    const take = Math.min(remaining, cap);
    const spread = remaining <= cap;
    for (let j = 0; j < take; j++) {
      const a = (j / (spread ? take : cap)) * Math.PI * 2 + ri * 0.16;
      baySlotsAll.push({ r: rings[ri], a });
    }
    remaining -= take;
    lastRing = ri;
  }
  let overflowSlot = 0;
  while (remaining > 0) {
    const r = rings[rings.length - 1] + 4.5;
    baySlotsAll.push({ r, a: overflowSlot * 0.6180339887 * Math.PI * 2 });
    overflowSlot++;
    remaining--;
    lastRing = rings.length - 1;
  }
  let slotCursor = 0;
  const nextBay = () => baySlotsAll[Math.min(slotCursor++, baySlotsAll.length - 1)];

  for (const group of groups) {
    const nBays = Math.max(1, Math.ceil(group.books.length / capacity));
    const baySlots: Array<{ r: number; a: number }> = [];
    let bi = 0;
    let shelf = 0;
    let cursor = -BAY_W / 2 + 0.12;

    for (let i = 0; i < nBays; i++) baySlots.push(nextBay());

    for (const book of group.books) {
      const d = bookDimensions(book);
      if (cursor + d.thickness > BAY_W / 2 - 0.12) {
        cursor = -BAY_W / 2 + 0.12;
        shelf++;
        if (shelf >= SHELVES) {
          shelf = 0;
          bi = Math.min(bi + 1, nBays - 1);
        }
      }
      const { r, a } = baySlots[bi];
      const rotY = -Math.PI / 2 - a;
      const tangent = new THREE.Vector3(-Math.sin(a), 0, Math.cos(a));
      const inward = new THREE.Vector3(-Math.cos(a), 0, -Math.sin(a));
      const rand = mulberry32(book.id * 6971 + 3);
      qY.setFromAxisAngle(yAxis, rotY + (rand() - 0.5) * 0.03);
      qLean.setFromAxisAngle(zAxis, (rand() - 0.5) * 0.05);
      const quat = qLean.clone().multiply(qY);
      const pos = new THREE.Vector3(r * Math.cos(a), 0, r * Math.sin(a))
        .addScaledVector(tangent, cursor + d.thickness / 2)
        .addScaledVector(inward, BAY_D / 2 - 0.02 - d.width / 2);
      pos.y = shelfY(shelf) + d.height / 2 + 0.006;
      placements.set(book.id, makePlacement(book, pos, quat, inward.clone()));
      cursor += d.thickness + 0.005;
    }

    for (const { r, a } of baySlots) {
      bays.push({
        x: r * Math.cos(a), z: r * Math.sin(a), rotY: -Math.PI / 2 - a,
        width: BAY_W, height: BAY_H, depth: BAY_D, shelves: SHELVES, doubleSided: false,
      });
    }

    const midSlot = baySlots[Math.floor((baySlots.length - 1) / 2)];
    const signR = midSlot.r - 1.0;
    const sx = signR * Math.cos(midSlot.a);
    const sz = signR * Math.sin(midSlot.a);
    signs.push({
      sectionId: group.id, name: group.name, count: group.books.length, accent: group.accent,
      x: sx, y: BAY_H + 0.62, z: sz, rotY: -Math.PI / 2 - midSlot.a, width: 2.7,
    });

    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const b of group.books) {
      const p = placements.get(b.id)!.position;
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
    }
    sections.push({
      id: group.id, name: group.name, count: group.books.length, accent: group.accent,
      center: { x: sx, z: sz },
      bounds: { minX: minX - 1.2, maxX: maxX + 1.2, minZ: minZ - 1.2, maxZ: maxZ + 1.2 },
    });
  }

  // Central reading floor + grand pendant, ring pendants.
  lamps.push({ x: 0, y: 4.6, z: 0, kind: 'pendant' });
  lamps.push({ x: 0, y: 0.92, z: 0, kind: 'banker' });
  const usedRings = rings.slice(0, lastRing + 1);
  for (const r of usedRings) {
    const n = Math.max(4, Math.floor(r / 2.2));
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      lamps.push({ x: (r - 2.4) * Math.cos(a), y: 3.9, z: (r - 2.4) * Math.sin(a), kind: 'pendant' });
    }
  }

  return finish(layouts('rotunda', placements, sections, bays, [], signs, lamps, usedRings, 6.5));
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
): LayoutResult {
  return {
    placements,
    sections,
    worldBounds: { minX: -1, maxX: 1, minZ: -1, maxZ: 1 },
    architecture: { layout, bays, tables, signs, lamps, bookends, rotundaRings, centerRadius },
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