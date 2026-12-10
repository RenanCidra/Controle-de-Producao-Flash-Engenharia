import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowRight, AudioLines, Briefcase, Coffee, Forward, History, Image as ImageIcon, ImagePlus, Maximize2, MessageSquarePlus, Minimize2, PenLine, Phone, Plus, Settings2, Sparkles, Trash2, X, Zap } from 'lucide-react';
import { api } from '../api.ts';
import type { AuthUser, FeedbackCategory } from '../api.ts';
import { getAppLanguage, getIntlLocale, translateText } from '../i18n/index.ts';
import { UserAccountMenu } from './UserAccountMenu.tsx';
import { AudioRecorderButton } from './AudioRecorderButton.tsx';
import { EmojiPicker } from './EmojiPicker.tsx';
import { PreSendImageModal, type PreparedImageUpload } from './PreSendImageModal.tsx';
import { SendPlaneIcon } from './SendPlaneIcon.tsx';
import { extractClipboardImageFiles, normalizeImageFilesForUpload } from '../lib/image-editor.ts';
import { useAutoResizeTextarea } from '../lib/use-auto-resize-textarea.ts';
import {
  MAX_SAVED_CONVERSATIONS,
  MAX_SAVED_MESSAGES,
  broadcastCopilotSync,
  createConversation,
  displayModeStorageKey,
  formatMessageTime,
  hydrateCopilotConversationsFromServer,
  loadLocalConversations,
  makeWelcome,
  personalityStorageKey,
  saveLocalConversations,
  subscribeCopilotSync,
  toPersistedMessage,
  type PersonalityMode,
  type SharedAssistantConversation,
  type SharedAssistantMessage,
  type TypingDisplayMode,
} from '../lib/copilot-conversations.ts';

export type { PersonalityMode, TypingDisplayMode };

type Message = SharedAssistantMessage;
type Conversation = SharedAssistantConversation;

interface PendingWidgetImage {
  id: string;
  file: File;
  previewUrl: string;
}

const MAX_ASSISTANT_IMAGES = 4;

interface FlashAssistantWidgetProps {
  currentUser: AuthUser | null;
  isOpen: boolean;
  startFullScreenOnOpen?: boolean;
  initialPrompt?: string;
  onInitialPromptHandled?: () => void;
  onToggle: () => void;
  onOpenProfile: () => void;
  onOpenSettings: () => void;
  onOpenFeedback: (initialTab?: 'submit' | 'inbox', initialCategory?: FeedbackCategory) => void;
  onOpenHelpInfo: (mode: 'help' | 'release' | 'shortcuts') => void;
  onOpenShortcuts: () => void;
  onLogout: () => void;
  showFloatingActions?: boolean;
  onNavigate: (tab: string, options?: { op?: string; subTab?: string }) => void;
}

const t = (text: string) => translateText(text);
const currentTime = () => formatMessageTime();

const personalityOptions: Array<{
  value: PersonalityMode;
  label: string;
  description: string;
  Icon: typeof Zap;
}> = [
  { value: 'direct', label: 'Direto', description: 'Direto: respostas curtas, números e foco prático', Icon: Zap },
  { value: 'casual', label: 'Despojado', description: 'Despojado: tom descontraído, amigável e parceiro de fábrica', Icon: Coffee },
  { value: 'formal', label: 'Formal', description: 'Formal: tom executivo, corporativo e técnico', Icon: Briefcase },
];

const quickQuestions = [
  { label: 'Status da produção', prompt: 'Como está o status geral da produção?' },
  { label: 'OPs atrasadas', prompt: 'Quais OPs estão atrasadas?' },
  { label: 'Ocorrências abertas', prompt: 'Quais ocorrências estão abertas?' },
  { label: 'Estoque crítico', prompt: 'Quais itens de estoque estão abaixo do mínimo?' },
];

function getAssistantActivityStages(message: string, isAudio: boolean, imageCount = 0): string[] {
  if (imageCount > 0) {
    return [
      t(imageCount > 1 ? 'Lendo as imagens enviadas…' : 'Lendo a imagem enviada…'),
      t('Identificando códigos, dados e textos visíveis…'),
      t('Preparando a análise operacional…'),
    ];
  }
  if (isAudio) {
    return [t('Ouvindo seu áudio…'), t('Interpretando sua mensagem de voz…'), t('Preparando uma resposta…')];
  }

  const normalized = message.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const opMatch = normalized.match(/\b(?:op|ordem(?:\s+de)?\s+producao)\s*(?:n[º°.]?\s*)?[:#-]?\s*([a-z0-9][a-z0-9._/-]{2,19})\b/i);
  if (opMatch) {
    const op = opMatch[1].toUpperCase();
    return [
      t('Localizando a OP {op}…').replace('{op}', op),
      t('Conferindo os dados disponíveis da OP {op}…').replace('{op}', op),
      t('Organizando o resumo da OP {op}…').replace('{op}', op),
    ];
  }

  if (/\b(calcul[ae]|quanto|total|som[ae]|diferenca|percentual|porcentagem)\b/.test(normalized)) {
    return [t('Reunindo os dados necessários…'), t('Conferindo os valores informados…'), t('Calculando a resposta…')];
  }

  if (/\b(resumo|turno|produc|ordens?|ops?|atras|ocorr|estoque|insumos?|saldo|apontamentos?|protheus|espelho|sincroniz|linhas?)\b/.test(normalized)) {
    return [t('Flash de Dados: consultando o espelho…'), t('Reunindo os dados da produção…'), t('Organizando as informações disponíveis…')];
  }

  if (/\b(como|onde|qual tela|me ajude|ajuda|configur|naveg|usar|acessar)\b/.test(normalized)) {
    return [t('Entendendo o que você precisa…'), t('Preparando uma orientação prática…')];
  }

  return [t('Pensando na melhor resposta…'), t('Organizando as informações…'), t('Preparando a resposta…')];
}

function renderMessageText(text: string): React.ReactNode {
  const renderInline = (value: string, lineIndex: number) => value.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, partIndex) => {
    const key = `${lineIndex}-${partIndex}`;
    if (part.startsWith('**') && part.endsWith('**')) return <strong key={key} className="font-semibold text-slate-900">{part.slice(2, -2)}</strong>;
    if (part.startsWith('`') && part.endsWith('`')) return <code key={key} className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[0.9em] text-slate-800">{part.slice(1, -1)}</code>;
    return <React.Fragment key={key}>{part}</React.Fragment>;
  });

  return text.split('\n').map((line, index) => {
    const trimmed = line.trim();
    if (!trimmed) return <div aria-hidden="true" key={`blank-${index}`} className="h-2" />;
    const bullet = trimmed.match(/^(?:[-*])\s+(.+)$/);
    const ordered = trimmed.match(/^\d+[.)]\s+(.+)$/);
    if (bullet || ordered) {
      return (
        <p key={`line-${index}`} className="flex gap-2 leading-5">
          <span className="select-none text-amber-600">{bullet ? '•' : `${trimmed.match(/^\d+/)?.[0]}.`}</span>
          <span>{renderInline((bullet || ordered)![1], index)}</span>
        </p>
      );
    }
    const heading = trimmed.replace(/^#{1,3}\s+/, '');
    return <p key={`line-${index}`} className="leading-5">{renderInline(heading, index)}</p>;
  });
}

export const FlashAssistantWidget: React.FC<FlashAssistantWidgetProps> = ({
  currentUser,
  isOpen,
  startFullScreenOnOpen = false,
  initialPrompt,
  onInitialPromptHandled,
  onToggle,
  onOpenProfile,
  onOpenSettings,
  onOpenFeedback,
  onOpenHelpInfo,
  onOpenShortcuts,
  onLogout,
  showFloatingActions = true,
  onNavigate,
}) => {
  const [personality, setPersonality] = useState<PersonalityMode>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem(personalityStorageKey(currentUser?.uid));
      if (saved === 'direct' || saved === 'formal' || saved === 'casual') return saved;
    }
    return 'casual';
  });
  const [displayMode, setDisplayMode] = useState<TypingDisplayMode>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem(displayModeStorageKey(currentUser?.uid));
      if (saved === 'realtime' || saved === 'instant') return saved;
    }
    return 'realtime';
  });
  const [streamingMessageId, setStreamingMessageId] = useState<string | null>(null);
  const streamingAbortRef = useRef<(() => void) | null>(null);
  const syncInstanceIdRef = useRef(`widget-${Math.random().toString(36).slice(2, 9)}`);
  const [conversations, setConversations] = useState<Conversation[]>(() =>
    loadLocalConversations(currentUser?.uid, currentUser?.name, personality),
  );
  const [activeConversationId, setActiveConversationId] = useState(() => conversations[0]?.id || '');
  const [messages, setMessages] = useState<Message[]>(() => conversations[0]?.messages || [makeWelcome(currentUser?.name, personality)]);
  const activeConversationIdRef = useRef(activeConversationId);
  activeConversationIdRef.current = activeConversationId;
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const loadingRef = useRef(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [fullScreen, setFullScreen] = useState(false);
  const [inputValue, setInputValue] = useState('');
  const [loading, setLoading] = useState(false);
  const [showAssistantActivity, setShowAssistantActivity] = useState(false);
  const [assistantActivity, setAssistantActivity] = useState(t('Assistente Flash digitando…'));

  const [pendingImages, setPendingImages] = useState<PendingWidgetImage[]>([]);
  const [imageAttachError, setImageAttachError] = useState('');
  const [editingImagesOpen, setEditingImagesOpen] = useState(false);
  const [enlargedImageUrl, setEnlargedImageUrl] = useState<string | null>(null);
  const pendingImagesRef = useRef<PendingWidgetImage[]>([]);
  pendingImagesRef.current = pendingImages;
  const sentBlobUrlsRef = useRef<string[]>([]);

  useEffect(() => {
    if (isOpen && startFullScreenOnOpen) setFullScreen(true);
  }, [isOpen, startFullScreenOnOpen]);
  const activityTimerRef = useRef<number | null>(null);
  const activityVisibilityTimerRef = useRef<number | null>(null);
  const [isListening, setIsListening] = useState(false);
  const [speechSupported, setSpeechSupported] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const speechRecognitionRef = useRef<any>(null);
  useAutoResizeTextarea(inputRef, inputValue, 150);
  const [keyboardOffset, setKeyboardOffset] = useState(0);
  const [viewportHeight, setViewportHeight] = useState<number | null>(null);
  const [editingText, setEditingText] = useState(false);

  useEffect(() => {
    if (!initialPrompt) return;
    setInputValue(initialPrompt.slice(0, 2000));
    requestAnimationFrame(() => inputRef.current?.focus());
    onInitialPromptHandled?.();
  }, [initialPrompt, onInitialPromptHandled]);

  useEffect(() => {
    const isTextControl = (target: EventTarget | null) => target instanceof HTMLElement
      && Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
    const handleFocusIn = (event: FocusEvent) => setEditingText(isTextControl(event.target));
    const handleFocusOut = () => window.setTimeout(() => setEditingText(isTextControl(document.activeElement)), 0);
    document.addEventListener('focusin', handleFocusIn);
    document.addEventListener('focusout', handleFocusOut);
    return () => {
      document.removeEventListener('focusin', handleFocusIn);
      document.removeEventListener('focusout', handleFocusOut);
    };
  }, []);

  // Monitor visualViewport so mobile virtual keyboard resizes the container and scrolls text
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const vv = window.visualViewport;
    if (!vv) return;

    const onViewportChange = () => {
      const offset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      setKeyboardOffset(offset);
      setViewportHeight(vv.height);
      if (isOpen) {
        requestAnimationFrame(() => {
          messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
        });
      }
    };

    vv.addEventListener('resize', onViewportChange);
    vv.addEventListener('scroll', onViewportChange);
    return () => {
      vv.removeEventListener('resize', onViewportChange);
      vv.removeEventListener('scroll', onViewportChange);
    };
  }, [isOpen]);

  const handleDisplayModeChange = (mode: TypingDisplayMode) => {
    setDisplayMode(mode);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(displayModeStorageKey(currentUser?.uid), mode);
      } catch {
        // Storage unavailable
      }
    }
  };

  useEffect(() => {
    return () => {
      streamingAbortRef.current?.();
      if (activityTimerRef.current !== null) window.clearInterval(activityTimerRef.current);
      if (activityVisibilityTimerRef.current !== null) window.clearTimeout(activityVisibilityTimerRef.current);
      pendingImagesRef.current.forEach((item) => URL.revokeObjectURL(item.previewUrl));
      sentBlobUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    };
  }, []);

  useEffect(() => {
    setConversations((previous) => {
      const title = messages.find((message) => message.sender === 'user')?.text.trim().slice(0, 64) || t('Nova conversa');
      const existing = previous.some((conversation) => conversation.id === activeConversationId);
      const nextConversation: Conversation = {
        id: activeConversationId,
        title,
        updatedAt: existing
          ? (previous.find((c) => c.id === activeConversationId)?.updatedAt || new Date().toISOString())
          : new Date().toISOString(),
        messages: messages.slice(-MAX_SAVED_MESSAGES).map(({ audioUrl: _audioUrl, imageUrls: _imageUrls, ...message }) => message),
      };
      const updated = existing
        ? previous.map((conversation) => conversation.id === activeConversationId ? nextConversation : conversation)
        : [nextConversation, ...previous];
      return updated.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, MAX_SAVED_CONVERSATIONS);
    });
  }, [messages, activeConversationId]);

  useEffect(() => {
    saveLocalConversations(currentUser?.uid, conversations);
  }, [conversations, currentUser?.uid]);

  useEffect(() => {
    return subscribeCopilotSync(syncInstanceIdRef.current, (synced) => {
      if (!synced.length) return;
      setConversations(synced);
      const current = synced.find((c) => c.id === activeConversationIdRef.current);
      if (current && !loadingRef.current) {
        setMessages(current.messages);
      } else if (!current && !loadingRef.current) {
        setActiveConversationId(synced[0].id);
        setMessages(synced[0].messages);
      }
    });
  }, []);

  useEffect(() => {
    if (!currentUser?.uid || api.isLocalPreviewSession()) {
      const localList = loadLocalConversations(currentUser?.uid, currentUser?.name, personality);
      setConversations(localList);
      setActiveConversationId(localList[0]?.id || '');
      setMessages(localList[0]?.messages || [makeWelcome(currentUser?.name, personality)]);
      return;
    }

    let cancelled = false;
    void hydrateCopilotConversationsFromServer(currentUser.uid, currentUser.name, personality)
      .then((serverConvs) => {
        if (cancelled || loadingRef.current || !serverConvs.length) return;
        setConversations(serverConvs);
        const currentIsEmptyDraft = messagesRef.current.length <= 1 && messagesRef.current[0]?.id === 'welcome';
        const match = serverConvs.find((c) => c.id === activeConversationIdRef.current);
        if (match) {
          if (match.messages.length > messagesRef.current.length || currentIsEmptyDraft) {
            setMessages(match.messages);
          }
        } else if (currentIsEmptyDraft) {
          setActiveConversationId(serverConvs[0].id);
          setMessages(serverConvs[0].messages);
        }
      })
      .catch(() => {
        // Keep local cache usable if offline or transiently unavailable.
      });

    return () => {
      cancelled = true;
    };
  }, [currentUser?.uid, isOpen]);

  const handlePersonalityChange = (newMode: PersonalityMode) => {
    setPersonality(newMode);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(personalityStorageKey(currentUser?.uid), newMode);
      } catch {
        // Storage unavailable
      }
    }
    setMessages((previous) => {
      if (previous.length === 1 && previous[0].id === 'welcome') {
        return [makeWelcome(currentUser?.name, newMode)];
      }
      return previous;
    });
  };

  // Only focus input on desktop upon initial opening (prevent virtual keyboard pop-ups on mobile)
  useEffect(() => {
    if (!isOpen) return;
    const isTouch = typeof window !== 'undefined' && (
      'ontouchstart' in window ||
      navigator.maxTouchPoints > 0 ||
      window.matchMedia('(pointer: coarse)').matches
    );
    if (!isTouch) {
      inputRef.current?.focus();
    }
    messagesEndRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' });
  }, [isOpen]);

  // Keep latest message smoothly scrolled into view without stealing mobile focus
  useEffect(() => {
    if (!isOpen) return;
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, loading]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (enlargedImageUrl) {
          setEnlargedImageUrl(null);
          return;
        }
        if (editingImagesOpen) return;
        if (fullScreen) setFullScreen(false);
        else onToggle();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, fullScreen, onToggle, enlargedImageUrl, editingImagesOpen]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) return;
    setSpeechSupported(true);
    const recognition = new SpeechRecognition();
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.lang = getIntlLocale();
    recognition.onresult = (event: any) => {
      const transcript = event.results?.[0]?.[0]?.transcript;
      if (transcript) setInputValue((previous) => `${previous}${previous ? ' ' : ''}${transcript}`.slice(0, 2000));
      setIsListening(false);
    };
    recognition.onerror = () => setIsListening(false);
    recognition.onend = () => setIsListening(false);
    speechRecognitionRef.current = recognition;
    return () => {
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      try { recognition.stop(); } catch { /* Recognition may not have started. */ }
      speechRecognitionRef.current = null;
    };
  }, []);

  const appendImageFiles = async (rawFiles: File[]) => {
    if (!rawFiles.length || loading) return;
    setImageAttachError('');
    const normalized = await normalizeImageFilesForUpload(rawFiles);
    if (!normalized.length) {
      setImageAttachError(t('Selecione imagens válidas nos formatos PNG, JPEG ou WebP.'));
      return;
    }
    const oversized = normalized.find((file) => file.size > 5 * 1024 * 1024);
    if (oversized) {
      setImageAttachError(t('A imagem excede o limite máximo de 5 MB.'));
      return;
    }
    setPendingImages((previous) => {
      const remaining = Math.max(0, MAX_ASSISTANT_IMAGES - previous.length);
      if (remaining === 0) {
        setImageAttachError(t('Limite de 4 imagens por envio atingido.'));
        return previous;
      }
      if (normalized.length > remaining) {
        setImageAttachError(t('Limite de 4 imagens por envio atingido.'));
      }
      const additions = normalized.slice(0, remaining).map((file, idx) => ({
        id: `widget-img-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        file,
        previewUrl: URL.createObjectURL(file),
      }));
      return [...previous, ...additions];
    });
  };

  const removePendingImage = (imageId: string) => {
    setImageAttachError('');
    setPendingImages((previous) => {
      const target = previous.find((item) => item.id === imageId);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return previous.filter((item) => item.id !== imageId);
    });
  };

  const handleComposerPaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = extractClipboardImageFiles(event.clipboardData);
    if (!pasted.length) return;
    event.preventDefault();
    void appendImageFiles(pasted);
  };

  const canHandleWindowPaste = isOpen && !historyOpen && !settingsOpen && !editingImagesOpen && !enlargedImageUrl && !loading;
  useEffect(() => {
    if (!canHandleWindowPaste) return;
    const onWindowPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented) return;
      const pasted = extractClipboardImageFiles(event.clipboardData);
      if (!pasted.length) return;
      event.preventDefault();
      void appendImageFiles(pasted);
    };
    window.addEventListener('paste', onWindowPaste);
    return () => window.removeEventListener('paste', onWindowPaste);
  }, [canHandleWindowPaste]);

  const handleSendMessage = async (
    suggestedText?: string,
    audioBlob?: Blob,
    overrideImages?: File[],
  ) => {
    const imagesToSend = overrideImages ?? pendingImages.map((item) => item.file);
    const text = (suggestedText ?? inputValue).trim();
    if ((!text && !audioBlob && imagesToSend.length === 0) || loading) return;

    if (streamingAbortRef.current) {
      streamingAbortRef.current();
      streamingAbortRef.current = null;
    }

    const history = messages
      .filter((item) => item.id !== 'welcome' && !item.error)
      .slice(-10)
      .map((item) => ({ role: item.sender === 'user' ? 'user' as const : 'model' as const, text: item.text }));

    const bubbleImageUrls = imagesToSend.map((file) => {
      const url = URL.createObjectURL(file);
      sentBlobUrlsRef.current.push(url);
      return url;
    });

    const nowIso = new Date().toISOString();
    const userMessage: Message = {
      id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      sender: 'user',
      text: text || (imagesToSend.length > 0 ? t('Imagem enviada para análise') : 'Mensagem de áudio'),
      timestamp: currentTime(),
      createdAt: nowIso,
      audioUrl: audioBlob ? URL.createObjectURL(audioBlob) : undefined,
      imageUrls: bubbleImageUrls.length ? bubbleImageUrls : undefined,
      imageCount: bubbleImageUrls.length || undefined,
    };
    const previousMessages = messagesRef.current;
    const targetConvId = activeConversationIdRef.current;
    const nextWithUser = [...previousMessages, userMessage];
    setMessages(nextWithUser);
    setInputValue('');
    setImageAttachError('');
    if (!overrideImages && pendingImages.length > 0) {
      pendingImages.forEach((item) => URL.revokeObjectURL(item.previewUrl));
      setPendingImages([]);
    }
    const activityStages = getAssistantActivityStages(text, Boolean(audioBlob), imagesToSend.length);
    let activityIndex = 0;
    setShowAssistantActivity(false);
    if (activityVisibilityTimerRef.current !== null) window.clearTimeout(activityVisibilityTimerRef.current);
    activityVisibilityTimerRef.current = window.setTimeout(() => {
      setShowAssistantActivity(true);
      activityVisibilityTimerRef.current = null;
    }, 120);
    setAssistantActivity(activityStages[0]);
    if (activityTimerRef.current !== null) window.clearInterval(activityTimerRef.current);
    activityTimerRef.current = window.setInterval(() => {
      if (activityIndex >= activityStages.length - 1) {
        if (activityTimerRef.current !== null) window.clearInterval(activityTimerRef.current);
        activityTimerRef.current = null;
        return;
      }
      activityIndex += 1;
      setAssistantActivity(activityStages[activityIndex]);
    }, 2200);
    loadingRef.current = true;
    setLoading(true);

    const persistTurn = async (assistantMessage: Message) => {
      const updatedTimestamp = assistantMessage.createdAt || new Date().toISOString();
      const updatedTitle = nextWithUser.find((m) => m.sender === 'user')?.text.trim().slice(0, 64) || t('Nova conversa');
      const fullMessages = [...nextWithUser, assistantMessage].slice(-MAX_SAVED_MESSAGES);
      setConversations((prev) => {
        const nextList = prev.map((conv) =>
          conv.id === targetConvId
            ? { ...conv, title: updatedTitle, updatedAt: updatedTimestamp, messages: fullMessages }
            : conv,
        ).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        broadcastCopilotSync(syncInstanceIdRef.current, nextList);
        return nextList;
      });
      if (!api.isLocalPreviewSession() && currentUser?.uid) {
        const welcomeSeed = previousMessages.length === 1 && previousMessages[0].id === 'welcome'
          ? [previousMessages[0]]
          : [];
        const batch = [...welcomeSeed, userMessage, assistantMessage].map(toPersistedMessage);
        try {
          await api.appendCopilotMessages(targetConvId, batch, updatedTitle);
        } catch {
          // Non-blocking: local state/cache remains intact if persistence temporarily fails.
        }
      }
    };

    try {
      const assistantMessageId = `assistant-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      let response: { reply: string; mode: 'gemini' | 'data_fallback'; actions?: Array<{ type: string; target: string; label: string }> };
      if (imagesToSend.length > 0) {
        response = await api.sendCopilotVision(imagesToSend, text, history, getAppLanguage(), personality);
      } else if (!audioBlob) {
        response = await api.sendCopilotMessage(text, history, getAppLanguage(), personality);
      } else {
        response = await api.sendCopilotAudio(audioBlob, history, getAppLanguage(), personality);
      }
      const assistantMessage: Message = {
        id: assistantMessageId,
        sender: 'assistant',
        text: response.reply,
        timestamp: currentTime(),
        createdAt: new Date().toISOString(),
        mode: response.mode,
        actions: response.actions,
      };
      setMessages((previous) => [...previous, assistantMessage]);
      setLoading(false);
      loadingRef.current = false;
      void persistTurn(assistantMessage);
    } catch (error: any) {
      const errorMessage: Message = {
        id: `assistant-error-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        sender: 'assistant',
        text: error?.message || t('Não foi possível consultar o assistente agora. Verifique a conexão e tente novamente.'),
        timestamp: currentTime(),
        createdAt: new Date().toISOString(),
        error: true,
      };
      setMessages((previous) => [...previous, errorMessage]);
      void persistTurn(errorMessage);
    } finally {
      if (activityVisibilityTimerRef.current !== null) window.clearTimeout(activityVisibilityTimerRef.current);
      activityVisibilityTimerRef.current = null;
      setShowAssistantActivity(false);
      if (activityTimerRef.current !== null) window.clearInterval(activityTimerRef.current);
      activityTimerRef.current = null;
      loadingRef.current = false;
      setLoading(false);
      setStreamingMessageId(null);
    }
  };

  const handleSendPreparedEditorImages = async (preparedItems: PreparedImageUpload[]) => {
    const editedFiles = preparedItems.map((item) => item.file);
    const caption = preparedItems.find((item) => item.caption?.trim())?.caption?.trim() || inputValue.trim();
    pendingImages.forEach((item) => URL.revokeObjectURL(item.previewUrl));
    setPendingImages([]);
    setEditingImagesOpen(false);
    await handleSendMessage(caption, undefined, editedFiles);
  };

  const handleActionClick = (target: string) => {
    const [tab, queryString] = target.split('?');
    const validTabs = new Set(['dashboard', 'traceability', 'occurrences', 'inventory', 'production-lines', 'production-orders', 'settings']);
    if (!validTabs.has(tab)) return;
    const params = new URLSearchParams(queryString || '');
    onNavigate(tab, { op: params.get('op') || undefined, subTab: params.get('sub') || undefined });
  };

  const startNewConversation = () => {
    const conversation = createConversation(currentUser?.name, personality);
    const nextList = [conversation, ...conversations].slice(0, MAX_SAVED_CONVERSATIONS);
    setConversations(nextList);
    setActiveConversationId(conversation.id);
    setMessages(conversation.messages);
    setHistoryOpen(false);
    setSettingsOpen(false);
    setInputValue('');
    broadcastCopilotSync(syncInstanceIdRef.current, nextList);
  };

  const openConversation = (conversation: Conversation) => {
    setActiveConversationId(conversation.id);
    setMessages(conversation.messages);
    setHistoryOpen(false);
    setSettingsOpen(false);
    setInputValue('');
  };

  const deleteConversation = (conversationId: string) => {
    const remaining = conversations.filter((conversation) => conversation.id !== conversationId);
    const nextList = remaining.length ? remaining : [createConversation(currentUser?.name, personality)];
    setConversations(nextList);
    if (conversationId === activeConversationId) {
      const next = nextList[0];
      setActiveConversationId(next.id);
      setMessages(next.messages);
      setInputValue('');
    }
    broadcastCopilotSync(syncInstanceIdRef.current, nextList);
    if (!api.isLocalPreviewSession() && currentUser?.uid) {
      void api.deleteCopilotConversation(conversationId).catch(() => undefined);
    }
  };

  const toggleListening = () => {
    const recognition = speechRecognitionRef.current;
    if (!recognition) return;
    if (isListening) {
      recognition.stop();
      setIsListening(false);
      return;
    }
    try {
      recognition.start();
      setIsListening(true);
    } catch {
      setIsListening(false);
    }
  };

  return (
    <>
      <AnimatePresence>
        {!isOpen && showFloatingActions && !editingText && (
          <motion.div
            key="flash-float-actions"
            initial={{ opacity: 0, scale: 0.75, y: 16 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.75, y: 16 }}
            transition={{ duration: 0.22, ease: 'easeOut' }}
            className="fixed bottom-4 right-4 z-40 flex flex-col items-end gap-2.5 sm:bottom-5 sm:right-5"
          >
            {['ADMIN', 'SUPERVISOR', 'OPERATOR'].includes(currentUser?.role || '') && (
              <button
                type="button"
                onClick={() => onNavigate('communications')}
                title="Central de comunicação"
                aria-label="Abrir central de comunicação"
                className="floating-communication-control flex h-12 w-12 items-center justify-center rounded-full border border-[#DCE3EB] bg-white text-[#263548] shadow-md shadow-slate-950/15 ring-1 ring-slate-400/50 transition hover:scale-105 hover:border-[#FFAA00] hover:bg-[#F8FAFC] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#FFAA00]"
              >
                <Phone className="h-5 w-5" />
              </button>
            )}
            <button
              type="button"
              onClick={onToggle}
              title={`${t('Abrir Assistente Flash')} · Ctrl+K`}
              aria-label={`${t('Abrir Assistente Flash')} (Ctrl+K)`}
              className="floating-assistant-control flash-assistant-float flex h-14 w-14 items-center justify-center rounded-full border border-amber-500/70 bg-slate-900 shadow-md shadow-slate-950/20 ring-1 ring-amber-700/50 transition hover:scale-105 hover:bg-slate-800 hover:shadow-lg focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-amber-300"
            >
              <img src="/assets/flash-symbol.png" alt="" aria-hidden="true" className="h-7 w-7 object-contain" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {isOpen && (
          <>
            {!fullScreen && (
              <motion.button
                key="assistant-backdrop"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.28, ease: 'easeOut' }}
                type="button"
                aria-label={t('Fechar Assistente Flash')}
                onClick={onToggle}
                className="assistant-backdrop fixed inset-0 z-[75] cursor-default bg-slate-950/25 backdrop-blur-[3px]"
              />
            )}

            <motion.section
              key="assistant-panel"
              role="dialog"
              aria-modal="true"
              aria-label={t('Assistente Flash')}
              initial={
                fullScreen
                  ? { opacity: 0, scale: 0.94 }
                  : { opacity: 0, scale: 0.85, y: 36 }
              }
              animate={
                fullScreen
                  ? { opacity: 1, scale: 1 }
                  : { opacity: 1, scale: 1, y: 0 }
              }
              exit={
                fullScreen
                  ? { opacity: 0, scale: 0.94 }
                  : { opacity: 0, scale: 0.85, y: 28 }
              }
              transition={{
                duration: 0.35,
                ease: [0.16, 1, 0.3, 1],
              }}
              style={{
                transformOrigin: fullScreen ? 'center' : 'bottom right',
                ...(!fullScreen && typeof window !== 'undefined' && window.innerWidth < 640
                  ? {
                      bottom: keyboardOffset > 0 ? `${keyboardOffset + 6}px` : undefined,
                      maxHeight: viewportHeight ? `${viewportHeight - 12}px` : undefined,
                    }
                  : undefined),
              }}
              className={
                fullScreen
                  ? 'fixed inset-0 z-[80] flex min-h-0 flex-col overflow-hidden bg-[#F1F4F7] text-[#263548] md:flex-row'
                  : 'fixed inset-x-2 bottom-2 top-2 z-[80] flex min-h-0 flex-col overflow-hidden rounded-2xl border border-[#DCE3EB] bg-white text-[#263548] shadow-2xl shadow-slate-950/25 sm:inset-x-auto sm:bottom-4 sm:right-4 sm:top-auto sm:h-[min(680px,calc(100dvh-32px))] sm:w-[420px]'
              }
            >
          {fullScreen && (
            <aside className="hidden w-64 shrink-0 flex-col border-r border-[#263548] bg-[#151C25] text-white md:flex lg:w-72">
              <div className="flex items-center gap-3 border-b border-white/10 px-5 py-5">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/10 ring-1 ring-amber-400/70">
                  <img src="/assets/flash-symbol.png" alt="" aria-hidden="true" className="h-5 w-5 object-contain" />
                </span>
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold">{t('Assistente Flash')}</p>
                  <p className="truncate text-[11px] text-slate-400">{t('Dados disponíveis no sistema')}</p>
                </div>
              </div>
              <div className="p-4">
                <button type="button" onClick={startNewConversation} disabled={loading} className="flex w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/5 px-3 py-2.5 text-xs font-semibold text-white transition hover:border-amber-400/70 hover:bg-white/10 disabled:opacity-40">
                  <MessageSquarePlus className="h-4 w-4 text-amber-400" />{t('Nova conversa')}
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
                <p className="px-2 pb-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400">{t('Histórico de conversas')}</p>
                <div className="space-y-1">
                  {conversations.map((conversation) => (
                    <div key={conversation.id} className={`group flex items-center gap-1 rounded-lg ${conversation.id === activeConversationId ? 'bg-white/10 text-white' : 'text-slate-300 hover:bg-white/5'}`}>
                      <button type="button" onClick={() => openConversation(conversation)} aria-current={conversation.id === activeConversationId ? 'true' : undefined} className="min-w-0 flex-1 truncate px-3 py-2.5 text-left text-xs">
                        {conversation.title}
                      </button>
                      <button type="button" onClick={() => deleteConversation(conversation.id)} disabled={loading} title={t('Excluir conversa')} aria-label={`${t('Excluir conversa')}: ${conversation.title}`} className="mr-1 rounded-md p-1.5 text-slate-400 opacity-0 transition hover:bg-rose-500/15 hover:text-rose-300 focus-visible:opacity-100 group-hover:opacity-100 disabled:opacity-30">
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
              <div className="border-t border-white/10 bg-[#151C25] p-3">
                <UserAccountMenu currentUser={currentUser} onOpenProfile={onOpenProfile} onOpenSettings={() => { setFullScreen(false); onOpenSettings(); }} onOpenFeedback={onOpenFeedback} onOpenHelpInfo={onOpenHelpInfo} onOpenShortcuts={onOpenShortcuts} onLogout={onLogout}/>
              </div>
            </aside>
          )}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <header className={`flex shrink-0 items-center justify-between border-b px-4 py-3 ${fullScreen ? 'border-[#DCE3EB] bg-white' : 'border-[#E7ECF1] bg-white'}`}>
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-900 ring-1 ring-amber-300">
                <img src="/assets/flash-symbol.png" alt="" aria-hidden="true" className="h-5 w-5 object-contain" />
              </div>
              <div className="min-w-0">
                <h2 className="truncate text-sm font-bold text-[#263548]">{t('Assistente Flash')}</h2>
                <p className="truncate text-[11px] text-slate-500">{t('Dados disponíveis no sistema')}</p>
              </div>
            </div>
            <div className="ml-3 flex shrink-0 items-center gap-1">
              <button type="button" onClick={startNewConversation} disabled={loading} title={t('Nova conversa')} aria-label={t('Nova conversa')} className={`rounded-lg p-2 text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40 ${fullScreen ? 'md:hidden' : ''}`}>
                <MessageSquarePlus className="h-4 w-4" />
              </button>
              <button type="button" onClick={() => { setHistoryOpen((open) => !open); setSettingsOpen(false); }} aria-pressed={historyOpen} title={t('Histórico de conversas')} aria-label={t('Histórico de conversas')} className={`rounded-lg p-2 transition ${fullScreen ? 'md:hidden' : ''} ${historyOpen ? 'bg-amber-50 text-amber-700' : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900'}`}>
                <History className="h-4 w-4" />
              </button>
              <button type="button" onClick={() => { setSettingsOpen((open) => !open); setHistoryOpen(false); }} aria-pressed={settingsOpen} title={t('Configurações do assistente')} aria-label={t('Configurações do assistente')} className={`rounded-lg p-2 transition ${settingsOpen ? 'bg-amber-50 text-amber-700' : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900'}`}>
                <Settings2 className="h-4 w-4" />
              </button>
              <button type="button" onClick={() => setFullScreen((expanded) => !expanded)} aria-pressed={fullScreen} title={t(fullScreen ? 'Sair da tela cheia' : 'Expandir para tela cheia')} aria-label={t(fullScreen ? 'Sair da tela cheia' : 'Expandir para tela cheia')} className="rounded-lg p-2 text-slate-500 transition hover:bg-slate-100 hover:text-slate-900">
                {fullScreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
              </button>
              <button type="button" onClick={() => { setFullScreen(false); onToggle(); }} title={t('Fechar')} aria-label={t('Fechar')} className="rounded-lg p-2 text-slate-500 transition hover:bg-slate-100 hover:text-slate-900">
                <X className="h-4 w-4" />
              </button>
            </div>
          </header>

          <div className={`flex shrink-0 items-center justify-between gap-3 border-b px-4 py-2 ${fullScreen ? 'border-[#DCE3EB] bg-[#F8FAFC]' : 'border-[#E7ECF1] bg-[#F8FAFC]'}`}>
            <div className="flex min-w-0 items-center gap-2 text-xs font-medium text-slate-600">
              <Sparkles className="h-3.5 w-3.5 shrink-0 text-amber-600" />
              <span className="truncate text-slate-600">{t('Consulta operacional')}</span>
            </div>
          </div>

          {settingsOpen ? (
            <section className="flex-1 space-y-4 overflow-y-auto bg-white p-4" aria-label={t('Configurações do assistente')}>
              <div>
                <h3 className="text-sm font-bold text-slate-800">{t('Configurações do assistente')}</h3>
                <p className="mt-1 text-xs leading-5 text-slate-500">{t('Personalize o jeito como o assistente conversa com você.')}</p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="mb-2">
                  <p className="text-xs font-semibold text-slate-800">{t('Modo de personalidade')}</p>
                  <p className="mt-0.5 text-[11px] leading-4 text-slate-500">{t(personalityOptions.find((option) => option.value === personality)?.description || '')}</p>
                </div>
                <div role="group" aria-label={t('Modo de personalidade')} className="grid grid-cols-3 gap-1 rounded-xl bg-slate-200/70 p-1">
                  {personalityOptions.map(({ value, label, description, Icon }) => {
                    const selected = personality === value;
                    return (
                      <button
                        key={value}
                        type="button"
                        onClick={() => handlePersonalityChange(value)}
                        aria-pressed={selected}
                        title={t(description)}
                        className={`inline-flex min-w-0 items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-[11px] font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${selected ? 'bg-white text-slate-900 shadow-sm ring-1 ring-slate-200' : 'text-slate-500 hover:bg-white/70 hover:text-slate-800'}`}
                      >
                        <Icon className={`h-3.5 w-3.5 shrink-0 ${selected ? 'text-amber-600' : ''}`} aria-hidden="true" />
                        <span className="truncate">{t(label)}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="mb-2">
                  <p className="text-xs font-semibold text-slate-800">{t('Exibição das respostas')}</p>
                  <p className="mt-0.5 text-[11px] leading-4 text-slate-500">
                    {displayMode === 'realtime'
                      ? t('Ver o assistente escrevendo em tempo real (digitação dinâmica).')
                      : t('Exibir a resposta completa inteira de uma só vez.')}
                  </p>
                </div>
                <div role="group" aria-label={t('Exibição das respostas')} className="grid grid-cols-2 gap-1 rounded-xl bg-slate-200/70 p-1">
                  <button
                    type="button"
                    onClick={() => handleDisplayModeChange('realtime')}
                    aria-pressed={displayMode === 'realtime'}
                    className={`inline-flex min-w-0 items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-[11px] font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${displayMode === 'realtime' ? 'bg-white text-slate-900 shadow-sm ring-1 ring-slate-200' : 'text-slate-500 hover:bg-white/70 hover:text-slate-800'}`}
                  >
                    <Sparkles className={`h-3.5 w-3.5 shrink-0 ${displayMode === 'realtime' ? 'text-amber-600' : ''}`} aria-hidden="true" />
                    <span className="truncate">{t('Em tempo real')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDisplayModeChange('instant')}
                    aria-pressed={displayMode === 'instant'}
                    className={`inline-flex min-w-0 items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-[11px] font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${displayMode === 'instant' ? 'bg-white text-slate-900 shadow-sm ring-1 ring-slate-200' : 'text-slate-500 hover:bg-white/70 hover:text-slate-800'}`}
                  >
                    <Zap className={`h-3.5 w-3.5 shrink-0 ${displayMode === 'instant' ? 'text-amber-600' : ''}`} aria-hidden="true" />
                    <span className="truncate">{t('Resposta completa')}</span>
                  </button>
                </div>
              </div>
              <p className="rounded-lg border border-[#E7ECF1] px-3 py-2 text-[11px] leading-4 text-slate-500">{t('A preferência é salva para seu usuário neste navegador.')}</p>
            </section>
          ) : historyOpen ? (
            <div className="flex-1 space-y-3 overflow-y-auto bg-white p-4" aria-label={t('Histórico de conversas')}>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-sm font-bold text-slate-800">{t('Histórico de conversas')}</h3>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    {api.isLocalPreviewSession()
                      ? t('Conversas salvas neste navegador')
                      : t('Histórico sincronizado na sua conta (até 90 dias)')}
                  </p>
                </div>
                <button type="button" onClick={startNewConversation} disabled={loading} className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-amber-400 px-2.5 py-2 text-[11px] font-semibold text-slate-950 transition hover:bg-amber-300 disabled:opacity-50">
                  <MessageSquarePlus className="h-3.5 w-3.5" />{t('Nova conversa')}
                </button>
              </div>
              {conversations.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 px-4 py-8 text-center text-xs text-slate-500">{t('Nenhuma conversa salva ainda')}</div>
              ) : (
                <div className="space-y-2">
                  {conversations.map((conversation) => (
                    <div key={conversation.id} className={`flex items-center gap-2 rounded-xl border p-2 ${conversation.id === activeConversationId ? 'border-amber-300 bg-amber-50/60' : 'border-slate-200 bg-white'}`}>
                      <button type="button" onClick={() => openConversation(conversation)} aria-current={conversation.id === activeConversationId ? 'true' : undefined} className="min-w-0 flex-1 rounded-lg px-2 py-1.5 text-left hover:bg-white/80">
                        <span className="block truncate text-xs font-semibold text-slate-800">{conversation.title}</span>
                        <span className="mt-1 block text-[10px] text-slate-500">{new Date(conversation.updatedAt).toLocaleString(getIntlLocale(), { dateStyle: 'short', timeStyle: 'short' })} · {conversation.messages.length} {t('mensagens')}</span>
                      </button>
                      <button type="button" onClick={() => deleteConversation(conversation.id)} disabled={loading} title={t('Excluir conversa')} aria-label={`${t('Excluir conversa')}: ${conversation.title}`} className="rounded-lg p-2 text-slate-400 transition hover:bg-rose-50 hover:text-rose-700 disabled:opacity-40">
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
          <div className={`flex-1 space-y-4 overflow-y-auto p-4 ${fullScreen ? 'bg-[#F1F4F7]' : 'bg-white'}`} aria-live="polite">
            {messages.map((message) => (
              <article key={message.id} className={`flex gap-2.5 ${fullScreen ? 'mx-auto w-full max-w-4xl' : ''} ${message.sender === 'user' ? 'justify-end' : 'justify-start'}`}>
                {message.sender === 'assistant' && (
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-900 ring-1 ring-amber-300">
                    <img src="/assets/flash-symbol.png" alt="" aria-hidden="true" className="h-4 w-4 object-contain" />
                  </div>
                )}
                <div className={`flex min-w-0 max-w-[88%] flex-col space-y-1.5 ${message.sender === 'user' ? 'items-end text-right' : 'items-start'}`}>
                  <div className={`w-fit max-w-full rounded-2xl px-3.5 py-2.5 text-[13px] shadow-sm ${message.sender === 'user'
                    ? 'rounded-tr-sm bg-amber-400 text-slate-950'
                    : message.error
                      ? 'rounded-tl-sm border border-rose-200 bg-rose-50 text-rose-900'
                      : 'rounded-tl-sm border border-[#E7ECF1] bg-white text-[#263548]'}`}>
                    <div className="space-y-1.5 text-left">
                      {message.forwardedFrom && (
                        <div className="rounded-lg border-l-2 border-slate-900/45 bg-black/10 px-2.5 py-1.5 text-xs">
                          <p className="flex items-center gap-1 text-[10px] font-bold text-slate-900/80">
                            <Forward size={11} aria-hidden="true" />
                            <span>{t('Encaminhada de')} {message.forwardedFrom.authorName}</span>
                          </p>
                          {message.forwardedFrom.body && (
                            <p className="mt-0.5 line-clamp-2 whitespace-pre-wrap break-words text-[11px] font-normal text-slate-900/85">
                              {message.forwardedFrom.body}
                            </p>
                          )}
                        </div>
                      )}
                      {message.imageUrls && message.imageUrls.length > 0 ? (
                        <div className={`grid gap-1.5 pb-1 ${message.imageUrls.length > 1 ? 'grid-cols-2' : 'grid-cols-1'}`}>
                          {message.imageUrls.map((imgUrl, idx) => (
                            <button
                              key={`${message.id}-img-${idx}`}
                              type="button"
                              onClick={() => setEnlargedImageUrl(imgUrl)}
                              title={t('Ampliar imagem')}
                              className="group relative overflow-hidden rounded-xl border border-black/10 bg-black/5 text-left transition hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
                            >
                              <img
                                src={imgUrl}
                                alt={`${t('Imagem')} ${idx + 1}`}
                                className="max-h-48 w-full object-cover"
                              />
                            </button>
                          ))}
                        </div>
                      ) : message.imageCount && message.imageCount > 0 ? (
                        <div className="inline-flex items-center gap-1.5 rounded-lg bg-black/10 px-2 py-1 text-[11px] font-semibold">
                          <ImageIcon size={13} />
                          <span>
                            {message.imageCount === 1
                              ? t('1 imagem enviada nesta mensagem')
                              : `${message.imageCount} ${t('imagens enviadas nesta mensagem')}`}
                          </span>
                        </div>
                      ) : null}
                      {renderMessageText(message.text)}
                      {message.audioUrl && <audio controls preload="metadata" src={message.audioUrl} className="mt-2 max-w-full" />}
                      {streamingMessageId === message.id && (
                        <span className="inline-block h-3.5 w-1.5 ml-0.5 rounded-[1px] bg-amber-500 animate-pulse align-middle" aria-hidden="true" />
                      )}
                    </div>
                  </div>
                  {message.mode === 'gemini' && (
                    <span className="inline-flex items-center gap-1 rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                      ⚡ {t('Assistente Flash')}
                    </span>
                  )}
                  {message.actions && message.actions.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {message.actions.map((action, index) => (
                        <button key={`${message.id}-${index}`} type="button" onClick={() => handleActionClick(action.target)} className="inline-flex items-center gap-1.5 rounded-lg border border-[#DCE3EB] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 transition hover:border-amber-400 hover:bg-amber-50 hover:text-slate-950">
                          <span>{action.label}</span><ArrowRight className="h-3 w-3" />
                        </button>
                      ))}
                    </div>
                  )}
                  <time className={`block text-[10px] text-slate-400 ${message.sender === 'user' ? 'text-right' : 'text-left'}`}>{message.timestamp}</time>
                </div>
              </article>
            ))}

            {messages.length === 1 && !loading && (
              <div className="space-y-2 pl-10">
                <p className="text-[11px] font-semibold text-slate-500">{t('Sugestões')}</p>
                <div className="flex flex-wrap gap-2">
                  {quickQuestions.map((question) => (
                    <button key={question.label} type="button" onClick={() => void handleSendMessage(t(question.prompt))} className="rounded-full border border-[#DCE3EB] bg-white px-3 py-1.5 text-[11px] font-medium text-slate-600 transition hover:border-amber-400 hover:bg-amber-50 hover:text-slate-900">
                      {t(question.label)}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {loading && showAssistantActivity && (
              <div className="flex items-center gap-2 pl-10 text-xs text-slate-500" role="status" aria-live="polite">
                <span className="flex items-center gap-1" aria-hidden="true">
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-amber-500 [animation-delay:-0.24s]" />
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-amber-500 [animation-delay:-0.12s]" />
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-amber-500" />
                </span>
                <span className="text-[12px] font-medium text-slate-600">{assistantActivity}</span>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>
          )}

          {!historyOpen && !settingsOpen && <footer className={`shrink-0 border-t p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] ${fullScreen ? 'border-[#DCE3EB] bg-[#F1F4F7] px-4 py-4' : 'border-[#E7ECF1] bg-[#F1F4F7]'}`}>
            {speechSupported && isListening && (
              <div className="mb-2 text-center text-xs font-medium text-amber-700 animate-pulse" aria-live="polite">
                {t('Ouvindo... Fale agora sua pergunta operacional')}
              </div>
            )}
            <form onSubmit={(event) => { event.preventDefault(); void handleSendMessage(); }} className={`mx-auto flex w-full flex-col gap-2 ${fullScreen ? 'max-w-4xl' : ''}`}>
              {imageAttachError && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs text-rose-700">
                  <span>{imageAttachError}</span>
                  <button
                    type="button"
                    onClick={() => setImageAttachError('')}
                    aria-label={t('Fechar')}
                    className="rounded p-0.5 hover:bg-rose-100"
                  >
                    <X size={13} />
                  </button>
                </div>
              )}

              {pendingImages.length > 0 && (
                <div
                  data-assistant-image-strip
                  className="flex items-center gap-2 overflow-x-auto pb-1"
                >
                  {pendingImages.map((item, idx) => (
                    <div
                      key={item.id}
                      className="group relative h-14 w-14 shrink-0 overflow-hidden rounded-xl border border-[#DCE3EB] bg-white shadow-xs"
                    >
                      <img
                        src={item.previewUrl}
                        alt={`${t('Imagem')} ${idx + 1}`}
                        className="h-full w-full object-cover"
                      />
                      <button
                        type="button"
                        onClick={() => setEditingImagesOpen(true)}
                        disabled={loading}
                        title={t('Pré-visualizar e editar imagem antes de enviar')}
                        aria-label={t('Pré-visualizar e editar imagem antes de enviar')}
                        className="absolute bottom-1 left-1 flex h-5 w-5 items-center justify-center rounded-md bg-slate-900/75 text-white transition hover:bg-slate-900"
                      >
                        <PenLine size={10} />
                      </button>
                      <button
                        type="button"
                        onClick={() => removePendingImage(item.id)}
                        disabled={loading}
                        title={t('Remover imagem')}
                        aria-label={t('Remover imagem')}
                        className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-slate-900/80 text-white transition hover:bg-rose-600"
                      >
                        <X size={10} />
                      </button>
                    </div>
                  ))}
                  {pendingImages.length < MAX_ASSISTANT_IMAGES && (
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={loading}
                      title={t('Adicionar mais imagens')}
                      aria-label={t('Adicionar mais imagens')}
                      className="flex h-14 w-12 shrink-0 flex-col items-center justify-center gap-0.5 rounded-xl border border-dashed border-[#B8C4D4] text-slate-500 transition hover:border-amber-500 hover:text-amber-700"
                    >
                      <Plus size={15} />
                      <span className="text-[10px] font-semibold">
                        {pendingImages.length}/{MAX_ASSISTANT_IMAGES}
                      </span>
                    </button>
                  )}
                </div>
              )}

              <div
                data-chat-composer-pill
                className="flex min-h-12 w-full items-end gap-1 rounded-[24px] border border-[#D0D5DC] bg-white px-2 py-1 shadow-sm transition-colors focus-within:border-[#B8891F] focus-within:ring-2 focus-within:ring-amber-400/20"
              >
                <EmojiPicker
                  buttonClassName="!border-transparent !bg-transparent hover:!border-transparent hover:!bg-[#F1F4F7]"
                  onSelect={emoji => setInputValue(value => `${value}${emoji}`.slice(0, 4000))}
                />
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  multiple
                  className="hidden"
                  onChange={(event) => {
                    const picked = Array.from(event.target.files || []);
                    event.target.value = '';
                    if (picked.length) void appendImageFiles(picked);
                  }}
                />
                <button
                  type="button"
                  disabled={loading || pendingImages.length >= MAX_ASSISTANT_IMAGES}
                  onClick={() => fileInputRef.current?.click()}
                  title={t('Anexar imagem para leitura (ou Ctrl+V)')}
                  aria-label={t('Anexar imagem para leitura')}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-[#F1F4F7] hover:text-[#263548] disabled:opacity-40"
                >
                  <ImagePlus size={18} />
                </button>
                {speechSupported && (
                  <button
                    type="button"
                    onClick={toggleListening}
                    disabled={loading}
                    aria-pressed={isListening}
                    title={t(isListening ? 'Parar ditado' : 'Ditar texto por voz')}
                    aria-label={t(isListening ? 'Parar ditado' : 'Ditar texto por voz')}
                    className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-colors ${
                      isListening
                        ? 'bg-rose-100 text-rose-700 animate-pulse'
                        : 'text-slate-500 hover:bg-[#F1F4F7] hover:text-[#263548]'
                    }`}
                  >
                    <AudioLines size={17} />
                  </button>
                )}
                <textarea
                  ref={inputRef}
                  value={inputValue}
                  onChange={(event) => setInputValue(event.target.value)}
                  onPaste={handleComposerPaste}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      void handleSendMessage();
                    }
                  }}
                  onFocus={() => {
                    setTimeout(() => {
                      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
                    }, 180);
                  }}
                  maxLength={4000}
                  rows={1}
                  disabled={loading}
                  placeholder={pendingImages.length > 0 ? t('Pergunte sobre a imagem anexada…') : t('Digite uma mensagem')}
                  aria-label={t('Digite uma mensagem')}
                  className="min-h-10 max-h-[150px] min-w-0 flex-1 resize-none border-0 bg-transparent px-1 py-2.5 text-sm leading-5 text-[#263548] outline-none placeholder:text-slate-500 focus:ring-0 disabled:opacity-50"
                />
                {inputValue.trim() || pendingImages.length > 0 ? (
                  <button
                    type="submit"
                    disabled={loading}
                    title={loading ? t('Enviando mensagem…') : t('Enviar mensagem')}
                    aria-label={loading ? t('Enviando mensagem') : t('Enviar mensagem')}
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#FFAA00] text-[#151C25] transition-colors hover:bg-amber-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 disabled:opacity-50"
                  >
                    <SendPlaneIcon size={18} />
                  </button>
                ) : (
                  <AudioRecorderButton
                    onRecorded={async (audio) => {
                      await handleSendMessage(undefined, audio);
                    }}
                    disabled={loading}
                    label={t('Gravar áudio')}
                    buttonClassName="!border-transparent !bg-transparent hover:!border-transparent hover:!bg-[#F1F4F7]"
                  />
                )}
              </div>
            </form>
            <p className="mt-2 text-center text-[10px] text-slate-400">{t('Confira informações críticas na tela de origem antes de agir.')}</p>
          </footer>}
          </div>

          <PreSendImageModal
            contained={fullScreen}
            open={editingImagesOpen && pendingImages.length > 0}
            files={pendingImages.map((item) => item.file)}
            initialCaption={inputValue}
            recipientLabel="Assistente Flash"
            onClose={() => setEditingImagesOpen(false)}
            onSend={handleSendPreparedEditorImages}
          />

          {enlargedImageUrl && (
            <div
              role="dialog"
              aria-modal="true"
              aria-label={t('Visualizador de imagens')}
              onMouseDown={(e) => {
                if (e.target === e.currentTarget) setEnlargedImageUrl(null);
              }}
              className="fixed inset-0 z-[95] flex items-center justify-center bg-black/85 p-4"
            >
              <button
                type="button"
                onClick={() => setEnlargedImageUrl(null)}
                title={t('Fechar')}
                aria-label={t('Fechar')}
                className="absolute right-4 top-4 flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-white transition hover:bg-white/25"
              >
                <X size={20} />
              </button>
              <img
                src={enlargedImageUrl}
                alt={t('Imagem')}
                className="max-h-[88vh] max-w-[92vw] rounded-xl object-contain shadow-2xl"
              />
            </div>
          )}
        </motion.section>
      </>
    )}
  </AnimatePresence>
</>
  );
};

