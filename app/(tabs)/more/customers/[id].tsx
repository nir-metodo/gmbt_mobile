import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import {
  View,
  StyleSheet,
  ScrollView,
  Pressable,
  RefreshControl,
  Alert,
  Linking,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { Text, ActivityIndicator, Button, TextInput, Surface, Divider } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useRouter, useLocalSearchParams, useFocusEffect } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../../../../stores/authStore';
import { useAppTheme } from '../../../../hooks/useAppTheme';
import { useRTL } from '../../../../hooks/useRTL';
import { ScreenHeader } from '../../../../components/ScreenHeader';
import { HeaderMenu } from '../../../../components/HeaderMenu';
import { StatusFilterBar } from '../../../../components/StatusFilterBar';
import { ListToolbar } from '../../../../components/ListToolbar';
import { ListPaginationFooter } from '../../../../components/ListPaginationFooter';
import { useDebouncedValue, useWindowedList } from '../../../../hooks/useWindowedList';
import { DOCUMENT_TYPES } from '../../../../services/api/invoices';
import {
  ALL_KEY, PAGE_SIZE, SORTS, TOOLBAR_MIN_ROWS,
  applyView, chipOptions, defaultView, filterActivity, invoiceNumberOf, isNarrowed, nextSort, statusTextOf,
  type RecordLabels, type SectionView,
} from '../../../../utils/customerRecordsView';
import { CustomerFormModal, CUSTOMER_COLOR } from '../../../../components/customers/CustomerFormModal';
import { DynamicFieldsSectionView, type DynamicSection } from '../../../../components/DynamicFieldsSection';
import {
  customersApi,
  customerActor,
  type Customer,
  type CustomerActivity,
  type CustomerOverview,
} from '../../../../services/api/customers';
import { cachedMedia, prefetchMedia } from '../../../../services/customerMediaCache';
import type { CustomerMediaData } from '../../../../services/api/customerMedia';
import { hasPermission, type PermissionFeature } from '../../../../constants/permissions';
import { placeSmartCall } from '../../../../utils/phoneCall';
import { cleanPhoneNumber } from '../../../../utils/phoneNumber';
import { formatCurrency, formatDate, formatDateTime, formatPhoneNumber, withAlpha } from '../../../../utils/formatters';
import { borderRadius } from '../../../../constants/theme';
import { CustomerLayerNav } from '../../../../components/customers/CustomerLayerNav';
import { CustomerLinkedLayers } from '../../../../components/customers/CustomerLinkedLayers';
import { useCustomerCalls, useCustomerLinkedItems } from '../../../../hooks/useCustomerLayers';
import { EXTRA_LAYERS, isLinkedLayer, linkedLayerCount, type LayerKey } from '../../../../utils/customerLayers';
import { toast } from '../../../../utils/toast';

type SectionKey = 'contacts' | 'leads' | 'quotes' | 'cases' | 'invoices' | 'orders' | 'tasks';

interface SectionDef {
  key: SectionKey;
  labelKey: string;
  icon: string;
  color: string;
  permission: PermissionFeature;
  /** Existing screen of this entity (the row id is passed as `id`). */
  pathname: string;
}

const SECTIONS: SectionDef[] = [
  { key: 'contacts', labelKey: 'customers.kpiContacts', icon: 'account-group-outline', color: '#2e6155', permission: 'contacts', pathname: '/(tabs)/contacts/[id]' },
  { key: 'leads', labelKey: 'customers.kpiLeads', icon: 'trending-up', color: '#2563eb', permission: 'leads', pathname: '/(tabs)/leads/[id]' },
  { key: 'quotes', labelKey: 'customers.kpiQuotes', icon: 'file-document-outline', color: '#7B2D8E', permission: 'quotes', pathname: '/(tabs)/more/quotes/[id]' },
  { key: 'cases', labelKey: 'customers.kpiCases', icon: 'briefcase-outline', color: '#FF6B35', permission: 'cases', pathname: '/(tabs)/more/cases/[id]' },
  { key: 'invoices', labelKey: 'customers.kpiInvoices', icon: 'receipt-text-outline', color: '#0D9488', permission: 'invoices', pathname: '/(tabs)/more/invoices/[id]' },
  { key: 'orders', labelKey: 'customers.kpiOrders', icon: 'cart-outline', color: '#E67E22', permission: 'orders', pathname: '/(tabs)/more/orders/[id]' },
  { key: 'tasks', labelKey: 'customers.kpiTasks', icon: 'checkbox-marked-circle-outline', color: '#FF9800', permission: 'tasks', pathname: '/(tabs)/tasks/[id]' },
];

const ACTIVITY_ICONS: Record<string, string> = {
  note: 'note-text-outline',
  created: 'plus-circle-outline',
  status_changed: 'swap-horizontal',
  lead_linked: 'link-variant',
  contact_linked: 'account-plus-outline',
  converted_to_customer: 'account-star-outline',
};

// Activity shows the latest entries first; "load more" adds a page. A search appears once there are more entries than one page.
const ACTIVITY_PAGE = 8;
const NO_ROWS: Record<string, any>[] = [];

const CURRENCY_SYMBOLS: Record<string, string> = { ILS: '₪', NIS: '₪', USD: '$', EUR: '€', GBP: '£' };

const num = (v: any): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const money = (v: any, currency?: string): string => {
  const n = num(v);
  if (n === null) return '';
  const sym = currency ? (CURRENCY_SYMBOLS[currency.toUpperCase()] ?? currency) : '₪';
  return formatCurrency(n, sym);
};

const mediaCounts = (d: CustomerMediaData) => ({
  files: d.customerFiles.length + d.contactFiles.length + d.chat.length,
  folders: d.folders.length,
});

const first = (...vals: any[]): string => {
  for (const v of vals) if (v !== null && v !== undefined && String(v).trim() !== '') return String(v);
  return '';
};

export default function CustomerDetailScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t, i18n } = useTranslation();
  const theme = useAppTheme();
  const { flexDirection, textAlign } = useRTL();
  const user = useAuthStore((s) => s.user);
  const organization = user?.organization ?? '';

  const [formSections, setFormSections] = useState<DynamicSection[]>([]);
  const [overview, setOverview] = useState<CustomerOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The open layer of the customer card: one of the overview's records (`SECTIONS`) or one of the extra layers (payments, calls, meetings, documents, records).
  const [layer, setLayer] = useState<LayerKey>('contacts');
  const section: SectionKey = SECTIONS.some((s) => s.key === layer) ? (layer as SectionKey) : 'contacts'; // the record list below needs a record section even while an extra layer is open
  const extraLayer = SECTIONS.some((s) => s.key === layer) ? null : (layer as 'payments' | 'calls' | 'meetings' | 'docs' | 'records');
  const scrollRef = useRef<ScrollView>(null);
  const layersY = useRef(0);
  const [editVisible, setEditVisible] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [addingNote, setAddingNote] = useState(false);

  const load = useCallback(async () => {
    if (!organization || !id) return;
    try {
      setError(null);
      const data = await customersApi.getOverview(organization, id);
      setOverview(data);
      // The org's custom fields; a failure only means the extra sections are not shown.
      customersApi.getFormSections(organization).then(setFormSections).catch(() => {});
    } catch (err: any) {
      setError(err?.message || t('customers.loadFailed')); // only shown while there is no data yet
    } finally {
      setLoading(false);
    }
  }, [organization, id, t]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const customer = overview?.customer;
  const kpis = overview?.kpis;

  // ---- the extra layers (payments / meetings / documents / records / calls): read when their layer opens, never with the overview ----
  // The server matches them through the customer's contacts and through the ids of its leads, cases, quotes, invoices and orders.
  const recordIds = useMemo(
    () => (overview
      ? ['leads', 'cases', 'quotes', 'invoices', 'orders'].flatMap((k) =>
        (((overview as any)[k] as { id?: string }[]) || []).map((r) => r.id).filter((x): x is string => !!x))
      : []),
    [overview],
  );
  const contactsKey = useMemo(() => (overview?.contacts || []).map((c: any) => c.phoneNumber).join(','), [overview]);
  /** Phones of the contacts + the customer's own, one entry per number (any format), for the calls layer. */
  const phones = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    [...(overview?.contacts || []).map((c: any) => c.phoneNumber as string | undefined), overview?.customer?.phone].forEach((p) => {
      const norm = cleanPhoneNumber(String(p || ''));
      if (!norm || seen.has(norm)) return;
      seen.add(norm);
      out.push(String(p));
    });
    return out.slice(0, 12);
  }, [overview]);
  const linked = useCustomerLinkedItems({ active: isLinkedLayer(layer), org: organization, customerId: overview?.customer?.id ?? '', recordIds, contactsKey });
  const callsLoad = useCustomerCalls({ active: layer === 'calls', org: organization, phones });
  const can = useCallback((f: PermissionFeature) => hasPermission(user?.Permissions, user?.SecurityRole, f), [user]);
  /** Layers the user may see at all (the phone log and the custom tables have their own permissions on the web). */
  const layerAllowed = useCallback((l: LayerKey): boolean => {
    switch (l) {
      case 'calls': return can('phoneCalls');
      case 'records': return can('customTables');
      case 'docs': return can('esignature') || can('documentTemplates') || can('webForms') || can('formFlows');
      default: return true;
    }
  }, [can]);

  // Pull to refresh re-reads the card and the extra layer that is open (the others re-read when opened again).
  const reloadLinked = linked.reload;
  const reloadCalls = callsLoad.reload;
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    if (isLinkedLayer(layer)) reloadLinked();
    else if (layer === 'calls') reloadCalls();
    await load();
    setRefreshing(false);
  }, [load, layer, reloadLinked, reloadCalls]);

  // The customer's media is slow to read on the server: it is fetched quietly once the page is up, so the media screen opens already filled.
  const [mediaCount, setMediaCount] = useState<{ files: number; folders: number } | null>(null);
  const customerLoaded = !!customer;
  useEffect(() => {
    if (!organization || !id || !customerLoaded) return undefined;
    const timer = setTimeout(() => {
      prefetchMedia(organization, id).then((d) => { if (d) setMediaCount(mediaCounts(d)); });
    }, 800);
    return () => clearTimeout(timer);
  }, [organization, id, customerLoaded]);
  // coming back from the media screen: its changes (uploads, deletes, folders) are in the kept copy
  useFocusEffect(useCallback(() => {
    const kept = organization && id ? cachedMedia(organization, id) : null;
    if (kept) setMediaCount(mediaCounts(kept.data));
  }, [organization, id]));

  const canOpen = useCallback(
    (def: SectionDef) => hasPermission(user?.Permissions, user?.SecurityRole, def.permission),
    [user],
  );

  const openRow = useCallback((def: SectionDef, rowId: string) => {
    router.push({ pathname: def.pathname, params: { id: rowId } } as any);
  }, [router]);

  // Wording of the raw ids a record carries (status / priority / invoice type) - shared by the rows, the search and the chips.
  const labels = useMemo<RecordLabels>(() => ({
    status: (s) => (s ? t(`customers.st.${s}`, { defaultValue: s }) : ''),
    priority: (p) => (p ? t(`customers.priority.${p.toLowerCase()}`, { defaultValue: p }) : ''),
    invoiceType: (type) => DOCUMENT_TYPES.find((d) => d.key === type)?.labelHe || type,
    date: (v) => (v ? formatDate(v as string) : ''),
    blank: t('customers.noStatus'),
  }), [t]);
  const statusLabel = (s: any) => labels.status(s ? String(s) : '');

  const handleDelete = useCallback(() => {
    if (!customer) return;
    Alert.alert(t('customers.deleteTitle'), t('customers.deleteConfirm', { name: customer.name }), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: async () => {
          try {
            await customersApi.remove(organization, customer.id, customerActor(user));
            router.back();
          } catch (err: any) {
            toast(t('common.error'), err?.message || t('errors.generic'));
          }
        },
      },
    ]);
  }, [customer, organization, user, router, t]);

  const handleAddNote = useCallback(async () => {
    const note = noteText.trim();
    if (!note || !customer) return;
    setAddingNote(true);
    try {
      const entry = await customersApi.addActivity(organization, customer.id, note, customerActor(user));
      setNoteText('');
      setOverview((o) => (o ? { ...o, customer: { ...o.customer, activity: [...(o.customer.activity || []), entry] } } : o));
    } catch (err: any) {
      toast(t('common.error'), err?.message || t('errors.generic'));
    } finally {
      setAddingNote(false);
    }
  }, [noteText, customer, organization, user, t]);

  const activity = useMemo<CustomerActivity[]>(() => {
    const list = [...(customer?.activity || [])];
    list.sort((a, b) => new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime());
    return list;
  }, [customer?.activity]);

  // ---- row rendering per entity -------------------------------------------------------------------------
  const rowInfo = (key: SectionKey, r: Record<string, any>) => {
    switch (key) {
      case 'contacts':
        return {
          title: first(r.name, r.phoneNumber, r.id),
          subtitle: [r.name ? formatPhoneNumber(r.phoneNumber || '') : '', r.email, r.ownerName].filter(Boolean).join(' · '),
          status: '',
          amount: '',
        };
      case 'leads':
        return {
          title: first(r.title, r.contactName, r.id),
          subtitle: [r.stageName || r.stageId, r.contactName && r.title ? r.contactName : '', r.ownerName].filter(Boolean).join(' · '),
          status: '',
          amount: money(r.value, r.currency),
        };
      case 'quotes':
        return {
          title: [r.quoteNumber ? `#${r.quoteNumber}` : '', r.title].filter(Boolean).join(' · ') || r.id,
          subtitle: [r.contactName, first(r.date, r.createdOn) ? formatDate(first(r.date, r.createdOn)) : ''].filter(Boolean).join(' · '),
          status: statusLabel(r.status),
          amount: money(r.total, r.currency),
        };
      case 'cases':
        return {
          title: first(r.subject, r.title, r.id),
          subtitle: [r.stageName || r.stage, labels.priority(first(r.priority)), r.ownerName].filter(Boolean).join(' · '),
          status: '',
          amount: '',
        };
      case 'invoices': {
        const no = invoiceNumberOf(r);
        return {
          title: [no ? `#${no}` : '', labels.invoiceType(first(r.type))].filter(Boolean).join(' · ') || r.id,
          subtitle: [r.contactName, first(r.date, r.createdOn) ? formatDate(first(r.date, r.createdOn)) : ''].filter(Boolean).join(' · '),
          status: statusTextOf('invoices', r, labels),
          amount: money(r.total, r.currency),
        };
      }
      case 'orders':
        return {
          title: r.orderNumber ? `#${r.orderNumber}` : r.id,
          subtitle: [r.customerName, first(r.createdOn, r.createdAt) ? formatDate(first(r.createdOn, r.createdAt)) : ''].filter(Boolean).join(' · '),
          status: statusLabel(r.status),
          amount: money(first(r.total, r.totalAmount), r.currency),
        };
      case 'tasks':
        return {
          title: first(r.title, r.id),
          subtitle: [r.dueDate ? formatDate(r.dueDate) : '', first(r.assigneeName, r.assignedToName)].filter(Boolean).join(' · '),
          status: statusLabel(r.status),
          amount: '',
        };
    }
  };

  const kpiCount = (key: SectionKey): number => (kpis ? (kpis as any)[key] ?? 0 : 0);

  // ---- layer navigation (groups + the layers inside the open group) ----
  const layerMeta = (l: LayerKey) => SECTIONS.find((s) => s.key === l) ?? EXTRA_LAYERS[l as keyof typeof EXTRA_LAYERS];
  /** Number of items of a layer; undefined while an extra layer has not been read yet. */
  const layerCount = (l: LayerKey): number | undefined => {
    if (isLinkedLayer(l)) return linkedLayerCount(l, linked.items);
    if (l === 'calls') return callsLoad.loaded ? callsLoad.calls.length : undefined;
    return kpiCount(l as SectionKey);
  };
  /** A KPI chip / group tap: open the layer and bring the card into view (it sits below the header, media and KPI rows). */
  const openLayer = (l: LayerKey, scroll = false) => {
    setLayer(l);
    if (scroll) scrollRef.current?.scrollTo({ y: Math.max(0, layersY.current - 8), animated: true });
  };

  const sectionRows: Record<string, any>[] = (overview ? ((overview as any)[section] as Record<string, any>[]) : null) || NO_ROWS;
  const activeDef = SECTIONS.find((s) => s.key === section)!;
  const rowsClickable = canOpen(activeDef);

  // ---- search / sort / filter of the linked records (state is kept per section; the activity has its own search) -------------
  const [views, setViews] = useState<Partial<Record<SectionKey, SectionView>>>({});
  const view = views[section] ?? defaultView(section);
  const patchView = useCallback((patch: Partial<SectionView>) => {
    setViews((v) => ({ ...v, [section]: { ...(v[section] ?? defaultView(section)), ...patch } }));
  }, [section]);
  // The toolbar only shows from a few records up; below that the plain, default-sorted list is the whole story.
  const showToolbar = sectionRows.length >= TOOLBAR_MIN_ROWS;
  const debouncedQuery = useDebouncedValue(view.query, 250);
  const chips = useMemo(() => (showToolbar ? chipOptions(section, sectionRows, labels) : []), [showToolbar, section, sectionRows, labels]);
  const chipKey = chips.some((c) => c.key === view.chip) ? view.chip : ALL_KEY; // a chip whose records are gone falls back to "all"
  const shownRows = useMemo(
    () => applyView(
      section,
      sectionRows,
      showToolbar ? { query: debouncedQuery, chip: chipKey, sortKey: view.sortKey, sortDir: view.sortDir } : defaultView(section),
      labels,
    ),
    [section, sectionRows, showToolbar, debouncedQuery, chipKey, view.sortKey, view.sortDir, labels],
  );
  const recordsWindow = useWindowedList(shownRows, {
    pageSize: PAGE_SIZE,
    resetKey: `${section}|${debouncedQuery}|${chipKey}|${view.sortKey}|${view.sortDir}`,
  });
  const narrowed = showToolbar && isNarrowed({ ...view, chip: chipKey });

  const [activityQuery, setActivityQuery] = useState('');
  const debouncedActivityQuery = useDebouncedValue(activityQuery, 250);
  const shownActivity = useMemo(
    () => filterActivity(activity, debouncedActivityQuery, labels.date),
    [activity, debouncedActivityQuery, labels],
  );
  const activityWindow = useWindowedList(shownActivity, { pageSize: ACTIVITY_PAGE, resetKey: debouncedActivityQuery });

  // ---- UI -----------------------------------------------------------------------------------------------
  if (loading && !overview) {
    return (
      <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
        <ScreenHeader title={t('customers.title')} onBack={() => router.back()} color={CUSTOMER_COLOR} />
        <View style={styles.centered}><ActivityIndicator size="large" color={CUSTOMER_COLOR} /></View>
      </View>
    );
  }

  if (!overview || !customer) {
    return (
      <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
        <ScreenHeader title={t('customers.title')} onBack={() => router.back()} color={CUSTOMER_COLOR} />
        <View style={styles.centered}>
          <Text style={{ color: theme.colors.error, marginBottom: 12, textAlign: 'center' }}>
            {error || t('customers.notFound')}
          </Text>
          <Button mode="outlined" onPress={() => { setLoading(true); load(); }}>{t('common.retry')}</Button>
        </View>
      </View>
    );
  }

  const isCompany = customer.type !== 'private';
  const inactive = customer.status === 'inactive';

  const infoRow = (icon: string, label: string, value: string, onPress?: () => void) => (
    <Pressable
      key={label}
      onPress={onPress}
      disabled={!onPress}
      style={[styles.infoRow, { flexDirection }]}
    >
      <MaterialCommunityIcons name={icon as any} size={18} color={theme.colors.onSurfaceVariant} />
      <Text variant="labelMedium" style={{ color: theme.colors.onSurfaceVariant, minWidth: 74, textAlign }}>{label}</Text>
      <Text
        variant="bodyMedium"
        style={{ flex: 1, textAlign, color: onPress ? theme.colors.primary : theme.colors.onSurface }}
      >
        {value}
      </Text>
    </Pressable>
  );

  // Who to call / write to: the customer's own number, else the primary contact, else the first contact.
  const firstContactPhone = String((overview.contacts?.[0] as any)?.phoneNumber || '');
  const callPhone = customer.phone || customer.primaryContactPhone || firstContactPhone;
  const chatPhone = can('chats') ? cleanPhoneNumber(customer.primaryContactPhone || firstContactPhone || customer.phone || '') : '';
  // Back in the chat returns to THIS customer (returnTo); the screen stays mounted in its tab.
  const openChat = (phone: string) => router.push({
    pathname: '/(tabs)/chats/[phoneNumber]',
    params: { phoneNumber: phone, returnTo: `/(tabs)/more/customers/${customer.id}` },
  } as any);

  const quickAction = (icon: string, label: string, color: string, onPress: () => void) => (
    <Pressable
      key={label}
      onPress={onPress}
      style={[styles.quickAction, { backgroundColor: withAlpha(color, 0.12) }]}
    >
      <MaterialCommunityIcons name={icon as any} size={18} color={color} />
      <Text style={{ color, fontWeight: '700', fontSize: 13 }} numberOfLines={1}>{label}</Text>
    </Pressable>
  );

  const moneyKpis: { label: string; value: number | undefined }[] = [
    { label: t('customers.kpiQuotesWon'), value: kpis?.quotesWonTotal },
    { label: t('customers.kpiInvoicesTotal'), value: kpis?.invoicesTotal },
    { label: t('customers.kpiInvoicesPaid'), value: kpis?.invoicesPaidTotal },
    { label: t('customers.kpiOrdersTotal'), value: kpis?.ordersTotal },
  ].filter((k) => (k.value ?? 0) > 0);

  return (
    <KeyboardAvoidingView
      style={[styles.container, { backgroundColor: theme.colors.background }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScreenHeader
        title={customer.name}
        subtitle={isCompany ? t('customers.typeCompany') : t('customers.typePrivate')}
        onBack={() => router.back()}
        color={CUSTOMER_COLOR}
        actions={
          <HeaderMenu
            items={[
              { key: 'edit', title: t('common.edit'), icon: 'pencil-outline', onPress: () => setEditVisible(true) },
              { key: 'delete', title: t('common.delete'), icon: 'delete-outline', destructive: true, dividerBefore: true, onPress: handleDelete },
            ]}
          />
        }
      />

      <ScrollView
        ref={scrollRef}
        contentContainerStyle={{ padding: 16, paddingBottom: 48 }}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[CUSTOMER_COLOR]} />}
      >
        {/* Header card */}
        <Surface style={[styles.card, { backgroundColor: theme.colors.surface }]} elevation={1}>
          <View style={[styles.headerRow, { flexDirection }]}>
            <View style={styles.avatar}>
              <MaterialCommunityIcons name={isCompany ? 'domain' : 'account-outline'} size={28} color={CUSTOMER_COLOR} />
            </View>
            <View style={{ flex: 1 }}>
              <Text variant="titleMedium" style={{ fontWeight: '700', textAlign }} numberOfLines={2}>{customer.name}</Text>
              <View style={[styles.badgesRow, { flexDirection }]}>
                <View style={[styles.badge, { backgroundColor: withAlpha(CUSTOMER_COLOR, 0.12) }]}>
                  <Text style={[styles.badgeText, { color: CUSTOMER_COLOR }]}>
                    {isCompany ? t('customers.typeCompany') : t('customers.typePrivate')}
                  </Text>
                </View>
                <View style={[styles.badge, { backgroundColor: withAlpha(inactive ? '#9E9E9E' : '#16A34A', 0.15) }]}>
                  <Text style={[styles.badgeText, { color: inactive ? theme.colors.onSurfaceVariant : '#16A34A' }]}>
                    {inactive ? t('customers.statusInactive') : t('customers.statusActive')}
                  </Text>
                </View>
              </View>
            </View>
          </View>

          <Divider style={{ marginVertical: 10 }} />

          {customer.taxId ? infoRow('card-account-details-outline', t('customers.taxId'), customer.taxId) : null}
          {customer.phone
            ? infoRow('phone-outline', t('customers.phone'), formatPhoneNumber(customer.phone), () =>
                placeSmartCall({ phoneNumber: customer.phone as string, organization, user, customerName: customer.name }))
            : null}
          {customer.email
            ? infoRow('email-outline', t('customers.email'), customer.email, () => Linking.openURL(`mailto:${customer.email}`))
            : null}
          {customer.address || customer.city
            ? infoRow('map-marker-outline', t('customers.address'), [customer.address, customer.city].filter(Boolean).join(', '))
            : null}
          {customer.ownerName ? infoRow('account-tie-outline', t('customers.owner'), customer.ownerName) : null}
          {customer.customerSince ? infoRow('calendar-check-outline', t('customers.customerSince'), formatDate(customer.customerSince)) : null}
          {customer.notes ? infoRow('note-text-outline', t('customers.notes'), customer.notes) : null}

          {/* One-tap contact: call, WhatsApp chat (primary contact), e-mail */}
          {callPhone || chatPhone || customer.email ? (
            <View style={[styles.quickRow, { flexDirection }]}>
              {callPhone ? quickAction('phone', t('customers.actCall'), '#2e6155', () =>
                placeSmartCall({ phoneNumber: callPhone, organization, user, customerName: customer.name })) : null}
              {chatPhone ? quickAction('whatsapp', t('customers.actChat'), '#16A34A', () => openChat(chatPhone)) : null}
              {customer.email ? quickAction('email-outline', t('customers.actEmail'), '#2563EB', () => Linking.openURL(`mailto:${customer.email}`)) : null}
            </View>
          ) : null}
        </Surface>

        {/* Custom field sections (the cards carry their own horizontal margin; the list already has padding) */}
        <View style={{ marginHorizontal: -16 }}>
          <DynamicFieldsSectionView sections={formSections} data={customer.customFields} lang={i18n.language === 'he' ? 'he' : 'en'} />
        </View>

        {/* KPI chips (tap = jump to that section) */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.kpiRow, { flexDirection }]}>
          {SECTIONS.map((s) => (
            <Pressable
              key={s.key}
              onPress={() => openLayer(s.key, true)}
              style={[styles.kpiChip, { backgroundColor: withAlpha(s.color, 0.1), borderColor: layer === s.key ? s.color : 'transparent' }]}
            >
              <MaterialCommunityIcons name={s.icon as any} size={16} color={s.color} />
              <Text style={{ color: s.color, fontWeight: '700' }}>{kpiCount(s.key)}</Text>
              <Text style={{ color: theme.colors.onSurfaceVariant, fontSize: 12 }}>{t(s.labelKey)}</Text>
            </Pressable>
          ))}
        </ScrollView>

        {moneyKpis.length > 0 ? (
          <View style={[styles.moneyRow, { flexDirection }]}>
            {moneyKpis.map((k) => (
              <Surface key={k.label} style={[styles.moneyCard, { backgroundColor: theme.colors.surface }]} elevation={1}>
                <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant, textAlign }}>{k.label}</Text>
                <Text variant="titleSmall" style={{ fontWeight: '700', textAlign }}>{formatCurrency(k.value as number)}</Text>
              </Surface>
            ))}
          </View>
        ) : null}

        {/* Media + folders of the customer (own files, contacts' files, WhatsApp media) */}
        <Pressable
          onPress={() => router.push({ pathname: '/(tabs)/more/customers/media/[id]', params: { id: customer.id, name: customer.name } } as any)}
        >
          <Surface style={[styles.card, styles.mediaCard, { backgroundColor: theme.colors.surface, flexDirection }]} elevation={1}>
            <View style={[styles.mediaIcon, { backgroundColor: withAlpha(CUSTOMER_COLOR, 0.12) }]}>
              <MaterialCommunityIcons name="image-multiple-outline" size={24} color={CUSTOMER_COLOR} />
            </View>
            <View style={{ flex: 1 }}>
              <Text variant="titleSmall" style={{ fontWeight: '700', textAlign }}>{t('customerMedia.cardTitle')}</Text>
              <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, textAlign }} numberOfLines={1}>
                {mediaCount && mediaCount.files + mediaCount.folders > 0
                  ? t('customerMedia.cardSummary', mediaCount)
                  : t('customerMedia.cardHint')}
              </Text>
            </View>
            <MaterialCommunityIcons
              name={textAlign === 'right' ? 'chevron-left' : 'chevron-right'}
              size={22}
              color={theme.colors.onSurfaceVariant}
            />
          </Surface>
        </Pressable>

        {/* Everything tied to the customer, in groups: people / sales / finance / communication / files / work */}
        <Surface
          style={[styles.card, { backgroundColor: theme.colors.surface, padding: 0, overflow: 'hidden' }]}
          elevation={1}
          onLayout={(e) => { layersY.current = e.nativeEvent.layout.y; }}
        >
          <CustomerLayerNav
            layer={layer}
            onChange={(l) => openLayer(l)}
            allowed={layerAllowed}
            count={layerCount}
            label={(l) => t(layerMeta(l).labelKey)}
            color={(l) => layerMeta(l).color}
            groupLabel={(k) => t(k)}
          />

          {extraLayer ? (
            <CustomerLinkedLayers
              layer={extraLayer}
              color={layerMeta(extraLayer).color}
              org={organization}
              linked={linked}
              calls={callsLoad}
              canOpenEsign={can('esignature')}
              hasPhones={phones.length > 0}
            />
          ) : null}

          {!extraLayer && showToolbar ? (
            <>
              {/* Same search + sort + chips as the customers list: one search box, a sort menu, and the status / stage as chips. */}
              <ListToolbar
                query={view.query}
                onChangeQuery={(q) => patchView({ query: q })}
                placeholder={t(`customers.search${section.charAt(0).toUpperCase()}${section.slice(1)}`)}
                sortOptions={SORTS[section].map((s) => ({ key: s.key, label: t(s.labelKey) }))}
                sortKey={view.sortKey}
                sortDir={view.sortDir}
                onSort={(key) => patchView(nextSort(section, view, key))}
              />
              {chips.length > 0 ? (
                <StatusFilterBar
                  allLabel={t('common.all')}
                  allCount={sectionRows.length}
                  options={chips.map((c) => ({ key: c.key, label: c.label, count: c.count, color: activeDef.color }))}
                  value={chipKey}
                  onChange={(k) => patchView({ chip: k })}
                />
              ) : null}
              {narrowed ? (
                <View style={[styles.narrowRow, { flexDirection, borderBottomColor: theme.colors.outlineVariant }]}>
                  <Text variant="labelMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                    {t('customers.shownOf', { shown: shownRows.length, total: sectionRows.length })}
                  </Text>
                  <Pressable onPress={() => { setViews((v) => ({ ...v, [section]: defaultView(section) })); }} hitSlop={8}>
                    <Text variant="labelMedium" style={{ color: activeDef.color, fontWeight: '700' }}>{t('customers.clearFilters')}</Text>
                  </Pressable>
                </View>
              ) : null}
            </>
          ) : null}

          {extraLayer ? null : sectionRows.length === 0 ? (
            <Text style={{ textAlign: 'center', color: theme.colors.onSurfaceVariant, padding: 24 }}>{t('customers.noRecords')}</Text>
          ) : shownRows.length === 0 ? (
            <Text style={{ textAlign: 'center', color: theme.colors.onSurfaceVariant, padding: 24 }}>{t('customers.noMatch')}</Text>
          ) : (
            recordsWindow.visible.map((row, idx) => {
              const info = rowInfo(section, row)!;
              return (
                <Pressable
                  key={`${section}-${row.id}-${idx}`}
                  disabled={!rowsClickable}
                  onPress={() => openRow(activeDef, String(row.id))}
                  style={[
                    styles.recordRow,
                    { flexDirection, borderTopColor: theme.colors.outlineVariant },
                    idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth },
                  ]}
                >
                  <View style={{ flex: 1 }}>
                    <Text variant="bodyMedium" style={{ fontWeight: '600', textAlign }} numberOfLines={1}>{info.title}</Text>
                    {info.subtitle ? (
                      <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, textAlign }} numberOfLines={1}>{info.subtitle}</Text>
                    ) : null}
                  </View>
                  <View style={{ alignItems: 'flex-end', gap: 2 }}>
                    {info.amount ? <Text variant="bodyMedium" style={{ fontWeight: '700' }}>{info.amount}</Text> : null}
                    {info.status ? (
                      <View style={[styles.badge, { backgroundColor: withAlpha(activeDef.color, 0.12) }]}>
                        <Text style={[styles.badgeText, { color: activeDef.color }]}>{info.status}</Text>
                      </View>
                    ) : null}
                  </View>
                  {section === 'contacts' && can('chats') && row.phoneNumber ? (
                    <Pressable
                      onPress={() => openChat(cleanPhoneNumber(String(row.phoneNumber)))}
                      hitSlop={8}
                      style={[styles.rowChat, { backgroundColor: withAlpha('#16A34A', 0.12) }]}
                    >
                      <MaterialCommunityIcons name="whatsapp" size={18} color="#16A34A" />
                    </Pressable>
                  ) : null}
                  {rowsClickable ? (
                    <MaterialCommunityIcons
                      name={textAlign === 'right' ? 'chevron-left' : 'chevron-right'}
                      size={20}
                      color={theme.colors.onSurfaceVariant}
                      style={{ opacity: 0.5 }}
                    />
                  ) : null}
                </Pressable>
              );
            })
          )}
          {!extraLayer && shownRows.length > PAGE_SIZE ? (
            <ListPaginationFooter
              count={recordsWindow.count}
              total={shownRows.length}
              hasMore={recordsWindow.hasMore}
              onLoadMore={recordsWindow.loadMore}
              onLoadAll={recordsWindow.loadAll}
            />
          ) : null}
        </Surface>

        {/* Activity + add note */}
        <Surface style={[styles.card, { backgroundColor: theme.colors.surface }]} elevation={1}>
          <Text variant="titleSmall" style={{ fontWeight: '700', textAlign, marginBottom: 10 }}>{t('customers.sectionActivity')}</Text>
          <TextInput
            mode="outlined"
            value={noteText}
            onChangeText={setNoteText}
            placeholder={t('customers.notePlaceholder')}
            multiline
            numberOfLines={2}
            style={{ marginBottom: 8 }}
          />
          <Button
            mode="contained"
            icon="note-plus-outline"
            buttonColor={CUSTOMER_COLOR}
            onPress={handleAddNote}
            loading={addingNote}
            disabled={addingNote || !noteText.trim()}
            style={{ alignSelf: flexDirection === 'row-reverse' ? 'flex-start' : 'flex-end', marginBottom: 12 }}
          >
            {t('customers.addNote')}
          </Button>

          {/* A long history: search it (text, user, date) and read it a page at a time. */}
          {activity.length > ACTIVITY_PAGE ? (
            <View style={{ marginHorizontal: -16, marginBottom: 4 }}>
              <ListToolbar query={activityQuery} onChangeQuery={setActivityQuery} placeholder={t('customers.searchActivity')} />
            </View>
          ) : null}

          {activity.length === 0 ? (
            <Text style={{ textAlign: 'center', color: theme.colors.onSurfaceVariant, padding: 12 }}>{t('customers.noActivity')}</Text>
          ) : shownActivity.length === 0 ? (
            <Text style={{ textAlign: 'center', color: theme.colors.onSurfaceVariant, padding: 12 }}>{t('customers.noMatch')}</Text>
          ) : (
            activityWindow.visible.map((a, idx) => (
              <View key={`${a.timestamp}-${idx}`} style={[styles.activityRow, { flexDirection }]}>
                <View style={[styles.activityDot, { backgroundColor: withAlpha(CUSTOMER_COLOR, 0.12) }]}>
                  <MaterialCommunityIcons name={(ACTIVITY_ICONS[a.type] || 'history') as any} size={16} color={CUSTOMER_COLOR} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text variant="bodyMedium" style={{ textAlign }}>{a.note}</Text>
                  <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, textAlign }}>
                    {[a.userName, a.timestamp ? formatDateTime(a.timestamp) : ''].filter(Boolean).join(' · ')}
                  </Text>
                </View>
              </View>
            ))
          )}
          {shownActivity.length > ACTIVITY_PAGE ? (
            <ListPaginationFooter
              count={activityWindow.count}
              total={shownActivity.length}
              hasMore={activityWindow.hasMore}
              onLoadMore={activityWindow.loadMore}
              onLoadAll={activityWindow.loadAll}
            />
          ) : null}
        </Surface>
      </ScrollView>

      <CustomerFormModal
        visible={editVisible}
        onDismiss={() => setEditVisible(false)}
        organization={organization}
        user={user}
        customer={customer}
        onSaved={(updated: Customer) => {
          setEditVisible(false);
          setOverview((o) => (o ? { ...o, customer: { ...o.customer, ...updated, activity: updated.activity ?? o.customer.activity } } : o));
          load(); // refresh the activity log (status changes add an entry)
        }}
        onOpenExisting={(otherId) => router.push({ pathname: '/(tabs)/more/customers/[id]', params: { id: otherId } } as any)}
      />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  centered: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24 },
  card: { borderRadius: borderRadius.md, padding: 16, marginBottom: 12 },
  headerRow: { alignItems: 'center', gap: 12 },
  avatar: {
    width: 52, height: 52, borderRadius: 26,
    backgroundColor: CUSTOMER_COLOR + '18',
    justifyContent: 'center', alignItems: 'center',
  },
  badgesRow: { alignItems: 'center', gap: 8, marginTop: 6, flexWrap: 'wrap' },
  badge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10 },
  badgeText: { fontSize: 12, fontWeight: '700' },
  infoRow: { alignItems: 'center', gap: 8, paddingVertical: 5 },
  quickRow: { gap: 8, marginTop: 10 },
  quickAction: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, height: 42, borderRadius: 12 },
  rowChat: { width: 34, height: 34, borderRadius: 17, justifyContent: 'center', alignItems: 'center' },
  kpiRow: { gap: 8, paddingBottom: 12 },
  kpiChip: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingHorizontal: 12, height: 36, borderRadius: 18, borderWidth: 1,
  },
  mediaCard: { alignItems: 'center', gap: 12 },
  mediaIcon: { width: 44, height: 44, borderRadius: 22, justifyContent: 'center', alignItems: 'center' },
  moneyRow: { flexWrap: 'wrap', gap: 8, marginBottom: 12 },
  moneyCard: { flexGrow: 1, minWidth: '45%', borderRadius: borderRadius.md, padding: 12 },
  recordRow: { alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 12 },
  narrowRow: { alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  activityRow: { gap: 10, paddingVertical: 8, alignItems: 'flex-start' },
  activityDot: { width: 28, height: 28, borderRadius: 14, justifyContent: 'center', alignItems: 'center' },
});
