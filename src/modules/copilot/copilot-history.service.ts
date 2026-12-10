import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { db, withDbRetry } from '../../db/index.ts';
import { copilotConversations, copilotMessages } from '../../db/schema.ts';

export const MAX_SAVED_CONVERSATIONS = 25;
export const MAX_SAVED_MESSAGES = 80;
const MAX_APPEND_BATCH = 20;
const MAX_TITLE_LENGTH = 120;
const MAX_TEXT_LENGTH = 9500;

export class CopilotHistoryNotFoundError extends Error {
  constructor(message = 'Conversa não encontrada.') {
    super(message);
    this.name = 'CopilotHistoryNotFoundError';
  }
}

export class CopilotHistoryValidationError extends Error {
  constructor(message = 'Dados da conversa inválidos.') {
    super(message);
    this.name = 'CopilotHistoryValidationError';
  }
}

export interface CopilotActionDto {
  type: string;
  target: string;
  label: string;
}

export interface CopilotForwardedFromDto {
  authorName: string;
  body?: string;
  hasAudio?: boolean;
}

export interface CopilotMessageDto {
  id: string;
  sender: 'user' | 'assistant';
  text: string;
  createdAt: string;
  mode?: 'gemini' | 'data_fallback';
  actions?: CopilotActionDto[];
  forwardedFrom?: CopilotForwardedFromDto;
  imageCount?: number;
  error?: boolean;
}

export interface CopilotConversationDto {
  id: string;
  title: string;
  updatedAt: string;
  messages: CopilotMessageDto[];
}

export function isValidConversationId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(value.trim());
}

export function isValidClientMessageId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{3,80}$/.test(value.trim());
}

export function sanitizeConversationTitle(value: unknown, fallback = 'Nova conversa'): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim().replace(/\s+/g, ' ').slice(0, MAX_TITLE_LENGTH);
  return trimmed || fallback;
}

function isDefaultTitle(title: string): boolean {
  const normalized = title.trim().toLowerCase();
  return (
    !normalized
    || normalized === 'nova conversa'
    || normalized === 'new conversation'
    || normalized === 'nueva conversación'
  );
}

function sanitizeActions(raw: unknown): CopilotActionDto[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const cleaned = raw
    .slice(0, 12)
    .flatMap((item) => {
      if (!item || typeof item !== 'object') return [];
      const rec = item as Record<string, unknown>;
      const type = typeof rec.type === 'string' ? rec.type.trim().slice(0, 40) : '';
      const target = typeof rec.target === 'string' ? rec.target.trim().slice(0, 160) : '';
      const label = typeof rec.label === 'string' ? rec.label.trim().slice(0, 120) : '';
      if (!type || !target || !label) return [];
      return [{ type, target, label }];
    });
  return cleaned.length > 0 ? cleaned : undefined;
}

function sanitizeForwardedFrom(raw: unknown): CopilotForwardedFromDto | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const authorName = typeof rec.authorName === 'string' ? rec.authorName.trim().slice(0, 120) : '';
  if (!authorName) return undefined;
  const body = typeof rec.body === 'string' && rec.body.trim() ? rec.body.trim().slice(0, 2000) : undefined;
  const hasAudio = typeof rec.hasAudio === 'boolean' ? rec.hasAudio : undefined;
  return {
    authorName,
    ...(body ? { body } : {}),
    ...(hasAudio !== undefined ? { hasAudio } : {}),
  };
}

function parseSafeTimestamp(raw: unknown, fallback = new Date()): Date {
  if (raw instanceof Date && Number.isFinite(raw.getTime())) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = new Date(raw);
    if (Number.isFinite(parsed.getTime())) {
      const maxFutureMs = Date.now() + 5 * 60_000;
      return parsed.getTime() > maxFutureMs ? new Date() : parsed;
    }
  }
  return fallback;
}

export interface SanitizedCopilotMessage {
  clientMessageId: string;
  sender: 'user' | 'assistant';
  text: string;
  mode: 'gemini' | 'data_fallback' | null;
  actions: CopilotActionDto[] | null;
  forwardedFrom: CopilotForwardedFromDto | null;
  imageCount: number | null;
  isError: boolean;
  createdAt: Date;
}

export function sanitizeMessageInput(raw: unknown): SanitizedCopilotMessage | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const sender = rec.sender === 'user' || rec.sender === 'assistant' ? rec.sender : null;
  if (!sender) return null;

  const rawId = rec.id ?? rec.clientMessageId;
  const clientMessageId = isValidClientMessageId(rawId)
    ? rawId.trim()
    : `msg-${randomUUID()}`;

  const rawText = typeof rec.text === 'string' ? rec.text.slice(0, MAX_TEXT_LENGTH) : '';
  const forwardedFrom = sanitizeForwardedFrom(rec.forwardedFrom) ?? null;
  const rawImageCount = Number(rec.imageCount);
  const imageCount = Number.isInteger(rawImageCount) && rawImageCount > 0 && rawImageCount <= 8
    ? rawImageCount
    : null;

  if (!rawText.trim() && !forwardedFrom && !imageCount) {
    return null;
  }

  const mode = rec.mode === 'gemini' || rec.mode === 'data_fallback' ? rec.mode : null;
  const actions = sanitizeActions(rec.actions) ?? null;
  const isError = Boolean(rec.error ?? rec.isError);
  const createdAt = parseSafeTimestamp(rec.createdAt);

  return {
    clientMessageId,
    sender,
    text: rawText,
    mode,
    actions,
    forwardedFrom,
    imageCount,
    isError,
    createdAt,
  };
}

function mapRowToDto(row: typeof copilotMessages.$inferSelect): CopilotMessageDto {
  return {
    id: row.clientMessageId,
    sender: row.sender === 'user' ? 'user' : 'assistant',
    text: row.text,
    createdAt: row.createdAt.toISOString(),
    ...(row.mode === 'gemini' || row.mode === 'data_fallback' ? { mode: row.mode } : {}),
    ...(Array.isArray(row.actions) && row.actions.length > 0 ? { actions: row.actions } : {}),
    ...(row.forwardedFrom ? { forwardedFrom: row.forwardedFrom } : {}),
    ...(typeof row.imageCount === 'number' && row.imageCount > 0 ? { imageCount: row.imageCount } : {}),
    ...(row.isError ? { error: true } : {}),
  };
}

function deriveTitleFromMessages(messages: SanitizedCopilotMessage[], explicitTitle?: string): string {
  if (explicitTitle && !isDefaultTitle(explicitTitle)) {
    return sanitizeConversationTitle(explicitTitle);
  }
  const firstUser = messages.find((m) => m.sender === 'user' && m.text.trim().length > 0);
  if (firstUser) {
    return sanitizeConversationTitle(firstUser.text.trim().slice(0, 64));
  }
  return sanitizeConversationTitle(explicitTitle);
}

export const copilotHistoryService = {
  async listConversations(userId: number): Promise<CopilotConversationDto[]> {
    const convRows = await withDbRetry(() =>
      db
        .select()
        .from(copilotConversations)
        .where(eq(copilotConversations.userId, userId))
        .orderBy(desc(copilotConversations.updatedAt))
        .limit(MAX_SAVED_CONVERSATIONS),
    );
    if (!convRows.length) return [];

    const convIds = convRows.map((c) => c.id);
    const msgRows = await withDbRetry(() =>
      db
        .select()
        .from(copilotMessages)
        .where(inArray(copilotMessages.conversationId, convIds))
        .orderBy(asc(copilotMessages.createdAt), asc(copilotMessages.id)),
    );

    const byConv = new Map<string, CopilotMessageDto[]>();
    for (const row of msgRows) {
      let bucket = byConv.get(row.conversationId);
      if (!bucket) {
        bucket = [];
        byConv.set(row.conversationId, bucket);
      }
      bucket.push(mapRowToDto(row));
    }

    return convRows.map((conv) => ({
      id: conv.id,
      title: conv.title,
      updatedAt: conv.updatedAt.toISOString(),
      messages: (byConv.get(conv.id) || []).slice(-MAX_SAVED_MESSAGES),
    }));
  },

  async createOrSyncConversation(
    userId: number,
    input: { id?: unknown; title?: unknown; updatedAt?: unknown; messages?: unknown[] },
  ): Promise<CopilotConversationDto> {
    const convId = input.id !== undefined
      ? (isValidConversationId(input.id) ? input.id.trim() : null)
      : randomUUID();
    if (!convId) {
      throw new CopilotHistoryValidationError('Identificador de conversa inválido.');
    }

    const rawMessages = Array.isArray(input.messages) ? input.messages.slice(-MAX_SAVED_MESSAGES) : [];
    const sanitizedMessages = rawMessages
      .map(sanitizeMessageInput)
      .filter((m): m is SanitizedCopilotMessage => Boolean(m));

    const explicitTitle = typeof input.title === 'string' ? input.title : undefined;
    const derivedTitle = deriveTitleFromMessages(sanitizedMessages, explicitTitle);
    const requestedUpdatedAt = parseSafeTimestamp(input.updatedAt);

    await withDbRetry(() =>
      db.transaction(async (tx) => {
        const [existing] = await tx
          .select({ id: copilotConversations.id, userId: copilotConversations.userId, title: copilotConversations.title })
          .from(copilotConversations)
          .where(eq(copilotConversations.id, convId))
          .limit(1);

        if (existing && existing.userId !== userId) {
          throw new CopilotHistoryNotFoundError();
        }

        if (!existing) {
          await tx.insert(copilotConversations).values({
            id: convId,
            userId,
            title: derivedTitle,
            createdAt: requestedUpdatedAt,
            updatedAt: requestedUpdatedAt,
          });
        } else if (isDefaultTitle(existing.title) && !isDefaultTitle(derivedTitle)) {
          await tx
            .update(copilotConversations)
            .set({ title: derivedTitle, updatedAt: new Date() })
            .where(and(eq(copilotConversations.id, convId), eq(copilotConversations.userId, userId)));
        }

        if (sanitizedMessages.length > 0) {
          await tx
            .insert(copilotMessages)
            .values(
              sanitizedMessages.map((msg) => ({
                clientMessageId: msg.clientMessageId,
                conversationId: convId,
                sender: msg.sender,
                text: msg.text,
                mode: msg.mode,
                actions: msg.actions,
                forwardedFrom: msg.forwardedFrom,
                imageCount: msg.imageCount,
                isError: msg.isError,
                createdAt: msg.createdAt,
              })),
            )
            .onConflictDoNothing({
              target: [copilotMessages.conversationId, copilotMessages.clientMessageId],
            });
        }
      }),
    );

    const [conv] = await withDbRetry(() =>
      db
        .select()
        .from(copilotConversations)
        .where(and(eq(copilotConversations.id, convId), eq(copilotConversations.userId, userId)))
        .limit(1),
    );
    if (!conv) throw new CopilotHistoryNotFoundError();

    const rows = await withDbRetry(() =>
      db
        .select()
        .from(copilotMessages)
        .where(eq(copilotMessages.conversationId, convId))
        .orderBy(asc(copilotMessages.createdAt), asc(copilotMessages.id)),
    );

    return {
      id: conv.id,
      title: conv.title,
      updatedAt: conv.updatedAt.toISOString(),
      messages: rows.slice(-MAX_SAVED_MESSAGES).map(mapRowToDto),
    };
  },

  async appendMessages(
    userId: number,
    conversationId: string,
    rawMessages: unknown[],
    titleHint?: unknown,
  ): Promise<CopilotConversationDto> {
    if (!isValidConversationId(conversationId)) {
      throw new CopilotHistoryValidationError('Identificador de conversa inválido.');
    }
    if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
      throw new CopilotHistoryValidationError('Nenhuma mensagem informada.');
    }

    const sanitizedMessages = rawMessages
      .slice(0, MAX_APPEND_BATCH)
      .map(sanitizeMessageInput)
      .filter((m): m is SanitizedCopilotMessage => Boolean(m));
    if (!sanitizedMessages.length) {
      throw new CopilotHistoryValidationError('Mensagens inválidas.');
    }

    const cleanId = conversationId.trim();
    const now = new Date();
    const explicitHint = typeof titleHint === 'string' ? titleHint : undefined;

    await withDbRetry(() =>
      db.transaction(async (tx) => {
        const [existing] = await tx
          .select({ id: copilotConversations.id, userId: copilotConversations.userId, title: copilotConversations.title })
          .from(copilotConversations)
          .where(eq(copilotConversations.id, cleanId))
          .limit(1);

        if (existing && existing.userId !== userId) {
          throw new CopilotHistoryNotFoundError();
        }

        const nextDerivedTitle = deriveTitleFromMessages(sanitizedMessages, explicitHint);

        if (!existing) {
          await tx.insert(copilotConversations).values({
            id: cleanId,
            userId,
            title: nextDerivedTitle,
            createdAt: now,
            updatedAt: now,
          });
        } else {
          const shouldUpdateTitle = isDefaultTitle(existing.title) && !isDefaultTitle(nextDerivedTitle);
          await tx
            .update(copilotConversations)
            .set({
              ...(shouldUpdateTitle ? { title: nextDerivedTitle } : {}),
              updatedAt: now,
            })
            .where(and(eq(copilotConversations.id, cleanId), eq(copilotConversations.userId, userId)));
        }

        await tx
          .insert(copilotMessages)
          .values(
            sanitizedMessages.map((msg) => ({
              clientMessageId: msg.clientMessageId,
              conversationId: cleanId,
              sender: msg.sender,
              text: msg.text,
              mode: msg.mode,
              actions: msg.actions,
              forwardedFrom: msg.forwardedFrom,
              imageCount: msg.imageCount,
              isError: msg.isError,
              createdAt: msg.createdAt,
            })),
          )
          .onConflictDoNothing({
            target: [copilotMessages.conversationId, copilotMessages.clientMessageId],
          });
      }),
    );

    const [conv] = await withDbRetry(() =>
      db
        .select()
        .from(copilotConversations)
        .where(and(eq(copilotConversations.id, cleanId), eq(copilotConversations.userId, userId)))
        .limit(1),
    );
    if (!conv) throw new CopilotHistoryNotFoundError();

    const rows = await withDbRetry(() =>
      db
        .select()
        .from(copilotMessages)
        .where(eq(copilotMessages.conversationId, cleanId))
        .orderBy(asc(copilotMessages.createdAt), asc(copilotMessages.id)),
    );

    return {
      id: conv.id,
      title: conv.title,
      updatedAt: conv.updatedAt.toISOString(),
      messages: rows.slice(-MAX_SAVED_MESSAGES).map(mapRowToDto),
    };
  },

  async renameConversation(userId: number, conversationId: string, rawTitle: unknown): Promise<{ id: string; title: string; updatedAt: string } | null> {
    if (!isValidConversationId(conversationId)) {
      throw new CopilotHistoryValidationError('Identificador de conversa inválido.');
    }
    const title = sanitizeConversationTitle(rawTitle, '');
    if (!title) {
      throw new CopilotHistoryValidationError('Informe um título válido para a conversa.');
    }
    const [updated] = await withDbRetry(() =>
      db
        .update(copilotConversations)
        .set({ title, updatedAt: new Date() })
        .where(and(eq(copilotConversations.id, conversationId.trim()), eq(copilotConversations.userId, userId)))
        .returning({
          id: copilotConversations.id,
          title: copilotConversations.title,
          updatedAt: copilotConversations.updatedAt,
        }),
    );
    if (!updated) return null;
    return {
      id: updated.id,
      title: updated.title,
      updatedAt: updated.updatedAt.toISOString(),
    };
  },

  async clearConversation(
    userId: number,
    conversationId: string,
    welcomeMessage?: unknown,
  ): Promise<CopilotConversationDto | null> {
    if (!isValidConversationId(conversationId)) {
      throw new CopilotHistoryValidationError('Identificador de conversa inválido.');
    }
    const cleanId = conversationId.trim();
    const sanitizedWelcome = welcomeMessage ? sanitizeMessageInput(welcomeMessage) : null;
    const now = new Date();

    const cleared = await withDbRetry(() =>
      db.transaction(async (tx) => {
        const [conv] = await tx
          .select({ id: copilotConversations.id, userId: copilotConversations.userId })
          .from(copilotConversations)
          .where(and(eq(copilotConversations.id, cleanId), eq(copilotConversations.userId, userId)))
          .limit(1);
        if (!conv) return null;

        await tx.delete(copilotMessages).where(eq(copilotMessages.conversationId, cleanId));
        await tx
          .update(copilotConversations)
          .set({ title: 'Nova conversa', updatedAt: now })
          .where(and(eq(copilotConversations.id, cleanId), eq(copilotConversations.userId, userId)));

        if (sanitizedWelcome) {
          await tx
            .insert(copilotMessages)
            .values({
              clientMessageId: sanitizedWelcome.clientMessageId,
              conversationId: cleanId,
              sender: sanitizedWelcome.sender,
              text: sanitizedWelcome.text,
              mode: sanitizedWelcome.mode,
              actions: sanitizedWelcome.actions,
              forwardedFrom: sanitizedWelcome.forwardedFrom,
              imageCount: sanitizedWelcome.imageCount,
              isError: sanitizedWelcome.isError,
              createdAt: now,
            })
            .onConflictDoNothing({
              target: [copilotMessages.conversationId, copilotMessages.clientMessageId],
            });
        }
        return true;
      }),
    );

    if (!cleared) return null;
    const rows = await withDbRetry(() =>
      db
        .select()
        .from(copilotMessages)
        .where(eq(copilotMessages.conversationId, cleanId))
        .orderBy(asc(copilotMessages.createdAt), asc(copilotMessages.id)),
    );
    return {
      id: cleanId,
      title: 'Nova conversa',
      updatedAt: now.toISOString(),
      messages: rows.map(mapRowToDto),
    };
  },

  async deleteConversation(userId: number, conversationId: string): Promise<boolean> {
    if (!isValidConversationId(conversationId)) {
      throw new CopilotHistoryValidationError('Identificador de conversa inválido.');
    }
    const deleted = await withDbRetry(() =>
      db
        .delete(copilotConversations)
        .where(and(eq(copilotConversations.id, conversationId.trim()), eq(copilotConversations.userId, userId)))
        .returning({ id: copilotConversations.id }),
    );
    return deleted.length > 0;
  },
};
