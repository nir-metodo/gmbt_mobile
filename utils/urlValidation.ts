// Strict web-link validation for WhatsApp template buttons (same rules as the web app / website).
// `new URL()` alone accepts junk ("example.c", "www..com", ".com", "exam,ple.com", "https://@x.com"...).
// Host must be a real domain: >=2 labels of letters/digits/hyphen, letters-only TLD of 2+ chars; http/https only,
// no spaces / backslashes / user-info. A missing scheme is accepted (normalizeWebUrl prepends https://).

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const TLD = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/i;
const MAX_URL_LENGTH = 2000;

export function normalizeWebUrl(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  return /^https?:\/\//i.test(s) ? s : `https://${s.replace(/^\/+/, '')}`;
}

export function isValidWebUrl(raw: string): boolean {
  const s = String(raw || '').trim();
  if (!s || s.length > MAX_URL_LENGTH || /\s/.test(s) || s.includes('\\')) return false;

  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s);
  // "mailto:x", "javascript:x", "https:/x" - looks like a scheme but is not http(s)://  ("example.com:8080/x" is fine)
  if (!hasScheme && /^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[^/?#]*:\d+(?:[/?#]|$)/.test(s)) return false;

  const full = hasScheme ? s : `https://${s}`;
  const m = full.match(/^(https?):\/\/([^/?#]*)/i);
  if (!m || !m[2] || m[2].includes('@')) return false;

  try {
    const labels = new URL(full).hostname.split('.');
    return labels.length >= 2 && labels.every((l) => LABEL.test(l)) && TLD.test(labels[labels.length - 1]);
  } catch {
    return false;
  }
}
