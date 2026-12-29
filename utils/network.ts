import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { API_BASE_URL, ENDPOINTS } from '../constants/api';

/**
 * One place that knows whether the phone is online and over what (wifi / cellular), and tells the rest of the app when that changes.
 *
 * Source of truth: @react-native-community/netinfo (a native module). It needs an app build that bundles it, so the import is guarded:
 * in an older build (an OTA that reached a binary without the module) or in Expo Go the require fails and a light fallback takes over -
 * the same AppState "came back to the foreground" trigger plus a tiny reachability probe of our own API. Callers never see the difference.
 *
 * Used by services/sip/sipPhone.ts (ICE restart / re-register on a network switch), services/websocket.ts (reconnect at once when the
 * network is back) and the offline notice on the main list screens.
 */

export type ConnectionKind = 'wifi' | 'cellular' | 'ethernet' | 'other' | 'none' | 'unknown';

export interface NetworkState {
  /** The device has a network link (wifi / cellular / ethernet...). Optimistically true until the first reading arrives. */
  online: boolean;
  kind: ConnectionKind;
  /** NetInfo's own verdict on whether the internet is really reachable over that link (null = not known yet / fallback source). */
  internetReachable: boolean | null;
  source: 'netinfo' | 'fallback';
}

export type NetworkListener = (state: NetworkState, prev: NetworkState) => void;

/** What a transition means for a caller that wants to react: the link came back, moved to another network, or went away. */
export type NetworkChange = 'recovered' | 'switched' | 'lost';

let NetInfo: any = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const mod = require('@react-native-community/netinfo');
  const candidate = mod?.default ?? mod;
  if (candidate && typeof candidate.addEventListener === 'function') NetInfo = candidate;
} catch {
  NetInfo = null; // no native module in this build: the fallback below is used
}

const PROBE_TIMEOUT_MS = 5_000;
const FALLBACK_POLL_MS = 30_000;

let state: NetworkState = { online: true, kind: 'unknown', internetReachable: null, source: NetInfo ? 'netinfo' : 'fallback' };
const listeners = new Set<NetworkListener>();
let started = false;
let stopNative: (() => void) | null = null;
let appStateSub: { remove: () => void } | null = null;
let fallbackTimer: ReturnType<typeof setInterval> | null = null;

function toKind(type: unknown): ConnectionKind {
  switch (type) {
    case 'wifi': return 'wifi';
    case 'cellular': return 'cellular';
    case 'ethernet': return 'ethernet';
    case 'none': return 'none';
    case 'unknown': return 'unknown';
    default: return 'other'; // bluetooth / wimax / vpn / other
  }
}

function apply(next: NetworkState): void {
  if (next.online === state.online && next.kind === state.kind && next.internetReachable === state.internetReachable) return;
  const prev = state;
  state = next;
  listeners.forEach((l) => {
    try { l(state, prev); } catch { /* one bad listener must not stop the others */ }
  });
}

function fromNetInfo(s: any): NetworkState {
  const kind = toKind(s?.type);
  // isConnected is null while NetInfo is still working it out: trust the link type then (only "none" is a certain "no").
  const online = kind === 'none' ? false : s?.isConnected !== false;
  const reachable = typeof s?.isInternetReachable === 'boolean' ? (s.isInternetReachable as boolean) : null;
  return { online, kind: online ? kind : 'none', internetReachable: online ? reachable : false, source: 'netinfo' };
}

/** Fallback only: any HTTP answer from our API means the network works; a thrown / timed-out request means it does not. */
async function probe(): Promise<void> {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = setTimeout(() => { try { ctrl?.abort(); } catch { /* ignore */ } }, PROBE_TIMEOUT_MS);
  try {
    await fetch(`${API_BASE_URL}${ENDPOINTS.HEALTH}`, { method: 'HEAD', signal: ctrl?.signal as any });
    apply({ online: true, kind: state.kind === 'none' ? 'unknown' : state.kind, internetReachable: true, source: 'fallback' });
  } catch {
    apply({ online: false, kind: 'none', internetReachable: false, source: 'fallback' });
  } finally {
    clearTimeout(timer);
  }
}

function startFallback(): void {
  state = { ...state, source: 'fallback' };
  probe().catch(() => {});
  appStateSub = AppState.addEventListener('change', (s) => { if (s === 'active') probe().catch(() => {}); });
  fallbackTimer = setInterval(() => { if (AppState.currentState === 'active') probe().catch(() => {}); }, FALLBACK_POLL_MS);
}

function start(): void {
  if (started) return;
  started = true;
  if (NetInfo) {
    try {
      NetInfo.fetch().then((s: any) => apply(fromNetInfo(s))).catch(() => {});
      stopNative = NetInfo.addEventListener((s: any) => apply(fromNetInfo(s)));
      return;
    } catch {
      NetInfo = null; // the module exists in JS but not natively: fall through to the fallback
    }
  }
  startFallback();
}

/** The current network state (starts monitoring on first use). */
export function getNetworkState(): NetworkState {
  start();
  return state;
}

/** True when the device has a link and the internet is not known to be unreachable. */
export function isOnline(): boolean {
  start();
  return state.online && state.internetReachable !== false;
}

export function getConnectionKind(): ConnectionKind {
  start();
  return state.kind;
}

/** True when the native NetInfo module is the source (false in the fallback mode). */
export function isNetInfoAvailable(): boolean {
  return !!NetInfo && state.source === 'netinfo';
}

/** Listen to network changes (link lost / back, wifi <-> cellular, internet reachable or not). Returns the unsubscribe function. */
export function subscribeNetwork(listener: NetworkListener): () => void {
  start();
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Ask the source to re-read the network now (e.g. when the app comes back to the foreground). */
export function refreshNetwork(): void {
  start();
  try {
    if (NetInfo) NetInfo.refresh().then((s: any) => apply(fromNetInfo(s))).catch(() => {});
    else probe().catch(() => {});
  } catch { /* ignore */ }
}

function usable(s: NetworkState): boolean {
  return s.online && s.internetReachable !== false;
}

/** Classifies a transition for callers that only care about "back online" / "moved to another network" / "lost". null = nothing to react to. */
export function classifyNetworkChange(next: NetworkState, prev: NetworkState): NetworkChange | null {
  const wasUsable = usable(prev);
  const isUsable = usable(next);
  if (!wasUsable && isUsable) return 'recovered';
  if (wasUsable && !isUsable) return 'lost';
  if (wasUsable && isUsable && next.kind !== prev.kind && next.kind !== 'unknown' && prev.kind !== 'unknown') return 'switched';
  return null;
}

/** React hook: the live network state. */
export function useNetworkStatus(): NetworkState {
  const [s, setS] = useState<NetworkState>(() => getNetworkState());
  useEffect(() => {
    setS(getNetworkState());
    return subscribeNetwork((next) => setS(next));
  }, []);
  return s;
}
