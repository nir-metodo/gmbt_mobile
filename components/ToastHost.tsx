import React, { useEffect, useState } from 'react';
import { Snackbar } from 'react-native-paper';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { subscribeToast, ToastMessage } from '../utils/toast';
import { useAppTheme } from '../hooks/useAppTheme';

/** Single Snackbar for the whole app; messages come from utils/toast. */
export function ToastHost() {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const [msg, setMsg] = useState<ToastMessage | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    subscribeToast((m) => {
      setMsg(m);
      setVisible(true);
    });
    return () => subscribeToast(null);
  }, []);

  const bg = msg?.kind === 'error' ? '#b3261e' : msg?.kind === 'success' ? '#2e6155' : theme.dark ? '#2b3038' : '#2f3437';

  return (
    <Snackbar
      key={msg?.id}
      visible={visible}
      onDismiss={() => setVisible(false)}
      duration={msg?.kind === 'error' ? 5500 : 3200}
      wrapperStyle={{ bottom: 64 + insets.bottom }}
      style={{ backgroundColor: bg, borderRadius: 14 }}
      theme={{ colors: { inverseOnSurface: '#FFFFFF', inverseSurface: bg, inversePrimary: '#FFFFFF' } } as any}
      action={{ label: '✕', onPress: () => setVisible(false), textColor: '#FFFFFF' } as any}
    >
      {msg?.text ?? ''}
    </Snackbar>
  );
}

export default ToastHost;
