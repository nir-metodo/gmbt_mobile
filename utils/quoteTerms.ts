// Dynamic placeholders for the quote "default terms" (Settings → Quotes). Resolved once, when a new quote is created:
//   {{endOfMonth}} -> last day of the current month, dd/MM/yyyy (e.g. 31/12/2026)
//   {{month}}      -> current month name and year (e.g. דצמבר 2026)
//   {{today}}      -> today, dd/MM/yyyy
const HE_MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
const EN_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const pad = (n: number) => String(n).padStart(2, '0');
const fmt = (d: Date) => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;

/** Month-name language follows the language of the terms text itself unless `isHebrew` is passed. */
export function resolveQuoteTerms(text?: string | null, isHebrew?: boolean, now: Date = new Date()): string {
  if (!text || text.indexOf('{{') === -1) return text || '';
  const he = isHebrew === undefined ? /[\u0590-\u05FF]/.test(text) : isHebrew;
  const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const monthName = `${(he ? HE_MONTHS : EN_MONTHS)[now.getMonth()]} ${now.getFullYear()}`;
  return text
    .replace(/\{\{\s*endOfMonth\s*\}\}/gi, fmt(endOfMonth))
    .replace(/\{\{\s*month\s*\}\}/gi, monthName)
    .replace(/\{\{\s*today\s*\}\}/gi, fmt(now));
}
