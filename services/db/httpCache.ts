import type { TableDef } from './repository';
import { upsertMany, getById } from './repository';

// Last successful answer of every read (GET) request, saved on the device. When the phone has no signal (or the
// server is down) the API layer returns the saved answer instead of failing, so EVERY list / detail screen keeps
// showing its last data - leads, cases, quotes, invoices, customers, catalog, ... - without per-screen work.
// The table lives in the local DB, which is wiped on logout / org switch.
const TABLE: TableDef = { name: 'cache_http', columns: [{ name: 'organization', type: 'TEXT', index: true }] };

const MAX_BYTES = 3_000_000;
const MIN_REWRITE_MS = 20_000;
const lastWrite = new Map<string, number>();

// Never cached: auth, live status, signed links, uploads - anything where an old answer would mislead.
const SKIP = /refresh-token|login|logout|token|poll|heartbeat|status|unread|sip|signed|upload|download|stream|presence|typing|health/i;

export function cacheKeyFor(config: any): string {
  const base = String(config?.baseURL || '') + String(config?.url || '');
  let params = '';
  try {
    const p = config?.params;
    if (p && typeof p === 'object') {
      params = Object.keys(p).sort().map((k) => `${k}=${typeof p[k] === 'object' ? JSON.stringify(p[k]) : p[k]}`).join('&');
    }
  } catch { /* unserialisable params: key by url only */ }
  return `GET ${base}?${params}`;
}

export function isCacheable(config: any): boolean {
  if (!config || String(config.method || 'get').toLowerCase() !== 'get') return false;
  if (config.responseType && config.responseType !== 'json') return false;
  return !SKIP.test(String(config.url || ''));
}

export function saveHttp(config: any, data: any): void {
  try {
    if (!isCacheable(config) || data == null) return;
    if (typeof data === 'object' && (data as any).Success === false) return;
    const key = cacheKeyFor(config);
    const now = Date.now();
    if (now - (lastWrite.get(key) || 0) < MIN_REWRITE_MS) return;
    const json = JSON.stringify(data);
    if (json.length > MAX_BYTES) return;
    lastWrite.set(key, now);
    upsertMany(TABLE, [{ body: data }], () => ({ id: key, columns: { organization: '' }, data: { body: data } })).catch(() => {});
  } catch { /* caching must never break a request */ }
}

export async function readHttp(config: any): Promise<any | undefined> {
  try {
    if (!isCacheable(config)) return undefined;
    const row = await getById<{ body: any }>(TABLE, cacheKeyFor(config));
    return row ? row.body : undefined;
  } catch {
    return undefined;
  }
}
