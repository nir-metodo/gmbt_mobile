import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { View, StyleSheet, FlatList, Pressable, RefreshControl, ScrollView } from 'react-native';
import { Text, ActivityIndicator, FAB, Button } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useRouter, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../../../../stores/authStore';
import { useAppTheme } from '../../../../hooks/useAppTheme';
import { useRTL } from '../../../../hooks/useRTL';
import { useDebouncedValue, useWindowedList } from '../../../../hooks/useWindowedList';
import { ListPaginationFooter } from '../../../../components/ListPaginationFooter';
import { ScreenHeader } from '../../../../components/ScreenHeader';
import { ListToolbar } from '../../../../components/ListToolbar';
import { EmptyState } from '../../../../components/EmptyState';
import { expensesApi, Expense, categoryLabel, formatMoney } from '../../../../services/api/expenses';
import { borderRadius } from '../../../../constants/theme';
import { appCache } from '../../../../services/cache';
import { dyn } from '../../../../utils/dynColor';
const BRAND_COLOR = '#2e6155';
type StatusFilter = 'all' | 'unpaid' | 'paid';

const fmtDate = (s?: string, lang = 'he') => {
  if (!s) return '';
  const d = new Date(s.length === 10 ? `${s}T00:00:00` : s);
  return isNaN(d.getTime()) ? '' : d.toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-US');
};

export default function ExpensesScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const theme = useAppTheme();
  const { flexDirection, textAlign } = useRTL();
  const { t, i18n } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const { supplierId, supplierName } = useLocalSearchParams<{ supplierId?: string; supplierName?: string }>();

  const org = user?.organization || '';
  const CACHE_KEY = `expenses_${org}`;

  const [expenses, setExpenses] = useState<Expense[]>(() => appCache.get<Expense[]>(CACHE_KEY) ?? []);
  const [loading, setLoading] = useState(!appCache.get<Expense[]>(CACHE_KEY));
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [fabOpen, setFabOpen] = useState(false);

  const fetchExpenses = useCallback(async () => {
    if (!org) { setLoading(false); return; }
    try {
      setError(null);
      const data = await expensesApi.getAll(org);
      appCache.set(CACHE_KEY, data);
      setExpenses(data);
    } catch (err: any) {
      setError(err.message || t('errors.generic'));
    } finally {
      setLoading(false);
    }
  }, [org, t, CACHE_KEY]);

  useEffect(() => { fetchExpenses(); }, [fetchExpenses]);

  // Coming back from the form (new photo / edit) refreshes the list.
  const didMountRef = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (!didMountRef.current) { didMountRef.current = true; return; }
      fetchExpenses();
    }, [fetchExpenses])
  );

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await fetchExpenses();
    setRefreshing(false);
  }, [fetchExpenses]);

  const debouncedQuery = useDebouncedValue(query, 350);

  const filtered = useMemo(() => {
    const q = debouncedQuery.trim().toLowerCase();
    return expenses
      .filter((e) => {
        if (supplierId && e.supplierId !== supplierId) return false;
        if (statusFilter === 'paid' && e.status !== 'paid') return false;
        if (statusFilter === 'unpaid' && e.status === 'paid') return false;
        if (!q) return true;
        return [e.supplierName, e.description, e.invoiceNumber, e.notes, categoryLabel(e.category, i18n.language)]
          .some((v) => (v || '').toLowerCase().includes(q));
      })
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }, [expenses, debouncedQuery, statusFilter, supplierId, i18n.language]);

  const total = filtered.reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const unpaid = filtered.filter((e) => e.status !== 'paid').reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const noInvoice = filtered.filter((e) => !(e.files || []).length).length;

  const { visible, hasMore, loadMore, loadAll, count } = useWindowedList(filtered, {
    pageSize: 30,
    resetKey: `${debouncedQuery}|${statusFilter}|${supplierId || ''}`,
  });

  const openNew = (capture?: 'camera' | 'library') => {
    setFabOpen(false);
    router.push({
      pathname: '/(tabs)/more/expenses/[id]',
      params: { id: 'new', ...(capture ? { capture } : {}), ...(supplierId ? { supplierId } : {}) },
    } as any);
  };

  const openExpense = (e: Expense) =>
    router.push({ pathname: '/(tabs)/more/expenses/[id]', params: { id: e.id } } as any);

  const renderItem = useCallback(({ item }: { item: Expense }) => {
    const paid = item.status === 'paid';
    const files = (item.files || []).length;
    return (
      <Pressable style={[styles.card, { backgroundColor: theme.colors.surface }]} onPress={() => openExpense(item)}>
        <View style={[styles.cardTop, { flexDirection }]}>
          <View style={{ flex: 1 }}>
            <Text variant="titleSmall" style={{ textAlign, fontWeight: '700' }} numberOfLines={1}>
              {item.description || item.supplierName || categoryLabel(item.category, i18n.language) || t('expenses.expense')}
            </Text>
            {item.description && item.supplierName ? (
              <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, textAlign }} numberOfLines={1}>
                {item.supplierName}
              </Text>
            ) : null}
          </View>
          <Text variant="titleMedium" style={{ fontWeight: '800', color: theme.colors.onSurface }}>
            {formatMoney(item.amount)}
          </Text>
        </View>
        <View style={[styles.cardBottom, { flexDirection }]}>
          <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>{fmtDate(item.date, i18n.language)}</Text>
          {item.category ? (
            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>· {categoryLabel(item.category, i18n.language)}</Text>
          ) : null}
          <View style={{ flex: 1 }} />
          {files > 0 ? (
            <View style={[styles.fileBadge, { flexDirection }]}>
              <MaterialCommunityIcons name="paperclip" size={14} color={BRAND_COLOR} />
              <Text style={styles.fileBadgeText}>{files}</Text>
            </View>
          ) : (
            <MaterialCommunityIcons name="paperclip-off" size={14} color="#c4c4c4" />
          )}
          <View style={[styles.statusBadge, { backgroundColor: paid ? '#dcfce7' : '#fef3c7' }]}>
            <Text style={{ fontSize: 12, fontWeight: '700', color: paid ? '#166534' : '#92400e' }}>
              {paid ? t('expenses.paid') : t('expenses.unpaid')}
            </Text>
          </View>
        </View>
      </Pressable>
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme, flexDirection, textAlign, t, i18n.language]);

  if (loading && expenses.length === 0) {
    return (
      <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
        <ScreenHeader title={t('more.expenses')} onBack={() => router.back()} />
        <View style={styles.centered}><ActivityIndicator size="large" color={BRAND_COLOR} /></View>
      </View>
    );
  }

  const chips: { key: StatusFilter; label: string }[] = [
    { key: 'all', label: t('expenses.all') },
    { key: 'unpaid', label: t('expenses.unpaidPlural') },
    { key: 'paid', label: t('expenses.paidPlural') },
  ];

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <ScreenHeader title={t('more.expenses')} onBack={() => router.back()} />

      <ListToolbar query={query} onChangeQuery={setQuery} placeholder={t('common.search')} />

      {/* Totals + status filter */}
      <View style={[styles.summary, { backgroundColor: theme.colors.surface }]}>
        <View style={[styles.summaryRow, { flexDirection }]}>
          <View style={styles.summaryCell}>
            <Text style={styles.summaryVal}>{formatMoney(total)}</Text>
            <Text style={styles.summaryLbl}>{t('expenses.total')}</Text>
          </View>
          <View style={styles.summaryCell}>
            <Text style={[styles.summaryVal, unpaid > 0 && { color: '#d97706' }]}>{formatMoney(unpaid)}</Text>
            <Text style={styles.summaryLbl}>{t('expenses.unpaid')}</Text>
          </View>
          <View style={styles.summaryCell}>
            <Text style={[styles.summaryVal, noInvoice > 0 && { color: '#d97706' }]}>{noInvoice}</Text>
            <Text style={styles.summaryLbl}>{t('expenses.noInvoice')}</Text>
          </View>
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.chipsRow, { flexDirection }]}>
          {chips.map((c) => (
            <Pressable
              key={c.key}
              onPress={() => setStatusFilter(c.key)}
              style={[styles.chip, statusFilter === c.key && styles.chipOn]}
            >
              <Text style={[styles.chipText, statusFilter === c.key && styles.chipTextOn]}>{c.label}</Text>
            </Pressable>
          ))}
          {supplierId ? (
            <Pressable onPress={() => router.setParams({ supplierId: undefined, supplierName: undefined } as any)} style={[styles.chip, styles.chipOn, { flexDirection }]}>
              <Text style={[styles.chipText, styles.chipTextOn]}>{supplierName || t('expenses.supplier')} ✕</Text>
            </Pressable>
          ) : null}
        </ScrollView>
      </View>

      {error ? (
        <View style={styles.centered}>
          <Text style={{ color: '#F44336', marginBottom: 12 }}>{error}</Text>
          <Button mode="outlined" onPress={fetchExpenses}>{t('common.retry')}</Button>
        </View>
      ) : (
        <FlatList
          data={visible}
          keyExtractor={(item) => item.id}
          renderItem={renderItem}
          contentContainerStyle={{ padding: 16, paddingBottom: 120 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[BRAND_COLOR]} />}
          ListFooterComponent={
            <ListPaginationFooter count={count} total={filtered.length} hasMore={hasMore} onLoadMore={loadMore} onLoadAll={loadAll} />
          }
          onEndReached={hasMore ? loadMore : undefined}
          onEndReachedThreshold={0.4}
          ListEmptyComponent={
            loading ? null : (
              <EmptyState
                icon="receipt-text-outline"
                title={expenses.length > 0 ? t('common.noResults') : t('expenses.empty')}
                description={expenses.length > 0 ? undefined : t('expenses.emptyHint')}
                actionLabel={expenses.length > 0 ? undefined : t('expenses.snapInvoice')}
                onAction={expenses.length > 0 ? undefined : () => openNew('camera')}
              />
            )
          }
        />
      )}

      {/* The main field action is "snap an invoice"; the other two are one tap away. */}
      <FAB.Group
        open={fabOpen}
        visible
        icon={fabOpen ? 'close' : 'camera'}
        color="#fff"
        fabStyle={{ backgroundColor: BRAND_COLOR }}
        style={{ paddingBottom: insets.bottom }}
        onStateChange={({ open }) => setFabOpen(open)}
        onPress={() => { if (!fabOpen) openNew('camera'); }}
        actions={[
          { icon: 'image-multiple-outline', label: t('expenses.fromGallery'), onPress: () => openNew('library') },
          { icon: 'pencil-outline', label: t('expenses.manual'), onPress: () => openNew() },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  centered: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24 },
  summary: { paddingHorizontal: 12, paddingBottom: 8, borderBottomWidth: StyleSheet.hairlineWidth, get borderBottomColor() { return dyn('line', '#e5e7eb'); } },
  summaryRow: { justifyContent: 'space-around', paddingVertical: 8 },
  summaryCell: { alignItems: 'center', flex: 1 },
  summaryVal: { fontSize: 17, fontWeight: '800', color: BRAND_COLOR },
  summaryLbl: { fontSize: 12, get color() { return dyn('text', '#6b7280'); }, marginTop: 2 },
  chipsRow: { gap: 8, paddingTop: 4, paddingHorizontal: 4 },
  chip: { paddingHorizontal: 14, paddingVertical: 6, borderRadius: 16, borderWidth: 1, get borderColor() { return dyn('line', '#d1d5db'); } },
  chipOn: { backgroundColor: BRAND_COLOR, borderColor: BRAND_COLOR },
  chipText: { fontSize: 13, fontWeight: '600', get color() { return dyn('text', '#374151'); } },
  chipTextOn: { color: '#fff' },
  card: { borderRadius: borderRadius.md, padding: 14, marginBottom: 10, elevation: 1 },
  cardTop: { alignItems: 'center', gap: 10 },
  cardBottom: { alignItems: 'center', gap: 8, marginTop: 8 },
  fileBadge: { alignItems: 'center', gap: 2 },
  fileBadgeText: { fontSize: 12, fontWeight: '700', color: BRAND_COLOR },
  statusBadge: { paddingHorizontal: 10, paddingVertical: 2, borderRadius: 12 },
});
