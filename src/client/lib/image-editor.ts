export type EditorStrokeTool =
  | 'pen'
  | 'highlighter'
  | 'line'
  | 'arrow'
  | 'rect'
  | 'circle'
  | 'text'
  | 'emoji';

export interface EditorPoint {
  x: number;
  y: number;
}

export interface EditorStroke {
  id: string;
  tool: EditorStrokeTool;
  color: string;
  width: number;
  opacity?: number;
  fillColor?: string;
  points?: EditorPoint[];
  start?: EditorPoint;
  end?: EditorPoint;
  text?: string;
}

export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type ImageRotation = 0 | 90 | 180 | 270;

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const TARGET_COMPRESSED_BYTES = 400 * 1024;
const MAX_DIMENSION_PX = 1280;
const UPLOAD_SUPPORTED_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const IMAGE_EXTENSION_RE = /\.(png|jpe?g|webp|bmp|gif|tiff?|avif|heic|heif)$/i;

const roundCoord = (n: number) => Math.min(1, Math.max(0, Math.round(n * 10000) / 10000));

function isClipboardImageFile(file: File | null | undefined): file is File {
  if (!file) return false;
  if (file.type === 'image/svg+xml') return false;
  if (file.type.startsWith('image/')) return true;
  if (!file.type && file.name && IMAGE_EXTENSION_RE.test(file.name)) return true;
  return false;
}

export function extractClipboardImageFiles(clipboardData: DataTransfer | null | undefined): File[] {
  if (!clipboardData) return [];
  const collected: File[] = [];
  const seenKeys = new Set<string>();

  const pushUnique = (file: File | null | undefined) => {
    if (!isClipboardImageFile(file)) return;
    const key = `${file.name || ''}:${file.size}:${file.type || ''}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    collected.push(file);
  };

  if (clipboardData.items) {
    for (const item of Array.from(clipboardData.items)) {
      if (item.kind === 'file' && (item.type.startsWith('image/') || !item.type)) {
        pushUnique(item.getAsFile());
      }
    }
  }

  if (clipboardData.files) {
    for (const file of Array.from(clipboardData.files)) {
      pushUnique(file);
    }
  }

  return collected;
}

export function rotatePointCw90(pt: EditorPoint): EditorPoint {
  return {
    x: roundCoord(1 - pt.y),
    y: roundCoord(pt.x),
  };
}

export function rotateStrokesCw90(strokes: EditorStroke[]): EditorStroke[] {
  return strokes.map((stroke) => ({
    ...stroke,
    points: stroke.points?.map(rotatePointCw90),
    start: stroke.start ? rotatePointCw90(stroke.start) : undefined,
    end: stroke.end ? rotatePointCw90(stroke.end) : undefined,
  }));
}

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-10) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function strokeHitsPoint(
  stroke: EditorStroke,
  pt: EditorPoint,
  aspectRatio = 1,
  baseRadius = 0.02,
): boolean {
  const safeRatio = aspectRatio > 0.1 && aspectRatio < 10 ? aspectRatio : 1;
  const px = pt.x * safeRatio;
  const py = pt.y;
  const threshold = Math.max(baseRadius, (stroke.width || 0.006) * 0.75 + 0.012);

  if ((stroke.tool === 'pen' || stroke.tool === 'highlighter') && stroke.points?.length) {
    if (stroke.points.length === 1) {
      const p = stroke.points[0];
      return Math.hypot(px - p.x * safeRatio, py - p.y) <= threshold;
    }
    for (let i = 1; i < stroke.points.length; i += 1) {
      const a = stroke.points[i - 1];
      const b = stroke.points[i];
      if (distToSegment(px, py, a.x * safeRatio, a.y, b.x * safeRatio, b.y) <= threshold) {
        return true;
      }
    }
    return false;
  }

  if ((stroke.tool === 'line' || stroke.tool === 'arrow') && stroke.start && stroke.end) {
    return (
      distToSegment(
        px,
        py,
        stroke.start.x * safeRatio,
        stroke.start.y,
        stroke.end.x * safeRatio,
        stroke.end.y,
      ) <= threshold
    );
  }

  if (stroke.tool === 'rect' && stroke.start && stroke.end) {
    const x1 = Math.min(stroke.start.x, stroke.end.x) * safeRatio;
    const x2 = Math.max(stroke.start.x, stroke.end.x) * safeRatio;
    const y1 = Math.min(stroke.start.y, stroke.end.y);
    const y2 = Math.max(stroke.start.y, stroke.end.y);
    const hasFill = Boolean(stroke.fillColor && stroke.fillColor !== 'transparent');
    if (hasFill) {
      return px >= x1 - threshold && px <= x2 + threshold && py >= y1 - threshold && py <= y2 + threshold;
    }
    return (
      distToSegment(px, py, x1, y1, x2, y1) <= threshold ||
      distToSegment(px, py, x2, y1, x2, y2) <= threshold ||
      distToSegment(px, py, x2, y2, x1, y2) <= threshold ||
      distToSegment(px, py, x1, y2, x1, y1) <= threshold
    );
  }

  if (stroke.tool === 'circle' && stroke.start && stroke.end) {
    const cx = ((stroke.start.x + stroke.end.x) / 2) * safeRatio;
    const cy = (stroke.start.y + stroke.end.y) / 2;
    const rx = Math.max(0.008, Math.abs(stroke.end.x - stroke.start.x) * safeRatio * 0.5);
    const ry = Math.max(0.008, Math.abs(stroke.end.y - stroke.start.y) * 0.5);
    const normDist = Math.hypot((px - cx) / rx, (py - cy) / ry);
    const hasFill = Boolean(stroke.fillColor && stroke.fillColor !== 'transparent');
    if (hasFill) {
      return normDist <= 1 + threshold / Math.min(rx, ry);
    }
    const radialMargin = threshold / Math.min(rx, ry);
    return Math.abs(normDist - 1) <= radialMargin + 0.08;
  }

  if (stroke.tool === 'text' && stroke.start) {
    const sx = stroke.start.x * safeRatio;
    const sy = stroke.start.y;
    const estW = Math.min(0.45 * safeRatio, Math.max(0.08, (stroke.text?.length || 4) * 0.018));
    return px >= sx - 0.03 && px <= sx + estW + 0.03 && py >= sy - 0.06 && py <= sy + 0.03;
  }

  if (stroke.tool === 'emoji' && stroke.start) {
    const sx = stroke.start.x * safeRatio;
    const sy = stroke.start.y;
    const emojiRadius = Math.max(0.035, (stroke.width || 0.05) * 0.75);
    return Math.hypot(px - sx, py - sy) <= emojiRadius;
  }

  return false;
}

export function remapStrokesForCrop(strokes: EditorStroke[], crop: CropRect): EditorStroke[] {
  const cw = Math.max(0.02, crop.w);
  const ch = Math.max(0.02, crop.h);
  const mapPt = (pt: EditorPoint): EditorPoint => ({
    x: Math.round(((pt.x - crop.x) / cw) * 10000) / 10000,
    y: Math.round(((pt.y - crop.y) / ch) * 10000) / 10000,
  });
  const pointInExpandedView = (pt: EditorPoint) =>
    pt.x >= -0.2 && pt.x <= 1.2 && pt.y >= -0.2 && pt.y <= 1.2;

  const remapped: EditorStroke[] = [];
  for (const stroke of strokes) {
    if (stroke.points?.length) {
      const nextPts = stroke.points.map(mapPt);
      if (nextPts.some(pointInExpandedView)) {
        remapped.push({ ...stroke, points: nextPts });
      }
      continue;
    }
    const nextStart = stroke.start ? mapPt(stroke.start) : undefined;
    const nextEnd = stroke.end ? mapPt(stroke.end) : undefined;
    if (
      (nextStart && pointInExpandedView(nextStart)) ||
      (nextEnd && pointInExpandedView(nextEnd)) ||
      (nextStart && nextEnd && Math.min(nextStart.x, nextEnd.x) <= 1 && Math.max(nextStart.x, nextEnd.x) >= 0 && Math.min(nextStart.y, nextEnd.y) <= 1 && Math.max(nextStart.y, nextEnd.y) >= 0)
    ) {
      remapped.push({ ...stroke, start: nextStart, end: nextEnd });
    }
  }
  return remapped;
}

export function loadImageFromUrl(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Não foi possível processar a imagem selecionada.'));
    img.src = src;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, mimeType: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

export async function normalizeImageFileForUpload(file: File): Promise<File> {
  if (!isClipboardImageFile(file)) {
    throw new Error('Formato não suportado. Envie uma imagem PNG, JPEG ou WebP.');
  }

  if (file.type === 'image/jpg') {
    return new File([file], file.name || 'imagem.jpg', { type: 'image/jpeg' });
  }

  if (UPLOAD_SUPPORTED_TYPES.has(file.type)) {
    if (file.name) return file;
    const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
    return new File([file], `print-area-transferencia.${ext}`, { type: file.type });
  }

  const sourceUrl = URL.createObjectURL(file);
  try {
    const img = await loadImageFromUrl(sourceUrl);
    const natW = img.naturalWidth || 1000;
    const natH = img.naturalHeight || 750;
    const scale = Math.min(1, MAX_DIMENSION_PX / Math.max(natW, natH));
    const targetW = Math.max(1, Math.round(natW * scale));
    const targetH = Math.max(1, Math.round(natH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Não foi possível processar a imagem selecionada.');
    }
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const blob =
      (await canvasToBlob(canvas, 'image/jpeg', 0.8)) ||
      (await canvasToBlob(canvas, 'image/png'));

    if (!blob) {
      throw new Error('Não foi possível processar a imagem selecionada.');
    }

    const baseName = (file.name || 'print-area-transferencia').replace(/\.[^.]+$/, '') || 'imagem';
    const ext = blob.type === 'image/png' ? 'png' : 'jpg';
    return new File([blob], `${baseName}.${ext}`, { type: blob.type || 'image/png' });
  } finally {
    URL.revokeObjectURL(sourceUrl);
  }
}

export async function normalizeImageFilesForUpload(files: File[]): Promise<File[]> {
  const results: File[] = [];
  for (const file of files) {
    if (!isClipboardImageFile(file)) continue;
    try {
      results.push(await normalizeImageFileForUpload(file));
    } catch {
      // Skip unreadable file while preserving other valid clipboard images
    }
  }
  return results;
}

function drawRotatedBaseImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  targetW: number,
  targetH: number,
  rotationDeg: ImageRotation,
) {
  ctx.save();
  ctx.translate(targetW / 2, targetH / 2);
  ctx.rotate((rotationDeg * Math.PI) / 180);
  const drawW = rotationDeg === 90 || rotationDeg === 270 ? targetH : targetW;
  const drawH = rotationDeg === 90 || rotationDeg === 270 ? targetW : targetH;
  ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();
}

function drawStrokeOnCanvas(ctx: CanvasRenderingContext2D, stroke: EditorStroke, w: number, h: number) {
  const strokePx = Math.max(2.5, stroke.width * Math.min(w, h));
  const color = stroke.color || '#EF4444';
  const hasOutline = Boolean(color && color !== 'transparent');
  const hasFill = Boolean(stroke.fillColor && stroke.fillColor !== 'transparent');

  ctx.save();
  if (typeof stroke.opacity === 'number' && stroke.opacity > 0 && stroke.opacity < 1) {
    ctx.globalAlpha = stroke.opacity;
  } else if (stroke.tool === 'highlighter') {
    ctx.globalAlpha = 0.42;
  }
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = strokePx;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if ((stroke.tool === 'pen' || stroke.tool === 'highlighter') && stroke.points?.length) {
    if (stroke.points.length === 1) {
      const p = stroke.points[0];
      ctx.beginPath();
      ctx.arc(p.x * w, p.y * h, strokePx / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      stroke.points.forEach((pt, idx) => {
        if (idx === 0) ctx.moveTo(pt.x * w, pt.y * h);
        else ctx.lineTo(pt.x * w, pt.y * h);
      });
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  if (stroke.tool === 'line' && stroke.start && stroke.end) {
    ctx.beginPath();
    ctx.moveTo(stroke.start.x * w, stroke.start.y * h);
    ctx.lineTo(stroke.end.x * w, stroke.end.y * h);
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (stroke.tool === 'arrow' && stroke.start && stroke.end) {
    const x1 = stroke.start.x * w;
    const y1 = stroke.start.y * h;
    const x2 = stroke.end.x * w;
    const y2 = stroke.end.y * h;
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const headLen = Math.max(14, strokePx * 3.8);
    const hx1 = x2 - headLen * Math.cos(angle - Math.PI / 6);
    const hy1 = y2 - headLen * Math.sin(angle - Math.PI / 6);
    const hx2 = x2 - headLen * Math.cos(angle + Math.PI / 6);
    const hy2 = y2 - headLen * Math.sin(angle + Math.PI / 6);

    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(hx1, hy1);
    ctx.lineTo(x2, y2);
    ctx.lineTo(hx2, hy2);
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (stroke.tool === 'rect' && stroke.start && stroke.end) {
    const x = Math.min(stroke.start.x, stroke.end.x) * w;
    const y = Math.min(stroke.start.y, stroke.end.y) * h;
    const rw = Math.max(4, Math.abs(stroke.end.x - stroke.start.x) * w);
    const rh = Math.max(4, Math.abs(stroke.end.y - stroke.start.y) * h);
    if (hasFill && stroke.fillColor) {
      ctx.fillStyle = stroke.fillColor;
      ctx.fillRect(x, y, rw, rh);
    }
    if (hasOutline) {
      ctx.strokeRect(x, y, rw, rh);
    }
    ctx.restore();
    return;
  }

  if (stroke.tool === 'circle' && stroke.start && stroke.end) {
    const cx = ((stroke.start.x + stroke.end.x) / 2) * w;
    const cy = ((stroke.start.y + stroke.end.y) / 2) * h;
    const rx = Math.max(4, Math.abs(stroke.end.x - stroke.start.x) * w * 0.5);
    const ry = Math.max(4, Math.abs(stroke.end.y - stroke.start.y) * h * 0.5);
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    if (hasFill && stroke.fillColor) {
      ctx.fillStyle = stroke.fillColor;
      ctx.fill();
    }
    if (hasOutline) {
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  if (stroke.tool === 'text' && stroke.start && stroke.text) {
    const x = stroke.start.x * w;
    const y = stroke.start.y * h;
    const fontSize = Math.max(18, Math.round(Math.min(w, h) * 0.036));
    ctx.font = `700 ${fontSize}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
    const measured = ctx.measureText(stroke.text).width;
    const boxW = Math.min(w - 8, Math.max(44, measured + 18));
    const boxH = fontSize + 12;
    const boxX = Math.min(Math.max(4, x - 6), Math.max(4, w - boxW - 4));
    const boxY = Math.min(Math.max(4, y - fontSize - 2), Math.max(4, h - boxH - 4));

    ctx.fillStyle = 'rgba(15, 23, 42, 0.84)';
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1.5, strokePx * 0.45);
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(boxX, boxY, boxW, boxH, 6);
    } else {
      ctx.rect(boxX, boxY, boxW, boxH);
    }
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = color;
    ctx.textBaseline = 'bottom';
    ctx.fillText(stroke.text, boxX + 9, boxY + boxH - 5, boxW - 14);
    ctx.restore();
    return;
  }

  if (stroke.tool === 'emoji' && stroke.start && stroke.text) {
    const fontSize = Math.max(28, Math.round(Math.min(w, h) * (stroke.width || 0.075)));
    ctx.font = `${fontSize}px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(stroke.text, stroke.start.x * w, stroke.start.y * h);
  }

  ctx.restore();
}

export async function renderRotatedPreviewUrl(file: File, rotationDeg: ImageRotation): Promise<string> {
  const sourceUrl = URL.createObjectURL(file);
  if (rotationDeg === 0) return sourceUrl;
  try {
    const img = await loadImageFromUrl(sourceUrl);
    const natW = img.naturalWidth || 1000;
    const natH = img.naturalHeight || 750;
    const swappedW = rotationDeg === 90 || rotationDeg === 270 ? natH : natW;
    const swappedH = rotationDeg === 90 || rotationDeg === 270 ? natW : natH;
    const scale = Math.min(1, 1400 / Math.max(swappedW, swappedH));
    const targetW = Math.max(1, Math.round(swappedW * scale));
    const targetH = Math.max(1, Math.round(swappedH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return sourceUrl;
    drawRotatedBaseImage(ctx, img, targetW, targetH, rotationDeg);
    const blob = await canvasToBlob(canvas, 'image/jpeg', 0.9);
    if (!blob) return sourceUrl;
    URL.revokeObjectURL(sourceUrl);
    return URL.createObjectURL(blob);
  } catch {
    return sourceUrl;
  }
}

async function encodeCanvasWithTargetSize(canvas: HTMLCanvasElement): Promise<Blob> {
  const qualities = [0.8, 0.72, 0.64, 0.54];
  let bestBlob: Blob | null = null;
  for (const quality of qualities) {
    const blob = await canvasToBlob(canvas, 'image/jpeg', quality);
    if (!blob) continue;
    bestBlob = blob;
    if (blob.size <= TARGET_COMPRESSED_BYTES) {
      return blob;
    }
  }
  if (!bestBlob || bestBlob.size > MAX_UPLOAD_BYTES) {
    throw new Error('A imagem excede o limite máximo de 5 MB mesmo após compressão.');
  }
  return bestBlob;
}

export async function compressImageForUpload(file: File): Promise<File> {
  const sourceUrl = URL.createObjectURL(file);
  try {
    const img = await loadImageFromUrl(sourceUrl);
    const natW = img.naturalWidth || 1000;
    const natH = img.naturalHeight || 750;
    const scale = Math.min(1, MAX_DIMENSION_PX / Math.max(natW, natH));
    const targetW = Math.max(1, Math.round(natW * scale));
    const targetH = Math.max(1, Math.round(natH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Falha ao comprimir imagem.');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const compressed = await encodeCanvasWithTargetSize(canvas);
    const baseName = (file.name || 'imagem').replace(/\.[^.]+$/, '') || 'imagem';
    return new File([compressed], `${baseName}.jpg`, { type: 'image/jpeg' });
  } finally {
    URL.revokeObjectURL(sourceUrl);
  }
}

export async function renderEditedImageFile(
  file: File,
  strokes: EditorStroke[],
  rotationDeg: ImageRotation,
): Promise<File> {
  if (strokes.length === 0 && rotationDeg === 0) {
    return compressImageForUpload(file);
  }

  const sourceUrl = URL.createObjectURL(file);
  try {
    const img = await loadImageFromUrl(sourceUrl);
    const natW = img.naturalWidth || 1000;
    const natH = img.naturalHeight || 750;
    const baseW = rotationDeg === 90 || rotationDeg === 270 ? natH : natW;
    const baseH = rotationDeg === 90 || rotationDeg === 270 ? natW : natH;
    const scale = Math.min(1, MAX_DIMENSION_PX / Math.max(baseW, baseH));
    const targetW = Math.max(1, Math.round(baseW * scale));
    const targetH = Math.max(1, Math.round(baseH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Falha ao inicializar editor de imagem.');

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetW, targetH);
    drawRotatedBaseImage(ctx, img, targetW, targetH, rotationDeg);
    for (const stroke of strokes) {
      drawStrokeOnCanvas(ctx, stroke, targetW, targetH);
    }

    const chosenBlob = await encodeCanvasWithTargetSize(canvas);
    const baseName = file.name.replace(/\.[^.]+$/, '') || 'imagem';
    return new File([chosenBlob], `${baseName}.jpg`, { type: 'image/jpeg' });
  } finally {
    URL.revokeObjectURL(sourceUrl);
  }
}

export async function renderCroppedImageFile(
  file: File,
  rotationDeg: ImageRotation,
  crop: CropRect,
): Promise<File> {
  const sourceUrl = URL.createObjectURL(file);
  try {
    const img = await loadImageFromUrl(sourceUrl);
    const natW = img.naturalWidth || 1000;
    const natH = img.naturalHeight || 750;
    const rotW = rotationDeg === 90 || rotationDeg === 270 ? natH : natW;
    const rotH = rotationDeg === 90 || rotationDeg === 270 ? natW : natH;
    const scale = Math.min(1, MAX_DIMENSION_PX / Math.max(rotW, rotH));
    const fullW = Math.max(1, Math.round(rotW * scale));
    const fullH = Math.max(1, Math.round(rotH * scale));

    const rotCanvas = document.createElement('canvas');
    rotCanvas.width = fullW;
    rotCanvas.height = fullH;
    const rotCtx = rotCanvas.getContext('2d');
    if (!rotCtx) throw new Error('Falha ao recortar imagem.');
    drawRotatedBaseImage(rotCtx, img, fullW, fullH, rotationDeg);

    const sx = Math.max(0, Math.min(fullW - 2, Math.round(crop.x * fullW)));
    const sy = Math.max(0, Math.min(fullH - 2, Math.round(crop.y * fullH)));
    const sw = Math.max(2, Math.min(fullW - sx, Math.round(crop.w * fullW)));
    const sh = Math.max(2, Math.min(fullH - sy, Math.round(crop.h * fullH)));

    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = sw;
    cropCanvas.height = sh;
    const cropCtx = cropCanvas.getContext('2d');
    if (!cropCtx) throw new Error('Falha ao recortar imagem.');
    cropCtx.drawImage(rotCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

    const preferPng = file.type === 'image/png';
    const blob = preferPng
      ? (await canvasToBlob(cropCanvas, 'image/png')) || (await canvasToBlob(cropCanvas, 'image/jpeg', 0.92))
      : await canvasToBlob(cropCanvas, 'image/jpeg', 0.92);

    if (!blob) throw new Error('Falha ao recortar imagem.');
    const baseName = file.name.replace(/\.[^.]+$/, '') || 'imagem';
    const ext = blob.type === 'image/png' ? 'png' : 'jpg';
    return new File([blob], `${baseName}.${ext}`, { type: blob.type || 'image/png' });
  } finally {
    URL.revokeObjectURL(sourceUrl);
  }
}

export async function renderImageUrlToPngBlob(
  imageUrl: string,
  strokes?: EditorStroke[] | null,
): Promise<Blob> {
  const img = await loadImageFromUrl(imageUrl);
  const w = img.naturalWidth || 1000;
  const h = img.naturalHeight || 750;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Não foi possível processar a imagem.');
  }
  ctx.drawImage(img, 0, 0, w, h);
  if (Array.isArray(strokes) && strokes.length > 0) {
    for (const stroke of strokes) {
      drawStrokeOnCanvas(ctx, stroke, w, h);
    }
  }
  const blob = await canvasToBlob(canvas, 'image/png');
  if (!blob) {
    throw new Error('Não foi possível exportar a imagem.');
  }
  return blob;
}

