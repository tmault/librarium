export type LayoutMode = 'stacks' | 'bookstore' | 'rotunda';
export type GroupingMode = 'genre' | 'shelf' | 'author' | 'year' | 'color' | 'recent';
export type LightingMode = 'evening' | 'daylight';
export type ReadStatus = 'unread' | 'reading' | 'read';
/** 'orbit' = the overview camera; 'walk' = eye-level first-person walking. */
export type CameraMode = 'orbit' | 'walk';

export interface BookFormat {
  format: string;
  sizeBytes: number;
}

export interface BookColor {
  primary: string;
  secondary: string;
  text: string;
  hue: number;
  saturation: number;
  lightness: number;
}

export interface BookSummary {
  id: number;
  title: string;
  sortTitle: string;
  authors: string[];
  authorSort: string;
  wing: string;
  wingId: string;
  tags: string[];
  shelves: string[];
  series: string | null;
  seriesIndex: number | null;
  publisher: string | null;
  pubYear: number | null;
  addedAt: string | null;
  rating: number | null;
  pages: number | null;
  formats: BookFormat[];
  hasCover: boolean;
  readStatus: ReadStatus;
  color: BookColor;
  atlasIndex: number;
  atlasCol: number;
  atlasRow: number;
  coverUrl: string;
  thumbUrl: string;
  cwaUrl: string | null;
}

export interface BookDetail {
  id: number;
  description: string | null;
  identifiers: Record<string, string>;
  languages: string[];
  similarIds: number[];
}

export interface AtlasMeta {
  cols: number;
  rows: number;
  tileWidth: number;
  tileHeight: number;
  count: number;
  version: string;
  ready: boolean;
}

export interface WingInfo {
  id: string;
  name: string;
  count: number;
  accent: string;
}

export interface ShelfInfo {
  id: number;
  name: string;
  count: number;
}

export interface TagCount {
  name: string;
  count: number;
}

export interface LibraryMeta {
  mode: 'calibre' | 'demo';
  bookCount: number;
  cwaPublicUrl: string | null;
  atlas: AtlasMeta;
  wings: WingInfo[];
  shelves: ShelfInfo[];
  topTags: TagCount[];
  formats: string[];
}

export interface LibraryPayload {
  meta: LibraryMeta;
  books: BookSummary[];
}

export interface SectionFootprint {
  x: number;
  z: number;
  w: number;
  d: number;
  rotY: number;
}

export interface SceneSectionInfo {
  id: string;
  name: string;
  count: number;
  accent: string;
  center: { x: number; z: number };
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  footprints?: SectionFootprint[];
}

export interface MinimapBookDot {
  id: number;
  x: number;
  z: number;
  highlighted: boolean;
}

export interface CameraMinimapState {
  cameraX: number;
  cameraZ: number;
  targetX: number;
  targetZ: number;
  yaw: number;
  worldBounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  sections: SceneSectionInfo[];
  highlightedPoints: Array<{ x: number; z: number; id: number }>;
}

export interface LibrarySceneCallbacks {
  onHoverBook: (book: BookSummary | null, screenPos: { x: number; y: number } | null) => void;
  onSelectBook: (book: BookSummary | null) => void;
  onSectionsChange: (sections: SceneSectionInfo[]) => void;
  onCameraMove: (state: CameraMinimapState) => void;
  onReady: () => void;
  /** Camera mode changed (orbit ↔ eye-level walk). */
  onCameraModeChange?: (mode: CameraMode) => void;
  /** The arrival flythrough started (true) or finished / was skipped (false). */
  onArrivalChange?: (active: boolean) => void;
}
