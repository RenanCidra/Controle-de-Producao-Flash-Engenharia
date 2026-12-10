import type { PoolClient } from 'pg';
import { createPool } from '../../db/index.ts';

export type CommunicationChange = { kind: 'group' | 'direct'; scopeId: number; messageId: number };
type Subscriber = (event: CommunicationChange) => void;

const subscribers = new Set<Subscriber>();
let listenerClient: PoolClient | null = null;
let connecting: Promise<void> | null = null;
let reconnectTimer: NodeJS.Timeout | null = null;

function scheduleReconnect() {
  if (!subscribers.size || reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connectListener().catch((error) => console.warn('Communication event listener reconnect failed:', error?.message || error));
  }, 3000);
  reconnectTimer.unref?.();
}

async function connectListener(): Promise<void> {
  if (listenerClient || connecting || !subscribers.size) return connecting || Promise.resolve();
  connecting = (async () => {
    const client = await createPool().connect();
    listenerClient = client;
    client.on('notification', (notification) => {
      if (notification.channel !== 'communication_messages_changed' || !notification.payload) return;
      try {
        const parsed = JSON.parse(notification.payload) as Partial<CommunicationChange>;
        if ((parsed.kind !== 'group' && parsed.kind !== 'direct') || !Number.isSafeInteger(parsed.scopeId) || !Number.isSafeInteger(parsed.messageId)) return;
        for (const subscriber of subscribers) subscriber(parsed as CommunicationChange);
      } catch { /* Ignore malformed notifications; the client polling fallback remains active. */ }
    });
    client.on('error', (error) => {
      console.warn('Communication event listener disconnected:', error?.message || error);
      if (listenerClient === client) listenerClient = null;
      client.release(true);
      scheduleReconnect();
    });
    try {
      await client.query('LISTEN communication_messages_changed');
      if (!subscribers.size && listenerClient === client) {
        listenerClient = null;
        await client.query('UNLISTEN communication_messages_changed').catch(() => undefined);
        client.release();
      }
    } catch (error) {
      if (listenerClient === client) listenerClient = null;
      client.release(true);
      throw error;
    }
  })().finally(() => { connecting = null; });
  return connecting;
}

export function subscribeToCommunicationChanges(subscriber: Subscriber) {
  subscribers.add(subscriber);
  void connectListener().catch((error) => {
    console.warn('Communication events unavailable; clients will use polling fallback:', error?.message || error);
    scheduleReconnect();
  });
  return () => {
    subscribers.delete(subscriber);
    if (!subscribers.size) {
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = null;
      const client = listenerClient;
      listenerClient = null;
      if (client) void client.query('UNLISTEN communication_messages_changed').catch(() => undefined).finally(() => client.release());
    }
  };
}
