import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Alert,
  Linking,
  Share,
  BackHandler,
  RefreshControl,
  TextInput,
  useWindowDimensions,
} from 'react-native';
import { Text, ActivityIndicator, Button, FAB, Snackbar } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useRouter, useLocalSearchParams, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import * as Haptics from 'expo-haptics';
import { useAuthStore } from '../../../../../stores/authStore';
import { useAppTheme } from '../../../../../hooks/useAppTheme';
import { useRTL } from '../../../../../hooks/useRTL';
import { useDebouncedValue } from '../../../../../hooks/useWindowedList';
import { ScreenHeader } from '../../../../../components/ScreenHeader';
import GambotDateTimePicker from '../../../../../components/GambotDateTimePicker';
import { CUSTOMER_COLOR } from '../../../../../components/customers/CustomerFormModal';
import { CustomerMediaTile } from '../../../../../components/customers/CustomerMediaTile';
import { CustomerMediaViewer } from '../../../../../components/customers/CustomerMediaViewer';
import { FolderPickerSheet, FolderEditSheet, FilterSheet, SheetOverlay } from '../../../../../components/customers/CustomerMediaSheets';
import {
  customerMediaApi,
  MAX_UPLOAD_BYTES,
  MOVE_CHUNK,
  UPLOAD_BATCH,
  type CustomerMediaData,
  type CustomerMediaFolder,
  type CustomerMediaItem,
  type MediaSource,
  type PickedFile,
} from '../../../../../services/api/customerMedia';
import { cachedMedia, fetchMedia, isFresh, updateCachedMedia } from '../../../../../services/customerMediaCache';
import { mediaApi } from '../../../../../services/api/media';
import {
  PAGE_SIZE,
  EMPTY_FILTERS,
  chunks,
  countActiveFilters,
  dropFolder,
  filterMedia,
  fromISODate,
  mediaDisplayName,
  partiesOf,
  partyOptions,
  putInFolder,
  timeOf,
  toISODate,
  withFolder,
  withoutFiles,
  type MediaFilters,
  type Parties,
} from '../../../../../utils/customerMediaFilter';
import { formatDateTime, withAlpha } from '../../../../../utils/formatters';
import { toast } from '../../../../../utils/toast';

const GAP = 4;
const PAD = 8;
const BRAND = '#2e6155';

type SourceFilter = 'all' | MediaSource;

const SOURCES: { key: SourceFilter; labelKey: string; icon: string }[] = [
  { key: 'all', labelKey: 'customerMedia.srcAll', icon: 'view-grid-outline' },
  { key: 'chat', labelKey: 'customerMedia.srcChat', icon: 'whatsapp' },
  { key: 'contact', labelKey: 'customerMedia.srcContact', icon: 'account-outline' },
  { key: 'customer', labelKey: 'customerMedia.srcCustomer', icon: 'office-building-outline' },
];

const buzz = () => { Haptics.selectionAsync().catch(() => {}); };

export default function CustomerMediaScreen() {
  const router = useRouter();
  const { t } = useTranslation();
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const { flexDirection, textAlign } = useRTL();
  const { width } = useWindowDimensions();
  const params = useLocalSearchParams<{ id: string; name?: string }>();
  const customerId = String(params.id || '');
  const customerName = params.name ? String(params.name) : '';
  const user = useAuthStore((s) => s.user);
  const org = user?.organization ?? '';

  // ── data ──
  const kept = useMemo(() => cachedMedia(org, customerId), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [data, setData] = useState<CustomerMediaData | null>(kept?.data ?? null);
  const [loading, setLoading] = useState(!kept);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const reqRef = useRef(0);
  const dataRef = useRef(data);
  dataRef.current = data;

  const load = useCallback(async (opts?: { force?: boolean }) => {
    if (!org || !customerId) return;
    const mine = ++reqRef.current;
    try {
      const d = await fetchMedia(org, customerId, !!opts?.force);
      if (mine !== reqRef.current) return; // a newer load, or a local change, superseded this answer
      setData(d);
      setError('');
    } catch (e: any) {
      if (mine !== reqRef.current) return;
      if (e?.message === 'forbidden') { setData(null); setError(t('customerMedia.forbidden')); }
      else if (!dataRef.current) setError(t('customerMedia.loadFailed')); // a failed quiet refresh keeps what is on screen
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [org, customerId, t]);

  useEffect(() => {
    if (isFresh(cachedMedia(org, customerId))) { setLoading(false); return; }
    load();
  }, [org, customerId]); // eslint-disable-line react-hooks/exhaustive-deps

  /** A change the server accepted: shown at once (and kept for the next visit) without refetching. */
  const patchData = useCallback((mutate: (d: CustomerMediaData) => CustomerMediaData) => {
    reqRef.current += 1; // a load that is still running must not overwrite this
    setData((d) => (d ? mutate(d) : d));
    updateCachedMedia(org, customerId, mutate);
  }, [org, customerId]);

  // ── view state ──
  const [source, setSource] = useState<SourceFilter>('all');
  const [folderId, setFolderId] = useState('');
  const [filters, setFilters] = useState<MediaFilters>(EMPTY_FILTERS);
  const [searchText, setSearchText] = useState('');
  const search = useDebouncedValue(searchText, 250);
  const [shown, setShown] = useState(PAGE_SIZE);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const selectedRef = useRef(selected);
  selectedRef.current = selected;

  const [viewerId, setViewerId] = useState<string | null>(null);
  const [picker, setPicker] = useState<CustomerMediaItem[] | null>(null);
  const [folderEdit, setFolderEdit] = useState<{ folder: CustomerMediaFolder | null } | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [pickDate, setPickDate] = useState<'from' | 'to' | null>(null);
  const [upload, setUpload] = useState<{ done: number; total: number } | null>(null);
  const [snack, setSnack] = useState('');

  // ── derived ──
  const all = useMemo<CustomerMediaItem[]>(
    () => (data ? [...data.customerFiles, ...data.contactFiles, ...data.chat] : []),
    [data],
  );
  const byId = useMemo(() => new Map(all.map((i) => [i.id, i])), [all]);
  const folders = data?.folders ?? [];
  const folderById = useMemo(() => new Map(folders.map((f) => [f.id, f])), [folders]);
  const folderCounts = useMemo(() => {
    const m: Record<string, number> = {};
    all.forEach((i) => { if (i.folderId) m[i.folderId] = (m[i.folderId] || 0) + 1; });
    return m;
  }, [all]);
  const sourceCounts = useMemo(() => ({
    all: all.length,
    chat: data?.chat.length ?? 0,
    contact: data?.contactFiles.length ?? 0,
    customer: data?.customerFiles.length ?? 0,
  }), [all, data]);

  const labels = useMemo(
    () => ({ biz: t('customerMedia.partyBiz'), customer: t('customerMedia.partyCustomer'), gambot: 'Gambot' }),
    [t],
  );
  const parties = useMemo(() => {
    const m = new Map<string, Parties>();
    all.forEach((i) => m.set(i.id, partiesOf(i, labels)));
    return m;
  }, [all, labels]);

  const base = useMemo(
    () => (folderId ? all.filter((i) => i.folderId === folderId) : source === 'all' ? all : all.filter((i) => i.source === source)),
    [all, folderId, source],
  );
  const visible = useMemo(
    () => filterMedia(base, { ...filters, search }, parties).sort((a, b) => timeOf(b.createdOn) - timeOf(a.createdOn)),
    [base, filters, search, parties],
  );
  const options = useMemo(() => partyOptions(base, parties), [base, parties]);
  const page = useMemo(() => visible.slice(0, shown), [visible, shown]);
  const viewables = useMemo(() => visible.filter((i) => i.fileType !== 'document'), [visible]);
  const activeFilters = countActiveFilters(filters);

  useEffect(() => { setShown(PAGE_SIZE); }, [folderId, source, search, filters]);

  // a folder / selection that no longer exists
  useEffect(() => { if (folderId && data && !folderById.has(folderId)) setFolderId(''); }, [folderId, data, folderById]);

  const typeLabel = useCallback((type: string) => t(`customerMedia.${['image', 'video', 'audio', 'document'].includes(type) ? type : 'file'}`), [t]);
  const nameOf = useCallback((i: CustomerMediaItem) => mediaDisplayName(i, typeLabel(i.fileType)), [typeLabel]);
  const sourceText = useCallback((i: CustomerMediaItem) => {
    if (i.source === 'customer') return t('customerMedia.customerFile');
    if (i.source === 'contact') return t('customerMedia.fileOf', { name: i.contactName || '' });
    return t('customerMedia.chatWith', { name: i.contactName || '' });
  }, [t]);
  const subtitleOf = useCallback((i: CustomerMediaItem) => {
    const dir = i.source !== 'chat' ? '' : i.direction === 'outbound' ? (i.sentByName ? t('customerMedia.sentBy', { name: i.sentByName }) : t('customerMedia.sent')) : t('customerMedia.received');
    const when = i.createdOn ? formatDateTime(i.createdOn) : '';
    return [sourceText(i), dir, i.source !== 'chat' && i.uploadedByName ? i.uploadedByName : '', when].filter(Boolean).join(' · ');
  }, [t, sourceText]);

  // ── selection ──
  const selecting = selected.size > 0;
  const selectedItems = useMemo(() => [...selected].map((id) => byId.get(id)).filter(Boolean) as CustomerMediaItem[], [selected, byId]);
  const deletable = useMemo(() => selectedItems.filter((i) => i.source === 'customer'), [selectedItems]);
  const clearSelection = useCallback(() => setSelected(new Set()), []);
  const toggle = useCallback((id: string) => {
    setSelected((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  }, []);

  const openExternal = useCallback((item: CustomerMediaItem) => {
    Linking.openURL(item.url).catch(() => Alert.alert(t('common.error'), t('errors.generic')));
  }, [t]);

  const onTilePress = useCallback((item: CustomerMediaItem) => {
    if (selectedRef.current.size > 0) { toggle(item.id); return; }
    if (item.fileType === 'document') { openExternal(item); return; }
    setViewerId(item.id);
  }, [toggle, openExternal]);
  const onTileLongPress = useCallback((item: CustomerMediaItem) => { buzz(); toggle(item.id); }, [toggle]);

  // ── folders ──
  const moveItems = useCallback(async (target: string, items: CustomerMediaItem[], folder?: CustomerMediaFolder) => {
    const todo = items.filter((i) => (i.folderId || '') !== target);
    const f = folder || folderById.get(target);
    if (!todo.length) { setSnack(t('customerMedia.alreadyThere')); clearSelection(); return; }
    try {
      for (const part of chunks(todo, MOVE_CHUNK)) await customerMediaApi.move(org, customerId, part, target);
      patchData(putInFolder(new Set(todo.map((i) => i.id)), target));
      setSnack(target ? t('customerMedia.movedTo', { count: todo.length, name: f?.name || '' }) : t('customerMedia.takenOut', { count: todo.length }));
      buzz();
    } catch (e: any) {
      Alert.alert(t('common.error'), e?.message === 'forbidden' ? t('customerMedia.forbidden') : (e?.message || t('errors.generic')));
      load({ force: true }); // some of the chunks may have gone through
    }
    clearSelection();
  }, [org, customerId, folderById, patchData, load, clearSelection, t]);

  const folderError = (e: any): string => (e?.message === 'FOLDER_EXISTS' ? t('customerMedia.folderExists') : (e?.message === 'forbidden' ? t('customerMedia.forbidden') : (e?.message || t('errors.generic'))));

  /** Picker: creates a folder and puts the media in it. Returns an error text, or null. */
  const createFolderAndAdd = useCallback(async (name: string, color: string): Promise<string | null> => {
    const items = picker || [];
    try {
      const f = await customerMediaApi.createFolder(org, customerId, name, color);
      patchData(withFolder(f));
      setPicker(null);
      await moveItems(f.id, items, f);
      return null;
    } catch (e: any) {
      return folderError(e);
    }
  }, [picker, org, customerId, patchData, moveItems]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveFolder = useCallback(async (name: string, color: string): Promise<string | null> => {
    const editing = folderEdit?.folder;
    try {
      const f = editing
        ? await customerMediaApi.updateFolder(org, customerId, editing.id, { name, color })
        : await customerMediaApi.createFolder(org, customerId, name, color);
      patchData(withFolder(f));
      setFolderEdit(null);
      if (!editing) setFolderId(f.id);
      return null;
    } catch (e: any) {
      return folderError(e);
    }
  }, [folderEdit, org, customerId, patchData]); // eslint-disable-line react-hooks/exhaustive-deps

  const confirmDeleteFolder = useCallback(() => {
    const f = folderEdit?.folder;
    if (!f) return;
    const n = folderCounts[f.id] || 0;
    Alert.alert(
      t('customerMedia.deleteFolderTitle', { name: f.name }),
      n > 0 ? t('customerMedia.deleteFolderKeep', { count: n }) : undefined,
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('customerMedia.deleteFolder'),
          style: 'destructive',
          onPress: async () => {
            try {
              await customerMediaApi.deleteFolder(org, customerId, f.id, true);
              patchData(dropFolder(f.id));
              if (folderId === f.id) setFolderId('');
              setFolderEdit(null);
            } catch (e: any) {
              toast(t('common.error'), e?.message || t('errors.generic'));
            }
          },
        },
      ],
    );
  }, [folderEdit, folderCounts, folderId, org, customerId, patchData, t]);

  // ── delete files (only the ones uploaded to the customer) ──
  const deleteFiles = useCallback((items: CustomerMediaItem[]) => {
    const own = items.filter((i) => i.source === 'customer');
    if (!own.length) return;
    Alert.alert(
      t('customerMedia.deleteConfirm', { count: own.length }),
      own.length < items.length ? `${t('customerMedia.deleteConfirmText')}\n${t('customerMedia.deleteOnlyOwn')}` : t('customerMedia.deleteConfirmText'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('customerMedia.deleteFiles'),
          style: 'destructive',
          onPress: async () => {
            try {
              for (const part of chunks(own.map((i) => i.id), MOVE_CHUNK)) await customerMediaApi.remove(org, customerId, part);
              patchData(withoutFiles(new Set(own.map((i) => i.id))));
              clearSelection();
            } catch (e: any) {
              toast(t('common.error'), e?.message || t('errors.generic'));
              load({ force: true });
            }
          },
        },
      ],
    );
  }, [org, customerId, patchData, load, clearSelection, t]);

  // ── upload ──
  const uploadPicked = useCallback(async (files: PickedFile[]) => {
    const tooBig = files.filter((f) => (f.size || 0) > MAX_UPLOAD_BYTES);
    const ok = files.filter((f) => (f.size || 0) <= MAX_UPLOAD_BYTES);
    if (tooBig.length) Alert.alert(t('customerMedia.uploadFailed'), `${t('customerMedia.tooBig')}:\n${tooBig.map((f) => f.name).join('\n')}`);
    if (!ok.length) return;
    setUpload({ done: 0, total: ok.length });
    let saved = 0;
    let done = 0;
    const rejected: string[] = [];
    try {
      for (const batch of chunks(ok, UPLOAD_BATCH)) {
        const r = await customerMediaApi.upload(org, customerId, folderId, batch);
        saved += r.saved;
        rejected.push(...r.rejected);
        done += batch.length;
        setUpload({ done, total: ok.length });
      }
    } catch (e: any) {
      Alert.alert(t('customerMedia.uploadFailed'), e?.message === 'forbidden' ? t('customerMedia.forbidden') : (e?.message || t('errors.generic')));
    }
    setUpload(null);
    if (saved) { setSnack(t('customerMedia.uploaded', { count: saved })); setSource((s) => (s === 'chat' || s === 'contact' ? 'all' : s)); buzz(); }
    if (rejected.length) toast(t('customerMedia.uploadFailed'), rejected.join('\n'));
    load({ force: true }); // the server's copy has the new files (and their urls)
  }, [org, customerId, folderId, load, t]);

  const assetName = (a: ImagePicker.ImagePickerAsset, i: number): string => {
    if (a.fileName) return a.fileName;
    const ext = (a.mimeType?.split('/')[1] || (a.type === 'video' ? 'mp4' : 'jpg')).replace('jpeg', 'jpg');
    return `${Date.now()}_${i}.${ext}`;
  };
  const toPicked = (assets: ImagePicker.ImagePickerAsset[]): PickedFile[] => assets.map((a, i) => ({
    uri: a.uri,
    name: assetName(a, i),
    type: a.mimeType || (a.type === 'video' ? 'video/mp4' : 'image/jpeg'),
    size: a.fileSize,
  }));

  const pickCamera = useCallback(async () => {
    setUploadOpen(false);
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (perm.status !== 'granted') { Alert.alert(t('common.error'), t('customerMedia.cameraPermission')); return; }
    const r = await ImagePicker.launchCameraAsync({ mediaTypes: ['images', 'videos'] as any, quality: 0.8 });
    if (!r.canceled) uploadPicked(toPicked(r.assets));
  }, [uploadPicked, t]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickGallery = useCallback(async () => {
    setUploadOpen(false);
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images', 'videos'] as any, allowsMultipleSelection: true, selectionLimit: 30, quality: 0.8 });
    if (!r.canceled) uploadPicked(toPicked(r.assets));
  }, [uploadPicked]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickDocuments = useCallback(async () => {
    setUploadOpen(false);
    const r = await DocumentPicker.getDocumentAsync({ type: '*/*', multiple: true, copyToCacheDirectory: true });
    if (r.canceled) return;
    uploadPicked(r.assets.map((a) => ({ uri: a.uri, name: a.name, type: a.mimeType || 'application/octet-stream', size: a.size })));
  }, [uploadPicked]);

  // ── viewer ──
  const viewIdx = viewerId ? viewables.findIndex((i) => i.id === viewerId) : -1;
  const lastIdx = useRef(0);
  if (viewIdx >= 0) lastIdx.current = viewIdx;
  // the open item left the list (taken out of the open folder, deleted, ...): move to its neighbour, or close
  useEffect(() => {
    if (!viewerId || viewIdx >= 0) return;
    const next = viewables[Math.min(lastIdx.current, viewables.length - 1)];
    setViewerId(next ? next.id : null);
  }, [viewerId, viewIdx, viewables]);

  const shareItem = useCallback(async (item: CustomerMediaItem) => {
    try {
      const link = (await mediaApi.getShareLink(org, item.url)) || item.url;
      await Share.share({ url: link, message: link, title: nameOf(item) });
    } catch { /* cancelled */ }
  }, [org, nameOf]);

  const openChat = useCallback((item: CustomerMediaItem) => {
    setViewerId(null);
    router.push(`/(tabs)/chats/${item.contactId}` as any);
  }, [router]);

  // ── back button: closes whatever is on top first ──
  const backRef = useRef<() => boolean>(() => false);
  backRef.current = () => {
    if (pickDate) { setPickDate(null); return true; }
    if (picker) { setPicker(null); return true; }
    if (folderEdit) { setFolderEdit(null); return true; }
    if (filterOpen) { setFilterOpen(false); return true; }
    if (uploadOpen) { setUploadOpen(false); return true; }
    if (viewerId) { setViewerId(null); return true; }
    if (selectedRef.current.size > 0) { clearSelection(); return true; }
    return false;
  };
  useFocusEffect(useCallback(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => backRef.current());
    return () => sub.remove();
  }, []));

  // ── grid ──
  const cols = width >= 700 ? 5 : width >= 480 ? 4 : 3;
  const size = Math.floor((width - PAD * 2 - GAP * (cols - 1)) / cols);

  const renderItem = useCallback(({ item }: { item: CustomerMediaItem }) => (
    <CustomerMediaTile
      item={item}
      size={size}
      selected={selected.has(item.id)}
      selecting={selecting}
      folderColor={!folderId && item.folderId ? folderById.get(item.folderId)?.color : undefined}
      label={nameOf(item)}
      onPress={onTilePress}
      onLongPress={onTileLongPress}
    />
  ), [size, selected, selecting, folderId, folderById, nameOf, onTilePress, onTileLongPress]);

  const onEnd = useCallback(() => { setShown((n) => (n < visible.length ? n + PAGE_SIZE : n)); }, [visible.length]);

  // ── pieces ──
  const chip = (key: string, label: string, active: boolean, onPress: () => void, opts?: { icon?: string; color?: string; count?: number; onLongPress?: () => void; dim?: boolean }) => {
    const color = opts?.color || BRAND;
    return (
      <Pressable
        key={key}
        onPress={onPress}
        onLongPress={opts?.onLongPress}
        delayLongPress={350}
        style={[
          styles.chip,
          { flexDirection, borderColor: active ? color : theme.colors.outlineVariant, backgroundColor: active ? withAlpha(color, 0.14) : 'transparent', opacity: opts?.dim ? 0.5 : 1 },
        ]}
      >
        {opts?.icon ? <MaterialCommunityIcons name={opts.icon as any} size={15} color={active ? color : (opts.color || theme.colors.onSurfaceVariant)} /> : null}
        <Text style={{ color: active ? color : theme.colors.onSurface, fontWeight: active ? '700' : '500', fontSize: 13 }} numberOfLines={1}>{label}</Text>
        {opts?.count !== undefined ? <Text style={{ color: theme.colors.onSurfaceVariant, fontSize: 12 }}>{opts.count}</Text> : null}
      </Pressable>
    );
  };

  const setDate = (which: 'from' | 'to', d: Date) => {
    const iso = toISODate(d);
    setFilters((f) => {
      const n = { ...f, [which === 'from' ? 'dateFrom' : 'dateTo']: iso };
      if (n.dateFrom && n.dateTo && n.dateFrom > n.dateTo) { if (which === 'from') n.dateTo = n.dateFrom; else n.dateFrom = n.dateTo; }
      return n;
    });
  };

  const emptyState = () => {
    if (loading && !data) return <View style={styles.centered}><ActivityIndicator size="large" color={CUSTOMER_COLOR} /><Text style={{ marginTop: 10, color: theme.colors.onSurfaceVariant }}>{t('customerMedia.loading')}</Text></View>;
    if (!data) {
      return (
        <View style={styles.centered}>
          <Text style={{ color: theme.colors.error, textAlign: 'center', marginBottom: 12 }}>{error || t('customerMedia.loadFailed')}</Text>
          <Button mode="outlined" onPress={() => { setLoading(true); setError(''); load({ force: true }); }}>{t('common.retry')}</Button>
        </View>
      );
    }
    const filtered = !!(search || activeFilters);
    const text = all.length === 0 ? t('customerMedia.empty') : filtered ? t('customerMedia.noMatch') : folderId ? t('customerMedia.emptyFolder') : t('customerMedia.noMatch');
    return (
      <View style={styles.centered}>
        <MaterialCommunityIcons name={folderId ? 'folder-open-outline' : 'image-multiple-outline'} size={56} color={theme.colors.outline} />
        <Text style={{ marginTop: 10, color: theme.colors.onSurfaceVariant, textAlign: 'center', lineHeight: 21 }}>{text}</Text>
        {filtered ? (
          <Button style={{ marginTop: 10 }} onPress={() => { setFilters(EMPTY_FILTERS); setSearchText(''); }}>{t('customerMedia.clearFilters')}</Button>
        ) : all.length === 0 ? (
          <Button mode="contained" buttonColor={BRAND} icon="upload" style={{ marginTop: 14 }} onPress={() => setUploadOpen(true)}>{t('customerMedia.upload')}</Button>
        ) : null}
      </View>
    );
  };

  const overlayOpen = !!(viewerId || picker || folderEdit || filterOpen || uploadOpen);
  const pickerFolder = picker && picker.length > 0 && picker.every((i) => i.folderId === picker[0].folderId) ? picker[0].folderId : '';

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <ScreenHeader
        title={t('customerMedia.title')}
        subtitle={customerName || undefined}
        onBack={() => router.back()}
        color={CUSTOMER_COLOR}
      />

      {selecting ? (
        <View style={[styles.selectBar, { flexDirection, backgroundColor: withAlpha(BRAND, 0.1) }]}>
          <Pressable onPress={clearSelection} hitSlop={10} accessibilityLabel={t('customerMedia.clearSelection')}>
            <MaterialCommunityIcons name="close" size={24} color={BRAND} />
          </Pressable>
          <Text style={{ flex: 1, textAlign, fontWeight: '700', color: BRAND }}>{t('customerMedia.selected', { count: selected.size })}</Text>
          <Pressable onPress={() => setSelected(new Set(visible.map((i) => i.id)))} hitSlop={8}>
            <Text style={{ color: BRAND, fontWeight: '700' }}>{t('customerMedia.selectAll')}</Text>
          </Pressable>
        </View>
      ) : (
        <View style={[styles.searchRow, { flexDirection }]}>
          <View style={[styles.search, { flexDirection, borderColor: theme.colors.outlineVariant, backgroundColor: theme.colors.surface }]}>
            <MaterialCommunityIcons name="magnify" size={20} color={theme.colors.onSurfaceVariant} />
            <TextInput
              value={searchText}
              onChangeText={setSearchText}
              placeholder={t('customerMedia.searchPlaceholder')}
              placeholderTextColor={theme.colors.onSurfaceVariant}
              style={[styles.searchInput, { color: theme.colors.onSurface, textAlign }]}
              returnKeyType="search"
            />
            {searchText ? (
              <Pressable onPress={() => setSearchText('')} hitSlop={10}>
                <MaterialCommunityIcons name="close-circle" size={18} color={theme.colors.onSurfaceVariant} />
              </Pressable>
            ) : null}
          </View>
          <Pressable
            onPress={() => setFilterOpen(true)}
            style={[styles.filterBtn, { borderColor: activeFilters ? BRAND : theme.colors.outlineVariant, backgroundColor: activeFilters ? withAlpha(BRAND, 0.12) : theme.colors.surface }]}
            accessibilityLabel={t('customerMedia.filter')}
          >
            <MaterialCommunityIcons name="filter-variant" size={22} color={activeFilters ? BRAND : theme.colors.onSurfaceVariant} />
            {activeFilters ? <View style={styles.filterBadge}><Text style={styles.filterBadgeText}>{activeFilters}</Text></View> : null}
          </Pressable>
        </View>
      )}

      {data ? (
        <>
          <View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.chipRow, { flexDirection }]}>
              {SOURCES.map((s) => chip(
                s.key,
                t(s.labelKey),
                !folderId && source === s.key,
                () => { setFolderId(''); setSource(s.key); },
                { icon: s.icon, count: sourceCounts[s.key], dim: !!folderId },
              ))}
            </ScrollView>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.chipRow, { flexDirection }]}>
              {folders.map((f) => chip(
                f.id,
                f.name,
                folderId === f.id,
                () => setFolderId((cur) => (cur === f.id ? '' : f.id)),
                { icon: 'folder', color: f.color || '#6366f1', count: folderCounts[f.id] || 0, onLongPress: () => setFolderEdit({ folder: f }) },
              ))}
              {chip('new', t('customerMedia.newFolder'), false, () => setFolderEdit({ folder: null }), { icon: 'folder-plus-outline' })}
            </ScrollView>
            {folders.length === 0 && all.length > 0 && !selecting ? (
              <Text style={{ fontSize: 12, color: theme.colors.onSurfaceVariant, textAlign, paddingHorizontal: PAD + 4, paddingBottom: 4 }}>{t('customerMedia.folderHint')}</Text>
            ) : null}
          </View>

          {upload ? (
            <View style={[styles.progress, { flexDirection, backgroundColor: withAlpha(BRAND, 0.1) }]}>
              <ActivityIndicator size="small" color={BRAND} />
              <Text style={{ color: BRAND, fontWeight: '600' }}>{t('customerMedia.uploadingProgress', { done: upload.done, total: upload.total })}</Text>
            </View>
          ) : null}

          {visible.length > 0 && (visible.length > page.length || activeFilters > 0 || search) ? (
            <View style={[styles.countRow, { flexDirection }]}>
              <Text style={{ flex: 1, fontSize: 12, color: theme.colors.onSurfaceVariant, textAlign }}>
                {t('customerMedia.showing', { shown: page.length, total: visible.length })}
              </Text>
              {activeFilters > 0 || search ? (
                <Pressable onPress={() => { setFilters(EMPTY_FILTERS); setSearchText(''); }} hitSlop={8}>
                  <Text style={{ fontSize: 12, color: BRAND, fontWeight: '700' }}>{t('customerMedia.clearFilters')}</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </>
      ) : null}

      <FlatList
        key={`grid-${cols}`}
        data={data ? page : []}
        keyExtractor={(i) => i.id}
        numColumns={cols}
        renderItem={renderItem}
        extraData={selected}
        columnWrapperStyle={{ gap: GAP, marginBottom: GAP }}
        contentContainerStyle={{ paddingHorizontal: PAD, paddingTop: 4, paddingBottom: (selecting ? 90 : 96) + insets.bottom, flexGrow: 1 }}
        onEndReached={onEnd}
        onEndReachedThreshold={0.6}
        initialNumToRender={18}
        maxToRenderPerBatch={18}
        windowSize={7}
        removeClippedSubviews
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        ListEmptyComponent={emptyState}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load({ force: true }); }} colors={[CUSTOMER_COLOR]} />}
      />

      {selecting ? (
        <View style={[styles.actionBar, { paddingBottom: insets.bottom + 8, backgroundColor: theme.colors.surface, borderTopColor: theme.colors.outlineVariant, flexDirection }]}>
          <Button mode="contained" buttonColor={BRAND} icon="folder-plus-outline" style={{ flex: 1 }} onPress={() => setPicker(selectedItems)}>
            {t('customerMedia.addToFolder')}
          </Button>
          {deletable.length > 0 ? (
            <Button mode="outlined" textColor={theme.colors.error} icon="trash-can-outline" onPress={() => deleteFiles(selectedItems)}>
              {t('customerMedia.deleteFiles')}
            </Button>
          ) : null}
        </View>
      ) : null}

      <FAB
        icon="upload"
        visible={!selecting && !overlayOpen && !!data}
        onPress={() => setUploadOpen(true)}
        color="#fff"
        style={[styles.fab, { bottom: insets.bottom + 16, backgroundColor: BRAND }]}
        accessibilityLabel={t('customerMedia.upload')}
      />

      {viewerId && viewIdx >= 0 ? (
        <CustomerMediaViewer
          items={viewables}
          index={viewIdx}
          folders={folders}
          title={nameOf}
          subtitle={subtitleOf}
          onIndexChange={(n) => setViewerId(viewables[n]?.id ?? null)}
          onClose={() => setViewerId(null)}
          onFolder={(item) => setPicker([item])}
          onShare={shareItem}
          onOpenChat={openChat}
          onDelete={(item) => deleteFiles([item])}
        />
      ) : null}

      <FolderPickerSheet
        visible={!!picker}
        folders={folders}
        counts={folderCounts}
        count={picker?.length ?? 0}
        currentFolderId={pickerFolder}
        canTakeOut={!!picker?.some((i) => i.folderId)}
        onPick={(fid) => { const items = picker || []; setPicker(null); moveItems(fid, items); }}
        onCreate={createFolderAndAdd}
        onClose={() => setPicker(null)}
      />

      <FolderEditSheet
        visible={!!folderEdit}
        folder={folderEdit?.folder ?? null}
        count={folderEdit?.folder ? folderCounts[folderEdit.folder.id] || 0 : 0}
        onSave={saveFolder}
        onDelete={confirmDeleteFolder}
        onClose={() => setFolderEdit(null)}
      />

      <FilterSheet
        visible={filterOpen}
        filters={filters}
        onChange={setFilters}
        options={options}
        resultCount={visible.length}
        onClose={() => setFilterOpen(false)}
        onPickDate={setPickDate}
      />

      <SheetOverlay visible={uploadOpen} onClose={() => setUploadOpen(false)}>
        <Text variant="titleMedium" style={{ fontWeight: '700', textAlign, marginBottom: 6, color: theme.colors.onSurface }}>{t('customerMedia.upload')}</Text>
        {([
          ['camera', 'camera-outline', 'uploadCamera', pickCamera],
          ['gallery', 'image-multiple-outline', 'uploadGallery', pickGallery],
          ['files', 'file-upload-outline', 'uploadFiles', pickDocuments],
        ] as [string, string, string, () => void][]).map(([k, icon, label, fn]) => (
          <Pressable key={k} onPress={fn} style={({ pressed }) => [styles.uploadRow, { flexDirection, backgroundColor: pressed ? theme.colors.surfaceVariant : 'transparent' }]}>
            <MaterialCommunityIcons name={icon as any} size={26} color={BRAND} />
            <Text style={{ flex: 1, textAlign, color: theme.colors.onSurface, fontWeight: '600' }}>{t(`customerMedia.${label}`)}</Text>
          </Pressable>
        ))}
        {folderId && folderById.get(folderId) ? (
          <Text style={{ fontSize: 12, color: theme.colors.onSurfaceVariant, textAlign, marginTop: 4 }}>
            {t('customerMedia.inFolder')}: {folderById.get(folderId)!.name}
          </Text>
        ) : null}
      </SheetOverlay>

      <GambotDateTimePicker
        visible={!!pickDate}
        mode="date"
        value={pickDate ? fromISODate(pickDate === 'from' ? filters.dateFrom : filters.dateTo) : null}
        title={pickDate === 'to' ? t('customerMedia.toDate') : t('customerMedia.fromDate')}
        onConfirm={(d) => { if (pickDate) setDate(pickDate, d); setPickDate(null); }}
        onDismiss={() => setPickDate(null)}
      />

      <View style={styles.snackWrap} pointerEvents="box-none">
        <Snackbar visible={!!snack} onDismiss={() => setSnack('')} duration={2600} style={{ marginBottom: insets.bottom + 8 }}>
          {snack}
        </Snackbar>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, minHeight: 280 },
  searchRow: { alignItems: 'center', gap: 8, paddingHorizontal: PAD + 2, paddingTop: 10, paddingBottom: 4 },
  search: { flex: 1, alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 12, paddingHorizontal: 10, height: 42 },
  searchInput: { flex: 1, fontSize: 14, paddingVertical: 0 },
  filterBtn: { width: 42, height: 42, borderRadius: 12, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  filterBadge: { position: 'absolute', top: -5, end: -5, minWidth: 18, height: 18, borderRadius: 9, backgroundColor: BRAND, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  filterBadgeText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  selectBar: { alignItems: 'center', gap: 14, paddingHorizontal: 16, height: 56 },
  chipRow: { gap: 8, paddingHorizontal: PAD + 2, paddingVertical: 5, alignItems: 'center' },
  chip: { alignItems: 'center', gap: 5, borderWidth: 1, borderRadius: 16, paddingHorizontal: 11, height: 30 },
  progress: { alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 8 },
  countRow: { alignItems: 'center', paddingHorizontal: PAD + 4, paddingVertical: 2 },
  actionBar: { position: 'absolute', start: 0, end: 0, bottom: 0, gap: 10, alignItems: 'center', paddingHorizontal: 12, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth, elevation: 8, zIndex: 10 },
  fab: { position: 'absolute', end: 16 },
  uploadRow: { alignItems: 'center', gap: 14, paddingVertical: 14, paddingHorizontal: 8, borderRadius: 10 },
  snackWrap: { ...StyleSheet.absoluteFillObject, zIndex: 200, elevation: 200, justifyContent: 'flex-end' },
});
