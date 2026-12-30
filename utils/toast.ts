/**
 * Non-blocking message (Snackbar) instead of a modal Alert.alert for plain info / success / error notices.
 * Alert.alert stays for real confirmations (with buttons). The host lives in components/ToastHost.tsx.
 */
export type ToastKind = 'info' | 'success' | 'error';
export interface ToastMessage {
  id: number;
  text: string;
  kind: ToastKind;
}

type Listener = (m: ToastMessage) => void;
let listener: Listener | null = null;
let seq = 0;

export function subscribeToast(l: Listener | null) {
  listener = l;
}

const GENERIC_TITLE = /^(✅|⚠️|❌|שגיאה|הצלחה|error|success|הרשאה נדרשת|permission required|notice|הודעה)$/i;
const ERROR_WORDS = /שגיאה|נכשל|לא נשמר|לא הצליח|error|fail|invalid|denied|לא תקין|אסור/i;
const SUCCESS_WORDS = /✅|הצלחה|נשמר|נוצר|נשלח|הועתק|עודכן|נמחק|success|saved|created|sent|copied|updated|deleted/i;

/** Drop-in replacement for the simple forms Alert.alert(title) / Alert.alert(title, message). */
export function toast(title?: unknown, message?: unknown, kind?: ToastKind) {
  const t = title == null ? '' : String(title).trim();
  const m = message == null ? '' : String(message).trim();
  let text: string;
  if (m && GENERIC_TITLE.test(t)) text = m;
  else if (m && t) text = `${t}\n${m}`;
  else text = m || t;
  if (!text) return;
  const k: ToastKind = kind ?? (ERROR_WORDS.test(`${t} ${m}`) ? 'error' : SUCCESS_WORDS.test(`${t} ${m}`) ? 'success' : 'info');
  listener?.({ id: ++seq, text, kind: k });
}
