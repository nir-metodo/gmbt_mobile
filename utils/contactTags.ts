// Tags shown on a conversation row in the chat list (same rules as the web sidebar, src/components/Chats/contactTags.js).
//
// A contact's `keys` mix two kinds of tags:
//  - tags a person (or a Botomation flow) chose on purpose: "VIP", "ממתין לתשלום", "Facebook"...
//  - tags the system stamps on its own ("Created By Contact Sync", "Referral-ad", "USE_AGENT", "Shared Contact"), which say
//    nothing a rep needs to scan in a list. How a contact was created is on the contact itself (`createdByMethod`, `createdOn`).
// The row shows only the first kind, newest first. Add a name here if the backend starts stamping a new one.

const SYSTEM_TAGS = new Set(['use_agent', 'shared contact']);
const SYSTEM_TAG_PREFIXES = ['referral-', 'created by '];

export const isSystemTag = (tag: unknown): boolean => {
  const t = String(tag == null ? '' : tag).trim().toLowerCase();
  if (!t) return false;
  return SYSTEM_TAGS.has(t) || SYSTEM_TAG_PREFIXES.some((p) => t.startsWith(p));
};

/**
 * The chat store keeps `tags` (an array built from the contact's `keys` when the list loads) and BOTH tag editors update it
 * (the chat screen only writes `tags`), so it is the freshest copy. `keys` is the fallback - it can also arrive as one
 * comma separated string, which `tags` does not carry.
 */
const rawTags = (contact: { keys?: unknown; tags?: unknown } | null | undefined): string[] => {
  const asText = (x: unknown) => String(x == null ? '' : x);
  const tags = contact?.tags;
  if (Array.isArray(tags) && (tags.length > 0 || typeof contact?.keys !== 'string')) return tags.map(asText);
  const keys = contact?.keys;
  if (Array.isArray(keys)) return keys.map(asText);
  if (typeof keys === 'string' && keys) return keys.split(',');
  return [];
};

/** The tags worth showing on a row: user-added only, de-duplicated, NEWEST FIRST (tags are appended as they are added). */
export const getUserTags = (contact: { keys?: unknown; tags?: unknown } | null | undefined): string[] => {
  const raw = rawTags(contact);
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = raw.length - 1; i >= 0; i--) {
    const tag = raw[i].trim();
    if (!tag || isSystemTag(tag)) continue;
    const id = tag.toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(tag);
  }
  return out;
};

/** The tags that fit on the row and the rest (shown as "+N"). */
export const splitTagsForRow = (tags: string[], max: number): { shown: string[]; hidden: string[] } => {
  const list = Array.isArray(tags) ? tags : [];
  const n = Math.max(0, Math.floor(max) || 0);
  return { shown: list.slice(0, n), hidden: list.slice(n) };
};

/** The company on a row: the linked customer's name, or just "Customer" when only the id was stamped. Empty = none. */
export const rowCompanyName = (
  contact: { customerEntityName?: unknown; customerId?: unknown } | null | undefined,
  fallback: string,
): string => {
  const name = String(contact?.customerEntityName == null ? '' : contact.customerEntityName).trim();
  if (name) return name;
  return contact?.customerId ? fallback : '';
};
