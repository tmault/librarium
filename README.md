# Librarium

**A 3D interactive library for your Calibre / Calibre-Web-Automated collection.**

Walk through warm architectural walnut stacks, browse face-out indie bookstore tables, or sweep around a grand circular rotunda — all powered directly by your Calibre-Web-Automated library (`metadata.db`, `app.db`, and cover art) at 60 FPS.

## Highlights

- **Three 3D Browsing Layouts**
  - **Grand Stacks** — Double-sided architectural timber bookcases with glowing brass section signs, warm shelf lighting, and realistic page-count thicknesses & typographic spines.
  - **Bookstore Tables** — Angled face-out display tables and ledges showing every real book cover simultaneously via WebP cover sprite atlases.
  - **Grand Rotunda** — Concentric circular library atrium surrounding a brass-inlaid reading hall.
- **Six Live Organization Modes**
  - **Curated Genre Wings** (intelligently groups raw Calibre tags into architectural wings), **CWA Shelves**, **Author (A–Z)**, **Era / Year**, **Color Spectrum**, and **Recently Added**.
- **Tactile Book Inspection**
  - Hover any book to gently slide it off the shelf; click to smoothly fly the camera in and pull the physical 3D book out for 360° drag-to-spin inspection with full-resolution cover art.
  - Side inspector drawer shows synopsis, rating, tags, CWA shelves, similar books nearby (click to fly directly to them!), direct format downloads, and one-click **Open in Calibre-Web**.
- **Live 3D Search Spotlight & Floorplan Minimap**
  - Press `Cmd+K` or `/` to search by title, author, tag, shelf, series, or publisher — matching books glow and slide forward across the entire 3D hall while non-matches dim.
  - Interactive 2D floorplan radar shows your position, view cone, and glowing search matches; click anywhere to glide there.
  - **Surprise Me** button swoops the camera through the aisles to a serendipitous pick.
- **Evening Study & Daylight Gallery Lighting**
  - Switch smoothly between warm evening lamp ambiance and sunlit oak gallery lighting.
- **Safe, Live Calibre-Web-Automated Integration**
  - Mounts your Calibre library and optional CWA `app.db` **read-only**; snapshots SQLite to `/tmp` on mtime changes (zero lock contention with CWA, full WAL safety) and automatically refreshes when new books are ingested.
  - Pre-builds and caches 256-book WebP cover atlases and dominant cover color palettes on disk for instant startup.
  - Includes a built-in **Demo Mode** (180 books with procedural covers) when no Calibre library is mounted.

## Controls

| Action | Control |
| --- | --- |
| Orbit camera / Spin pulled book | Left-click + drag |
| Pan across aisles | Right-click + drag or `Shift` + drag |
| Zoom / Dolly | Mouse wheel / pinch |
| Glide through aisles | `W A S D` or Arrow keys |
| Spotlight Search | `Cmd+K` / `Ctrl+K` or `/` |
| Reset camera | `R` (in walk mode: back to the entrance) |
| Close book inspector / search | `Esc` |
| Toggle eye-level walk mode | `V` or the footprints button |
| Walk / walk faster (walk mode) | `W A S D` or Arrow keys / hold `Shift` |
| Look around (walk mode) | Left-click + drag (a click without dragging still pulls a book) |
| Step forward / back (walk mode) | Mouse wheel / pinch |
| Render quality (Low / High / Ultra) | Gauge button (remembered per browser) |
| Skip the arrival flythrough | Any click or key (plays once per session; off with reduced motion) |

## Quick Start (Docker Compose)

```yaml
services:
  librarium:
    build: .
    container_name: librarium
    restart: unless-stopped
    ports:
      - "8080:8080"
    environment:
      CALIBRE_LIBRARY_PATH: /calibre-library
      CWA_APP_DB_PATH: /cwa/app.db
      CWA_PUBLIC_URL: https://calibre.example.com
      CACHE_DIR: /data/cache
    volumes:
      - /path/to/calibre-library:/calibre-library:ro
      - /path/to/calibre-web-automated/app.db:/cwa/app.db:ro
      - librarium-cache:/data/cache

volumes:
  librarium-cache:
```

Run:
```bash
docker compose up -d --build
```
Then open `http://localhost:8080`.

## Configuration

| Environment Variable | Default | Description |
| --- | --- | --- |
| `CALIBRE_LIBRARY_PATH` | `/calibre-library` | Directory containing Calibre `metadata.db` and book folders |
| `CWA_APP_DB_PATH` | `/cwa/app.db` | Optional path to Calibre-Web-Automated `app.db` (shelves & read status) |
| `CWA_PUBLIC_URL` | `""` | Public URL of your Calibre-Web-Automated instance for "Open in Calibre-Web" links |
| `CACHE_DIR` | `/data/cache` | Persistent directory for cached cover atlases and extracted color palettes |
| `DEMO_MODE` | `auto` | `auto` (uses Calibre if `metadata.db` exists, else demo), `true`, or `false` |
| `ALLOW_DIRECT_DOWNLOAD` | `true` | Enable direct `/api/books/{id}/download/{format}` file downloads |
| `RELOAD_CHECK_SECONDS` | `30` | Interval for checking `metadata.db` / `app.db` updates |

## Local Development

```bash
# Backend (uses Demo Mode automatically when no Calibre library is configured)
python3 -m venv .venv
.venv/bin/pip install -r backend/requirements.txt
uvicorn app.main:app --app-dir backend --reload --port 8080

# Frontend
cd frontend
npm install
npm run dev
```

## Architecture

- **Backend**: Python 3.12 + FastAPI + Pillow — read-only SQLite snapshot reader for Calibre `metadata.db` & CWA `app.db`, smart genre wing classifier, dominant cover color extractor, WebP cover sprite-sheet atlas builder, and similarity recommender.
- **Frontend**: React 18 + TypeScript + Three.js + Tailwind CSS — instanced custom-shader 3D book renderer (combining backend front-cover WebP atlases and client Canvas2D typographic spine atlases), damped camera flight controller, hero 3D book inspector, and interactive SVG floorplan minimap.
