import { useEffect } from 'react';
import { Tabs, useSegments, usePathname } from 'expo-router';
import { AppState, StyleSheet, View } from 'react-native';
import { Badge, useTheme } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { CommonActions } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuthStore } from '../../stores/authStore';
import { useChatStore } from '../../stores/chatStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useMissedCallsStore } from '../../stores/missedCallsStore';
import { notificationService } from '../../services/notifications';
import { useRTL } from '../../hooks/useRTL';
import ActiveCallBar from '../../components/phone-calls/ActiveCallBar';
import IncomingCallOverlay from '../../components/phone-calls/IncomingCallOverlay';
import { useSipPhone } from '../../hooks/useSipPhone';
import { hasPermission } from '../../constants/permissions';
import { fontSize, spacing } from '../../constants/theme';
import type { AppTheme } from '../../constants/theme';

type TabIconName = React.ComponentProps<typeof MaterialCommunityIcons>['name'];

interface TabConfig {
  name: string;
  titleKey: string;
  icon: TabIconName;
  iconFocused: TabIconName;
  permission: string | null;
  badge?: number;
  requiresTelephony?: boolean;
}

export default function TabsLayout() {
  const { t } = useTranslation();
  const theme = useTheme<AppTheme>();
  const insets = useSafeAreaInsets();
  const { isRTL } = useRTL();

  const user = useAuthStore((s) => s.user);
  const unreadCount = useChatStore((s) => s.unreadCount);
  const telephonyEnabled = useSettingsStore((s) => s.telephonyEnabled);
  const loadTelephonySettings = useSettingsStore((s) => s.loadTelephonySettings);
  // The app's own SIP phone (calls ring + click-to-call talks through the app) while the app is open.
  useSipPhone();

  useEffect(() => {
    if (user?.organization) {
      loadTelephonySettings(user.organization, (user as any)?.uID || (user as any)?.userId).then(() => {
        // Default: every user dials from his OWN number (through the PBX). An extension that has no mobile number saved yet gets the one
        // from the user's profile; an explicit "organization number" choice is never overridden.
        const ext = useSettingsStore.getState().myExtension;
        const profilePhone = String((user as any)?.phoneNumber || (user as any)?.PhoneNumber || (user as any)?.phone || '').replace(/[^\d+]/g, '');
        if (ext?.enabled && !ext.mobilePhone && ext.outboundCallerId !== 'did' && profilePhone.length >= 7) {
          useSettingsStore.getState().setMyOutboundCallerId(user.organization, 'mobile', profilePhone).catch(() => {});
        }
      }).catch(() => {});
    }
  }, [user?.organization]);

  // Unanswered inbound calls since the calls screen was last opened -> red badge on "More" (and on its "Phone calls" card).
  const missedUnseen = useMissedCallsStore((s) => s.unseen);
  useEffect(() => {
    const org = user?.organization;
    if (!org || !telephonyEnabled) return undefined;
    const uid = (user as any)?.uID || (user as any)?.userId;
    const refresh = () => { useMissedCallsStore.getState().refresh(org, uid); };
    refresh();
    const appSub = AppState.addEventListener('change', (st) => { if (st === 'active') refresh(); });
    // A push (e.g. the "missed call" alert) arriving while the app is open updates the badge right away.
    const pushSub = notificationService.addNotificationReceivedListener(() => { setTimeout(refresh, 1500); });
    return () => { appSub.remove(); pushSub.remove(); };
  }, [user?.organization, telephonyEnabled]);

  // Telephony on (and the user may see calls): a "Calls" tab replaces "Contacts" in the bottom bar.
  const callsTabVisible = !!telephonyEnabled && hasPermission(user?.Permissions, user?.SecurityRole, 'phoneCalls' as any);

  const tabs: TabConfig[] = [
    {
      name: 'chats',
      titleKey: 'tabs.chats',
      icon: 'chat-outline',
      iconFocused: 'chat',
      permission: 'chats',
      badge: unreadCount,
    },
    // Organizations with telephony: "Calls" sits where Contacts was (Contacts moves to More → Contacts).
    {
      name: 'calls',
      titleKey: 'tabs.calls',
      icon: 'phone-outline',
      iconFocused: 'phone',
      permission: 'phoneCalls',
      requiresTelephony: true,
      badge: telephonyEnabled ? missedUnseen : 0,
    },
    {
      name: 'contacts',
      titleKey: 'tabs.contacts',
      icon: 'account-group-outline',
      iconFocused: 'account-group',
      permission: 'contacts',
    },
    {
      name: 'leads',
      titleKey: 'tabs.leads',
      icon: 'trending-up',
      iconFocused: 'trending-up',
      permission: 'leads',
    },
    {
      name: 'tasks',
      titleKey: 'tabs.tasks',
      icon: 'checkbox-marked-circle-outline',
      iconFocused: 'checkbox-marked-circle',
      permission: 'tasks',
    },
    {
      name: 'more',
      titleKey: 'tabs.more',
      icon: 'dots-grid',
      iconFocused: 'dots-grid',
      permission: null,
      // The missed-calls badge lives on the Calls tab when it exists; otherwise on More (→ Phone calls).
      badge: telephonyEnabled && !callsTabVisible ? missedUnseen : 0,
    },
  ];

  const isTabVisible = (tab: TabConfig) => {
    if (tab.requiresTelephony && !telephonyEnabled) return false;
    if (tab.permission !== null &&
        !hasPermission(user?.Permissions, user?.SecurityRole, tab.permission as any)) {
      return false;
    }
    // Contacts gives its place to Calls.
    if (tab.name === 'contacts' && callsTabVisible) return false;
    return true;
  };

  const visibleTabs = tabs.filter(isTabVisible);
  const hiddenTabs = tabs.filter((tab) => !isTabVisible(tab));

  const segments = useSegments();
  const pathname = usePathname();
  const isInsideConversation = segments.includes('[phoneNumber]' as never) || 
    (pathname.startsWith('/chats/') && pathname !== '/chats' && pathname !== '/chats/');

  // The bottom tab bar must ALWAYS be visible (so every user can reach "More" →
  // Settings / Push Notifications / Logout), even if their only permitted features
  // live inside the "More" screen. We only collapse it while inside a full-screen
  // chat conversation.
  const tabBarHeight = 60 + insets.bottom;

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarStyle: [
          styles.tabBar,
          {
            borderTopColor: theme.custom.divider,
            backgroundColor: theme.custom.tabBarBackground,
            height: isInsideConversation ? 0 : tabBarHeight,
            paddingBottom: isInsideConversation ? 0 : insets.bottom,
            overflow: 'hidden' as const,
          },
        ],
        tabBarActiveTintColor: theme.custom.tabBarActive,
        tabBarInactiveTintColor: theme.custom.tabBarInactive,
        tabBarLabelStyle: styles.tabBarLabel,
        tabBarItemStyle: styles.tabBarItem,
      }}
    >
      {visibleTabs.map((tab) => (
        <Tabs.Screen
          key={tab.name}
          name={tab.name}
          options={{
            title: t(tab.titleKey),
            tabBarIcon: ({ focused, color }) => (
              <View style={styles.iconContainer}>
                <MaterialCommunityIcons
                  name={focused ? tab.iconFocused : tab.icon}
                  size={24}
                  color={color}
                />
                {tab.badge != null && tab.badge > 0 && (
                  <Badge
                    size={18}
                    style={[
                      styles.badge,
                      { backgroundColor: theme.custom.unreadBadge },
                    ]}
                  >
                    {tab.badge > 99 ? '99+' : tab.badge}
                  </Badge>
                )}
                {focused && (
                  <View
                    style={[
                      styles.activeIndicator,
                      { backgroundColor: theme.custom.tabBarActive },
                    ]}
                  />
                )}
              </View>
            ),
          }}
          listeners={({ navigation }) => ({
            tabPress: (e) => {
              const state = navigation.getState();
              const tabRoute = state.routes.find((r: any) => r.name === tab.name);
              const nestedState: any = tabRoute?.state;
              if (!nestedState || !nestedState.routes || nestedState.routes.length === 0) return;
              // Tapping a tab should ALWAYS land on that tab's root ("index"), like every
              // world-class app. Reset when the tab isn't already at its root — this covers both
              // a deep stack (length > 1) AND the subtle case where a detail screen (e.g. a task
              // opened via "View task" from a chat) was pushed cross-tab so the tab's stack holds
              // ONLY "[id]" (length 1, but its top route is not "index"). Without this, tapping
              // the tab stayed stuck on that detail screen and Back jumped to the chat — an
              // inescapable loop the user had to kill the app to break.
              const topIndex = typeof nestedState.index === 'number' ? nestedState.index : nestedState.routes.length - 1;
              const topRoute = nestedState.routes[topIndex];
              const needsReset = nestedState.routes.length > 1 || (topRoute && topRoute.name !== 'index');
              if (needsReset) {
                e.preventDefault();
                // Focus this tab FIRST. Previously we only preventDefault()'d and reset the nested
                // stack — but preventDefault blocks the default focus, so when the tab wasn't the
                // active one (the exact case after a cross-tab "View task" push), the reset ran on a
                // background tab and the user either saw nothing happen or stayed stuck on the task.
                // navigate() switches to the tab, then we reset its stack to the list root.
                navigation.navigate(tab.name as never);
                navigation.dispatch({
                  ...CommonActions.reset({
                    index: 0,
                    routes: [{ name: 'index' }],
                  }),
                  target: nestedState.key,
                });
              }
            },
          })}
        />
      ))}

      {hiddenTabs.map((tab) => (
        <Tabs.Screen
          key={tab.name}
          name={tab.name}
          options={{ href: null }}
        />
      ))}
    </Tabs>
    <ActiveCallBar />
    <IncomingCallOverlay />
    </View>
  );
}

const styles = StyleSheet.create({
  tabBar: {
    borderTopWidth: StyleSheet.hairlineWidth,
    elevation: 0,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -2 },
    shadowOpacity: 0.08,
    shadowRadius: 8,
  },
  tabBarLabel: {
    fontSize: fontSize.xs,
    fontWeight: '600',
    marginTop: 1,
  },
  tabBarItem: {
    paddingTop: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
    width: 48,
    height: 30,
  },
  badge: {
    position: 'absolute',
    top: -2,
    right: 4,
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  activeIndicator: {
    position: 'absolute',
    top: -10,
    width: 24,
    height: 3,
    borderRadius: 1.5,
  },
});
