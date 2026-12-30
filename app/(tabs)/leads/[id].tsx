import React, { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import {
  View,
  StyleSheet,
  ScrollView,
  Pressable,
  Linking,
  Alert,
  Modal,
  TextInput,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
  Keyboard,
} from 'react-native';
import {
  Text,
  Avatar,
  Chip,
  Button,
  Divider,
  IconButton,
  Menu,
  Surface,
  Switch,
} from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useRouter, useLocalSearchParams, useNavigation, useFocusEffect, Stack } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { useLeadStore } from '../../../stores/leadStore';
import { useAuthStore } from '../../../stores/authStore';
import { sendDocAndAlert } from '../../../utils/sendDocAlert';
import { placeSmartCall } from '../../../utils/phoneCall';
import { contactsApi } from '../../../services/api/contacts';
import axiosInstance from '../../../services/api/axiosInstance';
import { ENDPOINTS } from '../../../constants/api';
import { usersApi } from '../../../services/api/users';
import { tasksApi } from '../../../services/api/tasks';
import { leadsApi } from '../../../services/api/leads';
import type { LeadFieldConfig } from '../../../services/api/leads';
import { chatsApi } from '../../../services/api/chats';
import { quotesApi } from '../../../services/api/quotes';
import { paymentsApi } from '../../../services/api/payments';
import PaymentFormSheet from '../../../components/PaymentFormSheet';
import { ActionBar, ActionButton } from '../../../components/ActionBar';
import { askWonDeal, isWonStage, type WonDeal } from '../../../utils/wonDeal';
import { useAppTheme } from '../../../hooks/useAppTheme';
import { useRTL } from '../../../hooks/useRTL';
import { rtlRow, rtlStart } from '../../../hooks/useRowDirection';
import {
  formatCurrency,
  formatDate,
  formatRelativeTime,
  getInitials,
  withAlpha,
} from '../../../utils/formatters';
import { spacing, borderRadius } from '../../../constants/theme';
import ContactLookup from '../../../components/ContactLookup';
import AddTaskSheet from '../../../components/AddTaskSheet';
import { CustomerLinkCard } from '../../../components/customers/CustomerLinkCard';
import {
  DynamicFieldsSectionView,
  DynamicFieldsSectionForm,
  ExtraFieldsSectionView,
  getSectionFieldKeys,
  type DynamicSection,
} from '../../../components/DynamicFieldsSection';
import { NoteAttachmentRow, type NoteAttachment } from '../../../components/NoteAttachmentRow';
import { loadQuoteCatalog, buildQuoteItemsFromProducts, quoteItemTotals } from '../../../utils/quoteCatalogLines';
import { describeSaveError } from '../../../utils/errorMessages';
import type { Lead, LeadStage, TimelineEvent, OrgUser, Template } from '../../../types';
import { dyn } from '../../../utils/dynColor';
import { toast } from '../../../utils/toast';
import AsyncStorage from '@react-native-async-storage/async-storage';

// Crash-proof date/time formatter. On Android (Hermes) `Date.toLocaleString(locale, { dateStyle, timeStyle })`
// can throw a RangeError when full ICU/Intl isn't available, which in a release build (no error boundary)
// closes the whole app. We try the rich formatter and fall back to a manual one if it throws.
function formatDateTimeSafe(value: Date | string | null | undefined, lang: string): string {
  if (!value) return '';
  const d = value instanceof Date ? value : new Date(value);
  if (isNaN(d.getTime())) return typeof value === 'string' ? value : '';
  try {
    return d.toLocaleString(lang === 'he' ? 'he-IL' : 'en-US', { dateStyle: 'short', timeStyle: 'short' });
  } catch {
    const pad = (n: number) => n.toString().padStart(2, '0');
    return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
}

const DEFAULT_STAGE_COLORS: Record<string, string> = {
  New: '#2e6155',
  Contacted: '#00BCD4',
  Qualified: '#9C27B0',
  Proposal: '#FF9800',
  Negotiation: '#FFC107',
  'Closed Won': '#4CAF50',
  'Closed Lost': '#F44336',
};

const DEFAULT_STAGE_KEYS = [
  'New',
  'Contacted',
  'Qualified',
  'Proposal',
  'Negotiation',
  'Closed Won',
  'Closed Lost',
];

const STAGE_I18N: Record<string, string> = {
  New: 'leads.newLead',
  Contacted: 'leads.contacted',
  Qualified: 'leads.qualified',
  Proposal: 'leads.proposal',
  Negotiation: 'leads.negotiation',
  'Closed Won': 'leads.closed_won',
  'Closed Lost': 'leads.closed_lost',
};

const CURRENCY_OPTIONS = ['ILS', 'USD', 'EUR', 'GBP'];

const LEAD_SOURCES = [
  'Google Ads', 'Facebook Ads', 'Instagram Ads', 'LinkedIn', 'TikTok',
  'Organic Search', 'Direct', 'Referral', 'Email Marketing',
  'SMS Campaign', 'Gambot Campaign', 'Social Media', 'Manual', 'Other',
];

const LEAD_CHANNELS = [
  'WhatsApp Message', 'Landing Page / Form', 'Phone Call', 'Website Chat',
  'Email', 'Walk-in', 'Event / Conference', 'Social Media DM', 'Botomation', 'gambot', 'Other',
];

// Display labels for channel values that are stored as a web-style code.
const CHANNEL_LABELS: Record<string, string> = { gambot: 'Gambot' };

const LEAD_STATUSES = ['Active', 'Interested', 'Not Interested', 'On Hold', 'Archived'];

const LOST_REASONS = ['price', 'competitor', 'timing', 'no_budget', 'no_response', 'not_qualified', 'other'];

const EMPTY_LEAD: Partial<Lead> = {
  title: '',
  stage: 'New',
  value: 0,
  currency: 'ILS',
  source: '',
  medium: '',
  status: 'Active',
  description: '',
  notes: '',
  expectedCloseDate: '',
  contactName: '',
  contactPhone: '',
  companyName: '',
  jobTitle: '',
  nextFollowUp: '',
  followUpEnabled: false,
  followUpInterval: 2,
  followUpUnit: 'days',
  followUpTemplateId: '',
  followUpTemplateName: '',
  followUpRepeat: 3,
  priority: 'medium',
  ownerId: '',
  tags: [],
  score: 0,
  lostReason: '',
};

// Keys that are never part of the "unsaved edits" comparison: stage moves are persisted immediately
// by the stage banner (moveStage API + won/auto-quote effects), and these are server-stamped.
const DIRTY_IGNORE_KEYS = new Set([
  'stage', 'stageName', 'stageId', 'modifiedOn', 'updatedOn', 'modifiedBy', 'updatedBy',
]);

// Treat null / undefined / '' / 0 / false / [] as the same "empty" so untouched fields never look edited.
function normalizeFormValue(v: any): string {
  if (v == null || v === '' || v === false || v === 0) return '';
  if (Array.isArray(v)) return v.length === 0 ? '' : JSON.stringify(v);
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function formHasChanges(a: Partial<Lead>, b: Partial<Lead>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if (DIRTY_IGNORE_KEYS.has(k)) continue;
    if (normalizeFormValue((a as any)[k]) !== normalizeFormValue((b as any)[k])) return true;
  }
  return false;
}

export default function LeadDetailScreen() {
  const router = useRouter();
  const { id, contactPhone: prefillPhone, prefillContactName, saved: savedParam } = useLocalSearchParams<{
    id: string;
    contactPhone?: string;
    prefillContactName?: string;
    saved?: string;
  }>();
  const [savedBarDismissed, setSavedBarDismissed] = useState(false);
  const insets = useSafeAreaInsets();
  const theme = useAppTheme();
  const { isRTL, flexDirection, textAlign, writingDirection } = useRTL();
  const { t, i18n } = useTranslation();
  const lang = i18n.language as 'en' | 'he';

  const user = useAuthStore((s) => s.user);
  const organization = user?.organization ?? '';

  const leadFromStore = useLeadStore((s) => s.leads.find((l) => l.id === id) ?? null);
  const selectedLead = useLeadStore((s) => s.selectedLead);
  const updateLead = useLeadStore((s) => s.updateLead);
  const createLead = useLeadStore((s) => s.createLead);
  const deleteLead = useLeadStore((s) => s.deleteLead);

  const isNew = id === 'new';
  const lead = useMemo(
    () => {
      if (isNew) return null;
      return leadFromStore ?? (selectedLead?.id === id ? selectedLead : null);
    },
    [leadFromStore, selectedLead, id, isNew],
  );

  // Opened by id (chat, push notification, task, dashboard…) while the lead isn't in memory — e.g. the Leads
  // tab was never opened this session. Load the list so the record can resolve, and stop the spinner with a
  // "not found" state if it still can't be found instead of loading forever.
  const loadLeadsIntoStore = useLeadStore((s) => s.loadLeads);
  const [leadLookupDone, setLeadLookupDone] = useState(false);
  useEffect(() => {
    if (isNew || lead || !organization) return;
    let cancelled = false;
    loadLeadsIntoStore(organization)
      .catch(() => {})
      .finally(() => { if (!cancelled) setLeadLookupDone(true); });
    return () => { cancelled = true; };
  }, [isNew, lead, organization, id, loadLeadsIntoStore]);

  const [menuVisible, setMenuVisible] = useState(false);
  const [stagePickerVisible, setStagePickerVisible] = useState(false);
  const [saving, setSaving] = useState(false);
  // "More details" (rarely-edited fields) collapsed by default on the inline form.
  const [moreOpen, setMoreOpen] = useState(false);
  const [addTaskVisible, setAddTaskVisible] = useState(false);
  const [contactLookupVisible, setContactLookupVisible] = useState(false);
  // B2C-friendly progressive disclosure: hide company/job-title behind a small "add" link so
  // organizations that don't sell to businesses aren't forced to look at fields they never use.
  const [showBusinessFields, setShowBusinessFields] = useState(false);
  const [orgUsers, setOrgUsers] = useState<OrgUser[]>([]);
  const [orgUsersLoading, setOrgUsersLoading] = useState(false);
  const [ownerPickerExpanded, setOwnerPickerExpanded] = useState(false);
  const [coOwnerPickerExpanded, setCoOwnerPickerExpanded] = useState(false);
  const [noteModalVisible, setNoteModalVisible] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [noteAttachment, setNoteAttachment] = useState<NoteAttachment | null>(null);
  const [addingNote, setAddingNote] = useState(false);
  const [pipelineStages, setPipelineStages] = useState<LeadStage[]>([]);
  const [leadFormSections, setLeadFormSections] = useState<DynamicSection[]>([]);
  const [leadFormLayout, setLeadFormLayout] = useState<string[]>([]);
  // Org-level visibility/defaults for built-in fields (company, job title, currency).
  const [fieldConfig, setFieldConfig] = useState<LeadFieldConfig>({ showCompany: true, showJobTitle: true, showCurrency: true, defaultCurrency: 'ILS' });

  // Auto follow-up template picker
  const [waTemplates, setWaTemplates] = useState<Template[]>([]);
  const [waTemplatesLoading, setWaTemplatesLoading] = useState(false);
  const [followUpTemplateExpanded, setFollowUpTemplateExpanded] = useState(false);

  // Product catalog state
  const [catalogEnabled, setCatalogEnabled] = useState(false);
  const [syncCatalogToValue, setSyncCatalogToValue] = useState(false);
  const [catalogItems, setCatalogItems] = useState<any[]>([]);
  // Whether the org enabled the in-form "Create Quote" action (sales-funnel setting; web parity).
  const [enableQuoteFromLeadForm, setEnableQuoteFromLeadForm] = useState(false);
  // Products/services card: open by default; once the user closes it, it stays closed in every lead (remembered on the device).
  const [catalogCollapsed, setCatalogCollapsed] = useState(false);
  useEffect(() => {
    AsyncStorage.getItem('lead_products_collapsed').then((v) => { if (v === '1') setCatalogCollapsed(true); }).catch(() => {});
  }, []);
  const toggleCatalogCollapsed = () => {
    setCatalogCollapsed((prev) => {
      const next = !prev;
      AsyncStorage.setItem('lead_products_collapsed', next ? '1' : '0').catch(() => {});
      return next;
    });
  };
  const [catalogSearch, setCatalogSearch] = useState('');
  // Org-defined lead sources + the inline "add source" row (org-wide or just this lead)
  const [customSources, setCustomSources] = useState<{ value: string; label?: string; labelHe?: string; labelEn?: string }[]>([]);
  const [addingSource, setAddingSource] = useState(false);
  const [newSourceText, setNewSourceText] = useState('');
  const [savingSource, setSavingSource] = useState(false);

  // Payment / clearing state
  const [clearingEnabled, setClearingEnabled] = useState(false);
  const [paymentModalVisible, setPaymentModalVisible] = useState(false);
  // Stage transition effects
  const [wonCelebration, setWonCelebration] = useState<{ title: string; value?: number | string } | null>(null);
  const [autoQuotePrompt, setAutoQuotePrompt] = useState<{ lead: Lead; config: NonNullable<LeadStage['autoQuote']> } | null>(null);
  const [autoQuoteLoading, setAutoQuoteLoading] = useState(false);
  const [form, setForm] = useState<Partial<Lead>>(
    lead
      ? { ...lead }
      : {
          ...EMPTY_LEAD,
          // A lead created by hand defaults to source "Manual" / channel "Gambot" (same as the web form).
          source: 'Manual',
          medium: 'gambot',
          contactPhone: prefillPhone || '',
          contactName: prefillContactName || '',
        },
  );

  // Snapshot of the lead as last loaded/saved — the inline form is "dirty" when it differs from this.
  const [baseline, setBaseline] = useState<Partial<Lead> | null>(lead ? { ...lead } : null);
  const baselineRef = useRef<Partial<Lead> | null>(baseline);
  const formRef = useRef<Partial<Lead>>(form);
  formRef.current = form;
  // Set while a save is in flight (+ a short grace period) so the optimistic store update / revert
  // doesn't overwrite what the user typed.
  const saveInFlightRef = useRef(false);

  const commitBaseline = useCallback((next: Partial<Lead> | null) => {
    baselineRef.current = next;
    setBaseline(next);
  }, []);

  useEffect(() => {
    if (!lead || saveInFlightRef.current) return;
    const base = baselineRef.current;
    const cur = formRef.current;
    if (!base || base.id !== lead.id || !formHasChanges(cur, base)) {
      // Clean (or different lead): just mirror the store.
      setForm({ ...lead });
      commitBaseline({ ...lead });
      return;
    }
    // User has unsaved edits: take the fresh server/store values for fields they didn't touch
    // (e.g. a stage move from the banner) and keep their edits.
    const merged: Record<string, any> = { ...lead };
    const keys = new Set([...Object.keys(cur), ...Object.keys(base)]);
    keys.forEach((k) => {
      if (DIRTY_IGNORE_KEYS.has(k)) return;
      if (normalizeFormValue((cur as any)[k]) !== normalizeFormValue((base as any)[k])) merged[k] = (cur as any)[k];
    });
    setForm(merged as Partial<Lead>);
    commitBaseline({ ...lead });
  }, [lead, commitBaseline]);

  const isDirty = useMemo(
    () => !isNew && !!baseline && formHasChanges(form, baseline),
    [isNew, form, baseline],
  );

  useEffect(() => {
    if (!syncCatalogToValue || !catalogEnabled) return;
    const products = form.interestedProducts || [];
    if (products.length === 0) return;
    // Existing lead: only recompute the value once the user actually changes the products — otherwise
    // merely opening a lead with a slightly different stored value would mark the form dirty.
    if (!isNew && baseline && normalizeFormValue(products) === normalizeFormValue(baseline.interestedProducts)) return;
    const total = products.reduce((s: number, p: any) => s + (parseFloat(p.unitPrice) || 0) * (parseInt(p.quantity) || 1), 0);
    if (total > 0 && Number(form.value) !== total) {
      setForm((prev) => ({ ...prev, value: total }));
    }
  }, [form.interestedProducts, syncCatalogToValue, catalogEnabled, baseline, isNew]);

  useEffect(() => {
    if (!organization) return;
    leadsApi.getPipelineSettings(organization)
      .then((res) => {
        if (res.stages.length > 0) {
          setPipelineStages(res.stages);
          // For a brand-new lead, default the stage to the org's first pipeline stage (e.g.
          // "ליד חדש") instead of the hard-coded English "New", so the form shows and saves
          // the org's real initial stage.
          if (isNew) {
            const first = res.stages[0];
            setForm((prev) => {
              const current = (prev.stageName || prev.stage || '').trim();
              const inPipeline = res.stages.some((s) => s.name === current || s.id === current);
              if (inPipeline && current) return prev;
              return { ...prev, stage: first.name, stageName: first.name, stageId: first.id };
            });
          }
        }
        if (res.enableProductCatalog) {
          setCatalogEnabled(true);
          setSyncCatalogToValue(!!res.syncCatalogToValue);
          leadsApi.getCatalogItems(organization).then(setCatalogItems).catch(() => {});
        }
        // Mirror the web lead form: the in-form "Create Quote" action only shows when the org
        // enabled it in the sales-funnel (pipeline) settings.
        setEnableQuoteFromLeadForm(!!res.enableQuoteFromLeadForm);
        setCustomSources(res.customSources || []);
      })
      .catch(() => {});
  }, [organization]);

  // Quotes tied to this lead (quote.leadId === lead.id) or to its contact's phone — web parity: once a quote exists the lead
  // gets a "go to quote" button. Reloaded on every focus so a quote created from here shows up when the user comes back.
  const [linkedQuotes, setLinkedQuotes] = useState<any[]>([]);
  const quoteLeadId = lead?.id || '';
  const quoteLeadPhone = lead?.contactPhone || (lead as any)?.phoneNumber || '';
  useFocusEffect(
    useCallback(() => {
      if (isNew || !organization || !quoteLeadId || !enableQuoteFromLeadForm) { setLinkedQuotes([]); return; }
      let cancelled = false;
      const norm = (p: any) => String(p || '').replace(/\D/g, '').slice(-9);
      const leadPhone = norm(quoteLeadPhone);
      quotesApi.getAll(organization, undefined, undefined, 1, 300, quoteLeadPhone || undefined)
        .then((res) => {
          if (cancelled) return;
          const list = (Array.isArray(res.data) ? res.data : [])
            .filter((q: any) => (q.leadId && String(q.leadId) === String(quoteLeadId)) || (leadPhone && norm(q.contactPhone) === leadPhone))
            .sort((a: any, b: any) => new Date(b.createdOn || 0).getTime() - new Date(a.createdOn || 0).getTime());
          setLinkedQuotes(list);
        })
        .catch(() => {});
      return () => { cancelled = true; };
    }, [isNew, organization, quoteLeadId, quoteLeadPhone, enableQuoteFromLeadForm]),
  );

  useEffect(() => {
    if (!organization) return;
    leadsApi.getLeadFormSettings(organization)
      .then((res) => {
        setLeadFormSections(res.sections || []);
        setLeadFormLayout(res.formLayout || []);
        if (res.fieldConfig) {
          setFieldConfig(res.fieldConfig);
          // Seed the org default currency for brand-new leads (don't override an edited value).
          if (isNew && res.fieldConfig.defaultCurrency) {
            setForm((prev) => ({
              ...prev,
              currency: prev.currency && prev.currency !== 'ILS' ? prev.currency : res.fieldConfig.defaultCurrency,
            }));
          }
        }
      })
      .catch(() => {});
  }, [organization, isNew]);

  useEffect(() => {
    if (!organization) return;
    setWaTemplatesLoading(true);
    chatsApi.getTemplates(organization)
      .then((tpls) => setWaTemplates(Array.isArray(tpls) ? tpls : []))
      .catch(() => {})
      .finally(() => setWaTemplatesLoading(false));
  }, [organization]);

  useEffect(() => {
    if (!organization) return;
    paymentsApi.getClearingSettings(organization)
      .then((settings) => {
        if (settings?.enabledEntities?.leads) setClearingEnabled(true);
      })
      .catch(() => {});
  }, [organization]);

  const stageKeys = useMemo(() => {
    if (pipelineStages.length > 0) return pipelineStages.map((s) => s.name);
    return DEFAULT_STAGE_KEYS;
  }, [pipelineStages]);

  const stageColorMap = useMemo(() => {
    if (pipelineStages.length > 0) {
      const map: Record<string, string> = {};
      pipelineStages.forEach((s) => { map[s.name] = s.color; });
      return map;
    }
    return DEFAULT_STAGE_COLORS;
  }, [pipelineStages]);

  const stageColor = useMemo(
    () => stageColorMap[lead?.stageName || lead?.stage || 'New'] ?? theme.colors.primary,
    [lead, stageColorMap, theme],
  );

  // Resolve a lead's stage to its display name using the org's pipeline. Orgs can rename the
  // default stages (e.g. "New" → "ליד חדש"), and the stage-move picker already offers those
  // custom names — but the banner used the English STAGE_I18N fallback, so a lead whose stored
  // stage is the default key showed "New" instead of the org's name. Prefer the pipeline name,
  // fall back to the localized default, then the first pipeline stage for empty/unknown stages.
  const resolveStageName = useCallback(
    (raw?: string): string => {
      const val = (raw || '').trim();
      if (pipelineStages.length > 0) {
        const found = pipelineStages.find((s) => s.name === val || s.id === val);
        if (found) return found.name;
        if (!val) return pipelineStages[0]?.name || t(STAGE_I18N['New']);
      }
      if (val && STAGE_I18N[val]) return t(STAGE_I18N[val]);
      return val || (pipelineStages[0]?.name ?? t(STAGE_I18N['New']));
    },
    [pipelineStages, t],
  );

  const isLostStage = useMemo(() => {
    const currentStage = form.stageName || form.stage || '';
    if (pipelineStages.length > 0) {
      return pipelineStages.some((s) => s.name === currentStage && s.isLost);
    }
    return currentStage === 'Closed Lost' || currentStage.toLowerCase().includes('lost');
  }, [form.stageName, form.stage, pipelineStages]);

  const handleCall = useCallback(() => {
    const phone = lead?.contactPhone || (lead as any)?.phoneNumber;
    if (phone) {
      placeSmartCall({
        phoneNumber: phone,
        organization,
        user,
        relatedTo: { type: 'lead', entityId: lead?.id || '', entityName: lead?.title },
        leadId: lead?.id || '',
        customerName: lead?.contactName,
      });
    }
  }, [lead, organization, user]);

  const handleMessage = useCallback(() => {
    if (lead?.contactPhone || lead?.phoneNumber) {
      router.push({
        pathname: '/(tabs)/chats/[phoneNumber]',
        // returnTo: Back in the chat returns to this lead
        params: { phoneNumber: lead.contactPhone || lead.phoneNumber || '', returnTo: `/(tabs)/leads/${lead.id}` },
      });
    }
  }, [lead, router]);

  const handleViewContact = useCallback(() => {
    const navId = lead?.contactId || lead?.contactPhone || lead?.phoneNumber;
    if (navId) {
      router.push({
        pathname: '/(tabs)/contacts/[id]',
        params: { id: navId },
      });
    }
  }, [lead, router]);

  const handleStageChange = useCallback(
    async (newStage: string) => {
      setStagePickerVisible(false);
      if (!organization || !lead) return;
      const stageObj = pipelineStages.find((s) => s.name === newStage);
      const newStageId = stageObj?.id || '';

      // Moving to a WON stage -> confirm the deal amount (quote / lead amount / manual) first, like the web app.
      let deal: WonDeal | null = {};
      if (isWonStage(stageObj) && lead.stageId !== newStageId) {
        deal = await askWonDeal(lead, organization);
        if (deal === null) return; // cancelled
      }
      const dealValue = deal.dealValue;

      // Optimistic update in store (updates list + detail via leadFromStore).
      // Bump modifiedOn/updatedOn too — the backend stamps it (MoveLeadStageAsync), so without it
      // the leads list "עודכן ב" sort wouldn't move the lead until a full refetch.
      const movedAtIso = new Date().toISOString();
      useLeadStore.setState((state) => ({
        leads: state.leads.map((l) =>
          l.id === lead.id ? { ...l, stageName: newStage, stage: newStage, stageId: newStageId, modifiedOn: movedAtIso, updatedOn: movedAtIso, ...(dealValue != null ? { value: dealValue } : {}) } : l
        ),
      }));
      // Also update local form
      setForm((prev) => ({ ...prev, stageName: newStage, stage: newStage, stageId: newStageId, modifiedOn: movedAtIso, ...(dealValue != null ? { value: dealValue } : {}) }));

      try {
        await leadsApi.moveStage(organization, lead.id, newStageId, newStage, user?.fullname || '', deal);

        // Won celebration
        if (stageObj?.isWon) {
          setWonCelebration({ title: lead.title || '', value: dealValue ?? lead.value });
          setTimeout(() => setWonCelebration(null), 5000);
        }

        // Auto-quote prompt
        if (stageObj?.autoQuote?.enabled) {
          setAutoQuotePrompt({ lead: lead as Lead, config: stageObj.autoQuote as NonNullable<LeadStage['autoQuote']> });
        }
      } catch {
        // Revert on error
        useLeadStore.setState((state) => ({
          leads: state.leads.map((l) =>
            l.id === lead.id ? { ...l, stageName: lead.stageName, stage: lead.stage, stageId: lead.stageId } : l
          ),
        }));
        setForm((prev) => ({ ...prev, stageName: lead.stageName, stage: lead.stage, stageId: lead.stageId }));
        toast(t('common.error'));
      }
    },
    [organization, lead, pipelineStages, user, t],
  );

  const handleAutoQuoteAction = useCallback(
    async (action: 'create' | 'createAndSend' | 'createAndNavigate') => {
      if (!autoQuotePrompt || !organization) return;
      const { lead: promptLead, config } = autoQuotePrompt;
      setAutoQuoteLoading(true);
      try {
        const contactName = promptLead.contactName || promptLead.title || '';
        const contactPhone = promptLead.contactPhone || promptLead.phoneNumber || '';
        const titleTemplate = config.quoteTitle || 'הצעת מחיר - {{leadTitle}}';
        const leadLabel = promptLead.title || contactName || 'ליד';
        const quoteTitle = titleTemplate.replace('{{leadTitle}}', leadLabel);
        const validDays = config.validDays || 30;
        const tax = config.tax ?? 18;
        const discount = config.discount || 0;

        const products = Array.isArray((promptLead as any).interestedProducts) ? (promptLead as any).interestedProducts : [];
        // Same lines as picking those products from the catalog (delivery, add-ons, promotion...).
        const catalogData = products.length > 0 ? await loadQuoteCatalog(organization) : null;
        const items = products.length > 0
          ? buildQuoteItemsFromProducts(products, catalogData || {})
          : [{ type: 'item', description: promptLead.title || 'שירות', quantity: 1, unitPrice: parseFloat(String(promptLead.value)) || 0 }];

        const { subtotal, lineDiscounts } = quoteItemTotals(items);
        const globalDiscount = Math.round(subtotal * discount / 100 * 100) / 100;
        const discountAmount = globalDiscount + lineDiscounts;
        const afterDiscount = Math.max(0, subtotal - discountAmount);
        const taxAmount = Math.round(afterDiscount * tax / 100 * 100) / 100;
        const total = Math.round((afterDiscount + taxAmount) * 100) / 100;

        const quoteData = {
          title: quoteTitle,
          date: new Date().toISOString().split('T')[0],
          validUntil: new Date(Date.now() + validDays * 86400000).toISOString().split('T')[0],
          contactName,
          contactPhone,
          contactEmail: (promptLead as any).email || '',
          contactCompany: (promptLead as any).companyName || '',
          leadId: promptLead.id,
          leadTitle: promptLead.title || contactName || '',
          currency: (promptLead as any).currency || 'ILS',
          items,
          discount,
          discountType: 'percent' as const,
          tax,
          notes: config.defaultNotes || '',
          terms: '',
          status: 'draft' as const,
          salespersonId: (promptLead as any).ownerId || user?.uID || '',
          salespersonName: (promptLead as any).ownerName || user?.fullname || '',
          subtotal,
          discountAmount,
          taxAmount,
          total,
        };

        const res = await quotesApi.create(organization, quoteData, user?.uID || '', user?.fullname || '');
        const newQuoteId = res?.Data?.id || res?.id || res?.quoteId || '';
        setAutoQuotePrompt(null);

        if (action === 'createAndNavigate' && newQuoteId) {
          router.push({ pathname: '/(tabs)/leads/quote/[id]', params: { id: newQuoteId, ...(products.length > 0 ? { addons: '1' } : {}) } });
        } else if (action === 'createAndSend' && newQuoteId) {
          router.push({ pathname: '/(tabs)/leads/quote/[id]', params: { id: newQuoteId, autoSend: '1' } });
        }
      } catch {
        toast(t('common.error'), t('quotes.createError', 'שגיאה ביצירת הצעת מחיר'));
      } finally {
        setAutoQuoteLoading(false);
      }
    },
    [autoQuotePrompt, organization, user, router, t],
  );

  const handleDelete = useCallback(() => {
    setMenuVisible(false);
    Alert.alert(lead?.title ?? '', t('leads.deleteConfirm'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: async () => {
          if (!organization || !lead) return;
          try {
            await deleteLead(organization, lead.id);
            skipGuardRef.current = true;
            toast(t('common.success', 'הצלחה'), t('leads.deleteSuccess', 'הליד נמחק בהצלחה'));
            if (router.canGoBack()) router.back();
            else router.replace('/(tabs)/leads');
          } catch {
            toast(t('common.error'), t('leads.deleteError', 'מחיקת הליד נכשלה'));
          }
        },
      },
    ]);
  }, [organization, lead, deleteLead, t, router]);

  // Task creation is handled by the shared lightweight AddTaskSheet (same as contacts/cases/orders):
  // one-tap open, sensible defaults (due tomorrow 09:00, reminder ON), no required fields.
  const openAddTask = useCallback(() => {
    setAddTaskVisible(true);
  }, []);

  // Open a task (from the timeline) in the full task detail screen, where it can be edited/completed.
  const openTaskFromTimeline = useCallback((taskId: string) => {
    if (!taskId) return;
    router.push({ pathname: '/(tabs)/tasks/[id]', params: { id: String(taskId) } } as any);
  }, [router]);

  const [timelineEvents, setTimelineEvents] = useState<any[]>([]);
  const [timelineLoading, setTimelineLoading] = useState(false);
  const [leadTasks, setLeadTasks] = useState<any[]>([]);
  const [leadTasksLoading, setLeadTasksLoading] = useState(false);

  // Load the tasks attached to this lead (relatedTo.entityId === lead.id), mirroring the web
  // lead view's "משימות" section so users see their follow-ups without digging into the timeline.
  const fetchLeadTasks = useCallback(async () => {
    if (!organization || !lead?.id) return;
    setLeadTasksLoading(true);
    try {
      const all = await tasksApi.getAll(organization, '', 'all');
      const mine = (all || []).filter((tk: any) => {
        const rel = tk.relatedTo || tk.RelatedTo;
        const relType = (rel?.type || rel?.Type || '').toLowerCase();
        const relId = rel?.entityId || rel?.EntityId;
        return relType === 'lead' && relId === lead.id;
      });
      setLeadTasks(mine);
    } catch {
      setLeadTasks([]);
    } finally {
      setLeadTasksLoading(false);
    }
  }, [organization, lead?.id]);

  // Mark a task complete straight from the timeline, then refresh so the row reflects it.
  const completeTaskFromTimeline = useCallback(async (taskId: string) => {
    if (!taskId || !organization) return;
    try {
      await tasksApi.complete(organization, taskId, user?.uID || user?.userId || '', user?.fullname || user?.name || 'Gambot');
      await Promise.all([fetchLeadTimeline(), fetchLeadTasks()]);
    } catch {
      toast(t('common.error'));
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [organization, user, fetchLeadTasks]);

  const fetchLeadTimeline = useCallback(async () => {
    if (!organization || !lead?.id) return;
    setTimelineLoading(true);
    try {
      const timeline = await contactsApi.getTimeline(organization, `lead_${lead.id}`).catch(() => []);
      let arr = Array.isArray(timeline) ? timeline : [];

      // Cross-entity: fetch contact notes if enabled
      const contactPhone = lead.contactPhone || lead.phoneNumber || '';
      if (contactPhone) {
        try {
          const settingRes = await axiosInstance.post(ENDPOINTS.GET_CROSS_ENTITY_NOTES_SETTING, { organization });
          const crossEnabled = settingRes.data?.Data?.crossEntityNotesEnabled || settingRes.data?.crossEntityNotesEnabled;
          const crossMode = settingRes.data?.Data?.crossEntityNotesMode || settingRes.data?.crossEntityNotesMode || 'notes_only';
          if (crossEnabled) {
            let contactEntries = await contactsApi.getTimeline(organization, contactPhone).catch(() => []);
            contactEntries = Array.isArray(contactEntries) ? contactEntries : [];
            if (crossMode === 'notes_only') {
              contactEntries = contactEntries.filter((e: any) => (e.TimelineType || e.timelineType) === 'note');
            }
            contactEntries = contactEntries.map((e: any) => ({ ...e, _crossEntitySource: 'contact', _crossEntityLabel: contactPhone }));
            arr = [...arr, ...contactEntries];
          }
        } catch {}
      }

      // Deduplicate
      const unique = arr.reduce((acc: any[], ev: any) => {
        const id = ev.TimelineId || ev.timelineId || ev.id;
        if (id && !acc.find((e: any) => (e.TimelineId || e.timelineId || e.id) === id)) acc.push(ev);
        else if (!id) acc.push(ev);
        return acc;
      }, []);

      unique.sort((a: any, b: any) => {
        const dateA = new Date(a.CreateDateTimeUTC || a.createdOn || a.CreatedOn || a.timestamp || 0).getTime();
        const dateB = new Date(b.CreateDateTimeUTC || b.createdOn || b.CreatedOn || b.timestamp || 0).getTime();
        return dateB - dateA;
      });
      setTimelineEvents(unique);
    } catch {
      setTimelineEvents([]);
    } finally {
      setTimelineLoading(false);
    }
  }, [organization, lead?.id, lead?.contactPhone, lead?.phoneNumber]);

  useEffect(() => {
    if (lead && !isNew) {
      fetchLeadTimeline();
      fetchLeadTasks();
    }
  }, [lead, isNew, fetchLeadTimeline, fetchLeadTasks]);

  const handleAddNote = useCallback(async () => {
    if (!organization || !lead || (!noteText.trim() && !noteAttachment)) return;
    setAddingNote(true);
    try {
      await contactsApi.addTimelineEntry(
        organization,
        `lead_${lead.id}`,
        noteText.trim(),
        user?.uID || user?.userId || '',
        user?.fullname || '',
        noteAttachment || undefined,
      );
      setNoteText('');
      setNoteAttachment(null);
      setNoteModalVisible(false);
      fetchLeadTimeline();
    } catch {
      toast(t('common.error'));
    } finally {
      setAddingNote(false);
    }
  }, [organization, lead, noteText, noteAttachment, user, t, fetchLeadTimeline]);

  const handleOpenPayment = useCallback(() => {
    setPaymentModalVisible(true);
  }, []);

  const handleSave = useCallback(async (): Promise<boolean> => {
    if (!organization) return false;
    setSaving(true);
    if (!isNew) saveInFlightRef.current = true;
    try {
      const payload: Partial<Lead> = { ...form };

      // When auto follow-up is enabled, schedule the first send from the interval/unit
      // (same logic as the web LeadForm) so ProcessLeadFollowUps can pick it up.
      if (payload.followUpEnabled && payload.followUpInterval && !payload.nextFollowUp) {
        const interval = parseInt(String(payload.followUpInterval), 10) || 2;
        const unit = payload.followUpUnit || 'days';
        const d = new Date();
        if (unit === 'hours') d.setHours(d.getHours() + interval);
        else if (unit === 'weeks') d.setDate(d.getDate() + interval * 7);
        else d.setDate(d.getDate() + interval);
        payload.nextFollowUp = d.toISOString();
        payload.followUpSentCount = 0;
        payload.followUpMaxRepeats = payload.followUpRepeat || 3;
        payload.followUpMappingMode = payload.followUpMappingMode || 'auto';
      }
      // Disabling follow-up clears the schedule so it stops being processed.
      if (!payload.followUpEnabled) {
        payload.nextFollowUp = '';
      }

      if (isNew) {
        const newLeadId = await createLead(organization, payload);
        const leaveForm = () => {
          if (router.canGoBack()) router.back();
          else router.replace('/(tabs)/leads');
        };
        if (newLeadId) {
          // Stay on the saved lead (no bounce back). A "what now" bar offers the likely next step (create a
          // quote), and the header back button returns to wherever the user came from (e.g. the chat).
          router.replace({ pathname: '/(tabs)/leads/[id]', params: { id: newLeadId, saved: '1' } });
        } else {
          leaveForm();
        }
      } else {
        await updateLead(organization, { ...payload, id: lead?.id ?? '' });
        // Saved: the saved payload becomes the new clean snapshot (form === baseline → bar disappears).
        const saved = { ...payload, id: lead?.id ?? '' };
        setForm(saved);
        commitBaseline(saved);
        Keyboard.dismiss();
      }
      return true;
    } catch (err) {
      toast(t('common.error'), describeSaveError(err));
      return false;
    } finally {
      setSaving(false);
      // Keep ignoring the store's optimistic update / revert for a moment (see effect on `lead`).
      setTimeout(() => { saveInFlightRef.current = false; }, 400);
    }
  }, [organization, form, isNew, lead, createLead, updateLead, t, router, commitBaseline, enableQuoteFromLeadForm, lang]);

  const handleDiscard = useCallback(() => {
    Keyboard.dismiss();
    setOwnerPickerExpanded(false);
    setCoOwnerPickerExpanded(false);
    setFollowUpTemplateExpanded(false);
    if (lead) {
      setForm({ ...lead });
      commitBaseline({ ...lead });
    }
  }, [lead, commitBaseline]);

  // Unsaved-changes guard: leaving the screen (header back, hardware back, swipe) with a dirty form
  // asks to save / discard / stay.
  const navigation = useNavigation();
  const isDirtyRef = useRef(false);
  isDirtyRef.current = isDirty;
  const skipGuardRef = useRef(false);
  const handleSaveRef = useRef(handleSave);
  handleSaveRef.current = handleSave;
  useEffect(() => {
    if (isNew) return;
    const unsubscribe = navigation.addListener('beforeRemove', (e: any) => {
      if (skipGuardRef.current || !isDirtyRef.current) return;
      e.preventDefault();
      const he = lang === 'he';
      Alert.alert(
        he ? 'שינויים שלא נשמרו' : 'Unsaved changes',
        he ? 'יש שינויים שלא נשמרו בליד. מה לעשות?' : 'You have unsaved changes to this lead. What would you like to do?',
        [
          { text: he ? 'הישאר' : 'Stay', style: 'cancel' },
          {
            text: he ? 'בטל שינויים' : 'Discard',
            style: 'destructive',
            onPress: () => {
              skipGuardRef.current = true;
              navigation.dispatch(e.data.action);
            },
          },
          {
            text: t('common.save'),
            onPress: async () => {
              const ok = await handleSaveRef.current();
              if (ok) {
                skipGuardRef.current = true;
                navigation.dispatch(e.data.action);
              }
            },
          },
        ],
      );
    });
    return unsubscribe;
  }, [navigation, isNew, lang, t]);

  const goBack = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)/leads');
  }, [router]);

  // Save button on an existing lead: after a successful save, leave the form and return to where the user came from.
  const handleSaveAndLeave = useCallback(async () => {
    const ok = await handleSave();
    if (!ok) return;
    skipGuardRef.current = true;
    goBack();
  }, [handleSave, goBack]);

  // "Create quote" from this lead (action button + the "lead saved — what now?" bar).
  const openQuoteFromLead = () => {
    router.push({
      pathname: '/(tabs)/leads/quote/[id]',
      params: {
        id: 'new',
        prefillContactName: lead?.contactName || '',
        prefillContactPhone: lead?.contactPhone || lead?.phoneNumber || '',
        prefillTitle: lead?.title || '',
        prefillLeadId: lead?.id || '',
        // The lead's products of interest → the editor builds them like catalog picks (delivery, add-ons, promo).
        // Prefer the live selection on the form (products just picked, even if not saved yet) over the stored lead.
        ...(() => {
          const live = Array.isArray((form as any)?.interestedProducts) ? (form as any).interestedProducts : null;
          const stored = Array.isArray((lead as any)?.interestedProducts) ? (lead as any).interestedProducts : [];
          const products = live && live.length > 0 ? live : stored;
          return products.length > 0 ? { prefillProducts: JSON.stringify(products) } : {};
        })(),
      },
    });
  };

  const updateField = useCallback(
    (field: keyof Lead | string, value: string | number | boolean | string[]) => {
      setForm((prev) => ({ ...prev, [field]: value }));
    },
    [],
  );

  const loadOrgUsers = useCallback(() => {
    if (!organization || orgUsers.length > 0 || orgUsersLoading) return;
    setOrgUsersLoading(true);
    usersApi.getAll(organization).then((u) => setOrgUsers(u)).catch(() => {}).finally(() => setOrgUsersLoading(false));
  }, [organization, orgUsers.length, orgUsersLoading]);

  // Additional owners (coOwnerIds / coOwnerNames - the same two array fields the web lead form saves). They are saved
  // with the rest of the form (the unsaved-changes bar), like every other lead field.
  const coOwnerIdList: string[] = Array.isArray(form.coOwnerIds) ? form.coOwnerIds : [];
  const coOwnerNameList: string[] = Array.isArray(form.coOwnerNames) ? form.coOwnerNames : [];
  const toggleCoOwner = useCallback((uid: string, uname: string) => {
    if (!uid) return;
    setForm((prev) => {
      const ids = Array.isArray(prev.coOwnerIds) ? prev.coOwnerIds : [];
      const names = Array.isArray(prev.coOwnerNames) ? prev.coOwnerNames : [];
      const at = ids.indexOf(uid);
      if (at >= 0) {
        return { ...prev, coOwnerIds: ids.filter((_, i) => i !== at), coOwnerNames: names.filter((_, i) => i !== at) };
      }
      return { ...prev, coOwnerIds: [...ids, uid], coOwnerNames: [...ids.map((_, i) => names[i] || ''), uname] };
    });
  }, []);

  if (!lead && !isNew) {
    return (
      <View style={[styles.centered, { backgroundColor: theme.colors.background }]}>
        <Stack.Screen options={{ headerShown: false }} />
        {leadLookupDone ? (
          <>
            <Text variant="titleMedium" style={{ marginBottom: 12, color: theme.colors.onSurface }}>
              {t('leads.notFound', 'הליד לא נמצא')}
            </Text>
            <Button mode="contained" onPress={() => router.back()}>
              {t('common.back', 'חזרה')}
            </Button>
          </>
        ) : (
          <ActivityIndicator size="large" color={theme.colors.primary} />
        )}
      </View>
    );
  }

  const contactLookupEl = (
    <ContactLookup
      visible={contactLookupVisible}
      organization={organization}
      onSelect={(contact) => {
        setForm((prev) => ({
          ...prev,
          contactName: contact.name,
          contactPhone: contact.phoneNumber,
          contactId: contact.id,
        }));
        setContactLookupVisible(false);
      }}
      onDismiss={() => setContactLookupVisible(false)}
    />
  );

  // ── Lead form pieces ──
  // Rendered inside the create Modal (new lead) and inline in the detail screen (existing lead).
  // Stage chips are only shown in the create form: for existing leads the stage banner owns stage
  // moves (moveStage API + won/auto-quote effects).
  const fmContact = (
    <>
              <View style={[styles.formSectionCard, { backgroundColor: theme.colors.surface }]}>
                <View style={[styles.formSectionHeader, { flexDirection }]}>
                  <View style={styles.formSectionAccent} />
                  <MaterialCommunityIcons name="account-box-outline" size={18} color="#2e6155" />
                  <Text variant="titleSmall" style={styles.formSectionTitle}>{t('leads.contact')}</Text>
                </View>
                <Pressable
                  onPress={() => setContactLookupVisible(true)}
                  style={[styles.contactLookupBtn, { backgroundColor: withAlpha('#2e6155', 0.06), borderColor: withAlpha('#2e6155', 0.2), flexDirection }]}
                >
                  <View style={[styles.contactLookupIconCircle, { backgroundColor: '#2e6155' }]}>
                    <MaterialCommunityIcons name="account-search" size={20} color="#FFFFFF" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: form.contactName ? theme.colors.onSurface : theme.custom.placeholder, fontSize: 15, fontWeight: form.contactName ? '600' : '400', textAlign }} numberOfLines={1}>
                      {form.contactName ? `${form.contactName}${form.contactPhone ? `  •  ${form.contactPhone}` : ''}` : t('common.selectContact')}
                    </Text>
                  </View>
                  <MaterialCommunityIcons name={isRTL ? 'chevron-left' : 'chevron-right'} size={20} color="#2e6155" />
                </Pressable>
                {(() => {
                  // Org can hide company/job-title entirely (B2C). When at least one is enabled,
                  // keep the progressive-disclosure "add" link so the form stays light by default.
                  const companyOn = fieldConfig.showCompany !== false;
                  const jobTitleOn = fieldConfig.showJobTitle !== false;
                  if (!companyOn && !jobTitleOn) return null;
                  const expanded = showBusinessFields || !!form.companyName || !!form.jobTitle;
                  if (!expanded) {
                    return (
                      <Pressable
                        onPress={() => setShowBusinessFields(true)}
                        style={[styles.addOptionalRow, { flexDirection }]}
                      >
                        <MaterialCommunityIcons name="plus-circle-outline" size={18} color="#2e6155" />
                        <Text style={{ color: '#2e6155', fontSize: 13, fontWeight: '600', marginHorizontal: 6 }}>
                          {companyOn && jobTitleOn
                            ? (lang === 'he' ? 'הוסף שם חברה ותפקיד' : 'Add company & job title')
                            : companyOn
                              ? (lang === 'he' ? 'הוסף שם חברה' : 'Add company')
                              : (lang === 'he' ? 'הוסף תפקיד' : 'Add job title')}
                        </Text>
                      </Pressable>
                    );
                  }
                  return (
                    <>
                      {companyOn && (
                        <FormField label={t('contacts.company')} value={form.companyName ?? ''} onChangeText={(v) => updateField('companyName', v)} theme={theme} textAlign={textAlign} writingDirection={writingDirection} />
                      )}
                      {jobTitleOn && (
                        <FormField label={t('leads.jobTitle', 'Job Title')} value={form.jobTitle ?? ''} onChangeText={(v) => updateField('jobTitle', v)} theme={theme} textAlign={textAlign} writingDirection={writingDirection} />
                      )}
                    </>
                  );
                })()}
              </View>
    </>
  );

  const fmDetails = (
    <>
              <View style={[styles.formSectionCard, { backgroundColor: theme.colors.surface }]}>
                <View style={[styles.formSectionHeader, { flexDirection }]}>
                  <View style={styles.formSectionAccent} />
                  <MaterialCommunityIcons name="text-box-outline" size={18} color="#2e6155" />
                  <Text variant="titleSmall" style={styles.formSectionTitle}>{t('leads.leadTitle')}</Text>
                </View>
              <FormField
                label={t('leads.leadTitle')}
                value={form.title ?? ''}
                onChangeText={(v) => updateField('title', v)}
                theme={theme}
                textAlign={textAlign}
                writingDirection={writingDirection}
              />

              {isNew && (
<>
<Text
                variant="labelMedium"
                style={{ color: theme.colors.onSurfaceVariant, marginBottom: 6, textAlign }}
              >
                {t('leads.stage')}
              </Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={[styles.formStageRow, { flexDirection }]}
              >
                {stageKeys.map((stage) => {
                  const color = stageColorMap[stage] ?? theme.colors.primary;
                  const isSelected = (form.stage === stage) || (form.stageName === stage);
                  return (
                    <Chip
                      key={stage}
                      selected={isSelected}
                      onPress={() => setForm((prev) => ({ ...prev, stage, stageName: stage }))}
                      compact
                      style={[
                        styles.formStageChip,
                        isSelected
                          ? { backgroundColor: withAlpha(color, 0.145), borderColor: color, borderWidth: 1.5 }
                          : { backgroundColor: theme.colors.surfaceVariant, borderWidth: 1.5, borderColor: 'transparent' },
                      ]}
                      textStyle={{
                        fontSize: 12,
                        color: isSelected ? color : theme.colors.onSurfaceVariant,
                        fontWeight: isSelected ? '700' : '400',
                      }}
                    >
                      {t(STAGE_I18N[stage] ?? stage)}
                    </Chip>
                  );
                })}
              </ScrollView>
</>
)}

              <FormField
                label={t('leads.value')}
                value={form.value?.toString() ?? ''}
                onChangeText={(v) => updateField('value', parseFloat(v) || 0)}
                theme={theme}
                textAlign={textAlign}
                writingDirection={writingDirection}
                keyboardType="numeric"
              />

              {/* Currency only matters once there's a deal value — keep it hidden otherwise so users
                  who don't track money aren't bothered by it. Also fully hideable per-org. Defaults
                  to the org's default currency (ILS) behind the scenes. */}
              {fieldConfig.showCurrency !== false && (form.value ?? 0) > 0 && (
                <>
                  <Text
                    variant="labelMedium"
                    style={{ color: theme.colors.onSurfaceVariant, marginBottom: 6, textAlign }}
                  >
                    {t('leads.currency', 'Currency')}
                  </Text>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={[styles.formStageRow, { flexDirection }]}
                  >
                    {CURRENCY_OPTIONS.map((cur) => {
                      const isSelected = (form.currency || 'ILS') === cur;
                      return (
                        <Chip
                          key={cur}
                          selected={isSelected}
                          onPress={() => setForm((prev) => ({ ...prev, currency: cur }))}
                          compact
                          style={[
                            styles.formStageChip,
                            isSelected
                              ? { backgroundColor: withAlpha(theme.colors.primary, 0.145), borderColor: theme.colors.primary, borderWidth: 1 }
                              : { backgroundColor: theme.colors.surfaceVariant },
                          ]}
                          textStyle={{
                            fontSize: 12,
                            color: isSelected ? theme.colors.primary : theme.colors.onSurfaceVariant,
                            fontWeight: isSelected ? '600' : '400',
                          }}
                        >
                          {cur}
                        </Chip>
                      );
                    })}
                  </ScrollView>
                </>
              )}
              </View>
    </>
  );

  const fmFollowUp = (
    <>
              <View style={[styles.formSectionCard, { backgroundColor: theme.colors.surface }]}>
                <View style={[styles.formSectionHeader, { flexDirection }]}>
                  <View style={styles.formSectionAccent} />
                  <MaterialCommunityIcons name="bell-ring-outline" size={18} color="#2e6155" />
                  <Text variant="titleSmall" style={styles.formSectionTitle}>
                    {lang === 'he' ? 'פולואפ אוטומטי' : 'Auto Follow-up'}
                  </Text>
                  {form.followUpEnabled ? (
                    <View style={{ backgroundColor: theme.dark ? '#303733' : '#dcfce7', borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2, marginStart: 8 }}>
                      <Text style={{ fontSize: 12, color: '#166534', fontWeight: '700' }}>{lang === 'he' ? 'פעיל' : 'Active'}</Text>
                    </View>
                  ) : null}
                </View>

                <View style={[{ flexDirection, alignItems: 'center', justifyContent: 'space-between', paddingVertical: 4 }]}>
                  <Text variant="bodyMedium" style={{ color: theme.colors.onSurface, flex: 1, textAlign }}>
                    {lang === 'he' ? 'שלח הודעת מעקב אוטומטית' : 'Send automatic follow-up message'}
                  </Text>
                  <Switch
                    value={!!form.followUpEnabled}
                    onValueChange={(v) => updateField('followUpEnabled', v)}
                    color="#2e6155"
                  />
                </View>

                {form.followUpEnabled ? (
                  <View style={{ marginTop: 10 }}>
                    {/* Interval + unit */}
                    <Text variant="labelMedium" style={{ color: theme.colors.onSurfaceVariant, marginBottom: 6, textAlign }}>
                      {lang === 'he' ? 'שלח בעוד' : 'Send after'}
                    </Text>
                    <View style={[{ flexDirection, alignItems: 'center', gap: 8, marginBottom: 14 }]}>
                      <TextInput
                        value={String(form.followUpInterval ?? 2)}
                        onChangeText={(v) => {
                          const n = Math.max(1, Math.min(30, parseInt(v, 10) || 1));
                          updateField('followUpInterval', n);
                        }}
                        keyboardType="numeric"
                        style={{
                          width: 64,
                          borderWidth: 1,
                          borderColor: theme.colors.outline,
                          borderRadius: 8,
                          paddingHorizontal: 12,
                          paddingVertical: 8,
                          color: theme.colors.onSurface,
                          textAlign: 'center',
                          backgroundColor: theme.colors.surface,
                        }}
                      />
                      {(['hours', 'days', 'weeks'] as const).map((u) => {
                        const isSelected = (form.followUpUnit || 'days') === u;
                        const label = u === 'hours' ? (lang === 'he' ? 'שעות' : 'Hours') : u === 'days' ? (lang === 'he' ? 'ימים' : 'Days') : (lang === 'he' ? 'שבועות' : 'Weeks');
                        return (
                          <Chip
                            key={u}
                            selected={isSelected}
                            onPress={() => updateField('followUpUnit', u)}
                            compact
                            style={[
                              styles.formStageChip,
                              isSelected
                                ? { backgroundColor: withAlpha('#2e6155', 0.145), borderColor: '#2e6155', borderWidth: 1 }
                                : { backgroundColor: theme.colors.surfaceVariant },
                            ]}
                            textStyle={{ fontSize: 12, color: isSelected ? '#2e6155' : theme.colors.onSurfaceVariant, fontWeight: isSelected ? '700' : '400' }}
                          >
                            {label}
                          </Chip>
                        );
                      })}
                    </View>

                    {/* Template picker (friendly names) */}
                    <Text variant="labelMedium" style={{ color: theme.colors.onSurfaceVariant, marginBottom: 6, textAlign }}>
                      {lang === 'he' ? 'תבנית הודעה' : 'Message template'}
                    </Text>
                    <Pressable
                      onPress={() => setFollowUpTemplateExpanded((v) => !v)}
                      style={{
                        borderWidth: 1,
                        borderRadius: 8,
                        borderColor: followUpTemplateExpanded ? '#2e6155' : theme.colors.outline,
                        paddingHorizontal: 12,
                        paddingVertical: 10,
                        backgroundColor: theme.colors.surface,
                        marginBottom: form.followUpTemplateId ? 6 : 14,
                      }}
                    >
                      <View style={[{ flexDirection, alignItems: 'center', gap: 8 }]}>
                        <MaterialCommunityIcons name="file-document-outline" size={16} color={theme.colors.onSurfaceVariant} />
                        <Text variant="bodyMedium" style={{ flex: 1, color: form.followUpTemplateName ? theme.colors.onSurface : theme.colors.onSurfaceVariant, textAlign }}>
                          {waTemplatesLoading
                            ? (t('common.loading') || 'טוען...')
                            : (form.followUpTemplateName || (lang === 'he' ? 'בחר תבנית...' : 'Select template...'))}
                        </Text>
                        <MaterialCommunityIcons name={followUpTemplateExpanded ? 'chevron-up' : 'chevron-down'} size={18} color={theme.colors.onSurfaceVariant} />
                      </View>
                    </Pressable>
                    {followUpTemplateExpanded ? (
                      <View style={{ borderWidth: 1, borderColor: theme.colors.outline, borderRadius: 8, marginBottom: 14, overflow: 'hidden', maxHeight: 260 }}>
                        <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled>
                          {waTemplates.length === 0 ? (
                            <View style={{ padding: 12 }}>
                              <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, textAlign }}>
                                {lang === 'he' ? 'אין תבניות מאושרות' : 'No approved templates'}
                              </Text>
                            </View>
                          ) : (
                            waTemplates.map((tpl) => {
                              const isSelected = form.followUpTemplateId === tpl.name;
                              return (
                                <Pressable
                                  key={`${tpl.name}-${tpl.language}`}
                                  style={[{ padding: 12, flexDirection, alignItems: 'center', gap: 8, backgroundColor: isSelected ? withAlpha('#2e6155', 0.1) : 'transparent' }]}
                                  onPress={() => {
                                    setForm((prev) => ({
                                      ...prev,
                                      followUpTemplateId: tpl.name,
                                      followUpTemplateName: tpl.friendlyName || tpl.name,
                                    }));
                                    setFollowUpTemplateExpanded(false);
                                  }}
                                >
                                  <MaterialCommunityIcons name={isSelected ? 'check-circle' : 'circle-outline'} size={16} color={isSelected ? '#2e6155' : theme.colors.onSurfaceVariant} />
                                  <View style={{ flex: 1 }}>
                                    <Text variant="bodyMedium" style={{ color: isSelected ? '#2e6155' : theme.colors.onSurface, fontWeight: isSelected ? '700' : '400', textAlign }}>
                                      {tpl.friendlyName || tpl.name}
                                    </Text>
                                    {tpl.friendlyName ? (
                                      <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant, textAlign }}>{tpl.name}</Text>
                                    ) : null}
                                  </View>
                                </Pressable>
                              );
                            })
                          )}
                        </ScrollView>
                      </View>
                    ) : null}

                    {/* Repeats */}
                    <Text variant="labelMedium" style={{ color: theme.colors.onSurfaceVariant, marginBottom: 6, textAlign }}>
                      {lang === 'he' ? 'חזרות (עד תגובת הלקוח)' : 'Repeats (until customer responds)'}
                    </Text>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.formStageRow, { flexDirection }]}>
                      {[1, 2, 3, 4, 5].map((n) => {
                        const isSelected = (form.followUpRepeat || 3) === n;
                        return (
                          <Chip
                            key={n}
                            selected={isSelected}
                            onPress={() => updateField('followUpRepeat', n)}
                            compact
                            style={[
                              styles.formStageChip,
                              isSelected
                                ? { backgroundColor: withAlpha('#2e6155', 0.145), borderColor: '#2e6155', borderWidth: 1 }
                                : { backgroundColor: theme.colors.surfaceVariant },
                            ]}
                            textStyle={{ fontSize: 12, color: isSelected ? '#2e6155' : theme.colors.onSurfaceVariant, fontWeight: isSelected ? '700' : '400' }}
                          >
                            {n}
                          </Chip>
                        );
                      })}
                    </ScrollView>

                    {/* Summary */}
                    {form.followUpTemplateId ? (
                      <View style={[{ flexDirection, alignItems: 'center', gap: 6, marginTop: 12, padding: 10, borderRadius: 8, backgroundColor: withAlpha('#2e6155', 0.08) }]}>
                        <MaterialCommunityIcons name="clock-outline" size={16} color="#2e6155" />
                        <Text variant="bodySmall" style={{ color: '#2e6155', flex: 1, textAlign }}>
                          {(() => {
                            const interval = parseInt(String(form.followUpInterval ?? 2), 10) || 2;
                            const unit = form.followUpUnit || 'days';
                            const d = form.nextFollowUp ? new Date(form.nextFollowUp) : new Date();
                            if (!form.nextFollowUp) {
                              if (unit === 'hours') d.setHours(d.getHours() + interval);
                              else if (unit === 'weeks') d.setDate(d.getDate() + interval * 7);
                              else d.setDate(d.getDate() + interval);
                            }
                            const dateStr = formatDateTimeSafe(d, lang);
                            return lang === 'he' ? `ההודעה הראשונה תישלח ב: ${dateStr}` : `First message will be sent: ${dateStr}`;
                          })()}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                ) : null}
              </View>
    </>
  );

  const fmCatalog = (
    <>
              {catalogEnabled && catalogItems.length > 0 && (
                <View style={[styles.formSectionCard, { backgroundColor: theme.colors.surface }]}>
                  <Pressable onPress={toggleCatalogCollapsed} accessibilityRole="button" style={[styles.formSectionHeader, { flexDirection }]}>
                    <View style={styles.formSectionAccent} />
                    <MaterialCommunityIcons name="cart-outline" size={18} color="#2e6155" />
                    <Text variant="titleSmall" style={[styles.formSectionTitle, { flex: 1 }]}>
                      {lang === 'he' ? 'מוצרים/שירותים' : 'Products of Interest'}
                      {catalogCollapsed && (form.interestedProducts || []).length > 0 ? ` (${(form.interestedProducts || []).length})` : ''}
                    </Text>
                    <MaterialCommunityIcons name={catalogCollapsed ? 'chevron-down' : 'chevron-up'} size={22} color={theme.colors.onSurfaceVariant} />
                  </Pressable>
                  {!catalogCollapsed && catalogItems.length > 6 && (
                    <TextInput
                      placeholder={lang === 'he' ? 'חיפוש מוצר...' : 'Search product...'}
                      placeholderTextColor={theme.colors.onSurfaceVariant}
                      value={catalogSearch}
                      onChangeText={setCatalogSearch}
                      style={[styles.catalogSearchInput, { backgroundColor: theme.dark ? 'rgba(255,255,255,0.06)' : '#f3f4f6', color: theme.colors.onSurface, borderColor: theme.colors.outline, textAlign }]}
                    />
                  )}
                  {!catalogCollapsed && <View style={styles.catalogGrid}>
                    {catalogItems
                      .filter((item: any) => {
                        if (!catalogSearch.trim()) return true;
                        const q = catalogSearch.trim().toLowerCase();
                        return (item.name || '').toLowerCase().includes(q) || (item.category || '').toLowerCase().includes(q);
                      })
                      .map((item: any) => {
                        const products = (form.interestedProducts || []) as any[];
                        const existing = products.find((p: any) => p.productId === item.id);
                        return (
                          <Pressable
                            key={item.id}
                            onPress={() => {
                              if (existing) {
                                const updated = products.filter((p: any) => p.productId !== item.id);
                                setForm((prev) => ({ ...prev, interestedProducts: updated }));
                              } else {
                                const updated = [...products, { productId: item.id, name: item.name, unitPrice: item.unitPrice, sku: item.sku, category: item.category, quantity: 1 }];
                                setForm((prev) => ({ ...prev, interestedProducts: updated }));
                              }
                            }}
                            style={[
                              styles.catalogCard,
                              {
                                backgroundColor: existing ? (theme.dark ? '#1e3a2a' : '#d1fae5') : (theme.dark ? 'rgba(255,255,255,0.04)' : '#f9fafb'),
                                borderColor: existing ? '#2e6155' : (theme.dark ? 'rgba(255,255,255,0.1)' : '#e5e7eb'),
                              },
                            ]}
                          >
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                              <View style={[styles.catalogCheck, { backgroundColor: existing ? '#2e6155' : 'transparent', borderColor: existing ? '#2e6155' : theme.colors.outline }]}>
                                {existing && <MaterialCommunityIcons name="check" size={14} color="#fff" />}
                              </View>
                              <View style={{ flex: 1 }}>
                                <Text style={{ fontSize: 14, fontWeight: '600', color: theme.colors.onSurface }} numberOfLines={1}>{item.name}</Text>
                                {item.description ? <Text style={{ fontSize: 12, color: theme.colors.onSurfaceVariant, marginTop: 1 }} numberOfLines={1}>{item.description}</Text> : null}
                              </View>
                              <Text style={{ fontSize: 13, fontWeight: '600', color: '#2e6155' }}>
                                ₪{Number(item.unitPrice || 0).toLocaleString()}
                              </Text>
                            </View>
                            {existing && (
                              <View style={[styles.catalogQtyRow, { flexDirection }]}>
                                <Text style={{ fontSize: 12, color: theme.colors.onSurfaceVariant }}>{lang === 'he' ? 'כמות:' : 'Qty:'}</Text>
                                <View style={styles.catalogQtyControls}>
                                  <Pressable
                                    onPress={() => setForm((prev) => ({ ...prev, interestedProducts: products.map((p: any) => p.productId === item.id ? { ...p, quantity: Math.max(1, (p.quantity || 1) - 1) } : p) }))}
                                    style={[styles.catalogQtyBtn, { backgroundColor: theme.dark ? 'rgba(255,255,255,0.1)' : '#e5e7eb' }]}
                                  >
                                    <Text style={{ fontSize: 16, fontWeight: '700', color: theme.colors.onSurface }}>−</Text>
                                  </Pressable>
                                  <Text style={{ fontSize: 14, fontWeight: '600', color: theme.colors.onSurface, minWidth: 24, textAlign: 'center' }}>{existing.quantity || 1}</Text>
                                  <Pressable
                                    onPress={() => setForm((prev) => ({ ...prev, interestedProducts: products.map((p: any) => p.productId === item.id ? { ...p, quantity: (p.quantity || 1) + 1 } : p) }))}
                                    style={[styles.catalogQtyBtn, { backgroundColor: theme.dark ? 'rgba(255,255,255,0.1)' : '#e5e7eb' }]}
                                  >
                                    <Text style={{ fontSize: 16, fontWeight: '700', color: theme.colors.onSurface }}>+</Text>
                                  </Pressable>
                                </View>
                              </View>
                            )}
                          </Pressable>
                        );
                      })}
                  </View>}
                  {!catalogCollapsed && (form.interestedProducts || []).length > 0 && (
                    <View style={[styles.catalogSummary, { backgroundColor: theme.dark ? 'rgba(46,97,85,0.15)' : '#ecfdf5' }]}>
                      <Text style={{ fontSize: 13, color: '#2e6155', fontWeight: '600' }}>
                        {lang === 'he' ? 'נבחרו' : 'Selected'}: {(form.interestedProducts || []).length} {lang === 'he' ? 'פריטים' : 'items'} | {lang === 'he' ? 'שווי' : 'Value'}: ₪{(form.interestedProducts || []).reduce((s: number, p: any) => s + (p.unitPrice || 0) * (p.quantity || 1), 0).toLocaleString()}
                      </Text>
                    </View>
                  )}
                </View>
              )}
    </>
  );

  // Source options = built-in list + the org's custom sources + the lead's current value (if it is neither).
  const sourceChoices: { value: string; label: string; custom: boolean }[] = (() => {
    const out: { value: string; label: string; custom: boolean }[] = LEAD_SOURCES.map((v) => ({ value: v, label: v, custom: false }));
    customSources.forEach((cs) => {
      if (!cs?.value || out.some((o) => o.value.toLowerCase() === String(cs.value).toLowerCase())) return;
      out.push({ value: cs.value, label: (lang === 'he' ? (cs.labelHe || cs.label) : (cs.labelEn || cs.label)) || cs.value, custom: true });
    });
    const cur = String(form.source || '').trim();
    if (cur && !out.some((o) => o.value.toLowerCase() === cur.toLowerCase())) out.push({ value: cur, label: cur, custom: true });
    return out;
  })();

  const closeAddSource = () => { setAddingSource(false); setNewSourceText(''); };

  // Only this lead: just set the value on the lead (free text, saved with the lead).
  const addSourceForThisLead = () => {
    const v = newSourceText.trim();
    if (!v) return;
    setForm((prev) => ({ ...prev, source: v }));
    closeAddSource();
  };

  // Whole organization: store it in the org's custom sources (available to every lead / user), then select it.
  const addSourceForOrg = async () => {
    const v = newSourceText.trim();
    if (!v || !organization) return;
    setSavingSource(true);
    try {
      const updated = await leadsApi.addCustomSource(organization, v);
      setCustomSources(updated);
      setForm((prev) => ({ ...prev, source: v }));
      closeAddSource();
    } catch (err: any) {
      toast(t('common.error'), err?.message || (lang === 'he' ? 'הוספת המקור נכשלה' : 'Could not add the source'));
    } finally {
      setSavingSource(false);
    }
  };

  const fmSource = (
    <>
              <View style={[styles.formSectionCard, { backgroundColor: theme.colors.surface }]}>
                <View style={[styles.formSectionHeader, { flexDirection }]}>
                  <View style={styles.formSectionAccent} />
                  <MaterialCommunityIcons name="source-branch" size={18} color="#2e6155" />
                  <Text variant="titleSmall" style={styles.formSectionTitle}>{t('leads.source')}</Text>
                </View>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={[styles.formStageRow, { flexDirection }]}
              >
                {sourceChoices.map((src) => {
                  const isSelected = (form.source || '').toLowerCase() === src.value.toLowerCase();
                  return (
                    <Chip
                      key={src.value}
                      selected={isSelected}
                      onPress={() => setForm((prev) => ({ ...prev, source: isSelected ? '' : src.value }))}
                      compact
                      style={[
                        styles.formStageChip,
                        isSelected
                          ? { backgroundColor: withAlpha(theme.colors.primary, 0.145), borderColor: theme.colors.primary, borderWidth: 1 }
                          : { backgroundColor: theme.colors.surfaceVariant },
                      ]}
                      textStyle={{
                        fontSize: 12,
                        color: isSelected ? theme.colors.primary : theme.colors.onSurfaceVariant,
                        fontWeight: isSelected ? '600' : '400',
                      }}
                    >
                      {src.label}
                    </Chip>
                  );
                })}
                <Chip
                  icon="plus"
                  compact
                  onPress={() => setAddingSource((v) => !v)}
                  style={[styles.formStageChip, { backgroundColor: withAlpha('#2e6155', 0.1) }]}
                  textStyle={{ fontSize: 12, color: '#2e6155', fontWeight: '600' }}
                >
                  {lang === 'he' ? 'הוספת מקור' : 'Add source'}
                </Chip>
              </ScrollView>

              {addingSource ? (
                <View style={{ marginTop: 12 }}>
                  <TextInput
                    value={newSourceText}
                    onChangeText={setNewSourceText}
                    placeholder={lang === 'he' ? 'שם המקור החדש' : 'New source name'}
                    placeholderTextColor={theme.colors.onSurfaceVariant}
                    autoFocus
                    style={[styles.catalogSearchInput, { backgroundColor: theme.dark ? 'rgba(255,255,255,0.06)' : '#f3f4f6', color: theme.colors.onSurface, borderColor: theme.colors.outline, textAlign }]}
                  />
                  <View style={{ flexDirection, gap: 8, marginTop: 8 }}>
                    <Button
                      mode="contained"
                      compact
                      onPress={addSourceForOrg}
                      loading={savingSource}
                      disabled={!newSourceText.trim() || savingSource}
                      buttonColor="#2e6155"
                      textColor="#FFFFFF"
                      style={{ flex: 1 }}
                    >
                      {lang === 'he' ? 'לכל הארגון' : 'For the whole org'}
                    </Button>
                    <Button
                      mode="outlined"
                      compact
                      onPress={addSourceForThisLead}
                      disabled={!newSourceText.trim() || savingSource}
                      style={{ flex: 1 }}
                    >
                      {lang === 'he' ? 'רק לליד הזה' : 'Only this lead'}
                    </Button>
                  </View>
                  <Pressable onPress={closeAddSource} style={{ alignSelf: 'center', paddingVertical: 8 }}>
                    <Text style={{ color: theme.colors.onSurfaceVariant, fontSize: 12 }}>{lang === 'he' ? 'ביטול' : 'Cancel'}</Text>
                  </Pressable>
                </View>
              ) : null}
              </View>
    </>
  );

  const fmChannel = (
    <>
              <View style={[styles.formSectionCard, { backgroundColor: theme.colors.surface }]}>
                <View style={[styles.formSectionHeader, { flexDirection }]}>
                  <View style={styles.formSectionAccent} />
                  <MaterialCommunityIcons name="swap-horizontal" size={18} color="#2e6155" />
                  <Text variant="titleSmall" style={styles.formSectionTitle}>{t('leads.channel')}</Text>
                </View>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={[styles.formStageRow, { flexDirection }]}
              >
                {LEAD_CHANNELS.map((ch) => {
                  const isSelected = form.medium === ch;
                  return (
                    <Chip
                      key={ch}
                      selected={isSelected}
                      onPress={() => setForm((prev) => ({ ...prev, medium: isSelected ? '' : ch }))}
                      compact
                      style={[
                        styles.formStageChip,
                        isSelected
                          ? { backgroundColor: '#9C27B025', borderColor: '#9C27B0', borderWidth: 1 }
                          : { backgroundColor: theme.colors.surfaceVariant },
                      ]}
                      textStyle={{
                        fontSize: 12,
                        color: isSelected ? '#9C27B0' : theme.colors.onSurfaceVariant,
                        fontWeight: isSelected ? '600' : '400',
                      }}
                    >
                      {CHANNEL_LABELS[ch] || ch}
                    </Chip>
                  );
                })}
              </ScrollView>
              </View>
    </>
  );

  const fmStatus = (
    <>
              <View style={[styles.formSectionCard, { backgroundColor: theme.colors.surface }]}>
                <View style={[styles.formSectionHeader, { flexDirection }]}>
                  <View style={styles.formSectionAccent} />
                  <MaterialCommunityIcons name="flag-outline" size={18} color="#2e6155" />
                  <Text variant="titleSmall" style={styles.formSectionTitle}>{t('leads.status')}</Text>
                </View>
              <Text
                variant="labelMedium"
                style={{ color: theme.colors.onSurfaceVariant, marginBottom: 6, textAlign }}
              >
                {t('leads.status')}
              </Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={[styles.formStageRow, { flexDirection }]}
              >
                {LEAD_STATUSES.map((st) => {
                  const isSelected = (form.status || 'Active') === st;
                  return (
                    <Chip
                      key={st}
                      selected={isSelected}
                      onPress={() => setForm((prev) => ({ ...prev, status: st }))}
                      compact
                      style={[
                        styles.formStageChip,
                        isSelected
                          ? { backgroundColor: withAlpha(theme.colors.tertiary || '#FF9800', 0.145), borderColor: theme.colors.tertiary || '#FF9800', borderWidth: 1 }
                          : { backgroundColor: theme.colors.surfaceVariant },
                      ]}
                      textStyle={{
                        fontSize: 12,
                        color: isSelected ? (theme.colors.tertiary || '#FF9800') : theme.colors.onSurfaceVariant,
                        fontWeight: isSelected ? '600' : '400',
                      }}
                    >
                      {st}
                    </Chip>
                  );
                })}
              </ScrollView>

              <Text
                variant="labelMedium"
                style={{ color: theme.colors.onSurfaceVariant, marginBottom: 6, textAlign }}
              >
                {t('tasks.priority')}
              </Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={[styles.formStageRow, { flexDirection }]}
              >
                {(['low', 'medium', 'high'] as const).map((p) => {
                  const isSelected = form.priority === p;
                  return (
                    <Chip
                      key={p}
                      selected={isSelected}
                      onPress={() => updateField('priority', p)}
                      compact
                      style={[
                        styles.formStageChip,
                        isSelected
                          ? { backgroundColor: withAlpha(theme.colors.primary, 0.145), borderColor: theme.colors.primary, borderWidth: 1 }
                          : { backgroundColor: theme.colors.surfaceVariant },
                      ]}
                      textStyle={{
                        fontSize: 12,
                        color: isSelected ? theme.colors.primary : theme.colors.onSurfaceVariant,
                        fontWeight: isSelected ? '600' : '400',
                      }}
                    >
                      {t(`tasks.${p}`)}
                    </Chip>
                  );
                })}
              </ScrollView>
              </View>
    </>
  );

  const fmDates = (
    <>
              <View style={[styles.formSectionCard, { backgroundColor: theme.colors.surface }]}>
                <View style={[styles.formSectionHeader, { flexDirection }]}>
                  <View style={styles.formSectionAccent} />
                  <MaterialCommunityIcons name="calendar-range" size={18} color="#2e6155" />
                  <Text variant="titleSmall" style={styles.formSectionTitle}>{t('leads.expectedClose')}</Text>
                </View>
              <FormField
                label={t('leads.expectedClose')}
                value={form.expectedCloseDate ?? ''}
                onChangeText={(v) => updateField('expectedCloseDate', v)}
                theme={theme}
                textAlign={textAlign}
                writingDirection={writingDirection}
                placeholder="DD/MM/YYYY"
              />
              <FormField
                label={t('leads.nextFollowUp', 'Next Follow-Up')}
                value={form.nextFollowUp ?? ''}
                onChangeText={(v) => updateField('nextFollowUp', v)}
                theme={theme}
                textAlign={textAlign}
                writingDirection={writingDirection}
                placeholder="YYYY-MM-DD"
              />
              </View>
    </>
  );

  const fmAdditional = (
    <>
              <View style={[styles.formSectionCard, { backgroundColor: theme.colors.surface }]}>
                <View style={[styles.formSectionHeader, { flexDirection }]}>
                  <View style={styles.formSectionAccent} />
                  <MaterialCommunityIcons name="text-box-multiple-outline" size={18} color="#2e6155" />
                  <Text variant="titleSmall" style={styles.formSectionTitle}>{t('leads.description')}</Text>
                </View>
              <FormField
                label={t('leads.description')}
                value={form.description ?? ''}
                onChangeText={(v) => updateField('description', v)}
                theme={theme}
                textAlign={textAlign}
                writingDirection={writingDirection}
                multiline
              />
              {/* Owner - user picker */}
              <Pressable
                onPress={() => {
                  setOwnerPickerExpanded((v) => !v);
                  if (orgUsers.length === 0 && !orgUsersLoading) {
                    setOrgUsersLoading(true);
                    usersApi.getAll(organization).then((u) => setOrgUsers(u)).catch(() => {}).finally(() => setOrgUsersLoading(false));
                  }
                }}
                style={{
                  borderWidth: 1,
                  borderRadius: 4,
                  borderColor: ownerPickerExpanded ? theme.colors.primary : theme.colors.outline,
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                  backgroundColor: theme.colors.surface,
                  marginBottom: 14,
                }}
              >
                <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant, marginBottom: 2 }}>
                  {t('leads.owner')}
                </Text>
                <View style={[{ flexDirection, alignItems: 'center', gap: 8 }]}>
                  <MaterialCommunityIcons name="account-tie" size={16} color={theme.colors.onSurfaceVariant} />
                  <Text variant="bodyMedium" style={{ flex: 1, color: form.ownerName ? theme.colors.onSurface : theme.colors.onSurfaceVariant, textAlign }}>
                    {orgUsersLoading ? t('common.loading') || 'טוען...' : (form.ownerName || form.ownerId || t('leads.selectOwner') || 'בחר בעל ליד')}
                  </Text>
                  <MaterialCommunityIcons name={ownerPickerExpanded ? 'chevron-up' : 'chevron-down'} size={18} color={theme.colors.onSurfaceVariant} />
                </View>
              </Pressable>
              {ownerPickerExpanded && (
                <View style={{ borderWidth: 1, borderColor: theme.colors.outline, borderRadius: 4, marginTop: -14, marginBottom: 14, overflow: 'hidden' }}>
                  <Pressable
                    style={[{ padding: 12, flexDirection, alignItems: 'center', gap: 8 }]}
                    onPress={() => { setForm((prev) => ({ ...prev, ownerId: '', ownerName: '' })); setOwnerPickerExpanded(false); }}
                  >
                    <MaterialCommunityIcons name="close" size={16} color={theme.colors.onSurfaceVariant} />
                    <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>{t('common.none') || 'ללא'}</Text>
                  </Pressable>
                  <Divider />
                  {orgUsers.map((u) => (
                    <Pressable
                      key={u.uID || u.userId || u.id}
                      style={[{ padding: 12, flexDirection, alignItems: 'center', gap: 8, backgroundColor: (u.uID || u.userId || u.id) === form.ownerId ? `${theme.colors.primary}15` : 'transparent' }]}
                      onPress={() => {
                        const newOwnerId = u.uID || u.userId || u.id || '';
                        setForm((prev) => {
                          // The new primary owner must not stay in the additional-owners list.
                          const ids = Array.isArray(prev.coOwnerIds) ? prev.coOwnerIds : [];
                          const names = Array.isArray(prev.coOwnerNames) ? prev.coOwnerNames : [];
                          const next: Partial<Lead> = { ...prev, ownerId: newOwnerId, ownerName: u.userName || u.fullname || u.name || '' };
                          if (ids.includes(newOwnerId)) {
                            next.coOwnerIds = ids.filter((cid) => cid !== newOwnerId);
                            next.coOwnerNames = names.filter((_, i) => ids[i] !== newOwnerId);
                          }
                          return next;
                        });
                        setOwnerPickerExpanded(false);
                      }}
                    >
                      <MaterialCommunityIcons name="account" size={16} color={(u.uID || u.userId || u.id) === form.ownerId ? theme.colors.primary : theme.colors.onSurfaceVariant} />
                      <Text variant="bodySmall" style={{ color: (u.uID || u.userId || u.id) === form.ownerId ? theme.colors.primary : theme.colors.onSurface, fontWeight: (u.uID || u.userId || u.id) === form.ownerId ? '700' : '400' }}>
                        {u.userName || u.fullname || u.name}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              )}
              {/* Co-owners - additional owners of the lead (see the lead even with "own" data visibility). */}
              <Pressable
                onPress={() => { setCoOwnerPickerExpanded((v) => !v); loadOrgUsers(); }}
                style={{
                  borderWidth: 1,
                  borderRadius: 4,
                  borderColor: coOwnerPickerExpanded ? theme.colors.primary : theme.colors.outline,
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                  backgroundColor: theme.colors.surface,
                  marginBottom: 14,
                }}
              >
                <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant, marginBottom: 2 }}>
                  {t('contacts.coOwners', 'בעלים משותפים')}
                </Text>
                <View style={[{ flexDirection, alignItems: 'center', gap: 8 }]}>
                  <MaterialCommunityIcons name="account-multiple" size={16} color={theme.colors.onSurfaceVariant} />
                  <Text variant="bodyMedium" style={{ flex: 1, color: coOwnerIdList.length ? theme.colors.onSurface : theme.colors.onSurfaceVariant, textAlign }}>
                    {orgUsersLoading
                      ? (t('common.loading') || 'טוען...')
                      : (coOwnerIdList.length
                        ? coOwnerIdList.map((cid, i) => coOwnerNameList[i] || orgUsers.find((u) => (u.uID || u.userId || u.id) === cid)?.userName || cid).join(', ')
                        : t('contacts.selectCoOwners', 'בחר בעלים משותפים'))}
                  </Text>
                  <MaterialCommunityIcons name={coOwnerPickerExpanded ? 'chevron-up' : 'chevron-down'} size={18} color={theme.colors.onSurfaceVariant} />
                </View>
              </Pressable>
              {coOwnerPickerExpanded && (
                <View style={{ borderWidth: 1, borderColor: theme.colors.outline, borderRadius: 4, marginTop: -14, marginBottom: 14, overflow: 'hidden' }}>
                  {orgUsers
                    .filter((u) => (u.uID || u.userId || u.id || '') !== form.ownerId)
                    .map((u) => {
                      const uid = u.uID || u.userId || u.id || '';
                      const uname = u.userName || u.fullname || u.name || '';
                      const selected = coOwnerIdList.includes(uid);
                      return (
                        <Pressable
                          key={uid}
                          style={[{ padding: 12, flexDirection, alignItems: 'center', gap: 8, backgroundColor: selected ? `${theme.colors.primary}15` : 'transparent' }]}
                          onPress={() => toggleCoOwner(uid, uname)}
                        >
                          <MaterialCommunityIcons
                            name={selected ? 'checkbox-marked' : 'checkbox-blank-outline'}
                            size={18}
                            color={selected ? theme.colors.primary : theme.colors.onSurfaceVariant}
                          />
                          <Text variant="bodySmall" style={{ color: selected ? theme.colors.primary : theme.colors.onSurface, fontWeight: selected ? '700' : '400' }}>
                            {uname}
                          </Text>
                        </Pressable>
                      );
                    })}
                </View>
              )}

              </View>
    </>
  );

  const fmNotesTags = (
    <>
              <View style={[styles.formSectionCard, { backgroundColor: theme.colors.surface }]}>
                <View style={[styles.formSectionHeader, { flexDirection }]}>
                  <View style={styles.formSectionAccent} />
                  <MaterialCommunityIcons name="note-text-outline" size={18} color="#2e6155" />
                  <Text variant="titleSmall" style={styles.formSectionTitle}>{t('quotes.notes')}</Text>
                </View>
              <FormField
                label={t('quotes.notes')}
                value={form.notes ?? ''}
                onChangeText={(v) => updateField('notes', v)}
                theme={theme}
                textAlign={textAlign}
                writingDirection={writingDirection}
                multiline
              />
              <FormField
                label={t('leads.tags', 'Tags')}
                value={Array.isArray(form.tags) ? form.tags.join(', ') : ''}
                onChangeText={(v) => {
                  setForm((prev) => ({
                    ...prev,
                    tags: v.split(',').map((s) => s.trim()).filter(Boolean),
                  }));
                }}
                theme={theme}
                textAlign={textAlign}
                writingDirection={writingDirection}
                placeholder={t('leads.tagsPlaceholder', 'tag1, tag2, tag3')}
              />
              </View>
    </>
  );

  const fmCustom = (
    <>
              {leadFormSections.length > 0 && (
                <View style={[styles.formSectionCard, { backgroundColor: theme.colors.surface }]}>
                  <DynamicFieldsSectionForm
                    sections={leadFormSections}
                    values={form as Record<string, any>}
                    onChange={(k, v) => updateField(k, v)}
                    lang={lang}
                    formLayout={leadFormLayout}
                    theme={theme}
                    textAlign={textAlign}
                    writingDirection={writingDirection}
                    flexDirection={flexDirection}
                  />
                </View>
              )}
    </>
  );

  const fmScoring = (
    <>
              <View style={[styles.formSectionCard, { backgroundColor: theme.colors.surface }]}>
                <View style={[styles.formSectionHeader, { flexDirection }]}>
                  <View style={styles.formSectionAccent} />
                  <MaterialCommunityIcons name="star-outline" size={18} color="#2e6155" />
                  <Text variant="titleSmall" style={styles.formSectionTitle}>{t('leads.score', 'Score')}</Text>
                </View>
              <Text
                variant="labelMedium"
                style={{ color: theme.colors.onSurfaceVariant, marginBottom: 6, textAlign }}
              >
                {t('leads.score', 'Score')}
              </Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={[styles.formStageRow, { flexDirection }]}
              >
                {[1, 2, 3, 4, 5].map((star) => {
                  const isSelected = (form.score || 0) >= star;
                  return (
                    <Pressable
                      key={star}
                      onPress={() => setForm((prev) => ({ ...prev, score: prev.score === star ? 0 : star }))}
                      style={{ padding: 4 }}
                    >
                      <MaterialCommunityIcons
                        name={isSelected ? 'star' : 'star-outline'}
                        size={32}
                        color={isSelected ? '#FFC107' : theme.colors.onSurfaceVariant}
                      />
                    </Pressable>
                  );
                })}
              </ScrollView>

              {isLostStage ? (
                <>
                  <Text
                    variant="labelMedium"
                    style={{ color: theme.colors.onSurfaceVariant, marginBottom: 6, textAlign }}
                  >
                    {t('leads.lostReason', 'Lost Reason')}
                  </Text>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={[styles.formStageRow, { flexDirection }]}
                  >
                    {LOST_REASONS.map((reason) => {
                      const isSelected = form.lostReason === reason;
                      return (
                        <Chip
                          key={reason}
                          selected={isSelected}
                          onPress={() => setForm((prev) => ({ ...prev, lostReason: isSelected ? '' : reason }))}
                          compact
                          style={[
                            styles.formStageChip,
                            isSelected
                              ? { backgroundColor: withAlpha(theme.colors.error, 0.145), borderColor: theme.colors.error, borderWidth: 1 }
                              : { backgroundColor: theme.colors.surfaceVariant },
                          ]}
                          textStyle={{
                            fontSize: 12,
                            color: isSelected ? theme.colors.error : theme.colors.onSurfaceVariant,
                            fontWeight: isSelected ? '600' : '400',
                          }}
                        >
                          {reason.replace(/_/g, ' ')}
                        </Chip>
                      );
                    })}
                  </ScrollView>
                </>
              ) : null}
              </View>
    </>
  );

  // Everyday fields stay on screen (title, value, source, owner, description, custom fields, products).
  // Everything rarely touched hides behind ONE collapsed "More options" row. For an existing lead the
  // contact picker lives there too (the contact card above already links to it).
  const moreSummary = lang === 'he'
    ? 'סטטוס, עדיפות, דירוג, ערוץ, הערות, תגיות, תאריכים, פולואפ'
    : 'Status, priority, score, channel, notes, tags, dates, follow-up';
  const fmMoreBlock = (
    <>
      <Pressable
        onPress={() => setMoreOpen((v) => !v)}
        style={[
          { alignItems: 'center', gap: 8, paddingVertical: 12, paddingHorizontal: 14, borderRadius: 14, marginBottom: 12, backgroundColor: theme.colors.surface },
          { flexDirection },
        ]}
      >
        <MaterialCommunityIcons name="tune-variant" size={18} color="#2e6155" />
        <View style={{ flex: 1 }}>
          <Text variant="titleSmall" style={{ color: theme.colors.onSurface, fontWeight: '600', textAlign }}>
            {lang === 'he' ? 'עוד אפשרויות' : 'More options'}
          </Text>
          {!moreOpen ? (
            <Text variant="labelSmall" numberOfLines={1} style={{ color: theme.colors.onSurfaceVariant, textAlign }}>
              {moreSummary}
            </Text>
          ) : null}
        </View>
        {form.followUpEnabled ? (
          <View style={{ backgroundColor: theme.dark ? '#303733' : '#dcfce7', borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2 }}>
            <Text style={{ fontSize: 12, color: '#166534', fontWeight: '700' }}>{lang === 'he' ? 'פולואפ פעיל' : 'Follow-up on'}</Text>
          </View>
        ) : null}
        <MaterialCommunityIcons name={moreOpen ? 'chevron-up' : 'chevron-down'} size={20} color={theme.colors.onSurfaceVariant} />
      </Pressable>
      {moreOpen ? (
        <>
          {!isNew ? fmContact : null}
          {fmStatus}
          {fmScoring}
          {fmChannel}
          {fmNotesTags}
          {fmDates}
          {fmFollowUp}
        </>
      ) : null}
    </>
  );

  return (
    <View style={[styles.screen, { backgroundColor: theme.colors.background }]}>
      <Stack.Screen options={{ headerShown: false }} />

      {/* Inline editing: the whole column (header + content + Save/Discard bar) sits in the KAV so the
          focused field and the sticky bar stay above the keyboard. */}
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
      {/* Header */}
      <View
        style={[
          styles.header,
          {
            backgroundColor: theme.custom.headerBackground,
            paddingTop: insets.top + 4,
            flexDirection: rtlRow(isRTL),
          },
        ]}
      >
        <IconButton
          icon={isRTL ? 'arrow-right' : 'arrow-left'}
          iconColor={theme.custom.headerText}
          size={24}
          onPress={goBack}
        />
        <Text style={styles.headerTitle} numberOfLines={1}>
          {isNew ? t('leads.addLead') : lead?.title ?? ''}
        </Text>
        {!isNew ? (
          <Menu
            visible={menuVisible}
            onDismiss={() => setMenuVisible(false)}
            anchor={
              <IconButton accessibilityLabel="dots vertical"
                icon="dots-vertical"
                iconColor={theme.custom.headerText}
                size={24}
                onPress={() => setMenuVisible(true)}
              />
            }
            contentStyle={{ backgroundColor: theme.colors.surface }}
          >
            <Menu.Item
              leadingIcon="delete-outline"
              onPress={handleDelete}
              title={t('common.delete')}
              titleStyle={{ color: theme.colors.error }}
            />
          </Menu>
        ) : (
          <View style={{ width: 48 }} />
        )}
      </View>

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* Just created: stay on the saved lead and offer the likely next step (no auto bounce back) */}
        {!isNew && lead && savedParam === '1' && !savedBarDismissed ? (
          <View style={{ flexDirection, alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: 12, marginBottom: 8, borderRadius: 12, backgroundColor: theme.dark ? '#343836' : '#ECFDF5', borderWidth: 1, borderColor: dyn('line', '#A7F3D0') }}>
            <Text variant="titleSmall" style={{ color: '#065F46', fontWeight: '700', flex: 1, textAlign }}>
              {lang === 'he' ? '✓ הליד נשמר. מה עכשיו?' : '✓ Lead saved. What now?'}
            </Text>
            {enableQuoteFromLeadForm ? (
              <Button mode="contained" compact onPress={openQuoteFromLead}>
                {lang === 'he' ? 'צור הצעת מחיר' : 'Create quote'}
              </Button>
            ) : null}
            <Button mode="outlined" compact onPress={goBack}>
              {lang === 'he' ? 'חזרה' : 'Back'}
            </Button>
            <Pressable onPress={() => setSavedBarDismissed(true)} hitSlop={10}>
              <MaterialCommunityIcons name="close" size={18} color="#065F46" />
            </Pressable>
          </View>
        ) : null}

        {/* Stage indicator */}
        {!isNew && lead ? (
          <Pressable
            onPress={() => setStagePickerVisible(true)}
            style={[styles.stageBanner, { backgroundColor: withAlpha(stageColor, 0.082) }]}
          >
            <View style={[styles.stageIndicator, { flexDirection }]}>
              <View style={[styles.stageDot, { backgroundColor: stageColor }]} />
              <Text variant="titleMedium" style={{ color: stageColor, fontWeight: '700', flex: 1 }}>
                {resolveStageName(lead.stageName || lead.stage)}
              </Text>
              <MaterialCommunityIcons
                name="chevron-down"
                size={20}
                color={stageColor}
              />
            </View>
            {/* Stage progress */}
            <View style={styles.stageProgress}>
              {stageKeys.map((stage, idx) => {
                const currentIdx = Math.max(0, stageKeys.indexOf(lead.stageName || lead.stage || 'New'));
                const isActive = idx <= currentIdx;
                return (
                  <View
                    key={stage}
                    style={[
                      styles.stageProgressDot,
                      {
                        backgroundColor: isActive
                          ? stageColor
                          : theme.colors.outlineVariant,
                        flex: 1,
                      },
                    ]}
                  />
                );
              })}
            </View>
          </Pressable>
        ) : null}

        {/* Action buttons */}
        {!isNew ? (
          <ActionBar>
            <ActionButton
              icon="phone"
              label={t('contacts.makeCall')}
              color={theme.colors.primary}
              bg={theme.colors.primaryContainer}
              onPress={handleCall}
            />
            <ActionButton
              icon="whatsapp"
              label={t('contacts.messageShort', 'הודעה')}
              color="#25D366"
              bg="#E8F5E9"
              onPress={handleMessage}
            />
            <ActionButton
              icon="clipboard-check-outline"
              label={t('tasks.taskShort', 'משימה')}
              color="#FF9800"
              bg="#FFF3E0"
              onPress={openAddTask}
            />
            <ActionButton
              icon="note-plus-outline"
              label={t('phoneCalls.noteShort', 'הערה')}
              color="#9C27B0"
              bg="#F3E5F5"
              onPress={() => setNoteModalVisible(true)}
            />
            {enableQuoteFromLeadForm && (
              <ActionButton
                icon="file-document-outline"
                label={t('quotes.quoteShort', 'הצעה')}
                color="#2196F3"
                bg="#E3F2FD"
                onPress={openQuoteFromLead}
              />
            )}
            {enableQuoteFromLeadForm && linkedQuotes.length > 0 && (
              <ActionButton
                icon="file-document-check-outline"
                label={lang === 'he'
                  ? (linkedQuotes.length > 1 ? `להצעה (${linkedQuotes.length})` : 'עבור להצעה')
                  : (linkedQuotes.length > 1 ? `Quote (${linkedQuotes.length})` : 'Go to quote')}
                color="#2e6155"
                bg="#E8F5E9"
                onPress={() => router.push({ pathname: '/(tabs)/leads/quote/[id]', params: { id: String(linkedQuotes[0].id || linkedQuotes[0].quoteId) } })}
              />
            )}
            {clearingEnabled ? (
              <ActionButton
                icon="credit-card-outline"
                label={t('payments.charge', 'סליקה')}
                color="#2e6155"
                bg="#E8F5E9"
                onPress={handleOpenPayment}
              />
            ) : null}
          </ActionBar>
        ) : null}

        {/* Customers module: "convert to customer", or the customer this lead already belongs to */}
        {!isNew && lead ? (
          <CustomerLinkCard
            kind="lead"
            recordKey={lead.id}
            customerId={(lead as any).customerId}
            customerName={(lead as any).customerEntityName}
            onConverted={(c) =>
              useLeadStore.setState((s) => ({
                leads: s.leads.map((l) => (l.id === lead.id ? ({ ...l, customerId: c.id, customerEntityName: c.name } as typeof l) : l)),
              }))
            }
          />
        ) : null}

        {/* Contact link */}
        {lead?.contactName ? (
          <Pressable onPress={handleViewContact}>
            <Surface style={[styles.card, { backgroundColor: theme.colors.surface }]} elevation={1}>
              <View style={[styles.contactLink, { flexDirection }]}>
                <Avatar.Text
                  size={40}
                  label={getInitials(lead.contactName)}
                  style={{ backgroundColor: theme.colors.primaryContainer }}
                  labelStyle={{ color: theme.colors.primary, fontWeight: '700' }}
                />
                <View style={styles.contactLinkText}>
                  <Text variant="labelMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                    {t('leads.contact')}
                  </Text>
                  <Text variant="titleSmall" style={{ color: theme.colors.onSurface, fontWeight: '600' }}>
                    {lead.contactName}
                  </Text>
                </View>
                <MaterialCommunityIcons
                  name={isRTL ? 'chevron-left' : 'chevron-right'}
                  size={20}
                  color={theme.colors.onSurfaceVariant}
                  style={{ opacity: 0.5 }}
                />
              </View>
            </Surface>
          </Pressable>
        ) : null}

        {/* Inline lead form — existing leads are edited in place (no Edit button). Changes are kept in
            `form` and persisted through the sticky Save / Discard bar below. */}
        {!isNew && lead ? (
          <View style={{ paddingHorizontal: 16 }}>
            {/* Order: contact (above) -> products -> source -> title/value -> the rest. The title is already shown
                in the screen header and is rarely edited, so it sits with the value instead of leading the form. */}
            {fmCatalog}
            {fmSource}
            {fmDetails}
            {fmAdditional}
            {fmCustom}
            {fmMoreBlock}
          </View>
        ) : null}

        {lead ? (
          <ExtraFieldsSectionView
            data={lead as Record<string, any>}
            lang={lang}
            excludeKeys={[
              'value', 'currency', 'source', 'medium', 'status',
              'expectedCloseDate', 'nextFollowUp', 'owner', 'ownerName',
              'jobTitle', 'tags', 'score', 'lostReason', 'description',
              'title', 'name', 'contactName', 'contactPhone', 'phoneNumber',
              'contactEmail', 'email', 'phone',
              'notes', 'companyName', 'priority', 'interestedProducts', 'relatedContacts',
              ...getSectionFieldKeys(leadFormSections),
            ]}
            title={lang === 'he' ? 'הגדרות מתקדמות (UTM ומעקב)' : 'Advanced (UTM & tracking)'}
          />
        ) : null}

        {/* Tasks — dedicated section (mirrors the web lead view) */}
        {!isNew ? (
          <LeadTasksSection
            theme={theme}
            t={t}
            isRTL={isRTL}
            flexDirection={flexDirection}
            tasks={leadTasks}
            loading={leadTasksLoading}
            onOpenTask={openTaskFromTimeline}
            onCompleteTask={completeTaskFromTimeline}
            onAddTask={openAddTask}
          />
        ) : null}

        {/* Timeline */}
        {!isNew ? (
          <Surface style={[styles.card, { backgroundColor: theme.colors.surface }]} elevation={1}>
            <Text
              variant="titleSmall"
              style={{ color: theme.colors.onSurface, fontWeight: '600', marginBottom: 12 }}
            >
              {t('contacts.timeline')}
            </Text>
            <TimelineSection theme={theme} t={t} lang={lang} isRTL={isRTL} flexDirection={flexDirection} events={timelineEvents} loading={timelineLoading} onOpenTask={openTaskFromTimeline} onCompleteTask={completeTaskFromTimeline} />
          </Surface>
        ) : null}

        <View style={{ height: isDirty ? 110 : 40 }} />
      </ScrollView>

      {/* Sticky Save / Discard bar — only while the inline form has unsaved changes */}
      {isDirty ? (
        <View
          style={{
            flexDirection,
            alignItems: 'center',
            gap: 12,
            paddingHorizontal: 16,
            paddingTop: 10,
            paddingBottom: Math.max(insets.bottom, 8) + 4,
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: theme.colors.outline,
            backgroundColor: theme.colors.surface,
            elevation: 8,
            shadowColor: '#000',
            shadowOffset: { width: 0, height: -2 },
            shadowOpacity: 0.08,
            shadowRadius: 6,
          }}
        >
          <Button
            mode="outlined"
            onPress={handleDiscard}
            disabled={saving}
            style={{ flex: 1 }}
            textColor={theme.colors.onSurface}
          >
            {lang === 'he' ? 'בטל שינויים' : 'Discard'}
          </Button>
          <Button
            mode="contained"
            onPress={() => { Keyboard.dismiss(); handleSaveAndLeave(); }}
            loading={saving}
            disabled={saving}
            style={{ flex: 1, backgroundColor: '#2e6155' }}
            textColor="#FFFFFF"
          >
            {t('common.save')}
          </Button>
        </View>
      ) : null}
      </KeyboardAvoidingView>

      {/* Stage picker modal */}
      <Modal
        visible={stagePickerVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setStagePickerVisible(false)}
        >
          <Pressable
            style={styles.stagePickerOverlay}
            onPress={() => setStagePickerVisible(false)}
          >
            <Pressable
              onPress={(e) => e.stopPropagation()}
              style={[
                styles.stagePickerSheet,
                { backgroundColor: theme.colors.surface, paddingBottom: insets.bottom + 16 },
              ]}
            >
              <Text
                variant="titleMedium"
                style={{ color: theme.colors.onSurface, fontWeight: '700', marginBottom: 12 }}
              >
                {t('leads.moveStage')}
              </Text>
              {stageKeys.map((stage) => {
                const color = stageColorMap[stage] ?? theme.colors.primary;
                const isActive = (lead?.stage === stage) || (lead?.stageName === stage);
                return (
                  <Pressable
                    key={stage}
                    onPress={() => handleStageChange(stage)}
                    style={[
                      styles.stagePickerItem,
                      isActive && { backgroundColor: withAlpha(color, 0.082) },
                      { flexDirection },
                    ]}
                  >
                    <View
                      style={[styles.stagePickerDot, { backgroundColor: color }]}
                    />
                    <Text
                      variant="bodyLarge"
                      style={{
                        color: isActive ? color : theme.colors.onSurface,
                        fontWeight: isActive ? '700' : '400',
                        flex: 1,
                      }}
                    >
                      {t(STAGE_I18N[stage] ?? stage)}
                    </Text>
                    {isActive ? (
                      <MaterialCommunityIcons name="check" size={20} color={color} />
                    ) : null}
                  </Pressable>
                );
              })}
            </Pressable>
          </Pressable>
      </Modal>

      {/* Create modal — only for brand-new leads (id === 'new'). Existing leads are edited inline. */}
      {isNew ? (
      <Modal
        visible
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={goBack}
      >
          <KeyboardAvoidingView
            behavior="padding"
            style={[styles.modalContainer, { backgroundColor: theme.colors.background, paddingTop: insets.top }]}
          >
            <View style={[styles.modalHeader, { borderBottomColor: theme.colors.outline, flexDirection }]}>
              <IconButton icon="close" iconColor={theme.colors.onSurfaceVariant} size={22} onPress={goBack} style={{ margin: 0 }}  accessibilityLabel="close"/>
              <Text variant="titleMedium" style={{ color: theme.colors.onSurface, fontWeight: '700', flex: 1, textAlign }}>
                {t('leads.addLead')}
              </Text>
              <View style={{ width: 40 }} />
            </View>

            <ScrollView
              contentContainerStyle={styles.formScrollContent}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              {fmContact}
              {/* Products/services right under the contact (renders only when the org shows the catalog), like the existing-lead screen. */}
              {fmCatalog}
              {fmDetails}
              {fmSource}
              {fmAdditional}
              {fmCustom}
              {fmMoreBlock}
              <View style={{ height: 100 }} />
            </ScrollView>

            {/* ── Sticky Footer ── */}
            <View style={[styles.stickyFooter, { paddingBottom: insets.bottom + 12, borderTopColor: theme.colors.outline, backgroundColor: theme.colors.surface }]}>
              <View style={{ flex: 1 }} />
              <Button
                mode="outlined"
                onPress={goBack}
                style={styles.footerBtn}
                textColor={theme.colors.onSurface}
              >
                {t('common.cancel')}
              </Button>
              <Button
                mode="contained"
                onPress={handleSave}
                loading={saving}
                disabled={saving}
                style={[styles.footerBtn, { backgroundColor: '#2e6155' }]}
                textColor="#FFFFFF"
              >
                {t('common.save')}
              </Button>
            </View>
          </KeyboardAvoidingView>

          {/* Contact picker — MUST be nested inside this edit Modal. A second RN <Modal> rendered as
              a sibling at the root won't present on top of an already-open pageSheet Modal (pressing
              "select contact" appeared to do nothing). Nesting it here makes it present correctly. */}
          {contactLookupEl}
      </Modal>
      ) : (
        // Existing lead: the contact picker lives at the screen root (no parent Modal to nest in).
        contactLookupEl
      )}

      {/* Add Task — shared lightweight sheet (one-tap, sensible defaults, no required fields) */}
      <AddTaskSheet
        visible={addTaskVisible}
        onDismiss={() => setAddTaskVisible(false)}
        onCreated={() => { fetchLeadTimeline().catch(() => {}); fetchLeadTasks().catch(() => {}); }}
        organization={organization || ''}
        user={user}
        relatedPhone={lead?.contactPhone || lead?.phoneNumber || ''}
        relatedTo={{
          type: 'lead',
          entityId: lead?.id || '',
          entityName: lead?.title ?? '',
        }}
        defaultTitle={lead?.contactName ? `${t('contacts.phoneCall')} - ${lead.contactName}` : undefined}
      />

      <Modal
        visible={noteModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setNoteModalVisible(false)}
      >
          <KeyboardAvoidingView
            behavior="padding"
            style={{ flex: 1 }}
          >
            <Pressable
              style={styles.stagePickerOverlay}
              onPress={() => { Keyboard.dismiss(); setNoteModalVisible(false); }}
            >
              <Pressable
                onPress={(e) => e.stopPropagation()}
                style={[
                  styles.stagePickerSheet,
                  { backgroundColor: theme.colors.surface, paddingBottom: Math.max(insets.bottom, 12) + 8 },
                ]}
              >
                <Text
                  variant="titleMedium"
                  style={{ color: theme.colors.onSurface, fontWeight: '700', marginBottom: 12 }}
                >
                  {t('phoneCalls.addNote')}
                </Text>
                <TextInput
                  value={noteText}
                  onChangeText={setNoteText}
                  placeholder={t('phoneCalls.noteHint', 'Write a note...')}
                  placeholderTextColor={theme.custom?.placeholder || '#999'}
                  multiline
                  autoFocus
                  style={[
                    styles.formInput,
                    {
                      backgroundColor: theme.custom?.inputBackground || theme.colors.surfaceVariant,
                      color: theme.colors.onSurface,
                      borderColor: theme.colors.outline,
                      textAlign,
                      writingDirection,
                      height: 120,
                      textAlignVertical: 'top',
                      marginBottom: 12,
                    },
                  ]}
                />
                <NoteAttachmentRow
                  attachment={noteAttachment}
                  onAttach={setNoteAttachment}
                  onRemove={() => setNoteAttachment(null)}
                  primaryColor={theme.colors.primary}
                />
                <View style={[styles.modalActions, { flexDirection }]}>
                  <Button
                    mode="outlined"
                    onPress={() => { Keyboard.dismiss(); setNoteModalVisible(false); setNoteText(''); setNoteAttachment(null); }}
                    style={styles.addTaskModalBtn}
                    textColor={theme.colors.onSurface}
                  >
                    {t('common.cancel')}
                  </Button>
                  <Button
                    mode="contained"
                    onPress={() => { Keyboard.dismiss(); handleAddNote(); }}
                    loading={addingNote}
                    disabled={(!noteText.trim() && !noteAttachment) || addingNote}
                    style={[styles.addTaskModalBtn, { backgroundColor: theme.colors.primary }]}
                    textColor="#FFFFFF"
                  >
                    {t('common.save')}
                  </Button>
                </View>
              </Pressable>
            </Pressable>
          </KeyboardAvoidingView>
      </Modal>

      {/* Payment — same form as the web; takes the lead's products as items */}
      <PaymentFormSheet
        visible={paymentModalVisible}
        onDismiss={() => setPaymentModalVisible(false)}
        user={user}
        entityType="lead"
        entityId={lead?.id}
        amount={lead?.value?.toString() || ''}
        description={lead?.title || ''}
        customerName={lead?.contactName || ''}
        customerPhone={lead?.contactPhone || lead?.phoneNumber || ''}
        customerEmail={(lead as any)?.email || (lead as any)?.contactEmail || ''}
        items={(((form as any)?.interestedProducts?.length ? (form as any).interestedProducts : (lead as any)?.interestedProducts) || []).map((pr: any) => ({
          name: pr.name || pr.productName || '',
          unitPrice: Number(pr.unitPrice ?? pr.price) || 0,
          quantity: Number(pr.quantity) || 1,
          sku: pr.sku || pr.productId || undefined,
        }))}
      />

      {/* Won Celebration Overlay */}
      <Modal
        visible={!!wonCelebration}
        transparent
        animationType="fade"
        onRequestClose={() => setWonCelebration(null)}
      >
        <Pressable style={celebStyles.overlay} onPress={() => setWonCelebration(null)}>
          <View style={celebStyles.card}>
            <Text style={celebStyles.trophy}>🏆</Text>
            <Text style={celebStyles.wonTitle}>Deal Won!</Text>
            <Text style={celebStyles.wonLeadName}>{wonCelebration?.title}</Text>
            {wonCelebration?.value ? (
              <Text style={celebStyles.wonValue}>
                {formatCurrency(Number(wonCelebration.value), (lead as any)?.currency || 'ILS')}
              </Text>
            ) : null}
            <Button mode="contained" onPress={() => setWonCelebration(null)} style={{ marginTop: 16 }}>
              {t('common.close', 'סגור')}
            </Button>
          </View>
        </Pressable>
      </Modal>

      {/* Auto-Quote Prompt */}
      <Modal
        visible={!!autoQuotePrompt}
        transparent
        animationType="slide"
        onRequestClose={() => setAutoQuotePrompt(null)}
      >
        <Pressable style={celebStyles.overlay} onPress={() => setAutoQuotePrompt(null)}>
          <Pressable style={celebStyles.quoteCard} onPress={() => {}}>
            <Text style={celebStyles.quoteEmoji}>📄</Text>
            <Text style={celebStyles.quoteTitle}>יצירת הצעת מחיר</Text>
            <Text style={celebStyles.quoteSubtitle}>
              {(autoQuotePrompt?.config?.quoteTitle || 'הצעת מחיר - {{leadTitle}}').replace('{{leadTitle}}', autoQuotePrompt?.lead?.title || '')}
            </Text>
            <View style={{ gap: 10, width: '100%', marginTop: 16 }}>
              <Button
                mode="contained"
                icon="send"
                loading={autoQuoteLoading}
                onPress={() => handleAutoQuoteAction('createAndSend')}
                buttonColor="#25d366"
                textColor="#fff"
              >
                צור ושלח ללקוח
              </Button>
              <Button
                mode="contained"
                icon="link-variant"
                loading={autoQuoteLoading}
                onPress={() => handleAutoQuoteAction('createAndNavigate')}
                buttonColor="#3b82f6"
                textColor="#fff"
              >
                צור ונווט להצעה
              </Button>
              <Button
                mode="outlined"
                loading={autoQuoteLoading}
                onPress={() => handleAutoQuoteAction('create')}
              >
                צור בלבד
              </Button>
              <Button
                mode="text"
                onPress={() => setAutoQuotePrompt(null)}
                textColor="#9ca3af"
              >
                ביטול
              </Button>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

function InfoRow({
  icon,
  label,
  value,
  theme,
  flexDirection,
  textAlign,
  valueStyle,
}: {
  icon: React.ComponentProps<typeof MaterialCommunityIcons>['name'];
  label: string;
  value: string;
  theme: any;
  flexDirection: 'row' | 'row-reverse';
  textAlign: 'left' | 'right';
  valueStyle?: any;
}) {
  return (
    <View style={[styles.infoRow, { flexDirection }]}>
      <MaterialCommunityIcons
        name={icon}
        size={20}
        color={theme.colors.onSurfaceVariant}
        style={{ marginEnd: 12 }}
      />
      <View style={styles.infoRowText}>
        <Text variant="labelMedium" style={{ color: theme.colors.onSurfaceVariant, textAlign }}>
          {label}
        </Text>
        <Text
          variant="bodyMedium"
          style={[{ color: theme.colors.onSurface, textAlign, fontWeight: '500' }, valueStyle]}
        >
          {value}
        </Text>
      </View>
    </View>
  );
}

function FormField({
  label,
  value,
  onChangeText,
  theme,
  textAlign,
  writingDirection,
  multiline,
  keyboardType,
  placeholder,
  icon,
  error,
  required,
}: {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  theme: any;
  textAlign: 'left' | 'right';
  writingDirection: 'ltr' | 'rtl';
  multiline?: boolean;
  keyboardType?: TextInput['props']['keyboardType'];
  placeholder?: string;
  icon?: React.ComponentProps<typeof MaterialCommunityIcons>['name'];
  error?: string;
  required?: boolean;
}) {
  const [focused, setFocused] = React.useState(false);
  const borderColor = error
    ? theme.colors.error
    : focused
      ? '#2e6155'
      : theme.colors.outline;
  return (
    <View style={styles.formField}>
      <Text
        variant="labelMedium"
        style={{
          color: error ? theme.colors.error : theme.colors.onSurfaceVariant,
          marginBottom: 6,
          textAlign,
          fontWeight: '500',
        }}
      >
        {label}{required ? ' *' : ''}
      </Text>
      <View
        style={[
          styles.formInputRow,
          {
            backgroundColor: theme.custom.inputBackground,
            borderColor,
            borderWidth: focused || error ? 1.5 : 1,
          },
          multiline && { alignItems: 'flex-start' },
        ]}
      >
        {icon ? (
          <MaterialCommunityIcons
            name={icon}
            size={18}
            color={focused ? '#2e6155' : theme.colors.onSurfaceVariant}
            style={{ marginEnd: 10, marginTop: multiline ? 2 : 0 }}
          />
        ) : null}
        <TextInput
          value={value}
          onChangeText={onChangeText}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder={placeholder}
          style={[
            styles.formInputInner,
            {
              color: theme.colors.onSurface,
              textAlign,
              writingDirection,
            },
            multiline && { height: 80, textAlignVertical: 'top' },
          ]}
          placeholderTextColor={theme.custom.placeholder}
          multiline={multiline}
          keyboardType={keyboardType}
        />
      </View>
      {error ? (
        <Text variant="labelSmall" style={{ color: theme.colors.error, marginTop: 4, textAlign }}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

type LeadTimelineFilterKey = 'all' | 'notes' | 'lead' | 'system';

const LEAD_TIMELINE_FILTERS: { key: LeadTimelineFilterKey; label: string; icon: string }[] = [
  { key: 'all', label: 'הכל', icon: 'format-list-bulleted' },
  { key: 'notes', label: 'הערות', icon: 'note-text' },
  { key: 'lead', label: 'ליד', icon: 'account-convert' },
  { key: 'system', label: 'מערכת', icon: 'cog-outline' },
];

function getLeadTimelineGroup(entry: any): LeadTimelineFilterKey {
  const t = (entry?.TimelineType || entry?.timelineType || entry?.Type || entry?.type || '').toLowerCase();
  if (t === 'note' || t === 'internal_mention') return 'notes';
  if (t === 'stage_change' || t.startsWith('lead_')) return 'lead';
  return 'system';
}

// Parse a task due/reminder date that may be an ISO string, epoch number, Firestore timestamp
// object, or a "Timestamp: <iso>" prefixed string. Returns null when unparseable.
function parseTaskDate(val: any): Date | null {
  if (!val) return null;
  if (val instanceof Date) return isNaN(val.getTime()) ? null : val;
  if (typeof val === 'number') { const d = new Date(val); return isNaN(d.getTime()) ? null : d; }
  if (typeof val === 'object') {
    const secs = val._seconds ?? val.seconds;
    if (typeof secs === 'number') { const d = new Date(secs * 1000); return isNaN(d.getTime()) ? null : d; }
    return null;
  }
  if (typeof val === 'string') {
    const cleaned = val.startsWith('Timestamp: ') ? val.slice('Timestamp: '.length) : val;
    const d = new Date(cleaned);
    return isNaN(d.getTime()) ? null : d;
  }
  return null;
}

// Dedicated "משימות" (tasks) card for the lead detail screen — mirrors the web lead view so open
// follow-ups are visible at a glance (with a one-tap complete checkbox and quick add).
function LeadTasksSection({
  theme,
  t,
  isRTL,
  flexDirection,
  tasks,
  loading,
  onOpenTask,
  onCompleteTask,
  onAddTask,
}: {
  theme: any;
  t: (key: any, defaultValue?: any) => string;
  isRTL: boolean;
  flexDirection: 'row' | 'row-reverse';
  tasks: any[];
  loading: boolean;
  onOpenTask?: (taskId: string) => void;
  onCompleteTask?: (taskId: string) => Promise<void> | void;
  onAddTask?: () => void;
}) {
  const [completingId, setCompletingId] = useState<string | null>(null);
  const now = new Date();

  const isDone = (tk: any) => {
    const s = (tk.status || tk.Status || '').toLowerCase();
    return s === 'completed' || s === 'cancelled';
  };

  const sorted = [...(tasks || [])].sort((a, b) => {
    const aDone = isDone(a) ? 1 : 0;
    const bDone = isDone(b) ? 1 : 0;
    if (aDone !== bDone) return aDone - bDone;
    const aDue = parseTaskDate(a.dueDate || a.DueDate)?.getTime() ?? Infinity;
    const bDue = parseTaskDate(b.dueDate || b.DueDate)?.getTime() ?? Infinity;
    return aDue - bDue;
  });

  const openCount = sorted.filter((tk) => !isDone(tk)).length;

  const handleComplete = async (taskId: string) => {
    if (!taskId || completingId) return;
    setCompletingId(taskId);
    try {
      await onCompleteTask?.(taskId);
    } finally {
      setCompletingId(null);
    }
  };

  return (
    <Surface style={[styles.card, { backgroundColor: theme.colors.surface }]} elevation={1}>
      <View style={{ flexDirection, alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
        <View style={{ flexDirection, alignItems: 'center', gap: 6 }}>
          <MaterialCommunityIcons name="clipboard-check-outline" size={18} color={theme.colors.onSurface} />
          <Text variant="titleSmall" style={{ color: theme.colors.onSurface, fontWeight: '600' }}>
            {t('leads.tasks', 'משימות')}
          </Text>
          {openCount > 0 ? (
            <View style={{ backgroundColor: withAlpha('#FF9800', 0.16), borderRadius: 10, minWidth: 20, paddingHorizontal: 6, paddingVertical: 1, alignItems: 'center' }}>
              <Text style={{ color: '#FF9800', fontSize: 12, fontWeight: '700' }}>{openCount}</Text>
            </View>
          ) : null}
        </View>
        <Pressable onPress={onAddTask} hitSlop={8} style={{ flexDirection, alignItems: 'center', gap: 2 }}>
          <MaterialCommunityIcons name="plus" size={16} color={theme.colors.primary} />
          <Text variant="labelSmall" style={{ color: theme.colors.primary, fontWeight: '600' }}>{t('common.add', 'הוסף')}</Text>
        </Pressable>
      </View>

      {loading && sorted.length === 0 ? (
        <ActivityIndicator size="small" color={theme.colors.primary} style={{ marginVertical: 12 }} />
      ) : sorted.length === 0 ? (
        <Pressable onPress={onAddTask} style={{ alignItems: 'center', paddingVertical: 16, gap: 6 }}>
          <MaterialCommunityIcons name="clipboard-plus-outline" size={28} color={theme.colors.onSurfaceVariant} style={{ opacity: 0.4 }} />
          <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>{t('tasks.noTasks', 'אין משימות')}</Text>
        </Pressable>
      ) : (
        sorted.map((tk, idx) => {
          const taskId = tk.id || tk.taskId || tk.Id || tk.TaskId || '';
          const done = isDone(tk);
          const due = parseTaskDate(tk.dueDate || tk.DueDate);
          const overdue = !done && !!due && due < now;
          const assignee = tk.assignedToName || tk.AssignedToName || '';
          const dueColor = overdue ? '#ef4444' : theme.colors.onSurfaceVariant;
          return (
            <View key={taskId || idx}>
              {idx > 0 ? <Divider style={{ backgroundColor: theme.colors.outlineVariant }} /> : null}
              <View style={{ flexDirection, alignItems: 'center', gap: 10, paddingVertical: 10 }}>
                <Pressable
                  onPress={() => !done && handleComplete(taskId)}
                  disabled={done || completingId === taskId}
                  hitSlop={8}
                  style={{
                    width: 24, height: 24, borderRadius: 12, borderWidth: 2,
                    borderColor: done ? '#4CAF50' : theme.colors.outline,
                    backgroundColor: done ? '#4CAF50' : 'transparent',
                    alignItems: 'center', justifyContent: 'center',
                  }}
                >
                  {completingId === taskId ? (
                    <ActivityIndicator size={12} color={theme.colors.primary} />
                  ) : done ? (
                    <MaterialCommunityIcons name="check" size={16} color="#fff" />
                  ) : null}
                </Pressable>

                <Pressable style={{ flex: 1 }} onPress={() => taskId && onOpenTask?.(taskId)}>
                  <View style={{ flexDirection, alignItems: 'center', gap: 6 }}>
                    <Text
                      variant="bodyMedium"
                      numberOfLines={2}
                      style={{
                        flex: 1,
                        color: done ? theme.colors.onSurfaceVariant : theme.colors.onSurface,
                        textDecorationLine: done ? 'line-through' : 'none',
                        textAlign: isRTL ? 'right' : 'left',
                        fontWeight: '500',
                      }}
                    >
                      {tk.title || tk.Title || t('tasks.taskShort', 'משימה')}
                    </Text>
                    {(tk.priority || tk.Priority || '').toLowerCase() === 'high' ? (
                      <MaterialCommunityIcons name="flag" size={13} color="#FF5722" />
                    ) : null}
                  </View>
                  <View style={{ flexDirection, alignItems: 'center', gap: 10, marginTop: 2, flexWrap: 'wrap' }}>
                    {due ? (
                      <View style={{ flexDirection, alignItems: 'center', gap: 3 }}>
                        <MaterialCommunityIcons name="clock-outline" size={12} color={dueColor} />
                        <Text style={{ fontSize: 12, color: dueColor, fontWeight: overdue ? '700' : '400' }}>
                          {formatDate(due.toISOString())}
                          {overdue ? ` · ${t('tasks.overdue', 'באיחור')}` : ''}
                        </Text>
                      </View>
                    ) : null}
                    {assignee ? (
                      <View style={{ flexDirection, alignItems: 'center', gap: 3 }}>
                        <MaterialCommunityIcons name="account-outline" size={12} color={theme.colors.onSurfaceVariant} />
                        <Text style={{ fontSize: 12, color: theme.colors.onSurfaceVariant }}>{assignee}</Text>
                      </View>
                    ) : null}
                  </View>
                </Pressable>

                <MaterialCommunityIcons
                  name={isRTL ? 'chevron-left' : 'chevron-right'}
                  size={18}
                  color={theme.colors.onSurfaceVariant}
                  style={{ opacity: 0.4 }}
                />
              </View>
            </View>
          );
        })
      )}
    </Surface>
  );
}

function TimelineSection({
  theme,
  t,
  lang,
  isRTL,
  flexDirection,
  events,
  loading,
  onOpenTask,
  onCompleteTask,
}: {
  theme: any;
  t: any;
  lang: 'en' | 'he';
  isRTL: boolean;
  flexDirection: 'row' | 'row-reverse';
  events: any[];
  loading: boolean;
  onOpenTask?: (taskId: string) => void;
  onCompleteTask?: (taskId: string) => Promise<void> | void;
}) {
  const [activeFilter, setActiveFilter] = useState<LeadTimelineFilterKey>('all');
  const [completingId, setCompletingId] = useState<string | null>(null);

  const handleComplete = async (taskId: string) => {
    if (!taskId || completingId) return;
    setCompletingId(taskId);
    try {
      await onCompleteTask?.(taskId);
    } finally {
      setCompletingId(null);
    }
  };

  if (loading) {
    return (
      <View style={styles.timelineEmpty}>
        <ActivityIndicator size="small" color={theme.colors.primary} />
      </View>
    );
  }

  if (!events || events.length === 0) {
    return (
      <View style={styles.timelineEmpty}>
        <MaterialCommunityIcons
          name="timeline-clock-outline"
          size={40}
          color={theme.colors.onSurfaceVariant}
          style={{ opacity: 0.35 }}
        />
        <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant, marginTop: 8 }}>
          {t('timeline.noEvents')}
        </Text>
      </View>
    );
  }

  const counts: Record<LeadTimelineFilterKey, number> = { all: events.length, notes: 0, lead: 0, system: 0 };
  events.forEach((e) => { counts[getLeadTimelineGroup(e)]++; });
  const visibleFilters = LEAD_TIMELINE_FILTERS.filter((f) => f.key === 'all' || counts[f.key] > 0);
  const filtered = activeFilter === 'all' ? events : events.filter((e) => getLeadTimelineGroup(e) === activeFilter);

  return (
    <View>
      {visibleFilters.length > 2 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.timelineFilterBar} contentContainerStyle={{ gap: 6, paddingHorizontal: 4 }}>
          {visibleFilters.map((f) => {
            const isActive = activeFilter === f.key;
            return (
              <Pressable
                key={f.key}
                onPress={() => setActiveFilter(f.key)}
                style={[
                  styles.timelineFilterChip,
                  { backgroundColor: isActive ? theme.colors.primary : theme.colors.surfaceVariant },
                ]}
              >
                <MaterialCommunityIcons name={f.icon as any} size={14} color={isActive ? '#fff' : theme.colors.onSurfaceVariant} />
                <Text style={[styles.timelineFilterLabel, { color: isActive ? '#fff' : theme.colors.onSurfaceVariant }]}>
                  {f.label}
                </Text>
                {f.key !== 'all' && (
                  <Text style={[styles.timelineFilterCount, { color: isActive ? '#fff' : theme.colors.onSurfaceVariant }]}>
                    {counts[f.key]}
                  </Text>
                )}
              </Pressable>
            );
          })}
        </ScrollView>
      )}

      {filtered.map((event, idx) => {
        const id = event.TimelineId || event.timelineId || event.id || `${idx}`;
        const creator = event.CreatedByName || event.createdByName || '';
        const ts = event.CreateDateTimeUTC || event.createDateTimeUTC || event.timestamp || event.createdOn || '';
        const { icon, color, label, detail } = buildTimelineItem(event, lang);
        const rawType = (event.TimelineType || event.timelineType || event.Type || event.type || '').toLowerCase().trim();
        const taskId = event.taskId || event.TaskId || (rawType.startsWith('task') ? (event.entityId || event.relatedId) : '');
        const isTask = rawType.startsWith('task') && !!taskId;
        const taskDone = rawType === 'task_completed' || (event.taskStatus || event.TaskStatus || '').toLowerCase() === 'completed';
        return (
          <View key={id} style={[styles.timelineItem, { flexDirection }]}>
            <View style={[styles.timelineDot, { backgroundColor: color }]} />
            <View style={[styles.timelineBody, { alignItems: rtlStart(isRTL) }]}>
              <View style={{ flexDirection: rtlRow(isRTL), alignItems: 'center', gap: 4, marginBottom: 2 }}>
                {icon ? <Text style={{ fontSize: 14 }}>{icon}</Text> : null}
                {label ? (
                  <Text variant="labelMedium" style={{ color: theme.colors.onSurface, fontWeight: '700' }}>
                    {label}
                  </Text>
                ) : null}
              </View>
              {detail ? (
                <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, textAlign: isRTL ? 'right' : 'left', writingDirection: isRTL ? 'rtl' : 'ltr', width: '100%' }}>
                  {detail}
                </Text>
              ) : null}
              <View style={{ flexDirection, alignItems: 'center', gap: 6, marginTop: 2 }}>
                {creator && creator.toLowerCase() !== 'system' ? (
                  <Text variant="labelSmall" style={{ color: theme.colors.primary }}>
                    {creator}
                  </Text>
                ) : null}
                {ts ? (
                  <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
                    {formatRelativeTime(ts, lang)}
                  </Text>
                ) : null}
              </View>
              {isTask ? (
                <View style={{ flexDirection: rtlRow(isRTL), alignItems: 'center', gap: 8, marginTop: 8 }}>
                  <Pressable
                    onPress={() => onOpenTask?.(String(taskId))}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: theme.colors.primary, paddingVertical: 5, paddingHorizontal: 12, borderRadius: 14 }}
                  >
                    <MaterialCommunityIcons name="pencil-outline" size={13} color="#fff" />
                    <Text style={{ color: '#fff', fontSize: 12, fontWeight: '600' }}>{lang === 'he' ? 'ערוך' : 'Edit'}</Text>
                  </Pressable>
                  {!taskDone ? (
                    <Pressable
                      onPress={() => handleComplete(String(taskId))}
                      disabled={completingId === taskId}
                      style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#10B98122', borderWidth: 1, borderColor: '#10B981', paddingVertical: 5, paddingHorizontal: 12, borderRadius: 14, opacity: completingId === taskId ? 0.6 : 1 }}
                    >
                      <MaterialCommunityIcons name="check" size={13} color="#059669" />
                      <Text style={{ color: '#059669', fontSize: 12, fontWeight: '700' }}>{completingId === taskId ? '…' : (lang === 'he' ? 'הושלם' : 'Complete')}</Text>
                    </Pressable>
                  ) : (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                      <MaterialCommunityIcons name="check-circle" size={14} color="#059669" />
                      <Text style={{ color: '#059669', fontSize: 12, fontWeight: '700' }}>{lang === 'he' ? 'הושלמה' : 'Done'}</Text>
                    </View>
                  )}
                </View>
              ) : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}

function buildTimelineItem(event: any, lang: 'en' | 'he'): {
  icon: string; color: string; label: string; detail: string;
} {
  const type = (
    event.TimelineType || event.timelineType ||
    event.Type       || event.type         ||
    event.EventType  || event.eventType    ||
    'system'
  ).toLowerCase().trim();

  const note = (
    event.note        || event.Note        ||
    event.Notes       || event.notes       ||
    event.activityText || event.ActivityText ||
    event.description || event.Description ||
    event.message     || event.Message     ||
    event.content     || event.Content     ||
    ''
  );
  const he = lang === 'he';

  switch (type) {
    case 'lead_created':
      return { icon: '🆕', color: '#2e6155', label: he ? 'ליד נוצר' : 'Lead Created', detail: note };
    case 'lead_updated':
      const changed = event.changedFields ? event.changedFields.split(',').filter(Boolean).join(', ') : '';
      return { icon: '✏️', color: '#d97706', label: he ? 'ליד עודכן' : 'Lead Updated', detail: changed || note };
    case 'stage_change':
      const from = event.fromStageName || event.fromStage || '?';
      const to = event.toStageName || event.toStage || '?';
      return { icon: '🔄', color: '#8b5cf6', label: he ? 'שלב שונה' : 'Stage Changed', detail: `${from} → ${to}` };
    case 'lead_won':
      const wonVal = event.leadValue ? `${event.leadCurrency || '₪'}${parseFloat(event.leadValue).toLocaleString()}` : '';
      return { icon: '🏆', color: '#059669', label: he ? 'ליד נסגר (זכייה)' : 'Lead Won', detail: wonVal || note };
    case 'lead_lost':
      return { icon: '❌', color: '#ef4444', label: he ? 'ליד אבוד' : 'Lead Lost', detail: event.fromStageName || note };
    case 'lead_owner_change':
      const fromOwner = event.fromOwner || '';
      const toOwner = event.toOwner || '';
      return { icon: '👤', color: '#3b82f6', label: he ? 'בעלים שונה' : 'Owner Changed', detail: fromOwner && toOwner ? `${fromOwner} → ${toOwner}` : note };
    case 'lead_value_change':
      const cur = event.currency || '₪';
      const fromV = event.fromValue ? `${cur}${parseFloat(event.fromValue).toLocaleString()}` : '';
      const toV = event.toValue ? `${cur}${parseFloat(event.toValue).toLocaleString()}` : '';
      return { icon: '💰', color: '#059669', label: he ? 'ערך שונה' : 'Value Changed', detail: fromV && toV ? `${fromV} → ${toV}` : note };
    case 'lead_contact_change':
      return { icon: '📋', color: '#6366f1', label: he ? 'איש קשר שונה' : 'Contact Changed', detail: note };
    case 'task_created':
      const taskTitle = event.taskTitle || event.title || '';
      return { icon: '✅', color: '#f59e0b', label: he ? 'משימה נוצרה' : 'Task Created', detail: taskTitle || note };
    case 'task_completed':
      return { icon: '✔️', color: '#10b981', label: he ? 'משימה הושלמה' : 'Task Completed', detail: event.taskTitle || note };
    case 'task_status_change':
    case 'task_assigned':
    case 'task_priority_change':
    case 'task_due_date_change':
    case 'task_title_change':
    case 'task_type_change':
    case 'task_description_change':
      return { icon: '📝', color: '#f59e0b', label: he ? 'משימה עודכנה' : 'Task Updated', detail: event.activityText || event.taskTitle || note };
    case 'email sent':
      return { icon: '📧', color: '#6366f1', label: he ? 'מייל נשלח' : 'Email Sent', detail: event.subject || note };
    case 'event created':
      return { icon: '📅', color: '#3b82f6', label: he ? 'אירוע נוצר' : 'Event Created', detail: event.eventTitle || note };
    case 'note':
      return { icon: '💬', color: '#6b7280', label: he ? 'הערה' : 'Note', detail: note };
    case 'assign':
      return { icon: '👋', color: '#3b82f6', label: he ? 'הוקצה' : 'Assigned', detail: event.assignToName || note };
    case 'open conversation':
    case 'open conversation (incoming)':
      return { icon: '💬', color: '#2e6155', label: he ? 'שיחה נפתחה' : 'Conversation Opened', detail: note };
    case 'close':
      return { icon: '🔒', color: '#6b7280', label: he ? 'שיחה נסגרה' : 'Conversation Closed', detail: note };
    case 'status change':
      return { icon: '🔁', color: '#8b5cf6', label: he ? 'סטטוס שונה' : 'Status Changed', detail: note };
    case 'botomation send message':
      return { icon: '🤖', color: '#2e6155', label: he ? 'הודעת בוט' : 'Bot Message', detail: note };
    case 'campaign message sent':
      return { icon: '📣', color: '#f59e0b', label: he ? 'הודעת קמפיין' : 'Campaign Message', detail: note };
    case 'internal_mention':
      return { icon: '💬', color: '#f59e0b', label: he ? 'אזכור פנימי' : 'Internal Mention', detail: note };
    case 'whatsapp':
    case 'whatsapp_message':
    case 'message':
    case 'incoming message':
    case 'outgoing message':
      return { icon: '💬', color: '#25D366', label: he ? 'הודעת וואטסאפ' : 'WhatsApp Message', detail: note };
    case 'call':
    case 'phone_call':
    case 'phone call':
      return { icon: '📞', color: '#3b82f6', label: he ? 'שיחת טלפון' : 'Phone Call', detail: note };
    case 'system':
    case 'system_event':
    case 'automation':
      return { icon: '⚙️', color: '#6b7280', label: he ? 'פעולת מערכת' : 'System Action', detail: note };
    default:
      return {
        icon: note ? '📝' : '⚙️',
        color: '#6b7280',
        label: note ? (he ? 'פעילות' : 'Activity') : (he ? 'פעולת מערכת' : 'System'),
        detail: note,
      };
  }
}

const celebStyles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  card: {
    get backgroundColor() { return dyn('bg', '#fff'); },
    borderRadius: 20,
    padding: 32,
    alignItems: 'center',
    width: '80%',
    maxWidth: 340,
    elevation: 10,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.2,
    shadowRadius: 20,
  },
  trophy: {
    fontSize: 56,
    marginBottom: 12,
  },
  wonTitle: {
    fontSize: 24,
    fontWeight: '800',
    get color() { return dyn('text', '#1f2937'); },
    marginBottom: 4,
  },
  wonLeadName: {
    fontSize: 16,
    get color() { return dyn('text', '#6b7280'); },
    textAlign: 'center',
  },
  wonValue: {
    fontSize: 20,
    fontWeight: '700',
    color: '#16a34a',
    marginTop: 8,
  },
  quoteCard: {
    get backgroundColor() { return dyn('bg', '#fff'); },
    borderRadius: 20,
    padding: 28,
    alignItems: 'center',
    width: '85%',
    maxWidth: 380,
    elevation: 10,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.2,
    shadowRadius: 20,
  },
  quoteEmoji: {
    fontSize: 40,
    marginBottom: 8,
  },
  quoteTitle: {
    fontSize: 20,
    fontWeight: '700',
    get color() { return dyn('text', '#1f2937'); },
    textAlign: 'center',
  },
  quoteSubtitle: {
    fontSize: 14,
    get color() { return dyn('text', '#6b7280'); },
    textAlign: 'center',
    marginTop: 6,
  },
});

const styles = StyleSheet.create({
  screen: { flex: 1 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  header: {
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 4,
  },
  headerTitle: {
    flex: 1,
    fontSize: 18,
    fontWeight: '700',
    color: '#FFF',
    textAlign: 'center',
  },
  scrollContent: { paddingBottom: 20 },
  stageBanner: {
    marginHorizontal: 16,
    marginTop: 16,
    marginBottom: 12,
    borderRadius: 14,
    padding: 14,
  },
  stageIndicator: { alignItems: 'center', gap: 10, marginBottom: 10 },
  stageDot: { width: 12, height: 12, borderRadius: 6 },
  stageProgress: {
    flexDirection: 'row',
    gap: 3,
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
  },
  stageProgressDot: { height: 4, borderRadius: 2 },
  card: {
    marginHorizontal: 16,
    marginBottom: 12,
    padding: 16,
    borderRadius: 14,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.06,
    shadowRadius: 4,
    elevation: 2,
  },
  cardDivider: { marginVertical: 12 },
  infoRow: { alignItems: 'center' },
  infoRowText: { flex: 1 },
  contactLink: { alignItems: 'center', gap: 12 },
  contactLinkText: { flex: 1 },
  actionsRow: {
    justifyContent: 'center',
    gap: 20,
    paddingHorizontal: 24,
    paddingVertical: 16,
    flexWrap: 'wrap',
  },
  actionBtn: { alignItems: 'center', width: 64 },
  actionBtnCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  timelineEmpty: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 24,
  },
  timelineItem: { alignItems: 'flex-start', marginBottom: 16, gap: 12 },
  timelineDot: { width: 10, height: 10, borderRadius: 5, marginTop: 5 },
  timelineBody: { flex: 1 },
  timelineFilterBar: { marginBottom: 12, maxHeight: 36 },
  timelineFilterChip: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 14,
  },
  timelineFilterLabel: { fontSize: 12, fontWeight: '600' as const },
  timelineFilterCount: { fontSize: 12, fontWeight: '500' as const, marginStart: 2 },
  stagePickerOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'flex-end',
  },
  stagePickerSheet: {
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 20,
  },
  chipsRow: {
    flexWrap: 'wrap',
    gap: 8,
  },
  formChip: {
    borderRadius: 18,
  },
  reminderRow: {
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  stagePickerItem: {
    alignItems: 'center',
    gap: 12,
    paddingVertical: 14,
    paddingHorizontal: 12,
    borderRadius: 10,
    marginBottom: 2,
  },
  stagePickerDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
  },
  modalContainer: { flex: 1 },
  modalHeader: {
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  formScrollContent: { padding: 16, paddingBottom: 0, gap: 0 },
  formSectionCard: {
    borderRadius: 14,
    padding: 16,
    marginBottom: 14,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.06,
    shadowRadius: 4,
    elevation: 2,
  },
  formSectionHeader: {
    alignItems: 'center',
    gap: 8,
    marginBottom: 14,
  },
  formSectionAccent: {
    width: 3,
    height: 18,
    borderRadius: 2,
    backgroundColor: '#2e6155',
  },
  formSectionTitle: {
    fontWeight: '700',
    color: '#2e6155',
    fontSize: 14,
  },
  contactLookupBtn: {
    borderWidth: 1.5,
    borderRadius: 12,
    borderStyle: 'dashed',
    paddingHorizontal: 14,
    paddingVertical: 14,
    alignItems: 'center',
    gap: 12,
    marginBottom: 12,
  },
  contactLookupIconCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipLabel: {
    marginBottom: 8,
    fontWeight: '500',
  },
  chipRow: { gap: 8, paddingBottom: 6 },
  valueRow: { gap: 12 },
  formField: { marginBottom: 12 },
  formInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  formInputInner: {
    flex: 1,
    fontSize: 15,
    padding: 0,
  },
  formInput: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
  },
  formStageRow: { gap: 8, paddingBottom: 4 },
  addOptionalRow: { alignItems: 'center', paddingVertical: 8, paddingHorizontal: 2, marginTop: 2 },
  formStageChip: { height: 32, borderRadius: 16 },
  formPill: { height: 32, borderRadius: 16 },
  stickyFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footerBtn: {
    minWidth: 90,
    borderRadius: 10,
  },
  deleteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 10,
  },
  modalActions: {
    flexDirection: 'row',
    gap: 12,
    justifyContent: 'flex-end',
    marginTop: 8,
  },
  addTaskModalBtn: {
    minWidth: 100,
    borderRadius: 10,
  },
  catalogSearchInput: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
    marginBottom: 10,
  },
  catalogGrid: {
    gap: 8,
  },
  catalogCard: {
    borderWidth: 1.5,
    borderRadius: 10,
    padding: 12,
    gap: 8,
  },
  catalogCheck: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  catalogQtyRow: {
    alignItems: 'center' as const,
    gap: 8,
    marginTop: 4,
    paddingStart: 30,
  },
  catalogQtyControls: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 8,
  },
  catalogQtyBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  catalogSummary: {
    marginTop: 10,
    padding: 10,
    borderRadius: 8,
    alignItems: 'center' as const,
  },
});
