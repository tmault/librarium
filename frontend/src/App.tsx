import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Library, Loader2, X } from 'lucide-react';
import { LibraryScene } from './scene/LibraryScene';
import type {
  BookSummary,
  CameraMinimapState,
  GroupingMode,
  LayoutMode,
  LibraryPayload,
  LightingMode,
  SceneSectionInfo,
} from './types/library';
import { useLibrary } from './hooks/useLibrary';
import { TopBar } from './components/TopBar';
import { HoverTooltip } from './components/HoverTooltip';
import { BookInspector } from './components/BookInspector';
import { ExplorerDock } from './components/ExplorerDock';
import { FloorplanMinimap } from './components/FloorplanMinimap';

interface HoverState {
  book: BookSummary;
  pos: { x: number; y: number };
}

function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return (
    !!el &&
    (el.tagName === 'INPUT' ||
      el.tagName === 'TEXTAREA' ||
      el.tagName === 'SELECT' ||
      el.isContentEditable)
  );
}

export default function App() {
  const library = useLibrary();
  const {
    payload,
    loading,
    error,
    reload,
    refetch,
    reloading,
    query,
    setQuery,
    filters,
    setFilter,
    clearFilters,
    activeFilterCount,
    filteredBooks,
    matchingBookIds,
    searchActive,
  } = library;

  /* ---- Scene & UI state ---- */
  const canvasContainerRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<LibraryScene | null>(null);
  const payloadRef = useRef<LibraryPayload | null>(null);
  payloadRef.current = payload;

  const [sceneReady, setSceneReady] = useState(false);
  const [hover, setHover] = useState<HoverState | null>(null);
  const [selectedBook, setSelectedBook] = useState<BookSummary | null>(null);
  const [sections, setSections] = useState<SceneSectionInfo[]>([]);
  const [cameraState, setCameraState] = useState<CameraMinimapState | null>(null);
  const [layout, setLayout] = useState<LayoutMode>('stacks');
  const [grouping, setGrouping] = useState<GroupingMode>('genre');
  const [lighting, setLighting] = useState<LightingMode>('evening');
  const [focusSignal, setFocusSignal] = useState(0);
  const [errorDismissed, setErrorDismissed] = useState(false);

  /* Throttle camera → minimap updates (trailing, so the final pose lands). */
  const cameraPendingRef = useRef<CameraMinimapState | null>(null);
  const cameraTimerRef = useRef<number | null>(null);

  /* ---- Instantiate the 3D scene exactly once ---- */
  useEffect(() => {
    const container = canvasContainerRef.current;
    if (!container) return;

    const scene = new LibraryScene(container, {
      onHoverBook: (book, screenPos) => {
        setHover(book && screenPos ? { book, pos: screenPos } : null);
      },
      onSelectBook: (book) => {
        setSelectedBook(book);
        if (!book) setHover(null);
      },
      onSectionsChange: (next) => setSections(next),
      onCameraMove: (state) => {
        cameraPendingRef.current = state;
        if (cameraTimerRef.current == null) {
          cameraTimerRef.current = window.setTimeout(() => {
            cameraTimerRef.current = null;
            if (cameraPendingRef.current) setCameraState(cameraPendingRef.current);
          }, 80);
        }
      },
      onReady: () => setSceneReady(true),
    });
    sceneRef.current = scene;

    // If the catalog already arrived (e.g. StrictMode remount), feed it now.
    if (payloadRef.current) scene.setLibrary(payloadRef.current);

    return () => {
      scene.dispose();
      sceneRef.current = null;
      if (cameraTimerRef.current != null) {
        window.clearTimeout(cameraTimerRef.current);
        cameraTimerRef.current = null;
      }
    };
  }, []);

  /* ---- Keep the scene in sync with React state ---- */
  useEffect(() => {
    if (payload) sceneRef.current?.setLibrary(payload);
  }, [payload]);

  useEffect(() => {
    sceneRef.current?.setLayout(layout);
  }, [layout]);

  useEffect(() => {
    sceneRef.current?.setGrouping(grouping);
  }, [grouping]);

  useEffect(() => {
    sceneRef.current?.setLighting(lighting);
  }, [lighting]);

  useEffect(() => {
    sceneRef.current?.setHighlightedBookIds(matchingBookIds);
  }, [matchingBookIds]);

  useEffect(() => {
    setErrorDismissed(false);
  }, [error]);

  /* ---- Actions ---- */
  const closeInspector = useCallback(() => {
    sceneRef.current?.selectBookById(null);
    setSelectedBook(null);
  }, []);

  const flyToBook = useCallback((bookId: number) => {
    sceneRef.current?.selectBookById(bookId, true);
  }, []);

  const handlePickResult = useCallback(
    (book: BookSummary) => {
      setHover(null);
      flyToBook(book.id);
      setSelectedBook(book);
    },
    [flyToBook],
  );

  const handleSurprise = useCallback(() => {
    const candidates = matchingBookIds ? Array.from(matchingBookIds) : undefined;
    const book = sceneRef.current?.surpriseMe(candidates) ?? null;
    if (book) setSelectedBook(book);
  }, [matchingBookIds]);

  const handleResetView = useCallback(() => {
    sceneRef.current?.resetCamera();
  }, []);

  const handleToggleLighting = useCallback(() => {
    setLighting((l) => (l === 'evening' ? 'daylight' : 'evening'));
  }, []);

  const handleReload = useCallback(() => {
    void reload();
  }, [reload]);

  const handleFilterAuthor = useCallback(
    (author: string | null) => setFilter('author', author),
    [setFilter],
  );

  const handleFilterTag = useCallback(
    (tag: string | null) => setFilter('tag', tag),
    [setFilter],
  );

  const handleFilterShelf = useCallback(
    (shelf: string | null) => setFilter('shelf', shelf),
    [setFilter],
  );

  const handleJumpToSection = useCallback((id: string) => {
    sceneRef.current?.flyToSection(id);
  }, []);

  const handleFlyToWorld = useCallback((x: number, z: number) => {
    sceneRef.current?.flyToWorldPosition(x, z);
  }, []);

  /* ---- Keyboard shortcuts ---- */
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setFocusSignal((n) => n + 1);
        return;
      }
      if (e.key === '/' && !isTypingTarget(e.target)) {
        e.preventDefault();
        setFocusSignal((n) => n + 1);
        return;
      }
      if (e.key === 'Escape') {
        if (selectedBook) {
          closeInspector();
        } else if (query.trim().length > 0) {
          setQuery('');
          (document.activeElement as HTMLElement | null)?.blur();
        } else if (activeFilterCount > 0) {
          clearFilters();
        }
        return;
      }
      if (e.key.toLowerCase() === 'r' && !isTypingTarget(e.target) && !e.metaKey && !e.ctrlKey && !e.altKey) {
        sceneRef.current?.resetCamera();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedBook, query, activeFilterCount, closeInspector, setQuery, clearFilters]);

  /* ---- Derived lookups ---- */
  const booksById = useMemo(() => {
    const map = new Map<number, BookSummary>();
    for (const b of payload?.books ?? []) map.set(b.id, b);
    return map;
  }, [payload]);

  const wingAccents = useMemo(() => {
    const map = new Map<string, string>();
    for (const w of payload?.meta.wings ?? []) map.set(w.id, w.accent);
    return map;
  }, [payload]);

  const showLoading = !error && ((loading && !payload) || !sceneReady);
  const showFatalError = !!error && !payload;
  const showSoftError = !!error && !!payload && !errorDismissed;

  return (
    <div className={lighting === 'evening' ? 'theme-evening' : 'theme-daylight'}>
      {/* Full-viewport 3D canvas */}
      <div ref={canvasContainerRef} className="fixed inset-0" />

      {/* HUD */}
      {payload && !showLoading && (
        <>
          <TopBar
            meta={payload.meta}
            query={query}
            onQueryChange={setQuery}
            filters={filters}
            onFilterChange={setFilter}
            onClearFilters={clearFilters}
            activeFilterCount={activeFilterCount}
            results={filteredBooks}
            onPickResult={handlePickResult}
            onSurprise={handleSurprise}
            lighting={lighting}
            onToggleLighting={handleToggleLighting}
            onResetView={handleResetView}
            onReload={handleReload}
            reloading={reloading}
            focusSignal={focusSignal}
          />

          <HoverTooltip
            book={hover?.book ?? null}
            screenPos={hover?.pos ?? null}
            wingAccent={hover ? wingAccents.get(hover.book.wingId) ?? null : null}
            suppressed={selectedBook != null}
          />

          {selectedBook && (
            <BookInspector
              book={selectedBook}
              meta={payload.meta}
              wingAccent={wingAccents.get(selectedBook.wingId) ?? null}
              booksById={booksById}
              filters={filters}
              onClose={closeInspector}
              onFilterAuthor={handleFilterAuthor}
              onFilterTag={handleFilterTag}
              onFilterShelf={handleFilterShelf}
              onFlyToBook={flyToBook}
            />
          )}

          <ExplorerDock
            sections={sections}
            layout={layout}
            grouping={grouping}
            onLayoutChange={setLayout}
            onGroupingChange={setGrouping}
            onJumpToSection={handleJumpToSection}
          />

          <FloorplanMinimap
            cameraState={cameraState}
            sections={sections}
            searchActive={searchActive}
            onFlyTo={handleFlyToWorld}
          />
        </>
      )}

      {/* Soft error banner (catalog loaded, resync failed) */}
      {showSoftError && (
        <div className="glass fixed left-1/2 top-20 z-50 flex -translate-x-1/2 items-center gap-3 rounded-xl px-4 py-2.5 text-sm animate-pop-in">
          <AlertTriangle size={15} className="t-accent shrink-0" />
          <span className="t-soft">{error}</span>
          <button type="button" className="chip chip-active" onClick={() => void refetch()}>
            Retry
          </button>
          <button
            type="button"
            className="t-faint transition-colors hover:text-[color:var(--ink)]"
            onClick={() => setErrorDismissed(true)}
            aria-label="Dismiss"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Fatal error — API unreachable */}
      {showFatalError && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0e0b08] p-6">
          <div className="glass-strong theme-evening w-full max-w-sm rounded-2xl p-6 text-center animate-pop-in">
            <AlertTriangle size={28} className="mx-auto mb-3 t-accent" />
            <h2 className="font-serif text-xl font-semibold t-ink">
              The library is unreachable
            </h2>
            <p className="mt-2 text-sm t-soft">{error}</p>
            <p className="mt-1 text-xs t-faint">
              Make sure the Librarium API is running on port 8080.
            </p>
            <button type="button" className="brass-btn mt-5 w-full" onClick={() => void refetch()}>
              Try again
            </button>
          </div>
        </div>
      )}

      {/* Architectural loading screen */}
      {showLoading && (
        <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-gradient-to-b from-[#171208] via-[#0e0b08] to-[#0a0806]">
          <Library size={34} className="mb-5 animate-pulse text-amber-400/80" />
          <h1 className="font-serif text-4xl font-semibold tracking-wide text-stone-100">
            Librarium
          </h1>
          <div className="my-4 h-px w-24 bg-gradient-to-r from-transparent via-amber-400/60 to-transparent" />
          <div className="flex items-center gap-2 text-sm text-stone-400">
            <Loader2 size={14} className="animate-spin" />
            Opening the stacks…
          </div>
        </div>
      )}
    </div>
  );
}