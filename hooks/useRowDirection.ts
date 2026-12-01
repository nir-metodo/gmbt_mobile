import { I18nManager } from 'react-native';
import { useRTL } from './useRTL';

/**
 * Direction to use for a horizontal row that must flow right-to-left in Hebrew.
 *
 * The app forces NATIVE RTL (I18nManager.forceRTL) so a plain 'row' already flows right→left and a
 * horizontal ScrollView starts at the right edge. useRTL()'s 'row-reverse' on top of that would flip
 * the row back to left→right, so only reverse when the layout is NOT natively RTL.
 */
export function useRowDirection(): 'row' | 'row-reverse' {
  const { flexDirection } = useRTL();
  return I18nManager.isRTL ? 'row' : flexDirection;
}

/**
 * Same as useRowDirection() but a plain function, for screens that already have `isRTL`.
 * Use it for header rows (back arrow first) so the arrow sits on the right in Hebrew and on the left in English.
 */
export function rtlRow(isRTL: boolean): 'row' | 'row-reverse' {
  return I18nManager.isRTL ? 'row' : isRTL ? 'row-reverse' : 'row';
}
