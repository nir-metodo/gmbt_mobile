// Search / sort / filter of the records on the customer screen (contacts, leads, quotes, cases, invoices, orders, tasks) and of its
// activity - pure functions, so the screen only renders. Same idea as the web customer page (Customers/relControls.js):
// one search box, one sort menu, one row of status / stage chips (only when there is something to choose between).

export type SectionKey = 'contacts' | 'leads' | 'quotes' | 'cases' | 'invoices' | 'orders' | 'tasks';
export type SortDir = 'asc' | 'desc';
type Row = Record<string, any>;

/** The search / sort row is shown from this many records up: a shorter list is seen at a glance and a toolbar would only add noise. */
export const TOOLBAR_MIN_ROWS = 4;
/** Records drawn at a time ("load more" adds another page) - the page itself scrolls, no list inside a list. */
export const PAGE_SIZE = 20;

export const ALL_KEY = 'all';
export const BLANK_KEY = '\u0000';

export interface SectionView { query: string; chip: string; sortKey: string; sortDir: SortDir }

export interface RecordLabels {
  /** Text of a status id (quotes, orders, tasks, invoices: `awaiting_payment` -> "ממתין לתשלום"); '' for an empty id. */
  status: (statusId: string) => string;
  priority: (p: string) => string;
  invoiceType: (type: string) => string;
  /** A date as the row shows it ("16/12/2026"), so it can be searched. */
  date: (v: unknown) => string;
  /** Name of the chip that gathers the records with no status / stage. */
  blank: string;
}

export interface SortDef { key: string; labelKey: string; value: (r: Row) => number | string; firstDir: SortDir }
export interface ChipOption { key: string; label: string; count: number }

const text = (v: unknown): string => String(v == null ? '' : v).trim();
const digits = (v: unknown): string => text(v).replace(/\D/g, '');
const first = (...vals: unknown[]): string => {
  for (const v of vals) if (text(v)) return text(v);
  return '';
};
const numOf = (v: unknown): number => {
  if (v === null || v === undefined || v === '') return NaN;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
};
const timeOf = (v: unknown): number => {
  const t = v ? Date.parse(String(v)) : NaN;
  return Number.isNaN(t) ? NaN : t;
};

/** The date a record is listed and sorted by. */
export const dateOf = (section: SectionKey, r: Row): string => {
  switch (section) {
    case 'leads': return first(r.createdOn, r.modifiedOn);
    case 'quotes': return first(r.date, r.createdOn);
    case 'cases': return first(r.createdOn);
    case 'invoices': return first(r.date, r.createdOn);
    case 'orders': return first(r.createdOn, r.createdAt);
    case 'tasks': return first(r.dueDate);
    default: return '';
  }
};

const PRIORITY_RANK: Record<string, number> = { urgent: 4, high: 3, medium: 2, low: 1 };
const DONE_STATUSES = new Set(['completed', 'done', 'closed', 'cancelled']);

export const invoiceNumberOf = (r: Row): string => first(r.invoiceNumber, r.documentNumber, r.docNumber, r.number);

/** What the invoice list tells the user (same rule as the web card): cancelled / draft (not issued yet) / the payment state / the plain status. */
export const invoiceStatusKey = (inv: Row): string => {
  const status = text(inv.status).toLowerCase();
  const pay = text(inv.paymentStatus).toLowerCase();
  if (status === 'cancelled') return 'cancelled';
  if (status === 'draft' || inv.isLocked === false) return 'draft';
  if (status === 'paid' || pay === 'paid') return 'paid';
  if (pay === 'open') return 'awaiting_payment';
  if (pay === 'partial') return 'partial';
  return status;
};

/** The status / stage text of a record, exactly as its row shows it ('' = none). */
export const statusTextOf = (section: SectionKey, r: Row, labels: RecordLabels): string => {
  switch (section) {
    case 'leads': return first(r.stageName, r.stageId);
    case 'cases': return first(r.stageName, r.stage);
    case 'quotes':
    case 'orders':
    case 'tasks': return labels.status(text(r.status));
    case 'invoices': return labels.status(invoiceStatusKey(r));
    default: return '';
  }
};

const titleOf = (section: SectionKey, r: Row): string => {
  switch (section) {
    case 'contacts': return first(r.name, r.phoneNumber);
    case 'cases': return first(r.subject, r.title);
    default: return first(r.title, r.contactName);
  }
};

export const SORTS: Record<SectionKey, SortDef[]> = {
  contacts: [
    { key: 'name', labelKey: 'customers.sortName', value: (r) => titleOf('contacts', r), firstDir: 'asc' },
    { key: 'owner', labelKey: 'customers.sortOwner', value: (r) => text(r.ownerName), firstDir: 'asc' },
  ],
  leads: [
    { key: 'date', labelKey: 'customers.sortDate', value: (r) => timeOf(dateOf('leads', r)), firstDir: 'desc' },
    { key: 'amount', labelKey: 'customers.sortAmount', value: (r) => numOf(r.value), firstDir: 'desc' },
    { key: 'name', labelKey: 'customers.sortName', value: (r) => titleOf('leads', r), firstDir: 'asc' },
  ],
  quotes: [
    { key: 'date', labelKey: 'customers.sortDate', value: (r) => timeOf(dateOf('quotes', r)), firstDir: 'desc' },
    { key: 'amount', labelKey: 'customers.sortAmount', value: (r) => numOf(r.total), firstDir: 'desc' },
    { key: 'number', labelKey: 'customers.sortNumber', value: (r) => numOf(r.quoteNumber), firstDir: 'desc' },
  ],
  cases: [
    { key: 'date', labelKey: 'customers.sortDate', value: (r) => timeOf(dateOf('cases', r)), firstDir: 'desc' },
    { key: 'priority', labelKey: 'customers.sortPriority', value: (r) => PRIORITY_RANK[text(r.priority).toLowerCase()] ?? NaN, firstDir: 'desc' },
    { key: 'name', labelKey: 'customers.sortName', value: (r) => titleOf('cases', r), firstDir: 'asc' },
  ],
  invoices: [
    { key: 'date', labelKey: 'customers.sortDate', value: (r) => timeOf(dateOf('invoices', r)), firstDir: 'desc' },
    { key: 'amount', labelKey: 'customers.sortAmount', value: (r) => numOf(r.total), firstDir: 'desc' },
    { key: 'number', labelKey: 'customers.sortNumber', value: (r) => numOf(invoiceNumberOf(r)), firstDir: 'desc' },
  ],
  orders: [
    { key: 'date', labelKey: 'customers.sortDate', value: (r) => timeOf(dateOf('orders', r)), firstDir: 'desc' },
    { key: 'amount', labelKey: 'customers.sortAmount', value: (r) => numOf(first(r.total, r.totalAmount)), firstDir: 'desc' },
    { key: 'number', labelKey: 'customers.sortNumber', value: (r) => numOf(r.orderNumber), firstDir: 'desc' },
  ],
  tasks: [
    // The open ones first (soonest due on top, undated after the dated), then the finished ones.
    {
      key: 'open',
      labelKey: 'customers.sortOpenFirst',
      value: (r) => {
        const due = timeOf(dateOf('tasks', r));
        return (DONE_STATUSES.has(text(r.status).toLowerCase()) ? 1e15 : 0) + (Number.isNaN(due) ? 9e14 : due);
      },
      firstDir: 'asc',
    },
    { key: 'due', labelKey: 'customers.sortDue', value: (r) => timeOf(dateOf('tasks', r)), firstDir: 'asc' },
    { key: 'name', labelKey: 'customers.sortName', value: (r) => text(r.title), firstDir: 'asc' },
  ],
};

/** Contacts keep the order the server gives them (the primary contact first) until the user picks a sort. */
export const defaultView = (section: SectionKey): SectionView => {
  if (section === 'contacts') return { query: '', chip: ALL_KEY, sortKey: '', sortDir: 'asc' };
  const s = SORTS[section][0];
  return { query: '', chip: ALL_KEY, sortKey: s.key, sortDir: s.firstDir };
};

/** The sort menu was tapped on `key`: the same key flips the direction, another one starts in its natural direction. */
export const nextSort = (section: SectionKey, view: SectionView, key: string): Pick<SectionView, 'sortKey' | 'sortDir'> => {
  if (view.sortKey === key) return { sortKey: key, sortDir: view.sortDir === 'asc' ? 'desc' : 'asc' };
  const def = SORTS[section].find((s) => s.key === key);
  return { sortKey: key, sortDir: def ? def.firstDir : 'asc' };
};

const phonesOf = (section: SectionKey, r: Row): string[] => {
  switch (section) {
    case 'contacts': return [r.phoneNumber];
    case 'orders': return [r.customerPhone, r.contactPhone];
    default: return [r.contactPhone];
  }
};

const searchTextOf = (section: SectionKey, r: Row, labels: RecordLabels): string => {
  const status = statusTextOf(section, r, labels);
  const date = labels.date(dateOf(section, r));
  const parts: unknown[] = (() => {
    switch (section) {
      case 'contacts': return [r.name, r.phoneNumber, r.email, r.ownerName];
      case 'leads': return [r.title, r.contactName, r.contactPhone, r.ownerName, status, r.value];
      case 'quotes': return [r.quoteNumber, r.title, r.contactName, r.contactPhone, status, r.total];
      case 'cases': return [r.subject, r.title, r.contactName, r.contactPhone, r.ownerName, status, labels.priority(text(r.priority))];
      case 'invoices': return [invoiceNumberOf(r), labels.invoiceType(text(r.type)), r.contactName, r.contactPhone, status, r.total];
      case 'orders': return [r.orderNumber, r.customerName, r.customerPhone, status, first(r.total, r.totalAmount)];
      case 'tasks': return [r.title, r.assigneeName, r.assignedToName, status];
      default: return [];
    }
  })();
  return [...parts, date].map(text).filter(Boolean).join(' ');
};

const compare = (a: number | string, b: number | string): number => {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
};
const isBlank = (v: number | string): boolean => (typeof v === 'number' ? Number.isNaN(v) : text(v) === '');

/** The records the user asked for: searched, narrowed to the chosen status / stage chip, sorted (records with no value are always last). */
export function applyView(section: SectionKey, rows: Row[], view: SectionView, labels: RecordLabels): Row[] {
  const q = text(view.query).toLowerCase();
  let out = rows || [];
  if (q) {
    out = out.filter((r) => searchTextOf(section, r, labels).toLowerCase().includes(q) || phoneHit(q, phonesOf(section, r)));
  }
  if (view.chip !== ALL_KEY) {
    out = out.filter((r) => (statusTextOf(section, r, labels) || BLANK_KEY) === view.chip);
  }
  const def = SORTS[section].find((s) => s.key === view.sortKey);
  if (def) {
    const dir = view.sortDir === 'desc' ? -1 : 1;
    out = [...out].sort((a, b) => {
      const va = def.value(a);
      const vb = def.value(b);
      if (isBlank(va) && isBlank(vb)) return 0;
      if (isBlank(va)) return 1;
      if (isBlank(vb)) return -1;
      return compare(va, vb) * dir;
    });
  }
  return out;
}

function phoneHit(query: string, phones: unknown[]): boolean {
  const qd = digits(query);
  if (qd.length < 3) return false;
  return phones.some((p) => {
    const pd = digits(p);
    if (!pd) return false;
    if (qd.length >= 9) return pd.slice(-9) === qd.slice(-9); // 0501234567 = 972501234567
    return pd.includes(qd) || `0${pd.slice(-9)}`.includes(qd); // a start typed the local way ("052...") finds 97252...
  });
}

/** Chips for the status / stage: every value with how many records hold it, biggest first. Empty when there is nothing to choose between. */
export function chipOptions(section: SectionKey, rows: Row[], labels: RecordLabels): ChipOption[] {
  const counts = new Map<string, number>();
  (rows || []).forEach((r) => {
    const k = statusTextOf(section, r, labels) || BLANK_KEY;
    counts.set(k, (counts.get(k) || 0) + 1);
  });
  if (counts.size < 2) return [];
  return [...counts.entries()]
    .sort(([ka, na], [kb, nb]) => {
      if (ka === BLANK_KEY || kb === BLANK_KEY) return ka === BLANK_KEY ? 1 : -1;
      return nb - na || ka.localeCompare(kb, undefined, { numeric: true, sensitivity: 'base' });
    })
    .map(([key, count]) => ({ key, label: key === BLANK_KEY ? labels.blank : key, count }));
}

/** True when the view narrows the list (a search word or a chip), so "x of y" and "clear" are worth showing. */
export const isNarrowed = (view: SectionView): boolean => !!text(view.query) || view.chip !== ALL_KEY;

/** The customer's activity (notes and system entries), newest first by the caller; filtered by text, author or date. */
export function filterActivity<T extends { note?: string; userName?: string; timestamp?: string }>(
  list: T[],
  query: string,
  dateLabel: (v: unknown) => string,
): T[] {
  const q = text(query).toLowerCase();
  if (!q) return list;
  return list.filter((a) => [a.note, a.userName, dateLabel(a.timestamp)].map(text).join(' ').toLowerCase().includes(q));
}
