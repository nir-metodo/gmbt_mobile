import { create } from 'zustand';
import { useSipPhoneStore } from './sipPhoneStore';
import { stopCallForeground } from '../services/sip/callForeground';

/** The agent's live SIP call placed from the app (drives the in-call screen + minimized bar: hold / mute / speaker / keypad / notes / hang up). */
export interface ActiveCall {
  callId: string;
  organization: string;
  phoneNumber: string;
  /** Customer / contact name when known (shown above the number). */
  name?: string;
  startedAt: number;
  answered: boolean;
  held: boolean;
  muted: boolean;
  /** Loudspeaker on. Default off = the phone's earpiece, like any phone call. */
  speaker: boolean;
  /** Full-screen call page open (false = minimized to the small bar so the user can keep working in the app). */
  expanded: boolean;
  /** What the agent typed during the call (saved to the call's documentation / timeline). */
  notes: string;
}

interface ActiveCallState {
  call: ActiveCall | null;
  start: (c: Pick<ActiveCall, 'callId' | 'organization' | 'phoneNumber'> & { name?: string; answered?: boolean }) => void;
  patch: (p: Partial<ActiveCall>) => void;
  clear: () => void;
}

export const useActiveCallStore = create<ActiveCallState>((set) => ({
  call: null,
  start: (c) => set({
    call: {
      callId: c.callId, organization: c.organization, phoneNumber: c.phoneNumber, name: c.name,
      startedAt: Date.now(), answered: !!c.answered, held: false, muted: false,
      speaker: false, expanded: true, notes: '', // the call page opens at once (dialing), the user can minimize it
    },
  }),
  patch: (p) => set((s) => (s.call ? { call: { ...s.call, ...p } } : s)),
  clear: () => {
    // A call that ended for any reason (poll says it is gone, hand-over, 4h cap) must also drop the local SIP session and the
    // "in call" flag, otherwise new incoming calls are declined as busy and the phone stays registered in the background.
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { sipPhone } = require('../services/sip/sipPhone');
      sipPhone.hangup();
      sipPhone.releaseCallState();
    } catch { /* phone not loaded */ }
    set({ call: null });
    // Safety net for the Android "call in progress" foreground service: the page is gone and no SIP call is running -> make sure it is down.
    // (While a SIP call is still being torn down, SipPhone's own end-of-call handler stops it.)
    if (!useSipPhoneStore.getState().inCall) stopCallForeground();
  },
}));
