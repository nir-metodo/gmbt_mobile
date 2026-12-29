# DECISIONS_NATIVE

Conservative choices made while implementing the native-build follow-up (netinfo + Android foreground service + version bump).
Date: 2026-12-29. Branch: `feat/mobile-native-netinfo-fgs`.

## Starting point
- **N-01. The "previous run" left nothing to build on.** `DECISIONS.md`, `FINAL_REPORT.md`, `ANDROID_FOREGROUND_SERVICE_PROPOSAL.md`,
  `utils/network.ts` and an `OfflineBanner` do not exist in this folder, and no commits since 2026-12-23 contain them. Everything was built
  from the code as it is. Only the two audit prompt files existed (untracked) and were not acted on beyond reading what this task needed.
- **N-02. WIP snapshot.** The working tree had uncommitted changes of the user (13 tracked files). They were committed as
  "WIP snapshot of uncommitted user changes" on `wip/user-changes-2026-12-29` (`git add -u`, so untracked files were NOT included and stay
  untracked in the working tree), and the feature branch was cut from it. `main` is untouched.
- **N-03. tsc baseline is 17 errors, not 0.** They are in the user's WIP (`chats/[phoneNumber].tsx`, `chats/index.tsx` FlashList type...).
  Not touched. The gate is "no new errors".

## Step 1 - netinfo
- **N-04. Version:** `npx expo install` chose `@react-native-community/netinfo@11.4.1` (SDK 54 compatible). npm also pruned 19 extraneous
  packages from `node_modules` (not in `package.json`/lock); `package-lock.json` only gained the netinfo entry.
- **N-05. Guarded import.** `utils/network.ts` loads netinfo in a try/catch. A binary built before this change has no native module, and the
  import would throw at startup; instead the fallback runs (AppState "active" + a HEAD probe of `API_BASE_URL + ENDPOINTS.HEALTH` every 30 s
  while the app is active). This is the "fallback as backup" asked for, and it also makes an OTA reaching an old binary harmless.
- **N-06. "Existing ICE restart mechanism" does not exist.** `sipPhone.ts` had none. Implemented with JsSIP's own
  `session.renegotiate({ rtcOfferConstraints: { iceRestart: true } })`. JsSIP **terminates the call** if that re-INVITE fails or the signalling
  socket is down, so it is deliberately conservative: only in a call, only after the SIP socket is connected again (waits up to 12 s), and
  only if the ICE state is not `connected`/`completed` (a healthy state is re-checked once after 4 s because the old network's candidate pair
  dies only after the consent-check timeout). **Unverified on a device**: whether the Asterisk gateway accepts an ICE-restart re-INVITE.
- **N-07. Idle phone on network change = `stop()` + `start()`** (re-register), never while a call is in progress or ringing, or while an
  accepted call is on its way. Debounced 1.5 s (NetInfo emits several events per switch). `stop()` is the existing unregister + drop path.
- **N-08. WebSocket:** on "network back" every socket that is not open reconnects at once; on wifi<->cellular **open** sockets are replaced too
  (an open socket is bound to the old network and only notices at the 30 s heartbeat). `reconnectAll()` (existing, called on app foreground)
  now also clears a pending backoff timer and detaches the old socket's handlers, and `initWebSocket` is guarded against concurrent calls, so a
  forced reconnect cannot leave two sockets for one key. The existing backoff is unchanged.
- **N-09. Offline notice:** there was no `OfflineBanner`, so a small one was created (`components/OfflineBanner.tsx`, renders nothing when
  online) and placed on the three main list screens: chats, contacts, leads. New key `common.noConnection` in `he.ts` / `en.ts`.

## Step 2 - Android foreground service
- **N-10. Type `microphone`, not `phoneCall`** (no ConnectionService / `MANAGE_OWN_CALLS` in the code).
- **N-11. No "Hang up" button on the foreground notification.** It would need a native -> JS event bridge in `CallUiModule`
  (receiver -> module event), which I cannot compile or test here. Tapping the notification opens the app. The existing JS "active call"
  notification (`utils/callNotification.ts`, shown when the app leaves the foreground) still has "נתק", so on Android there will be two ongoing
  call notifications while backgrounded: the system one (required) and that one. Suggested follow-up once a device test is possible: bridge the
  hang-up and drop the JS notification on Android.
- **N-12. Start/stop placement.** Start on the SIP session's `accepted`/`confirmed` (covers calls answered in the app, auto-answered after the
  native call screen, and the app's own click-to-call bridge leg). Stop in the session's `ended`/`failed` handler, in `SipPhone.stop()`, and in
  `activeCallStore.clear()` (only when no SIP call is running). A pending start that is overtaken by a stop is cancelled
  (`wanted` flag). All in try/catch, Android only, only after `RECORD_AUDIO` is granted (checked in JS and again natively).
- **N-13. Failure never touches the call.** The native side returns a reason string instead of throwing (microphone permission missing,
  `ForegroundServiceStartNotAllowedException` when started from the background, ...). There is no error reporter in the app (`reportError`
  does not exist; console is stripped in release builds), so `callForeground.ts` has a local `reportError` that `console.warn`s.
- **N-14. Safety nets in the service:** `stopWithTask="true"`, `START_NOT_STICKY`, and a 4-hour hard stop so a call whose end is never
  reported cannot leave the notification up forever.
- **N-15. Permissions:** only `android.permission.FOREGROUND_SERVICE_MICROPHONE` was added to `app.json` (`FOREGROUND_SERVICE` was already
  there). The module manifest only declares the service (no `uses-permission`).

## Step 3 - versions
- **N-16.** `runtimeVersion` policy is `appVersion`, so `expo.version` goes 2.0.20 -> **2.1.0** (the task text's "1.4.x -> 1.5.0" was an example).
  `eas.json` has `autoIncrement` only on the `production` profile (not on `preview` / `development`), so `android.versionCode` 177 -> 178 and
  `ios.buildNumber` "123" -> "124" were bumped by one as well. Nothing else in `app.json` / `eas.json` changed.
