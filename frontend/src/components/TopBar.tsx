import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  Dices,
  Footprints,
  Gauge,
  HelpCircle,
  Moon,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sun,
  X,
} from 'lucide-react';
import type { QualityTier } from '../scene/fx/quality';
import { CoverThumb } from './CoverThumb';
import type {
  BookSummary,
  CameraMode,
  LibraryMeta,
  LightingMode,
  ReadStatus,
} from '../types/library';
import type { FilterKey, LibraryFilters } from '../hooks/useLibrary';

export interface TopBarProps {
  meta: LibraryMeta | null;
  query: string;
  onQueryChange: (q: string) => void;
  filters: LibraryFilters;
  onFilterChange: <K extends FilterKey>(key: K, value: LibraryFilters[K]) => void;
  onClearFilters: () => void;
  activeFilterCount: number;
  /** Ranked matches; the popover shows the top 12. */
  results: BookSummary[];
  onPickResult: (book: BookSummary) => void;
  onSurprise: () => void;
  lighting: LightingMode;
  onToggleLighting: () => void;
  cameraMode: CameraMode;
  onToggleWalk: () => void;
  quality: QualityTier;
  onQualityChange: (tier: QualityTier) => void;
  onResetView: () => void;
  onReload: () => void;
  reloading: boolean;
  /** Incremented by App when Cmd+K or / is pressed. */
  focusSignal: number;
}

const QUALITY_ORDER: QualityTier[] = ['low', 'high', 'ultra'];
const QUALITY_LABELS: Record<QualityTier, string> = { low: 'Low', high: 'High', ultra: 'Ultra' };
const QUALITY_NOTES: Record<QualityTier, string> = {
  low: 'fastest — no ambient occlusion or depth of field',
  high: 'balanced — ambient occlusion, soft shadows, bokeh',
  ultra: 'maximum — full-res AO, 4K shadows, sharper on retina',
};

const ORBIT_HELP: Array<[string, string]> = [
  ['Drag', 'Orbit the library'],
  ['Right / ⇧ Drag', 'Pan'],
  ['Scroll', 'Zoom'],
  ['WASD / ↑↓←→', 'Glide through the stacks'],
  ['V', 'Walk at eye level'],
  ['⌘K or /', 'Spotlight search'],
  ['Click book', 'Pull it off the shelf'],
  ['Esc', 'Close / clear'],
  ['R', 'Reset view'],
];

const WALK_HELP: Array<[string, string]> = [
  ['WASD / ↑↓←→', 'Walk the aisles'],
  ['⇧ Shift', 'Walk faster'],
  ['Drag', 'Look around'],
  ['Scroll', 'Step forward / back'],
  ['Click book', 'Pull it off the shelf'],
  ['Esc', 'Put it back, return to your spot'],
  ['R', 'Back to the entrance'],
  ['V', 'Fly back out to orbit'],
];

const READ_STATUS_LABELS: Record<ReadStatus, string> = {
  unread: 'Unread',
  reading: 'Reading',
  read: 'Read',
};

function TopBarInner({
  meta,
  query,
  onQueryChange,
  filters,
  onFilterChange,
  onClearFilters,
  activeFilterCount,
  results,
  onPickResult,
  onSurprise,
  lighting,
  onToggleLighting,
  cameraMode,
  onToggleWalk,
  quality,
  onQualityChange,
  onResetView,
  onReload,
  reloading,
  focusSignal,
}: TopBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const helpRef = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const topResults = useMemo(() => results.slice(0, 12), [results]);
  const showResults = focused && query.trim().length > 0 && !filtersOpen;

  const wingAccents = useMemo(() => {
    const map = new Map<string, string>();
    for (const w of meta?.wings ?? []) map.set(w.id, w.accent);
    return map;
  }, [meta]);

  const wingNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const w of meta?.wings ?? []) map.set(w.id, w.name);
    return map;
  }, [meta]);

  /* Cmd+K / "/" focus signal from App */
  useEffect(() => {
    if (focusSignal > 0) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [focusSignal]);

  /* Reset keyboard selection whenever the result set changes */
  useEffect(() => {
    setActiveIndex(0);
  }, [query, activeFilterCount]);

  /* Close help popover on outside click */
  useEffect(() => {
    if (!helpOpen) return;
    const onDown = (e: PointerEvent) => {
      if (helpRef.current && !helpRef.current.contains(e.target as Node)) {
        setHelpOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [helpOpen]);

  const activePills = useMemo(() => {
    const pills: Array<{ key: FilterKey; label: string }> = [];
    if (filters.wingId != null) {
      pills.push({ key: 'wingId', label: wingNames.get(filters.wingId) ?? filters.wingId });
    }
    if (filters.shelf != null) pills.push({ key: 'shelf', label: filters.shelf });
    if (filters.tag != null) pills.push({ key: 'tag', label: `#${filters.tag}` });
    if (filters.author != null) pills.push({ key: 'author', label: filters.author });
    if (filters.format != null) pills.push({ key: 'format', label: filters.format });
    if (filters.readStatus != null) {
      pills.push({ key: 'readStatus', label: READ_STATUS_LABELS[filters.readStatus] });
    }
    if (filters.minRating != null) {
      pills.push({ key: 'minRating', label: `≥ ${filters.minRating}★` });
    }
    return pills;
  }, [filters, wingNames]);

  const pick = (book: BookSummary) => {
    onPickResult(book);
    inputRef.current?.blur();
    setFocused(false);
  };

  const onSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => Math.min(i + 1, Math.max(topResults.length - 1, 0)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      const book = topResults[activeIndex] ?? topResults[0];
      if (book) {
        e.preventDefault();
        pick(book);
      }
    }
  };

  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-40 flex items-start justify-between gap-2 p-3 sm:gap-3 sm:p-4">
      {/* ---- Brand ---- */}
      <div className="glass pointer-events-auto flex shrink-0 items-center gap-2.5 rounded-full py-2 pl-4 pr-2 animate-fade-in">
        <span className="font-serif text-lg font-semibold tracking-wide t-ink">
          Librarium
        </span>
        {meta && (
          <span className="chip hidden sm:inline-flex">
            {meta.bookCount.toLocaleString()} books
          </span>
        )}
        {meta?.mode === 'demo' && (
          <span className="chip chip-active hidden sm:inline-flex">Demo</span>
        )}
        <button
          type="button"
          className="icon-btn h-8 w-8"
          onClick={onReload}
          disabled={reloading}
          title="Resync with Calibre-Web-Automated"
          aria-label="Resync library"
        >
          <RefreshCw size={14} className={reloading ? 'animate-spin' : ''} />
        </button>
      </div>

      {/* ---- Spotlight search ---- */}
      <div className="pointer-events-auto relative w-full max-w-[480px] min-w-0 flex-1 sm:flex-none sm:basis-[440px]">
        <div className="glass flex items-center gap-2.5 rounded-full px-4 py-2.5 transition-shadow focus-within:shadow-lg">
          <Search size={15} className="t-faint shrink-0" />
          <input
            ref={inputRef}
            type="text"
            className="search-input min-w-0 flex-1"
            placeholder="Search titles, authors, tags, shelves…"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onKeyDown={onSearchKeyDown}
            aria-label="Search the library"
          />
          {query.length > 0 && (
            <button
              type="button"
              className="t-faint shrink-0 transition-colors hover:text-[color:var(--ink)]"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onQueryChange('');
                inputRef.current?.focus();
              }}
              aria-label="Clear search"
            >
              <X size={14} />
            </button>
          )}
          <button
            type="button"
            className={`icon-btn h-7 w-7 shrink-0 ${filtersOpen || activeFilterCount > 0 ? 'icon-btn-active' : ''}`}
            onClick={() => setFiltersOpen((v) => !v)}
            title="Filters"
            aria-label="Toggle filters"
          >
            <SlidersHorizontal size={13} />
          </button>
          <span className="kbd hidden shrink-0 sm:inline-flex">⌘K</span>
        </div>

        {/* Results popover */}
        {showResults && (
          <div className="glass-strong absolute inset-x-0 top-full mt-2 overflow-hidden rounded-2xl animate-pop-in">
            {topResults.length === 0 ? (
              <div className="px-4 py-5 text-center text-sm t-faint">
                No books match “{query.trim()}”
              </div>
            ) : (
              <ul className="scroll-slim max-h-[340px] overflow-y-auto py-1.5">
                {topResults.map((book, i) => (
                  <li key={book.id}>
                    <button
                      type="button"
                      className={`flex w-full items-center gap-3 px-3 py-2 text-left transition-colors ${
                        i === activeIndex ? 'bg-[var(--chip-bg-hover)]' : ''
                      } hover:bg-[var(--chip-bg-hover)]`}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setActiveIndex(i)}
                      onClick={() => pick(book)}
                    >
                      <CoverThumb
                        book={book}
                        src={book.thumbUrl}
                        className="h-12 w-8 rounded-[3px] shadow-md"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-serif text-sm font-medium t-ink">
                          {book.title}
                        </span>
                        <span className="block truncate text-xs t-soft">
                          {book.authors.join(', ')}
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center gap-2 text-[11px] t-faint">
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ background: wingAccents.get(book.wingId) ?? '#a8a29e' }}
                          title={book.wing}
                        />
                        {book.pubYear ?? ''}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex items-center gap-2 border-t border-[var(--glass-border)] px-3 py-1.5 text-[10px] t-faint">
              <span className="kbd">↑↓</span> navigate
              <span className="kbd">↵</span> fly to book
              <span className="kbd">esc</span> clear
            </div>
          </div>
        )}

        {/* Filter strip */}
        {filtersOpen && (
          <div className="glass-strong absolute inset-x-0 top-full mt-2 rounded-2xl p-3 animate-pop-in">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <label className="block">
                <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider t-faint">
                  Wing
                </span>
                <select
                  className="field-select"
                  value={filters.wingId ?? ''}
                  onChange={(e) => onFilterChange('wingId', e.target.value || null)}
                >
                  <option value="">All wings</option>
                  {(meta?.wings ?? []).map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name} ({w.count})
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider t-faint">
                  CWA Shelf
                </span>
                <select
                  className="field-select"
                  value={filters.shelf ?? ''}
                  onChange={(e) => onFilterChange('shelf', e.target.value || null)}
                >
                  <option value="">All shelves</option>
                  {(meta?.shelves ?? []).map((s) => (
                    <option key={s.id} value={s.name}>
                      {s.name} ({s.count})
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider t-faint">
                  Top Tag
                </span>
                <select
                  className="field-select"
                  value={filters.tag ?? ''}
                  onChange={(e) => onFilterChange('tag', e.target.value || null)}
                >
                  <option value="">All tags</option>
                  {(meta?.topTags ?? []).map((t) => (
                    <option key={t.name} value={t.name}>
                      {t.name} ({t.count})
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider t-faint">
                  Format
                </span>
                <select
                  className="field-select"
                  value={filters.format ?? ''}
                  onChange={(e) => onFilterChange('format', e.target.value || null)}
                >
                  <option value="">Any format</option>
                  {(meta?.formats ?? []).map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider t-faint">
                  Min Rating
                </span>
                <select
                  className="field-select"
                  value={filters.minRating != null ? String(filters.minRating) : ''}
                  onChange={(e) =>
                    onFilterChange('minRating', e.target.value ? Number(e.target.value) : null)
                  }
                >
                  <option value="">Any rating</option>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <option key={n} value={n}>
                      {'★'.repeat(n)} & up
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider t-faint">
                  Read Status
                </span>
                <select
                  className="field-select"
                  value={filters.readStatus ?? ''}
                  onChange={(e) =>
                    onFilterChange('readStatus', (e.target.value || null) as ReadStatus | null)
                  }
                >
                  <option value="">Any status</option>
                  <option value="unread">Unread</option>
                  <option value="reading">Reading</option>
                  <option value="read">Read</option>
                </select>
              </label>
            </div>

            {activePills.length > 0 && (
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-[var(--glass-border)] pt-2.5">
                {activePills.map((pill) => (
                  <button
                    key={pill.key}
                    type="button"
                    className="chip chip-active"
                    onClick={() => onFilterChange(pill.key, null)}
                    title="Remove filter"
                  >
                    <span className="max-w-[160px] truncate">{pill.label}</span>
                    <X size={11} />
                  </button>
                ))}
                <button
                  type="button"
                  className="chip"
                  onClick={onClearFilters}
                >
                  Clear all
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* ---- Utilities ---- */}
      <div className="glass pointer-events-auto flex shrink-0 items-center gap-1 rounded-full p-1.5 animate-fade-in">
        <button
          type="button"
          className="icon-btn"
          onClick={onSurprise}
          title="Surprise Me — swoop to a serendipitous book"
          aria-label="Surprise me"
        >
          <Dices size={16} />
        </button>
        <button
          type="button"
          className="icon-btn"
          onClick={onToggleLighting}
          title={
            lighting === 'evening'
              ? 'Switch to Daylight Gallery'
              : 'Switch to Evening Study'
          }
          aria-label="Toggle lighting"
        >
          {lighting === 'evening' ? <Moon size={16} /> : <Sun size={16} />}
        </button>
        <button
          type="button"
          className={`icon-btn ${cameraMode === 'walk' ? 'icon-btn-active' : ''}`}
          onClick={onToggleWalk}
          title={cameraMode === 'walk' ? 'Fly back out to the overview (V)' : 'Walk at eye level (V)'}
          aria-label={cameraMode === 'walk' ? 'Leave walk mode' : 'Walk at eye level'}
          aria-pressed={cameraMode === 'walk'}
        >
          <Footprints size={16} />
        </button>
        <button
          type="button"
          className="icon-btn relative"
          onClick={() =>
            onQualityChange(QUALITY_ORDER[(QUALITY_ORDER.indexOf(quality) + 1) % QUALITY_ORDER.length])
          }
          title={`Render quality: ${QUALITY_LABELS[quality]} (${QUALITY_NOTES[quality]}). Click for ${
            QUALITY_LABELS[QUALITY_ORDER[(QUALITY_ORDER.indexOf(quality) + 1) % QUALITY_ORDER.length]]
          }.`}
          aria-label={`Render quality: ${QUALITY_LABELS[quality]}`}
        >
          <Gauge size={16} />
          <span className="quality-badge" data-tier={quality}>
            {quality === 'ultra' ? 'U' : quality === 'high' ? 'H' : 'L'}
          </span>
        </button>
        <button
          type="button"
          className="icon-btn"
          onClick={onResetView}
          title="Reset view (R)"
          aria-label="Reset view"
        >
          <RotateCcw size={16} />
        </button>
        <div className="relative" ref={helpRef}>
          <button
            type="button"
            className={`icon-btn ${helpOpen ? 'icon-btn-active' : ''}`}
            onClick={() => setHelpOpen((v) => !v)}
            title="Controls"
            aria-label="Controls help"
          >
            <HelpCircle size={16} />
          </button>
          {helpOpen && (
            <div className="glass-strong absolute right-0 top-full mt-2 w-72 rounded-xl p-3 animate-pop-in">
              <div className="mb-2 font-serif text-sm font-semibold t-ink">
                {cameraMode === 'walk' ? 'Walking the stacks' : 'Getting around'}
              </div>
              <ul className="space-y-1.5 text-xs t-soft">
                {(cameraMode === 'walk' ? WALK_HELP : ORBIT_HELP).map(([key, desc]) => (
                  <li key={key} className="flex items-center justify-between gap-2">
                    <span className="kbd shrink-0">{key}</span>
                    <span className="text-right">{desc}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export const TopBar = memo(TopBarInner);