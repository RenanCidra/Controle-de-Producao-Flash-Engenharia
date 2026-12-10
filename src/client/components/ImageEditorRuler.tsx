import React, { useMemo, useRef } from 'react';
import { RotateCcw, RotateCw } from 'lucide-react';
import { translateText } from '../i18n/index.ts';

export interface RulerState {
  cxNorm: number;
  cyNorm: number;
  angleDeg: number;
}

export const RULER_HEIGHT_PX = 64;
export const RULER_HALF_THICKNESS_PX = RULER_HEIGHT_PX / 2;
export const RULER_WIDTH_PX = 1600;
export const RULER_HALF_LENGTH_PX = RULER_WIDTH_PX / 2;
const RULER_INTERIOR_DRAG_HALF_PX = 25;
const RULER_EDGE_SNAP_MARGIN_PX = 24;

export interface RulerEdgeLock {
  cxPx: number;
  cyPx: number;
  ux: number;
  uy: number;
  nx: number;
  ny: number;
  edgeOffsetPx: number;
  edge: 'top' | 'bottom';
}

export function normalizeRulerDisplayAngle(angleDeg: number): number {
  const mod = ((Math.round(angleDeg) % 180) + 180) % 180;
  return mod;
}

export function projectPointToRulerEdge(
  lock: RulerEdgeLock,
  localX: number,
  localY: number,
): { x: number; y: number } {
  const rawDu = (localX - lock.cxPx) * lock.ux + (localY - lock.cyPx) * lock.uy;
  const du = Math.max(-RULER_HALF_LENGTH_PX, Math.min(RULER_HALF_LENGTH_PX, rawDu));
  return {
    x: lock.cxPx + du * lock.ux + lock.edgeOffsetPx * lock.nx,
    y: lock.cyPx + du * lock.uy + lock.edgeOffsetPx * lock.ny,
  };
}

export function detectRulerEdgeSnap(
  ruler: RulerState,
  stageW: number,
  stageH: number,
  localX: number,
  localY: number,
  strokeRadiusPx = 2,
): RulerEdgeLock | null {
  if (stageW <= 0 || stageH <= 0) return null;
  const cxPx = ruler.cxNorm * stageW;
  const cyPx = ruler.cyNorm * stageH;
  const rad = (ruler.angleDeg * Math.PI) / 180;
  const ux = Math.cos(rad);
  const uy = Math.sin(rad);
  const nx = -uy;
  const ny = ux;

  const dx = localX - cxPx;
  const dy = localY - cyPx;
  const du = dx * ux + dy * uy;
  const dn = dx * nx + dy * ny;

  if (Math.abs(du) > RULER_HALF_LENGTH_PX + 16) return null;
  if (Math.abs(dn) < RULER_INTERIOR_DRAG_HALF_PX) return null;

  const distTop = Math.abs(dn + RULER_HALF_THICKNESS_PX);
  const distBottom = Math.abs(dn - RULER_HALF_THICKNESS_PX);
  const minDist = Math.min(distTop, distBottom);
  if (minDist > RULER_EDGE_SNAP_MARGIN_PX) return null;

  const edge: 'top' | 'bottom' = distTop <= distBottom ? 'top' : 'bottom';
  const offsetOutside = RULER_HALF_THICKNESS_PX + Math.max(1.5, strokeRadiusPx * 0.6);
  const edgeOffsetPx = edge === 'top' ? -offsetOutside : offsetOutside;

  return {
    cxPx,
    cyPx,
    ux,
    uy,
    nx,
    ny,
    edgeOffsetPx,
    edge,
  };
}

interface ImageEditorRulerProps {
  ruler: RulerState;
  stageWidth: number;
  stageHeight: number;
  canDrawAlongEdge: boolean;
  snappedEdge: 'top' | 'bottom' | null;
  onChange: React.Dispatch<React.SetStateAction<RulerState>>;
}

export const ImageEditorRuler: React.FC<ImageEditorRulerProps> = ({
  ruler,
  stageWidth,
  stageHeight,
  canDrawAlongEdge,
  snappedEdge,
  onChange,
}) => {
  const rulerElRef = useRef<HTMLDivElement>(null);
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const wheelAccumRef = useRef(0);

  const majorStepPx = 40;
  const minorStepPx = 8;
  const tickCount = Math.floor(RULER_WIDTH_PX / minorStepPx);

  const ticks = useMemo(() => {
    const items: Array<{ x: number; kind: 'major' | 'medium' | 'minor' }> = [];
    for (let i = 1; i < tickCount; i += 1) {
      const x = i * minorStepPx;
      const isMajor = x % majorStepPx === 0;
      const isMedium = !isMajor && x % (majorStepPx / 2) === 0;
      items.push({ x, kind: isMajor ? 'major' : isMedium ? 'medium' : 'minor' });
    }
    return items;
  }, [tickCount]);

  const computeLocalDn = (clientX: number, clientY: number): number => {
    const parentRect = rulerElRef.current?.parentElement?.getBoundingClientRect();
    if (!parentRect || parentRect.width <= 0 || parentRect.height <= 0) return 0;
    const cxPx = ruler.cxNorm * parentRect.width;
    const cyPx = ruler.cyNorm * parentRect.height;
    const rad = (ruler.angleDeg * Math.PI) / 180;
    const nx = -Math.sin(rad);
    const ny = Math.cos(rad);
    return (clientX - parentRect.left - cxPx) * nx + (clientY - parentRect.top - cyPx) * ny;
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;

    // Allow drawing right along the outer 6px rim of the ruler when a snap-capable tool is active
    if (canDrawAlongEdge) {
      const dn = computeLocalDn(event.clientX, event.clientY);
      if (Math.abs(dn) > RULER_INTERIOR_DRAG_HALF_PX) {
        return;
      }
    }

    event.preventDefault();
    event.stopPropagation();
    rulerElRef.current?.focus({ preventScroll: true });
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch { /* Pointer capture may fail in synthetic events */ }
    activePointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const pointers = activePointersRef.current;
    if (!pointers.has(event.pointerId)) return;

    event.preventDefault();
    event.stopPropagation();

    const prevMap = new Map(pointers);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

    const w = Math.max(1, stageWidth);
    const h = Math.max(1, stageHeight);

    if (pointers.size === 1) {
      const prevPt = prevMap.get(event.pointerId);
      if (!prevPt) return;
      const dx = event.clientX - prevPt.x;
      const dy = event.clientY - prevPt.y;
      if (dx === 0 && dy === 0) return;

      onChange((prev) => ({
        ...prev,
        cxNorm: Math.min(1.05, Math.max(-0.05, prev.cxNorm + dx / w)),
        cyNorm: Math.min(1.05, Math.max(-0.05, prev.cyNorm + dy / h)),
      }));
      return;
    }

    if (pointers.size >= 2) {
      const entries = Array.from(pointers.entries());
      const [idA, curA] = entries[0];
      const [idB, curB] = entries[1];
      const oldA = prevMap.get(idA) || curA;
      const oldB = prevMap.get(idB) || curB;

      const oldMidX = (oldA.x + oldB.x) / 2;
      const oldMidY = (oldA.y + oldB.y) / 2;
      const curMidX = (curA.x + curB.x) / 2;
      const curMidY = (curA.y + curB.y) / 2;

      const oldAngle = Math.atan2(oldB.y - oldA.y, oldB.x - oldA.x);
      const curAngle = Math.atan2(curB.y - curA.y, curB.x - curA.x);
      let deltaDeg = ((curAngle - oldAngle) * 180) / Math.PI;
      if (deltaDeg > 180) deltaDeg -= 360;
      if (deltaDeg < -180) deltaDeg += 360;

      onChange((prev) => ({
        cxNorm: Math.min(1.05, Math.max(-0.05, prev.cxNorm + (curMidX - oldMidX) / w)),
        cyNorm: Math.min(1.05, Math.max(-0.05, prev.cyNorm + (curMidY - oldMidY) / h)),
        angleDeg: prev.angleDeg + deltaDeg,
      }));
    }
  };

  const handlePointerUpOrCancel = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!activePointersRef.current.has(event.pointerId)) return;
    activePointersRef.current.delete(event.pointerId);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch { /* Pointer capture may already be released */ }
  };

  const handleWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();

    const rawDelta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    if (!rawDelta) return;

    const stepDeg = event.shiftKey ? 1 : 5;

    // Discrete wheel notch (>= 35) rotates immediately; trackpad micro-deltas accumulate smoothly
    if (Math.abs(rawDelta) >= 35) {
      wheelAccumRef.current = 0;
      const dir = rawDelta > 0 ? 1 : -1;
      onChange((prev) => ({
        ...prev,
        angleDeg: Math.round(prev.angleDeg + dir * stepDeg),
      }));
      return;
    }

    wheelAccumRef.current += rawDelta;
    const threshold = event.shiftKey ? 12 : 24;
    if (Math.abs(wheelAccumRef.current) >= threshold) {
      const dir = wheelAccumRef.current > 0 ? 1 : -1;
      wheelAccumRef.current = 0;
      onChange((prev) => ({
        ...prev,
        angleDeg: Math.round(prev.angleDeg + dir * stepDeg),
      }));
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const w = Math.max(1, stageWidth);
    const h = Math.max(1, stageHeight);

    if (event.key === '[' || event.key === ',' || (event.altKey && event.key === 'ArrowLeft')) {
      event.preventDefault();
      event.stopPropagation();
      const delta = event.shiftKey ? -15 : -1;
      onChange((prev) => ({ ...prev, angleDeg: Math.round(prev.angleDeg + delta) }));
      return;
    }
    if (event.key === ']' || event.key === '.' || (event.altKey && event.key === 'ArrowRight')) {
      event.preventDefault();
      event.stopPropagation();
      const delta = event.shiftKey ? 15 : 1;
      onChange((prev) => ({ ...prev, angleDeg: Math.round(prev.angleDeg + delta) }));
      return;
    }

    if (!event.altKey && !event.ctrlKey && !event.metaKey) {
      const movePx = event.shiftKey ? 16 : 4;
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        event.stopPropagation();
        onChange((prev) => ({ ...prev, cxNorm: Math.max(-0.05, prev.cxNorm - movePx / w) }));
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        event.stopPropagation();
        onChange((prev) => ({ ...prev, cxNorm: Math.min(1.05, prev.cxNorm + movePx / w) }));
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopPropagation();
        onChange((prev) => ({ ...prev, cyNorm: Math.max(-0.05, prev.cyNorm - movePx / h) }));
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        event.stopPropagation();
        onChange((prev) => ({ ...prev, cyNorm: Math.min(1.05, prev.cyNorm + movePx / h) }));
      }
    }
  };

  const displayAngle = normalizeRulerDisplayAngle(ruler.angleDeg);
  const isCardinal = displayAngle === 0 || displayAngle === 45 || displayAngle === 90 || displayAngle === 135;

  const cycleCardinalAngle = () => {
    const cardinals = [0, 45, 90, 135];
    const currentIdx = cardinals.indexOf(displayAngle);
    const nextAngle = currentIdx >= 0 ? cardinals[(currentIdx + 1) % cardinals.length] : 0;
    onChange((prev) => ({ ...prev, angleDeg: nextAngle }));
  };

  const rotateBy = (delta: number) => {
    onChange((prev) => ({ ...prev, angleDeg: Math.round(prev.angleDeg + delta) }));
  };

  return (
    <div
      ref={rulerElRef}
      data-presend-ruler
      tabIndex={0}
      role="region"
      aria-label={translateText('Régua de alinhamento: arraste para mover, role o mouse para girar e desenhe rente às bordas.')}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUpOrCancel}
      onPointerCancel={handlePointerUpOrCancel}
      onWheel={handleWheel}
      onKeyDown={handleKeyDown}
      style={{
        left: `${ruler.cxNorm * 100}%`,
        top: `${ruler.cyNorm * 100}%`,
        width: `${RULER_WIDTH_PX}px`,
        height: `${RULER_HEIGHT_PX}px`,
        transform: `translate(-50%, -50%) rotate(${ruler.angleDeg}deg)`,
        touchAction: 'none',
      }}
      className="group/ruler absolute z-10 flex cursor-grab select-none items-center justify-center rounded-sm bg-slate-100/80 shadow-[0_8px_24px_rgb(15_23_42/22%)] backdrop-blur-[3px] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#FFAA00] active:cursor-grabbing dark:bg-slate-800/80"
    >
      {/* Top straightedge line */}
      <div
        aria-hidden="true"
        data-presend-ruler-edge={snappedEdge === 'top' ? 'snapped' : 'idle'}
        className={`pointer-events-none absolute inset-x-0 top-0 transition-colors ${
          snappedEdge === 'top'
            ? 'h-[2.5px] bg-[#FFAA00] shadow-[0_0_8px_rgba(255,170,0,0.85)]'
            : 'h-[1.5px] bg-slate-700/80'
        }`}
      />
      {/* Bottom straightedge line */}
      <div
        aria-hidden="true"
        data-presend-ruler-edge={snappedEdge === 'bottom' ? 'snapped' : 'idle'}
        className={`pointer-events-none absolute inset-x-0 bottom-0 transition-colors ${
          snappedEdge === 'bottom'
            ? 'h-[2.5px] bg-[#FFAA00] shadow-[0_0_8px_rgba(255,170,0,0.85)]'
            : 'h-[1.5px] bg-slate-700/80'
        }`}
      />

      {/* Top & bottom graduated tick marks */}
      <svg
        aria-hidden="true"
        width={RULER_WIDTH_PX}
        height={RULER_HEIGHT_PX}
        viewBox={`0 0 ${RULER_WIDTH_PX} ${RULER_HEIGHT_PX}`}
        className="pointer-events-none absolute inset-0 h-full w-full"
      >
        {ticks.map((tick) => {
          const tickH = tick.kind === 'major' ? 14 : tick.kind === 'medium' ? 10 : 6;
          const opacity = tick.kind === 'major' ? 0.78 : tick.kind === 'medium' ? 0.56 : 0.36;
          return (
            <g key={tick.x} stroke="currentColor" className="text-slate-800" strokeOpacity={opacity}>
              <line x1={tick.x} y1={1.5} x2={tick.x} y2={1.5 + tickH} strokeWidth={tick.kind === 'major' ? 1.4 : 1} />
              <line
                x1={tick.x}
                y1={RULER_HEIGHT_PX - 1.5}
                x2={tick.x}
                y2={RULER_HEIGHT_PX - 1.5 - tickH}
                strokeWidth={tick.kind === 'major' ? 1.4 : 1}
              />
            </g>
          );
        })}
      </svg>

      {/* Center degree dial + quick step buttons (upright relative to viewport) */}
      <div
        style={{ transform: `rotate(${-ruler.angleDeg}deg)` }}
        className="relative z-10 flex items-center gap-1"
      >
        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            rotateBy(e.shiftKey ? -1 : -5);
          }}
          title={translateText('Girar régua -5°')}
          aria-label={translateText('Girar régua -5°')}
          className="flex h-6 w-6 items-center justify-center rounded-full border border-slate-500/40 bg-white/90 text-slate-700 opacity-80 shadow-sm transition hover:border-amber-500 hover:bg-amber-50 hover:text-[#151C25] hover:opacity-100 md:opacity-0 md:group-hover/ruler:opacity-100 md:focus-visible:opacity-100"
        >
          <RotateCcw size={11} />
        </button>

        <button
          type="button"
          data-presend-ruler-dial
          data-cardinal={isCardinal ? 'true' : 'false'}
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => {
            e.stopPropagation();
            cycleCardinalAngle();
          }}
          onClick={(e) => {
            e.stopPropagation();
            if (e.detail === 1) rulerElRef.current?.focus({ preventScroll: true });
          }}
          title={`${displayAngle}° · ${translateText('Régua (Ctrl+R)')}`}
          aria-label={`${translateText('Régua')}: ${displayAngle}°`}
          className={`flex h-10 w-10 items-center justify-center rounded-full border text-[11px] font-bold tabular-nums shadow-sm transition ${
            isCardinal
              ? 'border-[#D97706] bg-[#FFF4D6] text-[#76530B]'
              : 'border-slate-500/60 bg-white/95 text-[#263548]'
          }`}
        >
          {displayAngle}°
        </button>

        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            rotateBy(e.shiftKey ? 1 : 5);
          }}
          title={translateText('Girar régua +5°')}
          aria-label={translateText('Girar régua +5°')}
          className="flex h-6 w-6 items-center justify-center rounded-full border border-slate-500/40 bg-white/90 text-slate-700 opacity-80 shadow-sm transition hover:border-amber-500 hover:bg-amber-50 hover:text-[#151C25] hover:opacity-100 md:opacity-0 md:group-hover/ruler:opacity-100 md:focus-visible:opacity-100"
        >
          <RotateCw size={11} />
        </button>
      </div>
    </div>
  );
};
