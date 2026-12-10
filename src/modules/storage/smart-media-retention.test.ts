import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyRetentionAction } from './media-retention.service.ts';
import { computeStorageProjection } from './storage-monitor.service.ts';
import storageRouter from './storage.routes.ts';

const MB = 1024 * 1024;

test('computeStorageProjection calculates days remaining and 80%/85% thresholds accurately', () => {
  // 72 MB used of 1024 MB = 952 MB free; 5 MB/day growth -> 190 days remaining
  const baseline = computeStorageProjection({
    databaseBytes: 72 * MB,
    totalLimitMb: 1024,
    snapshots: [
      { snapshotDate: '2026-11-12', databaseBytes: 42 * MB },
      { snapshotDate: '2026-11-18', databaseBytes: 72 * MB },
    ],
  });

  assert.equal(baseline.usedMb, 72);
  assert.equal(baseline.totalMb, 1024);
  assert.equal(baseline.freeMb, 952);
  assert.equal(baseline.dailyGrowthMb, 5);
  assert.equal(baseline.estimatedDaysRemaining, 190);
  assert.equal(baseline.warningThresholdReached, false);
  assert.equal(baseline.degradedMode, false);

  // 80% warning threshold (820 MB of 1024 MB = 80.1%)
  const warning = computeStorageProjection({
    databaseBytes: 820 * MB,
    totalLimitMb: 1024,
  });
  assert.equal(warning.warningThresholdReached, true);
  assert.equal(warning.degradedMode, false);

  // 85% degraded threshold (871 MB of 1024 MB = 85.1%)
  const degraded = computeStorageProjection({
    databaseBytes: 871 * MB,
    totalLimitMb: 1024,
  });
  assert.equal(degraded.warningThresholdReached, true);
  assert.equal(degraded.degradedMode, true);
});

test('classifyRetentionAction enforces 90d Hot->Cold, 1yr media deletion, 90d audio deletion, and 90d free-chat purge', () => {
  assert.equal(
    classifyRetentionAction({
      sourceTable: 'occurrence_attachments',
      attachmentType: 'IMAGE',
      retentionStatus: 'HOT',
      ageDays: 89.9,
    }),
    'NONE',
  );

  assert.equal(
    classifyRetentionAction({
      sourceTable: 'occurrence_attachments',
      attachmentType: 'IMAGE',
      retentionStatus: 'HOT',
      ageDays: 90,
    }),
    'MOVE_TO_COLD',
  );

  assert.equal(
    classifyRetentionAction({
      sourceTable: 'occurrence_attachments',
      attachmentType: 'DRAWING',
      retentionStatus: 'COLD',
      ageDays: 200,
    }),
    'NONE',
  );

  assert.equal(
    classifyRetentionAction({
      sourceTable: 'occurrence_attachments',
      attachmentType: 'IMAGE',
      retentionStatus: 'COLD',
      ageDays: 365,
    }),
    'DELETE_MEDIA_KEEP_METADATA',
  );

  assert.equal(
    classifyRetentionAction({
      sourceTable: 'occurrence_attachments',
      attachmentType: 'AUDIO',
      retentionStatus: 'HOT',
      ageDays: 89,
    }),
    'NONE',
  );

  assert.equal(
    classifyRetentionAction({
      sourceTable: 'occurrence_attachments',
      attachmentType: 'AUDIO',
      retentionStatus: 'HOT',
      ageDays: 90,
    }),
    'DELETE_AUDIO_KEEP_TRANSCRIPTION',
  );

  assert.equal(
    classifyRetentionAction({
      sourceTable: 'occurrence_attachments',
      attachmentType: 'IMAGE',
      retentionStatus: 'DELETED',
      ageDays: 400,
    }),
    'NONE',
  );

  assert.equal(
    classifyRetentionAction({
      sourceTable: 'communication_messages',
      ageDays: 89,
    }),
    'NONE',
  );

  assert.equal(
    classifyRetentionAction({
      sourceTable: 'communication_direct_messages',
      ageDays: 90,
    }),
    'DELETE_FREE_CHAT_MESSAGE',
  );

  assert.equal(
    classifyRetentionAction({
      sourceTable: 'copilot_conversations',
      ageDays: 89,
    }),
    'NONE',
  );

  assert.equal(
    classifyRetentionAction({
      sourceTable: 'copilot_conversations',
      ageDays: 90,
    }),
    'DELETE_FREE_CHAT_MESSAGE',
  );

  assert.equal(
    classifyRetentionAction({
      sourceTable: 'copilot_messages',
      ageDays: 90,
    }),
    'DELETE_FREE_CHAT_MESSAGE',
  );
});

test('storage admin routes block unauthenticated and non-ADMIN roles with 401/403', async () => {
  const runRoute = (method: 'get' | 'post', url: string, user?: { role: string }) =>
    new Promise<{ status: number; body: unknown }>((resolve, reject) => {
      let statusCode = 200;
      const req: any = {
        method: method.toUpperCase(),
        url,
        originalUrl: url,
        path: url,
        headers: {},
        user,
      };
      const res: any = {
        status(code: number) {
          statusCode = code;
          return this;
        },
        json(payload: unknown) {
          resolve({ status: statusCode, body: payload });
          return this;
        },
      };
      (storageRouter as any)(req, res, (err?: unknown) => {
        if (err) reject(err);
        else resolve({ status: 404, body: null });
      });
    });

  const unauthRes = await runRoute('get', '/admin/storage');
  assert.equal(unauthRes.status, 401);

  for (const forbiddenRole of ['OPERATOR', 'AUDITOR', 'SUPERVISOR']) {
    const res = await runRoute('get', '/admin/storage', { role: forbiddenRole });
    assert.equal(res.status, 403);
    const sweepRes = await runRoute('post', '/admin/storage/retention/run', { role: forbiddenRole });
    assert.equal(sweepRes.status, 403);
  }
});
