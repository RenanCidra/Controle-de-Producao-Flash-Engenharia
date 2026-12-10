import { and, inArray, lte, ne } from 'drizzle-orm';
import { db, withDbRetry } from '../../db/index.ts';
import {
  communicationDirectMessages,
  communicationMessages,
  copilotConversations,
  copilotMessages,
  mediaRetentionLog,
  occurrenceAttachments,
} from '../../db/schema.ts';
import {
  COLD_BUCKET,
  deletePrivateFile,
  movePrivateFileToColdBucket,
} from '../../lib/private-storage.ts';
import { AuditService } from '../../services/audit.service.ts';
import {
  getStorageUploadStatus,
  invalidateStorageStatusCache,
} from './storage-monitor.service.ts';

export type RetentionAction =
  | 'NONE'
  | 'MOVE_TO_COLD'
  | 'DELETE_MEDIA_KEEP_METADATA'
  | 'DELETE_AUDIO_KEEP_TRANSCRIPTION'
  | 'DELETE_FREE_CHAT_MESSAGE';

export interface RetentionSweepResult {
  executedAt: string;
  movedToColdCount: number;
  deletedImagesCount: number;
  deletedAudioCount: number;
  deletedFreeChatCount: number;
  deletedCopilotChatsCount: number;
  errorsCount: number;
}

export function classifyRetentionAction(input: {
  sourceTable:
    | 'occurrence_attachments'
    | 'communication_messages'
    | 'communication_direct_messages'
    | 'copilot_conversations'
    | 'copilot_messages';
  attachmentType?: string | null;
  retentionStatus?: string | null;
  ageDays: number;
}): RetentionAction {
  if (
    input.sourceTable === 'communication_messages'
    || input.sourceTable === 'communication_direct_messages'
    || input.sourceTable === 'copilot_conversations'
    || input.sourceTable === 'copilot_messages'
  ) {
    return input.ageDays >= 90 ? 'DELETE_FREE_CHAT_MESSAGE' : 'NONE';
  }

  if (input.retentionStatus === 'DELETED') {
    return 'NONE';
  }

  const normalizedType = String(input.attachmentType || '').toUpperCase();
  if (normalizedType === 'AUDIO') {
    return input.ageDays >= 90 ? 'DELETE_AUDIO_KEEP_TRANSCRIPTION' : 'NONE';
  }

  if (normalizedType === 'IMAGE' || normalizedType === 'DRAWING' || normalizedType === 'FILE') {
    if (input.ageDays >= 365) {
      return 'DELETE_MEDIA_KEEP_METADATA';
    }
    if (input.ageDays >= 90 && input.retentionStatus !== 'COLD') {
      return 'MOVE_TO_COLD';
    }
  }

  return 'NONE';
}

function diffDays(now: Date, createdAt: Date | string): number {
  const createdMs = createdAt instanceof Date ? createdAt.getTime() : new Date(createdAt).getTime();
  return Math.max(0, (now.getTime() - createdMs) / (24 * 60 * 60 * 1000));
}

export async function runDailyMediaRetentionSweep(
  now = new Date(),
  triggeredBy?: { userId?: string; userEmail?: string },
): Promise<RetentionSweepResult> {
  const cutoff90Days = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
  let movedToColdCount = 0;
  let deletedImagesCount = 0;
  let deletedAudioCount = 0;
  let deletedFreeChatCount = 0;
  let deletedCopilotChatsCount = 0;
  let errorsCount = 0;

  // 1. Evaluate occurrence attachments >= 90 days old
  const attachmentCandidates = await withDbRetry(() =>
    db
      .select({
        id: occurrenceAttachments.id,
        occurrenceId: occurrenceAttachments.occurrenceId,
        type: occurrenceAttachments.type,
        storagePath: occurrenceAttachments.storagePath,
        originalImagePath: occurrenceAttachments.originalImagePath,
        mimeType: occurrenceAttachments.mimeType,
        retentionStatus: occurrenceAttachments.retentionStatus,
        createdAt: occurrenceAttachments.createdAt,
      })
      .from(occurrenceAttachments)
      .where(
        and(
          ne(occurrenceAttachments.retentionStatus, 'DELETED'),
          lte(occurrenceAttachments.createdAt, cutoff90Days),
        ),
      ),
  );

  for (const att of attachmentCandidates) {
    const ageDays = diffDays(now, att.createdAt);
    const action = classifyRetentionAction({
      sourceTable: 'occurrence_attachments',
      attachmentType: att.type,
      retentionStatus: att.retentionStatus,
      ageDays,
    });

    if (action === 'NONE') continue;

    try {
      if (action === 'MOVE_TO_COLD') {
        const mimeType = att.mimeType || 'image/jpeg';
        let nextStoragePath = att.storagePath;
        let nextStorageUrl: string | null = null;
        let nextOriginalPath = att.originalImagePath;
        let nextOriginalUrl: string | null = null;

        if (att.storagePath) {
          const moved = await movePrivateFileToColdBucket(att.storagePath, mimeType);
          nextStoragePath = moved.storedPath;
          nextStorageUrl = moved.storageUrl;
        }
        if (att.originalImagePath && att.originalImagePath !== att.storagePath) {
          const movedOrig = await movePrivateFileToColdBucket(att.originalImagePath, mimeType);
          nextOriginalPath = movedOrig.storedPath;
          nextOriginalUrl = movedOrig.storageUrl;
        } else if (att.originalImagePath) {
          nextOriginalPath = nextStoragePath;
          nextOriginalUrl = nextStorageUrl;
        }

        await withDbRetry(() =>
          db
            .update(occurrenceAttachments)
            .set({
              storagePath: nextStoragePath,
              storageUrl: nextStorageUrl,
              originalImagePath: nextOriginalPath,
              originalImageUrl: nextOriginalUrl,
              storageBucket: COLD_BUCKET,
              retentionStatus: 'COLD',
            })
            .where(eqId(occurrenceAttachments.id, att.id)),
        );

        await withDbRetry(() =>
          db.insert(mediaRetentionLog).values({
            attachmentId: att.id,
            sourceTable: 'occurrence_attachments',
            sourceRecordId: att.id,
            status: 'COLD',
            reason: 'IMAGE_AGE_90_DAYS',
            bucketName: COLD_BUCKET,
          }),
        );
        movedToColdCount += 1;
      } else if (action === 'DELETE_AUDIO_KEEP_TRANSCRIPTION') {
        if (att.storagePath) {
          await deletePrivateFile(att.storagePath);
        }
        if (att.originalImagePath && att.originalImagePath !== att.storagePath) {
          await deletePrivateFile(att.originalImagePath);
        }

        await withDbRetry(() =>
          db
            .update(occurrenceAttachments)
            .set({
              storagePath: null,
              storageUrl: null,
              originalImagePath: null,
              originalImageUrl: null,
              storageBucket: null,
              retentionStatus: 'DELETED',
            })
            .where(eqId(occurrenceAttachments.id, att.id)),
        );

        await withDbRetry(() =>
          db.insert(mediaRetentionLog).values({
            attachmentId: att.id,
            sourceTable: 'occurrence_attachments',
            sourceRecordId: att.id,
            status: 'DELETED',
            reason: 'AUDIO_AGE_90_DAYS_TRANSCRIPTION_KEPT',
            bucketName: null,
          }),
        );
        deletedAudioCount += 1;
      } else if (action === 'DELETE_MEDIA_KEEP_METADATA') {
        if (att.storagePath) {
          await deletePrivateFile(att.storagePath);
        }
        if (att.originalImagePath && att.originalImagePath !== att.storagePath) {
          await deletePrivateFile(att.originalImagePath);
        }

        await withDbRetry(() =>
          db
            .update(occurrenceAttachments)
            .set({
              storagePath: null,
              storageUrl: null,
              originalImagePath: null,
              originalImageUrl: null,
              storageBucket: null,
              retentionStatus: 'DELETED',
            })
            .where(eqId(occurrenceAttachments.id, att.id)),
        );

        await withDbRetry(() =>
          db.insert(mediaRetentionLog).values({
            attachmentId: att.id,
            sourceTable: 'occurrence_attachments',
            sourceRecordId: att.id,
            status: 'DELETED',
            reason: 'MEDIA_AGE_365_DAYS',
            bucketName: null,
          }),
        );
        deletedImagesCount += 1;
      }
    } catch (error) {
      errorsCount += 1;
      console.warn('[MediaRetention] Erro ao aplicar retenção em anexo:', att.id, (error as Error)?.message || error);
    }
  }

  // 2. Purge free chat messages (group & direct) older than 90 days along with attached media files
  try {
    const expiredGroupRows = await withDbRetry(() =>
      db
        .select({
          id: communicationMessages.id,
          audioStoragePath: communicationMessages.audioStoragePath,
          imageStoragePath: communicationMessages.imageStoragePath,
        })
        .from(communicationMessages)
        .where(lte(communicationMessages.createdAt, cutoff90Days)),
    );

    if (expiredGroupRows.length > 0) {
      const groupIdsToDelete: number[] = [];
      for (const row of expiredGroupRows) {
        if (row.audioStoragePath) {
          await deletePrivateFile(row.audioStoragePath).catch(() => undefined);
          await db.insert(mediaRetentionLog).values({
            attachmentId: null,
            sourceTable: 'communication_messages',
            sourceRecordId: row.id,
            status: 'DELETED',
            reason: 'FREE_CHAT_AUDIO_AGE_90_DAYS',
            bucketName: null,
          }).catch(() => undefined);
        }
        if (row.imageStoragePath) {
          await deletePrivateFile(row.imageStoragePath).catch(() => undefined);
          await db.insert(mediaRetentionLog).values({
            attachmentId: null,
            sourceTable: 'communication_messages',
            sourceRecordId: row.id,
            status: 'DELETED',
            reason: 'FREE_CHAT_IMAGE_AGE_90_DAYS',
            bucketName: null,
          }).catch(() => undefined);
        }
        groupIdsToDelete.push(row.id);
      }

      await withDbRetry(() =>
        db.delete(communicationMessages).where(inArray(communicationMessages.id, groupIdsToDelete)),
      );
      deletedFreeChatCount += groupIdsToDelete.length;
    }

    const expiredDirectRows = await withDbRetry(() =>
      db
        .select({
          id: communicationDirectMessages.id,
          audioStoragePath: communicationDirectMessages.audioStoragePath,
          imageStoragePath: communicationDirectMessages.imageStoragePath,
        })
        .from(communicationDirectMessages)
        .where(lte(communicationDirectMessages.createdAt, cutoff90Days)),
    );

    if (expiredDirectRows.length > 0) {
      const directIdsToDelete: number[] = [];
      for (const row of expiredDirectRows) {
        if (row.audioStoragePath) {
          await deletePrivateFile(row.audioStoragePath).catch(() => undefined);
          await db.insert(mediaRetentionLog).values({
            attachmentId: null,
            sourceTable: 'communication_direct_messages',
            sourceRecordId: row.id,
            status: 'DELETED',
            reason: 'FREE_CHAT_AUDIO_AGE_90_DAYS',
            bucketName: null,
          }).catch(() => undefined);
        }
        if (row.imageStoragePath) {
          await deletePrivateFile(row.imageStoragePath).catch(() => undefined);
          await db.insert(mediaRetentionLog).values({
            attachmentId: null,
            sourceTable: 'communication_direct_messages',
            sourceRecordId: row.id,
            status: 'DELETED',
            reason: 'FREE_CHAT_IMAGE_AGE_90_DAYS',
            bucketName: null,
          }).catch(() => undefined);
        }
        directIdsToDelete.push(row.id);
      }

      await withDbRetry(() =>
        db.delete(communicationDirectMessages).where(inArray(communicationDirectMessages.id, directIdsToDelete)),
      );
      deletedFreeChatCount += directIdsToDelete.length;
    }
  } catch (error) {
    errorsCount += 1;
    console.warn('[MediaRetention] Falha ao limpar chat livre >90 dias:', (error as Error)?.message || error);
  }

  // 3. Purge Assistant Flash (copilot) conversations & messages older than 90 days
  try {
    const deletedMessages = await withDbRetry(() =>
      db
        .delete(copilotMessages)
        .where(lte(copilotMessages.createdAt, cutoff90Days))
        .returning({ id: copilotMessages.id }),
    );
    const deletedConversations = await withDbRetry(() =>
      db
        .delete(copilotConversations)
        .where(lte(copilotConversations.updatedAt, cutoff90Days))
        .returning({ id: copilotConversations.id }),
    );
    deletedCopilotChatsCount = deletedMessages.length + deletedConversations.length;
  } catch (error) {
    errorsCount += 1;
    console.warn('[MediaRetention] Falha ao limpar histórico do Assistente Flash >90 dias:', (error as Error)?.message || error);
  }

  invalidateStorageStatusCache();
  await getStorageUploadStatus(true).catch(() => undefined);

  const result: RetentionSweepResult = {
    executedAt: now.toISOString(),
    movedToColdCount,
    deletedImagesCount,
    deletedAudioCount,
    deletedFreeChatCount,
    deletedCopilotChatsCount,
    errorsCount,
  };

  await AuditService.record({
    userId: triggeredBy?.userId || 'SYSTEM_RETENTION_CRON',
    userEmail: triggeredBy?.userEmail || null,
    action: 'MEDIA_RETENTION_SWEEP',
    entity: 'MEDIA_RETENTION',
    entityId: now.toISOString().slice(0, 10),
    details: { ...result },
    status: errorsCount > 0 ? 'FAILURE' : 'SUCCESS',
  });

  return result;
}

function eqId<T>(col: T, id: number) {
  return inArray(col as any, [id]);
}

let retentionTimer: ReturnType<typeof setInterval> | null = null;
let retentionInitialTimer: ReturnType<typeof setTimeout> | null = null;
let retentionInFlight = false;

export function startMediaRetentionWorker(intervalMs = 24 * 60 * 60 * 1000) {
  if (retentionTimer) return;
  const runSafe = async () => {
    if (retentionInFlight) return;
    retentionInFlight = true;
    try {
      await runDailyMediaRetentionSweep();
    } catch (error) {
      console.error('[MediaRetention] Execução diária falhou:', error);
    } finally {
      retentionInFlight = false;
    }
  };

  // Run first check 30s after boot so startup remains instant, then every 24h
  retentionInitialTimer = setTimeout(() => {
    void runSafe();
  }, 30_000);
  retentionInitialTimer.unref?.();

  retentionTimer = setInterval(() => {
    void runSafe();
  }, intervalMs);
  retentionTimer.unref?.();
}

export function stopMediaRetentionWorker() {
  if (retentionInitialTimer) {
    clearTimeout(retentionInitialTimer);
    retentionInitialTimer = null;
  }
  if (retentionTimer) {
    clearInterval(retentionTimer);
    retentionTimer = null;
  }
}
