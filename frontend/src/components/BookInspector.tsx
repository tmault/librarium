import { memo, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  Loader2,
  Move3d,
  Star,
  X,
} from 'lucide-react';
import type { BookSummary, LibraryMeta, ReadStatus } from '../types/library';
import { useBookDetail, type LibraryFilters } from '../hooks/useLibrary';
import { CoverThumb } from './CoverThumb';

export interface BookInspectorProps {
  book: BookSummary;
  meta: LibraryMeta | null;
  wingAccent: string | null;
  booksById: Map<number, BookSummary>;
  filters: LibraryFilters;
  onClose: () => void;
  onFilterAuthor: (author: string) => void;
  onFilterTag: (tag: string) => void;
  onFilterShelf: (shelf: string) => void;
  onFlyToBook: (bookId: number) => void;
}

/* ------------------------------------------------------------------ */
/*  Safe HTML → plain paragraphs (no dangerouslySetInnerHTML anywhere) */
/* ------------------------------------------------------------------ */

const BLOCK_TAGS = new Set([
  'P', 'DIV', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'ASIDE',
  'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
  'UL', 'OL', 'TABLE', 'BLOCKQUOTE', 'PRE', 'HR', 'FIGURE', 'FIGCAPTION',
]);

function htmlToParagraphs(raw: string): string[] {
  // DOMParser builds an inert document: scripts never execute, and we only
  // ever read textContent from it — no HTML is injected into the live DOM.
  const doc = new DOMParser().parseFromString(raw, 'text/html');
  doc.querySelectorAll('script, style, noscript, iframe, object').forEach((n) => n.remove());

  let out = '';
  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.textContent ?? '';
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    if (el.tagName === 'BR') {
      out += '\n';
      return;
    }
    if (el.tagName === 'LI') out += '\n• ';
    const isBlock = BLOCK_TAGS.has(el.tagName);
    if (isBlock) out += '\n\n';
    el.childNodes.forEach(walk);
    if (isBlock) out += '\n\n';
  };
  walk(doc.body);

  return out
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s*\n\s*/g, ' ').replace(/[ \t]{2,}/g, ' ').trim())
    .filter((p) => p.length > 0);
}

function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

const READ_STATUS_STYLES: Record<ReadStatus, string> = {
  unread: 'chip',
  reading: 'chip chip-active',
  read: 'chip bg-emerald-500/15 text-emerald-500',
};

const READ_STATUS_LABELS: Record<ReadStatus, string> = {
  unread: 'Unread',
  reading: 'Reading',
  read: 'Read',
};

function BookInspectorInner({
  book,
  meta,
  wingAccent,
  booksById,
  filters,
  onClose,
  onFilterAuthor,
  onFilterTag,
  onFilterShelf,
  onFlyToBook,
}: BookInspectorProps) {
  const { detail, loading: detailLoading, error: detailError } = useBookDetail(book.id);
  const [descExpanded, setDescExpanded] = useState(false);

  const paragraphs = useMemo(
    () => (detail?.description ? htmlToParagraphs(detail.description) : []),
    [detail],
  );
  const longDescription = useMemo(
    () => paragraphs.join(' ').length > 480,
    [paragraphs],
  );
  const visibleParagraphs = useMemo(() => {
    if (descExpanded || !longDescription) return paragraphs;
    const first = paragraphs[0] ?? '';
    return [first.length > 360 ? `${first.slice(0, 360).trimEnd()}…` : first];
  }, [paragraphs, descExpanded, longDescription]);

  const similarBooks = useMemo(
    () =>
      (detail?.similarIds ?? [])
        .map((id) => booksById.get(id))
        .filter((b): b is BookSummary => b != null && b.id !== book.id)
        .slice(0, 8),
    [detail, booksById, book.id],
  );

  const isCalibre = meta?.mode === 'calibre';
  const rating = book.rating != null ? Math.round(book.rating) : null;

  return (
    <aside className="glass-strong fixed right-0 top-0 z-40 flex h-full w-full flex-col border-l border-[var(--glass-border)] animate-slide-in-right sm:w-[400px]">
      {/* ---- Header ---- */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--glass-border)] px-4 py-3">
        <span className="chip">
          <Move3d size={12} />
          Drag 3D book to spin
        </span>
        <button
          type="button"
          className="icon-btn h-8 w-8"
          onClick={onClose}
          title="Close (Esc)"
          aria-label="Close inspector"
        >
          <X size={15} />
        </button>
      </div>

      {/* ---- Body ---- */}
      <div className="scroll-slim flex-1 space-y-5 overflow-y-auto px-4 py-4">
        {/* Cover + title */}
        <div className="flex gap-4">
          <CoverThumb
            key={book.id}
            book={book}
            src={book.coverUrl}
            alt={`Cover of ${book.title}`}
            className="h-36 w-24 rounded-md shadow-xl"
          />
          <div className="min-w-0 flex-1">
            <div className="mb-1.5 flex items-center gap-1.5 text-[11px] t-faint">
              <span
                className="h-2 w-2 rounded-full"
                style={{ background: wingAccent ?? '#a8a29e' }}
              />
              {book.wing}
            </div>
            <h2 className="font-serif text-xl font-semibold leading-tight t-ink">
              {book.title}
            </h2>
            {book.series && (
              <span className="chip mt-2">
                Book #{book.seriesIndex ?? '?'} of {book.series}
              </span>
            )}
            <div className="mt-2 flex flex-wrap gap-1.5">
              {book.authors.map((author) => (
                <button
                  key={author}
                  type="button"
                  className={`chip ${filters.author === author ? 'chip-active' : ''}`}
                  onClick={() => onFilterAuthor(author)}
                  title={`Filter library by ${author}`}
                >
                  {author}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Meta row */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs t-soft">
          <span className="flex items-center gap-0.5" title={rating != null ? `${rating}/5` : 'Unrated'}>
            {[1, 2, 3, 4, 5].map((i) => (
              <Star
                key={i}
                size={13}
                className={
                  rating != null && i <= rating
                    ? 'fill-amber-400 text-amber-400'
                    : 't-faint'
                }
              />
            ))}
          </span>
          {book.pubYear != null && <span>{book.pubYear}</span>}
          {book.pages != null && <span>{book.pages} pages</span>}
          <span className={READ_STATUS_STYLES[book.readStatus]}>
            {READ_STATUS_LABELS[book.readStatus]}
          </span>
        </div>
        {book.publisher && (
          <div className="-mt-3 text-xs t-faint">{book.publisher}</div>
        )}

        {/* Primary actions */}
        <div className="space-y-2">
          {book.cwaUrl ? (
            <a
              href={book.cwaUrl}
              target="_blank"
              rel="noreferrer"
              className="brass-btn w-full"
            >
              <ExternalLink size={15} />
              Open in Calibre-Web
            </a>
          ) : (
            <span className="brass-btn w-full" aria-disabled="true">
              <ExternalLink size={15} />
              Open in Calibre-Web
            </span>
          )}
          {isCalibre && book.formats.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {book.formats.map((f) => (
                <a
                  key={f.format}
                  href={`/api/books/${book.id}/download/${encodeURIComponent(f.format)}`}
                  className="chip"
                  title={`Download ${f.format}`}
                >
                  <Download size={11} />
                  {f.format} · {formatBytes(f.sizeBytes)}
                </a>
              ))}
            </div>
          )}
        </div>

        {/* Shelves & tags */}
        {(book.shelves.length > 0 || book.tags.length > 0) && (
          <div className="space-y-2.5">
            {book.shelves.length > 0 && (
              <div>
                <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider t-faint">
                  CWA Shelves
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {book.shelves.map((shelf) => (
                    <button
                      key={shelf}
                      type="button"
                      className={`chip ${filters.shelf === shelf ? 'chip-active' : ''}`}
                      onClick={() => onFilterShelf(shelf)}
                      title="Spotlight this shelf across the library"
                    >
                      {shelf}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {book.tags.length > 0 && (
              <div>
                <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider t-faint">
                  Tags
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {book.tags.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      className={`chip ${filters.tag === tag ? 'chip-active' : ''}`}
                      onClick={() => onFilterTag(tag)}
                      title="Spotlight this tag across the library"
                    >
                      #{tag}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Synopsis */}
        <div>
          <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider t-faint">
            Synopsis
          </div>
          {detailLoading && (
            <div className="flex items-center gap-2 text-xs t-faint">
              <Loader2 size={13} className="animate-spin" />
              Fetching description…
            </div>
          )}
          {detailError && (
            <div className="text-xs t-faint">Description unavailable.</div>
          )}
          {!detailLoading && !detailError && paragraphs.length === 0 && (
            <div className="text-xs italic t-faint">No description provided.</div>
          )}
          {visibleParagraphs.length > 0 && (
            <div className="space-y-2 text-[13px] leading-relaxed t-soft">
              {visibleParagraphs.map((p, i) => (
                <p key={i}>{p}</p>
              ))}
            </div>
          )}
          {longDescription && (
            <button
              type="button"
              className="mt-2 inline-flex items-center gap-1 text-xs font-medium t-accent transition-opacity hover:opacity-80"
              onClick={() => setDescExpanded((v) => !v)}
            >
              {descExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              {descExpanded ? 'Show less' : 'Read more'}
            </button>
          )}
        </div>

        {/* Similar books */}
        {similarBooks.length > 0 && (
          <div>
            <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider t-faint">
              Similar Books Nearby
            </div>
            <div className="grid grid-cols-2 gap-2">
              {similarBooks.map((sim) => (
                <button
                  key={sim.id}
                  type="button"
                  className="flex items-center gap-2 rounded-xl bg-[var(--chip-bg)] p-2 text-left transition-colors hover:bg-[var(--chip-bg-hover)]"
                  onClick={() => onFlyToBook(sim.id)}
                  title={`Fly to ${sim.title}`}
                >
                  <CoverThumb
                    book={sim}
                    src={sim.thumbUrl}
                    className="h-14 w-9 rounded-[3px] shadow"
                  />
                  <span className="min-w-0">
                    <span className="line-clamp-2 font-serif text-xs font-medium leading-snug t-ink">
                      {sim.title}
                    </span>
                    <span className="mt-0.5 block truncate text-[10px] t-faint">
                      {sim.authors.join(', ')}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}

export const BookInspector = memo(BookInspectorInner);