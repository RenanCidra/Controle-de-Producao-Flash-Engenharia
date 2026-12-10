import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Storage } from '@google-cloud/storage';
import { eq } from 'drizzle-orm';
import { sql } from 'drizzle-orm';
import type { Response } from 'express';
import { db, withDbRetry } from '../db/index.ts';
import { privateMediaObjects } from '../db/schema.ts';

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_AUDIO_BYTES = 5 * 1024 * 1024;
export const MAX_AUDIO_DURATION_MS = 180_000;
export const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
export const ALLOWED_AUDIO_MIME_TYPES = new Set([
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/mpeg',
  'audio/wav',
  'audio/x-wav',
  'audio/aac',
]);

export const HOT_BUCKET = process.env.GCS_HOT_BUCKET?.trim() || 'nexuspcp-media-hot';
export const COLD_BUCKET = process.env.GCS_COLD_BUCKET?.trim() || 'nexuspcp-media-cold';

const LOCAL_PREFIX = 'local:';
const PG_PREFIX = 'pg:';
const GCS_PREFIX = 'gcs:';
const PRIVATE_LOCAL_ROOT = path.resolve(process.cwd(), '.private-storage');

let gcsClient: Storage | null = null;

export function isGcsStorageEnabled(): boolean {
  if (process.env.GCS_ENABLED === 'false') return false;
  if (process.env.GCS_ENABLED === 'true') return true;
  return Boolean(
    process.env.GOOGLE_APPLICATION_CREDENTIALS
    || (process.env.K_SERVICE && process.env.GCS_HOT_BUCKET),
  );
}

function getGcsClient(): Storage {
  if (!gcsClient) {
    gcsClient = new Storage();
  }
  return gcsClient;
}

export type DrawingTool = 'pen' | 'highlighter' | 'arrow' | 'rect' | 'circle' | 'text';

export interface DrawingPoint {
  x: number;
  y: number;
}

export interface DrawingStroke {
  id: string;
  tool: DrawingTool;
  color: string;
  width: number;
  points?: DrawingPoint[];
  start?: DrawingPoint;
  end?: DrawingPoint;
  text?: string;
}

export interface DrawingOverlayData {
  version: 1;
  strokes: DrawingStroke[];
  updatedAt?: string;
}

export class MediaValidationError extends Error {}

export class PrivateMediaNotFoundError extends Error {
  public readonly code = 'ENOENT';
  constructor(message = 'Arquivo de mídia privado não encontrado.') {
    super(message);
    this.name = 'PrivateMediaNotFoundError';
  }
}

export function isPrivateMediaNotFoundError(error: unknown): boolean {
  if (error instanceof PrivateMediaNotFoundError) return true;
  if (!error || typeof error !== 'object') return false;
  const err = error as { code?: unknown; status?: unknown; message?: unknown };
  if (err.code === 'ENOENT' || err.code === 404 || err.status === 404) return true;
  return typeof err.message === 'string' && /ENOENT|no such file|não encontrado/i.test(err.message);
}

export function sendPrivateStreamError(res: Response, error: unknown, fallbackMessage: string) {
  const errObj = (error && typeof error === 'object') ? (error as { code?: unknown; status?: unknown; message?: unknown }) : {};
  const diagCode = String(errObj.code ?? errObj.status ?? 'ERR');
  const diagMsg = typeof errObj.message === 'string' ? errObj.message.slice(0, 140) : String(error || 'unknown');
  console.warn(`[PrivateStorage] Stream failed (${diagCode}): ${diagMsg}`);

  if (res.headersSent) {
    res.destroy();
    return;
  }
  if (isPrivateMediaNotFoundError(error)) {
    return res.status(410).json({
      error: 'Mídia indisponível no servidor (arquivo temporário expirado ou removido).',
      code: 'MEDIA_UNAVAILABLE',
    });
  }
  return res.status(503).json({ error: fallbackMessage, code: 'MEDIA_LOAD_ERROR' });
}

function sanitizeRelativeStoragePath(objectPath: string): string {
  const normalized = String(objectPath || '').trim().replace(/^\/+/, '');
  if (!normalized || normalized.includes('..') || normalized.includes('\\') || normalized.includes('\0')) {
    throw new MediaValidationError('Caminho de armazenamento inválido.');
  }
  return normalized;
}

function sanitizeDownloadFilename(filename: string): string {
  const clean = String(filename || 'arquivo').replace(/[^a-zA-Z0-9._-]/g, '_');
  return clean || 'arquivo';
}

function resolveLocalPath(objectPath: string): string {
  const rel = sanitizeRelativeStoragePath(objectPath.startsWith(LOCAL_PREFIX) ? objectPath.slice(LOCAL_PREFIX.length) : objectPath);
  const full = path.resolve(PRIVATE_LOCAL_ROOT, rel);
  if (!full.startsWith(`${PRIVATE_LOCAL_ROOT}${path.sep}`)) {
    throw new MediaValidationError('Caminho de arquivo fora da área privada.');
  }
  return full;
}

function parseGcsStoredPath(storedPath: string): { bucketName: string; objectPath: string } | null {
  if (!storedPath.startsWith(GCS_PREFIX)) return null;
  const rest = storedPath.slice(GCS_PREFIX.length);
  const colonIdx = rest.indexOf(':');
  if (colonIdx <= 0) return null;
  const bucketName = rest.slice(0, colonIdx).trim();
  const objectPath = sanitizeRelativeStoragePath(rest.slice(colonIdx + 1));
  if (!bucketName || !objectPath) return null;
  return { bucketName, objectPath };
}

export function buildOccurrenceMediaPath(occurrenceId: number, attachmentId: number, extension: string): string {
  const cleanExt = String(extension || 'bin').replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'bin';
  return `nexuspcp-media/${occurrenceId}/${attachmentId}.${cleanExt}`;
}

export function toPrivateStorageUrl(storedPath: string): string {
  const gcs = parseGcsStoredPath(storedPath);
  if (gcs) {
    return `gs://${gcs.bucketName}/${gcs.objectPath}`;
  }
  if (storedPath.startsWith(PG_PREFIX)) {
    return `pg://${sanitizeRelativeStoragePath(storedPath.slice(PG_PREFIX.length))}`;
  }
  const rel = sanitizeRelativeStoragePath(
    storedPath.startsWith(LOCAL_PREFIX) ? storedPath.slice(LOCAL_PREFIX.length) : storedPath,
  );
  return `local://${rel}`;
}

export function extractBucketName(storedPath: string | null | undefined): string | null {
  if (!storedPath) return null;
  const gcs = parseGcsStoredPath(storedPath);
  if (gcs) return gcs.bucketName;
  if (storedPath.startsWith(`${LOCAL_PREFIX}cold/`) || storedPath.startsWith(`${PG_PREFIX}cold/`)) return COLD_BUCKET;
  if (storedPath.startsWith(LOCAL_PREFIX) || storedPath.startsWith(PG_PREFIX)) return HOT_BUCKET;
  return null;
}

export function detectImageMimeFromMagicBytes(buffer: Buffer): { mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; extension: 'png' | 'jpg' | 'webp' } | null {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;

  if (
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
    && buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return { mimeType: 'image/png', extension: 'png' };
  }

  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mimeType: 'image/jpeg', extension: 'jpg' };
  }

  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF'
    && buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mimeType: 'image/webp', extension: 'webp' };
  }

  return null;
}

export function validateImageUpload(buffer: Buffer, declaredMimeType?: string | null) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
    throw new MediaValidationError('Imagem vazia ou inválida.');
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw new MediaValidationError('A imagem excede o limite máximo de 5 MB mesmo após compressão.');
  }
  const detected = detectImageMimeFromMagicBytes(buffer);
  if (!detected) {
    throw new MediaValidationError('Formato de imagem inválido. Envie apenas PNG, JPEG ou WebP.');
  }
  const normalizedDeclared = String(declaredMimeType || '').split(';', 1)[0].trim().toLowerCase();
  if (normalizedDeclared && normalizedDeclared !== detected.mimeType && !(normalizedDeclared === 'image/jpg' && detected.mimeType === 'image/jpeg')) {
    throw new MediaValidationError('O tipo da imagem não corresponde ao conteúdo do arquivo.');
  }
  return detected;
}

export function validateAudioUpload(
  buffer: Buffer,
  declaredMimeType?: string | null,
  durationMs?: number | null,
): { mimeType: string; extension: 'webm' | 'ogg' | 'm4a' | 'mp3' | 'wav' | 'aac'; durationMs: number | null } {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) {
    throw new MediaValidationError('Áudio vazio ou inválido.');
  }
  if (buffer.length > MAX_AUDIO_BYTES) {
    throw new MediaValidationError('O áudio excede o limite máximo de 5 MB mesmo após compressão.');
  }
  const baseMime = String(declaredMimeType || '').split(';', 1)[0].trim().toLowerCase();
  if (!baseMime || !ALLOWED_AUDIO_MIME_TYPES.has(baseMime)) {
    throw new MediaValidationError('Formato de áudio não suportado. Utilize WebM/Opus, Ogg/Opus ou M4A.');
  }

  // Basic magic byte verification when container signature is unambiguous
  const isEbml = buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3;
  const isOgg = buffer.subarray(0, 4).toString('ascii') === 'OggS';
  const isRiff = buffer.subarray(0, 4).toString('ascii') === 'RIFF';
  const isMp4 = buffer.length >= 8 && buffer.subarray(4, 8).toString('ascii') === 'ftyp';
  const isId3 = buffer.subarray(0, 3).toString('ascii') === 'ID3';
  const isMp3Sync = buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0;

  if (baseMime === 'audio/webm' && !isEbml) {
    throw new MediaValidationError('O conteúdo do arquivo não corresponde a WebM/Opus válido.');
  }
  if (baseMime === 'audio/ogg' && !isOgg) {
    throw new MediaValidationError('O conteúdo do arquivo não corresponde a Ogg/Opus válido.');
  }
  if ((baseMime === 'audio/wav' || baseMime === 'audio/x-wav') && !isRiff) {
    throw new MediaValidationError('O conteúdo do arquivo não corresponde a WAV válido.');
  }
  if (baseMime === 'audio/mp4' && !isMp4) {
    throw new MediaValidationError('O conteúdo do arquivo não corresponde a MP4/M4A válido.');
  }
  if (baseMime === 'audio/mpeg' && !isId3 && !isMp3Sync) {
    throw new MediaValidationError('O conteúdo do arquivo não corresponde a MP3 válido.');
  }

  const extMap: Record<string, 'webm' | 'ogg' | 'm4a' | 'mp3' | 'wav' | 'aac'> = {
    'audio/webm': 'webm',
    'audio/ogg': 'ogg',
    'audio/mp4': 'm4a',
    'audio/mpeg': 'mp3',
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
    'audio/aac': 'aac',
  };

  let normalizedDuration: number | null = null;
  if (durationMs !== undefined && durationMs !== null) {
    const parsed = Math.round(Number(durationMs));
    if (Number.isFinite(parsed) && parsed > 0) {
      normalizedDuration = Math.min(parsed, MAX_AUDIO_DURATION_MS);
    }
  }

  return {
    mimeType: baseMime === 'audio/x-wav' ? 'audio/wav' : baseMime,
    extension: extMap[baseMime] || 'webm',
    durationMs: normalizedDuration,
  };
}

function clampCoord(value: unknown, label: string): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num < -0.02 || num > 1.02) {
    throw new MediaValidationError(`Coordenada inválida em ${label}.`);
  }
  return Math.min(1, Math.max(0, Math.round(num * 10000) / 10000));
}

function parsePoint(raw: unknown, label: string): DrawingPoint {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new MediaValidationError(`Ponto inválido em ${label}.`);
  }
  const rec = raw as Record<string, unknown>;
  return {
    x: clampCoord(rec.x, `${label}.x`),
    y: clampCoord(rec.y, `${label}.y`),
  };
}

export function validateDrawingData(input: unknown): DrawingOverlayData {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new MediaValidationError('Estrutura de desenho inválida.');
  }
  const obj = input as Record<string, unknown>;
  if (!Array.isArray(obj.strokes)) {
    throw new MediaValidationError('Lista de traços do desenho é obrigatória.');
  }
  if (obj.strokes.length > 150) {
    throw new MediaValidationError('O desenho excedeu o limite máximo de 150 anotações.');
  }

  const strokes: DrawingStroke[] = obj.strokes.map((rawStroke, index) => {
    if (!rawStroke || typeof rawStroke !== 'object' || Array.isArray(rawStroke)) {
      throw new MediaValidationError(`Anotação #${index + 1} inválida.`);
    }
    const item = rawStroke as Record<string, unknown>;
    const tool = typeof item.tool === 'string' ? item.tool.trim() : '';
    if (!['pen', 'highlighter', 'arrow', 'rect', 'circle', 'text'].includes(tool)) {
      throw new MediaValidationError(`Ferramenta de desenho não suportada: ${tool || 'desconhecida'}.`);
    }
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim().slice(0, 64) : `stroke-${index + 1}`;
    const color = typeof item.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(item.color.trim())
      ? item.color.trim().toUpperCase()
      : '#EF4444';
    const rawWidth = Number(item.width ?? 0.005);
    if (!Number.isFinite(rawWidth) || rawWidth < 0.001 || rawWidth > 0.05) {
      throw new MediaValidationError('Espessura do traço inválida.');
    }
    const width = Math.round(rawWidth * 10000) / 10000;

    if (tool === 'pen' || tool === 'highlighter') {
      if (!Array.isArray(item.points) || item.points.length < 1 || item.points.length > 1000) {
        throw new MediaValidationError('Traço livre de caneta inválido.');
      }
      return {
        id,
        tool,
        color,
        width,
        points: item.points.map((pt, ptIdx) => parsePoint(pt, `pen[${index}].points[${ptIdx}]`)),
      };
    }

    if (tool === 'arrow' || tool === 'rect' || tool === 'circle') {
      return {
        id,
        tool,
        color,
        width,
        start: parsePoint(item.start, `${tool}[${index}].start`),
        end: parsePoint(item.end, `${tool}[${index}].end`),
      };
    }

    const text = typeof item.text === 'string' ? item.text.trim() : '';
    if (!text || text.length > 180) {
      throw new MediaValidationError('Texto da anotação deve ter entre 1 e 180 caracteres.');
    }
    return {
      id,
      tool: 'text',
      color,
      width,
      start: parsePoint(item.start, `text[${index}].start`),
      text,
    };
  });

  return {
    version: 1,
    strokes,
    updatedAt: new Date().toISOString(),
  };
}

const MAX_PG_FALLBACK_ITEM_BYTES = 3 * 1024 * 1024;
const MAX_PG_FALLBACK_USAGE_RATIO = 0.78;

function shouldUsePgMirrorFallback(): boolean {
  if (process.env.MEDIA_PG_FALLBACK === 'false') return false;
  if (process.env.NODE_ENV === 'test' || process.env.NODE_TEST_CONTEXT) return false;
  if (process.env.MEDIA_PG_FALLBACK === 'true') return true;
  return Boolean(process.env.K_SERVICE);
}

async function getPgDatabaseUsageRatio(): Promise<number> {
  const limitMbRaw = Number.parseInt(process.env.CLOUD_SQL_DISK_LIMIT_MB || '1024', 10);
  const limitBytes = Math.max(128, Number.isFinite(limitMbRaw) ? limitMbRaw : 1024) * 1024 * 1024;
  const rows = await withDbRetry(() => db.execute(sql`SELECT pg_database_size(current_database())::bigint AS bytes`));
  const bytes = Number((rows as { rows?: Array<{ bytes?: unknown }> })?.rows?.[0]?.bytes ?? 0);
  return Number.isFinite(bytes) && bytes > 0 ? bytes / limitBytes : 0;
}

async function upsertPostgresMediaMirror(relPath: string, buffer: Buffer, mimeType: string): Promise<boolean> {
  if (buffer.length > MAX_PG_FALLBACK_ITEM_BYTES) return false;
  try {
    const usageRatio = await getPgDatabaseUsageRatio();
    if (usageRatio >= MAX_PG_FALLBACK_USAGE_RATIO) {
      console.warn('[PrivateStorage] Skipping PG fallback mirror because database capacity is near threshold.');
      return false;
    }
    const cleanRel = sanitizeRelativeStoragePath(relPath);
    const dataBase64 = buffer.toString('base64');
    await withDbRetry(() =>
      db
        .insert(privateMediaObjects)
        .values({
          objectPath: cleanRel,
          mimeType,
          sizeBytes: buffer.length,
          dataBase64,
        })
        .onConflictDoUpdate({
          target: privateMediaObjects.objectPath,
          set: {
            mimeType,
            sizeBytes: buffer.length,
            dataBase64,
          },
        }),
    );
    return true;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.warn(`[PrivateStorage] PG fallback mirror unavailable: ${msg.slice(0, 140)}`);
    return false;
  }
}

async function warmLocalCacheFromBuffer(relPath: string, buffer: Buffer): Promise<void> {
  try {
    const localFull = resolveLocalPath(relPath);
    await mkdir(path.dirname(localFull), { recursive: true });
    await writeFile(localFull, buffer);
  } catch {
    // Local disk cache is strictly best-effort.
  }
}

// Temporary PostgreSQL mirror read/fallback helper (used when Cloud Storage buckets are not yet active).
async function readFromPostgresMedia(storedPath: string): Promise<{ buffer: Buffer; mimeType: string }> {
  const cleanRel = sanitizeRelativeStoragePath(
    storedPath.startsWith(PG_PREFIX)
      ? storedPath.slice(PG_PREFIX.length)
      : storedPath.startsWith(LOCAL_PREFIX)
        ? storedPath.slice(LOCAL_PREFIX.length)
        : storedPath,
  );
  const [row] = await withDbRetry(() =>
    db
      .select({
        mimeType: privateMediaObjects.mimeType,
        dataBase64: privateMediaObjects.dataBase64,
      })
      .from(privateMediaObjects)
      .where(eq(privateMediaObjects.objectPath, cleanRel))
      .limit(1),
  );
  if (!row) {
    throw new PrivateMediaNotFoundError();
  }
  return {
    buffer: Buffer.from(row.dataBase64, 'base64'),
    mimeType: row.mimeType,
  };
}

export async function savePrivateFile(
  objectPath: string,
  buffer: Buffer,
  mimeType: string,
  tier: 'hot' | 'cold' = 'hot',
): Promise<string> {
  const cleanRel = sanitizeRelativeStoragePath(objectPath);

  if (isGcsStorageEnabled()) {
    const bucketName = tier === 'cold' ? COLD_BUCKET : HOT_BUCKET;
    try {
      const storage = getGcsClient();
      const file = storage.bucket(bucketName).file(cleanRel);
      await file.save(buffer, {
        resumable: false,
        validation: 'crc32c',
        metadata: {
          contentType: mimeType,
          cacheControl: 'private, no-store',
        },
      });
      return `${GCS_PREFIX}${bucketName}:${cleanRel}`;
    } catch (error) {
      if (process.env.GCS_STRICT === 'true') {
        throw error;
      }
      const errInfo = error as { code?: unknown };
      console.warn(
        `[PrivateStorage] GCS upload unavailable (${String(errInfo?.code ?? 'ERR')}); falling back to resilient local/PG private storage.`,
      );
    }
  }

  const localRel = tier === 'cold' && !cleanRel.startsWith('cold/') ? `cold/${cleanRel}` : cleanRel;
  const localFull = resolveLocalPath(localRel);
  await mkdir(path.dirname(localFull), { recursive: true });
  await writeFile(localFull, buffer);

  if (shouldUsePgMirrorFallback()) {
    const mirrored = await upsertPostgresMediaMirror(localRel, buffer, mimeType);
    if (mirrored) {
      return `${PG_PREFIX}${localRel}`;
    }
  }

  return `${LOCAL_PREFIX}${localRel}`;
}

export async function readPrivateFileBuffer(storedPath: string): Promise<Buffer> {
  const gcs = parseGcsStoredPath(storedPath);
  if (gcs) {
    const [contents] = await getGcsClient().bucket(gcs.bucketName).file(gcs.objectPath).download();
    return contents;
  }
  if (storedPath.startsWith(PG_PREFIX)) {
    const cleanRel = sanitizeRelativeStoragePath(storedPath.slice(PG_PREFIX.length));
    try {
      return await readFile(resolveLocalPath(cleanRel));
    } catch {
      const media = await readFromPostgresMedia(storedPath);
      void warmLocalCacheFromBuffer(cleanRel, media.buffer);
      return media.buffer;
    }
  }
  if (storedPath.startsWith(LOCAL_PREFIX)) {
    try {
      return await readFile(resolveLocalPath(storedPath));
    } catch (err) {
      try {
        const media = await readFromPostgresMedia(storedPath);
        void warmLocalCacheFromBuffer(storedPath.slice(LOCAL_PREFIX.length), media.buffer);
        return media.buffer;
      } catch {
        throw new PrivateMediaNotFoundError(
          err instanceof Error ? err.message : 'Arquivo local privado não encontrado.',
        );
      }
    }
  }
  try {
    return await readFile(resolveLocalPath(storedPath));
  } catch {
    const media = await readFromPostgresMedia(storedPath);
    return media.buffer;
  }
}

export async function copyPrivateFile(sourceStoredPath: string, targetObjectPath: string, mimeType: string): Promise<string> {
  const cleanTarget = sanitizeRelativeStoragePath(targetObjectPath);
  const sourceGcs = parseGcsStoredPath(sourceStoredPath);
  if (sourceGcs && isGcsStorageEnabled()) {
    try {
      const destFile = getGcsClient().bucket(HOT_BUCKET).file(cleanTarget);
      await getGcsClient().bucket(sourceGcs.bucketName).file(sourceGcs.objectPath).copy(destFile);
      return `${GCS_PREFIX}${HOT_BUCKET}:${cleanTarget}`;
    } catch (error) {
      if (process.env.GCS_STRICT === 'true') throw error;
    }
  }
  if (sourceStoredPath.startsWith(LOCAL_PREFIX) && !isGcsStorageEnabled()) {
    const localSource = resolveLocalPath(sourceStoredPath);
    const localTarget = resolveLocalPath(cleanTarget);
    await mkdir(path.dirname(localTarget), { recursive: true });
    await copyFile(localSource, localTarget);
    return `${LOCAL_PREFIX}${cleanTarget}`;
  }
  const buffer = await readPrivateFileBuffer(sourceStoredPath);
  return savePrivateFile(cleanTarget, buffer, mimeType, 'hot');
}

export async function movePrivateFileToColdBucket(
  sourceStoredPath: string,
  mimeType: string,
  targetObjectPath?: string,
): Promise<{ storedPath: string; storageUrl: string; bucketName: string }> {
  const sourceGcs = parseGcsStoredPath(sourceStoredPath);
  if (sourceGcs) {
    if (sourceGcs.bucketName === COLD_BUCKET) {
      return {
        storedPath: sourceStoredPath,
        storageUrl: toPrivateStorageUrl(sourceStoredPath),
        bucketName: COLD_BUCKET,
      };
    }
    const destObjectPath = sanitizeRelativeStoragePath(targetObjectPath || sourceGcs.objectPath);
    const srcFile = getGcsClient().bucket(sourceGcs.bucketName).file(sourceGcs.objectPath);
    const dstFile = getGcsClient().bucket(COLD_BUCKET).file(destObjectPath);
    await srcFile.copy(dstFile);
    await srcFile.delete({ ignoreNotFound: true }).catch(() => undefined);
    const storedPath = `${GCS_PREFIX}${COLD_BUCKET}:${destObjectPath}`;
    return {
      storedPath,
      storageUrl: toPrivateStorageUrl(storedPath),
      bucketName: COLD_BUCKET,
    };
  }

  const cleanRel = sanitizeRelativeStoragePath(
    targetObjectPath
    || (sourceStoredPath.startsWith(LOCAL_PREFIX)
      ? sourceStoredPath.slice(LOCAL_PREFIX.length)
      : sourceStoredPath.startsWith(PG_PREFIX)
        ? sourceStoredPath.slice(PG_PREFIX.length)
        : sourceStoredPath),
  ).replace(/^cold\//, '');

  const buffer = await readPrivateFileBuffer(sourceStoredPath);
  const coldStoredPath = await savePrivateFile(cleanRel, buffer, mimeType, 'cold');
  if (coldStoredPath !== sourceStoredPath) {
    await deletePrivateFile(sourceStoredPath);
  }
  return {
    storedPath: coldStoredPath,
    storageUrl: toPrivateStorageUrl(coldStoredPath),
    bucketName: COLD_BUCKET,
  };
}

export async function generatePrivateSignedUrl(storedPath: string, ttlSeconds?: number): Promise<string | null> {
  const gcs = parseGcsStoredPath(storedPath);
  if (!gcs) return null;
  const configuredTtl = Number.parseInt(process.env.MEDIA_STORAGE_SIGNED_URL_TTL_SECONDS || '900', 10);
  const effectiveTtl = Math.max(60, Math.min(3600, ttlSeconds || (Number.isFinite(configuredTtl) ? configuredTtl : 900)));
  try {
    const [signedUrl] = await getGcsClient()
      .bucket(gcs.bucketName)
      .file(gcs.objectPath)
      .getSignedUrl({
        version: 'v4',
        action: 'read',
        expires: Date.now() + effectiveTtl * 1000,
      });
    return signedUrl;
  } catch {
    return null;
  }
}

export async function deletePrivateFile(storedPath: string): Promise<void> {
  if (!storedPath) return;
  const gcs = parseGcsStoredPath(storedPath);
  if (gcs) {
    await getGcsClient()
      .bucket(gcs.bucketName)
      .file(gcs.objectPath)
      .delete({ ignoreNotFound: true })
      .catch(() => undefined);
    return;
  }
  const cleanRel = sanitizeRelativeStoragePath(
    storedPath.startsWith(PG_PREFIX)
      ? storedPath.slice(PG_PREFIX.length)
      : storedPath.startsWith(LOCAL_PREFIX)
        ? storedPath.slice(LOCAL_PREFIX.length)
        : storedPath,
  );
  await withDbRetry(() =>
    db.delete(privateMediaObjects).where(eq(privateMediaObjects.objectPath, cleanRel)),
  ).catch(() => undefined);
  await unlink(resolveLocalPath(cleanRel)).catch(() => undefined);
}

export async function streamPrivateFile(
  storedPath: string,
  mimeType: string,
  filename: string,
  res: Response,
  onError: (error: unknown) => void,
  disposition: 'inline' | 'attachment' = 'inline',
) {
  const safeFilename = sanitizeDownloadFilename(filename);
  const streamLocalFile = async (localFull: string) => {
    const info = await stat(localFull);
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Length', String(info.size));
    res.setHeader('Content-Disposition', `${disposition}; filename="${safeFilename}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const stream = createReadStream(localFull);
    stream.on('error', onError);
    stream.pipe(res);
  };

  try {
    const gcs = parseGcsStoredPath(storedPath);
    if (gcs) {
      const file = getGcsClient().bucket(gcs.bucketName).file(gcs.objectPath);
      const [metadata] = await file.getMetadata();
      res.setHeader('Content-Type', mimeType || String(metadata.contentType || 'application/octet-stream'));
      if (metadata.size) res.setHeader('Content-Length', String(metadata.size));
      res.setHeader('Content-Disposition', `${disposition}; filename="${safeFilename}"`);
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      const stream = file.createReadStream();
      stream.on('error', onError);
      stream.pipe(res);
      return;
    }

    if (storedPath.startsWith(LOCAL_PREFIX)) {
      const cleanRel = sanitizeRelativeStoragePath(storedPath.slice(LOCAL_PREFIX.length));
      try {
        await streamLocalFile(resolveLocalPath(cleanRel));
        return;
      } catch (localErr) {
        try {
          const media = await readFromPostgresMedia(storedPath);
          void warmLocalCacheFromBuffer(cleanRel, media.buffer);
          res.setHeader('Content-Type', mimeType || media.mimeType);
          res.setHeader('Content-Length', String(media.buffer.length));
          res.setHeader('Content-Disposition', `${disposition}; filename="${safeFilename}"`);
          res.setHeader('Cache-Control', 'private, no-store');
          res.setHeader('X-Content-Type-Options', 'nosniff');
          res.end(media.buffer);
          return;
        } catch {
          throw localErr;
        }
      }
    }

    if (storedPath.startsWith(PG_PREFIX)) {
      const cleanRel = sanitizeRelativeStoragePath(storedPath.slice(PG_PREFIX.length));
      try {
        await streamLocalFile(resolveLocalPath(cleanRel));
        return;
      } catch {
        // Not in local container cache yet; fall back to PG mirror and rehydrate cache.
      }
    }

    const media = await readFromPostgresMedia(storedPath);
    if (storedPath.startsWith(PG_PREFIX)) {
      const cleanRel = sanitizeRelativeStoragePath(storedPath.slice(PG_PREFIX.length));
      void warmLocalCacheFromBuffer(cleanRel, media.buffer);
    }
    res.setHeader('Content-Type', mimeType || media.mimeType);
    res.setHeader('Content-Length', String(media.buffer.length));
    res.setHeader('Content-Disposition', `${disposition}; filename="${safeFilename}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(media.buffer);
  } catch (error) {
    onError(error);
  }
}
