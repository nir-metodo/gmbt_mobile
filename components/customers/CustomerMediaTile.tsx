import React, { memo } from 'react';
import { View, Pressable, StyleSheet, Text } from 'react-native';
import { Image } from 'expo-image';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { CustomerMediaItem, MediaSource } from '../../services/api/customerMedia';
import { dyn } from '../../utils/dynColor';

const BRAND = '#2e6155';

/** Where a piece of media comes from: WhatsApp chat, a contact's file, a file of the customer itself. */
export const SOURCE_ICON: Record<MediaSource, { name: string; color: string }> = {
  chat: { name: 'whatsapp', color: '#25D366' },
  contact: { name: 'account-outline', color: '#2563eb' },
  customer: { name: 'office-building-outline', color: BRAND },
};

const FILE_ICON: Record<string, string> = {
  audio: 'music-note',
  document: 'file-document-outline',
  video: 'play',
  image: 'image-outline',
};

const extOf = (it: CustomerMediaItem): string => {
  const m = (it.name || it.url || '').split('?')[0].match(/\.([a-z0-9]{2,5})$/i);
  return m ? m[1].toUpperCase() : '';
};

interface Props {
  item: CustomerMediaItem;
  size: number;
  selected: boolean;
  /** Something is selected: every tile shows its selection circle. */
  selecting: boolean;
  /** Color of the folder the item is in (set only when the folder is not the one being viewed). */
  folderColor?: string;
  /** Readable name for documents / audio (a WhatsApp id is not shown). */
  label: string;
  onPress: (item: CustomerMediaItem) => void;
  onLongPress: (item: CustomerMediaItem) => void;
}

function CustomerMediaTileBase({ item, size, selected, selecting, folderColor, label, onPress, onLongPress }: Props) {
  const src = SOURCE_ICON[item.source] || SOURCE_ICON.customer;
  const visual = item.fileType === 'image';
  return (
    <Pressable
      onPress={() => onPress(item)}
      onLongPress={() => onLongPress(item)}
      delayLongPress={260}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      style={[styles.tile, { width: size, height: size }, selected && styles.tileSelected]}
    >
      {visual ? (
        <Image
          source={{ uri: item.url }}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          recyclingKey={item.id}
          transition={120}
        />
      ) : (
        <View style={[StyleSheet.absoluteFill, styles.plain, item.fileType === 'video' && styles.video]}>
          <MaterialCommunityIcons
            name={(FILE_ICON[item.fileType] || FILE_ICON.document) as any}
            size={item.fileType === 'video' ? 34 : 30}
            color={item.fileType === 'video' ? '#fff' : '#64748b'}
          />
          {item.fileType !== 'video' && extOf(item) ? <Text style={styles.ext}>{extOf(item)}</Text> : null}
          {item.fileType !== 'video' ? <Text style={styles.name} numberOfLines={2}>{label}</Text> : null}
        </View>
      )}

      {selected ? <View pointerEvents="none" style={styles.dim} /> : null}

      <View style={styles.sourceBadge} pointerEvents="none">
        <MaterialCommunityIcons name={src.name as any} size={12} color={src.color} />
      </View>

      {folderColor ? (
        <View style={styles.folderBadge} pointerEvents="none">
          <MaterialCommunityIcons name="folder" size={13} color={folderColor} />
        </View>
      ) : null}

      {selecting ? (
        <View style={[styles.check, selected ? styles.checkOn : styles.checkOff]} pointerEvents="none">
          {selected ? <MaterialCommunityIcons name="check" size={15} color="#fff" /> : null}
        </View>
      ) : null}
    </Pressable>
  );
}

export const CustomerMediaTile = memo(CustomerMediaTileBase);

const styles = StyleSheet.create({
  tile: { borderRadius: 10, overflow: 'hidden', get backgroundColor() { return dyn('bg', '#e8edf1'); } },
  tileSelected: { borderWidth: 3, borderColor: BRAND },
  plain: { alignItems: 'center', justifyContent: 'center', padding: 6, gap: 2, get backgroundColor() { return dyn('bg', '#eef2f5'); } },
  video: { backgroundColor: '#1f2937' },
  ext: { fontSize: 12, fontWeight: '800', color: '#94a3b8' },
  name: { fontSize: 12, get color() { return dyn('text', '#475569'); }, textAlign: 'center' },
  dim: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(46,97,85,0.28)' },
  sourceBadge: {
    position: 'absolute', bottom: 5, start: 5,
    width: 20, height: 20, borderRadius: 10, backgroundColor: 'rgba(255,255,255,0.94)',
    alignItems: 'center', justifyContent: 'center',
  },
  folderBadge: {
    position: 'absolute', top: 5, start: 5,
    width: 22, height: 22, borderRadius: 11, backgroundColor: 'rgba(255,255,255,0.94)',
    alignItems: 'center', justifyContent: 'center',
  },
  check: {
    position: 'absolute', top: 5, end: 5,
    width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center',
  },
  checkOn: { backgroundColor: BRAND, borderWidth: 2, get borderColor() { return dyn('line', '#fff'); } },
  checkOff: { backgroundColor: 'rgba(0,0,0,0.25)', borderWidth: 2, get borderColor() { return dyn('line', '#fff'); } },
});

export default CustomerMediaTile;
