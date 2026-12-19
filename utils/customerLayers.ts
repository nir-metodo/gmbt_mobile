// The layers of the customer card on the phone: which layers there are, how they are grouped (one row of groups, one row of layers inside the
// open group - a flat row of 12 chips would be a wall) and how the "linked" layers (payments, meetings, documents, records - read by
// customersApi.getLinkedItems) become list rows. Pure functions: the screen only renders. Same grouping as the web customer card (Customers/CustomerView.js).
import type { SectionKey } from './customerRecordsView';
import type {
  CustomerLinkedItems,
  LinkedDocument,
  LinkedFlowRun,
  LinkedGeneratedDoc,
  LinkedMeeting,
  LinkedPayment,
  LinkedTableGroup,
  LinkedWebForm,
} from '../services/api/customers';

/** Layers that are read from the dedicated "linked items" request (the rest come with the customer overview). */
export type LinkedLayerKey = 'payments' | 'meetings' | 'docs' | 'records';
export type LayerKey = SectionKey | LinkedLayerKey | 'calls';

export const LINKED_LAYER_KEYS: LinkedLayerKey[] = ['payments', 'meetings', 'docs', 'records'];
export const isLinkedLayer = (k: LayerKey): k is LinkedLayerKey => (LINKED_LAYER_KEYS as string[]).includes(k);

export interface LayerMeta { key: LayerKey; labelKey: string; icon: string; color: string }
/** Layers that exist only as a tab (the core ones - contacts, leads, quotes... - keep their own definition in the screen: permissions, routes). */
export const EXTRA_LAYERS: Record<'payments' | 'calls' | 'meetings' | 'docs' | 'records', LayerMeta> = {
  payments: { key: 'payments', labelKey: 'customers.layerPayments', icon: 'credit-card-outline', color: '#0EA5E9' },
  calls: { key: 'calls', labelKey: 'customers.layerCalls', icon: 'phone-log', color: '#2A9D8F' },
  meetings: { key: 'meetings', labelKey: 'customers.layerMeetings', icon: 'calendar-account-outline', color: '#8B5CF6' },
  docs: { key: 'docs', labelKey: 'customers.layerDocs', icon: 'file-sign', color: '#6366F1' },
  records: { key: 'records', labelKey: 'customers.layerRecords', icon: 'table', color: '#64748B' },
};

export interface LayerGroup { key: string; labelKey: string; icon: string; color: string; layers: LayerKey[] }
export const LAYER_GROUPS: LayerGroup[] = [
  { key: 'people', labelKey: 'customers.groupPeople', icon: 'account-group-outline', color: '#2e6155', layers: ['contacts'] },
  { key: 'sales', labelKey: 'customers.groupSales', icon: 'handshake-outline', color: '#3B82F6', layers: ['leads', 'quotes', 'orders', 'cases'] },
  { key: 'finance', labelKey: 'customers.groupFinance', icon: 'cash-multiple', color: '#16A34A', layers: ['invoices', 'payments'] },
  { key: 'comms', labelKey: 'customers.groupComms', icon: 'forum-outline', color: '#2A9D8F', layers: ['calls', 'meetings'] },
  { key: 'files', labelKey: 'customers.groupFiles', icon: 'folder-outline', color: '#6366F1', layers: ['docs', 'records'] },
  { key: 'work', labelKey: 'customers.groupWork', icon: 'checkbox-marked-circle-outline', color: '#F59E0B', layers: ['tasks'] },
];

export const groupOf = (layer: LayerKey): LayerGroup => LAYER_GROUPS.find((g) => g.layers.includes(layer)) || LAYER_GROUPS[0];

// ───────────────────────── rows ─────────────────────────

export type Tone = 'ok' | 'wait' | 'bad' | '';
export type DocType = 'signature' | 'form' | 'generated';

/** What opens when a row is tapped. */
export type RowOpen =
  | { kind: 'esign'; id: string }
  | { kind: 'url'; url: string }
  | { kind: 'answers'; title: string; answers: Record<string, string> };

export interface LinkedRow {
  id: string;
  title: string;
  /** Second line (what it is tied to, who, when). */
  subtitle: string;
  /** Right-hand figure (an amount) - '' when there is none. */
  amount: string;
  status: string;
  tone: Tone;
  icon: string;
  /** Milliseconds, for sorting (0 = unknown). */
  sortTs: number;
  /** Everything the search box looks in (lower-case). */
  search: string;
  docType?: DocType;
  open?: RowOpen;
}

/** Text helpers the screen passes in (translation, locale dates, currency), so this file needs no i18n / date library. */
export interface LayerCtx {
  /** Translation with a fallback: `t('customers.st.paid', 'paid')`. */
  t: (key: string, fallback?: string) => string;
  /** "16/12/2026" ('' for an empty / unreadable value). */
  date: (v: unknown) => string;
  /** "16/12/2026 14:30". */
  dateTime: (v: unknown) => string;
  money: (n: number) => string;
}

const text = (v: unknown): string => String(v == null ? '' : v).trim();
const dot = (parts: unknown[]): string => parts.map(text).filter(Boolean).join(' · ');

/**
 * A date as the server returns it (ISO string, epoch number, or a Firestore-timestamp map) as a string `parseISO` reads correctly.
 * A timestamp without a zone ("2026-12-16T11:30:00") is stored in UTC, so it gets a "Z"; a plain date ("2026-12-16") stays as is. '' when unreadable.
 */
export function asIso(v: unknown): string {
  if (v == null || v === '') return '';
  if (typeof v === 'number') return new Date(v < 1e12 ? v * 1000 : v).toISOString();
  if (typeof v === 'object') {
    const o = v as { _seconds?: number; seconds?: number };
    const s = o._seconds ?? o.seconds;
    return typeof s === 'number' ? new Date(s * 1000).toISOString() : '';
  }
  const s = String(v).trim();
  return /[zZ]|[+-]\d\d:?\d\d$/.test(s) || !/T\d\d:\d\d/.test(s) ? s : `${s}Z`;
}

/** Milliseconds of such a date; 0 when unreadable. */
export function toMillis(v: unknown): number {
  const iso = asIso(v);
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? 0 : t;
}

const statusKey = (s: unknown): string => text(s).toLowerCase();

// ── payments ──
const PAYMENT_TONE: Record<string, Tone> = { paid: 'ok', pending: 'wait', failed: 'bad', cancelled: 'bad', refunded: 'bad' };
const LINK_KEYS = ['invoice', 'quote', 'order', 'lead', 'case', 'contact'];

export function paymentRows(items: LinkedPayment[], c: LayerCtx): LinkedRow[] {
  return items.map((p) => {
    const st = statusKey(p.status);
    const status = st ? c.t(`customers.pay.${st}`, text(p.status)) : '';
    const amountNum = Number(p.amount);
    const amount = Number.isFinite(amountNum) && p.amount !== '' && p.amount != null ? c.money(amountNum) : '';
    const linkType = statusKey(p.linkedRecordType || p.entityType);
    const link = LINK_KEYS.includes(linkType) ? c.t(`customers.link.${linkType}`, linkType) : '';
    const when = p.paidAt || p.createdAt;
    const title = text(p.description) || (link && text(p.linkedRecordName) ? `${link} ${text(p.linkedRecordName)}` : '') || c.t('customers.payment', 'Payment');
    // The title already names the record when there is no description; the invoice number is shown unless that name carries it.
    const linkText = text(p.description) ? dot([link, p.linkedRecordName]) : '';
    const invNo = text(p.invoiceNumber);
    const subtitle = dot([
      linkText,
      invNo && !linkText.includes(invNo) && !title.includes(invNo) ? `#${invNo}` : '',
      p.provider,
      c.date(when),
    ]);
    return {
      id: `pay_${p.id}`,
      title,
      subtitle,
      amount,
      status,
      tone: PAYMENT_TONE[st] || ('' as Tone),
      icon: 'credit-card-outline',
      sortTs: toMillis(when),
      search: [title, subtitle, status, amount, p.provider].map(text).join(' ').toLowerCase(),
    };
  }).sort((a, b) => b.sortTs - a.sortTs);
}

// ── meetings ──
/** A calendar date ("2026-12-16") + optional time ("14:30") are the wall-clock time of the meeting (not UTC). 0 when unreadable. */
function localMs(date?: string, time?: string): number {
  const d = /^(\d{4})-(\d{2})-(\d{2})/.exec(text(date));
  if (!d) return 0;
  const t = /^(\d{1,2}):(\d{2})/.exec(text(time));
  return new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3]), t ? Number(t[1]) : 0, t ? Number(t[2]) : 0).getTime();
}

/** Upcoming meetings first (soonest on top), then the ones that were (latest on top). */
export function meetingRows(items: LinkedMeeting[], c: LayerCtx, now: number = Date.now()): LinkedRow[] {
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const rows = items.map((m) => {
    const ts = localMs(m.startDate, m.startTime);
    const upcoming = ts >= startOfToday.getTime();
    const when = c.date(m.startDate) + (m.allDay || !m.startTime ? '' : ` ${m.startTime}${m.endTime ? `–${m.endTime}` : ''}`);
    const linked = m.linkedName ? dot([m.linkedType && LINK_KEYS.includes(statusKey(m.linkedType)) ? c.t(`customers.link.${statusKey(m.linkedType)}`, m.linkedType) : '', m.linkedName]) : '';
    const title = text(m.title) || c.t('customers.meetingUntitled', 'Meeting');
    const subtitle = dot([when, m.location, linked]);
    const status = upcoming ? c.t('customers.meetingUpcoming', 'Upcoming') : c.t('customers.meetingPast', 'Past');
    return {
      row: {
        id: `mt_${m.id}`,
        title,
        subtitle,
        amount: '',
        status,
        tone: (upcoming ? 'wait' : '') as Tone,
        icon: 'calendar-account-outline',
        sortTs: ts,
        search: [title, subtitle, status].join(' ').toLowerCase(),
      } as LinkedRow,
      upcoming,
    };
  });
  const up = rows.filter((r) => r.upcoming).sort((a, b) => a.row.sortTs - b.row.sortTs);
  const past = rows.filter((r) => !r.upcoming).sort((a, b) => b.row.sortTs - a.row.sortTs);
  return [...up, ...past].map((r) => r.row);
}

// ── documents (signatures + forms + generated) ──
export const DOC_TYPES: { key: DocType; labelKey: string; icon: string }[] = [
  { key: 'signature', labelKey: 'customers.docSignatures', icon: 'file-sign' },
  { key: 'form', labelKey: 'customers.docForms', icon: 'form-select' },
  { key: 'generated', labelKey: 'customers.docGenerated', icon: 'file-document-outline' },
];

const ESIGN_TONE: Record<string, Tone> = { pending: 'wait', signed: 'ok', completed: 'ok', expired: 'bad', cancelled: 'bad', declined: 'bad' };

function esignRow(d: LinkedDocument, c: LayerCtx): LinkedRow {
  const st = statusKey(d.status);
  const status = st ? c.t(`customers.esign.${st}`, text(d.status)) : '';
  const isForm = d.kind === 'form';
  const signers = (d.signers || []).map((s) => text(s.name) || text(s.phone) || text(s.email)).filter(Boolean);
  const title = text(d.name) || '--';
  const subtitle = dot([isForm ? c.t('customers.kindDocForm', 'Document form') : '', d.relatedName, signers.slice(0, 2).join(', ') + (signers.length > 2 ? ` +${signers.length - 2}` : ''), c.date(isForm ? d.completedAt || d.createdAt : d.createdAt)]);
  return {
    id: `sig_${d.id}`,
    title,
    subtitle,
    amount: '',
    status,
    tone: ESIGN_TONE[st] || ('' as Tone),
    icon: isForm ? 'form-select' : 'file-sign',
    sortTs: toMillis(isForm ? d.completedAt || d.createdAt : d.createdAt),
    search: [title, subtitle, status, ...(d.signers || []).flatMap((s) => [s.name, s.phone, s.email])].map(text).join(' ').toLowerCase(),
    docType: isForm ? 'form' : 'signature',
    open: { kind: 'esign', id: d.id },
  };
}

function webFormRow(w: LinkedWebForm, c: LayerCtx): LinkedRow {
  const title = text(w.formTitle) || c.t('customers.kindForm', 'Form');
  const status = c.t('customers.formSubmitted', 'Submitted');
  const subtitle = dot([c.t('customers.kindWebForm', 'Web form'), c.date(w.submittedAt)]);
  return { id: `wf_${w.id}`, title, subtitle, amount: '', status, tone: 'ok', icon: 'form-select', sortTs: toMillis(w.submittedAt), search: [title, subtitle, status].join(' ').toLowerCase(), docType: 'form' };
}

function flowRow(f: LinkedFlowRun, c: LayerCtx): LinkedRow {
  const done = f.status === 'completed';
  const title = text(f.flowName) || c.t('customers.kindWaForm', 'WhatsApp form');
  const status = done ? c.t('customers.completed', 'Completed') : c.t('customers.inProgress', 'In progress');
  const when = f.completedAt || f.startedAt;
  const subtitle = dot(['WhatsApp Flow', c.date(when)]);
  const answers: Record<string, string> = {};
  Object.entries(f.answers || {}).forEach(([k, v]) => { answers[k] = text(v); });
  return {
    id: `fl_${f.id}`, title, subtitle, amount: '', status, tone: done ? 'ok' : 'wait', icon: 'whatsapp', sortTs: toMillis(when),
    search: [title, subtitle, status, ...Object.values(answers)].join(' ').toLowerCase(), docType: 'form',
    open: { kind: 'answers', title, answers },
  };
}

function generatedRow(g: LinkedGeneratedDoc, c: LayerCtx): LinkedRow {
  const title = text(g.name) || '--';
  const subtitle = dot([text(g.format).toUpperCase(), g.source === 'botomation' ? c.t('customers.byBotomation', 'Created by Botomation') : c.t('customers.createdManually', 'Created manually'), c.date(g.createdAt)]);
  return {
    id: `gen_${g.id}`, title, subtitle, amount: '', status: '', tone: '', icon: 'file-document-outline', sortTs: toMillis(g.createdAt),
    search: [title, subtitle].join(' ').toLowerCase(), docType: 'generated',
    open: g.documentUrl ? { kind: 'url', url: g.documentUrl } : undefined,
  };
}

export function docRows(items: CustomerLinkedItems, c: LayerCtx): LinkedRow[] {
  return [
    ...items.documents.map((d) => esignRow(d, c)),
    ...items.webForms.map((w) => webFormRow(w, c)),
    ...items.flows.map((f) => flowRow(f, c)),
    ...items.generated.map((g) => generatedRow(g, c)),
  ].sort((a, b) => b.sortTs - a.sortTs);
}

// ── custom-table records ──
export interface RecordGroup { tableId: string; title: string; icon: string; rows: LinkedRow[] }
export function recordGroups(groups: LinkedTableGroup[], c: LayerCtx): RecordGroup[] {
  return groups.filter((g) => g.records.length > 0).map((g) => ({
    tableId: g.tableId,
    title: text(g.tableName) || c.t('customers.layerRecords', 'Records'),
    icon: text(g.tableIcon),
    rows: g.records.map((r) => {
      const title = text(r.name) || r.id;
      const subtitle = c.date(r.createdOn);
      return { id: `rec_${g.tableId}_${r.id}`, title, subtitle, amount: '', status: '', tone: '' as Tone, icon: 'table', sortTs: toMillis(r.createdOn), search: [title, subtitle, g.tableName].map(text).join(' ').toLowerCase() };
    }),
  }));
}

// ── counts ──
/** How many items a linked layer has once the linked items are read (undefined = not read yet). */
export function linkedLayerCount(layer: LinkedLayerKey, items: CustomerLinkedItems | null): number | undefined {
  if (!items) return undefined;
  switch (layer) {
    case 'payments': return items.payments.length;
    case 'meetings': return items.meetings.length;
    case 'docs': return items.documents.length + items.generated.length + items.webForms.length + items.flows.length;
    case 'records': return items.records.reduce((n, g) => n + g.records.length, 0);
  }
}

/** Rows that match the search text (every word must be found). */
export function filterByQuery<T extends { search: string }>(rows: T[], query: string): T[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return rows;
  return rows.filter((r) => words.every((w) => r.search.includes(w)));
}
