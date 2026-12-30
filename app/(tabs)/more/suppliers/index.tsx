import React, { useState, useCallback, useEffect, useMemo } from 'react';
import {
  View,
  StyleSheet,
  FlatList,
  Pressable,
  RefreshControl,
  Alert,
  Platform,
  ScrollView,
  Linking,
} from 'react-native';
import {
  Text,
  Searchbar,
  ActivityIndicator,
  Appbar,
  FAB,
  Portal,
  Modal,
  TextInput,
  Button,
  IconButton,
} from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../../../../stores/authStore';
import { placeSmartCall } from '../../../../utils/phoneCall';
import { useAppTheme } from '../../../../hooks/useAppTheme';
import { useRTL } from '../../../../hooks/useRTL';
import { useModalKeyboard } from '../../../../hooks/useModalKeyboard';
import { useDebouncedValue, useWindowedList } from '../../../../hooks/useWindowedList';
import { ListPaginationFooter } from '../../../../components/ListPaginationFooter';
import { suppliersApi, Supplier } from '../../../../services/api/suppliers';
import { borderRadius } from '../../../../constants/theme';
import { ScreenHeader } from '../../../../components/ScreenHeader';
import { ListToolbar } from '../../../../components/ListToolbar';
import { EmptyState } from '../../../../components/EmptyState';
import { appCache } from '../../../../services/cache';
import { toast } from '../../../../utils/toast';

const BRAND_COLOR = '#7C3AED';

export default function SuppliersScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const theme = useAppTheme();
  const mk = useModalKeyboard(0.8);
  const { isRTL, flexDirection, textAlign } = useRTL();
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);

  const CACHE_KEY = `suppliers_${user?.organization}`;

  const [suppliers, setSuppliers] = useState<Supplier[]>(() => appCache.get<Supplier[]>(CACHE_KEY) ?? []);
  const [loading, setLoading] = useState(!appCache.get<Supplier[]>(CACHE_KEY));
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchVisible, setSearchVisible] = useState(false);

  const [modalVisible, setModalVisible] = useState(false);
  const [editingSupplier, setEditingSupplier] = useState<Supplier | null>(null);
  const [saving, setSaving] = useState(false);

  const [formName, setFormName] = useState('');
  const [formContactPerson, setFormContactPerson] = useState('');
  const [formPhone, setFormPhone] = useState('');
  const [formEmail, setFormEmail] = useState('');
  const [formAddress, setFormAddress] = useState('');
  const [formWebsite, setFormWebsite] = useState('');
  const [formNotes, setFormNotes] = useState('');

  const fetchSuppliers = useCallback(async () => {
    if (!user?.organization) { setLoading(false); return; }
    try {
      setError(null);
      const data = await suppliersApi.getAll(user.organization);
      appCache.set(CACHE_KEY, data);
      setSuppliers(data);
    } catch (err: any) {
      setError(err.message || t('errors.generic'));
    } finally {
      setLoading(false);
    }
  }, [user?.organization, t, CACHE_KEY]);

  useEffect(() => { fetchSuppliers(); }, [fetchSuppliers]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await fetchSuppliers();
    setRefreshing(false);
  }, [fetchSuppliers]);

  // Debounce search so the list re-filters once typing pauses (no per-keystroke flicker).
  const debouncedSearch = useDebouncedValue(searchQuery, 350);

  const filteredSuppliers = useMemo(() => {
    if (!debouncedSearch.trim()) return suppliers;
    const q = debouncedSearch.toLowerCase();
    return suppliers.filter(
      (s) =>
        s.name?.toLowerCase().includes(q) ||
        s.contactPerson?.toLowerCase().includes(q) ||
        s.phone?.includes(q) ||
        s.email?.toLowerCase().includes(q)
    );
  }, [suppliers, debouncedSearch]);

  // Client-side pagination over the filtered list (search still spans everything).
  const { visible: visibleSuppliers, hasMore: supHasMore, loadMore: supLoadMore, loadAll: supLoadAll, count: supCount } = useWindowedList(filteredSuppliers, {
    pageSize: 30,
    resetKey: debouncedSearch,
  });

  const resetForm = () => {
    setFormName(''); setFormContactPerson(''); setFormPhone('');
    setFormEmail(''); setFormAddress(''); setFormWebsite(''); setFormNotes('');
    setEditingSupplier(null);
  };

  const openCreate = () => {
    resetForm();
    setModalVisible(true);
  };

  const openEdit = (supplier: Supplier) => {
    setEditingSupplier(supplier);
    setFormName(supplier.name || '');
    setFormContactPerson(supplier.contactPerson || '');
    setFormPhone(supplier.phone || '');
    setFormEmail(supplier.email || '');
    setFormAddress(supplier.address || '');
    setFormWebsite(supplier.website || '');
    setFormNotes(supplier.notes || '');
    setModalVisible(true);
  };

  const handleSave = async () => {
    if (!formName.trim()) {
      toast(t('common.error'), t('common.required'));
      return;
    }
    setSaving(true);
    try {
      const payload: Partial<Supplier> = {
        name: formName.trim(),
        contactPerson: formContactPerson.trim() || undefined,
        phone: formPhone.trim() || undefined,
        email: formEmail.trim() || undefined,
        address: formAddress.trim() || undefined,
        website: formWebsite.trim() || undefined,
        notes: formNotes.trim() || undefined,
      };
      if (editingSupplier) {
        await suppliersApi.update(user!.organization, editingSupplier.id, payload);
      } else {
        await suppliersApi.create(user!.organization, payload);
      }
      setModalVisible(false);
      resetForm();
      fetchSuppliers();
    } catch (err: any) {
      toast(t('common.error'), err.message || t('errors.generic'));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = (supplier: Supplier) => {
    Alert.alert(
      t('common.confirm'),
      `${t('common.delete')} ${supplier.name}?`,
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('common.delete'),
          style: 'destructive',
          onPress: async () => {
            try {
              await suppliersApi.delete(user!.organization, supplier.id);
              fetchSuppliers();
            } catch (err: any) {
              toast(t('common.error'), err.message || t('errors.generic'));
            }
          },
        },
      ]
    );
  };

  const renderSupplier = useCallback(({ item }: { item: Supplier }) => (
    <Pressable
      style={[styles.card, { backgroundColor: theme.colors.surface }]}
      onPress={() => openEdit(item)}
    >
      <View style={[styles.cardHeader, { flexDirection }]}>
        <View style={styles.cardIcon}>
          <MaterialCommunityIcons name="store-outline" size={24} color={BRAND_COLOR} />
        </View>
        <View style={{ flex: 1 }}>
          <Text variant="titleSmall" style={{ textAlign, fontWeight: '600' }}>{item.name}</Text>
          {item.contactPerson ? (
            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, textAlign }}>
              {item.contactPerson}
            </Text>
          ) : null}
        </View>
        {/* Supplier's expenses (same as the web "Expenses" tab) + snap an invoice for this supplier */}
        <IconButton accessibilityLabel="camera plus"
          icon="camera-plus-outline"
          size={20}
          iconColor={BRAND_COLOR}
          onPress={() => router.push({ pathname: '/(tabs)/more/expenses/[id]', params: { id: 'new', capture: 'camera', supplierId: item.id } } as any)}
        />
        <IconButton accessibilityLabel="cash minus"
          icon="cash-minus"
          size={20}
          iconColor={BRAND_COLOR}
          onPress={() => router.push({ pathname: '/(tabs)/more/expenses', params: { supplierId: item.id, supplierName: item.name } } as any)}
        />
        <IconButton accessibilityLabel="delete" icon="delete-outline" size={20} onPress={() => handleDelete(item)} iconColor="#F44336" />
      </View>
      {(item.phone || item.email) && (
        <View style={[styles.cardDetails, { flexDirection }]}>
          {item.phone ? (
            <Pressable onPress={() => placeSmartCall({ phoneNumber: item.phone as string, organization: user?.organization || '', user, customerName: item.name })} style={[styles.detailChip, { flexDirection }]}>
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
      )}
    </Pressable>
  ), [theme, flexDirection, textAlign, t, router]);

  if (loading && suppliers.length === 0) {
    return (
      <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
        <Appbar.Header style={{ backgroundColor: theme.custom.headerBackground }} mode="center-aligned">
          <Appbar.Content title={t('more.suppliers')} titleStyle={styles.headerTitle} />
        </Appbar.Header>
        <View style={styles.centered}><ActivityIndicator size="large" color={BRAND_COLOR} /></View>
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <ScreenHeader title={t('more.suppliers')} onBack={() => router.back()} />

      <ListToolbar
        query={searchQuery}
        onChangeQuery={setSearchQuery}
        placeholder={t('common.search')}
      />

      {error ? (
        <View style={styles.centered}>
          <Text style={{ color: '#F44336', marginBottom: 12 }}>{error}</Text>
          <Button mode="outlined" onPress={fetchSuppliers}>{t('common.retry')}</Button>
        </View>
      ) : (
        <FlatList
          data={visibleSuppliers}
          keyExtractor={(item) => item.id}
          renderItem={renderSupplier}
          contentContainerStyle={{ padding: 16, paddingBottom: 80 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[BRAND_COLOR]} />}
          ListFooterComponent={
            <ListPaginationFooter
              count={supCount}
              total={filteredSuppliers.length}
              hasMore={supHasMore}
              onLoadMore={supLoadMore}
              onLoadAll={supLoadAll}
            />
          }
          onEndReached={supHasMore ? supLoadMore : undefined}
          onEndReachedThreshold={0.4}
          ListEmptyComponent={
            loading ? null : (
              <EmptyState
                icon="store-outline"
                title={suppliers.length > 0 ? t('common.noResults') : t('more.suppliers')}
                actionLabel={suppliers.length > 0 ? undefined : t('common.create')}
                onAction={suppliers.length > 0 ? undefined : openCreate}
              />
            )
          }
        />
      )}

      <FAB icon="plus" style={[styles.fab, { bottom: insets.bottom + 16 }]} color="#fff" onPress={openCreate} />

      <Portal>
        <Modal visible={modalVisible} onDismiss={() => setModalVisible(false)} contentContainerStyle={[styles.modal, { backgroundColor: theme.colors.surface }, mk.surface]}>
          <View style={mk.body}>
            <ScrollView>
              <Text variant="titleMedium" style={{ textAlign, marginBottom: 16, fontWeight: '700' }}>
                {editingSupplier ? t('common.edit') : t('common.add')} {t('more.suppliers')}
              </Text>
              <TextInput
                label={t('common.name') || 'Name'}
                value={formName}
                onChangeText={setFormName}
                mode="outlined"
                style={styles.input}
              />
              <TextInput
                label={t('suppliers.contactPerson') || 'Contact Person'}
                value={formContactPerson}
                onChangeText={setFormContactPerson}
                mode="outlined"
                style={styles.input}
              />
              <TextInput
                label={t('common.phone') || 'Phone'}
                value={formPhone}
                onChangeText={setFormPhone}
                mode="outlined"
                keyboardType="phone-pad"
                style={styles.input}
              />
              <TextInput
                label={t('common.email') || 'Email'}
                value={formEmail}
                onChangeText={setFormEmail}
                mode="outlined"
                keyboardType="email-address"
                style={styles.input}
              />
              <TextInput
                label={t('suppliers.address') || 'Address'}
                value={formAddress}
                onChangeText={setFormAddress}
                mode="outlined"
                style={styles.input}
              />
              <TextInput
                label={t('suppliers.website') || 'Website'}
                value={formWebsite}
                onChangeText={setFormWebsite}
                mode="outlined"
                keyboardType="url"
                style={styles.input}
              />
              <TextInput
                label={t('suppliers.notes') || 'Notes'}
                value={formNotes}
                onChangeText={setFormNotes}
                mode="outlined"
                multiline
                numberOfLines={3}
                style={styles.input}
              />
              <View style={[{ flexDirection }, styles.modalActions]}>
                <Button mode="outlined" onPress={() => setModalVisible(false)} style={{ flex: 1, marginEnd: 8 }}>
                  {t('common.cancel')}
                </Button>
                <Button mode="contained" onPress={handleSave} loading={saving} disabled={saving} style={{ flex: 1 }} buttonColor={BRAND_COLOR}>
                  {t('common.save')}
                </Button>
              </View>
            </ScrollView>
          </View>
        </Modal>
      </Portal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  headerTitle: { color: '#fff', fontWeight: '700', fontSize: 18 },
  centered: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24 },
  searchBar: { flex: 1, marginHorizontal: 8, height: 40 },
  card: {
    borderRadius: borderRadius.md,
    padding: 16,
    marginBottom: 12,
    elevation: 1,
  },
  cardHeader: { alignItems: 'center', gap: 12 },
  cardIcon: {
    width: 40, height: 40, borderRadius: 20,
    backgroundColor: BRAND_COLOR + '15',
    justifyContent: 'center', alignItems: 'center',
  },
  cardDetails: { marginTop: 8, gap: 12, flexWrap: 'wrap' },
  detailChip: { alignItems: 'center', gap: 2 },
  fab: { position: 'absolute', right: 16, backgroundColor: BRAND_COLOR },
  modal: { margin: 24, padding: 24, borderRadius: borderRadius.lg, maxHeight: '80%' },
  input: { marginBottom: 12 },
  modalActions: { marginTop: 16, gap: 8 },
});
