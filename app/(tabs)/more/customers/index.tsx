import React, { useState, useCallback, useMemo } from 'react';
import { View, StyleSheet, FlatList, Pressable, RefreshControl, Linking } from 'react-native';
import { Text, ActivityIndicator, FAB, Button } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useRouter, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../../../../stores/authStore';
import { useAppTheme } from '../../../../hooks/useAppTheme';
import { useRTL } from '../../../../hooks/useRTL';
import { useDebouncedValue, useWindowedList } from '../../../../hooks/useWindowedList';
import { ListPaginationFooter } from '../../../../components/ListPaginationFooter';
import { ScreenHeader } from '../../../../components/ScreenHeader';
import { ListToolbar } from '../../../../components/ListToolbar';
import { StatusFilterBar } from '../../../../components/StatusFilterBar';
import { EmptyState } from '../../../../components/EmptyState';
import { CustomerFormModal, CUSTOMER_COLOR } from '../../../../components/customers/CustomerFormModal';
import { customersApi, type Customer } from '../../../../services/api/customers';
import { placeSmartCall } from '../../../../utils/phoneCall';
import { withAlpha } from '../../../../utils/formatters';
import { borderRadius } from '../../../../constants/theme';
import { appCache } from '../../../../services/cache';

type StatusFilter = 'all' | 'active' | 'inactive';

export default function CustomersScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const theme = useAppTheme();
  const { flexDirection, textAlign } = useRTL();
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const organization = user?.organization ?? '';

  const CACHE_KEY = `customers_${organization}`;

  const [customers, setCustomers] = useState<Customer[]>(() => appCache.get<Customer[]>(CACHE_KEY) ?? []);
  const [loading, setLoading] = useState(!appCache.get<Customer[]>(CACHE_KEY));
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [formVisible, setFormVisible] = useState(false);

  const fetchCustomers = useCallback(async () => {
    if (!organization) { setLoading(false); return; }
    try {
      setError(null);
      const data = await customersApi.getAll(organization);
      appCache.set(CACHE_KEY, data);
      setCustomers(data);
    } catch (err: any) {
      setError(err?.message || t('errors.generic'));
    } finally {
      setLoading(false);
    }
  }, [organization, t, CACHE_KEY]);

  // Refetch whenever the screen regains focus (edits / deletes / conversions happen on the detail screen).
  useFocusEffect(useCallback(() => { fetchCustomers(); }, [fetchCustomers]));

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await fetchCustomers();
    setRefreshing(false);
  }, [fetchCustomers]);

  const openCustomer = useCallback((id: string) => {
    router.push({ pathname: '/(tabs)/more/customers/[id]', params: { id } } as any);
  }, [router]);

  const debouncedSearch = useDebouncedValue(searchQuery, 350);

  const counts = useMemo(() => {
    let active = 0;
    let inactive = 0;
    customers.forEach((c) => (c.status === 'inactive' ? inactive++ : active++));
    return { active, inactive };
  }, [customers]);

  const filtered = useMemo(() => {
    const q = debouncedSearch.trim().toLowerCase();
    return customers.filter((c) => {
      if (statusFilter === 'active' && c.status === 'inactive') return false;
      if (statusFilter === 'inactive' && c.status !== 'inactive') return false;
      if (!q) return true;
      return (
        c.name?.toLowerCase().includes(q) ||
        c.taxId?.toLowerCase().includes(q) ||
        c.phone?.includes(q) ||
        c.email?.toLowerCase().includes(q) ||
        c.primaryContactName?.toLowerCase().includes(q)
      );
    });
  }, [customers, debouncedSearch, statusFilter]);

  const { visible, hasMore, loadMore, loadAll, count } = useWindowedList(filtered, {
    pageSize: 30,
    resetKey: `${statusFilter}|${debouncedSearch}`,
  });

  const renderCustomer = useCallback(({ item }: { item: Customer }) => {
    const isCompany = item.type !== 'private';
    const inactive = item.status === 'inactive';
    return (
      <Pressable
        style={[styles.card, { backgroundColor: theme.colors.surface }, inactive && { opacity: 0.7 }]}
        onPress={() => openCustomer(item.id)}
      >
        <View style={[styles.cardHeader, { flexDirection }]}>
          <View style={styles.cardIcon}>
            <MaterialCommunityIcons name={isCompany ? 'domain' : 'account-outline'} size={24} color={CUSTOMER_COLOR} />
          </View>
          <View style={{ flex: 1 }}>
            <Text variant="titleSmall" style={{ textAlign, fontWeight: '600' }} numberOfLines={1}>{item.name}</Text>
            <View style={[styles.badgesRow, { flexDirection }]}>
              <View style={[styles.badge, { backgroundColor: withAlpha(CUSTOMER_COLOR, 0.12) }]}>
                <Text style={[styles.badgeText, { color: CUSTOMER_COLOR }]}>
                  {isCompany ? t('customers.typeCompany') : t('customers.typePrivate')}
                </Text>
              </View>
              {inactive ? (
                <View style={[styles.badge, { backgroundColor: withAlpha('#9E9E9E', 0.18) }]}>
                  <Text style={[styles.badgeText, { color: theme.colors.onSurfaceVariant }]}>{t('customers.statusInactive')}</Text>
                </View>
              ) : null}
              {(item.contactsCount ?? 0) > 0 ? (
                <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                  {t('customers.contactsCount', { count: item.contactsCount })}
                </Text>
              ) : null}
            </View>
          </View>
          <MaterialCommunityIcons
            name={textAlign === 'right' ? 'chevron-left' : 'chevron-right'}
            size={20}
            color={theme.colors.onSurfaceVariant}
            style={{ opacity: 0.5 }}
          />
        </View>
        {item.phone || item.email ? (
          <View style={[styles.cardDetails, { flexDirection }]}>
            {item.phone ? (
              <Pressable
                onPress={() => placeSmartCall({ phoneNumber: item.phone as string, organization, user, customerName: item.name })}
                style={[styles.detailChip, { flexDirection }]}
              >
                <MaterialCommunityIcons name="phone-outline" size={14} color={theme.colors.onSurfaceVariant} />
                <Text variant="bodySmall" style={{ marginHorizontal: 4, color: theme.colors.primary }}>{item.phone}</Text>
              </Pressable>
            ) : null}
            {item.email ? (
              <Pressable onPress={() => Linking.openURL(`mailto:${item.email}`)} style={[styles.detailChip, { flexDirection }]}>
                <MaterialCommunityIcons name="email-outline" size={14} color={theme.colors.onSurfaceVariant} />
                <Text variant="bodySmall" style={{ marginHorizontal: 4, color: theme.colors.primary }}>{item.email}</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </Pressable>
    );
  }, [theme, flexDirection, textAlign, t, organization, user, openCustomer]);

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <ScreenHeader title={t('more.customers')} onBack={() => router.back()} color={CUSTOMER_COLOR} />

      <ListToolbar query={searchQuery} onChangeQuery={setSearchQuery} placeholder={t('customers.searchPlaceholder')} />

      <StatusFilterBar
        allLabel={t('common.all')}
        allCount={customers.length}
        options={[
          { key: 'active', label: t('customers.statusActive'), color: '#16A34A', count: counts.active },
          { key: 'inactive', label: t('customers.statusInactive'), color: '#9E9E9E', count: counts.inactive },
        ]}
        value={statusFilter}
        onChange={(k) => setStatusFilter(k as StatusFilter)}
      />

      {loading && customers.length === 0 ? (
        <View style={styles.centered}><ActivityIndicator size="large" color={CUSTOMER_COLOR} /></View>
      ) : error && customers.length === 0 ? (
        <View style={styles.centered}>
          <Text style={{ color: '#F44336', marginBottom: 12, textAlign: 'center' }}>{error}</Text>
          <Button mode="outlined" onPress={fetchCustomers}>{t('common.retry')}</Button>
        </View>
      ) : (
        <FlatList
          data={visible}
          keyExtractor={(item) => item.id}
          renderItem={renderCustomer}
          contentContainerStyle={{ padding: 16, paddingBottom: 96 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[CUSTOMER_COLOR]} />}
          ListFooterComponent={
            <ListPaginationFooter
              count={count}
              total={filtered.length}
              hasMore={hasMore}
              onLoadMore={loadMore}
              onLoadAll={loadAll}
            />
          }
          onEndReached={hasMore ? loadMore : undefined}
          onEndReachedThreshold={0.4}
          ListEmptyComponent={
            <EmptyState
              icon="account-star-outline"
              title={customers.length > 0 ? t('common.noResults') : t('customers.noCustomers')}
              description={customers.length > 0 ? undefined : t('customers.noCustomersHint')}
              actionLabel={customers.length > 0 ? undefined : t('customers.newCustomer')}
              onAction={customers.length > 0 ? undefined : () => setFormVisible(true)}
            />
          }
        />
      )}

      <FAB icon="plus" style={[styles.fab, { bottom: insets.bottom + 16 }]} color="#fff" onPress={() => setFormVisible(true)} />

      <CustomerFormModal
        visible={formVisible}
        onDismiss={() => setFormVisible(false)}
        organization={organization}
        user={user}
        onSaved={(customer) => {
          setFormVisible(false);
          openCustomer(customer.id); // the list refetches when this screen regains focus
        }}
        onOpenExisting={openCustomer}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  centered: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24 },
  card: {
    borderRadius: borderRadius.md,
    padding: 16,
    marginBottom: 12,
    elevation: 1,
  },
  cardHeader: { alignItems: 'center', gap: 12 },
  cardIcon: {
    width: 40, height: 40, borderRadius: 20,
    backgroundColor: CUSTOMER_COLOR + '15',
    justifyContent: 'center', alignItems: 'center',
  },
  badgesRow: { alignItems: 'center', gap: 8, marginTop: 4, flexWrap: 'wrap' },
  badge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10 },
  badgeText: { fontSize: 11, fontWeight: '700' },
  cardDetails: { marginTop: 10, gap: 12, flexWrap: 'wrap' },
  detailChip: { alignItems: 'center', gap: 2 },
  fab: { position: 'absolute', right: 16, backgroundColor: CUSTOMER_COLOR },
});
