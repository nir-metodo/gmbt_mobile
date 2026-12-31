import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Dependency-free crash reporting hook. Today it keeps the last errors on the device (AsyncStorage, key below) so a support session can read
 * them, and it exposes ONE place (`setCrashSink`) to plug a real service (Sentry / Crashlytics) into once that SDK is installed:
 *   setCrashSink((e, ctx) => Sentry.captureException(e, { extra: ctx }));
 * Installing a native SDK needs a new native build, so it is intentionally not added here.
 */
const KEY = 'crash_log_v1';
const MAX = 30;

type Sink = (error: unknown, context?: Record<string, unknown>) => void;
let sink: Sink | null = null;
let installed = false;

export function setCrashSink(s: Sink | null) { sink = s; }

export function reportError(error: unknown, context?: Record<string, unknown>) {
  try { sink?.(error, context); } catch { /* the reporter must never throw */ }
  const e = error as any;
  const entry = { t: new Date().toISOString(), msg: String(e?.message ?? e ?? 'unknown').slice(0, 300), stack: String(e?.stack ?? '').slice(0, 1200), ctx: context };
  AsyncStorage.getItem(KEY)
    .then((raw) => {
      let list: any[] = [];
      try { list = raw ? JSON.parse(raw) : []; } catch { list = []; }
      list.push(entry);
      return AsyncStorage.setItem(KEY, JSON.stringify(list.slice(-MAX)));
    })
    .catch(() => {});
}

export async function getCrashLog(): Promise<any[]> {
  try { return JSON.parse((await AsyncStorage.getItem(KEY)) || '[]'); } catch { return []; }
}

/** Global JS error + unhandled promise rejection handlers. Call once at startup. */
export function installCrashHandlers() {
  if (installed) return;
  installed = true;
  try {
    const g: any = globalThis as any;
    const ErrorUtils = g.ErrorUtils;
    const previous = ErrorUtils?.getGlobalHandler?.();
    ErrorUtils?.setGlobalHandler?.((err: unknown, isFatal?: boolean) => {
      reportError(err, { fatal: !!isFatal, source: 'global' });
      previous?.(err, isFatal);
    });
  } catch { /* unsupported runtime */ }
  try {
    const tracking = require('promise/setimmediate/rejection-tracking');
    tracking.enable({
      allRejections: true,
      onUnhandled: (_id: number, error: unknown) => reportError(error, { source: 'unhandledrejection' }),
    });
  } catch { /* module not available in this RN version */ }
}
