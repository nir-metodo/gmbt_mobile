# BASELINE_NATIVE

Taken on 2026-12-29 on branch `feat/mobile-native-netinfo-fgs` (created from `wip/user-changes-2026-12-29`, which holds a
snapshot commit of the user's uncommitted tracked changes; untracked files stay untracked in the working tree).

| Check | Result |
|---|---|
| `npx tsc --noEmit` | **17 errors** (all pre-existing, in the user's work in progress: `app/(tabs)/chats/[phoneNumber].tsx` and friends: `displayName` on `User`, implicit `any`, `Template.Id`) |
| `npx expo-doctor` | **14/18 checks passed, 4 failed** (Expo config schema, required peer dependencies, React Native Directory metadata, packages vs. installed Expo SDK: expo / expo-constants / expo-file-system / expo-image-picker / expo-linking / expo-notifications / expo-router / expo-updates are a patch behind) |
| `npx expo export --platform android` | **OK** (output went to a temp folder outside the repo) |

Gate for every step: tsc error count must not grow beyond 17, `expo export` must succeed, expo-doctor must not get worse than 14/18.

Notes on the starting point:
- `DECISIONS.md`, `FINAL_REPORT.md`, `ANDROID_FOREGROUND_SERVICE_PROPOSAL.md` of the "previous run" do not exist in this folder, `utils/network.ts`
  does not exist, there is no `OfflineBanner`, and the previous run's changes are not in git (last commit 2026-12-23).
  So everything in this task is built from the code as it is, not from those reports.
- The two audit prompts (`MOBILE_AUDIT_AND_CURSOR_PROMPT.md`, `FORMS_CRUD_AUDIT_AND_CURSOR_PROMPT.md`) are untracked reports only.
