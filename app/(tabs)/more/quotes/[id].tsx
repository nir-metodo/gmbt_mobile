import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import {
  View,
  StyleSheet,
  ScrollView,
  Pressable,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Share,
  TouchableOpacity,
  FlatList,
  BackHandler,
  Linking,
} from 'react-native';
import {
  Text,
  Chip,
  ActivityIndicator,
  Portal,
  Modal,
  TextInput,
  Button,
  IconButton,
  Divider,
  SegmentedButtons,
  Menu,
  Searchbar,
} from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import * as Clipboard from 'expo-clipboard';
import { useAuthStore } from '../../../../stores/authStore';
import { useAppTheme } from '../../../../hooks/useAppTheme';
import { useRTL } from '../../../../hooks/useRTL';
import { quotesApi } from '../../../../services/api/quotes';
import { leadsApi } from '../../../../services/api/leads';
import axiosInstance from '../../../../services/api/axiosInstance';
import { ENDPOINTS } from '../../../../constants/api';
import { catalogApi, type CatalogCustomColumn, type CatalogFieldsConfig } from '../../../../services/api/catalog';
import { cacheEntity, getCachedEntity } from '../../../../services/entityCache';
import { chatsApi } from '../../../../services/api/chats';
import { contactsApi } from '../../../../services/api/contacts';
import { usersApi } from '../../../../services/api/users';
import { formatDate, formatCurrency, getInitials } from '../../../../utils/formatters';
import { invoicesApi } from '../../../../services/api/invoices';
import { buildQuoteHtml, getQuotePdfBranding, openPdf } from '../../../../utils/documentPdf';
import { resolveQuoteTerms } from '../../../../utils/quoteTerms';
import { sendQuoteTemplateWithPdf } from '../../../../services/quoteWhatsApp';
import { placeSmartCall } from '../../../../utils/phoneCall';
import { getInvoiceParamsForStage } from '../../../../utils/quoteInvoiceStage';
import { borderRadius } from '../../../../constants/theme';
import type { Quote, QuoteItem, Contact, OrgUser } from '../../../../types';
import { useDirtyTracker } from '../../../../hooks/useDirtyTracker';
import { ScreenHeader } from '../../../../components/ScreenHeader';
import { HeaderMenu } from '../../../../components/HeaderMenu';
import PaymentFormSheet from '../../../../components/PaymentFormSheet';
import { paymentsApi } from '../../../../services/api/payments';
import { StatusFilterBar } from '../../../../components/StatusFilterBar';
import { StickySaveBar } from '../../../../components/StickySaveBar';
import { PrimaryActionBar } from '../../../../components/PrimaryActionBar';
import { CollapsibleSection } from '../../../../components/CollapsibleSection';
import { resolveFromNumberId } from '../../../../services/whatsappDocSender';
import {
  addCatalogProductToItems,
  buildQuoteItemsFromProducts,
  loadQuoteCatalog,
  getLinkedRowsConfig,
  newExtraRow,
  quoteItemTotals,
} from '../../../../utils/quoteCatalogLines';
import { dyn } from '../../../../utils/dynColor';
import { toast } from '../../../../utils/toast';

// Last 9 digits - matches 0501234567 / 972501234567 / +972-50-1234567 alike.
const phoneKey = (p?: string) => {
  const d = String(p || '').replace(/\D/g, '');
  return d.length > 9 ? d.slice(-9) : d;
};

const STATUS_COLORS: Record<string, string> = {
  draft: '#9E9E9E',
  sent: '#2196F3',
  accepted: '#4CAF50',
  awaiting_payment: '#FF9800',
  paid: '#388E3C',
  rejected: '#F44336',
  expired: '#795548',
};

const STATUS_ICONS: Record<string, string> = {
  draft: 'file-edit-outline',
  sent: 'send-check',
  accepted: 'check-circle',
  awaiting_payment: 'clock-outline',
  paid: 'cash-check',
  rejected: 'close-circle',
  expired: 'clock-alert-outline',
};

const ALL_STATUSES = ['draft', 'sent', 'accepted', 'awaiting_payment', 'paid', 'rejected', 'expired'] as const;
const CURRENCIES = [
  { code: 'ILS', symbol: '₪', label: 'ILS (₪)' },
  { code: 'USD', symbol: '$', label: 'USD ($)' },
  { code: 'EUR', symbol: '€', label: 'EUR (€)' },
  { code: 'GBP', symbol: '£', label: 'GBP (£)' },
] as const;

function getStatusColor(status: string): string {
  return STATUS_COLORS[status] || '#9E9E9E';
}

// ── Catalog picker helpers (mirror the Catalog screen so the "from catalog" picker shows the same
// title + columns configured in the web Catalog → Columns settings) ─────────────────────────────
const CATALOG_BASE_TOKENS = ['image', 'name', 'category', 'sku', 'unitPrice', 'stock'];

function catFormatValue(v: any, isRTL: boolean): string {
  if (typeof v === 'boolean') return v ? (isRTL ? 'כן' : 'Yes') : (isRTL ? 'לא' : 'No');
  return String(v);
}

function catHasVal(v: any): boolean {
  return v !== undefined && v !== null && v !== '';
}

// Full ordered token list (base + custom + link) honoring the web-configured column order.
function catResolveColumnOrder(savedOrder: any, customCols: CatalogCustomColumn[]): string[] {
  const customTokens = (customCols || []).map((c) => `custom:${c.id}`);
  const natural = [...CATALOG_BASE_TOKENS, ...customTokens, 'link'];
  const saved = Array.isArray(savedOrder) ? savedOrder.filter((tok: string) => natural.includes(tok)) : [];
  return [...saved, ...natural.filter((tok) => !saved.includes(tok))];
}

// The item's display title — prefer base fields, then the configured required (possibly custom)
// field, then the first filled custom column, so a catalog whose data lives only in custom fields
// (e.g. a car catalog) never renders a blank row.
function catBuildTitle(item: any, columns: CatalogCustomColumn[], cfg: CatalogFieldsConfig, isRTL: boolean): { title: string; titleKey: string | null } {
  const cf = item.customFields || {};
  let titleKey: string | null = null;
  let title = item.name || item.sku || item.category || '';
  if (!title) {
    const reqKey = cfg?.requiredField;
    if (reqKey && catHasVal(cf[reqKey])) {
      titleKey = reqKey;
      title = catFormatValue(cf[reqKey], isRTL);
    } else {
      const firstFilled = (columns || []).find((c) => catHasVal(cf[c.key]));
      if (firstFilled) {
        titleKey = firstFilled.key;
        title = catFormatValue(cf[firstFilled.key], isRTL);
      }
    }
  }
  return { title: title || '—', titleKey };
}

function getCurrencySymbol(currency: string): string {
  const found = CURRENCIES.find((c) => c.code === currency);
  return found?.symbol || currency || '₪';
}

// A line's text lives in `description` (same as the web). Older app lines kept a title in `name` plus
// a `description` — merge them into the single text field so nothing is hidden or dropped.
function normalizeLine(i: QuoteItem): QuoteItem {
  const name = (i.name || '').trim();
  if (!name) {
    const { name: _unused, ...rest } = i;
    return rest as QuoteItem;
  }
  const desc = (i.description || '').trim();
  const text = desc && !desc.startsWith(name) ? `${name}\n${desc}` : desc || name;
  const { name: _n, ...rest } = i;
  return { ...rest, description: text } as QuoteItem;
}

const lineText = (i: QuoteItem): string => String(i.description || i.name || '');
const isEmptyExtraLine = (i: QuoteItem): boolean => i.lineKind === 'extra' && !lineText(i).trim();

function createEmptyItem(): QuoteItem {
  return {
    id: `item_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
    type: 'item',
    description: '',
    quantity: 1,
    unitPrice: 0,
    discount: 0,
    total: 0,
  };
}

export default function QuoteDetailScreen() {
  const router = useRouter();
  const { id, prefillContactName, prefillContactPhone, prefillTitle, prefillLeadId, prefillProducts } = useLocalSearchParams<{
    id: string;
    prefillProducts?: string;
    prefillContactName?: string;
    prefillContactPhone?: string;
    prefillTitle?: string;
    prefillLeadId?: string;
  }>();
  const insets = useSafeAreaInsets();
  const theme = useAppTheme();
  const { isRTL, flexDirection, textAlign } = useRTL();
  const { t } = useTranslation();

  const user = useAuthStore((s) => s.user);

  // Show the quote we already loaded in the list immediately, then refresh in the
  // background — avoids the long full-screen spinner on a slow `getById` round-trip.
  const cachedQuote = id && id !== 'new' ? getCachedEntity<Quote>('quotes', id) : undefined;
  const [quote, setQuote] = useState<Quote | null>(cachedQuote ?? null);
  const [loading, setLoading] = useState(!cachedQuote);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [sending, setSending] = useState(false);

  const [saving, setSaving] = useState(false);
  const [statusSaving, setStatusSaving] = useState(false);
  const [formTitle, setFormTitle] = useState('');
  const [formContactName, setFormContactName] = useState('');
  const [formContactPhone, setFormContactPhone] = useState('');
  const [formNotes, setFormNotes] = useState('');
  const [formTerms, setFormTerms] = useState('');
  const [formDate, setFormDate] = useState('');
  const [formValidUntil, setFormValidUntil] = useState('');
  const [formDiscount, setFormDiscount] = useState('0');
  const [formDiscountType, setFormDiscountType] = useState<'percent' | 'fixed'>('fixed');
  const [formTax, setFormTax] = useState('18');
  // Line prices already include VAT (see calculatedTotals). A new quote starts from the org default (Settings → quotes).
  const [formInclVat, setFormInclVat] = useState(false);
  const [formCurrency, setFormCurrency] = useState('ILS');
  const [formStatus, setFormStatus] = useState<string>('draft');
  const [formSalesperson, setFormSalesperson] = useState('');
  const [formSalespersonId, setFormSalespersonId] = useState('');
  const [formContactId, setFormContactId] = useState('');
  // Lead this quote belongs to (prefilled from the lead / chat, or auto-linked from the contact's open lead).
  const [formLeadId, setFormLeadId] = useState('');
  const [formLeadTitle, setFormLeadTitle] = useState('');
  const [leadChoices, setLeadChoices] = useState<any[]>([]); // several open leads for the contact -> user picks
  const [formItems, setFormItems] = useState<QuoteItem[]>([]);
  const [clearingEnabled, setClearingEnabled] = useState(false);
  const [paymentVisible, setPaymentVisible] = useState(false);
  useEffect(() => {
    if (!user?.organization) return;
    paymentsApi.getClearingSettings(user.organization)
      .then((st) => { if (st?.enabledEntities?.quotes) setClearingEnabled(true); })
      .catch(() => {});
  }, [user?.organization]);
  const [currencyMenuVisible, setCurrencyMenuVisible] = useState(false);
  const [statusMenuVisible, setStatusMenuVisible] = useState(false);
  const [previewVisible, setPreviewVisible] = useState(false);

  // Dirty tracking: a single contextual Save bar appears only when something changed (no "Edit" mode).
  // Status is saved on its own (one tap), so it is intentionally not part of the snapshot.
  const formSnapshot = useMemo(
    () =>
      JSON.stringify({
        t: formTitle,
        cn: formContactName,
        cp: formContactPhone,
        ci: formContactId,
        n: formNotes,
        tr: formTerms,
        d: formDate,
        vu: formValidUntil,
        di: formDiscount,
        dt: formDiscountType,
        tx: formTax,
        iv: formInclVat,
        cu: formCurrency,
        sp: formSalespersonId || formSalesperson,
        it: formItems
          .filter((i) => lineText(i).trim())
          .map((i) => [lineText(i), i.quantity, i.unitPrice, i.discount || 0, i.type || '', i.lineKind || '']),
      }),
    [formTitle, formContactName, formContactPhone, formContactId, formNotes, formTerms, formDate, formValidUntil, formDiscount, formDiscountType, formTax, formInclVat, formCurrency, formSalesperson, formSalespersonId, formItems],
  );
  const { dirty, markClean } = useDirtyTracker(formSnapshot);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;

  // Timeline (change history) — mirrors leads/cases so quote edits are documented & visible.
  const [timelineEvents, setTimelineEvents] = useState<any[]>([]);
  const [timelineLoading, setTimelineLoading] = useState(false);

  // Contact picker modal
  const [contactPickerVisible, setContactPickerVisible] = useState(false);
  const [contactSearch, setContactSearch] = useState('');
  const [contactResults, setContactResults] = useState<Contact[]>([]);
  const [contactSearching, setContactSearching] = useState(false);
  const [selectedContact, setSelectedContact] = useState<Contact | null>(null);
  const contactDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // User picker
  const [orgUsers, setOrgUsers] = useState<OrgUser[]>([]);
  const [orgUsersLoading, setOrgUsersLoading] = useState(false);
  const [userPickerVisible, setUserPickerVisible] = useState(false);
  const [userSearch, setUserSearch] = useState('');

  // Catalog picker (from quote branding)
  const [inventoryVisible, setInventoryVisible] = useState(false);
  const [inventoryItems, setInventoryItems] = useState<any[]>([]);
  const [inventorySearch, setInventorySearch] = useState('');
  const [debouncedInventorySearch, setDebouncedInventorySearch] = useState('');
  const [inventoryLoading, setInventoryLoading] = useState(false);
  const [catalogColumns, setCatalogColumns] = useState<CatalogCustomColumn[]>([]);
  const [catalogFieldsConfig, setCatalogFieldsConfig] = useState<CatalogFieldsConfig>({});

  // Debounce the catalog search so filtering a large catalog (hundreds of items) stays snappy.
  useEffect(() => {
    const h = setTimeout(() => setDebouncedInventorySearch(inventorySearch), 200);
    return () => clearTimeout(h);
  }, [inventorySearch]);

  // Link the quote to the contact's lead: the contact's latest open lead is linked automatically
  // (changeable in the lead field); none -> no link. Same rule as the web quote form.
  const suggestLeadForPhone = useCallback(async (phone: string) => {
    setLeadChoices([]);
    if (!phone || !user?.organization) return;
    try {
      const res = await axiosInstance.post(ENDPOINTS.SEARCH_LEADS, { organization: user.organization, searchTerm: phone, limit: 30 });
      const key = phoneKey(phone);
      const raw = res.data;
      const list: any[] = Array.isArray(raw) ? raw : raw?.Data || raw?.data || [];
      const open = list.filter((l) => phoneKey(l.contactPhone || l.phoneNumber) === key && l.stageId !== 'won' && l.stageId !== 'lost');
      if (open.length > 0) {
        // Default = the contact's LATEST open lead (changeable in the lead field).
        const created = (l: any) => new Date(l.createdOn || l.createdAt || l.date || 0).getTime() || 0;
        const latest = [...open].sort((a, b) => created(b) - created(a))[0];
        setFormLeadId(latest.id);
        setFormLeadTitle(latest.title || '');
      }
    } catch { /* no link - the quote is still created */ }
  }, [user?.organization]);

  // Put a quote from the server into state and (unless the user has unsaved edits) into the form.
  const applyServerQuote = useCallback((q: Quote) => {
    setQuote(q);
    if (!dirtyRef.current) {
      openEditModeWithQuote(q);
      markClean();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fetchQuote = useCallback(async () => {
    if (!user?.organization || !id) return;
    try {
      setError(null);
      if (id === 'new') {
        let defaultNotes = '';
        let defaultTerms = '';
        let defaultTax = 18;
        let defaultCurrency = 'ILS';
        let defaultInclVat = false;
        try {
          const branding = await quotesApi.getBranding(user.organization);
          if (branding) {
            defaultNotes = branding.defaultNotes || '';
            defaultTerms = branding.defaultTerms || '';
            defaultTax = branding.defaultTax ?? 18;
            defaultCurrency = branding.defaultCurrency || 'ILS';
            defaultInclVat = branding.pricesIncludeVatDefault === true;
          }
        } catch { /* use defaults */ }
        // Quote opened from a lead: pull the lead's chosen catalog products in (with their delivery /
        // promotion / add-on lines, exactly as the web does) instead of starting from an empty quote.
        let prefillItems: QuoteItem[] = [];
        if (prefillProducts) {
          try {
            const products = JSON.parse(prefillProducts);
            if (Array.isArray(products) && products.length > 0) {
              const cat = await loadQuoteCatalog(user.organization);
              prefillItems = buildQuoteItemsFromProducts(products, cat, { keepExtraRows: true }) as QuoteItem[];
            }
          } catch { /* malformed param - start with an empty quote */ }
        }
        const newQuote: Quote = {
          id: 'new',
          title: prefillTitle || t('quotes.defaultTitle'),
          contactName: prefillContactName || '',
          contactPhone: prefillContactPhone || '',
          currency: defaultCurrency,
          items: prefillItems,
          status: 'draft',
          subtotal: 0,
          discount: 0,
          tax: defaultTax,
          pricesIncludeVat: defaultInclVat,
          total: 0,
          notes: defaultNotes,
          terms: resolveQuoteTerms(defaultTerms),
          leadId: prefillLeadId || undefined,
        };
        setQuote(newQuote);
        openEditModeWithQuote(newQuote);
        markClean();
        setLoading(false);
        // New quote opened from a chat/contact (no lead given): link to the contact's lead, or ask which one.
        if (prefillContactPhone && !prefillLeadId) suggestLeadForPhone(prefillContactPhone);
        return;
      }
      const result = await quotesApi.getById(user.organization, id);
      if (result) {
        applyServerQuote(result);
        cacheEntity('quotes', result);
      } else {
        const allResult = await quotesApi.getAll(user.organization);
        const list = Array.isArray(allResult.data) ? allResult.data : [];
        const found = list.find((q) => q.id === id);
        if (found) {
          applyServerQuote(found);
        } else {
          setError(t('common.noResults'));
        }
      }
    } catch (err: any) {
      try {
        const allResult = await quotesApi.getAll(user.organization);
        const list = Array.isArray(allResult.data) ? allResult.data : [];
        const found = list.find((q) => q.id === id);
        if (found) {
          applyServerQuote(found);
        } else {
          setError(err.message || t('errors.generic'));
        }
      } catch {
        setError(err.message || t('errors.generic'));
      }
    } finally {
      setLoading(false);
    }
  }, [user?.organization, id, t, prefillProducts]);

  useEffect(() => {
    fetchQuote();
  }, [fetchQuote]);

  // Load the quote's change history (created / updated / status changes) written by the backend.
  const fetchQuoteTimeline = useCallback(async () => {
    if (!user?.organization || !id || id === 'new') return;
    setTimelineLoading(true);
    try {
      const data = await contactsApi.getTimeline(user.organization, `quote_${id}`).catch(() => []);
      const arr = Array.isArray(data) ? data : [];
      arr.sort((a: any, b: any) => {
        const ta = new Date(a.createdOn || a.CreateDateTimeUTC || a.timestamp || 0).getTime();
        const tb = new Date(b.createdOn || b.CreateDateTimeUTC || b.timestamp || 0).getTime();
        return tb - ta;
      });
      setTimelineEvents(arr);
    } catch {
      setTimelineEvents([]);
    } finally {
      setTimelineLoading(false);
    }
  }, [user?.organization, id]);

  useEffect(() => {
    fetchQuoteTimeline();
  }, [fetchQuoteTimeline]);

  const openEditModeWithQuote = useCallback((q: Quote) => {
    setFormTitle(q.title || '');
    setFormContactName(q.contactName || '');
    setFormContactPhone(q.contactPhone || q.phoneNumber || '');
    setFormLeadId((q as any).leadId || '');
    setFormLeadTitle((q as any).leadTitle || '');
    setFormNotes(q.notes || '');
    setFormTerms(q.terms || '');
    setFormDate(q.date ? formatDate(q.date, 'yyyy-MM-dd') : '');
    setFormValidUntil(q.validUntil ? formatDate(q.validUntil, 'yyyy-MM-dd') : '');
    setFormDiscount(String(q.discount || 0));
    setFormDiscountType(q.discountType || 'fixed');
    setFormTax(String(q.tax ?? 18));
    setFormInclVat(q.pricesIncludeVat === true);
    setFormCurrency(q.currency || 'ILS');
    setFormStatus(q.status || 'draft');
    setFormSalesperson(q.salespersonName || '');
    setFormSalespersonId((q as any).salespersonId || '');
    setFormContactId((q as any).contactId || '');
    setFormItems(q.items && q.items.length > 0 ? q.items.map((i) => normalizeLine({ ...i })) : [createEmptyItem()]);
  }, []);

  // Cached list item → fill the form instantly (the background refresh below only overwrites a clean form).
  useEffect(() => {
    if (cachedQuote) {
      openEditModeWithQuote(cachedQuote);
      markClean();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Throw away unsaved edits and restore the form from the saved quote.
  const discardChanges = useCallback(() => {
    if (!quote) return;
    openEditModeWithQuote(quote);
    setSelectedContact(null);
    markClean();
  }, [quote, openEditModeWithQuote, markClean]);

  const leaveScreen = useCallback(() => {
    if (id === 'new' && prefillLeadId && !router.canGoBack()) {
      router.replace({ pathname: '/(tabs)/leads/[id]', params: { id: prefillLeadId } });
    } else if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(tabs)/more/quotes');
    }
  }, [id, router, prefillLeadId]);

  // Back never silently drops edits: ask once, only when something actually changed.
  const handleBack = useCallback(() => {
    if (!dirty) {
      leaveScreen();
      return;
    }
    Alert.alert(
      t('docs.unsavedTitle', 'שינויים שלא נשמרו'),
      t('docs.unsavedMessage', 'לצאת בלי לשמור את השינויים?'),
      [
        { text: t('docs.keepEditing', 'המשך עריכה'), style: 'cancel' },
        { text: t('docs.exitWithoutSaving', 'צא בלי לשמור'), style: 'destructive', onPress: leaveScreen },
      ],
    );
  }, [dirty, leaveScreen, t]);

  useEffect(() => {
    if (!dirty) return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      handleBack();
      return true;
    });
    return () => sub.remove();
  }, [dirty, handleBack]);

  const calculatedTotals = useMemo(() => {
    // Priced lines add up; promotion lines (type 'discount') are subtracted before tax — same maths as the web.
    const { subtotal: rawSum, lineDiscounts } = quoteItemTotals(formItems);
    const discountValue = parseFloat(formDiscount) || 0;
    const generalDiscount = formDiscountType === 'percent'
      ? rawSum * (discountValue / 100)
      : discountValue;
    const grossDiscount = generalDiscount + lineDiscounts;
    const taxRate = parseFloat(formTax) || 0;
    if (formInclVat) {
      // Prices already include VAT: the total stays what the customer pays and VAT is backed out of it; subtotal / discount /
      // afterDiscount are stored net (the invoice model) — same maths as the web (gmbt_frontend utils/quoteColumns.js computeQuoteTotals).
      const div = 1 + taxRate / 100;
      const grossTotal = Math.max(rawSum - grossDiscount, 0);
      const afterDiscount = grossTotal / div;
      return {
        subtotal: rawSum / div, discountAmount: grossDiscount / div, afterDiscount, taxAmount: grossTotal - afterDiscount, total: grossTotal,
        grossSubtotal: rawSum, grossDiscount,
      };
    }
    const afterDiscount = Math.max(rawSum - grossDiscount, 0);
    const taxAmount = afterDiscount * (taxRate / 100);
    return {
      subtotal: rawSum, discountAmount: grossDiscount, afterDiscount, taxAmount, total: afterDiscount + taxAmount,
      grossSubtotal: rawSum, grossDiscount,
    };
  }, [formItems, formDiscount, formDiscountType, formTax, formInclVat]);

  const updateItem = useCallback((index: number, field: keyof QuoteItem, value: any) => {
    setFormItems((prev) => {
      const updated = [...prev];
      const item = { ...updated[index], [field]: value };
      if (field === 'quantity' || field === 'unitPrice' || field === 'discount') {
        const raw = item.quantity * item.unitPrice;
        item.total = Math.max(raw - (item.discount || 0), 0);
      }
      updated[index] = item;
      return updated;
    });
  }, []);

  const addItem = useCallback(() => {
    setFormItems((prev) => [...prev, createEmptyItem()]);
  }, []);

  // Catalog + the quote settings (delivery / add-ons / promotions) that drive the lines a product brings with it.
  const [quoteCatalog, setQuoteCatalog] = useState<{ catalog: any[]; catalogCustomColumns: any[]; branding: any }>({
    catalog: [],
    catalogCustomColumns: [],
    branding: {},
  });
  useEffect(() => {
    if (!user?.organization) return;
    loadQuoteCatalog(user.organization).then(setQuoteCatalog).catch(() => {});
  }, [user?.organization]);

  // The add-ons a quote can offer = the add-ons of every product line on it (de-duplicated by name).
  const extraOptions = useMemo(() => {
    const seen = new Set<string>();
    const out: { name: string; price: number; image?: string; link?: string }[] = [];
    formItems.forEach((it) => {
      if ((it.type && it.type !== 'item') || it.lineKind) return;
      let extras: any[] = Array.isArray(it.availableExtras) ? it.availableExtras : [];
      if (!extras.length) {
        const first = lineText(it).split('\n')[0].trim();
        const ci = quoteCatalog.catalog
          .filter((c) => c.name && first.startsWith(String(c.name).trim()))
          .sort((a, b) => String(b.name).trim().length - String(a.name).trim().length)[0];
        extras = Array.isArray(ci?.extras) ? ci.extras : [];
      }
      extras.forEach((ex) => {
        const key = String(ex?.name || '').trim();
        if (!key || seen.has(key)) return;
        seen.add(key);
        out.push({ name: key, price: Number(ex.price) || 0, image: ex.image || '', link: ex.link || '' });
      });
    });
    return out;
  }, [formItems, quoteCatalog.catalog]);

  const addExtraRow = useCallback(() => {
    setFormItems((prev) => [
      ...prev.filter((i) => lineText(i).trim() || Number(i.unitPrice) > 0 || i.lineKind),
      { ...newExtraRow(), id: `item_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`, total: 0 } as QuoteItem,
    ]);
  }, []);

  // Choosing an add-on fills the row (name, price, image, link); choosing "none" clears it back to a placeholder.
  const pickExtra = useCallback((index: number, name: string) => {
    setFormItems((prev) => {
      const o = extraOptions.find((x) => x.name === name);
      const updated = [...prev];
      const base = { ...updated[index] };
      delete (base as any).selectedByCustomer;
      delete (base as any).selectedAt;
      const unitPrice = o ? o.price || 0 : 0;
      updated[index] = {
        ...base,
        description: o ? o.name : '',
        unitPrice,
        quantity: base.quantity || 1,
        image: o?.image || '',
        link: o?.link || '',
        total: unitPrice * (base.quantity || 1),
      };
      return updated;
    });
  }, [extraOptions]);

  const removeItem = useCallback((index: number) => {
    setFormItems((prev) => {
      if (prev.length <= 1) return prev;
      return prev.filter((_, i) => i !== index);
    });
  }, []);

  // ── Contact lookup ────────────────────────────────────────────────
  const handleContactSearch = useCallback((text: string) => {
    setContactSearch(text);
    if (contactDebounceRef.current) clearTimeout(contactDebounceRef.current);
    setContactSearching(true);
    contactDebounceRef.current = setTimeout(async () => {
      try {
        // A phone-like search matches on the last 9 digits (05x… and 9725… both hit); anything else searches by name.
        const typed = text.trim();
        const digits = typed.replace(/\D/g, '');
        const term = digits.length >= 5 && /^[\d\s+\-()]+$/.test(typed) ? digits.slice(-9) : typed;
        const results = await contactsApi.search(user?.organization || '', term || ' ', 30);
        setContactResults(results);
      } catch { setContactResults([]); }
      finally { setContactSearching(false); }
    }, 300);
  }, [user?.organization]);

  const openContactPicker = useCallback(() => {
    setContactPickerVisible(true);
    setContactSearch('');
    setContactResults([]);
    setContactSearching(true);
    contactsApi.search(user?.organization || '', ' ', 30)
      .then((r) => setContactResults(r))
      .catch(() => setContactResults([]))
      .finally(() => setContactSearching(false));
  }, [user?.organization]);

  const handleSelectContact = useCallback((contact: Contact) => {
    setSelectedContact(contact);
    setFormContactId(contact.id || (contact as any).contactId || '');
    setFormContactName(contact.fullName || contact.name || '');
    const phone = contact.phoneNumber || (contact as any).phone || '';
    setFormContactPhone(phone);
    setContactSearch('');
    setContactResults([]);
    setContactPickerVisible(false);
    if (id === 'new' && phone) suggestLeadForPhone(phone);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // Open the contact's own page (by contact id, else by phone like the lead screen does).
  const goToContact = useCallback(() => {
    const navId = formContactId || formContactPhone.replace(/\D/g, '');
    if (navId) router.push({ pathname: '/(tabs)/contacts/[id]', params: { id: navId } });
  }, [formContactId, formContactPhone, router]);

  // The picker's search box was a phone number nobody has: use it as the quote's contact phone (no contact record).
  const handleUseTypedPhone = useCallback((phone: string) => {
    setSelectedContact(null);
    setFormContactId('');
    setFormContactName('');
    setFormContactPhone(phone);
    setContactSearch('');
    setContactResults([]);
    setContactPickerVisible(false);
    if (id === 'new') suggestLeadForPhone(phone);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const clearContact = useCallback(() => {
    setSelectedContact(null);
    setFormContactId('');
    setFormContactName('');
    setFormContactPhone('');
  }, []);

  // ── User picker ───────────────────────────────────────────────────
  const loadOrgUsers = useCallback(async () => {
    if (orgUsers.length > 0) return;
    setOrgUsersLoading(true);
    try {
      const users = await usersApi.getAll(user?.organization || '');
      setOrgUsers(users);
    } catch { setOrgUsers([]); }
    finally { setOrgUsersLoading(false); }
  }, [user?.organization, orgUsers.length]);

  const handleOpenUserPicker = useCallback(() => {
    setUserSearch('');
    setUserPickerVisible(true);
    loadOrgUsers();
  }, [loadOrgUsers]);

  // ── Catalog picker ───────────────────────────────────────────────
  // Load the FULL catalog (items + the custom columns and field config set in the web
  // Catalog → Columns settings) so the picker renders the same title + columns as the catalog
  // screen. Using branding.catalogItems alone left car-style catalogs (data only in custom fields)
  // showing blank rows.
  const openInventoryPicker = useCallback(async () => {
    setInventoryVisible(true);
    if (inventoryItems.length === 0) {
      setInventoryLoading(true);
      try {
        const data = await catalogApi.getAll(user?.organization || '');
        setInventoryItems(Array.isArray(data.catalogItems) ? data.catalogItems : []);
        setCatalogColumns(Array.isArray(data.catalogCustomColumns) ? data.catalogCustomColumns : []);
        setCatalogFieldsConfig(data.catalogFieldsConfig || {});
      } catch { setInventoryItems([]); }
      finally { setInventoryLoading(false); }
    }
  }, [user?.organization, inventoryItems.length]);

  // Column tokens in the web-configured order, and a visibility check honoring the web toggles.
  const catalogColumnTokens = useMemo(
    () => catResolveColumnOrder(catalogFieldsConfig.columnOrder, catalogColumns),
    [catalogFieldsConfig.columnOrder, catalogColumns],
  );
  const isCatalogTokenVisible = useCallback((tok: string): boolean => {
    if (tok === 'name') return true;
    if (tok.startsWith('custom:')) {
      const col = catalogColumns.find((c) => `custom:${c.id}` === tok);
      return col ? col.showInTable !== false : false;
    }
    const tc = catalogFieldsConfig.tableColumns || {};
    return tc[tok] !== false;
  }, [catalogColumns, catalogFieldsConfig.tableColumns]);

  const filteredInventory = useMemo(() => {
    const q = debouncedInventorySearch.trim().toLowerCase();
    if (!q) return inventoryItems;
    // Search base fields (per config) plus any custom columns marked searchable — matching the
    // catalog screen — so a user can find an item by any meaningful column, not just its name.
    const sb = catalogFieldsConfig.searchBaseFields || { name: true, description: true, sku: true };
    const searchableCols = catalogColumns.filter((c) => c.searchable);
    return inventoryItems.filter((i) => {
      const baseHit =
        (sb.name !== false && (i.name || '').toLowerCase().includes(q)) ||
        (sb.description && (i.description || '').toLowerCase().includes(q)) ||
        (sb.sku && (i.sku || '').toLowerCase().includes(q)) ||
        (sb.category && (i.category || '').toLowerCase().includes(q)) ||
        (sb.unitPrice && String(i.unitPrice ?? '').toLowerCase().includes(q));
      if (baseHit) return true;
      const cf = i.customFields;
      if (cf) {
        if (searchableCols.length > 0) {
          for (const col of searchableCols) {
            const val = cf[col.key];
            if (val != null && String(val).toLowerCase().includes(q)) return true;
          }
        } else {
          // No column is explicitly flagged searchable → still let the user match any custom value.
          for (const key of Object.keys(cf)) {
            const val = cf[key];
            if (val != null && String(val).toLowerCase().includes(q)) return true;
          }
        }
      }
      return false;
    });
  }, [inventoryItems, debouncedInventorySearch, catalogFieldsConfig, catalogColumns]);

  const filteredUsers = useMemo(() => {
    if (!userSearch.trim()) return orgUsers;
    const q = userSearch.toLowerCase();
    return orgUsers.filter((u) => (u.userName || u.fullname || u.name || '').toLowerCase().includes(q));
  }, [orgUsers, userSearch]);

  const addFromInventory = useCallback((item: any) => {
    const price = parseFloat(item.unitPrice) || parseFloat(item.price) || 0;
    const { title, titleKey } = catBuildTitle(item, catalogColumns, catalogFieldsConfig, isRTL);
    // Build a compact description from the visible custom columns so the quote line keeps the
    // catalog context (e.g. year / mileage / ownership) even when the item has no plain description.
    let description = item.description || '';
    if (!description) {
      const cf = item.customFields || {};
      const parts: string[] = [];
      for (const tok of catalogColumnTokens) {
        if (!tok.startsWith('custom:') || !isCatalogTokenVisible(tok)) continue;
        const col = catalogColumns.find((c) => `custom:${c.id}` === tok);
        if (col && col.key !== titleKey && catHasVal(cf[col.key])) {
          parts.push(`${col.label}: ${catFormatValue(cf[col.key], isRTL)}`);
        }
        if (parts.length >= 4) break;
      }
      description = parts.join(' · ');
    }
    // Same lines as the web editor: the product plus its delivery / promotion / related lines and the
    // add-on rows (the product's own custom-column text only when the org did not mark columns for quotes).
    const hasQuoteColumns = catalogColumns.some((c: any) => c.showInQuote);
    const ci = {
      ...item,
      name: item.name || (title === '—' ? '' : title),
      description: hasQuoteColumns ? item.description : description,
      unitPrice: price,
    };
    setFormItems((prev) => {
      const next = addCatalogProductToItems(prev, ci, {
        branding: quoteCatalog.branding,
        catalogCustomColumns: catalogColumns,
      }) as QuoteItem[];
      return next.map((it) => ({
        ...it,
        id: it.id || `item_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
        total: it.type === 'discount' ? 0 : Math.max((it.quantity || 0) * (it.unitPrice || 0) - (it.discount || 0), 0),
      }));
    });
    setInventoryVisible(false);
    setInventorySearch('');
  }, [catalogColumns, catalogFieldsConfig, catalogColumnTokens, isCatalogTokenVisible, isRTL, quoteCatalog.branding]);

  const handleSave = useCallback(async () => {
    if (!user?.organization) return;
    // The title is never a blocker: an empty one falls back to the default ("הצעת מחיר"), like the web editor.
    const quoteTitle = formTitle.trim() || t('quotes.defaultTitle');
    setSaving(true);
    try {
      // Empty add-on rows are editor-only placeholders — never saved (they would reach the PDF / public page).
      const validItems = formItems
        .filter((item) => lineText(item).trim() && !isEmptyExtraLine(item))
        .map((item) => ({
          ...item,
          total: item.type === 'discount'
            ? -((item.quantity || 0) * Math.abs(item.unitPrice || 0))
            : Math.max(item.quantity * item.unitPrice - (item.discount || 0), 0),
        }));

      // The backend stores quoteData with Overwrite, so an UPDATE must carry the whole quote (lead link, quote number,
      // payment/signature fields...) - otherwise saving from the app would erase everything not edited in the form.
      const baseDoc: Record<string, any> = id === 'new' ? {} : { ...(quote as any) };
      const quoteData: Partial<Quote> & { id: string } = {
        ...baseDoc,
        id: id === 'new' ? '' : (quote?.id || ''),
        leadId: formLeadId || undefined,
        leadTitle: formLeadTitle || undefined,
        title: quoteTitle,
        contactName: formContactName.trim() || undefined,
        contactPhone: formContactPhone.trim() || undefined,
        contactId: formContactId || undefined,
        salespersonId: formSalespersonId || undefined,
        notes: formNotes.trim() || undefined,
        terms: formTerms.trim() || undefined,
        date: formDate || undefined,
        validUntil: formValidUntil || undefined,
        items: validItems,
        subtotal: calculatedTotals.subtotal,
        discount: parseFloat(formDiscount) || 0,
        discountType: formDiscountType,
        discountAmount: calculatedTotals.discountAmount,
        afterDiscount: calculatedTotals.afterDiscount,
        tax: parseFloat(formTax) || 0,
        pricesIncludeVat: formInclVat,
        taxAmount: calculatedTotals.taxAmount,
        total: calculatedTotals.total,
        currency: formCurrency,
        status: (id === 'new' ? 'draft' : (quote?.status || 'draft')) as Quote['status'],
        salespersonName: formSalesperson.trim() || undefined,
      };
      // JSON drops undefined, which would keep the old value from baseDoc - send '' so a cleared field is really cleared.
      if (id !== 'new') {
        (['contactName', 'contactPhone', 'contactId', 'salespersonId', 'notes', 'terms', 'date', 'validUntil', 'salespersonName'] as const).forEach((k) => {
          if ((quoteData as any)[k] === undefined) (quoteData as any)[k] = '';
        });
      }

      // Saving a quote that belongs to a lead moves that lead to "proposal" (same as the web quote form).
      const moveLeadToProposal = () => {
        if (!formLeadId) return;
        leadsApi.moveStage(user.organization, formLeadId, 'proposal', undefined, user.fullname).catch(() => {});
      };

      if (id === 'new') {
        const created = await quotesApi.create(
          user.organization,
          quoteData,
          user.uID || user.userId,
          user.fullname,
        );
        moveLeadToProposal();
        markClean();
        const createdId = String(created?.Data?.id || created?.quoteId || created?.id || created?.Message || '');
        if (createdId && !/\s/.test(createdId)) {
          // Stay on the saved quote (it opens as a draft whose main action is "send via WhatsApp"); the header
          // back button returns to wherever the user came from (chat / lead / list).
          router.setParams({ id: createdId });
        } else {
          leaveScreen();
        }
      } else {
        await quotesApi.update(
          user.organization,
          quoteData,
          user.uID || user.userId,
          user.fullname,
        );
        moveLeadToProposal();
        // Saved: the form is now the baseline, then pull the server-calculated values back in.
        markClean();
        await fetchQuote();
        fetchQuoteTimeline();
      }
    } catch (err: any) {
      toast(t('common.error'), err.message || t('errors.generic'));
    } finally {
      setSaving(false);
    }
  }, [user, quote, id, formTitle, formContactName, formContactPhone, formContactId, formNotes, formTerms, formDate, formValidUntil, formItems, calculatedTotals, formDiscount, formDiscountType, formTax, formInclVat, formCurrency, formSalesperson, formSalespersonId, formLeadId, formLeadTitle, fetchQuote, fetchQuoteTimeline, leaveScreen, markClean, router, t]);

  // One-tap status change (chips / primary button). Saved immediately, rolled back on failure.
  const handleChangeStatus = useCallback(async (newStatus: string) => {
    if (!user?.organization || !quote || id === 'new' || newStatus === quote.status) return;
    const prevStatus = quote.status;
    setQuote((q) => (q ? { ...q, status: newStatus as Quote['status'] } : q));
    setStatusSaving(true);
    try {
      await quotesApi.update(
        user.organization,
        { id: quote.id, status: newStatus as any },
        user.uID || user.userId,
        user.fullname,
      );
      cacheEntity('quotes', { ...quote, status: newStatus as Quote['status'] });
      fetchQuoteTimeline();
      // Quote Settings → "invoice from stage": open a pre-filled invoice draft for the new stage.
      const invoiceParams = await getInvoiceParamsForStage(user.organization, quote, newStatus);
      if (invoiceParams) router.push({ pathname: '/(tabs)/more/invoices/[id]', params: invoiceParams as any });
    } catch (err: any) {
      setQuote((q) => (q ? { ...q, status: prevStatus } : q));
      toast(t('common.error'), err.message || t('errors.generic'));
    } finally {
      setStatusSaving(false);
    }
  }, [user, quote, id, fetchQuoteTimeline, router, t]);

  const handleDelete = useCallback(() => {
    Alert.alert(
      t('common.delete'),
      t('quotes.deleteConfirm'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('common.delete'),
          style: 'destructive',
          onPress: async () => {
            if (!user?.organization || !quote) return;
            setDeleting(true);
            try {
              await quotesApi.delete(user.organization, quote.id);
              toast(t('common.success', 'הצלחה'), t('quotes.deleteSuccess', 'נמחק בהצלחה'));
              if (router.canGoBack()) {
                router.back();
              } else {
                router.replace('/(tabs)/more/quotes');
              }
            } catch (err: any) {
              toast(t('common.error'), err.message || t('errors.generic'));
              setDeleting(false);
            }
          },
        },
      ],
    );
  }, [user?.organization, quote, router, t]);

  const handleSendWhatsApp = useCallback(async () => {
    const phone = quote?.phoneNumber || quote?.contactPhone;
    if (!phone) {
      toast(t('common.error'), t('quotes.noPhoneNumber'));
      return;
    }
    if (!user?.organization) return;
    setSending(true);
    try {
      const publicUrl = `https://www.gambot.co.il/quote?org=${encodeURIComponent(user.organization)}&id=${encodeURIComponent(quote!.id || '')}`;
      const currSymbol = getCurrencySymbol(quote!.currency);

      // Multi-number orgs: the window and the send belong to the number this customer talks to.
      const fromNumberId = await resolveFromNumberId(user as any, user.organization, phone);
      let isLive = false;
      try {
        const expStr = await chatsApi.getConversationExpiration(user.organization, phone, fromNumberId || undefined);
        if (expStr) {
          const expDate = new Date(expStr);
          isLive = !isNaN(expDate.getTime()) && expDate > new Date();
        }
      } catch { /* treat as closed */ }

      if (isLive) {
        const text = `שלום ${quote!.contactName || ''},\nהצעת המחיר "${quote!.title}" מוכנה עבורך 📄\n${t('quotes.quoteNumber')}: ${quote!.quoteNumber}\n${t('quotes.total')}: ${formatCurrency(quote!.total || 0, currSymbol)}\n\n${publicUrl}`;
        await chatsApi.sendMessage(
          user.organization,
          phone,
          text,
          user.fullname,
          user.uID || user.userId,
          undefined,
          user.wabaNumber || undefined,
          user.email || undefined,
          fromNumberId || undefined,
        );
      } else {
        const defRes = await chatsApi.getDefaultMessageTemplates(user.organization);
        const tplAssignment = defRes?.Data?.templates?.sendQuote;
        const templateId = Array.isArray(tplAssignment?.templateId)
          ? (tplAssignment.templateId[0] || '')
          : (tplAssignment?.templateId || '');

        if (!templateId) {
          toast(t('common.error'), 'לא הוגדרה תבנית לשליחת הצעת מחיר. יש להגדיר תבנית ברירת מחדל בהגדרות.');
          return;
        }

        // The default quote template has a DOCUMENT header: the quote PDF must travel with it (same as the web).
        await sendQuoteTemplateWithPdf(user, { ...quote!, phoneNumber: phone } as any, templateId, fromNumberId || undefined);
      }

      // Only AFTER the send went out (it used to be marked first, so a failed send left the quote "sent"). The server moves a draft only.
      await quotesApi.markSent(user.organization, quote!.id!, user?.fullname).catch(() => {});

      toast('נשלח בהצלחה', isLive ? 'הצעת המחיר נשלחה בוואטסאפ' : 'תבנית הצעת מחיר נשלחה בוואטסאפ');
      await fetchQuote();
    } catch (err: any) {
      toast(t('common.error'), err.message || t('errors.generic'));
    } finally {
      setSending(false);
    }
  }, [quote, user, fetchQuote, t]);

  const handleShare = useCallback(async () => {
    if (!quote) return;
    const currSymbol = getCurrencySymbol(quote.currency);
    const publicUrl = `https://www.gambot.co.il/quote?org=${encodeURIComponent(user?.organization || '')}&id=${encodeURIComponent(quote.id || '')}`;
    try {
      await Share.share({
        message: `${quote.title}\n${t('quotes.quoteNumber')}: ${quote.quoteNumber}\n${t('quotes.total')}: ${formatCurrency(quote.total || 0, currSymbol)}\n\n${publicUrl}`,
      });
    } catch {
      // User cancelled
    }
  }, [quote, user?.organization, t]);

  const handleCopyLink = useCallback(async () => {
    if (!quote) return;
    const publicUrl = `https://www.gambot.co.il/quote?org=${encodeURIComponent(user?.organization || '')}&id=${encodeURIComponent(quote.id || '')}`;
    await Clipboard.setStringAsync(publicUrl);
    toast('הקישור הועתק', 'קישור לצפייה בהצעת המחיר הועתק ללוח');
  }, [quote, user?.organization]);

  // PDF of the quote (built on the server from the same content as the preview) — opens in the viewer to save / share.
  const [pdfBusy, setPdfBusy] = useState(false);
  const handleDownloadPdf = useCallback(async () => {
    if (!quote || !user?.organization || pdfBusy) return;
    setPdfBusy(true);
    try {
      const branding = await getQuotePdfBranding(user.organization);
      await openPdf(user.organization, buildQuoteHtml(quote, branding), `quote_${quote.quoteNumber || quote.id || 'doc'}`);
    } catch (err: any) {
      toast('שגיאה', err?.message || 'יצירת ה-PDF נכשלה');
    } finally {
      setPdfBusy(false);
    }
  }, [quote, user?.organization, pdfBusy]);

  const handleSendESignature = useCallback(() => {
    if (!quote) return;
    router.push({
      pathname: '/(tabs)/more/esignature/[id]',
      params: {
        id: 'new',
        quoteId: quote.id,
        quoteTitle: quote.title,
        contactName: quote.contactName || '',
        contactPhone: quote.contactPhone || quote.phoneNumber || '',
      },
    });
  }, [quote, router]);

  const handleCall = useCallback(async () => {
    const phone = quote?.contactPhone || quote?.phoneNumber;
    if (!phone) {
      toast(t('common.error'), t('quotes.noPhoneNumber'));
      return;
    }
    const relatedTo = (quote as any)?.leadId
      ? { type: 'lead' as const, entityId: (quote as any).leadId, entityName: quote?.contactName }
      : ((quote as any)?.contactId
        ? { type: 'contact' as const, entityId: (quote as any).contactId, entityName: quote?.contactName }
        : undefined);
    await placeSmartCall({
      phoneNumber: phone,
      organization: user?.organization || '',
      user,
      relatedTo,
      contactId: (quote as any)?.contactId,
      leadId: (quote as any)?.leadId,
      customerName: quote?.contactName,
    });
  }, [quote, user, t]);

  const handleWhatsAppChat = useCallback(() => {
    const phone = quote?.contactPhone || quote?.phoneNumber;
    if (!phone) {
      toast(t('common.error'), t('quotes.noPhoneNumber'));
      return;
    }
    const cleanPhone = phone.replace(/\D/g, '');
    router.push(`/(tabs)/chats/${cleanPhone}`);
  }, [quote, router, t]);

  if (loading) {
    return (
      <View style={[styles.centered, { backgroundColor: theme.colors.background }]}>
        <ActivityIndicator size="large" color={theme.colors.primary} />
      </View>
    );
  }

  if (error || !quote) {
    return (
      <View style={[styles.centered, { backgroundColor: theme.colors.background }]}>
        <View style={[styles.errorHeader, { paddingTop: insets.top + 8 }]}>
          <IconButton icon={isRTL ? 'arrow-right' : 'arrow-left'} iconColor="#FFFFFF" onPress={() => router.back()} />
        </View>
        <MaterialCommunityIcons
          name="alert-circle-outline"
          size={64}
          color={theme.colors.onSurfaceVariant}
          style={{ opacity: 0.4 }}
        />
        <Text variant="titleMedium" style={{ color: theme.colors.onSurface, marginTop: 12 }}>
          {error || t('common.noResults')}
        </Text>
        <Button mode="text" onPress={fetchQuote} style={{ marginTop: 8 }}>
          {t('common.retry')}
        </Button>
      </View>
    );
  }

  const currSymbol = getCurrencySymbol(quote.currency);
  const isNewQuote = id === 'new';
  const editCurrSymbol = getCurrencySymbol(formCurrency);
  const quotePhone = quote.contactPhone || quote.phoneNumber;

  const handleCreateInvoice = () => {
    router.push({
      pathname: '/(tabs)/more/invoices/[id]',
      params: {
        id: 'new',
        prefillContactName: quote.contactName || '',
        prefillContactPhone: quote.contactPhone || '',
        prefillRelatedQuoteId: quote.id || '',
      },
    });
  };

  // ONE prominent "next step", chosen by the quote's status. Everything else is in the "..." menu.
  let primaryAction: { label: string; icon: string; color: string; run: () => void; loading?: boolean } | null = null;
  if (!isNewQuote) {
    switch (quote.status) {
      case 'draft':
        primaryAction = { label: t('quotes.sendViaWhatsApp'), icon: 'whatsapp', color: '#25D366', run: handleSendWhatsApp, loading: sending };
        break;
      case 'sent':
        primaryAction = { label: t('docs.markAccepted', 'סמן כאושרה'), icon: 'check-circle', color: STATUS_COLORS.accepted, run: () => handleChangeStatus('accepted'), loading: statusSaving };
        break;
      case 'accepted':
      case 'paid':
        primaryAction = { label: t('invoices.generateFromQuote', 'הפק חשבונית מהצעה'), icon: 'file-document-check-outline', color: '#0891b2', run: handleCreateInvoice };
        break;
      case 'awaiting_payment':
        primaryAction = { label: t('docs.markPaid', 'סמן כשולם'), icon: 'cash-check', color: STATUS_COLORS.paid, run: () => handleChangeStatus('paid'), loading: statusSaving };
        break;
      default:
        primaryAction = { label: t('docs.backToDraft', 'החזר לטיוטה'), icon: 'file-edit-outline', color: STATUS_COLORS.draft, run: () => handleChangeStatus('draft'), loading: statusSaving };
    }
  }

  return (
    <View style={[styles.screen, { backgroundColor: theme.colors.background }]}>
      <ScreenHeader
        title={isNewQuote ? t('quotes.addQuote') : quote.title}
        subtitle={!isNewQuote && quote.quoteNumber ? `#${quote.quoteNumber}` : undefined}
        onBack={handleBack}
        actions={
          !isNewQuote ? (
            <>
              <IconButton accessibilityLabel="eye" icon="eye-outline" iconColor={theme.custom.headerText} size={22} onPress={() => setPreviewVisible(true)} />
              <HeaderMenu
                items={[
                  { key: 'send', title: t('quotes.sendViaWhatsApp'), icon: 'whatsapp', onPress: handleSendWhatsApp, hidden: quote.status === 'draft' },
                  { key: 'share', title: t('quotes.share'), icon: 'share-variant', onPress: handleShare },
                  { key: 'link', title: t('docs.copyLink', 'העתק קישור'), icon: 'link-variant', onPress: handleCopyLink },
                  { key: 'pdf', title: pdfBusy ? t('docs.pdfBusy', 'מכין PDF...') : t('docs.downloadPdf', 'הורד PDF'), icon: 'file-pdf-box', onPress: handleDownloadPdf, disabled: pdfBusy },
                  { key: 'esign', title: t('quotes.sendForESignature'), icon: 'draw-pen', onPress: handleSendESignature },
                  { key: 'payment', title: t('payments.chargePayment', 'סליקה ותשלומים'), icon: 'credit-card-outline', onPress: () => setPaymentVisible(true), hidden: !clearingEnabled },
                  { key: 'invoice', title: t('invoices.generateFromQuote', 'הפק חשבונית מהצעה'), icon: 'file-document-check-outline', onPress: handleCreateInvoice },
                  { key: 'call', title: t('common.call'), icon: 'phone', onPress: handleCall, hidden: !quotePhone, dividerBefore: true },
                  { key: 'chat', title: t('quotes.openChat', 'פתח צ\'אט'), icon: 'whatsapp', onPress: handleWhatsAppChat, hidden: !quotePhone },
                  { key: 'delete', title: t('common.delete'), icon: 'delete-outline', onPress: handleDelete, destructive: true, disabled: deleting, dividerBefore: true },
                ]}
              />
            </>
          ) : null
        }
      />

      {/* Payment — same form as the web; takes the quote's lines as items */}
      {!isNewQuote ? (() => {
        const lines = ((quote.items || formItems || []) as QuoteItem[]).filter((it) => it.type !== 'discount');
        const total = Number(quote.total) || calculatedTotals.total || 0;
        const net = (it: QuoteItem) => Math.max((Number(it.quantity) || 1) * (Number(it.unitPrice) || 0) - (Number(it.discount) || 0), 0);
        const netSum = lines.reduce((sum, it) => sum + net(it), 0);
        // Quote-level discount / tax are folded into the lines so the items add up to the quote total.
        const factor = netSum > 0 && total > 0 ? total / netSum : 1;
        const items = lines.filter((it) => it.description || (it as any).name).map((it) => ({
          name: String((it as any).name || it.description || '').split(/\r?\n/)[0].slice(0, 120),
          unitPrice: Math.round(((net(it) / (Number(it.quantity) || 1)) * factor) * 100) / 100,
          quantity: Number(it.quantity) || 1,
          sku: (it as any).sku || (it as any).productId || undefined,
        }));
        return (
          <PaymentFormSheet
            visible={paymentVisible}
            onDismiss={() => setPaymentVisible(false)}
            user={user}
            entityType="quote"
            entityId={quote.id}
            amount={total ? total.toFixed(2) : ''}
            description={quote.title || ''}
            customerName={quote.contactName || ''}
            customerPhone={(quote as any).contactPhone || ''}
            customerEmail={(quote as any).contactEmail || ''}
            items={items}
            forceVatInclusive={true}
          />
        );
      })() : null}

      {/* One-tap status: tap a chip, it is saved immediately */}
      {!isNewQuote ? (
        <StatusFilterBar
          options={ALL_STATUSES.map((s) => ({ key: s, label: t('quotes.' + s), color: getStatusColor(s) }))}
          value={quote.status}
          onChange={handleChangeStatus}
        />
      ) : null}

      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior="padding"
      >
        <ScrollView
          style={styles.body}
          contentContainerStyle={[styles.editContent, { paddingBottom: 120 + insets.bottom }]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* Basic Info */}
          <View
            style={[
              styles.sectionCard,
              { backgroundColor: theme.custom.cardBackground, borderColor: theme.colors.outlineVariant },
            ]}
          >
            <TextInput
              label={t('quotes.quoteTitle')}
              value={formTitle}
              onChangeText={setFormTitle}
              mode="outlined"
              style={styles.formInput}
              contentStyle={{ textAlign }}
              outlineColor={theme.colors.outline}
              activeOutlineColor={theme.colors.primary}
            />


            {/* Contact Picker */}
            {(formContactName || formContactPhone) ? (
              // ONE contact field (name + phone together): tapping the contact opens its page, the search icon swaps it
              // for another contact (by name or phone), the X clears it.
              <View style={[styles.selectedContactCard, { backgroundColor: theme.colors.primaryContainer, borderColor: theme.colors.primary }]}>
                <View style={[styles.selectedContactRow, { flexDirection }]}>
                  <Pressable onPress={goToContact} style={[{ flex: 1, alignItems: 'center', gap: 10 }, { flexDirection }]}>
                    <View style={[styles.contactAvatarSm, { backgroundColor: theme.colors.primary }]}>
                      <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>
                        {getInitials(formContactName || formContactPhone)}
                      </Text>
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text variant="bodyMedium" style={{ color: theme.colors.primary, fontWeight: '700', textAlign }} numberOfLines={1}>
                        {formContactName || formContactPhone}
                      </Text>
                      {formContactName && formContactPhone ? (
                        <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant, textAlign }}>
                          {formContactPhone}
                        </Text>
                      ) : null}
                    </View>
                    <MaterialCommunityIcons name={isRTL ? 'chevron-left' : 'chevron-right'} size={20} color={theme.colors.primary} />
                  </Pressable>
                  <IconButton icon="account-search" size={20} iconColor={theme.colors.primary} onPress={openContactPicker} style={{ margin: 0 }}  accessibilityLabel="account search"/>
                  <TouchableOpacity onPress={clearContact} hitSlop={8}>
                    <MaterialCommunityIcons name="close-circle" size={20} color={theme.colors.primary} />
                  </TouchableOpacity>
                </View>
              </View>
            ) : (
              <Pressable
                onPress={openContactPicker}
                style={[
                  styles.pickerButton,
                  { borderColor: theme.colors.outline, backgroundColor: theme.colors.surface },
                ]}
              >
                <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
                  {t('quotes.contact')}
                </Text>
                <View style={[styles.pickerValueRow, { flexDirection }]}>
                  <MaterialCommunityIcons name="account-search" size={16} color={theme.colors.onSurfaceVariant} />
                  <Text variant="bodyMedium" style={{ color: formContactName ? theme.colors.onSurface : theme.colors.onSurfaceVariant, flex: 1, textAlign }}>
                    {formContactName || t('quotes.searchContact')}
                  </Text>
                  <MaterialCommunityIcons name="chevron-down" size={18} color={theme.colors.onSurfaceVariant} />
                </View>
              </Pressable>
            )}
          </View>

          {/* Items */}
          <View
            style={[
              styles.sectionCard,
              { backgroundColor: theme.custom.cardBackground, borderColor: theme.colors.outlineVariant },
            ]}
          >
            <View style={[styles.sectionTitleRow, { flexDirection }]}>
              <Text variant="titleSmall" style={{ color: theme.colors.onSurface, fontWeight: '700' }}>
                {t('quotes.items')}
              </Text>
              <View style={[{ flexDirection }, { alignItems: 'center' }]}>
                <Button
                  mode="text"
                  compact
                  icon="package-variant"
                  onPress={openInventoryPicker}
                  textColor={theme.colors.secondary}
                  labelStyle={{ fontSize: 12 }}
                >
                  {t('quotes.fromCatalog') || 'מהקטלוג'}
                </Button>
                {extraOptions.length > 0 && getLinkedRowsConfig(quoteCatalog.branding?.linkedRows).extras.enabled && (
                  <Button
                    mode="text"
                    compact
                    onPress={addExtraRow}
                    textColor="#7c3aed"
                    labelStyle={{ fontSize: 12 }}
                  >
                    🧩 {isRTL ? 'תוספת' : 'Add-on'}
                  </Button>
                )}
                <IconButton
                  icon="plus-circle"
                  iconColor={theme.colors.primary}
                  size={24}
                  onPress={addItem}
                 accessibilityLabel="plus circle"/>
              </View>
            </View>

            {formItems.map((item, index) => (
              <View key={item.id || index}>
                {index > 0 && <Divider style={{ marginVertical: 12, backgroundColor: theme.colors.outlineVariant }} />}
                <View style={[styles.itemEditHeader, { flexDirection }]}>
                  <Text
                    variant="labelLarge"
                    style={{
                      color: item.type === 'discount' ? '#dc2626' : item.lineKind === 'extra' ? '#7c3aed' : theme.colors.onSurfaceVariant,
                      fontWeight: '600',
                    }}
                  >
                    {item.type === 'discount'
                      ? `🏷️ ${isRTL ? 'הנחה / מבצע' : 'Discount / promotion'}`
                      : item.lineKind === 'extra'
                        ? `🧩 ${isRTL ? 'תוספת' : 'Add-on'}`
                        : item.lineKind === 'delivery'
                          ? `🚚 ${isRTL ? 'הובלה והתקנה' : 'Delivery & installation'}`
                          : item.lineKind === 'linked'
                            ? `🔗 ${isRTL ? 'שורה נלווית' : 'Related line'}`
                            : `${t('quotes.items')} #${index + 1}`}
                  </Text>
                  {formItems.length > 1 && (
                    <IconButton accessibilityLabel="delete"
                      icon="delete-outline"
                      iconColor={theme.colors.error}
                      size={20}
                      onPress={() => removeItem(index)}
                    />
                  )}
                </View>
                {item.lineKind === 'extra' ? (
                  <View style={{ backgroundColor: theme.colors.surfaceVariant, borderColor: dyn('line', '#e9d5ff'), borderWidth: 1, borderRadius: 10, padding: 8, marginBottom: 6 }}>
                    <Text style={{ fontSize: 12, fontWeight: '700', color: item.selectedByCustomer ? '#15803d' : '#7c3aed', textAlign, marginBottom: 6 }}>
                      {item.selectedByCustomer
                        ? `✅ ${isRTL ? 'הלקוח בחר תוספת זו בקישור ההצעה' : 'The customer chose this add-on on the quote link'}`
                        : isRTL ? 'בחר תוספת לפי שם / תמונה' : 'Pick an add-on by name / image'}
                    </Text>
                    {extraOptions.length === 0 ? (
                      <Text style={{ fontSize: 12, color: theme.colors.onSurfaceVariant, textAlign }}>
                        {lineText(item) || (isRTL ? 'אין תוספות — הוסף מוצר מהקטלוג שיש לו תוספות' : 'No add-ons — add a catalog product that has add-ons')}
                      </Text>
                    ) : (
                      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, flexDirection }}>
                        {extraOptions.map((o) => {
                          const selected = lineText(item) === o.name;
                          return (
                            <Pressable
                              key={o.name}
                              onPress={() => pickExtra(index, selected ? '' : o.name)}
                              style={{
                                width: 110,
                                padding: 4,
                                borderRadius: 8,
                                borderWidth: 2,
                                borderColor: selected ? '#7c3aed' : theme.colors.outlineVariant,
                                backgroundColor: selected ? '#ede9fe' : theme.custom.cardBackground,
                                alignItems: 'center',
                              }}
                            >
                              {!!o.image && <Image source={{ uri: o.image }} style={{ width: '100%', height: 64, borderRadius: 6 }} contentFit="cover" />}
                              <Text numberOfLines={2} style={{ fontSize: 12, textAlign: 'center', marginTop: 3, color: theme.colors.onSurface }}>{o.name}</Text>
                              <Text style={{ fontSize: 12, fontWeight: '700', color: '#6d28d9' }}>{formatCurrency(o.price || 0, editCurrSymbol)}</Text>
                            </Pressable>
                          );
                        })}
                      </ScrollView>
                    )}
                  </View>
                ) : (
                  <TextInput
                    label={t('quotes.itemDescription')}
                    value={lineText(item)}
                    onChangeText={(v) => updateItem(index, 'description', v)}
                    mode="outlined"
                    dense
                    multiline
                    style={[styles.formInputDense, { textAlign }]}
                    outlineColor={theme.colors.outline}
                    activeOutlineColor={theme.colors.primary}
                  />
                )}
                {!!item.link && (!item.type || item.type === 'item') && (
                  <Pressable onPress={() => Linking.openURL(item.link as string).catch(() => {})}>
                    <Text style={{ fontSize: 12, color: '#2563eb', textAlign, marginBottom: 4 }} numberOfLines={1}>
                      🔗 {item.lineKind === 'delivery'
                        ? (isRTL ? 'תנאי הובלה והתקנה באתר' : 'Delivery & installation terms')
                        : item.lineKind === 'linked'
                          ? (isRTL ? 'עמוד המוצר באתר' : 'Product page')
                          : item.lineKind === 'extra'
                            ? (isRTL ? 'עמוד התוספת באתר' : 'Add-on page')
                            : (isRTL ? 'פרטים באתר' : 'Details on site')}
                    </Text>
                  </Pressable>
                )}
                <View style={[styles.itemFieldsRow, { flexDirection }]}>
                  <TextInput
                    label={t('quotes.quantity')}
                    value={String(item.quantity)}
                    onChangeText={(v) => updateItem(index, 'quantity', parseInt(v) || 0)}
                    mode="outlined"
                    dense
                    keyboardType="numeric"
                    style={[styles.formInputDense, { flex: 1, textAlign }]}
                    outlineColor={theme.colors.outline}
                    activeOutlineColor={theme.colors.primary}
                  />
                  <TextInput
                    label={t('quotes.unitPrice')}
                    value={String(item.unitPrice)}
                    onChangeText={(v) => updateItem(index, 'unitPrice', parseFloat(v) || 0)}
                    mode="outlined"
                    dense
                    keyboardType="numeric"
                    style={[styles.formInputDense, { flex: 1, textAlign }]}
                    outlineColor={theme.colors.outline}
                    activeOutlineColor={theme.colors.primary}
                  />
                  {item.type !== 'discount' && (
                    <TextInput
                      label={t('quotes.discount')}
                      value={String(item.discount || 0)}
                      onChangeText={(v) => updateItem(index, 'discount', parseFloat(v) || 0)}
                      mode="outlined"
                      dense
                      keyboardType="numeric"
                      style={[styles.formInputDense, { flex: 1, textAlign }]}
                      outlineColor={theme.colors.outline}
                      activeOutlineColor={theme.colors.primary}
                    />
                  )}
                </View>
                <Text
                  variant="labelMedium"
                  style={{ color: item.type === 'discount' ? '#dc2626' : theme.colors.primary, fontWeight: '600', textAlign, marginTop: 4 }}
                >
                  {t('quotes.total')}: {item.type === 'discount'
                    ? `-${formatCurrency((item.quantity || 0) * Math.abs(item.unitPrice || 0), editCurrSymbol)}`
                    : formatCurrency(
                        Math.max(item.quantity * item.unitPrice - (item.discount || 0), 0),
                        editCurrSymbol,
                      )}
                </Text>
              </View>
            ))}
          </View>

          {/* Financials */}
          <View
            style={[
              styles.sectionCard,
              { backgroundColor: theme.custom.cardBackground, borderColor: theme.colors.outlineVariant },
            ]}
          >
            <Text variant="titleSmall" style={{ color: theme.colors.onSurface, fontWeight: '700', marginBottom: 12 }}>
              {t('quotes.financialSummary')}
            </Text>

            <View style={[styles.itemFieldsRow, { flexDirection }]}>
              <TextInput
                label={formDiscountType === 'percent' ? t('quotes.discountPercent') : t('quotes.discountFixed')}
                value={formDiscount}
                onChangeText={setFormDiscount}
                mode="outlined"
                dense
                keyboardType="numeric"
                style={[styles.formInputDense, { flex: 1, textAlign }]}
                outlineColor={theme.colors.outline}
                activeOutlineColor={theme.colors.primary}
              />
              <TextInput
                label={t('quotes.taxPercent')}
                value={formTax}
                onChangeText={setFormTax}
                mode="outlined"
                dense
                keyboardType="numeric"
                style={[styles.formInputDense, { flex: 1, textAlign }]}
                outlineColor={theme.colors.outline}
                activeOutlineColor={theme.colors.primary}
              />
            </View>

            <SegmentedButtons
              value={formDiscountType}
              onValueChange={(v) => setFormDiscountType(v as 'percent' | 'fixed')}
              buttons={[
                { value: 'percent', label: t('quotes.percent'), icon: 'percent' },
                { value: 'fixed', label: t('quotes.fixed'), icon: 'cash' },
              ]}
              style={{ marginBottom: 12 }}
            />

            {/* Are the line prices ex-VAT (VAT added on top) or already gross? New quotes start from Settings → quotes. */}
            <SegmentedButtons
              value={formInclVat ? 'incl' : 'excl'}
              onValueChange={(v) => setFormInclVat(v === 'incl')}
              buttons={[
                { value: 'excl', label: isRTL ? 'מחירים לפני מע״מ' : 'Prices ex-VAT' },
                { value: 'incl', label: isRTL ? 'מחירים כולל מע״מ' : 'Prices incl. VAT' },
              ]}
              style={{ marginBottom: 12 }}
            />

            <Divider style={{ marginVertical: 8, backgroundColor: theme.colors.outlineVariant }} />

            <View style={styles.summaryRow}>
              <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                {t('quotes.subtotal')}{formInclVat ? (isRTL ? ' (כולל מע״מ)' : ' (incl. VAT)') : ''}
              </Text>
              <Text variant="bodyMedium" style={{ color: theme.colors.onSurface }}>
                {formatCurrency(formInclVat ? calculatedTotals.grossSubtotal : calculatedTotals.subtotal, editCurrSymbol)}
              </Text>
            </View>
            {calculatedTotals.discountAmount > 0 && (
              <View style={styles.summaryRow}>
                <Text variant="bodyMedium" style={{ color: '#F44336' }}>
                  {t('quotes.discount')} {formDiscountType === 'percent' ? `(${formDiscount}%)` : ''}
                </Text>
                <Text variant="bodyMedium" style={{ color: '#F44336' }}>
                  -{formatCurrency(formInclVat ? calculatedTotals.grossDiscount : calculatedTotals.discountAmount, editCurrSymbol)}
                </Text>
              </View>
            )}
            {formInclVat && calculatedTotals.taxAmount > 0 && (
              <View style={styles.summaryRow}>
                <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                  {isRTL ? 'סכום לפני מע״מ' : 'Amount before VAT'}
                </Text>
                <Text variant="bodyMedium" style={{ color: theme.colors.onSurface }}>
                  {formatCurrency(calculatedTotals.afterDiscount, editCurrSymbol)}
                </Text>
              </View>
            )}
            {calculatedTotals.taxAmount > 0 && (
              <View style={styles.summaryRow}>
                <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                  {formInclVat ? (isRTL ? 'מתוכו מע״מ' : 'Of which VAT') : t('quotes.tax')} ({formTax}%)
                </Text>
                <Text variant="bodyMedium" style={{ color: theme.colors.onSurface }}>
                  {formatCurrency(calculatedTotals.taxAmount, editCurrSymbol)}
                </Text>
              </View>
            )}
            <Divider style={{ marginVertical: 8, backgroundColor: theme.colors.outlineVariant }} />
            <View style={styles.summaryRow}>
              <Text variant="titleMedium" style={{ color: theme.colors.onSurface, fontWeight: '700' }}>
                {t('quotes.total')}
              </Text>
              <Text variant="titleLarge" style={{ color: theme.colors.primary, fontWeight: '800' }}>
                {formatCurrency(calculatedTotals.total, editCurrSymbol)}
              </Text>
            </View>
          </View>

          {/* Rarely used fields live behind ONE collapsed row */}
          <CollapsibleSection
            hint={[t('quotes.date'), t('quotes.validUntil'), t('quotes.currency'), t('quotes.salesperson'), t('quotes.notes'), t('quotes.terms')].join(' · ')}
          >
            {quote.quoteNumber ? (
              <TextInput
                label={t('quotes.quoteNumber')}
                value={`#${quote.quoteNumber}`}
                mode="outlined"
                disabled
                style={[styles.formInput, { textAlign }]}
                outlineColor={theme.colors.outline}
                right={<TextInput.Icon icon="pound" />}
              />
            ) : null}
            <View style={[styles.itemFieldsRow, { flexDirection }]}>
              <TextInput
                label={t('quotes.date')}
                value={formDate}
                onChangeText={setFormDate}
                mode="outlined"
                placeholder="YYYY-MM-DD"
                style={[styles.formInput, { flex: 1, textAlign }]}
                outlineColor={theme.colors.outline}
                activeOutlineColor={theme.colors.primary}
                right={<TextInput.Icon icon="calendar" />}
              />
              <TextInput
                label={t('quotes.validUntil')}
                value={formValidUntil}
                onChangeText={setFormValidUntil}
                mode="outlined"
                placeholder="YYYY-MM-DD"
                style={[styles.formInput, { flex: 1, textAlign }]}
                outlineColor={theme.colors.outline}
                activeOutlineColor={theme.colors.primary}
                right={<TextInput.Icon icon="calendar-clock" />}
              />
            </View>
            <View style={[styles.itemFieldsRow, { flexDirection }]}>
              <Menu
                visible={currencyMenuVisible}
                onDismiss={() => setCurrencyMenuVisible(false)}
                anchor={
                  <Pressable
                    onPress={() => setCurrencyMenuVisible(true)}
                    style={[
                      styles.pickerButton,
                      { flex: 1, borderColor: theme.colors.outline, backgroundColor: theme.colors.surface },
                    ]}
                  >
                    <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
                      {t('quotes.currency')}
                    </Text>
                    <View style={[styles.pickerValueRow, { flexDirection }]}>
                      <Text variant="bodyMedium" style={{ color: theme.colors.onSurface, fontWeight: '600' }}>
                        {CURRENCIES.find((c) => c.code === formCurrency)?.label || formCurrency}
                      </Text>
                      <MaterialCommunityIcons name="chevron-down" size={18} color={theme.colors.onSurfaceVariant} />
                    </View>
                  </Pressable>
                }
                contentStyle={{ backgroundColor: theme.colors.surface }}
              >
                {CURRENCIES.map((c) => (
                  <Menu.Item
                    key={c.code}
                    onPress={() => { setFormCurrency(c.code); setCurrencyMenuVisible(false); }}
                    title={c.label}
                    titleStyle={formCurrency === c.code ? { color: theme.colors.primary, fontWeight: '600' } : undefined}
                  />
                ))}
              </Menu>
            </View>

            {/* Salesperson picker button */}
            <Pressable
              onPress={handleOpenUserPicker}
              style={[
                styles.pickerButton,
                { borderColor: theme.colors.outline, backgroundColor: theme.colors.surface },
              ]}
            >
              <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
                {t('quotes.salesperson')}
              </Text>
              <View style={[styles.pickerValueRow, { flexDirection }]}>
                {orgUsersLoading ? (
                  <ActivityIndicator size={14} color={theme.colors.primary} />
                ) : (
                  <>
                    <MaterialCommunityIcons name="account-tie" size={16} color={theme.colors.onSurfaceVariant} />
                    <Text variant="bodyMedium" style={{ color: formSalesperson ? theme.colors.onSurface : theme.colors.onSurfaceVariant, fontWeight: formSalesperson ? '600' : '400', flex: 1, textAlign }}>
                      {formSalesperson || t('quotes.selectSalesperson')}
                    </Text>
                    <MaterialCommunityIcons name="chevron-down" size={18} color={theme.colors.onSurfaceVariant} />
                  </>
                )}
              </View>
            </Pressable>

            <TextInput
              label={t('quotes.notes')}
              value={formNotes}
              onChangeText={setFormNotes}
              mode="outlined"
              multiline
              numberOfLines={3}
              style={[styles.formInput, { textAlign }]}
              outlineColor={theme.colors.outline}
              activeOutlineColor={theme.colors.primary}
            />
            <TextInput
              label={t('quotes.terms')}
              value={formTerms}
              onChangeText={setFormTerms}
              mode="outlined"
              multiline
              numberOfLines={3}
              style={[styles.formInput, { textAlign }]}
              outlineColor={theme.colors.outline}
              activeOutlineColor={theme.colors.primary}
            />

            {quote.showShipping && quote.shipping && (quote.shipping.address || quote.shipping.city || quote.shipping.notes) ? (
              <View style={[styles.infoBox, { backgroundColor: theme.dark ? '#353738' : '#f0f9ff', borderColor: dyn('line', '#bae6fd') }]}>
                <Text variant="titleSmall" style={{ color: '#0284c7', fontWeight: '700', textAlign }}>
                  🚚 {t('quotes.shippingDetails', 'פרטי משלוח')}
                </Text>
                {(quote.shipping.address || quote.shipping.city) ? (
                  <Text variant="bodyMedium" style={{ color: theme.colors.onSurface, textAlign }}>
                    {[quote.shipping.address, quote.shipping.city].filter(Boolean).join(', ')}
                    {quote.shipping.floor ? `\nקומה: ${quote.shipping.floor}` : ''}
                    {quote.shipping.elevator ? ' (מעלית זמינה)' : ''}
                  </Text>
                ) : null}
                {quote.shipping.notes ? (
                  <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, textAlign }}>{quote.shipping.notes}</Text>
                ) : null}
              </View>
            ) : null}

            {quote.showBankDetails && quote.bankDetails && (quote.bankDetails.bankName || quote.bankDetails.accountNumber) ? (
              <View style={[styles.infoBox, { backgroundColor: theme.colors.surfaceVariant, borderColor: dyn('line', '#bbf7d0') }]}>
                <Text variant="titleSmall" style={{ color: '#16a34a', fontWeight: '700', textAlign }}>
                  🏦 {t('quotes.bankDetails', 'פרטי בנק לתשלום')}
                </Text>
                {[
                  ['שם הבנק', quote.bankDetails.bankName],
                  ['מספר סניף', quote.bankDetails.branchNumber],
                  ['מספר חשבון', quote.bankDetails.accountNumber],
                  ['על שם', quote.bankDetails.accountName],
                ].filter(([, v]) => !!v).map(([label, value]) => (
                  <View key={label as string} style={{ flexDirection, justifyContent: 'space-between' }}>
                    <Text variant="bodyMedium" style={{ fontWeight: '600', color: theme.colors.onSurface }}>{label}:</Text>
                    <Text variant="bodyMedium" style={{ color: theme.colors.onSurface }}>{value as string}</Text>
                  </View>
                ))}
              </View>
            ) : null}
          </CollapsibleSection>

          {/* Change history (existing quotes only) */}
          {!isNewQuote ? (
            <CollapsibleSection
              icon="history"
              title={t('docs.changeHistory', 'היסטוריית שינויים')}
              hint={quote.sentAt ? `${t('quotes.sentDate')}: ${formatDate(quote.sentAt)}` : `${t('quotes.createdDate')}: ${formatDate(quote.createdOn || quote.createdAt || '')}`}
            >
              <View style={[styles.timestampRow, { flexDirection }]}>
                <MaterialCommunityIcons name="clock-outline" size={14} color={theme.colors.onSurfaceVariant} />
                <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>{t('quotes.createdDate')}:</Text>
                <Text variant="labelSmall" style={{ color: theme.colors.onSurface }}>{formatDate(quote.createdOn || quote.createdAt || '')}</Text>
              </View>
              {quote.sentAt ? (
                <View style={[styles.timestampRow, { flexDirection, marginBottom: 6 }]}>
                  <MaterialCommunityIcons name="send-check" size={14} color="#2196F3" />
                  <Text variant="labelSmall" style={{ color: '#2196F3' }}>{t('quotes.sentDate')}:</Text>
                  <Text variant="labelSmall" style={{ color: '#2196F3' }}>{formatDate(quote.sentAt)}</Text>
                </View>
              ) : null}
              {timelineLoading && timelineEvents.length === 0 ? (
                <ActivityIndicator size="small" color={theme.colors.primary} />
              ) : timelineEvents.length === 0 ? (
                <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, textAlign }}>
                  {isRTL ? 'אין עדיין תיעוד שינויים' : 'No change history yet'}
                </Text>
              ) : (
                timelineEvents.map((ev: any, idx: number) => {
                  const type = (ev.TimelineType || ev.timelineType || ev.type || '').toLowerCase();
                  const creator = ev.createdByName || ev.CreatedByName || '';
                  const ts = ev.createdOn || ev.CreateDateTimeUTC || ev.timestamp || '';
                  const note = ev.note || ev.Note || ev.notes || ev.description || '';
                  let icon = 'circle-small';
                  let color = theme.colors.primary;
                  let label = isRTL ? 'עדכון' : 'Update';
                  if (type === 'quote_created') { icon = 'file-plus-outline'; color = '#2e6155'; label = isRTL ? 'הצעה נוצרה' : 'Quote created'; }
                  else if (type === 'quote_status_change') { icon = 'swap-horizontal'; color = '#8b5cf6'; label = isRTL ? 'סטטוס שונה' : 'Status changed'; }
                  else if (type === 'quote_updated') { icon = 'pencil-outline'; color = '#d97706'; label = isRTL ? 'הצעה עודכנה' : 'Quote updated'; }
                  else if (type === 'note') { icon = 'note-text-outline'; color = '#0891b2'; label = isRTL ? 'הערה' : 'Note'; }
                  return (
                    <View key={ev.TimelineId || ev.timelineId || idx} style={{ flexDirection, gap: 10, marginBottom: 12, alignItems: 'flex-start' }}>
                      <MaterialCommunityIcons name={icon as any} size={18} color={color} style={{ marginTop: 2 }} />
                      <View style={{ flex: 1 }}>
                        <Text variant="labelMedium" style={{ color: theme.colors.onSurface, fontWeight: '700', textAlign }}>
                          {label}
                        </Text>
                        {note ? (
                          <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, textAlign, writingDirection: isRTL ? 'rtl' : 'ltr' }}>
                            {note}
                          </Text>
                        ) : null}
                        <View style={{ flexDirection, gap: 6, marginTop: 2 }}>
                          {creator && creator.toLowerCase() !== 'system' ? (
                            <Text variant="labelSmall" style={{ color: theme.colors.primary }}>{creator}</Text>
                          ) : null}
                          {ts ? (
                            <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
                              {formatDate(ts, 'dd/MM/yyyy HH:mm')}
                            </Text>
                          ) : null}
                        </View>
                      </View>
                    </View>
                  );
                })
              )}
            </CollapsibleSection>
          ) : null}
        </ScrollView>

        {/* Bottom: Save bar only when something changed, otherwise the ONE next-step button */}
        <StickySaveBar
          visible={dirty || isNewQuote}
          saving={saving}
          onSave={handleSave}
          onDiscard={!isNewQuote && dirty ? discardChanges : undefined}
          saveLabel={isNewQuote ? t('docs.createQuote', 'צור הצעת מחיר') : undefined}
        />
        {!dirty && primaryAction ? (
          <PrimaryActionBar
            label={primaryAction.label}
            icon={primaryAction.icon}
            color={primaryAction.color}
            loading={primaryAction.loading}
            onPress={primaryAction.run}
          />
        ) : null}
      </KeyboardAvoidingView>

      {/* Several open leads for the contact -> which one does this quote belong to? */}
      <Portal>
        <Modal
          visible={leadChoices.length > 1 && !formLeadId}
          onDismiss={() => setLeadChoices([])}
          contentContainerStyle={[styles.inventoryModal, { backgroundColor: theme.colors.surface }]}
        >
          <Text variant="titleMedium" style={{ color: theme.colors.onSurface, fontWeight: '700', textAlign, marginHorizontal: 16, marginBottom: 4 }}>
            {isRTL ? `לאיזה ליד לשייך את ההצעה? (ל${formContactName || 'איש הקשר'} יש ${leadChoices.length} לידים פתוחים)` : `Which lead does this quote belong to? (${leadChoices.length} open leads)`}
          </Text>
          {leadChoices.map((l) => (
            <TouchableOpacity
              key={l.id}
              style={[styles.inventoryRow, { flexDirection, borderBottomColor: theme.colors.outlineVariant }]}
              onPress={() => { setFormLeadId(l.id); setFormLeadTitle(l.title || ''); setLeadChoices([]); }}
            >
              <View style={{ flex: 1 }}>
                <Text variant="bodyMedium" style={{ color: theme.colors.onSurface, fontWeight: '600', textAlign }}>{l.title || '-'}</Text>
                {(l.stageName || l.stageId) ? (
                  <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant, textAlign }}>{l.stageName || l.stageId}</Text>
                ) : null}
              </View>
            </TouchableOpacity>
          ))}
          <Button onPress={() => setLeadChoices([])} style={{ marginTop: 8 }}>{isRTL ? 'ללא שיוך' : 'No lead'}</Button>
        </Modal>
      </Portal>

      {/* Contact picker Modal */}
      <Portal>
        <Modal
          visible={contactPickerVisible}
          onDismiss={() => { setContactPickerVisible(false); setContactSearch(''); setContactResults([]); }}
          contentContainerStyle={[styles.inventoryModal, { backgroundColor: theme.colors.surface }]}
        >
          <View style={[styles.inventoryHeader, { flexDirection }]}>
            <Text variant="titleMedium" style={{ color: theme.colors.onSurface, fontWeight: '700', flex: 1, textAlign }}>
              {t('quotes.contact')}
            </Text>
            <IconButton accessibilityLabel="close" icon="close" size={20} onPress={() => { setContactPickerVisible(false); setContactSearch(''); setContactResults([]); }} />
          </View>
          <Searchbar
            placeholder={t('quotes.searchContact')}
            value={contactSearch}
            onChangeText={handleContactSearch}
            style={{ marginHorizontal: 12, marginBottom: 8 }}
            autoFocus
            loading={contactSearching}
          />
          <FlatList
            data={contactResults}
            keyExtractor={(item) => item.id || (item as any).contactId || String(Math.random())}
            style={{ maxHeight: 380 }}
            keyboardShouldPersistTaps="handled"
            ListHeaderComponent={(() => {
              const typed = contactSearch.trim();
              const digits = typed.replace(/\D/g, '');
              if (digits.length < 7 || !/^[\d\s+\-()]+$/.test(typed)) return null;
              return (
                <TouchableOpacity
                  style={[styles.inventoryRow, { flexDirection, borderBottomColor: theme.colors.outlineVariant }]}
                  onPress={() => handleUseTypedPhone(digits)}
                >
                  <MaterialCommunityIcons name="phone-plus" size={22} color={theme.colors.primary} style={{ marginHorizontal: 6 }} />
                  <Text variant="bodyMedium" style={{ color: theme.colors.primary, fontWeight: '600', flex: 1, textAlign }}>
                    {isRTL ? `השתמש במספר ${digits}` : `Use number ${digits}`}
                  </Text>
                </TouchableOpacity>
              );
            })()}
            renderItem={({ item }) => (
              <TouchableOpacity
                style={[styles.inventoryRow, { flexDirection, borderBottomColor: theme.colors.outlineVariant }]}
                onPress={() => handleSelectContact(item)}
              >
                <View style={[styles.contactAvatarSm, { backgroundColor: theme.colors.primaryContainer }]}>
                  <Text style={{ color: theme.colors.primary, fontWeight: '700', fontSize: 12 }}>
                    {getInitials(item.fullName || item.name || '')}
                  </Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text variant="bodyMedium" style={{ color: theme.colors.onSurface, fontWeight: '600', textAlign }}>
                    {item.fullName || item.name}
                  </Text>
                  {(item.phoneNumber || (item as any).phone) ? (
                    <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant, textAlign }}>
                      {item.phoneNumber || (item as any).phone}
                    </Text>
                  ) : null}
                </View>
              </TouchableOpacity>
            )}
            ListEmptyComponent={
              <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant, textAlign: 'center', margin: 24 }}>
                {contactSearching ? t('common.loading', 'טוען...') : t('common.noResults')}
              </Text>
            }
          />
        </Modal>
      </Portal>

      {/* Salesperson picker Modal */}
      <Portal>
        <Modal
          visible={userPickerVisible}
          onDismiss={() => { setUserPickerVisible(false); setUserSearch(''); }}
          contentContainerStyle={[styles.inventoryModal, { backgroundColor: theme.colors.surface }]}
        >
          <View style={[styles.inventoryHeader, { flexDirection }]}>
            <Text variant="titleMedium" style={{ color: theme.colors.onSurface, fontWeight: '700', flex: 1, textAlign }}>
              {t('quotes.salesperson')}
            </Text>
            <IconButton accessibilityLabel="close" icon="close" size={20} onPress={() => { setUserPickerVisible(false); setUserSearch(''); }} />
          </View>
          <Searchbar
            placeholder={t('common.search')}
            value={userSearch}
            onChangeText={setUserSearch}
            style={{ marginHorizontal: 12, marginBottom: 8 }}
          />
          {orgUsersLoading ? (
            <ActivityIndicator size="large" color={theme.colors.primary} style={{ marginVertical: 32 }} />
          ) : (
            <FlatList
              data={filteredUsers}
              keyExtractor={(item) => item.uID || item.userId || String(Math.random())}
              style={{ maxHeight: 380 }}
              keyboardShouldPersistTaps="handled"
              ListHeaderComponent={
                <TouchableOpacity
                  style={[styles.inventoryRow, { flexDirection, borderBottomColor: theme.colors.outlineVariant }]}
                  onPress={() => { setFormSalesperson(''); setFormSalespersonId(''); setUserPickerVisible(false); setUserSearch(''); }}
                >
                  <MaterialCommunityIcons name="close-circle-outline" size={20} color={theme.colors.onSurfaceVariant} style={{ marginEnd: 8 }} />
                  <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                    {t('common.none') || 'ללא'}
                  </Text>
                </TouchableOpacity>
              }
              renderItem={({ item }) => (
                <TouchableOpacity
                  style={[styles.inventoryRow, { flexDirection, borderBottomColor: theme.colors.outlineVariant }]}
                  onPress={() => {
                    setFormSalesperson(item.userName || item.fullname || item.name || '');
                    setFormSalespersonId(item.uID || item.userId || item.id || '');
                    setUserPickerVisible(false);
                    setUserSearch('');
                  }}
                >
                  <View style={[styles.contactAvatarSm, { backgroundColor: theme.colors.primaryContainer }]}>
                    <Text style={{ color: theme.colors.primary, fontWeight: '700', fontSize: 12 }}>
                      {getInitials(item.userName || item.fullname || item.name || '')}
                    </Text>
                  </View>
                  <Text
                    variant="bodyMedium"
                    style={{
                      color: formSalespersonId === (item.uID || item.userId || item.id) ? theme.colors.primary : theme.colors.onSurface,
                      fontWeight: formSalespersonId === (item.uID || item.userId || item.id) ? '700' : '400',
                      flex: 1,
                      textAlign,
                    }}
                  >
                    {item.userName || item.fullname || item.name || ''}
                  </Text>
                  {formSalespersonId === (item.uID || item.userId) && (
                    <MaterialCommunityIcons name="check" size={18} color={theme.colors.primary} />
                  )}
                </TouchableOpacity>
              )}
              ListEmptyComponent={
                <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant, textAlign: 'center', margin: 24 }}>
                  {t('common.noResults')}
                </Text>
              }
            />
          )}
        </Modal>
      </Portal>

      {/* Inventory picker - available in edit mode */}
      <Portal>
        <Modal
          visible={inventoryVisible}
          onDismiss={() => { setInventoryVisible(false); setInventorySearch(''); }}
          contentContainerStyle={[styles.inventoryModal, { backgroundColor: theme.colors.surface }]}
        >
          <View style={[styles.inventoryHeader, { flexDirection }]}>
            <Text variant="titleMedium" style={{ color: theme.colors.onSurface, fontWeight: '700', flex: 1, textAlign }}>
              {t('quotes.fromCatalog') || 'בחר מהקטלוג'}
            </Text>
            <IconButton accessibilityLabel="close" icon="close" size={20} onPress={() => { setInventoryVisible(false); setInventorySearch(''); }} />
          </View>
          <Searchbar
            placeholder={t('common.search')}
            value={inventorySearch}
            onChangeText={setInventorySearch}
            style={{ marginHorizontal: 12, marginBottom: 8 }}
          />
          {inventoryLoading ? (
            <ActivityIndicator size="large" color={theme.colors.primary} style={{ marginVertical: 32 }} />
          ) : (
            <FlatList
              data={filteredInventory}
              keyExtractor={(item, i) => String(item?.id ?? i)}
              style={{ maxHeight: 460 }}
              keyboardShouldPersistTaps="handled"
              initialNumToRender={12}
              maxToRenderPerBatch={16}
              windowSize={7}
              removeClippedSubviews
              renderItem={({ item }) => {
                const cf = item.customFields || {};
                const { title, titleKey } = catBuildTitle(item, catalogColumns, catalogFieldsConfig, isRTL);
                const hasImage = Array.isArray(item.images) && item.images.filter(Boolean).length > 0;
                // Meta chips for every visible column (base + custom) in the web-configured order.
                const chips: { key: string; label: string }[] = [];
                for (const tok of catalogColumnTokens) {
                  if (tok === 'image' || tok === 'name' || tok === 'unitPrice') continue;
                  if (!isCatalogTokenVisible(tok)) continue;
                  if (tok === 'sku') {
                    if (item.sku) chips.push({ key: tok, label: String(item.sku) });
                  } else if (tok === 'category') {
                    if (item.category) chips.push({ key: tok, label: String(item.category) });
                  } else if (tok.startsWith('custom:')) {
                    const col = catalogColumns.find((c) => `custom:${c.id}` === tok);
                    if (col && col.key !== titleKey && catHasVal(cf[col.key])) {
                      chips.push({ key: tok, label: `${col.label}: ${catFormatValue(cf[col.key], isRTL)}` });
                    }
                  }
                }
                const price = Number(item.unitPrice || item.price || 0);
                return (
                  <TouchableOpacity
                    style={[styles.inventoryRow, { flexDirection, borderBottomColor: theme.colors.outlineVariant, alignItems: 'flex-start' }]}
                    onPress={() => addFromInventory(item)}
                  >
                    {hasImage ? (
                      <Image source={{ uri: item.images.filter(Boolean)[0] }} style={styles.inventoryThumb} contentFit="cover" />
                    ) : (
                      <View style={[styles.inventoryThumb, styles.inventoryThumbPlaceholder, { backgroundColor: theme.colors.primary + '15' }]}>
                        <MaterialCommunityIcons name="package-variant" size={20} color={theme.colors.primary} />
                      </View>
                    )}
                    <View style={{ flex: 1, marginHorizontal: 10 }}>
                      <Text variant="bodyMedium" style={{ color: theme.colors.onSurface, fontWeight: '600', textAlign }} numberOfLines={1}>
                        {title}
                      </Text>
                      {item.description ? (
                        <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant, textAlign, marginTop: 1 }} numberOfLines={1}>
                          {item.description}
                        </Text>
                      ) : null}
                      {chips.length > 0 && (
                        <View style={[styles.inventoryChips, { flexDirection, flexWrap: 'wrap' }]}>
                          {chips.slice(0, 6).map((c) => (
                            <View key={c.key} style={[styles.inventoryChip, { backgroundColor: theme.colors.onSurfaceVariant + '14' }]}>
                              <Text style={{ color: theme.colors.onSurfaceVariant, fontSize: 12 }} numberOfLines={1}>{c.label}</Text>
                            </View>
                          ))}
                        </View>
                      )}
                    </View>
                    <Text variant="bodyMedium" style={{ color: theme.colors.primary, fontWeight: '700', marginTop: 2 }}>
                      {price > 0 ? `₪${price.toLocaleString()}` : ''}
                    </Text>
                  </TouchableOpacity>
                );
              }}
              ListEmptyComponent={
                <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant, textAlign: 'center', margin: 24 }}>
                  {t('common.noResults')}
                </Text>
              }
            />
          )}
        </Modal>
      </Portal>
      {/* ─── Quote Preview Modal ─── */}
      <Portal>
        <Modal
          visible={previewVisible}
          onDismiss={() => setPreviewVisible(false)}
          contentContainerStyle={[styles.previewModal, { backgroundColor: theme.colors.surface }]}
        >
          <View style={styles.previewHeader}>
            <Text style={styles.previewHeaderTitle}>{t('quotes.preview') || 'תצוגה מקדימה'}</Text>
            <IconButton accessibilityLabel="close" icon="close" size={22} onPress={() => setPreviewVisible(false)} style={{ margin: 0 }} />
          </View>
          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.previewContent}>
            {/* Company banner */}
            <View style={[styles.previewDocHeader, { backgroundColor: '#2e6155' }]}>
              <Text style={styles.previewDocSubtitle}>{t('quotes.quote', 'הצעת מחיר')}{quote.quoteNumber ? ` #${quote.quoteNumber}` : ''}</Text>
              <Text style={styles.previewDocTitle}>{quote.title}</Text>
              <View style={{ marginTop: 6, paddingHorizontal: 10, paddingVertical: 3, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.2)' }}>
                <Text style={{ color: '#fff', fontSize: 12, fontWeight: '700' }}>{t('quotes.' + quote.status, quote.status)}</Text>
              </View>
            </View>

            {/* Info grid */}
            <View style={styles.previewInfoGrid}>
              <View style={styles.previewInfoCol}>
                {quote.contactName ? (
                  <View style={styles.previewInfoRow}>
                    <Text style={styles.previewInfoLabel}>{t('quotes.contact') || 'לקוח'}</Text>
                    <Text style={styles.previewInfoValue}>{quote.contactName}</Text>
                  </View>
                ) : null}
                {quote.contactPhone ? (
                  <View style={styles.previewInfoRow}>
                    <Text style={styles.previewInfoLabel}>{t('common.phone') || 'טלפון'}</Text>
                    <Text style={styles.previewInfoValue}>{quote.contactPhone}</Text>
                  </View>
                ) : null}
              </View>
              <View style={styles.previewInfoCol}>
                <View style={styles.previewInfoRow}>
                  <Text style={styles.previewInfoLabel}>{t('quotes.createdDate') || 'תאריך'}</Text>
                  <Text style={styles.previewInfoValue}>{formatDate(quote.createdOn || quote.createdAt || '')}</Text>
                </View>
                {quote.validUntil ? (
                  <View style={styles.previewInfoRow}>
                    <Text style={styles.previewInfoLabel}>{t('quotes.validUntil') || 'בתוקף עד'}</Text>
                    <Text style={styles.previewInfoValue}>{formatDate(quote.validUntil)}</Text>
                  </View>
                ) : null}
              </View>
            </View>

            <Divider style={{ marginVertical: 12 }} />

            {/* Items table */}
            <View style={styles.previewTable}>
              <View style={[styles.previewTableRow, styles.previewTableHead]}>
                <Text style={[styles.previewTableCell, { flex: 3, fontWeight: '700' }]}>{t('quotes.item') || 'פריט'}</Text>
                <Text style={[styles.previewTableCell, { flex: 1, textAlign: 'center', fontWeight: '700' }]}>{t('quotes.qty') || 'כמות'}</Text>
                <Text style={[styles.previewTableCell, { flex: 1.5, textAlign: 'right', fontWeight: '700' }]}>{t('quotes.price') || 'מחיר'}</Text>
                <Text style={[styles.previewTableCell, { flex: 1.5, textAlign: 'right', fontWeight: '700' }]}>{t('quotes.total') || 'סה"כ'}</Text>
              </View>
              {(quote.items || []).filter(item => item.name?.trim()).map((item, idx) => (
                <View key={item.id || idx} style={[styles.previewTableRow, idx % 2 === 0 ? { backgroundColor: theme.colors.surfaceVariant } : {}]}>
                  <View style={{ flex: 3 }}>
                    <Text style={styles.previewTableCell} numberOfLines={2}>{item.name}</Text>
                    {item.description ? (
                      <Text style={[styles.previewTableCell, { fontSize: 12, color: theme.colors.onSurfaceVariant }]} numberOfLines={1}>{item.description}</Text>
                    ) : null}
                  </View>
                  <Text style={[styles.previewTableCell, { flex: 1, textAlign: 'center' }]}>{item.quantity}</Text>
                  <Text style={[styles.previewTableCell, { flex: 1.5, textAlign: 'right' }]}>{formatCurrency(item.unitPrice, currSymbol)}</Text>
                  <Text style={[styles.previewTableCell, { flex: 1.5, textAlign: 'right', fontWeight: '600' }]}>{formatCurrency(item.total || item.quantity * item.unitPrice, currSymbol)}</Text>
                </View>
              ))}
            </View>

            <Divider style={{ marginVertical: 12 }} />

            {/* Totals */}
            <View style={styles.previewTotals}>
              <View style={styles.previewTotalRow}>
                <Text style={styles.previewTotalLabel}>{t('quotes.subtotal') || 'סכום ביניים'}</Text>
                <Text style={styles.previewTotalValue}>{formatCurrency(quote.subtotal || 0, currSymbol)}</Text>
              </View>
              {(quote.discountAmount || 0) > 0 ? (
                <View style={styles.previewTotalRow}>
                  <Text style={[styles.previewTotalLabel, { color: '#22c55e' }]}>{t('quotes.discount') || 'הנחה'}</Text>
                  <Text style={[styles.previewTotalValue, { color: '#22c55e' }]}>-{formatCurrency(quote.discountAmount || 0, currSymbol)}</Text>
                </View>
              ) : null}
              {(quote.taxAmount || 0) > 0 ? (
                <View style={styles.previewTotalRow}>
                  <Text style={styles.previewTotalLabel}>{t('quotes.tax') || 'מע"מ'} ({quote.tax || 0}%)</Text>
                  <Text style={styles.previewTotalValue}>{formatCurrency(quote.taxAmount || 0, currSymbol)}</Text>
                </View>
              ) : null}
              <View style={[styles.previewTotalRow, styles.previewGrandTotal]}>
                <Text style={styles.previewGrandTotalLabel}>{t('quotes.total') || 'סה"כ לתשלום'}</Text>
                <Text style={[styles.previewGrandTotalValue, { color: '#2e6155' }]}>{formatCurrency(quote.total || 0, currSymbol)}</Text>
              </View>
            </View>

            {/* Notes */}
            {quote.notes ? (
              <>
                <Divider style={{ marginVertical: 12 }} />
                <Text style={styles.previewSectionLabel}>{t('quotes.notes') || 'הערות'}</Text>
                <Text style={styles.previewNoteText}>{quote.notes}</Text>
              </>
            ) : null}

            {/* Terms */}
            {quote.terms ? (
              <>
                <Divider style={{ marginVertical: 12 }} />
                <Text style={styles.previewSectionLabel}>{t('quotes.terms') || 'תנאים'}</Text>
                <Text style={styles.previewNoteText}>{quote.terms}</Text>
              </>
            ) : null}

            {/* Shipping Details */}
            {quote.showShipping && quote.shipping && (quote.shipping.address || quote.shipping.city || quote.shipping.notes) ? (
              <>
                <Divider style={{ marginVertical: 12 }} />
                <Text style={[styles.previewSectionLabel, { color: '#0284c7' }]}>🚚 {t('quotes.shippingDetails', 'פרטי משלוח')}</Text>
                {(quote.shipping.address || quote.shipping.city) ? (
                  <Text style={styles.previewNoteText}>
                    {[quote.shipping.address, quote.shipping.city].filter(Boolean).join(', ')}
                    {quote.shipping.floor ? `\nקומה: ${quote.shipping.floor}` : ''}
                    {quote.shipping.elevator ? ' (מעלית זמינה)' : ''}
                  </Text>
                ) : null}
                {quote.shipping.notes ? (
                  <Text style={[styles.previewNoteText, { color: theme.colors.onSurfaceVariant, marginTop: 4 }]}>{quote.shipping.notes}</Text>
                ) : null}
              </>
            ) : null}

            {/* Bank Details */}
            {quote.showBankDetails && quote.bankDetails && (quote.bankDetails.bankName || quote.bankDetails.accountNumber) ? (
              <>
                <Divider style={{ marginVertical: 12 }} />
                <Text style={[styles.previewSectionLabel, { color: '#16a34a' }]}>🏦 {t('quotes.bankDetails', 'פרטי בנק לתשלום')}</Text>
                {quote.bankDetails.bankName ? (
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 2 }}>
                    <Text style={{ fontWeight: '600', fontSize: 13, color: theme.colors.onSurface }}>שם הבנק:</Text>
                    <Text style={{ fontSize: 13, color: theme.colors.onSurface }}>{quote.bankDetails.bankName}</Text>
                  </View>
                ) : null}
                {quote.bankDetails.branchNumber ? (
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 2 }}>
                    <Text style={{ fontWeight: '600', fontSize: 13, color: theme.colors.onSurface }}>מספר סניף:</Text>
                    <Text style={{ fontSize: 13, color: theme.colors.onSurface }}>{quote.bankDetails.branchNumber}</Text>
                  </View>
                ) : null}
                {quote.bankDetails.accountNumber ? (
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 2 }}>
                    <Text style={{ fontWeight: '600', fontSize: 13, color: theme.colors.onSurface }}>מספר חשבון:</Text>
                    <Text style={{ fontWeight: '700', fontSize: 13, color: theme.colors.onSurface }}>{quote.bankDetails.accountNumber}</Text>
                  </View>
                ) : null}
                {quote.bankDetails.accountName ? (
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 2 }}>
                    <Text style={{ fontWeight: '600', fontSize: 13, color: theme.colors.onSurface }}>על שם:</Text>
                    <Text style={{ fontSize: 13, color: theme.colors.onSurface }}>{quote.bankDetails.accountName}</Text>
                  </View>
                ) : null}
              </>
            ) : null}

            <View style={{ height: 24 }} />
          </ScrollView>

          {/* Action buttons */}
          <View style={[styles.previewFooter, { borderTopColor: theme.colors.outline }]}>
            <Button
              mode="outlined"
              icon="whatsapp"
              onPress={() => { setPreviewVisible(false); handleSendWhatsApp(); }}
              style={{ flex: 1, borderRadius: 10, borderColor: '#25D366' }}
              textColor="#25D366"
            >
              {t('quotes.sendViaWhatsApp')}
            </Button>
            <Button
              mode="contained"
              icon="draw-pen"
              onPress={() => { setPreviewVisible(false); handleSendESignature(); }}
              style={{ flex: 1, borderRadius: 10, backgroundColor: '#00A86B' }}
              textColor="#fff"
            >
              {t('quotes.sendForESignature')}
            </Button>
          </View>
        </Modal>
      </Portal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  errorHeader: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    backgroundColor: '#2e6155',
    flexDirection: 'row',
    alignItems: 'center',
    paddingBottom: 8,
  },
  header: {
    paddingBottom: 4,
  },
  headerRow: {
    alignItems: 'center',
  },
  headerTitleText: {
    color: '#FFFFFF',
    fontWeight: '600',
    fontSize: 17,
  },
  body: { flex: 1 },
  bodyContent: {
    padding: 16,
    gap: 12,
  },
  editContent: {
    padding: 16,
    gap: 12,
  },
  statusBanner: {
    borderRadius: borderRadius.lg,
    borderWidth: 1,
    padding: 16,
  },
  statusBannerInner: {
    alignItems: 'center',
    gap: 12,
  },
  statusIconWrap: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
  },
  statusBadge: {
    height: 32,
    borderRadius: 16,
  },
  statusBadgeText: {
    fontSize: 13,
    fontWeight: '700',
  },
  sectionCard: {
    borderRadius: borderRadius.lg,
    borderWidth: 1,
    padding: 16,
  },
  sectionLabel: {
    fontWeight: '600',
    marginBottom: 10,
  },
  sectionTitleRow: {
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  contactAvatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tableHeader: {
    borderRadius: borderRadius.sm,
    paddingVertical: 8,
    paddingHorizontal: 8,
    marginBottom: 4,
  },
  tableHeaderCell: {
    fontSize: 12,
    fontWeight: '600',
    textTransform: 'uppercase',
  },
  tableBody: {
    maxHeight: 300,
  },
  tableRow: {
    paddingVertical: 10,
    paddingHorizontal: 8,
    alignItems: 'center',
  },
  tableCell: {
    fontSize: 13,
    textAlign: 'center',
  },
  tableItemName: { flex: 3 },
  tableItemQty: { flex: 1, textAlign: 'center' },
  tableItemPrice: { flex: 1.5, textAlign: 'center' },
  tableItemTotal: { flex: 1.5, textAlign: 'center' },
  noItems: {
    alignItems: 'center',
    paddingVertical: 20,
    gap: 8,
  },
  financialCard: {
    borderRadius: borderRadius.lg,
    borderWidth: 1,
    padding: 16,
  },
  summaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 4,
  },
  detailRow: {
    alignItems: 'center',
    gap: 12,
    paddingVertical: 2,
  },
  detailIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  detailContent: {
    flex: 1,
    gap: 2,
  },
  timestampRow: {
    alignItems: 'center',
    gap: 6,
  },
  infoBox: {
    borderRadius: 10,
    borderWidth: 1,
    padding: 12,
    gap: 4,
    marginBottom: 12,
  },
  actionsContainer: {
    gap: 10,
  },
  actionButton: {
    borderRadius: borderRadius.md,
    elevation: 2,
  },
  actionButtonHalf: {
    flex: 1,
    borderRadius: borderRadius.md,
  },
  actionButtonContent: {
    paddingVertical: 6,
  },
  actionRow: {
    gap: 10,
  },
  formInput: {
    marginBottom: 14,
  },
  formInputDense: {
    marginBottom: 8,
  },
  itemEditHeader: {
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  itemFieldsRow: {
    gap: 8,
    marginBottom: 4,
  },
  pickerButton: {
    borderWidth: 1,
    borderRadius: borderRadius.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 4,
    marginBottom: 14,
  },
  pickerValueRow: {
    alignItems: 'center',
    gap: 4,
  },
  // Preview modal styles
  previewModal: {
    marginHorizontal: 12,
    borderRadius: 16,
    maxHeight: '92%',
    overflow: 'hidden',
  },
  previewHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderBottomWidth: 1,
    get borderBottomColor() { return dyn('line', '#e5e7eb'); },
    backgroundColor: dyn('bg', '#fff'),
  },
  previewHeaderTitle: {
    fontSize: 17,
    fontWeight: '700',
    get color() { return dyn('text', '#111827'); },
  },
  previewContent: { padding: 16 },
  previewDocHeader: {
    borderRadius: 10,
    padding: 16,
    marginBottom: 16,
    alignItems: 'center',
    gap: 4,
  },
  previewDocTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: '#fff',
    textAlign: 'center',
  },
  previewDocSubtitle: {
    fontSize: 13,
    color: 'rgba(255,255,255,0.85)',
    textAlign: 'center',
  },
  previewInfoGrid: {
    flexDirection: 'row',
    gap: 12,
    marginBottom: 4,
  },
  previewInfoCol: { flex: 1, gap: 6 },
  previewInfoRow: { gap: 1 },
  previewInfoLabel: { fontSize: 12, get color() { return dyn('text', '#6b7280'); }, fontWeight: '500' },
  previewInfoValue: { fontSize: 13, get color() { return dyn('text', '#111827'); }, fontWeight: '600' },
  previewTable: { gap: 2 },
  previewTableHead: { get backgroundColor() { return dyn('bg', '#f3f4f6'); }, borderRadius: 6 },
  previewTableRow: {
    flexDirection: 'row',
    paddingVertical: 8,
    paddingHorizontal: 6,
    borderRadius: 4,
    alignItems: 'center',
  },
  previewTableCell: { fontSize: 12, get color() { return dyn('text', '#374151'); } },
  previewTotals: { gap: 6 },
  previewTotalRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  previewTotalLabel: { fontSize: 13, get color() { return dyn('text', '#6b7280'); } },
  previewTotalValue: { fontSize: 13, get color() { return dyn('text', '#374151'); }, fontWeight: '500' },
  previewGrandTotal: {
    get backgroundColor() { return dyn('bg', '#f9fafb'); },
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginTop: 4,
  },
  previewGrandTotalLabel: { fontSize: 15, fontWeight: '700', get color() { return dyn('text', '#111827'); } },
  previewGrandTotalValue: { fontSize: 18, fontWeight: '800' },
  previewSectionLabel: { fontSize: 13, fontWeight: '700', get color() { return dyn('text', '#374151'); }, marginBottom: 6 },
  previewNoteText: { fontSize: 13, get color() { return dyn('text', '#6b7280'); }, lineHeight: 20 },
  previewFooter: {
    flexDirection: 'row',
    gap: 10,
    padding: 16,
    borderTopWidth: 1,
    get backgroundColor() { return dyn('bg', '#fff'); },
  },
  statusDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  lookupWrapper: {
    position: 'relative',
    zIndex: 10,
    marginBottom: 0,
  },
  contactDropdown: {
    borderWidth: 1,
    borderRadius: borderRadius.md,
    marginTop: -8,
    marginBottom: 14,
    overflow: 'hidden',
  },
  contactRow: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    alignItems: 'center',
    gap: 10,
  },
  contactAvatarSm: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  selectedContactCard: {
    borderWidth: 1.5,
    borderRadius: borderRadius.md,
    padding: 10,
    marginBottom: 14,
  },
  selectedContactRow: {
    alignItems: 'center',
    gap: 10,
  },
  inventoryModal: {
    marginHorizontal: 16,
    borderRadius: borderRadius.lg,
    overflow: 'hidden',
    paddingBottom: 12,
  },
  inventoryHeader: {
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: 4,
  },
  inventoryRow: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    alignItems: 'center',
    gap: 10,
    borderBottomWidth: 1,
  },
  inventoryThumb: {
    width: 46,
    height: 46,
    borderRadius: 8,
  },
  inventoryThumbPlaceholder: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  inventoryChips: {
    marginTop: 4,
    gap: 4,
    alignItems: 'center',
  },
  inventoryChip: {
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    marginEnd: 4,
    marginTop: 2,
    maxWidth: 200,
  },
});
