import type { Response } from 'express';
import { MediaValidationError, validateImageUpload } from '../../lib/private-storage.ts';
import type { AuthenticatedRequest } from '../../middleware/auth.middleware.ts';
import {
  CopilotHistoryNotFoundError,
  CopilotHistoryValidationError,
  copilotHistoryService,
} from './copilot-history.service.ts';
import { CopilotAiError, type CopilotImageInput, copilotService } from './copilot.service.ts';

function sanitizeCopilotHistory(history: unknown, limit = 10, maxTextLen = 1500) {
  return (Array.isArray(history) ? history : []).slice(-limit).flatMap((turn) => {
    if (!turn || (turn.role !== 'user' && turn.role !== 'model') || typeof turn.text !== 'string') return [];
    const text = turn.text.trim().slice(0, maxTextLen);
    return text ? [{ role: turn.role as 'user' | 'model', text }] : [];
  });
}

export async function handleCopilotChat(req: AuthenticatedRequest, res: Response) {
  try {
    const { message, history } = req.body;
    if (typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ error: 'Digite uma pergunta para continuar.' });
    }
    if (message.length > 2000) return res.status(400).json({ error: 'A pergunta excede o limite de 2.000 caracteres.' });
    if (history !== undefined && !Array.isArray(history)) {
      return res.status(400).json({ error: 'O histórico da conversa está inválido.' });
    }
    const safeHistory = sanitizeCopilotHistory(history, 10, 1500);
    const language = req.body?.language;
    const safeLanguage = language === 'en-US' || language === 'es-ES' ? language : 'pt-BR';
    const personality = req.body?.personality;
    const safePersonality = personality === 'direct' || personality === 'formal' ? personality : 'casual';

    const user = req.user!;
    const response = await copilotService.chat({
      message: message.trim(),
      history: safeHistory,
      language: safeLanguage,
      personality: safePersonality,
      user: {
        uid: user.uid,
        name: user.name,
        role: user.role,
        department: user.department,
      },
    });

    return res.json(response);
  } catch (error: any) {
    if (error instanceof CopilotAiError) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Erro no controller do Assistente Flash:', error);
    return res.status(500).json({
      error: 'Falha ao processar solicitação no Assistente Flash.',
    });
  }
}

export async function handleCopilotVision(req: AuthenticatedRequest, res: Response) {
  try {
    const { message = '', images, history } = req.body || {};
    if (typeof message !== 'string') {
      return res.status(400).json({ error: 'Texto da pergunta inválido.' });
    }
    if (message.length > 2000) {
      return res.status(400).json({ error: 'A pergunta excede o limite de 2.000 caracteres.' });
    }
    if (!Array.isArray(images) || images.length < 1 || images.length > 4) {
      return res.status(400).json({ error: 'Envie entre 1 e 4 imagens válidas (PNG, JPEG ou WebP) para análise.' });
    }
    if (history !== undefined && !Array.isArray(history)) {
      return res.status(400).json({ error: 'O histórico da conversa está inválido.' });
    }

    const validatedImages: CopilotImageInput[] = [];
    for (const item of images) {
      if (!item || typeof item !== 'object' || typeof item.dataBase64 !== 'string') {
        return res.status(400).json({ error: 'Imagem enviada em formato inválido.' });
      }
      const rawBase64 = item.dataBase64.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
      if (!rawBase64 || !/^[A-Za-z0-9+/=]+$/.test(rawBase64)) {
        return res.status(400).json({ error: 'Conteúdo base64 da imagem inválido.' });
      }
      const buffer = Buffer.from(rawBase64, 'base64');
      const declaredMimeType = typeof item.mimeType === 'string' ? item.mimeType : undefined;
      const detected = validateImageUpload(buffer, declaredMimeType);
      validatedImages.push({
        data: buffer.toString('base64'),
        mimeType: detected.mimeType,
      });
    }

    const safeHistory = sanitizeCopilotHistory(history, 6, 1000);
    const language = req.body?.language;
    const safeLanguage = language === 'en-US' || language === 'es-ES' ? language : 'pt-BR';
    const personality = req.body?.personality;
    const safePersonality = personality === 'direct' || personality === 'formal' ? personality : 'casual';

    const user = req.user!;
    const response = await copilotService.chat({
      message: message.trim(),
      images: validatedImages,
      history: safeHistory,
      language: safeLanguage,
      personality: safePersonality,
      user: {
        uid: user.uid,
        name: user.name,
        role: user.role,
        department: user.department,
      },
    });

    return res.json(response);
  } catch (error: any) {
    if (error instanceof MediaValidationError) {
      return res.status(400).json({ error: error.message });
    }
    if (error instanceof CopilotAiError) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Erro ao analisar imagens no Assistente Flash:', error);
    return res.status(500).json({
      error: 'Falha ao processar a leitura das imagens no Assistente Flash.',
    });
  }
}

export async function handleCopilotAudio(req: AuthenticatedRequest, res: Response) {
  const mimeType = (req.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
  const allowedTypes = new Set(['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg']);
  if (!allowedTypes.has(mimeType)) return res.status(415).json({ error: 'Formato de áudio não suportado.' });
  if (!Buffer.isBuffer(req.body) || req.body.length < 1 || req.body.length > 5 * 1024 * 1024) return res.status(400).json({ error: 'Áudio inválido ou acima de 5 MB.' });
  try {
    let history: unknown = [];
    try { history = JSON.parse(req.get('x-copilot-history') || '[]'); } catch { return res.status(400).json({ error: 'Histórico da conversa inválido.' }); }
    if (!Array.isArray(history)) return res.status(400).json({ error: 'Histórico da conversa inválido.' });
    const safeHistory = sanitizeCopilotHistory(history, 6, 1000);
    const language = req.get('x-copilot-language');
    const personality = req.get('x-copilot-personality');
    const user = req.user!;
    const response = await copilotService.chat({
      message: 'O usuário enviou uma mensagem de voz. Responda ao que foi dito no áudio.',
      audio: { data: req.body.toString('base64'), mimeType },
      history: safeHistory,
      language: language === 'en-US' || language === 'es-ES' ? language : 'pt-BR',
      personality: personality === 'direct' || personality === 'formal' ? personality : 'casual',
      user: { uid: user.uid, name: user.name, role: user.role, department: user.department },
    });
    return res.json(response);
  } catch (error) {
    console.error('Erro ao processar áudio no Assistente Flash.');
    return res.status(500).json({ error: 'Falha ao processar áudio no Assistente Flash.' });
  }
}

export async function handleCopilotBriefing(req: AuthenticatedRequest, res: Response) {
  try {
    const user = req.user!;
    const briefing = await copilotService.getBriefing({
      name: user.name,
      role: user.role,
    });
    return res.json(briefing);
  } catch (error: any) {
    console.error('Erro ao gerar briefing no Assistente Flash:', error);
    return res.status(500).json({
      error: 'Falha ao gerar briefing operacional.',
    });
  }
}

function handleCopilotHistoryError(error: unknown, res: Response, fallbackMessage: string) {
  if (error instanceof CopilotHistoryValidationError) {
    return res.status(400).json({ error: error.message });
  }
  if (error instanceof CopilotHistoryNotFoundError) {
    return res.status(404).json({ error: error.message });
  }
  console.error('Erro ao persistir conversa do Assistente Flash:', error);
  return res.status(500).json({ error: fallbackMessage });
}

export async function handleListCopilotConversations(req: AuthenticatedRequest, res: Response) {
  try {
    const conversations = await copilotHistoryService.listConversations(req.user!.userId);
    return res.json({ conversations });
  } catch (error) {
    return handleCopilotHistoryError(error, res, 'Falha ao carregar o histórico de conversas do Assistente Flash.');
  }
}

export async function handleCreateCopilotConversation(req: AuthenticatedRequest, res: Response) {
  try {
    const conversation = await copilotHistoryService.createOrSyncConversation(req.user!.userId, req.body || {});
    return res.status(201).json({ conversation });
  } catch (error) {
    return handleCopilotHistoryError(error, res, 'Falha ao salvar a conversa do Assistente Flash.');
  }
}

export async function handleRenameCopilotConversation(req: AuthenticatedRequest, res: Response) {
  try {
    const updated = await copilotHistoryService.renameConversation(
      req.user!.userId,
      String(req.params.id || ''),
      req.body?.title,
    );
    if (!updated) return res.status(404).json({ error: 'Conversa não encontrada.' });
    return res.json({ conversation: updated });
  } catch (error) {
    return handleCopilotHistoryError(error, res, 'Falha ao renomear a conversa do Assistente Flash.');
  }
}

export async function handleDeleteCopilotConversation(req: AuthenticatedRequest, res: Response) {
  try {
    const deleted = await copilotHistoryService.deleteConversation(
      req.user!.userId,
      String(req.params.id || ''),
    );
    if (!deleted) return res.status(404).json({ error: 'Conversa não encontrada.' });
    return res.json({ success: true });
  } catch (error) {
    return handleCopilotHistoryError(error, res, 'Falha ao excluir a conversa do Assistente Flash.');
  }
}

export async function handleClearCopilotConversation(req: AuthenticatedRequest, res: Response) {
  try {
    const conversation = await copilotHistoryService.clearConversation(
      req.user!.userId,
      String(req.params.id || ''),
      req.body?.welcomeMessage,
    );
    if (!conversation) return res.status(404).json({ error: 'Conversa não encontrada.' });
    return res.json({ conversation });
  } catch (error) {
    return handleCopilotHistoryError(error, res, 'Falha ao limpar a conversa do Assistente Flash.');
  }
}

export async function handleAppendCopilotMessages(req: AuthenticatedRequest, res: Response) {
  try {
    const conversation = await copilotHistoryService.appendMessages(
      req.user!.userId,
      String(req.params.id || ''),
      req.body?.messages,
      req.body?.titleHint,
    );
    return res.status(201).json({ conversation });
  } catch (error) {
    return handleCopilotHistoryError(error, res, 'Falha ao salvar mensagens do Assistente Flash.');
  }
}



