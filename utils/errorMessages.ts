import i18n from 'i18next';
import { ServerSaveError } from '../services/api/responseGuard';

/**
 * One readable message for a failed save, instead of an empty "Error" alert or the raw "Request failed with status code 500".
 * Hebrew / English by the app language. Pass the result to Alert.alert as the message.
 */
export function describeSaveError(err: unknown): string {
  const he = !String(i18n.language || 'he').startsWith('en');
  const e: any = err;
  const status: number | undefined = e?.response?.status;
  const code = String(e?.code || '');
  const msg = String(e?.message || '');

  // The server answered, but refused (Success:false). Its own message is shown only when it is short and readable.
  if (err instanceof ServerSaveError) {
    if (err.serverMessage && !/exception|stack|at\s.+\(/i.test(err.serverMessage)) {
      return he ? `השמירה נדחתה: ${err.serverMessage}` : `The save was rejected: ${err.serverMessage}`;
    }
    return he ? 'השרת לא שמר את השינויים. נסו שוב.' : 'The server did not save the changes. Please try again.';
  }
  // No connection / timeout
  if (!e?.response && (msg === 'Network Error' || code === 'ERR_NETWORK' || code === 'ECONNABORTED' || /timeout/i.test(msg))) {
    return he ? 'אין חיבור יציב לרשת. השינויים לא נשמרו, בדקו את החיבור ונסו שוב.' : 'No stable connection. Your changes were not saved - check your connection and try again.';
  }
  if (status === 401) return he ? 'ההתחברות פגה. התחברו מחדש ונסו שוב.' : 'Your session expired. Sign in again and retry.';
  if (status === 403) return he ? 'אין לכם הרשאה לבצע פעולה זו.' : 'You do not have permission to do this.';
  if (status && status >= 400 && status < 500) return he ? 'הנתונים לא תקינים ולא נשמרו. בדקו את השדות ונסו שוב.' : 'The data is not valid and was not saved. Check the fields and try again.';
  if (status && status >= 500) return he ? 'תקלה זמנית בשרת. השינויים לא נשמרו, נסו שוב בעוד רגע.' : 'A temporary server problem. Your changes were not saved - try again in a moment.';
  return he ? 'השמירה נכשלה. השינויים לא נשמרו, נסו שוב.' : 'Saving failed. Your changes were not saved - try again.';
}
