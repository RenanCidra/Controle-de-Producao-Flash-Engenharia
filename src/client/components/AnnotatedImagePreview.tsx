import React, { useEffect, useState } from 'react';
import { ImageOff, LoaderCircle, Maximize2, PenTool, RefreshCw } from 'lucide-react';
import type { DrawingOverlayData } from '../api.ts';
import { translateText } from '../i18n/index.ts';
import { DrawingOverlaySvg } from './DrawingOverlaySvg.tsx';
import { ImageAnnotationModal } from './ImageAnnotationModal.tsx';

interface AnnotatedImagePreviewProps {
  cacheKey?: string | number;
  initialUrl?: string;
  loadImageUrl: () => Promise<string>;
  drawingData?: DrawingOverlayData | null;
  canDraw?: boolean;
  hideActionBar?: boolean;
  onSaveDrawing?: (drawingData: DrawingOverlayData) => Promise<void>;
  onOpen?: () => void;
  caption?: string;
}

function isUnavailableMediaError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { status?: unknown; code?: unknown };
  return err.status === 410 || err.status === 404 || err.code === 'MEDIA_UNAVAILABLE';
}

export const AnnotatedImagePreview: React.FC<AnnotatedImagePreviewProps> = ({
  cacheKey,
  initialUrl,
  loadImageUrl,
  drawingData,
  canDraw = false,
  hideActionBar = false,
  onSaveDrawing,
  onOpen,
  caption,
}) => {
  const [fetchedUrl, setFetchedUrl] = useState('');
  const [loading, setLoading] = useState(!initialUrl);
  const [errorState, setErrorState] = useState<'unavailable' | 'transient' | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({ w: 1000, h: 750 });
  const loaderRef = React.useRef(loadImageUrl);
  loaderRef.current = loadImageUrl;

  const url = initialUrl || fetchedUrl;

  const fetchImage = async () => {
    setLoading(true);
    setErrorState(null);
    try {
      const nextUrl = await loaderRef.current();
      setFetchedUrl((prev) => {
        if (prev && prev !== nextUrl) URL.revokeObjectURL(prev);
        return nextUrl;
      });
    } catch (err) {
      setErrorState(isUnavailableMediaError(err) ? 'unavailable' : 'transient');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (initialUrl) {
      setLoading(false);
      setErrorState(null);
      return;
    }
    let active = true;
    setLoading(true);
    setErrorState(null);
    loaderRef.current()
      .then((nextUrl) => {
        if (!active) {
          URL.revokeObjectURL(nextUrl);
          return;
        }
        setFetchedUrl((prev) => {
          if (prev && prev !== nextUrl) URL.revokeObjectURL(prev);
          return nextUrl;
        });
      })
      .catch((err) => {
        if (active) setErrorState(isUnavailableMediaError(err) ? 'unavailable' : 'transient');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [cacheKey, initialUrl]);

  useEffect(() => () => {
    if (fetchedUrl) URL.revokeObjectURL(fetchedUrl);
  }, [fetchedUrl]);

  const strokeCount = drawingData?.strokes?.length || 0;
  const showFooterBar = !hideActionBar && (canDraw || strokeCount > 0);

  if (loading && !url) {
    return (
      <div className="flex h-36 w-56 items-center justify-center rounded-lg border border-[#DCE3EB] bg-[#F8FAFC] text-xs text-slate-500">
        <LoaderCircle className="mr-2 h-4 w-4 animate-spin text-[#C27803]" />
        {translateText('Carregando imagem…')}
      </div>
    );
  }

  if (errorState === 'unavailable') {
    return (
      <div className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-slate-500">
        <ImageOff size={14} className="shrink-0" />
        <span>{translateText('Imagem indisponível neste servidor')}</span>
      </div>
    );
  }

  if (errorState || !url) {
    return (
      <button
        type="button"
        onClick={() => void fetchImage()}
        className="inline-flex items-center gap-1.5 rounded-lg border border-[#DCE3EB] bg-[#F8FAFC] px-3 py-2 text-xs font-medium text-[#263548] hover:bg-slate-100"
      >
        <RefreshCw size={13} />
        {translateText('Recarregar imagem')}
      </button>
    );
  }

  const handleOpen = () => {
    if (onOpen) {
      onOpen();
      return;
    }
    setModalOpen(true);
  };

  return (
    <div className="space-y-1.5">
      <div className="group/img relative inline-block max-w-full overflow-hidden rounded-lg border border-[#DCE3EB] bg-[#0D1117]">
        <button
          type="button"
          onClick={handleOpen}
          className="relative block max-w-full cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
          title={canDraw ? translateText('Abrir para visualizar ou desenhar') : translateText('Ampliar imagem')}
        >
          <img
            src={url}
            alt={caption && caption !== 'Imagem anexada' && caption !== 'Print anexado' ? caption : translateText('Imagem anexada')}
            onLoad={(e) => {
              const img = e.currentTarget;
              if (img.naturalWidth && img.naturalHeight) {
                setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
              }
            }}
            onError={() => {
              setFetchedUrl((prev) => {
                if (prev) URL.revokeObjectURL(prev);
                return '';
              });
              setErrorState('transient');
            }}
            className="block max-h-64 max-w-full object-contain sm:max-w-xs"
          />
          <DrawingOverlaySvg
            drawingData={drawingData}
            aspectWidth={naturalSize.w}
            aspectHeight={naturalSize.h}
          />
          {!showFooterBar && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute right-2 top-2 inline-flex h-7 w-7 items-center justify-center rounded-full bg-black/55 text-white opacity-0 backdrop-blur-xs transition-opacity group-hover/img:opacity-100"
            >
              <Maximize2 size={13} />
            </span>
          )}
        </button>

        {showFooterBar && (
          <div className="flex items-center justify-between gap-2 border-t border-slate-800 bg-slate-900/90 px-2.5 py-1.5 text-[11px] text-slate-200">
            <span className="truncate">
              {strokeCount > 0
                ? `${strokeCount} ${translateText(strokeCount === 1 ? 'anotação' : 'anotações')}`
                : translateText('Print original')}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleOpen}
                className="inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-slate-700"
              >
                {canDraw ? <PenTool size={11} /> : <Maximize2 size={11} />}
                <span>{canDraw ? translateText('Desenhar') : translateText('Ampliar')}</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {!onOpen && (
        <ImageAnnotationModal
          open={modalOpen}
          imageUrl={url}
          initialDrawing={drawingData}
          readOnly={!canDraw || !onSaveDrawing}
          title={canDraw ? 'Desenhar sobre imagem' : 'Visualizar imagem'}
          onClose={() => setModalOpen(false)}
          onSave={onSaveDrawing}
        />
      )}
    </div>
  );
};
