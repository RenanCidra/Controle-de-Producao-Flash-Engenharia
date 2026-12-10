import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowLeft,
  ArrowRight,
  AudioLines,
  Briefcase,
  Coffee,
  Forward,
  History,
  Image as ImageIcon,
  ImagePlus,
  MessageSquarePlus,
  MoreVertical,
  PenLine,
  Plus,
  RotateCcw,
  Settings2,
  Sparkles,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { api, type AuthUser } from '../../api.ts';
import { getAppLanguage, getIntlLocale, translateText } from '../../i18n/index.ts';
import { AudioRecorderButton } from '../../components/AudioRecorderButton.tsx';
import { EmojiPicker } from '../../components/EmojiPicker.tsx';
import { PreSendImageModal, type PreparedImageUpload } from '../../components/PreSendImageModal.tsx';
import { SendPlaneIcon } from '../../components/SendPlaneIcon.tsx';
import { groupMessagesByDay } from '../../lib/chat-dates.ts';
import { extractClipboardImageFiles, normalizeImageFilesForUpload } from '../../lib/image-editor.ts';
import { useAutoResizeTextarea } from '../../lib/use-auto-resize-textarea.ts';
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
} from '../../lib/copilot-conversations.ts';

export type { PersonalityMode, TypingDisplayMode };

export interface AssistantForwardPayload {
  id: string;
  authorName: string;
  body: string;
  createdAt?: string;
  hasImage?: boolean;
  hasAudio?: boolean;
  imageFiles?: File[];
  imageLoading?: boolean;
  imageError?: boolean;
}

type AssistantMessage = SharedAssistantMessage;

interface PendingAssistantImage {
  id: string;
  file: File;
  previewUrl: string;
  forwardId?: string;
}

const MAX_ASSISTANT_IMAGES = 4;

type AssistantConversation = SharedAssistantConversation;

interface AssistantDirectChatProps {
  currentUser: AuthUser | null;
  initialPrompt?: string;
  onInitialPromptHandled?: () => void;
  initialForward?: AssistantForwardPayload | null;
  onInitialForwardHandled?: () => void;
  onNavigate?: (tab: string, options?: { op?: string; subTab?: string }) => void;
  onBackMobile: () => void;
}

const t = (text: string) => translateText(text);
const currentTime = () => formatMessageTime();
const LEAVE_COMMUNICATIONS_CONFIRM_KEY = (uid?: string) => `nexus_communications_leave_confirm_${uid || 'guest'}`;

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
          <span className="select-none text-amber-600 font-bold">{bullet ? '•' : `${trimmed.match(/^\d+/)?.[0]}.`}</span>
          <span>{renderInline((bullet || ordered)![1], index)}</span>
        </p>
      );
    }
    const heading = trimmed.replace(/^#{1,3}\s+/, '');
    return <p key={`line-${index}`} className="leading-5">{renderInline(heading, index)}</p>;
  });
}

export const AssistantDirectChat: React.FC<AssistantDirectChatProps> = ({
  currentUser,
  initialPrompt,
  onInitialPromptHandled,
  initialForward,
  onInitialForwardHandled,
  onNavigate,
  onBackMobile,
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

  const syncInstanceIdRef = useRef(`direct-${Math.random().toString(36).slice(2, 9)}`);
  const [conversations, setConversations] = useState<AssistantConversation[]>(() =>
    loadLocalConversations(currentUser?.uid, currentUser?.name, personality),
  );
  const [activeConversationId, setActiveConversationId] = useState(() => conversations[0]?.id || '');
  const [messages, setMessages] = useState<AssistantMessage[]>(() => conversations[0]?.messages || [makeWelcome(currentUser?.name, personality)]);
  const activeConversationIdRef = useRef(activeConversationId);
  activeConversationIdRef.current = activeConversationId;
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const loadingRef = useRef(false);
  const [streamingMessageId, setStreamingMessageId] = useState<string | null>(null);
  const streamingAbortRef = useRef<(() => void) | null>(null);

  const [menuOpen, setMenuOpen] = useState(false);
  const [activeSidePanel, setActiveSidePanel] = useState<'history' | 'settings' | null>(null);
  const [inputValue, setInputValue] = useState('');
  const [loading, setLoading] = useState(false);
  const [showAssistantActivity, setShowAssistantActivity] = useState(false);
  const [assistantActivity, setAssistantActivity] = useState(t('Assistente Flash digitando…'));
  const [pendingAction, setPendingAction] = useState<{ target: string; label: string } | null>(null);
  const [dontShowAgain, setDontShowAgain] = useState(false);

  useEffect(() => {
    if (!pendingAction) return;
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPendingAction(null);
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [pendingAction]);

  const [forwardedMessage, setForwardedMessage] = useState<AssistantForwardPayload | null>(null);
  const handledForwardIdRef = useRef<string | null>(null);
  const attachedForwardImageIdRef = useRef<string | null>(null);
  const [pendingImages, setPendingImages] = useState<PendingAssistantImage[]>([]);
  const [imageAttachError, setImageAttachError] = useState('');
  const [editingImagesOpen, setEditingImagesOpen] = useState(false);
  const [enlargedImageUrl, setEnlargedImageUrl] = useState<string | null>(null);
  const pendingImagesRef = useRef<PendingAssistantImage[]>([]);
  pendingImagesRef.current = pendingImages;
  const sentBlobUrlsRef = useRef<string[]>([]);

  useEffect(() => {
    if (!enlargedImageUrl) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setEnlargedImageUrl(null);
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [enlargedImageUrl]);

  useEffect(() => {
    return () => {
      pendingImagesRef.current.forEach((item) => URL.revokeObjectURL(item.previewUrl));
      sentBlobUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    };
  }, []);

  const activityTimerRef = useRef<number | null>(null);
  const activityVisibilityTimerRef = useRef<number | null>(null);
  const [isListening, setIsListening] = useState(false);
  const [speechSupported, setSpeechSupported] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const speechRecognitionRef = useRef<any>(null);

  useEffect(() => {
    if (activeConversationId) {
      setConversations((prev) =>
        prev.map((c) => {
          if (c.id !== activeConversationId) return c;
          const derivedTitle = messages.find((m) => m.sender === 'user')?.text.trim().slice(0, 64)
            || (messages.some((m) => m.forwardedFrom) ? t('Mensagem encaminhada') : c.title);
          return { ...c, title: derivedTitle, messages };
        }),
      );
    }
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
        // Keep local cache usable if offline.
      });

    return () => {
      cancelled = true;
    };
  }, [currentUser?.uid]);

  useAutoResizeTextarea(inputRef, inputValue, 168);

  useEffect(() => {
    if (!initialPrompt) return;
    setInputValue(initialPrompt.slice(0, 2000));
    requestAnimationFrame(() => inputRef.current?.focus());
    onInitialPromptHandled?.();
  }, [initialPrompt, onInitialPromptHandled]);

  useEffect(() => {
    if (!initialForward) return;
    const isNewForward = handledForwardIdRef.current !== initialForward.id;
    if (isNewForward) {
      handledForwardIdRef.current = initialForward.id;
      attachedForwardImageIdRef.current = null;
      setImageAttachError('');
      setForwardedMessage(initialForward);
      requestAnimationFrame(() => inputRef.current?.focus());
    } else {
      setForwardedMessage((prev) =>
        prev && prev.id === initialForward.id
          ? {
              ...prev,
              imageLoading: initialForward.imageLoading,
              imageError: initialForward.imageError,
              imageFiles: initialForward.imageFiles ?? prev.imageFiles,
            }
          : prev,
      );
    }

    if (initialForward.imageFiles?.length && attachedForwardImageIdRef.current !== initialForward.id) {
      attachedForwardImageIdRef.current = initialForward.id;
      void appendImageFiles(initialForward.imageFiles, initialForward.id);
    }

    if (!initialForward.imageLoading) {
      onInitialForwardHandled?.();
    }
  }, [initialForward, onInitialForwardHandled]);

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
      if (transcript) setInputValue((prev) => `${prev}${prev ? ' ' : ''}${transcript}`.slice(0, 2000));
      setIsListening(false);
    };
    recognition.onerror = () => setIsListening(false);
    recognition.onend = () => setIsListening(false);
    speechRecognitionRef.current = recognition;
    return () => {
      try { recognition.stop(); } catch {}
      speechRecognitionRef.current = null;
    };
  }, []);

  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    if (menuOpen) {
      document.addEventListener('mousedown', handleOutsideClick);
      return () => document.removeEventListener('mousedown', handleOutsideClick);
    }
  }, [menuOpen]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, loading, showAssistantActivity]);

  const handlePersonalityChange = (mode: PersonalityMode) => {
    setPersonality(mode);
    if (typeof window !== 'undefined') {
      try { localStorage.setItem(personalityStorageKey(currentUser?.uid), mode); } catch {}
    }
  };

  const handleDisplayModeChange = (mode: TypingDisplayMode) => {
    setDisplayMode(mode);
    if (typeof window !== 'undefined') {
      try { localStorage.setItem(displayModeStorageKey(currentUser?.uid), mode); } catch {}
    }
  };

  const toggleListening = () => {
    const recognition = speechRecognitionRef.current;
    if (!recognition) return;
    if (isListening) {
      try { recognition.stop(); } catch {}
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

  const appendImageFiles = async (rawFiles: File[], forwardId?: string) => {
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
    setPendingImages((prev) => {
      const base = forwardId ? prev.filter((item) => item.forwardId !== forwardId) : prev;
      if (forwardId) {
        prev.filter((item) => item.forwardId === forwardId).forEach((item) => URL.revokeObjectURL(item.previewUrl));
      }
      const remaining = Math.max(0, MAX_ASSISTANT_IMAGES - base.length);
      if (remaining === 0) {
        setImageAttachError(t('Limite de 4 imagens por envio atingido.'));
        return base;
      }
      if (normalized.length > remaining) {
        setImageAttachError(t('Limite de 4 imagens por envio atingido.'));
      }
      const additions = normalized.slice(0, remaining).map((file, idx) => ({
        id: `img-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        file,
        previewUrl: URL.createObjectURL(file),
        forwardId,
      }));
      return [...base, ...additions];
    });
  };

  const removePendingImage = (imageId: string) => {
    setImageAttachError('');
    setPendingImages((prev) => {
      const target = prev.find((item) => item.id === imageId);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((item) => item.id !== imageId);
    });
  };

  const dismissForwardedMessage = () => {
    const activeId = forwardedMessage?.id;
    setForwardedMessage(null);
    if (activeId) {
      setPendingImages((prev) => {
        prev.filter((item) => item.forwardId === activeId).forEach((item) => URL.revokeObjectURL(item.previewUrl));
        return prev.filter((item) => item.forwardId !== activeId);
      });
    }
  };

  const handleComposerPaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = extractClipboardImageFiles(event.clipboardData);
    if (!pasted.length) return;
    event.preventDefault();
    void appendImageFiles(pasted);
  };

  const canHandleWindowPaste = !activeSidePanel && !pendingAction && !editingImagesOpen && !enlargedImageUrl && !loading;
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
    const activeForward = !suggestedText && !audioBlob ? forwardedMessage : null;
    if (activeForward?.imageLoading || loading) return;
    const text = (suggestedText ?? inputValue).trim();
    if (!text && !audioBlob && imagesToSend.length === 0 && !activeForward) return;

    if (streamingAbortRef.current) {
      streamingAbortRef.current();
      streamingAbortRef.current = null;
    }

    const history = messages
      .filter((item) => item.id !== 'welcome' && !item.error)
      .slice(-10)
      .map((item) => ({
        role: item.sender === 'user' ? ('user' as const) : ('model' as const),
        text: item.text || (item.forwardedFrom ? `[Encaminhada de ${item.forwardedFrom.authorName}: ${item.forwardedFrom.body || 'imagem'}]` : ''),
      }))
      .filter((item) => item.text.trim().length > 0);

    const rawForwardedBody = activeForward?.body?.trim() || '';
    const isPlaceholderImageCaption = Boolean(
      activeForward?.hasImage && (rawForwardedBody === 'Imagem anexada' || rawForwardedBody === 'Print anexado'),
    );
    const cleanedForwardSnippet = isPlaceholderImageCaption ? '' : rawForwardedBody;

    let promptForApi = text;
    if (activeForward) {
      const contextParts = [
        `[Mensagem encaminhada da Central de Comunicação — enviada por ${activeForward.authorName}`,
        activeForward.hasAudio
          ? 'tipo: mensagem de áudio'
          : cleanedForwardSnippet
            ? `conteúdo original: "${cleanedForwardSnippet}"`
            : activeForward.hasImage
              ? 'com imagem anexa'
              : '',
      ].filter(Boolean);
      const forwardHeader = `${contextParts.join(' | ')}]`;
      promptForApi = text
        ? `${forwardHeader}\n\nPergunta do usuário: ${text}`
        : `${forwardHeader}\n\nAnalise esta mensagem encaminhada${imagesToSend.length > 0 ? ' e a imagem anexa' : ''}.`;
    }

    const bubbleImageUrls = imagesToSend.map((file) => {
      const url = URL.createObjectURL(file);
      sentBlobUrlsRef.current.push(url);
      return url;
    });

    const nowIso = new Date().toISOString();
    const userMessage: AssistantMessage = {
      id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      sender: 'user',
      text: text || (activeForward ? '' : imagesToSend.length > 0 ? t('Imagem enviada para análise') : t('Mensagem de áudio')),
      timestamp: currentTime(),
      createdAt: nowIso,
      forwardedFrom: activeForward
        ? {
            authorName: activeForward.authorName,
            body: activeForward.hasAudio ? t('Mensagem de áudio') : cleanedForwardSnippet || undefined,
            hasAudio: activeForward.hasAudio,
          }
        : undefined,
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
    if (activeForward) setForwardedMessage(null);
    if (!overrideImages && pendingImages.length > 0) {
      pendingImages.forEach((item) => URL.revokeObjectURL(item.previewUrl));
      setPendingImages([]);
    }

    const activityStages = getAssistantActivityStages(promptForApi || text, Boolean(audioBlob), imagesToSend.length);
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

    const persistTurn = async (assistantMessage: AssistantMessage) => {
      const updatedTimestamp = assistantMessage.createdAt || new Date().toISOString();
      const updatedTitle = nextWithUser.find((m) => m.sender === 'user')?.text.trim().slice(0, 64)
        || (nextWithUser.some((m) => m.forwardedFrom) ? t('Mensagem encaminhada') : t('Nova conversa'));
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
          // Non-blocking: local state/cache remains intact.
        }
      }
    };

    try {
      const assistantMessageId = `assistant-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      let response: { reply: string; mode: 'gemini' | 'data_fallback'; actions?: Array<{ type: string; target: string; label: string }> };
      if (imagesToSend.length > 0) {
        response = await api.sendCopilotVision(imagesToSend, promptForApi, history, getAppLanguage(), personality);
      } else if (!audioBlob) {
        response = await api.sendCopilotMessage(promptForApi, history, getAppLanguage(), personality);
      } else {
        response = await api.sendCopilotAudio(audioBlob, history, getAppLanguage(), personality);
      }
      const assistantMessage: AssistantMessage = {
        id: assistantMessageId,
        sender: 'assistant',
        text: response.reply,
        timestamp: currentTime(),
        createdAt: new Date().toISOString(),
        mode: response.mode,
        actions: response.actions,
      };
      setMessages((prev) => [...prev, assistantMessage]);
      setLoading(false);
      loadingRef.current = false;
      void persistTurn(assistantMessage);
    } catch (err: any) {
      const errorMessage: AssistantMessage = {
        id: `assistant-error-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        sender: 'assistant',
        text: err?.message || t('Não foi possível consultar o assistente agora. Verifique a conexão e tente novamente.'),
        timestamp: currentTime(),
        createdAt: new Date().toISOString(),
        error: true,
      };
      setMessages((prev) => [...prev, errorMessage]);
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

  const executeNavigation = (target: string) => {
    if (!onNavigate) return;
    const [tab, queryString] = target.split('?');
    const validTabs = new Set(['dashboard', 'traceability', 'occurrences', 'inventory', 'production-lines', 'production-orders', 'settings', 'home']);
    if (!validTabs.has(tab)) return;
    const params = new URLSearchParams(queryString || '');
    onNavigate(tab, { op: params.get('op') || undefined, subTab: params.get('sub') || undefined });
  };

  const handleActionClick = (target: string, label: string) => {
    if (!onNavigate) return;
    const dismissed = typeof window !== 'undefined' && localStorage.getItem(LEAVE_COMMUNICATIONS_CONFIRM_KEY(currentUser?.uid)) === 'true';
    if (dismissed) {
      executeNavigation(target);
      return;
    }
    setDontShowAgain(false);
    setPendingAction({ target, label });
  };

  const handleConfirmNavigation = () => {
    if (!pendingAction) return;
    if (dontShowAgain && typeof window !== 'undefined') {
      try {
        localStorage.setItem(LEAVE_COMMUNICATIONS_CONFIRM_KEY(currentUser?.uid), 'true');
      } catch {
        // Storage unavailable
      }
    }
    const target = pendingAction.target;
    setPendingAction(null);
    executeNavigation(target);
  };

  const startNewConversation = () => {
    const conv = createConversation(currentUser?.name, personality);
    const nextList = [conv, ...conversations].slice(0, MAX_SAVED_CONVERSATIONS);
    setConversations(nextList);
    setActiveConversationId(conv.id);
    setMessages(conv.messages);
    setActiveSidePanel(null);
    setMenuOpen(false);
    setInputValue('');
    dismissForwardedMessage();
    broadcastCopilotSync(syncInstanceIdRef.current, nextList);
  };

  const openConversation = (conv: AssistantConversation) => {
    setActiveConversationId(conv.id);
    setMessages(conv.messages);
    setActiveSidePanel(null);
    setMenuOpen(false);
  };

  const deleteConversation = (id: string) => {
    const filtered = conversations.filter((c) => c.id !== id);
    const nextList = filtered.length ? filtered : [createConversation(currentUser?.name, personality)];
    setConversations(nextList);
    if (activeConversationId === id) {
      const next = nextList[0];
      setActiveConversationId(next.id);
      setMessages(next.messages);
    }
    broadcastCopilotSync(syncInstanceIdRef.current, nextList);
    if (!api.isLocalPreviewSession() && currentUser?.uid) {
      void api.deleteCopilotConversation(id).catch(() => undefined);
    }
  };

  const clearCurrentMessages = () => {
    const welcome = makeWelcome(currentUser?.name, personality);
    const targetConvId = activeConversationIdRef.current;
    const nowIso = new Date().toISOString();
    setMessages([welcome]);
    setConversations((prev) => {
      const nextList = prev.map((c) => (
        c.id === targetConvId ? { ...c, title: t('Nova conversa'), updatedAt: nowIso, messages: [welcome] } : c
      ));
      broadcastCopilotSync(syncInstanceIdRef.current, nextList);
      return nextList;
    });
    setMenuOpen(false);
    dismissForwardedMessage();
    if (!api.isLocalPreviewSession() && currentUser?.uid && targetConvId) {
      void api.clearCopilotConversation(targetConvId, toPersistedMessage(welcome)).catch(() => undefined);
    }
  };

  return (
    <div data-theme-assistant-chat className="relative flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-[#F1F4F7]">
      {/* Header do Contato: Assistente Flash */}
      <header className="relative z-20 flex min-h-[68px] shrink-0 items-center justify-between border-b border-[#DCE3EB] bg-white px-3.5 py-2.5 sm:px-5">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={onBackMobile}
            title={translateText('Voltar às conversas')}
            aria-label={translateText('Voltar às conversas')}
            className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-slate-800 md:hidden"
          >
            <ArrowLeft size={18} />
          </button>

          <div className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-slate-900 ring-2 ring-amber-400/90 shadow-sm">
            <img src="/assets/flash-symbol.png" alt="" className="h-6 w-6 object-contain" />
            <span
              className="absolute bottom-0 right-0 h-3 w-3 rounded-full bg-emerald-500 ring-2 ring-white"
              title={translateText('Online')}
            />
          </div>

          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-sm font-bold text-[#263548]">Assistente Flash</h2>
              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                IA
              </span>
            </div>
            <p className="flex items-center gap-1.5 truncate text-xs text-slate-500">
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-500" />
              <span>{translateText('PCP e Chão de Fábrica')}</span>
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">

          {/* Menu dos 3 Pontos */}
          <div ref={menuRef} className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen((prev) => !prev)}
              aria-label={translateText('Opções do contato')}
              title={translateText('Opções do contato')}
              className={`flex h-9 w-9 items-center justify-center rounded-lg border transition ${
                menuOpen ? 'border-amber-400 bg-amber-50 text-slate-800' : 'border-[#DCE3EB] bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              <MoreVertical size={18} />
            </button>

            {menuOpen && (
              <motion.div
                role="menu"
                initial={{ opacity: 0, y: -4, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -4, scale: 0.98 }}
                transition={{ duration: 0.12 }}
                className="absolute right-0 top-[calc(100%+8px)] z-50 w-60 overflow-hidden rounded-xl border border-[#DCE3EB] bg-white py-1.5 text-[#263548] shadow-xl"
              >
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    setActiveSidePanel('history');
                  }}
                  className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <History size={16} className="text-amber-600" />
                  <span>{t('Histórico de conversas')}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    setActiveSidePanel('settings');
                  }}
                  className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Settings2 size={16} className="text-slate-500" />
                  <span>{t('Configurações do chat')}</span>
                </button>

                <div className="my-1 border-t border-[#F1F4F7]" />

                <button
                  type="button"
                  onClick={startNewConversation}
                  className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <MessageSquarePlus size={16} className="text-slate-500" />
                  <span>{t('Nova conversa')}</span>
                </button>

                <button
                  type="button"
                  onClick={clearCurrentMessages}
                  className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-xs font-medium text-rose-600 hover:bg-rose-50"
                >
                  <RotateCcw size={16} className="text-rose-500" />
                  <span>{t('Limpar mensagens')}</span>
                </button>
              </motion.div>
            )}
          </div>
        </div>
      </header>

      {/* Área principal: Mensagens e Painel Lateral */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Lista de Mensagens */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-6" aria-live="polite">
            <div className="mx-auto max-w-4xl space-y-4">
              {groupMessagesByDay(messages, (message) => message.createdAt).map((dayGroup) => (
                <div key={dayGroup.dayKey} className="space-y-4">
                  {dayGroup.label && (
                    <div data-chat-date-pill className="pointer-events-none sticky top-1.5 z-[5] flex justify-center py-0.5">
                      <span className="rounded-lg border border-[#D4DCE6] bg-white/95 px-3 py-1 text-[11px] font-medium text-slate-600 shadow-xs backdrop-blur-xs">
                        {dayGroup.label}
                      </span>
                    </div>
                  )}
                  {dayGroup.items.map((message) => (
                    <article
                      key={message.id}
                      className={`flex gap-3 ${message.sender === 'user' ? 'justify-end' : 'justify-start'}`}
                    >
                      {message.sender === 'assistant' && (
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-900 ring-1 ring-amber-400/80 shadow-sm">
                          <img src="/assets/flash-symbol.png" alt="" aria-hidden="true" className="h-4 w-4 object-contain" />
                        </div>
                      )}

                      <div className={`flex min-w-0 max-w-[85%] flex-col space-y-1.5 ${message.sender === 'user' ? 'items-end text-right' : 'items-start'}`}>
                        <div
                          className={`w-fit max-w-full rounded-2xl px-4 py-3 text-[13px] shadow-sm leading-relaxed ${
                            message.sender === 'user'
                              ? 'rounded-tr-xs bg-amber-400 text-slate-950 font-medium'
                              : message.error
                                ? 'rounded-tl-xs border border-rose-200 bg-rose-50 text-rose-900'
                                : 'rounded-tl-xs border border-[#E7ECF1] bg-white text-[#263548]'
                          }`}
                        >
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
                                      className="max-h-56 w-full object-cover"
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
                            {message.text.trim().length > 0 && renderMessageText(message.text)}
                            {message.audioUrl && (
                              <audio controls preload="metadata" src={message.audioUrl} className="mt-2 max-w-full" />
                            )}
                            {streamingMessageId === message.id && (
                              <span
                                className="inline-block h-3.5 w-1.5 ml-0.5 rounded-[1px] bg-amber-500 animate-pulse align-middle"
                                aria-hidden="true"
                              />
                            )}
                          </div>
                        </div>

                        {message.mode === 'gemini' && (
                          <span className="inline-flex items-center gap-1 rounded bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800 border border-amber-200">
                            ⚡ {t('Assistente Flash')}
                          </span>
                        )}

                        {message.actions && message.actions.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {message.actions.map((action, idx) => (
                              <button
                                key={`${message.id}-${idx}`}
                                type="button"
                                onClick={() => handleActionClick(action.target, action.label)}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-[#DCE3EB] bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-xs transition hover:border-amber-400 hover:bg-amber-50 hover:text-slate-950"
                              >
                                <span>{action.label}</span>
                                <ArrowRight className="h-3.5 w-3.5 text-amber-600" />
                              </button>
                            ))}
                          </div>
                        )}

                        <time
                          className={`block text-[10px] text-slate-400 ${
                            message.sender === 'user' ? 'text-right' : 'text-left'
                          }`}
                        >
                          {message.timestamp}
                        </time>
                      </div>
                    </article>
                  ))}
                </div>
              ))}

              {/* Sugestões de Início de Conversa */}
              {messages.length === 1 && !loading && (
                <div className="space-y-2 pt-2 pl-11">
                  <p className="text-xs font-semibold text-slate-500">{t('Sugestões operacionais')}</p>
                  <div className="flex flex-wrap gap-2">
                    {quickQuestions.map((q) => (
                      <button
                        key={q.label}
                        type="button"
                        onClick={() => void handleSendMessage(t(q.prompt))}
                        className="rounded-full border border-[#DCE3EB] bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 shadow-xs transition hover:border-amber-400 hover:bg-amber-50 hover:text-slate-900"
                      >
                        {t(q.label)}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Indicador de Digitação / Atividade */}
              {loading && showAssistantActivity && (
                <div className="flex items-center gap-2.5 pl-11 text-xs text-slate-500" role="status" aria-live="polite">
                  <span className="flex items-center gap-1" aria-hidden="true">
                    <span className="h-2 w-2 animate-bounce rounded-full bg-amber-500 [animation-delay:-0.24s]" />
                    <span className="h-2 w-2 animate-bounce rounded-full bg-amber-500 [animation-delay:-0.12s]" />
                    <span className="h-2 w-2 animate-bounce rounded-full bg-amber-500" />
                  </span>
                  <span className="text-xs font-medium text-slate-600">{assistantActivity}</span>
                </div>
              )}

              <div ref={messagesEndRef} />
            </div>
          </div>

          {/* Compositor de Mensagens do Assistente */}
          <form
            data-chat-composer
            onSubmit={(e) => {
              e.preventDefault();
              void handleSendMessage();
            }}
            className="relative z-10 flex shrink-0 flex-col gap-2 border-t border-[#DCE3EB] bg-[#F1F4F7] p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:p-4"
          >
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

            {forwardedMessage && (() => {
              const rawBody = forwardedMessage.body.trim();
              const isPlaceholder = Boolean(
                forwardedMessage.hasImage && (rawBody === 'Imagem anexada' || rawBody === 'Print anexado'),
              );
              const previewText = forwardedMessage.hasAudio
                ? t('Mensagem de áudio')
                : isPlaceholder
                  ? t('Imagem encaminhada')
                  : rawBody || (forwardedMessage.hasImage ? t('Imagem encaminhada') : '');
              return (
                <div
                  data-assistant-forward-banner
                  className="flex items-start gap-2.5 rounded-xl border border-[#DCE3EB] border-l-4 border-l-[#FFAA00] bg-white px-3 py-2 shadow-xs"
                >
                  <Forward size={15} className="mt-0.5 shrink-0 text-[#B96A00]" aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[11px] font-bold text-[#916B19]">
                        {t('Encaminhada de')} {forwardedMessage.authorName}
                      </span>
                      {forwardedMessage.imageLoading && (
                        <span className="text-[10px] font-medium text-slate-500">
                          {t('Carregando imagem encaminhada…')}
                        </span>
                      )}
                      {forwardedMessage.imageError && (
                        <span className="text-[10px] font-medium text-rose-600">
                          {t('Não foi possível anexar a imagem encaminhada.')}
                        </span>
                      )}
                    </div>
                    {previewText && (
                      <p className="mt-0.5 line-clamp-2 whitespace-pre-wrap break-words text-xs text-slate-600">
                        {previewText}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={dismissForwardedMessage}
                    aria-label={t('Cancelar encaminhamento')}
                    title={t('Cancelar encaminhamento')}
                    className="rounded-lg p-1 text-slate-400 transition hover:bg-[#F1F4F7] hover:text-slate-700"
                  >
                    <X size={15} />
                  </button>
                </div>
              );
            })()}

            {pendingImages.length > 0 && (
              <div
                data-assistant-image-strip
                className="flex items-center gap-2 overflow-x-auto pb-1"
              >
                {pendingImages.map((item, idx) => (
                  <div
                    key={item.id}
                    className="group relative h-16 w-16 shrink-0 overflow-hidden rounded-xl border border-[#DCE3EB] bg-white shadow-xs"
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
                      <PenLine size={11} />
                    </button>
                    <button
                      type="button"
                      onClick={() => removePendingImage(item.id)}
                      disabled={loading}
                      title={t('Remover imagem')}
                      aria-label={t('Remover imagem')}
                      className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-slate-900/80 text-white transition hover:bg-rose-600"
                    >
                      <X size={11} />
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
                    className="flex h-16 w-14 shrink-0 flex-col items-center justify-center gap-0.5 rounded-xl border border-dashed border-[#B8C4D4] text-slate-500 transition hover:border-amber-500 hover:text-amber-700"
                  >
                    <Plus size={16} />
                    <span className="text-[10px] font-semibold">
                      {pendingImages.length}/{MAX_ASSISTANT_IMAGES}
                    </span>
                  </button>
                )}
              </div>
            )}

            {speechSupported && isListening && (
              <div className="text-center text-xs font-medium text-amber-700 animate-pulse">
                {t('Ouvindo... Fale agora sua pergunta operacional')}
              </div>
            )}

            <div
              data-chat-composer-pill
              className="flex min-h-12 w-full items-end gap-1 rounded-[24px] border border-[#D0D5DC] bg-white px-2 py-1 shadow-sm transition-colors focus-within:border-[#B8891F] focus-within:ring-2 focus-within:ring-amber-400/20"
            >
              <EmojiPicker
                buttonClassName="!border-transparent !bg-transparent hover:!border-transparent hover:!bg-[#F1F4F7]"
                onSelect={(emoji) => setInputValue((val) => `${val}${emoji}`.slice(0, 4000))}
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
                aria-label={t('Digite uma mensagem')}
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                onPaste={handleComposerPaste}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleSendMessage();
                  }
                }}
                maxLength={4000}
                rows={1}
                disabled={loading}
                placeholder={
                  forwardedMessage
                    ? t('Pergunte sobre a mensagem encaminhada…')
                    : pendingImages.length > 0
                      ? t('Pergunte sobre a imagem anexada…')
                      : t('Digite uma mensagem')
                }
                className="min-h-10 max-h-[168px] min-w-0 flex-1 resize-none border-0 bg-transparent px-1 py-2.5 text-sm leading-5 text-[#263548] outline-none placeholder:text-slate-500 focus:ring-0 disabled:opacity-50"
              />
              {inputValue.trim() || pendingImages.length > 0 || forwardedMessage ? (
                <button
                  type="submit"
                  disabled={loading || Boolean(forwardedMessage?.imageLoading)}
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
        </div>

        <PreSendImageModal
          contained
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
            className="fixed inset-0 z-[90] flex items-center justify-center bg-black/85 p-4"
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

        {/* Painel Lateral: Histórico ou Configurações */}
        <AnimatePresence>
          {activeSidePanel && (
            <motion.aside
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ duration: 0.22, ease: 'easeOut' }}
              className="absolute inset-y-0 right-0 z-40 flex w-[min(380px,94vw)] flex-col border-l border-[#DCE3EB] bg-white shadow-2xl"
            >
              <div className="flex h-16 shrink-0 items-center justify-between border-b border-[#E7ECF1] px-4">
                <div className="flex items-center gap-2">
                  {activeSidePanel === 'history' ? (
                    <>
                      <History size={18} className="text-amber-600" />
                      <h3 className="text-sm font-bold text-[#263548]">{t('Histórico de conversas')}</h3>
                    </>
                  ) : (
                    <>
                      <Settings2 size={18} className="text-amber-600" />
                      <h3 className="text-sm font-bold text-[#263548]">{t('Configurações do chat')}</h3>
                    </>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setActiveSidePanel(null)}
                  title={translateText('Fechar painel')}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto p-4">
                {activeSidePanel === 'history' ? (
                  <div className="space-y-3">
                    <button
                      type="button"
                      onClick={startNewConversation}
                      className="flex w-full items-center justify-center gap-2 rounded-xl bg-amber-400 px-3 py-2.5 text-xs font-bold text-slate-950 transition hover:bg-amber-300 shadow-xs"
                    >
                      <MessageSquarePlus size={16} />
                      <span>{t('Nova conversa')}</span>
                    </button>

                    <p className="pt-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      {t('Conversas anteriores')} ({conversations.length})
                    </p>

                    <div className="space-y-2">
                      {conversations.map((conv) => {
                        const isCurrent = conv.id === activeConversationId;
                        return (
                          <div
                            key={conv.id}
                            className={`flex items-center gap-2 rounded-xl border p-2.5 transition ${
                              isCurrent ? 'border-amber-300 bg-amber-50/70' : 'border-[#E7ECF1] bg-white hover:bg-slate-50'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => openConversation(conv)}
                              className="min-w-0 flex-1 text-left"
                            >
                              <span className="block truncate text-xs font-semibold text-slate-800">{conv.title}</span>
                              <span className="mt-0.5 block text-[10px] text-slate-500">
                                {new Date(conv.updatedAt).toLocaleString(getIntlLocale(), {
                                  dateStyle: 'short',
                                  timeStyle: 'short',
                                })}{' '}
                                · {conv.messages.length} {t('mensagens')}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => deleteConversation(conv.id)}
                              title={t('Excluir conversa')}
                              aria-label={`${t('Excluir conversa')}: ${conv.title}`}
                              className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 transition"
                            >
                              <Trash2 size={15} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div>
                      <p className="text-xs font-bold text-slate-800">{t('Modo de personalidade')}</p>
                      <p className="mt-0.5 text-[11px] leading-4 text-slate-500">
                        {t(personalityOptions.find((opt) => opt.value === personality)?.description || '')}
                      </p>
                      <div className="mt-2.5 grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1">
                        {personalityOptions.map(({ value, label, Icon }) => {
                          const isSel = personality === value;
                          return (
                            <button
                              key={value}
                              type="button"
                              onClick={() => handlePersonalityChange(value)}
                              className={`flex flex-col items-center justify-center gap-1 rounded-lg py-2 px-1 text-xs font-semibold transition ${
                                isSel ? 'bg-white text-slate-900 shadow-xs ring-1 ring-slate-200' : 'text-slate-500 hover:text-slate-800'
                              }`}
                            >
                              <Icon className={`h-4 w-4 ${isSel ? 'text-amber-600' : ''}`} />
                              <span>{t(label)}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="border-t border-[#F1F4F7] pt-3">
                      <p className="text-xs font-bold text-slate-800">{t('Exibição das respostas')}</p>
                      <p className="mt-0.5 text-[11px] leading-4 text-slate-500">
                        {displayMode === 'realtime'
                          ? t('Digitação dinâmica e progressiva.')
                          : t('Exibir resposta completa de uma vez.')}
                      </p>
                      <div className="mt-2.5 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
                        <button
                          type="button"
                          onClick={() => handleDisplayModeChange('realtime')}
                          className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition ${
                            displayMode === 'realtime'
                              ? 'bg-white text-slate-900 shadow-xs ring-1 ring-slate-200'
                              : 'text-slate-500 hover:text-slate-800'
                          }`}
                        >
                          <Sparkles className="h-3.5 w-3.5 text-amber-600" />
                          <span>{t('Em tempo real')}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDisplayModeChange('instant')}
                          className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition ${
                            displayMode === 'instant'
                              ? 'bg-white text-slate-900 shadow-xs ring-1 ring-slate-200'
                              : 'text-slate-500 hover:text-slate-800'
                          }`}
                        >
                          <Zap className="h-3.5 w-3.5 text-amber-600" />
                          <span>{t('Completa')}</span>
                        </button>
                      </div>
                    </div>

                    <p className="rounded-xl border border-[#E7ECF1] bg-[#F8FAFC] p-3 text-[11px] leading-relaxed text-slate-500">
                      {api.isLocalPreviewSession()
                        ? t('As configurações e histórico do Assistente Flash são salvos no seu usuário neste navegador.')
                        : t('Seu histórico do Assistente Flash fica sincronizado na sua conta por até 90 dias.')}
                    </p>
                  </div>
                )}
              </div>
            </motion.aside>
          )}
        </AnimatePresence>

        {/* Modal de Confirmação: Sair da Central */}
        <AnimatePresence>
          {pendingAction && (
            <div
              className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-4"
              onMouseDown={(e) => {
                if (e.target === e.currentTarget) setPendingAction(null);
              }}
            >
              <motion.section
                role="dialog"
                aria-modal="true"
                aria-labelledby="leave-central-title"
                initial={{ opacity: 0, scale: 0.95, y: 8 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95, y: 8 }}
                transition={{ duration: 0.16 }}
                className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl space-y-4"
              >
                <div>
                  <h3 id="leave-central-title" className="font-semibold text-[#263548]">
                    {t('Deseja sair da central?')}
                  </h3>
                  <p className="mt-2 text-xs leading-5 text-slate-600">
                    {t('Você será direcionado para o módulo do sistema')}{' '}
                    {pendingAction.label ? <strong className="text-slate-800">({pendingAction.label})</strong> : ''}. {t('Deseja continuar?')}
                  </p>
                </div>

                <div className="pt-1 border-t border-[#F1F4F7]">
                  <label className="flex cursor-pointer items-center gap-2.5 text-xs text-slate-600 select-none">
                    <input
                      type="checkbox"
                      checked={dontShowAgain}
                      onChange={(e) => setDontShowAgain(e.target.checked)}
                      className="h-4 w-4 rounded border-[#DCE3EB] text-amber-500 focus:ring-amber-400"
                    />
                    <span>{t('Não mostrar novamente')}</span>
                  </label>
                </div>

                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setPendingAction(null)}
                    className="rounded-lg border border-[#DCE3EB] px-3.5 py-2 text-xs font-semibold text-slate-600 transition hover:bg-[#F1F4F7]"
                  >
                    {t('Cancelar')}
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmNavigation}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#FFAA00] px-3.5 py-2 text-xs font-bold text-[#151C25] shadow-xs transition hover:bg-amber-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                  >
                    <span>{t('Confirmar')}</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </motion.section>
            </div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
};
