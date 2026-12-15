import { Platform } from 'react-native';
import { Audio } from 'expo-av';
import { CallUi } from '../modules/call-ui';
import { pushNotificationService } from './pushNotifications';

/**
 * iPhone: everything an incoming call needs to ring on a closed / locked app, and a one-tap way to switch it all on from inside the app
 * (so the user never has to dig through the iOS settings):
 *  - the native call screen (CallKit + PushKit) is part of this build and iOS issued the VoIP token the server wakes the phone with;
 *  - the microphone is allowed - iOS cannot show the permission prompt over a call answered on the lock screen, so a call answered
 *    before the prompt was ever approved connects without sound / not at all;
 *  - notifications are allowed (the fallback "incoming call" push, missed-call alerts).
 * The only thing the app cannot do is turn a permission back on once the user refused it in the iOS prompt - then the settings page
 * is the only way (canAsk=false) and the caller offers a button that opens it.
 */

export type PermState = 'granted' | 'denied' | 'undetermined';

export interface CallReadiness {
  /** The installed build contains the native call screen (older builds need an app update). */
  callScreen: boolean;
  /** iOS issued this phone's VoIP token (the server needs it to wake the app). */
  voipToken: boolean;
  microphone: PermState;
  microphoneCanAsk: boolean;
  notifications: PermState;
  notificationsCanAsk: boolean;
  ready: boolean;
}

async function microphoneState(): Promise<{ state: PermState; canAsk: boolean }> {
  try {
    const p = await Audio.getPermissionsAsync();
    const state: PermState = p.granted ? 'granted' : p.status === 'undetermined' ? 'undetermined' : 'denied';
    return { state, canAsk: p.canAskAgain !== false };
  } catch {
    return { state: 'undetermined', canAsk: true };
  }
}

export async function getCallReadiness(): Promise<CallReadiness> {
  const mic = await microphoneState();
  const push = await pushNotificationService.getPermissionState();
  // A simulator has no notification permission to give ('unsupported'): never block on it.
  const notifications: PermState = push.status === 'unsupported' ? 'granted' : push.status;
  const callScreen = CallUi.isSupported();
  const voipToken = !!CallUi.getVoipToken();
  return {
    callScreen,
    voipToken,
    microphone: mic.state,
    microphoneCanAsk: mic.canAsk,
    notifications,
    notificationsCanAsk: push.canAskAgain,
    ready: callScreen && voipToken && mic.state === 'granted' && notifications === 'granted',
  };
}

/** Asks for the microphone once, if iOS never asked before (a refused permission is not asked again). True when it is granted. */
export async function ensureMicrophonePermission(): Promise<boolean> {
  if (Platform.OS !== 'ios') return true;
  const mic = await microphoneState();
  if (mic.state === 'granted') return true;
  if (mic.state === 'denied' && !mic.canAsk) return false;
  try {
    const r = await Audio.requestPermissionsAsync();
    return !!r.granted;
  } catch {
    return false;
  }
}

/**
 * One tap: ask for every missing permission (the iOS prompts appear one after the other), make sure the push + VoIP tokens are
 * registered on the server, and report what is still missing.
 */
export async function enableIncomingCalls(organization: string, userId: string): Promise<CallReadiness> {
  await ensureMicrophonePermission();
  if ((await pushNotificationService.getPermissionState()).status === 'undetermined') {
    await pushNotificationService.requestPermission();
  }
  // registerPushToken also registers the VoIP token; both are idempotent on the server.
  await pushNotificationService.registerPushToken(organization, userId).catch(() => null);
  await pushNotificationService.registerVoipToken(organization, userId).catch(() => {});
  return getCallReadiness();
}
