import { memo } from 'react';
import { Library, Orbit, Store } from 'lucide-react';
import type {
  GroupingMode,
  LayoutMode,
  SceneSectionInfo,
} from '../types/library';

export interface ExplorerDockProps {
  sections: SceneSectionInfo[];
  layout: LayoutMode;
  grouping: GroupingMode;
  onLayoutChange: (layout: LayoutMode) => void;
  onGroupingChange: (grouping: GroupingMode) => void;
  onJumpToSection: (sectionId: string) => void;
}

const LAYOUTS: Array<{ id: LayoutMode; label: string; Icon: typeof Library }> = [
  { id: 'stacks', label: 'Stacks', Icon: Library },
  { id: 'bookstore', label: 'Bookstore', Icon: Store },
  { id: 'rotunda', label: 'Rotunda', Icon: Orbit },
];

const GROUPINGS: Array<{ id: GroupingMode; label: string }> = [
  { id: 'genre', label: 'Genre' },
  { id: 'shelf', label: 'CWA Shelves' },
  { id: 'author', label: 'Author' },
  { id: 'year', label: 'Year' },
  { id: 'color', label: 'Color' },
  { id: 'recent', label: 'Recent' },
];

function ExplorerDockInner({
  sections,
  layout,
  grouping,
  onLayoutChange,
  onGroupingChange,
  onJumpToSection,
}: ExplorerDockProps) {
  return (
    <div className="pointer-events-none fixed bottom-3 left-1/2 z-30 w-[min(94vw,760px)] -translate-x-1/2 sm:bottom-4">
      <div className="glass pointer-events-auto rounded-2xl p-2 animate-rise">
        {/* Row 1 — section quick-jump pills */}
        {sections.length > 0 && (
          <div className="scroll-slim flex gap-1.5 overflow-x-auto pb-1.5">
            {sections.map((section) => (
              <button
                key={section.id}
                type="button"
                className="chip shrink-0"
                onClick={() => onJumpToSection(section.id)}
                title={`Fly to ${section.name}`}
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ background: section.accent }}
                />
                <span className="max-w-[150px] truncate">{section.name}</span>
                <span className="t-faint">{section.count}</span>
              </button>
            ))}
          </div>
        )}

        {/* Row 2 — layout & organizing switchers */}
        <div className="scroll-slim flex items-center gap-3 overflow-x-auto border-t border-[var(--glass-border)] pt-1.5">
          <div className="flex shrink-0 items-center gap-1">
            <span className="mr-0.5 text-[9px] font-semibold uppercase tracking-wider t-faint">
              Layout
            </span>
            {LAYOUTS.map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                className={`chip ${layout === id ? 'chip-active' : ''}`}
                onClick={() => onLayoutChange(id)}
                title={`${label} layout`}
              >
                <Icon size={12} />
                {label}
              </button>
            ))}
          </div>
          <div className="h-4 w-px shrink-0 bg-[var(--glass-border)]" />
          <div className="flex shrink-0 items-center gap-1">
            <span className="mr-0.5 text-[9px] font-semibold uppercase tracking-wider t-faint">
              Organize
            </span>
            {GROUPINGS.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                className={`chip ${grouping === id ? 'chip-active' : ''}`}
                onClick={() => onGroupingChange(id)}
                title={`Organize by ${label}`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export const ExplorerDock = memo(ExplorerDockInner);