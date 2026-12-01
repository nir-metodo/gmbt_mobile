import type { Quote } from '../types';

// Free-text quote search - same rules as the server (GetQuotesPaginated): every typed word must be found somewhere in the quote
// (title, number, customer name / company / phone / email / extra contacts, line descriptions, notes, terms, salesperson, linked lead,
// shipping address, invoice number, amount). Phone-looking words match any phone format.

const nationalDigits = (s: string): string => {
  const d = (s || '').replace(/\D/g, '');
  if (d.startsWith('972')) return d.slice(3);
  if (d.startsWith('0')) return d.slice(1);
  return d;
};

export function quoteMatchesQuery(q: Quote, query: string): boolean {
  const tokens = (query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;

  const any = q as any;
  const parts: string[] = [];
  const phones: string[] = [];
  const add = (v: unknown) => { if (v !== undefined && v !== null && String(v).trim()) parts.push(String(v).toLowerCase()); };
  const addPhone = (v: unknown) => {
    add(v);
    const n = nationalDigits(String(v ?? ''));
    if (n) phones.push(n);
  };

  [q.title, q.quoteNumber, q.contactName, q.contactCompany, q.contactEmail, q.notes, q.terms, q.salespersonName, q.leadTitle,
    q.invoiceDocumentNumber, any.createdByName].forEach(add);
  addPhone(q.contactPhone);
  addPhone(q.phoneNumber);
  (q.items || []).forEach((it: any) => { add(it?.description); add(it?.name); add(it?.sku); });
  (q.additionalContacts || []).forEach((c) => { add(c?.name); add(c?.email); addPhone(c?.phone); });
  if (q.shipping) { add(q.shipping.address); add(q.shipping.city); add(q.shipping.notes); }
  [q.total, q.subtotal].forEach((n) => { if (typeof n === 'number') add(String(Math.round(n * 100) / 100)); });

  const hay = parts.join('\n');
  return tokens.every((token) => {
    if (hay.includes(token)) return true;
    if (/^[\d\s\-+().]+$/.test(token)) {
      const td = nationalDigits(token);
      if (td.length >= 3 && phones.some((p) => p.includes(td))) return true;
    }
    return false;
  });
}
