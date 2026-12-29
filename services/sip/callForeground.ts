import { PermissionsAndroid, Platform } from 'react-native';
import { CallUi } from '../../modules/call-ui';

/**
 * Android: keeps a SIP call alive in the background / on a locked screen by running the native "call in progress" foreground service
 * (modules/call-ui, type microphone) for as long as the call lasts. iPhone has CallKit for that; there this is a no-op.
 *
 * Nothing here may ever disturb a call: every step is in try/catch, a refusal (microphone permission missing, Android 14 rejecting a start
 * from the background, an app build without the native service) is only logged and the call carries on without the service.
 */

let started = false;
/** True between startCallForeground() and stopCallForeground(): a stop that arrives while the permission check is still pending wins. */
let wanted = false;

/** There is no crash/error reporter in the app (console is stripped in production builds): this is where one would plug in. */
function reportError(where: string, reason: unknown): void {
  try { console.warn(`[callForeground] ${where}:`, reason); } catch { /* ignore */ }
}

/** Start (idempotent). `label` = who the call is with, shown in the notification. */
export function startCallForeground(label?: string | null): void {
  if (Platform.OS !== 'android' || started) return;
  wanted = true;
  (async () => {
    try {
      // Only after the microphone permission was granted: a microphone-type service started without it is refused by Android 14.
      const granted = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
      if (!granted) { reportError('start', 'record_audio_not_granted'); return; }
      if (started || !wanted) return;
      const err = CallUi.startCallForegroundService(label ?? null);
      if (err === 'unsupported') return; // a build without the native service: nothing to report, nothing to stop
      if (err) { reportError('start', err); return; }
      started = true;
    } catch (e) {
      reportError('start', e);
    }
  })();
}

/** Stop (safe to call any number of times, from every end-of-call path). */
export function stopCallForeground(): void {
  if (Platform.OS !== 'android') return;
  started = false;
  wanted = false;
  try {
    CallUi.stopCallForegroundService();
  } catch (e) {
    reportError('stop', e);
  }
}
