import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Text } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { useAppTheme } from '../hooks/useAppTheme';
import { useNetworkStatus } from '../utils/network';

/**
 * "No connection" strip for the main list screens: shown only while the phone has no network link (or NetInfo knows the internet is
 * unreachable), gone by itself when the network is back. Renders nothing when online, so it costs nothing on the happy path.
 */
export default function OfflineBanner() {
  const net = useNetworkStatus();
  const theme = useAppTheme();
  const { t } = useTranslation();

  if (net.online && net.internetReachable !== false) return null;

  return (
    <View style={[styles.bar, { backgroundColor: theme.colors.errorContainer }]} accessibilityRole="alert">
      <MaterialCommunityIcons name="wifi-off" size={16} color={theme.colors.error} />
      <Text style={[styles.text, { color: theme.colors.error }]} numberOfLines={2}>
        {t('common.noConnection', 'אין חיבור לאינטרנט. הנתונים יתעדכנו כשהחיבור יחזור.')}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  text: {
    fontSize: 12,
    fontWeight: '600',
    textAlign: 'center',
  },
});
