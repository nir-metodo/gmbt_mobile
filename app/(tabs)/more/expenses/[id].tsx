import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import {
  View,
  StyleSheet,
  ScrollView,
  Pressable,
  Alert,
  Linking,
  KeyboardAvoidingView,
  Platform,
  Image,
} from 'react-native';
import { Text, TextInput, ActivityIndicator, IconButton } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../../../../stores/authStore';
import { useAppTheme } from '../../../../hooks/useAppTheme';
import { useRTL } from '../../../../hooks/useRTL';
import { ScreenHeader } from '../../../../components/ScreenHeader';
import { StickySaveBar } from '../../../../components/StickySaveBar';
import GambotDateTimePicker from '../../../../components/GambotDateTimePicker';
import PickerSheet from '../../../../components/campaigns/email/PickerSheet';
import { suppliersApi, Supplier } from '../../../../services/api/suppliers';
import {
  expensesApi,
  Expense,
  ExpenseFile,
  EXPENSE_CATEGORIES,
  VAT_RATE,
  formatMoney,
  matchSupplierByName,
} from '../../../../services/api/expenses';
import { appCache } from '../../../../services/cache';
import { dyn } from '../../../../utils/dynColor';
import { toast } from '../../../../utils/toast';

const BRAND_COLOR = '#2e6155';
const NO_SUPPLIER = '__none__';

const toYmd = (d: Date) => {
  const m = `${d.getMonth() + 1}`.padStart(2, '0');
  const day = `${d.getDate()}`.padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
};

const suggestVat = (amountText: string) => {
  const n = parseFloat(amountText);
  return n > 0 ? (Math.round(((n * VAT_RATE) / (1 + VAT_RATE)) * 100) / 100).toString() : '';
};

const isImage = (f: ExpenseFile) => (f.mimeType || '').startsWith('image/');

/** Photos / PDFs the AI can read (HEIC and office files are skipped). */
const EXTRACTABLE_MIME = /^(image\/(jpeg|jpg|png|webp|gif)|application\/pdf)$/;

export default function ExpenseFormScreen() {
  const router = useRouter();
  const theme = useAppTheme();
  const { flexDirection, textAlign } = useRTL();
  const { t, i18n } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const { id, capture, supplierId: presetSupplierId } = useLocalSearchParams<{ id: string; capture?: string; supplierId?: string }>();

  const org = user?.organization || '';
  const isNew = id === 'new';
  const actor = { userId: user?.uID || user?.userId, userName: user?.fullname };
  const lang = i18n.language;

  const [loading, setLoading] = useState(!isNew);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [expenseId, setExpenseId] = useState<string | null>(isNew ? null : (id as string));

  const [date, setDate] = useState(toYmd(new Date()));
  const [amount, setAmount] = useState('');
  const [vat, setVat] = useState('');
  const [vatTouched, setVatTouched] = useState(false);
  const [supplierId, setSupplierId] = useState('');
  const [supplierName, setSupplierName] = useState('');
  const [category, setCategory] = useState('');
  const [description, setDescription] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [status, setStatus] = useState<'paid' | 'unpaid'>('unpaid');
  const [notes, setNotes] = useState('');
  const [files, setFiles] = useState<ExpenseFile[]>([]);

  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [supplierPicker, setSupplierPicker] = useState(false);
  const [datePicker, setDatePicker] = useState(false);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const snapshotRef = useRef('');
  const [extracting, setExtracting] = useState(false);
  const [extractMsg, setExtractMsg] = useState('');
  // Latest form values for the async invoice reading (the picker callbacks hold stale closures).
  const formRef = useRef({ date, amount, vatTouched, supplierId, supplierName, category, description, invoiceNumber, notes, suppliers });
  formRef.current = { date, amount, vatTouched, supplierId, supplierName, category, description, invoiceNumber, notes, suppliers };

  const formState = useMemo(
    () => JSON.stringify({ date, amount, vat, supplierId, supplierName, category, description, invoiceNumber, status, notes }),
    [date, amount, vat, supplierId, supplierName, category, description, invoiceNumber, status, notes]
  );
  const dirty = isNew || formState !== snapshotRef.current;

  const applyExpense = useCallback((e: Expense) => {
    const a = e.amount ? String(e.amount) : '';
    const v = e.vatAmount ? String(e.vatAmount) : '';
    setDate(e.date || toYmd(new Date()));
    setAmount(a);
    setVat(v);
    setVatTouched(!!v);
    setSupplierId(e.supplierId || '');
    setSupplierName(e.supplierName || '');
    setCategory(e.category || '');
    setDescription(e.description || '');
    setInvoiceNumber(e.invoiceNumber || '');
    setStatus(e.status === 'paid' ? 'paid' : 'unpaid');
    setNotes(e.notes || '');
    setFiles(e.files || []);
    snapshotRef.current = JSON.stringify({
      date: e.date || toYmd(new Date()), amount: a, vat: v, supplierId: e.supplierId || '', supplierName: e.supplierName || '',
      category: e.category || '', description: e.description || '', invoiceNumber: e.invoiceNumber || '',
      status: e.status === 'paid' ? 'paid' : 'unpaid', notes: e.notes || '',
    });
  }, []);

  // Load the expense (from the list cache when possible).
  useEffect(() => {
    if (isNew || !org) return;
    (async () => {
      try {
        const cached = appCache.get<Expense[]>(`expenses_${org}`)?.find((x) => x.id === id);
        if (cached) { applyExpense(cached); return; }
        const all = await expensesApi.getAll(org);
        const found = all.find((x) => x.id === id);
        if (found) applyExpense(found);
        else { Alert.alert(t('common.error'), t('expenses.notFound')); router.back(); }
      } catch (err: any) {
        toast(t('common.error'), err.message || t('errors.generic'));
      } finally {
        setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, org]);

  // Suppliers for the picker (+ preset supplier when opened from a supplier's expenses).
  useEffect(() => {
    if (!org) return;
    suppliersApi.getAll(org).then((list) => {
      const active = list.filter((s: any) => s.status !== 'inactive');
      setSuppliers(active);
      if (isNew && presetSupplierId) {
        const s = list.find((x) => x.id === presetSupplierId);
        if (s) { setSupplierId(s.id); setSupplierName(s.name); }
      }
    }).catch(() => { /* picker simply stays empty */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [org]);

  /* ── files ─────────────────────────────────────────────────────────── */

  const persistFiles = async (next: ExpenseFile[]) => {
    if (!expenseId) return;
    await expensesApi.update(org, actor, expenseId, { files: next });
    appCache.invalidate(`expenses_${org}`);
  };

  // Reads the uploaded invoice with AI and fills only the EMPTY fields (never overwrites what the user typed).
  // A failed read never blocks anything - the user just fills the form by hand.
  const extractFromInvoice = async (file: ExpenseFile) => {
    setExtracting(true);
    setExtractMsg('');
    const d = await expensesApi.extractInvoice(org, file.bucketPath);
    setExtracting(false);
    if (!d) { setExtractMsg(t('expenses.extractFailed')); return; }

    const cur = formRef.current; // latest values - the user may have kept typing while the file was being read
    const isEmpty = (v: string) => !v.trim();
    let filled = 0;
    if (d.amount > 0 && !(parseFloat(cur.amount) > 0)) {
      setAmount(String(d.amount));
      filled++;
      if (d.vatAmount > 0) { setVat(String(d.vatAmount)); setVatTouched(true); }
      else if (!cur.vatTouched) setVat(suggestVat(String(d.amount)));
    }
    if (d.date && isNew && cur.date === toYmd(new Date())) { setDate(d.date); filled++; }
    if (!cur.supplierId && isEmpty(cur.supplierName) && d.supplierName) {
      const s = matchSupplierByName(d.supplierName, cur.suppliers);
      setSupplierId(s ? s.id : '');
      setSupplierName(s ? s.name : d.supplierName);
      filled++;
    }
    if (d.category && !cur.category) { setCategory(d.category); filled++; }
    if (d.description && isEmpty(cur.description)) { setDescription(d.description); filled++; }
    if (d.invoiceNumber && isEmpty(cur.invoiceNumber)) { setInvoiceNumber(d.invoiceNumber); filled++; }
    if (d.notes && isEmpty(cur.notes)) { setNotes(d.notes); filled++; }
    setExtractMsg(filled > 0 ? t('expenses.extracted') : t('expenses.extractNothing'));
  };

  const uploadAssets = async (assets: { uri: string; name: string; mimeType: string }[]) => {
    if (!assets.length) return;
    setUploading(true);
    setExtractMsg('');
    let toExtract: ExpenseFile | null = null;
    try {
      const added: ExpenseFile[] = [];
      for (const a of assets) {
        const res = await expensesApi.uploadFile(org, a, user?.fullname);
        added.push(...res.files);
        // the first photo / PDF is read for its details (judged by the picked file's type, not its name)
        if (!toExtract && res.files[0] && EXTRACTABLE_MIME.test((a.mimeType || '').toLowerCase())) toExtract = res.files[0];
        if (res.rejected.length) toast(t('common.error'), t('expenses.fileRejected', { name: res.rejected.join(', ') }));
      }
      if (!added.length) return;
      const next = [...files, ...added];
      setFiles(next);
      // An existing expense saves its attachments right away so a photo is never left dangling.
      await persistFiles(next);
    } catch (err: any) {
      toExtract = null;
      toast(t('common.error'), err.message || t('expenses.uploadFailed'));
    } finally {
      setUploading(false);
    }
    if (toExtract) {
      const cur = formRef.current;
      const hasGaps = !(parseFloat(cur.amount) > 0) || (!cur.supplierId && !cur.supplierName.trim())
        || !cur.description.trim() || !cur.invoiceNumber.trim() || !cur.category;
      if (hasGaps) await extractFromInvoice(toExtract);
    }
  };

  const takePhoto = useCallback(async () => {
    const { status: perm } = await ImagePicker.requestCameraPermissionsAsync();
    if (perm !== 'granted') { Alert.alert(t('expenses.permissionTitle'), t('expenses.cameraPermission')); return; }
    const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'] as any, quality: 0.7 });
    if (result.canceled) return;
    const a = result.assets[0];
    await uploadAssets([{ uri: a.uri, name: a.fileName || `invoice_${Date.now()}.jpg`, mimeType: a.mimeType || 'image/jpeg' }]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [org, files, expenseId, t]);

  const pickFromGallery = useCallback(async () => {
    const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'] as any, quality: 0.7, allowsMultipleSelection: true });
    if (result.canceled) return;
    await uploadAssets(
      result.assets.map((a, i) => ({ uri: a.uri, name: a.fileName || `invoice_${Date.now()}_${i}.jpg`, mimeType: a.mimeType || 'image/jpeg' }))
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [org, files, expenseId, t]);

  const pickDocument = useCallback(async () => {
    const result = await DocumentPicker.getDocumentAsync({
      type: ['application/pdf', 'image/*', 'application/*'],
      copyToCacheDirectory: true,
      multiple: true,
    });
    if (result.canceled) return;
    await uploadAssets(result.assets.map((a) => ({ uri: a.uri, name: a.name, mimeType: a.mimeType || 'application/octet-stream' })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [org, files, expenseId, t]);

  // Opened from the list's "snap an invoice" button: go straight to the camera / gallery.
  const autoCaptureRef = useRef(false);
  useEffect(() => {
    if (!isNew || !org || autoCaptureRef.current || !capture) return;
    autoCaptureRef.current = true;
    const timer = setTimeout(() => { capture === 'camera' ? takePhoto() : pickFromGallery(); }, 350);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [org]);

  // Lazy thumbnails for image attachments (signed links, 15 min).
  useEffect(() => {
    files.filter(isImage).forEach((f) => {
      if (thumbs[f.bucketPath]) return;
      expensesApi.getFileUrl(org, f.bucketPath)
        .then((url) => setThumbs((p) => ({ ...p, [f.bucketPath]: url })))
        .catch(() => { /* no thumbnail */ });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files]);

  const openFile = async (f: ExpenseFile) => {
    try {
      const url = await expensesApi.getFileUrl(org, f.bucketPath);
      await Linking.openURL(url);
    } catch (err: any) {
      toast(t('common.error'), err.message || t('errors.generic'));
    }
  };

  const removeFile = (f: ExpenseFile) => {
    Alert.alert(t('expenses.removeFileTitle'), f.name, [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: async () => {
          const next = files.filter((x) => x.bucketPath !== f.bucketPath);
          setFiles(next);
          try { await persistFiles(next); } catch (err: any) { Alert.alert(t('common.error'), err.message); }
        },
      },
    ]);
  };

  /* ── save / delete ─────────────────────────────────────────────────── */

  const canSave = (parseFloat(amount) > 0) || files.length > 0;

  const onSave = async () => {
    if (!canSave) { Alert.alert(t('common.error'), t('expenses.needAmountOrFile')); return; }
    setSaving(true);
    try {
      const payload: Partial<Expense> = {
        date,
        amount: parseFloat(amount) || 0,
        vatAmount: parseFloat(vat) || 0,
        supplierId,
        supplierName: supplierName.trim(),
        category,
        description: description.trim(),
        invoiceNumber: invoiceNumber.trim(),
        status,
        notes: notes.trim(),
        files,
      };
      if (expenseId) await expensesApi.update(org, actor, expenseId, payload);
      else await expensesApi.create(org, actor, payload);
      appCache.invalidate(`expenses_${org}`);
      router.back();
    } catch (err: any) {
      toast(t('common.error'), err.message || t('errors.generic'));
    } finally {
      setSaving(false);
    }
  };

  const onDelete = () => {
    if (!expenseId) return;
    Alert.alert(t('expenses.deleteTitle'), t('expenses.deleteConfirm'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: async () => {
          try {
            await expensesApi.remove(org, expenseId);
            appCache.invalidate(`expenses_${org}`);
            router.back();
          } catch (err: any) {
            toast(t('common.error'), err.message || t('errors.generic'));
          }
        },
      },
    ]);
  };

  const inputProps = {
    mode: 'outlined' as const,
    style: { backgroundColor: theme.colors.surface },
    outlineColor: theme.colors.outlineVariant,
    activeOutlineColor: BRAND_COLOR,
    contentStyle: { textAlign },
  };

  if (loading) {
    return (
      <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
        <ScreenHeader title={t('expenses.expense')} onBack={() => router.back()} />
        <View style={styles.centered}><ActivityIndicator size="large" color={BRAND_COLOR} /></View>
      </View>
    );
  }

  const actionBtn = (icon: string, label: string, onPress: () => void, primary = false) => (
    <Pressable
      onPress={onPress}
      disabled={uploading}
      style={[styles.actionBtn, primary ? { backgroundColor: BRAND_COLOR } : { borderWidth: 1, borderColor: BRAND_COLOR }, uploading && { opacity: 0.5 }]}
    >
      <MaterialCommunityIcons name={icon as any} size={22} color={primary ? '#fff' : BRAND_COLOR} />
      <Text style={{ color: primary ? '#fff' : BRAND_COLOR, fontWeight: '700', fontSize: 13 }}>{label}</Text>
    </Pressable>
  );

  return (
    <KeyboardAvoidingView style={[styles.container, { backgroundColor: theme.colors.background }]} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScreenHeader
        title={isNew ? t('expenses.newExpense') : t('expenses.expense')}
        onBack={() => router.back()}
        actions={!isNew ? <IconButton icon="delete-outline" iconColor={theme.custom.headerText} onPress={onDelete}  accessibilityLabel="delete"/> : undefined}
      />

      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 140, gap: 14 }} keyboardShouldPersistTaps="handled">
        {/* Invoice files first - this is the main field action */}
        <View style={[styles.section, { backgroundColor: theme.colors.surface }]}>
          <Text style={[styles.sectionTitle, { textAlign }]}>{t('expenses.invoiceFiles')}</Text>
          <View style={[styles.actionsRow, { flexDirection }]}>
            {actionBtn('camera', t('expenses.snap'), takePhoto, true)}
            {actionBtn('image-multiple-outline', t('expenses.gallery'), pickFromGallery)}
            {actionBtn('file-document-outline', t('expenses.file'), pickDocument)}
          </View>
          {uploading ? (
            <View style={[styles.uploadingRow, { flexDirection }]}>
              <ActivityIndicator size="small" color={BRAND_COLOR} />
              <Text style={{ color: theme.colors.onSurfaceVariant }}>{t('expenses.uploading')}</Text>
            </View>
          ) : null}
          {extracting ? (
            <View style={[styles.uploadingRow, { flexDirection }]}>
              <ActivityIndicator size="small" color={BRAND_COLOR} />
              <Text style={{ color: theme.colors.onSurfaceVariant }}>{t('expenses.extracting')}</Text>
            </View>
          ) : extractMsg ? (
            <Text style={{ color: theme.colors.onSurfaceVariant, fontSize: 12, textAlign }}>{extractMsg}</Text>
          ) : null}
          {files.map((f) => (
            <View key={f.bucketPath} style={[styles.fileRow, { flexDirection, borderColor: theme.colors.outlineVariant }]}>
              <Pressable style={[styles.fileMain, { flexDirection }]} onPress={() => openFile(f)}>
                {isImage(f) && thumbs[f.bucketPath] ? (
                  <Image source={{ uri: thumbs[f.bucketPath] }} style={styles.thumb} />
                ) : (
                  <View style={[styles.thumb, styles.thumbIcon]}>
                    <MaterialCommunityIcons name={(f.mimeType || '').includes('pdf') ? 'file-pdf-box' : 'file-outline'} size={26} color={BRAND_COLOR} />
                  </View>
                )}
                <Text numberOfLines={1} style={{ flex: 1, textAlign }}>{f.name}</Text>
              </Pressable>
              <IconButton accessibilityLabel="close" icon="close" size={18} onPress={() => removeFile(f)} />
            </View>
          ))}
        </View>

        {/* Amount + date */}
        <View style={[styles.row, { flexDirection }]}>
          <View style={{ flex: 1 }}>
            <TextInput
              {...inputProps}
              label={t('expenses.amountInclVat')}
              value={amount}
              keyboardType="decimal-pad"
              onChangeText={(v) => { setAmount(v); if (!vatTouched) setVat(suggestVat(v)); }}
              left={<TextInput.Affix text="₪" />}
            />
          </View>
          <View style={{ flex: 1 }}>
            <Pressable onPress={() => setDatePicker(true)}>
              <View pointerEvents="none">
                <TextInput {...inputProps} label={t('expenses.date')} value={date} editable={false} right={<TextInput.Icon icon="calendar" />} />
              </View>
            </Pressable>
          </View>
        </View>

        {/* Status */}
        <View style={[styles.row, { flexDirection }]}>
          {(['unpaid', 'paid'] as const).map((s) => (
            <Pressable
              key={s}
              onPress={() => setStatus(s)}
              style={[styles.statusBtn, status === s && { backgroundColor: s === 'paid' ? '#16a34a' : '#d97706', borderColor: 'transparent' }]}
            >
              <MaterialCommunityIcons
                name={s === 'paid' ? 'check-circle-outline' : 'clock-outline'}
                size={18}
                color={status === s ? '#fff' : theme.colors.onSurfaceVariant}
              />
              <Text style={{ fontWeight: '700', color: status === s ? '#fff' : theme.colors.onSurfaceVariant }}>
                {s === 'paid' ? t('expenses.paid') : t('expenses.unpaid')}
              </Text>
            </Pressable>
          ))}
        </View>

        {/* Supplier */}
        <Pressable onPress={() => setSupplierPicker(true)}>
          <View pointerEvents="none">
            <TextInput
              {...inputProps}
              label={t('expenses.supplier')}
              value={supplierId ? supplierName : ''}
              placeholder={t('expenses.pickSupplier')}
              editable={false}
              right={<TextInput.Icon icon="chevron-down" />}
            />
          </View>
        </Pressable>
        {!supplierId ? (
          <TextInput
            {...inputProps}
            label={t('expenses.vendorFreeText')}
            value={supplierName}
            onChangeText={setSupplierName}
          />
        ) : null}

        {/* Category */}
        <View>
          <Text style={[styles.label, { textAlign }]}>{t('expenses.category')}</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, flexDirection }}>
            {EXPENSE_CATEGORIES.map((c) => (
              <Pressable
                key={c.key}
                onPress={() => setCategory(category === c.key ? '' : c.key)}
                style={[styles.chip, category === c.key && styles.chipOn]}
              >
                <Text style={[styles.chipText, category === c.key && { color: '#fff' }]}>{lang === 'he' ? c.he : c.en}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>

        <TextInput {...inputProps} label={t('expenses.description')} value={description} onChangeText={setDescription} />

        <View style={[styles.row, { flexDirection }]}>
          <View style={{ flex: 1 }}>
            <TextInput {...inputProps} label={t('expenses.invoiceNumber')} value={invoiceNumber} onChangeText={setInvoiceNumber} />
          </View>
          <View style={{ flex: 1 }}>
            <TextInput
              {...inputProps}
              label={t('expenses.vatAmount')}
              value={vat}
              keyboardType="decimal-pad"
              onChangeText={(v) => { setVat(v); setVatTouched(true); }}
              left={<TextInput.Affix text="₪" />}
            />
          </View>
        </View>

        <TextInput {...inputProps} label={t('expenses.notes')} value={notes} onChangeText={setNotes} multiline numberOfLines={3} />

        {!isNew && parseFloat(amount) > 0 ? (
          <Text style={{ textAlign: 'center', color: theme.colors.onSurfaceVariant, fontSize: 12 }}>
            {t('expenses.beforeVat')}: {formatMoney((parseFloat(amount) || 0) - (parseFloat(vat) || 0))}
          </Text>
        ) : null}
      </ScrollView>

      <StickySaveBar
        visible={dirty}
        saving={saving}
        disabled={uploading || extracting || !canSave}
        onSave={onSave}
        saveLabel={isNew ? t('expenses.saveExpense') : undefined}
      />

      <GambotDateTimePicker
        visible={datePicker}
        mode="date"
        value={date}
        title={t('expenses.date')}
        onConfirm={(d) => { setDate(toYmd(d)); setDatePicker(false); }}
        onDismiss={() => setDatePicker(false)}
      />

      <PickerSheet
        visible={supplierPicker}
        title={t('expenses.supplier')}
        mode="single"
        items={[
          { value: NO_SUPPLIER, label: t('expenses.noSupplier') },
          ...suppliers.map((s) => ({ value: s.id, label: s.name, subtitle: s.contactPerson })),
        ]}
        selected={[supplierId || NO_SUPPLIER]}
        searchPlaceholder={t('common.search')}
        onDismiss={() => setSupplierPicker(false)}
        onConfirm={([v]) => {
          if (!v || v === NO_SUPPLIER) { setSupplierId(''); setSupplierName(''); return; }
          const s = suppliers.find((x) => x.id === v);
          setSupplierId(v);
          setSupplierName(s?.name || '');
        }}
      />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  centered: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  section: { borderRadius: 14, padding: 14, gap: 10 },
  sectionTitle: { fontSize: 15, fontWeight: '800', color: BRAND_COLOR },
  actionsRow: { gap: 8 },
  actionBtn: { flex: 1, height: 64, borderRadius: 12, alignItems: 'center', justifyContent: 'center', gap: 4 },
  uploadingRow: { alignItems: 'center', gap: 8 },
  fileRow: { alignItems: 'center', borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, paddingStart: 8 },
  fileMain: { flex: 1, alignItems: 'center', gap: 10, paddingVertical: 6 },
  thumb: { width: 44, height: 44, borderRadius: 8, get backgroundColor() { return dyn('bg', '#f3f4f6'); } },
  thumbIcon: { alignItems: 'center', justifyContent: 'center' },
  row: { gap: 10 },
  statusBtn: {
    flex: 1, height: 46, borderRadius: 12, borderWidth: 1, get borderColor() { return dyn('line', '#d1d5db'); },
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
  },
  label: { fontSize: 12, get color() { return dyn('text', '#6b7280'); }, marginBottom: 6 },
  chip: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 16, borderWidth: 1, get borderColor() { return dyn('line', '#d1d5db'); } },
  chipOn: { backgroundColor: BRAND_COLOR, borderColor: BRAND_COLOR },
  chipText: { fontSize: 13, fontWeight: '600', get color() { return dyn('text', '#374151'); } },
});
