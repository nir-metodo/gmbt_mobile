import React, { useEffect, useState } from 'react';
import { View, Pressable, ActivityIndicator, ScrollView } from 'react-native';
import { Text, Chip } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useAppTheme } from '../../hooks/useAppTheme';
import { usersApi } from '../../services/api/users';
import type { OrgUser, QuickMessageVisibility } from '../../types';
import { rtlRow } from '../../hooks/useRowDirection';

export const EMPTY_QUICK_VISIBILITY: QuickMessageVisibility = { visibility: 'all', sharedWithUserIds: [] };

interface Props {
  organization: string;
  myId?: string;
  value: QuickMessageVisibility;
  onChange: (v: QuickMessageVisibility) => void;
  isRTL: boolean;
}

/** Who can use a quick message: everyone, specific users (plus me), or only me. */
export const QuickMessageVisibilityField: React.FC<Props> = ({ organization, myId, value, onChange, isRTL }) => {
  const theme = useAppTheme();
  const [users, setUsers] = useState<OrgUser[]>([]);
  const [loading, setLoading] = useState(false);
  const vis = value.visibility || 'all';
  const shared = value.sharedWithUserIds || [];
  const align = isRTL ? 'right' : 'left';

  // The user list is only needed for "specific users" - load it lazily, once.
  useEffect(() => {
    if (vis !== 'users' || users.length > 0 || !organization) return;
    let alive = true;
    setLoading(true);
    usersApi
      .getAll(organization)
      .then((list) => alive && setUsers((list || []).filter((u) => (u.uID || u.userId || u.id) && (u.uID || u.userId || u.id) !== myId)))
      .catch(() => alive && setUsers([]))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [vis, organization, myId, users.length]);

  const options: { key: QuickMessageVisibility['visibility']; label: string }[] = [
    { key: 'all', label: isRTL ? 'כל המשתמשים' : 'All users' },
    { key: 'users', label: isRTL ? 'משתמשים ספציפיים' : 'Specific users' },
    { key: 'me', label: isRTL ? 'רק אני' : 'Only me' },
  ];

  const toggle = (id: string) =>
    onChange({ visibility: 'users', sharedWithUserIds: shared.includes(id) ? shared.filter((x) => x !== id) : [...shared, id] });

  return (
    <View style={{ gap: 6 }}>
      <Text variant="labelMedium" style={{ color: theme.colors.onSurfaceVariant, textAlign: align }}>
        {isRTL ? 'מי יכול להשתמש בהודעה' : 'Who can use this message'}
      </Text>
      <View style={{ flexDirection: rtlRow(isRTL), flexWrap: 'wrap', gap: 6 }}>
        {options.map((o) => (
          <Chip
            key={o.key}
            compact
            selected={vis === o.key}
            onPress={() => onChange({ visibility: o.key, sharedWithUserIds: o.key === 'users' ? shared : [] })}
          >
            {o.label}
          </Chip>
        ))}
      </View>
      {vis === 'users' ? (
        <View style={{ borderWidth: 1, borderColor: theme.colors.outline, borderRadius: 8, maxHeight: 170 }}>
          {loading ? (
            <ActivityIndicator style={{ margin: 12 }} color={theme.colors.primary} />
          ) : users.length === 0 ? (
            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, padding: 10, textAlign: align }}>
              {isRTL ? 'אין משתמשים נוספים בארגון' : 'No other users in the organization'}
            </Text>
          ) : (
            <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled">
              {users.map((u) => {
                const id = (u.uID || u.userId || u.id) as string;
                const on = shared.includes(id);
                return (
                  <Pressable
                    key={id}
                    onPress={() => toggle(id)}
                    style={({ pressed }) => [{ flexDirection: rtlRow(isRTL), alignItems: 'center', gap: 8, paddingHorizontal: 10, paddingVertical: 8 }, pressed && { backgroundColor: theme.colors.surfaceVariant }]}
                  >
                    <MaterialCommunityIcons name={on ? 'checkbox-marked' : 'checkbox-blank-outline'} size={20} color={on ? theme.colors.primary : theme.colors.onSurfaceVariant} />
                    <Text variant="bodyMedium" style={{ color: theme.colors.onSurface, flex: 1, textAlign: align }} numberOfLines={1}>
                      {u.fullname || u.userName || u.email || id}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          )}
        </View>
      ) : null}
      <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, textAlign: align }}>
        {vis === 'me'
          ? (isRTL ? 'ההודעה תופיע רק לך' : 'Only you will see this message')
          : vis === 'users'
            ? (isRTL ? 'ההודעה תופיע לך ולמשתמשים שנבחרו' : 'You and the selected users will see this message')
            : (isRTL ? 'ההודעה תופיע לכל משתמשי הארגון' : 'Everyone in the organization will see this message')}
      </Text>
    </View>
  );
};

export default QuickMessageVisibilityField;
