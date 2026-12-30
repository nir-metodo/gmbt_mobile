import { I18nManager } from 'react-native';
import { useSettingsStore } from '../stores/settingsStore';

export function useRTL() {
  const language = useSettingsStore((s) => s.language);
  const isRTL = language === 'he' || I18nManager.isRTL;

  return {
    isRTL,
    textAlign: isRTL ? 'right' as const : 'left' as const,
    // The app forces NATIVE RTL (I18nManager.forceRTL): a plain 'row' already flows right→left, so adding
    // 'row-reverse' on top flipped rows back to left→right (back arrow / chevrons on the wrong side in Hebrew).
    // Only reverse manually when the layout is NOT natively RTL.
    flexDirection: I18nManager.isRTL ? 'row' as const : isRTL ? 'row-reverse' as const : 'row' as const,
    writingDirection: isRTL ? 'rtl' as const : 'ltr' as const,
    alignSelf: I18nManager.isRTL ? 'flex-start' as const : isRTL ? 'flex-end' as const : 'flex-start' as const,
  };
}
