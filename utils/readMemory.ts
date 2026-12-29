// Remembering what the user has just read.
//
// The server's chat list is a snapshot that can be ~1 minute behind, and a different server instance answers each call. The chat list screen
// re-reads it every time it comes back into focus (e.g. when the user leaves a chat), so a re-read right after the user opened a chat can still
// carry that chat's OLD unread / "not read by a human" flags and bring its badge back.
//
// So we remember each chat the user just read together with the time of its last message at that moment: a re-read row that carries NO NEWER
// message than that is stale as far as these flags go. A newer message (the customer wrote again, a bot answered) is real news and is left alone.
import { chatKeyNorm } from './channels';

export const READ_MEMORY_MS = 90_000;

interface ReadMarks {
  phoneNumber?: string;
  lastMessageTime?: string;
  isRead?: boolean;
  humanReviewed?: boolean;
  unreadCount?: number;
}

const memory = new Map<string, { lastMs: number; at: number }>();

const timeMs = (row: ReadMarks): number => {
  const t = new Date(row.lastMessageTime || 0).getTime();
  return Number.isFinite(t) ? t : 0;
};

/** The user read this chat now; lastMs = the time (ms) of its last message at this moment. */
export function rememberRead(phone: string | undefined, lastMs: number, now: number = Date.now()): void {
  const k = chatKeyNorm(phone);
  if (!k || !(lastMs > 0)) return;
  memory.set(k, { lastMs, at: now });
}

/** The user marked it unread on purpose: a list re-read must show it as the server says. */
export function forgetRead(phone: string | undefined): void {
  const k = chatKeyNorm(phone);
  if (k) memory.delete(k);
}

/**
 * Applied to a row that came from a server list read: a chat the user read a moment ago that carries no newer message is read.
 * Returns the same row when nothing needs changing.
 */
export function holdReadMarks<T extends ReadMarks>(row: T, now: number = Date.now()): T {
  if (memory.size === 0) return row;
  if (row.isRead !== false && row.humanReviewed !== false) return row; // nothing to hold
  const k = chatKeyNorm(row.phoneNumber);
  const m = memory.get(k);
  if (!m) return row;
  if (now - m.at > READ_MEMORY_MS) {
    memory.delete(k);
    return row;
  }
  const ms = timeMs(row);
  if (!(ms > 0 && ms <= m.lastMs)) return row; // a newer message (or none we can compare): the flags are real
  return { ...row, isRead: true, humanReviewed: true, unreadCount: 0 };
}

/** For tests only. */
export function _resetReadMemory(): void {
  memory.clear();
}
