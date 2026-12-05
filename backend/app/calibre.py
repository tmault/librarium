"""Read-only Calibre / Calibre-Web-Automated access.

The host volumes are mounted ``:ro`` and CWA may be writing in WAL mode, so we
never open the source databases directly. Instead we copy ``metadata.db``
(plus ``-wal``/``-shm``) into a snapshot directory whenever the source
mtime/size changes, fold the WAL into the copy, and open the snapshot
read-only. This guarantees zero lock contention with CWA.

All catalog data is loaded with single bulk SELECTs per table (no N+1).
"""

from __future__ import annotations

import hashlib
import math
import re
import shutil
import sqlite3
import threading
from collections import Counter, defaultdict
from contextlib import closing
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

from . import classifier
from .config import Settings
from .covers import PER_ATLAS, CoverStore

# ---------------------------------------------------------------------------
# Snapshot handling
# ---------------------------------------------------------------------------


class SnapshotDB:
    """A read-only snapshot of a (possibly WAL-mode, possibly :ro) SQLite file."""

    def __init__(self, source: Path, snapshot_dir: Path, name: str):
        self.source = Path(source)
        self.snapshot_dir = Path(snapshot_dir)
        self.snapshot = self.snapshot_dir / name
        self._fingerprint: tuple | None = None
        self._lock = threading.Lock()

    def available(self) -> bool:
        try:
            return self.source.is_file() and self.source.stat().st_size > 0
        except OSError:
            return False

    def fingerprint(self) -> tuple | None:
        """(mtime, size) of the db *and* its WAL — WAL writes don't touch the db mtime."""
        try:
            st = self.source.stat()
        except OSError:
            return None
        wal = Path(str(self.source) + "-wal")
        try:
            wst = wal.stat()
            wal_fp = (wst.st_mtime_ns, wst.st_size)
        except OSError:
            wal_fp = (0, 0)
        return (st.st_mtime_ns, st.st_size, *wal_fp)

    def refresh(self) -> bool:
        """Copy the source if changed. Returns True when a new snapshot was taken."""
        with self._lock:
            fp = self.fingerprint()
            if fp is None:
                return False
            if fp == self._fingerprint and self.snapshot.is_file():
                return False
            self.snapshot_dir.mkdir(parents=True, exist_ok=True)
            last_error: Exception | None = None
            for _attempt in range(2):
                try:
                    shutil.copyfile(self.source, self.snapshot)
                    for suffix in ("-wal", "-shm"):
                        side = Path(str(self.source) + suffix)
                        target = Path(str(self.snapshot) + suffix)
                        if side.is_file():
                            shutil.copyfile(side, target)
                        else:
                            target.unlink(missing_ok=True)
                    # Fold any copied WAL into the snapshot so subsequent
                    # read-only opens are always consistent.
                    with closing(sqlite3.connect(self.snapshot)) as con:
                        con.execute("PRAGMA wal_checkpoint(TRUNCATE)")
                    for suffix in ("-wal", "-shm"):
                        Path(str(self.snapshot) + suffix).unlink(missing_ok=True)
                    # Sanity check the snapshot is readable.
                    with closing(self.connect()) as con:
                        con.execute("SELECT count(*) FROM sqlite_master").fetchone()
                    self._fingerprint = fp
                    return True
                except (OSError, sqlite3.Error) as exc:
                    last_error = exc
            if self.snapshot.is_file() and self._fingerprint is not None:
                # Keep the previous good snapshot; retry on the next check.
                return False
            raise RuntimeError(f"cannot snapshot {self.source}: {last_error}") from last_error

    def connect(self) -> sqlite3.Connection:
        con = sqlite3.connect(self.snapshot.as_uri() + "?mode=ro", uri=True)
        con.row_factory = sqlite3.Row
        return con


# ---------------------------------------------------------------------------
# Book records & catalog
# ---------------------------------------------------------------------------


@dataclass
class Book:
    summary: dict  # exact BookSummary contract fields
    description: str | None = None
    identifiers: dict = field(default_factory=dict)
    languages: list = field(default_factory=list)
    cover_path: Path | None = None
    cover_mtime: int = 0
    demo_cover: bool = False
    rel_path: str = ""  # path relative to the library root (calibre mode)
    data_names: dict = field(default_factory=dict)  # FORMAT -> filename stem

    @property
    def id(self) -> int:
        return self.summary["id"]


@dataclass
class Catalog:
    books: list[Book]
    summaries: list[dict]
    meta: dict
    version: str
    index: BookIndex
    loaded_at: datetime


def _parse_dt(value) -> datetime | None:
    if not value:
        return None
    text = str(value).strip().replace("Z", "+00:00")
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        m = re.search(r"(\d{4})-(\d{2})-(\d{2})", text)
        if not m:
            return None
        try:
            dt = datetime(int(m[1]), int(m[2]), int(m[3]))
        except ValueError:
            return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _pub_year(value) -> int | None:
    dt = _parse_dt(value)
    if dt is None or dt.year < 1400 or dt.year > 2100:
        return None  # Calibre's 0101-01-01 placeholder and other junk
    return dt.year


def _iso_z(dt: datetime | None) -> str | None:
    if dt is None or dt.year < 1400 or dt.year > 2100:
        return None
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def _rating_from_calibre(raw: int | None) -> int | float | None:
    """Calibre stores 0..10 (2 = 1 star ... 10 = 5 stars); 0 means unrated."""
    if not raw or raw <= 0:
        return None
    value = round(raw / 2, 1)
    return int(value) if value == int(value) else value


def _series_index(raw: float | None) -> int | float | None:
    if raw is None:
        return None
    value = round(float(raw), 2)
    return int(value) if value == int(value) else value


# ---------------------------------------------------------------------------
# Similarity engine (weighted Jaccard + author/series/wing/year signals)
# ---------------------------------------------------------------------------


class BookIndex:
    def __init__(self, books: list[Book]):
        self.by_id: dict[int, Book] = {b.id: b for b in books}
        self.tag_index: dict[str, set[int]] = defaultdict(set)
        self.author_index: dict[str, set[int]] = defaultdict(set)
        self.series_index: dict[str, set[int]] = defaultdict(set)
        self.wing_index: dict[str, set[int]] = defaultdict(set)
        self._tags: dict[int, set[str]] = {}
        self._authors: dict[int, set[str]] = {}
        self._similar_cache: dict[int, list[int]] = {}

        for book in books:
            s = book.summary
            tags = set(s.get("tags") or [])
            authors = set(s.get("authors") or [])
            self._tags[book.id] = tags
            self._authors[book.id] = authors
            for tag in tags:
                self.tag_index[tag].add(book.id)
            for author in authors:
                self.author_index[author].add(book.id)
            if s.get("series"):
                self.series_index[s["series"]].add(book.id)
            self.wing_index[s["wingId"]].add(book.id)

        # Inverse-frequency weights: rare shared tags mean more than ubiquitous ones.
        self.tag_weight: dict[str, float] = {
            tag: 1.0 / (1.0 + math.log(1 + len(ids)))
            for tag, ids in self.tag_index.items()
        }

    def _score(self, a: Book, b: Book) -> float:
        ta, tb = self._tags[a.id], self._tags[b.id]
        union = ta | tb
        weight_sum = sum(self.tag_weight[t] for t in union)
        shared = sum(self.tag_weight[t] for t in ta & tb)
        score = 3.0 * (shared / weight_sum if weight_sum else 0.0)
        if self._authors[a.id] & self._authors[b.id]:
            score += 2.0
        sa, sb = a.summary.get("series"), b.summary.get("series")
        if sa and sa == sb:
            score += 2.5
        if a.summary["wingId"] == b.summary["wingId"]:
            score += 1.0
        ya, yb = a.summary.get("pubYear"), b.summary.get("pubYear")
        if ya and yb:
            score += 0.75 * max(0.0, 1.0 - abs(ya - yb) / 20.0)
        return score

    def similar(self, book_id: int, limit: int = 8) -> list[int]:
        cached = self._similar_cache.get(book_id)
        if cached is not None:
            return cached
        book = self.by_id.get(book_id)
        if book is None:
            return []
        s = book.summary
        candidates: set[int] = set()
        for tag in self._tags[book_id]:
            candidates |= self.tag_index[tag]
        for author in self._authors[book_id]:
            candidates |= self.author_index[author]
        if s.get("series"):
            candidates |= self.series_index[s["series"]]
        candidates |= self.wing_index[s["wingId"]]
        candidates.discard(book_id)
        scored = sorted(
            ((self._score(book, self.by_id[cid]), cid) for cid in candidates),
            key=lambda pair: (-pair[0], pair[1]),
        )
        result = [cid for _score, cid in scored[:limit]]
        self._similar_cache[book_id] = result
        return result


# ---------------------------------------------------------------------------
# Calibre library
# ---------------------------------------------------------------------------


class CalibreLibrary:
    mode = "calibre"

    def __init__(self, settings: Settings, cover_store: CoverStore):
        self.settings = settings
        self.cover_store = cover_store
        self.library_root = settings.calibre_library_path
        self.metadata = SnapshotDB(
            settings.metadata_db_path, settings.db_snapshot_dir, "metadata.db"
        )
        self.app_db = SnapshotDB(settings.cwa_app_db_path, settings.db_snapshot_dir, "app.db")
        self._load_lock = threading.Lock()
        self.catalog: Catalog | None = None
        self.reload_if_changed(force=True)

    # -- loading ------------------------------------------------------------

    def reload_if_changed(self, force: bool = False) -> bool:
        with self._load_lock:
            meta_fp = self.metadata.fingerprint()
            app_fp = self.app_db.fingerprint()
            current = getattr(self, "_fingerprints", None)
            if not force and current == (meta_fp, app_fp) and self.catalog is not None:
                return False
            self.metadata.refresh()
            app_available = self.app_db.available()
            if app_available:
                try:
                    self.app_db.refresh()
                except RuntimeError:
                    app_available = False  # unreadable app.db: skip gracefully
            catalog = self._build_catalog(app_available)
            self.catalog = catalog
            self._fingerprints = (meta_fp, app_fp)
            self.cover_store.flush_colors()
            return True

    def _build_catalog(self, app_available: bool) -> Catalog:
        with closing(self.metadata.connect()) as con:
            tables = {
                row[0]
                for row in con.execute("SELECT name FROM sqlite_master WHERE type='table'")
            }
            if "books" not in tables:
                raise RuntimeError("metadata.db has no books table — not a Calibre library")

            def rows(sql: str) -> list[sqlite3.Row]:
                return list(con.execute(sql))

            book_rows = rows(
                "SELECT id, title, sort, timestamp, pubdate, path, has_cover, series_index FROM books"
            )

            authors_by_book = self._linked_values(con, tables, "books_authors_link", "author", "authors", "name")
            author_sort_by_book: dict[int, str] = {}
            if "books_authors_link" in tables and "authors" in tables:
                for row in rows(
                    "SELECT l.book AS book, a.sort AS sort FROM books_authors_link l "
                    "JOIN authors a ON a.id = l.author ORDER BY l.id"
                ):
                    author_sort_by_book.setdefault(int(row["book"]), str(row["sort"] or ""))
            tags_by_book = self._linked_values(con, tables, "books_tags_link", "tag", "tags", "name")
            series_by_book = self._linked_values(con, tables, "books_series_link", "series", "series", "name")
            publishers_by_book = self._linked_values(con, tables, "books_publishers_link", "publisher", "publishers", "name")
            ratings_by_book = self._linked_values(con, tables, "books_ratings_link", "rating", "ratings", "rating")

            languages_by_book: dict[int, list] = defaultdict(list)
            if "books_languages_link" in tables and "languages" in tables:
                for row in rows(
                    "SELECT l.book AS book, g.lang_code AS code FROM books_languages_link l "
                    "JOIN languages g ON g.id = l.lang_code ORDER BY l.item_order, l.id"
                ):
                    languages_by_book[row["book"]].append(row["code"])

            comments_by_book: dict[int, str] = {}
            if "comments" in tables:
                for row in rows("SELECT book, text FROM comments ORDER BY id"):
                    text = (row["text"] or "").strip()
                    if text:
                        comments_by_book[row["book"]] = text

            identifiers_by_book: dict[int, dict] = defaultdict(dict)
            if "identifiers" in tables:
                for row in rows("SELECT book, type, val FROM identifiers ORDER BY id"):
                    if row["type"] and row["val"]:
                        identifiers_by_book[row["book"]].setdefault(str(row["type"]).lower(), str(row["val"]))

            pages_by_book: dict[int, int] = {}
            if "books_pages_link" in tables:
                cols = {r[1] for r in con.execute("PRAGMA table_info(books_pages_link)")}
                page_col = "pages" if "pages" in cols else next((c for c in cols if c not in {"id", "book"}), None)
                if page_col:
                    for row in rows(f"SELECT book, {page_col} AS pages FROM books_pages_link"):
                        try:
                            pages = int(row["pages"] or 0)
                        except (TypeError, ValueError):
                            pages = 0
                        if pages > 0:
                            pages_by_book[row["book"]] = pages

            data_by_book: dict[int, list] = defaultdict(list)
            data_names: dict[int, dict] = defaultdict(dict)
            if "data" in tables:
                for row in rows("SELECT book, format, uncompressed_size, name FROM data ORDER BY id"):
                    fmt = str(row["format"] or "").upper()
                    if not fmt:
                        continue
                    data_by_book[row["book"]].append(
                        {"format": fmt, "sizeBytes": int(row["uncompressed_size"] or 0)}
                    )
                    if row["name"]:
                        data_names[row["book"]].setdefault(fmt, str(row["name"]))

        shelves_by_book, read_by_book, shelf_rows = self._load_app_db(app_available)

        books: list[Book] = []
        for row in book_rows:
            book_id = int(row["id"])
            title = str(row["title"] or "Untitled")
            sort_title = str(row["sort"] or title)
            authors = [str(a) for a in authors_by_book.get(book_id, [])]
            author_sort = author_sort_by_book.get(book_id) or (authors[0] if authors else "")
            tags = [str(t) for t in tags_by_book.get(book_id, [])]
            wing = classifier.classify(tags, title, authors)
            series_list = series_by_book.get(book_id, [])
            series = str(series_list[0]) if series_list else None
            publisher_list = publishers_by_book.get(book_id, [])
            publisher = str(publisher_list[0]) if publisher_list else None
            rating_list = ratings_by_book.get(book_id, [])
            rating = _rating_from_calibre(int(rating_list[0]) if rating_list else None)

            rel_path = str(row["path"] or "")
            cover_path = self.library_root / rel_path / "cover.jpg"
            has_cover = bool(row["has_cover"]) and cover_path.is_file()
            cover_mtime = int(cover_path.stat().st_mtime) if has_cover else 0
            color = self.cover_store.color_for(
                book_id, cover_mtime, cover_path if has_cover else None, title, wing.id
            )

            formats = sorted(data_by_book.get(book_id, []), key=lambda f: f["format"])
            summary = {
                "id": book_id,
                "title": title,
                "sortTitle": sort_title,
                "authors": authors,
                "authorSort": author_sort,
                "wing": wing.name,
                "wingId": wing.id,
                "tags": tags,
                "shelves": shelves_by_book.get(book_id, []),
                "series": series,
                "seriesIndex": _series_index(row["series_index"]) if series else None,
                "publisher": publisher,
                "pubYear": _pub_year(row["pubdate"]),
                "addedAt": _iso_z(_parse_dt(row["timestamp"])),
                "rating": rating,
                "pages": pages_by_book.get(book_id),
                "formats": formats,
                "hasCover": has_cover,
                "readStatus": read_by_book.get(book_id, "unread"),
                "color": color,
                "atlasIndex": 0,
                "atlasCol": 0,
                "atlasRow": 0,
                "coverUrl": f"/api/books/{book_id}/cover",
                "thumbUrl": f"/api/books/{book_id}/cover?size=thumb",
                "cwaUrl": (
                    f"{self.settings.cwa_public_url}/book/{book_id}"
                    if self.settings.cwa_public_url
                    else None
                ),
            }
            books.append(
                Book(
                    summary=summary,
                    description=comments_by_book.get(book_id),
                    identifiers=dict(identifiers_by_book.get(book_id, {})),
                    languages=[str(c) for c in languages_by_book.get(book_id, [])],
                    cover_path=cover_path if has_cover else None,
                    cover_mtime=cover_mtime,
                    demo_cover=False,
                    rel_path=rel_path,
                    data_names=dict(data_names.get(book_id, {})),
                )
            )

        books.sort(key=lambda b: (b.summary["sortTitle"].casefold(), b.id))
        for position, book in enumerate(books):
            slot = position % PER_ATLAS
            book.summary["atlasIndex"] = position // PER_ATLAS
            book.summary["atlasCol"] = slot % 16
            book.summary["atlasRow"] = slot // 16

        meta = self._build_meta(books, shelf_rows)
        version = self._version(books)
        index = BookIndex(books)
        return Catalog(
            books=books,
            summaries=[b.summary for b in books],
            meta=meta,
            version=version,
            index=index,
            loaded_at=datetime.now(timezone.utc),
        )

    @staticmethod
    def _linked_values(
        con: sqlite3.Connection,
        tables: set[str],
        link_table: str,
        fk_col: str,
        value_table: str,
        value_col: str,
    ) -> dict[int, list]:
        if link_table not in tables or value_table not in tables:
            return {}
        result: dict[int, list] = defaultdict(list)
        sql = (
            f"SELECT l.book AS book, v.{value_col} AS val FROM {link_table} l "
            f"JOIN {value_table} v ON v.id = l.{fk_col} ORDER BY l.id"
        )
        for row in con.execute(sql):
            result[row["book"]].append(row["val"])
        return result

    def _load_app_db(self, app_available: bool):
        shelves_by_book: dict[int, list[str]] = defaultdict(list)
        read_by_book: dict[int, str] = {}
        shelf_rows: list[dict] = []
        if not app_available:
            return shelves_by_book, read_by_book, shelf_rows
        try:
            with closing(self.app_db.connect()) as con:
                tables = {
                    row[0]
                    for row in con.execute("SELECT name FROM sqlite_master WHERE type='table'")
                }
                shelf_names: dict[int, str] = {}
                if "shelf" in tables:
                    for row in con.execute("SELECT id, name FROM shelf ORDER BY id"):
                        shelf_names[int(row["id"])] = str(row["name"])
                        shelf_rows.append({"id": int(row["id"]), "name": str(row["name"])})
                if "book_shelf_link" in tables and shelf_names:
                    for row in con.execute(
                        "SELECT book_id, shelf FROM book_shelf_link ORDER BY id"
                    ):
                        name = shelf_names.get(int(row["shelf"]))
                        if name:
                            shelves_by_book[int(row["book_id"])].append(name)
                if "book_read_link" in tables:
                    status_by_book: dict[int, set[int]] = defaultdict(set)
                    for row in con.execute("SELECT book_id, read_status FROM book_read_link"):
                        try:
                            status_by_book[int(row["book_id"])].add(int(row["read_status"]))
                        except (TypeError, ValueError):
                            continue
                    for book_id, statuses in status_by_book.items():
                        if 2 in statuses:
                            read_by_book[book_id] = "reading"
                        elif 1 in statuses:
                            read_by_book[book_id] = "read"
                        else:
                            read_by_book[book_id] = "unread"
        except sqlite3.Error:
            # Unreadable / incompatible app.db: shelves and read status are optional.
            return defaultdict(list), {}, []
        return shelves_by_book, read_by_book, shelf_rows

    def _build_meta(self, books: list[Book], shelf_rows: list[dict]) -> dict:
        tag_counter: Counter = Counter()
        format_counter: Counter = Counter()
        shelf_counter: Counter = Counter()
        for book in books:
            for tag in book.summary["tags"]:
                if not classifier.is_noise_tag(tag):
                    tag_counter[tag] += 1
            for fmt in book.summary["formats"]:
                format_counter[fmt["format"]] += 1
            for shelf in book.summary["shelves"]:
                shelf_counter[shelf] += 1
        shelves = [
            {"id": s["id"], "name": s["name"], "count": shelf_counter.get(s["name"], 0)}
            for s in shelf_rows
            if shelf_counter.get(s["name"], 0) > 0
        ]
        return {
            "mode": self.mode,
            "bookCount": len(books),
            "cwaPublicUrl": self.settings.cwa_public_url or None,
            "wings": classifier.wing_counts([b.summary["wingId"] for b in books]),
            "shelves": shelves,
            "topTags": [
                {"name": name, "count": count}
                for name, count in sorted(tag_counter.items(), key=lambda kv: (-kv[1], kv[0]))[:24]
            ],
            "formats": [fmt for fmt, _ in sorted(format_counter.items(), key=lambda kv: (-kv[1], kv[0]))],
        }

    def _version(self, books: list[Book]) -> str:
        parts = [self.mode, str(len(books))]
        parts.extend(f"{b.id}:{b.cover_mtime}:{int(b.summary['hasCover'])}" for b in books)
        return hashlib.sha1("|".join(parts).encode("utf-8")).hexdigest()[:12]

    # -- queries ------------------------------------------------------------

    def detail(self, book_id: int) -> dict | None:
        catalog = self.catalog
        if catalog is None:
            return None
        book = catalog.index.by_id.get(book_id)
        if book is None:
            return None
        return {
            "id": book.id,
            "description": book.description,
            "identifiers": book.identifiers,
            "languages": book.languages,
            "similarIds": catalog.index.similar(book_id),
        }