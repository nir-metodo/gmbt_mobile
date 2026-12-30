import React, { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Pressable, StyleSheet, View } from 'react-native';
import { Button, Text } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useAppTheme } from '../../hooks/useAppTheme';
import { useRTL } from '../../hooks/useRTL';
import { useDebouncedValue, useWindowedList } from '../../hooks/useWindowedList';
import { StatusFilterBar } from '../StatusFilterBar';
import { ListToolbar } from '../ListToolbar';
import { ListPaginationFooter } from '../ListPaginationFooter';
import CallDetailPanel from '../phone-calls/CallDetailPanel';
import { PAGE_SIZE, TOOLBAR_MIN_ROWS } from '../../utils/customerRecordsView';
import {
  DOC_TYPES, asIso, docRows, filterByQuery, meetingRows, paymentRows, recordGroups,
  type LayerCtx, type LinkedRow, type Tone,
} from '../../utils/customerLayers';
import { formatCurrency, formatDate, formatPhoneNumber, withAlpha } from '../../utils/formatters';
import type { CustomerLinkedItems } from '../../services/api/customers';
import type { PhoneCall } from '../../types';
import { toast } from '../../utils/toast';

const TONE_COLORS: Record<Exclude<Tone, ''>, string> = { ok: '#16A34A', wait: '#D97706', bad: '#DC2626' };

export interface LinkedLoad { items: CustomerLinkedItems | null; loading: boolean; error: string; reload: () => void }
export interface CallsLoad { calls: PhoneCall[]; loading: boolean; error: boolean; reload: () => void }

interface Props {
  layer: 'payments' | 'meetings' | 'docs' | 'records' | 'calls';
  color: string;
  org: string;
  linked: LinkedLoad;
  calls: CallsLoad;
  /** Signature / form rows open the e-signature screen - only for users who have it. */
  canOpenEsign: boolean;
  /** Phones of the customer, for the "no calls" text of a customer without any. */
  hasPhones: boolean;
}

/** Which of the server's linked-item sections feed a layer (the server returns the names of the ones it could not read). */
const SECTIONS_OF: Record<'payments' | 'meetings' | 'docs' | 'records', string[]> = {
  payments: ['payments'],
  meetings: ['meetings'],
  docs: ['documents', 'generated', 'webForms', 'flows'],
  records: ['records'],
};

/** The body of the customer card for the layers that are not part of the overview: payments, meetings, documents & forms, custom-table records, calls. */
export function CustomerLinkedLayers({ layer, color, org, linked, calls, canOpenEsign, hasPhones }: Props) {
  const { t } = useTranslation();
  const theme = useAppTheme();
  const router = useRouter();

  const ctx = useMemo<LayerCtx>(() => ({
    t: (key, fallback) => String(t(key, { defaultValue: fallback ?? key })),
    date: (v) => { const iso = asIso(v); return iso ? formatDate(iso) : ''; },
    dateTime: (v) => { const iso = asIso(v); return iso ? formatDate(iso, 'dd/MM/yyyy HH:mm') : ''; },
    money: (n) => formatCurrency(n),
  }), [t]);

  const openRow = useCallback((r: LinkedRow) => {
    const o = r.open;
    if (!o) return;
    if (o.kind === 'esign') {
      router.push({ pathname: '/(tabs)/more/esignature/[id]', params: { id: o.id } } as any);
    } else if (o.kind === 'url') {
      Linking.openURL(o.url).catch(() => Alert.alert(t('common.error'), t('errors.generic')));
    } else {
      const lines = Object.entries(o.answers).map(([k, v]) => `${k}: ${v}`).join('\n');
      toast(o.title, lines || t('customers.noAnswers'));
    }
  }, [router, t]);
  const rowOpens = useCallback((r: LinkedRow) => !!r.open && (r.open.kind !== 'esign' || canOpenEsign), [canOpenEsign]);

  const items = linked.items;
  const missing = useMemo(
    () => (layer !== 'calls' && items ? items.errors.filter((e) => SECTIONS_OF[layer].includes(e)) : []),
    [layer, items],
  );

  const rows = useMemo<LinkedRow[]>(() => {
    if (!items) return [];
    if (layer === 'payments') return paymentRows(items.payments, ctx);
    if (layer === 'meetings') return meetingRows(items.meetings, ctx);
    if (layer === 'docs') return docRows(items, ctx);
    return [];
  }, [layer, items, ctx]);
  const groups = useMemo(() => (layer === 'records' && items ? recordGroups(items.records, ctx) : []), [layer, items, ctx]);

  const centered = (child: React.ReactNode) => <View style={styles.state}>{child}</View>;

  if (layer === 'calls') {
    if (calls.loading && calls.calls.length === 0) return centered(<ActivityIndicator color={color} />);
    if (calls.error) return centered(<RetryNotice text={t('customers.layerLoadFailed')} onRetry={calls.reload} />);
    if (calls.calls.length === 0) return centered(<Muted text={hasPhones ? t('customers.noCalls') : t('customers.noPhones')} />);
    return <CallsList calls={calls.calls} color={color} org={org} />;
  }

  if (linked.loading && !items) return centered(<ActivityIndicator color={color} />);
  if (!items) return centered(<RetryNotice text={t('customers.layerLoadFailed')} onRetry={linked.reload} />);

  const notice = missing.length > 0
    ? (
      <View style={[styles.notice, { backgroundColor: withAlpha('#D97706', 0.12) }]}>
        <MaterialCommunityIcons name="alert-circle-outline" size={16} color="#D97706" />
        <Text style={{ flex: 1, fontSize: 12, color: theme.colors.onSurface }}>{t('customers.layerPartial')}</Text>
        <Pressable onPress={linked.reload} hitSlop={8}>
          <Text style={{ fontSize: 12, fontWeight: '700', color: '#D97706' }}>{t('common.retry')}</Text>
        </Pressable>
      </View>
    )
    : null;

  if (layer === 'records') {
    return <>{notice}<RecordsList groups={groups} color={color} /></>;
  }

  const docChips = layer === 'docs'
    ? DOC_TYPES
      .map((d) => ({ key: d.key as string, label: t(d.labelKey), count: rows.filter((r) => r.docType === d.key).length }))
      .filter((c) => c.count > 0)
    : [];

  return (
    <>
      {notice}
      <RowsList
        key={layer}
        rows={rows}
        color={color}
        placeholder={t(`customers.search${layer.charAt(0).toUpperCase()}${layer.slice(1)}`)}
        emptyText={t(`customers.empty${layer.charAt(0).toUpperCase()}${layer.slice(1)}`)}
        chips={docChips.length > 1 ? docChips : []}
        onOpen={openRow}
        opens={rowOpens}
      />
    </>
  );
}

// ───────────────────────── pieces ─────────────────────────

function Muted({ text }: { text: string }) {
  const theme = useAppTheme();
  return <Text style={{ textAlign: 'center', color: theme.colors.onSurfaceVariant }}>{text}</Text>;
}

function RetryNotice({ text, onRetry }: { text: string; onRetry: () => void }) {
  const { t } = useTranslation();
  const theme = useAppTheme();
  return (
    <>
      <Text style={{ textAlign: 'center', color: theme.colors.error, marginBottom: 8 }}>{text}</Text>
      <Button mode="outlined" compact onPress={onRetry}>{t('common.retry')}</Button>
    </>
  );
}

/** One row of a linked layer: tinted icon, two text lines, an amount and a status badge on the far side. */
function LinkedRowView({ row, color, first, opens, onPress }: { row: LinkedRow; color: string; first: boolean; opens: boolean; onPress: () => void }) {
  const theme = useAppTheme();
  const { flexDirection, textAlign } = useRTL();
  const tone = row.tone ? TONE_COLORS[row.tone] : color;
  return (
    <Pressable
      disabled={!opens}
      onPress={onPress}
      style={[styles.row, { flexDirection, borderTopColor: theme.colors.outlineVariant }, !first && { borderTopWidth: StyleSheet.hairlineWidth }]}
    >
      <View style={[styles.icon, { backgroundColor: withAlpha(color, 0.12) }]}>
        <MaterialCommunityIcons name={row.icon as any} size={18} color={color} />
      </View>
      <View style={{ flex: 1 }}>
        <Text variant="bodyMedium" style={{ fontWeight: '600', textAlign }} numberOfLines={1}>{row.title}</Text>
        {row.subtitle ? (
          <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, textAlign }} numberOfLines={2}>{row.subtitle}</Text>
        ) : null}
      </View>
      <View style={{ alignItems: 'flex-end', gap: 2 }}>
        {row.amount ? <Text variant="bodyMedium" style={{ fontWeight: '700' }}>{row.amount}</Text> : null}
        {row.status ? (
          <View style={[styles.badge, { backgroundColor: withAlpha(tone, 0.14) }]}>
            <Text style={[styles.badgeText, { color: tone }]}>{row.status}</Text>
          </View>
        ) : null}
      </View>
      {opens ? (
        <MaterialCommunityIcons name={textAlign === 'right' ? 'chevron-left' : 'chevron-right'} size={20} color={theme.colors.onSurfaceVariant} style={{ opacity: 0.5 }} />
      ) : null}
    </Pressable>
  );
}

/** Search (from a few rows up), optional type chips, a page at a time. State resets when the layer changes (the parent keys it by layer). */
function RowsList({ rows, color, placeholder, emptyText, chips, onOpen, opens }: {
  rows: LinkedRow[];
  color: string;
  placeholder: string;
  emptyText: string;
  chips: { key: string; label: string; count: number }[];
  onOpen: (r: LinkedRow) => void;
  opens: (r: LinkedRow) => boolean;
}) {
  const { t } = useTranslation();
  const theme = useAppTheme();
  const [query, setQuery] = useState('');
  const [chip, setChip] = useState('all');
  const debounced = useDebouncedValue(query, 250);
  const showToolbar = rows.length >= TOOLBAR_MIN_ROWS;
  const chipKey = chips.some((c) => c.key === chip) ? chip : 'all';
  const shown = useMemo(() => {
    const byChip = chipKey === 'all' ? rows : rows.filter((r) => r.docType === chipKey);
    return showToolbar ? filterByQuery(byChip, debounced) : byChip;
  }, [rows, chipKey, debounced, showToolbar]);
  const win = useWindowedList(shown, { pageSize: PAGE_SIZE, resetKey: `${debounced}|${chipKey}` });

  return (
    <>
      {showToolbar ? <ListToolbar query={query} onChangeQuery={setQuery} placeholder={placeholder} /> : null}
      {chips.length > 0 ? (
        <StatusFilterBar
          allLabel={t('common.all')}
          allCount={rows.length}
          options={chips.map((c) => ({ ...c, color }))}
          value={chipKey}
          onChange={setChip}
        />
      ) : null}
      {rows.length === 0 ? (
        <View style={styles.state}><Muted text={emptyText} /></View>
      ) : shown.length === 0 ? (
        <Text style={{ textAlign: 'center', color: theme.colors.onSurfaceVariant, padding: 24 }}>{t('customers.noMatch')}</Text>
      ) : (
        win.visible.map((r, i) => <LinkedRowView key={r.id} row={r} color={color} first={i === 0} opens={opens(r)} onPress={() => onOpen(r)} />)
      )}
      {shown.length > PAGE_SIZE ? (
        <ListPaginationFooter count={win.count} total={shown.length} hasMore={win.hasMore} onLoadMore={win.loadMore} onLoadAll={win.loadAll} />
      ) : null}
    </>
  );
}

/** Custom-table records the customer's contacts / records are named in: one header per table. Display only (the tables live on the web). */
function RecordsList({ groups, color }: { groups: ReturnType<typeof recordGroups>; color: string }) {
  const { t } = useTranslation();
  const theme = useAppTheme();
  const { flexDirection, textAlign } = useRTL();
  const [query, setQuery] = useState('');
  const debounced = useDebouncedValue(query, 250);
  const total = groups.reduce((n, g) => n + g.rows.length, 0);
  const shown = useMemo(
    () => groups.map((g) => ({ ...g, rows: filterByQuery(g.rows, debounced) })).filter((g) => g.rows.length > 0),
    [groups, debounced],
  );
  if (total === 0) return <View style={styles.state}><Muted text={t('customers.emptyRecords')} /></View>;
  return (
    <>
      {total >= TOOLBAR_MIN_ROWS ? <ListToolbar query={query} onChangeQuery={setQuery} placeholder={t('customers.searchRecords')} /> : null}
      {shown.length === 0 ? (
        <Text style={{ textAlign: 'center', color: theme.colors.onSurfaceVariant, padding: 24 }}>{t('customers.noMatch')}</Text>
      ) : shown.map((g) => (
        <View key={g.tableId}>
          <View style={[styles.groupHeader, { flexDirection, backgroundColor: theme.colors.surfaceVariant }]}>
            <Text style={{ fontSize: 14 }}>{g.icon || '📋'}</Text>
            <Text variant="labelLarge" style={{ flex: 1, fontWeight: '700', textAlign }} numberOfLines={1}>{g.title}</Text>
            <Text variant="labelMedium" style={{ color: theme.colors.onSurfaceVariant }}>{g.rows.length}</Text>
          </View>
          {g.rows.map((r, i) => <LinkedRowView key={r.id} row={r} color={color} first={i === 0} opens={false} onPress={() => {}} />)}
        </View>
      ))}
    </>
  );
}

/** The customer's calls (all its phones), newest first; a tap opens the same summary / transcript / recording panel as on the contact card. */
function CallsList({ calls, color, org }: { calls: PhoneCall[]; color: string; org: string }) {
  const { t } = useTranslation();
  const theme = useAppTheme();
  const { flexDirection, textAlign, isRTL } = useRTL();
  const [openId, setOpenId] = useState<string | null>(null);
  const win = useWindowedList(calls, { pageSize: PAGE_SIZE });
  return (
    <>
      {win.visible.map((call, i) => {
        const id = call.id || call.callId || String(i);
        const missed = call.status === 'missed';
        const icon = missed ? 'phone-missed' : call.direction === 'inbound' ? 'phone-incoming' : 'phone-outgoing';
        const tint = missed ? '#E63946' : call.direction === 'inbound' ? '#2A9D8F' : color;
        const iso = asIso(call.createdAt);
        const when = iso ? formatDate(iso, 'dd/MM/yyyy HH:mm') : '';
        const dur = call.duration > 0 ? `${Math.floor(call.duration / 60)}:${String(call.duration % 60).padStart(2, '0')}` : '';
        const agent = call.agentName && !/^gambot$/i.test(call.agentName) ? call.agentName : '';
        return (
          <React.Fragment key={id}>
            <Pressable
              onPress={() => setOpenId((cur) => (cur === id ? null : id))}
              style={[styles.row, { flexDirection, borderTopColor: theme.colors.outlineVariant }, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth }]}
            >
              <View style={[styles.icon, { backgroundColor: withAlpha(tint, 0.12) }]}>
                <MaterialCommunityIcons name={icon as any} size={18} color={tint} />
              </View>
              <View style={{ flex: 1 }}>
                <Text variant="bodyMedium" style={{ fontWeight: '600', textAlign }} numberOfLines={1}>
                  {t(call.direction === 'inbound' ? 'phoneCalls.inbound' : 'phoneCalls.outbound')} · {formatPhoneNumber(call.phoneNumber)}
                </Text>
                <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, textAlign }} numberOfLines={1}>
                  {[when, dur, agent].filter(Boolean).join(' · ')}
                </Text>
              </View>
              {call.recordingUrl ? <MaterialCommunityIcons name="microphone" size={18} color="#FF6B35" /> : null}
              <MaterialCommunityIcons name={openId === id ? 'chevron-up' : 'chevron-down'} size={20} color={theme.colors.onSurfaceVariant} />
            </Pressable>
            {openId === id ? (
              <View style={{ paddingHorizontal: 12, paddingBottom: 10 }}>
                <CallDetailPanel call={call} org={org} isRTL={isRTL} t={t as any} themeColors={theme.colors} hideContactLink />
              </View>
            ) : null}
          </React.Fragment>
        );
      })}
      {calls.length > PAGE_SIZE ? (
        <ListPaginationFooter count={win.count} total={calls.length} hasMore={win.hasMore} onLoadMore={win.loadMore} onLoadAll={win.loadAll} />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  state: { alignItems: 'center', padding: 24 },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingVertical: 8 },
  row: { alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 12 },
  icon: { width: 36, height: 36, borderRadius: 18, justifyContent: 'center', alignItems: 'center' },
  badge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10 },
  badgeText: { fontSize: 12, fontWeight: '700' },
  groupHeader: { alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingVertical: 8 },
});

export default CustomerLinkedLayers;
