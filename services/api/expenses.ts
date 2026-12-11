import axiosInstance from './axiosInstance';
import { ENDPOINTS } from '../../constants/api';

export interface ExpenseFile {
  name: string;
  bucketPath: string;
  mimeType?: string;
  size?: number;
  uploadedOn?: string;
  uploadedByName?: string;
}

export interface Expense {
  id: string;
  date?: string; // yyyy-MM-dd
  supplierId?: string;
  supplierName?: string;
  description?: string;
  category?: string;
  amount?: number;
  vatAmount?: number;
  invoiceNumber?: string;
  status?: 'paid' | 'unpaid';
  notes?: string;
  files?: ExpenseFile[];
  createdOn?: string;
}

/** What the AI read from an invoice (already validated by the server; empty string / 0 = not found). */
export interface ExtractedInvoice {
  supplierName: string;
  invoiceNumber: string;
  date: string; // yyyy-MM-dd or ''
  amount: number;
  vatAmount: number;
  description: string;
  category: string;
  notes: string;
}

/** Israeli VAT - only a suggestion for the VAT field, which stays editable. */
export const VAT_RATE = 0.18;

export const EXPENSE_CATEGORIES: { key: string; he: string; en: string }[] = [
  { key: 'goods', he: 'סחורה / חומרי גלם', en: 'Goods / materials' },
  { key: 'professional', he: 'שירותים מקצועיים', en: 'Professional services' },
  { key: 'software', he: 'תוכנות ומנויים', en: 'Software & subscriptions' },
  { key: 'marketing', he: 'שיווק ופרסום', en: 'Marketing & ads' },
  { key: 'rent', he: 'שכירות', en: 'Rent' },
  { key: 'utilities', he: 'חשמל / מים / ארנונה', en: 'Utilities' },
  { key: 'telecom', he: 'תקשורת ואינטרנט', en: 'Phone & internet' },
  { key: 'vehicle', he: 'רכב ודלק', en: 'Vehicle & fuel' },
  { key: 'travel', he: 'נסיעות', en: 'Travel' },
  { key: 'equipment', he: 'ציוד', en: 'Equipment' },
  { key: 'office', he: 'משרד וכיבוד', en: 'Office' },
  { key: 'other', he: 'אחר', en: 'Other' },
];

export const formatMoney = (n: number | undefined): string =>
  `₪${(Number(n) || 0).toLocaleString('he-IL', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

export const categoryLabel = (key: string | undefined, lang: string): string => {
  const c = EXPENSE_CATEGORIES.find((x) => x.key === key);
  return c ? (lang === 'he' ? c.he : c.en) : key || '';
};

const normName = (s: string) =>
  (s || '')
    .toLowerCase()
    .replace(/בע["״']?מ|\b(ltd|inc|llc|co)\b\.?/g, ' ')
    .replace(/[^a-z0-9\u0590-\u05ff]+/g, '');

/** Finds the saved supplier an invoice was issued by (exact name, then "one contains the other"). */
export const matchSupplierByName = <T extends { id: string; name: string }>(name: string, suppliers: T[]): T | null => {
  const n = normName(name);
  if (n.length < 2) return null;
  return (
    suppliers.find((s) => normName(s.name) === n) ||
    suppliers.find((s) => {
      const m = normName(s.name);
      return m.length >= 3 && n.length >= 3 && (m.includes(n) || n.includes(m));
    }) ||
    null
  );
};

const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/heic': '.heic',
  'application/pdf': '.pdf',
};

// The server only accepts known extensions; a camera photo may arrive without a file name.
const withExtension = (name: string, mimeType: string): string => {
  if (/\.[A-Za-z0-9]{2,5}$/.test(name)) return name;
  return `${name}${EXT_BY_MIME[mimeType] || '.jpg'}`;
};

const ensureOk = (data: any, fallback: string) => {
  if (!data?.success) throw new Error(data?.error || fallback);
  return data;
};

export const expensesApi = {
  async getAll(organization: string, supplierId?: string): Promise<Expense[]> {
    const response = await axiosInstance.post(ENDPOINTS.GET_EXPENSES, { organization, supplierId: supplierId || undefined });
    const items = response.data?.expenses;
    return Array.isArray(items) ? items : [];
  },

  async create(organization: string, user: { userId?: string; userName?: string }, expense: Partial<Expense>): Promise<Expense> {
    const response = await axiosInstance.post(ENDPOINTS.CREATE_EXPENSE, { organization, ...user, ...expense });
    const data = ensureOk(response.data, 'create failed');
    return { ...data.expense, id: data.expenseId };
  },

  async update(organization: string, user: { userId?: string; userName?: string }, expenseId: string, expense: Partial<Expense>): Promise<void> {
    const response = await axiosInstance.post(ENDPOINTS.UPDATE_EXPENSE, { organization, ...user, expenseId, ...expense });
    ensureOk(response.data, 'update failed');
  },

  async remove(organization: string, expenseId: string): Promise<void> {
    const response = await axiosInstance.post(ENDPOINTS.DELETE_EXPENSE, { organization, expenseId });
    ensureOk(response.data, 'delete failed');
  },

  /**
   * Uploads one invoice file (photo / PDF). The organization travels in the query string so the server's
   * tenant check can verify membership on a multipart request. Returns the descriptor to store on the expense.
   */
  async uploadFile(
    organization: string,
    file: { uri: string; name: string; mimeType: string },
    uploadedByName?: string
  ): Promise<{ files: ExpenseFile[]; rejected: string[] }> {
    const formData = new FormData();
    formData.append('uploadedByName', uploadedByName || '');
    formData.append('file', {
      uri: file.uri,
      type: file.mimeType,
      name: withExtension(file.name, file.mimeType),
    } as any);
    const response = await axiosInstance.post(
      `${ENDPOINTS.UPLOAD_EXPENSE_FILE}?organization=${encodeURIComponent(organization)}`,
      formData,
      { headers: { 'Content-Type': 'multipart/form-data' } }
    );
    const data = ensureOk(response.data, 'upload failed');
    return { files: data.files || [], rejected: data.rejected || [] };
  },

  /**
   * Reads an uploaded invoice photo / PDF with AI. Resolves to null (never throws) when the file cannot be read,
   * so a failed read never blocks the upload - the user just fills the form by hand.
   */
  async extractInvoice(organization: string, bucketPath: string): Promise<ExtractedInvoice | null> {
    try {
      const response = await axiosInstance.post(
        ENDPOINTS.EXTRACT_EXPENSE_INVOICE,
        { organization, bucketPath },
        { timeout: 90000 }
      );
      return response.data?.success ? (response.data.data as ExtractedInvoice) : null;
    } catch {
      return null;
    }
  },

  /** Short-lived (15 min) signed link - the bucket is private, so a file can only be opened through this. */
  async getFileUrl(organization: string, bucketPath: string): Promise<string> {
    const response = await axiosInstance.post(ENDPOINTS.GET_EXPENSE_FILE_URL, { organization, bucketPath });
    return ensureOk(response.data, 'no url').url;
  },
};
