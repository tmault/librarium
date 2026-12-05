"""Comprehensive API tests for the Librarium backend.

Covers demo mode end-to-end and a real temporary Calibre metadata.db + CWA
app.db fixture (ratings, placeholder dates, pages, shelves, read status,
covers, downloads, path-traversal rejection, WAL reloads and SPA serving).
"""

from __future__ import annotations

import io
import os
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.config import load_settings
from app.main import create_app

# ---------------------------------------------------------------------------
# Environment / fixtures
# ---------------------------------------------------------------------------

BOOK_SUMMARY_KEYS = {
    "id", "title", "sortTitle", "authors", "authorSort", "wing", "wingId",
    "tags", "shelves", "series", "seriesIndex", "publisher", "pubYear",
    "addedAt", "rating", "pages", "formats", "hasCover", "readStatus",
    "color", "atlasIndex", "atlasCol", "atlasRow", "coverUrl", "thumbUrl", "cwaUrl",
}
COLOR_KEYS = {"primary", "secondary", "text", "hue", "saturation", "lightness"}


@pytest.fixture
def env(tmp_path, monkeypatch):
    library = tmp_path / "library"
    library.mkdir()
    monkeypatch.setenv("CALIBRE_LIBRARY_PATH", str(library))
    monkeypatch.setenv("CWA_APP_DB_PATH", str(tmp_path / "cwa" / "app.db"))
    monkeypatch.setenv("CWA_PUBLIC_URL", "https://cwa.example.com/")
    monkeypatch.setenv("CACHE_DIR", str(tmp_path / "cache"))
    monkeypatch.setenv("DB_SNAPSHOT_DIR", str(tmp_path / "snapshots"))
    monkeypatch.setenv("STATIC_DIR", str(tmp_path / "static"))  # does not exist
    monkeypatch.setenv("DEMO_MODE", "auto")
    monkeypatch.setenv("ALLOW_DIRECT_DOWNLOAD", "true")
    monkeypatch.setenv("RELOAD_CHECK_SECONDS", "3600")
    return {
        "tmp": tmp_path,
        "library": library,
        "app_db": tmp_path / "cwa" / "app.db",
        "cache": tmp_path / "cache",
        "snapshots": tmp_path / "snapshots",
        "static": tmp_path / "static",
    }


@pytest.fixture
def demo_client(env):
    with TestClient(create_app(load_settings())) as client:
        yield client


METADATA_SCHEMA = """
CREATE TABLE books (
    id INTEGER PRIMARY KEY AUTOINCREMENT, uuid TEXT, title TEXT NOT NULL DEFAULT 'Unknown',
    sort TEXT, timestamp TIMESTAMP, pubdate TIMESTAMP, series_index REAL NOT NULL DEFAULT 1.0,
    last_modified TIMESTAMP NOT NULL DEFAULT '2000-01-01T00:00:00+00:00',
    path TEXT NOT NULL DEFAULT '', has_cover BOOL DEFAULT 0, flags INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE authors (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, sort TEXT, link TEXT NOT NULL DEFAULT '');
CREATE TABLE books_authors_link (id INTEGER PRIMARY KEY AUTOINCREMENT, book INTEGER NOT NULL, author INTEGER NOT NULL, UNIQUE(book, author));
CREATE TABLE tags (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE);
CREATE TABLE books_tags_link (id INTEGER PRIMARY KEY AUTOINCREMENT, book INTEGER NOT NULL, tag INTEGER NOT NULL, UNIQUE(book, tag));
CREATE TABLE series (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, sort TEXT);
CREATE TABLE books_series_link (id INTEGER PRIMARY KEY AUTOINCREMENT, book INTEGER NOT NULL, series INTEGER NOT NULL, UNIQUE(book, series));
CREATE TABLE publishers (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, sort TEXT);
CREATE TABLE books_publishers_link (id INTEGER PRIMARY KEY AUTOINCREMENT, book INTEGER NOT NULL, publisher INTEGER NOT NULL, UNIQUE(book, publisher));
CREATE TABLE ratings (id INTEGER PRIMARY KEY AUTOINCREMENT, rating INTEGER NOT NULL UNIQUE);
CREATE TABLE books_ratings_link (id INTEGER PRIMARY KEY AUTOINCREMENT, book INTEGER NOT NULL, rating INTEGER NOT NULL, UNIQUE(book, rating));
CREATE TABLE comments (id INTEGER PRIMARY KEY AUTOINCREMENT, book INTEGER NOT NULL, text TEXT NOT NULL);
CREATE TABLE identifiers (id INTEGER PRIMARY KEY AUTOINCREMENT, book INTEGER NOT NULL, type TEXT NOT NULL, val TEXT NOT NULL, UNIQUE(book, type));
CREATE TABLE languages (id INTEGER PRIMARY KEY AUTOINCREMENT, lang_code TEXT NOT NULL UNIQUE);
CREATE TABLE books_languages_link (id INTEGER PRIMARY KEY AUTOINCREMENT, book INTEGER NOT NULL, lang_code INTEGER NOT NULL, item_order INTEGER DEFAULT 0, UNIQUE(book, lang_code));
CREATE TABLE data (id INTEGER PRIMARY KEY AUTOINCREMENT, book INTEGER NOT NULL, format TEXT NOT NULL, uncompressed_size INTEGER NOT NULL, name TEXT NOT NULL, UNIQUE(book, format));
"""
PAGES_SCHEMA = (
    "CREATE TABLE books_pages_link (id INTEGER PRIMARY KEY AUTOINCREMENT, book INTEGER NOT NULL, pages INTEGER NOT NULL);"
)


def _make_cover(path: Path, color: str, accent: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    im = Image.new("RGB", (120, 180), color)
    from PIL import ImageDraw

    draw = ImageDraw.Draw(im)
    draw.rectangle([10, 10, 110, 60], fill=accent)
    draw.rectangle([10, 120, 110, 170], fill="#f5f0e6")
    im.save(path, "JPEG", quality=90)


def _insert_book(con, *, title, library_root, sort=None, path, authors, tags, timestamp,
                 pubdate, rating=None, series=None, series_index=1.0,
                 publisher=None, pages=None, has_cover=False, comment=None,
                 isbn=None, languages=("eng",), formats=()):
    cur = con.execute(
        "INSERT INTO books (title, sort, timestamp, pubdate, series_index, path, has_cover) "
        "VALUES (?,?,?,?,?,?,?)",
        (title, sort or title, timestamp, pubdate, series_index, path, int(has_cover)),
    )
    book_id = cur.lastrowid
    for name, sort_name in authors:
        aid = con.execute(
            "INSERT INTO authors (name, sort) VALUES (?,?)", (name, sort_name)
        ).lastrowid
        con.execute("INSERT INTO books_authors_link (book, author) VALUES (?,?)", (book_id, aid))
    for tag in tags:
        row = con.execute("SELECT id FROM tags WHERE name=?", (tag,)).fetchone()
        tid = row[0] if row else con.execute("INSERT INTO tags (name) VALUES (?)", (tag,)).lastrowid
        con.execute("INSERT INTO books_tags_link (book, tag) VALUES (?,?)", (book_id, tid))
    if series:
        row = con.execute("SELECT id FROM series WHERE name=?", (series,)).fetchone()
        sid = row[0] if row else con.execute("INSERT INTO series (name, sort) VALUES (?,?)", (series, series)).lastrowid
        con.execute("INSERT INTO books_series_link (book, series) VALUES (?,?)", (book_id, sid))
    if publisher:
        row = con.execute("SELECT id FROM publishers WHERE name=?", (publisher,)).fetchone()
        pid = row[0] if row else con.execute("INSERT INTO publishers (name, sort) VALUES (?,?)", (publisher, publisher)).lastrowid
        con.execute("INSERT INTO books_publishers_link (book, publisher) VALUES (?,?)", (book_id, pid))
    if rating is not None:
        row = con.execute("SELECT id FROM ratings WHERE rating=?", (rating,)).fetchone()
        rid = row[0] if row else con.execute("INSERT INTO ratings (rating) VALUES (?)", (rating,)).lastrowid
        con.execute("INSERT INTO books_ratings_link (book, rating) VALUES (?,?)", (book_id, rid))
    if pages is not None and con.execute(
        "SELECT name FROM sqlite_master WHERE name='books_pages_link'"
    ).fetchone():
        con.execute("INSERT INTO books_pages_link (book, pages) VALUES (?,?)", (book_id, pages))
    if comment:
        con.execute("INSERT INTO comments (book, text) VALUES (?,?)", (book_id, comment))
    if isbn:
        con.execute("INSERT INTO identifiers (book, type, val) VALUES (?,?,?)", (book_id, "isbn", isbn))
    for code in languages:
        row = con.execute("SELECT id FROM languages WHERE lang_code=?", (code,)).fetchone()
        lid = row[0] if row else con.execute("INSERT INTO languages (lang_code) VALUES (?)", (code,)).lastrowid
        con.execute("INSERT INTO books_languages_link (book, lang_code) VALUES (?,?)", (book_id, lid))
    for fmt, size, name, content in formats:
        con.execute(
            "INSERT INTO data (book, format, uncompressed_size, name) VALUES (?,?,?,?)",
            (book_id, fmt, size, name),
        )
        if content is not None:
            file_path = Path(library_root) / path / f"{name}.{fmt.lower()}"
            file_path.parent.mkdir(parents=True, exist_ok=True)
            file_path.write_bytes(content)
    return book_id


def build_calibre_fixture(env, *, include_pages=True, include_app=True):
    """Create a realistic temporary Calibre library + CWA app.db. Returns book ids."""
    library: Path = env["library"]
    con = sqlite3.connect(library / "metadata.db")
    con.executescript(METADATA_SCHEMA + (PAGES_SCHEMA if include_pages else ""))

    ids = {}
    p1 = library / "Brian W. Fitzpatrick/Debugging Teams (1)"
    _make_cover(p1 / "cover.jpg", "#1e3a5f", "#d97706")
    ids["debugging"] = _insert_book(
        con, library_root=library, title="Debugging Teams", path=str(p1.relative_to(library)),
        authors=[("Brian W. Fitzpatrick", "Fitzpatrick, Brian W."), ("Ben Collins-Sussman", "Collins-Sussman, Ben")],
        tags=["Software Engineering", "Management", "Source: Humble Bundle"],
        timestamp="2026-08-12T10:00:00+00:00", pubdate="2015-10-01T00:00:00+00:00",
        rating=8, publisher="O'Reilly Media", pages=216, has_cover=True,
        comment="<p>In the course of their 20+-year engineering careers, the authors learned that great software is built by great teams.</p>",
        isbn="9781491932056",
        formats=[("EPUB", 25165454, "Debugging Teams - Brian W. Fitzpatrick", b"FAKE-EPUB-DEBUGGING"),
                 ("PDF", 8000000, "Debugging Teams - Brian W. Fitzpatrick", b"FAKE-PDF-DEBUGGING")],
    )
    p2 = library / "Frank Herbert/Dune (2)"
    _make_cover(p2 / "cover.jpg", "#7c2d12", "#f59e0b")
    ids["dune"] = _insert_book(
        con, library_root=library, title="Dune", path=str(p2.relative_to(library)),
        authors=[("Frank Herbert", "Herbert, Frank")],
        tags=["Science Fiction", "Space Opera"],
        timestamp="2025-02-01T08:30:00+00:00", pubdate="1965-08-01T00:00:00+00:00",
        rating=10, series="Dune Chronicles", series_index=1.0, pages=688, has_cover=True,
        comment="Set on the desert planet Arrakis, Dune is the story of Paul Atreides.",
        isbn="9780441172719",
        formats=[("EPUB", 3000000, "Dune - Frank Herbert", b"FAKE-EPUB-DUNE")],
    )
    p3 = library / "Marcus Aurelius/Meditations (3)"
    ids["meditations"] = _insert_book(
        con, library_root=library, title="Meditations", path=str(p3.relative_to(library)),
        authors=[("Marcus Aurelius", "Aurelius, Marcus")],
        tags=["Philosophy", "Stoicism"],
        timestamp="2024-11-20T12:00:00+00:00", pubdate="0101-01-01T00:00:00+00:00",
        rating=0, has_cover=False,
        comment="Private notes of the Roman emperor on Stoic philosophy.",
        formats=[("EPUB", 500000, "Meditations - Marcus Aurelius", b"FAKE-EPUB-MEDITATIONS")],
    )
    p4 = library / "Andrew Hunt/The Pragmatic Programmer (4)"
    _make_cover(p4 / "cover.jpg", "#14532d", "#e7e5e4")
    ids["pragmatic"] = _insert_book(
        con, library_root=library, title="The Pragmatic Programmer", sort="Pragmatic Programmer, The",
        path=str(p4.relative_to(library)),
        authors=[("Andrew Hunt", "Hunt, Andrew"), ("David Thomas", "Thomas, David")],
        tags=["Programming", "Software"],
        timestamp="2026-01-05T09:00:00+00:00", pubdate="1999-10-20T00:00:00+00:00",
        rating=7, pages=352, has_cover=True,
        formats=[("EPUB", 4000000, "Pragmatic Programmer - Andrew Hunt", b"FAKE-EPUB-PRAGMATIC"),
                 ("MOBI", 5000000, "Pragmatic Programmer - Andrew Hunt", b"FAKE-MOBI-PRAGMATIC")],
    )
    p5 = library / "Stephen Hawking/A Brief History of Time (5)"
    ids["hawking"] = _insert_book(
        con, library_root=library, title="A Brief History of Time", path=str(p5.relative_to(library)),
        authors=[("Stephen Hawking", "Hawking, Stephen")],
        tags=["Science", "Physics"],
        timestamp="2025-06-15T14:00:00+00:00", pubdate="1988-04-01T00:00:00+00:00",
        rating=6, pages=212, has_cover=False,
        formats=[("PDF", 12000000, "Brief History of Time - Stephen Hawking", b"FAKE-PDF-HAWKING")],
    )
    p6 = library / "Umberto Eco/The Name of the Rose (6)"
    _make_cover(p6 / "cover.jpg", "#4a1d5e", "#d97706")
    ids["rose"] = _insert_book(
        con, library_root=library, title="The Name of the Rose", sort="Name of the Rose, The",
        path=str(p6.relative_to(library)),
        authors=[("Umberto Eco", "Eco, Umberto")],
        tags=["Historical Fiction", "Mystery"],
        timestamp="2025-09-09T09:09:00+00:00", pubdate="1980-01-01T00:00:00+00:00",
        rating=9, pages=536, has_cover=True, languages=("eng", "ita"),
        isbn="9780156001311",
        formats=[("EPUB", 2000000, "Name of the Rose - Umberto Eco", b"FAKE-EPUB-ROSE")],
    )
    # Malicious path escaping the library root (file really exists outside it).
    outside = env["tmp"] / "outside"
    outside.mkdir(exist_ok=True)
    (outside / "secret.epub").write_bytes(b"SECRET-OUTSIDE-CONTENT")
    ids["traversal"] = _insert_book(
        con, library_root=library, title="Traversal Test", path="../outside",
        authors=[("Evil Actor", "Actor, Evil")], tags=["Reference"],
        timestamp="2026-02-02T02:02:00+00:00", pubdate="2020-01-01T00:00:00+00:00",
        formats=[("EPUB", 22, "secret", None)],
    )
    p8 = library / "Frank Herbert/Dune Messiah (8)"
    ids["messiah"] = _insert_book(
        con, library_root=library, title="Dune Messiah", path=str(p8.relative_to(library)),
        authors=[("Frank Herbert", "Herbert, Frank")],
        tags=["Science Fiction", "Space Opera"],
        timestamp="2025-03-01T08:30:00+00:00", pubdate="1969-01-01T00:00:00+00:00",
        rating=4, series="Dune Chronicles", series_index=2.0, pages=331,
        formats=[("EPUB", 1500000, "Dune Messiah - Frank Herbert", b"FAKE-EPUB-MESSIAH")],
    )
    con.commit()
    con.close()

    if include_app:
        env["app_db"].parent.mkdir(parents=True, exist_ok=True)
        app = sqlite3.connect(env["app_db"])
        app.executescript("""
        CREATE TABLE shelf (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, user_id INTEGER, is_public INTEGER DEFAULT 0);
        CREATE TABLE book_shelf_link (id INTEGER PRIMARY KEY AUTOINCREMENT, book_id INTEGER, shelf INTEGER, "order" INTEGER);
        CREATE TABLE book_read_link (id INTEGER PRIMARY KEY AUTOINCREMENT, book_id INTEGER, user_id INTEGER, read_status INTEGER, last_modified TIMESTAMP);
        """)
        app.execute("INSERT INTO shelf (id, name, user_id, is_public) VALUES (1, 'Humble Bundle - O''Reilly Programming', 1, 1)")
        app.execute("INSERT INTO shelf (id, name, user_id, is_public) VALUES (2, 'Staff Picks', 1, 1)")
        app.execute("INSERT INTO shelf (id, name, user_id, is_public) VALUES (3, 'To Read', 1, 0)")
        for book_id, shelf in ((ids["debugging"], 1), (ids["pragmatic"], 1), (ids["dune"], 2), (ids["rose"], 2), (ids["meditations"], 3)):
            app.execute("INSERT INTO book_shelf_link (book_id, shelf, \"order\") VALUES (?,?,0)", (book_id, shelf))
        for book_id, status in ((ids["debugging"], 1), (ids["dune"], 2), (ids["pragmatic"], 0), (ids["hawking"], 1)):
            app.execute("INSERT INTO book_read_link (book_id, user_id, read_status) VALUES (?,1,?)", (book_id, status))
        app.commit()
        app.close()
    return ids


@pytest.fixture
def calibre_env(env):
    ids = build_calibre_fixture(env)
    return {**env, "ids": ids}


@pytest.fixture
def calibre_client(calibre_env):
    with TestClient(create_app(load_settings())) as client:
        yield client


def _books_by_id(client) -> dict:
    payload = client.get("/api/library").json()
    return {b["id"]: b for b in payload["books"]}


# ---------------------------------------------------------------------------
# Demo mode
# ---------------------------------------------------------------------------


def test_demo_health(demo_client):
    data = demo_client.get("/api/health").json()
    assert data["status"] == "ok"
    assert data["mode"] == "demo"
    assert data["bookCount"] == 180
    assert data["atlasCount"] == 1  # 180 books < 256 per atlas
    assert isinstance(data["atlasReady"], bool)
    assert data["lastLoadedAt"].endswith("Z")


def test_demo_library_meta(demo_client):
    meta = demo_client.get("/api/library").json()["meta"]
    assert meta["mode"] == "demo"
    assert meta["bookCount"] == 180
    assert meta["cwaPublicUrl"] == "https://cwa.example.com"  # trailing slash stripped
    atlas = meta["atlas"]
    assert atlas["cols"] == 16 and atlas["rows"] == 16
    assert atlas["tileWidth"] == 128 and atlas["tileHeight"] == 192
    assert atlas["count"] == 1
    assert isinstance(atlas["version"], str) and atlas["version"]
    assert len(meta["wings"]) == 14
    assert sum(w["count"] for w in meta["wings"]) == 180
    for wing in meta["wings"]:
        assert set(wing) == {"id", "name", "count", "accent"}
        assert wing["accent"].startswith("#") and len(wing["accent"]) == 7
    assert meta["shelves"] and all(s["count"] > 0 for s in meta["shelves"])
    assert meta["topTags"]
    assert not any(t["name"].lower().startswith("source:") for t in meta["topTags"])
    assert set(meta["formats"]) <= {"EPUB", "PDF", "MOBI", "AZW3"}


def test_demo_books_contract_fields(demo_client):
    books = demo_client.get("/api/library").json()["books"]
    assert len(books) == 180
    positions = set()
    for book in books:
        assert set(book) == BOOK_SUMMARY_KEYS
        assert "description" not in book
        assert set(book["color"]) == COLOR_KEYS
        assert book["color"]["text"] in {"#f8fafc", "#141210"}
        assert 0 <= book["color"]["hue"] <= 360
        assert 0 <= book["color"]["saturation"] <= 1
        assert 0 <= book["color"]["lightness"] <= 1
        assert book["readStatus"] in {"unread", "reading", "read"}
        assert book["hasCover"] is True
        assert book["coverUrl"] == f"/api/books/{book['id']}/cover"
        assert book["thumbUrl"] == f"/api/books/{book['id']}/cover?size=thumb"
        assert book["cwaUrl"] == f"https://cwa.example.com/book/{book['id']}"
        assert book["atlasIndex"] == 0
        pos = (book["atlasIndex"], book["atlasCol"], book["atlasRow"])
        assert pos not in positions
        positions.add(pos)
        assert 0 <= book["atlasCol"] < 16 and 0 <= book["atlasRow"] < 16
        assert book["pubYear"] is None or 1920 <= book["pubYear"] <= 2026
    # Sorted catalog order drives atlas positions deterministically.
    sorted_books = sorted(books, key=lambda b: (b["sortTitle"].casefold(), b["id"]))
    for i, book in enumerate(sorted_books):
        assert book["atlasCol"] == i % 16
        assert book["atlasRow"] == i // 16


def test_demo_wing_distribution(demo_client):
    meta = demo_client.get("/api/library").json()["meta"]
    counts = {w["id"]: w["count"] for w in meta["wings"]}
    assert len(counts) == 14
    assert all(count >= 10 for count in counts.values())
    assert counts["software-engineering"] >= 13


def test_demo_noise_tags_preserved(demo_client):
    books = demo_client.get("/api/library").json()["books"]
    tagged = [b for b in books if any(t.startswith("Source:") for t in b["tags"])]
    assert tagged, "demo library should include noisy Source tags"
    # A software book with a Source tag still lands in the software wing.
    sw = [b for b in books if b["wingId"] == "software-engineering" and any(t.startswith("Source:") for t in b["tags"])]
    assert sw


def test_demo_book_detail(demo_client):
    books = demo_client.get("/api/library").json()["books"]
    book_id = books[0]["id"]
    detail = demo_client.get(f"/api/books/{book_id}").json()
    assert set(detail) == {"id", "description", "identifiers", "languages", "similarIds"}
    assert detail["id"] == book_id
    assert isinstance(detail["description"], str) and detail["description"]
    assert "isbn" in detail["identifiers"]
    assert detail["languages"]
    assert 0 < len(detail["similarIds"]) <= 8
    assert book_id not in detail["similarIds"]
    all_ids = {b["id"] for b in books}
    assert set(detail["similarIds"]) <= all_ids
    # Deterministic across calls.
    again = demo_client.get(f"/api/books/{book_id}").json()
    assert again["similarIds"] == detail["similarIds"]


def test_demo_book_not_found(demo_client):
    assert demo_client.get("/api/books/99999").status_code == 404


def test_demo_cover_full_and_thumb(demo_client):
    books = demo_client.get("/api/library").json()["books"]
    book_id = books[0]["id"]
    full = demo_client.get(f"/api/books/{book_id}/cover", headers={"Accept": "image/webp"})
    assert full.status_code == 200
    assert full.headers["content-type"] == "image/webp"
    assert full.headers["cache-control"] == "public, max-age=86400"
    with Image.open(io.BytesIO(full.content)) as im:
        assert im.height <= 800
    thumb = demo_client.get(f"/api/books/{book_id}/cover?size=thumb", headers={"Accept": "image/webp"})
    assert thumb.status_code == 200
    with Image.open(io.BytesIO(thumb.content)) as im:
        assert im.height <= 256
    jpeg = demo_client.get(f"/api/books/{book_id}/cover", headers={"Accept": "image/jpeg"})
    assert jpeg.status_code == 200
    assert jpeg.headers["content-type"] == "image/jpeg"


def test_demo_cover_unknown_book_404(demo_client):
    assert demo_client.get("/api/books/99999/cover").status_code == 404


def test_demo_atlas(demo_client):
    resp = demo_client.get("/api/atlases/0")
    assert resp.status_code == 200
    assert resp.headers["content-type"] == "image/webp"
    assert resp.headers["cache-control"] == "public, max-age=3600"
    etag = resp.headers["etag"]
    assert etag
    with Image.open(io.BytesIO(resp.content)) as im:
        assert im.size == (2048, 3072)
    cached = demo_client.get("/api/atlases/0", headers={"If-None-Match": etag})
    assert cached.status_code == 304
    assert demo_client.get("/api/atlases/1").status_code == 404
    assert demo_client.get("/api/atlases/-1").status_code == 404
    # After building atlas 0 the whole (single-atlas) library is ready.
    assert demo_client.get("/api/health").json()["atlasReady"] is True


def test_demo_reload(demo_client):
    data = demo_client.post("/api/reload").json()
    assert data["status"] == "ok"
    assert data["bookCount"] == 180


def test_demo_library_gzipped(demo_client):
    resp = demo_client.get("/api/library", headers={"Accept-Encoding": "gzip"})
    assert resp.status_code == 200
    assert resp.headers.get("content-encoding") == "gzip"
    assert len(resp.json()["books"]) == 180


def test_demo_deterministic_across_restarts(env, monkeypatch):
    with TestClient(create_app(load_settings())) as first:
        books_a = first.get("/api/library").json()["books"]
    monkeypatch.setenv("CACHE_DIR", str(env["tmp"] / "cache2"))
    with TestClient(create_app(load_settings())) as second:
        books_b = second.get("/api/library").json()["books"]
    assert books_a == books_b


def test_demo_no_spa_root_404(demo_client):
    assert demo_client.get("/").status_code == 404


# ---------------------------------------------------------------------------
# Real Calibre + CWA fixture
# ---------------------------------------------------------------------------


def test_calibre_health(calibre_client):
    data = calibre_client.get("/api/health").json()
    assert data["status"] == "ok"
    assert data["mode"] == "calibre"
    assert data["bookCount"] == 8


def test_calibre_snapshot_created(calibre_client, calibre_env):
    assert (calibre_env["snapshots"] / "metadata.db").is_file()
    assert (calibre_env["snapshots"] / "app.db").is_file()


def test_calibre_book_summary(calibre_client, calibre_env):
    books = _books_by_id(calibre_client)
    book = books[calibre_env["ids"]["debugging"]]
    assert set(book) == BOOK_SUMMARY_KEYS
    assert book["title"] == "Debugging Teams"
    assert book["authors"] == ["Brian W. Fitzpatrick", "Ben Collins-Sussman"]
    assert book["authorSort"] == "Fitzpatrick, Brian W."
    assert book["wingId"] == "software-engineering"
    assert book["wing"] == "Software & Engineering"
    assert "Source: Humble Bundle" in book["tags"]  # noise preserved for search
    assert book["shelves"] == ["Humble Bundle - O'Reilly Programming"]
    assert book["series"] is None and book["seriesIndex"] is None
    assert book["publisher"] == "O'Reilly Media"
    assert book["pubYear"] == 2015
    assert book["addedAt"] == "2026-08-12T10:00:00Z"
    assert book["rating"] == 4  # calibre 8/10 -> 4 stars
    assert book["pages"] == 216
    assert book["hasCover"] is True
    assert book["readStatus"] == "read"
    assert {f["format"] for f in book["formats"]} == {"EPUB", "PDF"}
    assert book["cwaUrl"] == f"https://cwa.example.com/book/{book['id']}"


def test_calibre_rating_conversion(calibre_client, calibre_env):
    books = _books_by_id(calibre_client)
    ids = calibre_env["ids"]
    assert books[ids["dune"]]["rating"] == 5        # 10 -> 5
    assert books[ids["pragmatic"]]["rating"] == 3.5  # 7 -> 3.5
    assert books[ids["rose"]]["rating"] == 4.5       # 9 -> 4.5
    assert books[ids["meditations"]]["rating"] is None  # 0 -> unrated


def test_calibre_placeholder_pubdate(calibre_client, calibre_env):
    books = _books_by_id(calibre_client)
    assert books[calibre_env["ids"]["meditations"]]["pubYear"] is None


def test_calibre_read_status_mapping(calibre_client, calibre_env):
    books = _books_by_id(calibre_client)
    ids = calibre_env["ids"]
    assert books[ids["dune"]]["readStatus"] == "reading"   # 2
    assert books[ids["debugging"]]["readStatus"] == "read"  # 1
    assert books[ids["pragmatic"]]["readStatus"] == "unread"  # 0
    assert books[ids["rose"]]["readStatus"] == "unread"  # no row -> default


def test_calibre_series(calibre_client, calibre_env):
    books = _books_by_id(calibre_client)
    ids = calibre_env["ids"]
    assert books[ids["dune"]]["series"] == "Dune Chronicles"
    assert books[ids["dune"]]["seriesIndex"] == 1
    assert books[ids["messiah"]]["seriesIndex"] == 2


def test_calibre_meta_shelves_and_wings(calibre_client, calibre_env):
    meta = calibre_client.get("/api/library").json()["meta"]
    shelves = {s["name"]: s["count"] for s in meta["shelves"]}
    assert shelves["Humble Bundle - O'Reilly Programming"] == 2
    assert shelves["Staff Picks"] == 2
    assert shelves["To Read"] == 1
    wings = {w["id"]: w["count"] for w in meta["wings"]}
    assert wings["software-engineering"] == 2
    assert wings["scifi-fantasy"] == 2
    assert wings["philosophy-ideas"] == 1
    assert wings["fiction-literature"] == 1  # Historical Fiction beats History
    assert not any(t["name"].startswith("Source:") for t in meta["topTags"])


def test_calibre_detail(calibre_client, calibre_env):
    ids = calibre_env["ids"]
    detail = calibre_client.get(f"/api/books/{ids['debugging']}").json()
    assert "great software is built by great teams" in detail["description"]
    assert detail["identifiers"] == {"isbn": "9781491932056"}
    assert detail["languages"] == ["eng"]
    assert ids["pragmatic"] in detail["similarIds"]
    rose = calibre_client.get(f"/api/books/{ids['rose']}").json()
    assert rose["languages"] == ["eng", "ita"]


def test_calibre_similar_prefers_author_and_series(calibre_client, calibre_env):
    ids = calibre_env["ids"]
    detail = calibre_client.get(f"/api/books/{ids['dune']}").json()
    assert detail["similarIds"][0] == ids["messiah"]


def test_calibre_cover_real_and_fallback(calibre_client, calibre_env):
    ids = calibre_env["ids"]
    real = calibre_client.get(f"/api/books/{ids['debugging']}/cover?size=thumb", headers={"Accept": "image/webp"})
    assert real.status_code == 200
    with Image.open(io.BytesIO(real.content)) as im:
        assert im.height <= 256
    # Book without a cover still returns a generated typographic cover.
    fallback = calibre_client.get(f"/api/books/{ids['meditations']}/cover")
    assert fallback.status_code == 200
    assert fallback.headers["content-type"].startswith("image/")
    with Image.open(io.BytesIO(fallback.content)) as im:
        assert im.height <= 800


def test_calibre_download(calibre_client, calibre_env):
    ids = calibre_env["ids"]
    resp = calibre_client.get(f"/api/books/{ids['debugging']}/download/epub")
    assert resp.status_code == 200
    assert resp.content == b"FAKE-EPUB-DEBUGGING"
    assert "attachment" in resp.headers["content-disposition"]
    assert resp.headers["content-type"] == "application/epub+zip"
    upper = calibre_client.get(f"/api/books/{ids['debugging']}/download/EPUB")
    assert upper.status_code == 200
    pdf = calibre_client.get(f"/api/books/{ids['debugging']}/download/pdf")
    assert pdf.content == b"FAKE-PDF-DEBUGGING"


def test_calibre_download_unknown_format_and_book(calibre_client, calibre_env):
    ids = calibre_env["ids"]
    assert calibre_client.get(f"/api/books/{ids['debugging']}/download/xyz").status_code == 404
    assert calibre_client.get("/api/books/99999/download/epub").status_code == 404


def test_calibre_download_traversal_rejected(calibre_client, calibre_env):
    ids = calibre_env["ids"]
    resp = calibre_client.get(f"/api/books/{ids['traversal']}/download/epub")
    assert resp.status_code == 400
    assert b"SECRET-OUTSIDE-CONTENT" not in resp.content
    # Encoded traversal in the format segment never serves outside content either.
    sneaky = calibre_client.get(f"/api/books/{ids['debugging']}/download/..%2f..%2foutside%2fsecret")
    assert sneaky.status_code in {400, 404}
    assert b"SECRET-OUTSIDE-CONTENT" not in sneaky.content


def test_calibre_download_disabled(env, monkeypatch):
    build_calibre_fixture(env)
    monkeypatch.setenv("ALLOW_DIRECT_DOWNLOAD", "false")
    with TestClient(create_app(load_settings())) as client:
        books = client.get("/api/library").json()["books"]
        resp = client.get(f"/api/books/{books[0]['id']}/download/epub")
        assert resp.status_code == 403


def test_calibre_missing_app_db_graceful(env):
    build_calibre_fixture(env, include_app=False)
    with TestClient(create_app(load_settings())) as client:
        data = client.get("/api/health").json()
        assert data["mode"] == "calibre"
        assert data["bookCount"] == 8
        books = client.get("/api/library").json()["books"]
        assert all(b["shelves"] == [] for b in books)
        assert all(b["readStatus"] == "unread" for b in books)
        assert client.get("/api/library").json()["meta"]["shelves"] == []


def test_calibre_missing_pages_table_graceful(env):
    build_calibre_fixture(env, include_pages=False)
    with TestClient(create_app(load_settings())) as client:
        books = client.get("/api/library").json()["books"]
        assert all(b["pages"] is None for b in books)


def test_calibre_empty_cwa_url(env, monkeypatch):
    build_calibre_fixture(env)
    monkeypatch.setenv("CWA_PUBLIC_URL", "")
    with TestClient(create_app(load_settings())) as client:
        payload = client.get("/api/library").json()
        assert payload["meta"]["cwaPublicUrl"] is None
        assert all(b["cwaUrl"] is None for b in payload["books"])


def test_calibre_reload_picks_up_new_book(calibre_client, calibre_env):
    library = calibre_env["library"]
    con = sqlite3.connect(library / "metadata.db")
    new_id = _insert_book(
        con, library_root=library, title="Newly Added Book", path="Author/New Book (9)",
        authors=[("Some Author", "Author, Some")], tags=["Programming"],
        timestamp="2026-12-05T12:00:00+00:00", pubdate="2026-01-01T00:00:00+00:00",
        formats=[("EPUB", 100, "New Book - Some Author", b"NEW")],
    )
    con.commit()
    con.close()
    before = calibre_client.get("/api/health").json()["bookCount"]
    assert before == 8
    result = calibre_client.post("/api/reload").json()
    assert result["status"] == "ok"
    assert result["bookCount"] == 9
    assert calibre_client.get(f"/api/books/{new_id}").status_code == 200


def test_calibre_wal_mode_reload(calibre_env):
    library = calibre_env["library"]
    con = sqlite3.connect(library / "metadata.db")
    con.execute("PRAGMA journal_mode=WAL")
    _insert_book(
        con, library_root=library, title="WAL Book", path="Author/WAL Book (10)",
        authors=[("WAL Author", "Author, WAL")], tags=["History"],
        timestamp="2026-12-05T12:00:00+00:00", pubdate="2021-01-01T00:00:00+00:00",
    )
    con.commit()
    # A running CWA keeps connections open; hold a read transaction so the
    # WAL is NOT auto-checkpointed away when the writer closes.
    holder = sqlite3.connect(library / "metadata.db")
    holder.execute("BEGIN")
    holder.execute("SELECT count(*) FROM books").fetchone()
    con.close()
    assert Path(str(library / "metadata.db") + "-wal").exists()
    try:
        with TestClient(create_app(load_settings())) as client:
            assert client.get("/api/health").json()["bookCount"] == 9
            titles = {b["title"] for b in client.get("/api/library").json()["books"]}
            assert "WAL Book" in titles
    finally:
        holder.close()


def test_calibre_atlas_positions(calibre_client):
    books = calibre_client.get("/api/library").json()["books"]
    for i, book in enumerate(sorted(books, key=lambda b: (b["sortTitle"].casefold(), b["id"]))):
        assert book["atlasIndex"] == i // 256
        assert book["atlasCol"] == (i % 256) % 16
        assert book["atlasRow"] == (i % 256) // 16
    resp = calibre_client.get("/api/atlases/0")
    assert resp.status_code == 200
    with Image.open(io.BytesIO(resp.content)) as im:
        assert im.size == (2048, 3072)


# ---------------------------------------------------------------------------
# SPA serving
# ---------------------------------------------------------------------------


def test_spa_serving(env):
    static = env["static"]
    (static / "assets").mkdir(parents=True)
    (static / "index.html").write_text("<!doctype html><title>Librarium</title>")
    (static / "assets" / "app.js").write_text("console.log('librarium');")
    (static / "favicon.ico").write_bytes(b"ico")
    with TestClient(create_app(load_settings())) as client:
        root = client.get("/")
        assert root.status_code == 200
        assert "Librarium" in root.text
        deep = client.get("/some/client/route")
        assert deep.status_code == 200
        assert "Librarium" in deep.text
        asset = client.get("/assets/app.js")
        assert asset.status_code == 200
        assert "librarium" in asset.text
        favicon = client.get("/favicon.ico")
        assert favicon.status_code == 200
        assert client.get("/api/does-not-exist").status_code == 404
        assert client.get("/api/health").json()["mode"] == "demo"