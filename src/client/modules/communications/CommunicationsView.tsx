import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowLeft, Camera, Check, CheckCheck, ChevronDown, Copy, Download, FileText, Forward, Home, Image as ImageIcon, ImagePlus, Info, MessageCircle, MessageSquarePlus, Mic, MoreVertical, Paperclip, Pencil, Pin, Plus, Reply, Search, Smile, Sparkles, Star, Trash2, UserRound, Users, X } from 'lucide-react';
import { api, type AuthUser, type DrawingOverlayData, type FeedbackCategory, type StorageStatusSummary } from '../../api.ts';
import { UserAccountMenu } from '../../components/UserAccountMenu.tsx';
import { AudioRecorderButton } from '../../components/AudioRecorderButton.tsx';
import { EmojiPicker } from '../../components/EmojiPicker.tsx';
import { translateText } from '../../i18n/index.ts';
import { DataUnavailableState, LoadingState } from '../../components/DataStatus.tsx';
import { AnimatePresence, motion } from 'motion/react';
import { AssistantDirectChat, type AssistantForwardPayload } from './AssistantDirectChat.tsx';
import { SendPlaneIcon } from '../../components/SendPlaneIcon.tsx';
import { AnnotatedImagePreview } from '../../components/AnnotatedImagePreview.tsx';
import { DrawingOverlaySvg } from '../../components/DrawingOverlaySvg.tsx';
import { MediaGalleryLightbox, type MediaLightboxItem } from '../../components/MediaGalleryLightbox.tsx';
import { PreSendImageModal, type PreparedImageUpload } from '../../components/PreSendImageModal.tsx';
import { groupMessagesByDay } from '../../lib/chat-dates.ts';
import { extractClipboardImageFiles, normalizeImageFilesForUpload, renderImageUrlToPngBlob } from '../../lib/image-editor.ts';
import { useAutoResizeTextarea } from '../../lib/use-auto-resize-textarea.ts';
import {
  getCachedConversation,
  patchCachedConversation,
  removeCachedConversation,
  setCachedConversation,
} from './message-cache.ts';
import {
  OccurrenceContextBar,
  OCCURRENCE_STATUS_LABELS,
  OCCURRENCE_TYPE_LABELS,
  computeSlaDisplay,
} from '../../components/OccurrenceContextBar.tsx';
import { OccurrenceThreadPanel } from '../../components/OccurrenceThreadPanel.tsx';
import { ConvertMessageToOccurrenceModal } from '../../components/ConvertMessageToOccurrenceModal.tsx';
import { NotificationBell } from '../../components/NotificationBell.tsx';
import { BellRing } from 'lucide-react';
import {
  getBrowserNotificationPermission,
  getExistingPushSubscription,
  isPushSupported,
  subscribeBrowserPush,
} from '../notifications/push-client.ts';

type LastMessageSummary = Pick<Message, 'id' | 'body' | 'authorUid' | 'authorName' | 'createdAt' | 'deletedAt' | 'hasImage' | 'hasAudio' | 'hasFile' | 'attachmentType'>;
type Group = { id: number; name: string; sector: string; createdAt: string; unreadCount: number; canDelete?: boolean; lastMessage: LastMessageSummary | null };
type MessageReaction = { emoji: string; count: number; reactedByMe: boolean };
type MessageReader = { userId: number; name: string; department: string | null; avatarUrl?: string | null; readAt: string };
type Message = { id: number; body: string; authorUid: string; authorName: string; createdAt: string; editedAt?: string | null; replyToMessageId?: number | null; hasAudio?: boolean; audioDurationMs?: number | null; audioPreviewUrl?: string; transcriptionText?: string | null; retentionStatus?: string | null; hasImage?: boolean; hasFile?: boolean; attachmentType?: string | null; attachmentFileName?: string | null; imageMimeType?: string | null; imageSizeBytes?: number | null; drawingData?: DrawingOverlayData | null; imagePreviewUrl?: string; deletedAt?: string | null; reactions?: MessageReaction[]; readByCount?: number; recipientCount?: number; readBy?: MessageReader[] };
type PendingTextMessage = { kind: 'group' | 'direct'; conversationId: number; body: string; replyToMessageId: number | null; clientMessageId: string; mentionedUserIds: number[]; createdAt: string };
type DirectoryUser = { id: number; name: string; department: string | null; role?: string; avatarUrl?: string | null };
type DirectConversation = {
  conversationId: number;
  userId: number;
  name: string;
  department: string | null;
  role?: string;
  avatarUrl?: string | null;
  createdAt: string;
  lastMessage: LastMessageSummary | null;
  unreadCount: number;
};
type GlobalMessageSearchResult = { sourceKind: 'group' | 'direct'; messageId: number; conversationId: number; conversationName: string; conversationSubtitle: string | null; authorName: string; body: string; createdAt: string };

const formatMessageTime = (date: string) => new Date(date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const mergeMessages = (current: Message[], incoming: Message[]) => {
  const byId = new Map(current.map(message => [message.id, message]));
  for (const message of incoming) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => a.id - b.id);
};
const waitForPreview = (ms = 450) => new Promise(resolve => window.setTimeout(resolve, ms));
const previewDirectory: DirectoryUser[] = [
  { id: 2, name: 'Marcos Oliveira', department: 'Sinalização', role: 'MONITOR' },
  { id: 3, name: 'Juliana Santos', department: 'Luz auxiliar', role: 'SUPERVISOR' },
  { id: 4, name: 'Rafael Costa', department: 'Teste e inspeção', role: 'OPERATOR' },
];
const previewConversationMessages = (conversationKey: string, currentUser: AuthUser | null): Message[] => {
  const now = Date.now();
  const own = { authorUid: currentUser?.uid || 'dev-preview-admin', authorName: currentUser?.name || 'Administrador local' };
  const other = { authorUid: 'preview-marcos', authorName: 'Marcos Oliveira' };
  const messages = conversationKey === 'group:1'
    ? [
      { id: 101, body: 'Bom dia, equipe. A OP-260184 está priorizada para hoje.', ...other, createdAt: new Date(now - 25 * 60000).toISOString() },
      { id: 102, body: 'Recebido. Estamos finalizando a montagem do conjunto sinalizador.', ...own, createdAt: new Date(now - 18 * 60000).toISOString() },
      { id: 103, body: 'Assim que concluir, aviso por aqui para atualizar o próximo setor.', ...other, createdAt: new Date(now - 6 * 60000).toISOString() },
    ]
    : [
      { id: 201, body: 'Oi! Você consegue confirmar o andamento da OP-260185?', ...other, createdAt: new Date(now - 14 * 60000).toISOString() },
      { id: 202, body: 'Sim. A luminária auxiliar está em montagem e segue no prazo.', ...own, createdAt: new Date(now - 9 * 60000).toISOString() },
    ];
  return messages;
};

export const CommunicationsView: React.FC<{
  currentUser: AuthUser | null;
  localPreview: boolean;
  initialTarget?: { kind: 'group' | 'direct'; conversationId: number; messageId?: number | null; requestKey?: number } | null;
  onBack: () => void;
  onInitialLoadComplete: () => void;
  onOpenProfile: () => void;
  onOpenSettings: () => void;
  onOpenFeedback: (initialTab?: 'submit' | 'inbox', initialCategory?: FeedbackCategory) => void;
  onOpenHelpInfo: (mode: 'help' | 'release' | 'shortcuts') => void;
  onOpenShortcuts: () => void;
  onAskAssistant: (prompt: string) => void;
  onOpenAssistantConversation: () => void;
  onNavigate?: (tab: string, options?: any) => void;
  onLogout: () => void;
}> = ({
  currentUser,
  localPreview,
  initialTarget,
  onBack,
  onInitialLoadComplete,
  onOpenProfile,
  onOpenSettings,
  onOpenFeedback,
  onOpenHelpInfo,
  onOpenShortcuts,
  onAskAssistant,
  onOpenAssistantConversation,
  onNavigate,
  onLogout,
}) => {
  const [groups, setGroups] = useState<Group[]>([]);
  const [directs, setDirects] = useState<DirectConversation[]>([]);
  const [directory, setDirectory] = useState<DirectoryUser[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<number | null>(null);
  const [selectedDirectId, setSelectedDirectId] = useState<number | null>(null);
  const [draftRecipient, setDraftRecipient] = useState<DirectoryUser | null>(null);
  const [assistantActive, setAssistantActive] = useState(false);
  const [assistantPrompt, setAssistantPrompt] = useState('');
  const [assistantForward, setAssistantForward] = useState<AssistantForwardPayload | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const messagesRef = useRef<Message[]>([]);
  const pendingReactionsRef = useRef(new Set<string>());
  const pendingMessageActionsRef = useRef(new Set<string>());
  const previewAudioUrlsRef = useRef<string[]>([]);
  const [body, setBody] = useState('');
  const [pendingImageFiles, setPendingImageFiles] = useState<File[] | null>(null);
  const [sendingMessage, setSendingMessage] = useState(false);
  const [error, setError] = useState('');
  const [listsLoading, setListsLoading] = useState(true);
  const [listsError, setListsError] = useState(false);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [messagesError, setMessagesError] = useState(false);
  const [messagesErrorDetail, setMessagesErrorDetail] = useState('');
  const [newGroup, setNewGroup] = useState(false);
  const [newConversation, setNewConversation] = useState(false);
  const [name, setName] = useState('');
  const [sector, setSector] = useState('');
  const [memberIds, setMemberIds] = useState<number[]>([]);
  const [replyingTo, setReplyingTo] = useState<Message | null>(null);
  const [forwardingMessage, setForwardingMessage] = useState<Message | null>(null);
  const [forwardTarget, setForwardTarget] = useState('');
  const [messageDetails, setMessageDetails] = useState<Message | null>(null);
  const [conversationSearchQuery, setConversationSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<Message[]>([]);
  const [searchTotal, setSearchTotal] = useState(0);
  const [searchLoading, setSearchLoading] = useState(false);
  const [hasOlderSearchResults, setHasOlderSearchResults] = useState(false);
  const [messageToDelete, setMessageToDelete] = useState<Message | null>(null);
  const [deletingMessage, setDeletingMessage] = useState(false);
  const [messageToEdit, setMessageToEdit] = useState<Message | null>(null);
  const [messageEditBody, setMessageEditBody] = useState('');
  const [editingMessage, setEditingMessage] = useState(false);
  const [messageEditError, setMessageEditError] = useState('');
  const [conversationAction, setConversationAction] = useState<'clear' | 'delete-group' | null>(null);
  const [runningConversationAction, setRunningConversationAction] = useState(false);
  const [conversationInfoOpen, setConversationInfoOpen] = useState(false);
  const [groupMembers, setGroupMembers] = useState<DirectoryUser[]>([]);
  const [profileUser, setProfileUser] = useState<DirectoryUser | null>(null);
  const [search, setSearch] = useState('');
  const [globalSearchActive, setGlobalSearchActive] = useState(false);
  const [globalSearchQuery, setGlobalSearchQuery] = useState('');
  const [globalSearchResults, setGlobalSearchResults] = useState<GlobalMessageSearchResult[]>([]);
  const [globalSearchLoading, setGlobalSearchLoading] = useState(false);
  const [globalSearchError, setGlobalSearchError] = useState('');
  const [globalSearchNextOffset, setGlobalSearchNextOffset] = useState<number | null>(null);
  const [userSearch, setUserSearch] = useState('');
  const [section, setSection] = useState<'conversations' | 'groups' | 'occurrences'>('conversations');
  const [occurrences, setOccurrences] = useState<any[]>([]);
  const [selectedOccurrenceId, setSelectedOccurrenceId] = useState<number | null>(null);
  const [convertTarget, setConvertTarget] = useState<{
    sourceKind?: 'group' | 'direct' | null;
    sourceMessageId?: number | null;
    initialText: string;
  } | null>(null);
  const lastSeenMessageRef = useRef<{ conversationKey: string; messageId: number } | null>(null);
  const loadedConversationRef = useRef<string | null>(null);
  const messageChangesCursorRef = useRef<Date | null>(null);
  const communicationEventCursorRef = useRef(new Map<string, number>());
  const handledInitialTargetRef = useRef<number | null>(null);
  const pendingNotificationRefreshRef = useRef<string | null>(null);
  const activeConversationRef = useRef<string | null>(null);
  const messageListRef = useRef<HTMLDivElement>(null);
  const pendingLatestScrollRef = useRef<string | null>(null);
  const searchRequestRef = useRef(0);
  const globalSearchRequestRef = useRef(0);
  const pendingGlobalSearchMessageRef = useRef<number | null>(null);
  const pendingGlobalSearchAnchorRef = useRef<{ key: string; beforeId: number } | null>(null);
  const loadingOlderRef = useRef(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasOlderMessages, setHasOlderMessages] = useState(true);
  const hasOlderMessagesRef = useRef(true);
  const groupsRef = useRef<Group[]>([]);
  const directsRef = useRef<DirectConversation[]>([]);
  const [pushBannerVisible, setPushBannerVisible] = useState(false);
  const [pushBannerBusy, setPushBannerBusy] = useState(false);
  const [pushBannerFeedback, setPushBannerFeedback] = useState<string | null>(null);
  const [lightboxMessageId, setLightboxMessageId] = useState<number | null>(null);
  const [highlightedMessageId, setHighlightedMessageId] = useState<number | null>(null);
  const [storageStatus, setStorageStatus] = useState<StorageStatusSummary | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const canCreateGroups = ['ADMIN', 'SUPERVISOR'].includes(api.getUser()?.role || '');
  const canCreateOccurrences = (api.getUser()?.role || '') !== 'AUDITOR';
  const cacheScope = currentUser?.uid || api.getUser()?.uid || (localPreview ? 'local-preview' : 'anon');
  const currentUid = currentUser?.uid || api.getUser()?.uid || 'unknown';
  const pendingTextStorageKey = `flash:communication-pending:${cacheScope}`;
  const [pendingTextQueue, setPendingTextQueue] = useState<PendingTextMessage[]>(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem(pendingTextStorageKey) || '[]');
      return Array.isArray(parsed) ? parsed.slice(0, 20) : [];
    } catch { return []; }
  });
  const flushingPendingRef = useRef(false);
  useEffect(() => {
    try {
      if (pendingTextQueue.length) localStorage.setItem(pendingTextStorageKey, JSON.stringify(pendingTextQueue));
      else localStorage.removeItem(pendingTextStorageKey);
    } catch { /* local storage may be unavailable */ }
  }, [pendingTextQueue, pendingTextStorageKey]);
  const activeActionsConversationKey = selectedGroupId !== null
    ? `group:${selectedGroupId}`
    : selectedDirectId !== null
      ? `direct:${selectedDirectId}`
      : 'draft';
  const draftConversationRef = useRef<string | null>(null);
  const draftHydratingRef = useRef(false);
  const draftStorageKey = (conversationKey: string) => `flash:communication-draft:${cacheScope}:${conversationKey}`;
  useEffect(() => {
    const previousKey = draftConversationRef.current;
    if (previousKey && previousKey !== 'draft') {
      try {
        if (body.trim()) localStorage.setItem(draftStorageKey(previousKey), body.slice(0, 4000));
        else localStorage.removeItem(draftStorageKey(previousKey));
      } catch { /* local storage may be unavailable */ }
    }
    let stored = '';
    if (activeActionsConversationKey !== 'draft') {
      try { stored = localStorage.getItem(draftStorageKey(activeActionsConversationKey)) || ''; } catch { /* ignore */ }
    }
    draftConversationRef.current = activeActionsConversationKey;
    draftHydratingRef.current = true;
    setBody(stored);
  }, [activeActionsConversationKey]);
  useEffect(() => {
    const conversationKey = draftConversationRef.current;
    if (!conversationKey || conversationKey === 'draft') return;
    if (draftHydratingRef.current) {
      draftHydratingRef.current = false;
      return;
    }
    try {
      if (body.trim()) localStorage.setItem(draftStorageKey(conversationKey), body.slice(0, 4000));
      else localStorage.removeItem(draftStorageKey(conversationKey));
    } catch { /* local storage may be unavailable */ }
  }, [body]);
  const [messageActions, setMessageActions] = useState<LocalMessageActions>(() => localPreview
    ? readLocalMessageActions(currentUid, activeActionsConversationKey)
    : { pinnedId: null, favoriteIds: [] });
  useEffect(() => {
    let cancelled = false;
    let timer: number | null = null;
    let inFlight = false;
    if (localPreview) {
      setMessageActions(readLocalMessageActions(currentUid, activeActionsConversationKey));
      return () => { cancelled = true; };
    }
    setMessageActions({ pinnedId: null, favoriteIds: [] });
    const schedule = () => {
      if (cancelled || document.visibilityState !== 'visible' || !navigator.onLine) return;
      timer = window.setTimeout(refresh, 15000);
    };
    const refresh = async () => {
      if (cancelled || inFlight || document.visibilityState !== 'visible' || !navigator.onLine) return;
      inFlight = true;
      try {
        const actions = selectedGroupId !== null
          ? await api.getCommunicationGroupMessageActions(selectedGroupId)
          : selectedDirectId !== null
            ? await api.getCommunicationDirectMessageActions(selectedDirectId)
            : { pinnedId: null, favoriteIds: [] };
        if (!cancelled) setMessageActions(actions);
      } catch { /* Keep the last known actions while the backend is unavailable. */ }
      finally { inFlight = false; schedule(); }
    };
    const refreshWhenAvailable = () => {
      if (document.visibilityState !== 'visible' || !navigator.onLine) {
        if (timer !== null) window.clearTimeout(timer);
        timer = null;
        return;
      }
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
      void refresh();
    };
    void refresh();
    document.addEventListener('visibilitychange', refreshWhenAvailable);
    window.addEventListener('online', refreshWhenAvailable);
    window.addEventListener('offline', refreshWhenAvailable);
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refreshWhenAvailable);
      window.removeEventListener('online', refreshWhenAvailable);
      window.removeEventListener('offline', refreshWhenAvailable);
    };
  }, [currentUid, activeActionsConversationKey, localPreview, selectedGroupId, selectedDirectId]);
  useEffect(() => () => {
    if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
  }, []);
  const saveMessageActions = useCallback((next: LocalMessageActions) => {
    setMessageActions(next);
    try {
      window.localStorage.setItem(messageActionsStorageKey(currentUid, activeActionsConversationKey), JSON.stringify(next));
    } catch { /* Browser storage can be disabled. */ }
  }, [currentUid, activeActionsConversationKey]);
  const toggleMessageUserAction = useCallback(async (messageId: number, action: 'pin' | 'favorite') => {
    const actionKey = `${activeActionsConversationKey}:${messageId}:${action}`;
    if (pendingMessageActionsRef.current.has(actionKey)) return;
    pendingMessageActionsRef.current.add(actionKey);
    const enabled = action === 'pin'
      ? messageActions.pinnedId !== messageId
      : !messageActions.favoriteIds.includes(messageId);
    const next = action === 'pin'
      ? { ...messageActions, pinnedId: enabled ? messageId : null }
      : { ...messageActions, favoriteIds: enabled ? [...messageActions.favoriteIds, messageId] : messageActions.favoriteIds.filter((id) => id !== messageId) };
    try {
      if (localPreview) {
        saveMessageActions(next);
        return;
      }
      const actions = selectedGroupId !== null
        ? await api.setCommunicationGroupMessageAction(selectedGroupId, messageId, action, enabled)
        : selectedDirectId !== null
          ? await api.setCommunicationDirectMessageAction(selectedDirectId, messageId, action, enabled)
          : next;
      setMessageActions(actions);
      setError('');
    } catch (e: any) {
      setError(e?.message || 'Não foi possível salvar esta preferência da mensagem.');
    } finally {
      pendingMessageActionsRef.current.delete(actionKey);
    }
  }, [activeActionsConversationKey, messageActions, localPreview, saveMessageActions, selectedGroupId, selectedDirectId]);
  const togglePinnedMessageId = useCallback((messageId: number) => { void toggleMessageUserAction(messageId, 'pin'); }, [toggleMessageUserAction]);
  const toggleFavoriteMessageId = useCallback((messageId: number) => { void toggleMessageUserAction(messageId, 'favorite'); }, [toggleMessageUserAction]);
  const selectedConversation = assistantActive || selectedGroupId !== null || selectedDirectId !== null || draftRecipient !== null || selectedOccurrenceId !== null;
  const contactDetailsOpen = conversationInfoOpen && profileUser !== null;
  const groupDetailsOpen = conversationInfoOpen && selectedGroupId !== null && profileUser === null;
  const sidePanelOpen = Boolean(messageDetails || contactDetailsOpen || groupDetailsOpen);
  activeConversationRef.current = selectedGroupId !== null ? `group:${selectedGroupId}` : selectedDirectId !== null ? `direct:${selectedDirectId}` : null;
  hasOlderMessagesRef.current = hasOlderMessages;
  groupsRef.current = groups;
  directsRef.current = directs;

  const saveMessagesToCache = useCallback((
    conversationKey: string,
    nextMessages: Message[],
    nextHasOlder: boolean,
    syncedAtIso: string = new Date().toISOString(),
  ) => {
    if (!conversationKey) return;
    setCachedConversation<Message>(cacheScope, conversationKey, {
      messages: nextMessages,
      hasOlderMessages: nextHasOlder,
      lastSyncedAt: syncedAtIso,
      lastSeenMessageId: nextMessages.at(-1)?.id ?? null,
    });
  }, [cacheScope]);

  const hydrateConversationSelection = useCallback((conversationKey: string | null) => {
    if (!conversationKey) {
      pendingLatestScrollRef.current = null;
      setMessages([]);
      messagesRef.current = [];
      setHasOlderMessages(false);
      setMessagesLoading(false);
      setMessagesError(false);
      setMessagesErrorDetail('');
      loadedConversationRef.current = null;
      messageChangesCursorRef.current = null;
      lastSeenMessageRef.current = null;
      return;
    }

    pendingLatestScrollRef.current = pendingGlobalSearchMessageRef.current === null ? conversationKey : null;
    const cached = getCachedConversation<Message>(cacheScope, conversationKey);
    if (cached) {
      setMessages(cached.messages);
      messagesRef.current = cached.messages;
      setHasOlderMessages(cached.hasOlderMessages);
      setMessagesLoading(false);
      setMessagesError(false);
      setMessagesErrorDetail('');
      loadedConversationRef.current = conversationKey;
      messageChangesCursorRef.current = cached.lastSyncedAt ? new Date(cached.lastSyncedAt) : new Date();
      const latestId = cached.lastSeenMessageId ?? cached.messages.at(-1)?.id ?? null;
      lastSeenMessageRef.current = latestId !== null ? { conversationKey, messageId: latestId } : null;
    } else {
      setMessages([]);
      messagesRef.current = [];
      setHasOlderMessages(true);
      setMessagesLoading(true);
      setMessagesError(false);
      setMessagesErrorDetail('');
      loadedConversationRef.current = null;
      messageChangesCursorRef.current = null;
      lastSeenMessageRef.current = null;
    }
  }, [cacheScope]);

  useEffect(() => {
    if (localPreview || !currentUser || !isPushSupported()) return;
    if (getBrowserNotificationPermission() !== 'default') return;
    try {
      if (window.sessionStorage.getItem('nexus-push-banner-dismissed') === '1') return;
    } catch { /* ignore */ }
    let active = true;
    void Promise.all([
      api.getVapidPublicKey().catch(() => ({ enabled: false, publicKey: null })),
      getExistingPushSubscription().catch(() => null),
    ]).then(([vapid, sub]) => {
      if (!active) return;
      if (vapid.enabled && !sub) setPushBannerVisible(true);
    });
    return () => { active = false; };
  }, [currentUser, localPreview]);

  useEffect(() => {
    if (localPreview || !currentUser) return;
    let active = true;
    void api.getStorageStatus()
      .then((status) => { if (active) setStorageStatus(status); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [currentUser, localPreview]);

  const handleCentralPushOptIn = async () => {
    setPushBannerBusy(true);
    setPushBannerFeedback(null);
    const res = await subscribeBrowserPush();
    setPushBannerBusy(false);
    setPushBannerFeedback(res.message);
    if (res.ok || res.reason === 'denied') {
      window.setTimeout(() => setPushBannerVisible(false), 1800);
    }
  };

  const dismissPushBanner = () => {
    setPushBannerVisible(false);
    try { window.sessionStorage.setItem('nexus-push-banner-dismissed', '1'); } catch { /* ignore */ }
  };

  const openOccurrenceInCentral = (occId: number) => {
    pendingLatestScrollRef.current = null;
    setAssistantActive(false);
    setSelectedGroupId(null);
    setSelectedDirectId(null);
    setDraftRecipient(null);
    setPendingImageFiles(null);
    setSection('occurrences');
    setSelectedOccurrenceId(occId);
  };

  const openCommunicationTarget = useCallback((target: { kind: 'group' | 'direct'; conversationId: number; messageId?: number | null }) => {
    const targetKey = `${target.kind}:${target.conversationId}`;
    pendingNotificationRefreshRef.current = targetKey;
    setAssistantActive(false);
    setSelectedOccurrenceId(null);
    setDraftRecipient(null);
    setPendingImageFiles(null);
    setSection(target.kind === 'group' ? 'groups' : 'conversations');
    if (target.messageId) {
      pendingLatestScrollRef.current = null;
      pendingGlobalSearchMessageRef.current = target.messageId;
    }
    if (target.kind === 'group') {
      setSelectedDirectId(null);
      setSelectedGroupId(target.conversationId);
    } else {
      setSelectedGroupId(null);
      setSelectedDirectId(target.conversationId);
    }
  }, []);

  useEffect(() => {
    if (!initialTarget) return;
    const key = initialTarget.requestKey ?? (initialTarget.kind === 'group' ? initialTarget.conversationId : -initialTarget.conversationId);
    if (handledInitialTargetRef.current === key) return;
    handledInitialTargetRef.current = key;
    openCommunicationTarget(initialTarget);
  }, [initialTarget, openCommunicationTarget]);

  useEffect(() => { setMessageDetails(null); setConversationInfoOpen(false); setProfileUser(null); }, [selectedGroupId, selectedDirectId]);
  useEffect(() => {
    const pending = pendingGlobalSearchAnchorRef.current;
    const activeKey = selectedGroupId !== null ? `group:${selectedGroupId}` : selectedDirectId !== null ? `direct:${selectedDirectId}` : null;
    if (pending && pending.key === activeKey) setConversationSearchQuery(globalSearchQuery);
    else setConversationSearchQuery('');
  }, [selectedDirectId, selectedGroupId, globalSearchQuery]);
  useEffect(() => {
    const query = conversationSearchQuery.trim();
    const conversationKey = selectedGroupId !== null ? `group:${selectedGroupId}` : selectedDirectId !== null ? `direct:${selectedDirectId}` : null;
    const requestId = ++searchRequestRef.current;
    if (!query || localPreview || !conversationKey) {
      setSearchResults([]);
      setSearchTotal(0);
      setSearchLoading(false);
      setHasOlderSearchResults(false);
      return;
    }
    setSearchResults([]);
    setSearchTotal(0);
    setSearchLoading(true);
    setHasOlderSearchResults(false);
    const timer = window.setTimeout(() => {
      const anchor = pendingGlobalSearchAnchorRef.current;
      const beforeId = anchor?.key === conversationKey ? anchor.beforeId : undefined;
      if (beforeId !== undefined) pendingGlobalSearchAnchorRef.current = null;
      const search = selectedGroupId !== null
        ? api.searchCommunicationGroupMessages(selectedGroupId, query, beforeId)
        : api.searchCommunicationDirectMessages(selectedDirectId!, query, beforeId);
      void search.then(result => {
        if (requestId !== searchRequestRef.current || activeConversationRef.current !== conversationKey) return;
        setSearchResults(Array.isArray(result.items) ? result.items : []);
        setSearchTotal(Number.isFinite(result.total) ? result.total : 0);
        setHasOlderSearchResults((result.items?.length || 0) >= 30 && (result.total || 0) > (result.items?.length || 0));
        setError('');
      }).catch(() => {
        if (requestId === searchRequestRef.current) setError(translateText('Não foi possível pesquisar o histórico de mensagens.'));
      }).finally(() => {
        if (requestId === searchRequestRef.current) setSearchLoading(false);
      });
    }, 220);
    return () => window.clearTimeout(timer);
  }, [conversationSearchQuery, selectedGroupId, selectedDirectId, localPreview]);
  useEffect(() => {
    if (!messageDetails) return;
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setMessageDetails(null); };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [messageDetails]);
  useEffect(() => {
    if (!contactDetailsOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setProfileUser(null);
      if (!selectedGroupId) setConversationInfoOpen(false);
    };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [contactDetailsOpen, selectedGroupId]);
  useEffect(() => {
    if (!groupDetailsOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setConversationInfoOpen(false); };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [groupDetailsOpen]);
  useEffect(() => {
    const closeCurrentSelectionOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (pendingImageFiles?.length) return;
      if (forwardingMessage) {
        event.preventDefault();
        setForwardingMessage(null);
      } else if (conversationAction && !runningConversationAction) {
        event.preventDefault();
        setConversationAction(null);
      } else if (messageToDelete && !deletingMessage) {
        event.preventDefault();
        setMessageToDelete(null);
      } else if (messageToEdit && !editingMessage) {
        event.preventDefault();
        setMessageToEdit(null);
        setMessageEditError('');
      } else if (newConversation) {
        event.preventDefault();
        setNewConversation(false);
      } else if (newGroup) {
        event.preventDefault();
        setNewGroup(false);
      } else if (replyingTo) {
        event.preventDefault();
        setReplyingTo(null);
      }
    };
    document.addEventListener('keydown', closeCurrentSelectionOnEscape);
    return () => document.removeEventListener('keydown', closeCurrentSelectionOnEscape);
  }, [pendingImageFiles, forwardingMessage, conversationAction, runningConversationAction, messageToDelete, deletingMessage, messageToEdit, editingMessage, newConversation, newGroup, replyingTo]);

  const loadGroups = useCallback(async () => {
    if (localPreview) {
      await waitForPreview();
      setGroups([{ id: 1, name: 'Comunicação da Produção', sector: 'Sinalização', createdAt: new Date().toISOString(), unreadCount: 2, canDelete: true, lastMessage: { id: 103, body: 'Assim que concluir, aviso por aqui para atualizar o próximo setor.', authorUid: 'preview-marcos', authorName: 'Marcos Oliveira', createdAt: new Date(Date.now() - 6 * 60000).toISOString() } }]);
      return true;
    }
    try {
      const data = await api.getCommunicationGroups();
      setGroups(Array.isArray(data) ? data : []);
      return true;
    } catch (e: any) {
      return false;
    }
  }, [localPreview]);
  const loadDirects = useCallback(async () => {
    if (localPreview) {
      await waitForPreview();
      setDirects([{ conversationId: 11, userId: 2, name: 'Marcos Oliveira', department: 'Sinalização', role: 'MONITOR', createdAt: new Date().toISOString(), lastMessage: { id: 202, body: 'Sim. A luminária auxiliar está em montagem e segue no prazo.', authorUid: currentUser?.uid || 'dev-preview-admin', authorName: currentUser?.name || 'Administrador local', createdAt: new Date(Date.now() - 9 * 60000).toISOString() }, unreadCount: 0 }]);
      return true;
    }
    try {
      const data = await api.getCommunicationDirectConversations();
      setDirects(Array.isArray(data) ? data : []);
      return true;
    } catch (e: any) {
      return false;
    }
  }, [currentUser, localPreview]);
  const loadOccurrences = useCallback(async () => {
    if (localPreview) {
      setOccurrences([
        {
          id: 9001,
          code: 'OC-2026-001',
          type: 'SEM_SALDO',
          occurrenceType: 'Sem Saldo',
          numeroOp: '06298301002',
          pvNumber: '012841',
          parentProduct: '41.SIR.CTRL.00002.00',
          componentCode: '11.ETQ.DIVE.00005.00',
          warehouse: '50',
          currentBalance: '-13',
          status: 'ABERTA',
          sector: 'ALMOX',
          priority: 'ALTA',
          slaMinutes: 120,
          slaDueAt: new Date(Date.now() + 90 * 60000).toISOString(),
          openedAt: new Date(Date.now() - 30 * 60000).toISOString(),
          createdAt: new Date(Date.now() - 30 * 60000).toISOString(),
          description: 'Falta saldo do componente 11.ETQ.DIVE.00005.00 no armazém 50 (-13).',
        },
      ]);
      return true;
    }
    try {
      const result = await api.getOccurrences({ page: 1, pageSize: 30 });
      const flat: any[] = [];
      const seenIds = new Set<number>();
      for (const group of result?.items || []) {
        for (const op of group?.ops || []) {
          for (const occ of op?.occurrences || []) {
            if (occ && !seenIds.has(occ.id)) {
              seenIds.add(occ.id);
              flat.push({
                ...occ,
                pvNumber: occ.pvNumber || group.numeroPv || op.numeroPv || null,
                parentProduct: occ.parentProduct || op.codigoProduto || null,
                op: {
                  numeroOp: op.hasLinkedOp === false ? null : op.numeroOp,
                  numeroPv: group.numeroPv || op.numeroPv || null,
                  codigoProduto: op.codigoProduto || null,
                },
              });
            }
          }
        }
      }
      flat.sort((a, b) => new Date(b.openedAt || b.createdAt).getTime() - new Date(a.openedAt || a.createdAt).getTime());
      setOccurrences(flat);
      return true;
    } catch {
      return false;
    }
  }, [localPreview]);
  const refreshLists = useCallback(async () => {
    try {
      const results = await Promise.all([loadGroups(), loadDirects(), loadOccurrences()]);
      setListsError(results.slice(0, 2).some(result => !result));
      return results;
    } catch {
      return null;
    }
  }, [loadGroups, loadDirects, loadOccurrences]);
  const loadDirectory = async () => {
    if (localPreview) { await waitForPreview(250); setDirectory(previewDirectory); return; }
    try {
      const data = await api.getCommunicationDirectory();
      setDirectory(Array.isArray(data) ? data : []);
    } catch (e: any) {
      setDirectory([]);
      setError(e.message);
    }
  };
  const loadMessages = useCallback(async (trigger: 'switch' | 'poll' = 'poll') => {
    const conversationKey = selectedGroupId !== null ? `group:${selectedGroupId}` : selectedDirectId !== null ? `direct:${selectedDirectId}` : null;
    if (!conversationKey) { setMessages([]); loadedConversationRef.current = null; return true; }
    let initial = loadedConversationRef.current !== conversationKey;
    if (initial) {
      const cached = getCachedConversation<Message>(cacheScope, conversationKey);
      if (cached) {
        setMessages(cached.messages);
        messagesRef.current = cached.messages;
        setHasOlderMessages(cached.hasOlderMessages);
        setMessagesLoading(false);
        setMessagesError(false);
        setMessagesErrorDetail('');
        loadedConversationRef.current = conversationKey;
        messageChangesCursorRef.current = cached.lastSyncedAt ? new Date(cached.lastSyncedAt) : new Date();
        const latestId = cached.lastSeenMessageId ?? cached.messages.at(-1)?.id ?? null;
        lastSeenMessageRef.current = latestId !== null ? { conversationKey, messageId: latestId } : null;
        initial = false;
      }
    }

    if (trigger === 'switch' && !initial) {
      const forcedByNotification = pendingNotificationRefreshRef.current === conversationKey;
      if (forcedByNotification) pendingNotificationRefreshRef.current = null;
      const cachedLatest = messagesRef.current.at(-1);
      const summary = selectedGroupId !== null
        ? groupsRef.current.find(group => group.id === selectedGroupId)
        : directsRef.current.find(conversation => (conversation.conversationId || (conversation as any).id) === selectedDirectId);
      const summaryLast = summary?.lastMessage;
      const hasUnread = (summary?.unreadCount || 0) > 0;
      const hasNewerInSummary = Boolean(
        summaryLast && (
          !cachedLatest
          || summaryLast.id > cachedLatest.id
          || Boolean(summaryLast.deletedAt) !== Boolean(cachedLatest.deletedAt)
        ),
      );
      if (!forcedByNotification && !hasUnread && !hasNewerInSummary) {
        return;
      }
    }

    try {
      if (initial) { setMessagesLoading(true); setMessagesError(false); setMessagesErrorDetail(''); }
      if (localPreview) {
        await waitForPreview();
        if (activeConversationRef.current !== conversationKey) return;
        if (!initial) return;
        const previewMessages = previewConversationMessages(conversationKey, currentUser);
        setMessages(previewMessages);
        messagesRef.current = previewMessages;
        loadedConversationRef.current = conversationKey;
        const syncedAt = new Date();
        messageChangesCursorRef.current = syncedAt;
        setHasOlderMessages(false);
        setMessagesError(false);
        saveMessagesToCache(conversationKey, previewMessages, false, syncedAt.toISOString());
        return;
      }
      const latestLoadedId = messagesRef.current.at(-1)?.id;
      const pollStartedAt = new Date();
      const changedAfter = initial ? undefined : messageChangesCursorRef.current?.toISOString();
      if (selectedGroupId !== null) {
        const data = await api.getCommunicationMessages(selectedGroupId, initial ? { limit: 30 } : { ...(latestLoadedId ? { afterId: latestLoadedId } : {}), ...(changedAfter ? { changedAfter } : {}), limit: 30 });
        if (activeConversationRef.current !== conversationKey) return;
        const loaded = Array.isArray(data) ? data : [];
        if (initial) {
          setMessages(loaded);
          messagesRef.current = loaded;
          loadedConversationRef.current = conversationKey;
          setHasOlderMessages(loaded.length === 30);
          saveMessagesToCache(conversationKey, loaded, loaded.length === 30, pollStartedAt.toISOString());
        } else if (loaded.length) {
          const merged = mergeMessages(messagesRef.current, loaded);
          setMessages(merged);
          messagesRef.current = merged;
          saveMessagesToCache(conversationKey, merged, hasOlderMessagesRef.current, pollStartedAt.toISOString());
        } else {
          patchCachedConversation<Message>(cacheScope, conversationKey, (entry) => ({
            ...entry,
            lastSyncedAt: pollStartedAt.toISOString(),
          }));
        }
        setMessagesError(false);
        setMessagesErrorDetail('');
        messageChangesCursorRef.current = pollStartedAt;
        const latest = loaded.at(-1);
        const key = `group:${selectedGroupId}`;
        if (latest && lastSeenMessageRef.current?.conversationKey === key && latest.id !== lastSeenMessageRef.current.messageId && latest.authorUid !== api.getUser()?.uid) {
          if (document.visibilityState === 'visible') {
            void api.markCommunicationGroupRead(selectedGroupId).then(loadGroups).catch(() => undefined);
          }
        }
        if (latest) lastSeenMessageRef.current = { conversationKey: key, messageId: latest.id };
      } else if (selectedDirectId !== null) {
        const data = await api.getCommunicationDirectMessages(selectedDirectId, initial ? { limit: 30 } : { ...(latestLoadedId ? { afterId: latestLoadedId } : {}), ...(changedAfter ? { changedAfter } : {}), limit: 30 });
        if (activeConversationRef.current !== conversationKey) return;
        const loaded = Array.isArray(data) ? data : [];
        if (initial) {
          setMessages(loaded);
          messagesRef.current = loaded;
          loadedConversationRef.current = conversationKey;
          setHasOlderMessages(loaded.length === 30);
          saveMessagesToCache(conversationKey, loaded, loaded.length === 30, pollStartedAt.toISOString());
        } else if (loaded.length) {
          const merged = mergeMessages(messagesRef.current, loaded);
          setMessages(merged);
          messagesRef.current = merged;
          saveMessagesToCache(conversationKey, merged, hasOlderMessagesRef.current, pollStartedAt.toISOString());
        } else {
          patchCachedConversation<Message>(cacheScope, conversationKey, (entry) => ({
            ...entry,
            lastSyncedAt: pollStartedAt.toISOString(),
          }));
        }
        setMessagesError(false);
        setMessagesErrorDetail('');
        messageChangesCursorRef.current = pollStartedAt;
        const latest = loaded.at(-1);
        const key = `direct:${selectedDirectId}`;
        if (latest && lastSeenMessageRef.current?.conversationKey === key && latest.id !== lastSeenMessageRef.current.messageId && latest.authorUid !== api.getUser()?.uid) {
          if (document.visibilityState === 'visible') {
            void api.markCommunicationDirectRead(selectedDirectId).then(loadDirects).catch(() => undefined);
          }
        }
        if (latest) lastSeenMessageRef.current = { conversationKey: key, messageId: latest.id };
      } else {
        setMessages([]);
      }
      return true;
    } catch (e: any) {
      if (activeConversationRef.current !== conversationKey) return true;
      console.error('Failed to load communication messages:', e);
      if (initial) setMessages([]);
      setMessagesError(true);
      setMessagesErrorDetail(typeof e?.message === 'string' ? e.message.trim() : '');
      return false;
    } finally {
      if (activeConversationRef.current === conversationKey) setMessagesLoading(false);
    }
  }, [selectedGroupId, selectedDirectId, loadGroups, loadDirects, currentUser, localPreview, cacheScope, saveMessagesToCache]);

  useEffect(() => { messagesRef.current = messages; }, [messages]);
  useLayoutEffect(() => {
    const conversationKey = activeConversationRef.current;
    const scroller = messageListRef.current;
    if (!conversationKey || pendingLatestScrollRef.current !== conversationKey || messagesLoading || !scroller) return;
    scroller.scrollTop = scroller.scrollHeight;
    pendingLatestScrollRef.current = null;
  }, [messages, messagesLoading, selectedGroupId, selectedDirectId]);
  useEffect(() => () => previewAudioUrlsRef.current.forEach(URL.revokeObjectURL), []);

  const loadOlderMessages = async () => {
    const searchingHistory = Boolean(conversationSearchQuery.trim()) && !localPreview;
    const currentMessages = searchingHistory ? searchResults : messagesRef.current;
    if (!(searchingHistory ? hasOlderSearchResults : hasOlderMessages) || loadingOlderRef.current || !currentMessages.length) return;
    const firstId = currentMessages[0].id;
    const conversationKey = selectedGroupId !== null ? `group:${selectedGroupId}` : selectedDirectId !== null ? `direct:${selectedDirectId}` : null;
    if (!conversationKey) return;
    loadingOlderRef.current = true; setLoadingOlder(true);
    try {
      const scroller = messageListRef.current;
      const oldHeight = scroller?.scrollHeight || 0;
      if (searchingHistory) {
        const page = selectedGroupId !== null
          ? await api.searchCommunicationGroupMessages(selectedGroupId, conversationSearchQuery.trim(), firstId)
          : await api.searchCommunicationDirectMessages(selectedDirectId!, conversationSearchQuery.trim(), firstId);
        if (activeConversationRef.current !== conversationKey) return;
        setSearchResults(previous => [...page.items.filter(item => !previous.some(existing => existing.id === item.id)), ...previous]);
        setHasOlderSearchResults(page.items.length >= 30 && searchResults.length + page.items.length < page.total);
        requestAnimationFrame(() => { if (scroller) scroller.scrollTop += scroller.scrollHeight - oldHeight; });
        return;
      }
      const page = selectedGroupId !== null
        ? await api.getCommunicationMessages(selectedGroupId, { beforeId: firstId, limit: 30 })
        : await api.getCommunicationDirectMessages(selectedDirectId!, { beforeId: firstId, limit: 30 });
      if (activeConversationRef.current !== conversationKey) return;
      const nextMessages = [...page.filter(item => !messagesRef.current.some(existing => existing.id === item.id)), ...messagesRef.current];
      const nextHasOlder = page.length === 30;
      setMessages(nextMessages);
      messagesRef.current = nextMessages;
      setHasOlderMessages(nextHasOlder);
      saveMessagesToCache(
        conversationKey,
        nextMessages,
        nextHasOlder,
        (messageChangesCursorRef.current || new Date()).toISOString(),
      );
      requestAnimationFrame(() => { if (scroller) scroller.scrollTop += scroller.scrollHeight - oldHeight; });
    } catch (e: any) { setError(e.message); }
    finally { loadingOlderRef.current = false; setLoadingOlder(false); }
  };

  useEffect(() => {
    setListsLoading(true);
    setListsError(false);
    let timer: number | null = null;
    let stopped = false;
    let inFlight = false;
    let failures = 0;
    const recordResult = (results: boolean[] | null) => {
      failures = results?.every(Boolean) ? 0 : Math.min(failures + 1, 4);
    };
    const schedule = (delay: number) => {
      if (stopped || localPreview || document.visibilityState !== 'visible' || !navigator.onLine) return;
      timer = window.setTimeout(refresh, delay);
    };
    const refresh = async () => {
      if (stopped || inFlight || document.visibilityState !== 'visible' || !navigator.onLine) return;
      inFlight = true;
      const results = await refreshLists();
      inFlight = false;
      recordResult(results);
      schedule(failures ? Math.min(15000 * (2 ** failures), 60000) : 15000);
    };
    const refreshInitial = async () => {
      inFlight = true;
      const results = await refreshLists();
      inFlight = false;
      recordResult(results);
      setListsLoading(false);
      onInitialLoadComplete();
      schedule(failures ? Math.min(15000 * (2 ** failures), 60000) : 15000);
    };
    const refreshWhenAvailable = () => {
      if (document.visibilityState !== 'visible' || !navigator.onLine) {
        if (timer !== null) window.clearTimeout(timer);
        timer = null;
        return;
      }
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
      void refresh();
    };
    void refreshInitial();
    document.addEventListener('visibilitychange', refreshWhenAvailable);
    window.addEventListener('online', refreshWhenAvailable);
    window.addEventListener('offline', refreshWhenAvailable);
    return () => {
      stopped = true;
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refreshWhenAvailable);
      window.removeEventListener('online', refreshWhenAvailable);
      window.removeEventListener('offline', refreshWhenAvailable);
    };
  }, [refreshLists, onInitialLoadComplete, localPreview]);
  useEffect(() => {
    if (localPreview) return;
    const refreshContactAvatars = () => {
      void loadDirects();
      void api.getCommunicationDirectory().then(data => setDirectory(Array.isArray(data) ? data : [])).catch(() => undefined);
    };
    window.addEventListener('flash-contact-avatar-change', refreshContactAvatars);
    return () => window.removeEventListener('flash-contact-avatar-change', refreshContactAvatars);
  }, [loadDirects, localPreview]);
  useEffect(() => {
    void loadMessages('switch');
    if (localPreview || (selectedGroupId === null && selectedDirectId === null)) return;
    let pollTimer: number | null = null;
    let reconnectTimer: number | null = null;
    let stopped = false;
    let pollInFlight = false;
    let pollFailures = 0;
    let reconnectFailures = 0;
    let streamController: AbortController | null = null;
    let streamConnecting = false;
    const clearTimers = () => {
      if (pollTimer !== null) window.clearTimeout(pollTimer);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      pollTimer = reconnectTimer = null;
    };
    const schedulePoll = (delay: number) => {
      if (stopped || document.visibilityState !== 'visible' || !navigator.onLine) return;
      pollTimer = window.setTimeout(poll, delay);
    };
    const poll = async () => {
      if (stopped || pollInFlight || document.visibilityState !== 'visible' || !navigator.onLine) return;
      pollInFlight = true;
      const succeeded = await loadMessages('poll');
      pollInFlight = false;
      pollFailures = succeeded ? 0 : Math.min(pollFailures + 1, 4);
      schedulePoll(pollFailures ? Math.min(30_000 * (2 ** pollFailures), 120_000) : 30_000);
    };
    const connectStream = async () => {
      if (stopped || streamConnecting || document.visibilityState !== 'visible' || !navigator.onLine) return;
      streamConnecting = true;
      const controller = new AbortController();
      streamController = controller;
      const scope = selectedGroupId !== null ? { groupId: selectedGroupId } : { directId: selectedDirectId! };
      const scopeKey = selectedGroupId !== null ? `group:${selectedGroupId}` : `direct:${selectedDirectId!}`;
      try {
        const previousCursor = communicationEventCursorRef.current.get(scopeKey) ?? 0;
        if (previousCursor > 0) {
          const recoveredEvents = await api.getCommunicationEventHistory(scope, previousCursor);
          if (recoveredEvents.length) {
            const latestRecoveredId = recoveredEvents.at(-1)?.id ?? previousCursor;
            communicationEventCursorRef.current.set(scopeKey, Math.max(previousCursor, latestRecoveredId));
            void loadMessages('poll');
          }
        }
        await api.watchCommunicationEvents(
          scope,
          (eventId) => {
            if (eventId) {
              const currentCursor = communicationEventCursorRef.current.get(scopeKey) ?? 0;
              communicationEventCursorRef.current.set(scopeKey, Math.max(currentCursor, eventId));
            }
            void loadMessages('poll');
          },
          controller.signal,
          (latestEventId) => {
            if (latestEventId) {
              const currentCursor = communicationEventCursorRef.current.get(scopeKey) ?? 0;
              communicationEventCursorRef.current.set(scopeKey, Math.max(currentCursor, latestEventId));
            }
          },
        );
        reconnectFailures = 0;
      } catch {
        if (!controller.signal.aborted) reconnectFailures = Math.min(reconnectFailures + 1, 5);
      } finally {
        if (streamController === controller) streamController = null;
        streamConnecting = false;
        if (!stopped && document.visibilityState === 'visible' && navigator.onLine) {
          const delay = Math.min(2_000 * (2 ** reconnectFailures), 30_000);
          reconnectTimer = window.setTimeout(() => { reconnectTimer = null; void connectStream(); }, delay);
        }
      }
    };
    const refreshWhenAvailable = () => {
      if (document.visibilityState !== 'visible' || !navigator.onLine) {
        clearTimers();
        streamController?.abort();
        return;
      }
      clearTimers();
      streamController?.abort();
      void poll();
      void connectStream();
    };
    schedulePoll(30_000);
    void connectStream();
    document.addEventListener('visibilitychange', refreshWhenAvailable);
    window.addEventListener('online', refreshWhenAvailable);
    window.addEventListener('offline', refreshWhenAvailable);
    return () => {
      stopped = true;
      clearTimers();
      streamController?.abort();
      document.removeEventListener('visibilitychange', refreshWhenAvailable);
      window.removeEventListener('online', refreshWhenAvailable);
      window.removeEventListener('offline', refreshWhenAvailable);
    };
  }, [loadMessages, localPreview, selectedGroupId, selectedDirectId]);

  const visibleGroups = useMemo(
    () => (Array.isArray(groups) ? groups : []).filter(group => group && `${group.name || ''} ${group.sector || ''} ${group.lastMessage?.body || ''}`.toLowerCase().includes(search.toLowerCase())),
    [groups, search],
  );
  const visibleDirects = useMemo(
    () => (Array.isArray(directs) ? directs : []).filter(conversation => conversation && `${conversation.name || ''} ${conversation.department || ''} ${conversation.lastMessage?.body || ''}`.toLowerCase().includes(search.toLowerCase())),
    [directs, search],
  );
  const visibleUsers = useMemo(
    () => (Array.isArray(directory) ? directory : []).filter(user => user && `${user.name || ''} ${user.department || ''}`.toLowerCase().includes(userSearch.toLowerCase())),
    [directory, userSearch],
  );
  const retryLists = async () => {
    setListsError(false);
    if (!groups.length && !directs.length) setListsLoading(true);
    try { await refreshLists(); }
    finally { setListsLoading(false); }
  };
  const openConversationInfo = async () => {
    setError('');
    setMessageDetails(null);
    setProfileUser(null);
    if (selectedGroupId !== null) {
      if (localPreview) { setGroupMembers(previewDirectory); setConversationInfoOpen(true); return; }
      try { setGroupMembers(await api.getCommunicationGroupMembers(selectedGroupId)); }
      catch (e: any) { setError(e.message); return; }
    } else if (selectedDirectId !== null) {
      const conversation = directs.find(item => (item.conversationId || (item as any).id) === selectedDirectId);
      if (conversation) setProfileUser({ id: conversation.userId, name: conversation.name, department: conversation.department, role: conversation.role, avatarUrl: conversation.avatarUrl });
    } else if (draftRecipient) {
      setProfileUser(draftRecipient);
    }
    setConversationInfoOpen(true);
  };
  const sendForward = async () => {
    if (!forwardingMessage || !forwardTarget) return;
    setError('');
    const forwardedBody = `Encaminhada de ${forwardingMessage.authorName}:\n${forwardingMessage.body}`.slice(0, 4000);
    try {
      const [kind, rawId] = forwardTarget.split(':');
      const targetId = Number(rawId);
      if (localPreview) {
        const forwarded: Message = { id: Date.now(), body: forwardedBody, authorUid: currentUser?.uid || 'dev-preview-admin', authorName: currentUser?.name || 'Administrador local', createdAt: new Date().toISOString() };
        if (kind === 'group') setGroups(previous => previous.map(group => group.id === targetId ? { ...group, lastMessage: forwarded } : group));
        else if (kind === 'direct') setDirects(previous => previous.map(conversation => conversation.conversationId === targetId ? { ...conversation, lastMessage: forwarded } : conversation));
        if (kind === 'group' && selectedGroupId === targetId || kind === 'direct' && selectedDirectId === targetId) setMessages(previous => [...previous, forwarded]);
        setForwardingMessage(null);
        setForwardTarget('');
        return;
      }
      if (kind === 'group') {
        const created = await api.sendCommunicationMessage(targetId, forwardedBody);
        const targetKey = `group:${targetId}`;
        if (created?.id) {
          patchCachedConversation<Message>(cacheScope, targetKey, (entry) => ({
            ...entry,
            messages: mergeMessages(entry.messages, [created]),
            lastSeenMessageId: created.id,
          }));
          if (selectedGroupId === targetId) {
            setMessages(previous => mergeMessages(previous, [created]));
          }
        }
      } else if (kind === 'direct') {
        const created = await api.sendCommunicationDirectMessage(targetId, forwardedBody);
        const targetKey = `direct:${targetId}`;
        if (created?.id) {
          patchCachedConversation<Message>(cacheScope, targetKey, (entry) => ({
            ...entry,
            messages: mergeMessages(entry.messages, [created]),
            lastSeenMessageId: created.id,
          }));
          if (selectedDirectId === targetId) {
            setMessages(previous => mergeMessages(previous, [created]));
          }
        }
      }
      setForwardingMessage(null);
      setForwardTarget('');
      await Promise.all([loadGroups(), loadDirects()]);
    } catch (e: any) { setError(e.message); }
  };

  const deleteMessage = async () => {
    if (!messageToDelete || deletingMessage) return;
    const target = messageToDelete;
    setDeletingMessage(true);
    setError('');
    try {
      if (!localPreview) {
        if (selectedGroupId !== null) await api.deleteCommunicationMessage(selectedGroupId, target.id);
        else if (selectedDirectId !== null) await api.deleteCommunicationDirectMessage(selectedDirectId, target.id);
        else return;
      }
      const deletedAt = new Date().toISOString();
      const markDeleted = (message: Message): Message => message.id === target.id
        ? { ...message, body: 'Mensagem apagada', hasAudio: false, hasImage: false, audioDurationMs: null, audioPreviewUrl: undefined, deletedAt }
        : message;
      const nextMessages = messagesRef.current.map(markDeleted);
      setMessages(nextMessages);
      messagesRef.current = nextMessages;
      const activeKey = selectedGroupId !== null ? `group:${selectedGroupId}` : selectedDirectId !== null ? `direct:${selectedDirectId}` : null;
      if (activeKey) {
        saveMessagesToCache(activeKey, nextMessages, hasOlderMessagesRef.current, deletedAt);
      }
      setGroups(previous => previous.map(group => group.lastMessage?.id === target.id ? { ...group, lastMessage: markDeleted(group.lastMessage) } : group));
      setDirects(previous => previous.map(conversation => conversation.lastMessage?.id === target.id ? { ...conversation, lastMessage: markDeleted(conversation.lastMessage) } : conversation));
      setReplyingTo(previous => previous?.id === target.id ? null : previous);
      setMessageDetails(previous => previous?.id === target.id ? null : previous);
      setMessageToDelete(null);
      if (!localPreview) await Promise.all([loadGroups(), loadDirects()]);
    } catch (e: any) {
      setError(e.message || 'Não foi possível apagar a mensagem.');
    } finally {
      setDeletingMessage(false);
    }
  };

  const editMessage = async () => {
    if (!messageToEdit || editingMessage) return;
    const body = messageEditBody.trim();
    if (!body || body.length > 4000) { setMessageEditError('A mensagem deve ter entre 1 e 4.000 caracteres.'); return; }
    if (body === messageToEdit.body) { setMessageToEdit(null); return; }
    setEditingMessage(true);
    setMessageEditError('');
    try {
      const editedAt = new Date().toISOString();
      const updated: Message = localPreview
        ? { ...messageToEdit, body, editedAt }
        : selectedGroupId !== null
          ? await api.editCommunicationGroupMessage(selectedGroupId, messageToEdit.id, body)
          : selectedDirectId !== null
            ? await api.editCommunicationDirectMessage(selectedDirectId, messageToEdit.id, body)
            : (() => { throw new Error('Conversa indisponível.'); })();
      const update = (message: Message) => message.id === updated.id ? { ...message, ...updated } : message;
      const nextMessages = messagesRef.current.map(update);
      setMessages(nextMessages);
      messagesRef.current = nextMessages;
      setSearchResults(previous => previous.map(update));
      const activeKey = selectedGroupId !== null ? `group:${selectedGroupId}` : selectedDirectId !== null ? `direct:${selectedDirectId}` : null;
      if (activeKey) saveMessagesToCache(activeKey, nextMessages, hasOlderMessagesRef.current);
      if (!localPreview) await Promise.all([loadGroups(), loadDirects()]);
      setMessageToEdit(null);
      setError('');
    } catch (e: any) {
      setMessageEditError(e?.message || 'Não foi possível editar a mensagem.');
    } finally {
      setEditingMessage(false);
    }
  };
  const openMessageEditor = (message: Message) => {
    setMessageToEdit(message);
    setMessageEditBody(message.body);
    setMessageEditError('');
  };

  const confirmConversationAction = async () => {
    if (!conversationAction || runningConversationAction) return;
    setRunningConversationAction(true);
    setError('');
    try {
      if (conversationAction === 'clear') {
        if (!localPreview) {
          if (selectedGroupId !== null) await api.clearCommunicationGroupHistory(selectedGroupId);
          else if (selectedDirectId !== null) await api.clearCommunicationDirectHistory(selectedDirectId);
        }
        setMessages([]);
        messagesRef.current = [];
        setSearchResults([]);
        setSearchTotal(0);
        setHasOlderMessages(false);
        setHasOlderSearchResults(false);
        setConversationSearchQuery('');
        setMessageDetails(null);
        setReplyingTo(null);
        const activeKey = selectedGroupId !== null ? `group:${selectedGroupId}` : selectedDirectId !== null ? `direct:${selectedDirectId}` : null;
        if (activeKey) saveMessagesToCache(activeKey, [], false);
        if (selectedGroupId !== null) setGroups(previous => previous.map(group => group.id === selectedGroupId ? { ...group, unreadCount: 0, lastMessage: null } : group));
        if (selectedDirectId !== null) setDirects(previous => previous.map(conversation => conversation.conversationId === selectedDirectId ? { ...conversation, unreadCount: 0, lastMessage: null } : conversation));
        if (!localPreview) await Promise.all([loadGroups(), loadDirects()]);
      } else {
        const groupId = selectedGroupId;
        const group = groups.find(item => item.id === groupId);
        if (groupId === null || !group?.canDelete) return;
        if (!localPreview) await api.deleteCommunicationGroup(groupId);
        removeCachedConversation(cacheScope, `group:${groupId}`);
        setGroups(previous => previous.filter(item => item.id !== groupId));
        clearSelection();
        setConversationInfoOpen(false);
        setProfileUser(null);
        if (!localPreview) await loadGroups();
      }
      setConversationAction(null);
    } catch (e: any) {
      setError(e.message || translateText('Não foi possível concluir a ação na conversa.'));
    } finally {
      setRunningConversationAction(false);
    }
  };

  const selectAssistant = (prompt?: string) => {
    pendingLatestScrollRef.current = null;
    setLightboxMessageId(null);
    setSelectedGroupId(null);
    setSelectedDirectId(null);
    setSelectedOccurrenceId(null);
    setDraftRecipient(null);
    setMessages([]);
    setBody('');
    setPendingImageFiles(null);
    setReplyingTo(null);
    setMessageDetails(null);
    setConversationInfoOpen(false);
    setProfileUser(null);
    setAssistantForward(null);
    setAssistantActive(true);
    if (prompt) setAssistantPrompt(prompt);
  };

  const forwardMessageToAssistant = async (message: Message) => {
    const sourceGroupId = selectedGroupId;
    const sourceDirectId = selectedDirectId;
    const expectsImage = Boolean(!message.deletedAt && (message.imagePreviewUrl || message.hasImage));
    const forwardId = `fwd-${message.id}-${Date.now()}`;

    selectAssistant();
    setAssistantForward({
      id: forwardId,
      authorName: message.authorName,
      body: message.hasAudio ? '' : message.body,
      createdAt: message.createdAt,
      hasImage: expectsImage,
      hasAudio: Boolean(message.hasAudio),
      imageLoading: expectsImage,
      imageError: false,
    });

    if (!expectsImage) return;

    let tempObjectUrl: string | null = null;
    try {
      let sourceUrl = message.imagePreviewUrl || '';
      if (!sourceUrl) {
        if (sourceGroupId !== null) {
          sourceUrl = await api.getCommunicationGroupImage(sourceGroupId, message.id);
          tempObjectUrl = sourceUrl;
        } else if (sourceDirectId !== null) {
          sourceUrl = await api.getCommunicationDirectImage(sourceDirectId, message.id);
          tempObjectUrl = sourceUrl;
        }
      }
      if (!sourceUrl) throw new Error('Image source unavailable');

      let preparedFile: File;
      if (message.drawingData?.strokes?.length) {
        const blob = await renderImageUrlToPngBlob(sourceUrl, message.drawingData.strokes);
        preparedFile = new File([blob], `encaminhada-${message.id}.png`, { type: 'image/png' });
      } else {
        const response = await fetch(sourceUrl);
        if (!response.ok) throw new Error('Image fetch failed');
        const rawBlob = await response.blob();
        const mime = rawBlob.type || message.imageMimeType || 'image/jpeg';
        const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';
        const rawFile = new File([rawBlob], `encaminhada-${message.id}.${ext}`, { type: mime });
        const normalized = await normalizeImageFilesForUpload([rawFile]);
        preparedFile = normalized[0] || rawFile;
      }

      setAssistantForward((prev) =>
        prev && prev.id === forwardId
          ? { ...prev, imageFiles: [preparedFile], imageLoading: false, imageError: false }
          : prev,
      );
    } catch {
      setAssistantForward((prev) =>
        prev && prev.id === forwardId
          ? { ...prev, imageLoading: false, imageError: true }
          : prev,
      );
    } finally {
      if (tempObjectUrl) URL.revokeObjectURL(tempObjectUrl);
    }
  };

  const clearSelection = () => {
    pendingLatestScrollRef.current = null;
    setLightboxMessageId(null);
    setSelectedGroupId(null);
    setSelectedDirectId(null);
    setSelectedOccurrenceId(null);
    setDraftRecipient(null);
    setAssistantActive(false);
    setAssistantForward(null);
    setMessages([]);
    setBody('');
    setPendingImageFiles(null);
    setReplyingTo(null);
  };
  const openCreateGroup = async () => {
    setError('');
    setName('');
    setSector('');
    setMemberIds([]);
    setUserSearch('');
    setNewGroup(true);
    await loadDirectory();
  };
  const openNewConversation = async () => {
    setError('');
    setUserSearch('');
    setNewConversation(true);
    await loadDirectory();
  };
  const createGroup = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    try {
      if (localPreview) {
        const created: Group = { id: Date.now(), name, sector, createdAt: new Date().toISOString(), unreadCount: 0, canDelete: true, lastMessage: null };
        setGroups(previous => [created, ...previous]);
        setNewGroup(false);
        setSection('groups');
        clearSelection();
        setSelectedGroupId(created.id);
        return;
      }
      const group = await api.createCommunicationGroup(name, sector, memberIds);
      setNewGroup(false);
      setSection('groups');
      clearSelection();
      setSelectedGroupId(group.id);
      await loadGroups();
    } catch (e: any) { setError(e.message); }
  };
  const sendAudioMessage = async (audio: Blob, duration: number) => {
    if (localPreview) {
      const audioPreviewUrl = URL.createObjectURL(audio);
      previewAudioUrlsRef.current.push(audioPreviewUrl);
      const message: Message = { id: Date.now(), body: 'Áudio', authorUid: currentUser?.uid || 'dev-preview-admin', authorName: currentUser?.name || 'Administrador local', createdAt: new Date().toISOString(), hasAudio: true, audioDurationMs: duration, audioPreviewUrl };
      const nextMessages = [...messagesRef.current, message];
      setMessages(nextMessages);
      messagesRef.current = nextMessages;
      if (selectedGroupId !== null) {
        saveMessagesToCache(`group:${selectedGroupId}`, nextMessages, hasOlderMessagesRef.current);
        setGroups(previous => previous.map(group => group.id === selectedGroupId ? { ...group, lastMessage: message } : group));
      }
      if (selectedDirectId !== null) {
        saveMessagesToCache(`direct:${selectedDirectId}`, nextMessages, hasOlderMessagesRef.current);
        setDirects(previous => previous.map(conversation => conversation.conversationId === selectedDirectId ? { ...conversation, lastMessage: message } : conversation));
      }
      return;
    }
    if (storageStatus?.degradedMode && !localPreview) {
      throw new Error(translateText('Armazenamento quase cheio - envie só texto por enquanto'));
    }
    try {
      if (selectedGroupId !== null) {
        const created = await api.sendCommunicationGroupAudio(selectedGroupId, audio, duration);
        const nextMessages = mergeMessages(messagesRef.current, [created]);
        setMessages(nextMessages);
        messagesRef.current = nextMessages;
        saveMessagesToCache(`group:${selectedGroupId}`, nextMessages, hasOlderMessagesRef.current);
        await loadGroups();
      } else if (selectedDirectId !== null) {
        const created = await api.sendCommunicationDirectAudio(selectedDirectId, audio, duration);
        const nextMessages = mergeMessages(messagesRef.current, [created]);
        setMessages(nextMessages);
        messagesRef.current = nextMessages;
        saveMessagesToCache(`direct:${selectedDirectId}`, nextMessages, hasOlderMessagesRef.current);
        await loadDirects();
      }
    } catch (err: any) {
      if (err?.status === 507 || err?.code === 'STORAGE_DEGRADED_MODE' || String(err?.message || '').includes('Armazenamento quase cheio')) {
        void api.getStorageStatus().then(setStorageStatus).catch(() => undefined);
        setStorageStatus((prev) => prev ? { ...prev, degradedMode: true, warningThresholdReached: true } : prev);
      }
      throw err;
    }
  };
  const openImagePreviewModal = useCallback(async (files: File[]) => {
    if (!files.length || sendingMessage) return;
    if (!localPreview && storageStatus?.degradedMode) {
      setError(translateText('Armazenamento quase cheio - envie só texto por enquanto'));
      return;
    }
    const normalized = await normalizeImageFilesForUpload(files);
    if (!normalized.length) {
      setError(translateText('Formato não suportado. Envie uma imagem PNG, JPEG ou WebP.'));
      return;
    }
    setError('');
    setPendingImageFiles((prev) => (prev && prev.length ? [...prev, ...normalized] : normalized));
  }, [sendingMessage, localPreview, storageStatus?.degradedMode]);

  const canPasteChatImage = Boolean(
    (selectedGroupId !== null || selectedDirectId !== null || draftRecipient !== null)
    && !(!localPreview && storageStatus?.degradedMode)
    && !assistantActive
    && selectedOccurrenceId === null
    && lightboxMessageId === null
    && !newGroup
    && !newConversation
    && !forwardingMessage
    && !conversationAction
    && !messageToDelete
    && !convertTarget
    && !sendingMessage,
  );

  useEffect(() => {
    if (!canPasteChatImage) return;
    const onWindowPaste = (event: ClipboardEvent) => {
      const images = extractClipboardImageFiles(event.clipboardData);
      if (!images.length) return;
      event.preventDefault();
      void openImagePreviewModal(images);
    };
    window.addEventListener('paste', onWindowPaste);
    return () => window.removeEventListener('paste', onWindowPaste);
  }, [canPasteChatImage, openImagePreviewModal]);

  const sendPreparedImages = async (preparedItems: PreparedImageUpload[]) => {
    if (!preparedItems.length) return;
    for (const item of preparedItems) {
      if (item.file.size > 5 * 1024 * 1024) {
        throw new Error(translateText('A imagem excede o limite máximo de 5 MB.'));
      }
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(item.file.type)) {
        throw new Error(translateText('Formato não suportado. Envie uma imagem PNG, JPEG ou WebP.'));
      }
    }
    setError('');
    setSendingMessage(true);
    try {
      if (localPreview) {
        const createdList: Message[] = preparedItems.map((item, idx) => {
          const imagePreviewUrl = URL.createObjectURL(item.file);
          previewAudioUrlsRef.current.push(imagePreviewUrl);
          return {
            id: Date.now() + idx,
            body: item.caption || 'Imagem anexada',
            authorUid: currentUser?.uid || 'dev-preview-admin',
            authorName: currentUser?.name || 'Administrador local',
            createdAt: new Date().toISOString(),
            hasImage: true,
            attachmentType: 'IMAGE',
            imageMimeType: item.file.type,
            imageSizeBytes: item.file.size,
            imagePreviewUrl,
          };
        });
        const latestMsg = createdList[createdList.length - 1];
        const nextMessages = [...messagesRef.current, ...createdList];
        setMessages(nextMessages);
        messagesRef.current = nextMessages;
        if (selectedGroupId !== null) {
          saveMessagesToCache(`group:${selectedGroupId}`, nextMessages, hasOlderMessagesRef.current);
          setGroups((previous) => previous.map((group) => group.id === selectedGroupId ? { ...group, lastMessage: latestMsg } : group));
        }
        if (selectedDirectId !== null) {
          saveMessagesToCache(`direct:${selectedDirectId}`, nextMessages, hasOlderMessagesRef.current);
          setDirects((previous) => previous.map((conversation) => conversation.conversationId === selectedDirectId ? { ...conversation, lastMessage: latestMsg } : conversation));
        }
        setBody('');
        setPendingImageFiles(null);
        return;
      }

      if (selectedGroupId !== null) {
        const createdList: Message[] = [];
        for (const item of preparedItems) {
          createdList.push(await api.sendCommunicationGroupImage(selectedGroupId, item.file, item.caption));
        }
        const nextMessages = mergeMessages(messagesRef.current, createdList);
        setMessages(nextMessages);
        messagesRef.current = nextMessages;
        saveMessagesToCache(`group:${selectedGroupId}`, nextMessages, hasOlderMessagesRef.current);
        setBody('');
        setPendingImageFiles(null);
        await loadGroups();
      } else if (selectedDirectId !== null) {
        const createdList: Message[] = [];
        for (const item of preparedItems) {
          createdList.push(await api.sendCommunicationDirectImage(selectedDirectId, item.file, item.caption));
        }
        const nextMessages = mergeMessages(messagesRef.current, createdList);
        setMessages(nextMessages);
        messagesRef.current = nextMessages;
        saveMessagesToCache(`direct:${selectedDirectId}`, nextMessages, hasOlderMessagesRef.current);
        setBody('');
        setPendingImageFiles(null);
        await loadDirects();
      } else if (draftRecipient) {
        const started = await api.startCommunicationDirectConversation(draftRecipient.id);
        loadedConversationRef.current = `direct:${started.conversationId}`;
        setSelectedDirectId(started.conversationId);
        setDraftRecipient(null);
        const createdList: Message[] = [];
        for (const item of preparedItems) {
          createdList.push(await api.sendCommunicationDirectImage(started.conversationId, item.file, item.caption));
        }
        const nextMessages = mergeMessages([], createdList);
        setMessages(nextMessages);
        messagesRef.current = nextMessages;
        saveMessagesToCache(`direct:${started.conversationId}`, nextMessages, false);
        setBody('');
        setPendingImageFiles(null);
        await loadDirects();
      }
    } catch (e: any) {
      if (e?.status === 507 || e?.code === 'STORAGE_DEGRADED_MODE' || String(e?.message || '').includes('Armazenamento quase cheio')) {
        void api.getStorageStatus().then(setStorageStatus).catch(() => undefined);
        setStorageStatus((prev) => prev ? { ...prev, degradedMode: true, warningThresholdReached: true } : prev);
      }
      const msg = e?.message || translateText('Não foi possível enviar a imagem.');
      setError(msg);
      throw new Error(msg);
    } finally {
      setSendingMessage(false);
    }
  };

  const sendPreparedAttachments = async (files: File[]) => {
    if (!files.length) return;
    if (files.some(file => file.size > 10 * 1024 * 1024)) { setError(translateText('O arquivo excede o limite máximo de 10 MB.')); return; }
    setError('');
    setSendingMessage(true);
    try {
      const uploaded: Message[] = [];
      const upload = async (file: File, directId: number | null, groupId: number | null): Promise<Message> => {
        if (localPreview) return { id: Date.now() + uploaded.length, body: file.name, attachmentFileName: file.name, attachmentType: 'FILE', hasFile: true, authorUid: currentUser?.uid || 'dev-preview-admin', authorName: currentUser?.name || 'Administrador local', createdAt: new Date().toISOString(), imageSizeBytes: file.size };
        if (groupId !== null) return api.sendCommunicationGroupAttachment(groupId, file);
        if (directId !== null) return api.sendCommunicationDirectAttachment(directId, file);
        throw new Error('Selecione uma conversa antes de anexar o arquivo.');
      };
      let groupId = selectedGroupId, directId = selectedDirectId;
      if (groupId === null && directId === null && draftRecipient && !localPreview) {
        const started = await api.startCommunicationDirectConversation(draftRecipient.id);
        directId = started.conversationId;
        setSelectedDirectId(directId);
        setDraftRecipient(null);
        loadedConversationRef.current = `direct:${directId}`;
      }
      for (const file of files) uploaded.push(await upload(file, directId, groupId));
      const nextMessages = mergeMessages(messagesRef.current, uploaded);
      setMessages(nextMessages);
      messagesRef.current = nextMessages;
      const activeKey = groupId !== null ? `group:${groupId}` : directId !== null ? `direct:${directId}` : null;
      if (activeKey) saveMessagesToCache(activeKey, nextMessages, hasOlderMessagesRef.current);
      if (groupId !== null) { setGroups(previous => previous.map(group => group.id === groupId ? { ...group, lastMessage: uploaded[uploaded.length - 1] } : group)); if (!localPreview) await loadGroups(); }
      else if (directId !== null) { setDirects(previous => previous.map(conversation => conversation.conversationId === directId ? { ...conversation, lastMessage: uploaded[uploaded.length - 1] } : conversation)); if (!localPreview) await loadDirects(); }
    } catch (e: any) {
      if (e?.status === 507 || e?.code === 'STORAGE_DEGRADED_MODE') { void api.getStorageStatus().then(setStorageStatus).catch(() => undefined); }
      setError(e?.message || translateText('Não foi possível enviar o arquivo.'));
    } finally { setSendingMessage(false); }
  };

  const startConversation = (user: DirectoryUser) => {
    const existing = directs.find(conversation => conversation.userId === user.id);
    const existingId = existing ? (existing.conversationId || (existing as any).id) : null;
    setLightboxMessageId(null);
    setSection('conversations');
    setSelectedGroupId(null);
    setSelectedDirectId(existingId);
    if (existingId) {
      hydrateConversationSelection(`direct:${existingId}`);
      if (!localPreview && (existing?.unreadCount || 0) > 0) {
        void api.markCommunicationDirectRead(existingId).then(loadDirects).catch(() => undefined);
      }
    } else {
      hydrateConversationSelection(null);
    }
    setDraftRecipient(existing ? null : user);
    setBody('');
    setPendingImageFiles(null);
    setReplyingTo(null);
    setNewConversation(false);
  };
  const send = async () => {
    if (sendingMessage) return;
    const messageBody = body.trim();
    if (!messageBody) return;
    const mentionedUserIds = directory.filter(user => messageBody.toLocaleLowerCase().includes(`@${user.name.toLocaleLowerCase()}`)).map(user => user.id);
    const pendingTarget = selectedGroupId !== null
      ? { kind: 'group' as const, conversationId: selectedGroupId }
      : selectedDirectId !== null
        ? { kind: 'direct' as const, conversationId: selectedDirectId }
        : null;
    const matchingPending = pendingTarget
      ? pendingTextQueue.find(item => item.kind === pendingTarget.kind && item.conversationId === pendingTarget.conversationId && item.body === messageBody)
      : null;
    const clientMessageId = matchingPending?.clientMessageId || (typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const removePending = () => { if (matchingPending) setPendingTextQueue(previous => previous.filter(item => item.clientMessageId !== matchingPending.clientMessageId)); };
    setSendingMessage(true);
    setError('');
    try {
      if (localPreview) {
        const created: Message = { id: Date.now(), body: messageBody, authorUid: currentUser?.uid || 'dev-preview-admin', authorName: currentUser?.name || 'Administrador local', createdAt: new Date().toISOString(), replyToMessageId: replyingTo?.id };
        let targetDirectId = selectedDirectId;
        if (draftRecipient) {
          targetDirectId = Date.now();
          loadedConversationRef.current = `direct:${targetDirectId}`;
          setSelectedDirectId(targetDirectId);
          setDirects(previous => [{ conversationId: targetDirectId!, userId: draftRecipient.id, name: draftRecipient.name, department: draftRecipient.department, role: draftRecipient.role, avatarUrl: draftRecipient.avatarUrl, createdAt: created.createdAt, lastMessage: created, unreadCount: 0 }, ...previous]);
          setDraftRecipient(null);
        }
        const nextMessages = [...messagesRef.current, created];
        setMessages(nextMessages);
        messagesRef.current = nextMessages;
        if (selectedGroupId !== null) {
          saveMessagesToCache(`group:${selectedGroupId}`, nextMessages, hasOlderMessagesRef.current);
          setGroups(previous => previous.map(group => group.id === selectedGroupId ? { ...group, lastMessage: created } : group));
        } else if (targetDirectId !== null) {
          saveMessagesToCache(`direct:${targetDirectId}`, nextMessages, hasOlderMessagesRef.current);
          setDirects(previous => previous.map(conversation => conversation.conversationId === targetDirectId ? { ...conversation, lastMessage: created } : conversation));
        }
        setBody('');
        setReplyingTo(null);
        return;
      }
      if (selectedGroupId !== null) {
        const targetKey = `group:${selectedGroupId}`;
        pendingLatestScrollRef.current = targetKey;
        const created = await api.sendCommunicationMessage(selectedGroupId, messageBody, replyingTo?.id, clientMessageId, mentionedUserIds);
        removePending();
        setBody('');
        setReplyingTo(null);
        const nextMessages = created?.id ? mergeMessages(messagesRef.current, [created]) : await api.getCommunicationMessages(selectedGroupId);
        setMessages(nextMessages);
        messagesRef.current = nextMessages;
        saveMessagesToCache(targetKey, nextMessages, hasOlderMessagesRef.current);
        await loadGroups();
      } else if (selectedDirectId !== null) {
        const targetKey = `direct:${selectedDirectId}`;
        pendingLatestScrollRef.current = targetKey;
        const created = await api.sendCommunicationDirectMessage(selectedDirectId, messageBody, replyingTo?.id, clientMessageId, mentionedUserIds);
        removePending();
        setBody('');
        setReplyingTo(null);
        const nextMessages = created?.id ? mergeMessages(messagesRef.current, [created]) : await api.getCommunicationDirectMessages(selectedDirectId);
        setMessages(nextMessages);
        messagesRef.current = nextMessages;
        saveMessagesToCache(targetKey, nextMessages, hasOlderMessagesRef.current);
        await loadDirects();
      } else if (draftRecipient) {
        const started = await api.startCommunicationDirectMessage(draftRecipient.id, messageBody, clientMessageId, mentionedUserIds);
        const targetKey = `direct:${started.conversationId}`;
        loadedConversationRef.current = targetKey;
        pendingLatestScrollRef.current = targetKey;
        setSelectedDirectId(started.conversationId);
        setDraftRecipient(null);
        setBody('');
        setReplyingTo(null);
        const nextMessages = started?.message?.id ? [started.message] : await api.getCommunicationDirectMessages(started.conversationId);
        setMessages(nextMessages);
        messagesRef.current = nextMessages;
        saveMessagesToCache(targetKey, nextMessages, false);
        await loadDirects();
      }
    } catch (e: any) {
      if (pendingTarget) {
        setPendingTextQueue(previous => previous.some(item => item.clientMessageId === clientMessageId) ? previous : [...previous, { ...pendingTarget, body: messageBody, replyToMessageId: replyingTo?.id ?? null, clientMessageId, mentionedUserIds, createdAt: new Date().toISOString() }].slice(-20));
      }
      setError(e.message || 'Não foi possível enviar a mensagem.');
    }
    finally { setSendingMessage(false); }
  };

  const flushPendingMessages = useCallback(async () => {
    if (flushingPendingRef.current || !pendingTextQueue.length || !navigator.onLine || localPreview) return;
    flushingPendingRef.current = true;
    try {
      for (const item of pendingTextQueue) {
        try {
          if (item.kind === 'group') await api.sendCommunicationMessage(item.conversationId, item.body, item.replyToMessageId, item.clientMessageId, item.mentionedUserIds);
          else await api.sendCommunicationDirectMessage(item.conversationId, item.body, item.replyToMessageId, item.clientMessageId, item.mentionedUserIds);
          setPendingTextQueue(previous => previous.filter(candidate => candidate.clientMessageId !== item.clientMessageId));
        } catch { break; }
      }
      void loadMessages('poll');
    } finally { flushingPendingRef.current = false; }
  }, [pendingTextQueue, localPreview, loadMessages]);
  useEffect(() => {
    const retry = () => { void flushPendingMessages(); };
    window.addEventListener('online', retry);
    if (navigator.onLine) retry();
    return () => window.removeEventListener('online', retry);
  }, [flushPendingMessages]);

  const toggleMessageReaction = async (message: Message, emoji: string) => {
    const groupId = selectedGroupId;
    const directId = selectedDirectId;
    if (groupId === null && directId === null) return;
    const reactionKey = `${groupId === null ? `direct:${directId}` : `group:${groupId}`}:${message.id}:${emoji}`;
    if (pendingReactionsRef.current.has(reactionKey)) return;
    pendingReactionsRef.current.add(reactionKey);
    const existing = message.reactions?.find(reaction => reaction.emoji === emoji);
    const remove = Boolean(existing?.reactedByMe);
    const updateMessage = (item: Message) => {
      if (item.id !== message.id) return item;
      const reactions = [...(item.reactions || [])];
      const index = reactions.findIndex(reaction => reaction.emoji === emoji);
      if (remove && index >= 0) {
        const current = reactions[index];
        if (current.count <= 1) reactions.splice(index, 1);
        else reactions[index] = { ...current, count: current.count - 1, reactedByMe: false };
      } else if (!remove) {
        if (index >= 0) reactions[index] = { ...reactions[index], count: reactions[index].count + 1, reactedByMe: true };
        else reactions.push({ emoji, count: 1, reactedByMe: true });
      }
      return { ...item, reactions };
    };
    try {
      if (!localPreview) {
        if (groupId !== null) {
          if (remove) await api.removeCommunicationGroupReaction(groupId, message.id, emoji);
          else await api.addCommunicationGroupReaction(groupId, message.id, emoji);
        } else if (directId !== null) {
          if (remove) await api.removeCommunicationDirectReaction(directId, message.id, emoji);
          else await api.addCommunicationDirectReaction(directId, message.id, emoji);
        }
      }
      const nextMessages = messagesRef.current.map(updateMessage);
      setMessages(nextMessages);
      messagesRef.current = nextMessages;
      const targetKey = groupId !== null ? `group:${groupId}` : `direct:${directId}`;
      saveMessagesToCache(targetKey, nextMessages, hasOlderMessagesRef.current);
    } catch (e: any) {
      setError(e.message || 'Não foi possível atualizar a reação.');
    } finally {
      pendingReactionsRef.current.delete(reactionKey);
    }
  };

  const saveMessageDrawing = async (messageId: number, drawingData: DrawingOverlayData) => {
    const groupId = selectedGroupId;
    const directId = selectedDirectId;
    if (groupId === null && directId === null) throw new Error(translateText('Abra uma conversa antes de salvar a edição.'));

    if (!localPreview) {
      if (groupId !== null) await api.saveCommunicationGroupDrawing(groupId, messageId, drawingData);
      else if (directId !== null) await api.saveCommunicationDirectDrawing(directId, messageId, drawingData);
    }

    const updated = { ...drawingData, updatedAt: drawingData.updatedAt || new Date().toISOString() };
    const patchDrawing = (item: Message): Message => item.id === messageId ? { ...item, drawingData: updated } : item;
    const nextMessages = messagesRef.current.map(patchDrawing);
    messagesRef.current = nextMessages;
    setMessages(nextMessages);
    setSearchResults((previous) => previous.map(patchDrawing));
    const targetKey = groupId !== null ? `group:${groupId}` : `direct:${directId}`;
    saveMessagesToCache(targetKey, nextMessages, hasOlderMessagesRef.current);
  };

  const visibleOccurrences = useMemo(
    () => occurrences.filter((occ) => {
      const q = search.trim().toLowerCase();
      if (!q) return true;
      return `${occ.code || ''} ${occ.numeroOp || ''} ${occ.pvNumber || ''} ${occ.componentCode || ''} ${occ.sector || ''} ${occ.occurrenceType || ''} ${occ.description || ''}`
        .toLowerCase()
        .includes(q);
    }),
    [occurrences, search],
  );
  const openOccurrencesCount = useMemo(
    () => occurrences.filter((occ) => !['CLOSED', 'CONCLUIDA', 'CANCELADA'].includes(occ.status)).length,
    [occurrences],
  );
  const linkedOccurrence = useMemo(() => {
    const kind = selectedGroupId !== null ? 'group' : selectedDirectId !== null ? 'direct' : null;
    if (!kind || !messages.length || !occurrences.length) return null;
    const messageIds = new Set(messages.map((m) => m.id));
    const directMatch = occurrences.find(
      (occ) => occ.sourceMessageKind === kind && occ.sourceMessageId && messageIds.has(occ.sourceMessageId),
    );
    if (directMatch) return directMatch;
    const recentBodies = messages.slice(-15).map((m) => m.body || '').join(' ');
    return occurrences.find(
      (occ) =>
        !['CLOSED', 'CONCLUIDA', 'CANCELADA'].includes(occ.status)
        && ((occ.numeroOp && recentBodies.includes(occ.numeroOp)) || (occ.code && recentBodies.includes(occ.code))),
    ) || null;
  }, [occurrences, messages, selectedGroupId, selectedDirectId]);

  const openConvertFromConversation = () => {
    const latestTextMessage = [...messages].reverse().find((m) => !m.deletedAt && !m.hasAudio && m.body?.trim());
    const fallbackSnippet = messages
      .filter((m) => !m.deletedAt && !m.hasAudio && m.body?.trim())
      .slice(-3)
      .map((m) => `${m.authorName}: ${m.body}`)
      .join('\n');
    setConvertTarget({
      sourceKind: selectedGroupId !== null ? 'group' : selectedDirectId !== null ? 'direct' : null,
      sourceMessageId: latestTextMessage?.id ?? null,
      initialText: latestTextMessage?.body || fallbackSnippet || '',
    });
  };

  const selectedGroup = groups.find(group => group.id === selectedGroupId);
  const selectedDirect = directs.find(conversation => (conversation.conversationId || (conversation as any).id) === selectedDirectId);
  const directTitle = selectedDirect?.name || draftRecipient?.name;
  const directDepartment = selectedDirect?.department || draftRecipient?.department;
  const unreadGroupTotal = groups.reduce((total, group) => total + (group.unreadCount || 0), 0);
  const unreadDirectTotal = directs.reduce((total, conversation) => total + (conversation.unreadCount || 0), 0);
  const activeSearchQuery = conversationSearchQuery.trim();
  const searchingEntireHistory = Boolean(activeSearchQuery) && !localPreview;
  const displayedMessages = searchingEntireHistory ? searchResults : messages;
  const displayedHasOlder = searchingEntireHistory ? hasOlderSearchResults : hasOlderMessages;
  const displayedSearchLoading = searchingEntireHistory && searchLoading;
  const searchResultCount = localPreview ? messages.filter(message => `${message.body} ${message.authorName}`.toLocaleLowerCase().includes(activeSearchQuery.toLocaleLowerCase())).length : searchResults.length;
  const searchResultTotal = localPreview ? messages.length : searchTotal;

  const authorAvatarMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of directs) {
      if (item.name && item.avatarUrl) map.set(item.name, item.avatarUrl);
    }
    for (const item of directory) {
      if (item.name && item.avatarUrl) map.set(item.name, item.avatarUrl);
    }
    for (const item of groupMembers) {
      if (item.name && item.avatarUrl) map.set(item.name, item.avatarUrl);
    }
    return map;
  }, [directs, directory, groupMembers]);

  const lightboxMediaItems = useMemo<MediaLightboxItem[]>(() => {
    return displayedMessages
      .filter((msg) => !msg.deletedAt && Boolean(msg.imagePreviewUrl || msg.hasImage))
      .map((msg) => ({
        id: msg.id,
        body: msg.body,
        authorUid: msg.authorUid,
        authorName: msg.authorName,
        authorAvatarUrl:
          msg.authorUid === currentUid
            ? currentUser?.avatarUrl || null
            : authorAvatarMap.get(msg.authorName) || null,
        createdAt: msg.createdAt,
        drawingData: msg.drawingData,
        imagePreviewUrl: msg.imagePreviewUrl,
        imageMimeType: msg.imageMimeType,
        reactions: msg.reactions,
      }));
  }, [displayedMessages, currentUid, currentUser?.avatarUrl, authorAvatarMap]);

  const locateMessageInChat = useCallback((messageId: number) => {
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
    }
    setHighlightedMessageId(messageId);
    const tryScroll = (attemptsLeft: number) => {
      const target = messageListRef.current?.querySelector(`[data-message-id="${messageId}"]`);
      if (target instanceof HTMLElement) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else if (attemptsLeft > 0) {
        requestAnimationFrame(() => tryScroll(attemptsLeft - 1));
      }
    };
    requestAnimationFrame(() => tryScroll(4));
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedMessageId(null);
      highlightTimerRef.current = null;
    }, 2600);
  }, []);

  useEffect(() => {
    const pendingId = pendingGlobalSearchMessageRef.current;
    if (pendingId === null || !displayedMessages.some((message) => message.id === pendingId)) return;
    pendingGlobalSearchMessageRef.current = null;
    locateMessageInChat(pendingId);
  }, [displayedMessages, locateMessageInChat]);

  const runGlobalMessageSearch = async (loadMore = false) => {
    const query = loadMore ? globalSearchQuery : search.trim();
    if (query.length < 2 || globalSearchLoading) return;
    const offset = loadMore ? globalSearchNextOffset : 0;
    if (loadMore && offset === null) return;
    const requestId = ++globalSearchRequestRef.current;
    setGlobalSearchActive(true);
    setGlobalSearchQuery(query);
    setGlobalSearchError('');
    setGlobalSearchLoading(true);
    if (!loadMore) setGlobalSearchResults([]);
    try {
      if (localPreview) {
        await waitForPreview(180);
        const sample = [
          ...previewConversationMessages('group:1', currentUser).map((message) => ({ sourceKind: 'group' as const, messageId: message.id, conversationId: 1, conversationName: 'Comunicação da Produção', conversationSubtitle: 'Sinalização', authorName: message.authorName, body: message.body, createdAt: message.createdAt })),
          ...previewConversationMessages('direct:11', currentUser).map((message) => ({ sourceKind: 'direct' as const, messageId: message.id, conversationId: 11, conversationName: 'Marcos Oliveira', conversationSubtitle: 'Sinalização', authorName: message.authorName, body: message.body, createdAt: message.createdAt })),
        ].filter((item) => `${item.body} ${item.authorName} ${item.conversationName}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
        if (requestId === globalSearchRequestRef.current) {
          setGlobalSearchResults((previous) => loadMore ? [...previous, ...sample.slice(offset || 0, (offset || 0) + 20)] : sample.slice(0, 20));
          setGlobalSearchNextOffset(null);
        }
        return;
      }
      const page = await api.searchCommunicationMessages(query, offset || 0);
      if (requestId === globalSearchRequestRef.current) {
        setGlobalSearchResults((previous) => loadMore ? [...previous, ...page.items] : page.items);
        setGlobalSearchNextOffset(page.nextOffset);
      }
    } catch (e: any) {
      if (requestId === globalSearchRequestRef.current) setGlobalSearchError(e?.message || 'Não foi possível pesquisar as mensagens.');
    } finally {
      if (requestId === globalSearchRequestRef.current) setGlobalSearchLoading(false);
    }
  };

  const loadLightboxImageUrl = useCallback(async (messageId: number) => {
    const match = displayedMessages.find((item) => item.id === messageId) || messagesRef.current.find((item) => item.id === messageId);
    if (match?.imagePreviewUrl) return match.imagePreviewUrl;
    if (selectedGroupId !== null) return api.getCommunicationGroupImage(selectedGroupId, messageId);
    if (selectedDirectId !== null) return api.getCommunicationDirectImage(selectedDirectId, messageId);
    throw new Error('Conversa indisponível.');
  }, [displayedMessages, selectedGroupId, selectedDirectId]);

  return <section data-theme-communications-root className="relative flex h-[100dvh] w-full min-w-0 flex-col overflow-hidden bg-white text-[#263548]">
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <nav data-theme-communications-rail aria-label={translateText('Navegação da comunicação')} className="hidden w-16 shrink-0 flex-col items-center border-r border-[#263548] bg-[#111820] py-3 md:flex">
        <button type="button" onClick={onBack} title={translateText('Voltar ao sistema')} aria-label={translateText('Voltar ao sistema')} className="mb-4 flex h-10 w-10 items-center justify-center rounded-xl text-slate-300 transition-colors hover:bg-[#263548] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"><ArrowLeft size={19}/></button>
        <div className="mb-3 w-8 border-t border-[#263548]" />
        <button type="button" onClick={() => { setSection('conversations'); clearSelection(); }} aria-current={section === 'conversations' && !assistantActive ? 'page' : undefined} title={translateText('Conversas')} aria-label={translateText('Conversas')} className={`mb-2 flex h-10 w-10 items-center justify-center rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${section === 'conversations' && !assistantActive ? 'bg-[#263548] text-[#FFAA00]' : 'text-slate-300 hover:bg-[#263548] hover:text-white'}`}><MessageCircle size={19}/></button>
        <button type="button" onClick={() => { setSection('groups'); clearSelection(); }} aria-current={section === 'groups' && !assistantActive ? 'page' : undefined} title={translateText('Grupos')} aria-label={translateText('Grupos')} className={`mb-2 flex h-10 w-10 items-center justify-center rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${section === 'groups' && !assistantActive ? 'bg-[#263548] text-[#FFAA00]' : 'text-slate-300 hover:bg-[#263548] hover:text-white'}`}><Users size={19}/></button>
        <button type="button" onClick={() => { setSection('occurrences'); clearSelection(); }} aria-current={section === 'occurrences' && !assistantActive ? 'page' : undefined} title={translateText('Ocorrências')} aria-label={translateText('Ocorrências')} className={`relative flex h-10 w-10 items-center justify-center rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${section === 'occurrences' && !assistantActive ? 'bg-[#263548] text-[#FFAA00]' : 'text-slate-300 hover:bg-[#263548] hover:text-white'}`}><AlertTriangle size={19}/>{openOccurrencesCount > 0 && <b className="absolute -right-1 -top-1 min-w-4 rounded-full bg-[#FFAA00] px-1 text-center text-[9px] leading-4 text-[#151C25]">{openOccurrencesCount}</b>}</button>
        <button type="button" onClick={() => selectAssistant()} title={translateText('Assistente Flash')} aria-label={translateText('Assistente Flash')} className={`mt-2 flex h-10 w-10 items-center justify-center rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${assistantActive ? 'bg-[#263548] text-[#FFAA00]' : 'text-slate-300 hover:bg-[#263548] hover:text-[#FFAA00]'}`}><Sparkles size={19}/></button>
        <div className="mt-2">
          <NotificationBell
            currentUser={currentUser}
            localPreview={localPreview}
            variant="rail"
            allowPushOptIn
            onOpenOccurrence={openOccurrenceInCentral}
            onOpenOccurrencesList={() => { setSection('occurrences'); clearSelection(); }}
            onOpenCommunication={openCommunicationTarget}
          />
        </div>
        <div className="mt-auto"><UserAccountMenu compact currentUser={currentUser} onOpenProfile={onOpenProfile} onOpenSettings={onOpenSettings} onOpenFeedback={onOpenFeedback} onOpenHelpInfo={onOpenHelpInfo} onOpenShortcuts={onOpenShortcuts} onLogout={onLogout}/></div>
      </nav>
      <aside data-theme-communications-sidebar className={`${selectedConversation ? 'hidden md:flex' : 'flex'} w-full min-w-0 shrink-0 flex-col border-r border-[#CBD5E1] bg-white md:w-[340px] md:max-w-[340px]`}>
        <header data-theme-communications-header className="flex shrink-0 items-center justify-between border-b border-[#E7ECF1] bg-white px-4 py-3.5 text-[#263548] md:px-5 md:py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <img src="/assets/flash-brand.svg" alt="Flash Engenharia" className="h-8 w-[132px] shrink-0 object-contain object-left" />
            {section === 'groups' && <span className="truncate border-l border-[#DCE3EB] pl-2.5 text-xs font-medium text-slate-500">{translateText('Grupos')}</span>}
            {section === 'occurrences' && <span className="truncate border-l border-[#DCE3EB] pl-2.5 text-xs font-medium text-slate-500">{translateText('Ocorrências')}</span>}
          </div>
          <div className="flex items-center gap-1.5">
            <div className="md:hidden">
              <NotificationBell
                currentUser={currentUser}
                localPreview={localPreview}
                variant="header"
                allowPushOptIn
                onOpenOccurrence={openOccurrenceInCentral}
                onOpenOccurrencesList={() => { setSection('occurrences'); clearSelection(); }}
                onOpenCommunication={openCommunicationTarget}
              />
            </div>
            {section === 'groups' && canCreateGroups && <button type="button" onClick={() => void openCreateGroup()} title="Criar grupo" aria-label="Criar grupo" className="rounded-full bg-[#FFAA00] p-2 text-[#151C25] hover:bg-amber-300"><Plus size={18}/></button>}
            {section === 'conversations' && <button type="button" onClick={() => void openNewConversation()} title="Adicionar conversa" aria-label="Adicionar conversa" className="rounded-full bg-[#FFAA00] p-2 text-[#151C25] transition hover:bg-amber-300"><MessageSquarePlus size={18}/></button>}
            {section === 'occurrences' && canCreateOccurrences && <button type="button" onClick={() => setConvertTarget({ initialText: '' })} title={translateText('Nova ocorrência')} aria-label={translateText('Nova ocorrência')} className="rounded-full bg-[#FFAA00] p-2 text-[#151C25] transition hover:bg-amber-300"><Plus size={18}/></button>}
          </div>
        </header>
        {pushBannerVisible && (
          <div className="shrink-0 border-b border-amber-200 bg-[#FFF9EB] px-4 py-2.5">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2 text-xs text-[#263548]">
                <BellRing className="mt-0.5 h-4 w-4 shrink-0 text-[#D97706]" />
                <div>
                  <p className="font-semibold text-[#151C25]">{translateText('Ativar notificações neste aparelho?')}</p>
                  <p className="mt-0.5 text-[11px] text-slate-600">
                    {translateText('Receba avisos de ocorrências do seu setor mesmo quando o site estiver fechado.')}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={dismissPushBanner}
                aria-label={translateText('Agora não')}
                className="rounded p-1 text-slate-400 hover:bg-amber-100 hover:text-slate-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="mt-2 flex items-center gap-2">
              <button
                type="button"
                disabled={pushBannerBusy}
                onClick={() => void handleCentralPushOptIn()}
                className="rounded-md bg-[#151C25] px-3 py-1 text-[11px] font-semibold text-[#FFAA00] hover:bg-slate-800 disabled:opacity-60"
              >
                {translateText(pushBannerBusy ? 'Ativando…' : 'Ativar agora')}
              </button>
              <button
                type="button"
                onClick={dismissPushBanner}
                className="rounded-md px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-amber-100"
              >
                {translateText('Depois')}
              </button>
            </div>
            {pushBannerFeedback && <p className="mt-1.5 text-[11px] font-medium text-slate-700">{translateText(pushBannerFeedback)}</p>}
          </div>
        )}
        <div data-theme-communications-search-region className="shrink-0 border-b border-[#E7ECF1] p-3 md:p-3">
          <div className="flex items-center gap-2">
            <label data-theme-communications-search className="flex min-w-0 flex-1 items-center gap-2 rounded-full border border-[#C8D0DA] bg-[#F1F4F7] px-3 py-2 text-slate-500 transition-colors focus-within:border-amber-500 focus-within:ring-2 focus-within:ring-amber-500/20"><Search size={15}/><input value={search} onChange={event => setSearch(event.target.value)} placeholder={section === 'groups' ? 'Pesquisar grupos' : section === 'occurrences' ? translateText('Pesquisar OP, PV, código ou setor') : 'Pesquisar conversas'} className="min-w-0 flex-1 bg-transparent text-sm text-[#263548] outline-none placeholder:text-slate-400 sm:text-xs"/></label>
            {section === 'conversations' && <button type="button" onClick={() => void openNewConversation()} title="Adicionar conversa" aria-label="Adicionar conversa" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#FFAA00] text-[#151C25] transition hover:bg-amber-300 md:hidden"><MessageSquarePlus size={18}/></button>}
            {section === 'groups' && canCreateGroups && <button type="button" onClick={() => void openCreateGroup()} title="Criar grupo" aria-label="Criar grupo" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#FFAA00] text-[#151C25] transition hover:bg-amber-300 md:hidden"><Plus size={18}/></button>}
            {section === 'occurrences' && canCreateOccurrences && <button type="button" onClick={() => setConvertTarget({ initialText: '' })} title={translateText('Nova ocorrência')} aria-label={translateText('Nova ocorrência')} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#FFAA00] text-[#151C25] transition hover:bg-amber-300 md:hidden"><Plus size={18}/></button>}
          </div>
          {section === 'conversations' && search.trim().length >= 2 && <button type="button" onClick={() => void runGlobalMessageSearch()} className="mt-2 flex min-h-8 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs font-semibold text-[#76530B] transition hover:bg-[#FFF4D6]"><Search size={14}/>{translateText('Pesquisar mensagens em todas as conversas')}</button>}
        </div>
        <div data-theme-communications-list className="flex-1 overflow-y-auto">
          {listsLoading && !groups.length && !directs.length && section !== 'occurrences' ? <LoadingState compact label={translateText('Carregando conversas e grupos…')} /> : listsError && !groups.length && !directs.length && section !== 'occurrences' ? <DataUnavailableState compact title="Conversas indisponíveis" description="Não foi possível carregar suas conversas e grupos. Confira a conexão com o sistema e tente novamente." onRetry={() => void retryLists()} retrying={listsLoading} /> : <>
          {listsError && section !== 'occurrences' && <div role="status" className="flex items-center justify-between gap-3 border-b border-amber-200 bg-amber-50/80 px-4 py-2 text-[11px] text-amber-900"><span>Sem atualização no momento. Mostrando conversas carregadas anteriormente.</span><button type="button" onClick={() => void retryLists()} className="shrink-0 font-semibold underline underline-offset-2">Tentar novamente</button></div>}
          {globalSearchActive ? (
            <div className="flex min-h-full flex-col">
              <div className="sticky top-0 z-10 border-b border-[#E7ECF1] bg-white px-4 py-3">
                <div className="flex items-center justify-between gap-2"><div className="min-w-0"><b className="block text-sm text-[#263548]">{translateText('Resultados das mensagens')}</b><small className="block truncate text-xs text-slate-500">{globalSearchQuery}</small></div><button type="button" onClick={() => { setGlobalSearchActive(false); setGlobalSearchError(''); }} aria-label={translateText('Fechar busca')} className="rounded-lg p-2 text-slate-500 hover:bg-[#F1F4F7]"><X size={17}/></button></div>
              </div>
              {globalSearchError && <p role="alert" className="px-4 py-2 text-xs text-rose-700">{globalSearchError}</p>}
              {globalSearchLoading && !globalSearchResults.length && <LoadingState compact label={translateText('Pesquisando mensagens…')} />}
              {!globalSearchLoading && !globalSearchError && !globalSearchResults.length && <p className="p-5 text-center text-xs text-slate-500">{translateText('Nenhuma mensagem encontrada.')}</p>}
              <div className="divide-y divide-[#E7ECF1]">
                {globalSearchResults.map((item) => <button key={`${item.sourceKind}:${item.conversationId}:${item.messageId}`} type="button" onClick={() => {
                  const key = `${item.sourceKind}:${item.conversationId}`;
                  pendingGlobalSearchAnchorRef.current = { key, beforeId: item.messageId + 1 };
                  pendingGlobalSearchMessageRef.current = item.messageId;
                  setGlobalSearchActive(false);
                  setSearch('');
                  setSection('conversations');
                  setAssistantActive(false);
                  setSelectedOccurrenceId(null);
                  setSelectedGroupId(item.sourceKind === 'group' ? item.conversationId : null);
                  setSelectedDirectId(item.sourceKind === 'direct' ? item.conversationId : null);
                  setDraftRecipient(null);
                  setPendingImageFiles(null);
                  setReplyingTo(null);
                  hydrateConversationSelection(key);
                  if (!localPreview) {
                    if (item.sourceKind === 'group') void api.markCommunicationGroupRead(item.conversationId).then(loadGroups).catch(() => undefined);
                    else void api.markCommunicationDirectRead(item.conversationId).then(loadDirects).catch(() => undefined);
                  }
                }} className="flex w-full gap-3 px-4 py-3 text-left transition hover:bg-[#F7F9FC]">
                  <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#263548] text-[#FFAA00]">{item.sourceKind === 'group' ? <Users size={16}/> : <MessageCircle size={16}/>}</span>
                  <span className="min-w-0 flex-1"><span className="flex items-center justify-between gap-2"><b className="truncate text-xs text-[#263548]">{item.conversationName}</b><time className="shrink-0 text-[10px] text-slate-400">{formatMessageTime(item.createdAt)}</time></span><small className="block truncate text-[10px] text-slate-500">{item.sourceKind === 'group' ? translateText('Grupo') : translateText('Conversa direta')}{item.conversationSubtitle ? ` · ${item.conversationSubtitle}` : ''} · {item.authorName}</small><span className="mt-1 block line-clamp-2 text-xs leading-5 text-slate-600">{item.body}</span></span>
                </button>)}
              </div>
              {globalSearchNextOffset !== null && <button type="button" disabled={globalSearchLoading} onClick={() => void runGlobalMessageSearch(true)} className="m-3 min-h-9 rounded-lg border border-[#DCE3EB] px-3 text-xs font-semibold text-[#263548] hover:bg-[#F1F4F7] disabled:opacity-50">{globalSearchLoading ? translateText('Carregando…') : translateText('Carregar mais')}</button>}
            </div>
          ) : section === 'occurrences' ? (
            visibleOccurrences.length ? (
              visibleOccurrences.map((occ) => {
                const sla = computeSlaDisplay(occ, Date.now());
                const statusLabel = translateText(OCCURRENCE_STATUS_LABELS[occ.status] || occ.status);
                const typeLabel = translateText(OCCURRENCE_TYPE_LABELS[occ.type] || occ.occurrenceType || 'Ocorrência');
                return (
                  <button
                    key={`occ-${occ.id}`}
                    type="button"
                    data-communications-list-item
                    data-selected={selectedOccurrenceId === occ.id && !assistantActive ? 'true' : 'false'}
                    onClick={() => {
                      pendingLatestScrollRef.current = null;
                      setAssistantActive(false);
                      setSelectedGroupId(null);
                      setSelectedDirectId(null);
                      setDraftRecipient(null);
                      setPendingImageFiles(null);
                      setSelectedOccurrenceId(occ.id);
                    }}
                    className={`flex w-full items-start gap-3 border-b border-[#D6DEE7] px-4 py-3.5 text-left ${selectedOccurrenceId === occ.id && !assistantActive ? 'bg-[#E5ECF4]' : 'hover:bg-[#EEF2F6]'}`}
                  >
                    <span className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${sla.breached ? 'bg-rose-100 text-rose-700' : 'bg-[#263548] text-[#FFAA00]'}`}>
                      <AlertTriangle size={17} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2">
                        <b className="truncate font-mono text-xs text-[#263548]">{occ.code || `OC #${occ.id}`} · {typeLabel}</b>
                        <span className={`shrink-0 text-[10px] font-semibold ${sla.breached ? 'text-rose-700' : 'text-slate-500'}`}>{statusLabel}</span>
                      </span>
                      <small className="mt-1 block truncate text-xs text-slate-500">
                        {[
                          occ.numeroOp ? `OP ${occ.numeroOp}` : null,
                          occ.pvNumber ? `PV ${occ.pvNumber}` : null,
                          occ.componentCode || null,
                        ].filter(Boolean).join(' · ') || occ.description}
                      </small>
                      <small className="mt-1 flex items-center justify-between gap-2 text-[10px] text-slate-400">
                        <span className="truncate">{occ.sector || 'PCP'}{occ.assigneeName ? ` · ${occ.assigneeName}` : ''}</span>
                        <span className={sla.breached ? 'font-semibold text-rose-700' : ''}>{sla.label}</span>
                      </small>
                    </span>
                  </button>
                );
              })
            ) : (
              <p className="p-5 text-xs text-slate-500">{translateText('Nenhuma ocorrência encontrada.')}</p>
            )
          ) : section === 'groups' ? (
            visibleGroups.length ? (
              visibleGroups.map((group, index) => (
                <button
                  key={`group-${group.id || index}`}
                  type="button"
                  data-communications-list-item
                  data-selected={selectedGroupId === group.id && !assistantActive ? 'true' : 'false'}
                  onClick={() => {
                    const key = `group:${group.id}`;
                    setLightboxMessageId(null);
                    setAssistantActive(false);
                    setAssistantForward(null);
                    setSelectedOccurrenceId(null);
                    setSelectedGroupId(group.id);
                    setSelectedDirectId(null);
                    setDraftRecipient(null);
                    setPendingImageFiles(null);
                    setReplyingTo(null);
                    hydrateConversationSelection(key);
                    if (!localPreview && (group.unreadCount || 0) > 0) {
                      void api.markCommunicationGroupRead(group.id).then(loadGroups).catch(() => undefined);
                    }
                  }}
                  className={`flex w-full items-center gap-3 border-b border-[#D6DEE7] px-4 py-3.5 text-left ${selectedGroupId === group.id && !assistantActive ? 'bg-[#E5ECF4]' : 'hover:bg-[#EEF2F6]'}`}
                >
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#263548] text-[#FFAA00]">
                    <Users size={19}/>
                  </span>
                  <span className="min-w-0 flex-1">
                    <b className="block truncate text-sm text-[#263548]">{group.name}</b>
                    <ConversationLastMessagePreview
                      message={group.lastMessage}
                      isGroup
                      currentUserUid={currentUser?.uid || api.getUser()?.uid}
                      fallbackText={group.sector}
                    />
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-1">{group.lastMessage && <time className="text-[10px] text-slate-400">{formatMessageTime(group.lastMessage.createdAt)}</time>}{group.unreadCount > 0 && <b className="min-w-5 rounded-full bg-[#FFAA00] px-1.5 py-0.5 text-center text-[10px] text-[#151C25]">{group.unreadCount}</b>}</span>
                </button>
              ))
            ) : (
              <p className="p-5 text-xs text-slate-500">Nenhum grupo disponível para sua conta.</p>
            )
          ) : (
            visibleDirects.length ? (
              visibleDirects.map((conversation, index) => {
                const directId = conversation.conversationId || (conversation as any).id || (index + 1);
                return (
                  <button
                    key={`direct-${directId}`}
                    type="button"
                    data-communications-list-item
                    data-selected={selectedDirectId === directId && !assistantActive ? 'true' : 'false'}
                    onClick={() => {
                      const key = `direct:${directId}`;
                      setLightboxMessageId(null);
                      setAssistantActive(false);
                      setAssistantForward(null);
                      setSelectedOccurrenceId(null);
                      setSelectedGroupId(null);
                      setSelectedDirectId(directId);
                      setDraftRecipient(null);
                      setPendingImageFiles(null);
                      setReplyingTo(null);
                      hydrateConversationSelection(key);
                      if (!localPreview && (conversation.unreadCount || 0) > 0) {
                        void api.markCommunicationDirectRead(directId).then(loadDirects).catch(() => undefined);
                      }
                    }}
                    className={`flex w-full items-center gap-3 border-b border-[#D6DEE7] px-4 py-3.5 text-left ${selectedDirectId === directId && !assistantActive ? 'bg-[#E5ECF4]' : 'hover:bg-[#EEF2F6]'}`}
                  >
                    <ContactAvatar name={conversation.name} avatarUrl={conversation.avatarUrl} size="list" />
                    <span className="min-w-0 flex-1">
                      <b className="block truncate text-sm text-[#263548]">{conversation.name}</b>
                      <ConversationLastMessagePreview
                        message={conversation.lastMessage}
                        isGroup={false}
                        currentUserUid={currentUser?.uid || api.getUser()?.uid}
                        fallbackText={conversation.department || translateText('Conversa direta')}
                      />
                    </span>
                    <span className="flex shrink-0 flex-col items-end gap-1">{conversation.lastMessage && <time className="text-[10px] text-slate-400">{formatMessageTime(conversation.lastMessage.createdAt)}</time>}{conversation.unreadCount > 0 && <b className="min-w-5 rounded-full bg-[#FFAA00] px-1.5 py-0.5 text-center text-[10px] text-[#151C25]">{conversation.unreadCount}</b>}</span>
                  </button>
                );
              })
            ) : (
              <div className="p-6 text-center text-xs leading-5 text-slate-500">Suas conversas individuais aparecerão aqui. Use o botão <b>+</b> para iniciar uma conversa.</div>
            )
          )}
          </>}
        </div>
        <nav data-theme-communications-rail aria-label={translateText('Seções da comunicação')} className="flex shrink-0 items-stretch justify-around border-t border-[#263548] bg-[#151C25] pb-[env(safe-area-inset-bottom)] md:hidden">
          <button type="button" onClick={() => { setSection('conversations'); clearSelection(); }} aria-current={section === 'conversations' && !assistantActive ? 'page' : undefined} className={`relative flex min-h-16 min-w-0 flex-1 flex-col items-center justify-center gap-1 px-1 py-2 text-[10px] font-semibold transition ${section === 'conversations' && !assistantActive ? 'text-[#FFAA00]' : 'text-slate-300'}`}><MessageCircle size={18}/><span>{translateText('Conversas')}</span>{unreadDirectTotal > 0 && <b className="absolute left-1/2 top-1 ml-2 min-w-4 rounded-full bg-[#FFAA00] px-1 text-center text-[9px] leading-4 text-[#151C25]">{unreadDirectTotal}</b>}</button>
          <button type="button" onClick={() => { setSection('groups'); clearSelection(); }} aria-current={section === 'groups' && !assistantActive ? 'page' : undefined} className={`relative flex min-h-16 min-w-0 flex-1 flex-col items-center justify-center gap-1 px-1 py-2 text-[10px] font-semibold transition ${section === 'groups' && !assistantActive ? 'text-[#FFAA00]' : 'text-slate-300'}`}><Users size={18}/><span>{translateText('Grupos')}</span>{unreadGroupTotal > 0 && <b className="absolute left-1/2 top-1 ml-2 min-w-4 rounded-full bg-[#FFAA00] px-1 text-center text-[9px] leading-4 text-[#151C25]">{unreadGroupTotal}</b>}</button>
          <button type="button" onClick={() => { setSection('occurrences'); clearSelection(); }} aria-current={section === 'occurrences' && !assistantActive ? 'page' : undefined} className={`relative flex min-h-16 min-w-0 flex-1 flex-col items-center justify-center gap-1 px-1 py-2 text-[10px] font-semibold transition ${section === 'occurrences' && !assistantActive ? 'text-[#FFAA00]' : 'text-slate-300'}`}><AlertTriangle size={18}/><span>{translateText('Ocorrências')}</span>{openOccurrencesCount > 0 && <b className="absolute left-1/2 top-1 ml-2 min-w-4 rounded-full bg-[#FFAA00] px-1 text-center text-[9px] leading-4 text-[#151C25]">{openOccurrencesCount}</b>}</button>
          <button type="button" onClick={() => selectAssistant()} aria-label={translateText('Assistente Flash')} title={translateText('Assistente Flash')} className={`flex min-h-16 min-w-0 flex-1 flex-col items-center justify-center gap-1 px-1 py-2 text-[10px] font-semibold transition ${assistantActive ? 'text-[#FFAA00]' : 'text-slate-300 hover:text-[#FFAA00]'}`}><Sparkles size={18}/><span className="truncate">{translateText('Assistente Flash')}</span></button>
          <div className="flex min-h-16 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[10px] font-semibold text-slate-300"><UserAccountMenu compact currentUser={currentUser} onOpenProfile={onOpenProfile} onOpenSettings={onOpenSettings} onOpenFeedback={onOpenFeedback} onOpenHelpInfo={onOpenHelpInfo} onOpenShortcuts={onOpenShortcuts} onLogout={onLogout}/><span>{translateText('Meu perfil')}</span></div>
          <button type="button" onClick={onBack} aria-label={translateText('Voltar ao sistema')} title={translateText('Voltar ao sistema')} className="flex min-h-16 min-w-0 flex-1 flex-col items-center justify-center gap-1 px-1 py-2 text-[10px] font-semibold text-slate-300 transition hover:text-[#FFAA00]"><Home size={18}/><span>{translateText('Sistema')}</span></button>
        </nav>
      </aside>

      <main data-theme-communications-main className={`${selectedConversation ? 'flex' : 'hidden md:flex'} relative min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[#E6EBF1] transition-[padding-right] duration-300 ease-out ${sidePanelOpen ? 'lg:pr-[min(360px,40vw)]' : ''}`}>
        {assistantActive ? (
          <AssistantDirectChat
            currentUser={currentUser}
            initialPrompt={assistantPrompt}
            onInitialPromptHandled={() => setAssistantPrompt('')}
            initialForward={assistantForward}
            onInitialForwardHandled={() => setAssistantForward(null)}
            onNavigate={onNavigate}
            onBackMobile={() => {
              setAssistantForward(null);
              setAssistantActive(false);
            }}
          />
        ) : selectedOccurrenceId !== null ? (
          <OccurrenceThreadPanel
            occurrenceId={selectedOccurrenceId}
            onBack={clearSelection}
            onOpenOp={(op) => onNavigate?.('traceability', { search: op })}
            onUpdated={() => void loadOccurrences()}
          />
        ) : selectedGroup ? <>
          <GroupConversationHeader name={selectedGroup.name} sector={selectedGroup.sector} searchQuery={conversationSearchQuery} onSearchChange={setConversationSearchQuery} matchCount={activeSearchQuery ? searchResultCount : null} totalMessages={activeSearchQuery ? searchResultTotal : messages.length} canDelete={selectedGroup.canDelete ?? false} canConvert={canCreateOccurrences} onConvertToOccurrence={openConvertFromConversation} onClear={() => setConversationAction('clear')} onDeleteGroup={() => setConversationAction('delete-group')} onInfo={() => void openConversationInfo()} onBack={clearSelection}/>
          <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
            {linkedOccurrence && (
              <OccurrenceContextBar
                occurrence={linkedOccurrence}
                compact
                onOpenOccurrence={() => {
                  setSection('occurrences');
                  setSelectedGroupId(null);
                  setSelectedDirectId(null);
                  setDraftRecipient(null);
                  setPendingImageFiles(null);
                  setSelectedOccurrenceId(linkedOccurrence.id);
                }}
                onOpenOp={(op) => onNavigate?.('traceability', { search: op })}
              />
            )}
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{messagesLoading && !messages.length ? <LoadingState compact label={translateText('Carregando mensagens…')} /> : messagesError && !messages.length ? <DataUnavailableState compact title="Mensagens indisponíveis" description={messagesErrorDetail || 'Não foi possível carregar esta conversa. Verifique sua conexão e tente novamente.'} onRetry={() => { loadedConversationRef.current = null; void loadMessages(); }} /> : <div className="flex min-h-0 flex-1 flex-col">{messagesError && <div role="status" className="flex items-center justify-between gap-3 bg-transparent px-4 py-1.5 text-[11px] text-slate-500"><span>Sem conexão com o servidor. Mantendo as mensagens já carregadas.</span><button type="button" onClick={() => void loadMessages()} className="shrink-0 font-semibold text-[#916B19] underline underline-offset-2">Tentar atualizar</button></div>}<MessageList messages={displayedMessages} searchQuery={conversationSearchQuery} loadingSearch={displayedSearchLoading} selectedMessageId={messageDetails?.id ?? null} highlightedMessageId={highlightedMessageId} scrollerRef={messageListRef} loadOlder={loadOlderMessages} hasOlder={displayedHasOlder} loadingOlder={loadingOlder} groupId={selectedGroupId} conversationKey={`group:${selectedGroupId}`} currentUserUid={currentUid} canConvert={canCreateOccurrences} messageActions={messageActions} onTogglePinned={togglePinnedMessageId} onToggleFavorite={toggleFavoriteMessageId} onOpenImage={(msgId) => setLightboxMessageId(msgId)} onConvertToOccurrence={(message) => setConvertTarget({ sourceKind: 'group', sourceMessageId: message.id, initialText: message.body })} onAskAssistant={(message) => { void forwardMessageToAssistant(message); }} onReply={setReplyingTo} onForward={setForwardingMessage} onDetails={message => { setProfileUser(null); setConversationInfoOpen(false); setMessageDetails(message); }} onDelete={setMessageToDelete} onEdit={openMessageEditor} onToggleReaction={toggleMessageReaction}/></div>}</div>
            <MessageComposer body={body} setBody={setBody} send={send} sending={sendingMessage} pendingCount={pendingTextQueue.filter(item => item.kind === 'group' && item.conversationId === selectedGroupId).length} mentionCandidates={directory} mediaDisabled={Boolean(!localPreview && storageStatus?.degradedMode)} degradedNotice={!localPreview && storageStatus?.degradedMode ? translateText('Armazenamento quase cheio - envie só texto por enquanto') : null} onSendAudio={sendAudioMessage} onSelectImages={openImagePreviewModal} onSelectFiles={files => { void sendPreparedAttachments(files); }} replyingTo={replyingTo} cancelReply={() => setReplyingTo(null)} currentUserUid={currentUid} groupId={selectedGroupId}/>
            <PreSendImageModal
              contained
              open={Boolean(pendingImageFiles?.length)}
              files={pendingImageFiles || []}
              initialCaption={body}
              onClose={() => {
                if (!sendingMessage) setPendingImageFiles(null);
              }}
              onSend={sendPreparedImages}
            />
          </div>
        </> : directTitle ? <>
          <DirectConversationHeader name={directTitle} avatarUrl={selectedDirect?.avatarUrl || draftRecipient?.avatarUrl} subtitle={draftRecipient ? translateText('Nova conversa · será criada ao enviar a primeira mensagem') : directDepartment || translateText('Conversa direta')} searchQuery={conversationSearchQuery} onSearchChange={setConversationSearchQuery} matchCount={activeSearchQuery ? searchResultCount : null} totalMessages={activeSearchQuery ? searchResultTotal : messages.length} canClear={selectedDirectId !== null} canConvert={canCreateOccurrences} onConvertToOccurrence={openConvertFromConversation} onInfo={() => void openConversationInfo()} onClear={() => setConversationAction('clear')} onBack={clearSelection}/>
          <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
            {linkedOccurrence && (
              <OccurrenceContextBar
                occurrence={linkedOccurrence}
                compact
                onOpenOccurrence={() => {
                  setSection('occurrences');
                  setSelectedGroupId(null);
                  setSelectedDirectId(null);
                  setDraftRecipient(null);
                  setPendingImageFiles(null);
                  setSelectedOccurrenceId(linkedOccurrence.id);
                }}
                onOpenOp={(op) => onNavigate?.('traceability', { search: op })}
              />
            )}
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{messagesLoading && !messages.length ? <LoadingState compact label={translateText('Carregando mensagens…')} /> : messagesError && !messages.length ? <DataUnavailableState compact title="Mensagens indisponíveis" description={messagesErrorDetail || 'Não foi possível carregar esta conversa. Verifique sua conexão e tente novamente.'} onRetry={() => { loadedConversationRef.current = null; void loadMessages(); }} /> : <div className="flex min-h-0 flex-1 flex-col">{messagesError && <div role="status" className="flex items-center justify-between gap-3 bg-transparent px-4 py-1.5 text-[11px] text-slate-500"><span>Sem conexão com o servidor. Mantendo as mensagens já carregadas.</span><button type="button" onClick={() => void loadMessages()} className="shrink-0 font-semibold text-[#916B19] underline underline-offset-2">Tentar atualizar</button></div>}<MessageList messages={displayedMessages} searchQuery={conversationSearchQuery} loadingSearch={displayedSearchLoading} selectedMessageId={messageDetails?.id ?? null} highlightedMessageId={highlightedMessageId} scrollerRef={messageListRef} loadOlder={loadOlderMessages} hasOlder={displayedHasOlder} loadingOlder={loadingOlder} directId={selectedDirectId} conversationKey={`direct:${selectedDirectId}`} currentUserUid={currentUid} canConvert={canCreateOccurrences} messageActions={messageActions} onTogglePinned={togglePinnedMessageId} onToggleFavorite={toggleFavoriteMessageId} onOpenImage={(msgId) => setLightboxMessageId(msgId)} onConvertToOccurrence={(message) => setConvertTarget({ sourceKind: 'direct', sourceMessageId: message.id, initialText: message.body })} onAskAssistant={(message) => { void forwardMessageToAssistant(message); }} onReply={setReplyingTo} onForward={setForwardingMessage} onDetails={message => { setProfileUser(null); setConversationInfoOpen(false); setMessageDetails(message); }} onDelete={setMessageToDelete} onEdit={openMessageEditor} onToggleReaction={toggleMessageReaction}/></div>}</div>
            <MessageComposer body={body} setBody={setBody} send={send} sending={sendingMessage} pendingCount={pendingTextQueue.filter(item => item.kind === 'direct' && item.conversationId === selectedDirectId).length} mentionCandidates={directory} mediaDisabled={Boolean(!localPreview && storageStatus?.degradedMode)} degradedNotice={!localPreview && storageStatus?.degradedMode ? translateText('Armazenamento quase cheio - envie só texto por enquanto') : null} onSendAudio={sendAudioMessage} onSelectImages={openImagePreviewModal} onSelectFiles={files => { void sendPreparedAttachments(files); }} replyingTo={replyingTo} cancelReply={() => setReplyingTo(null)} currentUserUid={currentUid} directId={selectedDirectId}/>
            <PreSendImageModal
              contained
              open={Boolean(pendingImageFiles?.length)}
              files={pendingImageFiles || []}
              initialCaption={body}
              onClose={() => {
                if (!sendingMessage) setPendingImageFiles(null);
              }}
              onSend={sendPreparedImages}
            />
          </div>
        </> : <div className="m-auto max-w-md px-6 text-center"><div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-white text-[#916B19] shadow-sm"><MessageCircle size={28}/></div><h2 className="text-lg font-semibold text-[#263548]">Sua comunicação de produção</h2><p className="mt-2 text-sm leading-6 text-slate-500">Selecione uma conversa, grupo ou ocorrência. As mensagens ficam visíveis apenas para seus participantes.</p></div>}
        {error && <div role="alert" className="flex items-center justify-between gap-3 border-t border-slate-200/70 bg-transparent px-4 py-1.5 text-[11px] text-slate-500"><span className="min-w-0 truncate">{error}</span>{body.trim() && <button type="button" onClick={() => { setError(''); void send(); }} className="shrink-0 font-semibold text-[#916B19] underline underline-offset-2">Tentar novamente</button>}</div>}
        <AnimatePresence>
          {messageDetails && (() => {
            const activeDetailMessage = messages.find(message => message.id === messageDetails.id) || messageDetails;
            const detailQuotedMessage = activeDetailMessage.replyToMessageId
              ? messages.find(message => message.id === activeDetailMessage.replyToMessageId) || null
              : null;
            return <>
              <motion.button type="button" aria-label={translateText('Fechar detalhes da mensagem')} onClick={() => setMessageDetails(null)} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="absolute inset-0 z-30 bg-black/30 lg:hidden" />
              <MessageDetailsPanel message={activeDetailMessage} quotedMessage={detailQuotedMessage} currentUserUid={currentUid} onClose={() => setMessageDetails(null)} />
            </>;
          })()}
          {groupDetailsOpen && selectedGroup && <>
            <motion.button type="button" aria-label={translateText('Fechar dados do grupo')} onClick={() => setConversationInfoOpen(false)} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="absolute inset-0 z-30 bg-black/30 lg:hidden" />
            <GroupDetailsPanel group={selectedGroup} members={groupMembers} onClose={() => setConversationInfoOpen(false)} onSelectMember={setProfileUser} />
          </>}
          {contactDetailsOpen && profileUser && <>
            <motion.button type="button" aria-label={translateText('Fechar dados do contato')} onClick={() => { setProfileUser(null); setConversationInfoOpen(false); }} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="absolute inset-0 z-30 bg-black/30 lg:hidden" />
            <ContactDetailsPanel user={profileUser} onClose={() => { setProfileUser(null); setConversationInfoOpen(false); }} onBack={selectedGroup ? () => setProfileUser(null) : undefined} onStartConversation={selectedGroup && profileUser.id !== api.getUser()?.id ? () => { startConversation(profileUser); setConversationInfoOpen(false); } : undefined} />
          </>}
        </AnimatePresence>
      </main>
    </div>

    {forwardingMessage && <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/45 p-4"><section role="dialog" aria-modal="true" aria-label="Encaminhar mensagem" className="w-full max-w-md space-y-4 rounded-2xl bg-white p-5 shadow-2xl"><div className="flex items-center justify-between"><h3 className="font-semibold text-[#263548]">Encaminhar mensagem</h3><button type="button" onClick={() => setForwardingMessage(null)} aria-label="Fechar" className="rounded-lg p-1.5 text-slate-500 hover:bg-[#F1F4F7]"><X size={18}/></button></div><p className="line-clamp-3 rounded-lg bg-[#F1F4F7] p-3 text-sm text-slate-600">{forwardingMessage.body}</p><label className="block text-xs font-semibold text-slate-600">Enviar para</label><select value={forwardTarget} onChange={event => setForwardTarget(event.target.value)} className="w-full rounded-lg border border-[#DCE3EB] px-3 py-2.5 text-sm text-[#263548]"><option value="">Escolha uma conversa ou grupo</option>{directs.map(item => <option key={`forward-direct-${item.conversationId}`} value={`direct:${item.conversationId}`}>{item.name}</option>)}{groups.map(item => <option key={`forward-group-${item.id}`} value={`group:${item.id}`}>{item.name} · {item.sector}</option>)}</select><div className="flex justify-end gap-2"><button type="button" onClick={() => setForwardingMessage(null)} className="rounded-lg border border-[#DCE3EB] px-3 py-2 text-sm text-slate-600">Cancelar</button><button type="button" onClick={() => void sendForward()} disabled={!forwardTarget} className="inline-flex items-center gap-2 rounded-lg bg-[#FFAA00] px-3 py-2 text-sm font-semibold text-[#151C25] disabled:opacity-50"><Forward size={15}/>Encaminhar</button></div></section></div>}

    {conversationAction && <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-4" onMouseDown={event => { if (event.target === event.currentTarget && !runningConversationAction) setConversationAction(null); }}><section role="alertdialog" aria-modal="true" aria-labelledby="conversation-action-title" className="w-full max-w-sm space-y-4 rounded-2xl bg-white p-5 shadow-2xl"><div><h3 id="conversation-action-title" className="font-semibold text-[#263548]">{conversationAction === 'clear' ? translateText('Limpar conversa?') : translateText('Apagar grupo?')}</h3><p className="mt-2 text-sm leading-5 text-slate-600">{conversationAction === 'clear' ? translateText('As mensagens serão ocultadas somente para você. Os outros participantes continuarão vendo o histórico.') : translateText('O grupo e todas as mensagens serão removidos para todos os participantes. Essa ação não pode ser desfeita.')}</p></div><div className="flex justify-end gap-2"><button type="button" disabled={runningConversationAction} onClick={() => setConversationAction(null)} className="rounded-lg border border-[#DCE3EB] px-3 py-2 text-sm text-slate-600 disabled:opacity-50">{translateText('Cancelar')}</button><button type="button" disabled={runningConversationAction} onClick={() => void confirmConversationAction()} className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold text-white disabled:opacity-50 ${conversationAction === 'clear' ? 'bg-[#263548] hover:bg-[#334155]' : 'bg-rose-600 hover:bg-rose-700'}`}><Trash2 size={15}/>{runningConversationAction ? translateText('Processando…') : conversationAction === 'clear' ? translateText('Limpar conversa') : translateText('Apagar grupo')}</button></div></section></div>}

    {messageToDelete && <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-4" onMouseDown={event => { if (event.target === event.currentTarget && !deletingMessage) setMessageToDelete(null); }}><section role="alertdialog" aria-modal="true" aria-labelledby="delete-message-title" className="w-full max-w-sm space-y-4 rounded-2xl bg-white p-5 shadow-2xl"><div><h3 id="delete-message-title" className="font-semibold text-[#263548]">Apagar mensagem para todos?</h3><p className="mt-2 text-sm leading-5 text-slate-600">O conteúdo será substituído por “Mensagem apagada” para todos os participantes. A ação não pode ser desfeita.</p></div><div className="rounded-lg bg-[#F1F4F7] px-3 py-2 text-xs text-slate-500">{messageToDelete.hasAudio ? 'Mensagem de áudio' : messageToDelete.body}</div><div className="flex justify-end gap-2"><button type="button" disabled={deletingMessage} onClick={() => setMessageToDelete(null)} className="rounded-lg border border-[#DCE3EB] px-3 py-2 text-sm text-slate-600 disabled:opacity-50">Cancelar</button><button type="button" disabled={deletingMessage} onClick={() => void deleteMessage()} className="inline-flex items-center gap-2 rounded-lg bg-rose-600 px-3 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50"><Trash2 size={15}/>{deletingMessage ? 'Apagando…' : 'Apagar mensagem'}</button></div></section></div>}

    {messageToEdit && <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-4" onMouseDown={event => { if (event.target === event.currentTarget && !editingMessage) setMessageToEdit(null); }}><section role="dialog" aria-modal="true" aria-labelledby="edit-message-title" className="w-full max-w-lg space-y-4 rounded-2xl bg-white p-5 shadow-2xl"><div><h3 id="edit-message-title" className="font-semibold text-[#263548]">{translateText('Editar mensagem')}</h3><p className="mt-1 text-xs text-slate-500">{translateText('Você pode editar uma mensagem de texto por até 15 minutos após o envio.')}</p></div><textarea autoFocus rows={5} maxLength={4000} value={messageEditBody} onChange={event => { setMessageEditBody(event.target.value); setMessageEditError(''); }} aria-label={translateText('Texto da mensagem')} className="w-full resize-y rounded-xl border border-[#C8D0DA] p-3 text-sm leading-6 text-[#263548] outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-500/20"/>{messageEditError && <p role="alert" className="text-xs text-rose-700">{messageEditError}</p>}<div className="flex items-center justify-between gap-3"><span className="text-[11px] text-slate-400">{messageEditBody.length}/4000</span><div className="flex justify-end gap-2"><button type="button" disabled={editingMessage} onClick={() => setMessageToEdit(null)} className="rounded-lg border border-[#DCE3EB] px-3 py-2 text-sm text-slate-600 disabled:opacity-50">{translateText('Cancelar')}</button><button type="button" disabled={editingMessage || !messageEditBody.trim()} onClick={() => void editMessage()} className="inline-flex items-center gap-2 rounded-lg bg-[#FFAA00] px-3 py-2 text-sm font-semibold text-[#151C25] hover:bg-amber-300 disabled:opacity-50"><Pencil size={15}/>{editingMessage ? translateText('Salvando…') : translateText('Salvar edição')}</button></div></div></section></div>}

    {(newGroup || newConversation) && <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/40 p-4">
      {newConversation ? <div className="w-full max-w-md space-y-3 rounded-2xl bg-white p-5 shadow-xl">
        <div><h3 className="font-semibold text-[#263548]">Nova conversa</h3><p className="mt-1 text-xs text-slate-500">Escolha um usuário ativo do sistema. A conversa só será criada quando a primeira mensagem for enviada.</p></div>
        <label className="flex items-center gap-2 rounded-lg border border-[#DCE3EB] px-3 py-2 text-slate-500"><Search size={15}/><input autoFocus value={userSearch} onChange={event => setUserSearch(event.target.value)} placeholder="Buscar por nome ou setor" className="min-w-0 flex-1 text-sm text-[#263548] outline-none"/></label>
        {error && <p role="alert" className="bg-transparent px-1 py-1 text-xs text-rose-700">{error}</p>}
        <div className="max-h-64 overflow-y-auto rounded-lg border border-[#E7ECF1]">{visibleUsers.map((user, index) => <button key={`user-${user.id || index}`} type="button" onClick={() => startConversation(user)} className="flex w-full items-center gap-3 border-b border-[#F1F4F7] px-3 py-3 text-left last:border-0 hover:bg-[#F8FAFC]"><ContactAvatar name={user.name} avatarUrl={user.avatarUrl} size="list" /><span className="min-w-0"><b className="block truncate text-sm text-[#263548]">{user.name}</b><small className="text-xs text-slate-500">{user.department || 'Setor não informado'}</small></span></button>)}{!visibleUsers.length && !error && <p className="p-4 text-center text-xs text-slate-500">Nenhum usuário encontrado.</p>}</div>
        <div className="flex justify-end"><button type="button" onClick={() => setNewConversation(false)} className="rounded-lg border border-[#DCE3EB] px-3 py-2 text-sm">Cancelar</button></div>
      </div> : <form onSubmit={createGroup} className="w-full max-w-md space-y-3 rounded-2xl bg-white p-5 shadow-xl">
        <h3 className="font-semibold text-[#263548]">Criar grupo</h3><input required minLength={2} maxLength={80} value={name} onChange={event => setName(event.target.value)} placeholder="Nome do grupo" className="w-full rounded-lg border border-[#DCE3EB] p-2.5 text-sm"/><input required minLength={2} maxLength={80} value={sector} onChange={event => setSector(event.target.value)} placeholder="Setor" className="w-full rounded-lg border border-[#DCE3EB] p-2.5 text-sm"/><label className="block text-xs font-semibold text-[#263548]">Participantes</label><input value={userSearch} onChange={event => setUserSearch(event.target.value)} placeholder="Pesquisar usuários" className="w-full rounded-lg border border-[#DCE3EB] p-2.5 text-sm"/>{error && <p role="alert" className="bg-transparent px-1 py-1 text-xs text-rose-700">{error}</p>}<div className="max-h-44 overflow-y-auto rounded-lg border border-[#E7ECF1]">{visibleUsers.map((user, index) => <label key={`member-${user.id || index}`} className="flex cursor-pointer items-center gap-2 border-b border-[#F1F4F7] px-3 py-2 last:border-0"><input type="checkbox" checked={memberIds.includes(user.id)} onChange={event => setMemberIds(ids => event.target.checked ? [...ids, user.id] : ids.filter(id => id !== user.id))}/><span className="text-sm text-[#263548]">{user.name}<small className="ml-2 text-xs text-slate-500">{user.department || 'Sem setor informado'}</small></span></label>)}</div><div className="flex justify-end gap-2 pt-1"><button type="button" onClick={() => setNewGroup(false)} className="rounded-lg border border-[#DCE3EB] px-3 py-2 text-sm">Cancelar</button><button className="rounded-lg bg-[#FFAA00] px-3 py-2 text-sm font-semibold text-[#151C25]">Criar grupo</button></div>
      </form>}
    </div>}

    <ConvertMessageToOccurrenceModal
      open={Boolean(convertTarget)}
      sourceKind={convertTarget?.sourceKind}
      sourceMessageId={convertTarget?.sourceMessageId}
      initialText={convertTarget?.initialText || ''}
      onClose={() => setConvertTarget(null)}
      onCreated={(created) => {
        setConvertTarget(null);
        void loadOccurrences();
        if (created?.id) {
          setSection('occurrences');
          clearSelection();
          setSelectedOccurrenceId(created.id);
        }
      }}
    />

    <MediaGalleryLightbox
      open={lightboxMessageId !== null && lightboxMediaItems.length > 0}
      items={lightboxMediaItems}
      initialMessageId={lightboxMessageId}
      currentUserUid={currentUid}
      loadImageUrl={loadLightboxImageUrl}
      pinnedId={messageActions.pinnedId}
      favoriteIds={messageActions.favoriteIds}
      canConvert={canCreateOccurrences}
      canEditImages={localPreview || api.getUser()?.role !== 'AUDITOR'}
      onClose={() => setLightboxMessageId(null)}
      onLocateMessage={locateMessageInChat}
      onReply={(messageId) => {
        const match = displayedMessages.find((item) => item.id === messageId) || messagesRef.current.find((item) => item.id === messageId);
        if (match) setReplyingTo(match);
      }}
      onToggleFavorite={toggleFavoriteMessageId}
      onTogglePinned={togglePinnedMessageId}
      onToggleReaction={(messageId, emoji) => {
        const match = displayedMessages.find((item) => item.id === messageId) || messagesRef.current.find((item) => item.id === messageId);
        if (match) void toggleMessageReaction(match, emoji);
      }}
      onForward={(messageId) => {
        const match = displayedMessages.find((item) => item.id === messageId) || messagesRef.current.find((item) => item.id === messageId);
        if (match) setForwardingMessage(match);
      }}
      onDetails={(messageId) => {
        const match = displayedMessages.find((item) => item.id === messageId) || messagesRef.current.find((item) => item.id === messageId);
        if (match) {
          setProfileUser(null);
          setConversationInfoOpen(false);
          setMessageDetails(match);
        }
      }}
      onConvertToOccurrence={(messageId) => {
        const match = displayedMessages.find((item) => item.id === messageId) || messagesRef.current.find((item) => item.id === messageId);
        if (match) {
          setConvertTarget({
            sourceKind: selectedGroupId !== null ? 'group' : 'direct',
            sourceMessageId: match.id,
            initialText: match.body,
          });
        }
      }}
      onAskAssistant={(messageId) => {
        const match = displayedMessages.find((item) => item.id === messageId) || messagesRef.current.find((item) => item.id === messageId);
        if (match) {
          void forwardMessageToAssistant(match);
        }
      }}
      onDelete={(messageId) => {
        const match = displayedMessages.find((item) => item.id === messageId) || messagesRef.current.find((item) => item.id === messageId);
        if (match) setMessageToDelete(match);
      }}
      onSaveDrawing={saveMessageDrawing}
    />
  </section>;
};

type LocalMessageActions = { pinnedId: number | null; favoriteIds: number[] };
const messageActionsStorageKey = (uid: string, conversationKey: string) => `flash-message-actions:${uid}:${conversationKey}`;
const readLocalMessageActions = (uid: string, conversationKey: string): LocalMessageActions => {
  try {
    const value = JSON.parse(window.localStorage.getItem(messageActionsStorageKey(uid, conversationKey)) || '{}');
    return { pinnedId: Number.isInteger(value.pinnedId) && value.pinnedId > 0 ? value.pinnedId : null, favoriteIds: Array.isArray(value.favoriteIds) ? value.favoriteIds.filter((id: unknown) => Number.isInteger(id) && Number(id) > 0) : [] };
  } catch { return { pinnedId: null, favoriteIds: [] }; }
};

const DirectConversationHeader: React.FC<{ name: string; avatarUrl?: string | null; subtitle: string; searchQuery: string; onSearchChange: (query: string) => void; matchCount: number | null; totalMessages: number; canClear: boolean; canConvert?: boolean; onConvertToOccurrence: () => void; onInfo: () => void; onClear: () => void; onBack: () => void }> = ({ name, avatarUrl, subtitle, searchQuery, onSearchChange, matchCount, totalMessages, canClear, canConvert = true, onConvertToOccurrence, onInfo, onClear, onBack }) => {
  const [searchOpen, setSearchOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const closeOutside = (event: PointerEvent) => { if (event.target instanceof Node && !menuRef.current?.contains(event.target)) setMenuOpen(false); };
    const closeEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenuOpen(false); };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeEscape);
    return () => { document.removeEventListener('pointerdown', closeOutside); document.removeEventListener('keydown', closeEscape); };
  }, [menuOpen]);
  const toggleSearch = () => { setSearchOpen(open => !open); setMenuOpen(false); if (searchOpen) onSearchChange(''); };
  return <>
    <header data-communications-chat-header className="relative z-20 flex min-h-[68px] shrink-0 items-center gap-3 border-b border-[#CBD5E1] bg-white px-3.5 py-2.5 sm:px-5">
      <button type="button" onClick={onBack} aria-label={translateText('Voltar à lista')} className="rounded-lg p-2 text-slate-500 transition-colors hover:bg-[#F1F4F7] md:hidden"><ArrowLeft size={19}/></button>
      <button type="button" onClick={onInfo} className="flex min-w-0 flex-1 items-center gap-3 rounded-xl py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
        <ContactAvatar name={name} avatarUrl={avatarUrl} size="header" />
        <span className="min-w-0"><b className="block truncate text-sm font-semibold text-[#263548]">{name}</b><small className="mt-0.5 block truncate text-xs text-slate-500">{subtitle}</small></span>
      </button>
      <div className="flex shrink-0 items-center gap-1">
        {canConvert && (
          <button
            type="button"
            onClick={onConvertToOccurrence}
            title={translateText('Transformar em ocorrência')}
            className="hidden items-center gap-1.5 rounded-lg border border-amber-300/70 bg-[#FFF9E9] px-2.5 py-1.5 text-[11px] font-semibold text-[#76530B] transition hover:bg-[#FFF1C8] sm:inline-flex"
          >
            <AlertTriangle size={14} />
            <span>{translateText('Transformar em ocorrência')}</span>
          </button>
        )}
        <button type="button" onClick={toggleSearch} aria-label={translateText('Pesquisar mensagens')} aria-pressed={searchOpen} title={translateText('Pesquisar mensagens')} className={`rounded-full p-2.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${searchOpen ? 'bg-[#FFF4D6] text-[#76530B]' : 'text-slate-500 hover:bg-[#F1F4F7] hover:text-[#263548]'}`}><Search size={19}/></button>
        <div ref={menuRef} className="relative">
          <button type="button" onClick={() => setMenuOpen(open => !open)} aria-label={translateText('Mais opções do contato')} aria-haspopup="menu" aria-expanded={menuOpen} title={translateText('Mais opções')} className="rounded-full p-2.5 text-slate-500 transition-colors hover:bg-[#F1F4F7] hover:text-[#263548] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"><MoreVertical size={19}/></button>
          <AnimatePresence>
            {menuOpen && <motion.div role="menu" initial={{ opacity: 0, y: -5, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -4, scale: 0.98 }} transition={{ duration: 0.13 }} className="absolute right-0 top-[calc(100%+8px)] z-50 w-56 overflow-hidden rounded-xl border border-[#DCE3EB] bg-white py-1.5 text-[#263548] shadow-xl">
              {canConvert && <button type="button" role="menuitem" onClick={() => { onConvertToOccurrence(); setMenuOpen(false); }} className="flex min-h-10 w-full items-center gap-3 px-3.5 py-2 text-left text-xs font-semibold text-[#76530B] transition-colors hover:bg-[#FFF9E9]"><AlertTriangle size={16}/>{translateText('Transformar em ocorrência')}</button>}
              <button type="button" role="menuitem" onClick={() => { onInfo(); setMenuOpen(false); }} className="flex min-h-10 w-full items-center gap-3 px-3.5 py-2 text-left text-xs font-medium transition-colors hover:bg-[#F1F4F7]"><Info size={16} className="text-slate-500"/>{translateText('Dados do contato')}</button>
              <button type="button" role="menuitem" onClick={toggleSearch} className="flex min-h-10 w-full items-center gap-3 px-3.5 py-2 text-left text-xs font-medium transition-colors hover:bg-[#F1F4F7]"><Search size={16} className="text-slate-500"/>{translateText('Pesquisar mensagens')}</button>
              {canClear && <button type="button" role="menuitem" onClick={() => { onClear(); setMenuOpen(false); }} className="flex min-h-10 w-full items-center gap-3 px-3.5 py-2 text-left text-xs font-medium transition-colors hover:bg-[#F1F4F7]"><Trash2 size={16} className="text-slate-500"/>{translateText('Limpar conversa')}</button>}
              <div className="my-1 border-t border-[#E7ECF1]" />
              <button type="button" role="menuitem" onClick={() => { onBack(); setMenuOpen(false); }} className="flex min-h-10 w-full items-center gap-3 px-3.5 py-2 text-left text-xs font-medium transition-colors hover:bg-[#F1F4F7]"><ArrowLeft size={16} className="text-slate-500"/>{translateText('Voltar à lista')}</button>
            </motion.div>}
          </AnimatePresence>
        </div>
      </div>
    </header>
    <AnimatePresence initial={false}>
      {searchOpen && <motion.div data-communications-chat-search initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.18, ease: 'easeOut' }} className="shrink-0 overflow-hidden border-b border-[#CBD5E1] bg-white">
        <div className="flex items-center gap-2 px-4 py-2.5 sm:px-5"><Search size={16} className="shrink-0 text-slate-400"/><input autoFocus value={searchQuery} onChange={event => onSearchChange(event.target.value)} placeholder={translateText('Pesquisar mensagens no histórico')} aria-label={translateText('Pesquisar mensagens no histórico')} maxLength={120} className="min-w-0 flex-1 bg-transparent text-sm text-[#263548] outline-none placeholder:text-slate-400"/>{searchQuery && <span className="shrink-0 text-[11px] text-slate-500">{matchCount} / {totalMessages}</span>}<button type="button" onClick={toggleSearch} aria-label={translateText('Fechar busca')} className="rounded-lg p-1.5 text-slate-500 hover:bg-[#F1F4F7]"><X size={16}/></button></div>
      </motion.div>}
    </AnimatePresence>
  </>;
};

const GroupConversationHeader: React.FC<{ name: string; sector: string; searchQuery: string; onSearchChange: (query: string) => void; matchCount: number | null; totalMessages: number; canDelete: boolean; canConvert?: boolean; onConvertToOccurrence: () => void; onInfo: () => void; onClear: () => void; onDeleteGroup: () => void; onBack: () => void }> = ({ name, sector, searchQuery, onSearchChange, matchCount, totalMessages, canDelete, canConvert = true, onConvertToOccurrence, onInfo, onClear, onDeleteGroup, onBack }) => {
  const [searchOpen, setSearchOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const closeOutside = (event: PointerEvent) => { if (event.target instanceof Node && !menuRef.current?.contains(event.target)) setMenuOpen(false); };
    const closeEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenuOpen(false); };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeEscape);
    return () => { document.removeEventListener('pointerdown', closeOutside); document.removeEventListener('keydown', closeEscape); };
  }, [menuOpen]);
  const toggleSearch = () => { setSearchOpen(open => !open); setMenuOpen(false); if (searchOpen) onSearchChange(''); };
  return <>
    <header data-communications-chat-header className="relative z-20 flex min-h-[68px] shrink-0 items-center gap-3 border-b border-[#CBD5E1] bg-white px-3.5 py-2.5 sm:px-5">
      <button type="button" onClick={onBack} aria-label={translateText('Voltar à lista')} className="rounded-lg p-2 text-slate-500 transition-colors hover:bg-[#F1F4F7] md:hidden"><ArrowLeft size={19}/></button>
      <button type="button" onClick={onInfo} className="flex min-w-0 flex-1 items-center gap-3 rounded-xl py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
        <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#263548] text-[#FFAA00]"><Users size={19}/></span>
        <span className="min-w-0"><b className="block truncate text-sm font-semibold text-[#263548]">{name}</b><small className="mt-0.5 block truncate text-xs text-slate-500">{sector || translateText('Grupo de produção')}</small></span>
      </button>
      <div className="flex shrink-0 items-center gap-1">
        {canConvert && (
          <button
            type="button"
            onClick={onConvertToOccurrence}
            title={translateText('Transformar em ocorrência')}
            className="hidden items-center gap-1.5 rounded-lg border border-amber-300/70 bg-[#FFF9E9] px-2.5 py-1.5 text-[11px] font-semibold text-[#76530B] transition hover:bg-[#FFF1C8] sm:inline-flex"
          >
            <AlertTriangle size={14} />
            <span>{translateText('Transformar em ocorrência')}</span>
          </button>
        )}
        <button type="button" onClick={toggleSearch} aria-label={translateText('Pesquisar mensagens')} aria-pressed={searchOpen} title={translateText('Pesquisar mensagens')} className={`rounded-full p-2.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${searchOpen ? 'bg-[#FFF4D6] text-[#76530B]' : 'text-slate-500 hover:bg-[#F1F4F7] hover:text-[#263548]'}`}><Search size={19}/></button>
        <div ref={menuRef} className="relative">
          <button type="button" onClick={() => setMenuOpen(open => !open)} aria-label={translateText('Mais opções do grupo')} aria-haspopup="menu" aria-expanded={menuOpen} title={translateText('Mais opções')} className="rounded-full p-2.5 text-slate-500 transition-colors hover:bg-[#F1F4F7] hover:text-[#263548] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"><MoreVertical size={19}/></button>
          <AnimatePresence>
            {menuOpen && <motion.div role="menu" initial={{ opacity: 0, y: -5, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -4, scale: 0.98 }} transition={{ duration: 0.13 }} className="absolute right-0 top-[calc(100%+8px)] z-50 w-56 overflow-hidden rounded-xl border border-[#DCE3EB] bg-white py-1.5 text-[#263548] shadow-xl">
              {canConvert && <button type="button" role="menuitem" onClick={() => { onConvertToOccurrence(); setMenuOpen(false); }} className="flex min-h-10 w-full items-center gap-3 px-3.5 py-2 text-left text-xs font-semibold text-[#76530B] transition-colors hover:bg-[#FFF9E9]"><AlertTriangle size={16}/>{translateText('Transformar em ocorrência')}</button>}
              <button type="button" role="menuitem" onClick={() => { onInfo(); setMenuOpen(false); }} className="flex min-h-10 w-full items-center gap-3 px-3.5 py-2 text-left text-xs font-medium transition-colors hover:bg-[#F1F4F7]"><Info size={16} className="text-slate-500"/>{translateText('Dados do grupo')}</button>
              <button type="button" role="menuitem" onClick={toggleSearch} className="flex min-h-10 w-full items-center gap-3 px-3.5 py-2 text-left text-xs font-medium transition-colors hover:bg-[#F1F4F7]"><Search size={16} className="text-slate-500"/>{translateText('Pesquisar mensagens')}</button>
              <button type="button" role="menuitem" onClick={() => { onClear(); setMenuOpen(false); }} className="flex min-h-10 w-full items-center gap-3 px-3.5 py-2 text-left text-xs font-medium transition-colors hover:bg-[#F1F4F7]"><Trash2 size={16} className="text-slate-500"/>{translateText('Limpar conversa')}</button>
              {canDelete && <button type="button" role="menuitem" onClick={() => { onDeleteGroup(); setMenuOpen(false); }} className="flex min-h-10 w-full items-center gap-3 px-3.5 py-2 text-left text-xs font-medium text-rose-700 transition-colors hover:bg-rose-50"><Trash2 size={16}/>{translateText('Apagar grupo')}</button>}
              <div className="my-1 border-t border-[#E7ECF1]" />
              <button type="button" role="menuitem" onClick={() => { onBack(); setMenuOpen(false); }} className="flex min-h-10 w-full items-center gap-3 px-3.5 py-2 text-left text-xs font-medium transition-colors hover:bg-[#F1F4F7]"><ArrowLeft size={16} className="text-slate-500"/>{translateText('Voltar à lista')}</button>
            </motion.div>}
          </AnimatePresence>
        </div>
      </div>
    </header>
    <AnimatePresence initial={false}>
      {searchOpen && <motion.div data-communications-chat-search initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.18, ease: 'easeOut' }} className="shrink-0 overflow-hidden border-b border-[#CBD5E1] bg-white">
        <div className="flex items-center gap-2 px-4 py-2.5 sm:px-5"><Search size={16} className="shrink-0 text-slate-400"/><input autoFocus value={searchQuery} onChange={event => onSearchChange(event.target.value)} placeholder={translateText('Pesquisar mensagens no histórico')} aria-label={translateText('Pesquisar mensagens no histórico')} maxLength={120} className="min-w-0 flex-1 bg-transparent text-sm text-[#263548] outline-none placeholder:text-slate-400"/>{searchQuery && <span className="shrink-0 text-[11px] text-slate-500">{matchCount} / {totalMessages}</span>}<button type="button" onClick={toggleSearch} aria-label={translateText('Fechar busca')} className="rounded-lg p-1.5 text-slate-500 hover:bg-[#F1F4F7]"><X size={16}/></button></div>
      </motion.div>}
    </AnimatePresence>
  </>;
};

const GroupDetailsPanel: React.FC<{ group: Group; members: DirectoryUser[]; onClose: () => void; onSelectMember: (member: DirectoryUser) => void }> = ({ group, members, onClose, onSelectMember }) => <motion.aside
  role="dialog"
  aria-label={translateText('Dados do grupo')}
  aria-modal="false"
  initial={{ x: '100%', opacity: 0.7 }}
  animate={{ x: 0, opacity: 1 }}
  exit={{ x: '100%', opacity: 0.7 }}
  transition={{ type: 'spring', stiffness: 330, damping: 34, mass: 0.8 }}
  className="absolute inset-y-0 right-0 z-40 flex w-[min(420px,92vw)] flex-col border-l border-[#DCE3EB] bg-white shadow-2xl lg:w-[min(360px,40vw)]"
>
  <header className="flex min-h-14 shrink-0 items-center gap-3 border-b border-[#E7ECF1] px-4">
    <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-[#263548]">{translateText('Dados do grupo')}</h2>
    <button type="button" onClick={onClose} aria-label={translateText('Fechar dados do grupo')} className="rounded-lg p-2 text-slate-500 transition-colors hover:bg-[#F1F4F7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"><X size={18}/></button>
  </header>
  <div className="min-h-0 flex-1 overflow-y-auto p-5 sm:p-6">
    <div className="flex flex-col items-center border-b border-[#E7ECF1] pb-6 text-center">
      <span className="inline-flex h-20 w-20 items-center justify-center rounded-full bg-[#263548] text-[#FFAA00]"><Users size={32}/></span>
      <h3 className="mt-4 max-w-full truncate text-xl font-semibold text-[#263548]">{group.name}</h3>
      <p className="mt-1 text-sm text-slate-500">{group.sector || translateText('Grupo de produção')}</p>
      <p className="mt-2 text-xs text-slate-500">{members.length} {translateText('participantes')}</p>
    </div>
    <section className="mt-5" aria-labelledby="group-members-title">
      <h4 id="group-members-title" className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">{translateText('Participantes')}</h4>
      <div className="divide-y divide-[#E7ECF1] overflow-hidden rounded-xl border border-[#E7ECF1]">{members.map(member => <button key={member.id} type="button" onClick={() => onSelectMember(member)} className="flex w-full items-center gap-3 px-3 py-3 text-left transition-colors hover:bg-[#F8FAFC] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-amber-400"><ContactAvatar name={member.name} avatarUrl={member.avatarUrl} size="list"/><span className="min-w-0 flex-1"><b className="block truncate text-sm text-[#263548]">{member.name}</b><small className="text-xs text-slate-500">{member.department || translateText(roleLabel(member.role))}</small></span><UserRound size={16} className="shrink-0 text-slate-400"/></button>)}{members.length === 0 && <p className="px-3 py-5 text-center text-xs text-slate-500">{translateText('Nenhum participante encontrado.')}</p>}</div>
    </section>
  </div>
</motion.aside>;

const MessageList: React.FC<{ messages: Message[]; searchQuery?: string; loadingSearch?: boolean; selectedMessageId: number | null; highlightedMessageId?: number | null; scrollerRef: React.RefObject<HTMLDivElement | null>; loadOlder: () => void; hasOlder: boolean; loadingOlder: boolean; groupId?: number | null; directId?: number | null; conversationKey: string; currentUserUid: string; canConvert?: boolean; messageActions: LocalMessageActions; onTogglePinned: (messageId: number) => void; onToggleFavorite: (messageId: number) => void; onOpenImage: (messageId: number) => void; onConvertToOccurrence: (message: Message) => void; onAskAssistant: (message: Message) => void; onReply: (message: Message) => void; onForward: (message: Message) => void; onDetails: (message: Message) => void; onDelete: (message: Message) => void; onEdit: (message: Message) => void; onToggleReaction: (message: Message, emoji: string) => void }> = ({ messages, searchQuery = '', loadingSearch = false, selectedMessageId, highlightedMessageId = null, scrollerRef, loadOlder, hasOlder, loadingOlder, groupId, directId, conversationKey, currentUserUid, canConvert = true, messageActions, onTogglePinned, onToggleFavorite, onOpenImage, onConvertToOccurrence, onAskAssistant, onReply, onForward, onDetails, onDelete, onEdit, onToggleReaction }) => {
  const [openMenuId, setOpenMenuId] = useState<number | null>(null);
  const [reactionMenuId, setReactionMenuId] = useState<number | null>(null);
  const [menuAbove, setMenuAbove] = useState(false);
  const [menuPosition, setMenuPosition] = useState<React.CSSProperties>({});
  const [copied, setCopied] = useState(false);
  const [quotedMessageId, setQuotedMessageId] = useState<number | null>(null);
  const quotedTimerRef = useRef<number | null>(null);
  const latestMessageIdRef = useRef<number | null>(null);
  const query = searchQuery.trim().toLocaleLowerCase();
  const visibleMessages = (Array.isArray(messages) ? messages : []).filter(message => !query || `${message.body} ${message.authorName}`.toLocaleLowerCase().includes(query));
  const groupedMessages = groupMessagesByDay(visibleMessages, (message) => message.createdAt);
  const quickReactions = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
  const locateQuotedMessage = (messageId: number) => {
    if (quotedTimerRef.current !== null) {
      window.clearTimeout(quotedTimerRef.current);
      quotedTimerRef.current = null;
    }
    setQuotedMessageId(messageId);
    const tryScroll = (attemptsLeft: number) => {
      const target = scrollerRef.current?.querySelector(`[data-message-id="${messageId}"]`);
      if (target instanceof HTMLElement) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
        window.setTimeout(() => target.focus({ preventScroll: true }), 420);
      } else if (attemptsLeft > 0) {
        window.setTimeout(() => tryScroll(attemptsLeft - 1), 90);
      }
    };
    window.setTimeout(() => tryScroll(8), 40);
    quotedTimerRef.current = window.setTimeout(() => {
      setQuotedMessageId(current => current === messageId ? null : current);
      quotedTimerRef.current = null;
    }, 2600);
  };
  useEffect(() => () => {
    if (quotedTimerRef.current !== null) window.clearTimeout(quotedTimerRef.current);
  }, []);
  useEffect(() => {
    setOpenMenuId(null);
    setReactionMenuId(null);
  }, [currentUserUid, conversationKey]);
  useEffect(() => {
    if (openMenuId === null) return;
    const closeOnOutside = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && !target.closest('[data-message-action-menu], [data-message-action-trigger]')) {
        setOpenMenuId(null);
        setReactionMenuId(null);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setOpenMenuId(null); setReactionMenuId(null); }
    };
    document.addEventListener('pointerdown', closeOnOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [openMenuId]);
  useLayoutEffect(() => {
    const latest = messages[messages.length - 1];
    const scroller = scrollerRef.current;
    if (!latest || !scroller) return;
    const previousId = latestMessageIdRef.current;
    if (previousId !== latest.id) {
      const distanceFromBottom = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
      const shouldFollow = previousId === null || latest.authorUid === currentUserUid || distanceFromBottom < 120;
      if (shouldFollow) scroller.scrollTo({ top: scroller.scrollHeight, behavior: previousId === null ? 'auto' : 'smooth' });
    }
    latestMessageIdRef.current = latest.id;
  }, [messages, scrollerRef, currentUserUid]);
  const togglePinned = (message: Message) => onTogglePinned(message.id);
  const toggleFavorite = (message: Message) => onToggleFavorite(message.id);
  const openAssistantWithMessage = (message: Message) => {
    onAskAssistant(message);
    setOpenMenuId(null);
  };
  const toggleMenu = (event: React.MouseEvent<HTMLButtonElement>, messageId: number) => {
    if (openMenuId === messageId) { setOpenMenuId(null); setReactionMenuId(null); return; }
    const bounds = event.currentTarget.getBoundingClientRect();
    const menuWidth = Math.min(224, window.innerWidth - 16);
    const menuHeight = Math.min(380, window.innerHeight - 16);
    const left = Math.max(8, Math.min(bounds.right - menuWidth, window.innerWidth - menuWidth - 8));
    const spaceBelow = window.innerHeight - bounds.bottom - 8;
    const shouldOpenAbove = spaceBelow < Math.min(menuHeight, 300);
    const top = shouldOpenAbove ? Math.max(8, bounds.top - menuHeight - 4) : bounds.bottom + 4;
    setMenuAbove(shouldOpenAbove);
    setMenuPosition({ left: `${left}px`, top: `${top}px`, width: `${menuWidth}px`, maxHeight: shouldOpenAbove ? `${Math.max(96, bounds.top - top - 4)}px` : `calc(100dvh - ${top + 8}px)` });
    setReactionMenuId(null);
    setOpenMenuId(messageId);
  };
  const copyMessage = async (message: Message) => {
    try { await navigator.clipboard.writeText(message.body); setCopied(true); window.setTimeout(() => setCopied(false), 1600); }
    catch { setCopied(false); }
    setOpenMenuId(null);
  };
  return <div ref={scrollerRef} aria-label="Mensagens da conversa" aria-busy={loadingOlder || loadingSearch} onScroll={event => { if (event.currentTarget.scrollTop < 220 && hasOlder && !loadingOlder) loadOlder(); }} className="relative min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain p-3 pb-5 sm:p-6">
    <div className="sr-only" aria-live="polite">{loadingSearch ? translateText('Pesquisando mensagens.') : loadingOlder ? translateText('Carregando mensagens anteriores.') : visibleMessages.length ? `${visibleMessages.length} ${translateText('mensagens carregadas')}` : translateText('Nenhuma mensagem nesta conversa.')}</div>
    {(loadingOlder || loadingSearch || hasOlder && !messages.length) && <div role="status" className="sticky top-1 z-10 mx-auto w-fit rounded-full bg-white px-3 py-1.5 text-[11px] text-slate-500 shadow">{loadingSearch ? translateText('Pesquisando todo o histórico…') : loadingOlder ? translateText('Carregando mensagens anteriores…') : ''}</div>}
    {copied && <div role="status" className="sticky top-1 z-10 mx-auto w-fit rounded-full bg-[#151C25] px-3 py-1.5 text-xs text-white shadow">Mensagem copiada</div>}
    {!visibleMessages.length && !loadingOlder && !loadingSearch && <div role="status" className="m-auto max-w-xs px-5 py-10 text-center text-sm leading-6 text-slate-500">{query ? translateText('Nenhuma mensagem encontrada.') : translateText('Nenhuma mensagem ainda. Envie uma mensagem para iniciar a conversa.')}</div>}
    {groupedMessages.map((dayGroup) => (
      <div key={dayGroup.dayKey} className="space-y-3">
        {dayGroup.label && (
          <div data-chat-date-pill className="pointer-events-none sticky top-1.5 z-[5] flex justify-center py-0.5">
            <span className="rounded-lg border border-[#D4DCE6] bg-white/95 px-3 py-1 text-[11px] font-medium text-slate-600 shadow-xs backdrop-blur-xs">
              {dayGroup.label}
            </span>
          </div>
        )}
        {dayGroup.items.map((message, index) => {
          const quoted = messages.find(item => item.id === message.replyToMessageId);
          const own = message.authorUid === api.getUser()?.uid;
          const readByCount = message.readByCount || 0;
          const recipientCount = message.recipientCount || 0;
          const allRecipientsRead = recipientCount > 0 && readByCount >= recipientCount;
          const isActiveHighlight = selectedMessageId === message.id || highlightedMessageId === message.id || quotedMessageId === message.id;
          return <article key={`msg-${message.id || index}-${message.createdAt || ''}`} data-message-id={message.id} data-message-bubble data-message-own={own ? 'true' : 'false'} tabIndex={quotedMessageId === message.id ? -1 : undefined} className={`group relative w-fit min-w-0 max-w-[90%] rounded-xl border px-3.5 py-2.5 shadow-sm transition-[border-color,box-shadow,transform,background-color] duration-300 sm:max-w-[82%] ${own ? 'ml-auto border-[#D4AE58] bg-[#FFF4D6]' : 'border-[#C4CED9] bg-white'} ${isActiveHighlight ? 'border-[#FFAA00] bg-[#FFF1C8] shadow-[0_0_0_4px_rgba(255,170,0,0.18),0_10px_30px_rgba(38,53,72,0.16)] ring-2 ring-[#FFAA00]/50' : ''} ${quotedMessageId === message.id ? 'communication-message-quoted-focus' : ''}`}>
            <AnimatePresence>
              {openMenuId === message.id && <motion.div
                key={`menu-${message.id}`}
                data-message-action-menu
                role="menu"
                initial={{ opacity: 0, y: menuAbove ? 5 : -5, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: menuAbove ? 3 : -3, scale: 0.98 }}
                transition={{ duration: 0.14, ease: 'easeOut' }}
                style={menuPosition}
                data-theme-message-menu
                className={`fixed z-[100] overflow-y-auto overscroll-contain rounded-xl border py-1.5 shadow-xl ${menuAbove ? 'origin-bottom-right' : 'origin-top-right'}`}
              >
                <MessageMenuItem icon={<Info size={15}/>} label="Dados da mensagem" onClick={() => { onDetails(message); setOpenMenuId(null); }} />
                {!message.deletedAt && <>
                  <MessageMenuItem icon={<Reply size={15}/>} label="Responder" onClick={() => { onReply(message); setOpenMenuId(null); }} />
                  {message.authorUid === currentUserUid && Date.now() - new Date(message.createdAt).getTime() <= 15 * 60_000 && !message.hasAudio && !message.hasImage && !message.attachmentType && <MessageMenuItem icon={<Pencil size={15}/>} label="Editar mensagem" onClick={() => { onEdit(message); setOpenMenuId(null); }} />}
                  <MessageMenuItem icon={<Copy size={15}/>} label="Copiar" onClick={() => void copyMessage(message)} />
                  <MessageMenuItem icon={<Smile size={15}/>} label="Reagir" onClick={() => setReactionMenuId(reactionMenuId === message.id ? null : message.id)} />
                  <AnimatePresence initial={false}>
                    {reactionMenuId === message.id && <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.14 }} className="flex justify-around overflow-hidden border-y border-white/10 px-2 py-1.5" aria-label={translateText('Reações rápidas')}>
                      {quickReactions.map(emoji => <button key={emoji} type="button" role="menuitem" onClick={() => { onToggleReaction(message, emoji); setOpenMenuId(null); setReactionMenuId(null); }} aria-label={`${translateText('Reagir com')} ${emoji}`} title={`${translateText('Reagir com')} ${emoji}`} className="rounded-md p-1 text-lg transition-transform hover:scale-125">{emoji}</button>)}
                    </motion.div>}
                  </AnimatePresence>
                  <MessageMenuItem icon={<Forward size={15}/>} label="Encaminhar" onClick={() => { onForward(message); setOpenMenuId(null); }} />
                  {canConvert && !message.hasAudio && <MessageMenuItem icon={<AlertTriangle size={15}/>} label="Transformar em ocorrência" onClick={() => { onConvertToOccurrence(message); setOpenMenuId(null); }} />}
                  <MessageMenuItem icon={<Pin size={15}/>} label={messageActions.pinnedId === message.id ? 'Desafixar para você' : 'Fixar para você'} onClick={() => { togglePinned(message); setOpenMenuId(null); }} />
                  <MessageMenuItem icon={<Sparkles size={15}/>} label="Perguntar ao Assistente Flash" onClick={() => openAssistantWithMessage(message)} />
                  <MessageMenuItem icon={<Star size={15} className={messageActions.favoriteIds.includes(message.id) ? 'fill-current text-amber-300' : ''}/>} label={messageActions.favoriteIds.includes(message.id) ? 'Remover dos favoritos' : 'Favoritar mensagem'} onClick={() => { toggleFavorite(message); setOpenMenuId(null); }} />
                  {own && <div className="my-1 border-t border-white/10 pt-1"><MessageMenuItem destructive icon={<Trash2 size={15}/>} label="Apagar para todos" onClick={() => { onDelete(message); setOpenMenuId(null); }} /></div>}
                </>}
              </motion.div>}
            </AnimatePresence>
            <div className="mb-1 flex min-h-8 items-center gap-2"><p className="min-w-0 truncate text-[10px] font-semibold text-[#916B19]">{message.authorName}</p>{messageActions.pinnedId === message.id && <span title={translateText('Fixada para você')} className="inline-flex shrink-0 items-center gap-0.5 text-[9px] text-slate-500"><Pin size={10}/>{translateText('Fixada')}</span>}<button type="button" data-message-action-trigger aria-haspopup="menu" onClick={event => toggleMenu(event, message.id)} aria-label={translateText('Ações da mensagem')} title={translateText('Ações da mensagem')} aria-expanded={openMenuId === message.id} className={`ml-auto inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${openMenuId === message.id ? 'border-amber-500 bg-amber-100 text-[#573900]' : 'border-slate-300 bg-white/90 text-slate-600 hover:border-amber-500 hover:bg-amber-50 hover:text-[#573900] md:opacity-0 md:group-hover:opacity-100 md:focus:opacity-100'}`}><ChevronDown className={`transition-transform ${openMenuId === message.id && menuAbove ? 'rotate-180' : ''}`} size={18}/></button></div>
            {message.replyToMessageId && <button type="button" data-message-quote aria-label={translateText('Ir para mensagem respondida')} onClick={() => locateQuotedMessage(message.replyToMessageId!)} className="group/quote mb-2 block w-full cursor-pointer overflow-hidden rounded-lg border border-[#D8E0E8] border-l-4 border-l-[#FFAA00] bg-[#F8FAFC] text-left shadow-[0_1px_2px_rgba(38,53,72,0.06)] transition-[background-color,border-color,box-shadow] hover:border-[#C58A12] hover:bg-[#FFF9E9] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FFAA00]/50"><QuotedReferenceContent quoted={quoted} currentUserUid={currentUserUid} groupId={groupId} directId={directId} /></button>}
            {(message.imagePreviewUrl || (message.hasImage && !message.deletedAt && message.retentionStatus !== 'DELETED')) && (
              <div className="mb-1.5">
                <AnnotatedImagePreview
                  cacheKey={`${conversationKey}:${message.id}`}
                  initialUrl={message.imagePreviewUrl}
                  loadImageUrl={
                    groupId !== undefined && groupId !== null
                      ? () => api.getCommunicationGroupImage(groupId, message.id)
                      : () => api.getCommunicationDirectImage(directId!, message.id)
                  }
                  drawingData={message.drawingData}
                  canDraw={false}
                  hideActionBar
                  onOpen={() => onOpenImage(message.id)}
                  caption={message.body}
                />
              </div>
            )}
            {message.hasImage && !message.deletedAt && message.retentionStatus === 'DELETED' && (
              <p className="mb-1 rounded-lg border border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-2.5 py-1.5 text-[11px] text-slate-500">
                {translateText('Mídia expirada após retenção (metadados preservados)')}
              </p>
            )}
            {message.audioPreviewUrl ? <audio controls preload="metadata" src={message.audioPreviewUrl} className="w-[min(280px,68vw)] max-w-full"/> : message.hasAudio && message.retentionStatus === 'DELETED' ? <p className="rounded-lg border border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-2.5 py-1.5 text-[11px] text-slate-500">{translateText('Áudio removido após 90 dias (transcrição preservada)')}</p> : message.hasAudio && groupId !== undefined && groupId !== null ? <PrivateAudioPlayer message={message} load={() => api.getCommunicationGroupAudio(groupId, message.id)}/> : message.hasAudio && directId !== undefined && directId !== null ? <PrivateAudioPlayer message={message} load={() => api.getCommunicationDirectAudio(directId, message.id)}/> : message.hasFile && message.retentionStatus === 'DELETED' ? <p className="rounded-lg border border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-2.5 py-1.5 text-[11px] text-slate-500">{translateText('Arquivo removido após retenção.')}</p> : message.hasFile && groupId !== undefined && groupId !== null ? <PrivateAttachmentButton fileName={message.attachmentFileName || message.body} load={() => api.getCommunicationGroupAttachment(groupId, message.id)}/> : message.hasFile && directId !== undefined && directId !== null ? <PrivateAttachmentButton fileName={message.attachmentFileName || message.body} load={() => api.getCommunicationDirectAttachment(directId, message.id)}/> : (message.hasImage && (message.body === 'Imagem anexada' || message.body === 'Print anexado') && !message.deletedAt) ? null : <p className={`whitespace-pre-wrap break-words text-sm ${message.deletedAt ? 'italic text-slate-500' : 'text-[#263548]'}`}>{message.body}</p>}
            {message.hasAudio && <p className="mt-1 text-[10px] text-slate-500">{translateText('Áudio')} · {Math.max(1, Math.round((message.audioDurationMs || 0) / 1000))}s</p>}
            {message.transcriptionText && !message.deletedAt && (
              <p className="mt-1.5 break-words rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 text-xs leading-relaxed text-[#263548]">
                <strong className="text-[10px] uppercase tracking-wide text-slate-500">{translateText('Transcrição')}: </strong>
                {message.transcriptionText}
              </p>
            )}
            {!!message.reactions?.length && <div className="mt-2 flex flex-wrap gap-1.5">{message.reactions.map(reaction => <button key={reaction.emoji} type="button" onClick={() => onToggleReaction(message, reaction.emoji)} aria-label={`${reaction.emoji}, ${reaction.count} reações${reaction.reactedByMe ? ', sua reação' : ''}`} aria-pressed={reaction.reactedByMe} className={`rounded-full border px-2 py-0.5 text-xs transition ${reaction.reactedByMe ? 'border-[#D59A12] bg-[#FFF1C8]' : 'border-[#DCE3EB] bg-white hover:bg-[#F1F4F7]'}`}>{reaction.emoji} <span className="text-[10px] text-slate-600">{reaction.count}</span></button>)}</div>}
            <div className="mt-1 flex items-center justify-end gap-1 text-[10px] text-slate-400">{messageActions.favoriteIds.includes(message.id) && <Star size={11} className="fill-amber-400 text-amber-500" aria-label={translateText('Favorita')} />}{message.editedAt && !message.deletedAt && <span>{translateText('Editada')}</span>}<time>{formatMessageTime(message.createdAt)}</time>{own && recipientCount > 0 && <span title={allRecipientsRead ? 'Lida por todos' : readByCount ? `Lida por ${readByCount} de ${recipientCount}` : 'Enviada'} aria-label={allRecipientsRead ? 'Lida por todos' : readByCount ? `Lida por ${readByCount} de ${recipientCount}` : 'Enviada'} className={allRecipientsRead ? 'text-sky-600' : 'text-slate-400'}>{readByCount ? <CheckCheck size={13}/> : <Check size={13}/>}</span>}</div>
          </article>;
        })}
      </div>
    ))}
  </div>;
};

const MessageDetailsPanel: React.FC<{ message: Message; quotedMessage?: Message | null; currentUserUid?: string; onClose: () => void }> = ({ message, quotedMessage = null, currentUserUid, onClose }) => {
  const sentAt = new Date(message.createdAt);
  const readBy = message.readBy || [];
  const readTimeLabel = (value: string) => {
    const date = new Date(value);
    const sameDay = date.toDateString() === new Date().toDateString();
    return sameDay ? `${translateText('Hoje às')} ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : date.toLocaleString();
  };
  const quotedSummary = quotedMessage
    ? (quotedMessage.deletedAt
      ? translateText('Mensagem apagada')
      : isQuotedImageMessage(quotedMessage)
        ? translateText('Foto')
        : isQuotedAudioMessage(quotedMessage)
          ? translateText('Áudio')
          : isQuotedFileMessage(quotedMessage)
            ? (quotedMessage.attachmentFileName || quotedMessage.body || translateText('Arquivo'))
            : quotedMessage.body)
    : `#${message.replyToMessageId}`;
  const quotedAuthor = quotedMessage
    ? (currentUserUid && quotedMessage.authorUid === currentUserUid ? translateText('Você') : quotedMessage.authorName)
    : null;
  return <motion.aside
    role="dialog"
    aria-label={translateText('Dados da mensagem')}
    aria-modal="false"
    initial={{ x: '100%', opacity: 0.7 }}
    animate={{ x: 0, opacity: 1 }}
    exit={{ x: '100%', opacity: 0.7 }}
    transition={{ type: 'spring', stiffness: 330, damping: 34, mass: 0.8 }}
    className="absolute inset-y-0 right-0 z-40 flex w-[min(420px,92vw)] flex-col border-l border-[#DCE3EB] bg-white shadow-2xl lg:w-[min(360px,40vw)]"
  >
    <header className="flex min-h-14 shrink-0 items-center gap-3 border-b border-[#E7ECF1] px-4">
      <button type="button" onClick={onClose} aria-label={translateText('Fechar detalhes da mensagem')} className="rounded-lg p-2 text-slate-500 transition-colors hover:bg-[#F1F4F7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"><X size={18}/></button>
      <h2 className="text-sm font-semibold text-[#263548]">{translateText('Dados da mensagem')}</h2>
    </header>
    <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-4 sm:p-5">
      <div className="rounded-xl border border-[#E7ECF1] bg-[#F8FAFC] p-3.5">
        {message.hasAudio ? <p className="text-sm font-medium text-[#263548]">{translateText('Mensagem de áudio')}</p> : <p className="whitespace-pre-wrap break-words text-sm leading-6 text-[#263548]">{message.body}</p>}
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[#E7ECF1] pt-2 text-[11px] text-slate-500"><span className="font-medium text-[#475569]">{message.authorName}</span><time dateTime={message.createdAt}>{sentAt.toLocaleString()}</time></div>
      </div>

      {message.replyToMessageId && <div className="rounded-lg border-l-2 border-amber-400 bg-[#F8FAFC] px-3 py-2"><p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">{translateText('Resposta a mensagem')}{quotedAuthor ? ` · ${quotedAuthor}` : ''}</p><p className="mt-1 truncate text-xs text-[#475569]">{quotedSummary}</p></div>}

      <section aria-labelledby="message-send-status" className="space-y-3">
        <h3 id="message-send-status" className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">{translateText('Status de envio')}</h3>
        <div className="flex items-start gap-3 rounded-lg px-1 py-2"><Check size={17} className="mt-0.5 shrink-0 text-slate-400"/><div><p className="text-sm font-medium text-[#263548]">{translateText('Enviada')}</p><p className="mt-0.5 text-xs text-slate-500">{sentAt.toLocaleString()}</p></div></div>
        {message.recipientCount !== undefined ? <>
          <div className="flex items-start gap-3 rounded-lg px-1 py-2"><CheckCheck size={18} className="mt-0.5 shrink-0 text-sky-600"/><div><p className="text-sm font-medium text-[#263548]">{translateText('Confirmações de leitura')}</p><p className="mt-0.5 text-xs text-slate-500">{readBy.length} / {message.recipientCount} {translateText('participantes')}</p></div></div>
          {readBy.length > 0 ? <div className="overflow-hidden rounded-xl border border-[#E7ECF1] divide-y divide-[#E7ECF1]">{readBy.map(reader => <div key={reader.userId} className="flex items-center gap-3 px-3 py-3"><ContactAvatar name={reader.name} avatarUrl={reader.avatarUrl} size="list"/><span className="min-w-0 flex-1"><b className="block truncate text-sm font-medium text-[#263548]">{reader.name}</b><small className="text-xs text-slate-500">{translateText('Lida')} · {readTimeLabel(reader.readAt)}</small></span><CheckCheck size={16} className="shrink-0 text-sky-600"/></div>)}</div>
            : <p className="rounded-lg bg-[#F8FAFC] px-3 py-3 text-xs text-slate-500">{message.recipientCount ? translateText('Ainda não lida') : translateText('Sem outros participantes')}</p>}
        </> : <p className="rounded-lg bg-[#F8FAFC] px-3 py-3 text-xs leading-5 text-slate-500">{translateText('A confirmação de leitura desta mensagem não está disponível.')}</p>}
      </section>
    </div>
  </motion.aside>;
};

const ContactDetailsPanel: React.FC<{ user: DirectoryUser; onClose: () => void; onBack?: () => void; onStartConversation?: () => void }> = ({ user, onClose, onBack, onStartConversation }) => <motion.aside
  role="dialog"
  aria-label={translateText('Dados do contato')}
  aria-modal="false"
  initial={{ x: '100%', opacity: 0.7 }}
  animate={{ x: 0, opacity: 1 }}
  exit={{ x: '100%', opacity: 0.7 }}
  transition={{ type: 'spring', stiffness: 330, damping: 34, mass: 0.8 }}
  className="absolute inset-y-0 right-0 z-40 flex w-[min(420px,92vw)] flex-col border-l border-[#DCE3EB] bg-white shadow-2xl lg:w-[min(360px,40vw)]"
>
  <header className="flex min-h-14 shrink-0 items-center gap-2 border-b border-[#E7ECF1] px-3.5">
    {onBack && <button type="button" onClick={onBack} aria-label={translateText('Voltar às informações do grupo')} className="rounded-lg p-2 text-slate-500 transition-colors hover:bg-[#F1F4F7]"><ArrowLeft size={18}/></button>}
    <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-[#263548]">{translateText('Dados do contato')}</h2>
    <button type="button" onClick={onClose} aria-label={translateText('Fechar dados do contato')} className="rounded-lg p-2 text-slate-500 transition-colors hover:bg-[#F1F4F7]"><X size={18}/></button>
  </header>
  <div className="min-h-0 flex-1 overflow-y-auto p-5 sm:p-6">
    <div className="flex flex-col items-center border-b border-[#E7ECF1] pb-6 text-center">
      <ContactAvatar name={user.name} avatarUrl={user.avatarUrl} size="profile"/>
      <h3 className="mt-4 max-w-full truncate text-xl font-semibold text-[#263548]">{user.name}</h3>
      <p className="mt-1 text-sm text-slate-500">{translateText(roleLabel(user.role))}</p>
    </div>
    <section className="mt-5" aria-labelledby="contact-data-title">
      <h4 id="contact-data-title" className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">{translateText('Informações')}</h4>
      <div className="divide-y divide-[#E7ECF1] rounded-xl border border-[#E7ECF1]">
        <ProfileRow label={translateText('Setor')} value={user.department || translateText('Não informado')}/>
        <ProfileRow label={translateText('Acesso')} value={translateText(roleLabel(user.role))}/>
      </div>
    </section>
    {onStartConversation && <button type="button" onClick={onStartConversation} className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#FFAA00] px-4 py-3 text-sm font-semibold text-[#151C25] transition-colors hover:bg-amber-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"><MessageCircle size={17}/>{translateText('Iniciar conversa individual')}</button>}
  </div>
</motion.aside>;

const MessageMenuItem: React.FC<{ icon: React.ReactNode; label: string; onClick: () => void; destructive?: boolean }> = ({ icon, label, onClick, destructive = false }) => <button type="button" role="menuitem" onClick={onClick} className={`message-menu-item flex min-h-10 w-full items-center gap-3 px-3.5 py-2 text-left text-[12px] font-medium transition-colors ${destructive ? 'message-menu-item-destructive' : ''}`}>
  <span className="message-menu-icon">{icon}</span><span>{translateText(label)}</span>
</button>;

const ConversationLastMessagePreview: React.FC<{
  message: LastMessageSummary | null;
  isGroup: boolean;
  currentUserUid?: string;
  fallbackText: string;
}> = ({ message, isGroup, currentUserUid, fallbackText }) => {
  if (!message) {
    return <small className="mt-1 block truncate text-xs text-slate-500">{fallbackText}</small>;
  }
  const isMe = Boolean(currentUserUid && message.authorUid === currentUserUid);
  const senderPrefix = isMe ? `${translateText('Você')}: ` : isGroup ? `${message.authorName}: ` : '';
  const isImage = !message.deletedAt && (
    Boolean(message.hasImage)
    || message.attachmentType === 'IMAGE'
    || message.attachmentType === 'DRAWING'
    || message.body === 'Imagem anexada'
    || message.body === 'Print anexado'
  );
  const isAudio = !message.deletedAt && (Boolean(message.hasAudio) || message.body === 'Mensagem de áudio');

  if (isImage) {
    const customCaption = message.body && message.body !== 'Imagem anexada' && message.body !== 'Print anexado' ? message.body : '';
    return (
      <small className="mt-1 flex min-w-0 items-center gap-1 text-xs text-slate-500">
        {senderPrefix && <span className="shrink-0">{senderPrefix}</span>}
        <ImageIcon size={13} className="shrink-0 opacity-85" aria-hidden="true" />
        <span className="truncate">{customCaption || translateText('Foto')}</span>
      </small>
    );
  }

  if (isAudio) {
    return (
      <small className="mt-1 flex min-w-0 items-center gap-1 text-xs text-slate-500">
        {senderPrefix && <span className="shrink-0">{senderPrefix}</span>}
        <Mic size={13} className="shrink-0 opacity-85" aria-hidden="true" />
        <span className="truncate">{translateText('Áudio')}</span>
      </small>
    );
  }

  return (
    <small className="mt-1 block truncate text-xs text-slate-500">
      {senderPrefix ? `${senderPrefix}${message.body}` : message.body}
    </small>
  );
};

const MessageComposer: React.FC<{ body: string; setBody: (value: string) => void; send: () => void; sending: boolean; pendingCount?: number; mentionCandidates: DirectoryUser[]; mediaDisabled?: boolean; degradedNotice?: string | null; onSendAudio: (audio: Blob, durationMs: number) => Promise<void>; onSelectImages: (files: File[]) => void; onSelectFiles: (files: File[]) => void; replyingTo: Message | null; cancelReply: () => void; currentUserUid?: string; groupId?: number | null; directId?: number | null }> = ({ body, setBody, send, sending, pendingCount = 0, mentionCandidates, mediaDisabled = false, degradedNotice = null, onSendAudio, onSelectImages, onSelectFiles, replyingTo, cancelReply, currentUserUid, groupId, directId }) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const attachmentInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  useAutoResizeTextarea(textareaRef, body, 168);
  const mentionOptions = mentionQuery === null ? [] : mentionCandidates
    .filter(user => user.name.toLocaleLowerCase().includes(mentionQuery.toLocaleLowerCase()))
    .slice(0, 6);
  const updateBody = (value: string) => {
    setBody(value);
    const token = value.split(/\s/).at(-1) || '';
    setMentionQuery(token.startsWith('@') && token.length <= 40 ? token.slice(1) : null);
  };
  const selectMention = (user: DirectoryUser) => {
    const prefix = body.replace(/\S*$/, '');
    setBody(`${prefix}@${user.name} `);
    setMentionQuery(null);
    requestAnimationFrame(() => textareaRef.current?.focus());
  };
  return <form data-chat-composer onSubmit={event => { event.preventDefault(); void send(); }} className="relative z-10 flex shrink-0 flex-col gap-2 border-t border-[#DCE3EB] bg-[#F1F4F7] p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:p-4">
  {degradedNotice && <div role="status" className="flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900"><AlertTriangle size={15} className="shrink-0 text-amber-600" /><span>{degradedNotice}</span></div>}
  {pendingCount > 0 && <div role="status" className="flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"><span>{pendingCount === 1 ? translateText('1 mensagem aguardando conexão') : `${pendingCount} ${translateText('mensagens aguardando conexão')}`}</span><span className="font-medium text-amber-700">{translateText('Será enviada automaticamente')}</span></div>}
  {replyingTo && <div data-composer-reply className="flex items-stretch gap-2 overflow-hidden rounded-xl border border-[#DCE3EB] border-l-4 border-l-[#FFAA00] bg-white shadow-sm"><div className="min-w-0 flex-1"><QuotedReferenceContent quoted={replyingTo} currentUserUid={currentUserUid} groupId={groupId} directId={directId} authorPrefix={`${translateText('Respondendo a')} `} /></div><button type="button" onClick={cancelReply} aria-label={translateText('Cancelar resposta')} className="mr-1.5 my-auto inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-[#F1F4F7]"><X size={16}/></button></div>}
  <div data-chat-composer-pill className="flex min-h-12 w-full items-end gap-1 rounded-[24px] border border-[#D0D5DC] bg-white px-2 py-1 shadow-sm transition-colors focus-within:border-[#B8891F] focus-within:ring-2 focus-within:ring-amber-400/20">
    <EmojiPicker buttonClassName="!border-transparent !bg-transparent hover:!border-transparent hover:!bg-[#F1F4F7]" onSelect={emoji => setBody(`${body}${emoji}`.slice(0, 4000))}/>
    <input
      ref={fileInputRef}
      type="file"
      accept="image/png,image/jpeg,image/webp"
      multiple
      className="hidden"
      onChange={(event) => {
        const picked = Array.from(event.target.files || []);
        event.target.value = '';
        if (picked.length) onSelectImages(picked);
      }}
    />
    <input ref={attachmentInputRef} type="file" accept=".pdf,.docx,.xlsx,.pptx,.csv,.txt" multiple className="hidden" onChange={event => { const picked = Array.from(event.target.files || []); event.target.value = ''; if (picked.length) onSelectFiles(picked); }}/>
    <button type="button" disabled={sending || mediaDisabled} onClick={() => attachmentInputRef.current?.click()} title={translateText('Anexar arquivo (PDF, Office, CSV ou TXT; até 10 MB)')} aria-label={translateText('Anexar arquivo')} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-[#F1F4F7] hover:text-[#263548] disabled:opacity-40"><Paperclip size={18}/></button>
    <button
      type="button"
      disabled={sending || mediaDisabled}
      onClick={() => fileInputRef.current?.click()}
      title={mediaDisabled ? translateText('Armazenamento quase cheio - envie só texto por enquanto') : translateText('Anexar print/imagem (até 5 MB)')}
      aria-label={translateText('Anexar print ou imagem')}
      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-[#F1F4F7] hover:text-[#263548] disabled:opacity-40"
    >
      <ImagePlus size={18} />
    </button>
    <textarea
      ref={textareaRef}
      aria-label={translateText('Digite uma mensagem')}
      value={body}
      onChange={event => updateBody(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }}
      maxLength={4000}
      rows={1}
      placeholder={translateText('Digite uma mensagem')}
      className="min-h-10 max-h-[168px] min-w-0 flex-1 resize-none border-0 bg-transparent px-1 py-2.5 text-sm leading-5 text-[#263548] outline-none placeholder:text-slate-500 focus:ring-0"
    />
    {body.trim() ? <button type="submit" disabled={sending} title={sending ? translateText('Enviando mensagem…') : translateText('Enviar mensagem')} aria-label={sending ? translateText('Enviando mensagem') : translateText('Enviar mensagem')} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#FFAA00] text-[#151C25] transition-colors hover:bg-amber-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 disabled:opacity-50"><SendPlaneIcon size={18}/></button>
      : <AudioRecorderButton onRecorded={onSendAudio} disabled={sending || mediaDisabled} label={mediaDisabled ? translateText('Armazenamento quase cheio - envie só texto por enquanto') : translateText('Gravar áudio')} buttonClassName="!border-transparent !bg-transparent hover:!border-transparent hover:!bg-[#F1F4F7]"/>}
  </div>
  {mentionOptions.length > 0 && <div role="listbox" aria-label={translateText('Sugestões de menção')} className="flex max-h-48 flex-col overflow-y-auto rounded-xl border border-[#DCE3EB] bg-white p-1 shadow-lg">
    <span className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">{translateText('Mencionar participante')}</span>
    {mentionOptions.map(user => <button key={user.id} type="button" role="option" onMouseDown={event => { event.preventDefault(); selectMention(user); }} className="flex items-center gap-2 rounded-lg px-2 py-2 text-left text-sm text-[#263548] hover:bg-[#F1F4F7]"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#263548] text-[10px] font-bold text-[#FFAA00]">{user.name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase()}</span><span className="min-w-0 truncate"><b className="block truncate">{user.name}</b>{user.department && <small className="block truncate text-[11px] text-slate-500">{user.department}</small>}</span></button>)}
  </div>}
</form>;
};

const ContactAvatar: React.FC<{ name: string; avatarUrl?: string | null; size: 'list' | 'header' | 'profile' }> = ({ name, avatarUrl, size }) => {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [avatarUrl]);
  const dimensions = size === 'profile' ? 'h-20 w-20 text-2xl' : size === 'header' ? 'h-10 w-10 text-sm' : 'h-11 w-11 text-xs';
  const initials = name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '?';
  return <span className={`relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#263548] font-semibold text-[#FFAA00] ${dimensions} ${size === 'profile' ? 'mx-auto' : ''}`}>
    {avatarUrl && !failed ? <img src={avatarUrl} alt="" className="absolute inset-0 h-full w-full object-cover" onError={() => setFailed(true)} /> : initials}
  </span>;
};

const isQuotedImageMessage = (message: Pick<Message, 'deletedAt' | 'retentionStatus' | 'imagePreviewUrl' | 'hasImage' | 'attachmentType' | 'body'>) => (
  !message.deletedAt
  && message.retentionStatus !== 'DELETED'
  && (
    Boolean(message.imagePreviewUrl)
    || Boolean(message.hasImage)
    || message.attachmentType === 'IMAGE'
    || message.attachmentType === 'DRAWING'
    || message.body === 'Imagem anexada'
    || message.body === 'Print anexado'
  )
);

const isQuotedAudioMessage = (message: Pick<Message, 'deletedAt' | 'retentionStatus' | 'audioPreviewUrl' | 'hasAudio' | 'body'>) => (
  !message.deletedAt
  && message.retentionStatus !== 'DELETED'
  && (Boolean(message.hasAudio) || Boolean(message.audioPreviewUrl) || message.body === 'Mensagem de áudio')
);

const isQuotedFileMessage = (message: Pick<Message, 'deletedAt' | 'retentionStatus' | 'hasFile' | 'attachmentType'>) => (
  !message.deletedAt
  && message.retentionStatus !== 'DELETED'
  && (Boolean(message.hasFile) || message.attachmentType === 'FILE')
);

const formatCompactDuration = (durationMs?: number | null) => {
  if (!durationMs || durationMs <= 0) return '';
  const totalSeconds = Math.max(1, Math.round(durationMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
};

const formatCompactFileSize = (bytes?: number | null) => {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
};

const getFileExtensionLabel = (fileName?: string | null) => {
  if (!fileName) return '';
  const dotIndex = fileName.lastIndexOf('.');
  if (dotIndex <= 0 || dotIndex === fileName.length - 1) return '';
  return fileName.slice(dotIndex + 1).trim().toUpperCase().slice(0, 6);
};

const QuotedImageThumbnail: React.FC<{
  message: Message;
  groupId?: number | null;
  directId?: number | null;
}> = ({ message, groupId, directId }) => {
  const [fetchedUrl, setFetchedUrl] = useState('');
  const [failed, setFailed] = useState(false);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({ w: 1000, h: 750 });
  const previewUrl = message.imagePreviewUrl || fetchedUrl;
  const canFetchRemote = !message.imagePreviewUrl && Boolean(message.hasImage) && (
    (groupId !== undefined && groupId !== null)
    || (directId !== undefined && directId !== null)
  );

  useEffect(() => {
    setFailed(false);
    if (message.imagePreviewUrl || !canFetchRemote) {
      setFetchedUrl('');
      return;
    }
    let active = true;
    const load = groupId !== undefined && groupId !== null
      ? () => api.getCommunicationGroupImage(groupId, message.id)
      : () => api.getCommunicationDirectImage(directId!, message.id);

    load()
      .then((nextUrl) => {
        if (!active) {
          URL.revokeObjectURL(nextUrl);
          return;
        }
        setFetchedUrl((prev) => {
          if (prev && prev !== nextUrl) URL.revokeObjectURL(prev);
          return nextUrl;
        });
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
    };
  }, [message.id, message.imagePreviewUrl, canFetchRemote, groupId, directId]);

  useEffect(() => () => {
    if (fetchedUrl) URL.revokeObjectURL(fetchedUrl);
  }, [fetchedUrl]);

  return (
    <span
      data-quote-media-tile
      className="relative flex w-14 shrink-0 self-stretch items-center justify-center overflow-hidden border-l border-[#D8E0E8]/70 bg-[#E6ECF3]"
    >
      {previewUrl && !failed ? (
        <>
          <img
            src={previewUrl}
            alt=""
            aria-hidden="true"
            onLoad={(event) => {
              const img = event.currentTarget;
              if (img.naturalWidth && img.naturalHeight) {
                setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
              }
            }}
            onError={() => setFailed(true)}
            className="h-full min-h-12 w-full object-cover transition-transform duration-200 group-hover/quote:scale-105"
          />
          <DrawingOverlaySvg
            drawingData={message.drawingData}
            aspectWidth={naturalSize.w}
            aspectHeight={naturalSize.h}
          />
        </>
      ) : (
        <Camera size={16} className="text-slate-500 opacity-75" aria-hidden="true" />
      )}
    </span>
  );
};

const QuotedReferenceContent: React.FC<{
  quoted?: Message | null;
  currentUserUid?: string;
  groupId?: number | null;
  directId?: number | null;
  authorPrefix?: string;
}> = ({ quoted, currentUserUid, groupId, directId, authorPrefix = '' }) => {
  const isOwnQuoted = Boolean(quoted && currentUserUid && quoted.authorUid === currentUserUid);
  const authorName = quoted
    ? (isOwnQuoted ? translateText('Você') : quoted.authorName)
    : translateText('Mensagem anterior');

  const isDeleted = Boolean(quoted?.deletedAt);
  const isExpired = Boolean(quoted && !isDeleted && quoted.retentionStatus === 'DELETED');
  const isImage = Boolean(quoted && isQuotedImageMessage(quoted));
  const isAudio = Boolean(quoted && isQuotedAudioMessage(quoted));
  const isFile = Boolean(quoted && isQuotedFileMessage(quoted));
  const customImageCaption = isImage && quoted?.body && quoted.body !== 'Imagem anexada' && quoted.body !== 'Print anexado'
    ? quoted.body
    : '';
  const durationLabel = isAudio ? formatCompactDuration(quoted?.audioDurationMs) : '';
  const fileName = isFile ? (quoted?.attachmentFileName || quoted?.body || translateText('Arquivo')) : '';
  const fileExt = isFile ? getFileExtensionLabel(fileName) : '';
  const fileSize = isFile ? formatCompactFileSize(quoted?.imageSizeBytes) : '';
  const fileMeta = [fileExt, fileSize].filter(Boolean).join(' · ');

  return (
    <span className="flex w-full items-stretch justify-between gap-2">
      <span className="min-w-0 flex-1 px-3 py-2">
        <span data-message-quote-author data-composer-reply-author={authorPrefix ? 'true' : undefined} className="block truncate text-[11px] font-bold text-[#916B19]">
          {authorPrefix ? `${authorPrefix}${authorName}` : authorName}
        </span>
        {!quoted ? (
          <span className="mt-0.5 block truncate text-xs italic text-slate-500">
            {translateText('Conteúdo fora do histórico carregado')}
          </span>
        ) : isDeleted ? (
          <span className="mt-0.5 block truncate text-xs italic text-slate-500">
            {translateText('Mensagem apagada')}
          </span>
        ) : isExpired ? (
          <span className="mt-0.5 block truncate text-xs italic text-slate-500">
            {translateText('Mídia removida após retenção')}
          </span>
        ) : isImage ? (
          <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs font-medium text-slate-600">
            <Camera size={13} className="shrink-0 opacity-80" aria-hidden="true" />
            <span className="truncate">{customImageCaption || translateText('Foto')}</span>
          </span>
        ) : isAudio ? (
          <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs font-medium text-slate-600">
            <Mic size={13} className="shrink-0 opacity-80" aria-hidden="true" />
            <span className="truncate tabular-nums">
              {translateText('Áudio')}{durationLabel ? ` · ${durationLabel}` : ''}
            </span>
          </span>
        ) : isFile ? (
          <>
            <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs font-medium text-slate-700">
              <FileText size={13} className="shrink-0 text-[#916B19]" aria-hidden="true" />
              <span className="truncate">{fileName}</span>
            </span>
            {fileMeta && (
              <span className="mt-0.5 block truncate text-[10px] font-medium tabular-nums text-slate-500">
                {fileMeta}
              </span>
            )}
          </>
        ) : (
          <span className="mt-0.5 line-clamp-2 break-words text-xs text-slate-600">
            {quoted.body}
          </span>
        )}
      </span>
      {quoted && isImage && (
        <QuotedImageThumbnail message={quoted} groupId={groupId} directId={directId} />
      )}
      {quoted && isFile && (
        <span
          data-quote-media-tile
          aria-hidden="true"
          className="flex w-13 shrink-0 self-stretch flex-col items-center justify-center gap-0.5 border-l border-[#D8E0E8]/70 bg-[#E6ECF3]/75 px-1 text-[#916B19]"
        >
          <FileText size={16} />
          {fileExt && <span className="max-w-full truncate text-[9px] font-bold tracking-tight">{fileExt.slice(0, 4)}</span>}
        </span>
      )}
      {quoted && isAudio && (
        <span
          data-quote-media-tile
          aria-hidden="true"
          className="flex w-13 shrink-0 self-stretch items-center justify-center border-l border-[#D8E0E8]/70 bg-[#E6ECF3]/75 text-[#916B19]"
        >
          <Mic size={16} />
        </span>
      )}
    </span>
  );
};

const PrivateAudioPlayer: React.FC<{ message: Message; load: () => Promise<string> }> = ({ message, load }) => {
  const [url, setUrl] = useState(''); const [failed, setFailed] = useState(false); const [loading, setLoading] = useState(false);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  const fetchAudio = async () => { setLoading(true); setFailed(false); try { setUrl(await load()); } catch { setFailed(true); } finally { setLoading(false); } };
  return url ? <audio controls preload="none" src={url} className="w-[min(280px,68vw)] max-w-full"/> : <button type="button" disabled={loading} onClick={() => void fetchAudio()} className="rounded-lg border border-[#DCE3EB] bg-white px-3 py-2 text-xs font-semibold text-[#263548] disabled:opacity-50">{translateText(loading ? 'Carregando áudio…' : failed ? 'Tentar carregar áudio' : 'Carregar áudio para reproduzir')}</button>;
};

const PrivateAttachmentButton: React.FC<{ fileName: string; load: () => Promise<string> }> = ({ fileName, load }) => {
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const download = async () => {
    setLoading(true); setFailed(false);
    try {
      const url = await load();
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch { setFailed(true); }
    finally { setLoading(false); }
  };
  return <button type="button" disabled={loading} onClick={() => void download()} className="flex max-w-full items-center gap-2 rounded-xl border border-[#DCE3EB] bg-white px-3 py-2 text-left text-sm text-[#263548] hover:bg-[#F8FAFC] disabled:opacity-50"><FileText size={18} className="shrink-0 text-[#916B19]"/><span className="min-w-0 flex-1 truncate">{fileName}</span><span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold">{loading ? translateText('Carregando…') : <><Download size={14}/>{translateText(failed ? 'Tentar novamente' : 'Baixar')}</>}</span></button>;
};

const roleLabel = (role?: string) => ({ ADMIN: 'Administrador', SUPERVISOR: 'Supervisor', OPERATOR: 'Operador', AUDITOR: 'Auditor' }[role || ''] || 'Usuário do sistema');
const ProfileRow: React.FC<{ label: string; value: string }> = ({ label, value }) => <div className="px-3 py-2.5"><small className="block text-[10px] uppercase tracking-wide text-slate-400">{label}</small><span className="text-sm text-[#263548]">{value}</span></div>;
