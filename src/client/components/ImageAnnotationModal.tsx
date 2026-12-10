import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight, Circle, Copy, Download, Eye, EyeOff, Highlighter, PenLine, RectangleHorizontal, RotateCcw, Save, Trash2, Type, X, ZoomIn, ZoomOut,
} from 'lucide-react';
import type { DrawingOverlayData, DrawingPoint, DrawingStroke, DrawingTool } from '../api.ts';
import { translateText } from '../i18n/index.ts';
import { renderImageUrlToPngBlob } from '../lib/image-editor.ts';
import { CommunicationActionButton } from './CommunicationActionButton.tsx';
import { DrawingOverlaySvg } from './DrawingOverlaySvg.tsx';

interface ImageAnnotationModalProps {
  open: boolean;
  imageUrl: string;
  initialDrawing?: DrawingOverlayData | null;
  title?: string;
  readOnly?: boolean;
  onClose: () => void;
  onSave?: (drawingData: DrawingOverlayData) => Promise<void>;
}

const PALETTE = [
  { hex: '#EF4444', label: 'Vermelho' },
  { hex: '#FFAA00', label: 'Âmbar' },
  { hex: '#0EA5E9', label: 'Azul' },
  { hex: '#10B981', label: 'Verde' },
  { hex: '#FFFFFF', label: 'Branco' },
];

export const ImageAnnotationModal: React.FC<ImageAnnotationModalProps> = ({
  open,
  imageUrl,
  initialDrawing,
  title = 'Anotar imagem',
  readOnly = false,
  onClose,
  onSave,
}) => {
  const [strokes, setStrokes] = useState<DrawingStroke[]>([]);
  const [draftStroke, setDraftStroke] = useState<DrawingStroke | null>(null);
  const [tool, setTool] = useState<DrawingTool>('pen');
  const [color, setColor] = useState('#EF4444');
  const [showOriginalOnly, setShowOriginalOnly] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({ w: 1000, h: 750 });

  const [textDraftPoint, setTextDraftPoint] = useState<DrawingPoint | null>(null);
  const [textInput, setTextInput] = useState('');
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [panning, setPanning] = useState(false);

  const stageRef = useRef<HTMLDivElement>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const panDragRef = useRef<{ pointerId: number; startX: number; startY: number; originX: number; originY: number } | null>(null);

  useEffect(() => {
    if (!open) return;
    setStrokes(Array.isArray(initialDrawing?.strokes) ? initialDrawing.strokes : []);
    setDraftStroke(null);
    setShowOriginalOnly(false);
    setTextDraftPoint(null);
    setTextInput('');
    setError('');
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [open, initialDrawing]);

  const applyZoom = (nextRaw: number) => {
    const nextZoom = Math.round(Math.min(4, Math.max(1, nextRaw)) * 100) / 100;
    setZoom(nextZoom);
    if (nextZoom <= 1.01) setPan({ x: 0, y: 0 });
  };

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) {
        if (textDraftPoint) setTextDraftPoint(null);
        else if (zoom > 1.01) applyZoom(1);
        else onClose();
      } else if (event.key === '+' || event.key === '=') {
        applyZoom(zoom + 0.25);
      } else if (event.key === '-' || event.key === '_') {
        applyZoom(zoom - 0.25);
      } else if (event.key === '0') {
        applyZoom(1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, saving, textDraftPoint, zoom, onClose]);

  if (!open) return null;

  const getNormalizedPoint = (clientX: number, clientY: number): DrawingPoint => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0.5, y: 0.5 };
    const x = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
    return {
      x: Math.round(x * 10000) / 10000,
      y: Math.round(y * 10000) / 10000,
    };
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (readOnly || showOriginalOnly) {
      if (zoom > 1.01 && event.button === 0) {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        panDragRef.current = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          originX: pan.x,
          originY: pan.y,
        };
        setPanning(true);
      }
      return;
    }
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    const pt = getNormalizedPoint(event.clientX, event.clientY);

    if (tool === 'text') {
      event.preventDefault();
      setTextDraftPoint(pt);
      setTextInput('');
      return;
    }

    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    activePointerIdRef.current = event.pointerId;
    const id = `st-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    if (tool === 'pen' || tool === 'highlighter') {
      setDraftStroke({ id, tool, color, width: tool === 'highlighter' ? 0.025 : 0.006, points: [pt] });
    } else {
      setDraftStroke({ id, tool, color, width: 0.006, start: pt, end: pt });
    }
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (panDragRef.current && panDragRef.current.pointerId === event.pointerId) {
      const dx = event.clientX - panDragRef.current.startX;
      const dy = event.clientY - panDragRef.current.startY;
      setPan({ x: panDragRef.current.originX + dx, y: panDragRef.current.originY + dy });
      return;
    }
    if (activePointerIdRef.current !== event.pointerId || !draftStroke) return;
    event.preventDefault();
    const pt = getNormalizedPoint(event.clientX, event.clientY);

    if (draftStroke.tool === 'pen' || draftStroke.tool === 'highlighter') {
      const prevPoints = draftStroke.points || [];
      const last = prevPoints[prevPoints.length - 1];
      if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 0.003) return;
      if (prevPoints.length >= 900) return;
      setDraftStroke({ ...draftStroke, points: [...prevPoints, pt] });
    } else {
      setDraftStroke({ ...draftStroke, end: pt });
    }
  };

  const finishStroke = (event: React.PointerEvent<HTMLDivElement>) => {
    if (panDragRef.current && panDragRef.current.pointerId === event.pointerId) {
      panDragRef.current = null;
      setPanning(false);
      try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
      return;
    }
    if (activePointerIdRef.current !== event.pointerId) return;
    activePointerIdRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch { /* Pointer capture may already be released */ }

    if (!draftStroke) return;
    const finalStroke = draftStroke;
    setDraftStroke(null);

    if (finalStroke.tool === 'arrow' || finalStroke.tool === 'circle' || finalStroke.tool === 'rect') {
      const dx = (finalStroke.end?.x || 0) - (finalStroke.start?.x || 0);
      const dy = (finalStroke.end?.y || 0) - (finalStroke.start?.y || 0);
      if (Math.hypot(dx, dy) < 0.01) return;
    }
    setStrokes((prev) => [...prev.slice(-149), finalStroke]);
  };

  const handleConfirmText = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = textInput.trim();
    if (!trimmed || !textDraftPoint) return;
    setStrokes((prev) => [
      ...prev.slice(-149),
      {
        id: `tx-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        tool: 'text',
        color,
        width: 0.006,
        start: textDraftPoint,
        text: trimmed.slice(0, 180),
      },
    ]);
    setTextDraftPoint(null);
    setTextInput('');
  };

  const handleSave = async () => {
    if (!onSave || saving) return;
    setSaving(true);
    setError('');
    try {
      await onSave({ version: 1, strokes });
      onClose();
    } catch (err: any) {
      setError(err?.message || translateText('Não foi possível salvar as anotações.'));
    } finally {
      setSaving(false);
    }
  };

  const displayedOverlay: DrawingOverlayData | null = showOriginalOnly
    ? null
    : {
        version: 1,
        strokes: draftStroke ? [...strokes, draftStroke] : strokes,
      };

  const hasStrokes = strokes.length > 0;

  return (
    <div
      data-theme-preserve="dark"
      className="fixed inset-0 z-[130] flex flex-col bg-[#0D1117]/95 text-[#F0F6FC] backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={translateText(title)}
    >
      {/* Top toolbar */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[#2D333B] bg-[#161B22] px-3 py-2.5 sm:px-5">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-semibold text-[#F0F6FC]">{translateText(title)}</h3>
          {(!readOnly || hasStrokes) && (
            <p className="text-[11px] text-[#9EA7B3]">
              {readOnly
                ? translateText('Visualização com camada de anotação separada da imagem original.')
                : translateText('A imagem original permanece intacta; apenas os traços são salvos por cima.')}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center gap-0.5 rounded-lg border border-[#30363D] bg-[#21262D] px-1 py-0.5">
            <button
              type="button"
              disabled={zoom <= 1}
              onClick={() => applyZoom(zoom - 0.25)}
              aria-label={translateText('Diminuir zoom')}
              title={`${translateText('Diminuir zoom')} (-)`}
              className="rounded p-1 text-[#C9D1D9] transition hover:bg-[#30363D] hover:text-white disabled:opacity-35"
            >
              <ZoomOut size={14} />
            </button>
            <button
              type="button"
              onClick={() => applyZoom(1)}
              title={translateText('Resetar zoom (0)')}
              className="min-w-11 px-1 text-center text-[11px] font-medium text-[#E6EDF3] tabular-nums hover:text-amber-300"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              disabled={zoom >= 4}
              onClick={() => applyZoom(zoom + 0.25)}
              aria-label={translateText('Aumentar zoom')}
              title={`${translateText('Aumentar zoom')} (+)`}
              className="rounded p-1 text-[#C9D1D9] transition hover:bg-[#30363D] hover:text-white disabled:opacity-35"
            >
              <ZoomIn size={14} />
            </button>
          </div>

          <button
            type="button"
            onClick={async () => {
              try {
                const blob = await renderImageUrlToPngBlob(imageUrl, showOriginalOnly ? [] : strokes);
                if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
                  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
                }
              } catch { /* ignore */ }
            }}
            aria-label={translateText('Copiar imagem')}
            title={translateText('Copiar imagem')}
            className="rounded-lg border border-[#30363D] bg-[#21262D] p-1.5 text-[#C9D1D9] transition hover:bg-[#30363D] hover:text-white"
          >
            <Copy size={15} />
          </button>

          <button
            type="button"
            onClick={async () => {
              try {
                const blob = await renderImageUrlToPngBlob(imageUrl, showOriginalOnly ? [] : strokes);
                const dlUrl = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = dlUrl;
                a.download = 'anexo-imagem.png';
                document.body.appendChild(a);
                a.click();
                a.remove();
                window.setTimeout(() => URL.revokeObjectURL(dlUrl), 1500);
              } catch { /* ignore */ }
            }}
            aria-label={translateText('Baixar imagem')}
            title={translateText('Baixar imagem')}
            className="rounded-lg border border-[#30363D] bg-[#21262D] p-1.5 text-[#C9D1D9] transition hover:bg-[#30363D] hover:text-white"
          >
            <Download size={15} />
          </button>

          {(!readOnly || hasStrokes) && (
            <button
              type="button"
              onClick={() => setShowOriginalOnly((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                showOriginalOnly
                  ? 'border-amber-400 bg-amber-400/20 text-amber-200'
                  : 'border-[#30363D] bg-[#21262D] text-[#E6EDF3] hover:bg-[#30363D]'
              }`}
            >
              {showOriginalOnly ? <Eye size={14} /> : <EyeOff size={14} />}
              <span>{showOriginalOnly ? translateText('Mostrar desenho') : translateText('Só original')}</span>
            </button>
          )}

          {!readOnly && onSave && (
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#FFAA00] px-3 py-1.5 text-xs font-semibold text-[#151C25] transition hover:bg-amber-300 disabled:opacity-50"
            >
              <Save size={14} />
              <span>{saving ? translateText('Salvando…') : translateText('Salvar desenho')}</span>
            </button>
          )}

          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            aria-label={translateText('Fechar')}
            className="rounded-lg border border-[#30363D] bg-[#21262D] p-1.5 text-[#C9D1D9] transition hover:bg-[#30363D] hover:text-white"
          >
            <X size={18} />
          </button>
        </div>
      </header>

      {/* Drawing tools bar */}
      {!readOnly && (
        <div className="flex w-full shrink-0 items-center gap-2 overflow-x-auto overscroll-x-contain border-b border-slate-800 bg-slate-900/80 px-3 py-2">
          <div className="flex shrink-0 items-center gap-1 rounded-lg bg-slate-800 p-1">
            {(
              [
                { id: 'pen', label: 'Caneta', Icon: PenLine },
                { id: 'highlighter', label: 'Marca-texto', Icon: Highlighter },
                { id: 'arrow', label: 'Seta', Icon: ArrowUpRight },
                { id: 'rect', label: 'Retângulo', Icon: RectangleHorizontal },
                { id: 'circle', label: 'Círculo', Icon: Circle },
                { id: 'text', label: 'Texto', Icon: Type },
              ] as const
            ).map(({ id, label, Icon }) => (
              <CommunicationActionButton
                key={id}
                type="button"
                label={translateText(label)}
                aria-label={translateText(label)}
                selected={tool === id}
                onClick={() => {
                  setTool(id);
                  setShowOriginalOnly(false);
                }}
              >
                <Icon size={14} />
              </CommunicationActionButton>
            ))}
          </div>

          <div className="flex shrink-0 items-center gap-1.5 rounded-lg bg-slate-800 px-2.5 py-1.5">
            {PALETTE.map((item) => (
              <button
                key={item.hex}
                type="button"
                aria-label={translateText(item.label)}
                title={translateText(item.label)}
                onClick={() => setColor(item.hex)}
                style={{ backgroundColor: item.hex }}
                className={`h-5 w-5 rounded-full border-2 transition-transform ${
                  color === item.hex ? 'scale-110 border-white ring-2 ring-amber-400/60' : 'border-slate-600'
                }`}
              />
            ))}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              disabled={!strokes.length || saving}
              onClick={() => setStrokes((prev) => prev.slice(0, -1))}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-40"
            >
              <RotateCcw size={13} />
              <span>{translateText('Desfazer')}</span>
            </button>
            <button
              type="button"
              disabled={!strokes.length || saving}
              onClick={() => setStrokes([])}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-rose-300 hover:bg-rose-950/50 disabled:opacity-40"
            >
              <Trash2 size={13} />
              <span>{translateText('Limpar')}</span>
            </button>
          </div>
        </div>
      )}

      {error && (
        <div role="alert" className="bg-rose-900/90 px-4 py-2 text-center text-xs text-rose-100">
          {error}
        </div>
      )}

      {/* Stage */}
      <div
        onWheel={(e) => {
          e.preventDefault();
          applyZoom(zoom + (e.deltaY < 0 ? 0.2 : -0.2));
        }}
        onMouseDown={(e) => {
          if (readOnly && e.target === e.currentTarget && !saving) onClose();
        }}
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-3 sm:p-6"
      >
        <div
          ref={stageRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishStroke}
          onPointerCancel={finishStroke}
          onDoubleClick={() => {
            if (readOnly || showOriginalOnly) applyZoom(zoom > 1.05 ? 1 : 2);
          }}
          style={{
            touchAction: readOnly && zoom <= 1.01 ? 'auto' : 'none',
            transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
            transformOrigin: 'center center',
          }}
          className={`relative inline-block max-h-full max-w-full select-none overflow-hidden rounded-lg border border-[#30363D] bg-black shadow-2xl ${
            readOnly || showOriginalOnly
              ? panning
                ? 'cursor-grabbing'
                : zoom > 1.01
                  ? 'cursor-grab'
                  : 'cursor-zoom-in'
              : tool === 'text'
                ? 'cursor-text'
                : 'cursor-crosshair'
          }`}
        >
          <img
            src={imageUrl}
            alt={translateText('Print anexado')}
            draggable={false}
            onLoad={(e) => {
              const img = e.currentTarget;
              if (img.naturalWidth && img.naturalHeight) {
                setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
              }
            }}
            className="block max-h-[calc(100dvh-13rem)] max-w-[94vw] object-contain sm:max-h-[calc(100dvh-11rem)]"
          />
          <DrawingOverlaySvg
            drawingData={displayedOverlay}
            aspectWidth={naturalSize.w}
            aspectHeight={naturalSize.h}
          />

          {textDraftPoint && !readOnly && (
            <form
              onSubmit={handleConfirmText}
              onPointerDown={(e) => e.stopPropagation()}
              className="absolute inset-x-3 bottom-3 z-20 mx-auto flex max-w-md items-center gap-2 rounded-xl border border-amber-400/60 bg-slate-900/95 p-2 shadow-xl"
            >
              <input
                autoFocus
                value={textInput}
                maxLength={180}
                onChange={(e) => setTextInput(e.target.value)}
                placeholder={translateText('Digite o texto da seta/marcação…')}
                className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white outline-none focus:border-amber-400"
              />
              <button
                type="submit"
                disabled={!textInput.trim()}
                className="rounded-lg bg-[#FFAA00] px-3 py-1.5 text-xs font-semibold text-[#151C25] disabled:opacity-40"
              >
                {translateText('Inserir')}
              </button>
              <button
                type="button"
                onClick={() => setTextDraftPoint(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X size={15} />
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
