import assert from 'node:assert/strict';
import { unlink } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {
  MediaValidationError,
  PrivateMediaNotFoundError,
  isPrivateMediaNotFoundError,
  savePrivateFile,
  sendPrivateStreamError,
} from '../../lib/private-storage.ts';
import communicationsRouter from '../communications/communications.routes.ts';
import {
  CopilotHistoryNotFoundError,
  copilotHistoryService,
  isValidClientMessageId,
  isValidConversationId,
  sanitizeConversationTitle,
  sanitizeMessageInput,
} from './copilot-history.service.ts';
import copilotRouter from './copilot.routes.ts';
import { CopilotService } from './copilot.service.ts';

function invokeRouter(
  router: any,
  opts: {
    method: string;
    url: string;
    body?: unknown;
    user?: { userId: number; uid: string; name: string; loginName: string; role: 'ADMIN' | 'SUPERVISOR' | 'OPERATOR' | 'AUDITOR'; department?: string | null };
  },
) {
  return new Promise<{ status: number; body: any; nextCalled: boolean }>((resolve, reject) => {
    let statusCode = 200;
    const req: any = {
      method: opts.method.toUpperCase(),
      url: opts.url,
      originalUrl: opts.url,
      path: opts.url,
      headers: {},
      body: opts.body,
      params: {},
      query: {},
      user: opts.user,
      get() {
        return '';
      },
    };
    const res: any = {
      headersSent: false,
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(payload: unknown) {
        this.headersSent = true;
        resolve({ status: statusCode, body: payload, nextCalled: false });
        return this;
      },
    };
    router(req, res, (err?: unknown) => {
      if (err) {
        reject(err);
      } else {
        resolve({ status: statusCode, body: null, nextCalled: true });
      }
    });
  });
}

test('copilot ID and title validators reject malformed identifiers and normalize whitespace', () => {
  assert.equal(isValidConversationId('conv_20261119_abcd1234'), true);
  assert.equal(isValidConversationId('short'), false);
  assert.equal(isValidConversationId('../escape-id'), false);

  assert.equal(isValidClientMessageId('msg-12345'), true);
  assert.equal(isValidClientMessageId('x'), false);
  assert.equal(isValidClientMessageId('bad id with spaces'), false);

  assert.equal(sanitizeConversationTitle('   Resumo   do   turno   '), 'Resumo do turno');
  assert.equal(sanitizeConversationTitle('   ', 'Nova conversa'), 'Nova conversa');
  assert.equal(sanitizeConversationTitle('A'.repeat(200)).length, 120);
});

test('sanitizeMessageInput strips media blobs and preserves safe text and metadata only', () => {
  const sanitized = sanitizeMessageInput({
    id: 'msg_001',
    sender: 'user',
    text: 'A'.repeat(12000),
    imageUrls: ['data:image/png;base64,AAAA'],
    audioUrl: 'blob:https://example.local/audio-1',
    imageCount: 2,
    forwardedFrom: {
      authorName: 'João Silva',
      body: 'OP 06298301002 travada',
      hasAudio: false,
    },
    mode: 'gemini',
    actions: [
      { type: 'navigate', target: 'occurrences', label: 'Abrir ocorrências' },
      { type: '', target: 'bad', label: 'Ignorar' },
    ],
    error: false,
  });

  assert.ok(sanitized);
  assert.equal(sanitized.clientMessageId, 'msg_001');
  assert.equal(sanitized.sender, 'user');
  assert.equal(sanitized.text.length, 9500);
  assert.equal(sanitized.imageCount, 2);
  assert.deepEqual(sanitized.forwardedFrom, {
    authorName: 'João Silva',
    body: 'OP 06298301002 travada',
    hasAudio: false,
  });
  assert.equal(sanitized.actions?.length, 1);
  assert.equal('imageUrls' in sanitized, false);
  assert.equal('audioUrl' in sanitized, false);

  // Reject empty messages without attachment metadata or invalid senders
  assert.equal(sanitizeMessageInput({ sender: 'user', text: '   ' }), null);
  assert.equal(sanitizeMessageInput({ sender: 'system', text: 'hello' }), null);

  // Accept image-only message when imageCount > 0
  const imageOnly = sanitizeMessageInput({ sender: 'user', text: '', imageCount: 1 });
  assert.ok(imageOnly);
  assert.equal(imageOnly.imageCount, 1);
});

test('copilot conversation routes enforce validation and per-user ownership isolation', async () => {
  const userA = {
    userId: 101,
    uid: 'usr-a',
    name: 'Operador A',
    loginName: 'op.a',
    role: 'OPERATOR' as const,
  };

  // Invalid conversation ID returns 400 before touching database
  const invalidPatch = await invokeRouter(copilotRouter, {
    method: 'patch',
    url: '/conversations/bad',
    body: { title: 'Teste' },
    user: userA,
  });
  assert.equal(invalidPatch.status, 400);

  // Unknown fields rejected by allowBodyFields
  const unexpectedField = await invokeRouter(copilotRouter, {
    method: 'post',
    url: '/chat',
    body: { message: 'Resumo', unexpectedSecret: 'x' },
    user: userA,
  });
  assert.equal(unexpectedField.status, 400);

  // Ownership isolation: another user's conversation resolves as 404
  const origRename = copilotHistoryService.renameConversation;
  const origDelete = copilotHistoryService.deleteConversation;
  const origAppend = copilotHistoryService.appendMessages;

  let observedUserId: number | null = null;
  copilotHistoryService.renameConversation = async (uid) => {
    observedUserId = uid;
    return null;
  };
  copilotHistoryService.deleteConversation = async (uid) => {
    observedUserId = uid;
    return false;
  };
  copilotHistoryService.appendMessages = async (uid) => {
    observedUserId = uid;
    throw new CopilotHistoryNotFoundError();
  };

  try {
    const renameOther = await invokeRouter(copilotRouter, {
      method: 'patch',
      url: '/conversations/conv_owned_by_user_b',
      body: { title: 'Novo nome' },
      user: userA,
    });
    assert.equal(observedUserId, 101);
    assert.equal(renameOther.status, 404);

    const deleteOther = await invokeRouter(copilotRouter, {
      method: 'delete',
      url: '/conversations/conv_owned_by_user_b',
      user: userA,
    });
    assert.equal(observedUserId, 101);
    assert.equal(deleteOther.status, 404);

    const appendOther = await invokeRouter(copilotRouter, {
      method: 'post',
      url: '/conversations/conv_owned_by_user_b/messages',
      body: { messages: [{ id: 'm1_valid', sender: 'user', text: 'Oi' }] },
      user: userA,
    });
    assert.equal(observedUserId, 101);
    assert.equal(appendOther.status, 404);
  } finally {
    copilotHistoryService.renameConversation = origRename;
    copilotHistoryService.deleteConversation = origDelete;
    copilotHistoryService.appendMessages = origAppend;
  }
});

test('communications error handler maps media validation, 413, 400, and 507 accurately instead of 503', async () => {
  const errorMiddleware = (communicationsRouter as any).stack.find((layer: any) => layer.handle?.length === 4)?.handle;
  assert.ok(errorMiddleware, 'Expected 4-arg Express error middleware on communicationsRouter');

  const runErrorMiddleware = (err: unknown) => {
    let statusCode = 200;
    let payload: any = null;
    const res: any = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(body: unknown) {
        payload = body;
        return this;
      },
    };
    errorMiddleware(err, {}, res, () => undefined);
    return { statusCode, payload };
  };

  const mediaErr = runErrorMiddleware(new MediaValidationError('Formato inválido'));
  assert.equal(mediaErr.statusCode, 400);
  assert.equal(mediaErr.payload.error, 'Formato inválido');

  const tooLarge = runErrorMiddleware({ status: 413, type: 'entity.too.large' });
  assert.equal(tooLarge.statusCode, 413);

  const degraded = runErrorMiddleware({ status: 507 });
  assert.equal(degraded.statusCode, 507);
  assert.equal(degraded.payload.code, 'STORAGE_DEGRADED_MODE');

  const aborted = runErrorMiddleware({ status: 400, type: 'request.aborted' });
  assert.equal(aborted.statusCode, 400);

  const numericCodeErr = runErrorMiddleware({ code: 404 });
  assert.equal(numericCodeErr.statusCode, 503);
  assert.match(String(numericCodeErr.payload.error), /\(404\)/);
});

test('savePrivateFile falls back to local private storage when GCS upload fails without GCS_STRICT', async () => {
  const prevGcsEnabled = process.env.GCS_ENABLED;
  const prevGcsStrict = process.env.GCS_STRICT;
  const prevHotBucket = process.env.GCS_HOT_BUCKET;
  const prevPgFallback = process.env.MEDIA_PG_FALLBACK;
  const relPath = `test-fallback/copilot-test-${Date.now()}.txt`;
  const expectedLocalFile = path.resolve(process.cwd(), '.private-storage', relPath);

  process.env.GCS_ENABLED = 'true';
  process.env.GCS_STRICT = 'false';
  process.env.GCS_HOT_BUCKET = 'nonexistent-bucket-nexuspcp-test-fallback-000';
  process.env.MEDIA_PG_FALLBACK = 'false';

  try {
    const stored = await savePrivateFile(relPath, Buffer.from('ok', 'utf8'), 'text/plain', 'hot');
    assert.equal(stored, `local:${relPath}`);
  } finally {
    if (prevGcsEnabled === undefined) delete process.env.GCS_ENABLED;
    else process.env.GCS_ENABLED = prevGcsEnabled;

    if (prevGcsStrict === undefined) delete process.env.GCS_STRICT;
    else process.env.GCS_STRICT = prevGcsStrict;

    if (prevHotBucket === undefined) delete process.env.GCS_HOT_BUCKET;
    else process.env.GCS_HOT_BUCKET = prevHotBucket;

    if (prevPgFallback === undefined) delete process.env.MEDIA_PG_FALLBACK;
    else process.env.MEDIA_PG_FALLBACK = prevPgFallback;

    await unlink(expectedLocalFile).catch(() => undefined);
  }
});

test('sendPrivateStreamError returns 410 MEDIA_UNAVAILABLE for ENOENT/404 and 503 for transient errors', () => {
  assert.equal(isPrivateMediaNotFoundError(new PrivateMediaNotFoundError()), true);
  assert.equal(isPrivateMediaNotFoundError({ code: 'ENOENT' }), true);
  assert.equal(isPrivateMediaNotFoundError({ code: 500 }), false);

  const mockRes = () => {
    const res: any = {
      statusCode: 200,
      headersSent: false,
      payload: null,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(body: unknown) {
        this.payload = body;
        return this;
      },
      destroy() {},
    };
    return res;
  };

  const missingRes = mockRes();
  sendPrivateStreamError(missingRes, Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' }), 'Falha');
  assert.equal(missingRes.statusCode, 410);
  assert.equal(missingRes.payload.code, 'MEDIA_UNAVAILABLE');

  const transientRes = mockRes();
  sendPrivateStreamError(transientRes, { code: 'ECONNRESET', message: 'reset' }, 'Falha temporária');
  assert.equal(transientRes.statusCode, 503);
  assert.equal(transientRes.payload.code, 'MEDIA_LOAD_ERROR');
});

test('CopilotService vision falls back to contingency model and normalizes alternating history turns', async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test-synthetic-key-for-unit-test';
  try {
    const service = new CopilotService();
    const seenModels: string[] = [];
    let seenContents: any[] = [];

    (service as any).getOperationalContext = async () => ({
      sources: { orders: true, occurrences: true, inventory: true, lines: true, sync: true },
      ordersTotal: 0,
      recentOrders: [],
      delayedOrdersInSample: [],
      activeOccurrencesTotal: 0,
      slaBreachedTotal: 0,
      activeOccurrences: [],
      criticalInventoryTotal: 0,
      criticalInventory: [],
      linesTotal: 0,
      lines: [],
      lastSync: null,
      mirrorFreshness: { status: 'EMPTY', ageMinutes: null, staleThresholdMinutes: 60 },
    });

    (service as any).ai = {
      models: {
        generateContent: async (params: any) => {
          seenModels.push(params.model);
          seenContents = params.contents;
          if (seenModels.length === 1) {
            throw new Error('503 UNAVAILABLE');
          }
          return { text: 'Imagem analisada com sucesso.' };
        },
      },
    };

    const result = await service.chat({
      message: 'o que voce vê aqui?',
      images: [{ data: 'iVBORw0KGgoAAAANSUhEUg==', mimeType: 'image/png' }],
      history: [
        { role: 'model', text: 'Boas-vindas inicial que deve ser removida' },
        { role: 'user', text: 'Primeira pergunta' },
        { role: 'user', text: 'Complemento consecutivo' },
        { role: 'model', text: 'Resposta anterior' },
      ],
      language: 'pt-BR',
      personality: 'casual',
      user: { uid: 'usr-1', name: 'Teste', role: 'OPERATOR' },
    });

    assert.equal(result.mode, 'gemini');
    assert.equal(result.reply, 'Imagem analisada com sucesso.');
    assert.deepEqual(seenModels, ['gemini-4-hydrogen', 'gemini-3.1-flash-lite']);
    assert.equal(seenContents[0].role, 'user');
    assert.equal(seenContents[1].role, 'model');
    assert.equal(seenContents[2].role, 'user');
  } finally {
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
});
