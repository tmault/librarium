"""Librarium FastAPI application.

Run with: uvicorn app.main:app --host 0.0.0.0 --port 8080
"""

from __future__ import annotations

import logging
import re
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

from .calibre import CalibreLibrary
from .config import Settings, load_settings
from .covers import AtlasBuilder, CoverStore
from .demo import DemoLibrary

logger = logging.getLogger("librarium")

_DOWNLOAD_MEDIA_TYPES = {
    "EPUB": "application/epub+zip",
    "PDF": "application/pdf",
    "MOBI": "application/x-mobipocket-ebook",
    "AZW3": "application/vnd.amazon.ebook",
    "AZW": "application/vnd.amazon.ebook",
    "TXT": "text/plain; charset=utf-8",
    "CBZ": "application/vnd.comicbook+zip",
    "CBR": "application/vnd.comicbook-rar",
}


class LibraryService:
    """Owns the catalog, the atlas warmer and the periodic reload checker."""

    def __init__(self, settings: Settings):
        self.settings = settings
        self.cover_store = CoverStore(settings.cache_dir)
        self.library: CalibreLibrary | DemoLibrary | None = None
        self.atlas: AtlasBuilder | None = None
        self._lock = threading.RLock()
        self._stop = threading.Event()
        self._warm_thread: threading.Thread | None = None
        self._reload_thread: threading.Thread | None = None

    # -- lifecycle ----------------------------------------------------------

    def start(self) -> None:
        mode = self.settings.resolve_mode()
        if mode == "calibre":
            try:
                self.library = CalibreLibrary(self.settings, self.cover_store)
            except Exception:
                if self.settings.demo_mode != "auto":
                    raise
                logger.warning("Calibre library unreadable — falling back to demo mode", exc_info=True)
                self.library = DemoLibrary(self.settings, self.cover_store)
        else:
            self.library = DemoLibrary(self.settings, self.cover_store)
        self._rebuild_atlas()
        self._start_warm()
        if self.library.mode == "calibre" and self.settings.reload_check_seconds > 0:
            self._reload_thread = threading.Thread(
                target=self._reload_loop, name="librarium-reload", daemon=True
            )
            self._reload_thread.start()
        logger.info(
            "Library loaded: mode=%s books=%d", self.library.mode, len(self.library.catalog.books)
        )

    def shutdown(self) -> None:
        self._stop.set()
        if self.atlas is not None:
            self.atlas.stop()
        for thread in (self._warm_thread, self._reload_thread):
            if thread is not None and thread.is_alive():
                thread.join(timeout=2.0)

    def _rebuild_atlas(self) -> None:
        catalog = self.library.catalog
        self.atlas = AtlasBuilder(
            self.settings.cache_dir, catalog.books, catalog.version, self.cover_store
        )

    def _start_warm(self) -> None:
        self._warm_thread = threading.Thread(
            target=self.atlas.warm_all, name="librarium-atlas-warm", daemon=True
        )
        self._warm_thread.start()

    def _reload_loop(self) -> None:
        while not self._stop.wait(self.settings.reload_check_seconds):
            try:
                self.check_reload()
            except Exception:
                logger.exception("Background reload check failed")

    def check_reload(self, force: bool = False) -> bool:
        with self._lock:
            changed = self.library.reload_if_changed(force=force)
            if changed:
                old = self.atlas
                self._rebuild_atlas()
                if old is not None:
                    old.stop()
                self._start_warm()
                logger.info("Library reloaded: books=%d", len(self.library.catalog.books))
            return changed

    # -- views --------------------------------------------------------------

    def health(self) -> dict:
        with self._lock:
            catalog = self.library.catalog
            atlas = self.atlas
            return {
                "status": "ok",
                "mode": self.library.mode,
                "bookCount": len(catalog.books),
                "atlasReady": atlas.all_ready(),
                "atlasCount": atlas.count,
                "lastLoadedAt": catalog.loaded_at.strftime("%Y-%m-%dT%H:%M:%SZ"),
            }

    def payload(self) -> dict:
        with self._lock:
            catalog = self.library.catalog
            atlas = self.atlas
            return {
                "meta": {**catalog.meta, "atlas": atlas.meta()},
                "books": catalog.summaries,
            }


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings if settings is not None else load_settings()
    service = LibraryService(settings)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        service.start()
        yield
        service.shutdown()

    app = FastAPI(title="Librarium", version="1.0.0", lifespan=lifespan)
    app.state.service = service
    app.add_middleware(GZipMiddleware, minimum_size=1024)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["*"],
        allow_headers=["*"],
    )

    def _book_or_404(book_id: int):
        book = service.library.catalog.index.by_id.get(book_id)
        if book is None:
            raise HTTPException(status_code=404, detail="Book not found")
        return book

    @app.get("/api/health")
    def health() -> dict:
        return service.health()

    @app.get("/api/library")
    def library() -> dict:
        return service.payload()

    @app.get("/api/books/{book_id}")
    def book_detail(book_id: int) -> dict:
        detail = service.library.detail(book_id)
        if detail is None:
            raise HTTPException(status_code=404, detail="Book not found")
        return detail

    @app.get("/api/books/{book_id}/cover")
    def book_cover(
        book_id: int,
        request: Request,
        size: Literal["full", "thumb"] = "full",
    ) -> Response:
        book = _book_or_404(book_id)
        accept = request.headers.get("accept", "")
        webp = ("image/webp" in accept) or ("*/*" in accept) or not accept
        data, media_type = service.cover_store.cover_bytes(book, size, webp=webp)
        return Response(
            content=data,
            media_type=media_type,
            headers={"Cache-Control": "public, max-age=86400", "Vary": "Accept"},
        )

    @app.get("/api/atlases/{index}")
    def atlas(index: int, request: Request) -> Response:
        builder = service.atlas
        if index < 0 or index >= builder.count:
            raise HTTPException(status_code=404, detail="Atlas index out of range")
        # Builds on demand (per-index lock) so this never 404s while warming.
        path = builder.ensure(index)
        stat = path.stat()
        etag = f'"{builder.version}-{index}-{stat.st_mtime_ns}-{stat.st_size}"'
        headers = {"Cache-Control": "public, max-age=3600", "ETag": etag}
        if request.headers.get("if-none-match") == etag:
            return Response(status_code=304, headers=headers)
        return FileResponse(path, media_type="image/webp", headers=headers)

    @app.get("/api/books/{book_id}/download/{fmt}")
    def download(book_id: int, fmt: str) -> FileResponse:
        if not settings.allow_direct_download:
            raise HTTPException(status_code=403, detail="Direct download is disabled")
        book = _book_or_404(book_id)
        fmt_upper = fmt.upper()
        stem = book.data_names.get(fmt_upper)
        if stem is None or not book.rel_path:
            raise HTTPException(status_code=404, detail="Format not available for this book")

        root = settings.calibre_library_path.resolve()
        candidate = root / book.rel_path / f"{stem}.{fmt.lower()}"
        resolved = candidate.resolve()
        # Strict containment: no path traversal, no symlink escapes.
        if not resolved.is_relative_to(root):
            raise HTTPException(status_code=400, detail="Invalid file path")
        if not resolved.is_file():
            raise HTTPException(status_code=404, detail="File not found")

        safe_title = re.sub(r"[^\w\-. ]+", "_", book.summary["title"]).strip() or "book"
        return FileResponse(
            resolved,
            media_type=_DOWNLOAD_MEDIA_TYPES.get(fmt_upper, "application/octet-stream"),
            filename=f"{safe_title}.{fmt.lower()}",
        )

    @app.post("/api/reload")
    def reload() -> dict:
        changed = service.check_reload(force=True)
        catalog = service.library.catalog
        return {
            "status": "ok",
            "bookCount": len(catalog.books),
            "reloaded": changed,
            "mode": service.library.mode,
        }

    # -- built SPA (optional) -------------------------------------------------
    static_dir = settings.static_dir
    index_html = static_dir / "index.html"
    if static_dir.is_dir() and index_html.is_file():
        assets_dir = static_dir / "assets"
        if assets_dir.is_dir():
            app.mount("/assets", StaticFiles(directory=assets_dir), name="assets")

        @app.get("/{full_path:path}", include_in_schema=False)
        def spa(full_path: str) -> FileResponse:
            if full_path.startswith("api"):
                raise HTTPException(status_code=404, detail="Not found")
            if full_path:
                candidate = (static_dir / full_path).resolve()
                if candidate.is_relative_to(static_dir.resolve()) and candidate.is_file():
                    return FileResponse(candidate)
            return FileResponse(index_html)

    return app


# Lazy module-level app for `uvicorn app.main:app` — importing this module in
# tests must not touch the filesystem or read the ambient environment.
_app: FastAPI | None = None


def __getattr__(name: str):
    global _app
    if name == "app":
        if _app is None:
            _app = create_app()
        return _app
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")