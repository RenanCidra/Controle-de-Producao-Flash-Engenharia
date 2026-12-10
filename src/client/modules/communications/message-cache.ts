export interface CachedConversationEntry<TMessage = any> {
  messages: TMessage[];
  hasOlderMessages: boolean;
  lastSyncedAt: string;
  lastSeenMessageId: number | null;
}

const STORAGE_PREFIX = 'flash-comm-msg-cache:';
const MAX_PERSISTED_CHATS = 25;
const MAX_PERSISTED_MESSAGES_PER_CHAT = 60;

const memoryCache = new Map<string, CachedConversationEntry<any>>();
const loadedScopes = new Set<string>();

function storageKeyForScope(scope: string): string {
  return `${STORAGE_PREFIX}${scope || 'anon'}`;
}

function entryKey(scope: string, conversationKey: string): string {
  return `${scope || 'anon'}::${conversationKey}`;
}

function stripTransientFields(message: any): any {
  if (!message || typeof message !== 'object') return message;
  if (!('audioPreviewUrl' in message) && !('imagePreviewUrl' in message)) return message;
  const { audioPreviewUrl: _a, imagePreviewUrl: _i, ...rest } = message;
  return rest;
}

function hydrateScopeFromStorage(scope: string): void {
  const safeScope = scope || 'anon';
  if (loadedScopes.has(safeScope)) return;
  loadedScopes.add(safeScope);
  if (typeof window === 'undefined' || !window.sessionStorage) return;

  try {
    const raw = window.sessionStorage.getItem(storageKeyForScope(safeScope));
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, CachedConversationEntry<any>>;
    if (!parsed || typeof parsed !== 'object') return;
    for (const [conversationKey, entry] of Object.entries(parsed)) {
      if (!entry || !Array.isArray(entry.messages)) continue;
      const key = entryKey(safeScope, conversationKey);
      if (!memoryCache.has(key)) {
        memoryCache.set(key, {
          messages: entry.messages,
          hasOlderMessages: Boolean(entry.hasOlderMessages),
          lastSyncedAt: typeof entry.lastSyncedAt === 'string' ? entry.lastSyncedAt : new Date(0).toISOString(),
          lastSeenMessageId: typeof entry.lastSeenMessageId === 'number' ? entry.lastSeenMessageId : null,
        });
      }
    }
  } catch {
    // Ignore storage read errors or malformed cache entries
  }
}

function persistScopeToStorage(scope: string): void {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  const safeScope = scope || 'anon';
  const prefix = `${safeScope}::`;

  try {
    const entries: Array<[string, CachedConversationEntry<any>]> = [];
    for (const [key, value] of memoryCache.entries()) {
      if (!key.startsWith(prefix)) continue;
      const conversationKey = key.slice(prefix.length);
      entries.push([conversationKey, value]);
    }

    entries.sort((a, b) => Date.parse(b[1].lastSyncedAt || '') - Date.parse(a[1].lastSyncedAt || ''));

    const compact: Record<string, CachedConversationEntry<any>> = {};
    for (const [conversationKey, value] of entries.slice(0, MAX_PERSISTED_CHATS)) {
      const sliced = value.messages.slice(-MAX_PERSISTED_MESSAGES_PER_CHAT).map(stripTransientFields);
      compact[conversationKey] = {
        messages: sliced,
        hasOlderMessages: value.hasOlderMessages || value.messages.length > sliced.length,
        lastSyncedAt: value.lastSyncedAt,
        lastSeenMessageId: value.lastSeenMessageId,
      };
    }

    window.sessionStorage.setItem(storageKeyForScope(safeScope), JSON.stringify(compact));
  } catch {
    // Ignore sessionStorage quota limits; memory cache stays intact
  }
}

export function getCachedConversation<TMessage = any>(
  scope: string,
  conversationKey: string,
): CachedConversationEntry<TMessage> | null {
  if (!conversationKey) return null;
  hydrateScopeFromStorage(scope);
  return (memoryCache.get(entryKey(scope, conversationKey)) as CachedConversationEntry<TMessage> | undefined) ?? null;
}

export function setCachedConversation<TMessage = any>(
  scope: string,
  conversationKey: string,
  entry: CachedConversationEntry<TMessage>,
): void {
  if (!conversationKey) return;
  hydrateScopeFromStorage(scope);
  memoryCache.set(entryKey(scope, conversationKey), entry);
  persistScopeToStorage(scope);
}

export function patchCachedConversation<TMessage = any>(
  scope: string,
  conversationKey: string,
  updater: (current: CachedConversationEntry<TMessage>) => CachedConversationEntry<TMessage>,
): void {
  if (!conversationKey) return;
  const existing = getCachedConversation<TMessage>(scope, conversationKey);
  if (!existing) return;
  setCachedConversation(scope, conversationKey, updater(existing));
}

export function removeCachedConversation(scope: string, conversationKey: string): void {
  if (!conversationKey) return;
  hydrateScopeFromStorage(scope);
  memoryCache.delete(entryKey(scope, conversationKey));
  persistScopeToStorage(scope);
}
