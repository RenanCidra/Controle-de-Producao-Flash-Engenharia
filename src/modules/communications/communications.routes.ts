import express, { Router, type Request, type RequestHandler, type Response, type NextFunction } from 'express';
import { randomUUID } from 'node:crypto';
import { and, asc, count, desc, eq, gt, ilike, inArray, isNull, lt, ne, or, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import { createPool, db, withDbRetry } from '../../db/index.ts';
import { communicationDirectConversations, communicationDirectMembers, communicationDirectMessages, communicationEvents, communicationGroupMembers, communicationGroups, communicationMessages, communicationMessageReactions, communicationMessageUserActions, users } from '../../db/schema.ts';
import { requirePermission } from '../../middleware/access-control.ts';
import type { AuthenticatedRequest } from '../../middleware/auth.middleware.ts';
import { allowBodyFields } from '../../middleware/request-protection.ts';
import {
  MAX_IMAGE_BYTES,
  MediaValidationError,
  deletePrivateFile,
  savePrivateFile,
  sendPrivateStreamError,
  streamPrivateFile,
  validateDrawingData,
  validateImageUpload,
} from '../../lib/private-storage.ts';
import { AuditService } from '../../services/audit.service.ts';
import { transcribeAudioBuffer } from '../storage/audio-transcription.service.ts';
import { requireMediaUploadCapacity } from '../storage/storage-monitor.service.ts';
import { NotificationsService } from '../notifications/notifications.service.ts';
import { emitCommunicationChange, subscribeToCommunicationChanges } from './communication-events.ts';

const router = Router();
router.use(requirePermission('communications:read'));
const MESSAGE_PAGE_SIZE = 30;
const MESSAGE_EDIT_WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_AUDIO_BYTES = 5 * 1024 * 1024;
const MAX_AUDIO_DURATION_MS = 120_000;
const AUDIO_MIME_TYPES = new Set(['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg']);
const IMAGE_RAW_TYPES = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'];
const REACTION_EMOJIS = new Set(['👍', '❤️', '😂', '😮', '😢', '🙏']);
const asyncHandler = (handler: (req: AuthenticatedRequest, res: Response) => Promise<unknown>): RequestHandler =>
  (req, res, next) => { void handler(req as AuthenticatedRequest, res).catch(next); };

router.get('/events', asyncHandler(async (req, res) => {
  const groupId = typeof req.query.groupId === 'string' ? Number(req.query.groupId) : null;
  const directId = typeof req.query.directId === 'string' ? Number(req.query.directId) : null;
  if ((groupId === null) === (directId === null) || (groupId !== null && (!Number.isSafeInteger(groupId) || groupId < 1)) || (directId !== null && (!Number.isSafeInteger(directId) || directId < 1))) {
    return res.status(400).json({ error: 'Informe um grupo ou uma conversa válida.' });
  }
  const authorized = groupId !== null
    ? await isGroupMember(groupId, req.user!.userId)
    : await isDirectMember(directId!, req.user!.userId);
  if (!authorized) return res.status(404).json({ error: 'Conversa não encontrada.' });

  const scopeId = groupId ?? directId!;
  const kind = groupId !== null ? 'group' : 'direct';
  let latestEventId = 0;
  try {
    const [latest] = await db.select({ id: communicationEvents.id })
      .from(communicationEvents)
      .where(and(eq(communicationEvents.kind, kind), eq(communicationEvents.scopeId, scopeId)))
      .orderBy(desc(communicationEvents.id))
      .limit(1);
    if (latest?.id) latestEventId = latest.id;
  } catch { /* communication_events may not exist yet on unmigrated environments */ }

  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  res.write(`event: ready\ndata: ${JSON.stringify({ latestEventId })}\n\n`);

  let closed = false;
  let membershipCheck: NodeJS.Timeout | null = null;
  let heartbeat: NodeJS.Timeout | null = null;
  let unsubscribe: () => void = () => {};
  const close = () => {
    if (closed) return;
    closed = true;
    if (membershipCheck) clearInterval(membershipCheck);
    if (heartbeat) clearInterval(heartbeat);
    unsubscribe();
  };
  const sendEvent = (event: { eventId?: number; messageId: number; eventType?: string }) => {
    if (!closed) res.write(`event: messages-changed\ndata: ${JSON.stringify({ eventId: event.eventId, messageId: event.messageId, eventType: event.eventType })}\n\n`);
  };
  unsubscribe = subscribeToCommunicationChanges((event) => {
    if ((groupId !== null && event.kind === 'group' && event.scopeId === groupId) || (directId !== null && event.kind === 'direct' && event.scopeId === directId)) sendEvent(event);
  });
  membershipCheck = setInterval(() => {
    void (groupId !== null ? isGroupMember(groupId, req.user!.userId) : isDirectMember(directId!, req.user!.userId))
      .then((stillMember) => { if (!stillMember) { close(); res.end(); } })
      .catch(() => undefined);
  }, 60_000);
  heartbeat = setInterval(() => { if (!closed) res.write(': keep-alive\n\n'); }, 20_000);
  res.on('close', close);
}));

router.get('/events/history', asyncHandler(async (req, res) => {
  const groupId = typeof req.query.groupId === 'string' ? Number(req.query.groupId) : null;
  const directId = typeof req.query.directId === 'string' ? Number(req.query.directId) : null;
  const afterEventId = typeof req.query.afterEventId === 'string' ? Number(req.query.afterEventId) : 0;
  const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 100;
  if ((groupId === null) === (directId === null) || !Number.isSafeInteger(afterEventId) || afterEventId < 0 || !Number.isSafeInteger(limit) || limit < 1) {
    return res.status(400).json({ error: 'Informe uma conversa e um cursor de evento válidos.' });
  }
  const scopeId = groupId ?? directId!;
  const kind = groupId !== null ? 'group' : 'direct';
  const authorized = groupId !== null
    ? await isGroupMember(scopeId, req.user!.userId)
    : await isDirectMember(scopeId, req.user!.userId);
  if (!authorized) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const events = await db.select({ id: communicationEvents.id, kind: communicationEvents.kind, scopeId: communicationEvents.scopeId, messageId: communicationEvents.messageId, eventType: communicationEvents.eventType, createdAt: communicationEvents.createdAt })
    .from(communicationEvents)
    .where(and(eq(communicationEvents.kind, kind), eq(communicationEvents.scopeId, scopeId), gt(communicationEvents.id, afterEventId)))
    .orderBy(asc(communicationEvents.id))
    .limit(Math.min(limit, 200));
  return res.status(200).json(events);
}));

function messagePageOptions(req: Request) {
  const rawBefore = req.query.beforeId, rawAfter = req.query.afterId, rawChangedAfter = req.query.changedAfter;
  const beforeId = typeof rawBefore === 'string' ? Number(rawBefore) : null;
  const afterId = typeof rawAfter === 'string' ? Number(rawAfter) : null;
  const parsedChangedAfter = typeof rawChangedAfter === 'string' ? new Date(rawChangedAfter) : null;
  // Keep a small overlap because the client cursor is wall-clock based and a
  // message can commit between the database snapshot and cursor persistence.
  const changedAfterDate = parsedChangedAfter && Number.isFinite(parsedChangedAfter.getTime())
    ? new Date(parsedChangedAfter.getTime() - 60_000)
    : null;
  const requestedLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : MESSAGE_PAGE_SIZE;
  const rawSearch = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 120) : '';
  return {
    beforeId: Number.isSafeInteger(beforeId) && beforeId! > 0 ? beforeId : null,
    afterId: Number.isSafeInteger(afterId) && afterId! > 0 ? afterId : null,
    changedAfter: changedAfterDate,
    search: rawSearch,
    limit: Number.isSafeInteger(requestedLimit) ? Math.min(50, Math.max(1, requestedLimit)) : MESSAGE_PAGE_SIZE,
  };
}

function messageSearchPredicate(body: AnyColumn, authorName: AnyColumn, search: string) {
  const escaped = search.replace(/[\\%_]/g, '\\$&');
  const pattern = `%${escaped}%`;
  return or(ilike(body, pattern), ilike(authorName, pattern))!;
}

type MessageTableCols = {
  clientMessageId: boolean;
  replyToMessageId: boolean;
  audioStoragePath: boolean;
  audioMimeType: boolean;
  audioDurationMs: boolean;
  transcriptionText: boolean;
  retentionStatus: boolean;
  deletedAt: boolean;
  deletedByUid: boolean;
  editedAt: boolean;
  updatedAt: boolean;
  attachmentType: boolean;
  attachmentFileName: boolean;
  imageStoragePath: boolean;
  imageMimeType: boolean;
  imageSizeBytes: boolean;
  drawingData: boolean;
};

type CommunicationSchemaSupport = {
  directMessages: MessageTableCols;
  groupMessages: MessageTableCols;
  directMembersLastReadAt: boolean;
  directMembersHistoryClearedAt: boolean;
  groupMembersLastReadAt: boolean;
  groupMembersHistoryClearedAt: boolean;
  hasReactionsTable: boolean;
  hasMessageUserActionsTable: boolean;
  hasEventsTable: boolean;
  hasEventTriggers: boolean;
  userAvatarUrl: boolean;
};

let schemaSupportCache: { value: CommunicationSchemaSupport; expiresAt: number } | null = null;

async function recordCommunicationEvent(
  kind: 'group' | 'direct',
  scopeId: number,
  messageId: number,
  eventType: 'MESSAGE_CREATED' | 'MESSAGE_UPDATED' | 'MESSAGE_DELETED',
): Promise<void> {
  let eventId: number | undefined;
  try {
    const support = await getCommunicationSchemaSupport();
    if (support.hasEventsTable && !support.hasEventTriggers) {
      const [recorded] = await db.insert(communicationEvents)
        .values({ kind, scopeId, messageId, eventType })
        .returning({ id: communicationEvents.id });
      if (recorded?.id) eventId = recorded.id;
    }
  } catch (error) {
    console.warn('Could not persist communication_events row:', error);
  }
  emitCommunicationChange({ kind, scopeId, messageId, eventId, eventType });
}

function buildMessageTableCols(cols: Set<string>): MessageTableCols {
  return {
    clientMessageId: cols.has('client_message_id'),
    replyToMessageId: cols.has('reply_to_message_id'),
    audioStoragePath: cols.has('audio_storage_path'),
    audioMimeType: cols.has('audio_mime_type'),
    audioDurationMs: cols.has('audio_duration_ms'),
    transcriptionText: cols.has('transcription_text'),
    retentionStatus: cols.has('retention_status'),
    deletedAt: cols.has('deleted_at'),
    deletedByUid: cols.has('deleted_by_uid'),
    editedAt: cols.has('edited_at'),
    updatedAt: cols.has('updated_at'),
    attachmentType: cols.has('attachment_type'),
    attachmentFileName: cols.has('attachment_filename'),
    imageStoragePath: cols.has('image_storage_path'),
    imageMimeType: cols.has('image_mime_type'),
    imageSizeBytes: cols.has('image_size_bytes'),
    drawingData: cols.has('drawing_data'),
  };
}

async function getCommunicationSchemaSupport(forceRefresh = false): Promise<CommunicationSchemaSupport> {
  const now = Date.now();
  if (!forceRefresh && schemaSupportCache && schemaSupportCache.expiresAt > now) {
    return schemaSupportCache.value;
  }
  const pool = createPool();
  const tables = [
    'communication_direct_messages',
    'communication_messages',
    'communication_direct_members',
    'communication_group_members',
    'communication_message_reactions',
    'communication_message_user_actions',
    'communication_events',
    'users',
  ];
  const [{ rows }, triggerCheck] = await withDbRetry(() =>
    Promise.all([
      pool.query<{ table_name: string; column_name: string }>(
        `SELECT table_name, column_name
         FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = ANY($1::text[])`,
        [tables],
      ),
      pool.query<{ installed: boolean }>(
        `SELECT EXISTS (
           SELECT 1
           FROM pg_trigger t
           JOIN pg_proc p ON p.oid = t.tgfoid
           WHERE NOT t.tgisinternal
             AND t.tgname = 'communication_messages_notify_change'
             AND p.proname = 'record_communication_message_change'
         ) AS installed`,
      ).catch(() => ({ rows: [{ installed: false }] })),
    ]),
  );
  const byTable = new Map<string, Set<string>>();
  for (const row of rows) {
    let set = byTable.get(row.table_name);
    if (!set) byTable.set(row.table_name, set = new Set());
    set.add(row.column_name);
  }
  const dm = byTable.get('communication_direct_messages') ?? new Set<string>();
  const gm = byTable.get('communication_messages') ?? new Set<string>();
  const dMem = byTable.get('communication_direct_members') ?? new Set<string>();
  const gMem = byTable.get('communication_group_members') ?? new Set<string>();
  const reactions = byTable.get('communication_message_reactions') ?? new Set<string>();
  const messageActions = byTable.get('communication_message_user_actions') ?? new Set<string>();
  const eventCols = byTable.get('communication_events') ?? new Set<string>();
  const userCols = byTable.get('users') ?? new Set<string>();

  const support: CommunicationSchemaSupport = {
    directMessages: buildMessageTableCols(dm),
    groupMessages: buildMessageTableCols(gm),
    directMembersLastReadAt: dMem.has('last_read_at'),
    directMembersHistoryClearedAt: dMem.has('history_cleared_at'),
    groupMembersLastReadAt: gMem.has('last_read_at'),
    groupMembersHistoryClearedAt: gMem.has('history_cleared_at'),
    hasReactionsTable: reactions.has('group_message_id') && reactions.has('direct_message_id'),
    hasMessageUserActionsTable: messageActions.has('group_message_id') && messageActions.has('direct_message_id') && messageActions.has('is_pinned') && messageActions.has('is_favorite'),
    hasEventsTable: eventCols.has('event_type') && eventCols.has('scope_id'),
    hasEventTriggers: Boolean(triggerCheck.rows[0]?.installed),
    userAvatarUrl: userCols.has('avatar_url'),
  };
  const allComplete =
    Object.values(support.directMessages).every(Boolean)
    && Object.values(support.groupMessages).every(Boolean)
    && support.directMembersLastReadAt
    && support.directMembersHistoryClearedAt
    && support.groupMembersLastReadAt
    && support.groupMembersHistoryClearedAt
    && support.hasReactionsTable
    && support.hasMessageUserActionsTable
    && support.hasEventsTable
    && support.userAvatarUrl;
  schemaSupportCache = {
    value: support,
    expiresAt: allComplete ? now + 3_600_000 : now + 5_000,
  };
  return support;
}

function directMessageSelectCols(cols: MessageTableCols) {
  return {
    id: communicationDirectMessages.id,
    conversationId: communicationDirectMessages.conversationId,
    authorUid: communicationDirectMessages.authorUid,
    authorName: communicationDirectMessages.authorName,
    ...(cols.clientMessageId ? { clientMessageId: communicationDirectMessages.clientMessageId } : {}),
    body: communicationDirectMessages.body,
    createdAt: communicationDirectMessages.createdAt,
    ...(cols.editedAt ? { editedAt: communicationDirectMessages.editedAt } : {}),
    ...(cols.replyToMessageId ? { replyToMessageId: communicationDirectMessages.replyToMessageId } : {}),
    ...(cols.audioStoragePath ? { audioStoragePath: communicationDirectMessages.audioStoragePath } : {}),
    ...(cols.audioMimeType ? { audioMimeType: communicationDirectMessages.audioMimeType } : {}),
    ...(cols.audioDurationMs ? { audioDurationMs: communicationDirectMessages.audioDurationMs } : {}),
    ...(cols.transcriptionText ? { transcriptionText: communicationDirectMessages.transcriptionText } : {}),
    ...(cols.retentionStatus ? { retentionStatus: communicationDirectMessages.retentionStatus } : {}),
    ...(cols.deletedAt ? { deletedAt: communicationDirectMessages.deletedAt } : {}),
    ...(cols.deletedByUid ? { deletedByUid: communicationDirectMessages.deletedByUid } : {}),
    ...(cols.updatedAt ? { updatedAt: communicationDirectMessages.updatedAt } : {}),
    ...(cols.attachmentType ? { attachmentType: communicationDirectMessages.attachmentType } : {}),
    ...(cols.attachmentFileName ? { attachmentFileName: communicationDirectMessages.attachmentFileName } : {}),
    ...(cols.imageStoragePath ? { imageStoragePath: communicationDirectMessages.imageStoragePath } : {}),
    ...(cols.imageMimeType ? { imageMimeType: communicationDirectMessages.imageMimeType } : {}),
    ...(cols.imageSizeBytes ? { imageSizeBytes: communicationDirectMessages.imageSizeBytes } : {}),
    ...(cols.drawingData ? { drawingData: communicationDirectMessages.drawingData } : {}),
  };
}

function groupMessageSelectCols(cols: MessageTableCols) {
  return {
    id: communicationMessages.id,
    groupId: communicationMessages.groupId,
    authorUid: communicationMessages.authorUid,
    authorName: communicationMessages.authorName,
    ...(cols.clientMessageId ? { clientMessageId: communicationMessages.clientMessageId } : {}),
    body: communicationMessages.body,
    createdAt: communicationMessages.createdAt,
    ...(cols.replyToMessageId ? { replyToMessageId: communicationMessages.replyToMessageId } : {}),
    ...(cols.audioStoragePath ? { audioStoragePath: communicationMessages.audioStoragePath } : {}),
    ...(cols.audioMimeType ? { audioMimeType: communicationMessages.audioMimeType } : {}),
    ...(cols.audioDurationMs ? { audioDurationMs: communicationMessages.audioDurationMs } : {}),
    ...(cols.transcriptionText ? { transcriptionText: communicationMessages.transcriptionText } : {}),
    ...(cols.retentionStatus ? { retentionStatus: communicationMessages.retentionStatus } : {}),
    ...(cols.deletedAt ? { deletedAt: communicationMessages.deletedAt } : {}),
    ...(cols.deletedByUid ? { deletedByUid: communicationMessages.deletedByUid } : {}),
    ...(cols.editedAt ? { editedAt: communicationMessages.editedAt } : {}),
    ...(cols.updatedAt ? { updatedAt: communicationMessages.updatedAt } : {}),
    ...(cols.attachmentType ? { attachmentType: communicationMessages.attachmentType } : {}),
    ...(cols.attachmentFileName ? { attachmentFileName: communicationMessages.attachmentFileName } : {}),
    ...(cols.imageStoragePath ? { imageStoragePath: communicationMessages.imageStoragePath } : {}),
    ...(cols.imageMimeType ? { imageMimeType: communicationMessages.imageMimeType } : {}),
    ...(cols.imageSizeBytes ? { imageSizeBytes: communicationMessages.imageSizeBytes } : {}),
    ...(cols.drawingData ? { drawingData: communicationMessages.drawingData } : {}),
  };
}

type DbExecutor = Pick<typeof db, 'execute'>;

type MessageInsertFields = {
  body: string;
  clientMessageId?: string | null;
  authorUid: string;
  authorName: string;
  replyToMessageId?: number | null;
  audioStoragePath?: string;
  audioMimeType?: string;
  audioDurationMs?: number;
  transcriptionText?: string | null;
  retentionStatus?: string;
  attachmentType?: string;
  attachmentFileName?: string;
  imageStoragePath?: string;
  imageMimeType?: string;
  imageSizeBytes?: number;
};

type InsertedMessageRow = {
  id: number;
  conversationId?: number;
  groupId?: number;
  authorUid: string;
  authorName: string;
  body: string;
  clientMessageId?: string | null;
  createdAt: Date;
  replyToMessageId?: number | null;
  audioStoragePath?: string | null;
  audioMimeType?: string | null;
  audioDurationMs?: number | null;
  transcriptionText?: string | null;
  retentionStatus?: string | null;
  deletedAt?: Date | null;
  deletedByUid?: string | null;
  editedAt?: Date | null;
  updatedAt?: Date;
  attachmentType?: string | null;
  attachmentFileName?: string | null;
  imageStoragePath?: string | null;
  imageMimeType?: string | null;
  imageSizeBytes?: number | null;
  drawingData?: Record<string, unknown> | null;
};

function messageReturningSql(cols: MessageTableCols, parentAliasSql: string): SQL {
  const parts: SQL[] = [
    sql.raw('id'),
    sql.raw(parentAliasSql),
    sql.raw('author_uid AS "authorUid"'),
    sql.raw('author_name AS "authorName"'),
    sql.raw('body'),
    sql.raw('created_at AS "createdAt"'),
  ];
  if (cols.clientMessageId) parts.push(sql.raw('client_message_id AS "clientMessageId"'));
  if (cols.replyToMessageId) parts.push(sql.raw('reply_to_message_id AS "replyToMessageId"'));
  if (cols.audioStoragePath) parts.push(sql.raw('audio_storage_path AS "audioStoragePath"'));
  if (cols.audioMimeType) parts.push(sql.raw('audio_mime_type AS "audioMimeType"'));
  if (cols.audioDurationMs) parts.push(sql.raw('audio_duration_ms AS "audioDurationMs"'));
  if (cols.transcriptionText) parts.push(sql.raw('transcription_text AS "transcriptionText"'));
  if (cols.retentionStatus) parts.push(sql.raw('retention_status AS "retentionStatus"'));
  if (cols.deletedAt) parts.push(sql.raw('deleted_at AS "deletedAt"'));
  if (cols.deletedByUid) parts.push(sql.raw('deleted_by_uid AS "deletedByUid"'));
  if (cols.editedAt) parts.push(sql.raw('edited_at AS "editedAt"'));
  if (cols.updatedAt) parts.push(sql.raw('updated_at AS "updatedAt"'));
  if (cols.attachmentType) parts.push(sql.raw('attachment_type AS "attachmentType"'));
  if (cols.attachmentFileName) parts.push(sql.raw('attachment_filename AS "attachmentFileName"'));
  if (cols.imageStoragePath) parts.push(sql.raw('image_storage_path AS "imageStoragePath"'));
  if (cols.imageMimeType) parts.push(sql.raw('image_mime_type AS "imageMimeType"'));
  if (cols.imageSizeBytes) parts.push(sql.raw('image_size_bytes AS "imageSizeBytes"'));
  if (cols.drawingData) parts.push(sql.raw('drawing_data AS "drawingData"'));
  return sql.join(parts, sql.raw(', '));
}

async function insertMessageRow(
  executor: DbExecutor,
  tableName: 'communication_direct_messages' | 'communication_messages',
  parentColName: 'conversation_id' | 'group_id',
  parentAliasSql: 'conversation_id AS "conversationId"' | 'group_id AS "groupId"',
  parentId: number,
  cols: MessageTableCols,
  fields: MessageInsertFields,
): Promise<InsertedMessageRow> {
  const columnNames: SQL[] = [
    sql.raw(parentColName),
    sql.raw('body'),
    sql.raw('author_uid'),
    sql.raw('author_name'),
  ];
  const columnValues: SQL[] = [
    sql`${parentId}`,
    sql`${fields.body}`,
    sql`${fields.authorUid}`,
    sql`${fields.authorName}`,
  ];
  if (cols.clientMessageId && fields.clientMessageId) {
    columnNames.push(sql.raw('client_message_id'));
    columnValues.push(sql`${fields.clientMessageId}`);
  }
  if (cols.replyToMessageId && fields.replyToMessageId !== undefined) {
    columnNames.push(sql.raw('reply_to_message_id'));
    columnValues.push(sql`${fields.replyToMessageId}`);
  }
  if (cols.audioStoragePath && fields.audioStoragePath !== undefined) {
    columnNames.push(sql.raw('audio_storage_path'));
    columnValues.push(sql`${fields.audioStoragePath}`);
  }
  if (cols.audioMimeType && fields.audioMimeType !== undefined) {
    columnNames.push(sql.raw('audio_mime_type'));
    columnValues.push(sql`${fields.audioMimeType}`);
  }
  if (cols.audioDurationMs && fields.audioDurationMs !== undefined) {
    columnNames.push(sql.raw('audio_duration_ms'));
    columnValues.push(sql`${fields.audioDurationMs}`);
  }
  if (cols.transcriptionText && fields.transcriptionText !== undefined) {
    columnNames.push(sql.raw('transcription_text'));
    columnValues.push(sql`${fields.transcriptionText}`);
  }
  if (cols.retentionStatus && fields.retentionStatus !== undefined) {
    columnNames.push(sql.raw('retention_status'));
    columnValues.push(sql`${fields.retentionStatus}`);
  }
  if (cols.attachmentType && fields.attachmentType !== undefined) {
    columnNames.push(sql.raw('attachment_type'));
    columnValues.push(sql`${fields.attachmentType}`);
  }
  if (cols.attachmentFileName && fields.attachmentFileName !== undefined) {
    columnNames.push(sql.raw('attachment_filename'));
    columnValues.push(sql`${fields.attachmentFileName}`);
  }
  if (cols.imageStoragePath && fields.imageStoragePath !== undefined) {
    columnNames.push(sql.raw('image_storage_path'));
    columnValues.push(sql`${fields.imageStoragePath}`);
  }
  if (cols.imageMimeType && fields.imageMimeType !== undefined) {
    columnNames.push(sql.raw('image_mime_type'));
    columnValues.push(sql`${fields.imageMimeType}`);
  }
  if (cols.imageSizeBytes && fields.imageSizeBytes !== undefined) {
    columnNames.push(sql.raw('image_size_bytes'));
    columnValues.push(sql`${fields.imageSizeBytes}`);
  }

  const query = sql`
    INSERT INTO ${sql.raw(tableName)} (${sql.join(columnNames, sql.raw(', '))})
    VALUES (${sql.join(columnValues, sql.raw(', '))})
    RETURNING ${messageReturningSql(cols, parentAliasSql)}
  `;
  const result = await executor.execute(query);
  return result.rows[0] as InsertedMessageRow;
}

async function insertDirectMembers(executor: DbExecutor, conversationId: number, userIds: number[]) {
  const valueTuples = userIds.map((userId) => sql`(${conversationId}, ${userId})`);
  await executor.execute(sql`
    INSERT INTO communication_direct_members (conversation_id, user_id)
    VALUES ${sql.join(valueTuples, sql.raw(', '))}
    ON CONFLICT (conversation_id, user_id) DO NOTHING
  `);
}

async function insertGroupMembers(executor: DbExecutor, groupId: number, userIds: number[], addedByUid: string) {
  const valueTuples = userIds.map((userId) => sql`(${groupId}, ${userId}, ${addedByUid})`);
  await executor.execute(sql`
    INSERT INTO communication_group_members (group_id, user_id, added_by_uid)
    VALUES ${sql.join(valueTuples, sql.raw(', '))}
    ON CONFLICT (group_id, user_id) DO NOTHING
  `);
}

function publicMessage<T extends {
  audioStoragePath?: string | null;
  audioMimeType?: string | null;
  audioDurationMs?: number | null;
  transcriptionText?: string | null;
  retentionStatus?: string | null;
  imageStoragePath?: string | null;
  attachmentType?: string | null;
  imageMimeType?: string | null;
  imageSizeBytes?: number | null;
  attachmentFileName?: string | null;
  drawingData?: Record<string, unknown> | null;
}>(message: T) {
  const { audioStoragePath, imageStoragePath, ...visibleMessage } = message;
  const expired = visibleMessage.retentionStatus === 'DELETED';
  return {
    ...visibleMessage,
    hasAudio: Boolean(audioStoragePath) && !expired,
    hasImage: Boolean(imageStoragePath) && visibleMessage.attachmentType !== 'FILE' && !expired,
    hasFile: visibleMessage.attachmentType === 'FILE' && Boolean(imageStoragePath) && !expired,
    transcriptionText: visibleMessage.transcriptionText ?? null,
    retentionStatus: visibleMessage.retentionStatus ?? 'HOT',
    attachmentType: visibleMessage.attachmentType ?? (imageStoragePath ? 'IMAGE' : null),
    imageMimeType: visibleMessage.imageMimeType ?? null,
    imageSizeBytes: visibleMessage.imageSizeBytes ?? null,
    drawingData: visibleMessage.drawingData ?? null,
  };
}

const ATTACHMENT_TYPES: Record<string, { mimeType: string; extension: string }> = {
  '.pdf': { mimeType: 'application/pdf', extension: 'pdf' },
  '.txt': { mimeType: 'text/plain', extension: 'txt' },
  '.csv': { mimeType: 'text/csv', extension: 'csv' },
  '.docx': { mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', extension: 'docx' },
  '.xlsx': { mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', extension: 'xlsx' },
  '.pptx': { mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', extension: 'pptx' },
};

function validateCommunicationAttachment(buffer: Buffer, filename: string, declaredMimeType: string) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 1 || buffer.length > MAX_ATTACHMENT_BYTES) throw new MediaValidationError('O arquivo deve ter entre 1 byte e 10 MB.');
  const extension = filename.slice(filename.lastIndexOf('.')).toLowerCase();
  const detected = ATTACHMENT_TYPES[extension];
  if (!detected) throw new MediaValidationError('Formato não permitido. Envie PDF, DOCX, XLSX, PPTX, CSV ou TXT.');
  const normalizedMime = declaredMimeType.split(';', 1)[0].trim().toLowerCase();
  if (normalizedMime && normalizedMime !== 'application/octet-stream' && normalizedMime !== detected.mimeType && !(extension === '.csv' && normalizedMime === 'application/vnd.ms-excel')) {
    throw new MediaValidationError('O tipo informado não corresponde à extensão do arquivo.');
  }
  if (extension === '.pdf' && buffer.subarray(0, 5).toString('ascii') !== '%PDF-') throw new MediaValidationError('O conteúdo não corresponde a um PDF válido.');
  if (['.docx', '.xlsx', '.pptx'].includes(extension) && buffer.subarray(0, 2).toString('ascii') !== 'PK') throw new MediaValidationError('O conteúdo do documento não corresponde ao formato Office informado.');
  if (['.txt', '.csv'].includes(extension)) {
    const sample = buffer.subarray(0, Math.min(buffer.length, 65536));
    if (sample.includes(0)) throw new MediaValidationError('O arquivo de texto contém dados binários.');
    new TextDecoder('utf-8', { fatal: true }).decode(sample);
  }
  return detected;
}

function cleanAttachmentFilename(filename: string) {
  const leaf = filename.replace(/\\/g, '/').split('/').pop() || 'arquivo';
  return leaf.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 180) || 'arquivo';
}

function publicLastMessage<T extends {
  body: string;
  authorUid: string;
  authorName: string;
  createdAt: Date;
  deletedAt?: Date | null;
  imageStoragePath?: string | null;
  audioStoragePath?: string | null;
  attachmentType?: string | null;
}>(message: T | undefined) {
  if (!message) return null;
  const { imageStoragePath, audioStoragePath, ...rest } = message;
  return {
    ...rest,
    hasImage: Boolean(imageStoragePath) && rest.attachmentType !== 'FILE',
    hasFile: Boolean(imageStoragePath) && rest.attachmentType === 'FILE',
    hasAudio: Boolean(audioStoragePath),
    attachmentType: rest.attachmentType ?? (imageStoragePath ? 'IMAGE' : null),
  };
}

async function messagePagePayload<T extends {
  id: number;
  authorUid: string;
  createdAt: Date;
  audioStoragePath?: string | null;
  audioMimeType?: string | null;
  audioDurationMs?: number | null;
  imageStoragePath?: string | null;
  attachmentType?: string | null;
  imageMimeType?: string | null;
  imageSizeBytes?: number | null;
  drawingData?: Record<string, unknown> | null;
}>(
  rows: T[],
  kind: 'group' | 'direct',
  conversationId: number,
  currentUserId: number,
  currentUid: string,
  support: CommunicationSchemaSupport,
) {
  if (!rows.length) return [];
  const messageIds = rows.map((message) => message.id);
  const [reactionRows, members] = await Promise.all([
    !support.hasReactionsTable
      ? Promise.resolve([] as Array<{ messageId: number | null; userId: number; emoji: string }>)
      : kind === 'group'
        ? db.select({ messageId: communicationMessageReactions.groupMessageId, userId: communicationMessageReactions.userId, emoji: communicationMessageReactions.emoji })
          .from(communicationMessageReactions).where(inArray(communicationMessageReactions.groupMessageId, messageIds))
        : db.select({ messageId: communicationMessageReactions.directMessageId, userId: communicationMessageReactions.userId, emoji: communicationMessageReactions.emoji })
          .from(communicationMessageReactions).where(inArray(communicationMessageReactions.directMessageId, messageIds)),
    kind === 'group'
      ? db.select({
          userId: communicationGroupMembers.userId,
          lastReadAt: support.groupMembersLastReadAt ? communicationGroupMembers.lastReadAt : communicationGroupMembers.addedAt,
          name: users.name,
          department: users.department,
          ...(support.userAvatarUrl ? { avatarUrl: users.avatarUrl } : {}),
        })
          .from(communicationGroupMembers).innerJoin(users, eq(users.id, communicationGroupMembers.userId)).where(eq(communicationGroupMembers.groupId, conversationId))
      : db.select({
          userId: communicationDirectMembers.userId,
          lastReadAt: support.directMembersLastReadAt ? communicationDirectMembers.lastReadAt : communicationDirectMembers.addedAt,
          name: users.name,
          department: users.department,
          ...(support.userAvatarUrl ? { avatarUrl: users.avatarUrl } : {}),
        })
          .from(communicationDirectMembers).innerJoin(users, eq(users.id, communicationDirectMembers.userId)).where(eq(communicationDirectMembers.conversationId, conversationId)),
  ]);
  const reactionsByMessage = new Map<number, Map<string, Set<number>>>();
  for (const reaction of reactionRows) {
    if (reaction.messageId === null) continue;
    let byEmoji = reactionsByMessage.get(reaction.messageId);
    if (!byEmoji) reactionsByMessage.set(reaction.messageId, byEmoji = new Map());
    let usersForEmoji = byEmoji.get(reaction.emoji);
    if (!usersForEmoji) byEmoji.set(reaction.emoji, usersForEmoji = new Set());
    usersForEmoji.add(reaction.userId);
  }
  const recipients = members.filter((member) => member.userId !== currentUserId);
  return rows.map((message) => {
    const reactions = [...(reactionsByMessage.get(message.id)?.entries() || [])]
      .map(([emoji, reactingUsers]) => ({ emoji, count: reactingUsers.size, reactedByMe: reactingUsers.has(currentUserId) }));
    const readBy = recipients.filter((member) => member.lastReadAt >= message.createdAt);
    return {
      ...publicMessage(message),
      reactions,
      ...(message.authorUid === currentUid ? {
        readByCount: readBy.length,
        recipientCount: recipients.length,
        readBy: readBy.map((member) => ({
          userId: member.userId,
          name: member.name,
          department: member.department,
          avatarUrl: 'avatarUrl' in member ? (member.avatarUrl ?? null) : null,
          readAt: member.lastReadAt.toISOString(),
        })),
      } : {}),
    };
  });
}

function normalizedAudioMimeType(req: Request) {
  return (req.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
}

function parseDuration(req: Request) {
  const duration = Number(req.query.durationMs);
  return Number.isInteger(duration) ? Math.min(MAX_AUDIO_DURATION_MS, Math.max(0, duration)) : null;
}

function validatedAudioBody(req: AuthenticatedRequest, res: Response) {
  const mimeType = normalizedAudioMimeType(req);
  const durationMs = parseDuration(req);
  if (!AUDIO_MIME_TYPES.has(mimeType)) {
    res.status(415).json({ error: 'Formato de áudio não suportado. Grave novamente em WebM, Ogg ou MP4.' });
    return null;
  }
  if (!Buffer.isBuffer(req.body) || req.body.length < 1 || req.body.length > MAX_AUDIO_BYTES || durationMs === null || durationMs < 250) {
    res.status(400).json({ error: 'Áudio inválido; o limite é 5 MB e 2 minutos.' });
    return null;
  }
  return { mimeType, durationMs, buffer: req.body as Buffer };
}

async function streamAudio(objectPath: string, mimeType: string, res: Response, onError: (error: unknown) => void) {
  return streamPrivateFile(objectPath, mimeType, 'voice-message', res, onError);
}
async function isGroupMember(groupId: number, userId: number) {
  const [member] = await db.select({ id: communicationGroupMembers.id }).from(communicationGroupMembers)
    .where(and(eq(communicationGroupMembers.groupId, groupId), eq(communicationGroupMembers.userId, userId))).limit(1);
  return Boolean(member);
}
async function isDirectMember(conversationId: number, userId: number) {
  const [member] = await db.select({ id: communicationDirectMembers.id }).from(communicationDirectMembers)
    .where(and(eq(communicationDirectMembers.conversationId, conversationId), eq(communicationDirectMembers.userId, userId))).limit(1);
  return Boolean(member);
}

function normalizedClientMessageId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  return normalized.length >= 8 && normalized.length <= 100 ? normalized : null;
}

function normalizedMentionedUserIds(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id): id is number => Number.isSafeInteger(id) && id > 0))].slice(0, 50);
}

async function findExistingMessage(
  kind: 'group' | 'direct',
  parentId: number,
  authorUid: string,
  clientMessageId: string | null,
  support: CommunicationSchemaSupport,
) {
  if (!clientMessageId) return null;
  if (kind === 'group' && support.groupMessages.clientMessageId) {
    const [message] = await db.select(groupMessageSelectCols(support.groupMessages)).from(communicationMessages).where(and(
      eq(communicationMessages.groupId, parentId),
      eq(communicationMessages.authorUid, authorUid),
      eq(communicationMessages.clientMessageId, clientMessageId),
    )).limit(1);
    return message ? publicMessage(message) : null;
  }
  if (kind === 'direct' && support.directMessages.clientMessageId) {
    const [message] = await db.select(directMessageSelectCols(support.directMessages)).from(communicationDirectMessages).where(and(
      eq(communicationDirectMessages.conversationId, parentId),
      eq(communicationDirectMessages.authorUid, authorUid),
      eq(communicationDirectMessages.clientMessageId, clientMessageId),
    )).limit(1);
    return message ? publicMessage(message) : null;
  }
  return null;
}

type MessageUserActions = { pinnedId: number | null; favoriteIds: number[] };
type MessageUserAction = 'pin' | 'favorite';
const EMPTY_MESSAGE_USER_ACTIONS: MessageUserActions = { pinnedId: null, favoriteIds: [] };

async function readMessageUserActions(kind: 'group' | 'direct', parentId: number, userId: number): Promise<MessageUserActions> {
  const support = await getCommunicationSchemaSupport();
  if (!support.hasMessageUserActionsTable) return EMPTY_MESSAGE_USER_ACTIONS;
  const rows = kind === 'group'
    ? await db.select({ messageId: communicationMessageUserActions.groupMessageId, isPinned: communicationMessageUserActions.isPinned, isFavorite: communicationMessageUserActions.isFavorite })
      .from(communicationMessageUserActions).innerJoin(communicationMessages, eq(communicationMessages.id, communicationMessageUserActions.groupMessageId))
      .where(and(eq(communicationMessageUserActions.userId, userId), eq(communicationMessages.groupId, parentId)))
    : await db.select({ messageId: communicationMessageUserActions.directMessageId, isPinned: communicationMessageUserActions.isPinned, isFavorite: communicationMessageUserActions.isFavorite })
      .from(communicationMessageUserActions).innerJoin(communicationDirectMessages, eq(communicationDirectMessages.id, communicationMessageUserActions.directMessageId))
      .where(and(eq(communicationMessageUserActions.userId, userId), eq(communicationDirectMessages.conversationId, parentId)));
  return {
    pinnedId: rows.find((row) => row.isPinned)?.messageId ?? null,
    favoriteIds: rows.filter((row) => row.isFavorite && row.messageId !== null).map((row) => row.messageId!),
  };
}

async function writeMessageUserAction(kind: 'group' | 'direct', parentId: number, messageId: number, userId: number, action: MessageUserAction, enabled: boolean) {
  const group = kind === 'group';
  const actionColumn = action === 'pin' ? 'is_pinned' : 'is_favorite';
  const otherColumn = action === 'pin' ? 'is_favorite' : 'is_pinned';
  const targetColumn = group ? 'group_message_id' : 'direct_message_id';
  const targetIndexPredicate = group ? 'group_message_id IS NOT NULL' : 'direct_message_id IS NOT NULL';
  const messagesTable = group ? 'communication_messages' : 'communication_direct_messages';
  const messagesParentColumn = group ? 'group_id' : 'conversation_id';
  const lockKey = `${kind}:${parentId}`;
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}), ${userId})`);
    if (action === 'pin' && enabled) {
      await tx.execute(sql`DELETE FROM communication_message_user_actions a USING ${sql.raw(messagesTable)} m WHERE a.${sql.raw(targetColumn)} = m.id AND m.${sql.raw(messagesParentColumn)} = ${parentId} AND a.user_id = ${userId} AND a.is_pinned = TRUE AND a.is_favorite = FALSE`);
      await tx.execute(sql`UPDATE communication_message_user_actions a SET is_pinned = FALSE, updated_at = NOW() FROM ${sql.raw(messagesTable)} m WHERE a.${sql.raw(targetColumn)} = m.id AND m.${sql.raw(messagesParentColumn)} = ${parentId} AND a.user_id = ${userId} AND a.is_pinned = TRUE AND a.is_favorite = TRUE`);
      const groupMessageId = group ? sql`${messageId}` : sql`NULL`;
      const directMessageId = group ? sql`NULL` : sql`${messageId}`;
      await tx.execute(sql`
        INSERT INTO communication_message_user_actions (group_message_id, direct_message_id, user_id, is_pinned, is_favorite)
        VALUES (${groupMessageId}, ${directMessageId}, ${userId}, TRUE, FALSE)
        ON CONFLICT (${sql.raw(targetColumn)}, user_id) WHERE ${sql.raw(targetIndexPredicate)}
        DO UPDATE SET is_pinned = TRUE, updated_at = NOW()
      `);
      return;
    }
    if (enabled) {
      const groupMessageId = group ? sql`${messageId}` : sql`NULL`;
      const directMessageId = group ? sql`NULL` : sql`${messageId}`;
      await tx.execute(sql`
        INSERT INTO communication_message_user_actions (group_message_id, direct_message_id, user_id, is_pinned, is_favorite)
        VALUES (${groupMessageId}, ${directMessageId}, ${userId}, FALSE, TRUE)
        ON CONFLICT (${sql.raw(targetColumn)}, user_id) WHERE ${sql.raw(targetIndexPredicate)}
        DO UPDATE SET is_favorite = TRUE, updated_at = NOW()
      `);
      return;
    }
    await tx.execute(sql`DELETE FROM communication_message_user_actions WHERE ${sql.raw(targetColumn)} = ${messageId} AND user_id = ${userId} AND ${sql.raw(actionColumn)} = TRUE AND ${sql.raw(otherColumn)} = FALSE`);
    await tx.execute(sql`UPDATE communication_message_user_actions SET ${sql.raw(actionColumn)} = FALSE, updated_at = NOW() WHERE ${sql.raw(targetColumn)} = ${messageId} AND user_id = ${userId} AND ${sql.raw(actionColumn)} = TRUE AND ${sql.raw(otherColumn)} = TRUE`);
  });
}

router.get('/directory', asyncHandler(async (req, res) => {
  const support = await getCommunicationSchemaSupport();
  const directory = await withDbRetry(() =>
    db.select({
      id: users.id,
      name: users.name,
      department: users.department,
      role: users.role,
      ...(support.userAvatarUrl ? { avatarUrl: users.avatarUrl } : {}),
    })
      .from(users).where(and(eq(users.status, 'ACTIVE'), inArray(users.role, ['ADMIN', 'SUPERVISOR', 'OPERATOR']), ne(users.id, req.user!.userId))).orderBy(asc(users.name)).limit(200),
  );
  return res.json(directory.map((entry) => ({ ...entry, avatarUrl: 'avatarUrl' in entry ? (entry.avatarUrl ?? null) : null })));
}));

router.get('/search', asyncHandler(async (req, res) => {
  const query = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 120) : '';
  const requestedOffset = typeof req.query.offset === 'string' ? Number(req.query.offset) : 0;
  const offset = Number.isSafeInteger(requestedOffset) ? Math.min(5000, Math.max(0, requestedOffset)) : 0;
  if (query.length < 2) return res.status(400).json({ error: 'Digite pelo menos 2 caracteres para pesquisar.' });
  const support = await getCommunicationSchemaSupport();
  const escaped = query.replace(/[\\%_]/g, '\\$&');
  const pattern = `%${escaped}%`;
  const groupHistory = support.groupMembersHistoryClearedAt ? 'AND (gm.history_cleared_at IS NULL OR m.created_at > gm.history_cleared_at)' : '';
  const directHistory = support.directMembersHistoryClearedAt ? 'AND (mine.history_cleared_at IS NULL OR m.created_at > mine.history_cleared_at)' : '';
  const groupDeleted = support.groupMessages.deletedAt ? 'AND m.deleted_at IS NULL' : '';
  const directDeleted = support.directMessages.deletedAt ? 'AND m.deleted_at IS NULL' : '';
  const pool = createPool();
  const { rows } = await withDbRetry(() => pool.query(`
    SELECT * FROM (
      SELECT 'group'::text AS "sourceKind", m.id AS "messageId", g.id AS "conversationId",
        g.name AS "conversationName", g.sector AS "conversationSubtitle", m.author_name AS "authorName",
        m.body, m.created_at AS "createdAt"
      FROM communication_messages m
      INNER JOIN communication_groups g ON g.id = m.group_id
      INNER JOIN communication_group_members gm ON gm.group_id = g.id AND gm.user_id = $1
      WHERE m.body ILIKE $2 ESCAPE '\\' ${groupDeleted} ${groupHistory}
      UNION ALL
      SELECT 'direct'::text AS "sourceKind", m.id AS "messageId", c.id AS "conversationId",
        peer.name AS "conversationName", peer.department AS "conversationSubtitle", m.author_name AS "authorName",
        m.body, m.created_at AS "createdAt"
      FROM communication_direct_messages m
      INNER JOIN communication_direct_conversations c ON c.id = m.conversation_id
      INNER JOIN communication_direct_members mine ON mine.conversation_id = c.id AND mine.user_id = $1
      INNER JOIN communication_direct_members other ON other.conversation_id = c.id AND other.user_id <> $1
      INNER JOIN users peer ON peer.id = other.user_id
      WHERE m.body ILIKE $2 ESCAPE '\\' ${directDeleted} ${directHistory}
    ) matches
    ORDER BY "createdAt" DESC, "messageId" DESC
    LIMIT 21 OFFSET $3
  `, [req.user!.userId, pattern, offset]));
  const hasMore = rows.length > 20;
  return res.json({ items: rows.slice(0, 20), hasMore, nextOffset: hasMore ? offset + 20 : null });
}));

router.get('/direct', asyncHandler(async (req, res) => {
  const support = await getCommunicationSchemaSupport();
  const payload = await withDbRetry(async () => {
    const mine = await db.select({
      id: communicationDirectConversations.id,
      createdAt: communicationDirectConversations.createdAt,
      ...(support.directMembersLastReadAt ? { lastReadAt: communicationDirectMembers.lastReadAt } : {}),
      ...(support.directMembersHistoryClearedAt ? { historyClearedAt: communicationDirectMembers.historyClearedAt } : {}),
    })
      .from(communicationDirectConversations).innerJoin(communicationDirectMembers, eq(communicationDirectMembers.conversationId, communicationDirectConversations.id))
      .where(eq(communicationDirectMembers.userId, req.user!.userId)).orderBy(desc(communicationDirectConversations.createdAt)).limit(100);
    if (!mine.length) return [];
    const ids = mine.map((conversation) => conversation.id);
    const [others, latestMessages, unreadRows] = await Promise.all([
      db.select({
        conversationId: communicationDirectMembers.conversationId,
        userId: users.id,
        name: users.name,
        department: users.department,
        role: users.role,
        ...(support.userAvatarUrl ? { avatarUrl: users.avatarUrl } : {}),
      })
        .from(communicationDirectMembers).innerJoin(users, eq(users.id, communicationDirectMembers.userId))
        .where(and(inArray(communicationDirectMembers.conversationId, ids), ne(communicationDirectMembers.userId, req.user!.userId))),
      db.selectDistinctOn([communicationDirectMessages.conversationId], {
        conversationId: communicationDirectMessages.conversationId,
        body: communicationDirectMessages.body,
        authorUid: communicationDirectMessages.authorUid,
        authorName: communicationDirectMessages.authorName,
        createdAt: communicationDirectMessages.createdAt,
        ...(support.directMessages.imageStoragePath ? { imageStoragePath: communicationDirectMessages.imageStoragePath } : {}),
        ...(support.directMessages.audioStoragePath ? { audioStoragePath: communicationDirectMessages.audioStoragePath } : {}),
        ...(support.directMessages.attachmentType ? { attachmentType: communicationDirectMessages.attachmentType } : {}),
        ...(support.directMessages.deletedAt ? { deletedAt: communicationDirectMessages.deletedAt } : {}),
      }).from(communicationDirectMessages).innerJoin(communicationDirectMembers, and(
        eq(communicationDirectMembers.conversationId, communicationDirectMessages.conversationId),
        eq(communicationDirectMembers.userId, req.user!.userId),
      )).where(and(
        inArray(communicationDirectMessages.conversationId, ids),
        ...(support.directMembersHistoryClearedAt ? [or(
          isNull(communicationDirectMembers.historyClearedAt),
          gt(communicationDirectMessages.createdAt, communicationDirectMembers.historyClearedAt),
        )!] : []),
      ))
        .orderBy(communicationDirectMessages.conversationId, desc(communicationDirectMessages.createdAt)),
      support.directMembersLastReadAt
        ? db.select({ conversationId: communicationDirectMembers.conversationId, unreadCount: count() })
          .from(communicationDirectMessages)
          .innerJoin(communicationDirectMembers, and(
            eq(communicationDirectMembers.conversationId, communicationDirectMessages.conversationId),
            eq(communicationDirectMembers.userId, req.user!.userId),
          ))
          .where(and(
            inArray(communicationDirectMessages.conversationId, ids),
            gt(communicationDirectMessages.createdAt, communicationDirectMembers.lastReadAt),
            ne(communicationDirectMessages.authorUid, req.user!.uid),
          ))
          .groupBy(communicationDirectMembers.conversationId)
        : Promise.resolve([] as Array<{ conversationId: number; unreadCount: number }>),
    ]);
    const otherByConversation = new Map(others.map((user) => [user.conversationId, user]));
    const latestByConversation = new Map(latestMessages.map((message) => [message.conversationId, message]));
    const unreadByConversation = new Map(unreadRows.map((row) => [row.conversationId, row.unreadCount]));
    const result = mine.flatMap((conversation) => {
      const other = otherByConversation.get(conversation.id);
      return other ? [{
        conversationId: conversation.id,
        id: conversation.id,
        createdAt: conversation.createdAt,
        userId: other.userId,
        name: other.name,
        department: other.department,
        role: other.role,
        avatarUrl: 'avatarUrl' in other ? (other.avatarUrl ?? null) : null,
        lastMessage: publicLastMessage(latestByConversation.get(conversation.id)),
        unreadCount: unreadByConversation.get(conversation.id) || 0,
      }] : [];
    });
    return result.sort((left, right) => {
      const leftActivity = left.lastMessage?.createdAt?.getTime?.() ?? left.createdAt.getTime();
      const rightActivity = right.lastMessage?.createdAt?.getTime?.() ?? right.createdAt.getTime();
      return rightActivity - leftActivity;
    });
  });
  return res.json(payload);
}));

router.get('/direct/:id/messages', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Conversa inválida.' });
  const page = messagePageOptions(req);
  if (page.beforeId && page.afterId) return res.status(400).json({ error: 'Use um único cursor de mensagens.' });
  const support = await getCommunicationSchemaSupport();
  const cols = support.directMessages;
  const result = await withDbRetry(async () => {
    const [membership] = await db.select({
      id: communicationDirectMembers.id,
      ...(support.directMembersHistoryClearedAt ? { historyClearedAt: communicationDirectMembers.historyClearedAt } : {}),
    }).from(communicationDirectMembers).where(and(
      eq(communicationDirectMembers.conversationId, id), eq(communicationDirectMembers.userId, req.user!.userId),
    )).limit(1);
    if (!membership) return null;
    const basePredicates = [eq(communicationDirectMessages.conversationId, id)];
    const historyClearedAt = 'historyClearedAt' in membership ? membership.historyClearedAt : null;
    if (historyClearedAt) basePredicates.push(gt(communicationDirectMessages.createdAt, historyClearedAt));
    if (page.search) basePredicates.push(messageSearchPredicate(communicationDirectMessages.body, communicationDirectMessages.authorName, page.search));
    const predicates = [...basePredicates];
    const changeFilters = (afterDate: Date) => [
      ...(cols.updatedAt ? [gt(communicationDirectMessages.updatedAt, afterDate)] : []),
      ...(cols.deletedAt ? [gt(communicationDirectMessages.deletedAt, afterDate)] : []),
    ];
    if (page.beforeId) predicates.push(lt(communicationDirectMessages.id, page.beforeId));
    else if (page.afterId && page.changedAfter) predicates.push(or(gt(communicationDirectMessages.id, page.afterId), ...changeFilters(page.changedAfter))!);
    else if (page.afterId) predicates.push(gt(communicationDirectMessages.id, page.afterId));
    else if (page.changedAfter) predicates.push(or(gt(communicationDirectMessages.createdAt, page.changedAfter), ...changeFilters(page.changedAfter))!);
    const [rows, totalRows] = await Promise.all([
      db.select(directMessageSelectCols(cols)).from(communicationDirectMessages).where(and(...predicates))
        .orderBy(page.afterId ? asc(communicationDirectMessages.id) : desc(communicationDirectMessages.id)).limit(page.limit),
      page.search ? db.select({ total: count() }).from(communicationDirectMessages).where(and(...basePredicates)) : Promise.resolve(null),
    ]);
    const items = await messagePagePayload(page.afterId ? rows : rows.reverse(), 'direct', id, req.user!.userId, req.user!.uid, support);
    return page.search ? { items, total: totalRows?.[0]?.total || 0 } : items;
  });
  if (!result) return res.status(404).json({ error: 'Conversa não encontrada.' });
  return res.json(result);
}));

router.patch('/direct/:id/clear', requirePermission('communications:write'), asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Conversa inválida.' });
  const support = await getCommunicationSchemaSupport();
  if (!await isDirectMember(id, req.user!.userId)) return res.status(404).json({ error: 'Conversa não encontrada.' });
  if (!support.directMembersHistoryClearedAt) {
    return res.status(503).json({ error: 'Limpar histórico não está disponível antes da atualização do banco de dados.' });
  }
  const clearedAt = new Date();
  const [membership] = await db.update(communicationDirectMembers).set({
    historyClearedAt: clearedAt,
    ...(support.directMembersLastReadAt ? { lastReadAt: clearedAt } : {}),
  }).where(and(
    eq(communicationDirectMembers.conversationId, id), eq(communicationDirectMembers.userId, req.user!.userId),
  )).returning({ id: communicationDirectMembers.id });
  if (!membership) return res.status(404).json({ error: 'Conversa não encontrada.' });
  return res.json({ success: true, clearedAt });
}));

router.get('/direct/:id/message-actions', asyncHandler(async (req, res) => {
  const conversationId = Number(req.params.id);
  if (!Number.isSafeInteger(conversationId) || conversationId < 1) return res.status(400).json({ error: 'Conversa inválida.' });
  if (!await isDirectMember(conversationId, req.user!.userId)) return res.status(404).json({ error: 'Conversa não encontrada.' });
  return res.json(await readMessageUserActions('direct', conversationId, req.user!.userId));
}));

router.put('/direct/:id/messages/:messageId/actions', requirePermission('communications:write'), allowBodyFields('action', 'enabled'), asyncHandler(async (req, res) => {
  const conversationId = Number(req.params.id), messageId = Number(req.params.messageId);
  const action = req.body.action as MessageUserAction;
  const enabled = req.body.enabled;
  if (!Number.isSafeInteger(conversationId) || conversationId < 1 || !Number.isSafeInteger(messageId) || messageId < 1 || !['pin', 'favorite'].includes(action) || typeof enabled !== 'boolean') return res.status(400).json({ error: 'Ação de mensagem inválida.' });
  let support = await getCommunicationSchemaSupport();
  if (!await isDirectMember(conversationId, req.user!.userId)) return res.status(404).json({ error: 'Conversa não encontrada.' });
  if (!support.hasMessageUserActionsTable) support = await getCommunicationSchemaSupport(true);
  if (!support.hasMessageUserActionsTable) return res.status(503).json({ error: 'Fixação e favoritos ainda não foram habilitados no banco. Aplique a migração da Central de Comunicação.' });
  const [message] = await db.select({ id: communicationDirectMessages.id }).from(communicationDirectMessages)
    .where(and(eq(communicationDirectMessages.id, messageId), eq(communicationDirectMessages.conversationId, conversationId), ...(support.directMessages.deletedAt ? [isNull(communicationDirectMessages.deletedAt)] : []))).limit(1);
  if (!message) return res.status(404).json({ error: 'Mensagem não encontrada.' });
  await writeMessageUserAction('direct', conversationId, messageId, req.user!.userId, action, enabled);
  return res.json(await readMessageUserActions('direct', conversationId, req.user!.userId));
}));

router.put('/direct/:id/messages/:messageId', requirePermission('communications:write'), allowBodyFields('body'), asyncHandler(async (req, res) => {
  const conversationId = Number(req.params.id), messageId = Number(req.params.messageId);
  const body = typeof req.body.body === 'string' ? req.body.body.trim() : '';
  if (!Number.isSafeInteger(conversationId) || conversationId < 1 || !Number.isSafeInteger(messageId) || messageId < 1 || !body || body.length > 4000) return res.status(400).json({ error: 'O texto deve ter entre 1 e 4.000 caracteres.' });
  let cols = (await getCommunicationSchemaSupport()).directMessages;
  if (!await isDirectMember(conversationId, req.user!.userId)) return res.status(404).json({ error: 'Conversa não encontrada.' });
  if (!cols.editedAt) cols = (await getCommunicationSchemaSupport(true)).directMessages;
  if (!cols.editedAt) return res.status(503).json({ error: 'Edição de mensagens ainda não foi habilitada no banco. Aplique a migração da Central de Comunicação.' });
  const [message] = await db.select({
    id: communicationDirectMessages.id,
    authorUid: communicationDirectMessages.authorUid,
    body: communicationDirectMessages.body,
    createdAt: communicationDirectMessages.createdAt,
    ...(cols.deletedAt ? { deletedAt: communicationDirectMessages.deletedAt } : {}),
    ...(cols.audioStoragePath ? { audioStoragePath: communicationDirectMessages.audioStoragePath } : {}),
    ...(cols.imageStoragePath ? { imageStoragePath: communicationDirectMessages.imageStoragePath } : {}),
    ...(cols.attachmentType ? { attachmentType: communicationDirectMessages.attachmentType } : {}),
  }).from(communicationDirectMessages).where(and(eq(communicationDirectMessages.id, messageId), eq(communicationDirectMessages.conversationId, conversationId))).limit(1);
  if (!message || message.authorUid !== req.user!.uid || ('deletedAt' in message && message.deletedAt)) return res.status(404).json({ error: 'Mensagem não encontrada ou sem permissão para editá-la.' });
  if (Date.now() - message.createdAt.getTime() > MESSAGE_EDIT_WINDOW_MS) return res.status(403).json({ error: 'O prazo de 15 minutos para editar esta mensagem terminou.' });
  if (('audioStoragePath' in message && message.audioStoragePath) || ('imageStoragePath' in message && message.imageStoragePath) || ('attachmentType' in message && message.attachmentType)) return res.status(400).json({ error: 'Por enquanto, só é possível editar mensagens de texto.' });
  if (body === message.body) return res.json(publicMessage(message));
  const editedAt = new Date();
  const [updated] = await db.update(communicationDirectMessages).set({
    body,
    editedAt,
    ...(cols.updatedAt ? { updatedAt: editedAt } : {}),
  }).where(and(eq(communicationDirectMessages.id, messageId), eq(communicationDirectMessages.conversationId, conversationId), eq(communicationDirectMessages.authorUid, req.user!.uid), gt(communicationDirectMessages.createdAt, new Date(Date.now() - MESSAGE_EDIT_WINDOW_MS)), ...(cols.deletedAt ? [isNull(communicationDirectMessages.deletedAt)] : [])))
    .returning(directMessageSelectCols(cols));
  if (!updated) return res.status(409).json({ error: 'A mensagem mudou ou não pode mais ser editada.' });
  await AuditService.record({ userId: req.user!.uid, userEmail: req.user!.loginName, action: 'UPDATE', entity: 'SYSTEM', entityId: String(messageId), details: { type: 'COMMUNICATION_DIRECT_MESSAGE_EDIT', conversationId, bodyLength: body.length } }, req);
  await recordCommunicationEvent('direct', conversationId, messageId, 'MESSAGE_UPDATED');
  return res.json(publicMessage(updated));
}));

router.put('/direct/:id/messages/:messageId/reactions', requirePermission('communications:write'), allowBodyFields('emoji'), asyncHandler(async (req, res) => {
  const conversationId = Number(req.params.id), messageId = Number(req.params.messageId);
  const emoji = typeof req.body.emoji === 'string' ? req.body.emoji : '';
  if (!Number.isSafeInteger(conversationId) || conversationId < 1 || !Number.isSafeInteger(messageId) || messageId < 1 || !REACTION_EMOJIS.has(emoji)) return res.status(400).json({ error: 'Reação inválida.' });
  const support = await getCommunicationSchemaSupport();
  if (!support.hasReactionsTable) return res.status(503).json({ error: 'Reações não estão disponíveis no momento.' });
  if (!await isDirectMember(conversationId, req.user!.userId)) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const [message] = await db.select({
    id: communicationDirectMessages.id,
    ...(support.directMessages.deletedAt ? { deletedAt: communicationDirectMessages.deletedAt } : {}),
  }).from(communicationDirectMessages)
    .where(and(eq(communicationDirectMessages.id, messageId), eq(communicationDirectMessages.conversationId, conversationId))).limit(1);
  if (!message || ('deletedAt' in message && message.deletedAt)) return res.status(404).json({ error: 'Mensagem não encontrada.' });
  await db.insert(communicationMessageReactions).values({ directMessageId: messageId, userId: req.user!.userId, emoji }).onConflictDoNothing();
  if (support.directMessages.updatedAt) {
    await db.update(communicationDirectMessages).set({ updatedAt: new Date() }).where(eq(communicationDirectMessages.id, messageId));
  }
  return res.json({ success: true });
}));

router.delete('/direct/:id/messages/:messageId/reactions', requirePermission('communications:write'), allowBodyFields('emoji'), asyncHandler(async (req, res) => {
  const conversationId = Number(req.params.id), messageId = Number(req.params.messageId);
  const emoji = typeof req.body.emoji === 'string' ? req.body.emoji : '';
  if (!Number.isSafeInteger(conversationId) || conversationId < 1 || !Number.isSafeInteger(messageId) || messageId < 1 || !REACTION_EMOJIS.has(emoji)) return res.status(400).json({ error: 'Reação inválida.' });
  const support = await getCommunicationSchemaSupport();
  if (!support.hasReactionsTable) return res.status(503).json({ error: 'Reações não estão disponíveis no momento.' });
  if (!await isDirectMember(conversationId, req.user!.userId)) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const [message] = await db.select({ id: communicationDirectMessages.id }).from(communicationDirectMessages)
    .where(and(eq(communicationDirectMessages.id, messageId), eq(communicationDirectMessages.conversationId, conversationId))).limit(1);
  if (!message) return res.status(404).json({ error: 'Mensagem não encontrada.' });
  await db.delete(communicationMessageReactions).where(and(eq(communicationMessageReactions.directMessageId, messageId), eq(communicationMessageReactions.userId, req.user!.userId), eq(communicationMessageReactions.emoji, emoji)));
  if (support.directMessages.updatedAt) {
    await db.update(communicationDirectMessages).set({ updatedAt: new Date() }).where(and(eq(communicationDirectMessages.id, messageId), eq(communicationDirectMessages.conversationId, conversationId)));
  }
  return res.json({ success: true });
}));

router.delete('/direct/:id/messages/:messageId', requirePermission('communications:write'), asyncHandler(async (req, res) => {
  const conversationId = Number(req.params.id), messageId = Number(req.params.messageId);
  if (!Number.isSafeInteger(conversationId) || conversationId < 1 || !Number.isSafeInteger(messageId) || messageId < 1) return res.status(400).json({ error: 'Mensagem ou conversa inválida.' });
  const support = await getCommunicationSchemaSupport();
  const cols = support.directMessages;
  if (!await isDirectMember(conversationId, req.user!.userId)) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const [message] = await db.select({
    id: communicationDirectMessages.id,
    authorUid: communicationDirectMessages.authorUid,
    ...(cols.audioStoragePath ? { audioStoragePath: communicationDirectMessages.audioStoragePath } : {}),
    ...(cols.imageStoragePath ? { imageStoragePath: communicationDirectMessages.imageStoragePath } : {}),
    ...(cols.deletedAt ? { deletedAt: communicationDirectMessages.deletedAt } : {}),
  }).from(communicationDirectMessages).where(and(eq(communicationDirectMessages.id, messageId), eq(communicationDirectMessages.conversationId, conversationId))).limit(1);
  if (!message || message.authorUid !== req.user!.uid || ('deletedAt' in message && message.deletedAt)) {
    return res.status(404).json({ error: 'Mensagem não encontrada ou sem permissão para apagá-la.' });
  }
  const deletedAt = new Date();
  let deleted: { id: number } | undefined;
  if (cols.deletedAt) {
    [deleted] = await db.update(communicationDirectMessages).set({
      body: 'Mensagem apagada',
      deletedAt,
      ...(cols.deletedByUid ? { deletedByUid: req.user!.uid } : {}),
      ...(cols.audioStoragePath ? { audioStoragePath: null } : {}),
      ...(cols.audioMimeType ? { audioMimeType: null } : {}),
      ...(cols.audioDurationMs ? { audioDurationMs: null } : {}),
      ...(cols.attachmentType ? { attachmentType: null } : {}),
      ...(cols.imageStoragePath ? { imageStoragePath: null } : {}),
      ...(cols.imageMimeType ? { imageMimeType: null } : {}),
      ...(cols.imageSizeBytes ? { imageSizeBytes: null } : {}),
      ...(cols.attachmentFileName ? { attachmentFileName: null } : {}),
      ...(cols.drawingData ? { drawingData: null } : {}),
      ...(cols.updatedAt ? { updatedAt: deletedAt } : {}),
    })
      .where(and(eq(communicationDirectMessages.id, messageId), eq(communicationDirectMessages.conversationId, conversationId), eq(communicationDirectMessages.authorUid, req.user!.uid), isNull(communicationDirectMessages.deletedAt)))
      .returning({ id: communicationDirectMessages.id });
  } else {
    [deleted] = await db.delete(communicationDirectMessages)
      .where(and(eq(communicationDirectMessages.id, messageId), eq(communicationDirectMessages.conversationId, conversationId), eq(communicationDirectMessages.authorUid, req.user!.uid)))
      .returning({ id: communicationDirectMessages.id });
  }
  if (!deleted) return res.status(404).json({ error: 'Mensagem não encontrada ou já apagada.' });
  const audioPath = 'audioStoragePath' in message ? message.audioStoragePath : null;
  const imagePath = 'imageStoragePath' in message ? message.imageStoragePath : null;
  if (audioPath) await deletePrivateFile(audioPath).catch((error) => console.error('Failed to remove deleted direct-message audio:', error));
  if (imagePath) await deletePrivateFile(imagePath).catch((error) => console.error('Failed to remove deleted direct-message image:', error));
  await AuditService.record({ userId: req.user!.uid, userEmail: req.user!.loginName, action: 'DELETE', entity: 'SYSTEM', entityId: String(messageId), details: { type: 'COMMUNICATION_DIRECT_MESSAGE', conversationId } }, req);
  await recordCommunicationEvent('direct', conversationId, messageId, 'MESSAGE_DELETED');
  return res.json({ success: true });
}));

router.get('/direct/:id/messages/:messageId/audio', asyncHandler(async (req, res) => {
  const conversationId = Number(req.params.id), messageId = Number(req.params.messageId);
  if (!Number.isInteger(conversationId) || conversationId < 1 || !Number.isInteger(messageId) || messageId < 1) return res.status(400).json({ error: 'Mensagem inválida.' });
  const support = await getCommunicationSchemaSupport();
  if (!support.directMessages.audioStoragePath || !support.directMessages.audioMimeType) return res.status(404).json({ error: 'Áudio não encontrado.' });
  if (!await isDirectMember(conversationId, req.user!.userId)) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const [message] = await db.select({ path: communicationDirectMessages.audioStoragePath, mimeType: communicationDirectMessages.audioMimeType })
    .from(communicationDirectMessages).where(and(eq(communicationDirectMessages.id, messageId), eq(communicationDirectMessages.conversationId, conversationId))).limit(1);
  if (!message?.path || !message.mimeType) return res.status(404).json({ error: 'Áudio não encontrado.' });
  return streamAudio(message.path, message.mimeType, res, (error) => sendPrivateStreamError(res, error, 'Não foi possível carregar o áudio.'));
}));

router.get('/direct/:id/messages/:messageId/image', asyncHandler(async (req, res) => {
  const conversationId = Number(req.params.id), messageId = Number(req.params.messageId);
  if (!Number.isInteger(conversationId) || conversationId < 1 || !Number.isInteger(messageId) || messageId < 1) return res.status(400).json({ error: 'Mensagem inválida.' });
  const support = await getCommunicationSchemaSupport();
  if (!support.directMessages.imageStoragePath || !support.directMessages.imageMimeType) return res.status(404).json({ error: 'Imagem não encontrada.' });
  if (!await isDirectMember(conversationId, req.user!.userId)) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const [message] = await db.select({
    path: communicationDirectMessages.imageStoragePath,
    mimeType: communicationDirectMessages.imageMimeType,
    ...(support.directMessages.attachmentType ? { attachmentType: communicationDirectMessages.attachmentType } : {}),
    ...(support.directMessages.deletedAt ? { deletedAt: communicationDirectMessages.deletedAt } : {}),
  }).from(communicationDirectMessages).where(and(eq(communicationDirectMessages.id, messageId), eq(communicationDirectMessages.conversationId, conversationId))).limit(1);
  if (!message?.path || !message.mimeType || ('attachmentType' in message && message.attachmentType === 'FILE') || ('deletedAt' in message && message.deletedAt)) return res.status(404).json({ error: 'Imagem não encontrada.' });
  return streamPrivateFile(message.path, message.mimeType, `chat-direct-${messageId}`, res, (error) => sendPrivateStreamError(res, error, 'Não foi possível carregar a imagem.'));
}));

router.get('/direct/:id/messages/:messageId/attachment', asyncHandler(async (req, res) => {
  const conversationId = Number(req.params.id), messageId = Number(req.params.messageId);
  if (!Number.isSafeInteger(conversationId) || conversationId < 1 || !Number.isSafeInteger(messageId) || messageId < 1) return res.status(400).json({ error: 'Arquivo inválido.' });
  const support = await getCommunicationSchemaSupport();
  if (!await isDirectMember(conversationId, req.user!.userId)) return res.status(404).json({ error: 'Conversa não encontrada.' });
  if (!support.directMessages.attachmentFileName || !support.directMessages.imageStoragePath || !support.directMessages.imageMimeType) return res.status(404).json({ error: 'Arquivo não encontrado.' });
  const [file] = await db.select({ path: communicationDirectMessages.imageStoragePath, mimeType: communicationDirectMessages.imageMimeType, name: communicationDirectMessages.attachmentFileName, type: communicationDirectMessages.attachmentType, ...(support.directMessages.deletedAt ? { deletedAt: communicationDirectMessages.deletedAt } : {}) }).from(communicationDirectMessages).where(and(eq(communicationDirectMessages.id, messageId), eq(communicationDirectMessages.conversationId, conversationId))).limit(1);
  if (!file?.path || !file.mimeType || !file.name || file.type !== 'FILE' || ('deletedAt' in file && file.deletedAt)) return res.status(404).json({ error: 'Arquivo não encontrado.' });
  return streamPrivateFile(file.path, file.mimeType, file.name, res, (error) => sendPrivateStreamError(res, error, 'Não foi possível baixar o arquivo.'), 'attachment');
}));

router.put('/direct/:id/messages/:messageId/drawing', requirePermission('communications:write'), allowBodyFields('drawingData'), asyncHandler(async (req, res) => {
  const conversationId = Number(req.params.id), messageId = Number(req.params.messageId);
  if (!Number.isSafeInteger(conversationId) || conversationId < 1 || !Number.isSafeInteger(messageId) || messageId < 1) {
    return res.status(400).json({ error: 'Mensagem ou conversa inválida.' });
  }
  const support = await getCommunicationSchemaSupport();
  const cols = support.directMessages;
  if (!cols.drawingData || !cols.imageStoragePath) {
    return res.status(503).json({ error: 'Anotações em imagens não estão disponíveis no momento.' });
  }
  if (!await isDirectMember(conversationId, req.user!.userId)) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const [message] = await db.select(directMessageSelectCols(cols)).from(communicationDirectMessages)
    .where(and(eq(communicationDirectMessages.id, messageId), eq(communicationDirectMessages.conversationId, conversationId))).limit(1);
  if (!message || ('deletedAt' in message && message.deletedAt) || !('imageStoragePath' in message && message.imageStoragePath)) {
    return res.status(404).json({ error: 'Imagem não encontrada nesta conversa.' });
  }
  let sanitized;
  try {
    sanitized = validateDrawingData(req.body?.drawingData);
  } catch (err) {
    return res.status(400).json({ error: err instanceof MediaValidationError ? err.message : 'Anotação inválida.' });
  }
  const [updated] = await db.update(communicationDirectMessages).set({
    ...(cols.attachmentType ? { attachmentType: sanitized.strokes.length > 0 ? 'DRAWING' : 'IMAGE' } : {}),
    drawingData: sanitized as unknown as Record<string, unknown>,
    ...(cols.updatedAt ? { updatedAt: new Date() } : {}),
  }).where(and(eq(communicationDirectMessages.id, messageId), eq(communicationDirectMessages.conversationId, conversationId)))
    .returning(directMessageSelectCols(cols));
  await AuditService.record({
    userId: req.user!.uid,
    userEmail: req.user!.loginName,
    action: 'UPDATE',
    entity: 'SYSTEM',
    entityId: String(messageId),
    details: { type: 'COMMUNICATION_DIRECT_DRAWING', conversationId, strokes: sanitized.strokes.length },
  }, req);
  await recordCommunicationEvent('direct', conversationId, messageId, 'MESSAGE_UPDATED');
  return res.json(publicMessage(updated));
}));

router.get('/direct/:id/profile', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Conversa inválida.' });
  const support = await getCommunicationSchemaSupport();
  const participant = await withDbRetry(async () => {
    if (!await isDirectMember(id, req.user!.userId)) return 'NOT_FOUND' as const;
    const [found] = await db.select({
      id: users.id,
      name: users.name,
      department: users.department,
      role: users.role,
      status: users.status,
      ...(support.userAvatarUrl ? { avatarUrl: users.avatarUrl } : {}),
    })
      .from(communicationDirectMembers).innerJoin(users, eq(users.id, communicationDirectMembers.userId))
      .where(and(eq(communicationDirectMembers.conversationId, id), ne(users.id, req.user!.userId))).limit(1);
    return found ? { ...found, avatarUrl: 'avatarUrl' in found ? (found.avatarUrl ?? null) : null } : null;
  });
  if (participant === 'NOT_FOUND') return res.status(404).json({ error: 'Conversa não encontrada.' });
  return participant ? res.json(participant) : res.status(404).json({ error: 'Participante não encontrado.' });
}));

router.patch('/direct/:id/read', requirePermission('communications:write'), asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Conversa inválida.' });
  const support = await getCommunicationSchemaSupport();
  if (!await isDirectMember(id, req.user!.userId)) return res.status(404).json({ error: 'Conversa não encontrada.' });
  if (!support.directMembersLastReadAt) return res.json({ success: true });
  const [member] = await db.select({ lastReadAt: communicationDirectMembers.lastReadAt }).from(communicationDirectMembers).where(and(
    eq(communicationDirectMembers.conversationId, id),
    eq(communicationDirectMembers.userId, req.user!.userId),
  )).limit(1);
  const readAt = new Date();
  await db.update(communicationDirectMembers).set({ lastReadAt: readAt }).where(and(
    eq(communicationDirectMembers.conversationId, id),
    eq(communicationDirectMembers.userId, req.user!.userId),
  ));
  if (member && support.directMessages.updatedAt) {
    await db.update(communicationDirectMessages).set({ updatedAt: readAt }).where(and(
      eq(communicationDirectMessages.conversationId, id),
      ne(communicationDirectMessages.authorUid, req.user!.uid),
      gt(communicationDirectMessages.createdAt, member.lastReadAt),
    ));
  }
  return res.json({ success: true });
}));

router.post('/direct/start', requirePermission('communications:write'), allowBodyFields('recipientId'), asyncHandler(async (req, res) => {
  const recipientId = Number(req.body.recipientId);
  if (!Number.isInteger(recipientId) || recipientId < 1 || recipientId === req.user!.userId) {
    return res.status(400).json({ error: 'Destinatário inválido.' });
  }
  const [recipient] = await db.select({ id: users.id }).from(users)
    .where(and(eq(users.id, recipientId), eq(users.status, 'ACTIVE'), inArray(users.role, ['ADMIN', 'SUPERVISOR', 'OPERATOR']))).limit(1);
  if (!recipient) return res.status(404).json({ error: 'Usuário ativo não encontrado.' });
  const [lowerId, higherId] = [req.user!.userId, recipientId].sort((left, right) => left - right);
  const directKey = `${lowerId}:${higherId}`;
  const result = await db.transaction(async (tx) => {
    const [inserted] = await tx.insert(communicationDirectConversations)
      .values({ directKey, createdByUid: req.user!.uid })
      .onConflictDoNothing({ target: communicationDirectConversations.directKey }).returning();
    let conversation = inserted;
    if (!conversation) {
      [conversation] = await tx.select().from(communicationDirectConversations).where(eq(communicationDirectConversations.directKey, directKey)).limit(1);
    }
    if (!conversation) throw new Error('Não foi possível iniciar a conversa.');
    await insertDirectMembers(tx, conversation.id, [req.user!.userId, recipientId]);
    return { conversationId: conversation.id };
  });
  return res.status(200).json(result);
}));

router.post('/direct/messages', requirePermission('communications:write'), allowBodyFields('recipientId', 'body', 'clientMessageId', 'mentionedUserIds'), asyncHandler(async (req, res) => {
  const recipientId = Number(req.body.recipientId);
  const body = typeof req.body.body === 'string' ? req.body.body.trim() : '';
  const clientMessageId = normalizedClientMessageId(req.body.clientMessageId);
  const mentionedUserIds = normalizedMentionedUserIds(req.body.mentionedUserIds);
  if (!Number.isInteger(recipientId) || recipientId < 1 || recipientId === req.user!.userId || !body || body.length > 4000) {
    return res.status(400).json({ error: 'Destinatário ou mensagem inválidos.' });
  }
  const support = await getCommunicationSchemaSupport();
  const [recipient] = await db.select({ id: users.id }).from(users)
    .where(and(eq(users.id, recipientId), eq(users.status, 'ACTIVE'), inArray(users.role, ['ADMIN', 'SUPERVISOR', 'OPERATOR']))).limit(1);
  if (!recipient) return res.status(404).json({ error: 'Usuário ativo não encontrado.' });
  const [lowerId, higherId] = [req.user!.userId, recipientId].sort((left, right) => left - right);
  const directKey = `${lowerId}:${higherId}`;
  if (clientMessageId && support.directMessages.clientMessageId) {
    const [conversation] = await db.select({ id: communicationDirectConversations.id }).from(communicationDirectConversations)
      .where(eq(communicationDirectConversations.directKey, directKey)).limit(1);
    if (conversation) {
      const existing = await findExistingMessage('direct', conversation.id, req.user!.uid, clientMessageId, support);
      if (existing) return res.status(200).json({ conversationId: conversation.id, message: existing });
    }
  }
  const result = await db.transaction(async (tx) => {
    const [inserted] = await tx.insert(communicationDirectConversations)
      .values({ directKey, createdByUid: req.user!.uid })
      .onConflictDoNothing({ target: communicationDirectConversations.directKey }).returning();
    let conversation = inserted;
    if (!conversation) {
      [conversation] = await tx.select().from(communicationDirectConversations).where(eq(communicationDirectConversations.directKey, directKey)).limit(1);
    }
    if (!conversation) throw new Error('Não foi possível iniciar a conversa.');
    await insertDirectMembers(tx, conversation.id, [req.user!.userId, recipientId]);
    const message = await insertMessageRow(
      tx,
      'communication_direct_messages',
      'conversation_id',
      'conversation_id AS "conversationId"',
      conversation.id,
      support.directMessages,
      { body, clientMessageId, authorUid: req.user!.uid, authorName: req.user!.name },
    );
    return { conversationId: conversation.id, message: publicMessage(message) };
  });
  await recordCommunicationEvent('direct', result.conversationId, result.message.id, 'MESSAGE_CREATED');
  void NotificationsService.notifyCommunicationMessage({
    kind: 'direct',
    conversationId: result.conversationId,
    messageId: result.message.id,
    actorUserId: req.user!.userId,
    authorName: req.user!.name,
    body,
    mentionedUserIds,
  });
  return res.status(201).json(result);
}));

router.post('/direct/:id/messages', requirePermission('communications:write'), allowBodyFields('body', 'replyToMessageId', 'clientMessageId', 'mentionedUserIds'), asyncHandler(async (req, res) => {
  const id = Number(req.params.id), body = typeof req.body.body === 'string' ? req.body.body.trim() : '';
  if (!Number.isInteger(id) || id < 1 || !body || body.length > 4000) return res.status(400).json({ error: 'Mensagem ou conversa inválida.' });
  const support = await getCommunicationSchemaSupport();
  if (!await isDirectMember(id, req.user!.userId)) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const clientMessageId = normalizedClientMessageId(req.body.clientMessageId);
  const mentionedUserIds = normalizedMentionedUserIds(req.body.mentionedUserIds);
  const existing = await findExistingMessage('direct', id, req.user!.uid, clientMessageId, support);
  if (existing) return res.status(200).json(existing);
  const replyToMessageId = req.body.replyToMessageId == null ? null : Number(req.body.replyToMessageId);
  if (replyToMessageId !== null) {
    const [source] = await db.select({ id: communicationDirectMessages.id }).from(communicationDirectMessages)
      .where(and(eq(communicationDirectMessages.id, replyToMessageId), eq(communicationDirectMessages.conversationId, id))).limit(1);
    if (!Number.isInteger(replyToMessageId) || !source) return res.status(400).json({ error: 'A mensagem respondida não pertence a esta conversa.' });
  }
  const message = await insertMessageRow(
    db,
    'communication_direct_messages',
    'conversation_id',
    'conversation_id AS "conversationId"',
    id,
    support.directMessages,
    {
      body,
      clientMessageId,
      ...(support.directMessages.replyToMessageId ? { replyToMessageId } : {}),
      authorUid: req.user!.uid,
      authorName: req.user!.name,
    },
  );
  await recordCommunicationEvent('direct', id, message.id, 'MESSAGE_CREATED');
  void NotificationsService.notifyCommunicationMessage({
    kind: 'direct',
    conversationId: id,
    messageId: message.id,
    actorUserId: req.user!.userId,
    authorName: req.user!.name,
    body,
    mentionedUserIds,
  });
  return res.status(201).json(publicMessage(message));
}));

router.post('/direct/:id/audio', requirePermission('communications:write'), requireMediaUploadCapacity, express.raw({ type: 'audio/*', limit: MAX_AUDIO_BYTES }), asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Conversa inválida.' });
  const support = await getCommunicationSchemaSupport();
  const cols = support.directMessages;
  if (!cols.audioStoragePath || !cols.audioMimeType || !cols.audioDurationMs) {
    return res.status(503).json({ error: 'Envio de áudio não está disponível no momento.' });
  }
  if (!await isDirectMember(id, req.user!.userId)) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const audio = validatedAudioBody(req, res);
  if (!audio) return;
  const extension = audio.mimeType === 'audio/ogg' ? 'ogg' : audio.mimeType === 'audio/mp4' ? 'm4a' : audio.mimeType === 'audio/mpeg' ? 'mp3' : 'webm';
  const objectPath = `communications/direct/${id}/${randomUUID()}.${extension}`;
  const [storedPath, transcriptionText] = await Promise.all([
    savePrivateFile(objectPath, audio.buffer, audio.mimeType, 'hot'),
    transcribeAudioBuffer(audio.buffer, audio.mimeType),
  ]);
  try {
    const message = await insertMessageRow(
      db,
      'communication_direct_messages',
      'conversation_id',
      'conversation_id AS "conversationId"',
      id,
      cols,
      {
        body: 'Mensagem de áudio',
        authorUid: req.user!.uid,
        authorName: req.user!.name,
        audioStoragePath: storedPath,
        audioMimeType: audio.mimeType,
        audioDurationMs: audio.durationMs,
        ...(cols.transcriptionText ? { transcriptionText } : {}),
        ...(cols.retentionStatus ? { retentionStatus: 'HOT' } : {}),
      },
    );
    await AuditService.record({
      userId: req.user!.uid,
      userEmail: req.user!.loginName,
      action: 'CREATE',
      entity: 'SYSTEM',
      entityId: String(message.id),
      details: {
        type: 'COMMUNICATION_DIRECT_AUDIO',
        conversationId: id,
        sizeBytes: audio.buffer.length,
        durationMs: audio.durationMs,
        transcribed: Boolean(transcriptionText),
      },
    }, req);
    await recordCommunicationEvent('direct', id, message.id, 'MESSAGE_CREATED');
    void NotificationsService.notifyCommunicationMessage({ kind: 'direct', conversationId: id, messageId: message.id, actorUserId: req.user!.userId, authorName: req.user!.name, body: message.body });
    return res.status(201).json(publicMessage(message));
  } catch (error) { await deletePrivateFile(storedPath).catch(() => undefined); throw error; }
}));

router.post('/direct/:id/image', requirePermission('communications:write'), requireMediaUploadCapacity, express.raw({ type: IMAGE_RAW_TYPES, limit: MAX_IMAGE_BYTES }), asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Conversa inválida.' });
  const support = await getCommunicationSchemaSupport();
  const cols = support.directMessages;
  if (!cols.imageStoragePath || !cols.imageMimeType) {
    return res.status(503).json({ error: 'Envio de imagens não está disponível no momento.' });
  }
  if (!await isDirectMember(id, req.user!.userId)) return res.status(404).json({ error: 'Conversa não encontrada.' });
  if (!Buffer.isBuffer(req.body)) return res.status(415).json({ error: 'Envie uma imagem PNG, JPEG ou WebP de até 5 MB.' });
  let validated;
  try {
    validated = validateImageUpload(req.body, req.get('content-type'));
  } catch (err) {
    return res.status(400).json({ error: err instanceof MediaValidationError ? err.message : 'Imagem inválida.' });
  }
  const caption = typeof req.query.caption === 'string' && req.query.caption.trim()
    ? req.query.caption.trim().slice(0, 500)
    : 'Imagem anexada';
  const objectPath = `communications/direct/${id}/${randomUUID()}.${validated.extension}`;
  const storedPath = await savePrivateFile(objectPath, req.body, validated.mimeType, 'hot');
  try {
    const message = await insertMessageRow(
      db,
      'communication_direct_messages',
      'conversation_id',
      'conversation_id AS "conversationId"',
      id,
      cols,
      {
        body: caption,
        authorUid: req.user!.uid,
        authorName: req.user!.name,
        ...(cols.attachmentType ? { attachmentType: 'IMAGE' } : {}),
        ...(cols.retentionStatus ? { retentionStatus: 'HOT' } : {}),
        imageStoragePath: storedPath,
        imageMimeType: validated.mimeType,
        ...(cols.imageSizeBytes ? { imageSizeBytes: req.body.length } : {}),
      },
    );
    await AuditService.record({
      userId: req.user!.uid,
      userEmail: req.user!.loginName,
      action: 'CREATE',
      entity: 'SYSTEM',
      entityId: String(message.id),
      details: { type: 'COMMUNICATION_DIRECT_IMAGE', conversationId: id, sizeBytes: req.body.length },
    }, req);
    await recordCommunicationEvent('direct', id, message.id, 'MESSAGE_CREATED');
    void NotificationsService.notifyCommunicationMessage({ kind: 'direct', conversationId: id, messageId: message.id, actorUserId: req.user!.userId, authorName: req.user!.name, body: message.body });
    return res.status(201).json(publicMessage(message));
  } catch (error) {
    await deletePrivateFile(storedPath).catch(() => undefined);
    throw error;
  }
}));

router.post('/direct/:id/attachment', requirePermission('communications:write'), requireMediaUploadCapacity, express.raw({ type: 'application/octet-stream', limit: MAX_ATTACHMENT_BYTES }), asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Conversa inválida.' });
  let cols = (await getCommunicationSchemaSupport()).directMessages;
  if (!cols.attachmentFileName || !cols.imageStoragePath || !cols.imageMimeType || !cols.attachmentType) {
    cols = (await getCommunicationSchemaSupport(true)).directMessages;
  }
  if (!cols.attachmentFileName || !cols.imageStoragePath || !cols.imageMimeType || !cols.attachmentType) return res.status(503).json({ error: 'Anexos ainda não foram habilitados no banco. Aplique a migração da Central de Comunicação.' });
  if (!await isDirectMember(id, req.user!.userId)) return res.status(404).json({ error: 'Conversa não encontrada.' });
  if (!Buffer.isBuffer(req.body)) return res.status(415).json({ error: 'Envie PDF, DOCX, XLSX, PPTX, CSV ou TXT de até 10 MB.' });
  const name = cleanAttachmentFilename(typeof req.query.filename === 'string' ? req.query.filename : 'arquivo');
  let detected;
  try { detected = validateCommunicationAttachment(req.body, name, req.get('content-type') || ''); }
  catch (error) { return res.status(400).json({ error: error instanceof MediaValidationError ? error.message : 'Arquivo inválido.' }); }
  const path = await savePrivateFile(`communications/direct/${id}/${randomUUID()}.${detected.extension}`, req.body, detected.mimeType, 'hot');
  try {
    const message = await insertMessageRow(db, 'communication_direct_messages', 'conversation_id', 'conversation_id AS "conversationId"', id, cols, {
      body: name, authorUid: req.user!.uid, authorName: req.user!.name, attachmentType: 'FILE', attachmentFileName: name,
      imageStoragePath: path, imageMimeType: detected.mimeType, imageSizeBytes: req.body.length, retentionStatus: 'HOT',
    });
    await AuditService.record({ userId: req.user!.uid, userEmail: req.user!.loginName, action: 'CREATE', entity: 'SYSTEM', entityId: String(message.id), details: { type: 'COMMUNICATION_DIRECT_FILE', conversationId: id, sizeBytes: req.body.length, extension: detected.extension } }, req);
    await recordCommunicationEvent('direct', id, message.id, 'MESSAGE_CREATED');
    void NotificationsService.notifyCommunicationMessage({ kind: 'direct', conversationId: id, messageId: message.id, actorUserId: req.user!.userId, authorName: req.user!.name, body: message.body });
    return res.status(201).json(publicMessage(message));
  } catch (error) { await deletePrivateFile(path).catch(() => undefined); throw error; }
}));

router.get('/groups', asyncHandler(async (req, res) => {
  const support = await getCommunicationSchemaSupport();
  const payload = await withDbRetry(async () => {
    const groups = await db.select({
      id: communicationGroups.id,
      name: communicationGroups.name,
      sector: communicationGroups.sector,
      createdAt: communicationGroups.createdAt,
      createdByUid: communicationGroups.createdByUid,
      ...(support.groupMembersLastReadAt ? { lastReadAt: communicationGroupMembers.lastReadAt } : {}),
      ...(support.groupMembersHistoryClearedAt ? { historyClearedAt: communicationGroupMembers.historyClearedAt } : {}),
    })
      .from(communicationGroups).innerJoin(communicationGroupMembers, eq(communicationGroupMembers.groupId, communicationGroups.id))
      .where(eq(communicationGroupMembers.userId, req.user!.userId))
      .orderBy(asc(communicationGroups.sector), asc(communicationGroups.name));
    if (!groups.length) return [];
    const groupIds = groups.map((group) => group.id);
    const [latestMessages, unreadRows] = await Promise.all([
      db.selectDistinctOn([communicationMessages.groupId], {
        groupId: communicationMessages.groupId,
        body: communicationMessages.body,
        authorUid: communicationMessages.authorUid,
        authorName: communicationMessages.authorName,
        createdAt: communicationMessages.createdAt,
        ...(support.groupMessages.imageStoragePath ? { imageStoragePath: communicationMessages.imageStoragePath } : {}),
        ...(support.groupMessages.audioStoragePath ? { audioStoragePath: communicationMessages.audioStoragePath } : {}),
        ...(support.groupMessages.attachmentType ? { attachmentType: communicationMessages.attachmentType } : {}),
        ...(support.groupMessages.deletedAt ? { deletedAt: communicationMessages.deletedAt } : {}),
      }).from(communicationMessages).innerJoin(communicationGroupMembers, and(
        eq(communicationGroupMembers.groupId, communicationMessages.groupId),
        eq(communicationGroupMembers.userId, req.user!.userId),
      )).where(and(
        inArray(communicationMessages.groupId, groupIds),
        ...(support.groupMembersHistoryClearedAt ? [or(
          isNull(communicationGroupMembers.historyClearedAt),
          gt(communicationMessages.createdAt, communicationGroupMembers.historyClearedAt),
        )!] : []),
      ))
        .orderBy(communicationMessages.groupId, desc(communicationMessages.createdAt)),
      support.groupMembersLastReadAt
        ? db.select({ groupId: communicationGroupMembers.groupId, unreadCount: count() })
          .from(communicationMessages)
          .innerJoin(communicationGroupMembers, and(
            eq(communicationGroupMembers.groupId, communicationMessages.groupId),
            eq(communicationGroupMembers.userId, req.user!.userId),
          ))
          .where(and(
            inArray(communicationMessages.groupId, groupIds),
            gt(communicationMessages.createdAt, communicationGroupMembers.lastReadAt),
            ne(communicationMessages.authorUid, req.user!.uid),
          ))
          .groupBy(communicationGroupMembers.groupId)
        : Promise.resolve([] as Array<{ groupId: number; unreadCount: number }>),
    ]);
    const latestByGroup = new Map(latestMessages.map((message) => [message.groupId, message]));
    const unreadByGroup = new Map(unreadRows.map((row) => [row.groupId, row.unreadCount]));
    const result = groups.map(({ createdByUid, ...group }) => ({
      id: group.id,
      name: group.name,
      sector: group.sector,
      createdAt: group.createdAt,
      canDelete: createdByUid === req.user!.uid,
      lastMessage: publicLastMessage(latestByGroup.get(group.id)),
      unreadCount: unreadByGroup.get(group.id) || 0,
    }));
    return result.sort((left, right) => {
      const leftActivity = left.lastMessage?.createdAt?.getTime?.() ?? left.createdAt.getTime();
      const rightActivity = right.lastMessage?.createdAt?.getTime?.() ?? right.createdAt.getTime();
      return rightActivity - leftActivity;
    });
  });
  return res.json(payload);
}));

router.patch('/groups/:id/clear', requirePermission('communications:write'), asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Grupo inválido.' });
  const support = await getCommunicationSchemaSupport();
  if (!await isGroupMember(id, req.user!.userId)) return res.status(404).json({ error: 'Grupo não encontrado.' });
  if (!support.groupMembersHistoryClearedAt) {
    return res.status(503).json({ error: 'Limpar histórico não está disponível antes da atualização do banco de dados.' });
  }
  const clearedAt = new Date();
  const [membership] = await db.update(communicationGroupMembers).set({
    historyClearedAt: clearedAt,
    ...(support.groupMembersLastReadAt ? { lastReadAt: clearedAt } : {}),
  }).where(and(
    eq(communicationGroupMembers.groupId, id), eq(communicationGroupMembers.userId, req.user!.userId),
  )).returning({ id: communicationGroupMembers.id });
  if (!membership) return res.status(404).json({ error: 'Grupo não encontrado.' });
  return res.json({ success: true, clearedAt });
}));

router.delete('/groups/:id', requirePermission('communications:write'), asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Grupo inválido.' });
  const support = await getCommunicationSchemaSupport();
  const cols = support.groupMessages;
  const [group] = await db.select({ name: communicationGroups.name, sector: communicationGroups.sector, createdByUid: communicationGroups.createdByUid })
    .from(communicationGroups).where(eq(communicationGroups.id, id)).limit(1);
  if (!group) return res.status(404).json({ error: 'Grupo não encontrado.' });
  if (group.createdByUid !== req.user!.uid) return res.status(403).json({ error: 'Somente quem criou o grupo pode apagá-lo.' });
  const mediaRows = (cols.audioStoragePath || cols.imageStoragePath)
    ? await db.select({
      ...(cols.audioStoragePath ? { audioPath: communicationMessages.audioStoragePath } : {}),
      ...(cols.imageStoragePath ? { imagePath: communicationMessages.imageStoragePath } : {}),
    }).from(communicationMessages).where(eq(communicationMessages.groupId, id))
    : [];
  await AuditService.record({ userId: req.user!.uid, userEmail: req.user!.loginName, action: 'DELETE', entity: 'SYSTEM', entityId: String(id), details: { type: 'COMMUNICATION_GROUP', groupName: group.name, sector: group.sector } }, req);
  await db.delete(communicationGroups).where(eq(communicationGroups.id, id));
  const audioPaths = mediaRows.flatMap((row) => ('audioPath' in row && row.audioPath) ? [row.audioPath] : []);
  const imagePaths = mediaRows.flatMap((row) => ('imagePath' in row && row.imagePath) ? [row.imagePath] : []);
  if (audioPaths.length) {
    const results = await Promise.allSettled(audioPaths.map(path => deletePrivateFile(path)));
    results.filter(result => result.status === 'rejected').forEach(() => console.error('Failed to remove audio files from deleted communication group:', id));
  }
  if (imagePaths.length) {
    await Promise.allSettled(imagePaths.map(path => deletePrivateFile(path)));
  }
  return res.json({ success: true });
}));

router.get('/groups/:id/messages', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Grupo inválido.' });
  const page = messagePageOptions(req);
  if (page.beforeId && page.afterId) return res.status(400).json({ error: 'Use um único cursor de mensagens.' });
  const support = await getCommunicationSchemaSupport();
  const cols = support.groupMessages;
  const result = await withDbRetry(async () => {
    const [membership] = await db.select({
      id: communicationGroupMembers.id,
      ...(support.groupMembersHistoryClearedAt ? { historyClearedAt: communicationGroupMembers.historyClearedAt } : {}),
    }).from(communicationGroupMembers).where(and(
      eq(communicationGroupMembers.groupId, id), eq(communicationGroupMembers.userId, req.user!.userId),
    )).limit(1);
    if (!membership) return null;
    const basePredicates = [eq(communicationMessages.groupId, id)];
    const historyClearedAt = 'historyClearedAt' in membership ? membership.historyClearedAt : null;
    if (historyClearedAt) basePredicates.push(gt(communicationMessages.createdAt, historyClearedAt));
    if (page.search) basePredicates.push(messageSearchPredicate(communicationMessages.body, communicationMessages.authorName, page.search));
    const predicates = [...basePredicates];
    const changeFilters = (afterDate: Date) => [
      ...(cols.updatedAt ? [gt(communicationMessages.updatedAt, afterDate)] : []),
      ...(cols.deletedAt ? [gt(communicationMessages.deletedAt, afterDate)] : []),
    ];
    if (page.beforeId) predicates.push(lt(communicationMessages.id, page.beforeId));
    else if (page.afterId && page.changedAfter) predicates.push(or(gt(communicationMessages.id, page.afterId), ...changeFilters(page.changedAfter))!);
    else if (page.afterId) predicates.push(gt(communicationMessages.id, page.afterId));
    else if (page.changedAfter) predicates.push(or(gt(communicationMessages.createdAt, page.changedAfter), ...changeFilters(page.changedAfter))!);
    const [rows, totalRows] = await Promise.all([
      db.select(groupMessageSelectCols(cols)).from(communicationMessages).where(and(...predicates))
        .orderBy(page.afterId ? asc(communicationMessages.id) : desc(communicationMessages.id)).limit(page.limit),
      page.search ? db.select({ total: count() }).from(communicationMessages).where(and(...basePredicates)) : Promise.resolve(null),
    ]);
    const items = await messagePagePayload(page.afterId ? rows : rows.reverse(), 'group', id, req.user!.userId, req.user!.uid, support);
    return page.search ? { items, total: totalRows?.[0]?.total || 0 } : items;
  });
  if (!result) return res.status(404).json({ error: 'Grupo não encontrado.' });
  return res.json(result);
}));

router.get('/groups/:id/message-actions', asyncHandler(async (req, res) => {
  const groupId = Number(req.params.id);
  if (!Number.isSafeInteger(groupId) || groupId < 1) return res.status(400).json({ error: 'Grupo inválido.' });
  if (!await isGroupMember(groupId, req.user!.userId)) return res.status(404).json({ error: 'Grupo não encontrado.' });
  return res.json(await readMessageUserActions('group', groupId, req.user!.userId));
}));

router.put('/groups/:id/messages/:messageId/actions', requirePermission('communications:write'), allowBodyFields('action', 'enabled'), asyncHandler(async (req, res) => {
  const groupId = Number(req.params.id), messageId = Number(req.params.messageId);
  const action = req.body.action as MessageUserAction;
  const enabled = req.body.enabled;
  if (!Number.isSafeInteger(groupId) || groupId < 1 || !Number.isSafeInteger(messageId) || messageId < 1 || !['pin', 'favorite'].includes(action) || typeof enabled !== 'boolean') return res.status(400).json({ error: 'Ação de mensagem inválida.' });
  let support = await getCommunicationSchemaSupport();
  if (!await isGroupMember(groupId, req.user!.userId)) return res.status(404).json({ error: 'Grupo não encontrado.' });
  if (!support.hasMessageUserActionsTable) support = await getCommunicationSchemaSupport(true);
  if (!support.hasMessageUserActionsTable) return res.status(503).json({ error: 'Fixação e favoritos ainda não foram habilitados no banco. Aplique a migração da Central de Comunicação.' });
  const [message] = await db.select({ id: communicationMessages.id }).from(communicationMessages)
    .where(and(eq(communicationMessages.id, messageId), eq(communicationMessages.groupId, groupId), ...(support.groupMessages.deletedAt ? [isNull(communicationMessages.deletedAt)] : []))).limit(1);
  if (!message) return res.status(404).json({ error: 'Mensagem não encontrada.' });
  await writeMessageUserAction('group', groupId, messageId, req.user!.userId, action, enabled);
  return res.json(await readMessageUserActions('group', groupId, req.user!.userId));
}));

router.put('/groups/:id/messages/:messageId', requirePermission('communications:write'), allowBodyFields('body'), asyncHandler(async (req, res) => {
  const groupId = Number(req.params.id), messageId = Number(req.params.messageId);
  const body = typeof req.body.body === 'string' ? req.body.body.trim() : '';
  if (!Number.isSafeInteger(groupId) || groupId < 1 || !Number.isSafeInteger(messageId) || messageId < 1 || !body || body.length > 4000) return res.status(400).json({ error: 'O texto deve ter entre 1 e 4.000 caracteres.' });
  let cols = (await getCommunicationSchemaSupport()).groupMessages;
  if (!await isGroupMember(groupId, req.user!.userId)) return res.status(404).json({ error: 'Grupo não encontrado.' });
  if (!cols.editedAt) cols = (await getCommunicationSchemaSupport(true)).groupMessages;
  if (!cols.editedAt) return res.status(503).json({ error: 'Edição de mensagens ainda não foi habilitada no banco. Aplique a migração da Central de Comunicação.' });
  const [message] = await db.select({
    id: communicationMessages.id,
    authorUid: communicationMessages.authorUid,
    body: communicationMessages.body,
    createdAt: communicationMessages.createdAt,
    ...(cols.editedAt ? { editedAt: communicationMessages.editedAt } : {}),
    ...(cols.deletedAt ? { deletedAt: communicationMessages.deletedAt } : {}),
    ...(cols.audioStoragePath ? { audioStoragePath: communicationMessages.audioStoragePath } : {}),
    ...(cols.imageStoragePath ? { imageStoragePath: communicationMessages.imageStoragePath } : {}),
    ...(cols.attachmentType ? { attachmentType: communicationMessages.attachmentType } : {}),
  }).from(communicationMessages).where(and(eq(communicationMessages.id, messageId), eq(communicationMessages.groupId, groupId))).limit(1);
  if (!message || message.authorUid !== req.user!.uid || ('deletedAt' in message && message.deletedAt)) return res.status(404).json({ error: 'Mensagem não encontrada ou sem permissão para editá-la.' });
  if (Date.now() - message.createdAt.getTime() > MESSAGE_EDIT_WINDOW_MS) return res.status(403).json({ error: 'O prazo de 15 minutos para editar esta mensagem terminou.' });
  if (('audioStoragePath' in message && message.audioStoragePath) || ('imageStoragePath' in message && message.imageStoragePath) || ('attachmentType' in message && message.attachmentType)) return res.status(400).json({ error: 'Por enquanto, só é possível editar mensagens de texto.' });
  if (body === message.body) return res.json(publicMessage(message));
  const editedAt = new Date();
  const [updated] = await db.update(communicationMessages).set({
    body,
    editedAt,
    ...(cols.updatedAt ? { updatedAt: editedAt } : {}),
  }).where(and(eq(communicationMessages.id, messageId), eq(communicationMessages.groupId, groupId), eq(communicationMessages.authorUid, req.user!.uid), gt(communicationMessages.createdAt, new Date(Date.now() - MESSAGE_EDIT_WINDOW_MS)), ...(cols.deletedAt ? [isNull(communicationMessages.deletedAt)] : [])))
    .returning(groupMessageSelectCols(cols));
  if (!updated) return res.status(409).json({ error: 'A mensagem mudou ou não pode mais ser editada.' });
  await AuditService.record({ userId: req.user!.uid, userEmail: req.user!.loginName, action: 'UPDATE', entity: 'SYSTEM', entityId: String(messageId), details: { type: 'COMMUNICATION_GROUP_MESSAGE_EDIT', groupId, bodyLength: body.length } }, req);
  await recordCommunicationEvent('group', groupId, messageId, 'MESSAGE_UPDATED');
  return res.json(publicMessage(updated));
}));

router.put('/groups/:id/messages/:messageId/reactions', requirePermission('communications:write'), allowBodyFields('emoji'), asyncHandler(async (req, res) => {
  const groupId = Number(req.params.id), messageId = Number(req.params.messageId);
  const emoji = typeof req.body.emoji === 'string' ? req.body.emoji : '';
  if (!Number.isSafeInteger(groupId) || groupId < 1 || !Number.isSafeInteger(messageId) || messageId < 1 || !REACTION_EMOJIS.has(emoji)) return res.status(400).json({ error: 'Reação inválida.' });
  const support = await getCommunicationSchemaSupport();
  if (!support.hasReactionsTable) return res.status(503).json({ error: 'Reações não estão disponíveis no momento.' });
  if (!await isGroupMember(groupId, req.user!.userId)) return res.status(404).json({ error: 'Grupo não encontrado.' });
  const [message] = await db.select({
    id: communicationMessages.id,
    ...(support.groupMessages.deletedAt ? { deletedAt: communicationMessages.deletedAt } : {}),
  }).from(communicationMessages)
    .where(and(eq(communicationMessages.id, messageId), eq(communicationMessages.groupId, groupId))).limit(1);
  if (!message || ('deletedAt' in message && message.deletedAt)) return res.status(404).json({ error: 'Mensagem não encontrada.' });
  await db.insert(communicationMessageReactions).values({ groupMessageId: messageId, userId: req.user!.userId, emoji }).onConflictDoNothing();
  if (support.groupMessages.updatedAt) {
    await db.update(communicationMessages).set({ updatedAt: new Date() }).where(eq(communicationMessages.id, messageId));
  }
  return res.json({ success: true });
}));

router.delete('/groups/:id/messages/:messageId/reactions', requirePermission('communications:write'), allowBodyFields('emoji'), asyncHandler(async (req, res) => {
  const groupId = Number(req.params.id), messageId = Number(req.params.messageId);
  const emoji = typeof req.body.emoji === 'string' ? req.body.emoji : '';
  if (!Number.isSafeInteger(groupId) || groupId < 1 || !Number.isSafeInteger(messageId) || messageId < 1 || !REACTION_EMOJIS.has(emoji)) return res.status(400).json({ error: 'Reação inválida.' });
  const support = await getCommunicationSchemaSupport();
  if (!support.hasReactionsTable) return res.status(503).json({ error: 'Reações não estão disponíveis no momento.' });
  if (!await isGroupMember(groupId, req.user!.userId)) return res.status(404).json({ error: 'Grupo não encontrado.' });
  const [message] = await db.select({ id: communicationMessages.id }).from(communicationMessages)
    .where(and(eq(communicationMessages.id, messageId), eq(communicationMessages.groupId, groupId))).limit(1);
  if (!message) return res.status(404).json({ error: 'Mensagem não encontrada.' });
  await db.delete(communicationMessageReactions).where(and(eq(communicationMessageReactions.groupMessageId, messageId), eq(communicationMessageReactions.userId, req.user!.userId), eq(communicationMessageReactions.emoji, emoji)));
  if (support.groupMessages.updatedAt) {
    await db.update(communicationMessages).set({ updatedAt: new Date() }).where(and(eq(communicationMessages.id, messageId), eq(communicationMessages.groupId, groupId)));
  }
  return res.json({ success: true });
}));

router.delete('/groups/:id/messages/:messageId', requirePermission('communications:write'), asyncHandler(async (req, res) => {
  const groupId = Number(req.params.id), messageId = Number(req.params.messageId);
  if (!Number.isSafeInteger(groupId) || groupId < 1 || !Number.isSafeInteger(messageId) || messageId < 1) return res.status(400).json({ error: 'Mensagem ou grupo inválido.' });
  const support = await getCommunicationSchemaSupport();
  const cols = support.groupMessages;
  if (!await isGroupMember(groupId, req.user!.userId)) return res.status(404).json({ error: 'Grupo não encontrado.' });
  const [message] = await db.select({
    id: communicationMessages.id,
    authorUid: communicationMessages.authorUid,
    ...(cols.audioStoragePath ? { audioStoragePath: communicationMessages.audioStoragePath } : {}),
    ...(cols.imageStoragePath ? { imageStoragePath: communicationMessages.imageStoragePath } : {}),
    ...(cols.deletedAt ? { deletedAt: communicationMessages.deletedAt } : {}),
  }).from(communicationMessages).where(and(eq(communicationMessages.id, messageId), eq(communicationMessages.groupId, groupId))).limit(1);
  if (!message || message.authorUid !== req.user!.uid || ('deletedAt' in message && message.deletedAt)) {
    return res.status(404).json({ error: 'Mensagem não encontrada ou sem permissão para apagá-la.' });
  }
  const deletedAt = new Date();
  let deleted: { id: number } | undefined;
  if (cols.deletedAt) {
    [deleted] = await db.update(communicationMessages).set({
      body: 'Mensagem apagada',
      deletedAt,
      ...(cols.deletedByUid ? { deletedByUid: req.user!.uid } : {}),
      ...(cols.audioStoragePath ? { audioStoragePath: null } : {}),
      ...(cols.audioMimeType ? { audioMimeType: null } : {}),
      ...(cols.audioDurationMs ? { audioDurationMs: null } : {}),
      ...(cols.attachmentType ? { attachmentType: null } : {}),
      ...(cols.imageStoragePath ? { imageStoragePath: null } : {}),
      ...(cols.imageMimeType ? { imageMimeType: null } : {}),
      ...(cols.imageSizeBytes ? { imageSizeBytes: null } : {}),
      ...(cols.attachmentFileName ? { attachmentFileName: null } : {}),
      ...(cols.drawingData ? { drawingData: null } : {}),
      ...(cols.updatedAt ? { updatedAt: deletedAt } : {}),
    })
      .where(and(eq(communicationMessages.id, messageId), eq(communicationMessages.groupId, groupId), eq(communicationMessages.authorUid, req.user!.uid), isNull(communicationMessages.deletedAt)))
      .returning({ id: communicationMessages.id });
  } else {
    [deleted] = await db.delete(communicationMessages)
      .where(and(eq(communicationMessages.id, messageId), eq(communicationMessages.groupId, groupId), eq(communicationMessages.authorUid, req.user!.uid)))
      .returning({ id: communicationMessages.id });
  }
  if (!deleted) return res.status(404).json({ error: 'Mensagem não encontrada ou já apagada.' });
  const audioPath = 'audioStoragePath' in message ? message.audioStoragePath : null;
  const imagePath = 'imageStoragePath' in message ? message.imageStoragePath : null;
  if (audioPath) await deletePrivateFile(audioPath).catch((error) => console.error('Failed to remove deleted group-message audio:', error));
  if (imagePath) await deletePrivateFile(imagePath).catch((error) => console.error('Failed to remove deleted group-message image:', error));
  await AuditService.record({ userId: req.user!.uid, userEmail: req.user!.loginName, action: 'DELETE', entity: 'SYSTEM', entityId: String(messageId), details: { type: 'COMMUNICATION_GROUP_MESSAGE', groupId } }, req);
  await recordCommunicationEvent('group', groupId, messageId, 'MESSAGE_DELETED');
  return res.json({ success: true });
}));

router.get('/groups/:id/messages/:messageId/audio', asyncHandler(async (req, res) => {
  const groupId = Number(req.params.id), messageId = Number(req.params.messageId);
  if (!Number.isInteger(groupId) || groupId < 1 || !Number.isInteger(messageId) || messageId < 1) return res.status(400).json({ error: 'Mensagem inválida.' });
  const support = await getCommunicationSchemaSupport();
  if (!support.groupMessages.audioStoragePath || !support.groupMessages.audioMimeType) return res.status(404).json({ error: 'Áudio não encontrado.' });
  if (!await isGroupMember(groupId, req.user!.userId)) return res.status(404).json({ error: 'Grupo não encontrado.' });
  const [message] = await db.select({ path: communicationMessages.audioStoragePath, mimeType: communicationMessages.audioMimeType })
    .from(communicationMessages).where(and(eq(communicationMessages.id, messageId), eq(communicationMessages.groupId, groupId))).limit(1);
  if (!message?.path || !message.mimeType) return res.status(404).json({ error: 'Áudio não encontrado.' });
  return streamAudio(message.path, message.mimeType, res, (error) => sendPrivateStreamError(res, error, 'Não foi possível carregar o áudio.'));
}));

router.get('/groups/:id/messages/:messageId/image', asyncHandler(async (req, res) => {
  const groupId = Number(req.params.id), messageId = Number(req.params.messageId);
  if (!Number.isInteger(groupId) || groupId < 1 || !Number.isInteger(messageId) || messageId < 1) return res.status(400).json({ error: 'Mensagem inválida.' });
  const support = await getCommunicationSchemaSupport();
  if (!support.groupMessages.imageStoragePath || !support.groupMessages.imageMimeType) return res.status(404).json({ error: 'Imagem não encontrada.' });
  if (!await isGroupMember(groupId, req.user!.userId)) return res.status(404).json({ error: 'Grupo não encontrado.' });
  const [message] = await db.select({
    path: communicationMessages.imageStoragePath,
    mimeType: communicationMessages.imageMimeType,
    ...(support.groupMessages.attachmentType ? { attachmentType: communicationMessages.attachmentType } : {}),
    ...(support.groupMessages.deletedAt ? { deletedAt: communicationMessages.deletedAt } : {}),
  }).from(communicationMessages).where(and(eq(communicationMessages.id, messageId), eq(communicationMessages.groupId, groupId))).limit(1);
  if (!message?.path || !message.mimeType || ('attachmentType' in message && message.attachmentType === 'FILE') || ('deletedAt' in message && message.deletedAt)) return res.status(404).json({ error: 'Imagem não encontrada.' });
  return streamPrivateFile(message.path, message.mimeType, `chat-group-${messageId}`, res, (error) => sendPrivateStreamError(res, error, 'Não foi possível carregar a imagem.'));
}));

router.get('/groups/:id/messages/:messageId/attachment', asyncHandler(async (req, res) => {
  const groupId = Number(req.params.id), messageId = Number(req.params.messageId);
  if (!Number.isSafeInteger(groupId) || groupId < 1 || !Number.isSafeInteger(messageId) || messageId < 1) return res.status(400).json({ error: 'Arquivo inválido.' });
  const support = await getCommunicationSchemaSupport();
  if (!await isGroupMember(groupId, req.user!.userId)) return res.status(404).json({ error: 'Grupo não encontrado.' });
  if (!support.groupMessages.attachmentFileName || !support.groupMessages.imageStoragePath || !support.groupMessages.imageMimeType) return res.status(404).json({ error: 'Arquivo não encontrado.' });
  const [file] = await db.select({ path: communicationMessages.imageStoragePath, mimeType: communicationMessages.imageMimeType, name: communicationMessages.attachmentFileName, type: communicationMessages.attachmentType, ...(support.groupMessages.deletedAt ? { deletedAt: communicationMessages.deletedAt } : {}) }).from(communicationMessages).where(and(eq(communicationMessages.id, messageId), eq(communicationMessages.groupId, groupId))).limit(1);
  if (!file?.path || !file.mimeType || !file.name || file.type !== 'FILE' || ('deletedAt' in file && file.deletedAt)) return res.status(404).json({ error: 'Arquivo não encontrado.' });
  return streamPrivateFile(file.path, file.mimeType, file.name, res, (error) => sendPrivateStreamError(res, error, 'Não foi possível baixar o arquivo.'), 'attachment');
}));

router.put('/groups/:id/messages/:messageId/drawing', requirePermission('communications:write'), allowBodyFields('drawingData'), asyncHandler(async (req, res) => {
  const groupId = Number(req.params.id), messageId = Number(req.params.messageId);
  if (!Number.isSafeInteger(groupId) || groupId < 1 || !Number.isSafeInteger(messageId) || messageId < 1) {
    return res.status(400).json({ error: 'Mensagem ou grupo inválido.' });
  }
  const support = await getCommunicationSchemaSupport();
  const cols = support.groupMessages;
  if (!cols.drawingData || !cols.imageStoragePath) {
    return res.status(503).json({ error: 'Anotações em imagens não estão disponíveis no momento.' });
  }
  if (!await isGroupMember(groupId, req.user!.userId)) return res.status(404).json({ error: 'Grupo não encontrado.' });
  const [message] = await db.select(groupMessageSelectCols(cols)).from(communicationMessages)
    .where(and(eq(communicationMessages.id, messageId), eq(communicationMessages.groupId, groupId))).limit(1);
  if (!message || ('deletedAt' in message && message.deletedAt) || !('imageStoragePath' in message && message.imageStoragePath)) {
    return res.status(404).json({ error: 'Imagem não encontrada neste grupo.' });
  }
  let sanitized;
  try {
    sanitized = validateDrawingData(req.body?.drawingData);
  } catch (err) {
    return res.status(400).json({ error: err instanceof MediaValidationError ? err.message : 'Anotação inválida.' });
  }
  const [updated] = await db.update(communicationMessages).set({
    ...(cols.attachmentType ? { attachmentType: sanitized.strokes.length > 0 ? 'DRAWING' : 'IMAGE' } : {}),
    drawingData: sanitized as unknown as Record<string, unknown>,
    ...(cols.updatedAt ? { updatedAt: new Date() } : {}),
  }).where(and(eq(communicationMessages.id, messageId), eq(communicationMessages.groupId, groupId)))
    .returning(groupMessageSelectCols(cols));
  await AuditService.record({
    userId: req.user!.uid,
    userEmail: req.user!.loginName,
    action: 'UPDATE',
    entity: 'SYSTEM',
    entityId: String(messageId),
    details: { type: 'COMMUNICATION_GROUP_DRAWING', groupId, strokes: sanitized.strokes.length },
  }, req);
  await recordCommunicationEvent('group', groupId, messageId, 'MESSAGE_UPDATED');
  return res.json(publicMessage(updated));
}));
router.get('/groups/:id/members', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Grupo inválido.' });
  const support = await getCommunicationSchemaSupport();
  const members = await withDbRetry(async () => {
    if (!await isGroupMember(id, req.user!.userId)) return null;
    const rows = await db.select({
      id: users.id,
      name: users.name,
      department: users.department,
      role: users.role,
      ...(support.userAvatarUrl ? { avatarUrl: users.avatarUrl } : {}),
    })
      .from(communicationGroupMembers).innerJoin(users, eq(users.id, communicationGroupMembers.userId))
      .where(eq(communicationGroupMembers.groupId, id)).orderBy(asc(users.name));
    return rows.map((entry) => ({ ...entry, avatarUrl: 'avatarUrl' in entry ? (entry.avatarUrl ?? null) : null }));
  });
  if (!members) return res.status(404).json({ error: 'Grupo não encontrado.' });
  return res.json(members);
}));
router.patch('/groups/:id/read', requirePermission('communications:write'), asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Grupo inválido.' });
  const support = await getCommunicationSchemaSupport();
  if (!await isGroupMember(id, req.user!.userId)) return res.status(404).json({ error: 'Grupo não encontrado.' });
  if (!support.groupMembersLastReadAt) return res.json({ success: true });
  const [member] = await db.select({ lastReadAt: communicationGroupMembers.lastReadAt }).from(communicationGroupMembers).where(and(
    eq(communicationGroupMembers.groupId, id),
    eq(communicationGroupMembers.userId, req.user!.userId),
  )).limit(1);
  const readAt = new Date();
  await db.update(communicationGroupMembers).set({ lastReadAt: readAt }).where(and(
    eq(communicationGroupMembers.groupId, id),
    eq(communicationGroupMembers.userId, req.user!.userId),
  ));
  if (member && support.groupMessages.updatedAt) {
    await db.update(communicationMessages).set({ updatedAt: readAt }).where(and(
      eq(communicationMessages.groupId, id),
      ne(communicationMessages.authorUid, req.user!.uid),
      gt(communicationMessages.createdAt, member.lastReadAt),
    ));
  }
  return res.json({ success: true });
}));
router.post('/groups', requirePermission('communications:manage'), allowBodyFields('name', 'sector', 'memberIds'), asyncHandler(async (req, res) => {
  const name = typeof req.body.name === 'string' ? req.body.name.trim().slice(0, 80) : '';
  const sector = typeof req.body.sector === 'string' ? req.body.sector.trim().slice(0, 80) : '';
  const requestedIds: unknown[] = Array.isArray(req.body.memberIds) ? req.body.memberIds : [];
  const memberIds = [...new Set(requestedIds.filter((id): id is number => Number.isInteger(id) && Number(id) > 0))];
  if (name.length < 2 || sector.length < 2 || memberIds.length > 49 || memberIds.length !== requestedIds.length) return res.status(400).json({ error: 'Informe nome, setor e até 49 participantes válidos.' });
  const validUsers = memberIds.length ? await db.select({ id: users.id }).from(users)
    .where(and(inArray(users.id, memberIds), eq(users.status, 'ACTIVE'), inArray(users.role, ['ADMIN', 'SUPERVISOR', 'OPERATOR']))) : [];
  if (validUsers.length !== memberIds.length) return res.status(400).json({ error: 'Um ou mais participantes não estão ativos.' });
  const group = await db.transaction(async (tx) => {
    const [created] = await tx.insert(communicationGroups).values({ name, sector, createdByUid: req.user!.uid }).returning();
    await insertGroupMembers(tx, created.id, [req.user!.userId, ...memberIds], req.user!.uid);
    return created;
  });
  return res.status(201).json(group);
}));
router.post('/groups/:id/messages', requirePermission('communications:write'), allowBodyFields('body', 'replyToMessageId', 'clientMessageId', 'mentionedUserIds'), asyncHandler(async (req, res) => {
  const id = Number(req.params.id), body = typeof req.body.body === 'string' ? req.body.body.trim() : '';
  if (!Number.isInteger(id) || id < 1 || !body || body.length > 4000) return res.status(400).json({ error: 'Mensagem ou grupo inválido.' });
  const support = await getCommunicationSchemaSupport();
  if (!await isGroupMember(id, req.user!.userId)) return res.status(404).json({ error: 'Grupo não encontrado.' });
  const clientMessageId = normalizedClientMessageId(req.body.clientMessageId);
  const mentionedUserIds = normalizedMentionedUserIds(req.body.mentionedUserIds);
  const existing = await findExistingMessage('group', id, req.user!.uid, clientMessageId, support);
  if (existing) return res.status(200).json(existing);
  const replyToMessageId = req.body.replyToMessageId == null ? null : Number(req.body.replyToMessageId);
  if (replyToMessageId !== null) {
    const [source] = await db.select({ id: communicationMessages.id }).from(communicationMessages)
      .where(and(eq(communicationMessages.id, replyToMessageId), eq(communicationMessages.groupId, id))).limit(1);
    if (!Number.isInteger(replyToMessageId) || !source) return res.status(400).json({ error: 'A mensagem respondida não pertence a este grupo.' });
  }
  const message = await insertMessageRow(
    db,
    'communication_messages',
    'group_id',
    'group_id AS "groupId"',
    id,
    support.groupMessages,
    {
      body,
      clientMessageId,
      ...(support.groupMessages.replyToMessageId ? { replyToMessageId } : {}),
      authorUid: req.user!.uid,
      authorName: req.user!.name,
    },
  );
  await recordCommunicationEvent('group', id, message.id, 'MESSAGE_CREATED');
  void NotificationsService.notifyCommunicationMessage({
    kind: 'group',
    conversationId: id,
    messageId: message.id,
    actorUserId: req.user!.userId,
    authorName: req.user!.name,
    body,
    mentionedUserIds,
  });
  return res.status(201).json(publicMessage(message));
}));
router.post('/groups/:id/audio', requirePermission('communications:write'), requireMediaUploadCapacity, express.raw({ type: 'audio/*', limit: MAX_AUDIO_BYTES }), asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Grupo inválido.' });
  const support = await getCommunicationSchemaSupport();
  const cols = support.groupMessages;
  if (!cols.audioStoragePath || !cols.audioMimeType || !cols.audioDurationMs) {
    return res.status(503).json({ error: 'Envio de áudio não está disponível no momento.' });
  }
  if (!await isGroupMember(id, req.user!.userId)) return res.status(404).json({ error: 'Grupo não encontrado.' });
  const audio = validatedAudioBody(req, res);
  if (!audio) return;
  const extension = audio.mimeType === 'audio/ogg' ? 'ogg' : audio.mimeType === 'audio/mp4' ? 'm4a' : audio.mimeType === 'audio/mpeg' ? 'mp3' : 'webm';
  const objectPath = `communications/groups/${id}/${randomUUID()}.${extension}`;
  const [storedPath, transcriptionText] = await Promise.all([
    savePrivateFile(objectPath, audio.buffer, audio.mimeType, 'hot'),
    transcribeAudioBuffer(audio.buffer, audio.mimeType),
  ]);
  try {
    const message = await insertMessageRow(
      db,
      'communication_messages',
      'group_id',
      'group_id AS "groupId"',
      id,
      cols,
      {
        body: 'Mensagem de áudio',
        authorUid: req.user!.uid,
        authorName: req.user!.name,
        audioStoragePath: storedPath,
        audioMimeType: audio.mimeType,
        audioDurationMs: audio.durationMs,
        ...(cols.transcriptionText ? { transcriptionText } : {}),
        ...(cols.retentionStatus ? { retentionStatus: 'HOT' } : {}),
      },
    );
    await AuditService.record({
      userId: req.user!.uid,
      userEmail: req.user!.loginName,
      action: 'CREATE',
      entity: 'SYSTEM',
      entityId: String(message.id),
      details: {
        type: 'COMMUNICATION_GROUP_AUDIO',
        groupId: id,
        sizeBytes: audio.buffer.length,
        durationMs: audio.durationMs,
        transcribed: Boolean(transcriptionText),
      },
    }, req);
    await recordCommunicationEvent('group', id, message.id, 'MESSAGE_CREATED');
    void NotificationsService.notifyCommunicationMessage({ kind: 'group', conversationId: id, messageId: message.id, actorUserId: req.user!.userId, authorName: req.user!.name, body: message.body });
    return res.status(201).json(publicMessage(message));
  } catch (error) { await deletePrivateFile(storedPath).catch(() => undefined); throw error; }
}));

router.post('/groups/:id/image', requirePermission('communications:write'), requireMediaUploadCapacity, express.raw({ type: IMAGE_RAW_TYPES, limit: MAX_IMAGE_BYTES }), asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Grupo inválido.' });
  const support = await getCommunicationSchemaSupport();
  const cols = support.groupMessages;
  if (!cols.imageStoragePath || !cols.imageMimeType) {
    return res.status(503).json({ error: 'Envio de imagens não está disponível no momento.' });
  }
  if (!await isGroupMember(id, req.user!.userId)) return res.status(404).json({ error: 'Grupo não encontrado.' });
  if (!Buffer.isBuffer(req.body)) return res.status(415).json({ error: 'Envie uma imagem PNG, JPEG ou WebP de até 5 MB.' });
  let validated;
  try {
    validated = validateImageUpload(req.body, req.get('content-type'));
  } catch (err) {
    return res.status(400).json({ error: err instanceof MediaValidationError ? err.message : 'Imagem inválida.' });
  }
  const caption = typeof req.query.caption === 'string' && req.query.caption.trim()
    ? req.query.caption.trim().slice(0, 500)
    : 'Imagem anexada';
  const objectPath = `communications/groups/${id}/${randomUUID()}.${validated.extension}`;
  const storedPath = await savePrivateFile(objectPath, req.body, validated.mimeType, 'hot');
  try {
    const message = await insertMessageRow(
      db,
      'communication_messages',
      'group_id',
      'group_id AS "groupId"',
      id,
      cols,
      {
        body: caption,
        authorUid: req.user!.uid,
        authorName: req.user!.name,
        ...(cols.attachmentType ? { attachmentType: 'IMAGE' } : {}),
        ...(cols.retentionStatus ? { retentionStatus: 'HOT' } : {}),
        imageStoragePath: storedPath,
        imageMimeType: validated.mimeType,
        ...(cols.imageSizeBytes ? { imageSizeBytes: req.body.length } : {}),
      },
    );
    await AuditService.record({
      userId: req.user!.uid,
      userEmail: req.user!.loginName,
      action: 'CREATE',
      entity: 'SYSTEM',
      entityId: String(message.id),
      details: { type: 'COMMUNICATION_GROUP_IMAGE', groupId: id, sizeBytes: req.body.length },
    }, req);
    await recordCommunicationEvent('group', id, message.id, 'MESSAGE_CREATED');
    void NotificationsService.notifyCommunicationMessage({ kind: 'group', conversationId: id, messageId: message.id, actorUserId: req.user!.userId, authorName: req.user!.name, body: message.body });
    return res.status(201).json(publicMessage(message));
  } catch (error) {
    await deletePrivateFile(storedPath).catch(() => undefined);
    throw error;
  }
}));

router.post('/groups/:id/attachment', requirePermission('communications:write'), requireMediaUploadCapacity, express.raw({ type: 'application/octet-stream', limit: MAX_ATTACHMENT_BYTES }), asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Grupo inválido.' });
  let cols = (await getCommunicationSchemaSupport()).groupMessages;
  if (!cols.attachmentFileName || !cols.imageStoragePath || !cols.imageMimeType || !cols.attachmentType) {
    cols = (await getCommunicationSchemaSupport(true)).groupMessages;
  }
  if (!cols.attachmentFileName || !cols.imageStoragePath || !cols.imageMimeType || !cols.attachmentType) return res.status(503).json({ error: 'Anexos ainda não foram habilitados no banco. Aplique a migração da Central de Comunicação.' });
  if (!await isGroupMember(id, req.user!.userId)) return res.status(404).json({ error: 'Grupo não encontrado.' });
  if (!Buffer.isBuffer(req.body)) return res.status(415).json({ error: 'Envie PDF, DOCX, XLSX, PPTX, CSV ou TXT de até 10 MB.' });
  const name = cleanAttachmentFilename(typeof req.query.filename === 'string' ? req.query.filename : 'arquivo');
  let detected;
  try { detected = validateCommunicationAttachment(req.body, name, req.get('content-type') || ''); }
  catch (error) { return res.status(400).json({ error: error instanceof MediaValidationError ? error.message : 'Arquivo inválido.' }); }
  const path = await savePrivateFile(`communications/groups/${id}/${randomUUID()}.${detected.extension}`, req.body, detected.mimeType, 'hot');
  try {
    const message = await insertMessageRow(db, 'communication_messages', 'group_id', 'group_id AS "groupId"', id, cols, {
      body: name, authorUid: req.user!.uid, authorName: req.user!.name, attachmentType: 'FILE', attachmentFileName: name,
      imageStoragePath: path, imageMimeType: detected.mimeType, imageSizeBytes: req.body.length, retentionStatus: 'HOT',
    });
    await AuditService.record({ userId: req.user!.uid, userEmail: req.user!.loginName, action: 'CREATE', entity: 'SYSTEM', entityId: String(message.id), details: { type: 'COMMUNICATION_GROUP_FILE', groupId: id, sizeBytes: req.body.length, extension: detected.extension } }, req);
    await recordCommunicationEvent('group', id, message.id, 'MESSAGE_CREATED');
    void NotificationsService.notifyCommunicationMessage({ kind: 'group', conversationId: id, messageId: message.id, actorUserId: req.user!.userId, authorName: req.user!.name, body: message.body });
    return res.status(201).json(publicMessage(message));
  } catch (error) { await deletePrivateFile(path).catch(() => undefined); throw error; }
}));

router.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error('Communications request failed:', error);
  if (error instanceof MediaValidationError) {
    return res.status(400).json({ error: error.message });
  }
  const errObj = typeof error === 'object' && error !== null
    ? (error as {
      status?: unknown;
      statusCode?: unknown;
      type?: unknown;
      code?: unknown;
      cause?: { code?: unknown };
    })
    : null;
  const rawStatus = Number(errObj?.status ?? errObj?.statusCode);
  if (rawStatus === 413 || errObj?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'O arquivo excede o limite permitido: 5 MB para imagens/áudios ou 10 MB para documentos.' });
  }
  if (rawStatus === 415 || errObj?.type === 'encoding.unsupported') {
    return res.status(415).json({ error: 'Formato de mídia não suportado.' });
  }
  if (rawStatus === 400 || errObj?.type === 'entity.parse.failed' || errObj?.type === 'request.aborted') {
    return res.status(400).json({ error: 'Não foi possível processar os dados enviados. Tente novamente.' });
  }
  if (rawStatus === 507) {
    return res.status(507).json({
      error: 'Armazenamento quase cheio - envie só texto por enquanto',
      code: 'STORAGE_DEGRADED_MODE',
    });
  }
  const rawCode = errObj?.code ?? errObj?.cause?.code;
  const safeCode = typeof rawCode === 'string' && /^[A-Za-z0-9_-]{2,32}$/.test(rawCode)
    ? rawCode
    : typeof rawCode === 'number' && Number.isInteger(rawCode)
      ? String(rawCode)
      : null;
  if (safeCode === '42703' || safeCode === '42P01') {
    schemaSupportCache = null;
  }
  return res.status(503).json({
    error: safeCode
      ? `A central de comunicação está indisponível no momento. (${safeCode})`
      : 'A central de comunicação está indisponível no momento.',
  });
});
export default router;
