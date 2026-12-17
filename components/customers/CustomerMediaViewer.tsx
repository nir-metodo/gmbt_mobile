import React, { useEffect, useState } from 'react';
import { View, Pressable, StyleSheet } from 'react-native';
import { Text } from 'react-native-paper';
import { Image } from 'expo-image';
import { Video, ResizeMode } from 'expo-av';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import ZoomableImage from '../ZoomableImage';
import type { CustomerMediaFolder, CustomerMediaItem } from '../../services/api/customerMedia';

interface Props {
  /** The media that can be paged through (images, videos, audio). */
  items: CustomerMediaItem[];
  index: number;
  folders: CustomerMediaFolder[];
  title: (item: CustomerMediaItem) => string;
  subtitle: (item: CustomerMediaItem) => string;
  onIndexChange: (index: number) => void;
  onClose: () => void;
  onFolder: (item: CustomerMediaItem) => void;
  onShare: (item: CustomerMediaItem) => void;
  onOpenChat: (item: CustomerMediaItem) => void;
  onDelete: (item: CustomerMediaItem) => void;
}

/**
 * Full-screen viewer of the customer's media, drawn inside the screen (not a native Modal) so the folder sheet can open above it.
 * Images zoom and swipe; videos / audio use the native player; the arrows page between items.
 */
export function CustomerMediaViewer({ items, index, folders, title, subtitle, onIndexChange, onClose, onFolder, onShare, onOpenChat, onDelete }: Props) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const [zoomed, setZoomed] = useState(false);
  const item = items[index];

  useEffect(() => { setZoomed(false); }, [index]);

  // warm the neighbours so paging is instant
  useEffect(() => {
    const urls = [items[index - 1], items[index + 1]].filter((x) => x && x.fileType === 'image').map((x) => x.url);
    if (urls.length) Image.prefetch(urls).catch(() => {});
  }, [items, index]);

  if (!item) return null;
  const current = item;
  const folder = current.folderId ? folders.find((f) => f.id === current.folderId) : undefined;
  const go = (d: number) => { const n = index + d; if (n >= 0 && n < items.length) onIndexChange(n); };
  const own = current.source === 'customer';

  return (
    <View style={styles.root}>
      <View style={[styles.top, { paddingTop: insets.top + 6 }]}>
        <Pressable onPress={onClose} hitSlop={12} style={styles.topBtn} accessibilityLabel={t('common.close')}>
          <MaterialCommunityIcons name="close" size={26} color="#fff" />
        </Pressable>
        <Text style={styles.counter}>{index + 1} / {items.length}</Text>
        <Pressable onPress={() => onShare(current)} hitSlop={12} style={styles.topBtn} accessibilityLabel={t('customerMedia.share')}>
          <MaterialCommunityIcons name="share-variant" size={22} color="#fff" />
        </Pressable>
      </View>

      <View style={styles.stage}>
        {!zoomed && index > 0 ? (
          <Pressable style={[styles.nav, { left: 6 }]} onPress={() => go(-1)} hitSlop={8}>
            <MaterialCommunityIcons name="chevron-left" size={34} color="#fff" />
          </Pressable>
        ) : null}
        {!zoomed && index < items.length - 1 ? (
          <Pressable style={[styles.nav, { right: 6 }]} onPress={() => go(1)} hitSlop={8}>
            <MaterialCommunityIcons name="chevron-right" size={34} color="#fff" />
          </Pressable>
        ) : null}

        {item.fileType === 'image' ? (
          <ZoomableImage
            uri={item.url}
            resetKey={item.id}
            onZoomChange={setZoomed}
            onHorizontalSwipe={(dir) => go(dir > 0 ? 1 : -1)}
          />
        ) : (
          <View style={styles.player}>
            {item.fileType === 'audio' ? <MaterialCommunityIcons name="music-circle-outline" size={96} color="rgba(255,255,255,0.35)" style={styles.audioIcon} /> : null}
            <Video
              key={item.id}
              source={{ uri: item.url }}
              style={item.fileType === 'audio' ? styles.audio : styles.video}
              useNativeControls
              resizeMode={ResizeMode.CONTAIN}
              shouldPlay={item.fileType === 'video'}
            />
          </View>
        )}
      </View>

      <View style={[styles.bottom, { paddingBottom: insets.bottom + 10 }]}>
        <View style={{ flex: 1 }}>
          <Text style={styles.name} numberOfLines={1}>{title(current)}</Text>
          <Text style={styles.sub} numberOfLines={2}>{subtitle(current)}</Text>
        </View>
        <View style={styles.actions}>
          <Pressable onPress={() => onFolder(current)} style={[styles.folderBtn, folder && { backgroundColor: 'rgba(255,255,255,0.22)' }]} hitSlop={6}>
            <MaterialCommunityIcons name={folder ? 'folder' : 'folder-plus-outline'} size={20} color={folder?.color || '#fff'} />
            <Text style={styles.folderText} numberOfLines={1}>{folder ? folder.name : t('customerMedia.addToFolder')}</Text>
          </Pressable>
          {current.contactId && current.source !== 'customer' ? (
            <Pressable onPress={() => onOpenChat(current)} style={styles.iconBtn} hitSlop={8} accessibilityLabel={t('customerMedia.openChat')}>
              <MaterialCommunityIcons name="whatsapp" size={22} color="#fff" />
            </Pressable>
          ) : null}
          {own ? (
            <Pressable onPress={() => onDelete(current)} style={styles.iconBtn} hitSlop={8} accessibilityLabel={t('customerMedia.deleteFiles')}>
              <MaterialCommunityIcons name="trash-can-outline" size={22} color="#fca5a5" />
            </Pressable>
          ) : null}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { ...StyleSheet.absoluteFillObject, zIndex: 50, elevation: 50, backgroundColor: '#000' },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 12, paddingBottom: 8, backgroundColor: 'rgba(0,0,0,0.55)', zIndex: 2 },
  topBtn: { padding: 6 },
  counter: { color: '#fff', fontWeight: '700', fontSize: 15 },
  stage: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  nav: { position: 'absolute', top: '45%', zIndex: 3, width: 40, height: 56, borderRadius: 12, backgroundColor: 'rgba(0,0,0,0.35)', alignItems: 'center', justifyContent: 'center' },
  player: { width: '100%', height: '100%', alignItems: 'center', justifyContent: 'center' },
  audioIcon: { position: 'absolute', top: '30%' },
  video: { width: '100%', height: '100%' },
  audio: { width: '100%', height: 90, position: 'absolute', bottom: 40 },
  bottom: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingTop: 10, backgroundColor: 'rgba(0,0,0,0.65)' },
  name: { color: '#fff', fontWeight: '700', fontSize: 14 },
  sub: { color: 'rgba(255,255,255,0.7)', fontSize: 12 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  folderBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: 150, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.14)' },
  folderText: { color: '#fff', fontSize: 12, fontWeight: '600', flexShrink: 1 },
  iconBtn: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.14)' },
});

export default CustomerMediaViewer;
