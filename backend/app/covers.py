"""Cover processing: dominant colors, procedural covers, disk caches and sprite atlases.

Everything here is deterministic and disk-cached so restarts are instant and
the 3D scene can texture thousands of books from a handful of atlas images.
"""

from __future__ import annotations

import colorsys
import hashlib
import io
import json
import math
import random
import threading
from pathlib import Path
from typing import TYPE_CHECKING, Any

from PIL import Image, ImageDraw, ImageFont

if TYPE_CHECKING:  # pragma: no cover
    from .calibre import Book

# ---------------------------------------------------------------------------
# Atlas geometry (shared contract with the frontend)
# ---------------------------------------------------------------------------
COLS = 16
ROWS = 16
TILE_W = 128
TILE_H = 192
PER_ATLAS = COLS * ROWS  # 256 books per atlas
ATLAS_W = COLS * TILE_W  # 2048
ATLAS_H = ROWS * TILE_H  # 3072
ATLAS_QUALITY = 78

FULL_MAX_HEIGHT = 800
THUMB_MAX_HEIGHT = 256

# ---------------------------------------------------------------------------
# Color helpers
# ---------------------------------------------------------------------------

def hex_to_rgb(value: str) -> tuple[int, int, int]:
    value = value.lstrip("#")
    return tuple(int(value[i : i + 2], 16) for i in (0, 2, 4))  # type: ignore[return-value]


def rgb_to_hex(rgb: tuple[float, float, float]) -> str:
    return "#{:02x}{:02x}{:02x}".format(*(max(0, min(255, round(c))) for c in rgb))


def rgb_to_hsl(rgb: tuple[int, int, int]) -> tuple[float, float, float]:
    h, l, s = colorsys.rgb_to_hls(*(c / 255.0 for c in rgb))
    return h * 360.0, s, l


def hsl_to_rgb(hue: float, saturation: float, lightness: float) -> tuple[int, int, int]:
    r, g, b = colorsys.hls_to_rgb((hue % 360.0) / 360.0, lightness, saturation)
    return round(r * 255), round(g * 255), round(b * 255)


def _color_dict(primary: tuple[int, int, int], secondary: tuple[int, int, int]) -> dict:
    hue, sat, light = rgb_to_hsl(primary)
    return {
        "primary": rgb_to_hex(primary),
        "secondary": rgb_to_hex(secondary),
        "text": "#f8fafc" if light < 0.55 else "#141210",
        "hue": round(hue) % 360,
        "saturation": round(sat, 2),
        "lightness": round(light, 2),
    }


def _is_extreme(px: tuple[int, int, int]) -> bool:
    return max(px) > 242 or max(px) < 14


def extract_colors(cover_path: Path) -> dict:
    """Dominant bookbinding color from a cover image (24x36 sample grid)."""
    with Image.open(cover_path) as im:
        try:
            im.draft("RGB", (48, 72))  # fast JPEG DCT downscale when available
        except Exception:
            pass
        im = im.convert("RGB").resize((24, 36), Image.LANCZOS)
        pixels = list(im.getdata())

    usable = [p for p in pixels if not _is_extreme(p)]
    if len(usable) < max(8, len(pixels) // 12):
        usable = pixels  # monochrome / extreme cover: keep everything

    bins: dict[tuple[int, int, int], list[tuple[int, int, int]]] = {}
    for p in usable:
        key = (p[0] // 24, p[1] // 24, p[2] // 24)
        bins.setdefault(key, []).append(p)
    ordered = sorted(bins.values(), key=len, reverse=True)

    def avg(group: list[tuple[int, int, int]]) -> tuple[int, int, int]:
        n = len(group)
        return (
            round(sum(p[0] for p in group) / n),
            round(sum(p[1] for p in group) / n),
            round(sum(p[2] for p in group) / n),
        )

    primary = avg(ordered[0])
    secondary = None
    for group in ordered[1:]:
        cand = avg(group)
        dist = math.sqrt(sum((a - b) ** 2 for a, b in zip(primary, cand)))
        if dist > 64:
            secondary = cand
            break

    # Enrich toward a rich bookbinding tone (avoid washed-out / near-black).
    h, s, l = rgb_to_hsl(primary)
    if s >= 0.05:
        s = min(1.0, max(s, 0.30))
    l = max(0.16, min(0.62, l))
    primary = hsl_to_rgb(h, s, l)

    if secondary is None:
        secondary = hsl_to_rgb(h + 150.0, 0.55, 0.55)
    return _color_dict(primary, secondary)


# Classic bookcloth palette for books without covers.
_CLOTH_PALETTE = (
    "#7f1d1d", "#1e3a5f", "#14532d", "#4a1d5e", "#134e4a", "#78350f",
    "#292524", "#831843", "#1e293b", "#3f6212", "#7c2d12", "#312e81",
    "#0c4a6e", "#581c87", "#713f12", "#064e3b",
)
_ACCENT_PALETTE = (
    "#d97706", "#e7e5e4", "#b45309", "#84cc16", "#f59e0b", "#94a3b8",
    "#fbbf24", "#a8a29e",
)


def fallback_color(title: str, wing_id: str) -> dict:
    """Deterministic handsome bookcloth color derived from title + wing."""
    digest = hashlib.sha256(f"{title}|{wing_id}".encode("utf-8")).digest()
    h = int.from_bytes(digest[:8], "big")
    base = hex_to_rgb(_CLOTH_PALETTE[h % len(_CLOTH_PALETTE)])
    hue, sat, light = rgb_to_hsl(base)
    hue = (hue + ((h >> 8) % 17) - 8) % 360
    light = max(0.14, min(0.5, light + (((h >> 16) % 9) - 4) * 0.008))
    sat = min(1.0, max(sat, 0.32))
    primary = hsl_to_rgb(hue, sat, light)
    secondary = hex_to_rgb(_ACCENT_PALETTE[(h >> 24) % len(_ACCENT_PALETTE)])
    return _color_dict(primary, secondary)


# ---------------------------------------------------------------------------
# Typography helpers
# ---------------------------------------------------------------------------

_FONT_CANDIDATES = (
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/TTF/DejaVuSans-Bold.ttf",
)


def get_font(size: int, bold: bool = True) -> ImageFont.FreeTypeFont:
    if bold:
        for path in _FONT_CANDIDATES:
            if Path(path).is_file():
                try:
                    return ImageFont.truetype(path, size)
                except OSError:
                    pass
    # Pillow's bundled scalable font (works on slim images with no system fonts).
    return ImageFont.load_default(size=size)


def wrap_text(draw: ImageDraw.ImageDraw, text: str, font: Any, max_width: int) -> list[str]:
    words = text.split()
    lines: list[str] = []
    line = ""
    for word in words:
        candidate = f"{line} {word}".strip()
        if draw.textlength(candidate, font=font) <= max_width or not line:
            line = candidate
        else:
            lines.append(line)
            line = word
    if line:
        lines.append(line)
    return lines


def _draw_centered_lines(
    draw: ImageDraw.ImageDraw,
    lines: list[str],
    font: Any,
    fill: str,
    center_x: int,
    top_y: int,
    line_gap: float = 1.22,
) -> int:
    y = top_y
    step = font.size * line_gap
    for line in lines:
        width = draw.textlength(line, font=font)
        draw.text((center_x - width / 2, y), line, font=font, fill=fill)
        y += step
    return int(y)


def _fit_title(
    draw: ImageDraw.ImageDraw,
    text: str,
    max_width: int,
    max_height: int,
    start_size: int,
    min_size: int = 14,
    bold: bool = True,
) -> tuple[Any, list[str], float]:
    """Shrink the title font until the wrapped block fits the available space."""
    size = start_size
    while True:
        font = get_font(size, bold=bold)
        lines = wrap_text(draw, text, font, max_width)
        block_h = len(lines) * size * 1.22
        widest = max((draw.textlength(line, font=font) for line in lines), default=0)
        if (block_h <= max_height and widest <= max_width) or size <= min_size:
            return font, lines, block_h
        size = max(min_size, size - 2)


def _cloth_background(width: int, height: int, primary: str) -> Image.Image:
    """Subtle vertical-gradient bookcloth background."""
    base = hex_to_rgb(primary)
    h, s, l = rgb_to_hsl(base)
    im = Image.new("RGB", (width, height))
    draw = ImageDraw.Draw(im)
    for y in range(height):
        t = y / max(1, height - 1)
        shade = l + 0.035 * math.sin(t * math.pi) - 0.02 * t
        draw.line([(0, y), (width, y)], fill=hsl_to_rgb(h, s, max(0.05, min(0.95, shade))))
    return im


# ---------------------------------------------------------------------------
# Procedural covers
# ---------------------------------------------------------------------------

def render_typographic_cover(
    title: str,
    author: str,
    color: dict,
    wing_name: str = "",
    width: int = 512,
    height: int = 768,
) -> Image.Image:
    """Clean typographic fallback cover for books with no cover image."""
    im = _cloth_background(width, height, color["primary"])
    draw = ImageDraw.Draw(im)
    text = color["text"]
    accent = color["secondary"]

    inset = width // 24
    draw.rectangle([inset, inset, width - inset, height - inset], outline=accent, width=2)
    draw.rectangle(
        [inset + 8, inset + 8, width - inset - 8, height - inset - 8], outline=accent, width=1
    )

    title_font, lines, block_h = _fit_title(
        draw, title.upper(), width - 4 * inset, int(height * 0.60) - inset * 2, max(20, width // 11)
    )
    top = int(height * 0.30 - block_h / 2)
    _draw_centered_lines(draw, lines, title_font, text, width // 2, max(inset * 2, top))

    author_font = get_font(max(13, width // 20), bold=False)
    author_lines = wrap_text(draw, author.upper(), author_font, width - 4 * inset)
    _draw_centered_lines(draw, author_lines, author_font, accent, width // 2, int(height * 0.66))

    if wing_name:
        small = get_font(max(10, width // 30), bold=False)
        label = wing_name.upper()
        w = draw.textlength(label, font=small)
        draw.text(((width - w) / 2, height - inset * 2.4), label, font=small, fill=text)
    # Small colophon diamond.
    cx, cy = width // 2, int(height * 0.82)
    r = width // 40
    draw.polygon([(cx, cy - r), (cx + r, cy), (cx, cy + r), (cx - r, cy)], fill=accent)
    return im


def render_demo_cover(
    seed: int,
    title: str,
    author: str,
    color: dict,
    width: int = 512,
    height: int = 768,
) -> Image.Image:
    """Artful editorial geometric/typographic cover, deterministic per seed."""
    rng = random.Random(seed)
    primary = color["primary"]
    secondary = color["secondary"]
    text = color["text"]
    im = _cloth_background(width, height, primary)
    draw = ImageDraw.Draw(im, "RGBA")

    h, s, l = rgb_to_hsl(hex_to_rgb(primary))
    tint = rgb_to_hex(hsl_to_rgb(h, s, min(0.9, l + 0.14)))
    shade = rgb_to_hex(hsl_to_rgb(h, s, max(0.05, l - 0.10)))
    variant = seed % 6

    if variant == 0:  # offset orb + bottom band
        r = int(width * 0.34)
        cx, cy = int(width * 0.68), int(height * 0.30)
        draw.ellipse([cx - r, cy - r, cx + r, cy + r], fill=secondary)
        draw.ellipse([cx - r // 2, cy - r // 2, cx + r // 2, cy + r // 2], fill=tint)
        draw.rectangle([0, int(height * 0.78), width, height], fill=shade)
        title_top = int(height * 0.50)
    elif variant == 1:  # diagonal corner stripes + centered block
        for i in range(7):
            off = i * width // 9
            draw.line([(off, 0), (0, off)], fill=secondary, width=width // 28)
        draw.rectangle(
            [width // 8, int(height * 0.36), width - width // 8, int(height * 0.64)],
            fill=shade,
        )
        title_top = int(height * 0.40)
    elif variant == 2:  # concentric arcs, title lower third
        cx, cy = width // 2, int(height * 0.26)
        for i, rr in enumerate(range(width // 2, width // 10, -width // 12)):
            col = secondary if i % 2 == 0 else tint
            draw.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], outline=col, width=width // 40)
        title_top = int(height * 0.58)
    elif variant == 3:  # grid of squares + title band
        step = width // 6
        for gx in range(6):
            for gy in range(4):
                if rng.random() < 0.45:
                    x0, y0 = gx * step, gy * step
                    draw.rectangle(
                        [x0 + 4, y0 + 4, x0 + step - 4, y0 + step - 4],
                        fill=secondary if rng.random() < 0.5 else tint,
                    )
        draw.rectangle([0, int(height * 0.44), width, int(height * 0.70)], fill=shade)
        title_top = int(height * 0.47)
    elif variant == 4:  # vertical spine band
        band = width // 4
        draw.rectangle([0, 0, band, height], fill=secondary)
        draw.rectangle([band, 0, band + width // 24, height], fill=tint)
        for i in range(5):
            y = int(height * (0.15 + 0.16 * i))
            draw.line([(band // 4, y), (band - band // 4, y)], fill=shade, width=3)
        title_top = int(height * 0.28)
    else:  # triangle peaks
        base_y = int(height * 0.52)
        for i, (px, ph) in enumerate(
            [(0.22, 0.30), (0.52, 0.42), (0.82, 0.24)]
        ):
            cx = int(width * px)
            pw = width // 3
            pheight = int(height * ph)
            col = secondary if i == 1 else tint
            draw.polygon(
                [(cx - pw, base_y), (cx, base_y - pheight), (cx + pw, base_y)], fill=col
            )
        draw.rectangle([0, base_y, width, base_y + height // 60], fill=secondary)
        title_top = int(height * 0.60)

    # Title block, fitted so long titles never collide with the author rule.
    left_margin = width // 3 if variant == 4 else width // 10
    usable_w = width - left_margin - width // 10
    author_y = int(height * 0.86)
    max_block_h = author_y - 26 - title_top
    title_font, lines, block_h = _fit_title(
        draw, title.upper(), usable_w, max_block_h, max(20, width // 12)
    )
    if block_h > max_block_h:
        title_top = max(height // 16, author_y - 26 - int(block_h))
    cx = left_margin + usable_w // 2
    _draw_centered_lines(draw, lines, title_font, text, cx, title_top)

    # Author + rule near the bottom.
    author_w = usable_w if variant == 4 else width - width // 5
    author_font, author_lines, _ = _fit_title(
        draw, author.upper(), author_w, height - author_y - 8, max(12, width // 24), min_size=9, bold=False
    )
    rule_left = left_margin if variant == 4 else width // 10
    draw.line([(rule_left, author_y - 14), (width - width // 10, author_y - 14)], fill=secondary, width=2)
    _draw_centered_lines(draw, author_lines, author_font, text, cx if variant == 4 else width // 2, author_y)
    return im.convert("RGB")


# ---------------------------------------------------------------------------
# Cover store: color persistence + rendered cover disk cache
# ---------------------------------------------------------------------------

class CoverStore:
    def __init__(self, cache_dir: Path):
        self.cache_dir = Path(cache_dir)
        self.covers_dir = self.cache_dir / "covers"
        self.demo_dir = self.cache_dir / "demo"
        self.covers_dir.mkdir(parents=True, exist_ok=True)
        self.demo_dir.mkdir(parents=True, exist_ok=True)
        self._colors_path = self.cache_dir / "colors.json"
        self._colors_lock = threading.Lock()
        self._colors: dict[str, dict] = {}
        self._colors_dirty = False
        try:
            self._colors = json.loads(self._colors_path.read_text(encoding="utf-8"))
            if not isinstance(self._colors, dict):
                self._colors = {}
        except (OSError, ValueError):
            self._colors = {}
        self._gen_locks_guard = threading.Lock()
        self._gen_locks: dict[str, threading.Lock] = {}

    def _gen_lock(self, key: str) -> threading.Lock:
        with self._gen_locks_guard:
            lock = self._gen_locks.get(key)
            if lock is None:
                lock = threading.Lock()
                self._gen_locks[key] = lock
            return lock

    # -- colors -------------------------------------------------------------

    def color_for(
        self,
        book_id: int,
        cover_mtime: int,
        cover_path: Path | None,
        title: str,
        wing_id: str,
    ) -> dict:
        key = f"{book_id}:{cover_mtime}"
        with self._colors_lock:
            cached = self._colors.get(key)
        if cached is not None:
            return cached
        if cover_path is not None and cover_path.is_file():
            try:
                color = extract_colors(cover_path)
            except Exception:
                color = fallback_color(title, wing_id)
        else:
            color = fallback_color(title, wing_id)
        with self._colors_lock:
            self._colors[key] = color
            self._colors_dirty = True
        return color

    def flush_colors(self) -> None:
        with self._colors_lock:
            if not self._colors_dirty:
                return
            data = dict(self._colors)
            self._colors_dirty = False
        tmp = self._colors_path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")
        tmp.replace(self._colors_path)

    # -- images -------------------------------------------------------------

    def base_image(self, book: Book) -> Image.Image:
        """Full-resolution source image for a book (real cover or procedural)."""
        if book.cover_path is not None and book.cover_path.is_file():
            with Image.open(book.cover_path) as im:
                im.load()
                return im.convert("RGB")
        summary = book.summary
        author = ", ".join(summary.get("authors") or []) or "Unknown"
        if book.demo_cover:
            cache = self.demo_dir / f"{summary['id']}_{book.cover_mtime}.webp"
            if cache.is_file():
                try:
                    with Image.open(cache) as im:
                        return im.convert("RGB")
                except Exception:
                    pass
            im = render_demo_cover(
                summary["id"], summary["title"], author, summary["color"]
            )
            try:
                im.save(cache, "WEBP", quality=85)
            except OSError:
                pass
            return im
        return render_typographic_cover(
            summary["title"], author, summary["color"], summary.get("wing", "")
        )

    def cover_bytes(self, book: Book, size: str, webp: bool = True) -> tuple[bytes, str]:
        """Rendered cover bytes for the API, disk-cached per (id, size, mtime, ext)."""
        max_h = FULL_MAX_HEIGHT if size == "full" else THUMB_MAX_HEIGHT
        ext = "webp" if webp else "jpg"
        key = f"{book.summary['id']}_{size}_{book.cover_mtime}_{'d' if book.demo_cover else 'r'}"
        cache = self.covers_dir / f"{key}.{ext}"
        if cache.is_file():
            try:
                return cache.read_bytes(), f"image/{'webp' if webp else 'jpeg'}"
            except OSError:
                pass
        with self._gen_lock(key):
            if cache.is_file():
                return cache.read_bytes(), f"image/{'webp' if webp else 'jpeg'}"
            with self.base_image(book) as im:
                if im.height > max_h:
                    new_w = max(1, round(im.width * max_h / im.height))
                    im = im.resize((new_w, max_h), Image.LANCZOS)
                buf = io.BytesIO()
                if webp:
                    im.save(buf, "WEBP", quality=82, method=4)
                else:
                    im.save(buf, "JPEG", quality=85)
                data = buf.getvalue()
            try:
                tmp = cache.with_suffix(f".{ext}.tmp")
                tmp.write_bytes(data)
                tmp.replace(cache)
            except OSError:
                pass
            return data, f"image/{'webp' if webp else 'jpeg'}"

    def tile_image(self, book: Book, tile_w: int = TILE_W, tile_h: int = TILE_H) -> Image.Image:
        """Cover resized to fit an atlas tile, centered on the book's cloth color."""
        with self.base_image(book) as im:
            scale = min(tile_w / im.width, tile_h / im.height)
            new_size = (max(1, round(im.width * scale)), max(1, round(im.height * scale)))
            resized = im.resize(new_size, Image.LANCZOS)
        tile = Image.new("RGB", (tile_w, tile_h), book.summary["color"]["primary"])
        tile.paste(resized, ((tile_w - new_size[0]) // 2, (tile_h - new_size[1]) // 2))
        return tile


# ---------------------------------------------------------------------------
# Sprite-sheet atlas builder
# ---------------------------------------------------------------------------

class AtlasBuilder:
    """Builds and caches 2048x3072 WebP sprite sheets, one per 256 books.

    Books must already be in their final sorted catalog order; atlas positions
    are derived from that order. ``ensure(index)`` is safe to call concurrently
    with the background warmer thanks to per-index locks, so the API never 404s
    on a valid index while warming is in progress.
    """

    def __init__(self, cache_dir: Path, books: list[Book], version: str, cover_store: CoverStore):
        self.cache_dir = Path(cache_dir)
        self.books = books
        self.version = version
        self.cover_store = cover_store
        self.count = math.ceil(len(books) / PER_ATLAS) if books else 0
        self._locks_guard = threading.Lock()
        self._index_locks: dict[int, threading.Lock] = {}
        self._stop = threading.Event()

    def path_for(self, index: int) -> Path:
        return self.cache_dir / f"atlas_{self.version}_{index}.webp"

    def all_ready(self) -> bool:
        return all(self.path_for(i).is_file() for i in range(self.count))

    def stop(self) -> None:
        self._stop.set()

    def _index_lock(self, index: int) -> threading.Lock:
        with self._locks_guard:
            lock = self._index_locks.get(index)
            if lock is None:
                lock = threading.Lock()
                self._index_locks[index] = lock
            return lock

    def ensure(self, index: int) -> Path:
        """Return the atlas file for *index*, building it synchronously if needed."""
        if index < 0 or index >= self.count:
            raise IndexError(f"atlas index out of range: {index}")
        path = self.path_for(index)
        if path.is_file():
            return path
        with self._index_lock(index):
            if path.is_file():
                return path
            self._build(index, path)
            return path

    def _build(self, index: int, path: Path, abort: threading.Event | None = None) -> bool:
        atlas = Image.new("RGB", (ATLAS_W, ATLAS_H), "#141210")
        start = index * PER_ATLAS
        for offset, book in enumerate(self.books[start : start + PER_ATLAS]):
            if abort is not None and abort.is_set():
                return False  # shutting down; leave no partial file behind
            col = offset % COLS
            row = offset // COLS
            tile = self.cover_store.tile_image(book)
            atlas.paste(tile, (col * TILE_W, row * TILE_H))
        tmp = path.with_suffix(".webp.tmp")
        atlas.save(tmp, "WEBP", quality=ATLAS_QUALITY, method=4)
        tmp.replace(path)
        return True

    def warm_all(self) -> None:
        """Background worker body: build every atlas in order, then clean stale ones."""
        for i in range(self.count):
            if self._stop.is_set():
                return
            path = self.path_for(i)
            if path.is_file():
                continue
            try:
                with self._index_lock(i):
                    if not path.is_file():
                        self._build(i, path, abort=self._stop)
            except Exception:
                # A single bad cover must not kill the warmer; on-demand
                # requests will retry the index later.
                continue
        if not self._stop.is_set():
            self._cleanup_stale()

    def _cleanup_stale(self) -> None:
        prefix = "atlas_"
        suffix = ".webp"
        try:
            for path in self.cache_dir.glob(f"{prefix}*{suffix}"):
                name = path.name[len(prefix) : -len(suffix)]
                version, _, idx = name.rpartition("_")
                if version != self.version and idx.isdigit():
                    path.unlink(missing_ok=True)
        except OSError:
            pass

    def meta(self) -> dict:
        return {
            "cols": COLS,
            "rows": ROWS,
            "tileWidth": TILE_W,
            "tileHeight": TILE_H,
            "count": self.count,
            "version": self.version,
            "ready": self.all_ready(),
        }