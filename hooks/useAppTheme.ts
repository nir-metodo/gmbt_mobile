import { useColorScheme } from 'react-native';
import { lightTheme, darkTheme } from '../constants/theme';
import { useSettingsStore } from '../stores/settingsStore';
import { setDarkMode } from '../utils/dynColor';

export function useAppTheme() {
  const systemScheme = useColorScheme();
  const themeSetting = useSettingsStore((s) => s.theme);

  const isDark =
    themeSetting === 'dark' ||
    (themeSetting === 'system' && systemScheme === 'dark');

  // Module-level styles (StyleSheet.create) read their dark colours through utils/dynColor at render time.
  setDarkMode(isDark);

  return isDark ? darkTheme : lightTheme;
}
