import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import { eq, sql } from 'drizzle-orm';
import { db, withDbRetry } from '../index.ts';
import {
  communicationDirectMessages,
  communicationMessages,
  occurrenceAttachments,
  privateMediaObjects,
} from '../schema.ts';
import {
  HOT_BUCKET,
  extractBucketName,
  isGcsStorageEnabled,
  savePrivateFile,
  toPrivateStorageUrl,
} from '../../lib/private-storage.ts';

export interface LegacyMediaMigrationResult {
  totalFound: number;
  migratedCount: number;
  deletedFromPgCount: number;
  storageMode: 'gcs' | 'local';
  targetBucket: string;
}

export async function migrateLegacyPostgresBlobs(limit = 500): Promise<LegacyMediaMigrationResult> {
  const rows = await withDbRetry(() =>
    db
      .select({
        id: privateMediaObjects.id,
        objectPath: privateMediaObjects.objectPath,
        mimeType: privateMediaObjects.mimeType,
        sizeBytes: privateMediaObjects.sizeBytes,
        dataBase64: privateMediaObjects.dataBase64,
      })
      .from(privateMediaObjects)
      .limit(limit),
  );

  let migratedCount = 0;
  let deletedFromPgCount = 0;

  for (const row of rows) {
    const buffer = Buffer.from(row.dataBase64, 'base64');
    const storedPath = await savePrivateFile(row.objectPath, buffer, row.mimeType, 'hot');
    const storageUrl = toPrivateStorageUrl(storedPath);
    const bucketName = extractBucketName(storedPath) || HOT_BUCKET;
    const legacyPgKey = `pg:${row.objectPath}`;

    // Update occurrence_attachments matching legacy path
    await withDbRetry(() =>
      db
        .update(occurrenceAttachments)
        .set({
          storagePath: storedPath,
          storageUrl,
          storageBucket: bucketName,
        })
        .where(
          sql`${occurrenceAttachments.storagePath} = ${legacyPgKey} OR ${occurrenceAttachments.storagePath} = ${row.objectPath}`,
        ),
    );

    await withDbRetry(() =>
      db
        .update(occurrenceAttachments)
        .set({
          originalImagePath: storedPath,
          originalImageUrl: storageUrl,
        })
        .where(
          sql`${occurrenceAttachments.originalImagePath} = ${legacyPgKey} OR ${occurrenceAttachments.originalImagePath} = ${row.objectPath}`,
        ),
    );

    // Update communications group & direct messages matching legacy path
    await withDbRetry(() =>
      db
        .update(communicationMessages)
        .set({ audioStoragePath: storedPath })
        .where(
          sql`${communicationMessages.audioStoragePath} = ${legacyPgKey} OR ${communicationMessages.audioStoragePath} = ${row.objectPath}`,
        ),
    );

    await withDbRetry(() =>
      db
        .update(communicationMessages)
        .set({ imageStoragePath: storedPath })
        .where(
          sql`${communicationMessages.imageStoragePath} = ${legacyPgKey} OR ${communicationMessages.imageStoragePath} = ${row.objectPath}`,
        ),
    );

    await withDbRetry(() =>
      db
        .update(communicationDirectMessages)
        .set({ audioStoragePath: storedPath })
        .where(
          sql`${communicationDirectMessages.audioStoragePath} = ${legacyPgKey} OR ${communicationDirectMessages.audioStoragePath} = ${row.objectPath}`,
        ),
    );

    await withDbRetry(() =>
      db
        .update(communicationDirectMessages)
        .set({ imageStoragePath: storedPath })
        .where(
          sql`${communicationDirectMessages.imageStoragePath} = ${legacyPgKey} OR ${communicationDirectMessages.imageStoragePath} = ${row.objectPath}`,
        ),
    );

    await withDbRetry(() =>
      db.delete(privateMediaObjects).where(eq(privateMediaObjects.id, row.id)),
    );

    migratedCount += 1;
    deletedFromPgCount += 1;
  }

  return {
    totalFound: rows.length,
    migratedCount,
    deletedFromPgCount,
    storageMode: isGcsStorageEnabled() ? 'gcs' : 'local',
    targetBucket: HOT_BUCKET,
  };
}

const isDirectExecution = Boolean(process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href);

if (isDirectExecution) {
  migrateLegacyPostgresBlobs(5000)
    .then((result) => {
      console.log('Legacy PostgreSQL media migration completed:', result);
    })
    .catch((error) => {
      console.error('Legacy PostgreSQL media migration failed:', error);
      process.exitCode = 1;
    });
}
