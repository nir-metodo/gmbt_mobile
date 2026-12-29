# דוח בדיקה – אפליקציית המובייל של Gambot + פרומפט לקורסר

תאריך: 2026-12-28 · היקף: `C:\Users\NirSegas\source\repos\gambot\gmbt_mobile` · סוג הבדיקה: קריאה בלבד (לא שונה אף קובץ קוד).

> **הערה חשובה:** בניגוד להנחה, תיקיית `gmbt_mobile` **היא ריפו git** (ענף עם commit אחרון 23.12.2026) ויש בה כרגע **שינויים לא ממושמעים (uncommitted)** ב-`chats/[phoneNumber].tsx`, `chats/index.tsx`, `phone-calls/index.tsx`, `settings/index.tsx`, `ChatInput.tsx`. לכן לפני כל עבודה בקורסר: commit/stash של העבודה הקיימת וענף חדש (ראו פרומפט).

---

## 1. טכנולוגיה ובנייה

| נושא | ממצא (מקור) |
|---|---|
| Framework | **React Native 0.81.5 + Expo SDK 54** + expo-router 6, TypeScript (`package.json`) |
| בנייה | EAS Build (`eas.json`), פרופילים development/preview/production, OTA דרך `expo-updates` עם `runtimeVersion: appVersion` (`app.json`) |
| גרסה | 2.0.20, Android versionCode 177, iOS build 123 (`app.json`) |
| שיחות | **JsSIP 3.10.1 + react-native-webrtc 124.0.6** מול PBX (Asterisk) דרך WSS; `react-native-incall-manager` לניתוב אודיו/חיישן קרבה |
| UI קולי מקומי | מודולים נייטיב מותאמים: `modules/call-ui` (Kotlin + Swift: CallKit/PushKit, מסך שיחה נכנסת), `modules/call-events` (Kotlin: Call2Chat – דיווח שיחות טלפון רגילות) |
| State / רשת | zustand, axios (עם interceptors), WebSocket ידני (`services/websocket.ts`), SQLite (`services/db`) למטמון |
| רשימות | FlashList v2 ברשימות הראשיות (צ'אטים/אנשי קשר/לידים), FlatList מהופך להודעות בצ'אט |
| דיווח קריסות | **לא נמצא** (ראו ממצא #12) |

---

## 2. סיכום מנהלים

הקוד הכללי של האפליקציה בוגר יחסית (טיפול ב-refresh token, ביטול רינדור מיותר, FlashList, מטמון SQLite, תיעוד הערות בקוד). **הבעיה המרכזית שדיווחת עליה – קריסות שיחות ברשת חלשה/בניידות – מוסברת היטב בקוד:** שכבת ה-SIP/WebRTC (`services/sip/sipPhone.ts`, 315 שורות) **אינה מנטרת את מצב החיבור בזמן שיחה בכלל**: אין האזנה לשינוי רשת (NetInfo לא מותקן), אין ICE restart / `renegotiate`, אין האזנה ל-`iceConnectionState`/`connectionstatechange`, ואין watchdog. מעבר WiFi↔סלולר ⇒ ה-RTP נופל, ה-WSS נופל, והאפליקציה ממשיכה להציג "בשיחה" עד שהשרת סוגר.

בנוסף, כפתור "נתק" תלוי בקריאת HTTP לשרת בלבד – ברשת חלשה אי אפשר לנתק מקומית. ב-Android אין שירות foreground מסוג microphone/phoneCall בזמן שיחה, ולכן ב-Android 14+ מערכת ההפעלה חוסמת/קוטעת את המיקרופון כשהאפליקציה ברקע.

האיטיות נובעת בעיקר מ: טעינת **כל** אנשי הקשר (`pageSize: 9999`) בטעינה ראשונה, מספר רב של בקשות רשת בכל חזרה לחזית (refresh token + 2 בדיקות גישה + רישום push), קבצי מסך ענקיים (5,925 / 5,047 שורות) עם 96–110 `useState` לקובץ, ו-**אין שום retry לבקשות** למרות ש-`MAX_RETRIES` מוגדר. ה-circuit breaker חוסם בקשות מקומית ל-30 שניות אחרי 5 כשלים – ברשת חלשה זה נראה כ"האפליקציה מתה".

ה-UX: בסיס טוב (מקלדת ב-30 קבצים, 109 הגדרות keyboardType/returnKeyType וכד', טופס login מסודר) אבל: **`forceRTL(true)` ללא `reload`** (בהרצה ראשונה/ל-English מופיע LTR עד הפעלה מחדש), 372 `Alert.alert` ו-122 `catch` ריקים (שגיאות נבלעות בשקט), נגישות מועטה (20 מתוך 194 קבצי UI), ומסכי ענק שקשה לתחזק.

סיכון לביקורות/חנות: בקשות הרשאה רגישות שמעוררות חשדנות ודחיות ב-Play – `READ_CALL_LOG`, `READ_PHONE_STATE`, `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`.

---

## 3. ממצאים לפי חומרה

### 🔴 קריטי

**#1 – אין שום טיפול בניתוק רשת / מעבר רשת בזמן שיחה (ICE restart, reconnect)**
- `services/sip/sipPhone.ts:213-227` (`bind`) מאזין רק ל-`accepted/confirmed/ended/failed`. אין `peerconnection` → `iceconnectionstatechange` / `connectionstatechange`, אין `session.renegotiate({rtcOfferConstraints:{iceRestart:true}})`.
- `services/sip/sipPhone.ts:209-211`: `pcConfig: { iceServers }` בלבד – ללא `iceTransportPolicy`, `bundlePolicy`, `rtcpMuxPolicy` מפורשים, ללא TURN-over-TCP/TLS מובטח (תלוי במה שהשרת מחזיר ב-`getSipCredentials`; **לא ניתן לאמת מכאן**).
- `package.json`: אין `@react-native-community/netinfo` ואין `expo-network`; `grep` על `netinfo|NetworkState|isConnected` ב-`app/components/services/hooks/stores` לא מצא האזנה לרשת בשום מקום שקשור לשיחות. כלומר מעבר WiFi→4G לא מזוהה.
- `services/sip/sipPhone.ts:141`: `ua.on('disconnected')` רק מסמן `registered=false`; אם זה קורה באמצע שיחה, לא נעשה כלום (JsSIP אמנם מתחבר מחדש ל-WSS, אך המדיה לא).
- **השפעה:** שיחה "נתקעת" ושקטה/נופלת ברשת חלשה או בניידות – בדיוק התלונה.

**#2 – כפתור "נתק" תלוי ברשת ולא מנתק את ה-SIP session המקומי**
- `components/phone-calls/ActiveCallBar.tsx:171-184` (`run`): `hangup` שולח `phoneCallsApi.sipCallControl(...)` ורק בהצלחה/`finally` נקרא `clear()` (שורה 176). אם הבקשה נכשלת (`catch {}` שורה ~181) ה-UI נשאר "בשיחה" ואין קריאה ל-`sipPhone.hangup()` (שורות 310-312 של `sipPhone.ts`) – grep מראה ש-`sipPhone.hangup()` נקרא **רק** מ-`services/sip/callUiBridge.ts:24` (CallKit).
- ההפך גם נכון: כש-polling מזהה סיום שיחה (`ActiveCallBar.tsx:77-80` → `clear()`), ה-session הפנימי ו-`useSipPhoneStore.inCall` לא מנוקים. אם ה-WSS מת, ה-BYE לא הגיע ⇒ `inCall` נשאר `true` ⇒ `hooks/useSipPhone.ts:56` לא יעשה `stop()` ברקע (סוללה), ו-`sipPhone.ts:238` ידחה (486) שיחות חדשות כ"עסוק" – שיחות נכנסות נדחות בשקט.
- **תיקון:** `hangup` תמיד מנתק מקומית (`session.terminate()`) לפני/במקביל לקריאת השרת; `clear()` של שיחה מפעיל `sipPhone.hangup()` ו-`setInCall(false)`.

**#3 – ב-Android אין Foreground Service מתאים בזמן שיחה → המיקרופון נחסם ברקע**
- `modules/call-ui/android/.../AndroidManifest.xml`: אין שירות עם `foregroundServiceType="microphone|phoneCall"`; `grep startForeground|foregroundServiceType` במודול call-ui – ריק. השירות היחיד (`call-events/AndroidManifest.xml`, `CallMonitorService`) הוא `dataSync` ולא קשור לשיחת ה-VoIP.
- `app.json` (android.permissions): `FOREGROUND_SERVICE` ו-`FOREGROUND_SERVICE_DATA_SYNC` בלבד – חסרים `FOREGROUND_SERVICE_MICROPHONE` (ו/או `FOREGROUND_SERVICE_PHONE_CALL` + `MANAGE_OWN_CALLS`).
- ההתראה "שיחה מתנהלת" (`utils/callNotification.ts`, מופעלת מ-`ActiveCallBar.tsx:128-143`) היא התראת expo רגילה ולא Foreground Service – לא מגינה על התהליך.
- **השפעה:** כשמשתמש עובר לאפליקציה אחרת/נועל מסך ב-Android 14+ השמע/מיקרופון נקטע או התהליך נהרג על ידי יצרן המכשיר (Xiaomi/Samsung). ⚠️ לא ניתן לאמת התנהגות בפועל ללא מכשיר – מבוסס על מדיניות Android המתועדת.

### 🟠 גבוה

**#4 – אין retry/backoff לבקשות HTTP; circuit breaker חוסם מקומית**
- `services/api/axiosInstance.ts:27-29` מגדיר `MAX_RETRIES/RETRY_DELAY_*` אך **אינם בשימוש בשום מקום** (grep).
- שורות 42-69, 289-293: אחרי 5 כשלים רצופים (כולל Network Error/Timeout רגיל ברשת חלשה) ה-breaker נפתח ל-30 שניות ו**כל** בקשה נדחית מקומית ב-"Service temporarily unavailable" – גם בקשות משתמש חשובות (`skipCircuit` רק לשליחת מדיה/קול).
- `DEFAULT_TIMEOUT: 30000` (שורה 24) – המתנה של 30 שניות לפני שגיאה ברשת חלשה.

**#5 – טעינת כל אנשי הקשר בטעינה ראשונה + בקשות מרובות בכל חזרה לחזית**
- `stores/chatStore.ts:329-332`: `contactsApi.getAll(..., { pageSize: 9999 })` – רשימה מלאה (עלולה להיות אלפים) בכל full-load; מטמון SQLite מוגבל ל-`DB_CACHE_LIMIT = 100` (שורה 14).
- `app/_layout.tsx:73-112`: בכל חזרה ל-active: POST refresh-token **ללא תנאי** (גם כשהטוקן בתוקף – בעוד ש-axios כבר מרענן proactive ב-`axiosInstance.ts:308`), `checkAccountAccess`, `refreshUserAccess`, `registerPushToken`, `syncDeviceCallEventsConfig`. ובמקביל `chats/index.tsx:1598-1615` עושה `reconnectAll` + `refreshViews` + רענון רשימה. ≥6 בקשות על רשת חלשה בכל חזרה.
- `chats/index.tsx:1587-1591`: polling כל 120 שניות בנוסף ל-WebSocket (סביר כ-fallback, אך כדאי להתחשב ב-visibility).

**#6 – WebSocket: אחרי 5 ניסיונות מפסיק לנסות; אין חיבור לשינוי רשת**
- `services/websocket.ts:228-236`: `maxReconnectAttempts = 5`, backoff 3s·2^n (3,6,12,24,48s). אחרי הכישלון החמישי – `maxReconnectReached` ושום דבר לא מתחבר שוב עד שהמשתמש חוזר מרקע (`reconnectAll` נקרא רק מ-AppState, `chats/index.tsx:1600`). ברשת לא יציבה זה נראה כצ'אט "קפוא" בלי הודעה חדשה.
- אין jitter; אין טיפול ב-`close` שלא עבר דרך `onclose` (שורה 386 – heartbeat סוגר, בסדר).

**#7 – אין זיהוי אופליין ו-UI מצב חיבור**
- `grep offline|isConnected|NetworkState|expo-network`: מופיע רק ב-`chats/index.tsx`, `invoices/[id].tsx`, `useContactViews.ts` (הקשרים לא קשורים לבדיקת רשת גלובלית; **לא נבדק לעומק**). אין באנר "אין חיבור", אין תור שליחה אופליין לפעולות כתיבה. 372 `Alert.alert` הוא ערוץ השגיאות הדומיננטי.

**#8 – קבצי מסך ענקיים ו-state מפוצל (עלות רינדור וזיכרון)**
- `app/(tabs)/chats/[phoneNumber].tsx` – 5,925 שורות, 110 `useState`; `chats/index.tsx` – 5,047 שורות, 96 `useState`; `leads/[id].tsx` – 3,753 שורות, 50 `useState`, אפס `memo`; `MessageBubble.tsx` 1,728 שורות (1 memo). כל `setState` מרנדר עץ גדול. הצוות כבר הוציא טיימרים החוצה (`[phoneNumber].tsx:142-172`) – יש מקום להמשיך.
- `[phoneNumber].tsx:3749-3770`: FlatList מהופך עם `removeClippedSubviews={false}`, `windowSize={11}`, `scrollEventThrottle={16}` – יקר בצ'אטים ארוכים; הערות בקוד מראות שכבר היו באגי קפיצה עם FlashList (שורות 1906, 3208).

**#9 – `forceRTL(true)` בלי טעינה מחדש**
- `app/_layout.tsx:36-39`: `I18nManager.allowRTL(true); if (!isRTL) forceRTL(true)`. ב-React Native שינוי RTL נכנס לתוקף רק בהפעלה הבאה: בהרצה הראשונה אחרי התקנה הממשק מופיע LTR/שבור למשתמשים. גם אנגלית (`i18n/translations/en.ts` קיים) נאלצת ל-RTL. **המלצה:** `expo-updates` `reloadAsync()` פעם אחת אחרי `forceRTL`, או הגדרת `supportsRTL` נייטיב/`extra`.

**#10 – הרשאות/שירותים שמסכנים את אישור החנות ואת אמון המשתמשים**
- `app.json` android.permissions: `READ_CALL_LOG`, `READ_PHONE_STATE`, `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, `RECEIVE_BOOT_COMPLETED`, `ACCESS_FINE_LOCATION`. ב-Play אלו הרשאות מוגבלות (Call Log – דורש מילוי טופס Permissions Declaration; Battery optimization – נדחה אלא אם האפליקציה בקטגוריה מותרת). `modules/call-events/.../AndroidManifest.xml:3-18` + `PhoneCallReceiver` (`exported="true"`) ושירות רקע קבוע.
- ⚠️ אין לי גישה לביקורות החנות/לנתוני Play Console – **לא ניתן לאמת קשר ישיר** לתלונות. מומלץ לקרוא את הביקורות ולסווג (שיחות / איטיות / התראות / הרשאות) לפני שמחליטים להסיר.

### 🟡 בינוני

**#11 – ביצועי תמונות/מדיה**
- `expo-image` בשימוש ב-13 קבצים (מצוין), אך `Image` של RN ב-6 (`wa-create.tsx:2`, `settings/index.tsx:2`, `templates/new.tsx:2`, `TemplateBubble.tsx:2`, `InvoicePreviewModal.tsx:2`, `SubmissionDetailSheet.tsx:2`) – ללא מטמון דיסק. ל-`cachePolicy/recyclingKey/contentFit` יש 36 הופעות בלבד ב-`app`+`components`. **לא נבדק** אם תמונות נטענות בגודל מלא בתוך רשימות.

**#12 – אין דיווח קריסות ואין ניטור**
- grep `sentry|crashlytics|bugsnag|ErrorUtils|unhandledrejection` – אין תוצאות. `components/ErrorBoundary.tsx:26-28` – `componentDidCatch` ריק (לא מדווח לשום מקום, וגם מציג `error.message` גולמי למשתמש בשורות 46-50). אין `ErrorUtils.setGlobalHandler`. `babel.config.js` מסיר `console.*` בייצור ⇒ אין שום עקבות. בלי זה אי אפשר לדעת מה קורס בפועל – המלצה ראשונה למדידה.
- 122 בלוקי `catch` ריקים (`app/components/services/stores/hooks/utils`) – חלקם מוצדקים (הערות "transient"), אך רבים בולעים כשלים (למשל `ActiveCallBar.tsx` שורות 87, 181).

**#13 – טיפול ברגעי החיים של ה-SIP phone**
- `sipPhone.ts:56-69`: `setTimeout` ל-`CallUi.endCall` (25 שניות) – ללא ביטול אם השיחה הגיעה בזמן; הגנה על `this.autoAnswer === armed` קיימת (טוב).
- `sipPhone.ts:174-198` `ensureRegistered`: המתנות קבועות של 4+6 שניות ואז נפילה ל-fallback (שיחה דרך הנייד) – ברשת חלשה המשתמש נתקל ב"ממתין" ארוך ואז בשיחה לא צפויה. אין חיווי מצב רישום ב-UI (`registered` קיים ב-store ולא נבדק כמצב מוצג – **לא אומת**).
- `hooks/useSipPhone.ts:56`: `stop()` ברקע + `unregister` ⇒ בכל חזרה לחזית יש רישום מחדש (REGISTER מחדש + handshake WSS), עיכוב לשיחה נכנסת מיד אחרי פתיחה. השימוש ב-VoIP push מקל על iOS; ב-Android התלות ב-FCM (`CallMessagingService`) – **לא נבדק לעומק**.
- `sipPhone.ts:135`: `register_expires: 90` – keep-alive טוב, אך אין `connection_recovery_min/max_interval` מותאם ואין `ping` של WS נוסף.

**#14 – אודיו**
- `utils/callAudio.ts:121-141` – ניהול טוב (incall-manager + BT). חסר טיפול ב-`onAudioDeviceChanged` לצורך עדכון UI, ו-`resetCallAudio` נקרא ב-cleanup של `callId` (`ActiveCallBar.tsx:113-116`) – תקין. אין ניטור חסימת מיקרופון (אין `getStats`/בדיקת אודיו אפס).
- `sipPhone.ts:39-47`: אם הרשאת RECORD_AUDIO נדחית – `decline()` שקט, בלי הודעה למשתמש.

**#15 – UX וטפסים**
- חיובי: login עם `keyboardType/autoComplete/textContentType/returnKeyType/onSubmitEditing` (`login.tsx:279-343`), `KeyboardAvoidingView` ב-30 קבצים, `keyboardShouldPersistTaps` ב-51.
- בעיות: `KeyboardAvoidingView` ב-`ActiveCallBar.tsx:~209` – `behavior={undefined}` ל-Android (תלוי ב-`softwareKeyboardLayoutMode: resize` ב-`app.json`, בסדר ב-Android אך לא ב-edge-to-edge/Android 15 – **נדרש אימות במכשיר**); 86 קבצים עם `ScrollView` מול 51 עם `keyboardShouldPersistTaps` ⇒ ~35 מסכים עם סיכון "הקשה ראשונה סוגרת מקלדת".
- נגישות: `accessibilityLabel` ב-20 מתוך 194 קבצי TSX; כפתורי אייקון קטנים (`MiniBtn` 20px אייקון, `hitSlop` 4 ב-`ActiveCallBar.tsx`); `MessageBubble.tsx:1367-1368` רכיבים 28×28 (מתחת ל-44/48dp מומלץ).
- 35 שימושים ב-`marginLeft/paddingLeft/textAlign: left|right` קשיחים – סיכון ל-RTL שבור.
- מחרוזות עבריות קשיחות בקוד (למשל `[phoneNumber].tsx:~3772 "טוען הודעות ישנות..."`) לצד i18n – חוסר עקביות.

**#16 – עקביות שגיאות למשתמש**
- שגיאות רשת מוצגות כ-`Alert.alert` (372 מופעים) ללא מנגנון אחיד (toast/באנר/Retry). `login.tsx:149` – `catch` בלי פירוט (לא נבדק מה מוצג).

---

## 4. מה לא ניתן היה לאמת

- ביקורות החנות, Play Console / App Store Connect, נתוני קריסות ו-ANR (אין גישה).
- התנהגות בפועל ב-Android 14/15 וב-iOS (לא הורץ מכשיר).
- תוכן תגובת `getSipCredentials` (TURN/ICE) – צד שרת (`Gambot-BE` / Asterisk) לא נסרק במשימה זו. מומלץ בדיקה נפרדת: האם יש TURN על 443/TLS.
- גודל bundle – `dist/` קיים (65MB, כולל assets) אך לא הורץ ניתוח bundle; Hermes/New Arch לא הוגדרו מפורשות ב-`app.json` (ברירת מחדל של Expo 54).
- קוד נייטיב מלא ב-`modules/call-ui` ו-`call-events` נבדק רק ברמת manifest + grep.

---

## 5. סדר עבודה מומלץ

1. **מדידה:** Sentry/Crashlytics (#12) – חובה כדי לאמת את כל השאר.
2. **שיחות:** #1, #2, #3, ואז #13/#14.
3. **רשת וביצועים:** #4, #5, #6, #7, ואחר כך #8, #11.
4. **UX/טפסים:** #9, #15, #16.
5. **חנות/הרשאות:** #10 (החלטה עסקית).

---

# פרומפט להדבקה בקורסר

> העתק את כל מה שבין קווי ההפרדה.

```
אתה עובד על אפליקציית המובייל של Gambot (React Native 0.81 + Expo 54, expo-router, TypeScript) בתיקייה gmbt_mobile.
הקובץ MOBILE_AUDIT_AND_CURSOR_PROMPT.md בשורש התיקייה מכיל דוח בדיקה מפורט עם file:line – קרא אותו תחילה. אל תסתמך עליו בעיוורון: לפני כל שינוי פתח את הקובץ ואמת שהבעיה אכן קיימת.

## כללים מחייבים (לפני שמתחילים)
1. אל תבצע deploy, אל תריץ `eas build/submit/update`, אל תעשה `git push`, ואל תפרסם OTA update. עבודה מקומית בלבד.
2. הריפו הוא git ויש בו שינויים לא ממושמעים בקבצים: chats/[phoneNumber].tsx, chats/index.tsx, phone-calls/index.tsx, settings/index.tsx, ChatInput.tsx. אל תדרוס אותם. לפני תחילת העבודה:
   - `git status` ודווח לי; אם יש שינויים של המשתמש – עצור ובקש ממני commit או אישור ל-`git stash`.
   - פתח ענף חדש: `git switch -c fix/mobile-calls-and-perf`.
   - גבה גם כתיקייה: העתק את gmbt_mobile (ללא node_modules, dist, .git) ל-`..\gmbt_mobile_backup_<תאריך>`.
3. עבוד בשלבים קטנים. אחרי כל שלב: commit נפרד (הודעה באנגלית, תיאור קצר), בלי squash. אל תערבב נושאים.
4. אל תשנה: app.json (permissions/version/buildNumber/versionCode), eas.json, הגדרות חתימה, google-services.json, תוכן ה-API/endpoints, וקוד הנייטיב (modules/*) – אלא אם השלב מחייב זאת במפורש; במקרה כזה עצור ובקש אישור ותאר מה ישתנה. אל תוסיף תלות חדשה ללא אישור (מותר להציע: @react-native-community/netinfo, @sentry/react-native – הצג לי את הפקודה ואל תריץ `npm install` בלי אישור).
5. בדיקות לפני ואחרי כל שלב: `npx tsc --noEmit` (תעד את מספר השגיאות הקיימות לפני – אל תגדיל אותו), `npx expo-doctor`, `npx expo export --platform android` לבדיקת bundle (אל תפרסם). אם יש בדיקות – הרץ. תעד בדוח קצר: מה השתנה, איך נבדק, מה לא ניתן היה לבדוק (דורש מכשיר).
6. אל תמחק קוד קיים שאינו קשור. אל תשנה טקסטים/תרגומים מעבר לנדרש. שמור על RTL ועל הסגנון הקיים (הערות הקוד באנגלית).
7. אם משהו לא ברור או שיש סתירה עם הדוח – עצור ושאל, אל תנחש.

## שלב 0 – מדידה (קודם לכל)
- הצע (ללא התקנה) שילוב Sentry או Crashlytics. כתוב `utils/crashReporting.ts` עם ממשק `reportError(e, context)` ו-no-op כשאין DSN, וחבר אותו ל: `components/ErrorBoundary.tsx` (`componentDidCatch`), `ErrorUtils.setGlobalHandler`, ו-`unhandledrejection` (דוח #12). אל תציג `error.message` גולמי למשתמש בייצור.
- הוסף breadcrumbs/לוג מובנה ל-sipPhone.ts (register, disconnected, newRTCSession, ended/failed + סיבה) באמצעות reportError/לוג פנימי (console מוסר בייצור – השתמש במנגנון החדש).

## שלב 1 – שיחות (עדיפות עליונה; דוח #1, #2, #3, #13, #14)
א. `services/sip/sipPhone.ts`:
   - ב-`bind()` אחרי `accepted/confirmed`: הצמד מאזינים ל-`session.connection` (RTCPeerConnection): `iceconnectionstatechange` / `connectionstatechange`. ב-`disconnected` – התחל טיימר grace (~4s); ב-`failed` או אם grace פג – נסה `session.renegotiate({ rtcOfferConstraints: { iceRestart: true } })` עד 3 ניסיונות עם backoff, ואז סיים את השיחה בצורה מסודרת והצג הודעה בעברית למשתמש (אל תיתקע במצב "בשיחה").
   - הוסף `onNetworkChange()` ציבורי: כשרשת משתנה (WiFi↔סלולר) – אם יש session פעיל: iceRestart; אם אין: `ua` reconnect ורישום מחדש. חבר ל-NetInfo (אם אושר) או ל-AppState כגיבוי.
   - `ua.on('disconnected')` בזמן שיחה: אל תנקה את ה-session; שמור על הרישום מחדש ברקע ללא הפלת השיחה.
   - הוסף `pcConfig`: `bundlePolicy: 'max-bundle'`, `rtcpMuxPolicy: 'require'` (אם ה-PBX תומך – בדוק בדוח/שאל), ו-`iceCandidatePoolSize` קטן. אל תשנה iceTransportPolicy בלי אישור.
   - ב-`answerIncoming`/`onRemoteSession`: אם הרשאת מיקרופון נדחתה – הצג הודעה ברורה (לא `decline()` שקט).
ב. `components/phone-calls/ActiveCallBar.tsx` (פונקציה `run`, שורות ~171-184 והמסלול `poll` ~66-92):
   - `hangup`: תמיד קרא קודם ל-`sipPhone.hangup()` (ניתוק מקומי) ורק אחר כך לקריאת השרת (עם catch). `clear()` לא יותנה בהצלחת הרשת.
   - כש-`clear()` נקרא בגלל סיום שיחה (poll/transfer) – הפעל גם `sipPhone.hangup()` ו-`useSipPhoneStore.setInCall(false)` כדי שלא יישארו session/`inCall` תקועים (מונע דחיית שיחות נכנסות כ"עסוק" ושמירת רישום ברקע).
   - הוסף מצב UI "מתחבר מחדש…" כשה-ICE במצב disconnected, ו"איכות חיבור חלשה" אם רלוונטי.
ג. Android Foreground Service לשיחה (דוח #3): **אל תשנה אוטומטית** manifest/נייטיב. הכן הצעה כתובה (קובץ md קצר + diff מוצע) ל: הוספת `FOREGROUND_SERVICE_MICROPHONE` ל-app.json, שירות foreground מסוג microphone/phoneCall בתוך modules/call-ui שמופעל כשהשיחה מתחילה ומופסק בסיומה. חכה לאישורי לפני יישום.
ד. ensureRegistered: במקום המתנות קבועות 4+6 שניות, הוסף חיווי למשתמש ("מתחבר לקו…") ו-retry חכם; שמור על ה-fallback הקיים לשיחה דרך הנייד.
ה. בדיקות: כתוב מחלקת `SipPhone` ניתנת-לבדיקה (mock ל-JsSIP/RTCPeerConnection) או לפחות מסמך תרחישי בדיקה ידניים: מעבר WiFi→4G בשיחה, מצב טיסה 10s ובחזרה, רשת איטית (Network Link Conditioner / Android emulator throttling), נעילת מסך 60s בשיחה, שיחה נכנסת בזמן שיחה, ניתוק ברשת מנותקת.

## שלב 2 – רשת וביצועים (דוח #4-#8, #11)
א. `services/api/axiosInstance.ts`: ממש retry בפועל (MAX_RETRIES, backoff עם jitter) רק לבקשות GET/idempotent ולשגיאות רשת/5xx/timeout; לא ל-POST שאינו idempotent. סנן circuit breaker כך ש: 5 כשלי רשת לא יחסמו פעולות משתמש (השתמש ב-half-open + `skipCircuit` רחב יותר), והקטן את DEFAULT_TIMEOUT לבקשות קריאה (~15s) עם הודעה ברורה.
ב. `app/_layout.tsx` (שורות ~73-112): בטל POST refresh-token ללא תנאי בחזרה לחזית – השתמש ב-`ensureFreshToken` הקיים רק אם הטוקן קרוב לפקיעה; אחד את `checkAccountAccess`+`refreshUserAccess`; הוסף throttle (למשל לא יותר מפעם ב-60s). שמור על ההתנהגות הקיימת שאינה מנתקת משתמש על כשל זמני.
ג. `stores/chatStore.ts` (~329-332): במקום `pageSize: 9999` בטעינה ראשונה – טען עמוד ראשון מהשרת (או מה-SQLite) והצג מיד, והמשך סנכרון הרשימה המלאה ברקע עם עימוד. אל תשבור חיפוש/סינון: ודא שהחיפוש עובד גם על נתונים שעדיין לא נטענו (שאל אותי אם נדרש endpoint חיפוש שרת).
ד. `services/websocket.ts`: הרם/בטל את מגבלת 5 ניסיונות (או אחרי המגבלה המשך בקצב איטי כל 30-60s בעוד האפליקציה active), הוסף jitter, וחבר ל-NetInfo להתחברות מיידית כשהרשת חוזרת.
ה. פירוק מסכי ענק: **אל תעשה refactor כולל**. בחר בטוחים: חלץ רכיבים עם state מקומי מתוך `chats/[phoneNumber].tsx` ו-`chats/index.tsx`, עטוף `renderItem`/שורות ב-`React.memo`, וודא `keyExtractor` יציב. מדוד לפני/אחרי עם React Profiler או ספירת רינדורים. אל תשנה לוגיקת scroll/inverted בצ'אט (יש בה תיקוני באגים עדינים – ראה הערות בקוד).
ו. החלף `Image` של RN ב-`expo-image` עם `cachePolicy="memory-disk"` ו-`recyclingKey` ברשימות (6 הקבצים בדוח #11), רק במקומות שבהם זה בטוח.

## שלב 3 – UX וטפסים (דוח #9, #15, #16)
א. `app/_layout.tsx:36-39`: תקן את `forceRTL` כך שלא יוצג LTR בהרצה ראשונה (למשל `Updates.reloadAsync()` פעם אחת – שמור דגל ב-AsyncStorage – או פתרון נייטיב מאושר). אמת את ההתנהגות באנגלית; אל תשבור את בחירת השפה.
ב. מסכי טפסים: עבור על המסכים שיש בהם `TextInput` ואין להם `keyboardShouldPersistTaps="handled"` או KeyboardAvoidingView מתאים (רשימה: grep). הוסף `keyboardType` (phone-pad / email-address / decimal-pad / numeric), `autoComplete`/`textContentType`, `returnKeyType` + מעבר בין שדות (`onSubmitEditing` + refs), ושדות אופציונליים ללא כפיית מקלדת. וולידציה inline (zod + react-hook-form כבר קיימים) עם הודעות ליד השדה במקום Alert.
ג. מצבי טעינה/שגיאה: צור רכיב אחיד `ErrorBanner`/`OfflineBanner` (עם כפתור "נסה שוב") והחלף Alert.alert לשגיאות רשת במסכים המרכזיים: צ'אטים, אנשי קשר, לידים, משימות. אל תחליף את כל 372 המופעים – רק המסלולים הנפוצים.
ד. נגישות: אזורי מגע מינימליים 44dp (`hitSlop`/`minHeight`), `accessibilityLabel`/`accessibilityRole` לכפתורי אייקון ולכפתורי השיחה (ActiveCallBar, IncomingCallOverlay), ותיקון `marginLeft/paddingLeft/textAlign` קשיחים לערכי start/end (35 מופעים) – אמת בוויזואל.
ה. מחרוזות עבריות קשיחות (לדוגמה "טוען הודעות ישנות...") – העבר ל-i18n (he.ts/en.ts), ללא שינוי טקסט.

## שלב 4 – הרשאות וחנות (דוח #10) – **רק ניתוח, ללא שינוי**
הכן מסמך קצר `STORE_PERMISSIONS_REVIEW.md`: לכל הרשאה רגישה (READ_CALL_LOG, READ_PHONE_STATE, REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, RECEIVE_BOOT_COMPLETED, ACCESS_FINE_LOCATION) – איזה פיצ'ר תלוי בה, מה הסיכון בחנות, ומה האלטרנטיבה. אל תשנה app.json.

## דיווח סיום
בסוף כל שלב דווח: קבצים שנערכו, תוצאות tsc/expo-doctor/export לפני ואחרי, מה נבדק, מה דורש בדיקה ידנית במכשיר אמיתי (רשימת תרחישים), והצעה לשלב הבא. אל תעבור לשלב הבא לפני שאישרתי.
```

---

*הדוח מבוסס על קריאת קוד בלבד. כל סעיף שסומן ⚠️ / "לא אומת" דורש בדיקה במכשיר או גישה למערכות חיצוניות.*
