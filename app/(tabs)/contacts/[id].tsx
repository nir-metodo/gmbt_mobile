import React, { useState, useCallback, useMemo, useRef, useEffect } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useNetworkStatus } from '../../../utils/network';
import {
  View,
  StyleSheet,
  ScrollView,
  Pressable,
  Alert,
  Modal,
  TextInput,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
  Keyboard,
  Linking,
} from 'react-native';
import {
  Text,
  Avatar,
  Chip,
  Button,
  Divider,
  IconButton,
  Menu,
  Portal,
  Surface,
} from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useRouter, useLocalSearchParams, Stack } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { useContactStore } from '../../../stores/contactStore';
import { useAuthStore } from '../../../stores/authStore';
import { useLeadStore } from '../../../stores/leadStore';
import { contactsApi } from '../../../services/api/contacts';
import { usersApi } from '../../../services/api/users';
import { tasksApi } from '../../../services/api/tasks';
import { quotesApi } from '../../../services/api/quotes';
import { phoneCallsApi } from '../../../services/api/phoneCalls';
import { ordersApi } from '../../../services/api/orders';
import { paymentsApi } from '../../../services/api/payments';
import axiosInstance from '../../../services/api/axiosInstance';
import { ENDPOINTS } from '../../../constants/api';
import { placeSmartCall } from '../../../utils/phoneCall';
import CallDetailPanel from '../../../components/phone-calls/CallDetailPanel';
import { ActionBar, ActionButton } from '../../../components/ActionBar';
import { cleanPhoneNumber } from '../../../utils/phoneNumber';
import PhoneNumberInput from '../../../components/PhoneNumberInput';
import { useAppTheme } from '../../../hooks/useAppTheme';
import { useRTL } from '../../../hooks/useRTL';
import { rtlRow, rtlStart } from '../../../hooks/useRowDirection';
import {
  formatPhoneNumber,
  getInitials,
  formatRelativeTime,
  formatDate,
} from '../../../utils/formatters';
import { spacing, borderRadius } from '../../../constants/theme';
import {
  DynamicFieldsSectionView,
  DynamicFieldsSectionForm,
  type DynamicSection,
} from '../../../components/DynamicFieldsSection';
import { MediaPanel } from '../../../components/chat/MediaPanel';
import { NoteAttachmentRow, type NoteAttachment } from '../../../components/NoteAttachmentRow';
import ContactInternalMessages from '../../../components/ContactInternalMessages';
import AddTaskSheet from '../../../components/AddTaskSheet';
import { CustomerLinkCard } from '../../../components/customers/CustomerLinkCard';
import SendPaymentLinkSheet from '../../../components/SendPaymentLinkSheet';
import { describeSaveError } from '../../../utils/errorMessages';
import type { Contact, TimelineEvent } from '../../../types';
import { toast } from '../../../utils/toast';

type DetailTab = 'timeline' | 'internal' | 'related';

// Soft cap on how many notes can be pinned to the top of a contact's timeline.
const MAX_PINNED_NOTES = 3;

function extractTags(keys: string[] | string | undefined): string[] {
  if (!keys) return [];
  if (Array.isArray(keys)) return keys.filter(Boolean);
  if (typeof keys === 'string') {
    return keys.split('#').filter((t: string) => t.trim()).map((t: string) => t.trim());
  }
  return [];
}

// Shared contact ownership: the server sends the co-owner lists as arrays (GetContactById) or as "a,b" (list API) - accept both.
function toList(v: unknown): string[] {
  const arr = Array.isArray(v) ? v : String(v ?? '').split(',');
  return arr.map((x) => String(x ?? '').trim()).filter(Boolean);
}

// The co-owner lists are saved on their own (handleCoOwnerToggle). A normal save must not re-send the copy that was loaded with the
// form - it could overwrite a list somebody else changed in the meantime.
function withoutCoOwners<T extends Record<string, any>>(f: T): Omit<T, 'coOwnerIds' | 'coOwnerNames'> {
  const { coOwnerIds: _ids, coOwnerNames: _names, ...rest } = f as any;
  return rest;
}

const EMPTY_CONTACT: Partial<Contact> = {
  name: '',
  phoneNumber: '',
  email: '',
  keys: [],
};

export default function ContactDetailScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const theme = useAppTheme();
  const { isRTL, flexDirection, textAlign, writingDirection } = useRTL();
  const { t, i18n } = useTranslation();
  const lang = i18n.language as 'en' | 'he';

  const user = useAuthStore((s) => s.user);
  const organization = user?.organization ?? '';

  const contacts = useContactStore((s) => s.contacts);
  // All tags across the org (derived from the whole DB in the store) — used to autocomplete tags
  // as the user types, so the app matches the web where typing "ר" suggests existing tags.
  const allTags = useContactStore((s) => s.facets.tags);
  const refreshFacets = useContactStore((s) => s.refreshFacets);
  const updateContact = useContactStore((s) => s.updateContact);
  const deleteContact = useContactStore((s) => s.deleteContact);
  const loadContacts = useContactStore((s) => s.loadContacts);
  const setSelectedContact = useContactStore((s) => s.setSelectedContact);

  const isNew = id === 'new';
  const contactFromStore = useMemo(
    () => (isNew ? null : contacts.find((c) => c.id === id) ?? null),
    [contacts, id, isNew],
  );
  const [fetchedContact, setFetchedContact] = useState<Contact | null>(null);
  const [loadingContact, setLoadingContact] = useState(false);
  // Prefer the full fetched record (incl. dynamic/custom fields) over the sparse list-store item,
  // so the edit form shows and saves every field like the web.
  const contact = fetchedContact ?? contactFromStore;

  const [activeTab, setActiveTab] = useState<DetailTab>('timeline');
  const [editVisible, setEditVisible] = useState(isNew);
  const [menuVisible, setMenuVisible] = useState(false);
  const [mediaPanelVisible, setMediaPanelVisible] = useState(false);
  const [form, setForm] = useState<Partial<Contact>>(
    contact ? { ...contact } : { ...EMPTY_CONTACT },
  );
  const [saving, setSaving] = useState(false);
  const [autoSaveState, setAutoSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const baselineRef = useRef('');
  const savingRef = useRef(false);
  const lastErrorSnapRef = useRef('');
  const [existingContact, setExistingContact] = useState<Contact | null>(null);
  const [checkingDuplicate, setCheckingDuplicate] = useState(false);
  const [contactFormSections, setContactFormSections] = useState<DynamicSection[]>([]);
  const [contactFormLayout, setContactFormLayout] = useState<string[]>([]);
  const [noteModalVisible, setNoteModalVisible] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [noteAttachment, setNoteAttachment] = useState<NoteAttachment | null>(null);
  const [addingNote, setAddingNote] = useState(false);
  const [formTags, setFormTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  const [timelineEvents, setTimelineEvents] = useState<any[]>([]);
  const [timelineLoading, setTimelineLoading] = useState(false);
  const [relatedRecords, setRelatedRecords] = useState<any>({ tables: [], leads: [], quotes: [], tasks: [], calls: [], cases: [], orders: [], payments: [] });
  const [relatedLoading, setRelatedLoading] = useState(false);
  const [orgUsers, setOrgUsers] = useState<any[]>([]);
  const [orgUsersLoading, setOrgUsersLoading] = useState(false);
  const [ownerPickerExpanded, setOwnerPickerExpanded] = useState(false);
  // Shared contact ownership (co-owners): kept apart from `form` so the autosave never re-sends them.
  const [coOwners, setCoOwners] = useState<{ ids: string[]; names: string[] }>({ ids: [], names: [] });
  const [coOwnerPickerExpanded, setCoOwnerPickerExpanded] = useState(false);
  const [coOwnersSaving, setCoOwnersSaving] = useState(false);
  const [flagSaving, setFlagSaving] = useState(false);
  const [addTaskVisible, setAddTaskVisible] = useState(false);
  const [quickActionsVisible, setQuickActionsVisible] = useState(false);
  const [paymentSheetVisible, setPaymentSheetVisible] = useState(false);
  const [consentModalVisible, setConsentModalVisible] = useState(false);
  const [consentSource, setConsentSource] = useState('manual');
  const [consentCustomSource, setConsentCustomSource] = useState('');
  const [consentType, setConsentType] = useState('Explicit');

  // New contact: default the owner to the creating user (creator = owner) so it's visible in the
  // form immediately and persisted on save — matching the web contact form.
  useEffect(() => {
    if (!isNew) return;
    const myId = user?.uID || user?.userId || '';
    const myName = user?.fullname || user?.name || '';
    if (!myId) return;
    setForm((prev) => ((prev as any).ownerId ? prev : ({ ...prev, ownerId: myId, ownerName: myName, contactOwner: myId } as any)));
  }, [isNew, user]);

  useEffect(() => {
    // Always load the full record for an existing contact (even if a sparse copy is in the list
    // store) so the dynamic/custom fields are available for viewing and editing.
    if (!isNew && id && organization) {
      setLoadingContact(true);
      contactsApi.getById(organization, id).then((c) => {
        if (c) {
          setFetchedContact(c);
          setForm({ ...c });
          setFormTags(extractTags(c.keys));
          setCoOwners({ ids: toList(c.coOwnerIds), names: toList(c.coOwnerNames) });
        }
      }).catch(() => {}).finally(() => setLoadingContact(false));
    }
  }, [isNew, id, organization]);

  const refetchContact = useCallback(async () => {
    if (isNew || !id || !organization) return;
    try {
      const c = await contactsApi.getById(organization, id);
      if (c) {
        setFetchedContact(c);
        setForm({ ...c });
        setFormTags(extractTags(c.keys));
        setCoOwners({ ids: toList(c.coOwnerIds), names: toList(c.coOwnerNames) });
      }
    } catch {
      // keep existing data on failure
    }
  }, [isNew, id, organization]);

  useEffect(() => {
    if (contact) {
      setSelectedContact(contact);
      setForm({ ...contact });
      setFormTags(extractTags(contact.keys));
      // What's currently saved on the server — autosave only fires when the form differs from this.
      baselineRef.current = JSON.stringify({ f: { ...contact }, tags: extractTags(contact.keys) });
      // Edits that could not be saved last time (weak network, app closed): bring them back, marked "not saved - tap to retry".
      const draftKey = `contactDraft:${contact.organization || ''}:${contact.id || ''}`;
      AsyncStorage.getItem(draftKey).then((raw) => {
        if (!raw) return;
        try {
          const d = JSON.parse(raw);
          if (d && d.f && JSON.stringify({ f: d.f, tags: d.tags }) !== baselineRef.current) {
            setForm({ ...contact, ...d.f });
            setFormTags(Array.isArray(d.tags) ? d.tags : extractTags(contact.keys));
            setAutoSaveState('error');
          }
        } catch { /* a corrupt draft is ignored */ }
      }).catch(() => {});
    }
    return () => setSelectedContact(null);
  }, [contact, setSelectedContact]);

  const fetchTimeline = useCallback(async () => {
    if (!organization || !contact?.phoneNumber) return;
    setTimelineLoading(true);
    try {
      const [timeline, chatTimeline] = await Promise.all([
        contactsApi.getTimeline(organization, contact.phoneNumber).catch(() => []),
        contactsApi.getTimeline(organization, contact.id).catch(() => []),
      ]);
      let all = [...(Array.isArray(timeline) ? timeline : []), ...(Array.isArray(chatTimeline) ? chatTimeline : [])];

      // Cross-entity notes: fetch lead timelines if enabled
      try {
        const settingRes = await axiosInstance.post(ENDPOINTS.GET_CROSS_ENTITY_NOTES_SETTING, { organization });
        const crossEnabled = settingRes.data?.Data?.crossEntityNotesEnabled || settingRes.data?.crossEntityNotesEnabled;
        const crossMode = settingRes.data?.Data?.crossEntityNotesMode || settingRes.data?.crossEntityNotesMode || 'notes_only';
        if (crossEnabled) {
          const phone = (contact.phoneNumber || '').replace(/\D/g, '').trim();
          if (phone) {
            const leads = await contactsApi.getLeadsByContact(organization, phone).catch(() => []);
            const leadArr = Array.isArray(leads) ? leads : [];
            for (const lead of leadArr) {
              const lid = lead.LeadId || lead.leadId || lead.id;
              if (!lid) continue;
              try {
                let entries = await contactsApi.getTimeline(organization, `lead_${lid}`).catch(() => []);
                entries = Array.isArray(entries) ? entries : [];
                if (crossMode === 'notes_only') {
                  entries = entries.filter((e: any) => (e.TimelineType || e.timelineType) === 'note');
                }
                entries = entries.map((e: any) => ({ ...e, _crossEntitySource: 'lead', _crossEntityLabel: lead.Title || lead.title || lid }));
                all = [...all, ...entries];
              } catch {}
            }
          }
        }
      } catch {}

      const unique = all.reduce((acc: any[], ev: any) => {
        const id = ev.TimelineId || ev.timelineId || ev.id;
        if (id && !acc.find((e) => (e.TimelineId || e.timelineId || e.id) === id)) acc.push(ev);
        return acc;
      }, []);
      unique.sort((a: any, b: any) => {
        const dateA = new Date(a.CreateDateTimeUTC || a.createdOn || a.CreatedOn || a.timestamp || a.createdAt || 0).getTime();
        const dateB = new Date(b.CreateDateTimeUTC || b.createdOn || b.CreatedOn || b.timestamp || b.createdAt || 0).getTime();
        return dateB - dateA;
      });
      setTimelineEvents(unique);
    } catch {
      setTimelineEvents([]);
    } finally {
      setTimelineLoading(false);
    }
  }, [organization, contact]);

  const fetchRelated = useCallback(async () => {
    if (!organization || !contact) return;
    setRelatedLoading(true);
    try {
      const phoneDigits = String(contact.phoneNumber || contact.id || '').replace(/\D/g, '');
      const tail9 = (v: any) => String(v || '').replace(/\D/g, '').slice(-9);
      const myTail = tail9(phoneDigits);
      const [related, leads, quotesRes, calls, casesRes, ordersAll, txAll] = await Promise.all([
        contactsApi.getRelatedRecords(organization, contact.id).catch(() => null),
        contactsApi.getLeadsByContact(organization, contact.phoneNumber || '').catch(() => []),
        quotesApi.getAll(organization, undefined, undefined, 1, 500, contact.phoneNumber || contact.id || '').catch(() => ({ data: [], total: 0 })),
        contact.phoneNumber ? phoneCallsApi.getCallsByContact(organization, contact.phoneNumber).catch(() => []) : Promise.resolve([]),
        phoneDigits
          ? axiosInstance.post(ENDPOINTS.GET_CASES_BY_CONTACT, { organization, contactPhone: phoneDigits, phoneNumber: phoneDigits }).then((r) => r.data).catch(() => [])
          : Promise.resolve([]),
        myTail.length >= 7 ? ordersApi.getAll(organization).catch(() => []) : Promise.resolve([]),
        myTail.length >= 7 ? paymentsApi.getTransactions(organization).catch(() => []) : Promise.resolve([]),
      ]);
      const casesList = Array.isArray(casesRes) ? casesRes : casesRes?.Cases || casesRes?.Data || casesRes?.data || [];
      const contactOrders = (Array.isArray(ordersAll) ? ordersAll : []).filter((o: any) => tail9(o.customerPhone) === myTail);
      const contactPayments = (Array.isArray(txAll) ? txAll : []).filter(
        (p: any) => tail9(p.customerPhone) === myTail || (p.linkedRecordType === 'contact' && String(p.linkedRecordId || '') === String(contact.id)),
      );
      const allQuotes = Array.isArray(quotesRes?.data) ? quotesRes.data : [];
      const contactQuotes = allQuotes.filter(
        (q: any) =>
          (q.contactPhone || q.contact_phone || q.phoneNumber || '') === (contact.phoneNumber || contact.id || '') ||
          (q.contactId || q.contact_id) === contact.id ||
          (contact.name && (q.contactName || q.contact_name || '')?.toLowerCase().includes((contact.name || '').toLowerCase())),
      );
      setRelatedRecords({
        tables: related?.tables || [],
        leads: Array.isArray(leads) ? leads : [],
        quotes: contactQuotes.length > 0 ? contactQuotes : allQuotes,
        calls: Array.isArray(calls) ? calls : [],
        cases: Array.isArray(casesList) ? casesList : [],
        orders: contactOrders,
        payments: contactPayments,
      });
    } catch {
      setRelatedRecords({ tables: [], leads: [], quotes: [], calls: [], cases: [], orders: [], payments: [] });
    } finally {
      setRelatedLoading(false);
    }
  }, [organization, contact]);

  useEffect(() => {
    if (contact && !isNew) {
      fetchTimeline();
      fetchRelated();
    }
  }, [contact, isNew, fetchTimeline, fetchRelated]);

  const handleAddNote = useCallback(async () => {
    if (!organization || !contact || (!noteText.trim() && !noteAttachment)) return;
    setAddingNote(true);
    try {
      await contactsApi.addTimelineEntry(
        organization,
        contact.phoneNumber || contact.id,
        noteText.trim(),
        user?.uID || user?.userId || '',
        user?.fullname || '',
        noteAttachment || undefined,
      );
      setNoteText('');
      setNoteAttachment(null);
      setNoteModalVisible(false);
      fetchTimeline();
    } catch {
      toast(t('common.error'));
    } finally {
      setAddingNote(false);
    }
  }, [organization, contact, noteText, noteAttachment, user, t, fetchTimeline]);

  useEffect(() => {
    if (organization) {
      contactsApi.getDynamicContactColumns(organization).then((res) => {
        setContactFormSections(res.sections || []);
        setContactFormLayout(res.formLayout || []);
      }).catch(() => {});
    }
  }, [organization]);

  const switchTab = useCallback((tab: DetailTab) => {
    setActiveTab(tab);
  }, []);

  // Pin / unpin a note to the top of the timeline. Soft cap of MAX_PINNED_NOTES;
  // optimistic update with revert on failure (mirrors the web behaviour).
  // Open a task (from the timeline) in the full task detail screen for editing / completing.
  const openTaskFromTimeline = useCallback((taskId: string) => {
    if (!taskId) return;
    router.push({ pathname: '/(tabs)/tasks/[id]', params: { id: String(taskId) } } as any);
  }, [router]);

  // Mark a task complete straight from the timeline, then refresh.
  const completeTaskFromTimeline = useCallback(async (taskId: string) => {
    if (!taskId || !organization) return;
    try {
      await tasksApi.complete(organization, taskId, user?.uID || user?.userId || '', user?.fullname || user?.name || 'Gambot');
      await fetchTimeline();
    } catch {
      toast(t('common.error'));
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [organization, user]);

  const handleTogglePin = useCallback(async (entry: any) => {
    const timelineId = entry.TimelineId || entry.timelineId;
    if (!timelineId || !contact) return;
    const currentlyPinned = !!(entry.isPinned || entry.IsPinned);
    const newPinned = !currentlyPinned;

    if (newPinned) {
      const pinnedCount = (timelineEvents || []).filter(
        (e) => (e.isPinned || e.IsPinned) && (e.TimelineId || e.timelineId) !== timelineId,
      ).length;
      if (pinnedCount >= MAX_PINNED_NOTES) {
        Alert.alert(
          '',
          t('timeline.pinLimit', `ניתן לנעוץ עד ${MAX_PINNED_NOTES} הערות. בטל נעיצה של הערה אחרת קודם.`),
        );
        return;
      }
    }

    const nowIso = new Date().toISOString();
    const prevPinnedOn = entry.pinnedOn || entry.PinnedOn || null;
    setTimelineEvents((prev) =>
      prev.map((item) =>
        (item.TimelineId || item.timelineId) === timelineId
          ? { ...item, isPinned: newPinned, pinnedOn: newPinned ? nowIso : null }
          : item,
      ),
    );

    try {
      const response = await axiosInstance.post(ENDPOINTS.TOGGLE_TIMELINE_ENTRY_PIN, {
        organization,
        contactId: contact.id || contact.phoneNumber,
        timelineId,
        isPinned: newPinned,
        userId: user?.userId || user?.uID || '',
        userName: user?.fullname || '',
      });
      if (!response.data?.Success && response.data?.Success !== undefined) {
        throw new Error(response.data?.Message || 'Failed to toggle pin');
      }
    } catch (err) {
      setTimelineEvents((prev) =>
        prev.map((item) =>
          (item.TimelineId || item.timelineId) === timelineId
            ? { ...item, isPinned: currentlyPinned, pinnedOn: currentlyPinned ? prevPinnedOn : null }
            : item,
        ),
      );
    }
  }, [organization, contact, timelineEvents, user, t]);

  const contactName = useMemo(
    () => contact?.name || contact?.phoneNumber || '',
    [contact],
  );

  const tags = useMemo(() => extractTags(contact?.keys), [contact]);

  // Autocomplete suggestions for the tag input: existing org tags that start with (or, as a fallback,
  // contain) what the user typed, excluding tags already added to this contact. Prefix matches first.
  const tagSuggestions = useMemo(() => {
    const q = tagInput.trim().toLowerCase();
    if (!q) return [];
    const pool = (allTags || []).filter((tg) => tg && !formTags.includes(tg));
    const starts = pool.filter((tg) => tg.toLowerCase().startsWith(q));
    const contains = pool.filter((tg) => !tg.toLowerCase().startsWith(q) && tg.toLowerCase().includes(q));
    return [...starts, ...contains].slice(0, 8);
  }, [tagInput, allTags, formTags]);

  const addTag = useCallback((raw: string) => {
    const trimmed = (raw || '').trim();
    if (trimmed && !formTags.includes(trimmed)) {
      setFormTags((prev) => [...prev, trimmed]);
    }
    setTagInput('');
  }, [formTags]);

  // Make sure the tag autocomplete pool is populated even when a contact is opened directly
  // (e.g. from a chat) without having visited the contacts list first. Cheap local-DB distinct read.
  useEffect(() => {
    refreshFacets?.();
  }, [refreshFacets]);

  const handleCall = useCallback(() => {
    if (contact?.phoneNumber) {
      placeSmartCall({
        phoneNumber: contact.phoneNumber,
        organization,
        user,
        relatedTo: { type: 'contact', entityId: contact.id, entityName: contact.name },
        contactId: contact.id,
        customerName: contact.name,
      });
    }
  }, [contact, organization, user]);

  const handleWhatsApp = useCallback(() => {
    if (contact?.phoneNumber) {
      router.push({
        pathname: '/(tabs)/chats/[phoneNumber]',
        params: { phoneNumber: contact.phoneNumber },
      });
    }
  }, [contact, router]);

  const handleDelete = useCallback(() => {
    setMenuVisible(false);
    Alert.alert(contactName, t('contacts.deleteConfirm'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: async () => {
          if (!organization || !contact) return;
          try {
            await deleteContact(organization, contact.id || contact.phoneNumber || '');
            // Refresh the list so it reloads without the deleted contact.
            loadContacts(organization, user?.uID || user?.userId, 'all').catch(() => {});
            Alert.alert(
              t('common.success', 'הצלחה'),
              t('contacts.deleteSuccess', 'איש הקשר נמחק בהצלחה'),
            );
            if (router.canGoBack()) router.back();
            else router.replace('/(tabs)/contacts');
          } catch {
            toast(t('common.error'), t('contacts.deleteError', 'מחיקת איש הקשר נכשלה'));
          }
        },
      },
    ]);
  }, [organization, contact, contactName, deleteContact, loadContacts, user, t, router]);

  const createContact = useContactStore((s) => s.createContact);

  // Server-side "contact already exists?" check, mirroring the web NewContactForm.
  const checkDuplicate = useCallback(async (fullNumber: string): Promise<Contact | null> => {
    if (!organization || !isNew) return null;
    const cleaned = (fullNumber || '').replace(/\D/g, '');
    if (!cleaned) { setExistingContact(null); return null; }
    setCheckingDuplicate(true);
    try {
      const results = await contactsApi.search(organization, cleaned, 5);
      const found = (Array.isArray(results) ? results : []).find(
        (c) => (c.phoneNumber || c.id || '').replace(/\D/g, '') === cleaned,
      ) || null;
      setExistingContact(found);
      return found;
    } catch {
      setExistingContact(null);
      return null;
    } finally {
      setCheckingDuplicate(false);
    }
  }, [organization, isNew]);

  const handleSave = useCallback(async () => {
    if (!organization) return;
    setSaving(true);
    try {
      // Normalize to WhatsApp format on save too (safety net), matching the web.
      const normalizedPhone = cleanPhoneNumber(form.phoneNumber || '');
      const formData = { ...withoutCoOwners(form), phoneNumber: normalizedPhone, keys: formTags.length > 0 ? formTags.join('#') : '' };
      const userId = user?.userId || user?.uID || '';
      const userName = user?.fullname || user?.name || 'Gambot';
      if (isNew) {
        // Server-side duplicate check (like web) before creating.
        const found = await checkDuplicate(normalizedPhone);
        if (found) {
          setSaving(false);
          return; // inline warning under the phone field guides the user
        }
        await createContact(organization, { ...formData, id: normalizedPhone || '' }, userId, userName);
        if (router.canGoBack()) {
          router.back();
        } else {
          router.replace('/(tabs)/contacts');
        }
      } else {
        await updateContact(organization, { ...formData, id: contact?.id ?? '' }, userId, userName);
        setEditVisible(false);
        // Pull the authoritative record back so the view reflects exactly what was saved.
        await refetchContact();
      }
    } catch (err) {
      toast(t('common.error'), describeSaveError(err));
    } finally {
      setSaving(false);
    }
  }, [organization, form, formTags, contact, isNew, createContact, updateContact, refetchContact, checkDuplicate, t, router]);

  // ── Inline editing with autosave (existing contacts) ────────────────────────────────────────
  // No Edit button: the fields on the screen are editable and persist ~1.2s after the last
  // keystroke (and when leaving the screen). Phone changes need an explicit tap because the phone
  // is the contact's identity and half-typed numbers must never be saved.
  const latestRef = useRef({ form, formTags });
  latestRef.current = { form, formTags };
  const snapshotOf = (f: unknown, tg: string[]) => JSON.stringify({ f, tags: tg });
  const phoneDirty =
    !isNew && !!contact && cleanPhoneNumber(form.phoneNumber || '') !== cleanPhoneNumber(contact.phoneNumber || '');

  const isBadEmail = (v?: string) => !!v && v.trim() !== '' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());
  const retryCountRef = useRef(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftKeyOf = (org: string, cid?: string) => `contactDraft:${org}:${cid || ''}`;
  const net = useNetworkStatus();

  const flushAutoSave = useCallback(async (force = false) => {
    if (isNew || !organization || !contact || savingRef.current) return;
    const { form: f, formTags: tg } = latestRef.current;
    const snap = snapshotOf(f, tg);
    if (snap === baselineRef.current) return;
    // A half-typed / malformed e-mail is never saved; the field shows the error.
    if (isBadEmail(f.email)) return;
    const normalizedPhone = cleanPhoneNumber(f.phoneNumber || '');
    const phoneChanged = normalizedPhone !== cleanPhoneNumber(contact.phoneNumber || '');
    if (phoneChanged && !force) return;
    if (!normalizedPhone) {
      if (force) toast(t('common.error'));
      return;
    }
    savingRef.current = true;
    setAutoSaveState('saving');
    try {
      const formData = { ...withoutCoOwners(f), phoneNumber: normalizedPhone, keys: tg.length > 0 ? tg.join('#') : '' };
      const userId = user?.userId || user?.uID || '';
      const userName = user?.fullname || user?.name || 'Gambot';
      await updateContact(organization, { ...formData, id: contact.id ?? '' }, userId, userName);
      lastErrorSnapRef.current = '';
      retryCountRef.current = 0;
      AsyncStorage.removeItem(draftKeyOf(organization, contact.id)).catch(() => {});
      const cur = latestRef.current;
      if (snapshotOf(cur.form, cur.formTags) === snap) {
        // Nothing typed while saving: adopt the saved record (this also resets the baseline).
        setFetchedContact({ ...(contact as Contact), ...formData } as Contact);
      } else {
        baselineRef.current = snap; // user kept typing; the effect below saves the rest next
      }
      setAutoSaveState('saved');
    } catch {
      lastErrorSnapRef.current = snap;
      setAutoSaveState('error');
      // Keep what the user typed on the device, and try again by itself (4s, 12s, 30s) - a weak network is the usual cause.
      AsyncStorage.setItem(draftKeyOf(organization, contact.id), JSON.stringify({ f: f, tags: tg })).catch(() => {});
      if (retryCountRef.current < 3) {
        const delay = [4000, 12000, 30000][retryCountRef.current++];
        if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
        retryTimerRef.current = setTimeout(() => { lastErrorSnapRef.current = ''; flushRef.current(false); }, delay);
      }
    } finally {
      savingRef.current = false;
    }
  }, [isNew, organization, contact, user, updateContact, t]);

  const flushRef = useRef(flushAutoSave);
  flushRef.current = flushAutoSave;

  useEffect(() => {
    if (isNew || !contact || !organization) return;
    const snap = snapshotOf(form, formTags);
    if (snap === baselineRef.current || snap === lastErrorSnapRef.current) return;
    const timer = setTimeout(() => { flushAutoSave(false); }, 1200);
    return () => clearTimeout(timer);
  }, [form, formTags, contact, organization, isNew, flushAutoSave, autoSaveState]);

  // The connection came back while an edit is waiting: retry now.
  useEffect(() => {
    if (net.online && autoSaveState === 'error') { retryCountRef.current = 0; lastErrorSnapRef.current = ''; flushRef.current(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [net.online]);

  // Leaving the screen with unsaved edits: save them (a failure keeps a draft on the device, see flushAutoSave).
  useEffect(() => () => { if (retryTimerRef.current) clearTimeout(retryTimerRef.current); flushRef.current(false); }, []);

  const updateField = useCallback(
    (field: keyof Contact, value: string) => {
      setForm((prev) => ({ ...prev, [field]: value }));
    },
    [],
  );

  // Co-owners of the contact (shared ownership, like the extra owners of a lead). Saved right away, like the web contact form; the first
  // time any co-owner is chosen in an organization the server switches shared contact ownership on for it.
  const handleCoOwnerToggle = useCallback(
    async (uid: string, uname: string) => {
      if (!organization || !contact || !uid || coOwnersSaving) return;
      const prev = coOwners;
      const has = prev.ids.includes(uid);
      const ids = has ? prev.ids.filter((x) => x !== uid) : [...prev.ids, uid];
      const names = has
        ? prev.ids.map((x, i) => prev.names[i] || '').filter((_, i) => prev.ids[i] !== uid)
        : [...prev.ids.map((_, i) => prev.names[i] || ''), uname];
      setCoOwners({ ids, names });
      setCoOwnersSaving(true);
      try {
        const phone = cleanPhoneNumber(contact.phoneNumber || contact.id || '');
        const userId = user?.userId || user?.uID || '';
        const userName = user?.fullname || user?.name || 'Gambot';
        const res = await contactsApi.update(
          organization,
          { id: phone, phoneNumber: phone, coOwnerIds: ids, coOwnerNames: names } as any,
          userId,
          userName,
        );
        if (res && res.Success === false) throw new Error(res?.Message || 'update failed');
      } catch {
        setCoOwners(prev);
        toast(t('common.error'));
      } finally {
        setCoOwnersSaving(false);
      }
    },
    [organization, contact, user, coOwners, coOwnersSaving, t],
  );

  // Persist consent / spam flags directly (mirrors web ContactFormView UpdateContactById).
  const persistContactFlags = useCallback(
    async (patch: Partial<Contact>) => {
      if (!organization || !contact) return;
      const phone = (contact.phoneNumber || contact.id || '').toString();
      const userId = user?.userId || user?.uID || '';
      const userName = user?.fullname || user?.name || 'Gambot';
      await contactsApi.update(organization, { id: phone, phoneNumber: phone, ...patch }, userId, userName);
      await refetchContact();
    },
    [organization, contact, user, refetchContact],
  );

  const buildConsentText = useCallback(
    (source: string) => {
      const he: Record<string, string> = {
        manual: 'הסכמה ידנית',
        website_form: 'הלקוח אישר קבלת פניות דרך טופס באתר',
        facebook_lead_ads: 'הלקוח אישר קבלת פניות דרך טופס לידים בפייסבוק',
        google_lead_gen: 'הלקוח אישר קבלת פניות דרך טופס לידים בגוגל',
        excel_import: 'הלקוח נוסף ברשימה מיובאת עם אישור consent',
        physical_form: 'הלקוח חתם על טופס פיזי',
        phone_call: 'הלקוח אישר טלפונית קבלת פניות',
        event_registration: 'הלקוח נרשם לאירוע והסכים לקבלת עדכונים',
        whatsapp_optin: 'הלקוח אישר קבלת הודעות וואטסאפ',
      };
      const en: Record<string, string> = {
        manual: 'Manual consent',
        website_form: 'Customer opted in via website form',
        facebook_lead_ads: 'Customer opted in via Facebook lead form',
        google_lead_gen: 'Customer opted in via Google lead form',
        excel_import: 'Added from an imported list with consent',
        physical_form: 'Customer signed a physical form',
        phone_call: 'Customer agreed over the phone',
        event_registration: 'Customer registered for an event and opted in',
        whatsapp_optin: 'Customer opted in to WhatsApp messages',
      };
      const map = i18n.language !== 'en' ? he : en;
      if (map[source]) return map[source];
      return i18n.language !== 'en'
        ? `הלקוח אישר קבלת פניות (${source})`
        : `Customer opted in (${source})`;
    },
    [i18n.language],
  );

  const handleSaveConsent = useCallback(() => {
    const finalSource = (consentSource === 'other' ? consentCustomSource.trim() : consentSource) || 'manual';
    const run = async () => {
      setFlagSaving(true);
      try {
        const nowIso = new Date().toISOString();
        await persistContactFlags({
          consent: true,
          consentSource: finalSource,
          consentDate: nowIso,
          consentText: buildConsentText(finalSource),
          consentType,
        });
        setConsentModalVisible(false);
      } catch {
        toast(t('common.error'));
      } finally {
        setFlagSaving(false);
      }
    };
    run();
  }, [consentSource, consentCustomSource, consentType, persistContactFlags, buildConsentText, t]);

  const openConsentModal = useCallback(() => {
    setMenuVisible(false);
    const knownSources = ['manual', 'website_form', 'facebook_lead_ads', 'google_lead_gen', 'excel_import', 'physical_form', 'phone_call', 'event_registration', 'whatsapp_optin'];
    const existing = ((contact as any)?.consentSource || '').toString();
    if (existing && !knownSources.includes(existing)) {
      setConsentSource('other');
      setConsentCustomSource(existing);
    } else {
      setConsentSource(existing || 'manual');
      setConsentCustomSource('');
    }
    setConsentType((contact as any)?.consentType || 'Explicit');
    setConsentModalVisible(true);
  }, [contact]);

  const handleRevokeConsent = useCallback(() => {
    setMenuVisible(false);
    const run = async () => {
      setFlagSaving(true);
      try {
        await persistContactFlags({ consent: false, consentSource: null, consentDate: null, consentText: null, consentType: null });
      } catch {
        toast(t('common.error'));
      } finally {
        setFlagSaving(false);
      }
    };
    Alert.alert(
      t('contacts.consentNotAgreed', 'לא הסכימו'),
      t('contacts.markNotAgreedConfirm', 'לסמן שאיש הקשר אינו מסכים לקבל הודעות?'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('common.confirm', 'אישור'), style: 'destructive', onPress: run },
      ],
    );
  }, [persistContactFlags, t]);

  const handleToggleSpam = useCallback(() => {
    setMenuVisible(false);
    const isSpam = !!(contact as any)?.isSpam;
    const run = async () => {
      setFlagSaving(true);
      try {
        const patch: Partial<Contact> = isSpam
          ? { isSpam: false }
          : {
              isSpam: true,
              markedSpamAt: new Date().toISOString(),
              markedSpamBy: user?.userId || user?.uID || 'system',
              markedSpamByName: user?.fullname || user?.name || 'system',
            };
        await persistContactFlags(patch);
      } catch {
        toast(t('common.error'));
      } finally {
        setFlagSaving(false);
      }
    };
    Alert.alert(
      isSpam ? t('contacts.removeSpam', 'הסר ספאם') : t('contacts.markSpam', 'סמן כספאם'),
      isSpam
        ? t('contacts.removeSpamConfirm', 'להסיר את סימון הספאם מאיש קשר זה?')
        : t('contacts.markSpamConfirm', 'לסמן איש קשר זה כספאם? הוא יוחרג מקמפיינים ושליחות.'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('common.confirm', 'אישור'), style: 'destructive', onPress: run },
      ],
    );
  }, [contact, persistContactFlags, user, t]);

  const loadOrgUsers = useCallback(() => {
    if (orgUsers.length > 0 || orgUsersLoading || !organization) return;
    setOrgUsersLoading(true);
    usersApi
      .getAll(organization)
      .then((u) => setOrgUsers(u))
      .catch(() => {})
      .finally(() => setOrgUsersLoading(false));
  }, [orgUsers.length, orgUsersLoading, organization]);

  if (!contact && !isNew) {
    return (
      <View style={[styles.centered, { backgroundColor: theme.colors.background }]}>
        <Stack.Screen options={{ headerShown: false }} />
        {loadingContact ? (
          <ActivityIndicator size="large" color={theme.colors.primary} />
        ) : (
          <>
            <Text style={{ color: theme.colors.onSurface, marginBottom: 12 }}>{t('contacts.notFound', 'איש קשר לא נמצא')}</Text>
            <Button onPress={() => router.back()}>{t('common.back')}</Button>
          </>
        )}
      </View>
    );
  }

  // Contact fields (name / phone / email / owner / tags / custom fields). Rendered INLINE for existing contacts
  // (auto-saved, no Edit button) and inside the create modal for a NEW contact.
  const renderFormFields = () => (
    <>
              <FormField
                label={t('contacts.name', 'Name')}
                value={form.name ?? ''}
                onChangeText={(v) => updateField('name', v)}
                theme={theme}
                textAlign={textAlign}
                writingDirection={writingDirection}
              />
              <PhoneNumberInput
                label={t('contacts.phone')}
                value={form.phoneNumber ?? ''}
                onChangeNumber={(v) => { updateField('phoneNumber', v); if (existingContact) setExistingContact(null); }}
                onBlurNormalized={(full) => { checkDuplicate(full); }}
                theme={theme}
                helperText={
                  i18n.language !== 'en'
                    ? 'המספרים יומרו אוטומטית לפורמט וואטסאפ (למשל: 050-5278310 ← 972505278310)'
                    : 'Numbers are auto-converted to WhatsApp format (e.g. 050-5278310 → 972505278310)'
                }
              />
              {isNew && existingContact ? (
                <Pressable
                  onPress={() => {
                    const goId = existingContact.id || existingContact.phoneNumber || '';
                    if (goId) router.replace({ pathname: '/(tabs)/contacts/[id]', params: { id: goId } });
                  }}
                  style={{
                    flexDirection,
                    alignItems: 'center',
                    gap: 8,
                    backgroundColor: theme.dark ? '#38352c' : '#FEF3C7',
                    borderColor: '#F59E0B',
                    borderWidth: 1,
                    borderRadius: 10,
                    padding: 12,
                    marginBottom: 12,
                  }}
                >
                  <MaterialCommunityIcons name="alert-circle-outline" size={20} color="#B45309" />
                  <Text style={{ color: '#92400E', flex: 1, textAlign, writingDirection }}>
                    {i18n.language !== 'en'
                      ? `איש קשר עם מספר זה כבר קיים: ${existingContact.name || existingContact.phoneNumber}. הקש למעבר.`
                      : `A contact with this number already exists: ${existingContact.name || existingContact.phoneNumber}. Tap to open.`}
                  </Text>
                </Pressable>
              ) : null}
              <FormField
                label={t('contacts.email')}
                value={form.email ?? ''}
                onChangeText={(v) => updateField('email', v)}
                theme={theme}
                textAlign={textAlign}
                writingDirection={writingDirection}
                keyboardType="email-address"
                autoCapitalize="none"
                errorText={isBadEmail(form.email) ? t('common.invalidEmail', { defaultValue: isRTL ? 'כתובת אימייל לא תקינה - לא נשמר' : 'Invalid email - not saved' }) : undefined}
              />
              {/* Owner — transfer ownership via user picker (mirrors web) */}
              <View style={styles.formField}>
                <Text variant="labelMedium" style={{ color: theme.colors.onSurfaceVariant, marginBottom: 6 }}>
                  {t('contacts.owner')}
                </Text>
                <Pressable
                  onPress={() => { setOwnerPickerExpanded((v) => !v); loadOrgUsers(); }}
                  style={{
                    borderWidth: 1,
                    borderRadius: 10,
                    borderColor: ownerPickerExpanded ? theme.colors.primary : theme.colors.outline,
                    paddingHorizontal: 12,
                    paddingVertical: 12,
                    backgroundColor: theme.custom.inputBackground,
                  }}
                >
                  <View style={[{ flexDirection, alignItems: 'center', gap: 8 }]}>
                    <MaterialCommunityIcons name="account-tie" size={18} color={theme.colors.onSurfaceVariant} />
                    <Text variant="bodyMedium" style={{ flex: 1, color: (form as any).ownerName ? theme.colors.onSurface : theme.colors.onSurfaceVariant, textAlign }}>
                      {orgUsersLoading
                        ? (t('common.loading') || 'טוען...')
                        : ((form as any).ownerName || (form as any).ownerId || t('contacts.selectOwner', 'בחר בעלים'))}
                    </Text>
                    <MaterialCommunityIcons name={ownerPickerExpanded ? 'chevron-up' : 'chevron-down'} size={18} color={theme.colors.onSurfaceVariant} />
                  </View>
                </Pressable>
                {ownerPickerExpanded ? (
                  <View style={{ borderWidth: 1, borderColor: theme.colors.outline, borderRadius: 10, marginTop: 6, overflow: 'hidden' }}>
                    <Pressable
                      style={[{ padding: 12, flexDirection, alignItems: 'center', gap: 8 }]}
                      onPress={() => { setForm((prev) => ({ ...prev, ownerId: '', ownerName: '', contactOwner: '' } as any)); setOwnerPickerExpanded(false); }}
                    >
                      <MaterialCommunityIcons name="close" size={16} color={theme.colors.onSurfaceVariant} />
                      <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>{t('common.none', 'ללא')}</Text>
                    </Pressable>
                    <Divider />
                    {orgUsers.map((u) => {
                      const uid = u.uID || u.userId || u.id || '';
                      const uname = u.FullName || u.userName || u.UserName || u.fullname || u.name || u.Email || '';
                      const selected = uid === (form as any).ownerId;
                      return (
                        <Pressable
                          key={uid}
                          style={[{ padding: 12, flexDirection, alignItems: 'center', gap: 8, backgroundColor: selected ? `${theme.colors.primary}15` : 'transparent' }]}
                          onPress={() => { setForm((prev) => ({ ...prev, ownerId: uid, ownerName: uname, contactOwner: uid } as any)); setOwnerPickerExpanded(false); }}
                        >
                          <MaterialCommunityIcons name="account" size={16} color={selected ? theme.colors.primary : theme.colors.onSurfaceVariant} />
                          <Text variant="bodySmall" style={{ color: selected ? theme.colors.primary : theme.colors.onSurface, fontWeight: selected ? '700' : '400' }}>
                            {uname}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                ) : null}
              </View>
              {/* Co-owners — shared contact ownership (more than one person owns the contact; same idea as a lead's extra owners). Existing contacts only. */}
              {!isNew ? (
                <View style={styles.formField}>
                  <Text variant="labelMedium" style={{ color: theme.colors.onSurfaceVariant, marginBottom: 6 }}>
                    {t('contacts.coOwners', 'בעלים משותפים')}
                  </Text>
                  <Pressable
                    onPress={() => { setCoOwnerPickerExpanded((v) => !v); loadOrgUsers(); }}
                    style={{
                      borderWidth: 1,
                      borderRadius: 10,
                      borderColor: coOwnerPickerExpanded ? theme.colors.primary : theme.colors.outline,
                      paddingHorizontal: 12,
                      paddingVertical: 12,
                      backgroundColor: theme.custom.inputBackground,
                    }}
                  >
                    <View style={[{ flexDirection, alignItems: 'center', gap: 8 }]}>
                      <MaterialCommunityIcons name="account-multiple" size={18} color={theme.colors.onSurfaceVariant} />
                      <Text variant="bodyMedium" style={{ flex: 1, color: coOwners.ids.length ? theme.colors.onSurface : theme.colors.onSurfaceVariant, textAlign }}>
                        {orgUsersLoading
                          ? (t('common.loading') || 'טוען...')
                          : (coOwners.ids.length
                            ? coOwners.ids.map((cid, i) => coOwners.names[i] || (orgUsers.find((u) => (u.uID || u.userId || u.id) === cid)?.FullName) || cid).join(', ')
                            : t('contacts.selectCoOwners', 'בחר בעלים משותפים'))}
                      </Text>
                      {coOwnersSaving ? <ActivityIndicator size="small" color={theme.colors.primary} /> : null}
                      <MaterialCommunityIcons name={coOwnerPickerExpanded ? 'chevron-up' : 'chevron-down'} size={18} color={theme.colors.onSurfaceVariant} />
                    </View>
                  </Pressable>
                  {coOwnerPickerExpanded ? (
                    <View style={{ borderWidth: 1, borderColor: theme.colors.outline, borderRadius: 10, marginTop: 6, overflow: 'hidden' }}>
                      {orgUsers
                        .filter((u) => (u.uID || u.userId || u.id || '') !== (form as any).ownerId)
                        .map((u) => {
                          const uid = u.uID || u.userId || u.id || '';
                          const uname = u.FullName || u.userName || u.UserName || u.fullname || u.name || u.Email || '';
                          const selected = coOwners.ids.includes(uid);
                          return (
                            <Pressable
                              key={uid}
                              disabled={coOwnersSaving}
                              style={[{ padding: 12, flexDirection, alignItems: 'center', gap: 8, backgroundColor: selected ? `${theme.colors.primary}15` : 'transparent' }]}
                              onPress={() => { handleCoOwnerToggle(uid, uname); }}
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
                  ) : null}
                </View>
              ) : null}
              <View style={styles.formField}>
                <Text variant="labelMedium" style={{ color: theme.colors.onSurfaceVariant, marginBottom: 6 }}>
                  {t('contacts.tags')}
                </Text>
                <View style={[styles.tagsWrap, { flexDirection, marginBottom: 8 }]}>
                  {formTags.map((tag, idx) => (
                    <Chip
                      key={`${tag}-${idx}`}
                      compact
                      onClose={() => setFormTags((prev) => prev.filter((_, i) => i !== idx))}
                      style={{ backgroundColor: theme.colors.primaryContainer }}
                      textStyle={{ color: theme.colors.primary, fontSize: 12 }}
                    >
                      #{tag}
                    </Chip>
                  ))}
                </View>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <TextInput
                    value={tagInput}
                    onChangeText={setTagInput}
                    placeholder={t('contacts.addTag', 'Add tag...')}
                    placeholderTextColor={theme.custom.placeholder}
                    style={[
                      styles.formInput,
                      {
                        flex: 1,
                        backgroundColor: theme.custom.inputBackground,
                        color: theme.colors.onSurface,
                        textAlign,
                        writingDirection,
                        borderColor: theme.colors.outline,
                      },
                    ]}
                    onSubmitEditing={() => addTag(tagInput)}
                    returnKeyType="done"
                    autoCorrect={false}
                    autoCapitalize="none"
                  />
                  <Pressable
                    onPress={() => addTag(tagInput)}
                    style={{
                      backgroundColor: theme.colors.primary,
                      borderRadius: 10,
                      paddingHorizontal: 16,
                      justifyContent: 'center',
                    }}
                  >
                    <MaterialCommunityIcons name="plus" size={20} color="#FFF" />
                  </Pressable>
                </View>
                {tagSuggestions.length > 0 ? (
                  <View style={[styles.tagsWrap, { flexDirection, marginTop: 8 }]}>
                    {tagSuggestions.map((tg) => (
                      <Chip
                        key={`sugg-${tg}`}
                        compact
                        icon="tag-outline"
                        onPress={() => addTag(tg)}
                        style={{ backgroundColor: theme.custom.inputBackground, borderColor: theme.colors.outline, borderWidth: 1 }}
                        textStyle={{ color: theme.colors.onSurface, fontSize: 12 }}
                      >
                        {tg}
                      </Chip>
                    ))}
                  </View>
                ) : null}
              </View>
              <DynamicFieldsSectionForm
                sections={contactFormSections}
                values={form as Record<string, any>}
                onChange={(k, v) => setForm((prev) => ({ ...prev, [k]: v }))}
                lang={lang}
                formLayout={contactFormLayout}
                theme={theme}
                textAlign={textAlign}
                writingDirection={writingDirection}
                flexDirection={flexDirection}
              />
    </>
  );

  return (
    <View style={[styles.screen, { backgroundColor: theme.colors.background }]}>
      <Stack.Screen options={{ headerShown: false }} />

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
          onPress={() => router.back()}
        />
        <Text style={styles.headerTitle} numberOfLines={1}>
          {isNew ? t('contacts.addContact') : contactName}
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
              leadingIcon="image-multiple"
              onPress={() => {
                setMenuVisible(false);
                setMediaPanelVisible(true);
              }}
              title={t('contacts.mediaAndFiles', 'מדיה וקבצים')}
            />
            <Divider />
            <Menu.Item
              leadingIcon="shield-check"
              onPress={openConsentModal}
              title={t('contacts.documentConsent', 'תעד הסכמה לדיוור')}
              titleStyle={{ color: '#16A34A' }}
            />
            {(contact as any)?.consent !== false ? (
              <Menu.Item
                leadingIcon="cancel"
                onPress={handleRevokeConsent}
                title={t('contacts.markNotAgreed', 'סמן כאי-הסכמה')}
                titleStyle={{ color: '#D97706' }}
              />
            ) : null}
            <Menu.Item
              leadingIcon={(contact as any)?.isSpam ? 'shield-check-outline' : 'shield-alert-outline'}
              onPress={handleToggleSpam}
              title={(contact as any)?.isSpam ? t('contacts.removeSpam', 'הסר ספאם') : t('contacts.markSpam', 'סמן כספאם')}
              titleStyle={{ color: (contact as any)?.isSpam ? theme.colors.onSurface : '#DC2626' }}
            />
            <Divider />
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
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.avatarSection}>
          {contact?.photoURL ? (
            <Avatar.Image size={88} source={{ uri: contact.photoURL }} />
          ) : (
            <Avatar.Text
              size={88}
              label={getInitials(contactName || '?')}
              style={{ backgroundColor: theme.colors.primaryContainer }}
              labelStyle={{ color: theme.colors.primary, fontWeight: '700', fontSize: 32 }}
            />
          )}
          <Text variant="headlineSmall" style={{ color: theme.colors.onSurface, fontWeight: '700', marginTop: 12 }}>
            {contactName || t('contacts.addContact')}
          </Text>
          {contact?.phoneNumber ? (
            <Text variant="bodyLarge" style={{ color: theme.colors.onSurfaceVariant, marginTop: 2 }}>
              {formatPhoneNumber(contact.phoneNumber)}
            </Text>
          ) : null}
          {contact?.email ? (
            <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant, marginTop: 2 }}>
              {contact.email}
            </Text>
          ) : null}
          {(() => {
            const c = contact as any;
            const chips: React.ReactNode[] = [];
            if (c?.isSpam) {
              chips.push(
                <Chip key="spam" compact icon="shield-alert" style={{ backgroundColor: theme.dark ? '#383232' : '#FEE2E2' }} textStyle={{ color: '#DC2626', fontWeight: '700', fontSize: 12 }}>
                  {t('contacts.possibleSpam', 'ספאם')}
                </Chip>,
              );
            }
            if (c?.consent === true) {
              const srcLabel = c?.consentSource ? ` · ${c.consentSource}` : '';
              chips.push(
                <Chip key="consent-yes" compact icon="check-decagram" style={{ backgroundColor: theme.dark ? '#303733' : '#DCFCE7' }} textStyle={{ color: '#16A34A', fontWeight: '700', fontSize: 12 }}>
                  {t('contacts.consentAgreed', 'הסכים')}{srcLabel}
                </Chip>,
              );
            } else if (c?.consent === false) {
              chips.push(
                <Chip key="consent-no" compact icon="cancel" style={{ backgroundColor: theme.dark ? '#38352c' : '#FEF3C7' }} textStyle={{ color: '#D97706', fontWeight: '700', fontSize: 12 }}>
                  {t('contacts.consentNotAgreed', 'לא הסכים')}
                </Chip>,
              );
            }
            return chips.length > 0 ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 10, justifyContent: 'center', opacity: flagSaving ? 0.5 : 1 }}>
                {chips}
              </View>
            ) : null;
          })()}
        </View>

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
              label="WhatsApp"
              color="#25D366"
              bg="#E8F5E9"
              onPress={handleWhatsApp}
            />
            <ActionButton
              icon="note-plus-outline"
              label={t('phoneCalls.noteShort', 'הערה')}
              color="#9C27B0"
              bg="#F3E5F5"
              onPress={() => setNoteModalVisible(true)}
            />
            <ActionButton
              icon="clipboard-check-outline"
              label={t('tasks.taskShort', 'משימה')}
              color="#FF9800"
              bg="#FFF3E0"
              onPress={() => setAddTaskVisible(true)}
            />
            <ActionButton
              icon="lightning-bolt"
              label={t('chats.quickActionsShort', 'פעולות')}
              color="#2563eb"
              bg="#DBEAFE"
              onPress={() => setQuickActionsVisible(true)}
            />
          </ActionBar>
        ) : null}

        {/* Customers module: "convert to customer", or the customer this contact already belongs to */}
        {!isNew && contact?.phoneNumber ? (
          <CustomerLinkCard
            kind="contact"
            recordKey={contact.phoneNumber}
            customerId={(contact as any).customerId}
            customerName={(contact as any).customerEntityName}
            onConverted={() => { refetchContact(); }}
          />
        ) : null}

        {/* Existing contact: the fields ARE the screen — tap and type, changes save automatically
            (no Edit button). A NEW contact still uses the create modal. */}
        {!isNew ? (
          <Surface style={[styles.card, { backgroundColor: theme.colors.surface }]} elevation={1}>
            {renderFormFields()}
            <Pressable
              onPress={autoSaveState === 'error' || phoneDirty ? () => { flushAutoSave(true); } : undefined}
              style={{ flexDirection, alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 4 }}
            >
              {autoSaveState === 'saving' ? <ActivityIndicator size="small" color={theme.colors.primary} /> : null}
              <Text
                variant="labelMedium"
                style={{
                  color: autoSaveState === 'error' ? theme.colors.error : phoneDirty ? theme.colors.primary : theme.colors.onSurfaceVariant,
                  fontWeight: autoSaveState === 'error' || phoneDirty ? '700' : '400',
                }}
              >
                {autoSaveState === 'saving'
                  ? (isRTL ? 'שומר…' : 'Saving…')
                  : autoSaveState === 'error'
                    ? (isRTL ? 'השמירה נכשלה — הקש לנסות שוב' : 'Save failed — tap to retry')
                    : phoneDirty
                      ? (isRTL ? 'הקש כדי לשמור את שינוי המספר' : 'Tap to save the phone change')
                      : autoSaveState === 'saved'
                        ? (isRTL ? '✓ נשמר' : '✓ Saved')
                        : (isRTL ? 'השינויים נשמרים אוטומטית' : 'Changes are saved automatically')}
              </Text>
            </Pressable>
          </Surface>
        ) : null}

        <Surface style={[styles.card, { backgroundColor: theme.colors.surface }]} elevation={1}>
          {contact?.lastConversationStatus ? (
            <>
              <InfoRow
                icon="chat-processing-outline"
                label={t('contacts.status', 'Status')}
                value={contact.lastConversationStatus}
                theme={theme}
                flexDirection={flexDirection}
                textAlign={textAlign}
              />
            </>
          ) : null}
          {contact?.modifiedOn ? (
            <>
              <Divider style={styles.cardDivider} />
              <InfoRow
                icon="calendar-outline"
                label={t('common.modified', 'Modified')}
                value={formatDate(contact.modifiedOn)}
                theme={theme}
                flexDirection={flexDirection}
                textAlign={textAlign}
              />
            </>
          ) : null}
          {contact?.createdOn ? (
            <>
              <Divider style={styles.cardDivider} />
              <InfoRow
                icon="calendar-plus-outline"
                label={t('common.created', 'Created')}
                value={formatDate(contact.createdOn)}
                theme={theme}
                flexDirection={flexDirection}
                textAlign={textAlign}
              />
            </>
          ) : null}
        </Surface>

        {!isNew ? (
          <>
            <View
              style={[
                styles.tabBar,
                { backgroundColor: theme.colors.surface, borderBottomColor: theme.colors.outline },
              ]}
            >
              {([
                { key: 'timeline' as DetailTab, label: t('contacts.timeline') },
                { key: 'internal' as DetailTab, label: t('internalMessages.tabShort', isRTL ? 'הודעות פנימיות' : 'Internal') },
                { key: 'related' as DetailTab, label: t('contacts.relatedRecords') },
              ]).map((tabItem) => {
                const isActive = activeTab === tabItem.key;
                return (
                  <Pressable
                    key={tabItem.key}
                    style={[
                      styles.tab,
                      isActive && { borderBottomWidth: 3, borderBottomColor: theme.colors.primary },
                    ]}
                    onPress={() => switchTab(tabItem.key)}
                  >
                    <Text
                      variant="titleSmall"
                      numberOfLines={1}
                      style={{
                        color: isActive ? theme.colors.primary : theme.colors.onSurfaceVariant,
                        fontWeight: isActive ? '700' : '500',
                      }}
                    >
                      {tabItem.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {activeTab === 'timeline' ? (
              <TimelineSection
                events={timelineEvents}
                loading={timelineLoading}
                theme={theme}
                t={t}
                lang={lang}
                isRTL={isRTL}
                flexDirection={flexDirection}
                onTogglePin={handleTogglePin}
                onOpenTask={openTaskFromTimeline}
                onCompleteTask={completeTaskFromTimeline}
              />
            ) : activeTab === 'internal' ? (
              <ContactInternalMessages contactPhone={contact?.phoneNumber || ''} />
            ) : (
              <RelatedRecordsSection
                data={relatedRecords}
                loading={relatedLoading}
                theme={theme}
                t={t}
                isRTL={isRTL}
                flexDirection={flexDirection}
                router={router}
              />
            )}
          </>
        ) : null}

        <View style={{ height: 40 }} />
      </ScrollView>

      <Portal>
        <Modal
          visible={editVisible}
          animationType="slide"
          presentationStyle="pageSheet"
          onRequestClose={() => setEditVisible(false)}
        >
          <KeyboardAvoidingView
            behavior="padding"
            style={[styles.modalContainer, { backgroundColor: theme.colors.background, paddingTop: insets.top }]}
          >
            <View
              style={[
                styles.modalHeader,
                { borderBottomColor: theme.colors.outline, flexDirection },
              ]}
            >
              <Pressable onPress={() => setEditVisible(false)}>
                <Text style={{ color: theme.colors.primary, fontSize: 16 }}>
                  {t('common.cancel')}
                </Text>
              </Pressable>
              <Text
                variant="titleMedium"
                style={{ color: theme.colors.onSurface, fontWeight: '700' }}
              >
                {isNew ? t('contacts.addContact') : t('contacts.editContact')}
              </Text>
              <Pressable onPress={handleSave} disabled={saving}>
                {saving ? (
                  <ActivityIndicator size="small" color={theme.colors.primary} />
                ) : (
                  <Text style={{ color: theme.colors.primary, fontSize: 16, fontWeight: '600' }}>
                    {t('common.save')}
                  </Text>
                )}
              </Pressable>
            </View>

            <ScrollView contentContainerStyle={styles.formContent} keyboardShouldPersistTaps="handled">
              {renderFormFields()}
            </ScrollView>
          </KeyboardAvoidingView>
        </Modal>
      </Portal>

      <Portal>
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
              style={styles.noteOverlay}
              onPress={() => { Keyboard.dismiss(); setNoteModalVisible(false); }}
            >
              <Pressable
                onPress={(e) => e.stopPropagation()}
                style={[styles.noteSheet, { backgroundColor: theme.colors.surface, paddingBottom: Math.max(insets.bottom, 12) + 8 }]}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                  <Text
                    variant="titleMedium"
                    style={{ color: theme.colors.onSurface, fontWeight: '700' }}
                  >
                    {t('phoneCalls.addNote')}
                  </Text>
                  <Pressable onPress={() => { Keyboard.dismiss(); setNoteModalVisible(false); setNoteText(''); }} hitSlop={8}>
                    <MaterialCommunityIcons name="close" size={22} color={theme.colors.onSurfaceVariant} />
                  </Pressable>
                </View>
                <TextInput
                  value={noteText}
                  onChangeText={setNoteText}
                  placeholder={t('phoneCalls.noteHint', 'Write a note...')}
                  placeholderTextColor={theme.custom?.placeholder || '#999'}
                  multiline
                  autoFocus
                  style={[
                    styles.noteInput,
                    {
                      backgroundColor: theme.custom?.inputBackground || theme.colors.surfaceVariant,
                      color: theme.colors.onSurface,
                      borderColor: theme.colors.outline,
                      textAlign,
                      writingDirection,
                    },
                  ]}
                />
                <NoteAttachmentRow
                  attachment={noteAttachment}
                  onAttach={setNoteAttachment}
                  onRemove={() => setNoteAttachment(null)}
                  primaryColor={theme.colors.primary}
                />
                <View style={[styles.noteActions, { flexDirection }]}>
                  <Button
                    mode="outlined"
                    onPress={() => { Keyboard.dismiss(); setNoteModalVisible(false); setNoteText(''); setNoteAttachment(null); }}
                    style={{ minWidth: 100, borderRadius: 10 }}
                    textColor={theme.colors.onSurface}
                  >
                    {t('common.cancel')}
                  </Button>
                  <Button
                    mode="contained"
                    onPress={() => { Keyboard.dismiss(); handleAddNote(); }}
                    loading={addingNote}
                    disabled={(!noteText.trim() && !noteAttachment) || addingNote}
                    style={{ minWidth: 100, borderRadius: 10, backgroundColor: theme.colors.primary }}
                    textColor="#FFFFFF"
                  >
                    {t('common.save')}
                  </Button>
                </View>
              </Pressable>
            </Pressable>
          </KeyboardAvoidingView>
        </Modal>
      </Portal>

      <Portal>
        <Modal
          visible={consentModalVisible}
          transparent
          animationType="fade"
          onRequestClose={() => setConsentModalVisible(false)}
        >
          <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
            <Pressable
              style={styles.noteOverlay}
              onPress={() => { Keyboard.dismiss(); setConsentModalVisible(false); }}
            >
              <Pressable
                onPress={(e) => e.stopPropagation()}
                style={[styles.noteSheet, { backgroundColor: theme.colors.surface, paddingBottom: Math.max(insets.bottom, 12) + 8 }]}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                  <Text variant="titleMedium" style={{ color: theme.colors.onSurface, fontWeight: '700' }}>
                    {t('contacts.documentConsent', 'תעד הסכמה לדיוור')}
                  </Text>
                  <Pressable onPress={() => { Keyboard.dismiss(); setConsentModalVisible(false); }} hitSlop={8}>
                    <MaterialCommunityIcons name="close" size={22} color={theme.colors.onSurfaceVariant} />
                  </Pressable>
                </View>

                <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 420 }}>
                  <Text variant="labelLarge" style={{ color: theme.colors.onSurfaceVariant, marginBottom: 8, textAlign }}>
                    {t('contacts.consentSource', 'מקור ההסכמה')}
                  </Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {([
                      ['manual', t('contacts.consentSourceManual', 'ידני')],
                      ['website_form', t('contacts.consentSourceWebsite', 'טופס באתר')],
                      ['phone_call', t('contacts.consentSourcePhone', 'שיחת טלפון')],
                      ['physical_form', t('contacts.consentSourcePhysical', 'טופס פיזי')],
                      ['event_registration', t('contacts.consentSourceEvent', 'הרשמה לאירוע')],
                      ['whatsapp_optin', t('contacts.consentSourceWhatsapp', 'אישור וואטסאפ')],
                      ['other', t('contacts.consentSourceOther', 'אחר')],
                    ] as [string, string][]).map(([val, label]) => {
                      const selected = consentSource === val;
                      return (
                        <Pressable
                          key={val}
                          onPress={() => setConsentSource(val)}
                          style={{
                            paddingVertical: 6,
                            paddingHorizontal: 12,
                            borderRadius: 16,
                            borderWidth: 1,
                            backgroundColor: selected ? theme.colors.primary : theme.colors.surfaceVariant,
                            borderColor: selected ? theme.colors.primary : theme.colors.outline,
                          }}
                        >
                          <Text style={{ fontSize: 12, fontWeight: selected ? '700' : '500', color: selected ? '#FFFFFF' : theme.colors.onSurface }}>
                            {label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>

                  {consentSource === 'other' ? (
                    <TextInput
                      value={consentCustomSource}
                      onChangeText={setConsentCustomSource}
                      placeholder={t('contacts.consentSourceCustomHint', 'הקלד מקור הסכמה...')}
                      placeholderTextColor={theme.custom?.placeholder || '#999'}
                      style={[
                        styles.noteInput,
                        {
                          minHeight: 44,
                          marginTop: 10,
                          backgroundColor: theme.custom?.inputBackground || theme.colors.surfaceVariant,
                          color: theme.colors.onSurface,
                          borderColor: theme.colors.outline,
                          textAlign,
                          writingDirection,
                        },
                      ]}
                    />
                  ) : null}

                  <Text variant="labelLarge" style={{ color: theme.colors.onSurfaceVariant, marginTop: 18, marginBottom: 8, textAlign }}>
                    {t('contacts.consentType', 'סוג ההסכמה')}
                  </Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {([
                      ['Explicit', `🟢 ${t('contacts.consentTypeExplicit', 'הסכמה מפורשת')}`],
                      ['ExistingCustomer', `🟡 ${t('contacts.consentTypeExisting', 'לקוח קיים')}`],
                      ['CTWA', `🟡 ${t('contacts.consentTypeCtwa', 'פתח שיחה ממודעה')}`],
                      ['Unknown', `⚪ ${t('contacts.consentTypeUnknown', 'לא ידוע')}`],
                    ] as [string, string][]).map(([val, label]) => {
                      const selected = consentType === val;
                      return (
                        <Pressable
                          key={val}
                          onPress={() => setConsentType(val)}
                          style={{
                            paddingVertical: 6,
                            paddingHorizontal: 12,
                            borderRadius: 16,
                            borderWidth: 1,
                            backgroundColor: selected ? theme.colors.primary : theme.colors.surfaceVariant,
                            borderColor: selected ? theme.colors.primary : theme.colors.outline,
                          }}
                        >
                          <Text style={{ fontSize: 12, fontWeight: selected ? '700' : '500', color: selected ? '#FFFFFF' : theme.colors.onSurface }}>
                            {label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </ScrollView>

                <View style={[styles.noteActions, { flexDirection }]}>
                  <Button
                    mode="outlined"
                    onPress={() => { Keyboard.dismiss(); setConsentModalVisible(false); }}
                    style={{ minWidth: 100, borderRadius: 10 }}
                    textColor={theme.colors.onSurface}
                  >
                    {t('common.cancel')}
                  </Button>
                  <Button
                    mode="contained"
                    onPress={() => { Keyboard.dismiss(); handleSaveConsent(); }}
                    loading={flagSaving}
                    disabled={flagSaving || (consentSource === 'other' && !consentCustomSource.trim())}
                    style={{ minWidth: 100, borderRadius: 10, backgroundColor: theme.colors.primary }}
                    textColor="#FFFFFF"
                  >
                    {t('contacts.saveConsent', 'שמור הסכמה')}
                  </Button>
                </View>
              </Pressable>
            </Pressable>
          </KeyboardAvoidingView>
        </Modal>
      </Portal>

      <MediaPanel
        visible={mediaPanelVisible}
        onClose={() => setMediaPanelVisible(false)}
        contactPhone={contact?.phoneNumber || ''}
        organization={organization}
        wabaNumbers={user?.wabaNumbers && user.wabaNumbers.length > 1 ? user.wabaNumbers : undefined}
      />

      {/* Quick actions — the CRM actions the chat's ⋮ → Quick actions offers that this screen lacked
          (note / task / media / owner / tags already live on this screen). */}
      <Modal
        visible={quickActionsVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setQuickActionsVisible(false)}
      >
        <Pressable style={styles.quickOverlay} onPress={() => setQuickActionsVisible(false)}>
          <Pressable
            style={[styles.quickSheet, { backgroundColor: theme.colors.surface, paddingBottom: Math.max(insets.bottom, 12) + 12 }]}
            onPress={(e) => e.stopPropagation()}
          >
            <View style={[styles.quickHeader, { flexDirection }]}>
              <Text variant="titleMedium" style={{ fontWeight: '700', color: theme.colors.onSurface, flex: 1, textAlign }}>
                {t('chats.quickActions', 'פעולות מהירות')}
              </Text>
              <IconButton accessibilityLabel="close" icon="close" size={20} onPress={() => setQuickActionsVisible(false)} />
            </View>
            <View style={styles.quickGrid}>
              {(() => {
                const phone = contact?.phoneNumber || '';
                const prefill = { prefillContactName: contactName };
                const go = (pathname: string, params: Record<string, any>) => {
                  setQuickActionsVisible(false);
                  router.push({ pathname, params } as any);
                };
                const items: { icon: string; label: string; color: string; action: () => void }[] = [
                  { icon: 'account-plus-outline', label: t('leads.createLead', 'צור ליד'), color: '#4CAF50', action: () => go('/(tabs)/leads/[id]', { id: 'new', contactPhone: phone, ...prefill }) },
                  { icon: 'ticket-outline', label: t('cases.createCase', 'צור פנייה'), color: '#9C27B0', action: () => go('/(tabs)/more/cases/[id]', { id: 'new', contactPhone: phone, ...prefill }) },
                  { icon: 'file-document-plus-outline', label: isRTL ? 'הצעת מחיר' : 'Quote', color: '#2563eb', action: () => go('/(tabs)/more/quotes/[id]', { id: 'new', prefillContactPhone: phone, ...prefill }) },
                  { icon: 'cash-fast', label: isRTL ? 'בקשת תשלום' : 'Request payment', color: '#16a34a', action: () => { setQuickActionsVisible(false); setPaymentSheetVisible(true); } },
                  { icon: 'receipt', label: isRTL ? 'חשבונית' : 'Invoice', color: '#0d9488', action: () => go('/(tabs)/more/invoices/[id]', { id: 'new', prefillContactPhone: phone, ...prefill }) },
                ];
                return items.map((item) => (
                  <Pressable
                    key={item.label}
                    onPress={item.action}
                    style={({ pressed }) => [styles.quickItem, pressed && { opacity: 0.7 }]}
                  >
                    <View style={[styles.quickItemIcon, { backgroundColor: `${item.color}22` }]}>
                      <MaterialCommunityIcons name={item.icon as any} size={26} color={item.color} />
                    </View>
                    <Text style={{ color: theme.colors.onSurface, fontSize: 12, textAlign: 'center', marginTop: 6 }} numberOfLines={2}>
                      {item.label}
                    </Text>
                  </Pressable>
                ));
              })()}
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      <SendPaymentLinkSheet
        visible={paymentSheetVisible}
        onDismiss={() => setPaymentSheetVisible(false)}
        user={user}
        customerName={contactName}
        customerPhone={contact?.phoneNumber || ''}
      />

      <AddTaskSheet
        visible={addTaskVisible}
        onDismiss={() => setAddTaskVisible(false)}
        onCreated={() => { if (activeTab === 'timeline') fetchTimeline().catch(() => {}); }}
        organization={organization}
        user={user}
        relatedPhone={contact?.phoneNumber || ''}
        relatedTo={{
          type: 'contact',
          entityId: contact?.phoneNumber || contact?.id || '',
          entityName: contactName,
        }}
        defaultTitle={contactName ? `${t('contacts.phoneCall')} - ${contactName}` : undefined}
      />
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
}: {
  icon: React.ComponentProps<typeof MaterialCommunityIcons>['name'];
  label: string;
  value: string;
  theme: any;
  flexDirection: 'row' | 'row-reverse';
  textAlign: 'left' | 'right';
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
        <Text variant="bodyMedium" style={{ color: theme.colors.onSurface, textAlign, fontWeight: '500' }}>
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
  autoCapitalize,
  errorText,
}: {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  theme: any;
  textAlign: 'left' | 'right';
  writingDirection: 'ltr' | 'rtl';
  multiline?: boolean;
  keyboardType?: TextInput['props']['keyboardType'];
  autoCapitalize?: TextInput['props']['autoCapitalize'];
  errorText?: string;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.formField}>
      <Text variant="labelMedium" style={{ color: focused ? theme.colors.primary : theme.colors.onSurfaceVariant, marginBottom: 6, fontWeight: '600', fontSize: 13 }}>
        {label}
      </Text>
      <TextInput
        value={value}
        onChangeText={onChangeText}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={[
          styles.formInput,
          {
            backgroundColor: theme.colors.surface,
            color: theme.colors.onSurface,
            textAlign,
            writingDirection,
            borderColor: errorText ? theme.colors.error : focused ? theme.colors.primary : theme.colors.outline,
            borderWidth: focused ? 1.5 : 1,
          },
          multiline && { height: 100, textAlignVertical: 'top' },
        ]}
        placeholderTextColor={theme.custom.placeholder}
        multiline={multiline}
        keyboardType={keyboardType}
        autoCapitalize={autoCapitalize}
        returnKeyType={multiline ? 'default' : 'next'}
        blurOnSubmit={!multiline}
      />
      {errorText ? (
        <Text variant="labelSmall" style={{ color: theme.colors.error, marginTop: 4, textAlign }}>
          {errorText}
        </Text>
      ) : null}
    </View>
  );
}

const TIMELINE_TYPE_CONFIG: Record<string, { icon: string; color: string }> = {
  note: { icon: 'note-text', color: '#9C27B0' },
  internal_mention: { icon: 'at', color: '#FF9800' },
  assign: { icon: 'account-switch', color: '#2196F3' },
  'email sent': { icon: 'email-outline', color: '#4CAF50' },
  'event created': { icon: 'calendar', color: '#00BCD4' },
  task_created: { icon: 'clipboard-check-outline', color: '#FF9800' },
  task_completed: { icon: 'check-circle', color: '#4CAF50' },
  task_status_change: { icon: 'clipboard-text-clock', color: '#FF9800' },
  lead_created: { icon: 'account-plus', color: '#2e6155' },
  lead_updated: { icon: 'account-edit', color: '#2e6155' },
  stage_change: { icon: 'swap-horizontal', color: '#9C27B0' },
  lead_won: { icon: 'trophy', color: '#4CAF50' },
  lead_lost: { icon: 'close-circle', color: '#F44336' },
  'open conversation': { icon: 'chat-outline', color: '#2196F3' },
  status_change: { icon: 'swap-vertical', color: '#FF9800' },
  outbound_phone_call_initiated: { icon: 'phone-outgoing', color: '#4CAF50' },
};

type TimelineFilterKey = 'all' | 'notes' | 'email' | 'tasks' | 'calendar' | 'lead' | 'system';

const TIMELINE_FILTERS: { key: TimelineFilterKey; label: string; icon: string }[] = [
  { key: 'all', label: 'הכל', icon: 'format-list-bulleted' },
  { key: 'notes', label: 'הערות', icon: 'note-text' },
  { key: 'email', label: 'מייל', icon: 'email-outline' },
  { key: 'tasks', label: 'משימות', icon: 'clipboard-check-outline' },
  { key: 'calendar', label: 'יומן', icon: 'calendar' },
  { key: 'lead', label: 'ליד', icon: 'account-convert' },
  { key: 'system', label: 'מערכת', icon: 'cog-outline' },
];

function getTimelineFilterGroup(entry: any): TimelineFilterKey {
  const t = (entry?.TimelineType || entry?.timelineType || '').toLowerCase();
  if (t === 'note' || t === 'internal_mention') return 'notes';
  if (t === 'email sent' || t === 'email campaign sent') return 'email';
  if (t.startsWith('task_')) return 'tasks';
  if (t === 'event created') return 'calendar';
  if (t === 'stage_change' || t.startsWith('lead_')) return 'lead';
  return 'system';
}

const isEntryPinned = (e: any) => !!(e?.isPinned || e?.IsPinned);
const isNoteEntry = (e: any) => {
  const type = (e?.TimelineType || e?.timelineType || '').toLowerCase();
  return type === 'note' || type === 'internal_mention';
};

function TimelineSection({
  events,
  loading,
  theme,
  t,
  lang,
  isRTL,
  flexDirection,
  onTogglePin,
  onOpenTask,
  onCompleteTask,
}: {
  events: any[];
  loading: boolean;
  theme: any;
  t: any;
  lang: 'en' | 'he';
  isRTL: boolean;
  flexDirection: 'row' | 'row-reverse';
  onTogglePin: (entry: any) => void;
  onOpenTask?: (taskId: string) => void;
  onCompleteTask?: (taskId: string) => Promise<void> | void;
}) {
  const [activeFilter, setActiveFilter] = useState<TimelineFilterKey>('all');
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
      <View style={styles.sectionEmpty}>
        <ActivityIndicator size="small" color={theme.colors.primary} />
      </View>
    );
  }

  if (events.length === 0) {
    return (
      <View style={styles.sectionEmpty}>
        <MaterialCommunityIcons
          name="timeline-clock-outline"
          size={48}
          color={theme.colors.onSurfaceVariant}
          style={{ opacity: 0.35 }}
        />
        <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant, marginTop: 8 }}>
          {t('timeline.noEvents')}
        </Text>
      </View>
    );
  }

  const counts: Record<TimelineFilterKey, number> = { all: events.length, notes: 0, email: 0, tasks: 0, calendar: 0, lead: 0, system: 0 };
  events.forEach((e) => { counts[getTimelineFilterGroup(e)]++; });

  const visibleFilters = TIMELINE_FILTERS.filter((f) => f.key === 'all' || counts[f.key] > 0);

  const filteredRaw = activeFilter === 'all' ? events : events.filter((e) => getTimelineFilterGroup(e) === activeFilter);
  // Pinned notes float to the top (most-recently-pinned first); everything else keeps order.
  const pinnedEntries = filteredRaw
    .filter(isEntryPinned)
    .sort(
      (a, b) =>
        new Date(b.pinnedOn || b.PinnedOn || b.createdOn || 0).getTime() -
        new Date(a.pinnedOn || a.PinnedOn || a.createdOn || 0).getTime(),
    );
  const normalEntries = filteredRaw.filter((e) => !isEntryPinned(e));
  const filtered = [...pinnedEntries, ...normalEntries];

  return (
    <View style={styles.sectionContent}>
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

      {pinnedEntries.length > 0 && (
        <View style={[styles.pinnedHeader, { flexDirection: rtlRow(isRTL) }]}>
          <MaterialCommunityIcons name="pin" size={14} color="#f59e0b" />
          <Text variant="labelSmall" style={{ color: '#b45309', fontWeight: '700' }}>
            {t('timeline.pinned', isRTL ? 'נעוץ' : 'Pinned')} {pinnedEntries.length}/{MAX_PINNED_NOTES}
          </Text>
        </View>
      )}

      {filtered.map((event, idx) => {
        const id = event.TimelineId || event.timelineId || event.id || String(idx);
        const type = (event.TimelineType || event.timelineType || 'note').toLowerCase();
        const config = TIMELINE_TYPE_CONFIG[type] || { icon: 'circle-small', color: theme.colors.primary };
        const note = event.note || event.Note || '';
        const createdBy = event.createdByName || event.CreatedByName || '';
        const createdOn = event.createdOn || event.CreatedOn || '';
        const crossLabel = event._crossEntitySource ? `[${event._crossEntityLabel || event._crossEntitySource}]` : '';
        const pinned = isEntryPinned(event);
        const canPin = isNoteEntry(event);
        const showPinnedDivider = pinnedEntries.length > 0 && idx === pinnedEntries.length;

        return (
          <React.Fragment key={id}>
          {showPinnedDivider && <View style={[styles.pinnedDivider, { backgroundColor: theme.colors.outline }]} />}
          <View style={[styles.timelineItem, { flexDirection }, pinned && { backgroundColor: 'rgba(245,158,11,0.06)', borderRadius: 10, padding: 6 }]}>
            <View style={[styles.timelineDot, { backgroundColor: config.color }]}>
              <MaterialCommunityIcons name={config.icon as any} size={12} color="#FFF" />
            </View>
            <View style={[styles.timelineBody, { alignItems: rtlStart(isRTL) }]}>
              <View style={{ flexDirection: rtlRow(isRTL), alignItems: 'center', gap: 6, width: '100%' }}>
                <Text variant="labelSmall" style={{ color: config.color, fontWeight: '600', textTransform: 'capitalize', textAlign: isRTL ? 'right' : 'left' }}>
                  {type.replace(/_/g, ' ')}
                </Text>
                {crossLabel ? (
                  <Text variant="labelSmall" style={{ color: '#9C27B0', fontWeight: '500', fontSize: 12 }}>
                    {crossLabel}
                  </Text>
                ) : null}
                <View style={{ flex: 1 }} />
                {canPin ? (
                  <Pressable
                    onPress={() => onTogglePin(event)}
                    hitSlop={8}
                    style={{ padding: 2 }}
                  >
                    <MaterialCommunityIcons
                      name={pinned ? 'pin' : 'pin-outline'}
                      size={16}
                      color={pinned ? '#f59e0b' : theme.colors.onSurfaceVariant}
                    />
                  </Pressable>
                ) : null}
              </View>
              {note ? (
                <Text variant="bodySmall" style={{ color: theme.colors.onSurface, marginTop: 2, textAlign: isRTL ? 'right' : 'left', writingDirection: isRTL ? 'rtl' : 'ltr', width: '100%' }}>
                  {note}
                </Text>
              ) : null}
              <View style={{ flexDirection, gap: 8, marginTop: 4 }}>
                {createdBy ? (
                  <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
                    {createdBy}
                  </Text>
                ) : null}
                {createdOn ? (
                  <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
                    {formatRelativeTime(createdOn, lang)}
                  </Text>
                ) : null}
              </View>
              {(() => {
                const taskId = event.taskId || event.TaskId || (type.startsWith('task') ? (event.entityId || event.relatedId) : '');
                const isTask = type.startsWith('task') && !!taskId;
                if (!isTask) return null;
                const taskDone = type === 'task_completed' || (event.taskStatus || event.TaskStatus || '').toLowerCase() === 'completed';
                return (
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
                );
              })()}
            </View>
          </View>
          </React.Fragment>
        );
      })}
    </View>
  );
}

const RELATED_TYPE_ICONS: Record<string, { icon: string; color: string }> = {
  leads: { icon: 'account-convert', color: '#2e6155' },
  quotes: { icon: 'file-document-outline', color: '#8b5cf6' },
  tasks: { icon: 'clipboard-check-outline', color: '#FF9800' },
  cases: { icon: 'briefcase-outline', color: '#FF6B35' },
};

function RelatedRecordsSection({
  data,
  loading,
  theme,
  t,
  isRTL,
  flexDirection,
  router,
}: {
  data: { tables: any[]; leads: any[]; quotes?: any[]; calls?: any[]; cases?: any[]; orders?: any[]; payments?: any[] };
  loading: boolean;
  theme: any;
  t: any;
  isRTL: boolean;
  flexDirection: 'row' | 'row-reverse';
  router: any;
}) {
  const orgId = useAuthStore((s) => s.user?.organization) || '';
  const [openCallId, setOpenCallId] = useState<string | null>(null);
  const [activeType, setActiveType] = useState<string>('all');
  if (loading) {
    return (
      <View style={styles.sectionEmpty}>
        <ActivityIndicator size="small" color={theme.colors.primary} />
      </View>
    );
  }

  const hasLeads = (data.leads?.length ?? 0) > 0;
  const hasQuotes = (data.quotes?.length ?? 0) > 0;
  const hasTables = (data.tables?.length ?? 0) > 0;
  const hasCalls = (data.calls?.length ?? 0) > 0;
  const hasCases = (data.cases?.length ?? 0) > 0;
  const hasOrders = (data.orders?.length ?? 0) > 0;
  const hasPayments = (data.payments?.length ?? 0) > 0;
  const hasAny = hasLeads || hasQuotes || hasTables || hasCalls || hasCases || hasOrders || hasPayments;

  // Type picker: only the types this contact actually has records of.
  const typeChips = [
    { key: 'leads', label: t('tabs.leads'), icon: 'account-convert', count: data.leads?.length ?? 0 },
    { key: 'cases', label: t('contacts.relatedCases', 'פניות'), icon: 'briefcase-outline', count: data.cases?.length ?? 0 },
    { key: 'quotes', label: t('tabs.quotes'), icon: 'file-document-outline', count: data.quotes?.length ?? 0 },
    { key: 'payments', label: t('contacts.relatedPayments', 'סליקה'), icon: 'credit-card-outline', count: data.payments?.length ?? 0 },
    { key: 'calls', label: t('phoneCalls.title'), icon: 'phone-log', count: data.calls?.length ?? 0 },
    { key: 'orders', label: t('contacts.relatedOrders', 'הזמנות'), icon: 'cart-outline', count: data.orders?.length ?? 0 },
    { key: 'tables', label: t('contacts.relatedTables', 'טבלאות'), icon: 'table-large', count: data.tables?.length ?? 0 },
  ].filter((c) => c.count > 0);
  const selectedType = activeType === 'all' || typeChips.some((c) => c.key === activeType) ? activeType : 'all';
  const show = (k: string) => selectedType === 'all' || selectedType === k;

  if (!hasAny) {
    return (
      <View style={styles.sectionEmpty}>
        <MaterialCommunityIcons
          name="link-variant"
          size={48}
          color={theme.colors.onSurfaceVariant}
          style={{ opacity: 0.35 }}
        />
        <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant, marginTop: 8 }}>
          {t('common.noResults')}
        </Text>
      </View>
    );
  }

  return (
    <View style={styles.sectionContent}>
      {typeChips.length > 1 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.timelineFilterBar} contentContainerStyle={{ gap: 6, paddingHorizontal: 4 }}>
          {[{ key: 'all', label: t('common.all'), icon: 'view-grid-outline', count: 0 }, ...typeChips].map((f) => {
            const isActive = selectedType === f.key;
            return (
              <Pressable
                key={f.key}
                onPress={() => setActiveType(f.key)}
                style={[styles.timelineFilterChip, { backgroundColor: isActive ? theme.colors.primary : theme.colors.surfaceVariant }]}
              >
                <MaterialCommunityIcons name={f.icon as any} size={14} color={isActive ? '#fff' : theme.colors.onSurfaceVariant} />
                <Text style={[styles.timelineFilterLabel, { color: isActive ? '#fff' : theme.colors.onSurfaceVariant }]}>{f.label}</Text>
                {f.key !== 'all' && (
                  <Text style={[styles.timelineFilterCount, { color: isActive ? '#fff' : theme.colors.onSurfaceVariant }]}>{f.count}</Text>
                )}
              </Pressable>
            );
          })}
        </ScrollView>
      )}

      {hasLeads && show('leads') ? (
        <View style={{ marginBottom: 16 }}>
          <View style={[styles.relatedHeader, { flexDirection }]}>
            <MaterialCommunityIcons name="account-convert" size={18} color="#2e6155" />
            <Text variant="titleSmall" style={{ color: theme.colors.onSurface, fontWeight: '700' }}>
              {t('tabs.leads')} ({data.leads.length})
            </Text>
          </View>
          {data.leads.map((lead: any) => (
            <Pressable
              key={lead.id}
              onPress={() => {
                useLeadStore.getState().setSelectedLead(lead);
                router.push({ pathname: '/(tabs)/leads/[id]', params: { id: lead.id } });
              }}
              style={[styles.relatedCard, { backgroundColor: theme.colors.surfaceVariant, flexDirection }]}
            >
              <View style={{ flex: 1 }}>
                <Text variant="bodyMedium" style={{ color: theme.colors.onSurface, fontWeight: '600', textAlign: isRTL ? 'right' : 'left' }}>
                  {lead.title || lead.leadTitle || t('leads.lead')}
                </Text>
                <View style={{ flexDirection: 'row', gap: 8, marginTop: 3, flexWrap: 'wrap' }}>
                  {(lead.stageName || lead.stage) ? (
                    <View style={{ backgroundColor: '#2e615520', borderRadius: 8, paddingHorizontal: 6, paddingVertical: 2 }}>
                      <Text variant="labelSmall" style={{ color: '#2e6155', fontWeight: '600' }}>
                        {lead.stageName || lead.stage}
                      </Text>
                    </View>
                  ) : null}
                  {lead.value ? (
                    <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
                      {lead.currency || '₪'}{lead.value}
                    </Text>
                  ) : null}
                  {lead.status ? (
                    <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
                      {lead.status}
                    </Text>
                  ) : null}
                </View>
              </View>
              <MaterialCommunityIcons
                name={isRTL ? 'chevron-left' : 'chevron-right'}
                size={18}
                color={theme.colors.onSurfaceVariant}
              />
            </Pressable>
          ))}
        </View>
      ) : null}

      {hasCases && show('cases') ? (
        <View style={{ marginBottom: 16 }}>
          <View style={[styles.relatedHeader, { flexDirection }]}>
            <MaterialCommunityIcons name="briefcase-outline" size={18} color="#FF6B35" />
            <Text variant="titleSmall" style={{ color: theme.colors.onSurface, fontWeight: '700' }}>
              {t('contacts.relatedCases', 'פניות')} ({data.cases?.length ?? 0})
            </Text>
          </View>
          {(data.cases ?? []).map((c: any) => (
            <Pressable
              key={c.id}
              onPress={() => router.push({ pathname: '/(tabs)/more/cases/[id]', params: { id: c.id } } as any)}
              style={[styles.relatedCard, { backgroundColor: theme.colors.surfaceVariant, flexDirection }]}
            >
              <View style={{ flex: 1 }}>
                <Text variant="bodyMedium" style={{ color: theme.colors.onSurface, fontWeight: '600', textAlign: isRTL ? 'right' : 'left' }}>
                  {c.title || c.subject || c.caseNumber || c.id}
                </Text>
                <View style={{ flexDirection: 'row', gap: 8, marginTop: 3, flexWrap: 'wrap' }}>
                  {(c.stageName || c.statusName || c.status) ? (
                    <View style={{ backgroundColor: '#FF6B3520', borderRadius: 8, paddingHorizontal: 6, paddingVertical: 2 }}>
                      <Text variant="labelSmall" style={{ color: '#FF6B35', fontWeight: '600' }}>
                        {c.stageName || c.statusName || c.status}
                      </Text>
                    </View>
                  ) : null}
                  {(c.createdOn || c.createdAt) ? (
                    <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
                      {formatDate(c.createdOn || c.createdAt)}
                    </Text>
                  ) : null}
                </View>
              </View>
              <MaterialCommunityIcons name={isRTL ? 'chevron-left' : 'chevron-right'} size={18} color={theme.colors.onSurfaceVariant} />
            </Pressable>
          ))}
        </View>
      ) : null}

      {hasQuotes && show('quotes') ? (
        <View style={{ marginBottom: 16 }}>
          <View style={[styles.relatedHeader, { flexDirection }]}>
            <MaterialCommunityIcons name="file-document-outline" size={18} color="#8b5cf6" />
            <Text variant="titleSmall" style={{ color: theme.colors.onSurface, fontWeight: '700' }}>
              {t('tabs.quotes')} ({data.quotes?.length ?? 0})
            </Text>
          </View>
          {(data.quotes ?? []).map((quote: any) => (
            <Pressable
              key={quote.id}
              onPress={() => router.push({ pathname: '/(tabs)/more/quotes/[id]', params: { id: quote.id } })}
              style={[styles.relatedCard, { backgroundColor: theme.colors.surfaceVariant, flexDirection }]}
            >
              <View style={{ flex: 1 }}>
                <Text variant="bodyMedium" style={{ color: theme.colors.onSurface, fontWeight: '600', textAlign: isRTL ? 'right' : 'left' }}>
                  {quote.title || quote.quoteNumber || quote.id}
                </Text>
                <View style={{ flexDirection: 'row', gap: 8, marginTop: 3, flexWrap: 'wrap' }}>
                  {quote.status ? (
                    <View style={{ backgroundColor: '#8b5cf620', borderRadius: 8, paddingHorizontal: 6, paddingVertical: 2 }}>
                      <Text variant="labelSmall" style={{ color: '#8b5cf6', fontWeight: '600' }}>
                        {quote.status}
                      </Text>
                    </View>
                  ) : null}
                  {quote.total != null ? (
                    <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
                      {quote.total} {quote.currency || '₪'}
                    </Text>
                  ) : null}
                  {quote.createdOn ? (
                    <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
                      {formatDate(quote.createdOn)}
                    </Text>
                  ) : null}
                </View>
              </View>
              <MaterialCommunityIcons
                name={isRTL ? 'chevron-left' : 'chevron-right'}
                size={18}
                color={theme.colors.onSurfaceVariant}
              />
            </Pressable>
          ))}
        </View>
      ) : null}
      {hasPayments && show('payments') ? (
        <View style={{ marginBottom: 16 }}>
          <View style={[styles.relatedHeader, { flexDirection }]}>
            <MaterialCommunityIcons name="credit-card-outline" size={18} color="#0ea5e9" />
            <Text variant="titleSmall" style={{ color: theme.colors.onSurface, fontWeight: '700' }}>
              {t('contacts.relatedPayments', 'סליקה')} ({data.payments?.length ?? 0})
            </Text>
          </View>
          {(data.payments ?? []).map((p: any, i: number) => {
            const paid = p.status === 'paid';
            const color = paid ? '#2A9D8F' : p.status === 'failed' ? '#E63946' : '#f59e0b';
            const label = paid ? t('contacts.paymentPaid', 'שולם') : p.status === 'failed' ? t('contacts.paymentFailed', 'נכשל') : t('contacts.paymentPending', 'ממתין');
            const raw = p.paidAt || p.createdAt;
            const sec = raw && typeof raw === 'object' ? raw._seconds : null;
            const when = sec ? formatDate(new Date(sec * 1000).toISOString()) : typeof raw === 'string' ? formatDate(raw) : '';
            return (
              <View key={p.id || p.transactionId || i} style={[styles.relatedCard, { backgroundColor: theme.colors.surfaceVariant, flexDirection }]}>
                <View style={{ flex: 1 }}>
                  <Text variant="bodyMedium" style={{ color: theme.colors.onSurface, fontWeight: '600', textAlign: isRTL ? 'right' : 'left' }}>
                    ₪{p.amount}{p.description ? ` · ${p.description}` : ''}
                  </Text>
                  <View style={{ flexDirection: 'row', gap: 8, marginTop: 3, flexWrap: 'wrap' }}>
                    <View style={{ backgroundColor: color + '20', borderRadius: 8, paddingHorizontal: 6, paddingVertical: 2 }}>
                      <Text variant="labelSmall" style={{ color, fontWeight: '600' }}>{label}</Text>
                    </View>
                    {p.invoiceNumber ? (
                      <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>#{p.invoiceNumber}</Text>
                    ) : null}
                    {when ? (
                      <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>{when}</Text>
                    ) : null}
                  </View>
                </View>
              </View>
            );
          })}
        </View>
      ) : null}

      {hasCalls && show('calls') ? (
        <View style={{ marginBottom: 16 }}>
          <View style={[styles.relatedHeader, { flexDirection }]}>
            <MaterialCommunityIcons name="phone-log" size={18} color="#2e6155" />
            <Text variant="titleSmall" style={{ color: theme.colors.onSurface, fontWeight: '700' }}>
              {t('phoneCalls.title')} ({data.calls?.length ?? 0})
            </Text>
          </View>
          {(data.calls ?? []).map((call: any) => {
            const missed = call.status === 'missed';
            const icon = missed ? 'phone-missed' : call.direction === 'inbound' ? 'phone-incoming' : 'phone-outgoing';
            const color = missed ? '#E63946' : call.direction === 'inbound' ? '#2A9D8F' : '#2e6155';
            const when = call.createdAt ? formatDate(/[zZ]|[+-]\d{2}:?\d{2}$/.test(call.createdAt) ? call.createdAt : call.createdAt + 'Z', 'dd/MM/yyyy HH:mm') : '';
            return (
              <React.Fragment key={call.id}>
              <Pressable
                onPress={() => setOpenCallId((cur) => (cur === call.id ? null : call.id))}
                style={[styles.relatedCard, { backgroundColor: theme.colors.surfaceVariant, flexDirection }]}
              >
                <MaterialCommunityIcons name={icon as any} size={20} color={color} />
                <View style={{ flex: 1 }}>
                  <Text variant="bodyMedium" style={{ color: theme.colors.onSurface, fontWeight: '600', textAlign: isRTL ? 'right' : 'left' }}>
                    {t(call.direction === 'inbound' ? 'phoneCalls.inbound' : 'phoneCalls.outbound')} · {formatPhoneNumber(call.phoneNumber)}
                  </Text>
                  <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant, marginTop: 2, textAlign: isRTL ? 'right' : 'left' }}>
                    {when}{call.duration > 0 ? ` · ${Math.floor(call.duration / 60)}:${String(call.duration % 60).padStart(2, '0')}` : ''}
                    {call.agentName && !/^gambot$/i.test(call.agentName) ? ` · ${call.agentName}` : ''}
                  </Text>
                </View>
                {call.recordingUrl ? (
                  <MaterialCommunityIcons name="microphone" size={18} color="#FF6B35" />
                ) : null}
                <MaterialCommunityIcons name={openCallId === call.id ? 'chevron-up' : 'chevron-down'} size={20} color={theme.colors.onSurfaceVariant} />
              </Pressable>
              {openCallId === call.id ? (
                <View style={{ paddingHorizontal: 4, paddingBottom: 8 }}>
                  <CallDetailPanel call={call} org={orgId} isRTL={isRTL} t={t} themeColors={theme.colors} hideContactLink />
                </View>
              ) : null}
              </React.Fragment>
            );
          })}
        </View>
      ) : null}

      {hasOrders && show('orders') ? (
        <View style={{ marginBottom: 16 }}>
          <View style={[styles.relatedHeader, { flexDirection }]}>
            <MaterialCommunityIcons name="cart-outline" size={18} color="#10b981" />
            <Text variant="titleSmall" style={{ color: theme.colors.onSurface, fontWeight: '700' }}>
              {t('contacts.relatedOrders', 'הזמנות')} ({data.orders?.length ?? 0})
            </Text>
          </View>
          {(data.orders ?? []).map((o: any) => (
            <Pressable
              key={o.id}
              onPress={() => router.push({ pathname: '/(tabs)/more/orders/[id]', params: { id: o.id } } as any)}
              style={[styles.relatedCard, { backgroundColor: theme.colors.surfaceVariant, flexDirection }]}
            >
              <View style={{ flex: 1 }}>
                <Text variant="bodyMedium" style={{ color: theme.colors.onSurface, fontWeight: '600', textAlign: isRTL ? 'right' : 'left' }}>
                  {o.orderNumber ? `#${o.orderNumber}` : o.id}
                </Text>
                <View style={{ flexDirection: 'row', gap: 8, marginTop: 3, flexWrap: 'wrap' }}>
                  {o.status ? (
                    <View style={{ backgroundColor: '#10b98120', borderRadius: 8, paddingHorizontal: 6, paddingVertical: 2 }}>
                      <Text variant="labelSmall" style={{ color: '#10b981', fontWeight: '600' }}>{o.status}</Text>
                    </View>
                  ) : null}
                  {(o.totalAmount ?? o.total) != null ? (
                    <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
                      {o.currency === 'ILS' || !o.currency ? '₪' : o.currency}{o.totalAmount ?? o.total}
                    </Text>
                  ) : null}
                  {(o.createdAt || o.createdOn) ? (
                    <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
                      {formatDate(o.createdAt || o.createdOn)}
                    </Text>
                  ) : null}
                </View>
              </View>
              <MaterialCommunityIcons name={isRTL ? 'chevron-left' : 'chevron-right'} size={18} color={theme.colors.onSurfaceVariant} />
            </Pressable>
          ))}
        </View>
      ) : null}

      {show('tables') && data.tables.map((table: any) => {
        const records: any[] = table.records || [];
        // Collect all column keys across records to display as fields
        const columnKeys = table.columns
          ? (table.columns as any[]).map((c: any) => c.key || c.name || c.fieldName).filter(Boolean)
          : [];
        return (
          <View key={table.tableId || table.tableName} style={{ marginBottom: 16 }}>
            <View style={[styles.relatedHeader, { flexDirection }]}>
              <MaterialCommunityIcons name="table-large" size={18} color="#6366f1" />
              <Text variant="titleSmall" style={{ color: theme.colors.onSurface, fontWeight: '700' }}>
                {table.tableName} ({table.recordCount ?? records.length})
              </Text>
            </View>
            {records.length === 0 ? (
              <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant, paddingHorizontal: 4, paddingVertical: 6 }}>
                {t('common.noResults')}
              </Text>
            ) : records.map((record: any, rIdx: number) => {
              // Try to find all meaningful field values in the record
              const rawFields: Record<string, any> =
                record.fields || record.Fields || record.data || record.Data || {};
              // Also include top-level string/number props (excluding meta fields)
              const META_KEYS = new Set(['id', 'Id', 'createdOn', 'createdAt', 'updatedAt', 'updatedOn', 'organization', 'contactId', 'tableId']);
              const topLevelFields: Record<string, any> = {};
              Object.entries(record).forEach(([k, v]) => {
                if (!META_KEYS.has(k) && (typeof v === 'string' || typeof v === 'number') && v !== '') {
                  topLevelFields[k] = v;
                }
              });
              const allFields = { ...topLevelFields, ...rawFields };
              const fieldEntries = Object.entries(allFields)
                .filter(([, v]) => v != null && v !== '' && typeof v !== 'object')
                .slice(0, 6);
              const displayKeys = columnKeys.length > 0 ? columnKeys : fieldEntries.map(([k]) => k);
              const createdOn = record.createdOn || record.createdAt;
              return (
                <View
                  key={record.id || rIdx}
                  style={[
                    styles.relatedCard,
                    { backgroundColor: theme.colors.surfaceVariant, flexDirection: 'column', alignItems: 'stretch' },
                  ]}
                >
                  {fieldEntries.length > 0 ? (
                    fieldEntries.map(([key, val]) => (
                      <View key={key} style={{ flexDirection: 'row', gap: 6, marginBottom: 2 }}>
                        <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant, minWidth: 60 }}>
                          {String(key)}:
                        </Text>
                        <Text variant="labelSmall" style={{ color: theme.colors.onSurface, fontWeight: '600', flex: 1, textAlign: isRTL ? 'right' : 'left' }} numberOfLines={1}>
                          {String(val)}
                        </Text>
                      </View>
                    ))
                  ) : (
                    <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                      {record.id || t('common.noData', 'אין מידע')}
                    </Text>
                  )}
                  {createdOn ? (
                    <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant, marginTop: 4, textAlign: isRTL ? 'right' : 'left' }}>
                      {formatDate(createdOn)}
                    </Text>
                  ) : null}
                </View>
              );
            })}
          </View>
        );
      })}
    </View>
  );
}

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
  avatarSection: { alignItems: 'center', paddingVertical: 24 },
  actionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 20,
    paddingHorizontal: 16,
    paddingBottom: 20,
  },
  actionBtn: { alignItems: 'center', width: 64 },
  actionBtnCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  card: {
    marginHorizontal: 16,
    marginBottom: 12,
    padding: 16,
    borderRadius: 12,
  },
  cardDivider: { marginVertical: 12 },
  infoRow: { alignItems: 'center' },
  infoRowText: { flex: 1 },
  tagsWrap: { flexWrap: 'wrap', gap: 8 },
  tabBar: {
    flexDirection: 'row',
    marginHorizontal: 16,
    marginTop: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    position: 'relative',
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 12,
  },
  pinnedHeader: {
    alignItems: 'center',
    gap: 6,
    marginBottom: 12,
    paddingBottom: 6,
  },
  pinnedDivider: {
    height: StyleSheet.hairlineWidth,
    marginBottom: 12,
    opacity: 0.6,
  },
  sectionContent: { paddingHorizontal: 16, paddingTop: 16 },
  sectionEmpty: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 48,
  },
  timelineItem: { alignItems: 'flex-start', marginBottom: 16, gap: 12 },
  timelineDot: {
    width: 24,
    height: 24,
    borderRadius: 12,
    marginTop: 2,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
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
  noteOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'flex-end' as const,
  },
  quickOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' as const },
  quickSheet: { borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingHorizontal: 16, paddingTop: 8 },
  quickHeader: { alignItems: 'center' as const, marginBottom: 8 },
  quickGrid: { flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: 12, justifyContent: 'flex-start' as const },
  quickItem: { width: 84, alignItems: 'center' as const },
  quickItemIcon: { width: 56, height: 56, borderRadius: 28, alignItems: 'center' as const, justifyContent: 'center' as const },
  noteSheet: {
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 20,
  },
  noteInput: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    height: 120,
    textAlignVertical: 'top' as const,
    marginBottom: 12,
  },
  noteActions: {
    gap: 12,
    justifyContent: 'flex-end' as const,
  },
  relatedHeader: {
    alignItems: 'center' as const,
    gap: 8,
    marginBottom: 8,
  },
  relatedCard: {
    padding: 12,
    borderRadius: 10,
    marginBottom: 6,
    alignItems: 'center' as const,
    gap: 8,
  },
  modalContainer: { flex: 1 },
  modalHeader: {
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  formContent: { padding: 16, gap: 16 },
  formField: {},
  formInput: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
  },
});
