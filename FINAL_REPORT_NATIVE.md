# FINAL_REPORT_NATIVE

Branch: `feat/mobile-native-netinfo-fgs` (from `wip/user-changes-2026-12-29`). Nothing was pushed, built with EAS, or published.

## What was done
1. **netinfo** - `@react-native-community/netinfo` 11.4.1; `utils/network.ts` (NetInfo first, old AppState + health probe as fallback);
   `sipPhone.onNetworkChange` (ICE restart in a call, otherwise stop+start/re-register); `WebSocketService` reconnects at once on
   recovery/switch (backoff unchanged); new `components/OfflineBanner.tsx` on chats / contacts / leads.
2. **Android foreground service** - `CallForegroundService` (type `microphone`, dedicated low-importance channel, removed at call end,
   4 h safety stop) in `modules/call-ui`; JS methods `startCallForegroundService / stopCallForegroundService / isCallForegroundServiceRunning`;
   `services/sip/callForeground.ts` (Android only, RECORD_AUDIO checked, never throws, never affects the call);
   stop on every end path (`done()`, `stop()`, `activeCallStore.clear`). `app.json`: only `FOREGROUND_SERVICE_MICROPHONE` added.
3. **Version** - `2.0.20 -> 2.1.0`, `versionCode 177 -> 178`, `buildNumber 123 -> 124` (runtimeVersion policy `appVersion`).

## Files changed
`package.json`, `package-lock.json`, `app.json`, `utils/network.ts`, `services/sip/sipPhone.ts`, `services/sip/callForeground.ts`,
`hooks/useSipPhone.ts`, `services/websocket.ts`, `stores/activeCallStore.ts`, `components/OfflineBanner.tsx`,
`i18n/translations/he.ts`, `en.ts`, `app/(tabs)/{chats,contacts,leads}/index.tsx`,
`modules/call-ui/index.ts`, `modules/call-ui/android/.../CallForegroundService.kt`, `CallUiModule.kt`, `AndroidManifest.xml`,
plus `BASELINE_NATIVE.md`, `DECISIONS_NATIVE.md`, `SKIPPED_NATIVE.md`.

## Checks (before -> after)
| Check | Before | After |
|---|---|---|
| `tsc --noEmit` errors | 17 (pre-existing) | 17 (none new) |
| `expo-doctor` | 14/18 | 14/18 |
| `expo export --platform android` | OK | OK |
| `expo prebuild --platform android` in a temp folder: manifest merge | - | OK (service + permission merged; no `android/` left in the repo) |
| Kotlin compile | - | not verified (see SKIPPED / below) |

Kotlin: a local Gradle compile in the temp prebuild was attempted but is slow (first Gradle download/configure) and is not counted as verified.
The first real compile will be the EAS build.

## Skipped
See `SKIPPED_NATIVE.md` (no hang-up button on the FGS notification, banner only on three screens, no device verification).

## Manual steps for Nir
1. Run `eas build` for Android and iOS (preview channel).
2. Device tests: WiFi <-> cellular during a call; airplane mode; 60 s screen lock in a call; switching apps in a call;
   incoming call with the app in the background on Android 14+. Also check there are not two confusing ongoing notifications.
3. Google Play Console: Foreground Service declaration (type microphone) before publishing.
4. Publish order: the new store build (2.1.0) first; only afterwards OTA for code depending on netinfo/FGS.
   Because the version changed, the OTA of 2.1.0 does not reach older native builds.
