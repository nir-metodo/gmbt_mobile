import React from 'react';
import { View, Pressable, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { Text } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useAppTheme } from '../../hooks/useAppTheme';
import { useRTL } from '../../hooks/useRTL';
import { rtlRow } from '../../hooks/useRowDirection';
import { GAMBOT_AI_USER_ID, type MentionedUser } from '../../utils/mentions';

interface MentionChipsProps {
  mentions: MentionedUser[];
  onRemove: (userId: string) => void;
  // Optional one-line explanation shown before the chips (e.g. "internal message - not sent to the customer").
  hint?: string;
  style?: StyleProp<ViewStyle>;
}

// The attached @mentions of a composer, as removable chips (web parity: ChatContainer "Mention Pills").
// A chip exists only for a user that was really picked from the @ list, so seeing it = the tag is attached,
// and its absence = whatever "@..." is in the text box is just text.
export function MentionChips({ mentions, onRemove, hint, style }: MentionChipsProps) {
  const theme = useAppTheme();
  const { isRTL } = useRTL();
  if (mentions.length === 0) return null;

  const chipBg = theme.dark ? '#4c1d95' : '#ede9fe';
  const chipFg = theme.dark ? '#ede9fe' : '#6d28d9';
  const hintFg = theme.dark ? '#c4b5fd' : '#6d28d9';

  return (
    <View style={[styles.row, { flexDirection: rtlRow(isRTL) }, style]}>
      {hint ? (
        <View style={[styles.hint, { flexDirection: rtlRow(isRTL) }]}>
          <MaterialCommunityIcons name="message-badge-outline" size={14} color={hintFg} />
          <Text style={[styles.hintText, { color: hintFg }]}>{hint}</Text>
        </View>
      ) : null}
      {mentions.map((m) => (
        <View key={m.userId} style={[styles.chip, { backgroundColor: chipBg, flexDirection: rtlRow(isRTL) }]}>
          <MaterialCommunityIcons
            name={m.userId === GAMBOT_AI_USER_ID ? 'robot-outline' : 'account-circle-outline'}
            size={15}
            color={chipFg}
          />
          <Text style={[styles.chipText, { color: chipFg }]} numberOfLines={1}>{`@${m.userName}`}</Text>
          <Pressable
            onPress={() => onRemove(m.userId)}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel={isRTL ? `הסר אזכור ${m.userName}` : `Remove mention ${m.userName}`}
          >
            <MaterialCommunityIcons name="close-circle" size={17} color={chipFg} />
          </Pressable>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingTop: 6,
    paddingBottom: 2,
  },
  hint: {
    alignItems: 'center',
    gap: 4,
  },
  hintText: {
    fontSize: 12,
    fontWeight: '600',
  },
  chip: {
    alignItems: 'center',
    gap: 5,
    borderRadius: 14,
    paddingHorizontal: 10,
    paddingVertical: 4,
    maxWidth: 240,
  },
  chipText: {
    fontSize: 13,
    fontWeight: '700',
    flexShrink: 1,
  },
});
