import { memo, useMemo } from 'react';
import type { BookSummary } from '../types/library';

export interface HoverTooltipProps {
  book: BookSummary | null;
  screenPos: { x: number; y: number } | null;
  wingAccent: string | null;
  /** Hidden while a book is selected (the inspector is open). */
  suppressed: boolean;
}

const CARD_W = 264;
const CARD_H = 132;
const MARGIN = 10;

function HoverTooltipInner({ book, screenPos, wingAccent, suppressed }: HoverTooltipProps) {
  const canHover = useMemo(
    () => typeof window !== 'undefined' && window.matchMedia('(hover: hover)').matches,
    [],
  );

  if (!book || !screenPos || suppressed || !canHover) return null;

  const left = Math.min(
    Math.max(MARGIN, screenPos.x + 18),
    Math.max(MARGIN, window.innerWidth - CARD_W - MARGIN),
  );
  const top = Math.min(
    Math.max(MARGIN, screenPos.y + 18),
    Math.max(MARGIN, window.innerHeight - CARD_H - MARGIN),
  );

  return (
    <div
      className="glass-strong pointer-events-none fixed z-40 rounded-xl p-3 animate-fade-in"
      style={{ left, top, width: CARD_W }}
    >
      <div className="flex gap-3">
        <img
          src={book.thumbUrl}
          alt=""
          className="h-[72px] w-12 shrink-0 rounded-[4px] object-cover shadow-lg"
        />
        <div className="min-w-0 flex-1">
          <div className="line-clamp-2 font-serif text-sm font-semibold leading-snug t-ink">
            {book.title}
          </div>
          <div className="mt-0.5 truncate text-xs t-soft">
            {book.authors.join(', ')}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] t-faint">
            {book.pubYear != null && <span>{book.pubYear}</span>}
            {book.pages != null && <span>· {book.pages} pp</span>}
            <span className="inline-flex items-center gap-1">
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ background: wingAccent ?? '#a8a29e' }}
              />
              {book.wing}
            </span>
          </div>
        </div>
      </div>
      <div className="mt-2 border-t border-[var(--glass-border)] pt-1.5 text-[10px] italic t-faint">
        Click to pull off shelf
      </div>
    </div>
  );
}

export const HoverTooltip = memo(HoverTooltipInner);