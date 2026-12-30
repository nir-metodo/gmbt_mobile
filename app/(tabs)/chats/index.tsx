import React, {
  useState,
  useCallback,
  useEffect,
  useRef,
  useMemo,
} from 'react';
import {
  View,
  StyleSheet,
  Pressable,
  RefreshControl,
  Animated,
  ScrollView,
  ActivityIndicator,
  Alert,
  AppState,
  TextInput,
  InteractionManager,
  I18nManager,
} from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { Swipeable } from 'react-native-gesture-handler';
import {
  Text,
  Searchbar,
  Chip,
  FAB,
  Avatar,
  Divider,
  Menu,
  Portal,
  Modal,
  Button,
  IconButton,
  TextInput as PaperInput,
  HelperText,
} from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useRouter, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import OfflineBanner from '../../../components/OfflineBanner';
import { useChatStore } from '../../../stores/chatStore';
import { chatKeyNorm, channelOfKey, channelLabel, isChannelAllowed, type ChatChannel } from '../../../utils/channels';
import { useAuthStore } from '../../../stores/authStore';
import { useAppTheme } from '../../../hooks/useAppTheme';
import { useRTL } from '../../../hooks/useRTL';
import { useCustomersEnabled } from '../../../hooks/useCustomersEnabled';
import { getUserTags, splitTagsForRow, rowCompanyName } from '../../../utils/contactTags';
import { formatChatTime, getInitials, withAlpha } from '../../../utils/formatters';
import { getConversationWaiting, formatWaiting, resolveBusinessHours, MessageSlaConfig } from '../../../utils/messageSla';
import {
  getChatConversationStatus,
  conversationStatusLabel,
  conversationStatusColors,
  normalizeConversationStatus,
} from '../../../utils/conversationStatus';
import {
  WebViewFilters,
  normalizeWebFilters,
  hasWebFilterConstraints,
  buildWebFilterPredicate,
  decodeOverridesMap,
  encodeOverridesMap,
  toPersistableWebFilters,
  isBotOwnedChat,
} from '../../../utils/webViewFilters';
import WebSocketService from '../../../services/websocket';
import { getDataVisibility, hasPermission, getLandingRoute } from '../../../constants/permissions';
import { ENDPOINTS } from '../../../constants/api';
import { askWonDeal, isWonStage, type WonDeal } from '../../../utils/wonDeal';
import axiosInstance from '../../../services/api/axiosInstance';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { usersApi } from '../../../services/api/users';
import { contactsApi } from '../../../services/api/contacts';
import { chatsApi } from '../../../services/api/chats';
import { cleanPhoneNumber, DEFAULT_COUNTRY } from '../../../utils/phoneNumber';
import { effectiveChatNumberIds } from '../../../utils/wabaNumbers';
import type { Chat, WabaNumberInfo } from '../../../types';
import { rtlRow } from '../../../hooks/useRowDirection';
import { dyn } from '../../../utils/dynColor';
import { toast } from '../../../utils/toast';

// A typed query is treated as a phone number (rather than a name search) when it
// contains only digits and phone punctuation (spaces, dashes, parens, an optional
// leading "+") — and has at least 6 digits. Anything with letters is a name search.
function looksLikePhoneQuery(raw: string): boolean {
  const s = (raw || '').trim();
  if (!s) return false;
  if (!/^\+?[\d\s\-()]+$/.test(s)) return false;
  return s.replace(/\D/g, '').length >= 6;
}

// A normalized WhatsApp number is digits only, full international (no "+"),
// e.g. "972505278310". E.164 allows up to 15 digits.
function isValidNormalizedPhone(digits: string): boolean {
  return /^\d{10,15}$/.test(digits);
}

// Milliseconds of a chat's last activity. NaN-safe (an empty/invalid timestamp becomes 0 rather
// than NaN, which would make every comparison false and scramble the order).
function chatActivityMs(c: Chat): number {
  const t = new Date((c && c.lastMessageTime) || 0).getTime();
  return Number.isFinite(t) ? t : 0;
}

// ─────────────────────────────────────────────────────────────────────────────
// WABA template variable helpers (bulk send). Mirrors the web BulkSendMessageModal
// + the single-chat quick-send logic so bulk template sends auto-populate {{n}}
// variables from each recipient's contact/user/org fields (auto-mapping = the
// default), let the user fill any "open" (free-text) variables once for the whole
// batch, and preview the resolved message before sending.
// ─────────────────────────────────────────────────────────────────────────────

interface TemplateVarMap { index: number; entity: string; field: string; label?: string; }

// Build a full template variable-query entry matching the web SendTemplateMessage
// payload. Backend maps variables by `index` + `bodyVarIndex`; minimal entries cause
// unresolved {{n}} placeholders and Meta rejects the send. Keep identical across paths.
function buildBulkTemplateVarEntry(bodyVarIndex: number, value: string, queryIndex: number, label?: string) {
  return {
    index: queryIndex,
    bodyVarIndex,
    Variable: `dynamic_var${bodyVarIndex}`,
    variableLabel: label || `{{${bodyVarIndex}}}`,
    dataSource1: 'data_source1_HardCoded',
    dataSource2: '',
    conditionOperator: '',
    parameters_hardCoded_Text: value,
    field1: [],
    field2: [],
    table1: '',
    table2: '',
    retrieveFields: [],
  };
}

function parseTemplateVarMapping(json?: string): TemplateVarMap[] {
  try {
    const arr = JSON.parse(json || '[]');
    if (!Array.isArray(arr)) return [];
    return arr
      .map((m: any) => ({ index: Number(m.index), entity: m.entity || 'open', field: m.field || '', label: m.label || '' }))
      .filter((m: TemplateVarMap) => !Number.isNaN(m.index));
  } catch {
    return [];
  }
}

function getTemplateBodyText(tpl: any): string {
  const body = (tpl?.components || []).find((c: any) => c?.type === 'BODY');
  return body?.text || '';
}

function getTemplateVarIndices(tpl: any): number[] {
  const text = getTemplateBodyText(tpl);
  const matches = text.match(/\{\{(\d+)\}\}/g);
  if (!matches) return [];
  return [...new Set(matches.map((m: string) => parseInt(m.replace(/\{\{|\}\}/g, ''), 10)))].sort((a, b) => a - b);
}

// Resolve a single {{n}} value for one recipient from the auto-mapping. Handles the
// client-resolvable entities (contact / user / org); server-side entities
// (lead/case/quote…) can't be resolved per-recipient on the client in bulk, so they
// fall through to the manual value the user typed (or empty).
function resolveBulkTemplateVar(entity: string, field: string, chat: Chat | undefined, user: any): string {
  if (!entity || entity === 'open') return '';

  if (entity === 'contact') {
    const fullName = chat?.contactName || '';
    if (field === 'name' || field === 'fullName' || field === '') return fullName || (chat?.phoneNumber || '');
    if (field === 'firstName') return fullName.split(' ')[0] || '';
    if (field === 'lastName') return fullName.split(' ').slice(1).join(' ') || '';
    if (field === 'phone' || field === 'phoneNumber') return chat?.phoneNumber || '';
    if (field === 'email') return (chat as any)?.email || '';
    return (chat as any)?.[field] || '';
  }

  if (entity === 'user') {
    if (field === 'name' || field === 'displayName' || field === '') return user?.fullname || (user as any)?.name || user?.displayName || '';
    if (field === 'email') return (user as any)?.email || '';
    if (field === 'phone') return (user as any)?.phone || '';
    if (field === 'role') return (user as any)?.role || (user as any)?.SecurityRole || '';
    return '';
  }

  if (entity === 'org') {
    if (field === 'name' || field === '') return user?.organization || '';
    if (field === 'phone') return (user as any)?.orgPhone || '';
    if (field === 'email') return (user as any)?.orgEmail || '';
    if (field === 'website') return (user as any)?.orgWebsite || '';
    return '';
  }

  return '';
}

// Free template variables can be bound to a per-recipient field instead of typed text (like the web's variable mapping).
const BULK_VAR_SOURCES: { key: string; he: string; en: string; entity: string; field: string }[] = [
  { key: 'name', he: 'שם איש קשר', en: 'Contact name', entity: 'contact', field: 'name' },
  { key: 'firstName', he: 'שם פרטי', en: 'First name', entity: 'contact', field: 'firstName' },
  { key: 'phone', he: 'טלפון', en: 'Phone', entity: 'contact', field: 'phone' },
  { key: 'owner', he: 'שם הנציג (אני)', en: 'Agent (me)', entity: 'user', field: 'name' },
];

const BULK_STATUS_OPTIONS = ['Open', 'In Process', 'Closed'] as const;

// Quick-filter chips (same set + colours as the web sidebar). They toggle fields of the web-format
// `viewFilters`, so clear-all, "save as view" and the filtering itself all run through the existing paths.
const QUICK_STATUS_CHIPS = [
  { value: 'Open', labelKey: 'chats.open', fallback: 'פתוח', color: '#16a34a' },
  { value: 'In Process', labelKey: 'chats.inProcess', fallback: 'בטיפול', color: '#ca8a04' },
  { value: 'Closed', labelKey: 'chats.closed', fallback: 'סגור', color: '#64748b' },
] as const;

// "Not read by a human" (humanReviewed === false): a blue badge at the end of the chat row (the web shows the same mark), and the
// dot of its filter chip. One mark per row: the green unread count badge = unread (which already means nobody read it); the blue
// badge only shows on a chat that is already read. It is the green badge's twin - the same circle (styles.unreadBadge), in the
// very same spot - only blue and without a number (typically the bot answered last).
const HUMAN_UNREAD_BLUE = '#2563eb';

interface SavedView {
  id: string;
  Name: string;
  ViewData: { filters?: any; searchTerm?: string; advancedFilters?: any };
  IsPinned?: boolean;
  Visibility?: string;
  SharedWithUserIds?: string[];
  UserId?: string;
}

// First SHARED doc of a singleton org-config viewType (or the first doc) — same pick as the web.
const pickSharedDoc = (res: any): any => {
  const views = res?.data?.Data?.views || (Array.isArray(res?.data) ? res.data : []);
  return (views || []).find((v: any) => (v.Visibility || v.visibility) === 'shared') || views?.[0] || null;
};

// Built-in views mirror the web Sidebar exactly (same IDs + order): הכל / לטיפול / שלי /
// לא משויך / לא נקרא. The mobile app lets the user create, hide, reorder, or delete (own
// views only), and — for admins — persist the order org-wide ("שמור לארגון") like the web.
const BUILT_IN_VIEWS: { id: string; labelKey: string; fallback: string }[] = [
  { id: '__all__', labelKey: 'sidebar.allConversations', fallback: 'הכל' },
  { id: '__toHandle__', labelKey: 'sidebar.toHandle', fallback: 'לטיפול' },
  { id: '__mine__', labelKey: 'sidebar.myConversations', fallback: 'שלי' },
  { id: '__unassigned__', labelKey: 'sidebar.unassigned', fallback: 'לא משויך' },
  { id: '__unread__', labelKey: 'sidebar.unread', fallback: 'לא נקרא' },
];

type ViewTab = {
  id: string;
  label: string;
  kind: 'builtin' | 'saved';
  view?: SavedView;
  shared: boolean;
  deletable: boolean;
};

const ChatDivider = () => <Divider style={{ marginStart: 78 }} />;
const chatKeyExtractor = (item: Chat) => item.phoneNumber;

// Toggle chip for the quick filters (status / SLA / not-reviewed / internal) — the same look as the
// Paper filter chips beside it, plus an optional coloured dot and a count badge like the web.
// Marker language (same as the web): a CIRCLE is read-state (the blue "not read by a human" dot). The conversation status has NO marker:
// its word is simply written in its colour (colorLabel), like the status tag on a chat row.
const QuickFilterChip = React.memo(function QuickFilterChip({
  label,
  active,
  onPress,
  color,
  icon,
  dot,
  colorLabel,
  count,
  rowDirection,
  theme,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
  color: string;
  icon?: React.ComponentProps<typeof MaterialCommunityIcons>['name'];
  dot?: boolean;
  colorLabel?: boolean;
  count?: number;
  rowDirection: 'row' | 'row-reverse';
  theme: ReturnType<typeof useAppTheme>;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      style={[
        styles.quickChip,
        { flexDirection: rowDirection },
        active
          ? { backgroundColor: withAlpha(color, 0.14), borderColor: color }
          : { backgroundColor: theme.colors.surfaceVariant, borderColor: 'transparent' },
      ]}
    >
      {dot ? <View style={[styles.quickChipDot, { backgroundColor: color }]} /> : null}
      {icon ? <MaterialCommunityIcons name={icon} size={16} color={active ? color : theme.colors.onSurfaceVariant} /> : null}
      <Text style={[styles.filterChipText, active ? { color, fontWeight: '600' } : { color: colorLabel ? color : theme.colors.onSurfaceVariant }]}>
        {label}
      </Text>
      {count ? (
        <View style={[styles.quickChipBadge, { backgroundColor: color }]}>
          <Text style={styles.quickChipBadgeText}>{count > 99 ? '99+' : count}</Text>
        </View>
      ) : null}
    </Pressable>
  );
});

// Live chat-list feed (see the WebSocket effect in the screen): pushes that arrive within this window are applied together as ONE list update,
// and the re-read of the server list that a push can ask for (a conversation the list does not hold yet) happens at most once per this gap.
const LIVE_PUSH_BATCH_MS = 300;
const LIVE_RELOAD_MIN_GAP_MS = 20000;

export default function ChatsListScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const theme = useAppTheme();
  const { isRTL, flexDirection, textAlign } = useRTL();
  // The app forces NATIVE RTL (I18nManager.forceRTL), where a plain 'row' already flows right→left and
  // a horizontal ScrollView starts at the right edge. useRTL's 'row-reverse' on top of that flips the
  // tab/chip rows back to left→right, so the first tabs (הכל / לטיפול) ended up off-screen and the
  // visible order was reversed vs. the web. Use 'row' whenever the layout is already natively RTL.
  const scrollRowDirection = I18nManager.isRTL ? 'row' : flexDirection;
  const { t, i18n } = useTranslation();
  const lang = i18n.language as 'en' | 'he';

  const user = useAuthStore((s) => s.user);

  // Defense-in-depth: if the user has no chats permission, never show this screen
  // (handles deep links / push taps that bypass the hidden tab).
  const canViewChats = hasPermission(user?.Permissions, user?.SecurityRole, 'chats');
  useEffect(() => {
    if (user && !canViewChats) {
      router.replace(getLandingRoute(user.Permissions, user.SecurityRole) as any);
    }
  }, [user, canViewChats]);

  const chats = useChatStore((s) => s.chats);
  const isLoadingChats = useChatStore((s) => s.isLoadingChats);
  const storeSetSearchQuery = useChatStore((s) => s.setSearchQuery);
  const filter = useChatStore((s) => s.filter);
  const setFilter = useChatStore((s) => s.setFilter);
  const categoryFilter = useChatStore((s) => s.categoryFilter);
  const setCategoryFilter = useChatStore((s) => s.setCategoryFilter);
  const ownerFilter = useChatStore((s) => s.ownerFilter);
  const setOwnerFilter = useChatStore((s) => s.setOwnerFilter);
  const loadChats = useChatStore((s) => s.loadChats);
  const refreshRecentChats = useChatStore((s) => s.refreshRecentChats);
  const addOrUpdateChat = useChatStore((s) => s.addOrUpdateChat);
  const markAsUnread = useChatStore((s) => s.markAsUnread);

  // Multi-select / bulk actions (mirrors the web sidebar bulk toolbar).
  const swipeableRefs = useRef(new Map<string, Swipeable>()).current;
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedPhones, setSelectedPhones] = useState<string[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [showBulkOwnerModal, setShowBulkOwnerModal] = useState(false);
  const [showBulkStatusModal, setShowBulkStatusModal] = useState(false);
  const [bulkOwners, setBulkOwners] = useState<any[]>([]);
  const [loadingBulkOwners, setLoadingBulkOwners] = useState(false);
  // Bulk send message (free text OR approved template) + extra bulk actions (category, mark read).
  const [showBulkSendModal, setShowBulkSendModal] = useState(false);
  const [bulkSendMode, setBulkSendMode] = useState<'text' | 'template'>('text');
  const [bulkText, setBulkText] = useState('');
  const [bulkTemplates, setBulkTemplates] = useState<any[]>([]);
  const [bulkTemplateId, setBulkTemplateId] = useState('');
  const [loadingBulkTemplates, setLoadingBulkTemplates] = useState(false);
  // Manual values for "open" (free-text) template variables — applied to ALL recipients.
  // Auto-mapped variables (contact/user/org) resolve per-recipient at send time.
  const [bulkTemplateVarValues, setBulkTemplateVarValues] = useState<Record<number, string>>({});
  const [bulkSendProgress, setBulkSendProgress] = useState<{ done: number; total: number } | null>(null);
  // Free-text bulk: which selected chats are inside the 24h window (phone → open). Closed ones can't get free text.
  const [bulkWindow, setBulkWindow] = useState<Record<string, boolean>>({});
  const [bulkChecking, setBulkChecking] = useState(false);
  // Template bulk: search box + per-variable source for the free ("open") variables (name / phone / agent… or typed text).
  const [bulkTemplateSearch, setBulkTemplateSearch] = useState('');
  const [bulkVarSource, setBulkVarSource] = useState<Record<number, string>>({});
  const [showBulkCategoryModal, setShowBulkCategoryModal] = useState(false);
  const [bulkCategories, setBulkCategories] = useState<string[]>([]);
  const [showBulkMoreMenu, setShowBulkMoreMenu] = useState(false);

  // Per-row quick actions (swipe → "…") — mirrors the web sidebar right-click menu.
  const [rowActionChat, setRowActionChat] = useState<Chat | null>(null);
  const [rowActionKind, setRowActionKind] = useState<null | 'menu' | 'owner' | 'status' | 'category' | 'tags' | 'leadStage' | 'caseStage'>(null);
  const [rowActionBusy, setRowActionBusy] = useState(false);
  const [rowOwners, setRowOwners] = useState<any[]>([]);
  const [rowCategories, setRowCategories] = useState<string[]>([]);
  const [rowTagInput, setRowTagInput] = useState('');
  // Row lead-stage action: the contact's active lead (fetched on open) + a stage list fallback for
  // the rare case the list-level `leadStages` hasn't loaded yet.
  const [rowLead, setRowLead] = useState<any>(null);
  const [rowLeadStages, setRowLeadStages] = useState<any[]>([]);
  // Row case-stage ("שלב פנייה") action — same shape as the lead one above.
  const [rowCase, setRowCase] = useState<any>(null);
  const [rowCaseStages, setRowCaseStages] = useState<any[]>([]);
  // Bulk stage update (lead / case) for the multi-select toolbar: which picker is open.
  const [bulkStageKind, setBulkStageKind] = useState<null | 'lead' | 'case'>(null);

  const chatsDV = getDataVisibility(user?.DataVisibility, user?.SecurityRole, 'chats');
  const currentUserId = user?.uID || user?.userId || '';
  // Saved Views are keyed by the SAME identity the web uses. The web (Login.js) sets
  // userId = userCredential.Uid || uID and always calls GetUserViews/SaveUserView with
  // currentUser.userId, so views are stored under that UserId. Mobile's `userId` field
  // mirrors that exact value — so for VIEWS we must prefer `userId` over `uID`. Using
  // `uID` (as the rest of the chats code does) queries a different owner id whenever the
  // Firebase Auth UID differs from the Firestore-doc uID, which is why personal views
  // created on the web did not show up in the app.
  const viewsUserId = user?.userId || user?.uID || '';
  // Same admin test as the web Sidebar (case-insensitive, includes "System Admin").
  const userIsAdmin = ['admin', 'system admin'].includes(String(user?.SecurityRole || '').toLowerCase());

  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchInput), 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const [categoryMenuVisible, setCategoryMenuVisible] = useState(false);
  const [ownerMenuVisible, setOwnerMenuVisible] = useState(false);
  const [groupMenuVisible, setGroupMenuVisible] = useState(false);
  const [leadStageMenuVisible, setLeadStageMenuVisible] = useState(false);
  const [newChatVisible, setNewChatVisible] = useState(false);
  const [newChatPhone, setNewChatPhone] = useState('');

  // New-chat number handling: keep the input dual-purpose (search a contact by name
  // OR type a number). When the text looks like a phone number, normalize it to the
  // WhatsApp format (e.g. 972505278310) and validate before allowing "Start chat".
  const newChatIsPhoneMode = useMemo(() => looksLikePhoneQuery(newChatPhone), [newChatPhone]);
  const newChatNormalizedPhone = useMemo(
    () => (newChatIsPhoneMode ? cleanPhoneNumber(newChatPhone, DEFAULT_COUNTRY.dial) : ''),
    [newChatIsPhoneMode, newChatPhone]
  );
  const newChatPhoneValid = useMemo(
    () => newChatIsPhoneMode && isValidNormalizedPhone(newChatNormalizedPhone),
    [newChatIsPhoneMode, newChatNormalizedPhone]
  );

  const [refreshing, setRefreshing] = useState(false);
  const [searchVisible, setSearchVisible] = useState(false);
  const searchAnim = useRef(new Animated.Value(0)).current;
  const wsRef = useRef<WebSocketService | null>(null);
  const listRef = useRef<FlashList<any> | null>(null);

  // Row extras (same as the web sidebar): the contact's company, and the category + tags line. "+N" opens a row's remaining tags in place.
  const customersEnabled = useCustomersEnabled();
  const [expandedTagRows, setExpandedTagRows] = useState<Record<string, boolean>>({});
  const toggleTagRow = useCallback((phone: string) => setExpandedTagRows((m) => ({ ...m, [phone]: !m[phone] })), []);

  // The chat list is sorted newest-first, so "the top" is always the freshest conversations.
  // Snap back to the top whenever the screen regains focus or the app returns from background,
  // so the user never has to scroll up to find new chats after leaving and coming back.
  const scrollChatsToTop = useCallback((animated = false) => {
    try { listRef.current?.scrollToOffset({ offset: 0, animated }); } catch { /* list not ready */ }
  }, []);

  // Tracks the last SUCCESSFUL full chat-list resync so re-entering the app can refresh without
  // doing a heavy full read on every quick tab toggle. Only stamped on success (see below).
  const lastFullLoadRef = useRef(0);
  // Concurrency guard so mount + focus + foreground firing together don't launch several full
  // reads at once. Replaces the old "stamp at start" trick, which had a nasty side effect: a
  // FAILED load (e.g. auth token not ready yet on a cold start) still marked the list as "fresh",
  // so every later focus/foreground check skipped refreshing — leaving the user stuck on the
  // previous session's cached list until they pulled to refresh by hand (the reported bug).
  const fullLoadInFlightRef = useRef(false);

  // Full resync of the chat list (same fetch as pull-to-refresh). Shows the top refresh spinner
  // even when a stale list is already on screen, so the user gets a clear indication that the app
  // is fetching the current chats instead of silently sitting on old data.
  const fullLoadPromiseRef = useRef<Promise<void> | null>(null);
  const refreshChatsFull = useCallback(async (showIndicator = true) => {
    if (!user?.organization) return;
    // A full load is already running — don't double-fetch, but let the caller wait for THAT load: callers chain
    // "scroll to top" after this, and returning immediately made them scroll before the fresh rows had landed.
    if (fullLoadInFlightRef.current) { await fullLoadPromiseRef.current?.catch(() => {}); return; }
    fullLoadInFlightRef.current = true;
    if (showIndicator) setRefreshing(true);
    const run = (async () => {
      await loadChats(user.organization, currentUserId, chatsDV || 'all');
      // Stamp ONLY on success. A failed fetch leaves the clock stale so the next focus/foreground
      // retries automatically instead of trusting a load that never delivered fresh data.
      lastFullLoadRef.current = Date.now();
    })();
    fullLoadPromiseRef.current = run;
    try {
      await run;
    } finally {
      fullLoadInFlightRef.current = false;
      fullLoadPromiseRef.current = null;
      if (showIndicator) setRefreshing(false);
    }
  }, [user?.organization, loadChats, currentUserId, chatsDV]);

  // Cheap "catch me up" refresh for every entry into the tab/app: pulls only the most-recent
  // conversations and upserts them, so returning to the list always reflects the current state
  // without waiting on a manual pull-to-refresh — and without the heavy full-collection read.
  const refreshChatsIncremental = useCallback(() => {
    if (!user?.organization) return Promise.resolve();
    // Return the promise so callers can snap the list to the top AFTER the new rows land.
    return refreshRecentChats(user.organization, currentUserId, chatsDV || 'all');
  }, [user?.organization, refreshRecentChats, currentUserId, chatsDV]);

  // How long the full list may sit untouched before an entry triggers a fresh FULL resync.
  const FULL_RESYNC_STALE_MS = 30000;

  // Saved Views (view-only on mobile — created on the web)
  const [savedViews, setSavedViews] = useState<SavedView[]>([]);
  const [savedViewsLoaded, setSavedViewsLoaded] = useState(false);
  const [activeViewId, setActiveViewId] = useState<string>('__all__');
  // View management (per-org, local): manual order + hidden tabs, plus the settings sheet.
  // Mirrors the web Sidebar: tab order and hidden views are a purely client-side preference
  // (localStorage on the web → AsyncStorage here), keyed by organization. Only the saved-view
  // definitions themselves live on the server.
  const [showViewsSettings, setShowViewsSettings] = useState(false);
  const [viewOrder, setViewOrder] = useState<string[]>([]);
  const [hiddenViewIds, setHiddenViewIds] = useState<string[]>([]);
  const [viewPrefsLoaded, setViewPrefsLoaded] = useState(false);
  // Org-wide view configuration (set by an admin on the web / here) — mirrors the web Sidebar:
  //  • sidebarViewOrder (shared) → the default tab ORDER every user sees
  //  • sidebarOrgDefault         → the default LANDING tab (fallback: __all__, like web)
  // A user who reorders locally gets a PERSONAL override (hasPersonalOrder) that wins over the org
  // order until they reset it. Persisted org order can be saved by admins via "שמור לארגון".
  const [orgViewOrder, setOrgViewOrder] = useState<string[]>([]);
  const [orgViewOrderDocId, setOrgViewOrderDocId] = useState<string>('');
  const [orgDefaultViewId, setOrgDefaultViewId] = useState<string>('');
  const [hasPersonalOrder, setHasPersonalOrder] = useState(false);
  const [savingOrgOrder, setSavingOrgOrder] = useState(false);
  const [orgConfigLoaded, setOrgConfigLoaded] = useState(false);
  const orgDefaultAppliedRef = useRef(false);
  // Web-format filters of the active saved view / overridden built-in view (see utils/webViewFilters).
  // Applied on top of the simple chip filters so web-created views behave exactly like on the web.
  const [viewFilters, setViewFilters] = useState<WebViewFilters | null>(null);
  // Org-wide admin config from the web: overrides of the built-in views + org-hidden views
  // (each user can still re-show an org-hidden view just for themselves — kept per device).
  const [orgViewOverrides, setOrgViewOverrides] = useState<Record<string, any>>({});
  const [orgHiddenViewIds, setOrgHiddenViewIds] = useState<string[]>([]);
  const [orgViewShownForMe, setOrgViewShownForMe] = useState<string[]>([]);

  // Save-view modal (create a new view from the current filters)
  const [showSaveViewModal, setShowSaveViewModal] = useState(false);
  const [newViewName, setNewViewName] = useState('');
  const [saveViewVisibility, setSaveViewVisibility] = useState<'personal' | 'shared' | 'selected'>('personal');
  const [saveViewError, setSaveViewError] = useState('');
  const [savingView, setSavingView] = useState(false);
  // Doc ids of the singleton org-config docs (so admin edits UPDATE the doc instead of adding a new one).
  const [orgHiddenViewsDocId, setOrgHiddenViewsDocId] = useState('');
  const [orgDefaultViewDocId, setOrgDefaultViewDocId] = useState('');
  const [orgViewOverridesDocId, setOrgViewOverridesDocId] = useState('');
  // PERSONAL default landing view (device-local, like the web's localStorage sidebar_pinned_builtin_*).
  const [pinnedDefaultId, setPinnedDefaultId] = useState('');
  // Per-tab action sheet (long-press a tab / ⋮ in the manage sheet) + rename dialog.
  const [viewMenuTab, setViewMenuTab] = useState<ViewTab | null>(null);
  const [renameViewTarget, setRenameViewTarget] = useState<SavedView | null>(null);
  const [renameViewText, setRenameViewText] = useState('');

  // Advanced filters
  const [groupFilter, setGroupFilter] = useState<string[]>([]);
  const [leadStageFilter, setLeadStageFilter] = useState<string[]>([]);
  const [contactGroups, setContactGroups] = useState<string[]>([]);
  const [leadStages, setLeadStages] = useState<{ id: string; name: string; color?: string; isWon?: boolean }[]>([]);

  // WhatsApp number filter
  const [wabaNumbersList, setWabaNumbersList] = useState<WabaNumberInfo[]>([]);
  const [numberFilter, setNumberFilter] = useState<string>('');
  const [numberMenuVisible, setNumberMenuVisible] = useState(false);
  // Multi-channel chats: WhatsApp + (when switched on in Settings > Connections) Facebook / Instagram / website chatbot.
  const [channelFilter, setChannelFilter] = useState<'' | ChatChannel>('');
  const [channelMenuVisible, setChannelMenuVisible] = useState(false);
  const [orgChannels, setOrgChannels] = useState({ messenger: false, instagram: false, website: false });
  const [numberSearchQuery, setNumberSearchQuery] = useState('');

  // Time filter (סינון לפי זמן) — mirrors the web Sidebar "filter by time" section.
  // '' = off | 'active7' / 'active30' = last message within N days | 'inactive7' / 'inactive30'
  // = no activity for more than N days.
  const [activityFilter, setActivityFilter] = useState<string>('');
  const [activityMenuVisible, setActivityMenuVisible] = useState(false);

  // Case stage filter
  const [caseStages, setCaseStages] = useState<{ id: string; name: string; color?: string }[]>([]);
  const [caseStageFilter, setCaseStageFilter] = useState<string[]>([]);
  const [caseStageMenuVisible, setCaseStageMenuVisible] = useState(false);
  const [contactCaseMap, setContactCaseMap] = useState<Record<string, { stageName: string; stageColor: string; stageId: string }[]>>({});

  // Lead/case stage map for chat list badges
  const [contactLeadMap, setContactLeadMap] = useState<Record<string, { stageName: string; stageColor: string; stageId: string }>>({});

  // Chat (message-response) SLA config — powers the "waiting" warn/breach badge on the inbox rows.
  // Sourced from CaseSettings.sla.messageResponse + org working hours (business-hours-aware clock).
  const [messageSla, setMessageSla] = useState<MessageSlaConfig | null>(null);

  // Per-org AsyncStorage keys for the local view preferences (order + hidden tabs).
  const org = user?.organization || '';
  // Latest org (guards late responses of a previous org from overwriting the current one).
  const orgRef = useRef(org);
  orgRef.current = org;

  // Load saved views. Re-runnable (mount, tab focus, app foreground, pull-to-refresh) so views created /
  // edited / deleted on the web show up in the app without a reinstall or restart.
  const lastViewsFetchRef = useRef(0);
  const loadSavedViews = useCallback(async () => {
    if (!org) return;
    lastViewsFetchRef.current = Date.now();
    try {
      const res = await axiosInstance.post(ENDPOINTS.GET_USER_VIEWS, {
        organization: org,
        userId: viewsUserId,
        viewType: 'sidebar',
      });
      if (orgRef.current !== org) return;
      const data = res.data;
      if (data?.Success && data?.Data?.views) {
        setSavedViews(data.Data.views);
      } else if (Array.isArray(data)) {
        setSavedViews(data);
      }
    } catch { /* keep whatever we have */ }
    finally { if (orgRef.current === org) setSavedViewsLoaded(true); }
  }, [org, viewsUserId]);

  useEffect(() => {
    setSavedViewsLoaded(false);
    loadSavedViews();
  }, [loadSavedViews]);

  const viewOrderKey = `chats_view_order_${org}`;
  const hiddenViewsKey = `chats_hidden_views_${org}`;
  const personalOrderKey = `chats_view_order_personal_${org}`;
  const orgShownViewsKey = `chats_org_shown_views_${org}`;
  const pinnedDefaultKey = `chats_pinned_default_${org}`;

  // Restore the saved order / hidden set for this org. `viewPrefsLoaded` guards the persist
  // effects below so we don't overwrite storage with the empty initial state before load.
  useEffect(() => {
    if (!org) return;
    let cancelled = false;
    setViewPrefsLoaded(false);
    (async () => {
      try {
        const [orderRaw, hiddenRaw, personalRaw, shownRaw, pinnedRaw] = await Promise.all([
          AsyncStorage.getItem(viewOrderKey),
          AsyncStorage.getItem(hiddenViewsKey),
          AsyncStorage.getItem(personalOrderKey),
          AsyncStorage.getItem(orgShownViewsKey),
          AsyncStorage.getItem(pinnedDefaultKey),
        ]);
        if (cancelled) return;
        setPinnedDefaultId(pinnedRaw || '');
        setViewOrder(orderRaw ? JSON.parse(orderRaw) : []);
        setHiddenViewIds(hiddenRaw ? JSON.parse(hiddenRaw) : []);
        setHasPersonalOrder(personalRaw === 'true');
        setOrgViewShownForMe(shownRaw ? JSON.parse(shownRaw) : []);
      } catch {
        if (!cancelled) { setViewOrder([]); setHiddenViewIds([]); setHasPersonalOrder(false); }
      } finally {
        if (!cancelled) setViewPrefsLoaded(true);
      }
    })();
    return () => { cancelled = true; };
  }, [org]);

  // Load the org-wide view ORDER (shared) and DEFAULT landing view configured on the web, so the
  // app shows the organization's default views exactly as an admin defined them.
  // Re-runnable (mount / focus / foreground / pull-to-refresh) so admin changes made on the web
  // (order, default, overrides, org-hidden) reach the app without a restart.
  const loadOrgConfig = useCallback(async () => {
    if (!org) return;
    const uid = viewsUserId;
    const fetchDoc = (viewType: string) =>
      axiosInstance.post(ENDPOINTS.GET_USER_VIEWS, { organization: org, userId: uid, viewType })
        .then((res) => (orgRef.current === org ? { ok: true, doc: pickSharedDoc(res) } : { ok: false, doc: null }))
        .catch(() => ({ ok: false, doc: null }));
    const dataOf = (doc: any) => doc?.ViewData || doc?.viewData || {};
    // Org default view order (a single shared doc under viewType 'sidebarViewOrder').
    const pOrder = fetchDoc('sidebarViewOrder').then(({ ok, doc }) => {
      if (!ok) return;
      const order = dataOf(doc).order;
      setOrgViewOrder(Array.isArray(order) ? order : []);
      if (doc?.id) setOrgViewOrderDocId(doc.id);
    });
    // Org default landing view (an id of a built-in tab or a saved view; '' = none).
    const pDefault = fetchDoc('sidebarOrgDefault').then(({ ok, doc }) => {
      if (!ok) return;
      const def = dataOf(doc).defaultViewId;
      setOrgDefaultViewId(def ? String(def) : '');
      if (doc?.id) setOrgDefaultViewDocId(doc.id);
    });
    // Admin overrides of the built-in views (e.g. "שלי" = mine OR unassigned) — keys are encoded
    // ("builtin_mine") because Firestore rejects "__x__" field names; decode back to "__mine__".
    // A reset override is stored as null → falsy → "no override" (same as the web).
    const pOverrides = fetchDoc('sidebarBuiltInOverrides').then(({ ok, doc }) => {
      if (!ok) return;
      const overrides = dataOf(doc).overrides;
      setOrgViewOverrides(overrides && typeof overrides === 'object' ? decodeOverridesMap(overrides) : {});
      if (doc?.id) setOrgViewOverridesDocId(doc.id);
    });
    // Views the admin hid for the whole organization.
    const pHidden = fetchDoc('sidebarOrgHiddenViews').then(({ ok, doc }) => {
      if (!ok) return;
      const hidden = dataOf(doc).hiddenViews;
      setOrgHiddenViewIds(Array.isArray(hidden) ? hidden : []);
      if (doc?.id) setOrgHiddenViewsDocId(doc.id);
    });
    await Promise.allSettled([pOrder, pDefault, pOverrides, pHidden]);
    if (orgRef.current === org) setOrgConfigLoaded(true);
  }, [org, viewsUserId]);

  useEffect(() => {
    setOrgConfigLoaded(false);
    loadOrgConfig();
  }, [loadOrgConfig]);

  // Pulls my personal view prefs (order / hidden) from the server; assigned further below, once the
  // persist helpers exist.
  const pullPersonalPrefsRef = useRef<() => Promise<void>>(async () => {});

  // Refetch every view definition (personal + shared + org config). Throttled unless forced.
  const refreshViews = useCallback((force = false) => {
    if (!force && Date.now() - lastViewsFetchRef.current < 10000) return Promise.resolve();
    return Promise.allSettled([loadSavedViews(), loadOrgConfig(), pullPersonalPrefsRef.current()]);
  }, [loadSavedViews, loadOrgConfig]);

  // Always holds the latest fully-ordered tab id list (built-ins + saved). Lets moveViewTab /
  // saveOrgViewOrder reorder against the real displayed order without a forward reference.
  const orderedIdsRef = useRef<string[]>([]);

  const persistViewOrder = useCallback((next: string[]) => {
    setViewOrder(next);
    AsyncStorage.setItem(viewOrderKey, JSON.stringify(next)).catch(() => {});
  }, [viewOrderKey]);

  const markPersonalOrder = useCallback(() => {
    setHasPersonalOrder(true);
    AsyncStorage.setItem(personalOrderKey, 'true').catch(() => {});
  }, [personalOrderKey]);

  // Reset back to the organization's default order (drops the personal override).
  const resetToOrgViewOrder = useCallback(() => {
    setHasPersonalOrder(false);
    AsyncStorage.removeItem(personalOrderKey).catch(() => {});
  }, [personalOrderKey]);

  const persistHiddenViews = useCallback((next: string[]) => {
    setHiddenViewIds(next);
    AsyncStorage.setItem(hiddenViewsKey, JSON.stringify(next)).catch(() => {});
  }, [hiddenViewsKey]);

  // ── My view prefs (order / hidden tabs / "I reordered" flag) follow the USER, not the device ──
  // Stored as one personal UserViews doc ('sidebarPersonalPrefs', same as the web) so the order I set
  // on the web shows up here and vice versa. AsyncStorage stays as the fast local cache.
  const prefsDocIdRef = useRef('');
  const prefsSyncedRef = useRef('');
  const prefsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prefsChainRef = useRef<Promise<void>>(Promise.resolve());
  const [prefsReady, setPrefsReady] = useState(false);
  const serializePrefs = (order: string[], hidden: string[], personal: boolean) =>
    JSON.stringify({ order, hidden, personal: !!personal });

  const pullPersonalPrefs = useCallback(async () => {
    if (!org || !viewsUserId || !viewPrefsLoaded) return;
    if (prefsTimerRef.current) return; // unsaved local edits: don't overwrite them
    try {
      const res = await axiosInstance.post(ENDPOINTS.GET_USER_VIEWS, { organization: org, userId: viewsUserId, viewType: 'sidebarPersonalPrefs' });
      if (orgRef.current !== org) return;
      const views: any[] = res?.data?.Data?.views || [];
      const doc = views.find((v) => (v.UserId || v.userId) === viewsUserId);
      if (!doc) return;
      prefsDocIdRef.current = doc.id;
      const vd = doc.ViewData || doc.viewData || {};
      const order: string[] = Array.isArray(vd.order) ? vd.order : [];
      const hidden: string[] = Array.isArray(vd.hidden) ? vd.hidden : [];
      const personal = vd.personal === true;
      const ser = serializePrefs(order, hidden, personal);
      if (ser === prefsSyncedRef.current) return;
      prefsSyncedRef.current = ser; // set first so the push effect sees no diff
      persistViewOrder(order);
      persistHiddenViews(hidden);
      setHasPersonalOrder(personal);
      if (personal) AsyncStorage.setItem(personalOrderKey, 'true').catch(() => {});
      else AsyncStorage.removeItem(personalOrderKey).catch(() => {});
    } catch { /* keep local prefs */ }
  }, [org, viewsUserId, viewPrefsLoaded, persistViewOrder, persistHiddenViews, personalOrderKey]);
  pullPersonalPrefsRef.current = pullPersonalPrefs;

  // First pull per org (after the local cache is loaded), then allow pushing local edits.
  useEffect(() => {
    prefsDocIdRef.current = '';
    prefsSyncedRef.current = '';
    setPrefsReady(false);
    if (!org || !viewsUserId || !viewPrefsLoaded) return;
    let cancelled = false;
    pullPersonalPrefsRef.current().finally(() => { if (!cancelled) setPrefsReady(true); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [org, viewsUserId, viewPrefsLoaded]);

  // Push local changes (debounced, serialized so a doc is never created twice).
  useEffect(() => {
    if (!prefsReady || !org || !viewsUserId) return;
    const ser = serializePrefs(viewOrder, hiddenViewIds, hasPersonalOrder);
    if (ser === prefsSyncedRef.current) return;
    if (!prefsDocIdRef.current && viewOrder.length === 0 && hiddenViewIds.length === 0 && !hasPersonalOrder) return;
    if (prefsTimerRef.current) clearTimeout(prefsTimerRef.current);
    prefsTimerRef.current = setTimeout(() => {
      prefsTimerRef.current = null;
      prefsChainRef.current = prefsChainRef.current.then(async () => {
        try {
          const res = await axiosInstance.post(ENDPOINTS.SAVE_USER_VIEW, {
            organization: org,
            userId: viewsUserId,
            viewType: 'sidebarPersonalPrefs',
            name: 'personalPrefs',
            isPinned: false,
            viewData: { order: viewOrder, hidden: hiddenViewIds, personal: !!hasPersonalOrder },
            visibility: 'personal',
            ...(prefsDocIdRef.current ? { existingId: prefsDocIdRef.current } : {}),
          });
          if (res?.data?.Success && res.data?.Data?.id) {
            prefsDocIdRef.current = res.data.Data.id;
            prefsSyncedRef.current = ser;
          }
        } catch { /* retried on the next change */ }
      });
    }, 1500);
  }, [prefsReady, org, viewsUserId, viewOrder, hiddenViewIds, hasPersonalOrder]);

  // Swap a tab one slot up (-1) or down (+1). Mirrors the web ▲/▼ arrows. Reordering creates a
  // PERSONAL override that wins over the org default order until the user resets it. We reorder
  // against the currently displayed order (effective org/personal order + any extras), not the
  // raw personal cache, so the first drag behaves intuitively even on the org default order.
  const moveViewTab = useCallback((tabId: string, direction: -1 | 1) => {
    const base = (orderedIdsRef.current && orderedIdsRef.current.length)
      ? [...orderedIdsRef.current]
      : [...viewOrder];
    const idx = base.indexOf(tabId);
    if (idx === -1) return;
    const swap = idx + direction;
    if (swap < 0 || swap >= base.length) return;
    [base[idx], base[swap]] = [base[swap], base[idx]];
    persistViewOrder(base);
    markPersonalOrder();
  }, [viewOrder, persistViewOrder, markPersonalOrder]);

  // Admin: persist the current tab order org-wide ("שמור לארגון") — every user then sees this
  // order by default (unless they set a personal one). Uses the same UserViews doc as the web.
  const saveOrgViewOrder = useCallback(async () => {
    if (!user?.organization || !userIsAdmin) return;
    const order = (orderedIdsRef.current && orderedIdsRef.current.length)
      ? [...orderedIdsRef.current]
      : [...viewOrder];
    if (order.length === 0) return;
    setSavingOrgOrder(true);
    try {
      const res = await axiosInstance.post(ENDPOINTS.SAVE_USER_VIEW, {
        organization: user.organization,
        userId: viewsUserId,
        viewType: 'sidebarViewOrder',
        name: 'orgViewOrder',
        isPinned: true,
        viewData: { order },
        visibility: 'shared',
        ...(orgViewOrderDocId ? { existingId: orgViewOrderDocId } : {}),
      });
      if (res.data?.Data?.id) setOrgViewOrderDocId(res.data.Data.id);
      setOrgViewOrder(order);
      // The admin just defined the org order — drop their personal override so they see it too.
      resetToOrgViewOrder();
      toast('✅', isRTL ? 'סדר התצוגות נשמר לכל הארגון' : 'View order saved for the whole organization');
    } catch {
      toast(isRTL ? 'שגיאה' : 'Error', isRTL ? 'שמירת הסדר נכשלה' : 'Failed to save order');
    } finally {
      setSavingOrgOrder(false);
    }
  }, [user, userIsAdmin, viewOrder, orgViewOrderDocId, resetToOrgViewOrder, isRTL]);

  // Hide/show a tab. Built-in tabs and shared (organization) views can only be hidden, never
  // deleted — hiding is a local preference so it never affects other users.
  const toggleHideView = useCallback((viewId: string) => {
    // A view the admin hid org-wide is shown/hidden for ME via a per-device override (like the web's
    // orgViewShownForMe) — it never changes what other users see.
    if (orgHiddenViewIds.includes(viewId) && !hiddenViewIds.includes(viewId)) {
      setOrgViewShownForMe((prev) => {
        const next = prev.includes(viewId) ? prev.filter((id) => id !== viewId) : [...prev, viewId];
        AsyncStorage.setItem(orgShownViewsKey, JSON.stringify(next)).catch(() => {});
        return next;
      });
      return;
    }
    setHiddenViewIds((prev) => {
      const next = prev.includes(viewId) ? prev.filter((id) => id !== viewId) : [...prev, viewId];
      AsyncStorage.setItem(hiddenViewsKey, JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, [hiddenViewsKey, orgShownViewsKey, orgHiddenViewIds, hiddenViewIds]);

  // Load contact groups and lead stages.
  // Building the contact→lead-stage map pulls EVERY lead in the org and is only used for the small
  // stage badges on chat rows, so we defer it past the first interaction. This lets the chat list
  // paint and scroll immediately instead of blocking the JS thread on a large leads payload.
  useEffect(() => {
    if (!user?.organization) return;
    const task = InteractionManager.runAfterInteractions(() => {
    axiosInstance.post(ENDPOINTS.GET_ALL_KEYS, { organization: user.organization })
      .then((res) => {
        const raw = res.data;
        const keys = Array.isArray(raw) ? raw : raw?.Data || raw?.data || [];
        setContactGroups(keys.map((k: any) => typeof k === 'string' ? k : k.name || k.Name || '').filter(Boolean));
      }).catch(() => {});

    axiosInstance.post(ENDPOINTS.GET_PIPELINE_SETTINGS, { organization: user.organization })
      .then((res) => {
        const raw = res.data;
        const stages = raw?.stages || raw?.Data?.stages || raw?.pipelines?.[0]?.stages || [];
        const stageArr = Array.isArray(stages) ? stages : [];
        setLeadStages(stageArr.map((s: any) => ({ id: s.id || s.Id, name: s.name || s.Name || s.stageName, color: s.color, isWon: s.isWon })));

        // Build contact→lead stage map
        axiosInstance.post('/api/Webhooks/GetAllLeads', {
          organization: user.organization,
          userId: user.uID || user.userId,
          dataVisibility: chatsDV,
          compact: true, // badges only need a few fields - skip the heavy lead payload
        })
          .then((leadsRes) => {
            const leads = leadsRes.data?.Data || leadsRes.data?.data || leadsRes.data || [];
            if (!Array.isArray(leads)) return;
            const stageMap: Record<string, any> = {};
            stageArr.forEach((s: any) => { stageMap[s.id || s.Id] = s; });
            const map: Record<string, { stageName: string; stageColor: string; stageId: string }> = {};
            leads.forEach((lead: any) => {
              const phone = chatKeyNorm(lead.contactPhone || lead.phoneNumber || '');
              if (phone && lead.stageId) {
                const stageInfo = stageMap[lead.stageId];
                const name = stageInfo?.name || stageInfo?.Name || lead.stageName;
                if (!name) return;
                map[phone] = { stageName: name, stageColor: stageInfo?.color || '#7c3aed', stageId: lead.stageId };
              }
            });
            setContactLeadMap(map);
          }).catch(() => {});
      }).catch(() => {});
    });
    return () => task.cancel();
  }, [user?.organization]);

  // Load case stages and contact→case map.
  // Deferred like the lead-stage map above: it fetches up to 500 cases just to render the small case
  // badges, so it shouldn't compete with the first paint / scroll of the chat list.
  useEffect(() => {
    if (!user?.organization) return;
    const task = InteractionManager.runAfterInteractions(() => {
    axiosInstance.post(ENDPOINTS.GET_CASE_SETTINGS, { organization: user.organization })
      .then((res) => {
        const raw = res.data;
        // Chat (message-response) SLA config lives in CaseSettings.sla.messageResponse. Resolve its
        // business-hours clock against the org working hours so after-hours waiting doesn't breach.
        const mr = raw?.sla?.messageResponse;
        if (mr) {
          axiosInstance.post(ENDPOINTS.GET_WORKING_HOURS, { organization: user.organization })
            .then((whRes) => {
              const orgWH = whRes.data?.Data?.workingHours || whRes.data?.workingHours || null;
              const chatBh = mr.businessHours || raw?.sla?.businessHours;
              setMessageSla({ ...mr, businessHours: resolveBusinessHours(chatBh, orgWH) } as MessageSlaConfig);
            })
            .catch(() => setMessageSla({ ...mr, businessHours: resolveBusinessHours(mr.businessHours || raw?.sla?.businessHours, null) } as MessageSlaConfig));
        }
        const stages = raw?.stages || raw?.Data?.stages || raw?.pipelines?.[0]?.stages || [];
        const stageArr = Array.isArray(stages) ? stages : [];
        if (stageArr.length === 0) return;
        setCaseStages(stageArr.map((s: any) => ({ id: s.id || s.Id, name: s.name || s.Name || s.stageName, color: s.color })));

        const stageMap: Record<string, any> = {};
        stageArr.forEach((s: any) => { stageMap[s.id || s.Id] = s; });

        axiosInstance.post(ENDPOINTS.GET_CASES, { organization: user.organization, pageNumber: 1, pageSize: 500 })
          .then((casesRes) => {
            const cases = casesRes.data?.Data || casesRes.data?.data || casesRes.data || [];
            if (!Array.isArray(cases)) return;
            const map: Record<string, { stageName: string; stageColor: string; stageId: string }[]> = {};
            cases.forEach((c: any) => {
              const phone = chatKeyNorm(c.contactPhone || c.phoneNumber || '');
              if (phone && c.stageId) {
                const stageInfo = stageMap[c.stageId];
                const name = stageInfo?.name || stageInfo?.Name || c.stageName;
                if (!name) return;
                if (!map[phone]) map[phone] = [];
                if (!map[phone].some(e => e.stageId === c.stageId)) {
                  map[phone].push({ stageName: name, stageColor: stageInfo?.color || '#0891b2', stageId: c.stageId });
                }
              }
            });
            setContactCaseMap(map);
          }).catch(() => {});
      }).catch(() => {});
    });
    return () => task.cancel();
  }, [user?.organization]);

  // Which extra channels are switched on for the org. Gambot owner only for now (same gate as the web app, Meta App Review).
  const canUseMetaSocial = ((user as any)?.email || (user as any)?.Email || '').toLowerCase() === 'info@gambot.co.il';
  useEffect(() => {
    if (!canUseMetaSocial || !user?.organization) return;
    let cancelled = false;
    Promise.all([
      axiosInstance.get(ENDPOINTS.META_SOCIAL_CHANNELS, { params: { organization: user.organization } }).catch(() => null),
      axiosInstance.get(ENDPOINTS.WEBCHAT_CHANNELS, { params: { organization: user.organization } }).catch(() => null),
    ]).then(([r, w]) => {
      if (cancelled) return;
      const next = {
        messenger: !!(r?.data?.ok && r.data.messenger),
        instagram: !!(r?.data?.ok && r.data.instagram),
        website: !!(w?.data?.ok && w.data.website),
      };
      setOrgChannels(next);
      setChannelFilter((prev) => (prev && prev !== 'whatsapp' && !next[prev as 'messenger' | 'instagram' | 'website'] ? '' : prev));
    });
    return () => { cancelled = true; };
  }, [canUseMetaSocial, user?.organization]);

  // Channels this user can actually see = configured for the org AND permitted for the user (allowedChannels empty = all).
  const availableChannels = useMemo(() => {
    const list: ChatChannel[] = ['whatsapp'];
    if (orgChannels.messenger) list.push('messenger');
    if (orgChannels.instagram) list.push('instagram');
    if (orgChannels.website) list.push('website');
    return list.filter((ch) => isChannelAllowed(user?.allowedChannels, ch));
  }, [orgChannels, user?.allowedChannels]);

  // Fetch WhatsApp numbers for the organization
  useEffect(() => {
    if (!user?.organization) return;
    axiosInstance.get(ENDPOINTS.GET_WHATSAPP_NUMBERS, { params: { organization: user.organization } })
      .then((res) => {
        const nums: WabaNumberInfo[] = res.data?.Numbers || res.data?.numbers || [];
        if (Array.isArray(nums) && nums.length > 0) {
          setWabaNumbersList(nums);
        }
      }).catch(() => {});
  }, [user?.organization]);

  // Determine which numbers are available to this user
  const availableNumbers = useMemo(() => {
    const assigned = user?.assignedWhatsAppNumbers || [];
    if (assigned.length > 0) {
      return wabaNumbersList.filter((n) => {
        const id = n.PhoneNumberId || n.phoneNumberId || '';
        return assigned.includes(id);
      });
    }
    return wabaNumbersList;
  }, [wabaNumbersList, user?.assignedWhatsAppNumbers]);

  const loadSavedView = useCallback((view: SavedView, keepNumber = false) => {
    // A user action: the late org-default landing must never overwrite it afterwards.
    orgDefaultAppliedRef.current = true;
    const viewData = view.ViewData || (view as any).viewData || {};
    // The web saves filters as arrays / OR-buckets (owner[], category[], status[], alsoInclude…).
    // Feeding those into the single-value chip state left e.g. categoryFilter=[] (!== 'all') — a
    // permanently "active" filter that also matched nothing. Evaluate the view with the web's own
    // semantics instead and reset the simple chips.
    const webFilters = normalizeWebFilters(viewData.filters);
    setActiveViewId(view.id);
    setFilter('all');
    setCategoryFilter('all');
    setOwnerFilter('all');
    setGroupFilter([]);
    setLeadStageFilter([]);
    setCaseStageFilter([]);
    if (!keepNumber) setNumberFilter('');
    setActivityFilter('');
    setViewFilters(hasWebFilterConstraints(webFilters) ? webFilters : null);
    const term = viewData.searchTerm || '';
    setSearchInput(term);
    if (!term) setDebouncedSearch('');
  }, [setFilter, setCategoryFilter, setOwnerFilter]);

  const clearAllFilters = useCallback(() => {
    // A user action: the late org-default landing must never re-apply a view after this.
    orgDefaultAppliedRef.current = true;
    setViewFilters(null);
    setActiveViewId('__all__');
    setFilter('all');
    setCategoryFilter('all');
    setOwnerFilter('all');
    setGroupFilter([]);
    setLeadStageFilter([]);
    setCaseStageFilter([]);
    setNumberFilter('');
    setChannelFilter('');
    setActivityFilter('');
    setSearchInput('');
    setDebouncedSearch('');
    storeSetSearchQuery('');
  }, [setFilter, setCategoryFilter, setOwnerFilter, storeSetSearchQuery]);

  // Keep the ACTIVE view in sync with its (re)fetched definition: a saved view edited on the web
  // re-applies its new filters, one deleted on the web drops back to "הכל", and an admin override of
  // the active built-in tab updates live. ('__all__' is excluded so "clear filters" can't be undone.)
  useEffect(() => {
    if (!savedViewsLoaded || !activeViewId || activeViewId === '__all__') return;
    const toFilters = (raw: any) => {
      const f = normalizeWebFilters(raw);
      return hasWebFilterConstraints(f) ? f : null;
    };
    let next: WebViewFilters | null;
    if (activeViewId.startsWith('__')) {
      const ov = orgViewOverrides[activeViewId];
      if (!ov) return;
      next = toFilters(ov);
    } else {
      const v = savedViews.find((x) => x.id === activeViewId);
      if (!v) { clearAllFilters(); return; }
      next = toFilters((v.ViewData || (v as any).viewData || {}).filters);
    }
    setViewFilters((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
  }, [savedViews, savedViewsLoaded, orgViewOverrides, activeViewId, clearAllFilters]);

  // Bilingual inline strings (no i18n-file edits): vt('עברית', 'English').
  const vt = useCallback((he: string, en: string) => (lang === 'he' ? he : en), [lang]);

  // Ownership / permission rules — same as the web Sidebar (owner OR admin may edit / delete a view).
  const isViewOwner = useCallback((v: SavedView) => {
    const o = v.UserId || (v as any).userId || '';
    return !!o && (o === viewsUserId || o === currentUserId);
  }, [viewsUserId, currentUserId]);
  const canManageView = useCallback((v?: SavedView | null) => !!v && (isViewOwner(v) || userIsAdmin), [isViewOwner, userIsAdmin]);

  // A view name must be unique (case-insensitive) among the saved views; `excludeId` lets a view keep its own.
  const isDuplicateViewName = useCallback((name: string, excludeId?: string) => {
    const n = name.trim().toLowerCase();
    return !!n && savedViews.some((v) => v.id !== excludeId && (v.Name || (v as any).name || '').trim().toLowerCase() === n);
  }, [savedViews]);
  const duplicateViewMsg = vt('כבר קיימת תצוגה בשם הזה — בחר שם אחר', 'A view with this name already exists — choose another name');

  // The COMPLETE current filter set (active view / overridden built-in + the simple chips), emitted in
  // exactly the key set the web's normalizeFilters() produces — so what is saved here is what the web
  // reads. Mobile-only `activityFilter` is translated to the web's activeWithinDays / inactiveDays.
  const buildCurrentFilters = useCallback((): Record<string, any> => {
    const ownerId = ownerFilter !== 'all' ? ownerFilter : '';
    const base = viewFilters || normalizeWebFilters({});
    return toPersistableWebFilters(normalizeWebFilters({
      ...base,
      myConversations: base.myConversations || filter === 'myChats' || filter === 'toHandle',
      alsoInclude: filter === 'toHandle' ? ['unassigned', 'botOwned'] : base.alsoInclude,
      unassigned: base.unassigned,
      unread: base.unread || filter === 'unread',
      category: categoryFilter !== 'all' ? [categoryFilter] : base.category,
      // Same token the web's built-in "לא הוקצתה" tab uses.
      owner: ownerId ? [ownerId] : filter === 'unassigned' ? ['__unassigned__'] : base.owner,
      contactGroup: groupFilter.length ? groupFilter : base.contactGroup,
      leadStage: leadStageFilter.length ? leadStageFilter : base.leadStage,
      caseStage: caseStageFilter.length ? caseStageFilter : base.caseStage,
      activityFilter: activityFilter || base.activityFilter,
    }));
  }, [chats, viewFilters, filter, categoryFilter, ownerFilter, groupFilter, leadStageFilter, caseStageFilter, activityFilter]);

  // Raw SaveUserView call (web contract: organization/userId/viewType/name/isPinned/viewData/visibility/
  // sharedWithUserIds/existingId). Throws on failure so callers can surface it instead of failing silently.
  const postSaveView = useCallback(async (payload: Record<string, any>): Promise<string | undefined> => {
    const res = await axiosInstance.post(ENDPOINTS.SAVE_USER_VIEW, { organization: org, ...payload });
    if (!res.data?.Success) throw new Error(res.data?.Message || 'save failed');
    return res.data?.Data?.id as string | undefined;
  }, [org]);

  const showViewError = useCallback((msg: string) => {
    toast(vt('שגיאה', 'Error'), msg);
  }, [vt]);

  // The active saved view (if any) and whether this user may edit it → the "+" modal then offers
  // "update this view" next to "save as new", like the web's save-view modal.
  const activeSavedView = useMemo(
    () => (activeViewId ? savedViews.find((v) => v.id === activeViewId) : undefined),
    [savedViews, activeViewId],
  );
  const editableActiveView = canManageView(activeSavedView) ? activeSavedView : undefined;

  const openSaveViewModal = useCallback(() => {
    setSaveViewError('');
    if (editableActiveView) {
      setNewViewName(editableActiveView.Name || '');
      const vis = editableActiveView.Visibility || (editableActiveView as any).visibility || 'personal';
      setSaveViewVisibility(vis === 'shared' || vis === 'selected' ? vis : 'personal');
    } else {
      setNewViewName('');
      setSaveViewVisibility('personal');
    }
    setShowSaveViewModal(true);
  }, [editableActiveView]);

  const closeSaveViewModal = useCallback(() => {
    setShowSaveViewModal(false);
    setNewViewName('');
    setSaveViewVisibility('personal');
    setSaveViewError('');
  }, []);

  // Create a NEW saved view from the current filters (+ search text), in the web's shape.
  const saveCurrentView = useCallback(async () => {
    const name = newViewName.trim();
    if (!name || !org || savingView) return;
    if (isDuplicateViewName(name)) { setSaveViewError(duplicateViewMsg); return; }
    setSavingView(true);
    setSaveViewError('');
    try {
      let visibility: string = userIsAdmin ? saveViewVisibility : 'personal';
      // "selected users" audience can only be copied from the view being edited (no user picker on mobile).
      let sharedWithUserIds: string[] = [];
      if (visibility === 'selected') {
        sharedWithUserIds = Array.isArray(activeSavedView?.SharedWithUserIds) ? activeSavedView!.SharedWithUserIds! : [];
        if (sharedWithUserIds.length === 0) visibility = 'personal';
      }
      const viewData = {
        filters: buildCurrentFilters(),
        searchTerm: searchInput,
        // Mobile has no advanced-filter builder; send the web's empty default so the shape is complete.
        advancedFilters: { filters: [], logic: 'AND' },
      };
      const id = await postSaveView({
        userId: viewsUserId,
        viewType: 'sidebar',
        name,
        isPinned: false,
        viewData,
        visibility,
        sharedWithUserIds,
      });
      if (id) {
        const newView: SavedView = {
          id, Name: name, ViewData: viewData, IsPinned: false, Visibility: visibility,
          SharedWithUserIds: sharedWithUserIds, UserId: viewsUserId,
        };
        setSavedViews((prev) => [...prev, newView]);
        // Highlight the new tab and fold the chips into it (number filter isn't part of a view → keep).
        loadSavedView(newView, true);
      } else {
        loadSavedViews();
      }
      closeSaveViewModal();
    } catch {
      setSaveViewError(vt('השמירה נכשלה, נסה שוב', 'Saving failed, please try again'));
    } finally {
      setSavingView(false);
    }
  }, [newViewName, org, savingView, isDuplicateViewName, duplicateViewMsg, userIsAdmin, saveViewVisibility, activeSavedView,
      buildCurrentFilters, searchInput, postSaveView, viewsUserId, loadSavedView, loadSavedViews, closeSaveViewModal, vt]);

  // Persist an edit to an EXISTING view. The backend OVERWRITES UserId / IsPinned / Visibility with
  // whatever is sent (defaults: personal, unpinned), so we always resend the view's current values:
  // the owner's UserId (an admin editing someone else's view must not take ownership), its pin flag,
  // visibility and audience, and its full ViewData (incl. web-only advancedFilters).
  const persistViewEdit = useCallback(async (
    view: SavedView,
    patch: { name?: string; viewData?: any; visibility?: string; sharedWithUserIds?: string[] },
  ): Promise<SavedView> => {
    const name = patch.name ?? view.Name;
    const viewData = patch.viewData ?? view.ViewData ?? { filters: {}, searchTerm: '', advancedFilters: { filters: [], logic: 'AND' } };
    const visibility = patch.visibility ?? (view.Visibility || (view as any).visibility || 'personal');
    const sharedWithUserIds = visibility === 'selected'
      ? (patch.sharedWithUserIds ?? (Array.isArray(view.SharedWithUserIds) ? view.SharedWithUserIds : []))
      : [];
    await postSaveView({
      userId: view.UserId || (view as any).userId || viewsUserId,
      viewType: 'sidebar',
      name,
      isPinned: view.IsPinned || false,
      viewData,
      visibility,
      sharedWithUserIds,
      existingId: view.id,
    });
    const updated: SavedView = { ...view, Name: name, ViewData: viewData, Visibility: visibility, SharedWithUserIds: sharedWithUserIds };
    setSavedViews((prev) => prev.map((v) => (v.id === view.id ? updated : v)));
    return updated;
  }, [postSaveView, viewsUserId]);

  // Overwrite a view's filters (+ search) with what's currently on screen; keeps web-only advancedFilters.
  const currentViewDataFor = useCallback((view: SavedView) => ({
    ...(view.ViewData || {}),
    filters: buildCurrentFilters(),
    searchTerm: searchInput,
    advancedFilters: view.ViewData?.advancedFilters ?? { filters: [], logic: 'AND' },
  }), [buildCurrentFilters, searchInput]);

  // Save modal → "עדכן תצוגה": rename / change audience / replace filters of the active view.
  const updateActiveView = useCallback(async () => {
    const view = editableActiveView;
    const name = newViewName.trim();
    if (!view || !name || savingView) return;
    if (isDuplicateViewName(name, view.id)) { setSaveViewError(duplicateViewMsg); return; }
    setSavingView(true);
    setSaveViewError('');
    try {
      const updated = await persistViewEdit(view, {
        name,
        viewData: currentViewDataFor(view),
        // Only admins change the audience (web rule); everyone else keeps the view's current one.
        ...(userIsAdmin ? { visibility: saveViewVisibility } : {}),
      });
      loadSavedView(updated, true);
      closeSaveViewModal();
    } catch {
      setSaveViewError(vt('העדכון נכשל, נסה שוב', 'Update failed, please try again'));
    } finally {
      setSavingView(false);
    }
  }, [editableActiveView, newViewName, savingView, isDuplicateViewName, duplicateViewMsg, persistViewEdit, currentViewDataFor,
      userIsAdmin, saveViewVisibility, loadSavedView, closeSaveViewModal, vt]);

  // Tab menu → "עדכן תצוגה": replace this view's filters with the current ones.
  const updateViewWithCurrent = useCallback(async (view: SavedView) => {
    try {
      const updated = await persistViewEdit(view, { viewData: currentViewDataFor(view) });
      loadSavedView(updated, true);
    } catch {
      showViewError(vt('עדכון התצוגה נכשל', 'Failed to update the view'));
    }
  }, [persistViewEdit, currentViewDataFor, loadSavedView, showViewError, vt]);

  const openRenameView = useCallback((view: SavedView) => {
    setRenameViewTarget(view);
    setRenameViewText(view.Name || '');
  }, []);

  const submitRenameView = useCallback(async () => {
    const view = renameViewTarget;
    const name = renameViewText.trim();
    if (!view || !name || name === view.Name) { setRenameViewTarget(null); return; }
    if (isDuplicateViewName(name, view.id)) { showViewError(duplicateViewMsg); return; }
    try {
      await persistViewEdit(view, { name });
      setRenameViewTarget(null);
    } catch {
      showViewError(vt('שינוי השם נכשל', 'Failed to rename the view'));
    }
  }, [renameViewTarget, renameViewText, isDuplicateViewName, duplicateViewMsg, persistViewEdit, showViewError, vt]);

  // Admin: flip an existing view between "only me" and "everyone" (web: audience editor).
  const toggleViewShared = useCallback(async (view: SavedView) => {
    const vis = view.Visibility || (view as any).visibility || 'personal';
    try {
      await persistViewEdit(view, { visibility: vis === 'personal' ? 'shared' : 'personal' });
    } catch {
      showViewError(vt('עדכון ההרשאות נכשל', 'Failed to update the view access'));
    }
  }, [persistViewEdit, showViewError, vt]);

  // Delete (owner or admin — same as the web) after confirmation.
  const deleteSavedView = useCallback((viewId: string) => {
    if (!org) return;
    const view = savedViews.find((v) => v.id === viewId);
    if (!canManageView(view)) return;
    Alert.alert(view?.Name || '', vt('למחוק תצוגה זו?', 'Delete this view?'), [
      { text: vt('ביטול', 'Cancel'), style: 'cancel' },
      {
        text: vt('מחק', 'Delete'),
        style: 'destructive',
        onPress: async () => {
          try {
            const res = await axiosInstance.post(ENDPOINTS.DELETE_USER_VIEW, { organization: org, viewId });
            if (res.data?.Success === false) throw new Error('delete failed');
            setSavedViews((prev) => prev.filter((v) => v.id !== viewId));
            if (activeViewId === viewId) clearAllFilters();
            if (pinnedDefaultId === viewId) {
              setPinnedDefaultId('');
              AsyncStorage.removeItem(pinnedDefaultKey).catch(() => {});
            }
          } catch {
            showViewError(vt('מחיקת התצוגה נכשלה', 'Failed to delete the view'));
          }
        },
      },
    ]);
  }, [org, savedViews, canManageView, vt, activeViewId, clearAllFilters, pinnedDefaultId, pinnedDefaultKey, showViewError]);

  // Personal default landing tab (device-local — the web keeps this in localStorage too).
  const togglePinnedDefault = useCallback((tabId: string) => {
    setPinnedDefaultId((prev) => {
      const next = prev === tabId ? '' : tabId;
      AsyncStorage.setItem(pinnedDefaultKey, next).catch(() => {});
      return next;
    });
  }, [pinnedDefaultKey]);

  // ── Admin: org-wide config docs (same shared UserViews docs the web writes) ──
  const saveOrgDoc = useCallback(async (viewType: string, name: string, viewData: any, existingId: string) => {
    const res = await axiosInstance.post(ENDPOINTS.SAVE_USER_VIEW, {
      organization: org,
      userId: viewsUserId,
      viewType,
      name,
      isPinned: true,
      viewData,
      visibility: 'shared',
      ...(existingId ? { existingId } : {}),
    });
    if (!res.data?.Success) throw new Error('save failed');
    return (res.data?.Data?.id as string | undefined) || existingId;
  }, [org, viewsUserId]);

  // Hide / unhide a tab for the WHOLE organization.
  const toggleOrgHiddenView = useCallback(async (viewId: string) => {
    if (!userIsAdmin) return;
    const prev = orgHiddenViewIds;
    const next = prev.includes(viewId) ? prev.filter((id) => id !== viewId) : [...prev, viewId];
    setOrgHiddenViewIds(next);
    try {
      const id = await saveOrgDoc('sidebarOrgHiddenViews', 'orgHiddenViews', { hiddenViews: next }, orgHiddenViewsDocId);
      if (id) setOrgHiddenViewsDocId(id);
    } catch {
      setOrgHiddenViewIds(prev);
      showViewError(vt('השמירה לארגון נכשלה', 'Failed to save for the organization'));
    }
  }, [userIsAdmin, orgHiddenViewIds, saveOrgDoc, orgHiddenViewsDocId, showViewError, vt]);

  // Make a tab (built-in or saved) the default landing view for EVERYONE (or clear it).
  const toggleOrgDefaultView = useCallback(async (tabId: string) => {
    if (!userIsAdmin) return;
    const prev = orgDefaultViewId;
    const next = prev === tabId ? '' : tabId;
    setOrgDefaultViewId(next);
    try {
      const id = await saveOrgDoc('sidebarOrgDefault', 'orgDefaultView', { defaultViewId: next }, orgDefaultViewDocId);
      if (id) setOrgDefaultViewDocId(id);
    } catch {
      setOrgDefaultViewId(prev);
      showViewError(vt('השמירה לארגון נכשלה', 'Failed to save for the organization'));
    }
  }, [userIsAdmin, orgDefaultViewId, saveOrgDoc, orgDefaultViewDocId, showViewError, vt]);

  // Make the current filters THE definition of a built-in tab for the whole org (or reset it → null,
  // which every reader treats as "no override"; null rather than delete because the backend MergeAlls).
  const saveBuiltInOverride = useCallback(async (builtInId: string, filters: Record<string, any> | null) => {
    if (!userIsAdmin) return;
    const prev = orgViewOverrides;
    const next: Record<string, any> = { ...prev, [builtInId]: filters === null ? null : toPersistableWebFilters(normalizeWebFilters(filters)) };
    setOrgViewOverrides(next);
    try {
      const id = await saveOrgDoc('sidebarBuiltInOverrides', 'orgBuiltInOverrides', { overrides: encodeOverridesMap(next) }, orgViewOverridesDocId);
      if (id) setOrgViewOverridesDocId(id);
    } catch {
      setOrgViewOverrides(prev);
      showViewError(vt('השמירה לארגון נכשלה', 'Failed to save for the organization'));
    }
  }, [userIsAdmin, orgViewOverrides, saveOrgDoc, orgViewOverridesDocId, showViewError, vt]);

  // The full tab set (built-in + the saved views this user is allowed to see), before ordering
  // or hiding. Shared views are visible to everyone; personal views only to their owner.
  const allViewTabs = useMemo<ViewTab[]>(() => {
    const builtins: ViewTab[] = BUILT_IN_VIEWS.map((b) => ({
      id: b.id,
      label: t(b.labelKey, b.fallback),
      kind: 'builtin',
      shared: false,
      deletable: false,
    }));
    const saved: ViewTab[] = savedViews
      .filter((v) => {
        const vis = v.Visibility || (v as any).visibility || 'personal';
        // 'selected' views are already scoped server-side to their audience (GetUserViews).
        if (vis === 'shared' || vis === 'selected') return true;
        return isViewOwner(v);
      })
      .map((v) => {
        const shared = ['shared', 'selected'].includes(v.Visibility || (v as any).visibility || 'personal');
        return {
          id: v.id,
          label: v.Name,
          kind: 'saved' as const,
          view: v,
          shared,
          // Same rule as the web: the view's owner OR an admin may delete it.
          deletable: canManageView(v),
        };
      });
    return [...builtins, ...saved];
  }, [savedViews, isViewOwner, canManageView, t]);

  // Once prefs are loaded, append any tab IDs that aren't in the persisted order yet (newly
  // created views, or first run). We never remove IDs — a view that disappears just drops out
  // of the render map below, but its slot is remembered if it ever comes back.
  useEffect(() => {
    if (!viewPrefsLoaded || !org) return;
    const known = new Set(viewOrder);
    const missing = allViewTabs.map((tb) => tb.id).filter((id) => !known.has(id));
    if (missing.length > 0) persistViewOrder([...viewOrder, ...missing]);
  }, [viewPrefsLoaded, org, allViewTabs, viewOrder, persistViewOrder]);

  // Effective order precedence (mirrors the web Sidebar): a PERSONAL reorder wins, else the
  // org-wide default order, else the natural (built-in + appended) order.
  const effectiveOrder = useMemo<string[]>(() => {
    if (hasPersonalOrder && viewOrder.length) return viewOrder;
    if (orgViewOrder.length) return orgViewOrder;
    return viewOrder;
  }, [hasPersonalOrder, viewOrder, orgViewOrder]);

  // Ordered tabs for the settings sheet (includes hidden ones so they can be restored)...
  const orderedViewTabs = useMemo<ViewTab[]>(() => {
    if (effectiveOrder.length === 0) return allViewTabs;
    const byId = new Map(allViewTabs.map((tb) => [tb.id, tb]));
    const ordered = effectiveOrder.map((id) => byId.get(id)).filter(Boolean) as ViewTab[];
    const known = new Set(effectiveOrder);
    const extras = allViewTabs.filter((tb) => !known.has(tb.id));
    return [...ordered, ...extras];
  }, [allViewTabs, effectiveOrder]);

  // Keep the ref in sync so moveViewTab / saveOrgViewOrder reorder against the real displayed order.
  useEffect(() => {
    orderedIdsRef.current = orderedViewTabs.map((tb) => tb.id);
  }, [orderedViewTabs]);

  // ...and the subset actually shown as tabs above the list (hidden tabs removed).
  // A view is hidden when the user hid it, or the admin hid it org-wide and the user hasn't
  // chosen to show it for themselves (same rule as the web's isViewHidden).
  const isViewHidden = useCallback(
    (id: string) =>
      hiddenViewIds.includes(id) || (orgHiddenViewIds.includes(id) && !orgViewShownForMe.includes(id)),
    [hiddenViewIds, orgHiddenViewIds, orgViewShownForMe],
  );
  const visibleViewTabs = useMemo<ViewTab[]>(
    () => orderedViewTabs.filter((tb) => !isViewHidden(tb.id)),
    [orderedViewTabs, isViewHidden],
  );

  // Apply the organization's DEFAULT landing view once, after views + org config have loaded —
  // mirrors the web precedence: org default → pinned saved view → __all__. We only do this on first
  // load (guarded by a ref) so it never fights the user's own tab selection afterwards.
  useEffect(() => {
    if (!viewPrefsLoaded || !orgConfigLoaded || !savedViewsLoaded || orgDefaultAppliedRef.current) return;
    // Same precedence as the web Sidebar: MY personal default → org default (built-in or saved) →
    // legacy "IsPinned" saved view → "הכל". An id that no longer exists is skipped (like the web); a
    // default is honored even if its tab is hidden for me (the web applies it regardless).
    const pinnedSaved = savedViews.find((v) => v.IsPinned === true);
    const target = [pinnedDefaultId, orgDefaultViewId, pinnedSaved?.id]
      .filter(Boolean)
      .map((id) => allViewTabs.find((tb) => tb.id === id))
      .find(Boolean);
    orgDefaultAppliedRef.current = true;
    if (target && (target.id !== '__all__' || orgViewOverrides['__all__'])) applyViewTab(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewPrefsLoaded, orgConfigLoaded, savedViewsLoaded, pinnedDefaultId, orgDefaultViewId, allViewTabs, savedViews]);

  // Apply a tab by its id (built-in tabs map to a store filter; saved views restore their filters).
  const applyViewTab = useCallback((tab: ViewTab) => {
    if (tab.kind === 'saved' && tab.view) { loadSavedView(tab.view); return; }
    // Start from a clean slate (also marks the org-default landing as consumed), like the web.
    clearAllFilters();
    // (An admin override applies to EVERY built-in tab — including "הכל" — like the web's BUILT_IN_OV.)
    // Built-in view the admin customized on the web → apply the org-wide override (for everyone).
    const override = orgViewOverrides[tab.id];
    if (override) {
      const f = normalizeWebFilters(override);
      setActiveViewId(tab.id);
      setViewFilters(hasWebFilterConstraints(f) ? f : null);
      return;
    }
    switch (tab.id) {
      case '__toHandle__': setActiveViewId('__toHandle__'); setFilter('toHandle'); break;
      case '__mine__': setActiveViewId('__mine__'); setFilter('myChats'); break;
      case '__unassigned__': setActiveViewId('__unassigned__'); setFilter('unassigned'); break;
      case '__unread__': setActiveViewId('__unread__'); setFilter('unread'); break;
      default: break; // '__all__' → the clean slate above
    }
  }, [loadSavedView, clearAllFilters, setFilter, orgViewOverrides]);

  useEffect(() => {
    if (user?.organization) {
      // Full load on mount. When the list is empty (true cold start) the empty-state spinner
      // covers it; when a cached list from the previous session is ALREADY on screen, show the
      // top refresh spinner so the user gets a clear "fetching the current chats" cue instead of
      // silently staring at yesterday's snapshot.
      const hasStaleCache = useChatStore.getState().chats.length > 0;
      refreshChatsFull(hasStaleCache);
    }
  }, [user?.organization, chatsDV, currentUserId]);

  // Polling fallback: catch messages missed by WebSocket. This used to re-read the ENTIRE
  // contacts collection (pageSize 9999) every 60s regardless of whether the app was even in the
  // foreground — the single biggest Firestore read amplifier in the product. Now we (1) only poll
  // while the app is actually active, (2) poll less often, and (3) do a cheap incremental refresh
  // of just the most-recent conversations instead of the whole collection.
  useEffect(() => {
    if (!user?.organization) return;
    const interval = setInterval(() => {
      if (AppState.currentState !== 'active') return;
      refreshRecentChats(user.organization, currentUserId, chatsDV || 'all');
    }, 120000);
    return () => clearInterval(interval);
  }, [user?.organization, refreshRecentChats, chatsDV, currentUserId]);

  // Refresh chat list when app returns from background. A lightweight incremental refresh is enough
  // here (the full list is already cached from the initial load) and avoids a full-collection read
  // on every single foreground event.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextAppState) => {
      if (nextAppState === 'active' && user?.organization) {
        WebSocketService.reconnectAll();
        refreshViews(); // pick up web-side view changes made while the app was backgrounded
        // The list often looks stale after the app was in the background (WebSocket may have missed
        // events). If it's been a while, do a FULL resync (with the refresh indicator) so the user
        // immediately sees the current chats instead of the state from when they left. For quick
        // in-and-out switches, the cheap incremental refresh is enough and avoids a full read.
        const stale = Date.now() - lastFullLoadRef.current > FULL_RESYNC_STALE_MS;
        if (stale) {
          refreshChatsFull(true).then(() => scrollChatsToTop(false));
        } else {
          Promise.resolve(refreshChatsIncremental()).then(() => scrollChatsToTop(false));
        }
        // Returning to the app should land the user on the newest chats, not the stale offset
        // they left the list at — snap now for responsiveness, and again once the refresh lands.
        InteractionManager.runAfterInteractions(() => scrollChatsToTop(false));
      }
    });
    return () => subscription.remove();
  }, [user?.organization, refreshChatsIncremental, refreshChatsFull, chatsDV, currentUserId, scrollChatsToTop, refreshViews]);

  // Snap to the top whenever the chats tab regains focus, and resync the list if it's gone stale
  // (e.g. coming back from a conversation or another tab after a while) so it never keeps showing
  // an old snapshot from a previous session.
  useFocusEffect(
    useCallback(() => {
      if (user?.organization) {
        // Views created / edited on the web while the app was open show up on re-entering the tab.
        refreshViews();
        const { pendingListReload, clearListReload } = useChatStore.getState();
        if (pendingListReload) {
          // We just came back from a conversation that was opened via a push notification. The list
          // may have been left showing only that one contact (cold-start / partial-list race), so
          // force a full reload and drop any transient search so the complete list is shown.
          clearListReload();
          setSearchInput('');
          setDebouncedSearch('');
          setSearchVisible(false);
          refreshChatsFull(true).then(() => scrollChatsToTop(false));
        } else if (Date.now() - lastFullLoadRef.current > FULL_RESYNC_STALE_MS) {
          // List has gone stale → full resync with the visible refresh spinner.
          refreshChatsFull(true).then(() => scrollChatsToTop(false));
        } else if (!fullLoadInFlightRef.current) {
          // Recently loaded but the user is re-entering the tab — do a cheap incremental catch-up
          // so any conversation that changed elsewhere (web/other agent) shows up without a manual
          // pull-to-refresh. Skipped while a full load is already running to avoid a double fetch.
          Promise.resolve(refreshChatsIncremental()).then(() => scrollChatsToTop(false));
        }
      }
      // Snap to the top immediately for a snappy feel, and again AFTER the refresh resolves (above)
      // so freshly-fetched conversations that land at the top are actually in view — otherwise the
      // pre-load snap scrolls the STALE list and new rows appear above the viewport (the "always
      // shows the list as it was last time / have to scroll up" bug).
      InteractionManager.runAfterInteractions(() => scrollChatsToTop(false));
    }, [user?.organization, refreshChatsFull, refreshChatsIncremental, scrollChatsToTop, refreshViews])
  );

  // Live feed of the chat list. The server pushes the org's changed contact documents over the WebSocket ("contacts": a new message, a NEW
  // conversation, read state, owner / status edits) and the list follows them by itself - no pull needed. A burst of pushes is applied
  // together. A conversation this list does not hold yet is not added from the push (the server's list decides who may see what): it asks
  // for one cheap re-read of the most recent conversations instead - at most one per LIVE_RELOAD_MIN_GAP_MS, and only while this screen is
  // in front (coming back to it refreshes the list anyway).
  const reloadRecentRef = useRef(refreshChatsIncremental);
  reloadRecentRef.current = refreshChatsIncremental;
  const listFocusedRef = useRef(false);
  useFocusEffect(
    useCallback(() => {
      listFocusedRef.current = true;
      return () => { listFocusedRef.current = false; };
    }, [])
  );
  useEffect(() => {
    if (!user?.organization) return;

    const ws = WebSocketService.getInstance(user.organization, null, 'message');
    const pending = new Map<string, any>();
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    let reloadTimer: ReturnType<typeof setTimeout> | null = null;
    let lastReloadAt = 0;

    const scheduleReload = () => {
      if (reloadTimer) return;
      reloadTimer = setTimeout(() => {
        reloadTimer = null;
        if (!listFocusedRef.current || AppState.currentState !== 'active') return;
        lastReloadAt = Date.now();
        Promise.resolve(reloadRecentRef.current()).catch(() => {});
      }, Math.max(LIVE_PUSH_BATCH_MS, lastReloadAt + LIVE_RELOAD_MIN_GAP_MS - Date.now()));
    };

    const flush = () => {
      flushTimer = null;
      const batch = Array.from(pending.values());
      pending.clear();
      const unplaced = useChatStore.getState().applyContactPush(batch);
      if (unplaced.length > 0 && listFocusedRef.current) scheduleReload();
    };

    ws.on('contacts', (msg) => {
      const changed = msg?.data?.contacts ?? msg?.contacts;
      if (!Array.isArray(changed)) return;
      for (const c of changed) {
        const k = chatKeyNorm(String(c?.phoneNumber || c?.id || ''));
        if (k) pending.set(k, c);
      }
      if (!flushTimer && pending.size > 0) flushTimer = setTimeout(flush, LIVE_PUSH_BATCH_MS);
    });

    wsRef.current = ws;
    return () => {
      if (flushTimer) clearTimeout(flushTimer);
      if (reloadTimer) clearTimeout(reloadTimer);
      ws.off('contacts');
      ws.close();
      wsRef.current = null;
    };
  }, [user?.organization]);

  const toggleSearch = useCallback(() => {
    const willShow = !searchVisible;
    if (willShow) {
      setSearchVisible(true);
      Animated.timing(searchAnim, {
        toValue: 1,
        duration: 220,
        useNativeDriver: false,
      }).start();
    } else {
      Animated.timing(searchAnim, {
        toValue: 0,
        duration: 180,
        useNativeDriver: false,
      }).start(() => {
        setSearchVisible(false);
        setSearchInput('');
        setDebouncedSearch('');
        storeSetSearchQuery('');
      });
    }
  }, [searchVisible, searchAnim, storeSetSearchQuery]);

  const categories = useMemo(() => {
    const cats = new Set<string>();
    chats.forEach((c) => {
      if (c.category) cats.add(c.category);
    });
    return ['all', ...Array.from(cats)];
  }, [chats]);

  // Owner filter = the organization's USERS that own at least one chat (by ownerId, shown under the user's current name).
  // It used to list every distinct `ownerName` string stored on the chats, so one person appeared several times
  // ("Nir" / "Nir Segas" / "ניר סגס", "Gambot Ai" / "Gambot AI") plus users that no longer exist.
  const [orgOwnerUsers, setOrgOwnerUsers] = useState<any[]>([]);
  // Always-current copy, readable inside the owner-picker callbacks without re-creating them.
  const orgOwnerUsersRef = useRef<any[]>([]);
  orgOwnerUsersRef.current = orgOwnerUsers;
  useEffect(() => {
    if (!user?.organization) return;
    let cancelled = false;
    usersApi.getAll(user.organization)
      .then((u) => { if (!cancelled) setOrgOwnerUsers(Array.isArray(u) ? u : []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [user?.organization]);

  const owners = useMemo<{ id: string; label: string }[]>(() => {
    const ownerIds = new Set<string>();
    chats.forEach((c) => { if (c.ownerId) ownerIds.add(c.ownerId); });
    const byId = new Map<string, string>();
    if (orgOwnerUsers.length > 0) {
      orgOwnerUsers.forEach((u: any) => {
        const id = u.uID || u.userId || u.id || '';
        if (id && ownerIds.has(id) && !byId.has(id)) byId.set(id, u.fullname || u.userName || u.name || id);
      });
    } else {
      // users list not loaded (offline): fall back to one entry per ownerId
      chats.forEach((c) => { if (c.ownerId && c.ownerName && !byId.has(c.ownerId)) byId.set(c.ownerId, c.ownerName); });
    }
    const list = Array.from(byId, ([id, label]) => ({ id, label })).sort((a, b) => a.label.localeCompare(b.label));
    return [{ id: 'all', label: '' }, ...list];
  }, [chats, orgOwnerUsers]);
  const ownerFilterLabel = useMemo(
    () => owners.find((o) => o.id === ownerFilter)?.label || ownerFilter,
    [owners, ownerFilter],
  );

  const CHATS_PAGE_SIZE = 50;
  const [displayLimit, setDisplayLimit] = useState(CHATS_PAGE_SIZE);

  // Chats this user may see at all — channel switched on for the org + permitted for the user, and the
  // assigned-WhatsApp-numbers restriction. The quick-filter counts and the list both start from here.
  const permittedChats = useMemo(() => {
    // Channel scoping: a Messenger / Instagram / website chat shows only when its channel is switched on for the org
    // and permitted for this user.
    let result = chats.filter((c) => {
      const ch = channelOfKey(c.phoneNumber, (c as any).channel);
      if (ch !== 'whatsapp' && !availableChannels.includes(ch)) return false;
      if (ch === 'whatsapp' && !isChannelAllowed(user?.allowedChannels, 'whatsapp')) return false;
      return true;
    });

    // Auto-filter by assignedWhatsAppNumbers when DataVisibility is 'byPhone' or user has assigned numbers
    const assignedNums = user?.assignedWhatsAppNumbers || [];
    if (assignedNums.length > 0 && !numberFilter) {
      // Same semantics as the web sidebar: a conversation with an unknown/missing number tag counts
      // as the PRIMARY line, and a contact that chatted with several numbers matches any of them.
      result = result.filter((c) => {
        if (channelOfKey(c.phoneNumber, (c as any).channel) !== 'whatsapp') return true; // no WhatsApp number on these chats
        const eff = effectiveChatNumberIds(c, wabaNumbersList);
        if (eff.length === 0) return true;
        return eff.some((id) => assignedNums.includes(id));
      });
    }
    return result;
  }, [chats, availableChannels, user?.allowedChannels, user?.assignedWhatsAppNumbers, numberFilter, wabaNumbersList]);

  const filteredChats = useMemo(() => {
    // The channel chip narrows the permitted list to one channel.
    let result = channelFilter
      ? permittedChats.filter((c) => channelOfKey(c.phoneNumber, (c as any).channel) === channelFilter)
      : permittedChats;

    if (filter === 'unread') {
      result = result.filter((c) => c.unreadCount > 0 || c.isRead === false);
    } else if (filter === 'toHandle') {
      // Mirrors the web "לטיפול" built-in: conversations that are mine OR not assigned to a
      // human (unassigned / bot-owned) — i.e. everything that still needs a human to handle it.
      const userId = user?.uID || user?.userId;
      result = result.filter((c) => c.ownerId === userId || !c.ownerId || isBotOwnedChat(c));
    } else if (filter === 'myChats') {
      const userId = user?.uID || user?.userId;
      result = result.filter((c) => c.ownerId === userId);
    } else if (filter === 'unassigned') {
      result = result.filter((c) => !c.ownerId);
    }

    // Active saved view / overridden built-in view (web-format filters, web semantics).
    if (viewFilters) {
      const viewPredicate = buildWebFilterPredicate(viewFilters, {
        meId: user?.uID || user?.userId || '',
        contactLeadMap,
        contactCaseMap,
        messageSla,
      });
      if (viewPredicate) result = result.filter(viewPredicate);
    }

    if (categoryFilter !== 'all') {
      result = result.filter((c) => c.category === categoryFilter);
    }

    if (ownerFilter !== 'all') {
      result = result.filter((c) => c.ownerId === ownerFilter);
    }

    if (groupFilter.length > 0) {
      result = result.filter((c) => {
        const keys = (c as any).keys || (c as any).searchKeys || [];
        return groupFilter.some((g) => keys.includes(g));
      });
    }

    if (leadStageFilter.length > 0) {
      result = result.filter((c) => {
        const phoneNorm = chatKeyNorm(c.phoneNumber);
        const leadInfo = contactLeadMap[phoneNorm];
        const stageId = (c as any).leadStageId || (c as any).leadStage || leadInfo?.stageId || '';
        return stageId ? leadStageFilter.includes(stageId) : false;
      });
    }

    if (caseStageFilter.length > 0) {
      result = result.filter((c) => {
        const phoneNorm = chatKeyNorm(c.phoneNumber);
        const caseInfoArr = contactCaseMap[phoneNorm];
        if (!caseInfoArr || caseInfoArr.length === 0) return false;
        return caseInfoArr.some(ci => caseStageFilter.includes(ci.stageId));
      });
    }

    if (numberFilter) {
      result = result.filter((c) => {
        if (channelOfKey(c.phoneNumber, (c as any).channel) !== 'whatsapp') return true;
        const eff = effectiveChatNumberIds(c, wabaNumbersList);
        if (eff.length === 0) return true;
        return eff.includes(numberFilter);
      });
    }

    if (activityFilter) {
      const now = Date.now();
      const DAY = 86400000;
      result = result.filter((c) => {
        const ms = chatActivityMs(c);
        // A chat with no valid last-activity timestamp counts as inactive.
        if (!ms) return activityFilter.startsWith('inactive');
        const ageDays = (now - ms) / DAY;
        switch (activityFilter) {
          case 'active7': return ageDays <= 7;
          case 'active30': return ageDays <= 30;
          case 'inactive7': return ageDays > 7;
          case 'inactive30': return ageDays > 30;
          default: return true;
        }
      });
    }

    if (debouncedSearch.trim()) {
      const q = debouncedSearch.trim().toLowerCase();
      result = result.filter(
        (c) =>
          c.contactName?.toLowerCase().includes(q) ||
          c.phoneNumber?.includes(q) ||
          c.lastMessage?.toLowerCase().includes(q),
      );
    }

    // Always present newest-first, regardless of the store's internal ordering. The store keeps
    // its array sorted via a binary-search insert, but a single out-of-order update (e.g. a live
    // message using a "now" fallback timestamp, or an entry loaded with a differently-formatted
    // time) would otherwise linger visibly out of place until a full reload — this was the
    // "list re-sorts wrong after entering a chat and coming back" report. Sorting the (already
    // filtered) copy here makes the displayed order correct no matter what.
    return [...result].sort((a, b) => chatActivityMs(b) - chatActivityMs(a));
  }, [permittedChats, filter, viewFilters, debouncedSearch, categoryFilter, ownerFilter, groupFilter, leadStageFilter, caseStageFilter, numberFilter, activityFilter, user, contactLeadMap, contactCaseMap, leadStages, messageSla, wabaNumbersList, channelFilter]);

  // ── Quick-filter chips (web parity) ──────────────────────────────────────────────────────────────
  // Counts mirror the web: SLA-breached conversations and unread internal messages addressed to me.
  const meId = user?.uID || user?.userId || '';
  const slaEnabled = messageSla?.enabled !== false;
  const slaBreachedCount = useMemo(
    () => (slaEnabled ? permittedChats.filter((c) => getConversationWaiting(c, messageSla)?.level === 'breach').length : 0),
    [permittedChats, messageSla, slaEnabled],
  );
  const internalUnreadMineCount = useMemo(
    () => (meId ? permittedChats.filter((c) => ((c as any).usersWithUnreadInternalMessages || []).includes(meId)).length : 0),
    [permittedChats, meId],
  );

  // Edits the web-format filter set. When the active tab is a saved view (or an admin-overridden built-in
  // one) it detaches from it — otherwise the view-sync effect would re-apply the stored definition on the
  // next refetch and silently undo the chip.
  const updateQuickFilters = useCallback((patch: (f: WebViewFilters) => WebViewFilters) => {
    orgDefaultAppliedRef.current = true;
    const next = patch(viewFilters || normalizeWebFilters({}));
    setViewFilters(hasWebFilterConstraints(next) ? next : null);
    if (activeViewId && activeViewId !== '__all__' && (!activeViewId.startsWith('__') || orgViewOverrides[activeViewId])) {
      setActiveViewId('');
    }
  }, [viewFilters, activeViewId, orgViewOverrides]);
  const toggleStatusChip = useCallback((value: string) => updateQuickFilters((f) => ({
    ...f,
    status: f.status.includes(value) ? f.status.filter((s) => s !== value) : [...f.status, value],
  })), [updateQuickFilters]);
  const toggleFlagChip = useCallback((key: 'slaBreached' | 'notReviewedByHuman' | 'internalMessages') => updateQuickFilters((f) => ({
    ...f,
    [key]: !f[key],
  })), [updateQuickFilters]);

  // When searching, show all results; otherwise paginate for smooth scrolling
  const displayedChats = useMemo(() => {
    if (debouncedSearch.trim()) return filteredChats;
    return filteredChats.slice(0, displayLimit);
  }, [filteredChats, displayLimit, debouncedSearch]);

  const hasMoreChats = !debouncedSearch.trim() && displayLimit < filteredChats.length;

  // Any non-default filter active → surfaces the "נקה סינון" (clear) chip, mirroring the web panel.
  const hasActiveFilters =
    !!viewFilters ||
    filter !== 'all' ||
    categoryFilter !== 'all' ||
    ownerFilter !== 'all' ||
    groupFilter.length > 0 ||
    leadStageFilter.length > 0 ||
    caseStageFilter.length > 0 ||
    !!numberFilter ||
    !!channelFilter ||
    !!activityFilter ||
    !!debouncedSearch.trim();

  const ACTIVITY_OPTIONS: { id: string; label: string }[] = [
    { id: 'active7', label: t('sidebar.active7', 'פעיל ב-7 ימים') },
    { id: 'active30', label: t('sidebar.active30', 'פעיל ב-30 יום') },
    { id: 'inactive7', label: t('sidebar.inactive7', 'לא פעיל מעל 7 ימים') },
    { id: 'inactive30', label: t('sidebar.inactive30', 'לא פעיל מעל 30 יום') },
  ];
  const activityLabel = ACTIVITY_OPTIONS.find((o) => o.id === activityFilter)?.label;

  const onEndReachedChats = useCallback(() => {
    if (!hasMoreChats) return;
    setDisplayLimit((prev) => prev + CHATS_PAGE_SIZE);
  }, [hasMoreChats]);

  // Reset display limit when filters change
  useEffect(() => {
    setDisplayLimit(CHATS_PAGE_SIZE);
  }, [filter, categoryFilter, ownerFilter, groupFilter, leadStageFilter, caseStageFilter, numberFilter, activityFilter]);

  const onRefresh = useCallback(async () => {
    // Pull-to-refresh also re-syncs the saved views / org view config (forced, not throttled).
    await Promise.all([refreshChatsFull(true), refreshViews(true)]);
    // Once the fresh list has landed, snap to the top so newly-arrived conversations are visible
    // without the user having to scroll up (the list otherwise stays anchored at the old offset,
    // showing the previous state at the top — the reported "I have to scroll up after refresh" bug).
    scrollChatsToTop(true);
  }, [refreshChatsFull, scrollChatsToTop, refreshViews]);

  const openChat = useCallback(
    (chat: Chat) => {
      router.push({
        pathname: '/(tabs)/chats/[phoneNumber]',
        params: { phoneNumber: chat.phoneNumber },
      });
    },
    [router],
  );

  // ---- Multi-select helpers ----
  const enterSelection = useCallback((phone: string) => {
    setSelectionMode(true);
    setSelectedPhones((prev) => (prev.includes(phone) ? prev : [...prev, phone]));
  }, []);

  const toggleSelect = useCallback((phone: string) => {
    setSelectedPhones((prev) =>
      prev.includes(phone) ? prev.filter((p) => p !== phone) : [...prev, phone],
    );
  }, []);

  const exitSelection = useCallback(() => {
    setSelectionMode(false);
    setSelectedPhones([]);
  }, []);

  // ---- Single-row mark as unread (swipe action) ----
  const handleSingleMarkUnread = useCallback(
    (chat: Chat) => {
      swipeableRefs.get(chat.phoneNumber)?.close();
      if (user?.organization) markAsUnread(user.organization, chat.phoneNumber);
    },
    [user?.organization, markAsUnread, swipeableRefs],
  );

  // ---- Bulk: mark unread ----
  const handleBulkMarkUnread = useCallback(async () => {
    if (!user?.organization || selectedPhones.length === 0) return;
    setBulkBusy(true);
    try {
      for (const phone of selectedPhones) {
        await markAsUnread(user.organization, phone);
      }
    } finally {
      setBulkBusy(false);
      exitSelection();
    }
  }, [user?.organization, selectedPhones, markAsUnread, exitSelection]);

  // ---- Bulk: assign owner ----
  const openBulkOwner = useCallback(async () => {
    setShowBulkOwnerModal(true);
    if (!user?.organization) return;
    // Org users are already prefetched (orgOwnerUsers) - show them instantly, refresh silently in the background.
    const cached = orgOwnerUsersRef.current;
    if (cached.length > 0) setBulkOwners(cached);
    else setLoadingBulkOwners(true);
    try {
      const users = await usersApi.getAll(user.organization);
      setBulkOwners(Array.isArray(users) ? users : []);
    } catch {
      if (cached.length === 0) setBulkOwners([]);
    } finally {
      setLoadingBulkOwners(false);
    }
  }, [user?.organization]);

  // Optimistic + parallel: the list updates and the sheet closes on tap; the server calls run together in the
  // background and only the chats whose call failed are restored (with an error).
  const handleBulkAssignOwner = useCallback(
    (ownerId: string, ownerName: string) => {
      if (!user?.organization || selectedPhones.length === 0) return;
      const org = user.organization;
      const phones = [...selectedPhones];
      const prevByPhone = new Map<string, { ownerId: string; ownerName: string }>();
      const keyNorm = (p: string) => String(p || '').replace(/\D/g, '');
      phones.forEach((phone) => {
        const c = chats.find((x) => keyNorm(x.phoneNumber) === keyNorm(phone));
        prevByPhone.set(phone, { ownerId: c?.ownerId || '', ownerName: c?.ownerName || '' });
        addOrUpdateChat({ phoneNumber: phone, ownerId, ownerName } as any);
      });
      setShowBulkOwnerModal(false);
      exitSelection();
      Promise.allSettled(
        phones.map((phone) => contactsApi.updateOwner(org, phone, ownerId, user.fullname || 'system')),
      ).then((results) => {
        let failed = 0;
        results.forEach((r, i) => {
          if (r.status === 'rejected') {
            failed += 1;
            const prev = prevByPhone.get(phones[i]);
            addOrUpdateChat({ phoneNumber: phones[i], ownerId: prev?.ownerId || '', ownerName: prev?.ownerName || '' } as any);
          }
        });
        if (failed > 0) {
          toast(isRTL ? 'שגיאה' : 'Error', isRTL ? 'שיוך הבעלות נכשל' : 'Failed to assign owner');
        }
      });
    },
    [user?.organization, user?.fullname, selectedPhones, chats, addOrUpdateChat, isRTL, exitSelection],
  );

  // ---- Bulk: update conversation status ----
  const handleBulkStatus = useCallback(
    async (status: string) => {
      if (!user?.organization || selectedPhones.length === 0) return;
      setBulkBusy(true);
      try {
        for (const phone of selectedPhones) {
          await chatsApi.updateConversationStatus(
            user.organization,
            phone,
            status,
            user.uID || user.userId,
          );
          addOrUpdateChat({ phoneNumber: phone, status, lastConversationStatus: status } as any);
        }
      } finally {
        setBulkBusy(false);
        setShowBulkStatusModal(false);
        exitSelection();
      }
    },
    [user?.organization, selectedPhones, addOrUpdateChat, exitSelection],
  );

  // ---- Bulk: resolve the WABA number to send FROM ----
  // Prefer the number the list is currently filtered on, else the first number available to this
  // user, else the user's default WABA number (single-number orgs). Returns display + PhoneNumberId.
  const resolveBulkFromNumber = useCallback((): { from: string; fromNumberId: string } => {
    if (numberFilter) {
      const m = availableNumbers.find((n) => (n.PhoneNumberId || n.phoneNumberId) === numberFilter);
      if (m) return { from: m.DisplayNumber || m.displayNumber || m.Label || m.label || (user as any)?.wabaNumber || '', fromNumberId: numberFilter };
    }
    const first = availableNumbers[0];
    if (first) return {
      from: first.DisplayNumber || first.displayNumber || first.Label || first.label || (user as any)?.wabaNumber || '',
      fromNumberId: first.PhoneNumberId || first.phoneNumberId || '',
    };
    return { from: (user as any)?.wabaNumber || '', fromNumberId: '' };
  }, [numberFilter, availableNumbers, user]);

  // ---- Bulk template: derived selection (template object, variables, auto-mapping, preview) ----
  const selectedBulkTemplate = useMemo(
    () => bulkTemplates.find((tpl) => (tpl.id || tpl.Id || tpl.templateId || tpl.name || tpl.Name) === bulkTemplateId),
    [bulkTemplates, bulkTemplateId],
  );

  const bulkTemplateVarIndices = useMemo(
    () => (selectedBulkTemplate ? getTemplateVarIndices(selectedBulkTemplate) : []),
    [selectedBulkTemplate],
  );

  const bulkTemplateMapping = useMemo(
    () => (selectedBulkTemplate ? parseTemplateVarMapping(selectedBulkTemplate.variableMappingJson) : []),
    [selectedBulkTemplate],
  );

  // The variables the user must fill by hand: entity "open" or not mapped at all.
  // Everything else is auto-resolved per recipient from contact/user/org fields.
  const bulkOpenVarIndices = useMemo(
    () => bulkTemplateVarIndices.filter((idx) => {
      const m = bulkTemplateMapping.find((e) => e.index === idx);
      return !m || m.entity === 'open';
    }),
    [bulkTemplateVarIndices, bulkTemplateMapping],
  );

  // First selected recipient → its Chat, used to render a realistic preview.
  const bulkPreviewChat = useMemo(
    () => chats.find((c) => c.phoneNumber === selectedPhones[0]),
    [chats, selectedPhones],
  );

  // Resolve a variable for a specific recipient: auto-mapping first, then the manual
  // "open" value (shared across recipients) as fallback.
  const resolveBulkVarValue = useCallback(
    (idx: number, chat: Chat | undefined): string => {
      const m = bulkTemplateMapping.find((e) => e.index === idx);
      const entity = m?.entity || 'open';
      const field = m?.field || '';
      if (!m || entity === 'open') {
        const src = BULK_VAR_SOURCES.find((s) => s.key === bulkVarSource[idx]);
        if (src) return resolveBulkTemplateVar(src.entity, src.field, chat, user) || '-';
        return bulkTemplateVarValues[idx] || '';
      }
      return resolveBulkTemplateVar(entity, field, chat, user) || bulkTemplateVarValues[idx] || '';
    },
    [bulkTemplateMapping, bulkTemplateVarValues, bulkVarSource, user],
  );

  // Live preview body for the first recipient (raw {{n}} replaced with resolved values).
  const bulkPreviewBody = useMemo(() => {
    if (!selectedBulkTemplate) return '';
    let text = getTemplateBodyText(selectedBulkTemplate);
    bulkTemplateVarIndices.forEach((idx) => {
      const val = resolveBulkVarValue(idx, bulkPreviewChat);
      if (val) text = text.replace(new RegExp(`\\{\\{${idx}\\}\\}`, 'g'), val);
    });
    return text;
  }, [selectedBulkTemplate, bulkTemplateVarIndices, resolveBulkVarValue, bulkPreviewChat]);

  // Human-readable hint for an auto-mapped variable (shown next to the {{n}} in the UI).
  const bulkVarSourceHint = useCallback(
    (idx: number): string => {
      const m = bulkTemplateMapping.find((e) => e.index === idx);
      if (!m || m.entity === 'open') return '';
      const entityLabels: Record<string, string> = isRTL
        ? { contact: 'איש קשר', user: 'נציג', org: 'ארגון', lead: 'ליד', case: 'פנייה', quote: 'הצעה', order: 'הזמנה' }
        : { contact: 'Contact', user: 'User', org: 'Org', lead: 'Lead', case: 'Case', quote: 'Quote', order: 'Order' };
      const ent = entityLabels[m.entity] || m.entity;
      return m.field ? `${ent} · ${m.field}` : ent;
    },
    [bulkTemplateMapping, isRTL],
  );

  // The conversation's own WhatsApp number (the 24h window belongs to it); else the list's current number.
  const resolveFromFor = useCallback((phone: string): { from: string; fromNumberId: string } => {
    const lid = chats.find((ch) => ch.phoneNumber === phone)?.lastFromNumberId;
    if (lid) {
      const m = availableNumbers.find((n) => (n.PhoneNumberId || n.phoneNumberId) === lid);
      if (m) return { from: m.DisplayNumber || m.displayNumber || m.Label || m.label || (user as any)?.wabaNumber || '', fromNumberId: lid };
    }
    return resolveBulkFromNumber();
  }, [chats, availableNumbers, user, resolveBulkFromNumber]);

  // Free text only goes to chats inside the 24h window — check every selected chat while the modal is open on "text".
  useEffect(() => {
    if (!showBulkSendModal || bulkSendMode !== 'text' || !user?.organization || selectedPhones.length === 0) return undefined;
    let cancelled = false;
    setBulkChecking(true);
    const status: Record<string, boolean> = {};
    const queue = [...selectedPhones];
    const worker = async () => {
      while (queue.length > 0) {
        const phone = queue.shift() as string;
        try {
          const s = await chatsApi.getConversationStatus(user.organization, phone, resolveFromFor(phone).fromNumberId || undefined);
          status[phone] = !!(s?.IsRecipientReplyLast24Hours || s?.IsConversationLive);
        } catch {
          status[phone] = false;
        }
      }
    };
    Promise.all(Array.from({ length: Math.min(5, queue.length) }, worker)).then(() => {
      if (!cancelled) { setBulkWindow({ ...status }); setBulkChecking(false); }
    });
    return () => { cancelled = true; };
  }, [showBulkSendModal, bulkSendMode, selectedPhones, user?.organization, resolveFromFor]);

  const bulkEligiblePhones = useMemo(() => selectedPhones.filter((p) => bulkWindow[p]), [selectedPhones, bulkWindow]);
  const bulkBlockedPhones = useMemo(() => selectedPhones.filter((p) => bulkWindow[p] === false), [selectedPhones, bulkWindow]);
  const bulkChatName = useCallback((phone: string) => chats.find((ch) => ch.phoneNumber === phone)?.contactName || phone, [chats]);

  const filteredBulkTemplates = useMemo(() => {
    const q = bulkTemplateSearch.trim().toLowerCase();
    if (!q) return bulkTemplates;
    return bulkTemplates.filter((tpl) =>
      `${tpl.friendlyName || ''} ${tpl.name || tpl.Name || ''} ${tpl.usageType || ''} ${getTemplateBodyText(tpl)}`.toLowerCase().includes(q));
  }, [bulkTemplates, bulkTemplateSearch]);

  // ---- Bulk: open send modal (loads approved templates lazily) ----
  const openBulkSend = useCallback(async () => {
    setShowBulkMoreMenu(false);
    setShowBulkSendModal(true);
    if (!user?.organization || bulkTemplates.length > 0) return;
    setLoadingBulkTemplates(true);
    try {
      const tpls = await chatsApi.getTemplates(user.organization);
      setBulkTemplates(Array.isArray(tpls) ? tpls : []);
    } catch {
      setBulkTemplates([]);
    } finally {
      setLoadingBulkTemplates(false);
    }
  }, [user?.organization, bulkTemplates.length]);

  const closeBulkSend = useCallback(() => {
    setShowBulkSendModal(false);
    setBulkText('');
    setBulkTemplateId('');
    setBulkTemplateVarValues({});
    setBulkVarSource({});
    setBulkTemplateSearch('');
    setBulkWindow({});
    setBulkSendProgress(null);
  }, []);

  // ---- Bulk: send a message (free text or template) to every selected chat, sequentially ----
  const handleBulkSend = useCallback(async () => {
    if (!user?.organization || selectedPhones.length === 0) return;
    if (bulkSendMode === 'text' && !bulkText.trim()) return;
    if (bulkSendMode === 'template' && !bulkTemplateId) return;
    // Free text → only chats inside the 24h window; a template can go to everyone.
    const targets = bulkSendMode === 'text' ? selectedPhones.filter((p) => bulkWindow[p]) : selectedPhones;
    if (targets.length === 0) return;
    const skipped = selectedPhones.length - targets.length;
    const senderName = user.fullname || (user as any).name || 'system';
    const uid = user.uID || user.userId;
    setBulkBusy(true);
    let ok = 0;
    let failed = 0;
    setBulkSendProgress({ done: 0, total: targets.length });
    // Precompute phone→Chat lookup so each recipient's {{n}} variables can be
    // auto-resolved from that contact's own fields (name, phone, …).
    const chatByPhone = new Map(chats.map((c) => [c.phoneNumber, c] as const));
    try {
      for (let i = 0; i < targets.length; i++) {
        const phone = targets[i];
        const { from, fromNumberId } = resolveFromFor(phone);
        try {
          if (bulkSendMode === 'template') {
            // Build a per-recipient variable query: auto-mapped vars resolve from THIS
            // contact; "open" vars use the value the user typed once for the batch.
            const templateVariableQuery = bulkTemplateVarIndices.map((idx, qi) =>
              buildBulkTemplateVarEntry(idx, resolveBulkVarValue(idx, chatByPhone.get(phone)), qi + 1),
            );
            await chatsApi.sendTemplateMessage(user.organization, phone, bulkTemplateId, uid, templateVariableQuery, fromNumberId || undefined);
          } else {
            await chatsApi.sendMessage(user.organization, phone, bulkText.trim(), senderName, uid, undefined, from, (user as any)?.email || '', fromNumberId || undefined);
          }
          ok++;
        } catch {
          failed++;
        }
        setBulkSendProgress({ done: i + 1, total: targets.length });
      }
      Alert.alert(
        '✅',
        isRTL
          ? `נשלחו ${ok} הודעות${failed ? `, ${failed} נכשלו` : ''}${skipped ? `\n${skipped} לא נשלחו — השיחה סגורה (מחוץ לחלון 24 שעות). אפשר לשלוח להן תבנית.` : ''}`
          : `Sent ${ok}${failed ? `, ${failed} failed` : ''}${skipped ? `\n${skipped} not sent — conversation closed (outside the 24h window). Send them a template instead.` : ''}`,
      );
    } finally {
      setBulkBusy(false);
      closeBulkSend();
      exitSelection();
    }
  }, [user, selectedPhones, bulkSendMode, bulkText, bulkTemplateId, bulkTemplateVarIndices, bulkWindow, resolveBulkVarValue, chats, resolveFromFor, isRTL, closeBulkSend, exitSelection]);

  // ---- Bulk: update conversation category ----
  const openBulkCategory = useCallback(async () => {
    setShowBulkMoreMenu(false);
    setShowBulkCategoryModal(true);
    if (!user?.organization) return;
    try {
      const cats = await chatsApi.getConversationCategories(user.organization);
      setBulkCategories(Array.isArray(cats) && cats.length > 0 ? cats : categories.filter((c) => c !== 'all'));
    } catch {
      setBulkCategories(categories.filter((c) => c !== 'all'));
    }
  }, [user?.organization, categories]);

  const handleBulkCategory = useCallback(async (category: string) => {
    if (!user?.organization || selectedPhones.length === 0) return;
    setBulkBusy(true);
    try {
      for (const phone of selectedPhones) {
        await chatsApi.updateConversationCategory(user.organization, phone, category);
        addOrUpdateChat({ phoneNumber: phone, category, lastConversationCategory: category } as any);
      }
    } finally {
      setBulkBusy(false);
      setShowBulkCategoryModal(false);
      exitSelection();
    }
  }, [user?.organization, selectedPhones, addOrUpdateChat, exitSelection]);

  // ---- Bulk: mark as read ----
  const handleBulkMarkRead = useCallback(async () => {
    setShowBulkMoreMenu(false);
    if (!user?.organization || selectedPhones.length === 0) return;
    setBulkBusy(true);
    try {
      const uid = user.uID || user.userId;
      const uname = user.fullname || (user as any).name || '';
      for (const phone of selectedPhones) {
        await chatsApi.markAsRead(user.organization, phone, uid, uname);
        addOrUpdateChat({ phoneNumber: phone, unreadCount: 0, isRead: true, humanReviewed: true } as any);
      }
    } finally {
      setBulkBusy(false);
      exitSelection();
    }
  }, [user, selectedPhones, addOrUpdateChat, exitSelection]);

  // ---- Per-row quick actions (swipe → "…") ----
  const openRowActions = useCallback((chat: Chat) => {
    swipeableRefs.get(chat.phoneNumber)?.close();
    setRowActionChat(chat);
    setRowActionKind('menu');
  }, [swipeableRefs]);

  const closeRowActions = useCallback(() => {
    setRowActionChat(null);
    setRowActionKind(null);
    setRowTagInput('');
    setRowLead(null);
    setRowCase(null);
  }, []);

  // Optimistic owner change from a row: the list updates and the sheet closes immediately; the server call runs in
  // the background and the previous owner is restored (with an error) only if it fails.
  const applyRowOwner = useCallback((ownerId: string, ownerName: string, failMsg: string) => {
    if (!user?.organization || !rowActionChat) return;
    const phone = rowActionChat.phoneNumber;
    const prevOwnerId = rowActionChat.ownerId || '';
    const prevOwnerName = rowActionChat.ownerName || '';
    addOrUpdateChat({ phoneNumber: phone, ownerId, ownerName } as any);
    closeRowActions();
    contactsApi
      .updateOwner(user.organization, phone, ownerId, user.fullname || user.name || 'system')
      .catch(() => {
        addOrUpdateChat({ phoneNumber: phone, ownerId: prevOwnerId, ownerName: prevOwnerName } as any);
        toast(isRTL ? 'שגיאה' : 'Error', failMsg);
      });
  }, [user, rowActionChat, addOrUpdateChat, isRTL, closeRowActions]);

  const rowTakeOwnership = useCallback(() => {
    const myId = user?.uID || user?.userId || '';
    const myName = user?.fullname || user?.name || 'system';
    applyRowOwner(myId, myName, isRTL ? 'הפעולה נכשלה' : 'Action failed');
  }, [user, applyRowOwner, isRTL]);

  const openRowOwner = useCallback(async () => {
    setRowActionKind('owner');
    if (!user?.organization) return;
    // Org users are already prefetched (orgOwnerUsers) - show them instantly, refresh silently in the background.
    const cached = orgOwnerUsersRef.current;
    if (cached.length > 0) setRowOwners(cached);
    try {
      const users = await usersApi.getAll(user.organization);
      setRowOwners(Array.isArray(users) ? users : []);
    } catch {
      if (cached.length === 0) setRowOwners([]);
    }
  }, [user?.organization]);

  const rowAssignOwner = useCallback((ownerId: string, ownerName: string) => {
    applyRowOwner(ownerId, ownerName, isRTL ? 'שיוך הבעלות נכשל' : 'Failed to assign owner');
  }, [applyRowOwner, isRTL]);

  const rowSetStatus = useCallback(async (status: string) => {
    if (!user?.organization || !rowActionChat) return;
    setRowActionBusy(true);
    try {
      await chatsApi.updateConversationStatus(user.organization, rowActionChat.phoneNumber, status, user.uID || user.userId);
      addOrUpdateChat({ phoneNumber: rowActionChat.phoneNumber, status, lastConversationStatus: status } as any);
    } finally {
      setRowActionBusy(false);
      closeRowActions();
    }
  }, [user, rowActionChat, addOrUpdateChat, closeRowActions]);

  const openRowCategory = useCallback(async () => {
    setRowActionKind('category');
    if (!user?.organization) return;
    try {
      const cats = await chatsApi.getConversationCategories(user.organization);
      setRowCategories(Array.isArray(cats) ? cats : []);
    } catch {
      // Fall back to categories derived from the loaded chats.
      setRowCategories(categories.filter((c) => c !== 'all'));
    }
  }, [user?.organization, categories]);

  const rowSetCategory = useCallback(async (category: string) => {
    if (!user?.organization || !rowActionChat) return;
    setRowActionBusy(true);
    try {
      await chatsApi.updateConversationCategory(user.organization, rowActionChat.phoneNumber, category);
      addOrUpdateChat({ phoneNumber: rowActionChat.phoneNumber, category, lastConversationCategory: category } as any);
    } finally {
      setRowActionBusy(false);
      closeRowActions();
    }
  }, [user, rowActionChat, addOrUpdateChat, closeRowActions]);

  // Open the lead-stage picker for a row: fetch the contact's ACTIVE lead (same "skip won/lost"
  // rule as the chat screen) so we have its id for MoveLeadStage, and make sure we have a stage
  // list to choose from (fall back to fetching pipeline settings if the list-level one is empty).
  const openRowLeadStage = useCallback(async () => {
    setRowActionKind('leadStage');
    setRowLead(null);
    if (!user?.organization || !rowActionChat) return;
    setRowActionBusy(true);
    try {
      const digits = chatKeyNorm(String(rowActionChat.phoneNumber));
      const [leadsRes] = await Promise.allSettled([
        axiosInstance.post(ENDPOINTS.GET_LEADS_BY_CONTACT, { organization: user.organization, contactPhone: digits, phoneNumber: digits }),
      ]);
      if (leadsRes.status === 'fulfilled') {
        const raw = leadsRes.value.data;
        const leads = Array.isArray(raw) ? raw : raw?.Data || raw?.data || [];
        const list = Array.isArray(leads) ? leads : [];
        const active = list.find((l: any) => {
          const s = (l.stageId || l.StageId || '').toString().toLowerCase();
          return s !== 'won' && s !== 'lost' && s !== 'closed_won' && s !== 'closed_lost';
        }) || list[0] || null;
        setRowLead(active);
      }
      // Ensure stage options exist even if the deferred list-level load hasn't finished.
      if (leadStages.length === 0 && rowLeadStages.length === 0) {
        try {
          const res = await axiosInstance.post(ENDPOINTS.GET_PIPELINE_SETTINGS, { organization: user.organization });
          const raw = res.data;
          const stages = raw?.stages || raw?.Data?.stages || raw?.pipelines?.[0]?.stages || [];
          const stageArr = Array.isArray(stages) ? stages : [];
          setRowLeadStages(stageArr.map((s: any) => ({ id: s.id || s.Id, name: s.name || s.Name || s.stageName, color: s.color, isWon: s.isWon })));
        } catch { /* leave empty — modal shows a friendly message */ }
      }
    } finally {
      setRowActionBusy(false);
    }
  }, [user?.organization, rowActionChat, leadStages.length, rowLeadStages.length]);

  const rowSetLeadStage = useCallback(async (stage: any) => {
    if (!user?.organization || !rowLead) return;
    const stageId = stage.id || stage.Id;
    const stageName = stage.name || stage.Name || stage.stageName;
    if ((rowLead.stageId || rowLead.StageId) === stageId) { closeRowActions(); return; }
    // Moving to a WON stage -> confirm the deal amount first (same dialog as the web app).
    let deal: WonDeal | null = {};
    if (isWonStage(stage)) {
      deal = await askWonDeal({ ...rowLead, id: rowLead.id || rowLead.Id, title: rowLead.title || rowLead.Title }, user.organization);
      if (deal === null) return;
    }
    setRowActionBusy(true);
    try {
      await axiosInstance.post(ENDPOINTS.MOVE_LEAD_STAGE, {
        organization: user.organization, leadId: rowLead.id || rowLead.Id, stageId, stageName, ...(deal || {}),
      });
      // Reflect the new stage in the row badge immediately.
      const digits = chatKeyNorm(String(rowActionChat?.phoneNumber || ''));
      if (digits) {
        setContactLeadMap((prev: any) => ({
          ...prev,
          [digits]: { stageName, stageColor: stage.color || prev?.[digits]?.stageColor || '#7c3aed', stageId },
        }));
      }
    } finally {
      setRowActionBusy(false);
      closeRowActions();
    }
  }, [user?.organization, rowLead, rowActionChat, closeRowActions]);

  // ---- Case ("פנייה") stage — mirrors the chat-detail handleMoveCaseStage (UpdateCase) ----
  // A contact's case = the first one returned by GetCasesByContact (same rule as the chat screen).
  const fetchContactRecords = useCallback(async (kind: 'lead' | 'case', phone: string): Promise<any[]> => {
    if (!user?.organization) return [];
    const digits = chatKeyNorm(String(phone));
    try {
      const res = await axiosInstance.post(
        kind === 'lead' ? ENDPOINTS.GET_LEADS_BY_CONTACT : ENDPOINTS.GET_CASES_BY_CONTACT,
        { organization: user.organization, contactPhone: digits, phoneNumber: digits },
      );
      const raw = res.data;
      const list = Array.isArray(raw) ? raw : raw?.Data || raw?.data || [];
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }, [user?.organization]);

  // Lead → first still-open lead (skip won/lost) else the first; case → the first one.
  const pickActiveRecord = useCallback((kind: 'lead' | 'case', list: any[]) => {
    if (kind === 'case') return list[0] || null;
    return list.find((l: any) => {
      const s = (l.stageId || l.StageId || '').toString().toLowerCase();
      return s !== 'won' && s !== 'lost' && s !== 'closed_won' && s !== 'closed_lost';
    }) || list[0] || null;
  }, []);

  // Stage options for a picker: use the list-level ones, else fetch the org settings once.
  const loadStageOptions = useCallback(async (kind: 'lead' | 'case') => {
    if (!user?.organization) return;
    if (kind === 'lead' ? leadStages.length || rowLeadStages.length : caseStages.length || rowCaseStages.length) return;
    try {
      const res = await axiosInstance.post(
        kind === 'lead' ? ENDPOINTS.GET_PIPELINE_SETTINGS : ENDPOINTS.GET_CASE_SETTINGS,
        { organization: user.organization },
      );
      const raw = res.data;
      const stages = raw?.stages || raw?.Data?.stages || raw?.pipelines?.[0]?.stages || [];
      const arr = (Array.isArray(stages) ? stages : []).map((s: any) => ({ id: s.id || s.Id, name: s.name || s.Name || s.stageName, color: s.color }));
      if (kind === 'lead') setRowLeadStages(arr); else setRowCaseStages(arr);
    } catch { /* leave empty — the picker shows a friendly message */ }
  }, [user?.organization, leadStages.length, rowLeadStages.length, caseStages.length, rowCaseStages.length]);

  const openRowCaseStage = useCallback(async () => {
    setRowActionKind('caseStage');
    setRowCase(null);
    if (!user?.organization || !rowActionChat) return;
    setRowActionBusy(true);
    try {
      const list = await fetchContactRecords('case', rowActionChat.phoneNumber);
      setRowCase(pickActiveRecord('case', list));
      await loadStageOptions('case');
    } finally {
      setRowActionBusy(false);
    }
  }, [user?.organization, rowActionChat, fetchContactRecords, pickActiveRecord, loadStageOptions]);

  const rowSetCaseStage = useCallback(async (stage: any) => {
    if (!user?.organization || !rowCase || !rowActionChat) return;
    const stageId = stage.id || stage.Id;
    const stageName = stage.name || stage.Name || stage.stageName;
    if ((rowCase.stageId || rowCase.StageId) === stageId) { closeRowActions(); return; }
    setRowActionBusy(true);
    try {
      await axiosInstance.post(ENDPOINTS.UPDATE_CASE, {
        organization: user.organization, caseId: rowCase.id || rowCase.Id, stageId, stageName,
      });
      addOrUpdateChat({ phoneNumber: rowActionChat.phoneNumber, caseStageName: stageName, ...(stage.color ? { caseStageColor: stage.color } : {}) } as any);
    } finally {
      setRowActionBusy(false);
      closeRowActions();
    }
  }, [user?.organization, rowCase, rowActionChat, addOrUpdateChat, closeRowActions]);

  // ---- Bulk: update lead / case stage for every selected contact ----
  // Each contact has its own lead/case record, so resolve it per phone (GetLeadsByContact /
  // GetCasesByContact) and move it. Contacts with no lead/case are skipped and reported.
  const openBulkStage = useCallback(async (kind: 'lead' | 'case') => {
    setShowBulkMoreMenu(false);
    setBulkStageKind(kind);
    await loadStageOptions(kind);
  }, [loadStageOptions]);

  const handleBulkStage = useCallback(async (stage: any) => {
    const kind = bulkStageKind;
    if (!user?.organization || !kind || selectedPhones.length === 0) return;
    const stageId = stage.id || stage.Id;
    const stageName = stage.name || stage.Name || stage.stageName;
    const stageColor = stage.color || stage.Color || '';
    setBulkBusy(true);
    let updated = 0, unchanged = 0, missing = 0, failed = 0;
    try {
      for (const phone of selectedPhones) {
        const record = pickActiveRecord(kind, await fetchContactRecords(kind, phone));
        if (!record) { missing++; continue; }
        if ((record.stageId || record.StageId) === stageId) { unchanged++; continue; }
        try {
          if (kind === 'lead') {
            await axiosInstance.post(ENDPOINTS.MOVE_LEAD_STAGE, { organization: user.organization, leadId: record.id || record.Id, stageId, stageName });
            const digits = chatKeyNorm(String(phone));
            if (digits) setContactLeadMap((prev: any) => ({ ...prev, [digits]: { stageName, stageColor: stageColor || prev?.[digits]?.stageColor || '#7c3aed', stageId } }));
            addOrUpdateChat({ phoneNumber: phone, leadStageName: stageName, ...(stageColor ? { leadStageColor: stageColor } : {}) } as any);
          } else {
            await axiosInstance.post(ENDPOINTS.UPDATE_CASE, { organization: user.organization, caseId: record.id || record.Id, stageId, stageName });
            addOrUpdateChat({ phoneNumber: phone, caseStageName: stageName, ...(stageColor ? { caseStageColor: stageColor } : {}) } as any);
          }
          updated++;
        } catch {
          failed++;
        }
      }
    } finally {
      setBulkBusy(false);
      setBulkStageKind(null);
      exitSelection();
      const what = kind === 'lead' ? (isRTL ? 'ליד' : 'lead') : (isRTL ? 'פנייה' : 'case');
      const parts = isRTL
        ? [`עודכנו ${updated}`, unchanged ? `${unchanged} כבר בשלב הזה` : '', missing ? `${missing} ללא ${what}` : '', failed ? `${failed} נכשלו` : '']
        : [`${updated} updated`, unchanged ? `${unchanged} already in this stage` : '', missing ? `${missing} with no ${what}` : '', failed ? `${failed} failed` : ''];
      Alert.alert(isRTL ? `שלב ${what}: ${stageName}` : `${what} stage: ${stageName}`, parts.filter(Boolean).join(' · '));
    }
  }, [bulkStageKind, user?.organization, selectedPhones, pickActiveRecord, fetchContactRecords, addOrUpdateChat, exitSelection, isRTL]);

  const rowCurrentTags = useMemo(() => {
    const raw = rowActionChat?.tags || rowActionChat?.keys;
    if (Array.isArray(raw)) return raw;
    if (typeof raw === 'string' && raw) return raw.split(',').map((s) => s.trim()).filter(Boolean);
    return [] as string[];
  }, [rowActionChat]);

  const rowSaveTags = useCallback(async (nextTags: string[]) => {
    if (!user?.organization || !rowActionChat) return;
    setRowActionBusy(true);
    try {
      await contactsApi.update(
        user.organization,
        { phoneNumber: rowActionChat.phoneNumber, keys: nextTags } as any,
        user.uID || user.userId,
        user.fullname,
      );
      addOrUpdateChat({ phoneNumber: rowActionChat.phoneNumber, tags: nextTags, keys: nextTags } as any);
      setRowActionChat((prev) => (prev ? ({ ...prev, tags: nextTags, keys: nextTags } as Chat) : prev));
    } finally {
      setRowActionBusy(false);
    }
  }, [user, rowActionChat, addOrUpdateChat]);

  const allSelected = displayedChats.length > 0 && selectedPhones.length === displayedChats.length;
  const toggleSelectAll = useCallback(() => {
    setSelectedPhones((prev) =>
      prev.length === displayedChats.length ? [] : displayedChats.map((c) => c.phoneNumber),
    );
  }, [displayedChats]);

  const renderChatItem = useCallback(
    ({ item }: { item: Chat }) => {
      const hasUnread = item.unreadCount > 0;
      // Blue "not read by a human" dot: only for a chat that is already read - an unread one keeps the green badge alone.
      const showHumanUnreadDot = item.humanReviewed === false && !hasUnread && item.isRead !== false;
      // Unread INTERNAL message (@-mention) directed at me — shown as a distinct purple badge,
      // separate from the regular red WhatsApp unread badge/bold.
      const hasUnreadInternal = !!currentUserId && (item.usersWithUnreadInternalMessages || []).includes(currentUserId);
      const phoneNorm = chatKeyNorm(item.phoneNumber);
      const leadInfo = contactLeadMap[phoneNorm];
      const displayLeadStage = item.leadStageName || leadInfo?.stageName || '';
      const displayLeadColor = item.leadStageColor || leadInfo?.stageColor || '#7c3aed';
      const caseInfoArr = contactCaseMap[phoneNorm] || [];
      // contactCaseMap is built once on mount, so a case-stage change made in the chat detail wouldn't
      // show here until the app was reopened. When the store carries a fresh item.caseStageName (set by
      // the detail screen's handleMoveCaseStage) prefer it, and append any *other* mapped cases so a
      // multi-case contact still shows its remaining pending cases.
      const displayCaseStages = item.caseStageName
        ? [
            { stageName: item.caseStageName, stageColor: item.caseStageColor || '#0891b2', stageId: '' },
            ...caseInfoArr.filter((c) => c.stageName !== item.caseStageName).slice(0, 1),
          ]
        : caseInfoArr.slice(0, 2);

      // Owner badge (mirrors the web sidebar): show the human owner's name, or an
      // "unassigned" indicator when the chat has no human owner (empty / AI-owned).
      const ownerNameRaw = ((item as any).ownerName || (item as any).OwnerName || '').toString().trim();
      const ownerIdLc = ((item as any).ownerId || (item as any).OwnerId || '').toString().trim().toLowerCase();
      const isUnassigned = !ownerNameRaw && (!ownerIdLc || ownerIdLc === 'gambot' || ownerIdLc === 'gambot-ai');
      const ownerNameShort = ownerNameRaw.length > 18 ? ownerNameRaw.slice(0, 17).trimEnd() + '…' : ownerNameRaw;

      // Company (the contact's linked customer) joins the badges line - no extra row. Only when the Customers module is on.
      const companyName = customersEnabled ? rowCompanyName(item, t('customers.customerLabel')) : '';
      // Category + the user's own tags share ONE optional line (none when the contact has neither). Room for 2 chips beside the
      // "+N": a tag pair, or the category plus one tag; "+N" opens the rest in place and "▲" folds it back.
      const categoryName = String(item.lastConversationCategory || '').trim();
      const userTags = getUserTags(item);
      const tagsExpanded = !!expandedTagRows[item.phoneNumber];
      const { shown: shownTags, hidden: hiddenTags } = splitTagsForRow(userTags, categoryName ? 1 : 2);
      const visibleTags = tagsExpanded ? userTags : shownTags;
      const showMetaRow = !!categoryName || userTags.length > 0;

      // Chat SLA "waiting" state — customer's last message not yet answered past the warn/breach
      // threshold. null = within SLA (no badge). Mirrors the web inbox pill.
      const slaWaiting = getConversationWaiting(item, messageSla);

      const chatNumberIds = new Set<string>(effectiveChatNumberIds(item, wabaNumbersList));
      const chatNumberBadges = [...chatNumberIds]
        .map(id => availableNumbers.find((n) => (n.PhoneNumberId || n.phoneNumberId) === id))
        .filter(Boolean)
        .slice(0, 2);
      const extraNumberCount = chatNumberIds.size > 2 ? chatNumberIds.size - 2 : 0;
      const isSelected = selectedPhones.includes(item.phoneNumber);

      const row = (
        <Pressable
          onPress={() => (selectionMode ? toggleSelect(item.phoneNumber) : openChat(item))}
          onLongPress={() => enterSelection(item.phoneNumber)}
          delayLongPress={250}
          android_ripple={{ color: theme.colors.surfaceVariant }}
          style={({ pressed }) => [
            styles.chatItem,
            {
              backgroundColor: isSelected
                ? withAlpha(theme.colors.primary, 0.14)
                : pressed
                ? theme.colors.surfaceVariant
                : theme.colors.surface,
              flexDirection,
            },
          ]}
        >
          {selectionMode && (
            <View style={styles.selectCheck}>
              <MaterialCommunityIcons
                name={isSelected ? 'check-circle' : 'checkbox-blank-circle-outline'}
                size={24}
                color={isSelected ? theme.colors.primary : theme.colors.onSurfaceVariant}
              />
            </View>
          )}
          <View style={styles.chatContent}>
            <View style={[styles.chatTopRow, { flexDirection }]}>
              <View style={{ flexDirection, alignItems: 'center', flex: 1, gap: 6 }}>
                <Text
                  variant="titleMedium"
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  style={[
                    styles.contactName,
                    hasUnread && styles.contactNameUnread,
                    // Capped so a long name is cut with "…" and never pushes the number badge / time out of the row.
                    { color: theme.colors.onSurface, textAlign, flexShrink: 1, maxWidth: '62%' },
                  ]}
                >
                  {item.contactName || item.phoneNumber}
                </Text>
                {hasUnreadInternal && (
                  <View style={styles.internalMentionBadge}>
                    <Text style={styles.internalMentionBadgeText}>💬 @</Text>
                  </View>
                )}
                {availableNumbers.length > 1 && chatNumberBadges.length > 0 ? (
                  <View style={{ flexDirection, gap: 3, alignItems: 'center', flexShrink: 0 }}>
                    {chatNumberBadges.map((num) => {
                      const label = num!.Label || num!.label || num!.DisplayNumber || num!.displayNumber || '';
                      const color = num!.Color || num!.color || '#2e6155';
                      return (
                        <View key={num!.PhoneNumberId || num!.phoneNumberId} style={[styles.numberBadge, { backgroundColor: withAlpha(color, 0.12) }]}>
                          <Text style={{ fontSize: 9, fontWeight: '700', color }} numberOfLines={1}>
                            {label}
                          </Text>
                        </View>
                      );
                    })}
                    {extraNumberCount > 0 && (
                      <Text style={{ fontSize: 9, color: theme.colors.onSurfaceVariant }}>+{extraNumberCount}</Text>
                    )}
                  </View>
                ) : null}
              </View>
              <Text
                variant="labelSmall"
                style={[
                  styles.chatTime,
                  {
                    color: hasUnread
                      ? theme.colors.primary
                      : theme.colors.onSurfaceVariant,
                  },
                ]}
              >
                {formatChatTime(item.lastMessageTime, lang)}
              </Text>
            </View>

            {/* Badges row: SLA waiting, owner, status, lead stage, case stage, CTWA */}
            {(!!slaWaiting || !!ownerNameRaw || isUnassigned || !!companyName || getChatConversationStatus(item) !== 'unknown' || displayLeadStage || displayCaseStages.length > 0 || item.isCTWA) && (
              <View style={[styles.badgesRow, { flexDirection }]}>
                {!!slaWaiting && (
                  <View style={[styles.badge, { backgroundColor: slaWaiting.level === 'breach' ? withAlpha('#ef4444', 0.14) : withAlpha('#f59e0b', 0.16) }]}>
                    <MaterialCommunityIcons
                      name="clock-alert-outline"
                      size={10}
                      color={slaWaiting.level === 'breach' ? '#ef4444' : '#b45309'}
                      style={{ marginEnd: 2 }}
                    />
                    <Text style={[styles.badgeText, { color: slaWaiting.level === 'breach' ? '#ef4444' : '#b45309' }]} numberOfLines={1}>
                      {formatWaiting(slaWaiting.minutes, isRTL)}
                    </Text>
                  </View>
                )}
                {!!ownerNameRaw && (
                  <View style={[styles.badge, { backgroundColor: withAlpha('#2e6155', 0.12) }]}>
                    <MaterialCommunityIcons name="account" size={10} color="#2e6155" style={{ marginEnd: 2 }} />
                    <Text style={[styles.badgeText, { color: '#2e6155' }]} numberOfLines={1}>
                      {ownerNameShort}
                    </Text>
                  </View>
                )}
                {isUnassigned && (
                  <View style={[styles.badge, { backgroundColor: theme.dark ? '#38352c' : '#fef3c7', borderWidth: 1, borderColor: '#f59e0b' }]}>
                    <MaterialCommunityIcons name="account-outline" size={10} color="#b45309" style={{ marginEnd: 2 }} />
                    <Text style={[styles.badgeText, { color: '#b45309' }]} numberOfLines={1}>
                      {t('sidebar.unassigned', 'לא משויך')}
                    </Text>
                  </View>
                )}
                {(() => {
                  const convStatus = getChatConversationStatus(item);
                  if (convStatus === 'unknown') return null;
                  const colors = conversationStatusColors(convStatus);
                  return (
                  <View style={[styles.badge, { backgroundColor: colors.bg }]}>
                    <Text style={[styles.badgeText, { color: colors.fg }]}>
                      {/* CRM conversation status label */}
                      {conversationStatusLabel(convStatus, t)}
                    </Text>
                  </View>
                  );
                })()}
                {!!displayLeadStage && (
                  <View style={[styles.badge, { backgroundColor: withAlpha(displayLeadColor, 0.12) }]}>
                    <Text style={[styles.badgeText, { color: displayLeadColor }]}>
                      {displayLeadStage}
                    </Text>
                  </View>
                )}
                {displayCaseStages.map((cs, idx) => (
                  <View key={`case-${idx}`} style={[styles.badge, { backgroundColor: withAlpha(cs.stageColor || '#0891b2', 0.12) }]}>
                    <Text style={[styles.badgeText, { color: cs.stageColor || '#0891b2' }]}>
                      {cs.stageName}
                    </Text>
                  </View>
                ))}
                {caseInfoArr.length > 2 && (
                  <Text style={{ fontSize: 9, color: theme.colors.onSurfaceVariant }}>+{caseInfoArr.length - 2}</Text>
                )}
                {!!companyName && (
                  <View style={[styles.badge, styles.companyBadge]}>
                    <MaterialCommunityIcons name="domain" size={11} color="#0f766e" style={{ marginEnd: 3 }} />
                    <Text style={[styles.badgeText, { color: '#0f766e' }]} numberOfLines={1}>{companyName}</Text>
                  </View>
                )}
                {item.isCTWA && (
                  <View style={[styles.badge, { backgroundColor: theme.dark ? '#303338' : '#dbeafe' }]}>
                    <MaterialCommunityIcons name="cursor-default-click" size={10} color="#2563eb" style={{ marginEnd: 2 }} />
                    <Text style={[styles.badgeText, { color: '#2563eb' }]}>CTWA</Text>
                  </View>
                )}
              </View>
            )}

            {/* Category + the user's own tags (system tags are filtered out). A few show inline; "+N" opens the rest in place. */}
            {showMetaRow && (
              <View style={[styles.badgesRow, { flexDirection }]}>
                {!!categoryName && (
                  <View style={[styles.badge, styles.categoryChip]}>
                    <MaterialCommunityIcons name="folder-outline" size={11} color="#4338ca" style={{ marginEnd: 3 }} />
                    <Text style={[styles.metaChipText, { color: '#4338ca' }]} numberOfLines={1}>{categoryName}</Text>
                  </View>
                )}
                {visibleTags.map((tag) => (
                  <View key={tag} style={[styles.badge, styles.tagChip, { borderColor: withAlpha(theme.colors.primary, 0.45) }, tagsExpanded && { maxWidth: '100%' }]}>
                    <Text style={[styles.metaChipText, { color: theme.colors.primary, fontWeight: '500' }]} numberOfLines={1}>{tag}</Text>
                  </View>
                ))}
                {hiddenTags.length > 0 && (
                  <Pressable
                    onPress={() => toggleTagRow(item.phoneNumber)}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel={tagsExpanded ? t('chats.showLessTags', 'הצג פחות') : t('chats.showAllTags', 'הצג את כל התיוגים')}
                    style={[styles.badge, { backgroundColor: theme.colors.surfaceVariant }]}
                  >
                    {/* the "+" is a neutral sign: in a Hebrew row it would come out as "3+" - a leading LRM keeps it "+3" */}
                    <Text style={[styles.metaChipText, { color: theme.colors.onSurfaceVariant, fontWeight: '700' }]}>
                      {tagsExpanded ? '▲' : `\u200E+${hiddenTags.length}`}
                    </Text>
                  </Pressable>
                )}
              </View>
            )}

            <View style={[styles.chatBottomRow, { flexDirection }]}>
              <Text
                variant="bodyMedium"
                numberOfLines={1}
                style={[
                  styles.lastMessage,
                  // Hebrew UI: the app forces native RTL, where an explicit textAlign 'right' can flip to the left
                  // (same issue fixed in CallDetailPanel). RTL writing direction + 'auto' aligns the preview to the right.
                  isRTL
                    ? { color: theme.colors.onSurfaceVariant, textAlign: 'auto', writingDirection: 'rtl' }
                    : { color: theme.colors.onSurfaceVariant, textAlign },
                ]}
              >
                {(() => {
                  // A customer who wrote to several numbers shows up for a restricted user too, but the preview of a message
                  // that went through a number that isn't theirs must not leak.
                  const mineNums: string[] = user?.assignedWhatsAppNumbers || [];
                  const lastNum = (item as any).lastFromNumberId;
                  if (mineNums.length > 0 && lastNum && !mineNums.includes(lastNum)
                    && (wabaNumbersList || []).some((n: any) => (n.PhoneNumberId || n.phoneNumberId) === lastNum)) return '—';
                  const msg = (item.lastMessage || '').trim();
                  if (!msg) return '';
                  const lm = msg.toLowerCase();
                  if (/^reacted with\s/i.test(lm)) return '👍 ' + t('chats.reaction', 'הגיב/ה');
                  if (/^(תמונה|image|photo)$/i.test(lm)) return '📷 ' + t('chats.photo', 'תמונה');
                  if (/^(סרטון|וידאו|video)$/i.test(lm)) return '🎬 ' + t('chats.videoMsg', 'סרטון');
                  if (/^(אודיו|audio|voice|הקלטה)$/i.test(lm)) return '🎤 ' + t('chats.audioMsg', 'הודעה קולית');
                  if (/^(מסמך|קובץ|document|file)$/i.test(lm)) return '📄 ' + t('chats.documentMsg', 'מסמך');
                  if (/^(sticker|מדבקה)$/i.test(lm)) return '🏷️ ' + t('chats.sticker', 'מדבקה');
                  if (/^(מיקום|location)$/i.test(lm)) return '📍 ' + t('chats.location', 'מיקום');
                  if (/^(איש קשר|contact)$/i.test(lm)) return '👤 ' + t('chats.contact', 'איש קשר');
                  return msg;
                })()}
              </Text>
              {hasUnread && (
                <View
                  style={[
                    styles.unreadBadge,
                    { backgroundColor: theme.custom.unreadBadge },
                  ]}
                >
                  <Text style={styles.unreadText}>
                    {item.unreadCount > 99 ? '99+' : item.unreadCount}
                  </Text>
                </View>
              )}
              {/* The chat is read but no person has read it (the bot answered last): the unread badge's twin - same circle, same spot, blue, no number. */}
              {showHumanUnreadDot && (
                <View
                  accessible
                  accessibilityRole="image"
                  accessibilityLabel={t('chats.notReviewedByHuman', 'לא נקרא ע"י גורם אנושי')}
                  style={[styles.unreadBadge, { backgroundColor: HUMAN_UNREAD_BLUE }]}
                />
              )}
            </View>
          </View>
        </Pressable>
      );

      // In selection mode, disable swipe so taps toggle selection cleanly.
      if (selectionMode) return row;

      return (
        <Swipeable
          ref={(ref) => {
            if (ref) swipeableRefs.set(item.phoneNumber, ref);
            else swipeableRefs.delete(item.phoneNumber);
          }}
          renderRightActions={() => (
            <View style={{ flexDirection: 'row' }}>
              <Pressable
                onPress={() => handleSingleMarkUnread(item)}
                style={[styles.swipeUnreadBtn, { backgroundColor: theme.colors.primary }]}
              >
                <MaterialCommunityIcons name="email-mark-as-unread" size={22} color="#FFF" />
                <Text style={styles.swipeUnreadLabel}>{t('chats.markUnread', 'לא נקרא')}</Text>
              </Pressable>
              <Pressable
                onPress={() => openRowActions(item)}
                style={[styles.swipeUnreadBtn, { backgroundColor: '#475569' }]}
              >
                <MaterialCommunityIcons name="dots-horizontal" size={22} color="#FFF" />
                <Text style={styles.swipeUnreadLabel}>{t('common.more', 'עוד')}</Text>
              </Pressable>
            </View>
          )}
          overshootRight={false}
          friction={2}
        >
          {row}
        </Swipeable>
      );
    },
    [theme, openChat, flexDirection, textAlign, isRTL, lang, contactLeadMap, contactCaseMap, availableNumbers, wabaNumbersList, t, selectionMode, selectedPhones, toggleSelect, enterSelection, handleSingleMarkUnread, openRowActions, swipeableRefs, currentUserId, messageSla, customersEnabled, expandedTagRows, toggleTagRow],
  );

  const renderEmpty = useCallback(
    () => (
      <View style={styles.emptyContainer}>
        <MaterialCommunityIcons
          name="chat-outline"
          size={72}
          color={theme.colors.onSurfaceVariant}
          style={{ opacity: 0.4 }}
        />
        <Text
          variant="titleMedium"
          style={[styles.emptyTitle, { color: theme.colors.onSurface }]}
        >
          {t('chats.noChats')}
        </Text>
        <Text
          variant="bodyMedium"
          style={{
            color: theme.colors.onSurfaceVariant,
            textAlign: 'center',
          }}
        >
          {t(
            'chats.startConversation',
            'Tap the button below to start a new conversation',
          )}
        </Text>
      </View>
    ),
    [theme, t],
  );

  const searchHeightInterp = searchAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0, 56],
  });

  return (
    <View
      style={[styles.screen, { backgroundColor: theme.colors.background }]}
    >
      {/* Header */}
      <View
        style={[
          styles.header,
          {
            backgroundColor: theme.custom.headerBackground,
            paddingTop: insets.top + 8,
          },
        ]}
      >
        <Text style={styles.headerTitle}>{t('chats.title')}</Text>
        <Pressable
          onPress={toggleSearch}
          hitSlop={8}
          style={({ pressed }) => [
            styles.headerIcon,
            pressed && { opacity: 0.7 },
          ]}
        >
          <MaterialCommunityIcons
            name={searchVisible ? 'close' : 'magnify'}
            size={24}
            color={theme.custom.headerText}
          />
        </Pressable>
      </View>

      {/* Search bar */}
      {searchVisible && (
        <Animated.View
          style={[
            styles.searchWrap,
            {
              height: searchHeightInterp,
              opacity: searchAnim,
              backgroundColor: theme.custom.headerBackground,
            },
          ]}
        >
          <Searchbar
            placeholder={t('chats.searchPlaceholder')}
            value={searchInput}
            onChangeText={setSearchInput}
            returnKeyType="search"
            style={[
              styles.searchbar,
              { backgroundColor: theme.colors.surface },
            ]}
            inputStyle={{
              fontSize: 14,
              paddingVertical: 0,
              alignSelf: 'center',
              minHeight: 0, // Paper's bar-mode input is minHeight 56 - taller than this 40px bar, which pushed the text down
              textAlign: isRTL ? 'right' : 'left',
            }}
            iconColor={theme.colors.onSurfaceVariant}
            autoFocus
          />
        </Animated.View>
      )}

      {/* Saved Views Tabs — order & visibility mirror the web Sidebar (user-configurable, per-org) */}
      <View style={[styles.viewsRow, { backgroundColor: theme.colors.surface, borderBottomColor: theme.colors.outline, flexDirection: scrollRowDirection, alignItems: 'center' }]}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flex: 1 }} contentContainerStyle={[styles.filtersScroll, { flexDirection: scrollRowDirection }]}>
          {visibleViewTabs.map((tab) => {
            const active = activeViewId === tab.id;
            const pinned = pinnedDefaultId === tab.id || (tab.kind === 'saved' && tab.view?.IsPinned === true);
            return (
              <Pressable
                key={tab.id}
                onPress={() => applyViewTab(tab)}
                onLongPress={() => setViewMenuTab(tab)}
                style={[styles.viewTab, active && { borderBottomColor: theme.colors.primary, borderBottomWidth: 2 }]}
              >
                <Text
                  style={[styles.viewTabText, { color: active ? theme.colors.primary : theme.colors.onSurfaceVariant }]}
                  numberOfLines={1}
                >
                  {(pinned ? '📌 ' : '') + (tab.shared ? '👥 ' : '') + tab.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
        {/* Always-visible "+" (save the CURRENT filters + search as a view) and ⚙ (manage views) — kept
            outside the scrolling tabs so adding a view is one obvious tap no matter how many tabs exist. */}
        <Pressable
          onPress={openSaveViewModal}
          accessibilityLabel={vt('הוסף תצוגה', 'Add view')}
          hitSlop={4}
          style={[styles.viewTab, { paddingHorizontal: 12 }]}
        >
          <MaterialCommunityIcons name="plus-circle-outline" size={22} color={theme.colors.primary} />
        </Pressable>
        <Pressable
          onPress={() => setShowViewsSettings(true)}
          accessibilityLabel={vt('ניהול תצוגות', 'Manage views')}
          hitSlop={4}
          style={[styles.viewTab, { paddingHorizontal: 10 }]}
        >
          <MaterialCommunityIcons name="cog-outline" size={20} color={theme.colors.onSurfaceVariant} />
        </Pressable>
      </View>

      {/* Filter chips */}
      <View
        style={[
          styles.filtersRow,
          {
            backgroundColor: theme.colors.surface,
            borderBottomColor: theme.colors.outline,
          },
        ]}
      >
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={[styles.filtersScroll, { flexDirection: scrollRowDirection }]}
        >
          {hasActiveFilters && (
            <Chip
              icon="filter-remove-outline"
              onPress={clearAllFilters}
              compact
              style={[styles.filterChip, { backgroundColor: theme.colors.errorContainer }]}
              textStyle={[styles.filterChipText, { color: theme.colors.error, fontWeight: '600' }]}
            >
              {t('sidebar.clearFilters', 'נקה סינון')}
            </Chip>
          )}
          {/* Channel + WhatsApp-number filters come FIRST (rightmost in Hebrew), before Status. Each only renders when there is more than one option. */}
          {availableChannels.length > 1 && (
            <Menu
              visible={channelMenuVisible}
              onDismiss={() => setChannelMenuVisible(false)}
              anchor={
                <Chip
                  icon="message-text-outline"
                  onPress={() => setChannelMenuVisible(true)}
                  compact
                  style={[
                    styles.filterChip,
                    channelFilter
                      ? { backgroundColor: theme.colors.primaryContainer }
                      : { backgroundColor: theme.colors.surfaceVariant },
                  ]}
                  textStyle={[
                    styles.filterChipText,
                    channelFilter ? { color: theme.colors.primary, fontWeight: '600' } : undefined,
                  ]}
                >
                  {channelFilter ? channelLabel(channelFilter, lang) : t('chats.channel', 'ערוץ')}
                </Chip>
              }
            >
              <Menu.Item
                title={t('common.all', 'הכל')}
                onPress={() => { setChannelFilter(''); setChannelMenuVisible(false); }}
                leadingIcon={!channelFilter ? 'check' : undefined}
              />
              {availableChannels.map((ch) => (
                <Menu.Item
                  key={ch}
                  title={channelLabel(ch, lang)}
                  onPress={() => { setChannelFilter(ch); setChannelMenuVisible(false); }}
                  leadingIcon={channelFilter === ch ? 'check' : undefined}
                />
              ))}
            </Menu>
          )}

          {availableNumbers.length > 1 && (
            <Menu
              visible={numberMenuVisible}
              onDismiss={() => { setNumberMenuVisible(false); setNumberSearchQuery(''); }}
              anchor={
                <Chip
                  icon="phone-outline"
                  onPress={() => setNumberMenuVisible(true)}
                  compact
                  style={[
                    styles.filterChip,
                    numberFilter
                      ? { backgroundColor: theme.colors.primaryContainer }
                      : { backgroundColor: theme.colors.surfaceVariant },
                  ]}
                  textStyle={[
                    styles.filterChipText,
                    numberFilter ? { color: theme.colors.primary, fontWeight: '600' } : undefined,
                  ]}
                >
                  {numberFilter
                    ? (() => {
                        const matched = availableNumbers.find((n) => (n.PhoneNumberId || n.phoneNumberId) === numberFilter);
                        return matched?.Label || matched?.label || matched?.DisplayNumber || matched?.displayNumber || numberFilter.slice(-4);
                      })()
                    : t('chats.phoneNumber', 'מספר')}
                </Chip>
              }
              contentStyle={{ maxHeight: 300 }}
            >
              {availableNumbers.length > 3 && (
                <View style={{ paddingHorizontal: 12, paddingBottom: 6 }}>
                  <TextInput
                    placeholder={t('common.search', 'חיפוש...')}
                    value={numberSearchQuery}
                    onChangeText={setNumberSearchQuery}
                    style={{ fontSize: 13, padding: 6, borderBottomWidth: 1, borderColor: theme.colors.outline }}
                  />
                </View>
              )}
              <ScrollView style={{ maxHeight: 240 }}>
                <Menu.Item
                  title={t('common.all', 'הכל')}
                  onPress={() => { setNumberFilter(''); setNumberMenuVisible(false); setNumberSearchQuery(''); }}
                  leadingIcon={!numberFilter ? 'check' : undefined}
                />
                {availableNumbers
                  .filter((num) => {
                    if (!numberSearchQuery.trim()) return true;
                    const q = numberSearchQuery.toLowerCase();
                    const display = (num.Label || num.label || num.DisplayNumber || num.displayNumber || '').toLowerCase();
                    const id = (num.PhoneNumberId || num.phoneNumberId || '').toLowerCase();
                    return display.includes(q) || id.includes(q);
                  })
                  .map((num) => {
                    const id = num.PhoneNumberId || num.phoneNumberId || '';
                    const display = num.Label || num.label || num.DisplayNumber || num.displayNumber || id;
                    return (
                      <Menu.Item
                        key={id}
                        title={display}
                        onPress={() => { setNumberFilter(id); setNumberMenuVisible(false); setNumberSearchQuery(''); }}
                        leadingIcon={numberFilter === id ? 'check' : undefined}
                      />
                    );
                  })}
              </ScrollView>
            </Menu>
          )}
          {/* Quick filters — same chips as the web sidebar (unread / mine already live in the view tabs above). */}
          {QUICK_STATUS_CHIPS.map((s) => (
            <QuickFilterChip
              key={s.value}
              label={t(s.labelKey, s.fallback)}
              color={s.color}
              colorLabel
              active={!!viewFilters?.status.includes(s.value)}
              onPress={() => toggleStatusChip(s.value)}
              rowDirection={scrollRowDirection}
              theme={theme}
            />
          ))}
          {slaEnabled && (
            <QuickFilterChip
              label={t('chats.slaBreached', 'בחריגה')}
              color="#dc2626"
              icon="clock-alert-outline"
              count={slaBreachedCount}
              active={!!viewFilters?.slaBreached}
              onPress={() => toggleFlagChip('slaBreached')}
              rowDirection={scrollRowDirection}
              theme={theme}
            />
          )}
          <QuickFilterChip
            label={t('chats.notReviewedByHuman', 'לא נקרא ע"י גורם אנושי')}
            color={HUMAN_UNREAD_BLUE}
            dot
            active={!!viewFilters?.notReviewedByHuman}
            onPress={() => toggleFlagChip('notReviewedByHuman')}
            rowDirection={scrollRowDirection}
            theme={theme}
          />
          <QuickFilterChip
            label={t('chats.internalUnreadMine', 'הודעות פנימיות שלא נקראו (אליי)')}
            color="#9333ea"
            icon="message-lock-outline"
            count={internalUnreadMineCount}
            active={!!viewFilters?.internalMessages}
            onPress={() => toggleFlagChip('internalMessages')}
            rowDirection={scrollRowDirection}
            theme={theme}
          />

          {categories.length > 1 && (
            <Menu
              visible={categoryMenuVisible}
              onDismiss={() => setCategoryMenuVisible(false)}
              anchor={
                <Chip
                  icon="tag-outline"
                  onPress={() => setCategoryMenuVisible(true)}
                  compact
                  style={[
                    styles.filterChip,
                    categoryFilter !== 'all'
                      ? { backgroundColor: theme.colors.primaryContainer }
                      : { backgroundColor: theme.colors.surfaceVariant },
                  ]}
                  textStyle={[
                    styles.filterChipText,
                    categoryFilter !== 'all' && { color: theme.colors.primary, fontWeight: '600' },
                  ]}
                >
                  {categoryFilter === 'all' ? t('chats.category') : categoryFilter}
                </Chip>
              }
            >
              {categories.map((c) => (
                <Menu.Item
                  key={c}
                  title={c === 'all' ? t('common.all') : c}
                  onPress={() => { setCategoryFilter(c); setCategoryMenuVisible(false); }}
                  leadingIcon={categoryFilter === c ? 'check' : undefined}
                />
              ))}
            </Menu>
          )}

          {owners.length > 1 && (
            <Menu
              visible={ownerMenuVisible}
              onDismiss={() => setOwnerMenuVisible(false)}
              anchor={
                <Chip
                  icon="account-outline"
                  onPress={() => setOwnerMenuVisible(true)}
                  compact
                  style={[
                    styles.filterChip,
                    ownerFilter !== 'all'
                      ? { backgroundColor: theme.colors.primaryContainer }
                      : { backgroundColor: theme.colors.surfaceVariant },
                  ]}
                  textStyle={[
                    styles.filterChipText,
                    ownerFilter !== 'all' && { color: theme.colors.primary, fontWeight: '600' },
                  ]}
                >
                  {ownerFilter === 'all' ? t('chats.owner') : ownerFilterLabel}
                </Chip>
              }
            >
              {owners.map((o) => (
                <Menu.Item
                  key={o.id}
                  title={o.id === 'all' ? t('common.all') : o.label}
                  onPress={() => { setOwnerFilter(o.id); setOwnerMenuVisible(false); }}
                  leadingIcon={ownerFilter === o.id ? 'check' : undefined}
                />
              ))}
            </Menu>
          )}

          {contactGroups.length > 0 && (
            <Menu
              visible={groupMenuVisible}
              onDismiss={() => setGroupMenuVisible(false)}
              anchor={
                <Chip
                  icon="account-multiple-outline"
                  onPress={() => setGroupMenuVisible(true)}
                  compact
                  style={[
                    styles.filterChip,
                    groupFilter.length > 0
                      ? { backgroundColor: theme.colors.primaryContainer }
                      : { backgroundColor: theme.colors.surfaceVariant },
                  ]}
                  textStyle={[
                    styles.filterChipText,
                    groupFilter.length > 0 && { color: theme.colors.primary, fontWeight: '600' },
                  ]}
                >
                  {groupFilter.length > 0 ? `${t('chats.groups', 'קבוצות')} (${groupFilter.length})` : t('chats.groups', 'קבוצות')}
                </Chip>
              }
            >
              <Menu.Item
                title={t('common.all')}
                onPress={() => { setGroupFilter([]); setGroupMenuVisible(false); }}
                leadingIcon={groupFilter.length === 0 ? 'check' : undefined}
              />
              {contactGroups.map((g) => (
                <Menu.Item
                  key={g}
                  title={g}
                  onPress={() => {
                    setGroupFilter((prev) => prev.includes(g) ? prev.filter((x) => x !== g) : [...prev, g]);
                  }}
                  leadingIcon={groupFilter.includes(g) ? 'check' : undefined}
                />
              ))}
            </Menu>
          )}

          {leadStages.length > 0 && (
            <Menu
              visible={leadStageMenuVisible}
              onDismiss={() => setLeadStageMenuVisible(false)}
              anchor={
                <Chip
                  icon="trending-up"
                  onPress={() => setLeadStageMenuVisible(true)}
                  compact
                  style={[
                    styles.filterChip,
                    leadStageFilter.length > 0
                      ? { backgroundColor: theme.colors.primaryContainer }
                      : { backgroundColor: theme.colors.surfaceVariant },
                  ]}
                  textStyle={[
                    styles.filterChipText,
                    leadStageFilter.length > 0 && { color: theme.colors.primary, fontWeight: '600' },
                  ]}
                >
                  {leadStageFilter.length > 0 ? `${t('chats.leadStage', 'שלב ליד')} (${leadStageFilter.length})` : t('chats.leadStage', 'שלב ליד')}
                </Chip>
              }
            >
              <Menu.Item
                title={t('common.all')}
                onPress={() => { setLeadStageFilter([]); setLeadStageMenuVisible(false); }}
                leadingIcon={leadStageFilter.length === 0 ? 'check' : undefined}
              />
              {leadStages.map((s) => (
                <Menu.Item
                  key={s.id}
                  title={s.name}
                  onPress={() => {
                    setLeadStageFilter((prev) => prev.includes(s.id) ? prev.filter((x) => x !== s.id) : [...prev, s.id]);
                  }}
                  leadingIcon={leadStageFilter.includes(s.id) ? 'check' : undefined}
                />
              ))}
            </Menu>
          )}

          {caseStages.length > 0 && (
            <Menu
              visible={caseStageMenuVisible}
              onDismiss={() => setCaseStageMenuVisible(false)}
              anchor={
                <Chip
                  icon="folder-outline"
                  onPress={() => setCaseStageMenuVisible(true)}
                  compact
                  style={[
                    styles.filterChip,
                    caseStageFilter.length > 0
                      ? { backgroundColor: theme.colors.primaryContainer }
                      : { backgroundColor: theme.colors.surfaceVariant },
                  ]}
                  textStyle={[
                    styles.filterChipText,
                    caseStageFilter.length > 0 && { color: theme.colors.primary, fontWeight: '600' },
                  ]}
                >
                  {caseStageFilter.length > 0 ? `${t('chats.caseStage', 'שלב פנייה')} (${caseStageFilter.length})` : t('chats.caseStage', 'שלב פנייה')}
                </Chip>
              }
            >
              <Menu.Item
                title={t('common.all')}
                onPress={() => { setCaseStageFilter([]); setCaseStageMenuVisible(false); }}
                leadingIcon={caseStageFilter.length === 0 ? 'check' : undefined}
              />
              {caseStages.map((s) => (
                <Menu.Item
                  key={s.id}
                  title={s.name}
                  onPress={() => {
                    setCaseStageFilter((prev) => prev.includes(s.id) ? prev.filter((x) => x !== s.id) : [...prev, s.id]);
                  }}
                  leadingIcon={caseStageFilter.includes(s.id) ? 'check' : undefined}
                />
              ))}
            </Menu>
          )}

          <Menu
            visible={activityMenuVisible}
            onDismiss={() => setActivityMenuVisible(false)}
            anchor={
              <Chip
                icon="clock-outline"
                onPress={() => setActivityMenuVisible(true)}
                compact
                style={[
                  styles.filterChip,
                  activityFilter
                    ? { backgroundColor: theme.colors.primaryContainer }
                    : { backgroundColor: theme.colors.surfaceVariant },
                ]}
                textStyle={[
                  styles.filterChipText,
                  activityFilter && { color: theme.colors.primary, fontWeight: '600' },
                ]}
              >
                {activityFilter ? activityLabel : t('sidebar.filterByTime', 'סינון לפי זמן')}
              </Chip>
            }
          >
            <Menu.Item
              title={t('common.all', 'הכל')}
              onPress={() => { setActivityFilter(''); setActivityMenuVisible(false); }}
              leadingIcon={!activityFilter ? 'check' : undefined}
            />
            {ACTIVITY_OPTIONS.map((o) => (
              <Menu.Item
                key={o.id}
                title={o.label}
                onPress={() => { setActivityFilter(o.id); setActivityMenuVisible(false); }}
                leadingIcon={activityFilter === o.id ? 'check' : undefined}
              />
            ))}
          </Menu>

        </ScrollView>
      </View>

      {/* Selection header (multi-select mode) */}
      {selectionMode && (
        <View style={[styles.selectionBar, { backgroundColor: theme.colors.primary, flexDirection }]}>
          <IconButton icon="close" size={22} iconColor="#FFF" onPress={exitSelection} style={{ margin: 0 }}  accessibilityLabel="close"/>
          <Text style={styles.selectionCount}>
            {selectedPhones.length} {t('sidebar.selected', 'נבחרו')}
          </Text>
          <View style={{ flex: 1 }} />
          <Pressable onPress={toggleSelectAll} style={styles.selectAllBtn}>
            <MaterialCommunityIcons
              name={allSelected ? 'checkbox-multiple-marked' : 'checkbox-multiple-blank-outline'}
              size={20}
              color="#FFF"
            />
            <Text style={styles.selectAllLabel}>{t('sidebar.selectAll', 'בחר הכל')}</Text>
          </Pressable>
        </View>
      )}

      <OfflineBanner />

      {/* Chat list */}
      <FlashList
        ref={listRef}
        data={displayedChats}
        renderItem={renderChatItem}
        keyExtractor={chatKeyExtractor}
        ItemSeparatorComponent={ChatDivider}
        ListEmptyComponent={
          isLoadingChats && chats.length === 0 ? (
            <View style={styles.loadingContainer}>
              <ActivityIndicator size="large" color={theme.colors.primary} />
              <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant, marginTop: 12 }}>
                {t('common.loading')}
              </Text>
            </View>
          ) : (
            renderEmpty()
          )
        }
        ListFooterComponent={
          hasMoreChats ? (
            <ActivityIndicator size="small" color={theme.colors.primary} style={{ marginVertical: 12 }} />
          ) : null
        }
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            colors={[theme.colors.primary]}
            tintColor={theme.colors.primary}
          />
        }
        onEndReached={onEndReachedChats}
        onEndReachedThreshold={0.4}
        contentContainerStyle={styles.listContent}
        // FlashList v2 keeps the currently visible row in place when rows are inserted ABOVE it (enabled by default, meant for
        // chat bubbles). Here that is exactly the bug: after the app was closed, the cached list from last time is on screen,
        // the fresh load prepends the newer conversations, and the list stays on the old top row — the new ones are hidden above
        // the viewport until you scroll up. This list is newest-first, so it must always grow downward from the top.
        maintainVisibleContentPosition={{ disabled: true }}
      />

      {!selectionMode && (
        <FAB
          icon="message-plus"
          onPress={() => setNewChatVisible(true)}
          style={[
            styles.fab,
            {
              backgroundColor: theme.colors.primary,
              bottom: insets.bottom + 16,
              left: isRTL ? 16 : undefined,
              right: isRTL ? undefined : 16,
            },
          ]}
          color="#FFFFFF"
        />
      )}

      {/* Bulk action bar (multi-select mode) — mirrors the web sidebar bulk toolbar */}
      {selectionMode && selectedPhones.length > 0 && (
        <View
          style={[
            styles.bulkBar,
            { backgroundColor: theme.colors.surface, paddingBottom: insets.bottom + 8, borderTopColor: theme.colors.outlineVariant },
          ]}
        >
          <Pressable style={styles.bulkBtn} onPress={openBulkSend} disabled={bulkBusy}>
            <MaterialCommunityIcons name="send" size={22} color={theme.colors.primary} />
            <Text style={[styles.bulkBtnLabel, { color: theme.colors.onSurface }]}>{t('sidebar.sendMessage', 'שלח הודעה')}</Text>
          </Pressable>
          <Pressable style={styles.bulkBtn} onPress={openBulkOwner} disabled={bulkBusy}>
            <MaterialCommunityIcons name="account-switch-outline" size={22} color={theme.colors.primary} />
            <Text style={[styles.bulkBtnLabel, { color: theme.colors.onSurface }]}>{t('sidebar.assignOwner', 'שיוך נציג')}</Text>
          </Pressable>
          <Pressable style={styles.bulkBtn} onPress={() => setShowBulkStatusModal(true)} disabled={bulkBusy}>
            <MaterialCommunityIcons name="swap-horizontal" size={22} color={theme.colors.primary} />
            <Text style={[styles.bulkBtnLabel, { color: theme.colors.onSurface }]}>{t('chats.status', 'סטטוס')}</Text>
          </Pressable>
          <Menu
            visible={showBulkMoreMenu}
            onDismiss={() => setShowBulkMoreMenu(false)}
            anchor={
              <Pressable style={styles.bulkBtn} onPress={() => setShowBulkMoreMenu(true)} disabled={bulkBusy}>
                <MaterialCommunityIcons name="dots-horizontal" size={22} color={theme.colors.primary} />
                <Text style={[styles.bulkBtnLabel, { color: theme.colors.onSurface }]}>{t('common.more', 'עוד')}</Text>
              </Pressable>
            }
          >
            <Menu.Item leadingIcon="tag-outline" onPress={openBulkCategory} title={t('chats.category', 'קטגוריה')} />
            <Menu.Item leadingIcon="account-star-outline" onPress={() => openBulkStage('lead')} title={isRTL ? 'עדכן שלב ליד' : 'Update lead stage'} />
            <Menu.Item leadingIcon="briefcase-edit-outline" onPress={() => openBulkStage('case')} title={isRTL ? 'עדכן שלב פנייה' : 'Update case stage'} />
            <Menu.Item leadingIcon="email-check-outline" onPress={handleBulkMarkRead} title={t('chats.markRead', 'סמן כנקרא')} />
            <Menu.Item leadingIcon="email-mark-as-unread" onPress={() => { setShowBulkMoreMenu(false); handleBulkMarkUnread(); }} title={t('chats.markUnread', 'סמן כלא נקרא')} />
          </Menu>
          {bulkBusy && <ActivityIndicator size="small" color={theme.colors.primary} style={{ marginStart: 8 }} />}
        </View>
      )}

      <Portal>
        <Modal
          visible={newChatVisible}
          onDismiss={() => { setNewChatVisible(false); setNewChatPhone(''); }}
          contentContainerStyle={[styles.newChatModal, { backgroundColor: theme.colors.surface, maxHeight: '80%' }]}
        >
          <Text variant="titleMedium" style={{ color: theme.colors.onSurface, marginBottom: 12, fontWeight: '700' }}>
            {t('chats.newChat', 'שיחה חדשה')}
          </Text>
          <PaperInput
            label={t('chats.searchOrPhone', 'חפש איש קשר או הקלד מספר')}
            value={newChatPhone}
            onChangeText={setNewChatPhone}
            mode="outlined"
            left={<PaperInput.Icon icon={newChatIsPhoneMode ? 'phone' : 'magnify'} />}
            error={newChatIsPhoneMode && !newChatPhoneValid}
            style={{ marginBottom: 0 }}
          />
          {newChatIsPhoneMode ? (
            <HelperText type={newChatPhoneValid ? 'info' : 'error'} visible>
              {newChatPhoneValid
                ? t('chats.willSendTo', { number: newChatNormalizedPhone, defaultValue: `יישלח אל: ${newChatNormalizedPhone}` })
                : t('chats.invalidPhone', 'מספר לא תקין. הזן מספר מלא כולל קידומת מדינה, לדוגמה 972505278310')}
            </HelperText>
          ) : (
            <View style={{ marginBottom: 8 }} />
          )}
          {/* Contact suggestions from existing chats */}
          {newChatPhone.trim().length >= 2 && (
            <ScrollView style={{ maxHeight: 200, marginBottom: 12 }}>
              {chats
                .filter(c => {
                  const q = newChatPhone.trim().toLowerCase();
                  return (c.contactName || '').toLowerCase().includes(q) ||
                    (c.phoneNumber || '').includes(q);
                })
                .slice(0, 10)
                .map(c => (
                  <Pressable
                    key={c.phoneNumber}
                    onPress={() => {
                      setNewChatVisible(false);
                      setNewChatPhone('');
                      router.push({ pathname: `/(tabs)/chats/${c.phoneNumber}`, params: numberFilter ? { defaultWabaNumber: numberFilter } : undefined });
                    }}
                    style={{ flexDirection, alignItems: 'center', paddingVertical: 10, paddingHorizontal: 8, gap: 10, borderBottomWidth: 0.5, borderBottomColor: theme.colors.outlineVariant }}
                  >
                    <Avatar.Text size={36} label={getInitials(c.contactName)} style={{ backgroundColor: theme.colors.primaryContainer }} labelStyle={{ color: theme.colors.primary, fontSize: 14 }} />
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: theme.colors.onSurface, fontWeight: '600', textAlign }}>{c.contactName || c.phoneNumber}</Text>
                      <Text style={{ color: theme.colors.onSurfaceVariant, fontSize: 12, textAlign }}>{c.phoneNumber}</Text>
                    </View>
                  </Pressable>
                ))}
            </ScrollView>
          )}
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
            <Button mode="outlined" onPress={() => { setNewChatVisible(false); setNewChatPhone(''); }}>
              {t('common.cancel')}
            </Button>
            <Button
              mode="contained"
              disabled={!newChatPhoneValid}
              onPress={() => {
                const phone = cleanPhoneNumber(newChatPhone, DEFAULT_COUNTRY.dial);
                if (isValidNormalizedPhone(phone)) {
                  setNewChatVisible(false);
                  setNewChatPhone('');
                  router.push(`/(tabs)/chats/${phone}`);
                }
              }}
            >
              {t('chats.startChat', 'התחל שיחה')}
            </Button>
          </View>
        </Modal>

        {/* Views Settings — reorder, hide/show, and delete (personal only) */}
        {/* NOTE: react-native-paper's Modal is not a portal - modals stack by JSX order (later = on top). This one must stay
            ABOVE the Save/Rename/Per-tab modals in the file so the ⋮ menu and rename dialog opened from here show on top of it. */}
        <Modal
          visible={showViewsSettings}
          onDismiss={() => setShowViewsSettings(false)}
          contentContainerStyle={[{ backgroundColor: theme.colors.surface, flex: 1, margin: 0, padding: 20, borderRadius: 0 }]}
        >
          <Text variant="titleMedium" style={{ color: theme.colors.onSurface, marginBottom: 4, fontWeight: '700', textAlign }}>
            {t('sidebar.manageViews', 'ניהול תצוגות')}
          </Text>
          <Text style={{ color: theme.colors.onSurfaceVariant, marginBottom: 12, fontSize: 12, textAlign }}>
            {vt('שנה סדר, הסתר או הצג תצוגות. ⋮ לפעולות נוספות (שינוי שם, עדכון, ברירת מחדל). מחיקה — רק ליוצר התצוגה או למנהל.', 'Reorder, hide or show views. ⋮ for more actions (rename, update, default). Only the creator or an admin can delete.')}
          </Text>
          <ScrollView style={{ flex: 1 }}>
            {orderedViewTabs.map((tab, idx) => {
              const hidden = isViewHidden(tab.id);
              return (
                <View
                  key={tab.id}
                  style={[
                    { flexDirection, alignItems: 'center', paddingVertical: 8, gap: 4 },
                    idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.outline },
                  ]}
                >
                  <View style={{ flexDirection: 'column' }}>
                    <IconButton accessibilityLabel="chevron up"
                      icon="chevron-up"
                      size={20}
                      disabled={idx === 0}
                      onPress={() => moveViewTab(tab.id, -1)}
                      style={{ margin: 0, height: 22 }}
                    />
                    <IconButton accessibilityLabel="chevron down"
                      icon="chevron-down"
                      size={20}
                      disabled={idx === orderedViewTabs.length - 1}
                      onPress={() => moveViewTab(tab.id, 1)}
                      style={{ margin: 0, height: 22 }}
                    />
                  </View>
                  {/* Tapping the name opens the same actions menu as the ⋮ button */}
                  <Pressable style={{ flex: 1, paddingVertical: 10 }} onPress={() => setViewMenuTab(tab)}>
                    <Text
                      style={{
                        color: hidden ? theme.colors.onSurfaceVariant : theme.colors.onSurface,
                        textAlign,
                        opacity: hidden ? 0.5 : 1,
                      }}
                      numberOfLines={2}
                    >
                      {(tab.shared ? '👥 ' : '') + tab.label}
                      {tab.kind === 'builtin' || tab.shared
                        ? `  ·  ${t('sidebar.organizationView', 'ארגון')}`
                        : ''}
                    </Text>
                  </Pressable>
                  <IconButton
                    icon={hidden ? 'eye-off-outline' : 'eye-outline'}
                    size={20}
                    iconColor={hidden ? theme.colors.onSurfaceVariant : theme.colors.primary}
                    onPress={() => toggleHideView(tab.id)}
                    style={{ margin: 0 }}
                  />
                  <IconButton accessibilityLabel="dots vertical"
                    icon="dots-vertical"
                    size={20}
                    iconColor={theme.colors.onSurfaceVariant}
                    onPress={() => setViewMenuTab(tab)}
                    style={{ margin: 0 }}
                  />
                  {tab.deletable && (
                    <IconButton accessibilityLabel="trash can"
                      icon="trash-can-outline"
                      size={20}
                      iconColor={theme.colors.error}
                      onPress={() => deleteSavedView(tab.id)}
                      style={{ margin: 0 }}
                    />
                  )}
                </View>
              );
            })}
          </ScrollView>
          {/* Personal override indicator + reset to the org default order */}
          {hasPersonalOrder && (
            <View style={{ flexDirection, alignItems: 'center', marginTop: 8, gap: 6 }}>
              <MaterialCommunityIcons name="account-cog-outline" size={16} color={theme.colors.onSurfaceVariant} />
              <Text style={{ color: theme.colors.onSurfaceVariant, fontSize: 12, flex: 1, textAlign }}>
                {t('sidebar.personalOrderActive', 'הסדר שלך גובר על סדר הארגון')}
              </Text>
              <Button mode="text" compact onPress={resetToOrgViewOrder}>
                {t('sidebar.resetToOrgOrder', 'אפס לסדר הארגון')}
              </Button>
            </View>
          )}
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 12, gap: 8 }}>
            {userIsAdmin ? (
              <Button
                mode="outlined"
                icon="office-building-outline"
                loading={savingOrgOrder}
                disabled={savingOrgOrder}
                onPress={saveOrgViewOrder}
                style={{ flex: 1 }}
              >
                {t('sidebar.saveForOrg', 'שמור לארגון')}
              </Button>
            ) : <View style={{ flex: 1 }} />}
            <Button mode="contained" onPress={() => setShowViewsSettings(false)}>
              {t('common.done', 'סיום')}
            </Button>
          </View>
        </Modal>

        {/* Save View Modal */}
        <Modal
          visible={showSaveViewModal}
          onDismiss={closeSaveViewModal}
          contentContainerStyle={[styles.newChatModal, { backgroundColor: theme.colors.surface }]}
        >
          <Text variant="titleMedium" style={{ color: theme.colors.onSurface, marginBottom: 6, textAlign }}>
            {editableActiveView
              ? vt('שמירת שינויים בתצוגה', 'Save view changes')
              : t('sidebar.saveCurrentView', 'שמור תצוגה נוכחית')}
          </Text>
          <Text style={{ color: theme.colors.onSurfaceVariant, fontSize: 12, marginBottom: 12, textAlign }}>
            {editableActiveView
              ? vt(`שינית את "${editableActiveView.Name}" — עדכן אותה, או שמור כתצוגה חדשה בשם אחר.`, `You changed "${editableActiveView.Name}" — update it, or save as a new view with a different name.`)
              : vt('הסינון הנוכחי (כולל טקסט החיפוש) יישמר כתצוגה חדשה, גם באתר.', 'The current filters (including the search text) are saved as a new view, also on the web.')}
          </Text>
          <PaperInput
            label={t('sidebar.viewName', 'שם התצוגה')}
            value={newViewName}
            onChangeText={(v) => { setNewViewName(v); if (saveViewError) setSaveViewError(''); }}
            mode="outlined"
            error={!!saveViewError}
            autoFocus
            style={{ marginBottom: saveViewError ? 0 : 12 }}
          />
          {!!saveViewError && <HelperText type="error" visible style={{ marginBottom: 8 }}>{saveViewError}</HelperText>}
          {userIsAdmin && (
            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 16 }}>
              <Chip
                selected={saveViewVisibility === 'personal'}
                onPress={() => setSaveViewVisibility('personal')}
                compact
                style={{ backgroundColor: saveViewVisibility === 'personal' ? theme.colors.primaryContainer : theme.colors.surfaceVariant }}
              >
                {t('sidebar.onlyMe', 'רק לי')}
              </Chip>
              <Chip
                selected={saveViewVisibility === 'shared'}
                onPress={() => setSaveViewVisibility('shared')}
                compact
                style={{ backgroundColor: saveViewVisibility === 'shared' ? theme.colors.primaryContainer : theme.colors.surfaceVariant }}
              >
                {t('sidebar.everyone', 'לכולם')}
              </Chip>
              {saveViewVisibility === 'selected' && (
                <Chip selected compact style={{ backgroundColor: theme.colors.primaryContainer }}>
                  {vt('משתמשים נבחרים', 'Selected users')}
                </Chip>
              )}
            </View>
          )}
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 8 }}>
            <Button mode="outlined" onPress={closeSaveViewModal} disabled={savingView}>
              {t('common.cancel')}
            </Button>
            {editableActiveView && (
              <Button mode="contained" disabled={!newViewName.trim() || savingView} loading={savingView} onPress={updateActiveView}>
                {vt('עדכן תצוגה', 'Update view')}
              </Button>
            )}
            <Button
              mode={editableActiveView ? 'outlined' : 'contained'}
              disabled={!newViewName.trim() || savingView}
              loading={savingView && !editableActiveView}
              onPress={saveCurrentView}
            >
              {editableActiveView ? vt('שמור כחדשה', 'Save as new') : t('common.save', 'שמור')}
            </Button>
          </View>
        </Modal>

        {/* Rename a view */}
        <Modal
          visible={!!renameViewTarget}
          onDismiss={() => setRenameViewTarget(null)}
          contentContainerStyle={[styles.newChatModal, { backgroundColor: theme.colors.surface }]}
        >
          <Text variant="titleMedium" style={{ color: theme.colors.onSurface, marginBottom: 12, textAlign }}>
            {vt('שנה שם לתצוגה', 'Rename view')}
          </Text>
          <PaperInput
            label={t('sidebar.viewName', 'שם התצוגה')}
            value={renameViewText}
            onChangeText={setRenameViewText}
            mode="outlined"
            autoFocus
            style={{ marginBottom: 12 }}
          />
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
            <Button mode="outlined" onPress={() => setRenameViewTarget(null)}>{t('common.cancel')}</Button>
            <Button mode="contained" disabled={!renameViewText.trim()} onPress={submitRenameView}>
              {t('common.save', 'שמור')}
            </Button>
          </View>
        </Modal>

        {/* Per-tab actions (long-press a tab, or ⋮ in the manage sheet) — mirrors the web's tab context menu */}
        <Modal
          visible={!!viewMenuTab}
          onDismiss={() => setViewMenuTab(null)}
          contentContainerStyle={[styles.newChatModal, { backgroundColor: theme.colors.surface, maxHeight: '80%' }]}
        >
          {(() => {
            const tab = viewMenuTab;
            if (!tab) return null;
            const view = tab.kind === 'saved' ? savedViews.find((v) => v.id === tab.id) || tab.view : undefined;
            const manage = tab.kind === 'saved' && canManageView(view);
            const orgScoped = tab.kind === 'builtin' || tab.shared;
            const isActiveTab = activeViewId === tab.id;
            const close = () => setViewMenuTab(null);
            const rows: { icon: string; label: string; danger?: boolean; onPress: () => void }[] = [];
            rows.push({
              icon: 'pin-outline',
              label: pinnedDefaultId === tab.id ? vt('בטל ברירת מחדל שלי', 'Unset my default') : vt('הצמד כברירת מחדל עבורי', 'Pin as my default'),
              onPress: () => togglePinnedDefault(tab.id),
            });
            if (userIsAdmin) {
              rows.push({
                icon: 'account-group-outline',
                label: orgDefaultViewId === tab.id ? vt('בטל ברירת מחדל לכולם', 'Unset default for everyone') : vt('הצמד כברירת מחדל לכולם', 'Pin as default for everyone'),
                onPress: () => toggleOrgDefaultView(tab.id),
              });
            }
            if (tab.kind === 'saved' && view && manage) {
              // Only offered on the open tab (like the web): "current filters" must be this view's own + edits.
              if (isActiveTab) {
                rows.push({ icon: 'refresh', label: vt('עדכן תצוגה (לפי הסינון הנוכחי)', 'Update view (with current filters)'), onPress: () => updateViewWithCurrent(view) });
              }
              rows.push({ icon: 'pencil-outline', label: vt('שנה שם', 'Rename'), onPress: () => openRenameView(view) });
              if (userIsAdmin) {
                const vis = view.Visibility || (view as any).visibility || 'personal';
                rows.push({
                  icon: vis === 'personal' ? 'account-group-outline' : 'lock-outline',
                  label: vis === 'personal' ? vt('שתף עם כולם', 'Share with everyone') : vt('הפוך לאישי (רק לי)', 'Make personal (only me)'),
                  onPress: () => toggleViewShared(view),
                });
              }
            }
            if (tab.kind === 'builtin' && userIsAdmin && isActiveTab) {
              rows.push({
                icon: 'content-save-cog-outline',
                label: vt('עדכן תצוגת מערכת לכולם (לפי הסינון הנוכחי)', 'Update system view for everyone (current filters)'),
                onPress: () => saveBuiltInOverride(tab.id, buildCurrentFilters()),
              });
            }
            if (tab.kind === 'builtin' && userIsAdmin && orgViewOverrides[tab.id]) {
              rows.push({
                icon: 'restore',
                label: vt('אפס תצוגת מערכת לברירת מחדל', 'Reset system view to default'),
                onPress: () => saveBuiltInOverride(tab.id, null),
              });
            }
            rows.push({
              icon: hiddenViewIds.includes(tab.id) || (orgHiddenViewIds.includes(tab.id) && orgViewShownForMe.includes(tab.id)) ? 'eye-outline' : 'eye-off-outline',
              label: isViewHidden(tab.id) ? vt('הצג עבורי', 'Show for me') : vt('הסתר עבורי', 'Hide for me'),
              onPress: () => toggleHideView(tab.id),
            });
            if (userIsAdmin && orgScoped) {
              rows.push({
                icon: 'earth',
                label: orgHiddenViewIds.includes(tab.id) ? vt('בטל הסתרה לכל הארגון', 'Unhide for the whole org') : vt('הסתר לכל הארגון', 'Hide for the whole org'),
                onPress: () => toggleOrgHiddenView(tab.id),
              });
            }
            if (manage) {
              rows.push({ icon: 'trash-can-outline', label: vt('מחק', 'Delete'), danger: true, onPress: () => deleteSavedView(tab.id) });
            }
            return (
              <>
                <Text variant="titleMedium" style={{ color: theme.colors.onSurface, marginBottom: 8, fontWeight: '700', textAlign }} numberOfLines={1}>
                  {tab.label}
                </Text>
                <ScrollView style={{ maxHeight: 420 }}>
                  {rows.map((r, i) => (
                    <Pressable
                      key={`${r.icon}-${i}`}
                      onPress={() => { close(); r.onPress(); }}
                      style={({ pressed }) => [
                        { flexDirection, alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 8, borderRadius: 8 },
                        pressed && { backgroundColor: theme.colors.surfaceVariant },
                      ]}
                    >
                      <MaterialCommunityIcons name={r.icon as any} size={20} color={r.danger ? theme.colors.error : theme.colors.onSurfaceVariant} />
                      <Text style={{ flex: 1, textAlign, color: r.danger ? theme.colors.error : theme.colors.onSurface }}>{r.label}</Text>
                    </Pressable>
                  ))}
                </ScrollView>
              </>
            );
          })()}
        </Modal>

        {/* Bulk: Assign Owner */}
        <Modal
          visible={showBulkOwnerModal}
          onDismiss={() => setShowBulkOwnerModal(false)}
          contentContainerStyle={[styles.newChatModal, { backgroundColor: theme.colors.surface, maxHeight: '70%' }]}
        >
          <Text variant="titleMedium" style={{ color: theme.colors.onSurface, marginBottom: 12, fontWeight: '700', textAlign }}>
            {t('sidebar.assignOwner', 'שיוך נציג')} ({selectedPhones.length})
          </Text>
          {loadingBulkOwners ? (
            <ActivityIndicator style={{ marginVertical: 20 }} color={theme.colors.primary} />
          ) : (
            <ScrollView style={{ maxHeight: 360 }}>
              {bulkOwners.map((owner) => {
                const ownerId = owner.uID || owner.userId || owner.id || '';
                const ownerName = owner.UserName || owner.fullname || owner.displayName || owner.email || ownerId;
                return (
                  <Pressable
                    key={ownerId}
                    onPress={() => handleBulkAssignOwner(ownerId, ownerName)}
                    disabled={bulkBusy}
                    style={({ pressed }) => [
                      { flexDirection, alignItems: 'center', paddingVertical: 12, paddingHorizontal: 8, gap: 12, borderRadius: 8 },
                      pressed && { backgroundColor: theme.colors.surfaceVariant },
                    ]}
                  >
                    <Avatar.Text
                      size={36}
                      label={getInitials(ownerName)}
                      style={{ backgroundColor: theme.colors.primaryContainer }}
                      labelStyle={{ fontSize: 14, color: theme.colors.primary }}
                    />
                    <Text variant="bodyMedium" style={{ color: theme.colors.onSurface, fontWeight: '600', flex: 1, textAlign }}>
                      {ownerName}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          )}
        </Modal>

        {/* Bulk: Update Status */}
        <Modal
          visible={showBulkStatusModal}
          onDismiss={() => setShowBulkStatusModal(false)}
          contentContainerStyle={[styles.newChatModal, { backgroundColor: theme.colors.surface }]}
        >
          <Text variant="titleMedium" style={{ color: theme.colors.onSurface, marginBottom: 12, fontWeight: '700', textAlign }}>
            {t('chats.status', 'סטטוס')} ({selectedPhones.length})
          </Text>
          {BULK_STATUS_OPTIONS.map((status) => {
            const normalized = normalizeConversationStatus(status);
            const colors = conversationStatusColors(normalized);
            return (
              <Pressable
                key={status}
                onPress={() => handleBulkStatus(status)}
                disabled={bulkBusy}
                style={({ pressed }) => [
                  { flexDirection, alignItems: 'center', paddingVertical: 12, paddingHorizontal: 8, gap: 12, borderRadius: 8 },
                  pressed && { backgroundColor: theme.colors.surfaceVariant },
                ]}
              >
                <View style={[styles.badge, { backgroundColor: colors.bg }]}>
                  <Text style={[styles.badgeText, { color: colors.fg }]}>
                    {conversationStatusLabel(normalized, t)}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </Modal>

        {/* Bulk: Send message (free text or approved template) */}
        <Modal
          visible={showBulkSendModal}
          onDismiss={closeBulkSend}
          contentContainerStyle={[styles.newChatModal, { backgroundColor: theme.colors.surface, maxHeight: '80%' }]}
        >
          <Text variant="titleMedium" style={{ color: theme.colors.onSurface, marginBottom: 4, fontWeight: '700', textAlign }}>
            {t('sidebar.sendMessage', 'שלח הודעה')} ({selectedPhones.length})
          </Text>
          <Text style={{ color: theme.colors.onSurfaceVariant, fontSize: 12, marginBottom: 12, textAlign }}>
            {bulkSendMode === 'text'
              ? t('sidebar.bulkTextHint', 'טקסט חופשי נשלח רק לשיחות בתוך חלון 24 השעות.')
              : t('sidebar.bulkTemplateHint', 'תבנית מאושרת נשלחת גם מחוץ לחלון 24 השעות.')}
          </Text>
          <View style={{ flexDirection: 'row', gap: 8, marginBottom: 12 }}>
            <Chip
              selected={bulkSendMode === 'text'}
              onPress={() => setBulkSendMode('text')}
              compact
              style={{ backgroundColor: bulkSendMode === 'text' ? theme.colors.primaryContainer : theme.colors.surfaceVariant }}
            >
              {t('sidebar.freeText', 'טקסט חופשי')}
            </Chip>
            <Chip
              selected={bulkSendMode === 'template'}
              onPress={() => setBulkSendMode('template')}
              compact
              style={{ backgroundColor: bulkSendMode === 'template' ? theme.colors.primaryContainer : theme.colors.surfaceVariant }}
            >
              {t('sidebar.template', 'תבנית')}
            </Chip>
          </View>

          {bulkSendMode === 'text' ? (
            <>
            <PaperInput
              mode="outlined"
              multiline
              numberOfLines={4}
              value={bulkText}
              onChangeText={setBulkText}
              placeholder={t('sidebar.messageText', 'תוכן ההודעה…')}
              style={{ marginBottom: 12, maxHeight: 160 }}
            />
            {/* 24h window check: who gets the message and who can't (conversation closed) */}
            <View style={{ marginBottom: 12, padding: 10, borderRadius: 10, backgroundColor: theme.colors.surfaceVariant, gap: 6 }}>
              {bulkChecking ? (
                <View style={{ flexDirection, alignItems: 'center', gap: 8 }}>
                  <ActivityIndicator size="small" color={theme.colors.primary} />
                  <Text style={{ color: theme.colors.onSurfaceVariant, fontSize: 12 }}>{isRTL ? 'בודק חלון 24 שעות לכל שיחה…' : 'Checking the 24h window for each chat…'}</Text>
                </View>
              ) : (
                <>
                  <Text style={{ color: '#166534', fontSize: 13, fontWeight: '700', textAlign }}>
                    {isRTL ? `✅ ${bulkEligiblePhones.length} שיחות יקבלו את ההודעה` : `✅ ${bulkEligiblePhones.length} chats will receive the message`}
                  </Text>
                  {bulkBlockedPhones.length > 0 ? (
                    <>
                      <Text style={{ color: '#b45309', fontSize: 13, fontWeight: '700', textAlign }}>
                        {isRTL
                          ? `⚠️ ${bulkBlockedPhones.length} לא יישלחו — השיחה סגורה (עברו 24 שעות)`
                          : `⚠️ ${bulkBlockedPhones.length} won't be sent — conversation closed (24h passed)`}
                      </Text>
                      <Text numberOfLines={2} style={{ color: theme.colors.onSurfaceVariant, fontSize: 12, textAlign }}>
                        {bulkBlockedPhones.slice(0, 6).map(bulkChatName).join(', ')}{bulkBlockedPhones.length > 6 ? ` +${bulkBlockedPhones.length - 6}` : ''}
                      </Text>
                      <Pressable onPress={() => setBulkSendMode('template')} hitSlop={6}>
                        <Text style={{ color: theme.colors.primary, fontSize: 12, fontWeight: '700', textAlign }}>
                          {isRTL ? 'לשליחה גם אליהן — עבור לתבנית ←' : 'To reach them too — switch to a template →'}
                        </Text>
                      </Pressable>
                    </>
                  ) : null}
                </>
              )}
            </View>
            </>
          ) : (
            <ScrollView style={{ maxHeight: 420, marginBottom: 12 }} keyboardShouldPersistTaps="handled">
              {bulkTemplates.length > 4 ? (
                <PaperInput
                  mode="outlined"
                  dense
                  value={bulkTemplateSearch}
                  onChangeText={setBulkTemplateSearch}
                  placeholder={isRTL ? 'חפש תבנית…' : 'Search template…'}
                  left={<PaperInput.Icon icon="magnify" />}
                  style={{ marginBottom: 8 }}
                />
              ) : null}
              {loadingBulkTemplates ? (
                <ActivityIndicator style={{ marginVertical: 20 }} color={theme.colors.primary} />
              ) : bulkTemplates.length === 0 ? (
                <Text style={{ color: theme.colors.onSurfaceVariant, textAlign, paddingVertical: 12 }}>
                  {t('sidebar.noTemplates', 'אין תבניות מאושרות')}
                </Text>
              ) : (
                filteredBulkTemplates.map((tpl) => {
                  const id = tpl.id || tpl.Id || tpl.templateId || tpl.name || tpl.Name;
                  const name = tpl.friendlyName || tpl.FriendlyName || tpl.name || tpl.Name || id;
                  const selected = bulkTemplateId === id;
                  return (
                    <Pressable
                      key={id}
                      onPress={() => { setBulkTemplateId(id); setBulkTemplateVarValues({}); setBulkVarSource({}); }}
                      style={({ pressed }) => [
                        { flexDirection, alignItems: 'center', paddingVertical: 12, paddingHorizontal: 8, gap: 10, borderRadius: 8 },
                        selected && { backgroundColor: theme.colors.primaryContainer },
                        pressed && { backgroundColor: theme.colors.surfaceVariant },
                      ]}
                    >
                      <MaterialCommunityIcons
                        name={selected ? 'radiobox-marked' : 'radiobox-blank'}
                        size={20}
                        color={selected ? theme.colors.primary : theme.colors.onSurfaceVariant}
                      />
                      <Text style={{ color: theme.colors.onSurface, flex: 1, textAlign }} numberOfLines={2}>{name}</Text>
                    </Pressable>
                  );
                })
              )}

              {/* Variable population + live preview — mirrors the web quick-send:
                  auto-mapped vars fill from each contact, "open" vars are typed once. */}
              {selectedBulkTemplate && bulkTemplateVarIndices.length > 0 && (
                <View style={{ marginTop: 8 }}>
                  <Divider style={{ marginBottom: 12 }} />

                  {bulkOpenVarIndices.length > 0 && (
                    <Text style={{ color: theme.colors.onSurfaceVariant, fontSize: 12, marginBottom: 8, textAlign }}>
                      {isRTL ? 'מלא את המשתנים החופשיים (חלים על כל הנמענים):' : 'Fill the free-text variables (applied to all recipients):'}
                    </Text>
                  )}

                  {bulkTemplateVarIndices.map((idx) => {
                    const hint = bulkVarSourceHint(idx);
                    const isOpen = bulkOpenVarIndices.includes(idx);
                    if (!isOpen) {
                      // Auto-mapped: show read-only info so the user understands it's filled per-contact.
                      return (
                        <View key={idx} style={{ flexDirection, alignItems: 'center', gap: 8, marginBottom: 10 }}>
                          <View style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, backgroundColor: theme.colors.surfaceVariant }}>
                            <Text style={{ color: theme.colors.onSurfaceVariant, fontSize: 12, fontWeight: '700' }}>{`{{${idx}}}`}</Text>
                          </View>
                          <MaterialCommunityIcons name="auto-fix" size={16} color={theme.colors.primary} />
                          <Text style={{ color: theme.colors.onSurfaceVariant, fontSize: 12, flex: 1, textAlign }} numberOfLines={1}>
                            {isRTL ? `אוטומטי · ${hint}` : `Auto · ${hint}`}
                          </Text>
                        </View>
                      );
                    }
                    const src = bulkVarSource[idx] || '';
                    return (
                      <View key={idx} style={{ marginBottom: 12 }}>
                        <Text style={{ color: theme.colors.onSurface, fontSize: 12, fontWeight: '700', marginBottom: 6, textAlign }}>{`{{${idx}}}`}</Text>
                        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, marginBottom: 6, flexDirection }}>
                          {BULK_VAR_SOURCES.map((s) => (
                            <Chip
                              key={s.key}
                              compact
                              selected={src === s.key}
                              onPress={() => setBulkVarSource((prev) => ({ ...prev, [idx]: s.key }))}
                              style={{ backgroundColor: src === s.key ? theme.colors.primaryContainer : theme.colors.surfaceVariant }}
                            >
                              {isRTL ? s.he : s.en}
                            </Chip>
                          ))}
                          <Chip
                            compact
                            selected={!src}
                            onPress={() => setBulkVarSource((prev) => ({ ...prev, [idx]: '' }))}
                            style={{ backgroundColor: !src ? theme.colors.primaryContainer : theme.colors.surfaceVariant }}
                          >
                            {isRTL ? 'טקסט חופשי' : 'Custom text'}
                          </Chip>
                        </ScrollView>
                        {src ? (
                          <Text style={{ color: theme.colors.onSurfaceVariant, fontSize: 12, textAlign }}>
                            {isRTL ? 'יתמלא אוטומטית לכל נמען' : 'Filled automatically for each recipient'}
                          </Text>
                        ) : (
                          <PaperInput
                            mode="outlined"
                            dense
                            value={bulkTemplateVarValues[idx] ?? ''}
                            onChangeText={(v) => setBulkTemplateVarValues((prev) => ({ ...prev, [idx]: v }))}
                            placeholder={isRTL ? 'הזן ערך…' : 'Enter value…'}
                          />
                        )}
                      </View>
                    );
                  })}

                  {/* WhatsApp-style live preview (rendered for the first selected recipient). */}
                  {!!bulkPreviewBody && (
                    <View style={{ marginTop: 4 }}>
                      <Text style={{ color: theme.colors.onSurfaceVariant, fontSize: 12, marginBottom: 6, textAlign }}>
                        {isRTL
                          ? `תצוגה מקדימה${bulkPreviewChat?.contactName ? ` · ${bulkPreviewChat.contactName}` : ''}`
                          : `Preview${bulkPreviewChat?.contactName ? ` · ${bulkPreviewChat.contactName}` : ''}`}
                      </Text>
                      <View
                        style={{
                          alignSelf: isRTL ? 'flex-start' : 'flex-end',
                          maxWidth: '90%',
                          backgroundColor: theme.dark ? '#30372c' : '#DCF8C6',
                          borderRadius: 12,
                          borderTopRightRadius: isRTL ? 12 : 2,
                          borderTopLeftRadius: isRTL ? 2 : 12,
                          paddingHorizontal: 12,
                          paddingVertical: 8,
                        }}
                      >
                        <Text style={{ color: theme.colors.onSurface, fontSize: 14, textAlign, writingDirection: isRTL ? 'rtl' : 'ltr' }}>
                          {bulkPreviewBody}
                        </Text>
                      </View>
                    </View>
                  )}
                </View>
              )}
            </ScrollView>
          )}

          {bulkSendProgress && (
            <Text style={{ color: theme.colors.onSurfaceVariant, fontSize: 12, marginBottom: 8, textAlign }}>
              {t('sidebar.sending', 'שולח')} {bulkSendProgress.done}/{bulkSendProgress.total}…
            </Text>
          )}
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
            <Button mode="outlined" onPress={closeBulkSend} disabled={bulkBusy}>
              {t('common.cancel')}
            </Button>
            <Button
              mode="contained"
              icon="send"
              loading={bulkBusy}
              disabled={bulkBusy || (bulkSendMode === 'text' ? (!bulkText.trim() || bulkChecking || bulkEligiblePhones.length === 0) : !bulkTemplateId)}
              onPress={handleBulkSend}
            >
              {`${t('sidebar.send', 'שלח')} (${bulkSendMode === 'text' ? bulkEligiblePhones.length : selectedPhones.length})`}
            </Button>
          </View>
        </Modal>

        {/* Bulk: Update category */}
        <Modal
          visible={showBulkCategoryModal}
          onDismiss={() => setShowBulkCategoryModal(false)}
          contentContainerStyle={[styles.newChatModal, { backgroundColor: theme.colors.surface, maxHeight: '70%' }]}
        >
          <Text variant="titleMedium" style={{ color: theme.colors.onSurface, marginBottom: 12, fontWeight: '700', textAlign }}>
            {t('chats.category', 'קטגוריה')} ({selectedPhones.length})
          </Text>
          <ScrollView style={{ maxHeight: 360 }}>
            <Pressable
              onPress={() => handleBulkCategory('')}
              disabled={bulkBusy}
              style={({ pressed }) => [{ paddingVertical: 12, paddingHorizontal: 8, borderRadius: 8 }, pressed && { backgroundColor: theme.colors.surfaceVariant }]}
            >
              <Text variant="bodyLarge" style={{ color: theme.colors.onSurfaceVariant, textAlign }}>{isRTL ? 'ללא קטגוריה' : 'No category'}</Text>
            </Pressable>
            {bulkCategories.map((cat) => (
              <Pressable
                key={cat}
                onPress={() => handleBulkCategory(cat)}
                disabled={bulkBusy}
                style={({ pressed }) => [{ paddingVertical: 12, paddingHorizontal: 8, borderRadius: 8 }, pressed && { backgroundColor: theme.colors.surfaceVariant }]}
              >
                <Text variant="bodyLarge" style={{ color: theme.colors.onSurface, textAlign }}>{cat}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </Modal>

        {/* Per-row quick actions (swipe → "…") */}
        <Modal
          visible={!!rowActionChat && rowActionKind === 'menu'}
          onDismiss={closeRowActions}
          contentContainerStyle={[styles.newChatModal, { backgroundColor: theme.colors.surface }]}
        >
          <Text variant="titleMedium" style={{ color: theme.colors.onSurface, marginBottom: 4, fontWeight: '700', textAlign }} numberOfLines={1}>
            {rowActionChat?.contactName || rowActionChat?.phoneNumber}
          </Text>
          <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, marginBottom: 12, textAlign }}>
            {rowActionChat?.phoneNumber}
          </Text>
          {[
            { icon: 'account-check-outline', label: isRTL ? 'קח בעלות' : 'Take ownership', onPress: rowTakeOwnership },
            { icon: 'account-switch-outline', label: isRTL ? 'שייך בעלים' : 'Assign owner', onPress: openRowOwner },
            { icon: 'label-outline', label: isRTL ? 'עריכת תגיות' : 'Edit tags', onPress: () => setRowActionKind('tags') },
            { icon: 'circle-outline', label: isRTL ? 'עריכת סטטוס' : 'Edit status', onPress: () => setRowActionKind('status') },
            { icon: 'tag-outline', label: isRTL ? 'עריכת קטגוריה' : 'Edit category', onPress: openRowCategory },
            { icon: 'account-star-outline', label: isRTL ? 'עדכן שלב ליד' : 'Update lead stage', onPress: openRowLeadStage },
            { icon: 'briefcase-edit-outline', label: isRTL ? 'עדכן שלב פנייה' : 'Update case stage', onPress: openRowCaseStage },
          ].map((a) => (
            <Pressable
              key={a.label}
              onPress={a.onPress}
              disabled={rowActionBusy}
              style={({ pressed }) => [
                { flexDirection, alignItems: 'center', paddingVertical: 12, paddingHorizontal: 8, gap: 14, borderRadius: 8 },
                pressed && { backgroundColor: theme.colors.surfaceVariant },
              ]}
            >
              <MaterialCommunityIcons name={a.icon as any} size={22} color="#2e6155" />
              <Text variant="bodyLarge" style={{ color: theme.colors.onSurface, flex: 1, textAlign }}>{a.label}</Text>
            </Pressable>
          ))}
          {rowActionBusy && <ActivityIndicator style={{ marginTop: 8 }} color={theme.colors.primary} />}
        </Modal>

        {/* Row: assign owner */}
        <Modal
          visible={!!rowActionChat && rowActionKind === 'owner'}
          onDismiss={closeRowActions}
          contentContainerStyle={[styles.newChatModal, { backgroundColor: theme.colors.surface, maxHeight: '70%' }]}
        >
          <Text variant="titleMedium" style={{ color: theme.colors.onSurface, marginBottom: 12, fontWeight: '700', textAlign }}>
            {t('sidebar.assignOwner', 'שיוך נציג')}
          </Text>
          <ScrollView style={{ maxHeight: 360 }}>
            {rowOwners.map((owner) => {
              const ownerId = owner.uID || owner.userId || owner.id || '';
              const ownerName = owner.UserName || owner.fullname || owner.displayName || owner.email || ownerId;
              return (
                <Pressable
                  key={ownerId}
                  onPress={() => rowAssignOwner(ownerId, ownerName)}
                  disabled={rowActionBusy}
                  style={({ pressed }) => [
                    { flexDirection, alignItems: 'center', paddingVertical: 12, paddingHorizontal: 8, gap: 12, borderRadius: 8 },
                    pressed && { backgroundColor: theme.colors.surfaceVariant },
                  ]}
                >
                  <Avatar.Text size={36} label={getInitials(ownerName)} style={{ backgroundColor: theme.colors.primaryContainer }} labelStyle={{ fontSize: 14, color: theme.colors.primary }} />
                  <Text variant="bodyMedium" style={{ color: theme.colors.onSurface, fontWeight: '600', flex: 1, textAlign }}>{ownerName}</Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </Modal>

        {/* Row: status */}
        <Modal
          visible={!!rowActionChat && rowActionKind === 'status'}
          onDismiss={closeRowActions}
          contentContainerStyle={[styles.newChatModal, { backgroundColor: theme.colors.surface }]}
        >
          <Text variant="titleMedium" style={{ color: theme.colors.onSurface, marginBottom: 12, fontWeight: '700', textAlign }}>
            {t('chats.status', 'סטטוס')}
          </Text>
          {BULK_STATUS_OPTIONS.map((status) => {
            const normalized = normalizeConversationStatus(status);
            const colors = conversationStatusColors(normalized);
            return (
              <Pressable
                key={status}
                onPress={() => rowSetStatus(status)}
                disabled={rowActionBusy}
                style={({ pressed }) => [
                  { flexDirection, alignItems: 'center', paddingVertical: 12, paddingHorizontal: 8, gap: 12, borderRadius: 8 },
                  pressed && { backgroundColor: theme.colors.surfaceVariant },
                ]}
              >
                <View style={[styles.badge, { backgroundColor: colors.bg }]}>
                  <Text style={[styles.badgeText, { color: colors.fg }]}>{conversationStatusLabel(normalized, t)}</Text>
                </View>
              </Pressable>
            );
          })}
        </Modal>

        {/* Row: category */}
        <Modal
          visible={!!rowActionChat && rowActionKind === 'category'}
          onDismiss={closeRowActions}
          contentContainerStyle={[styles.newChatModal, { backgroundColor: theme.colors.surface, maxHeight: '70%' }]}
        >
          <Text variant="titleMedium" style={{ color: theme.colors.onSurface, marginBottom: 12, fontWeight: '700', textAlign }}>
            {t('chats.category', 'קטגוריה')}
          </Text>
          <ScrollView style={{ maxHeight: 360 }}>
            <Pressable
              onPress={() => rowSetCategory('')}
              disabled={rowActionBusy}
              style={({ pressed }) => [{ paddingVertical: 12, paddingHorizontal: 8, borderRadius: 8 }, pressed && { backgroundColor: theme.colors.surfaceVariant }]}
            >
              <Text variant="bodyLarge" style={{ color: theme.colors.onSurfaceVariant, textAlign }}>{isRTL ? 'ללא קטגוריה' : 'No category'}</Text>
            </Pressable>
            {rowCategories.map((cat) => (
              <Pressable
                key={cat}
                onPress={() => rowSetCategory(cat)}
                disabled={rowActionBusy}
                style={({ pressed }) => [{ paddingVertical: 12, paddingHorizontal: 8, borderRadius: 8 }, pressed && { backgroundColor: theme.colors.surfaceVariant }]}
              >
                <Text variant="bodyLarge" style={{ color: theme.colors.onSurface, textAlign }}>{cat}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </Modal>

        {/* Row: lead stage */}
        <Modal
          visible={!!rowActionChat && rowActionKind === 'leadStage'}
          onDismiss={closeRowActions}
          contentContainerStyle={[styles.newChatModal, { backgroundColor: theme.colors.surface, maxHeight: '70%' }]}
        >
          <Text variant="titleMedium" style={{ color: theme.colors.onSurface, marginBottom: 12, fontWeight: '700', textAlign }}>
            {isRTL ? 'עדכן שלב ליד' : 'Update lead stage'}
          </Text>
          {rowActionBusy && !rowLead ? (
            <ActivityIndicator style={{ marginVertical: 24 }} color={theme.colors.primary} />
          ) : !rowLead ? (
            <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant, paddingVertical: 16, textAlign }}>
              {isRTL ? 'אין ליד פעיל לאיש קשר זה' : 'No active lead for this contact'}
            </Text>
          ) : (
            <ScrollView style={{ maxHeight: 360 }}>
              {(rowLeadStages.length ? rowLeadStages : leadStages).map((stage: any) => {
                const stageId = stage.id || stage.Id;
                const stageName = stage.name || stage.Name || stage.stageName;
                const isCurrent = (rowLead.stageId || rowLead.StageId) === stageId;
                return (
                  <Pressable
                    key={stageId || stageName}
                    onPress={() => rowSetLeadStage(stage)}
                    disabled={rowActionBusy}
                    style={({ pressed }) => [
                      { flexDirection, alignItems: 'center', paddingVertical: 12, paddingHorizontal: 8, gap: 12, borderRadius: 8 },
                      pressed && { backgroundColor: theme.colors.surfaceVariant },
                    ]}
                  >
                    <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: stage.color || '#7c3aed' }} />
                    <Text variant="bodyLarge" style={{ color: theme.colors.onSurface, fontWeight: isCurrent ? '700' : '400', flex: 1, textAlign }}>{stageName}</Text>
                    {isCurrent && <MaterialCommunityIcons name="check" size={20} color="#2e6155" />}
                  </Pressable>
                );
              })}
            </ScrollView>
          )}
          {rowActionBusy && rowLead && <ActivityIndicator style={{ marginTop: 8 }} color={theme.colors.primary} />}
        </Modal>

        {/* Row: case stage */}
        <Modal
          visible={!!rowActionChat && rowActionKind === 'caseStage'}
          onDismiss={closeRowActions}
          contentContainerStyle={[styles.newChatModal, { backgroundColor: theme.colors.surface, maxHeight: '70%' }]}
        >
          <Text variant="titleMedium" style={{ color: theme.colors.onSurface, marginBottom: 12, fontWeight: '700', textAlign }}>
            {isRTL ? 'עדכן שלב פנייה' : 'Update case stage'}
          </Text>
          {rowActionBusy && !rowCase ? (
            <ActivityIndicator style={{ marginVertical: 24 }} color={theme.colors.primary} />
          ) : !rowCase ? (
            <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant, paddingVertical: 16, textAlign }}>
              {isRTL ? 'אין פנייה לאיש קשר זה' : 'No case for this contact'}
            </Text>
          ) : (
            <ScrollView style={{ maxHeight: 360 }}>
              {(rowCaseStages.length ? rowCaseStages : caseStages).map((stage: any) => {
                const stageId = stage.id || stage.Id;
                const stageName = stage.name || stage.Name || stage.stageName;
                const isCurrent = (rowCase.stageId || rowCase.StageId) === stageId;
                return (
                  <Pressable
                    key={stageId || stageName}
                    onPress={() => rowSetCaseStage(stage)}
                    disabled={rowActionBusy}
                    style={({ pressed }) => [
                      { flexDirection, alignItems: 'center', paddingVertical: 12, paddingHorizontal: 8, gap: 12, borderRadius: 8 },
                      pressed && { backgroundColor: theme.colors.surfaceVariant },
                    ]}
                  >
                    <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: stage.color || '#0891b2' }} />
                    <Text variant="bodyLarge" style={{ color: theme.colors.onSurface, fontWeight: isCurrent ? '700' : '400', flex: 1, textAlign }}>{stageName}</Text>
                    {isCurrent && <MaterialCommunityIcons name="check" size={20} color="#2e6155" />}
                  </Pressable>
                );
              })}
            </ScrollView>
          )}
          {rowActionBusy && rowCase && <ActivityIndicator style={{ marginTop: 8 }} color={theme.colors.primary} />}
        </Modal>

        {/* Bulk: update lead / case stage for all selected contacts */}
        <Modal
          visible={bulkStageKind !== null}
          onDismiss={() => { if (!bulkBusy) setBulkStageKind(null); }}
          contentContainerStyle={[styles.newChatModal, { backgroundColor: theme.colors.surface, maxHeight: '70%' }]}
        >
          <Text variant="titleMedium" style={{ color: theme.colors.onSurface, marginBottom: 4, fontWeight: '700', textAlign }}>
            {bulkStageKind === 'case' ? (isRTL ? 'עדכן שלב פנייה' : 'Update case stage') : (isRTL ? 'עדכן שלב ליד' : 'Update lead stage')} ({selectedPhones.length})
          </Text>
          <Text style={{ color: theme.colors.onSurfaceVariant, fontSize: 12, marginBottom: 12, textAlign }}>
            {bulkStageKind === 'case'
              ? (isRTL ? 'השלב יעודכן בפנייה של כל איש קשר נבחר. אנשי קשר ללא פנייה ידולגו.' : 'Updates each selected contact\'s case. Contacts with no case are skipped.')
              : (isRTL ? 'השלב יעודכן בליד הפעיל של כל איש קשר נבחר. אנשי קשר ללא ליד ידולגו.' : 'Updates each selected contact\'s active lead. Contacts with no lead are skipped.')}
          </Text>
          <ScrollView style={{ maxHeight: 360 }}>
            {(bulkStageKind === 'case'
              ? (rowCaseStages.length ? rowCaseStages : caseStages)
              : (rowLeadStages.length ? rowLeadStages : leadStages)
            ).map((stage: any) => {
              const stageId = stage.id || stage.Id;
              const stageName = stage.name || stage.Name || stage.stageName;
              return (
                <Pressable
                  key={stageId || stageName}
                  onPress={() => handleBulkStage(stage)}
                  disabled={bulkBusy}
                  style={({ pressed }) => [
                    { flexDirection, alignItems: 'center', paddingVertical: 12, paddingHorizontal: 8, gap: 12, borderRadius: 8 },
                    pressed && { backgroundColor: theme.colors.surfaceVariant },
                  ]}
                >
                  <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: stage.color || (bulkStageKind === 'case' ? '#0891b2' : '#7c3aed') }} />
                  <Text variant="bodyLarge" style={{ color: theme.colors.onSurface, flex: 1, textAlign }}>{stageName}</Text>
                </Pressable>
              );
            })}
          </ScrollView>
          {bulkBusy && <ActivityIndicator style={{ marginTop: 8 }} color={theme.colors.primary} />}
        </Modal>

        {/* Row: tags */}
        <Modal
          visible={!!rowActionChat && rowActionKind === 'tags'}
          onDismiss={closeRowActions}
          contentContainerStyle={[styles.newChatModal, { backgroundColor: theme.colors.surface }]}
        >
          <Text variant="titleMedium" style={{ color: theme.colors.onSurface, marginBottom: 12, fontWeight: '700', textAlign }}>
            {isRTL ? 'עריכת תגיות' : 'Edit tags'}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
            {rowCurrentTags.length === 0 ? (
              <Text style={{ color: theme.colors.onSurfaceVariant }}>{isRTL ? 'אין תגיות' : 'No tags'}</Text>
            ) : (
              rowCurrentTags.map((tag) => (
                <Chip
                  key={tag}
                  onClose={() => rowSaveTags(rowCurrentTags.filter((x) => x !== tag))}
                  disabled={rowActionBusy}
                  compact
                >
                  {tag}
                </Chip>
              ))
            )}
          </View>
          <View style={{ flexDirection: rtlRow(isRTL), alignItems: 'center', gap: 8 }}>
            <PaperInput
              mode="outlined"
              dense
              value={rowTagInput}
              onChangeText={setRowTagInput}
              placeholder={isRTL ? 'תגית חדשה…' : 'New tag…'}
              style={{ flex: 1 }}
              onSubmitEditing={() => {
                const v = rowTagInput.trim();
                if (v && !rowCurrentTags.includes(v)) rowSaveTags([...rowCurrentTags, v]);
                setRowTagInput('');
              }}
            />
            <Button
              mode="contained"
              disabled={rowActionBusy || !rowTagInput.trim()}
              onPress={() => {
                const v = rowTagInput.trim();
                if (v && !rowCurrentTags.includes(v)) rowSaveTags([...rowCurrentTags, v]);
                setRowTagInput('');
              }}
            >
              {isRTL ? 'הוסף' : 'Add'}
            </Button>
          </View>
          <Button mode="text" onPress={closeRowActions} style={{ marginTop: 12 }}>
            {isRTL ? 'סגור' : 'Close'}
          </Button>
        </Modal>
      </Portal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingBottom: 12,
  },
  viewsRow: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingTop: 4,
  },
  viewTab: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    marginBottom: -1,
  },
  viewTabText: {
    fontSize: 13,
    fontWeight: '600',
    maxWidth: 100,
  },
  headerTitle: {
    fontSize: 22,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  headerIcon: {
    padding: 4,
  },
  searchWrap: {
    paddingHorizontal: 14,
    overflow: 'hidden',
    justifyContent: 'center',
    paddingBottom: 8,
  },
  searchbar: {
    height: 40,
    borderRadius: 20,
    elevation: 0,
  },
  filtersRow: {
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  filtersScroll: {
    paddingHorizontal: 14,
    gap: 8,
    alignItems: 'center',
  },
  filterChip: {
    height: 32,
  },
  filterChipText: {
    fontSize: 13,
  },
  quickChip: {
    height: 32,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    gap: 6,
  },
  quickChipDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  quickChipBadge: {
    minWidth: 20,
    height: 18,
    paddingHorizontal: 5,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickChipBadgeText: {
    color: '#fff',
    fontSize: 12,
    fontWeight: '700',
    lineHeight: 14,
  },
  listContent: {
    paddingBottom: 100,
  },
  chatItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 14,
  },
  selectCheck: {
    justifyContent: 'center',
    alignItems: 'center',
  },
  swipeUnreadBtn: {
    justifyContent: 'center',
    alignItems: 'center',
    width: 88,
    gap: 4,
  },
  swipeUnreadLabel: {
    color: '#FFF',
    fontSize: 12,
    fontWeight: '700',
  },
  selectionBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 6,
    paddingVertical: 6,
    gap: 4,
  },
  selectionCount: {
    color: '#FFF',
    fontSize: 16,
    fontWeight: '700',
  },
  selectAllBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  selectAllLabel: {
    color: '#FFF',
    fontSize: 13,
    fontWeight: '600',
  },
  bulkBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingTop: 10,
    paddingHorizontal: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    elevation: 8,
  },
  bulkBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 4,
    paddingHorizontal: 10,
    gap: 3,
  },
  bulkBtnLabel: {
    fontSize: 12,
    fontWeight: '600',
  },
  chatContent: {
    flex: 1,
    justifyContent: 'center',
  },
  chatTopRow: {
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 3,
    gap: 8,
  },
  contactName: {
    // No flex:1 - the name box must hug its text so it starts at the row's leading edge (right in Hebrew);
    // a stretched box left the name floating next to the number badges in the middle of the row.
    fontSize: 16,
  },
  contactNameUnread: {
    fontWeight: '700',
  },
  chatTime: {
    fontSize: 12,
  },
  badgesRow: {
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 4,
    marginTop: 2,
    marginBottom: 1,
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  badgeText: {
    fontSize: 12,
    fontWeight: '700',
  },
  // Company / category / tags on a row (colors mirror the web sidebar chips). maxWidth so a long name is cut with "…"
  // and never pushes the other chips out of the row.
  companyBadge: { backgroundColor: 'rgba(15, 118, 110, 0.09)', maxWidth: '70%', flexShrink: 1 },
  categoryChip: { get backgroundColor() { return dyn('bg', '#eef2ff'); }, maxWidth: '50%', flexShrink: 1 },
  tagChip: { borderWidth: StyleSheet.hairlineWidth * 2, maxWidth: '40%', flexShrink: 1 },
  metaChipText: { fontSize: 12, fontWeight: '600', flexShrink: 1 },
  numberBadge: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
    maxWidth: 80,
  },
  chatBottomRow: {
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  lastMessage: {
    flex: 1,
    fontSize: 14,
  },
  unreadBadge: {
    minWidth: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  unreadText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  internalMentionBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#7c3aed',
    borderRadius: 999,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  internalMentionBadgeText: {
    color: '#FFFFFF',
    fontSize: 9,
    fontWeight: '700',
  },
  emptyContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 120,
    paddingHorizontal: 40,
    gap: 12,
  },
  emptyTitle: {
    fontWeight: '600',
    marginTop: 8,
  },
  fab: {
    position: 'absolute',
    borderRadius: 16,
  },
  newChatModal: {
    margin: 24,
    padding: 24,
    borderRadius: 16,
  },
  loadingContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 120,
  },
});
