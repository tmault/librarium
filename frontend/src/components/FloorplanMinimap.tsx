import { memo, useMemo, useRef, useState } from 'react';
import { ChevronDown, Map as MapIcon } from 'lucide-react';
import type { CameraMinimapState, SceneSectionInfo, SectionFootprint } from '../types/library';

export interface FloorplanMinimapProps {
  cameraState: CameraMinimapState | null;
  sections: SceneSectionInfo[];
  searchActive: boolean;
  onFlyTo: (worldX: number, worldZ: number) => void;
}

const SVG_W = 228;
const SVG_H = 164;
/** Label size in screen pixels (constant regardless of world scale). */
const LABEL_PX = 8.5;
const LABEL_FAMILY = 'Inter, system-ui, sans-serif';
const LABEL_FONT = `600 ${LABEL_PX}px ${LABEL_FAMILY}`;
/** Extra letter spacing (px) applied to labels; measured widths include it. */
const LABEL_TRACK = 0.25;
/** Leader-line offset (px) for labels set clear of their section. */
const LEADER_PX = 9;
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
  accent: string;
  /** Label centre (world). */
  x: number;
  z: number;
  /** Leader line from the section (world), when the label sits clear of it. */
  leader: { x0: number; z0: number; x1: number; z1: number } | null;
}

interface Rect {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

const hits = (a: Rect, b: Rect) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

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
    w = measureCtx.measureText(text).width + LABEL_TRACK * text.length;
  } else {
    w = text.length * LABEL_PX * 0.58;
  }
  widthCache.set(text, w);
  return w;
}

/** A shorter form of a section name: the part before "&" / "and", else the first word. */
function shortName(name: string): string {
  const head = name.split(/\s+(?:&|and|·|-|–)\s+/)[0].trim();
  if (head && head !== name) return head;
  return name.split(/\s+/)[0];
}

/**
 * Collision-free label placement in screen px, largest sections first.
 * Each section tries its full name, then a short form, at: its centre (if it
 * fits inside), just above / below / beside it, then pushed clear with a
 * leader line (radially outward for ring layouts). Positions that cover
 * another section's footprint are only used in a second, relaxed pass.
 */
function placeLabels(sections: SceneSectionInfo[], view: Bounds, px: number): PlacedLabel[] {
  const placed: Rect[] = [];
  const out: PlacedLabel[] = [];
  const h = LABEL_PX * 1.25;
  const pad = 1.5;
  const viewR: Rect = { x0: view.minX * px, x1: view.maxX * px, y0: view.minZ * px, y1: view.maxZ * px };
  // Footprint AABBs per section (px) — what labels should avoid covering.
  const fpRects = new Map<string, Rect[]>(
    sections.map((s) => [s.id, footprintsOf(s).map((f) => {
      const c = Math.abs(Math.cos(f.rotY));
      const sn = Math.abs(Math.sin(f.rotY));
      const ex = (c * f.w + sn * f.d) / 2;
      const ez = (sn * f.w + c * f.d) / 2;
      return { x0: (f.x - ex) * px, x1: (f.x + ex) * px, y0: (f.z - ez) * px, y1: (f.z + ez) * px };
    })]),
  );
  const coversOther = (box: Rect, id: string) => {
    for (const [other, rects] of fpRects) if (other !== id && rects.some((r) => hits(box, r))) return true;
    return false;
  };
  // Anchor each label to the section's whole extent, or — when that extent
  // spans other sections (e.g. tables wrapping rows) — to its central footprint.
  const secRects = new Map<string, Rect>(
    sections.map((s) => {
      const union = { x0: s.bounds.minX * px, x1: s.bounds.maxX * px, y0: s.bounds.minZ * px, y1: s.bounds.maxZ * px };
      const inset = { x0: union.x0 + 0.5, x1: union.x1 - 0.5, y0: union.y0 + 0.5, y1: union.y1 - 0.5 };
      if (!coversOther(inset, s.id)) return [s.id, union];
      const rects = fpRects.get(s.id) ?? [union];
      let best = rects[0] ?? union;
      let bestD = Infinity;
      for (const r of rects) {
        const d = Math.hypot((r.x0 + r.x1) / 2 - s.center.x * px, (r.y0 + r.y1) / 2 - s.center.z * px);
        if (d < bestD) {
          bestD = d;
          best = r;
        }
      }
      return [s.id, best];
    }),
  );
  // Ring layouts (sections arranged around the origin) push labels radially.
  const cxAll = (view.minX + view.maxX) / 2;
  const czAll = (view.minZ + view.maxZ) / 2;
  const radial = sections.length > 3 && sections.every((s) => Math.hypot(s.center.x - cxAll, s.center.z - czAll) > 2.5)
    && Math.abs(cxAll) < 3 && Math.abs(czAll) < 3;

  const order = [...sections].sort((a, b) => b.count - a.count);
  const pending = new Set(order.map((s) => s.id));

  const tryPlace = (s: SceneSectionInfo, strict: boolean): boolean => {
    const r = secRects.get(s.id)!;
    const sw = r.x1 - r.x0;
    const sh = r.y1 - r.y0;
    const scx = (r.x0 + r.x1) / 2;
    const scy = (r.y0 + r.y1) / 2;
    const texts = [...new Set([s.name, shortName(s.name)])];
    for (const text of texts) {
      const w = measureLabel(text);
      type Cand = { cx: number; cy: number; leader: boolean };
      const cands: Cand[] = [];
      if (w <= sw + 4 && h <= sh + 2) cands.push({ cx: scx, cy: scy, leader: false });
      if (radial) {
        const l = Math.max(1e-3, Math.hypot(s.center.x, s.center.z));
        const ux = s.center.x / l;
        const uz = s.center.z / l;
        const reach = Math.abs(ux) * sw / 2 + Math.abs(uz) * sh / 2;
        // Inside the ring, text hugs the section's inner edge and runs toward
        // the centre (pie-label style), stepping inward when crowded.
        for (const gap of [3, LEADER_PX, LEADER_PX * 2, LEADER_PX * 3]) {
          const ax = scx - ux * (reach + gap);
          const ay = scy - uz * (reach + gap);
          cands.push({ cx: ax - Math.sign(ux) * (w / 2), cy: ay - uz * (h / 2), leader: gap > 3 });
        }
        for (const extra of [LEADER_PX, LEADER_PX * 2]) {
          const d = reach + extra + Math.abs(ux) * w / 2 + Math.abs(uz) * h / 2;
          cands.push({ cx: scx + ux * d, cy: scy + uz * d, leader: true });
          cands.push({ cx: scx - ux * d, cy: scy - uz * d, leader: true });
        }
      }
      cands.push(
        { cx: scx, cy: r.y0 - h / 2 - pad, leader: false },
        { cx: scx, cy: r.y1 + h / 2 + pad, leader: false },
        { cx: r.x1 + w / 2 + pad + 2, cy: scy, leader: false },
        { cx: r.x0 - w / 2 - pad - 2, cy: scy, leader: false },
        { cx: scx, cy: r.y0 - h / 2 - LEADER_PX, leader: true },
        { cx: scx, cy: r.y1 + h / 2 + LEADER_PX, leader: true },
        { cx: r.x1 + w / 2 + LEADER_PX, cy: r.y0 - h / 2, leader: true },
        { cx: r.x0 - w / 2 - LEADER_PX, cy: r.y1 + h / 2, leader: true },
      );
      for (const c of cands) {
        const box: Rect = { x0: c.cx - w / 2 - pad, x1: c.cx + w / 2 + pad, y0: c.cy - h / 2, y1: c.cy + h / 2 };
        const inside = box.x0 >= viewR.x0 && box.x1 <= viewR.x1 && box.y0 >= viewR.y0 && box.y1 <= viewR.y1;
        if (!inside || placed.some((p) => hits(box, p))) continue;
        if (strict && coversOther(box, s.id)) continue;
        placed.push(box);
        let leader: PlacedLabel['leader'] = null;
        if (c.leader || !hits(box, r)) {
          // From the section's nearest edge point to the label's nearest edge point.
          const ax = Math.min(Math.max(c.cx, r.x0), r.x1);
          const ay = Math.min(Math.max(c.cy, r.y0), r.y1);
          const bx = Math.min(Math.max(ax, box.x0), box.x1);
          const by = Math.min(Math.max(ay, box.y0), box.y1);
          if (Math.hypot(bx - ax, by - ay) > 3) leader = { x0: ax / px, z0: ay / px, x1: bx / px, z1: by / px };
        }
        out.push({ id: s.id, text, accent: s.accent, x: c.cx / px, z: c.cy / px, leader });
        return true;
      }
    }
    return false;
  };

  for (const strict of [true, false]) {
    for (const s of order) {
      if (pending.has(s.id) && tryPlace(s, strict)) pending.delete(s.id);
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
  // Frame the shelving itself (not the whole room) so footprints and labels
  // get the pixels; a camera outside the frame is pinned to its edge.
  const bounds = useMemo<Bounds | null>(() => {
    const world =
      wMinX !== undefined && wMaxX !== undefined && wMinZ !== undefined && wMaxZ !== undefined
        ? { minX: wMinX, maxX: wMaxX, minZ: wMinZ, maxZ: wMaxZ }
        : null;
    const b = boundsFromSections(drawSections) ?? world;
    if (!b) return null;
    const w = Math.max(b.maxX - b.minX, 1e-3);
    const h = Math.max(b.maxZ - b.minZ, 1e-3);
    const pad = Math.max(2.2, Math.max(w, h) * 0.14);
    let out = { minX: b.minX - pad, maxX: b.maxX + pad, minZ: b.minZ - pad, maxZ: b.maxZ + pad };
    if (world) {
      out = {
        minX: Math.max(out.minX, world.minX),
        maxX: Math.min(out.maxX, world.maxX),
        minZ: Math.max(out.minZ, world.minZ),
        maxZ: Math.min(out.maxZ, world.maxZ),
      };
    }
    return out;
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
  // Pin an out-of-frame camera to the map edge.
  const edge = 4 / px;
  const camX = cameraState ? Math.min(Math.max(cameraState.cameraX, bounds.minX + edge), bounds.maxX - edge) : 0;
  const camZ = cameraState ? Math.min(Math.max(cameraState.cameraZ, bounds.minZ + edge), bounds.maxZ - edge) : 0;
  const camOutside = !!cameraState && (camX !== cameraState.cameraX || camZ !== cameraState.cameraZ);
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
                    rx={Math.min(f.w, f.d) * 0.18}
                    fill={s.accent}
                    fillOpacity={isActive ? 0.85 : 0.55}
                    stroke={isActive ? 'var(--accent)' : s.accent}
                    strokeOpacity={isActive ? 1 : 0.9}
                    strokeWidth={(isActive ? 1.5 : 0.6) / px}
                  />
                </g>
              ))}
            </g>
          );
        })}

        {/* Leader lines for labels set clear of their section */}
        <g style={{ pointerEvents: 'none' }}>
          {labels.map((l) =>
            l.leader ? (
              <g key={`lead-${l.id}`}>
                <line
                  x1={l.leader.x0}
                  y1={l.leader.z0}
                  x2={l.leader.x1}
                  y2={l.leader.z1}
                  stroke={l.accent}
                  strokeOpacity={l.id === activeId ? 1 : 0.8}
                  strokeWidth={1 / px}
                />
                <circle cx={l.leader.x0} cy={l.leader.z0} r={1.3 / px} fill={l.accent} />
              </g>
            ) : null,
          )}
        </g>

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
              letterSpacing={LABEL_TRACK / px}
              fill={l.id === activeId ? 'var(--accent)' : 'var(--ink)'}
              fillOpacity={l.id === activeId ? 1 : 0.86}
              paintOrder="stroke"
              strokeWidth={2.6 / px}
              strokeLinejoin="round"
              style={{ stroke: 'var(--panel, var(--glass-bg-strong, rgba(19,14,9,0.9)))', fontFamily: LABEL_FAMILY }}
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
                `${camX},${camZ}`,
                `${camX + leftX * coneLen},${camZ + leftZ * coneLen}`,
                `${camX + rightX * coneLen},${camZ + rightZ * coneLen}`,
              ].join(' ')}
              fill="var(--accent)"
              fillOpacity={0.2}
              stroke="var(--accent)"
              strokeOpacity={0.5}
              strokeWidth={0.8 / px}
            />
            <circle
              cx={camX}
              cy={camZ}
              r={camR * 1.9}
              fill="var(--accent)"
              fillOpacity={0.22}
            />
            <circle
              cx={camX}
              cy={camZ}
              r={camR}
              fill="var(--accent)"
              fillOpacity={camOutside ? 0.6 : 1}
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
