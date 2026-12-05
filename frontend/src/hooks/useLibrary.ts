import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  BookDetail,
  BookSummary,
  LibraryPayload,
  ReadStatus,
} from '../types/library';

/* ------------------------------------------------------------------ */
/*  Structured filters                                                 */
/* ------------------------------------------------------------------ */

export interface LibraryFilters {
  wingId: string | null;
  shelf: string | null;
  tag: string | null;
  author: string | null;
  format: string | null;
  readStatus: ReadStatus | null;
  minRating: number | null;
}

export const EMPTY_FILTERS: LibraryFilters = {
  wingId: null,
  shelf: null,
  tag: null,
  author: null,
  format: null,
  readStatus: null,
  minRating: null,
};

export type FilterKey = keyof LibraryFilters;

/* ------------------------------------------------------------------ */
/*  Book detail cache (module-level so revisits are instant)           */
/* ------------------------------------------------------------------ */

const detailCache = new Map<number, BookDetail>();
const detailPending = new Map<number, Promise<BookDetail>>();
let detailCacheVersion: string | null = null;

function syncDetailCacheVersion(version: string): void {
  if (detailCacheVersion !== null && detailCacheVersion !== version) {
    detailCache.clear();
  }
  detailCacheVersion = version;
}

function fetchBookDetail(bookId: number): Promise<BookDetail> {
  let pending = detailPending.get(bookId);
  if (!pending) {
    pending = fetch(`/api/books/${bookId}`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`Book detail request failed (${res.status})`);
        return (await res.json()) as BookDetail;
      })
      .finally(() => {
        detailPending.delete(bookId);
      });
    detailPending.set(bookId, pending);
  }
  return pending;
}

export interface BookDetailState {
  detail: BookDetail | null;
  loading: boolean;
  error: string | null;
}

/** Loads (and caches) the full detail record for a book. */
export function useBookDetail(bookId: number | null): BookDetailState {
  const [detail, setDetail] = useState<BookDetail | null>(() =>
    bookId != null ? detailCache.get(bookId) ?? null : null,
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (bookId == null) {
      setDetail(null);
      setLoading(false);
      setError(null);
      return;
    }
    const cached = detailCache.get(bookId);
    if (cached) {
      setDetail(cached);
      setLoading(false);
      setError(null);
      return;
    }
    let cancelled = false;
    setDetail(null);
    setLoading(true);
    setError(null);
    fetchBookDetail(bookId)
      .then((d) => {
        detailCache.set(bookId, d);
        if (!cancelled) {
          setDetail(d);
          setLoading(false);
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : 'Failed to load book details');
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [bookId]);

  return { detail, loading, error };
}

/* ------------------------------------------------------------------ */
/*  Search index & ranking                                             */
/* ------------------------------------------------------------------ */

interface SearchEntry {
  book: BookSummary;
  title: string;
  authors: string;
  tags: string;
  series: string;
  shelves: string;
  publisher: string;
  year: string;
}

function buildIndex(books: BookSummary[]): SearchEntry[] {
  return books.map((book) => ({
    book,
    title: book.title.toLowerCase(),
    authors: book.authors.join(' ').toLowerCase(),
    tags: book.tags.join(' ').toLowerCase(),
    series: (book.series ?? '').toLowerCase(),
    shelves: book.shelves.join(' ').toLowerCase(),
    publisher: (book.publisher ?? '').toLowerCase(),
    year: book.pubYear != null ? String(book.pubYear) : '',
  }));
}

/** Higher score = better match. 0 = no match. */
function scoreEntry(entry: SearchEntry, q: string): number {
  if (entry.title.startsWith(q)) return 100;
  if (entry.title.includes(q)) return 80;
  if (entry.authors.includes(q)) return 60;
  if (
    entry.tags.includes(q) ||
    entry.series.includes(q) ||
    entry.shelves.includes(q)
  ) {
    return 40;
  }
  if (entry.publisher.includes(q) || (entry.year !== '' && entry.year === q)) {
    return 30;
  }
  return 0;
}

function passesFilters(book: BookSummary, filters: LibraryFilters): boolean {
  if (filters.wingId != null && book.wingId !== filters.wingId) return false;
  if (filters.shelf != null && !book.shelves.includes(filters.shelf)) return false;
  if (filters.tag != null && !book.tags.includes(filters.tag)) return false;
  if (filters.author != null && !book.authors.includes(filters.author)) return false;
  if (
    filters.format != null &&
    !book.formats.some((f) => f.format.toUpperCase() === filters.format!.toUpperCase())
  ) {
    return false;
  }
  if (filters.readStatus != null && book.readStatus !== filters.readStatus) return false;
  if (filters.minRating != null && (book.rating ?? 0) < filters.minRating) return false;
  return true;
}

/* ------------------------------------------------------------------ */
/*  useLibrary — catalog fetch + reload + client-side search engine    */
/* ------------------------------------------------------------------ */

export interface UseLibraryResult {
  payload: LibraryPayload | null;
  loading: boolean;
  reloading: boolean;
  error: string | null;
  /** POST /api/reload, then refetch the catalog. */
  reload: () => Promise<void>;
  /** Plain refetch of /api/library (used by the retry banner). */
  refetch: () => Promise<void>;

  query: string;
  setQuery: (q: string) => void;
  filters: LibraryFilters;
  setFilter: <K extends FilterKey>(key: K, value: LibraryFilters[K]) => void;
  clearFilters: () => void;
  activeFilterCount: number;

  /** Ranked matches (all of them). */
  filteredBooks: BookSummary[];
  /** null when no query/filters are active → scene keeps every book lit. */
  matchingBookIds: Set<number> | null;
  searchActive: boolean;
}

export function useLibrary(): UseLibraryResult {
  const [payload, setPayload] = useState<LibraryPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloading, setReloading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<LibraryFilters>(EMPTY_FILTERS);

  const refetch = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/library');
      if (!res.ok) throw new Error(`Library API returned ${res.status}`);
      const data = (await res.json()) as LibraryPayload;
      syncDetailCacheVersion(data.meta.atlas.version);
      setPayload(data);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : 'Could not reach the Librarium API',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refetch();
  }, [refetch]);

  const reload = useCallback(async () => {
    setReloading(true);
    try {
      // Resync Calibre-Web-Automated; even if this fails we still refetch.
      await fetch('/api/reload', { method: 'POST' });
    } catch {
      /* fall through to refetch */
    }
    await refetch();
    setReloading(false);
  }, [refetch]);

  const setFilter = useCallback(
    <K extends FilterKey>(key: K, value: LibraryFilters[K]) => {
      setFilters((prev) => ({ ...prev, [key]: value }));
    },
    [],
  );

  const clearFilters = useCallback(() => setFilters(EMPTY_FILTERS), []);

  const books = useMemo(() => payload?.books ?? [], [payload]);
  const index = useMemo(() => buildIndex(books), [books]);

  const activeFilterCount = useMemo(
    () => Object.values(filters).filter((v) => v != null).length,
    [filters],
  );

  const q = query.trim().toLowerCase();
  const searchActive = q.length > 0 || activeFilterCount > 0;

  const filteredBooks = useMemo(() => {
    if (!searchActive) return books;
    const scored: Array<{ book: BookSummary; score: number }> = [];
    for (const entry of index) {
      if (!passesFilters(entry.book, filters)) continue;
      const score = q.length > 0 ? scoreEntry(entry, q) : 1;
      if (score > 0) scored.push({ book: entry.book, score });
    }
    if (q.length > 0) {
      scored.sort(
        (a, b) =>
          b.score - a.score ||
          a.book.sortTitle.localeCompare(b.book.sortTitle),
      );
    }
    return scored.map((s) => s.book);
  }, [books, index, filters, q, searchActive]);

  const matchingBookIds = useMemo(() => {
    if (!searchActive) return null;
    return new Set(filteredBooks.map((b) => b.id));
  }, [filteredBooks, searchActive]);

  return {
    payload,
    loading,
    reloading,
    error,
    reload,
    refetch,
    query,
    setQuery,
    filters,
    setFilter,
    clearFilters,
    activeFilterCount,
    filteredBooks,
    matchingBookIds,
    searchActive,
  };
}