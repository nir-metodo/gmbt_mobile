import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import { CallUi } from '../modules/call-ui';
import { useAuthStore } from '../stores/authStore';
import { useSettingsStore } from '../stores/settingsStore';
import { useSipPhoneStore } from '../stores/sipPhoneStore';
import { sipPhone } from '../services/sip/sipPhone';
import { attachCallUiEvents } from '../services/sip/callUiBridge';
import { ensureMicrophonePermission } from '../services/callReadiness';
import { classifyNetworkChange, subscribeNetwork } from '../utils/network';

/**
 * Keeps the app's SIP phone registered while the app is in the foreground (organizations on the SIP trunk only).
 * It unregisters when the app goes to the background so a closed app never swallows a ring - the PBX then falls back to ringing
 * the user's mobile ("incoming calls also ring my phone").
 */
export function useSipPhone() {
  const organization = useAuthStore((s) => s.user?.organization);
  const available = useSettingsStore((s) => s.telephonySolutionAvailable);
  const provider = useSettingsStore((s) => s.telephonyProvider);
  const userId = useAuthStore((s) => s.user?.uID || s.user?.userId);
  const enabled = !!organization && available && provider === 'sip';

  // iPhone, app closed / locked: the incoming call wakes the app in the background and the user answers on the system call screen
  // without the app ever coming to the foreground. `enabled` above only becomes true after the telephony settings came back from the
  // server, and the "Answer" event fires only once - answering during that window (or before this screen mounted) left a connected
  // call screen with nothing behind it. So the answer is listened for as soon as the user is known, and an answer that happened
  // earlier is picked up from the native storage.
  useEffect(() => {
    if (Platform.OS !== 'ios' || !organization || !sipPhone.isSupported()) return undefined;
    const answered = () => {
      if (!sipPhone.pickUpNativeAnswer()) return;
      sipPhone.start(organization).catch(() => {});
    };
    const off = CallUi.addListener('onCallAnswered', answered);
    if (CallUi.hasPendingAction()) answered();
    return off;
  }, [organization]);

  useEffect(() => {
    if (!enabled || !organization || !sipPhone.isSupported()) return undefined;
    const detachCallUi = attachCallUiEvents(organization, userId || '');

    // The user may have pressed Answer on the native full-screen call (app was closed / locked): arm the auto-answer BEFORE registering,
    // so the PBX's ring - which starts the moment we register - is answered at once.
    const begin = () => {
      sipPhone.pickUpNativeAnswer();
      sipPhone.start(organization).catch(() => {});
      // iPhone: the microphone prompt cannot appear over a call answered on the lock screen - ask for it now, while the app is open.
      if (AppState.currentState === 'active') ensureMicrophonePermission().catch(() => {});
    };
    if (AppState.currentState === 'active') begin();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') begin();
      // A call in progress keeps its audio when the user switches app / locks the screen; the phone is dropped once it ends.
      // An accepted call that has not arrived yet keeps the phone registered too.
      else if (state === 'background' && !useSipPhoneStore.getState().inCall && !sipPhone.isAutoAnswerArmed()) sipPhone.stop();
    });
    const unsubCall = useSipPhoneStore.subscribe((s, prev) => {
      if (prev.inCall && !s.inCall && AppState.currentState !== 'active') sipPhone.stop();
    });
    // wifi <-> cellular, or the link came back: restart ICE in a call / register the phone again (see SipPhone.onNetworkChange).
    const unsubNet = subscribeNetwork((next, prev) => {
      const change = classifyNetworkChange(next, prev);
      if (change) sipPhone.onNetworkChange(change);
    });
    return () => {
      sub.remove();
      unsubCall();
      unsubNet();
      detachCallUi();
      sipPhone.stop();
    };
  }, [enabled, organization, userId]);
}
