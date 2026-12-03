import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Pressable, Modal, FlatList, TextInput, ActivityIndicator } from 'react-native';
import { Text, Button } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { useAppTheme } from '../../hooks/useAppTheme';
import { mediaApi } from '../../services/api/media';
import type { MediaFile, QuickMessageMedia } from '../../types';

// ── WhatsApp Cloud API media limits (what Meta accepts when the message is sent) ──
const MB = 1024 * 1024;
type Kind = 'image' | 'video' | 'audio' | 'document';
const RULES: Record<Kind, { max: number; label: string; mimes: string[] | null; formats: string }> = {
  image: { max: 5 * MB, label: '5MB', mimes: ['image/jpeg', 'image/png'], formats: 'JPG / PNG' },
  video: { max: 16 * MB, label: '16MB', mimes: ['video/mp4', 'video/3gpp'], formats: 'MP4 / 3GP' },
  audio: { max: 16 * MB, label: '16MB', mimes: ['audio/aac', 'audio/mp4', 'audio/mpeg', 'audio/amr', 'audio/ogg'], formats: 'AAC / M4A / MP3 / AMR / OGG' },
  document: { max: 100 * MB, label: '100MB', mimes: null, formats: 'PDF / Word / Excel / PowerPoint / TXT…' },
};
const EXT_MIME: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', mp4: 'video/mp4', '3gp': 'video/3gpp', '3gpp': 'video/3gpp',
  aac: 'audio/aac', m4a: 'audio/mp4', mp3: 'audio/mpeg', amr: 'audio/amr', ogg: 'audio/ogg', opus: 'audio/ogg',
};
const ICONS: Record<Kind, string> = { image: 'image-outline', video: 'video-outline', audio: 'music-note-outline', document: 'file-document-outline' };

export const EMPTY_QUICK_MEDIA: QuickMessageMedia = { mediaUrl: '', mediaName: '', mediaMimeType: '', mediaFileType: '', mediaSize: 0 };

const extOf = (name?: string) => String(name || '').split('?')[0].split('.').pop()?.toLowerCase() || '';

export const quickMediaKind = (f: { mimeType?: string; name?: string; type?: string }): Kind => {
  const mime = String(f.mimeType || '').toLowerCase() || EXT_MIME[extOf(f.name)] || '';
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (!mime && (f.type === 'image' || f.type === 'video' || f.type === 'audio')) return f.type;
  return 'document';
};

/** Returns '' when the file is fine for WhatsApp, otherwise a ready-to-show message. */
export const validateQuickMedia = (f: { mimeType?: string; name?: string; size?: number; type?: string }, isHe: boolean): string => {
  const kind = quickMediaKind(f);
  const rule = RULES[kind];
  const mime = (String(f.mimeType || '').toLowerCase() || EXT_MIME[extOf(f.name)] || '').split(';')[0];
  if (rule.mimes && mime && !rule.mimes.includes(mime)) {
    return isHe ? `פורמט לא נתמך בוואטסאפ. נתמך: ${rule.formats}` : `Format not supported by WhatsApp. Supported: ${rule.formats}`;
  }
  const size = Number(f.size) || 0;
  if (size > rule.max) {
    const s = `${(size / MB).toFixed(1)}MB`;
    return isHe ? `הקובץ (${s}) חורג מהמגבלה של וואטסאפ: עד ${rule.label}` : `File (${s}) exceeds WhatsApp's limit of ${rule.label}`;
  }
  return '';
};

// The library lists short-lived signed URLs; what we STORE must be the permanent object URL (the server re-signs it on read).
export const toPermanentMediaUrl = (url: string): string => {
  if (typeof url !== 'string' || !url.includes('gambot_media_prod')) return url;
  const q = url.indexOf('?');
  if (q < 0) return url;
  return /[?&]X-Goog-Signature=/i.test(url) ? url.substring(0, q) : url;
};

const fmtSize = (n?: number) => (n ? (n >= MB ? `${(n / MB).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`) : '');

interface Props {
  organization: string;
  userId?: string;
  userName?: string;
  value: QuickMessageMedia;
  onChange: (v: QuickMessageMedia) => void;
  isRTL: boolean;
}

/**
 * Optional media attachment of a quick message: pick from the organization's media library OR upload from the device
 * (gallery / any file) - within WhatsApp's size and format limits. Same fields as the web quick-message editor.
 */
export const QuickMessageMediaField: React.FC<Props> = ({ organization, userId, userName, value, onChange, isRTL }) => {
  const theme = useAppTheme();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [libOpen, setLibOpen] = useState(false);
  const [libLoading, setLibLoading] = useState(false);
  const [libFiles, setLibFiles] = useState<MediaFile[]>([]);
  const [libQuery, setLibQuery] = useState('');
  const has = !!value?.mediaUrl;
  const kind = (value?.mediaFileType as Kind) || 'document';

  useEffect(() => {
    if (!libOpen || !organization) return;
    let alive = true;
    setLibLoading(true);
    mediaApi
      .getFiles(organization, { limit: 300, userId })
      .then((f) => alive && setLibFiles(f))
      .catch(() => alive && setLibFiles([]))
      .finally(() => alive && setLibLoading(false));
    return () => { alive = false; };
  }, [libOpen, organization, userId]);

  const filteredLib = useMemo(() => {
    const q = libQuery.trim().toLowerCase();
    return q ? libFiles.filter((f) => (f.name || '').toLowerCase().includes(q)) : libFiles;
  }, [libFiles, libQuery]);

  const applyFile = useCallback((f: { url: string; name?: string; mimeType?: string; size?: number; type?: string }) => {
    onChange({
      mediaUrl: toPermanentMediaUrl(f.url),
      mediaName: f.name || '',
      mediaMimeType: f.mimeType || '',
      mediaFileType: quickMediaKind(f),
      mediaSize: Number(f.size) || 0,
    });
  }, [onChange]);

  const chooseFromLibrary = (f: MediaFile) => {
    const err = validateQuickMedia({ mimeType: f.mimeType, name: f.name, size: f.size, type: f.type }, isRTL);
    setLibOpen(false);
    if (err) { setError(err); return; }
    setError('');
    applyFile({ url: f.url, name: f.name, mimeType: f.mimeType, size: f.size, type: f.type });
  };

  const upload = useCallback(async (uri: string, name: string, mimeType: string, size?: number) => {
    const err = validateQuickMedia({ mimeType, name, size }, isRTL);
    if (err) { setError(err); return; }
    setError('');
    setBusy(true);
    try {
      const res = await mediaApi.uploadFile(organization, uri, name, mimeType, { uploadedBy: userId || '', uploadedByName: userName || '' });
      const file = Array.isArray(res?.files) ? res.files[0] : null;
      if (!file?.url) throw new Error('upload failed');
      applyFile({ url: file.url, name: file.name || name, mimeType: file.mimeType || mimeType, size: file.size || size, type: file.fileType });
    } catch {
      setError(isRTL ? 'ההעלאה נכשלה. נסה שוב.' : 'Upload failed. Please try again.');
    } finally {
      setBusy(false);
    }
  }, [organization, userId, userName, isRTL, applyFile]);

  const pickGallery = async () => {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (perm.status !== 'granted') {
        setError(isRTL ? 'יש לאפשר גישה לגלריה בהגדרות האפליקציה' : 'Gallery permission is required');
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images', 'videos'] as any, quality: 0.85 });
      if (result.canceled || !result.assets?.[0]) return;
      const a: any = result.assets[0];
      const isVideo = a.type === 'video' || String(a.mimeType || '').startsWith('video');
      await upload(a.uri, a.fileName || `${isVideo ? 'video' : 'photo'}_${Date.now()}.${isVideo ? 'mp4' : 'jpg'}`, a.mimeType || (isVideo ? 'video/mp4' : 'image/jpeg'), a.fileSize);
    } catch (e: any) {
      setError(e?.message || (isRTL ? 'לא ניתן לבחור קובץ' : 'Could not pick a file'));
    }
  };

  const pickDocument = async () => {
    try {
      const DocumentPicker = require('expo-document-picker');
      const result = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, type: '*/*' });
      if (result.canceled || !result.assets?.[0]) return;
      const d = result.assets[0];
      await upload(d.uri, d.name, d.mimeType || EXT_MIME[extOf(d.name)] || 'application/octet-stream', d.size);
    } catch (e: any) {
      setError(e?.message || (isRTL ? 'לא ניתן לבחור קובץ' : 'Could not pick a file'));
    }
  };

  const align = isRTL ? 'right' : 'left';

  return (
    <View style={{ gap: 6 }}>
      <Text variant="labelMedium" style={{ color: theme.colors.onSurfaceVariant, textAlign: align }}>
        {isRTL ? 'מדיה מצורפת (אופציונלי)' : 'Attached media (optional)'}
      </Text>

      {has ? (
        <View style={{ flexDirection: isRTL ? 'row-reverse' : 'row', alignItems: 'center', gap: 8, padding: 10, borderWidth: 1, borderColor: theme.colors.outline, borderRadius: 8 }}>
          <MaterialCommunityIcons name={ICONS[kind] as any} size={22} color={theme.colors.primary} />
          <View style={{ flex: 1 }}>
            <Text variant="bodyMedium" numberOfLines={1} style={{ color: theme.colors.onSurface, textAlign: align }}>
              {value.mediaName || value.mediaUrl}
            </Text>
            {value.mediaSize ? (
              <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, textAlign: align }}>{fmtSize(value.mediaSize)}</Text>
            ) : null}
          </View>
          <Pressable onPress={() => { setError(''); onChange({ ...EMPTY_QUICK_MEDIA }); }} hitSlop={8} disabled={busy}>
            <MaterialCommunityIcons name="close-circle" size={22} color={theme.colors.error} />
          </Pressable>
        </View>
      ) : null}

      <View style={{ flexDirection: isRTL ? 'row-reverse' : 'row', flexWrap: 'wrap', gap: 6 }}>
        <Button compact mode="outlined" icon="folder-image" disabled={busy} onPress={() => setLibOpen(true)}>
          {has ? (isRTL ? 'החלף מהמדיה' : 'Change (library)') : (isRTL ? 'בחר מהמדיה' : 'From media library')}
        </Button>
        <Button compact mode="outlined" icon="image-multiple-outline" disabled={busy} onPress={pickGallery}>
          {isRTL ? 'מהגלריה' : 'Gallery'}
        </Button>
        <Button compact mode="outlined" icon="file-upload-outline" disabled={busy} onPress={pickDocument}>
          {isRTL ? 'קובץ מהמכשיר' : 'File'}
        </Button>
        {busy ? <ActivityIndicator size="small" color={theme.colors.primary} style={{ alignSelf: 'center' }} /> : null}
      </View>

      <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, textAlign: align }}>
        {isRTL
          ? 'מגבלות וואטסאפ: תמונה עד 5MB (JPG/PNG), וידאו עד 16MB (MP4/3GP), אודיו עד 16MB, קובץ עד 100MB'
          : 'WhatsApp limits: image up to 5MB (JPG/PNG), video up to 16MB (MP4/3GP), audio up to 16MB, file up to 100MB'}
      </Text>
      {error ? (
        <Text variant="bodySmall" style={{ color: theme.colors.error, textAlign: align }}>{error}</Text>
      ) : null}

      {/* Media library picker */}
      <Modal visible={libOpen} transparent animationType="slide" onRequestClose={() => setLibOpen(false)}>
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' }}>
          <View style={{ backgroundColor: theme.colors.surface, borderTopLeftRadius: 16, borderTopRightRadius: 16, maxHeight: '80%', minHeight: '50%', paddingBottom: 12 }}>
            <View style={{ flexDirection: isRTL ? 'row-reverse' : 'row', alignItems: 'center', justifyContent: 'space-between', padding: 14 }}>
              <Text variant="titleMedium" style={{ color: theme.colors.onSurface, fontWeight: '700' }}>
                {isRTL ? 'בחירה מספריית המדיה' : 'Choose from media library'}
              </Text>
              <Pressable onPress={() => setLibOpen(false)} hitSlop={8}>
                <MaterialCommunityIcons name="close" size={22} color={theme.colors.onSurfaceVariant} />
              </Pressable>
            </View>
            <TextInput
              value={libQuery}
              onChangeText={setLibQuery}
              placeholder={isRTL ? 'חיפוש לפי שם…' : 'Search by name…'}
              placeholderTextColor={theme.colors.onSurfaceVariant}
              style={{ marginHorizontal: 14, marginBottom: 8, borderWidth: 1, borderColor: theme.colors.outline, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, color: theme.colors.onSurface, textAlign: align }}
            />
            {libLoading ? (
              <ActivityIndicator style={{ marginTop: 24 }} color={theme.colors.primary} />
            ) : filteredLib.length === 0 ? (
              <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant, textAlign: 'center', marginTop: 24 }}>
                {isRTL ? 'לא נמצאו קבצים' : 'No files found'}
              </Text>
            ) : (
              <FlatList
                data={filteredLib}
                keyExtractor={(f, i) => f.id || String(i)}
                keyboardShouldPersistTaps="handled"
                renderItem={({ item }) => {
                  const k = quickMediaKind({ mimeType: item.mimeType, name: item.name, type: item.type });
                  return (
                    <Pressable
                      onPress={() => chooseFromLibrary(item)}
                      style={({ pressed }) => [{ flexDirection: isRTL ? 'row-reverse' : 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 10 }, pressed && { backgroundColor: theme.colors.surfaceVariant }]}
                    >
                      <MaterialCommunityIcons name={ICONS[k] as any} size={22} color={theme.colors.primary} />
                      <View style={{ flex: 1 }}>
                        <Text variant="bodyMedium" numberOfLines={1} style={{ color: theme.colors.onSurface, textAlign: align }}>{item.name}</Text>
                        <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, textAlign: align }}>
                          {[item.folderName, fmtSize(item.size)].filter(Boolean).join(' · ')}
                        </Text>
                      </View>
                    </Pressable>
                  );
                }}
              />
            )}
          </View>
        </View>
      </Modal>
    </View>
  );
};

export default QuickMessageMediaField;
