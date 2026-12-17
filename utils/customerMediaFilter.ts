import type { CustomerMediaItem, CustomerMediaFolder, CustomerMediaData, MediaFileType } from '../services/api/customerMedia';

// Filtering of the customer's media list (pure functions): who sent it, who it was sent to, dates, type, free text.
// Same rules as the web customer page (Customers → Media).

export const PAGE_SIZE = 48;

export const BIZ_KEY = 'biz';
export const CUSTOMER_KEY = 'customer';

export interface Party { key: string; name: string }
export interface Parties { from: Party | null; to: Party | null }
export interface PartyLabels { biz: string; customer: string; gambot: string }
export interface PartyChoice extends Party { count: number }

export interface MediaFilters {
  type: 'all' | MediaFileType;
  search: string;
  fromKey: string;
  toKey: string;
  dateFrom: string; // yyyy-mm-dd, '' = no limit
  dateTo: string;
}

export const EMPTY_FILTERS: MediaFilters = { type: 'all', search: '', fromKey: '', toKey: '', dateFrom: '', dateTo: '' };

const time = (v?: string): number => {
  const t = v ? Date.parse(v) : NaN;
  return Number.isNaN(t) ? 0 : t;
};

export const timeOf = time;

/**
 * Who sent an item and who it went to.
 *   WhatsApp, received : from the contact                      -> to our business
 *   WhatsApp, sent     : from the agent (or "Gambot" / AI)    -> to the contact
 *   contact file       : from whoever uploaded it              -> to the contact
 *   customer file      : from whoever uploaded it              -> to the customer
 */
export const partiesOf = (it: CustomerMediaItem, labels: PartyLabels): Parties => {
  const agent = (name?: string): Party | null => (name ? { key: `a:${name}`, name } : null);
  const contact: Party = { key: `c:${it.contactId}`, name: it.contactName || it.contactId || '' };
  if (it.source === 'chat') {
    return it.direction === 'outbound'
      ? { from: agent(it.sentByName) || { key: 'a:__gambot', name: labels.gambot }, to: contact }
      : { from: contact, to: { key: BIZ_KEY, name: labels.biz } };
  }
  if (it.source === 'contact') return { from: agent(it.uploadedByName), to: contact };
  return { from: agent(it.uploadedByName), to: { key: CUSTOMER_KEY, name: labels.customer } };
};

/** The choices of the "from" / "to" pickers, with how many items each has: by count, then name. */
export const partyOptions = (items: CustomerMediaItem[], parties: Map<string, Parties>): { from: PartyChoice[]; to: PartyChoice[] } => {
  const collect = (side: 'from' | 'to'): PartyChoice[] => {
    const m = new Map<string, PartyChoice>();
    items.forEach((it) => {
      const p = parties.get(it.id)?.[side];
      if (!p) return;
      const e = m.get(p.key) || { key: p.key, name: p.name, count: 0 };
      e.count += 1;
      m.set(p.key, e);
    });
    return [...m.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  };
  return { from: collect('from'), to: collect('to') };
};

const dayStart = (d: string) => Date.parse(`${d}T00:00:00`);
const dayEnd = (d: string) => Date.parse(`${d}T23:59:59.999`);
const pad = (x: number) => String(x).padStart(2, '0');

/** yyyy-mm-dd of a Date in local time. */
export const toISODate = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** yyyy-mm-dd of the day `n` days ago (local time) - the quick date chips. */
export const daysAgoISO = (n: number, now: Date = new Date()): string => {
  const d = new Date(now.getTime());
  d.setDate(d.getDate() - n);
  return toISODate(d);
};

/** Parses yyyy-mm-dd as a local date (for the date picker); null when empty / invalid. */
export const fromISODate = (s: string): Date | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
};

/**
 * Applies the filters to `list`: type, text, sender, recipient and the creation date range (both ends inclusive).
 * An item with no readable date never matches a date filter. An empty filter = no filter.
 */
export const filterMedia = (list: CustomerMediaItem[], f: MediaFilters, parties: Map<string, Parties>): CustomerMediaItem[] => {
  const q = (f.search || '').trim().toLowerCase();
  const from = f.dateFrom ? dayStart(f.dateFrom) : NaN;
  const to = f.dateTo ? dayEnd(f.dateTo) : NaN;
  return list.filter((it) => {
    if (f.type !== 'all' && it.fileType !== f.type) return false;
    if (q && !`${it.name || ''} ${it.contactName || ''} ${it.mimeType || ''} ${it.sentByName || ''} ${it.uploadedByName || ''}`.toLowerCase().includes(q)) return false;
    if (f.fromKey && parties.get(it.id)?.from?.key !== f.fromKey) return false;
    if (f.toKey && parties.get(it.id)?.to?.key !== f.toKey) return false;
    if (!Number.isNaN(from) || !Number.isNaN(to)) {
      const t = time(it.createdOn);
      if (!t) return false;
      if (!Number.isNaN(from) && t < from) return false;
      if (!Number.isNaN(to) && t > to) return false;
    }
    return true;
  });
};

/** How many of the filters of the filter sheet are on (sender, recipient, dates, type - each counts once). */
export const countActiveFilters = (f: MediaFilters): number =>
  [!!f.fromKey, !!f.toKey, !!(f.dateFrom || f.dateTo), f.type !== 'all'].filter(Boolean).length;

// ── changes of the loaded data after the server accepted them (so a move / rename / delete shows at once and nothing is refetched) ──

type Mapper = (list: CustomerMediaItem[]) => CustomerMediaItem[];
const mapLists = (d: CustomerMediaData, fn: Mapper): CustomerMediaData => ({
  ...d,
  customerFiles: fn(d.customerFiles),
  contactFiles: fn(d.contactFiles),
  chat: fn(d.chat),
});

export const putInFolder = (ids: Set<string>, folderId: string) => (d: CustomerMediaData): CustomerMediaData =>
  mapLists(d, (list) => list.map((x) => (ids.has(x.id) ? { ...x, folderId } : x)));

export const dropFolder = (folderId: string) => (d: CustomerMediaData): CustomerMediaData => ({
  ...mapLists(d, (list) => list.map((x) => (x.folderId === folderId ? { ...x, folderId: '' } : x))),
  folders: d.folders.filter((f) => f.id !== folderId),
});

export const withFolder = (folder: CustomerMediaFolder) => (d: CustomerMediaData): CustomerMediaData => ({
  ...d,
  folders: [...d.folders.filter((f) => f.id !== folder.id), folder].sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' })),
});

export const withoutFiles = (ids: Set<string>) => (d: CustomerMediaData): CustomerMediaData => ({
  ...d,
  customerFiles: d.customerFiles.filter((f) => !ids.has(f.id)),
});

export const chunks = <T,>(list: T[], n: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
  return out;
};

// ── names ──

/** A WhatsApp media id / hash is not a name worth showing. */
export const looksLikeId = (s: string): boolean =>
  /^wamid[._-]/i.test(s || '') || /^[A-Za-z0-9+/=_-]{24,}$/.test((s || '').replace(/\.[a-z0-9]{1,6}$/i, ''));

export const extOf = (it: CustomerMediaItem): string => {
  const m = (it.name || it.url || '').split('?')[0].match(/\.([a-z0-9]{2,5})$/i);
  return m ? m[1].toLowerCase() : '';
};

/** The file name, or - when it is only an id - "<type>.<ext>" (typeLabel = the translated type: Image / Video / ...). */
export const mediaDisplayName = (it: CustomerMediaItem, typeLabel: string): string => {
  if (it.name && !looksLikeId(it.name)) return it.name;
  const ext = extOf(it);
  return ext ? `${typeLabel}.${ext}` : typeLabel;
};