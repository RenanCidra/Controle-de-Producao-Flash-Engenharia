import {
  api,
  type PersistedCopilotConversation,
  type PersistedCopilotMessageInput,
} from '../api.ts';
import { getIntlLocale, translateText } from '../i18n/index.ts';

export type PersonalityMode = 'direct' | 'casual' | 'formal';
export type TypingDisplayMode = 'realtime' | 'instant';

export interface SharedAssistantMessage {
  id: string;
  sender: 'user' | 'assistant';
  text: string;
  timestamp: string;
  createdAt?: string;
  forwardedFrom?: {
    authorName: string;
    body?: string;
    hasAudio?: boolean;
  };
  actions?: Array<{ type: string; target: string; label: string }>;
  mode?: 'gemini' | 'data_fallback';
  error?: boolean;
  audioUrl?: string;
  imageUrls?: string[];
  imageCount?: number;
}

export interface SharedAssistantConversation {
  id: string;
  title: string;
  updatedAt: string;
  messages: SharedAssistantMessage[];
}

export const MAX_SAVED_CONVERSATIONS = 25;
export const MAX_SAVED_MESSAGES = 80;
const COPILOT_SYNC_EVENT = 'nexus:copilot-conversations-updated';

const t = (text: string) => translateText(text);

export const formatMessageTime = (isoOrDate?: string | Date) => {
  const date = isoOrDate ? new Date(isoOrDate) : new Date();
  const safe = Number.isFinite(date.getTime()) ? date : new Date();
  return safe.toLocaleTimeString(getIntlLocale(), { hour: '2-digit', minute: '2-digit' });
};

export const personalityStorageKey = (uid?: string) => `nexus_copilot_personality_${uid || 'guest'}`;
export const displayModeStorageKey = (uid?: string) => `nexus_copilot_display_mode_${uid || 'guest'}`;
export const conversationStorageKey = (uid?: string) => `nexus_copilot_conversations_${uid || 'guest'}`;
const migrationFlagStorageKey = (uid?: string) => `nexus_copilot_pg_migrated_${uid || 'guest'}`;

export function makeWelcome(name?: string, mode: PersonalityMode = 'casual'): SharedAssistantMessage {
  let text = '';
  if (mode === 'direct') {
    text = `${name ? `${t('Olá')}, ${name}.` : `${t('Olá')}.`} ${t('Assistente Flash conectado no modo Direto. Pergunte sobre OPs, ocorrências ou estoques.')}`;
  } else if (mode === 'formal') {
    text = `${name ? `${t('Prezado(a)')} ${name},` : `${t('Prezado(a)')},`} ${t('Prezado(a), sou o Assistente Flash, focado em planejamento e controle da produção industrial. Como posso auxiliá-lo(a) nesta sessão?')}`;
  } else {
    text = `${name ? `${t('Olá')}, ${name}!` : `${t('Olá')}!`} ${t('Sou o Assistente Flash, seu assistente no PCP e chão de fábrica.')}\n\n${t('Posso tirar dúvidas sobre a produção, analisar a operação, checar qualquer OP ou te guiar pelo sistema. Como posso te ajudar hoje?')}`;
  }
  return {
    id: 'welcome',
    sender: 'assistant',
    text,
    timestamp: formatMessageTime(),
    createdAt: new Date().toISOString(),
  };
}

export function createConversation(name?: string, mode: PersonalityMode = 'casual'): SharedAssistantConversation {
  const id = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `conv-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return {
    id,
    title: t('Nova conversa'),
    updatedAt: new Date().toISOString(),
    messages: [makeWelcome(name, mode)],
  };
}

export function stripEphemeralMedia(msg: SharedAssistantMessage): SharedAssistantMessage {
  const { audioUrl: _audioUrl, imageUrls: _imageUrls, ...rest } = msg;
  return {
    ...rest,
    createdAt: typeof rest.createdAt === 'string' ? rest.createdAt : new Date().toISOString(),
  };
}

export function loadLocalConversations(
  uid?: string,
  name?: string,
  mode: PersonalityMode = 'casual',
): SharedAssistantConversation[] {
  if (typeof window === 'undefined') return [createConversation(name, mode)];
  try {
    const stored = localStorage.getItem(conversationStorageKey(uid));
    const parsed = stored ? JSON.parse(stored) : null;
    if (Array.isArray(parsed)) {
      const valid = parsed
        .filter((item): item is SharedAssistantConversation => Boolean(
          item && typeof item.id === 'string' && typeof item.title === 'string'
          && typeof item.updatedAt === 'string' && Array.isArray(item.messages)
          && item.messages.every((message: any) => message && typeof message.id === 'string'
            && (message.sender === 'user' || message.sender === 'assistant')
            && typeof message.text === 'string' && typeof message.timestamp === 'string'),
        ))
        .slice(0, MAX_SAVED_CONVERSATIONS)
        .map((item) => ({
          ...item,
          messages: item.messages.slice(-MAX_SAVED_MESSAGES).map((msg) => ({
            ...stripEphemeralMedia(msg),
            createdAt: typeof msg.createdAt === 'string' ? msg.createdAt : item.updatedAt,
          })),
        }));
      if (valid.length) return valid;
    }
  } catch {
    // Storage may be unavailable or contain an older invalid value.
  }
  return [createConversation(name, mode)];
}

export function saveLocalConversations(uid: string | undefined, conversations: SharedAssistantConversation[]) {
  if (typeof window === 'undefined') return;
  try {
    const serializable = conversations.slice(0, MAX_SAVED_CONVERSATIONS).map((conv) => ({
      ...conv,
      messages: conv.messages.slice(-MAX_SAVED_MESSAGES).map(stripEphemeralMedia),
    }));
    localStorage.setItem(conversationStorageKey(uid), JSON.stringify(serializable));
  } catch {
    // Keep conversation usable even when browser storage is full.
  }
}

export function toPersistedMessage(msg: SharedAssistantMessage): PersistedCopilotMessageInput {
  return {
    id: msg.id.slice(0, 80),
    sender: msg.sender,
    text: String(msg.text || '').slice(0, 9500),
    createdAt: typeof msg.createdAt === 'string' ? msg.createdAt : new Date().toISOString(),
    ...(msg.mode ? { mode: msg.mode } : {}),
    ...(Array.isArray(msg.actions) && msg.actions.length ? { actions: msg.actions.slice(0, 12) } : {}),
    ...(msg.forwardedFrom ? { forwardedFrom: msg.forwardedFrom } : {}),
    ...(typeof msg.imageCount === 'number' && msg.imageCount > 0 ? { imageCount: msg.imageCount } : {}),
    ...(msg.error ? { error: true } : {}),
  };
}

export function fromPersistedConversation(conv: PersistedCopilotConversation): SharedAssistantConversation {
  return {
    id: conv.id,
    title: conv.title,
    updatedAt: conv.updatedAt,
    messages: (conv.messages || []).slice(-MAX_SAVED_MESSAGES).map((msg) => ({
      id: msg.id,
      sender: msg.sender,
      text: msg.text,
      createdAt: msg.createdAt,
      timestamp: formatMessageTime(msg.createdAt),
      ...(msg.mode ? { mode: msg.mode } : {}),
      ...(msg.actions ? { actions: msg.actions } : {}),
      ...(msg.forwardedFrom ? { forwardedFrom: msg.forwardedFrom } : {}),
      ...(msg.imageCount ? { imageCount: msg.imageCount } : {}),
      ...(msg.error ? { error: true } : {}),
    })),
  };
}

export async function hydrateCopilotConversationsFromServer(
  uid?: string,
  name?: string,
  mode: PersonalityMode = 'casual',
): Promise<SharedAssistantConversation[]> {
  if (!uid || api.isLocalPreviewSession()) {
    return loadLocalConversations(uid, name, mode);
  }

  const response = await api.getCopilotConversations();
  const serverList = (response.conversations || []).map(fromPersistedConversation);
  const serverIds = new Set(serverList.map((c) => c.id));

  // One-time migration of existing localStorage conversations containing real user turns
  if (typeof window !== 'undefined') {
    const alreadyMigrated = localStorage.getItem(migrationFlagStorageKey(uid)) === '1';
    if (!alreadyMigrated) {
      const localConvs = loadLocalConversations(uid, name, mode).filter(
        (conv) => !serverIds.has(conv.id) && conv.messages.some((m) => m.sender === 'user'),
      );
      if (localConvs.length > 0) {
        for (const conv of localConvs.slice(0, MAX_SAVED_CONVERSATIONS)) {
          try {
            const safeId = /^[a-zA-Z0-9_-]{8,64}$/.test(conv.id) ? conv.id : undefined;
            const created = await api.createCopilotConversation({
              ...(safeId ? { id: safeId } : {}),
              title: conv.title,
              updatedAt: conv.updatedAt,
              messages: conv.messages.slice(-MAX_SAVED_MESSAGES).map(toPersistedMessage),
            });
            serverList.push(fromPersistedConversation(created.conversation));
          } catch {
            // Skip invalid legacy item without blocking hydration.
          }
        }
      }
      try {
        localStorage.setItem(migrationFlagStorageKey(uid), '1');
      } catch {
        // Storage unavailable
      }
    }
  }

  const normalized = serverList
    .filter((c) => c.messages.length > 0)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX_SAVED_CONVERSATIONS);

  if (normalized.length > 0) {
    saveLocalConversations(uid, normalized);
    return normalized;
  }

  return [createConversation(name, mode)];
}

export function broadcastCopilotSync(sourceId: string, conversations: SharedAssistantConversation[]) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent(COPILOT_SYNC_EVENT, {
      detail: { sourceId, conversations },
    }),
  );
}

export function subscribeCopilotSync(
  sourceId: string,
  handler: (conversations: SharedAssistantConversation[]) => void,
): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const listener = (event: Event) => {
    const custom = event as CustomEvent<{ sourceId?: string; conversations?: SharedAssistantConversation[] }>;
    if (!custom.detail || custom.detail.sourceId === sourceId || !Array.isArray(custom.detail.conversations)) {
      return;
    }
    handler(custom.detail.conversations);
  };
  window.addEventListener(COPILOT_SYNC_EVENT, listener);
  return () => window.removeEventListener(COPILOT_SYNC_EVENT, listener);
}
