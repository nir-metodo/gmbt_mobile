import { AppState, PermissionsAndroid, Platform } from 'react-native';
import { phoneCallsApi } from '../api/phoneCalls';
import { useSipPhoneStore } from '../../stores/sipPhoneStore';
import { useActiveCallStore } from '../../stores/activeCallStore';
import { CallUi } from '../../modules/call-ui';
import { toast } from '../../utils/toast';
import { reportError } from '../../utils/crashReporting';
import { startCallForeground, stopCallForeground } from './callForeground';

/**
 * The app's own phone: a SIP/WebRTC endpoint registered on the Gambot PBX (the same Asterisk gateway and the same per-user login
 * the web softphone uses). Two things run through it:
 *  - click-to-call: the app asks the backend to place the call; the gateway rings every registered endpoint of this user, the app
 *    auto-answers that leg (expectBridge) and the gateway dials the customer, bridges and records;
 *  - incoming calls: while the app is open the call rings here (IncomingCallOverlay) as well as in the browser.
 *
 * It needs the native WebRTC module (react-native-webrtc), i.e. an app build that includes it. In a build without it
 * isSupported() is false and every caller falls back to the "ring my phone first" bridge call.
 */

const BRIDGE_WINDOW_MS = 60_000;
const AUTO_ANSWER_WINDOW_MS = 60_000;
const NETWORK_SETTLE_MS = 1_500;

let JsSIP: any = null;
let loadFailed = false;

function load(): boolean {
  if (JsSIP) return true;
  if (loadFailed) return false;
  try {
    const webrtc = require('react-native-webrtc');
    webrtc.registerGlobals();
    JsSIP = require('jssip');
    try { JsSIP.debug.disable('JsSIP:*'); } catch { /* quiet */ }
    return true;
  } catch (e) {
    loadFailed = true;
    return false;
  }
}

async function ensureMicPermission(): Promise<boolean> {
  if (Platform.OS !== 'android') return true; // iOS asks when the microphone is first opened
  try {
    const granted = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
    if (granted === PermissionsAndroid.RESULTS.GRANTED) return true;
    toast('', 'אין הרשאת מיקרופון - לא ניתן לענות לשיחה. אפשר להפעיל בהגדרות המכשיר', 'error');
    return false;
  } catch (e) {
    reportError(e, { source: 'micPermission' });
    return false;
  }
}

class SipPhone {
  private ua: any = null;
  private session: any = null;
  private iceServers: any[] = [];
  private startedFor = '';
  private starting: Promise<boolean> | null = null;
  private bridgeUntil = 0;
  /** The user pressed Answer on the native call screen (app was closed / locked): the INVITE that follows is answered without ringing. */
  private autoAnswer: { callId: string; from: string; name: string; until: number } | null = null;
  /** The call the user pressed Answer on in the system call screen (iPhone): that system call carries the audio, so it must never be dismissed. */
  private nativeAnsweredCallId = '';
  private netTimer: ReturnType<typeof setTimeout> | null = null;
  private iceRestarting = false;

  /** Arm the auto-answer for the call the user accepted on the native call screen (see modules/call-ui). */
  armAutoAnswer(a: { callId: string; from: string; name: string }) {
    const armed = { ...a, until: Date.now() + AUTO_ANSWER_WINDOW_MS };
    this.autoAnswer = armed;
    // The call never arrived (answered by a colleague meanwhile / the caller hung up): drop the system call instead of leaving it "connected".
    setTimeout(() => {
      if (this.autoAnswer === armed) { this.autoAnswer = null; CallUi.endCall(a.callId); }
    }, 25_000);
  }

  /** True while an accepted call is still on its way (the app must stay registered even if it is backgrounded). */
  isAutoAnswerArmed(): boolean {
    return !!this.autoAnswer && Date.now() < this.autoAnswer.until;
  }

  /** Reads the "Answer" the user chose on the native call screen (Android) and arms the auto-answer. True when one was found. */
  pickUpNativeAnswer(): boolean {
    const p = CallUi.consumePendingAction();
    if (!p || p.action !== 'answer') return false;
    this.nativeAnsweredCallId = p.callId || '';
    // The app was already registered, so the call is already ringing here (in-app ring screen) when the user answers on the system call
    // screen: arming the auto-answer would wait for an INVITE that never comes - nothing answered, and 25 s later the system call was
    // dropped ("answer hangs up"). Answer the ringing call now.
    if (this.answerRingingFromNative(p)) return true;
    this.armAutoAnswer({ callId: p.callId, from: p.from, name: p.name });
    return true;
  }

  private answerRingingFromNative(p: { callId: string; from: string; name: string }): boolean {
    const incoming = useSipPhoneStore.getState().incoming;
    if (!this.session || !incoming) return false;
    if (p.callId && incoming.callId && p.callId !== incoming.callId) return false;
    this.answerIncoming().then((ok) => {
      if (!ok) { CallUi.endCall(p.callId); return; }
      const org = this.startedFor;
      const callId = incoming.callId || p.callId;
      useSipPhoneStore.getState().setIncoming(null);
      // Same as the in-app Answer: the ring screen (a Modal) must be gone before the call page (another Modal) opens.
      if (callId && org) {
        setTimeout(() => {
          useActiveCallStore.getState().start({ callId, organization: org, phoneNumber: incoming.from || p.from, name: incoming.name || p.name, answered: true });
        }, 500);
      }
    }).catch(() => { CallUi.endCall(p.callId); });
    return true;
  }

  isSupported(): boolean {
    return load();
  }

  isRegistered(): boolean {
    return useSipPhoneStore.getState().registered;
  }

  /** Fetch this user's SIP login and register. Safe to call repeatedly (no-op when already running for that organization). */
  async start(organization: string): Promise<boolean> {
    if (!load()) return false;
    if (this.ua && this.startedFor === organization) return true;
    if (this.starting) return this.starting;
    this.starting = (async () => {
      try {
        this.stop();
        const creds = await phoneCallsApi.getSipCredentials(organization);
        if (!creds?.success || !creds.wssUrl || !creds.domain || !creds.sipUser) return false;
        this.iceServers = creds.iceServers || [];
        const ua = new JsSIP.UA({
          sockets: [new JsSIP.WebSocketInterface(creds.wssUrl)],
          uri: `sip:${creds.sipUser}@${creds.domain}`,
          authorization_user: creds.sipUser,
          password: creds.sipPassword,
          register: true,
          // Re-register often: the REGISTER doubles as the keep-alive that stops the load balancer dropping an idle WSS.
          register_expires: 90,
          session_timers: false,
          user_agent: 'GambotApp',
        });
        ua.on('registered', () => useSipPhoneStore.getState().setRegistered(true));
        ua.on('unregistered', () => useSipPhoneStore.getState().setRegistered(false));
        ua.on('registrationFailed', () => useSipPhoneStore.getState().setRegistered(false));
        ua.on('disconnected', () => useSipPhoneStore.getState().setRegistered(false));
        ua.on('newRTCSession', (data: any) => {
          if (data.originator === 'remote') this.onRemoteSession(data.session, data.request);
        });
        this.ua = ua;
        this.startedFor = organization;
        ua.start();
        return true;
      } catch {
        return false;
      } finally {
        this.starting = null;
      }
    })();
    return this.starting;
  }

  /** Unregister (removes this phone from the PBX so nothing rings a closed app) and drop the connection. */
  stop() {
    if (this.netTimer) { clearTimeout(this.netTimer); this.netTimer = null; }
    const ua = this.ua;
    this.ua = null;
    this.startedFor = '';
    this.session = null;
    const store = useSipPhoneStore.getState();
    store.setRegistered(false);
    store.setIncoming(null);
    store.setInCall(false);
    stopCallForeground();
    if (!ua) return;
    try { ua.unregister({ all: true }); } catch { /* ignore */ }
    setTimeout(() => { try { ua.stop(); } catch { /* ignore */ } }, 600);
  }

  /** Resolve true as soon as the phone is registered (false after the timeout). */
  waitRegistered(timeoutMs = 4000): Promise<boolean> {
    if (this.isRegistered()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const unsub = useSipPhoneStore.subscribe((s) => {
        if (s.registered) { clearTimeout(timer); unsub(); resolve(true); }
      });
      const timer = setTimeout(() => { unsub(); resolve(false); }, timeoutMs);
    });
  }

  /**
   * Make sure the phone is registered before a click-to-call. waitRegistered() alone only WAITS: when the app has been idle the WSS to the
   * PBX is often dead (registered=false) and JsSIP's own reconnect can take longer than the wait, so the call fell back to the "ring my
   * phone first" bridge call (the user has to answer his cell before the customer is dialed). Here a missing phone is started, and a
   * connection that does not come back is torn down and re-created once (never while a call is in progress).
   */
  async ensureRegistered(organization: string): Promise<boolean> {
    if (this.isRegistered()) return true;
    this.start(organization).catch(() => {});
    if (await this.waitRegistered(4000)) return true;
    if (useSipPhoneStore.getState().inCall || this.session) return false;
    this.stop();
    if (!(await this.start(organization))) return false;
    return this.waitRegistered(6000);
  }

  /** The next INVITE from the gateway is the bridge leg of the call we just asked for: answer it without ringing. */
  expectBridge() {
    this.bridgeUntil = Date.now() + BRIDGE_WINDOW_MS;
  }

  cancelBridge() {
    this.bridgeUntil = 0;
  }

  private answerOptions() {
    return { mediaConstraints: { audio: true, video: false }, pcConfig: { iceServers: this.iceServers } };
  }

  private bind(session: any, callId = '') {
    this.session = session;
    const store = useSipPhoneStore.getState();
    const done = () => {
      if (this.session === session) this.session = null;
      const s = useSipPhoneStore.getState();
      s.setIncoming(null);
      s.setInCall(false);
      stopCallForeground(); // Android: every way a call can end (hang-up, remote hang-up, failure) lands here
      if (callId) CallUi.endCall(callId); // iPhone: dismiss the system call (CallKit); Android: nothing left to cancel
    };
    // Android: the call's audio now runs in this process - run the "call in progress" foreground service so it survives the background.
    const connected = () => {
      store.setIncoming(null);
      store.setInCall(true);
      let who = '';
      try { who = session?.remote_identity?.display_name || session?.remote_identity?.uri?.user || ''; } catch { /* label is optional */ }
      startCallForeground(who);
    };
    session.on('accepted', connected);
    session.on('confirmed', connected);
    session.on('ended', done);
    session.on('failed', done);
  }

  private async onRemoteSession(session: any, request: any) {
    const hdr = (name: string): string => { try { return request?.getHeader?.(name) || ''; } catch { return ''; } };
    const outLeg = !!hdr('X-Gambot-Out');
    const callId = hdr('X-Gambot-CallId');
    const from = session?.remote_identity?.uri?.user || '';
    const name = session?.remote_identity?.display_name || '';
    const decline = () => { try { session.terminate({ status_code: 486, reason_phrase: 'Busy Here' }); } catch { /* ignore */ } };

    // One call at a time in the app.
    if (this.session && this.session !== session) { decline(); return; }

    if (Date.now() < this.bridgeUntil) {
      // Our own click-to-call: answer silently, the gateway then dials the customer.
      this.bridgeUntil = 0;
      this.bind(session);
      if (!(await ensureMicPermission())) { decline(); return; }
      try { session.answer(this.answerOptions()); } catch { decline(); }
      return;
    }
    // A click-to-call leg that belongs to another of this user's devices (the browser, say): not ours to answer or ring.
    if (outLeg) { decline(); return; }

    // The user already pressed Answer on the native call screen (the app was closed / locked): connect straight away, no second ring screen.
    // (The pending answer may not have been read yet when the INVITE arrives first - read it now.)
    if (!this.isAutoAnswerArmed()) this.pickUpNativeAnswer();
    const aa = this.autoAnswer;
    if (aa && Date.now() < aa.until && (!aa.callId || !callId || aa.callId === callId)) {
      this.autoAnswer = null;
      this.bind(session, callId || aa.callId);
      if (!(await ensureMicPermission())) { decline(); return; }
      try {
        session.answer(this.answerOptions());
        // Android: drop the call notification. iPhone: the system call (CallKit) the user just answered IS the in-call screen and carries
        // the audio session - ending it here hung the call up the moment it connected (the end fires onCallEnded -> hangup). It is ended
        // by done() when the SIP call ends.
        if (Platform.OS !== 'ios') CallUi.cancelIncoming(callId);
        const org = this.startedFor;
        if (callId && org) useActiveCallStore.getState().start({ callId, organization: org, phoneNumber: from || aa.from, name: name || aa.name, answered: true });
      } catch { decline(); }
      return;
    }

    // A real incoming call: ring in the app until the agent answers / declines (or it is answered elsewhere / hung up).
    // callId: when this call is answered on the iPhone's system call screen instead, that call is ended together with the SIP call.
    this.bind(session, callId);
    useSipPhoneStore.getState().setIncoming({ from, name, callId });
    if (Platform.OS === 'ios' && callId) this.dismissRedundantSystemRing(session, callId);
  }

  /**
   * iPhone, app in front: the in-app ring screen is the ring. The gateway ALSO sends the VoIP push (it cannot tell that this phone is
   * already registered), and iOS makes the app show every VoIP push as a system call (CallKit) - a second ring for the same call. Answering
   * on it opens the system call screen instead of the app's call page, and a second audio owner competes with the in-app call. The push
   * lands a moment after the INVITE, so the system call is dismissed again and again for the first seconds.
   * Not when the app is locked / in the background: there the system call screen is the only ring the user can see.
   */
  private dismissRedundantSystemRing(session: any, callId: string) {
    if (AppState.currentState !== 'active') return;
    let tries = 0;
    const tick = () => {
      if (this.session !== session || this.nativeAnsweredCallId === callId || ++tries > 12) return;
      CallUi.endCall(callId);
      setTimeout(tick, 500);
    };
    tick();
  }

  async answerIncoming(): Promise<boolean> {
    const session = this.session;
    if (!session) return false;
    if (!(await ensureMicPermission())) { this.rejectIncoming(); return false; }
    try { session.answer(this.answerOptions()); return true; } catch { return false; }
  }

  rejectIncoming() {
    const session = this.session;
    useSipPhoneStore.getState().setIncoming(null);
    if (!session) return;
    try { session.terminate({ status_code: 486, reason_phrase: 'Busy Here' }); } catch { /* already ended */ }
  }

  hangup() {
    try { this.session?.terminate(); } catch { /* ignore */ }
  }

  /** Forget a session that can no longer end by itself (its signalling socket died before the BYE arrived). */
  releaseCallState() {
    this.session = null;
    const s = useSipPhoneStore.getState();
    s.setIncoming(null);
    s.setInCall(false);
    stopCallForeground();
  }

  /**
   * The phone's network changed (see utils/network.ts): the link came back after being lost, or moved wifi <-> cellular. The WSS to the PBX and
   * the call's media were bound to the old network, so:
   *  - in a call: restart ICE (a re-INVITE with fresh ICE credentials) - only when the media really stopped flowing, see restartIceIfNeeded;
   *  - no call, nothing ringing: drop the phone and register again (the REGISTER over a half-dead socket would only time out);
   *  - a call that is ringing: left alone.
   * Debounced: NetInfo often reports several events for one switch.
   */
  onNetworkChange(change: 'recovered' | 'switched' | 'lost'): void {
    if (change === 'lost' || !this.ua) return;
    if (this.netTimer) clearTimeout(this.netTimer);
    this.netTimer = setTimeout(() => {
      this.netTimer = null;
      this.recoverAfterNetworkChange().catch(() => {});
    }, NETWORK_SETTLE_MS);
  }

  private async recoverAfterNetworkChange(): Promise<void> {
    const org = this.startedFor;
    if (!this.ua || !org) return;
    if (useSipPhoneStore.getState().inCall && this.session) {
      await this.restartIceIfNeeded(this.session);
      return;
    }
    if (this.session || this.autoAnswer) return; // ringing / an accepted call still on its way: never tear the phone down under it
    this.stop();
    await this.start(org);
  }

  /** Resolve true once the SIP signalling socket is connected (JsSIP reconnects it by itself after a network change). */
  private async waitTransport(timeoutMs: number): Promise<boolean> {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      try { if (this.ua?.isConnected?.()) return true; } catch { /* ignore */ }
      await new Promise((r) => setTimeout(r, 500));
    }
    return false;
  }

  /**
   * ICE restart for the live call. JsSIP ends the call when the re-INVITE fails or the socket is down, so it is only attempted when needed:
   * the signalling socket is back, and the media connection is not healthy (a healthy one is re-checked once after a few seconds, because
   * the old network's candidate pair dies only after the consent checks time out).
   */
  private async restartIceIfNeeded(session: any): Promise<void> {
    if (this.iceRestarting) return;
    this.iceRestarting = true;
    try {
      if (!(await this.waitTransport(12_000))) return;
      const healthy = () => {
        const st = session?.connection?.iceConnectionState;
        return st === 'connected' || st === 'completed';
      };
      if (healthy()) {
        await new Promise((r) => setTimeout(r, 4000));
        if (this.session !== session || !useSipPhoneStore.getState().inCall) return;
        if (healthy()) return;
      }
      if (this.session !== session || !useSipPhoneStore.getState().inCall) return;
      session.renegotiate({ rtcOfferConstraints: { iceRestart: true } });
    } catch {
      /* the call goes on as it is */
    } finally {
      this.iceRestarting = false;
    }
  }
}

export const sipPhone = new SipPhone();
