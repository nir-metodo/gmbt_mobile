import React, { useEffect, useRef } from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import { useAppTheme } from '../hooks/useAppTheme';

interface ListSkeletonProps {
  /** How many placeholder rows to draw. */
  rows?: number;
  /** Round avatar on the start side (chats / contacts / leads). */
  avatar?: boolean;
}

/**
 * Loading placeholder for the first load of a list: grey rows that pulse, instead of a lone spinner on an empty screen.
 * Pure UI - colours come from the theme (so it also works in dark mode).
 */
export function ListSkeleton({ rows = 8, avatar = true }: ListSkeletonProps) {
  const theme = useAppTheme();
  const pulse = useRef(new Animated.Value(0.45)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 700, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0.45, duration: 700, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);

  const block = theme.colors.surfaceVariant;

  return (
    <View style={styles.wrap} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {Array.from({ length: rows }).map((_, i) => (
        <Animated.View key={i} style={[styles.row, { opacity: pulse, borderBottomColor: theme.colors.outline }]}>
          {avatar ? <View style={[styles.avatar, { backgroundColor: block }]} /> : null}
          <View style={styles.lines}>
            <View style={[styles.line, { backgroundColor: block, width: `${55 + ((i * 13) % 30)}%` }]} />
            <View style={[styles.line, { backgroundColor: block, width: `${30 + ((i * 17) % 35)}%`, height: 10, marginTop: 8 }]} />
          </View>
        </Animated.View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth },
  avatar: { width: 44, height: 44, borderRadius: 22, marginEnd: 12 },
  lines: { flex: 1 },
  line: { height: 14, borderRadius: 7 },
});

export default ListSkeleton;
