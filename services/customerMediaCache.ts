import { customerMediaApi, type CustomerMediaData } from './api/customerMedia';

// The customer's media is read from several places on the server (own files, the contacts' files and the media of their WhatsApp chats),
// so it is the slowest thing of the customer. It is fetched in the background as soon as the customer page opens, kept here per
// customer, and the media screen shows what is kept at once and only refreshes it quietly.

const FRESH_MS = 60 * 1000; // younger than this: the screen does not refetch at all

interface Entry { data: CustomerMediaData; at: number }

const cache = new Map<string, Entry>();
const inflight = new Map<string, { promise: Promise<CustomerMediaData>; seq: number }>();
const applied = new Map<string, number>(); // key -> seq of the request whose answer is in `cache`
let seqCounter = 0;

const keyOf = (org: string, customerId: string) => `${org}|${customerId}`;

export const cachedMedia = (org: string, customerId: string): Entry | null => cache.get(keyOf(org, customerId)) || null;
export const isFresh = (entry: Entry | null | undefined): boolean => !!entry && Date.now() - entry.at < FRESH_MS;

/**
 * Resolves the server answer; a successful one is kept for the next visit. `force` starts a new request even when one is running -
 * used after an upload, because the running one may predate it (and its answer must not overwrite the newer one).
 */
export const fetchMedia = (org: string, customerId: string, force = false): Promise<CustomerMediaData> => {
  const key = keyOf(org, customerId);
  const running = inflight.get(key);
  if (!force && running) return running.promise;
  const seq = ++seqCounter;
  const promise = customerMediaApi.get(org, customerId)
    .then((data) => {
      // a request that started earlier must never overwrite the answer of one that started later
      if (seq > (applied.get(key) || 0)) {
        cache.set(key, { data, at: Date.now() });
        applied.set(key, seq);
      }
      return data;
    })
    .finally(() => {
      if (inflight.get(key)?.seq === seq) inflight.delete(key);
    });
  inflight.set(key, { promise, seq });
  return promise;
};

/** Warms the cache without blocking anything: skipped when a fresh copy exists or a request is already running; failures are ignored. */
export const prefetchMedia = (org: string, customerId: string): Promise<CustomerMediaData | null> => {
  if (!org || !customerId) return Promise.resolve(null);
  const key = keyOf(org, customerId);
  if (isFresh(cache.get(key) || null)) return Promise.resolve(cache.get(key)!.data);
  return fetchMedia(org, customerId).catch(() => null);
};

/**
 * Applies a change the user just made (media put in a folder, a folder renamed, ...) to the kept copy, so the next visit does not show the old
 * state and nothing has to be refetched. The answer of a request that started before the change must not undo it, so it counts as applied already.
 */
export const updateCachedMedia = (org: string, customerId: string, mutate: (d: CustomerMediaData) => CustomerMediaData): void => {
  const key = keyOf(org, customerId);
  const entry = cache.get(key);
  if (!entry) return;
  cache.set(key, { data: mutate(entry.data), at: entry.at });
  applied.set(key, seqCounter);
};

export const clearMediaCache = (): void => {
  cache.clear();
  inflight.clear();
  applied.clear();
};
