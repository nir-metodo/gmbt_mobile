import React, { useEffect, useState } from 'react';
import { View, Pressable, ScrollView, StyleSheet, TextInput, Platform, KeyboardAvoidingView } from 'react-native';
import { Text, Button } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { useAppTheme } from '../../hooks/useAppTheme';
import { useRTL } from '../../hooks/useRTL';
import { withAlpha } from '../../utils/formatters';
import type { CustomerMediaFolder, MediaFileType } from '../../services/api/customerMedia';
import { daysAgoISO, fromISODate, type MediaFilters, type PartyChoice } from '../../utils/customerMediaFilter';
import { dyn } from '../../utils/dynColor';

const BRAND = '#2e6155';
export const FOLDER_COLORS = ['#6366f1', '#ec4899', '#f59e0b', '#10b981', '#ef4444', '#8b5cf6', '#06b6d4', '#f97316'];

/**
 * A bottom sheet drawn INSIDE the screen (not a native Modal), so it can sit above the media viewer, and the date picker (a Modal of its own)
 * can open from it without two native modals fighting over the screen.
 */
export function SheetOverlay({ visible, onClose, children }: { visible: boolean; onClose: () => void; children: React.ReactNode }) {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  if (!visible) return null;
  return (
    <View style={styles.overlay}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="close" />
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.sheetWrap} pointerEvents="box-none">
        <View style={[styles.sheet, { backgroundColor: theme.colors.surface, paddingBottom: insets.bottom + 14 }]}>
          <View style={[styles.handle, { backgroundColor: theme.colors.outlineVariant }]} />
          {children}
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}

function SheetTitle({ title, subtitle }: { title: string; subtitle?: string }) {
  const theme = useAppTheme();
  const { textAlign } = useRTL();
  return (
    <View style={{ marginBottom: 10 }}>
      <Text variant="titleMedium" style={{ fontWeight: '700', textAlign, color: theme.colors.onSurface }}>{title}</Text>
      {subtitle ? <Text variant="bodySmall" style={{ textAlign, color: theme.colors.onSurfaceVariant }}>{subtitle}</Text> : null}
    </View>
  );
}

function OptionChip({ label, count, active, onPress }: { label: string; count?: number; active: boolean; onPress: () => void }) {
  const theme = useAppTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      style={[
        styles.chip,
        { borderColor: active ? BRAND : theme.colors.outlineVariant, backgroundColor: active ? withAlpha(BRAND, 0.12) : 'transparent' },
      ]}
    >
      <Text style={{ color: active ? BRAND : theme.colors.onSurface, fontWeight: active ? '700' : '500', fontSize: 13 }} numberOfLines={1}>
        {label}{count !== undefined ? `  ${count}` : ''}
      </Text>
    </Pressable>
  );
}

function ColorRow({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  const { flexDirection } = useRTL();
  return (
    <View style={[styles.colorRow, { flexDirection }]}>
      {FOLDER_COLORS.map((c) => (
        <Pressable key={c} onPress={() => onChange(c)} style={[styles.colorDot, { backgroundColor: c }, value === c && styles.colorDotOn]} hitSlop={4}>
          {value === c ? <MaterialCommunityIcons name="check" size={16} color="#fff" /> : null}
        </Pressable>
      ))}
    </View>
  );
}

function NameField({ value, onChange, placeholder, autoFocus }: { value: string; onChange: (v: string) => void; placeholder: string; autoFocus?: boolean }) {
  const theme = useAppTheme();
  const { textAlign } = useRTL();
  return (
    <TextInput
      value={value}
      onChangeText={onChange}
      placeholder={placeholder}
      placeholderTextColor={theme.colors.onSurfaceVariant}
      autoFocus={autoFocus}
      maxLength={80}
      style={[styles.input, { borderColor: theme.colors.outline, color: theme.colors.onSurface, textAlign }]}
    />
  );
}

// ───────────────────────── add to folder ─────────────────────────

interface FolderPickerProps {
  visible: boolean;
  folders: CustomerMediaFolder[];
  counts: Record<string, number>;
  /** How many media are about to be put in the folder. */
  count: number;
  /** The folder all of them are in already (shown as ticked). */
  currentFolderId?: string;
  /** Some of them are in a folder: "take out of folder" is offered. */
  canTakeOut: boolean;
  onPick: (folderId: string) => void;
  /** Creates the folder and puts the media in it; resolves with an error text to show, or null when done. */
  onCreate: (name: string, color: string) => Promise<string | null>;
  onClose: () => void;
}

export function FolderPickerSheet({ visible, folders, counts, count, currentFolderId, canTakeOut, onPick, onCreate, onClose }: FolderPickerProps) {
  const { t } = useTranslation();
  const theme = useAppTheme();
  const { flexDirection, textAlign } = useRTL();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [color, setColor] = useState(FOLDER_COLORS[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (visible) { setCreating(folders.length === 0); setName(''); setColor(FOLDER_COLORS[0]); setError(''); setBusy(false); }
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps

  const create = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError('');
    const err = await onCreate(name.trim(), color);
    setBusy(false);
    if (err) setError(err);
  };

  return (
    <SheetOverlay visible={visible} onClose={onClose}>
      <SheetTitle title={t('customerMedia.addToFolder')} subtitle={t('customerMedia.selected', { count })} />
      <ScrollView style={{ maxHeight: 340 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        {folders.map((f) => (
          <Pressable
            key={f.id}
            onPress={() => onPick(f.id)}
            style={({ pressed }) => [styles.row, { flexDirection, backgroundColor: pressed ? theme.colors.surfaceVariant : 'transparent' }]}
          >
            <MaterialCommunityIcons name="folder" size={26} color={f.color || FOLDER_COLORS[0]} />
            <Text style={{ flex: 1, textAlign, color: theme.colors.onSurface, fontWeight: '600' }} numberOfLines={1}>{f.name}</Text>
            <Text style={{ color: theme.colors.onSurfaceVariant, fontSize: 12 }}>{counts[f.id] || 0}</Text>
            {currentFolderId === f.id ? <MaterialCommunityIcons name="check-circle" size={20} color={BRAND} /> : null}
          </Pressable>
        ))}

        {canTakeOut ? (
          <Pressable
            onPress={() => onPick('')}
            style={({ pressed }) => [styles.row, { flexDirection, backgroundColor: pressed ? theme.colors.surfaceVariant : 'transparent' }]}
          >
            <MaterialCommunityIcons name="folder-remove-outline" size={26} color="#b45309" />
            <Text style={{ flex: 1, textAlign, color: '#b45309', fontWeight: '600' }}>{t('customerMedia.takeOutOfFolder')}</Text>
          </Pressable>
        ) : null}

        {creating ? (
          <View style={[styles.form, { borderColor: theme.colors.outlineVariant }]}>
            <NameField value={name} onChange={setName} placeholder={t('customerMedia.folderName')} autoFocus={folders.length > 0} />
            <ColorRow value={color} onChange={setColor} />
            {error ? <Text style={{ color: theme.colors.error, textAlign, fontSize: 12 }}>{error}</Text> : null}
            <Button mode="contained" buttonColor={BRAND} onPress={create} disabled={!name.trim() || busy} loading={busy}>
              {t('customerMedia.createAndAdd')}
            </Button>
          </View>
        ) : (
          <Pressable
            onPress={() => setCreating(true)}
            style={({ pressed }) => [styles.row, { flexDirection, backgroundColor: pressed ? theme.colors.surfaceVariant : 'transparent' }]}
          >
            <MaterialCommunityIcons name="folder-plus-outline" size={26} color={BRAND} />
            <Text style={{ flex: 1, textAlign, color: BRAND, fontWeight: '700' }}>{t('customerMedia.newFolder')}</Text>
          </Pressable>
        )}
      </ScrollView>
    </SheetOverlay>
  );
}

// ───────────────────────── create / edit a folder ─────────────────────────

interface FolderEditProps {
  visible: boolean;
  /** null = a new folder. */
  folder: CustomerMediaFolder | null;
  count: number;
  onSave: (name: string, color: string) => Promise<string | null>;
  onDelete: () => void;
  onClose: () => void;
}

export function FolderEditSheet({ visible, folder, count, onSave, onDelete, onClose }: FolderEditProps) {
  const { t } = useTranslation();
  const theme = useAppTheme();
  const { textAlign } = useRTL();
  const [name, setName] = useState('');
  const [color, setColor] = useState(FOLDER_COLORS[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (visible) { setName(folder?.name || ''); setColor(folder?.color || FOLDER_COLORS[0]); setError(''); setBusy(false); }
  }, [visible, folder]);

  const save = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError('');
    const err = await onSave(name.trim(), color);
    setBusy(false);
    if (err) setError(err);
  };

  return (
    <SheetOverlay visible={visible} onClose={onClose}>
      <SheetTitle
        title={folder ? t('customerMedia.editFolder') : t('customerMedia.newFolder')}
        subtitle={folder ? t('customerMedia.filesCount', { count }) : undefined}
      />
      <View style={{ gap: 12 }}>
        <NameField value={name} onChange={setName} placeholder={t('customerMedia.folderName')} autoFocus />
        <ColorRow value={color} onChange={setColor} />
        {error ? <Text style={{ color: theme.colors.error, textAlign, fontSize: 12 }}>{error}</Text> : null}
        <Button mode="contained" buttonColor={BRAND} onPress={save} disabled={!name.trim() || busy} loading={busy}>
          {folder ? t('common.save') : t('common.create')}
        </Button>
        {folder ? (
          <Button mode="text" textColor={theme.colors.error} icon="delete-outline" onPress={onDelete}>
            {t('customerMedia.deleteFolder')}
          </Button>
        ) : null}
      </View>
    </SheetOverlay>
  );
}

// ───────────────────────── filters ─────────────────────────

interface FilterProps {
  visible: boolean;
  filters: MediaFilters;
  onChange: (f: MediaFilters) => void;
  options: { from: PartyChoice[]; to: PartyChoice[] };
  resultCount: number;
  onClose: () => void;
}

const TYPES: ('all' | MediaFileType)[] = ['all', 'image', 'video', 'audio', 'document'];
const TYPE_KEY: Record<string, string> = {
  all: 'typeAll', image: 'typeImage', video: 'typeVideo', audio: 'typeAudio', document: 'typeDocument',
};

const dateLabel = (iso: string, lang: string): string => {
  const d = fromISODate(iso);
  if (!d) return '';
  try { return d.toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' }); } catch { return iso; }
};

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  const theme = useAppTheme();
  const { textAlign } = useRTL();
  return (
    <View style={{ marginBottom: 14 }}>
      <Text variant="labelLarge" style={{ color: theme.colors.onSurfaceVariant, textAlign, marginBottom: 6 }}>{title}</Text>
      {children}
    </View>
  );
}
/** Filter sheet: type, who sent it, who it went to, dates. The date fields ask the screen to open its date picker (`onPickDate`). */
export function FilterSheet({ visible, filters, onChange, options, resultCount, onClose, onPickDate }: FilterProps & { onPickDate: (which: 'from' | 'to') => void }) {
  const { t, i18n } = useTranslation();
  const theme = useAppTheme();
  const { flexDirection, textAlign } = useRTL();
  const set = (patch: Partial<MediaFilters>) => onChange({ ...filters, ...patch });
  const active = !!(filters.fromKey || filters.toKey || filters.dateFrom || filters.dateTo || filters.type !== 'all');


  const dateField = (which: 'from' | 'to', label: string, value: string) => (
    <Pressable
      onPress={() => onPickDate(which)}
      style={[styles.dateField, { borderColor: value ? BRAND : theme.colors.outline, flexDirection }]}
    >
      <MaterialCommunityIcons name="calendar" size={18} color={value ? BRAND : theme.colors.onSurfaceVariant} />
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 12, color: theme.colors.onSurfaceVariant, textAlign }}>{label}</Text>
        <Text style={{ color: value ? theme.colors.onSurface : theme.colors.onSurfaceVariant, fontWeight: '600', textAlign }}>
          {value ? dateLabel(value, i18n.language) : t('customerMedia.anyDate')}
        </Text>
      </View>
      {value ? (
        <Pressable onPress={() => set(which === 'from' ? { dateFrom: '' } : { dateTo: '' })} hitSlop={10}>
          <MaterialCommunityIcons name="close-circle" size={18} color={theme.colors.onSurfaceVariant} />
        </Pressable>
      ) : null}
    </Pressable>
  );

  return (
    <SheetOverlay visible={visible} onClose={onClose}>
      <SheetTitle title={t('customerMedia.filterTitle')} />
      <ScrollView style={{ maxHeight: 440 }} showsVerticalScrollIndicator={false}>
        <Section title={t('customerMedia.fileType')}>
          <View style={[styles.wrap, { flexDirection }]}>
            {TYPES.map((k) => (
              <OptionChip key={k} label={t(`customerMedia.${TYPE_KEY[k]}`)} active={filters.type === k} onPress={() => set({ type: k })} />
            ))}
          </View>
        </Section>

        <Section title={t('customerMedia.sender')}>
          <View style={[styles.wrap, { flexDirection }]}>
            <OptionChip label={t('customerMedia.anyone')} active={!filters.fromKey} onPress={() => set({ fromKey: '' })} />
            {options.from.map((p) => (
              <OptionChip key={p.key} label={p.name} count={p.count} active={filters.fromKey === p.key} onPress={() => set({ fromKey: filters.fromKey === p.key ? '' : p.key })} />
            ))}
          </View>
        </Section>

        <Section title={t('customerMedia.recipient')}>
          <View style={[styles.wrap, { flexDirection }]}>
            <OptionChip label={t('customerMedia.anyone')} active={!filters.toKey} onPress={() => set({ toKey: '' })} />
            {options.to.map((p) => (
              <OptionChip key={p.key} label={p.name} count={p.count} active={filters.toKey === p.key} onPress={() => set({ toKey: filters.toKey === p.key ? '' : p.key })} />
            ))}
          </View>
        </Section>

        <Section title={t('customerMedia.dates')}>
          <View style={[styles.wrap, { flexDirection, marginBottom: 8 }]}>
            {([[0, 'today'], [7, 'last7'], [30, 'last30'], [90, 'last90']] as [number, string][]).map(([n, k]) => (
              <OptionChip
                key={k}
                label={t(`customerMedia.${k}`)}
                active={filters.dateFrom === daysAgoISO(n) && !filters.dateTo}
                onPress={() => set({ dateFrom: daysAgoISO(n), dateTo: '' })}
              />
            ))}
          </View>
          <View style={{ flexDirection, gap: 8 }}>
            <View style={{ flex: 1 }}>{dateField('from', t('customerMedia.fromDate'), filters.dateFrom)}</View>
            <View style={{ flex: 1 }}>{dateField('to', t('customerMedia.toDate'), filters.dateTo)}</View>
          </View>
        </Section>
      </ScrollView>

      <View style={[styles.footer, { flexDirection }]}>
        {active ? (
          <Button mode="outlined" onPress={() => onChange({ ...filters, type: 'all', fromKey: '', toKey: '', dateFrom: '', dateTo: '' })} style={{ flex: 1 }}>
            {t('customerMedia.clearFilters')}
          </Button>
        ) : null}
        <Button mode="contained" buttonColor={BRAND} onPress={onClose} style={{ flex: 2 }}>
          {t('customerMedia.showResults', { count: resultCount })}
        </Button>
      </View>
    </SheetOverlay>
  );
}

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFillObject, zIndex: 100, elevation: 100, justifyContent: 'flex-end' },
  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheetWrap: { justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingHorizontal: 16, paddingTop: 8 },
  handle: { alignSelf: 'center', width: 38, height: 4, borderRadius: 2, marginBottom: 10 },
  row: { alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 8, borderRadius: 10 },
  form: { gap: 12, padding: 12, borderWidth: 1, borderRadius: 12, marginTop: 6 },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: Platform.OS === 'ios' ? 11 : 8, fontSize: 15 },
  colorRow: { gap: 10, flexWrap: 'wrap' },
  colorDot: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  colorDotOn: { borderWidth: 3, get borderColor() { return dyn('line', '#fff'); }, elevation: 3, shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 3, shadowOffset: { width: 0, height: 1 } },
  chip: { borderWidth: 1, borderRadius: 18, paddingHorizontal: 12, paddingVertical: 6, maxWidth: '100%' },
  wrap: { flexWrap: 'wrap', gap: 8 },
  dateField: { alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 8 },
  footer: { gap: 10, marginTop: 8, alignItems: 'center' },
});
