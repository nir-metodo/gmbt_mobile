import React, { useRef } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useAppTheme } from '../../hooks/useAppTheme';
import { useRowDirection } from '../../hooks/useRowDirection';
import { StatusFilterBar } from '../StatusFilterBar';
import { withAlpha } from '../../utils/formatters';
import { LAYER_GROUPS, groupOf, type LayerKey } from '../../utils/customerLayers';

interface Props {
  layer: LayerKey;
  onChange: (layer: LayerKey) => void;
  /** Layers the user may see at all (e.g. calls need the phone-calls permission). */
  allowed: (layer: LayerKey) => boolean;
  /** Item count of a layer; undefined while it is not known yet (documents / payments / calls are read when opened). */
  count: (layer: LayerKey) => number | undefined;
  label: (layer: LayerKey) => string;
  color: (layer: LayerKey) => string;
  groupLabel: (labelKey: string) => string;
}

/**
 * Two rows instead of one wall of twelve chips: the groups of the customer card (people / sales / finance / communication / files / work),
 * and - only when the open group has more than one layer - the layers inside it. The group remembers the layer last open in it.
 */
export function CustomerLayerNav({ layer, onChange, allowed, count, label, color, groupLabel }: Props) {
  const theme = useAppTheme();
  const rowDirection = useRowDirection();
  const remembered = useRef<Record<string, LayerKey>>({});

  const groups = LAYER_GROUPS
    .map((g) => ({ ...g, layers: g.layers.filter(allowed) }))
    .filter((g) => g.layers.length > 0);
  const active = groupOf(layer);
  remembered.current[active.key] = layer;
  const activeLayers = groups.find((g) => g.key === active.key)?.layers ?? [];

  return (
    <View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.groups, { flexDirection: rowDirection }]}
        style={[
          { backgroundColor: theme.colors.surface },
          activeLayers.length <= 1 && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.outlineVariant },
        ]}
      >
        {groups.map((g) => {
          const on = g.key === active.key;
          const counts = g.layers.map(count);
          const total = counts.every((n) => n !== undefined) ? (counts as number[]).reduce((a, b) => a + b, 0) : undefined;
          return (
            <Pressable
              key={g.key}
              onPress={() => onChange(remembered.current[g.key] && g.layers.includes(remembered.current[g.key]) ? remembered.current[g.key] : g.layers[0])}
              hitSlop={4}
              style={[
                styles.group,
                on ? { backgroundColor: withAlpha(g.color, 0.14), borderColor: g.color } : { backgroundColor: theme.colors.surfaceVariant, borderColor: 'transparent' },
              ]}
            >
              <MaterialCommunityIcons name={g.icon as any} size={18} color={on ? g.color : theme.colors.onSurfaceVariant} />
              <Text style={{ fontSize: 13, color: on ? g.color : theme.colors.onSurfaceVariant, fontWeight: on ? '700' : '400' }} numberOfLines={1}>
                {groupLabel(g.labelKey)}
              </Text>
              {total !== undefined ? (
                <View style={[styles.badge, { backgroundColor: withAlpha(on ? g.color : theme.colors.onSurfaceVariant, on ? 0.2 : 0.15) }]}>
                  <Text style={{ fontSize: 11, fontWeight: '700', color: on ? g.color : theme.colors.onSurfaceVariant }}>{total}</Text>
                </View>
              ) : null}
            </Pressable>
          );
        })}
      </ScrollView>
      {activeLayers.length > 1 ? (
        <StatusFilterBar
          options={activeLayers.map((l) => ({ key: l, label: label(l), color: color(l), count: count(l) }))}
          value={layer}
          onChange={(k) => onChange(k as LayerKey)}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  groups: { paddingHorizontal: 12, paddingTop: 10, paddingBottom: 6, gap: 8, alignItems: 'center' },
  group: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 38, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1 },
  badge: { minWidth: 20, paddingHorizontal: 5, height: 18, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
});

export default CustomerLayerNav;
