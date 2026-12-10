import React, { useRef } from 'react';
import { Check, X } from 'lucide-react';
import { translateText } from '../i18n/index.ts';
import type { CropRect } from '../lib/image-editor.ts';

type CropHandle = 'move' | 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

interface ImageCropOverlayProps {
  crop: CropRect;
  busy?: boolean;
  onChange: (next: CropRect) => void;
  onApply: () => void;
  onCancel: () => void;
}

const MIN_CROP_SIZE = 0.08;
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

export const ImageCropOverlay: React.FC<ImageCropOverlayProps> = ({
  crop,
  busy = false,
  onChange,
  onApply,
  onCancel,
}) => {
  const rootRef = useRef<HTMLDivElement>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    handle: CropHandle;
    startX: number;
    startY: number;
    origin: CropRect;
  } | null>(null);

  const startDrag = (handle: CropHandle) => (event: React.PointerEvent<HTMLElement>) => {
    if (busy) return;
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    event.preventDefault();
    event.stopPropagation();
    try {
      rootRef.current?.setPointerCapture(event.pointerId);
    } catch { /* Pointer capture may not be supported in synthetic events */ }
    dragStateRef.current = {
      pointerId: event.pointerId,
      handle,
      startX: event.clientX,
      startY: event.clientY,
      origin: { ...crop },
    };
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    const rect = rootRef.current?.getBoundingClientRect();
    if (!drag || drag.pointerId !== event.pointerId || !rect || rect.width <= 0 || rect.height <= 0) return;

    event.preventDefault();
    event.stopPropagation();

    const dx = (event.clientX - drag.startX) / rect.width;
    const dy = (event.clientY - drag.startY) / rect.height;
    const o = drag.origin;

    if (drag.handle === 'move') {
      const nextX = Math.max(0, Math.min(1 - o.w, o.x + dx));
      const nextY = Math.max(0, Math.min(1 - o.h, o.y + dy));
      onChange({ x: nextX, y: nextY, w: o.w, h: o.h });
      return;
    }

    let left = o.x;
    let right = o.x + o.w;
    let top = o.y;
    let bottom = o.y + o.h;

    if (drag.handle.includes('w')) {
      left = clamp01(Math.min(right - MIN_CROP_SIZE, o.x + dx));
    }
    if (drag.handle.includes('e')) {
      right = clamp01(Math.max(left + MIN_CROP_SIZE, o.x + o.w + dx));
    }
    if (drag.handle.includes('n')) {
      top = clamp01(Math.min(bottom - MIN_CROP_SIZE, o.y + dy));
    }
    if (drag.handle.includes('s')) {
      bottom = clamp01(Math.max(top + MIN_CROP_SIZE, o.y + o.h + dy));
    }

    onChange({
      x: left,
      y: top,
      w: Math.max(MIN_CROP_SIZE, right - left),
      h: Math.max(MIN_CROP_SIZE, bottom - top),
    });
  };

  const stopDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStateRef.current || dragStateRef.current.pointerId !== event.pointerId) return;
    dragStateRef.current = null;
    try {
      rootRef.current?.releasePointerCapture(event.pointerId);
    } catch { /* Pointer capture may already be released */ }
  };

  return (
    <div
      ref={rootRef}
      data-presend-crop-overlay
      onPointerDown={(e) => e.stopPropagation()}
      onPointerMove={handlePointerMove}
      onPointerUp={stopDrag}
      onPointerCancel={stopDrag}
      style={{ touchAction: 'none' }}
      className="absolute inset-0 z-20 select-none"
    >
      {/* Dimmed exterior masks */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 bg-black/55"
        style={{ height: `${crop.y * 100}%` }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 bg-black/55"
        style={{ top: `${(crop.y + crop.h) * 100}%` }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute left-0 bg-black/55"
        style={{ top: `${crop.y * 100}%`, height: `${crop.h * 100}%`, width: `${crop.x * 100}%` }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute right-0 bg-black/55"
        style={{
          top: `${crop.y * 100}%`,
          height: `${crop.h * 100}%`,
          left: `${(crop.x + crop.w) * 100}%`,
        }}
      />

      {/* Interactive crop rectangle */}
      <div
        onPointerDown={startDrag('move')}
        style={{
          left: `${crop.x * 100}%`,
          top: `${crop.y * 100}%`,
          width: `${crop.w * 100}%`,
          height: `${crop.h * 100}%`,
        }}
        className="absolute cursor-move border border-white/95 shadow-[0_0_0_1px_rgba(0,0,0,0.4)]"
      >
        {/* Rule of thirds guide lines */}
        <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-1/3 w-px bg-white/35" />
        <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-2/3 w-px bg-white/35" />
        <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-1/3 h-px bg-white/35" />
        <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-2/3 h-px bg-white/35" />

        {/* Corner handles */}
        <div
          onPointerDown={startDrag('nw')}
          className="absolute -left-1.5 -top-1.5 h-4 w-4 cursor-nwse-resize rounded-tl-sm border-l-[3px] border-t-[3px] border-[#FFAA00]"
        />
        <div
          onPointerDown={startDrag('ne')}
          className="absolute -right-1.5 -top-1.5 h-4 w-4 cursor-nesw-resize rounded-tr-sm border-r-[3px] border-t-[3px] border-[#FFAA00]"
        />
        <div
          onPointerDown={startDrag('sw')}
          className="absolute -bottom-1.5 -left-1.5 h-4 w-4 cursor-nesw-resize rounded-bl-sm border-b-[3px] border-l-[3px] border-[#FFAA00]"
        />
        <div
          onPointerDown={startDrag('se')}
          className="absolute -bottom-1.5 -right-1.5 h-4 w-4 cursor-nwse-resize rounded-br-sm border-b-[3px] border-r-[3px] border-[#FFAA00]"
        />

        {/* Edge handles */}
        <div
          onPointerDown={startDrag('n')}
          className="absolute -top-1 left-1/2 h-2 w-7 -translate-x-1/2 cursor-ns-resize rounded-full bg-white shadow"
        />
        <div
          onPointerDown={startDrag('s')}
          className="absolute -bottom-1 left-1/2 h-2 w-7 -translate-x-1/2 cursor-ns-resize rounded-full bg-white shadow"
        />
        <div
          onPointerDown={startDrag('w')}
          className="absolute -left-1 top-1/2 h-7 w-2 -translate-y-1/2 cursor-ew-resize rounded-full bg-white shadow"
        />
        <div
          onPointerDown={startDrag('e')}
          className="absolute -right-1 top-1/2 h-7 w-2 -translate-y-1/2 cursor-ew-resize rounded-full bg-white shadow"
        />
      </div>

      {/* Confirm / Cancel bar */}
      <div
        onPointerDown={(e) => e.stopPropagation()}
        className="absolute bottom-3 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-white/15 bg-[#151C25]/92 px-2 py-1.5 text-white shadow-xl backdrop-blur-md"
      >
        <button
          type="button"
          disabled={busy}
          onClick={onApply}
          className="inline-flex items-center gap-1.5 rounded-full bg-[#FFAA00] px-3 py-1 text-xs font-semibold text-[#151C25] transition hover:bg-amber-300 disabled:opacity-50"
        >
          <Check size={14} />
          <span>{translateText('Aplicar recorte')}</span>
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          aria-label={translateText('Cancelar')}
          className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:bg-white/15 disabled:opacity-50"
        >
          <X size={14} />
          <span>{translateText('Cancelar')}</span>
        </button>
      </div>
    </div>
  );
};
