# SKIPPED_NATIVE

No step was rolled back: all three steps passed their gate (tsc errors not above the baseline of 17, `expo export --platform android`
succeeds, expo-doctor unchanged at 14/18). The items below were left out on purpose.

| Item | Why |
|---|---|
| "Hang up" button on the foreground-service notification | It needs a native -> JS event bridge (notification action -> receiver -> `CallUiModule` event) that cannot be compiled or exercised without a device build. The notification opens the app on tap; the existing JS "active call" notification still carries "נתק". See DECISIONS_NATIVE.md N-11. |
| Offline notice on screens other than chats / contacts / leads | Only the three main list screens were asked for ("מסכי הרשימות המרכזיים"); tasks and the phone-calls list were left alone to keep the change small. `components/OfflineBanner.tsx` is a drop-in for more. |
| Real-device / emulator verification of the foreground service and of the ICE restart | No device and no `eas build` in this task (not allowed). The Android native part could be checked only as far as described in FINAL_REPORT_NATIVE.md. |
| Reading and applying the two audit prompts (`MOBILE_AUDIT_AND_CURSOR_PROMPT.md`, `FORMS_CRUD_AUDIT_AND_CURSOR_PROMPT.md`) | They are the previous task, not this one; the run they belong to left no code, DECISIONS.md or FINAL_REPORT.md in this folder (see DECISIONS_NATIVE.md N-01). Still pending if wanted. |
