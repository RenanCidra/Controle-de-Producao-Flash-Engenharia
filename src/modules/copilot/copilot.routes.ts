import express, { Router } from 'express';
import { allowBodyFields } from '../../middleware/request-protection.ts';
import {
  handleAppendCopilotMessages,
  handleClearCopilotConversation,
  handleCopilotAudio,
  handleCopilotBriefing,
  handleCopilotChat,
  handleCopilotVision,
  handleCreateCopilotConversation,
  handleDeleteCopilotConversation,
  handleListCopilotConversations,
  handleRenameCopilotConversation,
} from './copilot.controller.ts';

const copilotRouter = Router();

// Endpoints de histórico persistente do Assistente Flash (isolados por usuário autenticado)
copilotRouter.get('/conversations', handleListCopilotConversations);
copilotRouter.post('/conversations', allowBodyFields('id', 'title', 'updatedAt', 'messages'), handleCreateCopilotConversation);
copilotRouter.patch('/conversations/:id', allowBodyFields('title'), handleRenameCopilotConversation);
copilotRouter.delete('/conversations/:id', handleDeleteCopilotConversation);
copilotRouter.post('/conversations/:id/clear', allowBodyFields('welcomeMessage'), handleClearCopilotConversation);
copilotRouter.post('/conversations/:id/messages', allowBodyFields('messages', 'titleHint'), handleAppendCopilotMessages);

// Endpoint de conversa com o Assistente Flash
copilotRouter.post('/chat', allowBodyFields('message', 'history', 'language', 'personality'), handleCopilotChat);
copilotRouter.post('/vision', allowBodyFields('message', 'images', 'history', 'language', 'personality'), handleCopilotVision);
copilotRouter.post('/audio', express.raw({ type: 'audio/*', limit: '5mb' }), handleCopilotAudio);

// Endpoint de geração rápida de briefing do turno
copilotRouter.get('/briefing', handleCopilotBriefing);

export default copilotRouter;
