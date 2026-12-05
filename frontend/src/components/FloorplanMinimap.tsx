import { memo, useMemo, useRef, useState } from 'react';
import { ChevronDown, Map as MapIcon } from 'lucide-react';
import type { CameraMinimapState, SceneSectionInfo } from '../types/library';

export interface FloorplanMinimapProps {
  cameraState: CameraMinimapState | null;
  sections: SceneSectionInfo[];
  searchActive: boolean;
  onFlyTo: (worldX: number, worldZ: number) => void;
}

const SVG_W = 210;
const SVG_H = 150;

interface Bounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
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

  const drawSections = cameraState?.sections?.length ? cameraState.sections : sections;

  const bounds = useMemo<Bounds | null>(() => {
    const b = cameraState?.worldBounds ?? boundsFromSections(drawSections);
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
  const unit = Math.max(worldW, worldH);
  const labelSize = unit / 24;
  const dotR = unit / 110;
  const camR = unit / 70;
  const coneLen = unit * 0.09;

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
        role="img"
        aria-label="Library floorplan — click to fly there"
      >
        {/* Section footprints */}
        {drawSections.map((s) => (
          <g key={s.id}>
            <rect
              x={s.bounds.minX}
              y={s.bounds.minZ}
              width={Math.max(s.bounds.maxX - s.bounds.minX, 0)}
              height={Math.max(s.bounds.maxZ - s.bounds.minZ, 0)}
              rx={unit / 90}
              fill={s.accent}
              fillOpacity={0.14}
              stroke={s.accent}
              strokeOpacity={0.45}
              strokeWidth={unit / 320}
            />
            <text
              x={s.center.x}
              y={s.center.z}
              textAnchor="middle"
              dominantBaseline="middle"
              fontSize={labelSize}
              fill="var(--ink)"
              fillOpacity={0.55}
              style={{ pointerEvents: 'none', fontFamily: 'Inter, sans-serif' }}
            >
              {s.name.length > 18 ? `${s.name.slice(0, 17)}…` : s.name}
            </text>
          </g>
        ))}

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
              strokeWidth={unit / 400}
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
              strokeWidth={unit / 420}
            />
          </g>
        )}
      </svg>
      <div className="px-2.5 pb-1.5 text-[9px] t-faint">
        Click anywhere to fly there
      </div>
    </div>
  );
}

export const FloorplanMinimap = memo(FloorplanMinimapInner);