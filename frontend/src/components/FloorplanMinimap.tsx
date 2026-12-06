import { memo, useMemo, useRef, useState } from 'react';
import { ChevronDown, Map as MapIcon } from 'lucide-react';
import type { CameraMinimapState, SceneSectionInfo, SectionFootprint } from '../types/library';

export interface FloorplanMinimapProps {
  cameraState: CameraMinimapState | null;
  sections: SceneSectionInfo[];
  searchActive: boolean;
  onFlyTo: (worldX: number, worldZ: number) => void;
}

const SVG_W = 210;
const SVG_H = 150;
/** Label size in screen pixels (constant regardless of world scale). */
const LABEL_PX = 8.5;
const LABEL_FAMILY = 'Inter, sans-serif';
const LABEL_FONT = `600 ${LABEL_PX}px ${LABEL_FAMILY}`;
/** Sections within this many metres of the camera target count as "here". */
const NEAR_TARGET_M = 4;

interface Bounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface PlacedLabel {
  id: string;
  text: string;
  x: number;
  z: number;
}

function boundsFromSections(sections: SceneSectionInfo[]): Bounds | null {
  if (sections.length === 0) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const s of sections) {
    minX = Math.min(minX, s.bounds.minX);
    maxX = Math.max(maxX, s.bounds.maxX);
    minZ = Math.min(minZ, s.bounds.minZ);
    maxZ = Math.max(maxZ, s.bounds.maxZ);
  }
  return { minX, maxX, minZ, maxZ };
}

/** Exact rotated footprints, or the section's bounds as a single rectangle. */
function footprintsOf(s: SceneSectionInfo): SectionFootprint[] {
  if (s.footprints?.length) return s.footprints;
  const b = s.bounds;
  return [{
    x: (b.minX + b.maxX) / 2,
    z: (b.minZ + b.maxZ) / 2,
    w: Math.max(b.maxX - b.minX, 0),
    d: Math.max(b.maxZ - b.minZ, 0),
    rotY: 0,
  }];
}

/** Distance from a world point to a rotated footprint (0 when inside). */
function distToFootprint(x: number, z: number, f: SectionFootprint): number {
  const dx = x - f.x;
  const dz = z - f.z;
  const c = Math.cos(f.rotY);
  const s = Math.sin(f.rotY);
  // Inverse of THREE's Y rotation: world (dx, dz) → footprint-local (lx, lz).
  const lx = dx * c - dz * s;
  const lz = dx * s + dz * c;
  return Math.hypot(Math.max(Math.abs(lx) - f.w / 2, 0), Math.max(Math.abs(lz) - f.d / 2, 0));
}

// --- Text measurement (memoized offscreen canvas) ---------------------------

let measureCtx: CanvasRenderingContext2D | null | undefined;
const widthCache = new Map<string, number>();

function measureLabel(text: string): number {
  const cached = widthCache.get(text);
  if (cached !== undefined) return cached;
  if (measureCtx === undefined) {
    measureCtx = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
  }
  let w: number;
  if (measureCtx) {
    measureCtx.font = LABEL_FONT;
    w = measureCtx.measureText(text).width;
  } else {
    w = text.length * LABEL_PX * 0.56;
  }
  widthCache.set(text, w);
  return w;
}

function truncateToFit(text: string, maxPx: number): string {
  if (measureLabel(text) <= maxPx) return text;
  let t = text;
  while (t.length > 1 && measureLabel(`${t.trimEnd()}…`) > maxPx) t = t.slice(0, -1);
  return t.length > 1 ? `${t.trimEnd()}…` : '';
}

/** Greedy, collision-free label placement (largest sections first), in screen px. */
function placeLabels(sections: SceneSectionInfo[], bounds: Bounds, px: number): PlacedLabel[] {
  const placed: Array<{ x0: number; x1: number; y0: number; y1: number }> = [];
  const out: PlacedLabel[] = [];
  const h = LABEL_PX * 1.2;
  const pad = 1.5;
  const order = [...sections].sort((a, b) => b.count - a.count);
  for (const s of order) {
    const b = s.bounds;
    const maxW = Math.max((b.maxX - b.minX) * px + 6, 36);
    const text = truncateToFit(s.name, maxW);
    if (!text) continue;
    const w = measureLabel(text);
    const cx = (b.minX + b.maxX) / 2;
    const candidates = [
      (b.minZ + b.maxZ) / 2,
      b.minZ - (h / 2 + pad) / px,
      b.maxZ + (h / 2 + pad) / px,
    ];
    for (const cz of candidates) {
      const r = {
        x0: cx * px - w / 2 - pad,
        x1: cx * px + w / 2 + pad,
        y0: cz * px - h / 2,
        y1: cz * px + h / 2,
      };
      const inside =
        r.x0 >= bounds.minX * px && r.x1 <= bounds.maxX * px && r.y0 >= bounds.minZ * px && r.y1 <= bounds.maxZ * px;
      const hit = placed.some((p) => r.x0 < p.x1 && r.x1 > p.x0 && r.y0 < p.y1 && r.y1 > p.y0);
      if (inside && !hit) {
        placed.push(r);
        out.push({ id: s.id, text, x: cx, z: cz });
        break;
      }
    }
  }
  return out;
}

function FloorplanMinimapInner({
  cameraState,
  sections,
  searchActive,
  onFlyTo,
}: FloorplanMinimapProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [expanded, setExpanded] = useState(
    () => typeof window === 'undefined' || window.innerWidth >= 640,
  );
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const drawSections = cameraState?.sections?.length ? cameraState.sections : sections;

  // Primitive extents so camera moves don't churn the memo.
  const wMinX = cameraState?.worldBounds.minX;
  const wMaxX = cameraState?.worldBounds.maxX;
  const wMinZ = cameraState?.worldBounds.minZ;
  const wMaxZ = cameraState?.worldBounds.maxZ;
  const bounds = useMemo<Bounds | null>(() => {
    const b =
      wMinX !== undefined && wMaxX !== undefined && wMinZ !== undefined && wMaxZ !== undefined
        ? { minX: wMinX, maxX: wMaxX, minZ: wMinZ, maxZ: wMaxZ }
        : boundsFromSections(drawSections);
    if (!b) return null;
    const w = Math.max(b.maxX - b.minX, 1e-3);
    const h = Math.max(b.maxZ - b.minZ, 1e-3);
    const pad = Math.max(w, h) * 0.06;
    return {
      minX: b.minX - pad,
      maxX: b.maxX + pad,
      minZ: b.minZ - pad,
      maxZ: b.maxZ + pad,
    };
  }, [wMinX, wMaxX, wMinZ, wMaxZ, drawSections]);

  const px = bounds
    ? Math.min(SVG_W / Math.max(bounds.maxX - bounds.minX, 1e-3), SVG_H / Math.max(bounds.maxZ - bounds.minZ, 1e-3))
    : 1;

  const labels = useMemo(
    () => (bounds ? placeLabels(drawSections, bounds, px) : []),
    [drawSections, bounds, px],
  );

  /* Section nearest the camera's look target (footer fallback when not hovering). */
  const nearestId = useMemo(() => {
    if (!cameraState) return null;
    let best: string | null = null;
    let bestD = NEAR_TARGET_M;
    for (const s of drawSections) {
      for (const f of footprintsOf(s)) {
        const d = distToFootprint(cameraState.targetX, cameraState.targetZ, f);
        if (d < bestD) {
          bestD = d;
          best = s.id;
        }
      }
    }
    return best;
  }, [cameraState, drawSections]);

  if (!expanded) {
    return (
      <button
        type="button"
        className="glass icon-btn fixed bottom-[8.75rem] left-3 z-30 h-10 w-10 sm:bottom-4 sm:left-4"
        onClick={() => setExpanded(true)}
        title="Show floorplan"
        aria-label="Expand floorplan minimap"
      >
        <MapIcon size={16} />
      </button>
    );
  }

  if (!bounds) {
    return (
      <div className="glass fixed bottom-[8.75rem] left-3 z-30 rounded-xl p-2 sm:bottom-4 sm:left-4">
        <button
          type="button"
          className="icon-btn h-8 w-8"
          onClick={() => setExpanded(false)}
          title="Hide floorplan"
          aria-label="Collapse floorplan minimap"
        >
          <MapIcon size={14} />
        </button>
      </div>
    );
  }

  const worldW = bounds.maxX - bounds.minX;
  const worldH = bounds.maxZ - bounds.minZ;
  // Constant screen-space sizes, expressed in world units.
  const dotR = 1.6 / px;
  const camR = 3 / px;
  const coneLen = 20 / px;

  const activeId = hoveredId && drawSections.some((s) => s.id === hoveredId) ? hoveredId : nearestId;
  const active = activeId ? drawSections.find((s) => s.id === activeId) ?? null : null;

  /* Camera facing: prefer the actual look-target; fall back to yaw. */
  let dirX = 0;
  let dirZ = -1;
  if (cameraState) {
    const dx = cameraState.targetX - cameraState.cameraX;
    const dz = cameraState.targetZ - cameraState.cameraZ;
    const len = Math.hypot(dx, dz);
    if (len > 1e-4) {
      dirX = dx / len;
      dirZ = dz / len;
    } else {
      dirX = -Math.sin(cameraState.yaw);
      dirZ = -Math.cos(cameraState.yaw);
    }
  }
  const spread = Math.PI / 6.5; // ~27.7° half-angle FOV cone
  const cosS = Math.cos(spread);
  const sinS = Math.sin(spread);
  const leftX = dirX * cosS - dirZ * sinS;
  const leftZ = dirX * sinS + dirZ * cosS;
  const rightX = dirX * cosS + dirZ * sinS;
  const rightZ = -dirX * sinS + dirZ * cosS;

  const handleClick = (e: React.MouseEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg) return;
    const ctm = svg.getScreenCTM();
    if (!ctm) return;
    // The viewBox is expressed directly in world (x, z) coordinates, so the
    // inverse screen CTM maps the click straight back to world space.
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    onFlyTo(p.x, p.y);
  };

  const highlights =
    searchActive && cameraState ? cameraState.highlightedPoints : [];

  return (
    <div className="glass fixed bottom-[8.75rem] left-3 z-30 overflow-hidden rounded-xl animate-rise sm:bottom-4 sm:left-4">
      <div className="flex items-center justify-between px-2.5 pt-1.5">
        <span className="text-[9px] font-semibold uppercase tracking-widest t-faint">
          Floorplan
        </span>
        <button
          type="button"
          className="t-faint transition-colors hover:text-[color:var(--ink)]"
          onClick={() => setExpanded(false)}
          title="Hide floorplan"
          aria-label="Collapse floorplan minimap"
        >
          <ChevronDown size={13} />
        </button>
      </div>
      <svg
        ref={svgRef}
        width={SVG_W}
        height={SVG_H}
        viewBox={`${bounds.minX} ${bounds.minZ} ${worldW} ${worldH}`}
        preserveAspectRatio="xMidYMid meet"
        className="block cursor-crosshair"
        onClick={handleClick}
        onMouseLeave={() => setHoveredId(null)}
        role="img"
        aria-label="Library floorplan — click to fly there"
      >
        {/* Section footprints (exact rotated bay / table outlines) */}
        {drawSections.map((s) => {
          const isActive = s.id === activeId;
          return (
            <g
              key={s.id}
              onMouseEnter={() => setHoveredId(s.id)}
              onMouseLeave={() => setHoveredId((id) => (id === s.id ? null : id))}
            >
              <title>{`${s.name} · ${s.count.toLocaleString()}`}</title>
              {footprintsOf(s).map((f, i) => (
                <g key={i} transform={`translate(${f.x} ${f.z}) rotate(${(-f.rotY * 180) / Math.PI})`}>
                  <rect
                    x={-f.w / 2}
                    y={-f.d / 2}
                    width={f.w}
                    height={f.d}
                    rx={Math.min(f.w, f.d) * 0.12}
                    fill={s.accent}
                    fillOpacity={isActive ? 0.42 : 0.2}
                    stroke={isActive ? 'var(--accent)' : s.accent}
                    strokeOpacity={isActive ? 1 : 0.55}
                    strokeWidth={(isActive ? 1.6 : 0.7) / px}
                  />
                </g>
              ))}
            </g>
          );
        })}

        {/* Collision-free section labels with a crisp halo */}
        <g style={{ pointerEvents: 'none' }}>
          {labels.map((l) => (
            <text
              key={l.id}
              x={l.x}
              y={l.z}
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={LABEL_PX / px}
              fontWeight={600}
              fill="var(--ink)"
              fillOpacity={l.id === activeId ? 1 : 0.78}
              paintOrder="stroke"
              strokeWidth={2.5 / px}
              strokeLinejoin="round"
              style={{ stroke: 'var(--panel, var(--glass-bg-strong, rgba(19,14,9,0.84)))', fontFamily: LABEL_FAMILY }}
            >
              {l.text}
            </text>
          ))}
        </g>

        {/* Golden search/filter highlights */}
        {highlights.length > 0 && (
          <g className="animate-glow" style={{ pointerEvents: 'none' }}>
            {highlights.map((p) => (
              <g key={p.id}>
                <circle cx={p.x} cy={p.z} r={dotR * 2.4} fill="#fbbf24" fillOpacity={0.18} />
                <circle cx={p.x} cy={p.z} r={dotR} fill="#fbbf24" fillOpacity={0.95} />
              </g>
            ))}
          </g>
        )}

        {/* Camera position + FOV cone */}
        {cameraState && (
          <g style={{ pointerEvents: 'none' }}>
            <polygon
              points={[
                `${cameraState.cameraX},${cameraState.cameraZ}`,
                `${cameraState.cameraX + leftX * coneLen},${cameraState.cameraZ + leftZ * coneLen}`,
                `${cameraState.cameraX + rightX * coneLen},${cameraState.cameraZ + rightZ * coneLen}`,
              ].join(' ')}
              fill="var(--accent)"
              fillOpacity={0.2}
              stroke="var(--accent)"
              strokeOpacity={0.5}
              strokeWidth={0.8 / px}
            />
            <circle
              cx={cameraState.cameraX}
              cy={cameraState.cameraZ}
              r={camR * 1.9}
              fill="var(--accent)"
              fillOpacity={0.22}
            />
            <circle
              cx={cameraState.cameraX}
              cy={cameraState.cameraZ}
              r={camR}
              fill="var(--accent)"
              stroke="var(--accent-ink)"
              strokeWidth={0.9 / px}
            />
          </g>
        )}
      </svg>
      <div
        className="truncate px-2.5 pb-1.5 text-[9px] t-faint"
        style={{ maxWidth: SVG_W }}
        aria-live="polite"
      >
        {active ? (
          <>
            <span style={{ color: active.accent }} aria-hidden="true">●</span>{' '}
            <span className="font-semibold text-[color:var(--ink)]">{active.name}</span>
            {` · ${active.count.toLocaleString()}`}
          </>
        ) : (
          'Click anywhere to fly there'
        )}
      </div>
    </div>
  );
}

export const FloorplanMinimap = memo(FloorplanMinimapInner);
