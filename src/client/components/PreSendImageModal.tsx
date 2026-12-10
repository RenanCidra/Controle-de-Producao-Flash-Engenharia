import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ChevronDown,
  Crop,
  Eraser,
  Highlighter,
  LoaderCircle,
  PenLine,
  Plus,
  Redo2,
  RotateCw,
  Ruler,
  Shapes,
  Type,
  Undo2,
  X,
} from 'lucide-react';
import { translateText } from '../i18n/index.ts';
import { DrawingOverlaySvg } from './DrawingOverlaySvg.tsx';
import { EmojiPicker } from './EmojiPicker.tsx';
import { ImageCropOverlay } from './ImageCropOverlay.tsx';
import {
  EraserPopover,
  HighlighterConfigPopover,
  PEN_COLOR_PALETTE,
  PenConfigPopover,
  type ShapeSubTool,
  ShapesSubbar,
} from './ImageEditorPopovers.tsx';
import {
  ImageEditorRuler,
  type RulerEdgeLock,
  type RulerState,
  detectRulerEdgeSnap,
  projectPointToRulerEdge,
} from './ImageEditorRuler.tsx';
import { SendPlaneIcon } from './SendPlaneIcon.tsx';
import {
  type CropRect,
  type EditorPoint,
  type EditorStroke,
  type EditorStrokeTool,
  type ImageRotation,
  normalizeImageFilesForUpload,
  remapStrokesForCrop,
  renderCroppedImageFile,
  renderEditedImageFile,
  renderRotatedPreviewUrl,
  rotateStrokesCw90,
  strokeHitsPoint,
} from '../lib/image-editor.ts';

export interface PreparedImageUpload {
  file: File;
  caption?: string;
}

interface PreSendImageModalProps {
  open: boolean;
  files: File[];
  initialCaption?: string;
  recipientLabel?: string;
  contained?: boolean;
  onClose: () => void;
  onSend: (items: PreparedImageUpload[]) => Promise<void>;
}

interface EditorSnapshot {
  file: File;
  previewUrl: string;
  rotationDeg: ImageRotation;
  strokes: EditorStroke[];
}

interface QueuedImageItem extends EditorSnapshot {
  id: string;
  undoStack: EditorSnapshot[];
  redoStack: EditorSnapshot[];
  caption: string;
}

type EditorMode = 'pen' | 'highlighter' | 'eraser' | 'shapes' | 'text' | 'crop' | null;
type ToolbarPopover = 'pen' | 'highlighter' | 'eraser' | 'text' | null;

const SUPPORTED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);
const MAX_QUEUE_ITEMS = 8;
const MAX_HISTORY_STEPS = 25;
const DEFAULT_CROP_RECT: CropRect = { x: 0.08, y: 0.08, w: 0.84, h: 0.84 };

function collectItemUrls(item: QueuedImageItem): Set<string> {
  const urls = new Set<string>();
  if (item.previewUrl) urls.add(item.previewUrl);
  for (const snap of item.undoStack) {
    if (snap.previewUrl) urls.add(snap.previewUrl);
  }
  for (const snap of item.redoStack) {
    if (snap.previewUrl) urls.add(snap.previewUrl);
  }
  return urls;
}

function revokeItemUrls(item: QueuedImageItem) {
  for (const url of collectItemUrls(item)) {
    URL.revokeObjectURL(url);
  }
}

export const PreSendImageModal: React.FC<PreSendImageModalProps> = ({
  open,
  files,
  initialCaption = '',
  recipientLabel,
  contained = false,
  onClose,
  onSend,
}) => {
  const [items, setItems] = useState<QueuedImageItem[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);

  // Active editor mode & sub-options
  const [activeMode, setActiveMode] = useState<EditorMode>(null);
  const [openPopover, setOpenPopover] = useState<ToolbarPopover>(null);
  const [shapesDropdown, setShapesDropdown] = useState<'emoji' | 'fill' | 'outline' | null>(null);

  // Per-tool persistent configuration (Windows Snipping Tool style)
  const [penColor, setPenColor] = useState('#EF4444');
  const [penWidth, setPenWidth] = useState<number>(0.005);
  const [highlighterColor, setHighlighterColor] = useState('#FDE047');
  const [highlighterWidth, setHighlighterWidth] = useState<number>(0.032);
  const [shapeTool, setShapeTool] = useState<ShapeSubTool>('arrow');
  const [emojiStamp, setEmojiStamp] = useState('👍');
  const [shapeFillColor, setShapeFillColor] = useState<string>('transparent');
  const [shapeOutlineColor, setShapeOutlineColor] = useState<string>('#EF4444');
  const [shapeOutlineWidth, setShapeOutlineWidth] = useState<number>(0.005);
  const [textColor, setTextColor] = useState('#EF4444');

  // Interactive canvas state
  const [draftStroke, setDraftStroke] = useState<EditorStroke | null>(null);
  const [textDraftPoint, setTextDraftPoint] = useState<EditorPoint | null>(null);
  const [textInput, setTextInput] = useState('');
  const [cropRect, setCropRect] = useState<CropRect>(DEFAULT_CROP_RECT);

  // Stage sizing & ruler state
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({ w: 1000, h: 750 });
  const [stageBounds, setStageBounds] = useState<{ w: number; h: number } | null>(null);
  const [stagePixelSize, setStagePixelSize] = useState<{ w: number; h: number }>({ w: 600, h: 450 });
  const [rulerOpen, setRulerOpen] = useState(false);
  const [rulerState, setRulerState] = useState<RulerState>({ cxNorm: 0.5, cyNorm: 0.5, angleDeg: 45 });
  const [snappedEdge, setSnappedEdge] = useState<'top' | 'bottom' | null>(null);

  // Lifecycle state
  const [sending, setSending] = useState(false);
  const [transformBusy, setTransformBusy] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [error, setError] = useState('');

  const stageBoxRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const addMoreInputRef = useRef<HTMLInputElement>(null);
  const captionInputRef = useRef<HTMLInputElement>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const rulerEdgeLockRef = useRef<RulerEdgeLock | null>(null);
  const eraserSessionRef = useRef<{ preSnapshot: EditorSnapshot; erasedAny: boolean } | null>(null);
  const seenInputFilesRef = useRef<Set<File>>(new Set());
  const wasOpenRef = useRef(false);
  const openRef = useRef(open);
  openRef.current = open;
  const itemsRef = useRef<QueuedImageItem[]>([]);
  itemsRef.current = items;

  const revokeAll = (list: QueuedImageItem[]) => {
    const unique = new Set<string>();
    for (const item of list) {
      for (const u of collectItemUrls(item)) unique.add(u);
    }
    for (const url of unique) {
      URL.revokeObjectURL(url);
    }
  };

  useEffect(() => {
    return () => {
      revokeAll(itemsRef.current);
      seenInputFilesRef.current.clear();
    };
  }, []);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      setConfirmDiscardOpen(false);
      setDraftStroke(null);
      setTextDraftPoint(null);
      setTextInput('');
      setActiveMode(null);
      setOpenPopover(null);
      setShapesDropdown(null);
      setRulerOpen(false);
      setSnappedEdge(null);
      rulerEdgeLockRef.current = null;
      eraserSessionRef.current = null;
      setError('');
      setSending(false);
      return;
    }

    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      seenInputFilesRef.current = new Set(files);
      const validFiles = files.filter((f) => SUPPORTED_IMAGE_TYPES.has(f.type)).slice(0, MAX_QUEUE_ITEMS);
      const nextItems: QueuedImageItem[] = validFiles.map((file, idx) => ({
        id: `pre-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        file,
        previewUrl: URL.createObjectURL(file),
        rotationDeg: 0,
        strokes: [],
        undoStack: [],
        redoStack: [],
        caption: idx === 0 ? initialCaption : '',
      }));

      setItems(nextItems);
      setActiveIndex(0);
      setActiveMode(null);
      setOpenPopover(null);
      setShapesDropdown(null);
      setRulerOpen(false);
      setRulerState({ cxNorm: 0.5, cyNorm: 0.5, angleDeg: 45 });
      setSnappedEdge(null);
      rulerEdgeLockRef.current = null;
      eraserSessionRef.current = null;
      setDraftStroke(null);
      setTextDraftPoint(null);
      setTextInput('');
      setError(
        validFiles.length < files.length
          ? translateText('Alguns arquivos não suportados foram ignorados. Use PNG, JPEG ou WebP.')
          : '',
      );
      window.setTimeout(() => captionInputRef.current?.focus(), 60);
      return;
    }

    const unseenFiles = files.filter((f) => !seenInputFilesRef.current.has(f));
    if (!unseenFiles.length) return;
    for (const file of unseenFiles) {
      seenInputFilesRef.current.add(file);
    }

    const remainingSlots = Math.max(0, MAX_QUEUE_ITEMS - itemsRef.current.length);
    if (remainingSlots === 0) {
      setError(translateText('Limite de 8 imagens por envio atingido.'));
      return;
    }

    const validAdditions = unseenFiles.filter((f) => SUPPORTED_IMAGE_TYPES.has(f.type)).slice(0, remainingSlots);
    if (!validAdditions.length) {
      setError(translateText('Alguns arquivos não suportados foram ignorados. Use PNG, JPEG ou WebP.'));
      return;
    }

    const additions: QueuedImageItem[] = validAdditions.map((file, idx) => ({
      id: `pre-${Date.now()}-paste-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      file,
      previewUrl: URL.createObjectURL(file),
      rotationDeg: 0,
      strokes: [],
      undoStack: [],
      redoStack: [],
      caption: '',
    }));

    const firstAddedIndex = itemsRef.current.length;
    setItems((prev) => [...prev, ...additions]);
    setActiveIndex(firstAddedIndex);
    setDraftStroke(null);
    setTextDraftPoint(null);
    setError(
      unseenFiles.length > validAdditions.length &&
        validAdditions.length === remainingSlots &&
        itemsRef.current.length + validAdditions.length >= MAX_QUEUE_ITEMS
        ? translateText('Limite de 8 imagens por envio atingido.')
        : validAdditions.length < Math.min(unseenFiles.length, remainingSlots)
          ? translateText('Alguns arquivos não suportados foram ignorados. Use PNG, JPEG ou WebP.')
          : '',
    );
  }, [open, files, initialCaption]);

  useEffect(() => {
    const el = stageBoxRef.current;
    if (!open || !el) return;

    const updateBounds = () => {
      const w = Math.floor(el.clientWidth);
      const h = Math.floor(el.clientHeight);
      if (w > 0 && h > 0) {
        setStageBounds((prev) => (prev && prev.w === w && prev.h === h ? prev : { w, h }));
      }
    };

    updateBounds();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateBounds);
    observer.observe(el);
    return () => observer.disconnect();
  }, [open, activeMode, items.length]);

  useEffect(() => {
    const el = stageRef.current;
    if (!open || !el) return;

    const updateStageSize = () => {
      const w = Math.floor(el.clientWidth);
      const h = Math.floor(el.clientHeight);
      if (w > 0 && h > 0) {
        setStagePixelSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
      }
    };

    updateStageSize();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateStageSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, [open, activeIndex, items.length, stageBounds]);

  // Close open popovers on outside click
  useEffect(() => {
    if (!openPopover && !shapesDropdown) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest('[data-presend-popover], [data-presend-popover-trigger], [data-presend-subtoolbar]')
      ) {
        return;
      }
      setOpenPopover(null);
      setShapesDropdown(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [openPopover, shapesDropdown]);

  const safeIndex = items.length ? Math.min(activeIndex, items.length - 1) : 0;
  const activeItem = items[safeIndex];

  const updateActiveItem = (updater: (item: QueuedImageItem) => QueuedImageItem) => {
    setItems((prev) => prev.map((item, idx) => (idx === safeIndex ? updater(item) : item)));
  };

  const toSnapshot = (item: QueuedImageItem): EditorSnapshot => ({
    file: item.file,
    previewUrl: item.previewUrl,
    rotationDeg: item.rotationDeg,
    strokes: item.strokes,
  });

  const handleUndo = () => {
    if (!activeItem?.undoStack.length || sending || transformBusy) return;
    setDraftStroke(null);
    setTextDraftPoint(null);
    updateActiveItem((item) => {
      const prevSnap = item.undoStack[item.undoStack.length - 1];
      if (!prevSnap) return item;
      const currentSnap = toSnapshot(item);
      return {
        ...item,
        file: prevSnap.file,
        previewUrl: prevSnap.previewUrl,
        rotationDeg: prevSnap.rotationDeg,
        strokes: prevSnap.strokes,
        undoStack: item.undoStack.slice(0, -1),
        redoStack: [...item.redoStack, currentSnap].slice(-MAX_HISTORY_STEPS),
      };
    });
  };

  const handleRedo = () => {
    if (!activeItem?.redoStack.length || sending || transformBusy) return;
    setDraftStroke(null);
    setTextDraftPoint(null);
    updateActiveItem((item) => {
      const nextSnap = item.redoStack[item.redoStack.length - 1];
      if (!nextSnap) return item;
      const currentSnap = toSnapshot(item);
      return {
        ...item,
        file: nextSnap.file,
        previewUrl: nextSnap.previewUrl,
        rotationDeg: nextSnap.rotationDeg,
        strokes: nextSnap.strokes,
        undoStack: [...item.undoStack, currentSnap].slice(-MAX_HISTORY_STEPS),
        redoStack: item.redoStack.slice(0, -1),
      };
    });
  };

  const toggleRuler = () => {
    if (sending || transformBusy || activeMode === 'crop') return;
    setOpenPopover(null);
    setShapesDropdown(null);
    setRulerOpen((prev) => {
      const next = !prev;
      if (next) {
        setTextDraftPoint(null);
        setActiveMode((curr) => {
          if (curr === 'pen' || curr === 'highlighter') return curr;
          if (curr === 'shapes' && (shapeTool === 'line' || shapeTool === 'arrow')) return curr;
          return 'pen';
        });
      } else {
        rulerEdgeLockRef.current = null;
        setSnappedEdge(null);
      }
      return next;
    });
  };

  const handleApplyCrop = async () => {
    if (!activeItem || transformBusy || sending) return;
    setTransformBusy(true);
    setError('');
    try {
      const croppedFile = await renderCroppedImageFile(activeItem.file, activeItem.rotationDeg, cropRect);
      const croppedPreviewUrl = URL.createObjectURL(croppedFile);
      const remappedStrokes = remapStrokesForCrop(activeItem.strokes, cropRect);
      const targetId = activeItem.id;
      setItems((prev) =>
        prev.map((item) => {
          if (item.id !== targetId) return item;
          const prevSnap = toSnapshot(item);
          return {
            ...item,
            file: croppedFile,
            previewUrl: croppedPreviewUrl,
            rotationDeg: 0,
            strokes: remappedStrokes,
            undoStack: [...item.undoStack, prevSnap].slice(-MAX_HISTORY_STEPS),
            redoStack: [],
          };
        }),
      );
      setActiveMode(null);
      setCropRect(DEFAULT_CROP_RECT);
    } catch {
      setError(translateText('Não foi possível recortar a imagem.'));
    } finally {
      setTransformBusy(false);
    }
  };

  // Global keyboard shortcuts inside preview modal
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const inTextInput = Boolean(
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable),
      );

      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'r') {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        if (!sending && !transformBusy && !confirmDiscardOpen && activeMode !== 'crop') {
          toggleRuler();
        }
        return;
      }

      if (!inTextInput && (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        event.stopPropagation();
        if (event.shiftKey) handleRedo();
        else handleUndo();
        return;
      }

      if (!inTextInput && (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        event.stopPropagation();
        handleRedo();
        return;
      }

      if (activeMode === 'crop' && event.key === 'Enter' && !inTextInput && !confirmDiscardOpen) {
        event.preventDefault();
        event.stopPropagation();
        void handleApplyCrop();
        return;
      }

      if (
        rulerOpen &&
        !confirmDiscardOpen &&
        !sending &&
        event.altKey &&
        (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
      ) {
        event.preventDefault();
        event.stopPropagation();
        const step = event.shiftKey ? 1 : 5;
        const dir = event.key === 'ArrowRight' ? 1 : -1;
        setRulerState((prev) => ({ ...prev, angleDeg: Math.round(prev.angleDeg + dir * step) }));
        return;
      }

      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (sending) return;
      if (confirmDiscardOpen) {
        setConfirmDiscardOpen(false);
      } else if (openPopover || shapesDropdown) {
        setOpenPopover(null);
        setShapesDropdown(null);
      } else if (textDraftPoint) {
        setTextDraftPoint(null);
      } else if (activeMode) {
        setActiveMode(null);
      } else if (rulerOpen) {
        rulerEdgeLockRef.current = null;
        setSnappedEdge(null);
        setRulerOpen(false);
      } else {
        setConfirmDiscardOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const handleExitAnimationComplete = () => {
    if (!openRef.current && itemsRef.current.length) {
      revokeAll(itemsRef.current);
      seenInputFilesRef.current.clear();
      setItems([]);
    }
  };

  const requestClose = () => {
    if (sending || transformBusy) return;
    setConfirmDiscardOpen(true);
  };

  const getNormalizedPoint = (clientX: number, clientY: number): EditorPoint => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0.5, y: 0.5 };
    const x = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
    return {
      x: Math.round(x * 10000) / 10000,
      y: Math.round(y * 10000) / 10000,
    };
  };

  const toNormalizedFromLocal = (localX: number, localY: number, rect: DOMRect): EditorPoint => {
    const x = Math.min(1, Math.max(0, localX / rect.width));
    const y = Math.min(1, Math.max(0, localY / rect.height));
    return {
      x: Math.round(x * 10000) / 10000,
      y: Math.round(y * 10000) / 10000,
    };
  };

  const resolveDrawingStrokeTool = (): EditorStrokeTool | null => {
    if (activeMode === 'pen') return 'pen';
    if (activeMode === 'highlighter') return 'highlighter';
    if (activeMode === 'text') return 'text';
    if (activeMode === 'shapes') return shapeTool;
    return null;
  };

  const eraseStrokesAtPoint = (pt: EditorPoint) => {
    if (!activeItem) return;
    const aspectRatio = stagePixelSize.h > 0 ? stagePixelSize.w / stagePixelSize.h : 1;
    const hitExists = activeItem.strokes.some((s) => strokeHitsPoint(s, pt, aspectRatio));
    if (!hitExists) return;

    if (eraserSessionRef.current) {
      eraserSessionRef.current.erasedAny = true;
    }
    updateActiveItem((item) => ({
      ...item,
      strokes: item.strokes.filter((s) => !strokeHitsPoint(s, pt, aspectRatio)),
    }));
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!activeMode || activeMode === 'crop' || sending || transformBusy || !activeItem) return;
    if (event.button !== 0 && event.pointerType === 'mouse') return;

    // Close open tool config popovers when starting to interact with canvas
    setOpenPopover(null);
    setShapesDropdown(null);

    let pt = getNormalizedPoint(event.clientX, event.clientY);

    if (activeMode === 'eraser') {
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      activePointerIdRef.current = event.pointerId;
      eraserSessionRef.current = { preSnapshot: toSnapshot(activeItem), erasedAny: false };
      eraseStrokesAtPoint(pt);
      return;
    }

    const strokeTool = resolveDrawingStrokeTool();
    if (!strokeTool) return;

    if (strokeTool === 'text') {
      event.preventDefault();
      setTextDraftPoint(pt);
      setTextInput('');
      return;
    }

    if (strokeTool === 'emoji') {
      event.preventDefault();
      const newEmoji: EditorStroke = {
        id: `em-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        tool: 'emoji',
        color: '#FFFFFF',
        width: 0.075,
        start: pt,
        text: emojiStamp,
      };
      updateActiveItem((item) => ({
        ...item,
        undoStack: [...item.undoStack, toSnapshot(item)].slice(-MAX_HISTORY_STEPS),
        strokes: [...item.strokes.slice(-149), newEmoji],
        redoStack: [],
      }));
      return;
    }

    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    activePointerIdRef.current = event.pointerId;
    const id = `ed-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    const activeColor =
      strokeTool === 'pen'
        ? penColor
        : strokeTool === 'highlighter'
          ? highlighterColor
          : shapeOutlineColor;
    const activeWidth =
      strokeTool === 'pen'
        ? penWidth
        : strokeTool === 'highlighter'
          ? highlighterWidth
          : shapeOutlineWidth;

    rulerEdgeLockRef.current = null;
    setSnappedEdge(null);

    const rulerSupportsTool =
      strokeTool === 'pen' || strokeTool === 'highlighter' || strokeTool === 'line' || strokeTool === 'arrow';
    if (rulerOpen && rulerSupportsTool && stageRef.current) {
      const rect = stageRef.current.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const localX = event.clientX - rect.left;
        const localY = event.clientY - rect.top;
        const strokeRadiusPx = Math.max(2, activeWidth * Math.min(rect.width, rect.height)) / 2;
        const lock = detectRulerEdgeSnap(rulerState, rect.width, rect.height, localX, localY, strokeRadiusPx);
        if (lock) {
          rulerEdgeLockRef.current = lock;
          setSnappedEdge(lock.edge);
          const projected = projectPointToRulerEdge(lock, localX, localY);
          pt = toNormalizedFromLocal(projected.x, projected.y, rect);
        }
      }
    }

    if (strokeTool === 'pen' || strokeTool === 'highlighter') {
      setDraftStroke({
        id,
        tool: strokeTool,
        color: activeColor,
        width: activeWidth,
        opacity: strokeTool === 'highlighter' ? 0.42 : undefined,
        points: [pt],
      });
    } else if (strokeTool === 'rect' || strokeTool === 'circle') {
      const safeOutline =
        shapeOutlineColor === 'transparent' && shapeFillColor === 'transparent' ? '#EF4444' : shapeOutlineColor;
      setDraftStroke({
        id,
        tool: strokeTool,
        color: safeOutline,
        fillColor: shapeFillColor !== 'transparent' ? shapeFillColor : undefined,
        width: activeWidth,
        start: pt,
        end: pt,
      });
    } else {
      setDraftStroke({
        id,
        tool: strokeTool,
        color: activeColor === 'transparent' ? '#EF4444' : activeColor,
        width: activeWidth,
        start: pt,
        end: pt,
      });
    }
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== event.pointerId) return;

    if (activeMode === 'eraser') {
      event.preventDefault();
      eraseStrokesAtPoint(getNormalizedPoint(event.clientX, event.clientY));
      return;
    }

    if (!draftStroke) return;
    event.preventDefault();

    const lock = rulerEdgeLockRef.current;
    if (lock && stageRef.current) {
      const rect = stageRef.current.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const projected = projectPointToRulerEdge(lock, event.clientX - rect.left, event.clientY - rect.top);
        const snappedPt = toNormalizedFromLocal(projected.x, projected.y, rect);
        if (draftStroke.tool === 'pen' || draftStroke.tool === 'highlighter') {
          const origin = draftStroke.points?.[0] || snappedPt;
          setDraftStroke({ ...draftStroke, points: [origin, snappedPt] });
        } else {
          setDraftStroke({ ...draftStroke, end: snappedPt });
        }
        return;
      }
    }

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
    if (activePointerIdRef.current !== event.pointerId) return;
    activePointerIdRef.current = null;
    const wasRulerLocked = Boolean(rulerEdgeLockRef.current);
    rulerEdgeLockRef.current = null;
    setSnappedEdge(null);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch { /* Pointer capture may already be released */ }

    if (activeMode === 'eraser') {
      const session = eraserSessionRef.current;
      eraserSessionRef.current = null;
      if (session?.erasedAny) {
        updateActiveItem((item) => ({
          ...item,
          undoStack: [...item.undoStack, session.preSnapshot].slice(-MAX_HISTORY_STEPS),
          redoStack: [],
        }));
      }
      return;
    }

    if (!draftStroke) return;
    const finalStroke = draftStroke;
    setDraftStroke(null);

    if (
      wasRulerLocked &&
      (finalStroke.tool === 'pen' || finalStroke.tool === 'highlighter') &&
      finalStroke.points?.length === 2
    ) {
      const [p0, p1] = finalStroke.points;
      if (Math.hypot(p1.x - p0.x, p1.y - p0.y) < 0.003) {
        finalStroke.points = [p0];
      }
    }

    if (
      finalStroke.tool === 'line' ||
      finalStroke.tool === 'arrow' ||
      finalStroke.tool === 'circle' ||
      finalStroke.tool === 'rect'
    ) {
      const dx = (finalStroke.end?.x || 0) - (finalStroke.start?.x || 0);
      const dy = (finalStroke.end?.y || 0) - (finalStroke.start?.y || 0);
      if (Math.hypot(dx, dy) < 0.01) return;
    }

    updateActiveItem((item) => ({
      ...item,
      undoStack: [...item.undoStack, toSnapshot(item)].slice(-MAX_HISTORY_STEPS),
      strokes: [...item.strokes.slice(-149), finalStroke],
      redoStack: [],
    }));
  };

  const handleConfirmText = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = textInput.trim();
    if (!trimmed || !textDraftPoint) return;
    const newStroke: EditorStroke = {
      id: `tx-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      tool: 'text',
      color: textColor,
      width: 0.005,
      start: textDraftPoint,
      text: trimmed.slice(0, 180),
    };
    updateActiveItem((item) => ({
      ...item,
      undoStack: [...item.undoStack, toSnapshot(item)].slice(-MAX_HISTORY_STEPS),
      strokes: [...item.strokes.slice(-149), newStroke],
      redoStack: [],
    }));
    setTextDraftPoint(null);
    setTextInput('');
  };

  const handleClearAllStrokes = () => {
    if (!activeItem?.strokes.length || sending || transformBusy) return;
    setOpenPopover(null);
    updateActiveItem((item) => ({
      ...item,
      undoStack: [...item.undoStack, toSnapshot(item)].slice(-MAX_HISTORY_STEPS),
      strokes: [],
      redoStack: [],
    }));
  };

  const handleRotate = async () => {
    if (!activeItem || transformBusy || sending) return;
    setOpenPopover(null);
    setShapesDropdown(null);
    setTransformBusy(true);
    setError('');
    try {
      const targetId = activeItem.id;
      const nextRotation = (((activeItem.rotationDeg + 90) % 360) as ImageRotation);
      const nextUrl = await renderRotatedPreviewUrl(activeItem.file, nextRotation);
      setItems((prev) =>
        prev.map((item) => {
          if (item.id !== targetId) return item;
          const prevSnap = toSnapshot(item);
          return {
            ...item,
            previewUrl: nextUrl,
            rotationDeg: nextRotation,
            strokes: rotateStrokesCw90(item.strokes),
            undoStack: [...item.undoStack, prevSnap].slice(-MAX_HISTORY_STEPS),
            redoStack: [],
          };
        }),
      );
    } catch {
      setError(translateText('Não foi possível girar a imagem.'));
    } finally {
      setTransformBusy(false);
    }
  };

  const handleAddFiles = async (fileList: FileList | null) => {
    if (!fileList?.length) return;
    const remainingSlots = Math.max(0, MAX_QUEUE_ITEMS - itemsRef.current.length);
    if (remainingSlots === 0) {
      setError(translateText('Limite de 8 imagens por envio atingido.'));
      return;
    }
    const normalized = await normalizeImageFilesForUpload(Array.from(fileList));
    const incoming = normalized
      .filter((f) => SUPPORTED_IMAGE_TYPES.has(f.type))
      .slice(0, remainingSlots);
    if (!incoming.length) {
      setError(translateText('Selecione imagens válidas nos formatos PNG, JPEG ou WebP.'));
      return;
    }
    const additions: QueuedImageItem[] = incoming.map((file, idx) => ({
      id: `pre-${Date.now()}-add-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      file,
      previewUrl: URL.createObjectURL(file),
      rotationDeg: 0,
      strokes: [],
      undoStack: [],
      redoStack: [],
      caption: '',
    }));
    const firstNewIndex = itemsRef.current.length;
    setItems((prev) => [...prev, ...additions]);
    setActiveIndex(firstNewIndex);
    setDraftStroke(null);
    setTextDraftPoint(null);
    setError('');
  };

  const handleRemoveItem = (idxToRemove: number) => {
    if (sending || transformBusy) return;
    if (items.length <= 1) {
      setConfirmDiscardOpen(true);
      return;
    }
    const removed = items[idxToRemove];
    if (removed) revokeItemUrls(removed);
    setItems((prev) => prev.filter((_, idx) => idx !== idxToRemove));
    setActiveIndex((prevIdx) => {
      if (idxToRemove < prevIdx) return prevIdx - 1;
      if (idxToRemove === prevIdx) return Math.min(prevIdx, items.length - 2);
      return prevIdx;
    });
    setDraftStroke(null);
    setTextDraftPoint(null);
    setError('');
  };

  const handleSendAll = async () => {
    if (sending || transformBusy || !items.length) return;
    setSending(true);
    setError('');
    try {
      const prepared: PreparedImageUpload[] = [];
      for (const item of items) {
        const renderedFile = await renderEditedImageFile(item.file, item.strokes, item.rotationDeg);
        prepared.push({
          file: renderedFile,
          caption: item.caption.trim() || undefined,
        });
      }
      await onSend(prepared);
    } catch (err: any) {
      setError(err?.message || translateText('Não foi possível enviar a imagem.'));
      setSending(false);
    }
  };

  const selectPrimaryToolWithPopover = (tool: 'pen' | 'highlighter' | 'eraser') => {
    setShapesDropdown(null);
    setTextDraftPoint(null);
    if (activeMode === tool) {
      setOpenPopover((prev) => (prev === tool ? null : tool));
    } else {
      setActiveMode(tool);
      setOpenPopover(null);
    }
  };

  const displayedOverlay = {
    version: 1 as const,
    strokes: activeItem
      ? draftStroke
        ? [...activeItem.strokes, draftStroke]
        : activeItem.strokes
      : [],
  };

  const stageCursorClass =
    !activeMode || activeMode === 'crop'
      ? 'cursor-default'
      : activeMode === 'text'
        ? 'cursor-text'
        : activeMode === 'eraser'
          ? 'cursor-cell'
          : 'cursor-crosshair';

  const rulerSupportsActiveMode =
    activeMode === 'pen' ||
    activeMode === 'highlighter' ||
    (activeMode === 'shapes' && (shapeTool === 'line' || shapeTool === 'arrow'));

  return (
    <AnimatePresence onExitComplete={handleExitAnimationComplete}>
      {open && activeItem && (
        <motion.div
          key="presend-image-preview"
          data-presend-image-modal
          role="dialog"
          aria-modal={contained ? 'false' : 'true'}
          aria-label={translateText('Pré-visualizar e editar imagem antes de enviar')}
          initial={{ opacity: 0, y: 36 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 28 }}
          transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
          className={`${contained ? 'absolute inset-0 z-30' : 'fixed inset-0 z-[120]'} flex flex-col overflow-hidden bg-[#F1F4F7] text-[#263548]`}
        >
          {/* Top editing toolbar (Windows Snipping Tool inspired) */}
          <header
            data-presend-toolbar
            className="relative z-30 flex flex-wrap items-center justify-between gap-2 border-b border-[#DCE3EB] bg-white/95 px-3 py-2 backdrop-blur-sm sm:px-5"
          >
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={sending}
                onClick={requestClose}
                aria-label={translateText('Fechar')}
                title={translateText('Fechar')}
                className="flex h-9 w-9 items-center justify-center rounded-full text-slate-600 transition hover:bg-slate-200/70 hover:text-[#263548] disabled:opacity-40"
              >
                <X size={20} />
              </button>
              <div className="min-w-0">
                {!contained && recipientLabel && (
                  <p className="max-w-[160px] truncate text-xs font-medium text-[#263548] sm:max-w-xs">
                    {recipientLabel}
                  </p>
                )}
                {items.length > 1 && (
                  <p className="text-[11px] font-medium text-slate-500">
                    {safeIndex + 1} / {items.length}
                  </p>
                )}
              </div>
            </div>

            {/* Primary annotation tools */}
            <div className="flex flex-wrap items-center gap-1">
              {/* Pen + dropdown popover */}
              <div className="relative" data-presend-popover-trigger>
                <button
                  type="button"
                  disabled={sending || transformBusy}
                  onClick={() => selectPrimaryToolWithPopover('pen')}
                  aria-pressed={activeMode === 'pen'}
                  title={translateText('Caneta')}
                  aria-label={translateText('Caneta')}
                  className={`relative flex h-9 items-center gap-0.5 rounded-lg px-2 transition ${
                    activeMode === 'pen'
                      ? 'bg-[#FFAA00] text-[#151C25] shadow-sm'
                      : 'text-slate-600 hover:bg-slate-200/70 hover:text-[#263548]'
                  }`}
                >
                  <PenLine size={17} />
                  <ChevronDown size={11} className="opacity-75" />
                  <span
                    aria-hidden="true"
                    className="absolute bottom-1 left-2 right-5 h-[2.5px] rounded-full"
                    style={{ backgroundColor: penColor }}
                  />
                </button>
                {openPopover === 'pen' && (
                  <div className="absolute left-0 top-[calc(100%+8px)] z-50">
                    <PenConfigPopover
                      color={penColor}
                      widthNorm={penWidth}
                      onSelectColor={setPenColor}
                      onChangeWidth={setPenWidth}
                    />
                  </div>
                )}
              </div>

              {/* Highlighter + dropdown popover */}
              <div className="relative" data-presend-popover-trigger>
                <button
                  type="button"
                  disabled={sending || transformBusy}
                  onClick={() => selectPrimaryToolWithPopover('highlighter')}
                  aria-pressed={activeMode === 'highlighter'}
                  title={translateText('Marca-texto')}
                  aria-label={translateText('Marca-texto')}
                  className={`relative flex h-9 items-center gap-0.5 rounded-lg px-2 transition ${
                    activeMode === 'highlighter'
                      ? 'bg-[#FFAA00] text-[#151C25] shadow-sm'
                      : 'text-slate-600 hover:bg-slate-200/70 hover:text-[#263548]'
                  }`}
                >
                  <Highlighter size={17} />
                  <ChevronDown size={11} className="opacity-75" />
                  <span
                    aria-hidden="true"
                    className="absolute bottom-1 left-2 right-5 h-[3px] rounded-full opacity-90"
                    style={{ backgroundColor: highlighterColor }}
                  />
                </button>
                {openPopover === 'highlighter' && (
                  <div className="absolute left-0 top-[calc(100%+8px)] z-50">
                    <HighlighterConfigPopover
                      color={highlighterColor}
                      widthNorm={highlighterWidth}
                      onSelectColor={setHighlighterColor}
                      onChangeWidth={setHighlighterWidth}
                    />
                  </div>
                )}
              </div>

              {/* Eraser + dropdown popover */}
              <div className="relative" data-presend-popover-trigger>
                <button
                  type="button"
                  disabled={sending || transformBusy}
                  onClick={() => selectPrimaryToolWithPopover('eraser')}
                  aria-pressed={activeMode === 'eraser'}
                  title={translateText('Borracha')}
                  aria-label={translateText('Borracha')}
                  className={`flex h-9 items-center gap-0.5 rounded-lg px-2 transition ${
                    activeMode === 'eraser'
                      ? 'bg-[#FFAA00] text-[#151C25] shadow-sm'
                      : 'text-slate-600 hover:bg-slate-200/70 hover:text-[#263548]'
                  }`}
                >
                  <Eraser size={17} />
                  <ChevronDown size={11} className="opacity-75" />
                </button>
                {openPopover === 'eraser' && (
                  <div className="absolute left-0 top-[calc(100%+8px)] z-50 sm:left-1/2 sm:-translate-x-1/2">
                    <EraserPopover
                      hasStrokes={activeItem.strokes.length > 0}
                      onClearAll={handleClearAllStrokes}
                    />
                  </div>
                )}
              </div>

              {/* Shapes sub-bar toggle */}
              <button
                type="button"
                disabled={sending || transformBusy}
                onClick={() => {
                  setOpenPopover(null);
                  setShapesDropdown(null);
                  setTextDraftPoint(null);
                  setActiveMode((prev) => (prev === 'shapes' ? null : 'shapes'));
                }}
                aria-pressed={activeMode === 'shapes'}
                title={translateText('Formas')}
                aria-label={translateText('Formas')}
                className={`flex h-9 w-9 items-center justify-center rounded-lg transition ${
                  activeMode === 'shapes'
                    ? 'bg-[#FFAA00] text-[#151C25] shadow-sm'
                    : 'text-slate-600 hover:bg-slate-200/70 hover:text-[#263548]'
                }`}
              >
                <Shapes size={17} />
              </button>

              {/* Text tool */}
              <button
                type="button"
                disabled={sending || transformBusy}
                onClick={() => {
                  setOpenPopover(null);
                  setShapesDropdown(null);
                  setTextDraftPoint(null);
                  setActiveMode((prev) => (prev === 'text' ? null : 'text'));
                }}
                aria-pressed={activeMode === 'text'}
                title={translateText('Texto')}
                aria-label={translateText('Texto')}
                className={`flex h-9 w-9 items-center justify-center rounded-lg transition ${
                  activeMode === 'text'
                    ? 'bg-[#FFAA00] text-[#151C25] shadow-sm'
                    : 'text-slate-600 hover:bg-slate-200/70 hover:text-[#263548]'
                }`}
              >
                <Type size={17} />
              </button>

              <div className="mx-1 h-5 w-px bg-[#DCE3EB]" aria-hidden="true" />

              {/* Crop tool */}
              <button
                type="button"
                disabled={sending || transformBusy}
                onClick={() => {
                  setOpenPopover(null);
                  setShapesDropdown(null);
                  setTextDraftPoint(null);
                  if (activeMode === 'crop') {
                    setActiveMode(null);
                  } else {
                    setRulerOpen(false);
                    setCropRect(DEFAULT_CROP_RECT);
                    setActiveMode('crop');
                  }
                }}
                aria-pressed={activeMode === 'crop'}
                title={translateText('Recortar')}
                aria-label={translateText('Recortar')}
                className={`flex h-9 w-9 items-center justify-center rounded-lg transition ${
                  activeMode === 'crop'
                    ? 'bg-[#FFAA00] text-[#151C25] shadow-sm'
                    : 'text-slate-600 hover:bg-slate-200/70 hover:text-[#263548]'
                }`}
              >
                <Crop size={17} />
              </button>

              {/* Ruler toggle (Ctrl+R) */}
              <button
                type="button"
                disabled={sending || transformBusy || activeMode === 'crop'}
                onClick={toggleRuler}
                aria-pressed={rulerOpen}
                title={translateText('Régua (Ctrl+R)')}
                aria-label={translateText('Régua (Ctrl+R)')}
                className={`flex h-9 w-9 items-center justify-center rounded-lg transition disabled:opacity-35 ${
                  rulerOpen
                    ? 'bg-[#FFAA00] text-[#151C25] shadow-sm'
                    : 'text-slate-600 hover:bg-slate-200/70 hover:text-[#263548]'
                }`}
              >
                <Ruler size={17} />
              </button>

              {/* Rotate 90° */}
              <button
                type="button"
                disabled={transformBusy || sending || activeMode === 'crop'}
                onClick={() => void handleRotate()}
                title={translateText('Girar 90°')}
                aria-label={translateText('Girar 90°')}
                className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-600 transition hover:bg-slate-200/70 hover:text-[#263548] disabled:opacity-35"
              >
                <RotateCw size={17} className={transformBusy ? 'animate-spin' : ''} />
              </button>
            </div>

            {/* Undo / Redo */}
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={!activeItem.undoStack.length || sending || transformBusy}
                onClick={handleUndo}
                title={translateText('Desfazer')}
                aria-label={translateText('Desfazer')}
                className="flex h-9 w-9 items-center justify-center rounded-full text-slate-600 transition hover:bg-slate-200/70 hover:text-[#263548] disabled:opacity-30"
              >
                <Undo2 size={17} />
              </button>
              <button
                type="button"
                disabled={!activeItem.redoStack.length || sending || transformBusy}
                onClick={handleRedo}
                title={translateText('Refazer')}
                aria-label={translateText('Refazer')}
                className="flex h-9 w-9 items-center justify-center rounded-full text-slate-600 transition hover:bg-slate-200/70 hover:text-[#263548] disabled:opacity-30"
              >
                <Redo2 size={17} />
              </button>
            </div>
          </header>

          {/* Secondary sub-toolbar for Shapes (Screenshot 4) or Text color */}
          {activeMode === 'shapes' && (
            <ShapesSubbar
              shapeTool={shapeTool}
              emojiStamp={emojiStamp}
              fillColor={shapeFillColor}
              outlineColor={shapeOutlineColor}
              outlineWidth={shapeOutlineWidth}
              openDropdown={shapesDropdown}
              onSelectShape={(nextShape) => {
                setShapeTool(nextShape);
                if (nextShape !== 'emoji') setShapesDropdown(null);
              }}
              onSelectEmoji={(em) => {
                setEmojiStamp(em);
                setShapesDropdown(null);
              }}
              onToggleDropdown={(which) =>
                setShapesDropdown((prev) => (prev === which ? null : which))
              }
              onChangeFill={(c) => {
                setShapeFillColor(c);
                if (c === 'transparent' && shapeOutlineColor === 'transparent') {
                  setShapeOutlineColor('#EF4444');
                }
              }}
              onChangeOutline={(c) => {
                setShapeOutlineColor(c);
                if (c === 'transparent' && shapeFillColor === 'transparent') {
                  setShapeFillColor('#EF4444');
                }
              }}
              onChangeOutlineWidth={setShapeOutlineWidth}
            />
          )}

          {activeMode === 'text' && (
            <div
              data-presend-subtoolbar
              className="flex flex-wrap items-center justify-center gap-2 border-b border-[#DCE3EB] bg-white/95 px-3 py-2"
            >
              <span className="text-[11px] font-medium text-slate-500">{translateText('Cor do texto')}:</span>
              <div className="flex items-center gap-1.5">
                {PEN_COLOR_PALETTE.slice(6, 12)
                  .concat([PEN_COLOR_PALETTE[1], PEN_COLOR_PALETTE[0]])
                  .map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      onClick={() => setTextColor(hex)}
                      aria-label={hex}
                      style={{ backgroundColor: hex }}
                      className={`h-5 w-5 rounded-full border-2 transition-transform ${
                        textColor === hex ? 'scale-115 border-[#263548] ring-2 ring-[#FFAA00]/75' : 'border-slate-300'
                      }`}
                    />
                  ))}
              </div>
            </div>
          )}

          {error && (
            <div role="alert" className="flex items-center justify-center gap-3 bg-rose-600 px-4 py-1.5 text-center text-xs font-medium text-white">
              <span>{error}</span>
              <button
                type="button"
                onClick={() => setError('')}
                aria-label={translateText('Dispensar aviso')}
                className="rounded p-0.5 text-white/85 transition hover:bg-white/20 hover:text-white"
              >
                <X size={13} />
              </button>
            </div>
          )}

          {/* Center preview / drawing stage */}
          <div className="relative min-h-0 flex-1 overflow-hidden p-3 sm:p-5">
            <div ref={stageBoxRef} className="flex h-full w-full items-center justify-center">
              <div
                ref={stageRef}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={finishStroke}
                onPointerCancel={finishStroke}
                style={{ touchAction: activeMode ? 'none' : 'auto' }}
                className={`relative inline-block max-h-full max-w-full select-none overflow-hidden rounded-xl border border-[#DCE3EB] bg-white shadow-xl ${stageCursorClass}`}
              >
                <img
                  src={activeItem.previewUrl}
                  alt={translateText('Prévia da imagem')}
                  draggable={false}
                  onLoad={(e) => {
                    const img = e.currentTarget;
                    if (img.naturalWidth && img.naturalHeight) {
                      setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
                    }
                    const rect = stageRef.current?.getBoundingClientRect();
                    if (rect && rect.width > 0 && rect.height > 0) {
                      setStagePixelSize({ w: Math.floor(rect.width), h: Math.floor(rect.height) });
                    }
                  }}
                  style={
                    stageBounds
                      ? { maxWidth: stageBounds.w, maxHeight: stageBounds.h }
                      : undefined
                  }
                  className={`block h-auto w-auto object-contain ${
                    stageBounds ? '' : 'max-h-[48dvh] max-w-full'
                  }`}
                />
                <DrawingOverlaySvg
                  drawingData={displayedOverlay}
                  aspectWidth={naturalSize.w}
                  aspectHeight={naturalSize.h}
                />

                {rulerOpen && activeMode !== 'crop' && (
                  <ImageEditorRuler
                    ruler={rulerState}
                    stageWidth={stagePixelSize.w}
                    stageHeight={stagePixelSize.h}
                    canDrawAlongEdge={rulerSupportsActiveMode}
                    snappedEdge={snappedEdge}
                    onChange={setRulerState}
                  />
                )}

                {activeMode === 'crop' && (
                  <ImageCropOverlay
                    crop={cropRect}
                    busy={transformBusy}
                    onChange={setCropRect}
                    onApply={() => void handleApplyCrop()}
                    onCancel={() => {
                      setActiveMode(null);
                      setCropRect(DEFAULT_CROP_RECT);
                    }}
                  />
                )}

                {textDraftPoint && activeMode === 'text' && (
                  <form
                    data-presend-text-popover
                    onSubmit={handleConfirmText}
                    onPointerDown={(e) => e.stopPropagation()}
                    className="absolute inset-x-3 bottom-3 z-20 mx-auto flex max-w-md items-center gap-2 rounded-xl border border-amber-400 bg-white/95 p-2 shadow-xl"
                  >
                    <input
                      data-presend-text-input
                      autoFocus
                      value={textInput}
                      maxLength={180}
                      onChange={(e) => setTextInput(e.target.value)}
                      placeholder={translateText('Digite o texto da marcação…')}
                      className="min-w-0 flex-1 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-1.5 text-xs text-[#263548] outline-none placeholder:text-slate-400 focus:border-[#FFAA00]"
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
                      aria-label={translateText('Cancelar')}
                      className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-[#263548]"
                    >
                      <X size={15} />
                    </button>
                  </form>
                )}
              </div>
            </div>
          </div>

          {/* Bottom caption + thumbnail strip + Send CTA */}
          <div
            data-presend-footer
            className="shrink-0 space-y-3 border-t border-[#DCE3EB] bg-[#F1F4F7] px-3 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:px-6"
          >
            {/* Caption bar */}
            <div
              data-presend-caption-pill
              className="mx-auto flex w-full max-w-2xl items-center gap-2 rounded-full border border-[#D0D5DC] bg-white px-4 py-1.5 shadow-sm transition-colors focus-within:border-[#B8891F] focus-within:ring-2 focus-within:ring-amber-400/20"
            >
              <input
                data-presend-caption-input
                ref={captionInputRef}
                type="text"
                value={activeItem.caption}
                maxLength={500}
                disabled={sending}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  updateActiveItem((item) => ({ ...item, caption: nextVal }));
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleSendAll();
                  }
                }}
                placeholder={translateText('Digite uma mensagem')}
                aria-label={translateText('Digite uma mensagem')}
                className="min-w-0 flex-1 border-0 bg-transparent py-1.5 text-sm text-[#263548] outline-none placeholder:text-slate-500"
              />
              <EmojiPicker
                menuAlign="right"
                onSelect={(emoji) => {
                  updateActiveItem((item) => ({ ...item, caption: `${item.caption}${emoji}`.slice(0, 500) }));
                  captionInputRef.current?.focus();
                }}
                buttonClassName="!h-8 !w-8 !rounded-full !border-transparent !bg-transparent hover:!bg-[#F1F4F7]"
              />
            </div>

            {/* Thumbnail strip & Send button */}
            <div className="relative mx-auto flex min-h-12 max-w-5xl items-center justify-between gap-3">
              <div className="hidden w-12 sm:block" aria-hidden="true" />

              <div className="flex flex-1 items-center justify-center gap-2 overflow-x-auto py-0.5">
                {items.map((item, idx) => {
                  const isSelected = idx === safeIndex;
                  return (
                    <div key={item.id} className="group/thumb relative shrink-0">
                      <button
                        type="button"
                        disabled={sending}
                        onClick={() => {
                          setActiveIndex(idx);
                          setDraftStroke(null);
                          setTextDraftPoint(null);
                          setOpenPopover(null);
                          setShapesDropdown(null);
                          setError('');
                        }}
                        aria-label={`${translateText('Imagem')} ${idx + 1}`}
                        aria-current={isSelected ? 'true' : undefined}
                        className={`relative block h-12 w-12 overflow-hidden rounded-lg border-2 bg-white transition ${
                          isSelected
                            ? 'border-[#FFAA00] ring-2 ring-[#FFAA00]/35'
                            : 'border-[#CBD5E1] opacity-80 hover:opacity-100'
                        }`}
                      >
                        <img src={item.previewUrl} alt="" className="h-full w-full object-cover" />
                      </button>
                      <button
                        type="button"
                        disabled={sending}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRemoveItem(idx);
                        }}
                        aria-label={translateText('Remover imagem')}
                        title={translateText('Remover imagem')}
                        className={`absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-[#DCE3EB] bg-white text-[#263548] shadow transition hover:bg-rose-600 hover:text-white ${
                          isSelected ? 'opacity-100' : 'opacity-0 group-hover/thumb:opacity-100 focus:opacity-100'
                        }`}
                      >
                        <X size={11} />
                      </button>
                    </div>
                  );
                })}

                {items.length < MAX_QUEUE_ITEMS && (
                  <>
                    <input
                      ref={addMoreInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        void handleAddFiles(e.target.files);
                        e.target.value = '';
                      }}
                    />
                    <button
                      type="button"
                      disabled={sending}
                      onClick={() => addMoreInputRef.current?.click()}
                      aria-label={translateText('Adicionar mais imagens')}
                      title={translateText('Adicionar mais imagens')}
                      className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-[#CBD5E1] bg-white text-[#263548] shadow-sm transition hover:border-[#94A3B8] hover:bg-slate-50 disabled:opacity-40"
                    >
                      <Plus size={18} />
                    </button>
                  </>
                )}
              </div>

              <button
                type="button"
                disabled={sending || transformBusy}
                onClick={() => void handleSendAll()}
                aria-label={sending ? translateText('Enviando mensagem…') : translateText('Enviar mensagem')}
                title={sending ? translateText('Enviando mensagem…') : translateText('Enviar mensagem')}
                className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[#FFAA00] text-[#151C25] shadow-md transition hover:bg-amber-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:opacity-50"
              >
                {sending ? <LoaderCircle size={20} className="animate-spin" /> : <SendPlaneIcon size={20} />}
              </button>
            </div>
          </div>

          {/* Discard confirmation dialog */}
          <AnimatePresence>
            {confirmDiscardOpen && (
              <motion.div
                key="presend-discard-backdrop"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.16 }}
                onMouseDown={(e) => {
                  if (e.target === e.currentTarget && !sending) setConfirmDiscardOpen(false);
                }}
                className="absolute inset-0 z-40 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
              >
                <motion.section
                  data-presend-discard-dialog
                  role="alertdialog"
                  aria-modal="true"
                  aria-labelledby="presend-discard-title"
                  initial={{ opacity: 0, scale: 0.96, y: 8 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.96, y: 6 }}
                  transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                  className="w-full max-w-[300px] space-y-4 rounded-2xl border border-[#DCE3EB] bg-white p-6 text-center shadow-2xl"
                >
                  <h3 id="presend-discard-title" className="text-base font-medium leading-6 text-[#263548]">
                    {translateText('Deseja descartar a seleção?')}
                  </h3>
                  <div className="space-y-1.5 pt-1">
                    <button
                      type="button"
                      autoFocus
                      disabled={sending}
                      onClick={() => {
                        setConfirmDiscardOpen(false);
                        onClose();
                      }}
                      className="w-full rounded-full border border-[#DCE3EB] px-4 py-2 text-sm font-semibold text-rose-600 transition hover:bg-rose-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 disabled:opacity-40"
                    >
                      {translateText('Descartar')}
                    </button>
                    <button
                      type="button"
                      disabled={sending}
                      onClick={() => setConfirmDiscardOpen(false)}
                      className="w-full rounded-full px-4 py-2 text-sm font-semibold text-emerald-700 transition hover:bg-emerald-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-40"
                    >
                      {translateText('Cancelar')}
                    </button>
                  </div>
                </motion.section>
              </motion.div>
            )}
          </AnimatePresence>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
