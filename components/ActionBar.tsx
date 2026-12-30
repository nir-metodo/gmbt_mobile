import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useAppTheme } from '../hooks/useAppTheme';
import { useRowDirection } from '../hooks/useRowDirection';

type IconName = React.ComponentProps<typeof MaterialCommunityIcons>['name'];

interface ActionButtonProps {
  icon: IconName;
  label: string;
  color: string;
  /** Light-mode circle background; in dark mode the circle is a soft tint of `color` instead. */
  bg?: string;
  onPress: () => void;
}

/** One quick action: round icon on top, one short label under it. Shares the row evenly with its siblings. */
export function ActionButton({ icon, label, color, bg, onPress }: ActionButtonProps) {
  const theme = useAppTheme();
  const circle = theme.dark ? `${color.length === 7 ? color : '#888888'}2e` : bg || `${color}1f`;
  return (
    <Pressable style={styles.btn} onPress={onPress} accessibilityRole="button" accessibilityLabel={label} hitSlop={4}>
      <View style={[styles.circle, { backgroundColor: circle }]}>
        <MaterialCommunityIcons name={icon} size={20} color={color} />
      </View>
      <Text style={[styles.label, { color: theme.colors.onSurfaceVariant }]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

/** The quick-actions strip of a record (lead / contact ...): ALL actions in ONE row, never wrapping. */
export function ActionBar({ children }: { children: React.ReactNode }) {
  const theme = useAppTheme();
  const direction = useRowDirection();
  return (
    <View style={[styles.row, { flexDirection: direction, borderBottomColor: theme.colors.outline }]}>{children}</View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexWrap: 'nowrap',
    alignItems: 'flex-start',
    paddingHorizontal: 8,
    paddingVertical: 10,
    gap: 2,
  },
  btn: { flex: 1, minWidth: 0, alignItems: 'center' },
  circle: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  label: { fontSize: 12, marginTop: 4, fontWeight: '500', textAlign: 'center', alignSelf: 'stretch' },
});

export default ActionBar;
