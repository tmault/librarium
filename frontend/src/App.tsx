import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Footprints, Library, Loader2, X } from 'lucide-react';
import { LibraryScene } from './scene/LibraryScene';
import type { QualityTier } from './scene/fx/quality';
import type {
  BookSummary,
  CameraMinimapState,
  CameraMode,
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
  const [cameraMode, setCameraMode] = useState<CameraMode>('orbit');
  /** Bumped each time walk mode is entered, to replay the controls hint. */
  const [walkHint, setWalkHint] = useState(0);
  const [arrivalPhase, setArrivalPhase] = useState<'none' | 'enter' | 'playing' | 'leaving'>('none');
  const [quality, setQuality] = useState<QualityTier>('high');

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
      onCameraModeChange: (mode) => {
        setCameraMode(mode);
        if (mode === 'walk') setWalkHint((n) => n + 1);
      },
      onArrivalChange: (active) => setArrivalPhase(active ? 'enter' : 'leaving'),
    });
    sceneRef.current = scene;
    setQuality(scene.getQuality());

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

  /* Arrival letterbox: mount → slide bars in → (cinematic) → slide out → unmount. */
  useEffect(() => {
    if (arrivalPhase === 'enter') {
      const raf = requestAnimationFrame(() =>
        requestAnimationFrame(() => setArrivalPhase((p) => (p === 'enter' ? 'playing' : p))),
      );
      return () => cancelAnimationFrame(raf);
    }
    if (arrivalPhase === 'leaving') {
      const t = window.setTimeout(() => setArrivalPhase((p) => (p === 'leaving' ? 'none' : p)), 1200);
      return () => window.clearTimeout(t);
    }
    return undefined;
  }, [arrivalPhase]);

  /* Retire the walk-mode controls hint after it has faded. */
  useEffect(() => {
    if (!walkHint) return undefined;
    const t = window.setTimeout(() => setWalkHint(0), 6200);
    return () => window.clearTimeout(t);
  }, [walkHint]);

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

  const handleToggleWalk = useCallback(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    scene.setCameraMode(scene.getCameraMode() === 'walk' ? 'orbit' : 'walk');
  }, []);

  const handleQualityChange = useCallback((tier: QualityTier) => {
    sceneRef.current?.setQuality(tier);
    setQuality(sceneRef.current?.getQuality() ?? tier);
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
      if (e.key.toLowerCase() === 'v' && !e.repeat && !isTypingTarget(e.target) && !e.metaKey && !e.ctrlKey && !e.altKey) {
        handleToggleWalk();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedBook, query, activeFilterCount, closeInspector, setQuery, clearFilters, handleToggleWalk]);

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

      {/* HUD (fades away during the arrival cinematic) */}
      {payload && !showLoading && (
        <div className={`hud-layer ${arrivalPhase === 'enter' || arrivalPhase === 'playing' ? 'hud-hidden' : ''}`}>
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
            cameraMode={cameraMode}
            onToggleWalk={handleToggleWalk}
            quality={quality}
            onQualityChange={handleQualityChange}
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

          {cameraMode === 'walk' && !selectedBook && <div className="walk-reticle" aria-hidden="true" />}
          {cameraMode === 'walk' && walkHint > 0 && (
            <div key={walkHint} className="walk-hint glass flex items-center gap-2.5 rounded-full px-4 py-2 text-xs t-soft">
              <Footprints size={14} className="t-accent" />
              <span><span className="kbd">WASD</span> walk</span>
              <span><span className="kbd">⇧</span> faster</span>
              <span>drag to look</span>
              <span><span className="kbd">V</span> fly out</span>
            </div>
          )}
        </div>
      )}

      {/* Arrival cinematic: letterbox + title card */}
      {arrivalPhase !== 'none' && (
        <div className={`arrival-overlay ${arrivalPhase === 'playing' ? 'is-playing' : ''}`} aria-hidden="true">
          <div className="arrival-bar arrival-bar-top" />
          <div className="arrival-bar arrival-bar-bottom" />
          <div className="arrival-title">
            <div className="arrival-title-word">Librarium</div>
            <div className="arrival-title-rule" />
            <div className="arrival-title-sub">
              {payload ? `${payload.meta.bookCount.toLocaleString()} volumes` : 'The library'}
            </div>
          </div>
          <div className="arrival-skip">Click or press any key to skip</div>
        </div>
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