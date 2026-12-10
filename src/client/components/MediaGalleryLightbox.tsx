import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Forward,
  ImageOff,
  Info,
  LoaderCircle,
  MessageSquareText,
  MoreVertical,
  PenLine,
  Pin,
  RefreshCw,
  Reply,
  RotateCcw,
  Smile,
  SmilePlus,
  Sparkles,
  Star,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { DrawingOverlayData } from '../api.ts';
import { translateText } from '../i18n/index.ts';
import { renderImageUrlToPngBlob } from '../lib/image-editor.ts';
import { DrawingOverlaySvg } from './DrawingOverlaySvg.tsx';
import { CommunicationActionButton } from './CommunicationActionButton.tsx';
import { EmojiPicker } from './EmojiPicker.tsx';
import { ImageAnnotationModal } from './ImageAnnotationModal.tsx';

export interface MediaLightboxReaction {
  emoji: string;
  count: number;
  reactedByMe: boolean;
}

export interface MediaLightboxItem {
  id: number;
  body: string;
  authorUid: string;
  authorName: string;
  authorAvatarUrl?: string | null;
  createdAt: string;
  drawingData?: DrawingOverlayData | null;
  imagePreviewUrl?: string;
  imageMimeType?: string | null;
  reactions?: MediaLightboxReaction[];
}

interface MediaGalleryLightboxProps {
  open: boolean;
  items: MediaLightboxItem[];
  initialMessageId: number | null;
  currentUserUid: string;
  loadImageUrl: (messageId: number) => Promise<string>;
  pinnedId?: number | null;
  favoriteIds?: number[];
  canConvert?: boolean;
  canEditImages?: boolean;
  onClose: () => void;
  onLocateMessage?: (messageId: number) => void;
  onReply?: (messageId: number) => void;
  onToggleFavorite?: (messageId: number) => void;
  onTogglePinned?: (messageId: number) => void;
  onToggleReaction?: (messageId: number, emoji: string) => void;
  onForward?: (messageId: number) => void;
  onDetails?: (messageId: number) => void;
  onConvertToOccurrence?: (messageId: number) => void;
  onAskAssistant?: (messageId: number) => void;
  onDelete?: (messageId: number) => void;
  onSaveDrawing?: (messageId: number, drawingData: DrawingOverlayData) => Promise<void>;
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 4;
const ZOOM_STEP = 0.25;
const QUICK_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏', '✅', '⚠️'];
const MOBILE_QUICK_EMOJIS = ['👍', '❤️'];

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function formatLightboxDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const timeStr = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (date.toDateString() === now.toDateString()) {
    return `${translateText('Hoje às')} ${timeStr}`;
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) {
    return `${translateText('Ontem às')} ${timeStr}`;
  }
  return `${date.toLocaleDateString()} ${translateText('às')} ${timeStr}`;
}

function isPlaceholderCaption(body: string): boolean {
  const trimmed = body.trim();
  return !trimmed || trimmed === 'Imagem anexada' || trimmed === 'Print anexado';
}

export const MediaGalleryLightbox: React.FC<MediaGalleryLightboxProps> = ({
  open,
  items,
  initialMessageId,
  currentUserUid,
  loadImageUrl,
  pinnedId = null,
  favoriteIds = [],
  canConvert = false,
  canEditImages = false,
  onClose,
  onLocateMessage,
  onReply,
  onToggleFavorite,
  onTogglePinned,
  onToggleReaction,
  onForward,
  onDetails,
  onConvertToOccurrence,
  onAskAssistant,
  onDelete,
  onSaveDrawing,
}) => {
  const [activeId, setActiveId] = useState<number | null>(initialMessageId);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [reactionPopoverOpen, setReactionPopoverOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [annotationOpen, setAnnotationOpen] = useState(false);

  const [urlMap, setUrlMap] = useState<Record<number, string>>({});
  const [loadingMap, setLoadingMap] = useState<Record<number, boolean>>({});
  const [errorMap, setErrorMap] = useState<Record<number, false | 'unavailable' | 'transient'>>({});
  const [naturalSizes, setNaturalSizes] = useState<Record<number, { w: number; h: number }>>({});

  const fetchedObjectUrlsRef = useRef<Map<number, string>>(new Map());
  const inFlightRef = useRef<Set<number>>(new Set());
  const loaderRef = useRef(loadImageUrl);
  loaderRef.current = loadImageUrl;

  const viewportRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const filmstripRef = useRef<HTMLDivElement>(null);
  const thumbRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const reactionContainerRef = useRef<HTMLDivElement>(null);
  const moreMenuContainerRef = useRef<HTMLDivElement>(null);
  const toastTimerRef = useRef<number | null>(null);
  const pointerStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originPanX: number;
    originPanY: number;
    mode: 'pan' | 'swipe';
  } | null>(null);
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStateRef = useRef<{ startDist: number; startZoom: number } | null>(null);
  const hadPinchRef = useRef(false);
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 1800);
  }, []);

  useEffect(() => () => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
  }, []);

  // Sync activeId when lightbox opens or items update
  useEffect(() => {
    if (!open) return;
    if (initialMessageId !== null && items.some((item) => item.id === initialMessageId)) {
      setActiveId(initialMessageId);
    } else if (items.length > 0) {
      setActiveId(items[items.length - 1].id);
    } else {
      setActiveId(null);
    }
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setReactionPopoverOpen(false);
    setMoreMenuOpen(false);
  }, [open, initialMessageId]); // intentionally omit items so reactions updating doesn't reset zoom/selection

  // If the current active image gets deleted/removed while open, jump gracefully or close
  useEffect(() => {
    if (!open) return;
    if (!items.length) {
      onClose();
      return;
    }
    if (activeId !== null && !items.some((item) => item.id === activeId)) {
      setActiveId(items[items.length - 1].id);
      setZoom(1);
      setPan({ x: 0, y: 0 });
    }
  }, [open, items, activeId, onClose]);

  // Revoke object URLs created inside lightbox session when closing/unmounting
  useEffect(() => {
    if (open) return;
    for (const url of fetchedObjectUrlsRef.current.values()) {
      URL.revokeObjectURL(url);
    }
    fetchedObjectUrlsRef.current.clear();
    inFlightRef.current.clear();
    setUrlMap({});
    setLoadingMap({});
    setErrorMap({});
  }, [open]);

  const activeIndex = useMemo(() => {
    if (activeId === null) return items.length ? items.length - 1 : -1;
    const found = items.findIndex((item) => item.id === activeId);
    return found >= 0 ? found : (items.length ? items.length - 1 : -1);
  }, [items, activeId]);

  const activeItem = activeIndex >= 0 ? items[activeIndex] : null;
  const activeUrl = activeItem ? (activeItem.imagePreviewUrl || urlMap[activeItem.id] || '') : '';
  const activeLoading = activeItem ? Boolean(loadingMap[activeItem.id] && !activeUrl) : false;
  const activeErrorState = activeItem && !activeUrl ? (errorMap[activeItem.id] || false) : false;

  const ensureLoaded = useCallback(async (item: MediaLightboxItem, forceRetry = false) => {
    if (item.imagePreviewUrl) {
      setUrlMap((prev) => (prev[item.id] === item.imagePreviewUrl ? prev : { ...prev, [item.id]: item.imagePreviewUrl! }));
      return;
    }
    if (!forceRetry && (fetchedObjectUrlsRef.current.has(item.id) || inFlightRef.current.has(item.id))) {
      return;
    }
    inFlightRef.current.add(item.id);
    setLoadingMap((prev) => ({ ...prev, [item.id]: true }));
    if (forceRetry) {
      setErrorMap((prev) => ({ ...prev, [item.id]: false }));
    }
    try {
      const nextUrl = await loaderRef.current(item.id);
      const existing = fetchedObjectUrlsRef.current.get(item.id);
      if (existing && existing !== nextUrl) {
        URL.revokeObjectURL(existing);
      }
      fetchedObjectUrlsRef.current.set(item.id, nextUrl);
      setUrlMap((prev) => ({ ...prev, [item.id]: nextUrl }));
      setErrorMap((prev) => ({ ...prev, [item.id]: false }));
    } catch (err) {
      const errObj = (err && typeof err === 'object') ? (err as { status?: unknown; code?: unknown }) : {};
      const isUnavailable = errObj.status === 410 || errObj.status === 404 || errObj.code === 'MEDIA_UNAVAILABLE';
      setErrorMap((prev) => ({ ...prev, [item.id]: isUnavailable ? 'unavailable' : 'transient' }));
    } finally {
      inFlightRef.current.delete(item.id);
      setLoadingMap((prev) => ({ ...prev, [item.id]: false }));
    }
  }, []);

  // Prioritize active image + nearby filmstrip images, then load remaining thumbnails in small batches
  useEffect(() => {
    if (!open || !items.length || activeIndex < 0) return;
    let cancelled = false;

    const ordered: MediaLightboxItem[] = [];
    const seen = new Set<number>();
    const pushIdx = (idx: number) => {
      if (idx >= 0 && idx < items.length && !seen.has(items[idx].id)) {
        seen.add(items[idx].id);
        ordered.push(items[idx]);
      }
    };

    pushIdx(activeIndex);
    for (let offset = 1; offset < items.length; offset += 1) {
      pushIdx(activeIndex - offset);
      pushIdx(activeIndex + offset);
    }

    const runQueue = async () => {
      // Load active immediately first
      if (ordered[0]) await ensureLoaded(ordered[0]);
      // Batch remaining thumbnails cleanly
      const rest = ordered.slice(1);
      const concurrency = 4;
      let cursor = 0;
      const worker = async () => {
        while (!cancelled && cursor < rest.length) {
          const item = rest[cursor++];
          if (item) await ensureLoaded(item);
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, rest.length) }, worker));
    };

    void runQueue();
    return () => {
      cancelled = true;
    };
  }, [open, items, activeIndex, ensureLoaded]);

  // Center active thumbnail in filmstrip
  useEffect(() => {
    if (!open || !activeItem) return;
    const el = thumbRefs.current[activeItem.id];
    if (el) {
      el.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
    }
  }, [open, activeItem?.id]);

  const clampPan = useCallback((nextX: number, nextY: number, targetZoom: number) => {
    if (targetZoom <= 1.01) return { x: 0, y: 0 };
    const vp = viewportRef.current?.getBoundingClientRect();
    const st = stageRef.current?.getBoundingClientRect();
    const baseW = st ? st.width / zoom : vp?.width || 600;
    const baseH = st ? st.height / zoom : vp?.height || 400;
    const maxX = Math.max(80, ((baseW * targetZoom) - (vp?.width || baseW) * 0.4) * 0.5);
    const maxY = Math.max(80, ((baseH * targetZoom) - (vp?.height || baseH) * 0.4) * 0.5);
    return {
      x: clamp(nextX, -maxX, maxX),
      y: clamp(nextY, -maxY, maxY),
    };
  }, [zoom]);

  const applyZoom = useCallback((nextZoomRaw: number) => {
    const nextZoom = Math.round(clamp(nextZoomRaw, MIN_ZOOM, MAX_ZOOM) * 100) / 100;
    setZoom(nextZoom);
    if (nextZoom <= 1.01) {
      setPan({ x: 0, y: 0 });
    } else {
      setPan((prev) => clampPan(prev.x, prev.y, nextZoom));
    }
  }, [clampPan]);

  const goToIndex = useCallback((nextIndex: number) => {
    if (nextIndex < 0 || nextIndex >= items.length) return;
    setActiveId(items[nextIndex].id);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setReactionPopoverOpen(false);
    setMoreMenuOpen(false);
  }, [items]);

  // Close popovers when clicking outside
  useEffect(() => {
    if (!reactionPopoverOpen && !moreMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (reactionPopoverOpen && target && !reactionContainerRef.current?.contains(target)) {
        setReactionPopoverOpen(false);
      }
      if (moreMenuOpen && target && !moreMenuContainerRef.current?.contains(target)) {
        setMoreMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [reactionPopoverOpen, moreMenuOpen]);

  // Keyboard shortcuts
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (annotationOpen) return;
        e.preventDefault();
        if (moreMenuOpen) {
          setMoreMenuOpen(false);
          return;
        }
        if (reactionPopoverOpen) {
          setReactionPopoverOpen(false);
          return;
        }
        if (zoom > 1.01) {
          applyZoom(1);
          return;
        }
        onClose();
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (activeIndex > 0) goToIndex(activeIndex - 1);
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (activeIndex >= 0 && activeIndex < items.length - 1) goToIndex(activeIndex + 1);
        return;
      }
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        applyZoom(zoom + ZOOM_STEP);
        return;
      }
      if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        applyZoom(zoom - ZOOM_STEP);
        return;
      }
      if (e.key === '0') {
        e.preventDefault();
        applyZoom(1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, moreMenuOpen, reactionPopoverOpen, annotationOpen, zoom, activeIndex, items.length, applyZoom, goToIndex, onClose]);

  const handleDownload = async () => {
    if (!activeItem || !activeUrl) return;
    try {
      const strokes = activeItem.drawingData?.strokes;
      if (strokes?.length) {
        const pngBlob = await renderImageUrlToPngBlob(activeUrl, strokes);
        const dlUrl = URL.createObjectURL(pngBlob);
        const a = document.createElement('a');
        a.href = dlUrl;
        a.download = `imagem-${activeItem.id}.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(dlUrl), 1500);
      } else {
        const ext = activeItem.imageMimeType === 'image/jpeg'
          ? 'jpg'
          : activeItem.imageMimeType === 'image/webp'
            ? 'webp'
            : 'png';
        const a = document.createElement('a');
        a.href = activeUrl;
        a.download = `imagem-${activeItem.id}.${ext}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
      showToast(translateText('Download iniciado'));
    } catch {
      showToast(translateText('Não foi possível baixar a imagem.'));
    }
  };

  const handleCopyImage = async () => {
    setMoreMenuOpen(false);
    if (!activeItem || !activeUrl) return;
    try {
      if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) {
        throw new Error('unsupported');
      }
      const pngBlob = await renderImageUrlToPngBlob(activeUrl, activeItem.drawingData?.strokes);
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
      showToast(translateText('Imagem copiada'));
    } catch {
      showToast(translateText('Não foi possível copiar a imagem neste navegador.'));
    }
  };

  const handleCopyText = async () => {
    setMoreMenuOpen(false);
    if (!activeItem || isPlaceholderCaption(activeItem.body)) return;
    try {
      await navigator.clipboard.writeText(activeItem.body);
      showToast(translateText('Mensagem copiada'));
    } catch {
      showToast(translateText('Não foi possível copiar o texto.'));
    }
  };

  const handleStageWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!activeUrl) return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.2 : -0.2;
    applyZoom(zoom + delta);
  };

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!activeUrl) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button')) return;

    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointersRef.current.size === 2) {
      const points = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
      pinchStateRef.current = { startDist: Math.max(12, dist), startZoom: zoom };
      hadPinchRef.current = true;
      pointerStateRef.current = null;
      setDragging(false);
      return;
    }

    if (activePointersRef.current.size === 1) {
      hadPinchRef.current = false;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch { /* ignore */ }
      pointerStateRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        originPanX: pan.x,
        originPanY: pan.y,
        mode: zoom > 1.01 ? 'pan' : 'swipe',
      };
      if (zoom > 1.01) setDragging(true);
    }
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointersRef.current.has(e.pointerId)) {
      activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    if (activePointersRef.current.size === 2 && pinchStateRef.current) {
      const points = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
      const ratio = dist / pinchStateRef.current.startDist;
      applyZoom(pinchStateRef.current.startZoom * ratio);
      return;
    }

    const state = pointerStateRef.current;
    if (!state || state.pointerId !== e.pointerId) return;
    if (state.mode === 'pan') {
      const dx = e.clientX - state.startX;
      const dy = e.clientY - state.startY;
      setPan(clampPan(state.originPanX + dx, state.originPanY + dy, zoom));
    }
  };

  const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    activePointersRef.current.delete(e.pointerId);
    if (activePointersRef.current.size < 2) {
      pinchStateRef.current = null;
    }

    const state = pointerStateRef.current;
    if (!state || state.pointerId !== e.pointerId) return;
    pointerStateRef.current = null;
    setDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch { /* ignore */ }

    if (hadPinchRef.current) {
      if (activePointersRef.current.size === 0) hadPinchRef.current = false;
      return;
    }

    const dx = e.clientX - state.startX;
    const dy = e.clientY - state.startY;

    // Touch/pen double-tap to toggle zoom reliably even with touch-action: none
    if (e.pointerType !== 'mouse' && Math.hypot(dx, dy) < 10) {
      const now = Date.now();
      const prevTap = lastTapRef.current;
      if (prevTap && now - prevTap.time < 280 && Math.hypot(e.clientX - prevTap.x, e.clientY - prevTap.y) < 28) {
        lastTapRef.current = null;
        applyZoom(zoom > 1.05 ? 1 : 2);
        return;
      }
      lastTapRef.current = { time: now, x: e.clientX, y: e.clientY };
      return;
    }

    if (state.mode === 'swipe') {
      if (Math.abs(dx) > 65 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        if (dx > 0 && activeIndex > 0) goToIndex(activeIndex - 1);
        else if (dx < 0 && activeIndex < items.length - 1) goToIndex(activeIndex + 1);
      }
    }
  };

  const isOwn = Boolean(activeItem && activeItem.authorUid === currentUserUid);
  const isFavorited = Boolean(activeItem && favoriteIds.includes(activeItem.id));
  const isPinned = Boolean(activeItem && pinnedId === activeItem.id);
  const captionText = activeItem && !isPlaceholderCaption(activeItem.body) ? activeItem.body : '';
  const activeNatSize = activeItem ? (naturalSizes[activeItem.id] || { w: 1000, h: 750 }) : { w: 1000, h: 750 };
  const totalReactionsCount = activeItem?.reactions?.reduce((sum, r) => sum + (r.count || 0), 0) || 0;

  return (
    <>
    <AnimatePresence>
      {open && activeItem && (
        <motion.div
          key="media-gallery-lightbox"
          data-theme-preserve="dark"
          role="dialog"
          aria-modal="true"
          aria-label={translateText('Visualizador de imagens')}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          className="fixed inset-0 z-[120] flex flex-col bg-black text-[#F0F6FC] select-none sm:bg-[#111418]/98 sm:backdrop-blur-sm"
        >
          {/* Top Bar: WhatsApp-style clean header on mobile, full action bar on desktop */}
          <header className="relative z-30 flex min-h-[56px] shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-black/95 px-2 py-2 sm:min-h-[60px] sm:gap-3 sm:bg-[#161B22]/95 sm:px-5">
            {/* Left: Mobile Back Arrow + Desktop Avatar + Author & Timestamp */}
            <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
              <button
                type="button"
                onClick={onClose}
                aria-label={translateText('Voltar')}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white transition hover:bg-white/10 active:bg-white/15 sm:hidden"
              >
                <ArrowLeft size={21} />
              </button>

              <span className="relative hidden h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#263548] text-xs font-semibold text-[#FFAA00] sm:inline-flex">
                {activeItem.authorAvatarUrl ? (
                  <img src={activeItem.authorAvatarUrl} alt="" className="h-full w-full object-cover" />
                ) : (
                  (activeItem.authorName || '?')
                    .trim()
                    .split(/\s+/)
                    .slice(0, 2)
                    .map((part) => part[0])
                    .join('')
                    .toUpperCase() || '?'
                )}
              </span>

              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <p className="truncate text-[15px] font-medium text-white sm:text-sm sm:font-semibold">
                    {isOwn ? translateText('Você') : activeItem.authorName}
                  </p>
                  {items.length > 1 && (
                    <span className="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-medium text-slate-300 tabular-nums">
                      {activeIndex + 1} / {items.length}
                    </span>
                  )}
                </div>
                <p className="truncate text-xs text-slate-300/80 sm:text-[11px] sm:text-slate-400">
                  {formatLightboxDate(activeItem.createdAt)}
                </p>
              </div>
            </div>

            {/* Right Actions */}
            <div className="flex shrink-0 items-center justify-end gap-0.5 sm:gap-1">
              {zoom > 1.01 && (
                <button
                  type="button"
                  onClick={() => applyZoom(1)}
                  title={translateText('Resetar zoom (0)')}
                  className="mr-1 inline-flex items-center gap-1 rounded-full border border-white/15 bg-white/10 px-2.5 py-1 text-[11px] font-semibold text-amber-300 tabular-nums transition hover:bg-white/20"
                >
                  <RotateCcw size={11} />
                  <span>{Math.round(zoom * 100)}%</span>
                </button>
              )}

              {/* Desktop inline controls */}
              <div className="hidden items-center gap-1 sm:flex">
                <button
                  type="button"
                  disabled={zoom <= MIN_ZOOM || !activeUrl}
                  onClick={() => applyZoom(zoom - ZOOM_STEP)}
                  aria-label={translateText('Diminuir zoom')}
                  title={`${translateText('Diminuir zoom')} (-)`}
                  className="flex h-9 w-9 items-center justify-center rounded-full text-slate-200 transition hover:bg-white/10 hover:text-white disabled:opacity-35 disabled:hover:bg-transparent"
                >
                  <ZoomOut size={18} />
                </button>

                <button
                  type="button"
                  disabled={zoom >= MAX_ZOOM || !activeUrl}
                  onClick={() => applyZoom(zoom + ZOOM_STEP)}
                  aria-label={translateText('Aumentar zoom')}
                  title={`${translateText('Aumentar zoom')} (+)`}
                  className="flex h-9 w-9 items-center justify-center rounded-full text-slate-200 transition hover:bg-white/10 hover:text-white disabled:opacity-35 disabled:hover:bg-transparent"
                >
                  <ZoomIn size={18} />
                </button>

                <span className="mx-1 inline-block h-5 w-px bg-white/15" aria-hidden="true" />

                {onLocateMessage && (
                  <button
                    type="button"
                    onClick={() => {
                      const targetId = activeItem.id;
                      onClose();
                      onLocateMessage(targetId);
                    }}
                    aria-label={translateText('Ir para a mensagem')}
                    title={translateText('Ir para a mensagem')}
                    className="flex h-9 w-9 items-center justify-center rounded-full text-slate-200 transition hover:bg-white/10 hover:text-white"
                  >
                    <MessageSquareText size={18} />
                  </button>
                )}

                {onReply && (
                  <button
                    type="button"
                    onClick={() => {
                      const targetId = activeItem.id;
                      onClose();
                      onReply(targetId);
                    }}
                    aria-label={translateText('Responder')}
                    title={translateText('Responder')}
                    className="flex h-9 w-9 items-center justify-center rounded-full text-slate-200 transition hover:bg-white/10 hover:text-white"
                  >
                    <Reply size={18} />
                  </button>
                )}

                {onToggleFavorite && (
                  <button
                    type="button"
                    onClick={() => {
                      onToggleFavorite(activeItem.id);
                      showToast(
                        isFavorited
                          ? translateText('Removida dos favoritos')
                          : translateText('Adicionada aos favoritos'),
                      );
                    }}
                    aria-label={translateText(isFavorited ? 'Remover dos favoritos' : 'Favoritar mensagem')}
                    aria-pressed={isFavorited}
                    title={translateText(isFavorited ? 'Remover dos favoritos' : 'Favoritar mensagem')}
                    className={`flex h-9 w-9 items-center justify-center rounded-full transition hover:bg-white/10 ${
                      isFavorited ? 'text-amber-400' : 'text-slate-200 hover:text-white'
                    }`}
                  >
                    <Star size={18} className={isFavorited ? 'fill-current' : ''} />
                  </button>
                )}

                {onTogglePinned && (
                  <button
                    type="button"
                    onClick={() => {
                      onTogglePinned(activeItem.id);
                      showToast(
                        isPinned
                          ? translateText('Mensagem desafixada')
                          : translateText('Mensagem fixada'),
                      );
                    }}
                    aria-label={translateText(isPinned ? 'Desafixar mensagem' : 'Fixar mensagem')}
                    aria-pressed={isPinned}
                    title={translateText(isPinned ? 'Desafixar mensagem' : 'Fixar mensagem')}
                    className={`flex h-9 w-9 items-center justify-center rounded-full transition hover:bg-white/10 ${
                      isPinned ? 'bg-amber-400/15 text-amber-300' : 'text-slate-200 hover:text-white'
                    }`}
                  >
                    <Pin size={18} />
                  </button>
                )}

                {onToggleReaction && (
                  <div ref={reactionContainerRef} className="relative">
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setReactionPopoverOpen((v) => !v);
                      }}
                      aria-label={translateText('Reagir')}
                      aria-expanded={reactionPopoverOpen}
                      title={translateText('Reagir')}
                      className={`flex h-9 w-9 items-center justify-center rounded-full transition hover:bg-white/10 ${
                        reactionPopoverOpen ? 'bg-white/15 text-amber-300' : 'text-slate-200 hover:text-white'
                      }`}
                    >
                      <Smile size={18} />
                    </button>

                    <AnimatePresence>
                      {reactionPopoverOpen && (
                        <motion.div
                          initial={{ opacity: 0, y: -6, scale: 0.96 }}
                          animate={{ opacity: 1, y: 0, scale: 1 }}
                          exit={{ opacity: 0, y: -4, scale: 0.97 }}
                          transition={{ duration: 0.14 }}
                          className="absolute right-0 top-[calc(100%+8px)] z-50 flex items-center gap-1 rounded-full border border-white/15 bg-[#1F2630] px-2.5 py-1.5 shadow-2xl"
                        >
                          {QUICK_EMOJIS.map((emoji) => {
                            const reacted = Boolean(
                              activeItem.reactions?.some((r) => r.emoji === emoji && r.reactedByMe),
                            );
                            return (
                              <button
                                key={emoji}
                                type="button"
                                onClick={() => {
                                  onToggleReaction(activeItem.id, emoji);
                                  setReactionPopoverOpen(false);
                                }}
                                aria-label={`${translateText('Reagir com')} ${emoji}`}
                                className={`flex h-8 w-8 items-center justify-center rounded-full text-lg transition-transform hover:scale-125 ${
                                  reacted ? 'bg-amber-400/25 ring-1 ring-amber-400/60' : 'hover:bg-white/10'
                                }`}
                              >
                                {emoji}
                              </button>
                            );
                          })}
                          <EmojiPicker
                            dark
                            menuAlign="right"
                            onSelect={(emoji) => {
                              onToggleReaction(activeItem.id, emoji);
                              setReactionPopoverOpen(false);
                            }}
                            buttonClassName="!h-8 !w-8 !rounded-full !border-white/10 !bg-white/5 !text-slate-200 hover:!bg-white/15"
                          />
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                )}
              </div>

              {/* Compact primary actions shared on Mobile & Desktop */}
              {canEditImages && onSaveDrawing && (
                <CommunicationActionButton
                  iconOnly
                  label={translateText('Editar imagem')}
                  onClick={() => setAnnotationOpen(true)}
                  disabled={!activeUrl}
                  className="rounded-full"
                >
                  <PenLine size={18} />
                </CommunicationActionButton>
              )}

              <button
                type="button"
                disabled={!activeUrl}
                onClick={() => void handleDownload()}
                aria-label={translateText('Baixar imagem')}
                title={translateText('Baixar imagem')}
                className="flex h-10 w-10 items-center justify-center rounded-full text-slate-100 transition hover:bg-white/10 hover:text-white disabled:opacity-35 sm:h-9 sm:w-9 sm:text-slate-200"
              >
                <Download size={19} />
              </button>

              {onForward && (
                <button
                  type="button"
                  onClick={() => {
                    const targetId = activeItem.id;
                    onClose();
                    onForward(targetId);
                  }}
                  aria-label={translateText('Encaminhar')}
                  title={translateText('Encaminhar')}
                  className="flex h-10 w-10 items-center justify-center rounded-full text-slate-100 transition hover:bg-white/10 hover:text-white sm:h-9 sm:w-9 sm:text-slate-200"
                >
                  <Forward size={19} />
                </button>
              )}

              {/* Overflow menu (⋮) */}
              <div ref={moreMenuContainerRef} className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setReactionPopoverOpen(false);
                    setMoreMenuOpen((v) => !v);
                  }}
                  aria-label={translateText('Mais opções')}
                  aria-haspopup="menu"
                  aria-expanded={moreMenuOpen}
                  title={translateText('Mais opções')}
                  className={`flex h-10 w-10 items-center justify-center rounded-full transition hover:bg-white/10 sm:h-9 sm:w-9 ${
                    moreMenuOpen ? 'bg-white/15 text-white' : 'text-slate-100 hover:text-white sm:text-slate-200'
                  }`}
                >
                  <MoreVertical size={19} />
                </button>

                <AnimatePresence>
                  {moreMenuOpen && (
                    <motion.div
                      role="menu"
                      initial={{ opacity: 0, y: -6, scale: 0.97 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: -4, scale: 0.98 }}
                      transition={{ duration: 0.13 }}
                      className="absolute right-0 top-[calc(100%+8px)] z-50 w-64 overflow-hidden rounded-2xl border border-white/15 bg-[#1B2026] py-1.5 text-slate-100 shadow-2xl sm:w-60 sm:rounded-xl sm:bg-[#1E252E]"
                    >
                      {/* Mobile-only top actions moved cleanly into overflow */}
                      <div className="sm:hidden">
                        {onToggleFavorite && (
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              onToggleFavorite(activeItem.id);
                              setMoreMenuOpen(false);
                              showToast(
                                isFavorited
                                  ? translateText('Removida dos favoritos')
                                  : translateText('Adicionada aos favoritos'),
                              );
                            }}
                            className="flex min-h-11 w-full items-center gap-3.5 px-4 py-2 text-left text-[13px] font-medium transition hover:bg-white/10"
                          >
                            <Star size={17} className={isFavorited ? 'fill-current text-amber-400' : 'text-slate-400'} />
                            <span>{translateText(isFavorited ? 'Remover dos favoritos' : 'Favoritar mensagem')}</span>
                          </button>
                        )}

                        {onTogglePinned && (
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              onTogglePinned(activeItem.id);
                              setMoreMenuOpen(false);
                              showToast(
                                isPinned
                                  ? translateText('Mensagem desafixada')
                                  : translateText('Mensagem fixada'),
                              );
                            }}
                            className="flex min-h-11 w-full items-center gap-3.5 px-4 py-2 text-left text-[13px] font-medium transition hover:bg-white/10"
                          >
                            <Pin size={17} className={isPinned ? 'text-amber-300' : 'text-slate-400'} />
                            <span>{translateText(isPinned ? 'Desafixar mensagem' : 'Fixar mensagem')}</span>
                          </button>
                        )}

                        {onLocateMessage && (
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              const targetId = activeItem.id;
                              setMoreMenuOpen(false);
                              onClose();
                              onLocateMessage(targetId);
                            }}
                            className="flex min-h-11 w-full items-center gap-3.5 px-4 py-2 text-left text-[13px] font-medium transition hover:bg-white/10"
                          >
                            <MessageSquareText size={17} className="text-slate-400" />
                            <span>{translateText('Ir para a mensagem')}</span>
                          </button>
                        )}

                        {activeUrl && (
                          <div className="flex items-center justify-between px-4 py-2">
                            <span className="text-xs font-medium text-slate-400">{translateText('Zoom')}</span>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={zoom <= MIN_ZOOM}
                                onClick={() => applyZoom(zoom - ZOOM_STEP)}
                                aria-label={translateText('Diminuir zoom')}
                                className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/10 text-slate-100 disabled:opacity-35"
                              >
                                <ZoomOut size={15} />
                              </button>
                              <span className="min-w-[40px] text-center text-xs font-semibold tabular-nums text-slate-200">
                                {Math.round(zoom * 100)}%
                              </span>
                              <button
                                type="button"
                                disabled={zoom >= MAX_ZOOM}
                                onClick={() => applyZoom(zoom + ZOOM_STEP)}
                                aria-label={translateText('Aumentar zoom')}
                                className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/10 text-slate-100 disabled:opacity-35"
                              >
                                <ZoomIn size={15} />
                              </button>
                            </div>
                          </div>
                        )}

                        <div className="my-1 border-t border-white/10" />
                      </div>

                      <button
                        type="button"
                        role="menuitem"
                        disabled={!activeUrl}
                        onClick={() => void handleCopyImage()}
                        className="flex min-h-11 w-full items-center gap-3.5 px-4 py-2 text-left text-[13px] font-medium transition hover:bg-white/10 disabled:opacity-40 sm:min-h-10 sm:gap-3 sm:px-3.5 sm:text-xs"
                      >
                        <Copy size={16} className="text-slate-400 sm:h-[15px] sm:w-[15px]" />
                        <span>{translateText('Copiar imagem')}</span>
                      </button>

                      {captionText && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => void handleCopyText()}
                          className="flex min-h-11 w-full items-center gap-3.5 px-4 py-2 text-left text-[13px] font-medium transition hover:bg-white/10 sm:min-h-10 sm:gap-3 sm:px-3.5 sm:text-xs"
                        >
                          <Copy size={16} className="text-slate-400 sm:h-[15px] sm:w-[15px]" />
                          <span>{translateText('Copiar texto')}</span>
                        </button>
                      )}

                      {onDetails && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            const targetId = activeItem.id;
                            setMoreMenuOpen(false);
                            onClose();
                            onDetails(targetId);
                          }}
                          className="flex min-h-11 w-full items-center gap-3.5 px-4 py-2 text-left text-[13px] font-medium transition hover:bg-white/10 sm:min-h-10 sm:gap-3 sm:px-3.5 sm:text-xs"
                        >
                          <Info size={16} className="text-slate-400 sm:h-[15px] sm:w-[15px]" />
                          <span>{translateText('Dados da mensagem')}</span>
                        </button>
                      )}

                      {onAskAssistant && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            const targetId = activeItem.id;
                            setMoreMenuOpen(false);
                            onClose();
                            onAskAssistant(targetId);
                          }}
                          className="flex min-h-11 w-full items-center gap-3.5 px-4 py-2 text-left text-[13px] font-medium transition hover:bg-white/10 sm:min-h-10 sm:gap-3 sm:px-3.5 sm:text-xs"
                        >
                          <Sparkles size={16} className="text-amber-300 sm:h-[15px] sm:w-[15px]" />
                          <span>{translateText('Perguntar ao Assistente Flash')}</span>
                        </button>
                      )}

                      {canConvert && onConvertToOccurrence && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            const targetId = activeItem.id;
                            setMoreMenuOpen(false);
                            onClose();
                            onConvertToOccurrence(targetId);
                          }}
                          className="flex min-h-11 w-full items-center gap-3.5 px-4 py-2 text-left text-[13px] font-medium text-amber-200 transition hover:bg-white/10 sm:min-h-10 sm:gap-3 sm:px-3.5 sm:text-xs"
                        >
                          <AlertTriangle size={16} className="text-amber-400 sm:h-[15px] sm:w-[15px]" />
                          <span>{translateText('Transformar em ocorrência')}</span>
                        </button>
                      )}

                      {zoom > 1.01 && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            applyZoom(1);
                            setMoreMenuOpen(false);
                          }}
                          className="flex min-h-11 w-full items-center gap-3.5 px-4 py-2 text-left text-[13px] font-medium transition hover:bg-white/10 sm:min-h-10 sm:gap-3 sm:px-3.5 sm:text-xs"
                        >
                          <RotateCcw size={16} className="text-slate-400 sm:h-[15px] sm:w-[15px]" />
                          <span>{translateText('Ajustar à tela (100%)')}</span>
                        </button>
                      )}

                      {isOwn && onDelete && (
                        <>
                          <div className="my-1 border-t border-white/10" />
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              const targetId = activeItem.id;
                              setMoreMenuOpen(false);
                              onClose();
                              onDelete(targetId);
                            }}
                            className="flex min-h-11 w-full items-center gap-3.5 px-4 py-2 text-left text-[13px] font-medium text-rose-400 transition hover:bg-rose-500/15 sm:min-h-10 sm:gap-3 sm:px-3.5 sm:text-xs"
                          >
                            <Trash2 size={16} className="sm:h-[15px] sm:w-[15px]" />
                            <span>{translateText('Apagar para todos')}</span>
                          </button>
                        </>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>

              <button
                type="button"
                onClick={onClose}
                aria-label={translateText('Fechar')}
                title={`${translateText('Fechar')} (Esc)`}
                className="ml-1 hidden h-9 w-9 items-center justify-center rounded-full text-slate-200 transition hover:bg-white/15 hover:text-white sm:flex"
              >
                <X size={20} />
              </button>
            </div>
          </header>

          {/* Status Toast */}
          <AnimatePresence>
            {toast && (
              <motion.div
                role="status"
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                className="pointer-events-none absolute left-1/2 top-16 z-50 -translate-x-1/2 rounded-full border border-white/15 bg-[#222933] px-4 py-1.5 text-xs font-medium text-white shadow-xl sm:top-20"
              >
                {toast}
              </motion.div>
            )}
          </AnimatePresence>

          {/* Center Viewport */}
          <div
            ref={viewportRef}
            onWheel={handleStageWheel}
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) onClose();
            }}
            className="relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden px-0 py-2 sm:px-16 sm:py-3"
          >
            {/* Desktop Previous Arrow */}
            {items.length > 1 && (
              <button
                type="button"
                disabled={activeIndex <= 0}
                onClick={(e) => {
                  e.stopPropagation();
                  goToIndex(activeIndex - 1);
                }}
                aria-label={translateText('Imagem anterior')}
                title={`${translateText('Imagem anterior')} (←)`}
                className="absolute left-5 top-1/2 z-20 hidden h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full border border-white/10 bg-[#222831]/85 text-white shadow-lg transition hover:bg-[#2F3744] disabled:pointer-events-none disabled:opacity-20 sm:flex"
              >
                <ChevronLeft size={22} />
              </button>
            )}

            {/* Desktop Next Arrow */}
            {items.length > 1 && (
              <button
                type="button"
                disabled={activeIndex < 0 || activeIndex >= items.length - 1}
                onClick={(e) => {
                  e.stopPropagation();
                  goToIndex(activeIndex + 1);
                }}
                aria-label={translateText('Próxima imagem')}
                title={`${translateText('Próxima imagem')} (→)`}
                className="absolute right-5 top-1/2 z-20 hidden h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full border border-white/10 bg-[#222831]/85 text-white shadow-lg transition hover:bg-[#2F3744] disabled:pointer-events-none disabled:opacity-20 sm:flex"
              >
                <ChevronRight size={22} />
              </button>
            )}

            {/* Main Stage */}
            <div className="relative flex min-h-0 w-full flex-1 flex-col items-center justify-center gap-3 overflow-hidden">
              {activeLoading ? (
                <div className="flex flex-col items-center gap-2 text-xs text-slate-400">
                  <LoaderCircle className="h-7 w-7 animate-spin text-[#FFAA00]" />
                  <span>{translateText('Carregando imagem…')}</span>
                </div>
              ) : activeErrorState === 'unavailable' ? (
                <div className="inline-flex items-center gap-2 rounded-xl border border-dashed border-white/20 bg-white/5 px-4 py-2.5 text-xs text-slate-300">
                  <ImageOff size={15} />
                  <span>{translateText('Imagem indisponível neste servidor')}</span>
                </div>
              ) : activeErrorState || !activeUrl ? (
                <button
                  type="button"
                  onClick={() => void ensureLoaded(activeItem, true)}
                  className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/10 px-4 py-2.5 text-xs font-medium text-white hover:bg-white/15"
                >
                  <RefreshCw size={14} />
                  <span>{translateText('Recarregar imagem')}</span>
                </button>
              ) : (
                <div
                  ref={stageRef}
                  onPointerDown={handleStagePointerDown}
                  onPointerMove={handleStagePointerMove}
                  onPointerUp={handleStagePointerUp}
                  onPointerCancel={handleStagePointerUp}
                  onDoubleClick={() => applyZoom(zoom > 1.05 ? 1 : 2)}
                  style={{
                    transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
                    transformOrigin: 'center center',
                    touchAction: 'none',
                  }}
                  className={`relative inline-block max-h-full max-w-full rounded-none shadow-2xl sm:rounded-lg ${
                    dragging
                      ? 'cursor-grabbing'
                      : zoom > 1.01
                        ? 'cursor-grab transition-transform duration-100 ease-out'
                        : 'cursor-zoom-in transition-transform duration-150 ease-out'
                  }`}
                >
                  <img
                    src={activeUrl}
                    alt={captionText || translateText('Imagem anexada')}
                    draggable={false}
                    onLoad={(e) => {
                      const img = e.currentTarget;
                      if (img.naturalWidth && img.naturalHeight) {
                        setNaturalSizes((prev) => ({
                          ...prev,
                          [activeItem.id]: { w: img.naturalWidth, h: img.naturalHeight },
                        }));
                      }
                    }}
                    className={`block max-w-full object-contain shadow-2xl sm:max-w-[80vw] sm:rounded-md ${
                      captionText ? 'max-h-[64dvh] sm:max-h-[60dvh]' : 'max-h-[76dvh] sm:max-h-[68dvh]'
                    }`}
                  />
                  <DrawingOverlaySvg
                    drawingData={activeItem.drawingData}
                    aspectWidth={activeNatSize.w}
                    aspectHeight={activeNatSize.h}
                  />

                  {/* Reactions badge overlay on bottom-right corner */}
                  {totalReactionsCount > 0 && zoom <= 1.05 && (
                    <div
                      onPointerDown={(e) => e.stopPropagation()}
                      className="absolute -bottom-3 right-2.5 z-20 flex items-center gap-1 rounded-full border border-[#2D3642] bg-[#1E242C]/95 px-2.5 py-0.5 text-xs shadow-lg"
                    >
                      {activeItem.reactions!.map((reaction) => (
                        <button
                          key={reaction.emoji}
                          type="button"
                          onClick={() => onToggleReaction?.(activeItem.id, reaction.emoji)}
                          title={`${reaction.emoji} (${reaction.count})`}
                          className={`inline-flex items-center gap-0.5 rounded-full px-0.5 transition hover:scale-110 ${
                            reaction.reactedByMe ? 'text-amber-300' : 'text-slate-100'
                          }`}
                        >
                          <span>{reaction.emoji}</span>
                        </button>
                      ))}
                      <span className="ml-0.5 text-[11px] font-medium text-slate-300 tabular-nums">
                        {totalReactionsCount}
                      </span>
                    </div>
                  )}
                </div>
              )}

              {/* Caption below image */}
              {captionText && zoom <= 1.05 && (
                <div className="max-h-24 w-full max-w-2xl overflow-y-auto px-4 pt-1 text-center">
                  <p className="whitespace-pre-wrap break-words text-sm leading-5 text-slate-100">
                    {captionText}
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Mobile Bottom WhatsApp-style Reply & Quick Reaction Bar */}
          <div className="relative z-20 flex shrink-0 items-center gap-2 bg-black/95 px-3 pt-2 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:hidden">
            {onReply ? (
              <button
                type="button"
                onClick={() => {
                  const targetId = activeItem.id;
                  onClose();
                  onReply(targetId);
                }}
                className="flex h-11 min-w-0 flex-1 items-center rounded-full bg-[#1E2429] px-4 text-left text-[15px] text-slate-300 transition active:bg-[#2A3239]"
              >
                <span className="truncate">{translateText('Responder')}</span>
              </button>
            ) : (
              <div className="flex-1 px-1 text-xs font-medium text-slate-400 tabular-nums">
                {items.length > 1 ? `${activeIndex + 1} / ${items.length}` : ''}
              </div>
            )}

            {onToggleReaction && (
              <div className="flex shrink-0 items-center gap-1.5 rounded-full bg-[#1E2429] p-1">
                {MOBILE_QUICK_EMOJIS.map((emoji) => {
                  const reacted = Boolean(
                    activeItem.reactions?.some((r) => r.emoji === emoji && r.reactedByMe),
                  );
                  return (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => onToggleReaction(activeItem.id, emoji)}
                      aria-label={`${translateText('Reagir com')} ${emoji}`}
                      aria-pressed={reacted}
                      className={`flex h-9 w-9 items-center justify-center rounded-full text-xl transition active:scale-110 ${
                        reacted ? 'bg-amber-400/25 ring-1 ring-amber-400/60' : 'hover:bg-white/10'
                      }`}
                    >
                      <span>{emoji}</span>
                    </button>
                  );
                })}
                <EmojiPicker
                  dark
                  menuAlign="right"
                  label={translateText('Reagir')}
                  icon={<SmilePlus size={19} />}
                  onSelect={(emoji) => onToggleReaction(activeItem.id, emoji)}
                  buttonClassName="!h-9 !w-9 !rounded-full !border-0 !bg-transparent !text-slate-200 hover:!bg-white/10 hover:!text-white active:scale-105"
                />
              </div>
            )}
          </div>

          {/* Desktop Bottom Filmstrip Thumbnails */}
          {items.length > 0 && (
            <footer className="relative z-20 hidden h-[86px] shrink-0 items-center border-t border-white/10 bg-[#141920]/95 px-3 py-2 sm:flex">
              <div
                ref={filmstripRef}
                onWheel={(e) => {
                  if (filmstripRef.current && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                    filmstripRef.current.scrollLeft += e.deltaY;
                  }
                }}
                className="mx-auto flex max-w-full items-center gap-2 overflow-x-auto px-2 py-1"
              >
                {items.map((item, idx) => {
                  const thumbUrl = item.imagePreviewUrl || urlMap[item.id] || '';
                  const isSelected = item.id === activeItem.id;
                  return (
                    <button
                      key={item.id}
                      ref={(el) => {
                        thumbRefs.current[item.id] = el;
                      }}
                      type="button"
                      onClick={() => goToIndex(idx)}
                      aria-label={`${translateText('Imagem')} ${idx + 1}`}
                      aria-current={isSelected ? 'true' : undefined}
                      className={`relative h-14 w-14 shrink-0 overflow-hidden rounded-lg border-2 bg-[#1D242E] transition ${
                        isSelected
                          ? 'scale-105 border-[#FFAA00] ring-2 ring-[#FFAA00]/40'
                          : 'border-white/15 opacity-65 hover:border-white/40 hover:opacity-100'
                      }`}
                    >
                      {thumbUrl ? (
                        <img
                          src={thumbUrl}
                          alt=""
                          draggable={false}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <span className="flex h-full w-full items-center justify-center text-slate-500">
                          <LoaderCircle size={14} className="animate-spin" />
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </footer>
          )}
        </motion.div>
      )}
    </AnimatePresence>
    <ImageAnnotationModal
      open={annotationOpen && Boolean(activeItem && activeUrl)}
      imageUrl={activeUrl}
      initialDrawing={activeItem?.drawingData}
      title={translateText('Editar imagem da conversa')}
      onClose={() => setAnnotationOpen(false)}
      onSave={activeItem && onSaveDrawing
        ? (drawingData) => onSaveDrawing(activeItem.id, drawingData)
        : undefined}
    />
    </>
  );
};
