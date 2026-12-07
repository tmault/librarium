import { memo, useState } from 'react';
import type { BookSummary } from '../types/library';

export interface CoverThumbProps {
  book: Pick<BookSummary, 'title' | 'authors' | 'color'>;
  src: string;
  className?: string;
  alt?: string;
}

function initialsOf(title: string): string {
  const words = title
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 0 && !/^(the|a|an|of|and|to|in)$/i.test(w));
  const picked = (words.length ? words : [title]).slice(0, 2);
  return picked.map((w) => w.charAt(0).toUpperCase()).join('') || '·';
}

/**
 * A book cover image that is never a broken box: the tile is painted in the
 * book's dominant cover colours with its initials, and the real cover fades in
 * over it once decoded (or stays hidden if the request fails).
 */
function CoverThumbInner({ book, src, className = '', alt = '' }: CoverThumbProps) {
  const [state, setState] = useState<'loading' | 'loaded' | 'failed'>('loading');
  const { primary, secondary, text } = book.color;
  return (
    <span
      className={`cover-thumb relative block shrink-0 overflow-hidden ${className}`}
      style={{ background: `linear-gradient(155deg, ${primary} 0%, ${secondary} 100%)`, color: text }}
    >
      {state !== 'loaded' && (
        <span className="cover-thumb-initials" aria-hidden="true">
          {initialsOf(book.title)}
        </span>
      )}
      {state !== 'failed' && (
        <img
          key={src}
          src={src}
          alt={alt}
          decoding="async"
          draggable={false}
          onLoad={() => setState('loaded')}
          onError={() => setState('failed')}
          className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-300 ${
            state === 'loaded' ? 'opacity-100' : 'opacity-0'
          }`}
        />
      )}
    </span>
  );
}

export const CoverThumb = memo(CoverThumbInner);
