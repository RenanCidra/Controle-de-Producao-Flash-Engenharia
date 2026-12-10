import type { NextFunction, Request, Response } from 'express';
import { count, desc, eq, gte, sql } from 'drizzle-orm';
import { db, withDbRetry } from '../../db/index.ts';
import {
  mediaRetentionLog,
  occurrenceAttachments,
  privateMediaObjects,
  storageUsageSnapshots,
} from '../../db/schema.ts';
import {
  COLD_BUCKET,
  HOT_BUCKET,
  isGcsStorageEnabled,
} from '../../lib/private-storage.ts';
import { AuditService } from '../../services/audit.service.ts';

export const DEFAULT_CLOUD_SQL_DISK_LIMIT_MB = 1024;
export const WARNING_THRESHOLD_PERCENT = 80;
export const DEGRADED_THRESHOLD_PERCENT = 85;
export const DEGRADED_ERROR_MESSAGE = 'Armazenamento quase cheio - envie só texto por enquanto';

export interface StorageProjectionResult {
  usedBytes: number;
  usedMb: number;
  totalMb: number;
  freeMb: number;
  usedPercent: number;
  dailyGrowthMb: number;
  estimatedDaysRemaining: number | null;
  warningThresholdReached: boolean;
  degradedMode: boolean;
}

export interface StorageStatusSummary extends StorageProjectionResult {
  checkedAt: string;
  storageMode: 'gcs' | 'local';
  hotBucket: string;
  coldBucket: string;
}

export interface AdminStorageMetrics extends StorageStatusSummary {
  retentionSummary: {
    hotAttachments: number;
    coldAttachments: number;
    deletedAttachments: number;
    transcribedAudioCount: number;
    legacyPostgresBlobCount: number;
  };
  recentSnapshots: Array<{
    snapshotDate: string;
    usedMb: number;
  }>;
  recentRetentionLogs: Array<{
    id: number;
    attachmentId: number | null;
    sourceTable: string;
    sourceRecordId: number | null;
    status: string;
    movedAt: Date;
    reason: string;
    bucketName: string | null;
  }>;
  thresholds: {
    warningPercent: number;
    degradedPercent: number;
  };
  policySummary: {
    occurrencesText: string;
    imagesAndDrawings: string;
    audioRecordings: string;
    freeChatText: string;
    casualMedia: string;
  };
}

function getConfiguredDiskLimitMb(): number {
  const parsed = Number.parseFloat(process.env.CLOUD_SQL_DISK_LIMIT_MB || '');
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_CLOUD_SQL_DISK_LIMIT_MB;
}

export function computeStorageProjection(input: {
  databaseBytes: number;
  totalLimitMb?: number;
  snapshots?: Array<{ snapshotDate: string; databaseBytes: number }>;
}): StorageProjectionResult {
  const totalMb = input.totalLimitMb && input.totalLimitMb > 0 ? input.totalLimitMb : DEFAULT_CLOUD_SQL_DISK_LIMIT_MB;
  const usedBytes = Math.max(0, Math.round(Number(input.databaseBytes) || 0));
  const usedMb = Number((usedBytes / (1024 * 1024)).toFixed(2));
  const freeMb = Math.max(0, Number((totalMb - usedMb).toFixed(2)));
  const usedPercent = Number(Math.min(100, (usedMb / totalMb) * 100).toFixed(1));

  const sorted = [...(input.snapshots || [])]
    .filter((s) => Number.isFinite(s.databaseBytes) && s.snapshotDate)
    .sort((a, b) => a.snapshotDate.localeCompare(b.snapshotDate));

  let dailyGrowthMb = 0;
  if (sorted.length >= 2) {
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    const firstMs = Date.parse(`${first.snapshotDate}T00:00:00.000Z`);
    const lastMs = Date.parse(`${last.snapshotDate}T00:00:00.000Z`);
    const daysSpan = Math.max(1, Math.round((lastMs - firstMs) / (24 * 60 * 60 * 1000)));
    const deltaMb = (last.databaseBytes - first.databaseBytes) / (1024 * 1024);
    dailyGrowthMb = deltaMb > 0 ? Number((deltaMb / daysSpan).toFixed(2)) : 0;
  }

  const estimatedDaysRemaining = dailyGrowthMb > 0
    ? Math.max(0, Math.floor(freeMb / dailyGrowthMb))
    : null;

  return {
    usedBytes,
    usedMb,
    totalMb,
    freeMb,
    usedPercent,
    dailyGrowthMb,
    estimatedDaysRemaining,
    warningThresholdReached: usedPercent >= WARNING_THRESHOLD_PERCENT,
    degradedMode: usedPercent >= DEGRADED_THRESHOLD_PERCENT,
  };
}

const CACHE_TTL_MS = 15_000;
let cachedStatus: { value: StorageStatusSummary; expiresAt: number } | null = null;
const lastAlertDateByThreshold: Record<'WARNING_80' | 'DEGRADED_85', string | null> = {
  WARNING_80: null,
  DEGRADED_85: null,
};

export function invalidateStorageStatusCache() {
  cachedStatus = null;
}

async function queryCurrentDatabaseBytes(): Promise<number> {
  const result = await withDbRetry(() =>
    db.execute<{ db_bytes: string | number }>(sql`SELECT pg_database_size(current_database()) AS db_bytes`),
  );
  const raw = result.rows?.[0]?.db_bytes;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

async function upsertTodaySnapshot(databaseBytes: number, todayDate: string): Promise<void> {
  try {
    await withDbRetry(() =>
      db
        .insert(storageUsageSnapshots)
        .values({
          snapshotDate: todayDate,
          databaseBytes,
          recordedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: storageUsageSnapshots.snapshotDate,
          set: {
            databaseBytes,
            recordedAt: new Date(),
          },
        }),
    );
  } catch {
    // Table may not be migrated yet in early startup; never fail media checks because of snapshot logging.
  }
}

async function readRecentSnapshots(days = 7): Promise<Array<{ snapshotDate: string; databaseBytes: number }>> {
  try {
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const rows = await withDbRetry(() =>
      db
        .select({
          snapshotDate: storageUsageSnapshots.snapshotDate,
          databaseBytes: storageUsageSnapshots.databaseBytes,
        })
        .from(storageUsageSnapshots)
        .where(gte(storageUsageSnapshots.snapshotDate, cutoff))
        .orderBy(storageUsageSnapshots.snapshotDate),
    );
    return rows;
  } catch {
    return [];
  }
}

async function emitThresholdAlertsIfNeeded(projection: StorageProjectionResult, todayDate: string): Promise<void> {
  if (projection.degradedMode && lastAlertDateByThreshold.DEGRADED_85 !== todayDate) {
    lastAlertDateByThreshold.DEGRADED_85 = todayDate;
    console.warn(`[StorageMonitor] ALERTA CRÍTICO (${projection.usedPercent}%): Modo degradado ativado — apenas envio de texto liberado.`);
    await AuditService.record({
      userId: 'SYSTEM_MONITOR',
      action: 'STORAGE_DEGRADED_85',
      entity: 'STORAGE_CAPACITY',
      entityId: todayDate,
      details: {
        alertLevel: 'DEGRADED_85',
        usedPercent: projection.usedPercent,
        usedMb: projection.usedMb,
        totalMb: projection.totalMb,
      },
      status: 'SUCCESS',
    });
  } else if (projection.warningThresholdReached && lastAlertDateByThreshold.WARNING_80 !== todayDate) {
    lastAlertDateByThreshold.WARNING_80 = todayDate;
    console.warn(`[StorageMonitor] ALERTA (${projection.usedPercent}%): Uso de disco acima de 80%.`);
    await AuditService.record({
      userId: 'SYSTEM_MONITOR',
      action: 'STORAGE_WARNING_80',
      entity: 'STORAGE_CAPACITY',
      entityId: todayDate,
      details: {
        alertLevel: 'WARNING_80',
        usedPercent: projection.usedPercent,
        usedMb: projection.usedMb,
        totalMb: projection.totalMb,
      },
      status: 'SUCCESS',
    });
  }
}

export async function getStorageUploadStatus(forceRefresh = false): Promise<StorageStatusSummary> {
  const now = Date.now();
  if (!forceRefresh && cachedStatus && now < cachedStatus.expiresAt) {
    return cachedStatus.value;
  }

  const todayDate = new Date().toISOString().slice(0, 10);
  let databaseBytes = 0;
  try {
    databaseBytes = await queryCurrentDatabaseBytes();
    await upsertTodaySnapshot(databaseBytes, todayDate);
  } catch (error) {
    console.warn('[StorageMonitor] Não foi possível consultar tamanho atual do banco:', (error as Error)?.message || error);
  }

  const snapshots = await readRecentSnapshots(7);
  const projection = computeStorageProjection({
    databaseBytes,
    totalLimitMb: getConfiguredDiskLimitMb(),
    snapshots,
  });

  await emitThresholdAlertsIfNeeded(projection, todayDate);

  const summary: StorageStatusSummary = {
    ...projection,
    checkedAt: new Date(now).toISOString(),
    storageMode: isGcsStorageEnabled() ? 'gcs' : 'local',
    hotBucket: HOT_BUCKET,
    coldBucket: COLD_BUCKET,
  };

  cachedStatus = {
    value: summary,
    expiresAt: now + CACHE_TTL_MS,
  };

  return summary;
}

export async function requireMediaUploadCapacity(_req: Request, res: Response, next: NextFunction) {
  try {
    const status = await getStorageUploadStatus();
    if (status.degradedMode) {
      return res.status(507).json({
        error: DEGRADED_ERROR_MESSAGE,
        code: 'STORAGE_DEGRADED_MODE',
        degradedMode: true,
        usedPercent: status.usedPercent,
        usedMb: status.usedMb,
        totalMb: status.totalMb,
      });
    }
    return next();
  } catch {
    // Fail open only if capacity query fails transiently so factory operations aren't deadlocked.
    return next();
  }
}

export async function getAdminStorageMetrics(): Promise<AdminStorageMetrics> {
  const status = await getStorageUploadStatus(true);
  const snapshots = await readRecentSnapshots(14);

  let hotAttachments = 0;
  let coldAttachments = 0;
  let deletedAttachments = 0;
  let transcribedAudioCount = 0;
  let legacyPostgresBlobCount = 0;
  let recentRetentionLogs: AdminStorageMetrics['recentRetentionLogs'] = [];

  try {
    const [statusCounts, audioTranscribed, legacyCount, logs] = await Promise.all([
      db
        .select({
          retentionStatus: occurrenceAttachments.retentionStatus,
          total: count(),
        })
        .from(occurrenceAttachments)
        .groupBy(occurrenceAttachments.retentionStatus),
      db
        .select({ total: count() })
        .from(occurrenceAttachments)
        .where(sql`${occurrenceAttachments.type} = 'AUDIO' AND ${occurrenceAttachments.transcriptionText} IS NOT NULL`),
      db.select({ total: count() }).from(privateMediaObjects),
      db
        .select({
          id: mediaRetentionLog.id,
          attachmentId: mediaRetentionLog.attachmentId,
          sourceTable: mediaRetentionLog.sourceTable,
          sourceRecordId: mediaRetentionLog.sourceRecordId,
          status: mediaRetentionLog.status,
          movedAt: mediaRetentionLog.movedAt,
          reason: mediaRetentionLog.reason,
          bucketName: mediaRetentionLog.bucketName,
        })
        .from(mediaRetentionLog)
        .orderBy(desc(mediaRetentionLog.movedAt), desc(mediaRetentionLog.id))
        .limit(20),
    ]);

    for (const row of statusCounts) {
      if (row.retentionStatus === 'HOT') hotAttachments = Number(row.total);
      if (row.retentionStatus === 'COLD') coldAttachments = Number(row.total);
      if (row.retentionStatus === 'DELETED') deletedAttachments = Number(row.total);
    }
    transcribedAudioCount = Number(audioTranscribed[0]?.total || 0);
    legacyPostgresBlobCount = Number(legacyCount[0]?.total || 0);
    recentRetentionLogs = logs;
  } catch (error) {
    console.warn('[StorageMonitor] Falha ao consultar contadores detalhados de retenção:', (error as Error)?.message || error);
  }

  return {
    ...status,
    retentionSummary: {
      hotAttachments,
      coldAttachments,
      deletedAttachments,
      transcribedAudioCount,
      legacyPostgresBlobCount,
    },
    recentSnapshots: snapshots.map((s) => ({
      snapshotDate: s.snapshotDate,
      usedMb: Number((s.databaseBytes / (1024 * 1024)).toFixed(2)),
    })),
    recentRetentionLogs,
    thresholds: {
      warningPercent: WARNING_THRESHOLD_PERCENT,
      degradedPercent: DEGRADED_THRESHOLD_PERCENT,
    },
    policySummary: {
      occurrencesText: 'Permanente no PostgreSQL (prova de auditoria fabril)',
      imagesAndDrawings: 'Bucket Hot (0–90 dias) → Bucket Cold (90–365 dias) → Exclusão de mídia após 1 ano mantendo metadados',
      audioRecordings: 'Bucket Hot (0–90 dias) + Transcrição imediata (Gemini 4 Hydrogen) → Exclusão do áudio após 90 dias mantendo transcrição permanente',
      freeChatText: 'Exclusão automática após 90 dias (texto e anexos de conversa sem ocorrência vinculada)',
      casualMedia: 'Não persistir figurinhas/memes/conversa informal',
    },
  };
}

// Keep unused drizzle import checker happy if needed
void eq;
