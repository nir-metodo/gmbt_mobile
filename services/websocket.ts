import { WS_BASE_URL } from '../constants/api';
import { secureStorage } from './storage';
import { classifyNetworkChange, subscribeNetwork } from '../utils/network';

type EventHandler = (data: any) => void;

class WebSocketService {
  private static instances: Map<string, WebSocketService> = new Map();
  private static maxReconnectAttempts = 5;
  private static reconnectDelayBase = 3000;

  private organization: string;
  private chatId: string | null;
  private type: string;
  private key: string;
  private eventHandlers: Map<string, EventHandler> = new Map();
  private websocket: WebSocket | null = null;
  private pingInterval: ReturnType<typeof setInterval> | null = null;
  private heartbeatTimeout: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private isClosedManually = false;
  private reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
  private initializing = false;
  private static networkAttached = false;

  private constructor(organization: string, chatId: string | null = null, type = 'message') {
    this.organization = organization;
    this.chatId = chatId;
    this.type = type;
    this.key = `${organization}_${chatId || 'none'}_${type}`;

    WebSocketService.instances.set(this.key, this);
    this.initWebSocket();
  }

  static getInstance(organization: string, chatId: string | null = null, type = 'message'): WebSocketService {
    WebSocketService.attachNetworkRecovery();
    const key = `${organization}_${chatId || 'none'}_${type}`;
    const existing = WebSocketService.instances.get(key);
    if (existing?.websocket?.readyState === WebSocket.OPEN ||
        existing?.websocket?.readyState === WebSocket.CONNECTING) {
      return existing;
    }
    if (existing) {
      existing.close();
    }
    return new WebSocketService(organization, chatId, type);
  }

  static closeAll() {
    WebSocketService.instances.forEach((instance) => instance.close());
    WebSocketService.instances.clear();
  }

  static closeByOrganization(orgId: string) {
    WebSocketService.instances.forEach((instance, key) => {
      if (instance.organization === orgId) {
        instance.close();
        WebSocketService.instances.delete(key);
      }
    });
  }

  /**
   * Connect again right now (no backoff). By default only the sockets that are not open; `force` also replaces the open ones - after a
   * wifi <-> cellular switch an "open" socket is bound to the old network and is dead, but it only notices at the next heartbeat (30 s).
   */
  static reconnectAll(force = false) {
    WebSocketService.instances.forEach((instance) => {
      const state = instance.websocket?.readyState;
      const alive = state === WebSocket.OPEN || state === WebSocket.CONNECTING;
      if (!alive || force) instance.recycle();
    });
  }

  /** The network came back / moved to another one (utils/network.ts): reconnect at once, in addition to the backoff below. Attached once. */
  private static attachNetworkRecovery() {
    if (WebSocketService.networkAttached) return;
    WebSocketService.networkAttached = true;
    subscribeNetwork((next, prev) => {
      const change = classifyNetworkChange(next, prev);
      if (change === 'recovered') WebSocketService.reconnectAll();
      else if (change === 'switched') WebSocketService.reconnectAll(true);
    });
  }

  /** Drop the current socket (its handlers are detached, so it cannot schedule a second reconnect) and connect a fresh one now. */
  private recycle() {
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    this.stopPing();
    const old = this.websocket;
    this.websocket = null;
    if (old) {
      old.onopen = null;
      old.onmessage = null;
      old.onerror = null;
      old.onclose = null;
      try { old.close(); } catch { /* already closed */ }
    }
    this.reconnectAttempts = 0;
    this.isClosedManually = false;
    this.initWebSocket();
  }

  /** One connection attempt at a time (the token read is async: a second call during it would open a second socket). */
  private async initWebSocket() {
    if (this.initializing) return;
    this.initializing = true;
    try {
      await this.connect();
    } finally {
      this.initializing = false;
    }
  }

  private async connect() {
    let token: string | null = null;
    try {
      token = await secureStorage.getToken();
    } catch {
      // Keychain unreadable (phone locked): connect later, when the app is opened again.
    }
    if (!token) return;

    const params = new URLSearchParams({
      organization: this.organization,
      listenerType: this.type,
      token,
    });

    if (this.chatId && this.type !== 'contacts') {
      params.set('chatId', this.chatId);
    }

    const url = `${WS_BASE_URL}?${params.toString()}`;
    this.websocket = new WebSocket(url);

    this.websocket.onopen = () => {
      this.reconnectAttempts = 0;
      this.startPing();
      this.eventHandlers.get('open')?.({ type: 'open' });
    };

    this.websocket.onmessage = (event) => {
      if (event.data === '__pong__') {
        this.resetHeartbeat();
        return;
      }

      try {
        const parsed = JSON.parse(event.data);
        const type = parsed?.type;

        if (type === 'error') {
          this.eventHandlers.get('error')?.({ type: 'error', ...parsed });
          return;
        }

        if (type && this.eventHandlers.has(type)) {
          this.eventHandlers.get(type)?.(parsed);
        }

        this.eventHandlers.get('any')?.({ type, data: parsed });
      } catch {
        // non-JSON messages are ignored
      }
    };

    this.websocket.onerror = () => {
      this.eventHandlers.get('error')?.({ type: 'error' });
    };

    this.websocket.onclose = (event) => {
      this.stopPing();

      if (
        !this.isClosedManually &&
        event.code !== 1008 &&
        this.reconnectAttempts < WebSocketService.maxReconnectAttempts
      ) {
        this.reconnectAttempts++;
        const delay =
          WebSocketService.reconnectDelayBase * Math.pow(2, this.reconnectAttempts - 1) + Math.floor(Math.random() * 1000);
        this.reconnectTimeout = setTimeout(() => {
          if (!this.isClosedManually) {
            this.initWebSocket();
          }
        }, delay);
      } else if (this.reconnectAttempts >= WebSocketService.maxReconnectAttempts) {
        this.eventHandlers.get('maxReconnectReached')?.({ type: 'maxReconnectReached' });
        // Do not give up for good on a flaky network: keep trying slowly (~every minute) until closed or the server refuses (1008).
        if (!this.isClosedManually && event.code !== 1008 && !this.reconnectTimeout) {
          this.reconnectTimeout = setTimeout(() => {
            this.reconnectTimeout = null;
            if (!this.isClosedManually) this.initWebSocket();
          }, 60000 + Math.floor(Math.random() * 5000));
        }
      }
    };
  }

  private startPing() {
    this.pingInterval = setInterval(() => {
      if (this.websocket?.readyState === WebSocket.OPEN) {
        this.websocket.send('__ping__');
        this.resetHeartbeat();
      }
    }, 20000);
  }

  private resetHeartbeat() {
    if (this.heartbeatTimeout) clearTimeout(this.heartbeatTimeout);
    this.heartbeatTimeout = setTimeout(() => {
      this.websocket?.close();
    }, 30000);
  }

  private stopPing() {
    if (this.pingInterval) clearInterval(this.pingInterval);
    if (this.heartbeatTimeout) clearTimeout(this.heartbeatTimeout);
  }

  close() {
    this.isClosedManually = true;
    this.stopPing();

    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }

    try {
      this.websocket?.close();
    } catch {}
    this.websocket = null;

    WebSocketService.instances.delete(this.key);
  }

  on(type: string, handler: EventHandler) {
    this.eventHandlers.set(type, handler);
  }

  off(type: string) {
    this.eventHandlers.delete(type);
  }
}

export default WebSocketService;
