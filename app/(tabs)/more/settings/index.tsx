import React, { useState, useCallback, useEffect } from 'react';
import { View, StyleSheet, ScrollView, Pressable, Image, Linking, ActivityIndicator, Platform, Alert, Vibration, AppState } from 'react-native';
import type { MD3Theme } from 'react-native-paper';
import {
  Appbar,
  Surface,
  Text,
  Switch,
  Divider,
  Button,
  Portal,
  Dialog,
  List,
  RadioButton,
  Avatar,
  TextInput,
} from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { settingsApi } from '../../../../services/api/settings';
import { useAppTheme } from '../../../../hooks/useAppTheme';
import { useRTL } from '../../../../hooks/useRTL';
import { useAuthStore } from '../../../../stores/authStore';
import { hasPermission, DEFAULT_SCREEN_OPTIONS } from '../../../../constants/permissions';
import { useSettingsStore } from '../../../../stores/settingsStore';
import { getInitials } from '../../../../utils/formatters';
import { getCacheSize, clearCache, formatCacheSize } from '../../../../services/mediaCache';
import axiosInstance from '../../../../services/api/axiosInstance';
import { ENDPOINTS } from '../../../../constants/api';
import { enableDeviceCallEvents, disableDeviceCallEvents } from '../../../../services/deviceCallEvents';
import Constants from 'expo-constants';
import { Audio } from 'expo-av';
import { RINGTONES, getRingtone } from '../../../../utils/ringtones';
import { CallUi } from '../../../../modules/call-ui';
import { CallEvents } from '../../../../modules/call-events';
import { getCallReadiness, enableIncomingCalls, type CallReadiness } from '../../../../services/callReadiness';
import { toast } from '../../../../utils/toast';

const BRAND_COLOR = '#2e6155';

type ThemeMode = 'light' | 'dark' | 'system';

interface SettingRowProps {
  icon: string;
  iconColor: string;
  label: string;
  description?: string;
  isRTL: boolean;
  themeColors: MD3Theme['colors'];
  right?: React.ReactNode;
  onPress?: () => void;
}

function SettingRow({ icon, iconColor, label, description, isRTL, themeColors, right, onPress }: SettingRowProps) {
  const content = (
    <View style={[rs.row, { flexDirection: 'row' }]}>
      <View style={[rs.iconWrap, { backgroundColor: iconColor + '15' }]}>
        <MaterialCommunityIcons name={icon as any} size={20} color={iconColor} />
      </View>
      <View style={[rs.textWrap, { alignItems: 'flex-start' }]}>
        <Text variant="bodyLarge" style={{ color: themeColors.onSurface }}>
          {label}
        </Text>
        {description && (
          <Text variant="bodySmall" style={{ color: themeColors.onSurfaceVariant, marginTop: 2 }}>
            {description}
          </Text>
        )}
      </View>
      {right}
    </View>
  );

  if (onPress) {
    return <Pressable onPress={onPress}>{content}</Pressable>;
  }
  return content;
}

const rs = StyleSheet.create({
  row: { alignItems: 'center', paddingVertical: 12, paddingHorizontal: 16 },
  iconWrap: { width: 38, height: 38, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  textWrap: { flex: 1, marginHorizontal: 12 },
});

export default function SettingsScreen() {
  const theme = useAppTheme();
  const { isRTL } = useRTL();
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const settings = useSettingsStore();

  const [logoutDialogVisible, setLogoutDialogVisible] = useState(false);
  const [languageDialogVisible, setLanguageDialogVisible] = useState(false);
  const [themeDialogVisible, setThemeDialogVisible] = useState(false);
  const [defaultScreenDialogVisible, setDefaultScreenDialogVisible] = useState(false);
  const [dialerDialogVisible, setDialerDialogVisible] = useState(false);
  const [ringtoneDialogVisible, setRingtoneDialogVisible] = useState(false);
  // Android: can a call pop up over the lock screen (notifications on + full-screen notifications allowed)?
  const [fullScreenCallsOk, setFullScreenCallsOk] = useState(true);
  useEffect(() => {
    const check = () => setFullScreenCallsOk(CallUi.areNotificationsEnabled() && CallUi.canUseFullScreenIntent());
    check();
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') check(); });
    return () => sub.remove();
  }, []);
  // iPhone: is everything a call needs to ring on a closed / locked app on (call screen, VoIP token, microphone, notifications)?
  const [iosCalls, setIosCalls] = useState<CallReadiness | null>(null);
  const [iosCallsBusy, setIosCallsBusy] = useState(false);
  useEffect(() => {
    if (Platform.OS !== 'ios') return undefined;
    const check = () => { getCallReadiness().then(setIosCalls).catch(() => {}); };
    check();
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') check(); });
    return () => sub.remove();
  }, []);
  const previewRef = React.useRef<Audio.Sound | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const [cacheSize, setCacheSize] = useState<string>('...');
  const [clearingCache, setClearingCache] = useState(false);
  const [clearCacheDialogVisible, setClearCacheDialogVisible] = useState(false);
  const [reminderViaEmail, setReminderViaEmail] = useState(true);
  const [reminderViaPush, setReminderViaPush] = useState(true);

  useEffect(() => {
    getCacheSize().then((bytes) => setCacheSize(formatCacheSize(bytes)));
  }, []);

  useEffect(() => {
    if (!user?.organization) return;
    (async () => {
      try {
        const res = await axiosInstance.post(ENDPOINTS.GET_TASK_REMINDER_DEFAULT_SETTING, { organization: user.organization });
        if (res.data?.Success && res.data.Data) {
          setReminderViaEmail(res.data.Data.taskReminderViaEmail !== false);
          setReminderViaPush(res.data.Data.taskReminderViaPush !== false);
        }
      } catch {}
    })();
  }, [user?.organization]);

  const handleClearCache = useCallback(async () => {
    setClearingCache(true);
    try {
      await clearCache();
      setCacheSize(formatCacheSize(0));
    } catch {}
    setClearingCache(false);
    setClearCacheDialogVisible(false);
  }, []);

  const currentLanguage = i18n.language?.startsWith('he') ? 'he' : 'en';
  const currentTheme = settings.theme || 'system';

  const handleLanguageChange = useCallback(async (lang: string) => {
    try {
      await settings.setLanguage(lang as 'en' | 'he');
      await settingsApi.updateSettings(user?.organization || '', { language: lang });
    } catch {
      // language update failed — settings already applied locally
    }
    setLanguageDialogVisible(false);
  }, [settings, user]);

  // Only offer default-screen options the user is actually allowed to open.
  const availableDefaultScreens = DEFAULT_SCREEN_OPTIONS.filter(
    (o) => o.permission === null || hasPermission(user?.Permissions, user?.SecurityRole, o.permission as any)
  );
  const currentDefaultScreen = settings.defaultScreen || '';
  const currentDefaultScreenLabel = currentDefaultScreen
    ? t(availableDefaultScreens.find((o) => o.route === currentDefaultScreen)?.labelKey || 'settings.defaultScreenAuto', isRTL ? 'אוטומטי' : 'Automatic')
    : t('settings.defaultScreenAuto', isRTL ? 'אוטומטי (מסך ראשון מורשה)' : 'Automatic (first allowed screen)');

  const handleDefaultScreenChange = useCallback(async (route: string) => {
    try {
      await settings.setDefaultScreen(route);
    } catch {
      // already applied locally
    }
    setDefaultScreenDialogVisible(false);
  }, [settings]);

  // iPhone: one tap switches on everything an incoming call needs while the app is closed (asks for the microphone + notifications,
  // registers the call token) and says plainly what is still off. A permission the user refused in the iOS prompt can only be turned
  // back on in the iPhone settings - that is the single case where the button to open them is offered.
  const handleEnableIosCalls = useCallback(async () => {
    if (!user?.organization || iosCallsBusy) return;
    setIosCallsBusy(true);
    try {
      const r = await enableIncomingCalls(user.organization, user.uID || user.userId || '');
      setIosCalls(r);
      const title = t('phoneCalls.incomingWhenClosed', 'שיחות נכנסות כשהאפליקציה סגורה');
      if (r.ready) {
        toast(title, isRTL ? 'הכול פעיל. שיחה נכנסת תצלצל גם כשהאפליקציה סגורה והמסך נעול.' : 'Everything is on. Incoming calls ring even when the app is closed and the screen is locked.');
        return;
      }
      const missing: string[] = [];
      if (!r.callScreen) missing.push(isRTL ? 'גרסת האפליקציה הזו לא כוללת את מסך השיחה - יש לעדכן את האפליקציה.' : 'This app version has no call screen - please update the app.');
      if (r.microphone !== 'granted') missing.push(isRTL ? 'מיקרופון כבוי - בלעדיו אי אפשר לענות לשיחה.' : 'Microphone is off - you cannot answer a call without it.');
      if (r.notifications !== 'granted') missing.push(isRTL ? 'התראות כבויות.' : 'Notifications are off.');
      if (r.callScreen && !r.voipToken) missing.push(isRTL ? 'ה-iPhone עדיין לא קיבל אישור שיחות מ-Apple - נסו שוב בעוד דקה.' : 'The iPhone has not received its call token from Apple yet - try again in a minute.');
      const needsSettings = (r.microphone === 'denied' && !r.microphoneCanAsk) || (r.notifications === 'denied' && !r.notificationsCanAsk);
      Alert.alert(
        title,
        missing.join('\n') + (needsSettings ? (isRTL ? '\n\nסירבתם להרשאה בעבר - את זה אפשר להפעיל רק בהגדרות ה-iPhone: לחצו "פתחו הגדרות" והפעילו את המיקרופון וההתראות של Gambot.' : '\n\nYou declined a permission earlier - it can only be turned on in the iPhone settings: tap "Open settings" and enable Gambot\'s microphone and notifications.') : ''),
        needsSettings
          ? [
              { text: isRTL ? 'פתחו הגדרות' : 'Open settings', onPress: () => { Linking.openSettings().catch(() => {}); } },
              { text: isRTL ? 'סגור' : 'Close', style: 'cancel' },
            ]
          : [{ text: isRTL ? 'אישור' : 'OK' }],
      );
    } catch {
      /* the next tap tries again */
    } finally {
      setIosCallsBusy(false);
    }
  }, [user, iosCallsBusy, isRTL, t]);

  // Dialer every "call" button opens first (chats, contacts, leads, cases, quotes...): the organization's system dialer or the phone's own.
  const currentDialer: 'system' | 'phone' = settings.telephonySolutionAvailable && settings.defaultDialer !== 'phone' ? 'system' : 'phone';
  const handleDialerChange = useCallback(async (value: 'system' | 'phone') => {
    try {
      await settings.setDefaultDialer(value);
    } catch {
      // already applied locally
    }
    setDialerDialogVisible(false);
  }, [settings]);
  // Ringtone for calls that ring in the app: choosing a tone saves it and plays a preview.
  const stopRingtonePreview = useCallback(() => {
    const snd = previewRef.current;
    previewRef.current = null;
    if (snd) snd.unloadAsync().catch(() => {});
  }, []);
  useEffect(() => stopRingtonePreview, [stopRingtonePreview]);
  const handleRingtoneChange = useCallback(async (id: string) => {
    stopRingtonePreview();
    try { await settings.setRingtone(id === 'default' ? '' : id); } catch { /* applied locally */ }
    try {
      await Audio.setAudioModeAsync({ playsInSilentModeIOS: true });
      const { sound } = await Audio.Sound.createAsync(getRingtone(id).source, { shouldPlay: true, volume: 1 });
      previewRef.current = sound;
      sound.setOnPlaybackStatusUpdate((st) => { if (st.isLoaded && st.didJustFinish) stopRingtonePreview(); });
    } catch { /* preview is optional */ }
  }, [settings, stopRingtonePreview]);
  const currentRingtone = getRingtone(settings.ringtone);

  const handleThemeChange = useCallback(async (mode: string) => {
    try {
      await settings.setTheme(mode as 'light' | 'dark' | 'system');
      await settingsApi.updateSettings(user?.organization || '', { themeMode: mode });
    } catch {
      // theme update failed — settings already applied locally
    }
    setThemeDialogVisible(false);
  }, [settings, user]);

  const handleToggle = useCallback(async (key: string, value: boolean) => {
    try {
      if (key === 'callRecording') settings.setCallRecording(value);
      else if (key === 'reportDeviceCallEvents') {
        settings.setReportDeviceCallEvents(value);
        if (value) await enableDeviceCallEvents();
        else disableDeviceCallEvents();
        return;
      }
      else if (key === 'pushNotifications') settings.setPushNotifications(value);
      else if (key === 'messageNotifications') settings.setMessageNotifications(value);
      else if (key === 'callNotifications') settings.setCallNotifications(value);
      else settings.setNotificationPref(key, value);
      await settingsApi.updateSettings(user?.organization || '', { [key]: value });
    } catch {
      // setting update failed — toggle already applied locally
    }
  }, [settings, user]);

  // Incoming calls to the office number ALSO ring this user's personal phone (own extension only; server enforces it).
  // The user's own mobile: the user profile first, else the one saved on their telephony extension. When neither exists the
  // user is asked for it right here (dialog below) and it is saved on the extension - no need to edit the user profile.
  const myPhone = (user as any)?.phoneNumber || (user as any)?.PhoneNumber || (user as any)?.phone || settings.myExtension?.mobilePhone || '';
  const [phoneDialogVisible, setPhoneDialogVisible] = useState(false);
  const [phoneInput, setPhoneInput] = useState('');
  const [phoneDialogAction, setPhoneDialogAction] = useState<'ring' | 'callerId' | null>(null);
  const [savingPhone, setSavingPhone] = useState(false);

  const openPhoneDialog = useCallback((action: 'ring' | 'callerId' | null) => {
    setPhoneDialogAction(action);
    setPhoneInput(myPhone);
    setPhoneDialogVisible(true);
  }, [myPhone]);

  const handlePhoneDialogSave = useCallback(async () => {
    const digits = phoneInput.replace(/[^\d+]/g, '');
    if (digits.length < 7) {
      toast(t('common.error', 'Error'), isRTL ? 'מספר טלפון לא תקין' : 'Invalid phone number');
      return;
    }
    const org = user?.organization || '';
    setSavingPhone(true);
    try {
      // The pending toggle (if any) is applied together with the number; otherwise only the number is saved (ring state unchanged).
      const res = phoneDialogAction === 'callerId'
        ? await settings.setMyOutboundCallerId(org, 'mobile', digits)
        : await settings.setMyMobileRinging(org, phoneDialogAction === 'ring' ? true : !!settings.myExtension?.ringMobile, digits);
      if (!res.ok) {
        toast(t('common.error', 'Error'), t('settings.ringMobileFailed', isRTL ? 'לא ניתן לעדכן. ודאו שיש לכם שלוחה פעילה בארגון.' : 'Could not update. Make sure you have an active extension in the organization.'));
        return;
      }
      setPhoneDialogVisible(false);
    } finally {
      setSavingPhone(false);
    }
  }, [phoneInput, phoneDialogAction, settings, user, t, isRTL]);

  const handleRingMobile = useCallback(async (value: boolean) => {
    if (value && !myPhone) {
      openPhoneDialog('ring');
      return;
    }
    const res = await settings.setMyMobileRinging(user?.organization || '', value, myPhone);
    if (!res.ok) toast(t('common.error', 'Error'), t('settings.ringMobileFailed', isRTL ? 'לא ניתן לעדכן. ודאו שיש לכם שלוחה פעילה בארגון.' : 'Could not update. Make sure you have an active extension in the organization.'));
  }, [settings, user, t, isRTL, myPhone, openPhoneDialog]);

  // Which number the CUSTOMER sees on outgoing calls: the user's own mobile or the organization's number (own extension only).
  const handleOutboundCallerId = useCallback(async (useMobile: boolean) => {
    if (useMobile && !myPhone) {
      openPhoneDialog('callerId');
      return;
    }
    const res = await settings.setMyOutboundCallerId(user?.organization || '', useMobile ? 'mobile' : 'did', myPhone);
    if (!res.ok) toast(t('common.error', 'Error'), t('settings.ringMobileFailed', isRTL ? 'לא ניתן לעדכן. ודאו שיש לכם שלוחה פעילה בארגון.' : 'Could not update. Make sure you have an active extension in the organization.'));
  }, [settings, user, t, isRTL, myPhone, openPhoneDialog]);

  const handleCallAlertVibrate = useCallback((value: boolean) => {
    settings.setCallAlertVibrate(value);
    if (value) Vibration.vibrate(200); // let the user feel the setting
  }, [settings]);

  const handleReminderToggle = useCallback(async (key: 'taskReminderViaEmail' | 'taskReminderViaPush', value: boolean) => {
    if (key === 'taskReminderViaEmail') setReminderViaEmail(value);
    else setReminderViaPush(value);
    try {
      await axiosInstance.post(ENDPOINTS.UPDATE_TASK_REMINDER_DEFAULT_SETTING, {
        organization: user?.organization,
        [key]: value,
      });
    } catch {}
  }, [user?.organization]);

  const handleLogout = useCallback(async () => {
    setLoggingOut(true);
    try {
      await logout();
      router.replace('/');
    } catch {
      // logout failed
    } finally {
      setLoggingOut(false);
      setLogoutDialogVisible(false);
    }
  }, [logout, router]);

  const appVersion = Constants.expoConfig?.version || '1.0.0';

  // Show only the setting groups relevant to this user's permissions. Generic groups
  // (language, theme, push management link, storage, account, about, logout) always stay.
  const hasTelephony = !!user?.hasItsOwnSim;
  const canTasks = hasPermission(user?.Permissions, user?.SecurityRole, 'tasks' as any);

  return (
    <View style={[s.container, { backgroundColor: theme.colors.background }]}>
      {/* Header */}
      <Appbar.Header style={{ backgroundColor: theme.custom.headerBackground }} mode="center-aligned">
        <Appbar.BackAction onPress={() => router.back()} color="#FFF" />
        <Appbar.Content title={t('settings.title')} titleStyle={s.headerTitle} />
      </Appbar.Header>

      <ScrollView contentContainerStyle={s.scrollContent}>
        {/* ────── General ────── */}
        <SectionHeader title={t('settings.general')} isRTL={isRTL} themeColors={theme.colors} />
        <Surface style={[s.section, { backgroundColor: theme.colors.surface }]} elevation={1}>
          <SettingRow
            icon="translate"
            iconColor={BRAND_COLOR}
            label={t('settings.language')}
            description={currentLanguage === 'he' ? 'עברית 🇮🇱' : 'English 🇺🇸'}
            isRTL={isRTL}
            themeColors={theme.colors}
            onPress={() => setLanguageDialogVisible(true)}
            right={<MaterialCommunityIcons name="chevron-right" size={22} color={theme.colors.onSurfaceVariant} style={{ transform: [{ scaleX: isRTL ? -1 : 1 }] }} />}
          />
          <Divider style={s.divider} />
          <SettingRow
            icon="theme-light-dark"
            iconColor="#7B2D8E"
            label={t('settings.theme')}
            description={t(`settings.theme_${currentTheme}`)}
            isRTL={isRTL}
            themeColors={theme.colors}
            onPress={() => setThemeDialogVisible(true)}
            right={<MaterialCommunityIcons name="chevron-right" size={22} color={theme.colors.onSurfaceVariant} style={{ transform: [{ scaleX: isRTL ? -1 : 1 }] }} />}
          />
          <Divider style={s.divider} />
          <SettingRow
            icon="cellphone-arrow-down"
            iconColor="#0284c7"
            label={t('settings.defaultScreen', isRTL ? 'מסך פתיחה' : 'Default screen')}
            description={currentDefaultScreenLabel}
            isRTL={isRTL}
            themeColors={theme.colors}
            onPress={() => setDefaultScreenDialogVisible(true)}
            right={<MaterialCommunityIcons name="chevron-right" size={22} color={theme.colors.onSurfaceVariant} style={{ transform: [{ scaleX: isRTL ? -1 : 1 }] }} />}
          />
        </Surface>

        {/* ────── Notifications ────── */}
        <SectionHeader title={t('settings.notifications')} isRTL={isRTL} themeColors={theme.colors} />
        <Surface style={[s.section, { backgroundColor: theme.colors.surface }]} elevation={1}>
          <SettingRow
            icon="bell-cog-outline"
            iconColor="#FF6B35"
            label={t('settings.managePushNotifications', isRTL ? 'ניהול התראות Push' : 'Manage Push Notifications')}
            description={isRTL ? 'בחר אילו התראות לקבל במכשיר זה' : 'Choose which alerts you receive on this device'}
            isRTL={isRTL}
            themeColors={theme.colors}
            onPress={() => router.push('/(tabs)/more/notifications' as any)}
            right={<MaterialCommunityIcons name="chevron-right" size={22} color={theme.colors.onSurfaceVariant} style={{ transform: [{ scaleX: isRTL ? -1 : 1 }] }} />}
          />
        </Surface>

        {/* ────── Task Reminders — Organization Policy ────── */}
        {canTasks && (
        <><SectionHeader title={t('settings.taskReminders', 'תזכורות משימות (ארגון)')} isRTL={isRTL} themeColors={theme.colors} />
        <Surface style={[s.section, { backgroundColor: theme.colors.surface }]} elevation={1}>
          <SettingRow
            icon="email-outline"
            iconColor="#2196F3"
            label={t('settings.reminderViaEmail', 'שלח תזכורת במייל')}
            description={t('settings.reminderViaEmailDesc', 'הגדרת ארגון: שליחת תזכורות משימות בדוא"ל לכל המשתמשים')}
            isRTL={isRTL}
            themeColors={theme.colors}
            right={<Switch value={reminderViaEmail} onValueChange={(v) => handleReminderToggle('taskReminderViaEmail', v)} color={BRAND_COLOR} />}
          />
          <Divider style={s.divider} />
          <SettingRow
            icon="cellphone-message"
            iconColor="#4CAF50"
            label={t('settings.reminderViaPush', 'שלח תזכורת באפליקציה')}
            description={t('settings.reminderViaPushDesc', 'הגדרת ארגון: כל משתמש יכול לכבות אצלו ב"ניהול התראות Push"')}
            isRTL={isRTL}
            themeColors={theme.colors}
            right={<Switch value={reminderViaPush} onValueChange={(v) => handleReminderToggle('taskReminderViaPush', v)} color={BRAND_COLOR} />}
          />
        </Surface></>
        )}

        {/* ────── Telephony: how calls are placed, incoming calls on my phone, call alerts ────── */}
        <SectionHeader title={t('settings.telephony', isRTL ? 'טלפוניה' : 'Telephony')} isRTL={isRTL} themeColors={theme.colors} />
        <Surface style={[s.section, { backgroundColor: theme.colors.surface }]} elevation={1}>
          <SettingRow
            icon={settings.telephonySolutionAvailable ? 'phone-in-talk' : 'phone-outline'}
            iconColor={BRAND_COLOR}
            label={t('settings.dialMethod', isRTL ? 'איך מחייגים' : 'How calls are placed')}
            description={settings.telephonySolutionAvailable
              ? (isRTL
                  ? 'דרך קו הארגון: המערכת מחייגת אליכם ואז מחברת ללקוח. השיחה מוקלטת ומתועדת ב-CRM.'
                  : "Through the organization's line: the system rings you, then connects the customer. The call is recorded and logged in the CRM.")
              : settings.telephonyPaymentBlocked
                ? (isRTL
                    ? 'הטלפוניה מושבתת: אין אמצעי תשלום בחשבון הארגון. כדי לחייג דרך קו הארגון יש להוסיף כרטיס אשראי (באתר: הגדרות ← הגדרת מסלול). בינתיים כפתור החיוג פותח את החייגן של הטלפון.'
                    : "Telephony is off: the organization has no payment method. To call through the organization's line add a credit card (on the web: Settings → Plan). Meanwhile the call button opens your phone's dialer.")
                : (isRTL
                  ? 'אין פתרון טלפוניה פעיל לארגון: כפתור החיוג פותח את החייגן של הטלפון ורק מתעד שבוצע חיוג.'
                  : 'No telephony solution is active for the organization: the call button opens your phone\'s dialer and only logs that a call was made.')}
            isRTL={isRTL}
            themeColors={theme.colors}
          />
          {settings.telephonySolutionAvailable && (
            <>
              <Divider style={s.divider} />
              <SettingRow
                icon="dialpad"
                iconColor={BRAND_COLOR}
                label={t('settings.defaultDialer', isRTL ? 'חייגן ברירת מחדל' : 'Default dialer')}
                description={currentDialer === 'system'
                  ? (isRTL ? 'חייגן המערכת (קו הארגון) - כל כפתור חיוג באפליקציה מחייג מיד, בלי חלון אישור.' : "System dialer (the organization's line) - every call button in the app dials immediately, with no confirmation sheet.")
                  : (isRTL ? 'חייגן הטלפון - כל כפתור חיוג באפליקציה מחייג מיד, בלי חלון אישור.' : "Phone dialer - every call button in the app dials immediately, with no confirmation sheet.")}
                isRTL={isRTL}
                themeColors={theme.colors}
                onPress={() => setDialerDialogVisible(true)}
                right={<MaterialCommunityIcons name="chevron-right" size={22} color={theme.colors.onSurfaceVariant} style={{ transform: [{ scaleX: isRTL ? -1 : 1 }] }} />}
              />
            </>
          )}          {settings.telephonySolutionAvailable && settings.myExtension?.enabled && (
            <>
              <Divider style={s.divider} />
              <SettingRow
                icon="cellphone"
                iconColor="#2A9D8F"
                label={isRTL ? 'המספר הנייד שלי' : 'My mobile number'}
                description={myPhone
                  ? (isRTL ? `${myPhone} - המערכת מחייגת אליו כדי לחבר שיחה ללקוח. לחצו לשינוי.` : `${myPhone} - the system rings it to connect you to the customer. Tap to change.`)
                  : (isRTL ? 'לא הוגדר. לחצו כדי להזין - נדרש כדי לחייג שיחות דרך גמבוט.' : 'Not set. Tap to enter it - required to place calls through Gambot.')}
                isRTL={isRTL}
                themeColors={theme.colors}
                onPress={() => openPhoneDialog(null)}
                right={<MaterialCommunityIcons name="pencil-outline" size={20} color={theme.colors.onSurfaceVariant} />}
              />
              <Divider style={s.divider} />
              <SettingRow
                icon="phone-incoming-outline"
                iconColor="#2A9D8F"
                label={t('settings.ringMobile', isRTL ? 'שיחות נכנסות גם לנייד שלי' : 'Incoming calls also ring my phone')}
                description={isRTL
                  ? `שיחות למספר הארגון יצלצלו גם במספר הנייד שלכם${settings.myExtension?.mobilePhone ? ` (${settings.myExtension.mobilePhone})` : ''}. הנייד מצלצל לפי הגדרות הצליל והרטט של המכשיר.`
                  : `Calls to the organization number will also ring your mobile${settings.myExtension?.mobilePhone ? ` (${settings.myExtension.mobilePhone})` : ''}. Your phone rings with the device's own sound and vibration settings.`}
                isRTL={isRTL}
                themeColors={theme.colors}
                right={<Switch value={!!settings.myExtension?.ringMobile} onValueChange={handleRingMobile} color={BRAND_COLOR} />}
              />
              <Divider style={s.divider} />
              {settings.outboundCallerIdMode !== 'user' ? (
                // The organization decides what the customer sees on every outgoing call, so there is no personal switch.
                <SettingRow
                  icon="phone-outgoing-outline"
                  iconColor="#2A9D8F"
                  label={isRTL ? 'מספר מזהה בשיחות יוצאות' : 'Caller ID for outgoing calls'}
                  description={settings.outboundCallerIdMode === 'fixed' && settings.outboundFixedCallerId
                    ? (isRTL ? `הארגון קבע שכל השיחות היוצאות יופיעו אצל הלקוח מהמספר ${settings.outboundFixedCallerId}.` : `Your organization set one number for all outgoing calls: ${settings.outboundFixedCallerId}.`)
                    : (isRTL ? 'הארגון קבע שכל השיחות היוצאות יופיעו אצל הלקוח ממספר הארגון.' : "Your organization set the organization's number for all outgoing calls.")}
                  isRTL={isRTL}
                  themeColors={theme.colors}
                />
              ) : (
              <SettingRow
                icon="phone-outgoing-outline"
                iconColor="#2A9D8F"
                label={t('settings.outboundCallerIdMobile', isRTL ? 'הלקוח רואה את הנייד שלי' : 'Customer sees my mobile number')}
                description={settings.myExtension?.outboundCallerId === 'mobile'
                  ? (isRTL
                      ? `שיחות יוצאות יופיעו אצל הלקוח ממספר הנייד שלכם${settings.myExtension?.mobilePhone ? ` (${settings.myExtension.mobilePhone})` : ''}. השיחה עדיין עוברת דרך קו הארגון ומוקלטת. אם חברת הטלפוניה לא מאשרת את המספר, השיחה תיעשה אוטומטית ממספר הארגון.`
                      : `Outgoing calls show your mobile number${settings.myExtension?.mobilePhone ? ` (${settings.myExtension.mobilePhone})` : ''} to the customer. The call still goes through the organization's line and is recorded. If the carrier does not allow the number, the call is placed from the organization's number automatically.`)
                  : (isRTL
                      ? 'שיחות יוצאות יופיעו אצל הלקוח ממספר הארגון. השיחה מוקלטת.'
                      : "Outgoing calls show the organization's number to the customer. The call is recorded.")}
                isRTL={isRTL}
                themeColors={theme.colors}
                right={<Switch value={settings.myExtension?.outboundCallerId === 'mobile'} onValueChange={handleOutboundCallerId} color={BRAND_COLOR} />}
              />
              )}
            </>
          )}
          {settings.telephonySolutionAvailable && (
            <>
              <Divider style={s.divider} />
              <SettingRow
                icon="music-note"
                iconColor="#E11D48"
                label={isRTL ? 'צליל שיחה נכנסת' : 'Incoming call ringtone'}
                description={`${isRTL ? currentRingtone.he : currentRingtone.en} - ${isRTL ? 'הצליל שמושמע כששיחה מצלצלת באפליקציה. לחצו לבחירה.' : 'plays when a call rings in the app. Tap to choose.'}`}
                isRTL={isRTL}
                themeColors={theme.colors}
                onPress={() => setRingtoneDialogVisible(true)}
                right={<MaterialCommunityIcons name="chevron-right" size={22} color={theme.colors.onSurfaceVariant} style={{ transform: [{ scaleX: isRTL ? -1 : 1 }] }} />}
              />
              {Platform.OS === 'ios' && settings.telephonyProvider === 'sip' && (
                <>
                  <Divider style={s.divider} />
                  <SettingRow
                    icon={iosCalls?.ready ? 'phone-ring' : 'phone-alert'}
                    iconColor={iosCalls?.ready ? '#16a34a' : '#dc2626'}
                    label={t('phoneCalls.incomingWhenClosed', 'שיחות נכנסות כשהאפליקציה סגורה')}
                    description={iosCallsBusy
                      ? (isRTL ? 'מפעיל...' : 'Turning on...')
                      : iosCalls?.ready
                        ? t('phoneCalls.incomingWhenClosedOk', 'פעיל - שיחה תקפוץ גם כשהמסך נעול')
                        : (isRTL ? 'לא הכול פעיל - לחצו כאן והאפליקציה תפעיל הכול (מיקרופון, התראות ושיחות) בלחיצה אחת' : 'Not everything is on - tap here and the app turns everything on (microphone, notifications, calls) in one tap')}
                    isRTL={isRTL}
                    themeColors={theme.colors}
                    onPress={handleEnableIosCalls}
                    right={iosCallsBusy
                      ? <ActivityIndicator size="small" color={theme.colors.primary} />
                      : <MaterialCommunityIcons name="chevron-right" size={22} color={theme.colors.onSurfaceVariant} style={{ transform: [{ scaleX: isRTL ? -1 : 1 }] }} />}
                  />
                </>
              )}
              {Platform.OS === 'android' && CallUi.isSupported() && settings.telephonyProvider === 'sip' && (
                <>
                  <Divider style={s.divider} />
                  <SettingRow
                    icon={fullScreenCallsOk ? 'phone-ring' : 'phone-alert'}
                    iconColor={fullScreenCallsOk ? '#16a34a' : '#dc2626'}
                    label={t('phoneCalls.incomingWhenClosed', 'שיחות נכנסות כשהאפליקציה סגורה')}
                    description={fullScreenCallsOk
                      ? t('phoneCalls.incomingWhenClosedOk', 'פעיל - שיחה תקפוץ גם כשהמסך נעול')
                      : t('phoneCalls.incomingWhenClosedFix', 'לחצו כדי לאפשר הצגת שיחה על כל המסך')}
                    isRTL={isRTL}
                    themeColors={theme.colors}
                    onPress={() => {
                      if (!CallUi.areNotificationsEnabled() || !CallUi.canUseFullScreenIntent()) { CallUi.openFullScreenIntentSettings(); return; }
                      // Everything Android can check is on - but Xiaomi & co. hide more switches that no API can read (pop-ups in the
                      // background, lock screen, the ring itself). Never leave the tap silent: offer where to look.
                      const openApp = () => { if (!CallUi.openDevicePermissionSettings()) Linking.openSettings().catch(() => {}); };
                      Alert.alert(
                        t('phoneCalls.incomingWhenClosed', 'שיחות נכנסות כשהאפליקציה סגורה'),
                        isRTL
                          ? 'כדי שהשיחה תצלצל ותקפוץ על כל המסך (גם כשהטלפון נעול) ודאו שבהרשאות האפליקציה מופעלים: "הצג חלונות קופצים כשרצה ברקע" ו"הצג במסך הנעילה" (בטלפוני Xiaomi), ושצליל ההתראה של "שיחות נכנסות" לא מושתק.'
                          : 'For calls to ring and appear full screen (even when locked), make sure the app permissions allow "Display pop-up windows while running in the background" and "Show on lock screen" (Xiaomi phones), and that the "Incoming calls" notification sound is not muted.',
                        [
                          { text: isRTL ? 'הרשאות האפליקציה' : 'App permissions', onPress: openApp },
                          { text: isRTL ? 'צליל והתראות שיחה' : 'Call sound & alerts', onPress: () => { if (!CallUi.openCallChannelSettings()) openApp(); } },
                          { text: isRTL ? 'פטור מחיסכון בסוללה' : 'Battery exemption', onPress: () => { CallEvents.requestIgnoreBatteryOptimizations().then((ok) => { if (ok && CallEvents.isIgnoringBatteryOptimizations()) Alert.alert('', isRTL ? 'האפליקציה כבר פטורה מחיסכון בסוללה' : 'The app is already exempt from battery optimization'); }).catch(() => {}); } },
                          { text: isRTL ? 'סגור' : 'Close', style: 'cancel' },
                        ]
                      );
                    }}
                    right={<MaterialCommunityIcons name="chevron-right" size={22} color={theme.colors.onSurfaceVariant} style={{ transform: [{ scaleX: isRTL ? -1 : 1 }] }} />}
                  />
                </>
              )}
            </>
          )}
          <Divider style={s.divider} />
          <SettingRow
            icon="volume-high"
            iconColor="#FF6B35"
            label={t('settings.callAlertSound', isRTL ? 'צליל התראות שיחה' : 'Call alert sound')}
            description={isRTL ? 'צליל בהתראות על שיחות (שיחה שהוחמצה, סיכום שיחה) כשהאפליקציה פתוחה' : 'Sound for call alerts (missed call, call summary) while the app is open'}
            isRTL={isRTL}
            themeColors={theme.colors}
            right={<Switch value={!!settings.callAlertSoundEnabled} onValueChange={(v) => settings.setCallAlertSound(v)} color={BRAND_COLOR} />}
          />
          <Divider style={s.divider} />
          <SettingRow
            icon="vibrate"
            iconColor="#7B2D8E"
            label={t('settings.callAlertVibrate', isRTL ? 'רטט התראות שיחה' : 'Call alert vibration')}
            description={isRTL ? 'רטט בהתראות על שיחות' : 'Vibrate on call alerts'}
            isRTL={isRTL}
            themeColors={theme.colors}
            right={<Switch value={!!settings.callAlertVibrateEnabled} onValueChange={handleCallAlertVibrate} color={BRAND_COLOR} />}
          />
          <Divider style={s.divider} />
          <SettingRow
            icon="cellphone-cog"
            iconColor="#0ea5e9"
            label={t('settings.systemCallNotifications', isRTL ? 'הגדרות התראות במכשיר' : 'Device notification settings')}
            description={isRTL ? 'בחרו צלצול, עוצמה ורטט לערוץ "Phone Calls" בהגדרות המערכת' : 'Pick the ringtone, importance and vibration of the "Phone Calls" channel in system settings'}
            isRTL={isRTL}
            themeColors={theme.colors}
            onPress={() => Linking.openSettings().catch(() => {})}
            right={<MaterialCommunityIcons name="chevron-right" size={22} color={theme.colors.onSurfaceVariant} style={{ transform: [{ scaleX: isRTL ? -1 : 1 }] }} />}
          />
        </Surface>

        {/* ────── Call Settings ────── */}
        {hasTelephony && (
        <><SectionHeader title={t('settings.callSettings')} isRTL={isRTL} themeColors={theme.colors} />
        <Surface style={[s.section, { backgroundColor: theme.colors.surface }]} elevation={1}>
          <SettingRow
            icon="record-circle-outline"
            iconColor="#E63946"
            label={t('settings.callRecording')}
            description={t('settings.callRecordingDesc')}
            isRTL={isRTL}
            themeColors={theme.colors}
            right={<Switch value={!!settings.callRecordingEnabled} onValueChange={(v) => handleToggle('callRecording', v)} color={BRAND_COLOR} />}
          />
          <Divider style={s.divider} />
          <SettingRow
            icon="timeline-text-outline"
            iconColor="#0ea5e9"
            label={t('settings.saveToTimeline')}
            description={t('settings.saveToTimelineDesc')}
            isRTL={isRTL}
            themeColors={theme.colors}
            right={<Switch value={!!settings.callSaveToTimelineEnabled} onValueChange={(v) => handleToggle('callSaveToTimeline', v)} color={BRAND_COLOR} />}
          />
          <Divider style={s.divider} />
          <SettingRow
            icon="text-box-outline"
            iconColor="#FF6B35"
            label={t('settings.callTranscription')}
            description={t('settings.callTranscriptionDesc')}
            isRTL={isRTL}
            themeColors={theme.colors}
            right={<Switch value={!!settings.callTranscriptionEnabled} onValueChange={(v) => handleToggle('callTranscription', v)} color={BRAND_COLOR} />}
          />
          <Divider style={s.divider} />
          <SettingRow
            icon="brain"
            iconColor="#7B2D8E"
            label={t('settings.callAiSummary')}
            description={t('settings.callAiSummaryDesc')}
            isRTL={isRTL}
            themeColors={theme.colors}
            right={<Switch value={!!settings.callAiSummaryEnabled} onValueChange={(v) => handleToggle('callAiSummary', v)} color={BRAND_COLOR} />}
          />
          <Divider style={s.divider} />
          <SettingRow
            icon="auto-fix"
            iconColor={BRAND_COLOR}
            label={t('settings.callRules')}
            description={t('settings.callRulesDesc')}
            isRTL={isRTL}
            themeColors={theme.colors}
            onPress={() => router.push('/(tabs)/calls' as any)}
            right={<MaterialCommunityIcons name="chevron-right" size={22} color={theme.colors.onSurfaceVariant} style={{ transform: [{ scaleX: isRTL ? -1 : 1 }] }} />}
          />
        </Surface></>
        )}

        {/* ────── Device Call Automation (Android only) ────── */}
        {Platform.OS === 'android' && (
        <><SectionHeader title={t('settings.deviceCallAutomation', 'Call2Chat — שיחות מהמכשיר')} isRTL={isRTL} themeColors={theme.colors} />
        <Surface style={[s.section, { backgroundColor: theme.colors.surface }]} elevation={1}>
          <SettingRow
            icon="phone-sync-outline"
            iconColor="#4CAF50"
            label={t('settings.reportDeviceCallEvents', 'הפעל Call2Chat (דיווח שיחות מהמכשיר)')}
            description={t('settings.reportDeviceCallEventsDesc', 'מפעיל בוטומיישן משיחות בטלפון האישי שלך: "נכנסת" ברגע הצלצול, "לא נענתה"/"הסתיימה" בסיום השיחה. שונה מפתרון השיחות במספר וירטואלי (Call Flow). דורש הרשאת טלפון/יומן שיחות. אנדרואיד בלבד.')}
            isRTL={isRTL}
            themeColors={theme.colors}
            right={<Switch value={!!settings.reportDeviceCallEventsEnabled} onValueChange={(v) => handleToggle('reportDeviceCallEvents', v)} color={BRAND_COLOR} />}
          />
        </Surface></>
        )}

        {/* ────── Storage ────── */}
        <SectionHeader title={t('settings.storage', 'אחסון')} isRTL={isRTL} themeColors={theme.colors} />
        <Surface style={[s.section, { backgroundColor: theme.colors.surface }]} elevation={1}>
          <SettingRow
            icon="database-outline"
            iconColor="#0ea5e9"
            label={t('settings.mediaCacheSize', 'גודל מטמון מדיה')}
            description={cacheSize}
            isRTL={isRTL}
            themeColors={theme.colors}
          />
          <Divider style={s.divider} />
          <SettingRow
            icon="delete-sweep-outline"
            iconColor="#E63946"
            label={t('settings.clearMediaCache', 'נקה מטמון מדיה')}
            description={t('settings.clearMediaCacheDesc', 'מחק את כל קבצי המדיה השמורים במכשיר')}
            isRTL={isRTL}
            themeColors={theme.colors}
            onPress={() => setClearCacheDialogVisible(true)}
            right={clearingCache
              ? <ActivityIndicator size="small" color={BRAND_COLOR} />
              : <MaterialCommunityIcons name="chevron-right" size={22} color={theme.colors.onSurfaceVariant} style={{ transform: [{ scaleX: isRTL ? -1 : 1 }] }} />
            }
          />
        </Surface>

        {/* ────── Account ────── */}
        <SectionHeader title={t('settings.account')} isRTL={isRTL} themeColors={theme.colors} />
        <Surface style={[s.section, { backgroundColor: theme.colors.surface }]} elevation={1}>
          <View style={[s.accountCard, { flexDirection: 'row' }]}>
            {user?.photoURL ? (
              <Avatar.Image size={52} source={{ uri: user.photoURL }} />
            ) : (
              <Avatar.Text
                size={52}
                label={getInitials(user?.fullname || '')}
                style={{ backgroundColor: BRAND_COLOR + '20' }}
                labelStyle={{ color: BRAND_COLOR, fontWeight: '700' }}
              />
            )}
            <View style={[s.accountInfo, { alignItems: 'flex-start' }]}>
              <Text variant="titleMedium" style={{ color: theme.colors.onSurface, fontWeight: '700' }}>
                {user?.fullname}
              </Text>
              <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                {user?.email}
              </Text>
              {user?.organization && (
                <View style={[s.orgRow, { flexDirection: 'row' }]}>
                  <MaterialCommunityIcons name="domain" size={14} color={theme.colors.onSurfaceVariant} />
                  <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, marginHorizontal: 4 }}>
                    {user.organization}
                  </Text>
                </View>
              )}
            </View>
          </View>
        </Surface>

        {/* ────── About ────── */}
        <SectionHeader title={t('settings.about')} isRTL={isRTL} themeColors={theme.colors} />
        <Surface style={[s.section, { backgroundColor: theme.colors.surface }]} elevation={1}>
          <SettingRow
            icon="information-outline"
            iconColor="#6C757D"
            label={t('settings.appVersion')}
            description={`v${appVersion}`}
            isRTL={isRTL}
            themeColors={theme.colors}
          />
          <Divider style={s.divider} />
          <SettingRow
            icon="shield-lock-outline"
            iconColor="#6C757D"
            label={t('settings.privacyPolicy')}
            isRTL={isRTL}
            themeColors={theme.colors}
            onPress={() => Linking.openURL('https://gambot.co.il/privacy/en')}
            right={<MaterialCommunityIcons name="open-in-new" size={18} color={theme.colors.onSurfaceVariant} />}
          />
          <Divider style={s.divider} />
          <SettingRow
            icon="headset"
            iconColor={BRAND_COLOR}
            label={t('settings.contactSupport')}
            isRTL={isRTL}
            themeColors={theme.colors}
            onPress={() => Linking.openURL('mailto:info@gambot.co.il')}
            right={<MaterialCommunityIcons name="open-in-new" size={18} color={theme.colors.onSurfaceVariant} />}
          />
        </Surface>

        {/* ────── Logout ────── */}
        <View style={s.logoutSection}>
          <Button
            mode="contained"
            onPress={() => setLogoutDialogVisible(true)}
            icon="logout"
            buttonColor="#E6394615"
            textColor="#E63946"
            style={s.logoutBtn}
            contentStyle={s.logoutBtnContent}
            labelStyle={{ fontWeight: '700' }}
          >
            {t('settings.logout')}
          </Button>
        </View>
      </ScrollView>

      {/* ── Language Dialog ── */}
      <Portal>
        <Dialog visible={languageDialogVisible} onDismiss={() => setLanguageDialogVisible(false)} style={{ borderRadius: 20 }}>
          <Dialog.Title>{t('settings.selectLanguage')}</Dialog.Title>
          <Dialog.Content>
            <RadioButton.Group value={currentLanguage} onValueChange={handleLanguageChange}>
              <Pressable onPress={() => handleLanguageChange('he')} style={[s.langRow, { flexDirection: 'row' }]}>
                <Text style={s.langFlag}>🇮🇱</Text>
                <Text variant="bodyLarge" style={{ flex: 1, color: theme.colors.onSurface, textAlign: isRTL ? 'right' : 'left' }}>
                  עברית
                </Text>
                <RadioButton value="he" color={BRAND_COLOR} />
              </Pressable>
              <Pressable onPress={() => handleLanguageChange('en')} style={[s.langRow, { flexDirection: 'row' }]}>
                <Text style={s.langFlag}>🇺🇸</Text>
                <Text variant="bodyLarge" style={{ flex: 1, color: theme.colors.onSurface, textAlign: isRTL ? 'right' : 'left' }}>
                  English
                </Text>
                <RadioButton value="en" color={BRAND_COLOR} />
              </Pressable>
            </RadioButton.Group>
          </Dialog.Content>
        </Dialog>
      </Portal>

      {/* ── Theme Dialog ── */}
      <Portal>
        <Dialog visible={themeDialogVisible} onDismiss={() => setThemeDialogVisible(false)} style={{ borderRadius: 20 }}>
          <Dialog.Title>{t('settings.selectTheme')}</Dialog.Title>
          <Dialog.Content>
            <RadioButton.Group value={currentTheme} onValueChange={(v) => handleThemeChange(v as ThemeMode)}>
              {([
                { value: 'light', icon: 'white-balance-sunny', label: t('settings.theme_light') },
                { value: 'dark', icon: 'moon-waning-crescent', label: t('settings.theme_dark') },
                { value: 'system', icon: 'cellphone', label: t('settings.theme_system') },
              ] as const).map((opt) => (
                <Pressable key={opt.value} onPress={() => handleThemeChange(opt.value)} style={[s.themeRow, { flexDirection: 'row' }]}>
                  <MaterialCommunityIcons name={opt.icon} size={22} color={theme.colors.onSurface} />
                  <Text variant="bodyLarge" style={{ flex: 1, color: theme.colors.onSurface, marginHorizontal: 12, textAlign: isRTL ? 'right' : 'left' }}>
                    {opt.label}
                  </Text>
                  <RadioButton value={opt.value} color={BRAND_COLOR} />
                </Pressable>
              ))}
            </RadioButton.Group>
          </Dialog.Content>
        </Dialog>
      </Portal>

      {/* ── Incoming call ringtone Dialog ── */}
      <Portal>
        <Dialog visible={ringtoneDialogVisible} onDismiss={() => { stopRingtonePreview(); setRingtoneDialogVisible(false); }} style={{ borderRadius: 20 }}>
          <Dialog.Title>{isRTL ? 'צליל שיחה נכנסת' : 'Incoming call ringtone'}</Dialog.Title>
          <Dialog.Content>
            <RadioButton.Group value={currentRingtone.id} onValueChange={(v) => handleRingtoneChange(v)}>
              {RINGTONES.map((r) => (
                <Pressable key={r.id} onPress={() => handleRingtoneChange(r.id)} style={[s.themeRow, { flexDirection: 'row' }]}>
                  <MaterialCommunityIcons name="music-note" size={22} color={theme.colors.onSurface} />
                  <View style={{ flex: 1, marginHorizontal: 12 }}>
                    <Text variant="bodyLarge" style={{ color: theme.colors.onSurface, textAlign: isRTL ? 'right' : 'left' }}>{isRTL ? r.he : r.en}</Text>
                  </View>
                  <RadioButton value={r.id} color={BRAND_COLOR} />
                </Pressable>
              ))}
            </RadioButton.Group>
          </Dialog.Content>
          <Dialog.Actions>
            <Button onPress={() => { stopRingtonePreview(); setRingtoneDialogVisible(false); }}>{isRTL ? 'סגור' : 'Close'}</Button>
          </Dialog.Actions>
        </Dialog>
      </Portal>

      {/* ── Default Dialer Dialog ── */}
      <Portal>
        <Dialog visible={dialerDialogVisible} onDismiss={() => setDialerDialogVisible(false)} style={{ borderRadius: 20 }}>
          <Dialog.Title>{t('settings.defaultDialer', isRTL ? 'חייגן ברירת מחדל' : 'Default dialer')}</Dialog.Title>
          <Dialog.Content>
            <RadioButton.Group value={currentDialer} onValueChange={(v) => handleDialerChange(v as 'system' | 'phone')}>
              <Pressable onPress={() => handleDialerChange('system')} style={[s.themeRow, { flexDirection: 'row' }]}>
                <MaterialCommunityIcons name="phone-in-talk" size={22} color={theme.colors.onSurface} />
                <View style={{ flex: 1, marginHorizontal: 12 }}>
                  <Text variant="bodyLarge" style={{ color: theme.colors.onSurface, textAlign: isRTL ? 'right' : 'left' }}>
                    {t('phoneCalls.systemDialer', isRTL ? 'חייגן המערכת' : 'System dialer')}
                  </Text>
                  <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, textAlign: isRTL ? 'right' : 'left' }}>
                    {isRTL ? 'דרך קו הארגון - מוקלט ומתועד ב-CRM' : "Through the organization's line - recorded and logged in the CRM"}
                  </Text>
                </View>
                <RadioButton value="system" color={BRAND_COLOR} />
              </Pressable>
              <Pressable onPress={() => handleDialerChange('phone')} style={[s.themeRow, { flexDirection: 'row' }]}>
                <MaterialCommunityIcons name="phone" size={22} color={theme.colors.onSurface} />
                <View style={{ flex: 1, marginHorizontal: 12 }}>
                  <Text variant="bodyLarge" style={{ color: theme.colors.onSurface, textAlign: isRTL ? 'right' : 'left' }}>
                    {t('phoneCalls.phoneDialer', isRTL ? 'חייגן הטלפון' : 'Phone dialer')}
                  </Text>
                  <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, textAlign: isRTL ? 'right' : 'left' }}>
                    {isRTL ? 'החייגן של המכשיר - השיחה רק מתועדת' : "The device's own dialer - the call is only logged"}
                  </Text>
                </View>
                <RadioButton value="phone" color={BRAND_COLOR} />
              </Pressable>
            </RadioButton.Group>
          </Dialog.Content>
        </Dialog>
      </Portal>
      {/* ── Default Screen Dialog ── */}
      <Portal>
        <Dialog visible={defaultScreenDialogVisible} onDismiss={() => setDefaultScreenDialogVisible(false)} style={{ borderRadius: 20, maxHeight: '80%' }}>
          <Dialog.Title>{t('settings.defaultScreen', isRTL ? 'מסך פתיחה' : 'Default screen')}</Dialog.Title>
          <Dialog.ScrollArea>
            <ScrollView>
              <RadioButton.Group value={currentDefaultScreen} onValueChange={handleDefaultScreenChange}>
                <Pressable onPress={() => handleDefaultScreenChange('')} style={[s.themeRow, { flexDirection: 'row' }]}>
                  <MaterialCommunityIcons name="autorenew" size={22} color={theme.colors.onSurface} />
                  <Text variant="bodyLarge" style={{ flex: 1, color: theme.colors.onSurface, marginHorizontal: 12, textAlign: isRTL ? 'right' : 'left' }}>
                    {t('settings.defaultScreenAuto', isRTL ? 'אוטומטי (מסך ראשון מורשה)' : 'Automatic (first allowed screen)')}
                  </Text>
                  <RadioButton value="" color={BRAND_COLOR} />
                </Pressable>
                {availableDefaultScreens.map((opt) => (
                  <Pressable key={opt.route} onPress={() => handleDefaultScreenChange(opt.route)} style={[s.themeRow, { flexDirection: 'row' }]}>
                    <MaterialCommunityIcons name={opt.icon as any} size={22} color={theme.colors.onSurface} />
                    <Text variant="bodyLarge" style={{ flex: 1, color: theme.colors.onSurface, marginHorizontal: 12, textAlign: isRTL ? 'right' : 'left' }}>
                      {t(opt.labelKey)}
                    </Text>
                    <RadioButton value={opt.route} color={BRAND_COLOR} />
                  </Pressable>
                ))}
              </RadioButton.Group>
            </ScrollView>
          </Dialog.ScrollArea>
        </Dialog>
      </Portal>

      {/* ── Clear Cache Confirmation Dialog ── */}
      <Portal>
        <Dialog visible={clearCacheDialogVisible} onDismiss={() => setClearCacheDialogVisible(false)} style={{ borderRadius: 20 }}>
          <Dialog.Icon icon="delete-sweep-outline" color="#E63946" size={40} />
          <Dialog.Title style={{ textAlign: 'center' }}>{t('settings.clearCacheTitle', 'ניקוי מטמון מדיה')}</Dialog.Title>
          <Dialog.Content>
            <Text variant="bodyMedium" style={{ textAlign: 'center', color: theme.colors.onSurfaceVariant }}>
              {t('settings.clearCacheMessage', 'פעולה זו תמחק את כל קבצי המדיה השמורים במכשיר. קבצים יורדו מחדש לפי הצורך.')}
            </Text>
          </Dialog.Content>
          <Dialog.Actions style={{ justifyContent: 'center', gap: 12 }}>
            <Button onPress={() => setClearCacheDialogVisible(false)} textColor={theme.colors.onSurfaceVariant}>
              {t('settings.cancel')}
            </Button>
            <Button onPress={handleClearCache} loading={clearingCache} textColor="#E63946" mode="contained" buttonColor="#E6394615">
              {t('settings.clearCache', 'נקה')}
            </Button>
          </Dialog.Actions>
        </Dialog>
      </Portal>

      {/* ── My mobile number (needed for calls through Gambot) ── */}
      <Portal>
        <Dialog visible={phoneDialogVisible} onDismiss={() => setPhoneDialogVisible(false)} style={{ borderRadius: 20 }}>
          <Dialog.Title>{isRTL ? 'המספר הנייד שלי' : 'My mobile number'}</Dialog.Title>
          <Dialog.Content>
            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, marginBottom: 12 }}>
              {isRTL
                ? 'המערכת מחייגת למספר הזה ואז מחברת אתכם ללקוח. המספר נשמר בשלוחה שלכם בהגדרות הטלפוניה.'
                : 'The system rings this number, then connects you to the customer. It is saved on your extension in the telephony settings.'}
            </Text>
            <TextInput
              mode="outlined"
              label={isRTL ? 'מספר נייד' : 'Mobile number'}
              value={phoneInput}
              onChangeText={setPhoneInput}
              keyboardType="phone-pad"
              placeholder="05X-XXXXXXX"
              autoFocus
            />
          </Dialog.Content>
          <Dialog.Actions>
            <Button onPress={() => setPhoneDialogVisible(false)} textColor={theme.colors.onSurfaceVariant}>
              {t('settings.cancel')}
            </Button>
            <Button onPress={handlePhoneDialogSave} loading={savingPhone} disabled={savingPhone}>
              {isRTL ? 'שמור' : 'Save'}
            </Button>
          </Dialog.Actions>
        </Dialog>
      </Portal>

      {/* ── Logout Confirmation Dialog ── */}
      <Portal>
        <Dialog visible={logoutDialogVisible} onDismiss={() => setLogoutDialogVisible(false)} style={{ borderRadius: 20 }}>
          <Dialog.Icon icon="logout" color="#E63946" size={40} />
          <Dialog.Title style={{ textAlign: 'center' }}>{t('settings.logoutConfirmTitle')}</Dialog.Title>
          <Dialog.Content>
            <Text variant="bodyMedium" style={{ textAlign: 'center', color: theme.colors.onSurfaceVariant }}>
              {t('settings.logoutConfirmMessage')}
            </Text>
          </Dialog.Content>
          <Dialog.Actions style={{ justifyContent: 'center', gap: 12 }}>
            <Button onPress={() => setLogoutDialogVisible(false)} textColor={theme.colors.onSurfaceVariant}>
              {t('settings.cancel')}
            </Button>
            <Button onPress={handleLogout} loading={loggingOut} textColor="#E63946" mode="contained" buttonColor="#E6394615">
              {t('settings.logout')}
            </Button>
          </Dialog.Actions>
        </Dialog>
      </Portal>
    </View>
  );
}

// ─── Section Header ───────────────────────────────────────────────────

function SectionHeader({ title, isRTL, themeColors }: { title: string; isRTL: boolean; themeColors: MD3Theme['colors'] }) {
  return (
    <Text
      variant="labelLarge"
      style={[s.sectionTitle, { color: themeColors.onSurfaceVariant, textAlign: isRTL ? 'right' : 'left' }]}
    >
      {title}
    </Text>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────

const s = StyleSheet.create({
  container: { flex: 1 },
  headerTitle: { color: '#FFF', fontWeight: '700', fontSize: 18 },
  scrollContent: { paddingBottom: 40 },
  sectionTitle: {
    fontWeight: '700',
    textTransform: 'uppercase',
    fontSize: 12,
    letterSpacing: 0.5,
    marginHorizontal: 20,
    marginTop: 24,
    marginBottom: 8,
  },
  section: { borderRadius: 16, marginHorizontal: 16, overflow: 'hidden' },
  divider: { marginHorizontal: 16 },
  accountCard: { alignItems: 'center', padding: 16 },
  accountInfo: { flex: 1, marginHorizontal: 12 },
  orgRow: { alignItems: 'center', marginTop: 4, gap: 2 },
  logoWrap: { alignItems: 'center', paddingBottom: 16 },
  companyLogo: { width: 120, height: 40 },
  logoutSection: { marginTop: 32, marginHorizontal: 16 },
  logoutBtn: { borderRadius: 14 },
  logoutBtnContent: { paddingVertical: 6 },
  langRow: { alignItems: 'center', paddingVertical: 8, gap: 8 },
  langFlag: { fontSize: 24 },
  themeRow: { alignItems: 'center', paddingVertical: 10, gap: 4 },
});
