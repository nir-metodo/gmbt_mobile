import { useCallback, useEffect, useRef } from 'react';
import { AppState, AppStateStatus, I18nManager, Linking } from 'react-native';
import { Slot, router, useSegments, useRootNavigationState, usePathname } from 'expo-router';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { PaperProvider } from 'react-native-paper';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import { useAuthStore } from '../stores/authStore';
import { placeSmartCall } from '../utils/phoneCall';
import { ACTIVE_CALL_HANGUP, ACTIVE_CALL_TYPE } from '../utils/callNotification';
import { useActiveCallStore } from '../stores/activeCallStore';
import { phoneCallsApi } from '../services/api/phoneCalls';
import { KeyboardDismissRoot } from '../utils/keyboardDismiss';
import { useSettingsStore } from '../stores/settingsStore';
import { useChatStore } from '../stores/chatStore';
import { useAppTheme } from '../hooks/useAppTheme';
import { secureStorage } from '../services/storage';
import axiosInstance from '../services/api/axiosInstance';
import { ENDPOINTS } from '../constants/api';
import { getEffectiveLandingRoute, hasPermission } from '../constants/permissions';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { WonDealDialogHost } from '../components/WonDealDialogHost';
import { PdfViewerHost } from '../components/PdfViewerModal';
import * as Notifications from 'expo-notifications';
import * as Updates from 'expo-updates';
import { notificationService } from '../services/notifications';
import { pushNotificationService } from '../services/pushNotifications';
import { notificationSound } from '../services/notificationSound';
import { syncDeviceCallEventsConfig } from '../services/deviceCallEvents';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { trackPath } from '../utils/navOrigin';
import { ToastHost } from '../components/ToastHost';
import { installCrashHandlers } from '../utils/crashReporting';
import '../i18n';

installCrashHandlers();

const LAST_HANDLED_NOTIF_KEY = 'last_handled_notification_id';

I18nManager.allowRTL(true);
if (!I18nManager.isRTL) {
  I18nManager.forceRTL(true);
  // forceRTL only takes effect on the NEXT launch: on a fresh install the first screen would show left-to-right. Reload once
  // (flagged, so it can never loop); a dev client / build without updates just keeps going.
  AsyncStorage.getItem('rtl_reload_done').then(async (done) => {
    if (done) return;
    await AsyncStorage.setItem('rtl_reload_done', '1');
    await Updates.reloadAsync();
  }).catch(() => {});
}

SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const theme = useAppTheme();
  const initialize = useAuthStore((s) => s.initialize);
  const initializeSettings = useSettingsStore((s) => s.initialize);
  const isInitialized = useAuthStore((s) => s.isInitialized);
  const user = useAuthStore((s) => s.user);
  const themeSetting = useSettingsStore((s) => s.theme);
  // True once the persisted Call2Chat preference has been read from device storage. The native
  // receiver must only be armed after this, otherwise the launch race (auth resolves before
  // settings finish loading) configures it with the flag still defaulting to false.
  const settingsInitialized = useSettingsStore((s) => s.settingsInitialized);
  const segments = useSegments();
  const navigationState = useRootNavigationState();
  const pathname = usePathname();
  useEffect(() => { trackPath(pathname); }, [pathname]);

  const appStateRef = useRef<AppStateStatus>(AppState.currentState);
  const lastForegroundSyncRef = useRef(0);

  useEffect(() => {
    async function bootstrap() {
      try {
        await Promise.all([initializeSettings(), initialize()]);
      } catch {
        useAuthStore.setState({ isInitialized: true });
      }
    }
    bootstrap();
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', async (nextState) => {
      if (appStateRef.current.match(/inactive|background/) && nextState === 'active') {
        const currentUser = useAuthStore.getState().user;
        if (!currentUser) return;
        // A quick in-and-out (notification shade, app switcher) must not fire the whole refresh burst again on a weak network.
        const nowMs = Date.now();
        if (nowMs - lastForegroundSyncRef.current < 60_000) { appStateRef.current = nextState; return; }
        lastForegroundSyncRef.current = nowMs;
        try {
          const refreshToken = await secureStorage.getRefreshToken();
          if (!refreshToken) return;
          const res = await axiosInstance.post(ENDPOINTS.REFRESH_TOKEN, { refreshToken, organization: currentUser.organization });
          if (res?.data?.IdToken) {
            const newToken = res.data.IdToken;
            await secureStorage.setToken(newToken);
            useAuthStore.getState().updateUser({ authToken: newToken });
            // Persist a rotated refresh token so the subsequent syncDeviceCallEventsConfig() pushes
            // the current one into native storage — keeps Call2Chat authenticated indefinitely.
            const rotatedRefresh = res.data.RefreshToken;
            if (rotatedRefresh && rotatedRefresh !== refreshToken) {
              await secureStorage.setRefreshToken(rotatedRefresh);
            }
          }
        } catch {
          // Non-critical — token refresh on foreground failed; user will get 401 on next request
        }

        // Sign the user out if their org was cancelled / suspended / trial-expired while backgrounded.
        useAuthStore.getState().checkAccountAccess().catch(() => {});
        useAuthStore.getState().refreshUserAccess().catch(() => {});

        // Keep the Android call-event receiver's stored token/config fresh, and flush any
        // events it queued while the app was backgrounded/killed. No-op on iOS / pre-rebuild.
        syncDeviceCallEventsConfig().catch(() => {});

        // Re-register push token on foreground — handles the case where the user
        // denied the permission dialog at login but later enabled notifications in device settings.
        const userId = currentUser.uID || currentUser.userId || '';
        pushNotificationService.registerPushToken(currentUser.organization, userId).catch(() => {});
      }
      appStateRef.current = nextState;
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (isInitialized) {
      SplashScreen.hideAsync();
    }
  }, [isInitialized]);

  useEffect(() => {
    if (!isInitialized || !navigationState?.key) return;

    const inAuthGroup = segments[0] === '(auth)';

    if (!user && !inAuthGroup) {
      router.replace('/(auth)/login');
    } else if (user && inAuthGroup) {
      const preferred = useSettingsStore.getState().defaultScreen;
      router.replace(getEffectiveLandingRoute(user.Permissions, user.SecurityRole, preferred) as any);
    }
  }, [user, isInitialized, segments, navigationState?.key]);

  // Register for push notifications when user logs in
  useEffect(() => {
    if (!user?.organization) return;
    const userId = user.uID || user.userId || '';
    notificationService.registerForPushNotifications().then((token) => {
      if (token && user.organization) {
        notificationService.registerDeviceWithServer(user.organization, userId);
        pushNotificationService.registerPushToken(user.organization, userId);
      }
    }).catch(() => {});
  }, [user?.organization, user?.uID, user?.userId]);

  // Arm the Android device-call receiver (Call2Chat) once BOTH the authenticated org AND the
  // persisted enable-flag are available. Gating on settingsInitialized fixes the "works only
  // after toggling off/on in a new session" bug: previously this synced on login alone, which
  // could run during the launch race with reportDeviceCallEventsEnabled still defaulting to
  // false — leaving the receiver disabled until the user re-toggled it (which forced a re-sync).
  useEffect(() => {
    if (!user?.organization || !settingsInitialized) return;
    syncDeviceCallEventsConfig().catch(() => {});
  }, [user?.organization, user?.uID, user?.userId, settingsInitialized]);

  // Play sound when a push notification arrives while app is in foreground
  useEffect(() => {
    const sub = notificationService.addNotificationReceivedListener(() => {
      notificationSound.playMessageSound();
    });
    return () => sub.remove();
  }, []);

  // Mirror the in-app unread count onto the OS app-icon badge (the number/dot shown on the
  // launcher icon). This is the same count that drives the in-app Chats tab badge, so the
  // icon stays in sync: it appears when there are unread conversations and clears to 0 the
  // moment they're read. Updates whenever the store's unreadCount changes (chat load, WS
  // message, mark as read/unread).
  const unreadCount = useChatStore((s) => s.unreadCount);
  // Users without chat access don't see the Chats tab, so the OS app-icon badge (unread messages)
  // must not appear for them either — otherwise they get an unread count they can't act on.
  const canSeeChats = hasPermission(user?.Permissions, user?.SecurityRole, 'chats');
  useEffect(() => {
    notificationService.setBadgeCount(canSeeChats ? (unreadCount ?? 0) : 0).catch(() => {});
  }, [unreadCount, canSeeChats]);

  // Notification taps that launch the app from a KILLED/background state are delivered via
  // getLastNotificationResponseAsync() — NOT through the runtime listener below (which only
  // catches taps while JS is already running). Without handling the cold-start response the
  // app just opened to its default tab (the chat list), so tapping an "incoming message" push
  // dropped the user on the list instead of the specific chat. We also guard navigation until
  // the root navigator is mounted, otherwise an early router.push() is silently dropped.
  const handledNotifIdsRef = useRef<Set<string>>(new Set());
  const pendingResponseRef = useRef<Notifications.NotificationResponse | null>(null);

  const handleNotificationResponse = useCallback(async (response: Notifications.NotificationResponse) => {
      const data = response.notification.request.content.data;
      if (!data?.type) return;

      // The ongoing "call in progress" notification (same id every call, so it must skip the dedupe below):
      // "נתק" hangs up, a tap opens the full call page.
      if (data.type === ACTIVE_CALL_TYPE) {
        const live = useActiveCallStore.getState().call;
        if (live) {
          if (response.actionIdentifier === ACTIVE_CALL_HANGUP) {
            phoneCallsApi.sipCallControl(live.organization, live.callId, 'hangup').catch(() => {});
            useActiveCallStore.getState().clear();
          } else {
            useActiveCallStore.getState().patch({ expanded: true });
          }
        }
        return;
      }

      // Dedupe: a cold-start tap can surface both via getLastNotificationResponseAsync and the
      // runtime listener. Process each physical notification at most once.
      const notifId = response.notification.request.identifier;
      if (notifId) {
        if (handledNotifIdsRef.current.has(notifId)) return;
        handledNotifIdsRef.current.add(notifId);
        // getLastNotificationResponseAsync() keeps returning the LAST tapped notification on later
        // cold starts / activity restores (the in-memory set above is empty then), which re-ran its
        // navigation (e.g. a quote/order/report push → a "More" sub-screen) instead of opening the
        // default screen. Remember the last handled id across launches so each tap is handled once.
        try {
          const lastHandled = await AsyncStorage.getItem(LAST_HANDLED_NOTIF_KEY);
          if (lastHandled === notifId) return;
          await AsyncStorage.setItem(LAST_HANDLED_NOTIF_KEY, notifId);
        } catch { /* storage failure must not block navigation */ }
      }

      const actionId = response.actionIdentifier;

      // Missed call: tapping the push (or its "חזור" button) dials the customer back.
      if (data.type === 'missedCall' && data.phone) {
        const me = useAuthStore.getState().user;
        if (me?.organization) placeSmartCall({ phoneNumber: String(data.phone), organization: me.organization, user: me, customerName: data.callerName ? String(data.callerName) : undefined });
        else Linking.openURL(`tel:${data.phone}`);
        return;
      }

      // Handle task action buttons
      if ((data.type === 'taskAssigned' || data.type === 'taskReminder') && actionId && actionId !== Notifications.DEFAULT_ACTION_IDENTIFIER) {
        const org = user?.organization;
        if (actionId === 'MARK_COMPLETE' && data.taskId && org) {
          try {
            await axiosInstance.post(ENDPOINTS.COMPLETE_TASK, {
              organization: org,
              taskId: data.taskId,
            });
          } catch (e) { console.error('[Notification] Mark task complete failed:', e); }
          return;
        }
        if (actionId === 'CALL' && data.phoneNumber) {
          const me = useAuthStore.getState().user;
          if (me?.organization) placeSmartCall({ phoneNumber: String(data.phoneNumber), organization: me.organization, user: me });
          else Linking.openURL(`tel:${data.phoneNumber}`);
          return;
        }
      }

      // Standard navigation on tap
      switch (data.type) {
        case 'incoming_call':
          router.push('/(tabs)/calls' as any);
          break;
        case 'incomingMessage':
          if (data.contactPhone) {
            // Force the chat list to fully reload when the user backs out of this push-opened chat,
            // so it never shows only the single contact (cold-start / partial-list race).
            useChatStore.getState().requestListReload();
            router.push({ pathname: '/(tabs)/chats/[phoneNumber]', params: { phoneNumber: data.contactPhone as string } });
          } else {
            router.push('/(tabs)/chats');
          }
          break;
        case 'newLead':
        case 'leadAssigned':
          if (data.leadId) {
            router.push({ pathname: '/(tabs)/leads/[id]', params: { id: data.leadId as string } });
          } else {
            router.push('/(tabs)/leads');
          }
          break;
        case 'newCase':
        case 'caseAssigned':
        case 'caseStageChanged':
        case 'caseSlaBreach':
          if (data.caseId) {
            router.push({ pathname: '/(tabs)/more/cases/[id]', params: { id: data.caseId as string } });
          } else {
            router.push('/(tabs)/more/cases');
          }
          break;
        case 'caseSlaDigest':
          // Aggregated SLA breach digest → open the cases list straight into the "SLA breaches" view.
          router.push({ pathname: '/(tabs)/more/cases', params: { view: 'sla' } });
          break;
        case 'contactAssigned':
          if (data.contactPhone || data.phoneNumber) {
            useChatStore.getState().requestListReload();
            router.push({ pathname: '/(tabs)/chats/[phoneNumber]', params: { phoneNumber: (data.contactPhone || data.phoneNumber) as string } });
          } else {
            router.push('/(tabs)/chats');
          }
          break;
        case 'newOrder':
          if (data.orderId) {
            router.push({ pathname: '/(tabs)/more/orders/[id]', params: { id: data.orderId as string } });
          } else {
            router.push('/(tabs)/more/orders');
          }
          break;
        case 'newQuote':
        case 'orderAssigned':
          if (data.quoteId) {
            router.push({ pathname: '/(tabs)/more/quotes/[id]', params: { id: data.quoteId as string } });
          } else {
            router.push('/(tabs)/more/quotes');
          }
          break;
        case 'taskAssigned':
        case 'taskReminder':
          // Open the specific task straight from the tap instead of dumping the user on the
          // list. taskId is always present on these payloads (the MARK_COMPLETE action uses it).
          if (data.taskId) {
            router.push({ pathname: '/(tabs)/tasks/[id]', params: { id: data.taskId as string } });
          } else {
            router.push('/(tabs)/tasks');
          }
          break;
        case 'calendarEventReminder':
          router.push('/(tabs)/more/calendar');
          break;
        case 'gambotAiTransfer':
          if (data.contactPhone) {
            useChatStore.getState().requestListReload();
            router.push({ pathname: '/(tabs)/chats/[phoneNumber]', params: { phoneNumber: data.contactPhone as string } });
          } else {
            router.push('/(tabs)/chats');
          }
          break;
        case 'internal_message':
          if (data.contactPhone || data.phoneNumber) {
            useChatStore.getState().requestListReload();
            router.push({ pathname: '/(tabs)/chats/[phoneNumber]', params: { phoneNumber: (data.contactPhone || data.phoneNumber) as string } });
          } else {
            router.push('/(tabs)/chats');
          }
          break;
        case 'scheduledReport':
          if (data.reportId) {
            router.push({ pathname: '/(tabs)/more/reports/view', params: { reportId: data.reportId as string } });
          } else {
            router.push('/(tabs)/more/reports/scheduled');
          }
          break;
      }
  }, [user?.organization]);

  // Try to navigate for a pending notification response, but only once the root navigator is
  // mounted. If it isn't ready yet we keep the response in pendingResponseRef and retry when
  // navigationState becomes available (see effect below).
  const tryHandlePending = useCallback(() => {
    const pending = pendingResponseRef.current;
    if (!pending) return;
    if (!navigationState?.key) return; // navigator not ready — retry later
    pendingResponseRef.current = null;
    handleNotificationResponse(pending);
  }, [navigationState?.key, handleNotificationResponse]);

  // Runtime listener: taps while the app is already running (foreground/background).
  useEffect(() => {
    const sub = notificationService.addNotificationResponseListener((response) => {
      pendingResponseRef.current = response;
      tryHandlePending();
    });
    return () => sub.remove();
  }, [tryHandlePending]);

  // Cold start: the tap that LAUNCHED the app is only available here, not via the listener.
  useEffect(() => {
    let cancelled = false;
    Notifications.getLastNotificationResponseAsync()
      .then((response) => {
        if (cancelled || !response) return;
        pendingResponseRef.current = response;
        tryHandlePending();
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [tryHandlePending]);

  // Flush any pending response once the navigator is ready (and the user is loaded so the
  // target route's auth gating lets the deep link through instead of bouncing to login).
  useEffect(() => {
    tryHandlePending();
  }, [navigationState?.key, user?.organization, tryHandlePending]);

  const isDark =
    themeSetting === 'dark' ||
    (themeSetting === 'system' && theme.dark);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <PaperProvider theme={theme}>
          <ErrorBoundary>
            <StatusBar style={isDark ? 'light' : 'dark'} />
            <KeyboardDismissRoot>
              <Slot />
              <WonDealDialogHost />
              <PdfViewerHost />
              <ToastHost />
            </KeyboardDismissRoot>
          </ErrorBoundary>
        </PaperProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
