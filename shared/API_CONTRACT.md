# Librarium API & Scene Interface Contract

All subagents MUST adhere strictly to this contract.

## 1. Backend REST API (FastAPI on port `8080`, served under `/api`)

### `GET /api/health`
Returns service health and library stats:
```json
{
  "status": "ok",
  "mode": "calibre" | "demo",
  "bookCount": 1753,
  "atlasReady": true,
  "atlasCount": 7,
  "lastLoadedAt": "2026-12-05T13:20:00Z"
}
```

### `GET /api/library`
Returns the full catalog payload needed for instant client-side 3D rendering, filtering, and search.
Response JSON (`LibraryPayload`):
```json
{
  "meta": {
    "mode": "calibre" | "demo",
    "bookCount": 1753,
    "cwaPublicUrl": "https://calibre.tail73d993.ts.net",
    "atlas": {
      "cols": 16,
      "rows": 16,
      "tileWidth": 128,
      "tileHeight": 192,
      "count": 7,
      "version": "hash-or-timestamp",
      "ready": true
    },
    "wings": [
      { "id": "software-engineering", "name": "Software & Engineering", "count": 210, "accent": "#3b82f6" }
    ],
    "shelves": [
      { "id": 1, "name": "Humble Bundle - O'Reilly Programming", "count": 48 }
    ],
    "topTags": [
      { "name": "History", "count": 52 }
    ],
    "formats": ["EPUB", "PDF", "MOBI", "AZW3"]
  },
  "books": [
    {
      "id": 3,
      "title": "Debugging Teams",
      "sortTitle": "Debugging Teams",
      "authors": ["Brian W. Fitzpatrick", "Ben Collins-Sussman"],
      "authorSort": "Fitzpatrick, Brian W.",
      "wing": "Software & Engineering",
      "wingId": "software-engineering",
      "tags": ["Software Engineering", "Management"],
      "shelves": ["Humble Bundle - O'Reilly Programming"],
      "series": null,
      "seriesIndex": null,
      "publisher": "O'Reilly Media",
      "pubYear": 2015,
      "addedAt": "2026-08-12T10:00:00Z",
      "rating": 4,
      "pages": 216,
      "formats": [
        { "format": "EPUB", "sizeBytes": 25165454 }
      ],
      "hasCover": true,
      "readStatus": "unread" | "reading" | "read",
      "color": {
        "primary": "#1e3a5f",
        "secondary": "#d97706",
        "text": "#f8fafc",
        "hue": 214,
        "saturation": 0.52,
        "lightness": 0.25
      },
      "atlasIndex": 0,
      "atlasCol": 2,
      "atlasRow": 0,
      "coverUrl": "/api/books/3/cover",
      "thumbUrl": "/api/books/3/cover?size=thumb",
      "cwaUrl": "https://calibre.tail73d993.ts.net/book/3"
    }
  ]
}
```
Note: `description` is omitted from the bulk `/api/library` payload to keep payload fast (~600KB gzipped), and returned on demand in `GET /api/books/{id}` (plus `shortDescription` optional or omitted).

### `GET /api/books/{book_id}`
Returns detailed book metadata (`BookDetail`), including full `description` (clean HTML/text), `identifiers` (e.g. `isbn`), and `similar` (top 8 related book IDs computed by shared wing/tags/author/series):
```json
{
  "id": 3,
  "description": "In the course of their 20+-year engineering careers...",
  "identifiers": { "isbn": "9781491932056" },
  "languages": ["eng"],
  "similarIds": [12, 44, 98, 102]
}
```

### `GET /api/books/{book_id}/cover`
- Query param `size`: `"full"` (default, max 800px high WebP/JPEG) or `"thumb"` (max 256px high WebP/JPEG).
- Returns image bytes with `Cache-Control: public, max-age=86400`.
- If `hasCover` is false or file missing, returns a clean dynamically generated typographic cover image (never 404 for valid book IDs!).

### `GET /api/atlases/{index}`
- Returns WebP (or JPEG fallback) sprite sheet image `index` (`0 .. atlas.count - 1`), dimensions `2048x3072` (16 cols × 16 rows of 128×192 tiles).
- Returns `Cache-Control: public, max-age=3600` and `ETag`.
- If atlases are still warming up in background on first boot, wait or build that specific atlas on-demand so the endpoint ALWAYS returns a valid image.

### `GET /api/books/{book_id}/download/{fmt}`
- Optional direct download of the book file from `/calibre-library` (read-only), with `Content-Disposition: attachment`. Only enabled if `ALLOW_DIRECT_DOWNLOAD` is true (default `true`).

### `POST /api/reload`
- Triggers an immediate check/reload of `metadata.db` and `app.db` and returns updated `status` + `bookCount`.

## 2. Frontend 3D Engine Contract (`frontend/src/scene/LibraryScene.ts`)

`LibraryScene` is a self-contained class mounted onto an `HTMLDivElement` container, controlled cleanly via methods and callbacks (no React dependency inside `src/scene/`!).

See `frontend/src/types/library.ts` for exact TypeScript interfaces:
- `LayoutMode = 'stacks' | 'bookstore' | 'rotunda'`
- `GroupingMode = 'genre' | 'shelf' | 'author' | 'year' | 'color' | 'recent'`
- `LightingMode = 'evening' | 'daylight'`
- `LibrarySceneCallbacks`:
  - `onHoverBook(book: BookSummary | null, screenPos: { x: number; y: number } | null): void`
  - `onSelectBook(book: BookSummary | null): void`
  - `onSectionsChange(sections: SceneSectionInfo[]): void`
  - `onCameraMove(state: CameraMinimapState): void`
  - `onReady(): void`
- `LibraryScene` public methods:
  - `constructor(container: HTMLElement, callbacks: LibrarySceneCallbacks)`
  - `setLibrary(payload: LibraryPayload): void`
  - `setLayout(layout: LayoutMode): void`
  - `setGrouping(grouping: GroupingMode): void`
  - `setLighting(lighting: LightingMode): void`
  - `setHighlightedBookIds(ids: Set<number> | null): void` (`null` = no filter active, all books normal; `Set` = highlight matching books and dim others)
  - `selectBookById(bookId: number | null, flyTo?: boolean): void`
  - `flyToSection(sectionId: string): void`
  - `flyToWorldPosition(x: number, z: number): void`
  - `surpriseMe(candidateIds?: number[]): BookSummary | null`
  - `resetCamera(): void`
  - `dispose(): void`
