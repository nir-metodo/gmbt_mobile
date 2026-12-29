import React, { useState } from 'react';
import { View, StyleSheet, Pressable, Linking, I18nManager } from 'react-native';
import { Image } from 'expo-image';
import { Text } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { InteractiveContent, InteractiveHeaderContent, InteractiveOption } from '../../types';

// How an interactive message (reply buttons / list / link button) looks inside a chat bubble - the same content the web chat draws (InteractiveOptions.js):
// the header above the text and, under it, the footer and the options the customer could pick from. The message's own text is the body and is
// drawn by the bubble. Display only: nothing here answers for the customer (the customer is the one who taps); a list just opens to show its rows.

const DEFAULT_LIST_BUTTON = 'בחירה';

/** Every row of every section, in display order. */
const listRows = (iv: InteractiveContent): InteractiveOption[] =>
  (Array.isArray(iv.sections) ? iv.sections : []).flatMap((s) => (s && Array.isArray(s.rows) ? s.rows : []));

/** The options in display order (the buttons, or every row of every section) that have a title. */
const optionsOf = (iv: InteractiveContent): InteractiveOption[] =>
  (iv.kind === 'list' ? listRows(iv) : Array.isArray(iv.buttons) ? iv.buttons : []).filter((o) => !!o && !!o.title);

const fileNameOf = (header: InteractiveHeaderContent): string => {
  if (header.fileName) return header.fileName;
  try {
    return decodeURIComponent(String(header.url || '').split('?')[0].split('/').pop() || '');
  } catch {
    return '';
  }
};

const openUrl = (url?: string) => {
  if (url) Linking.openURL(url).catch(() => {});
};

interface HeaderProps {
  header?: InteractiveHeaderContent | null;
  /** Width of the picture (the bubble's media width). */
  width: number;
  isDark: boolean;
  textColor: string;
}

/** The header of the message (above the text): bold text, or the picture / video / document (tap opens it). */
export function InteractiveHeader({ header, width, isDark, textColor }: HeaderProps) {
  if (!header) return null;
  if (header.type === 'text') {
    return header.text ? <Text style={[styles.headerText, { color: textColor }]}>{header.text}</Text> : null;
  }
  if (!header.url) return null;
  if (header.type === 'image') {
    return (
      <Pressable onPress={() => openUrl(header.url)}>
        <Image source={{ uri: header.url }} style={[styles.headerImage, { width }]} contentFit="cover" cachePolicy="disk" />
      </Pressable>
    );
  }
  const isVideo = header.type === 'video';
  if (!isVideo && header.type !== 'document') return null;
  const isHe = I18nManager.isRTL;
  return (
    <Pressable
      onPress={() => openUrl(header.url)}
      style={[styles.headerFile, { backgroundColor: isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.05)' }]}
    >
      <MaterialCommunityIcons name={isVideo ? 'play-circle-outline' : 'file-document-outline'} size={20} color={isDark ? '#a7b4bd' : '#475569'} />
      <Text style={{ color: textColor, fontSize: 13, flexShrink: 1 }} numberOfLines={1}>
        {fileNameOf(header) || (isVideo ? (isHe ? 'סרטון' : 'Video') : (isHe ? 'מסמך' : 'Document'))}
      </Text>
    </Pressable>
  );
}

interface OptionsProps {
  interactive?: InteractiveContent | null;
  isDark: boolean;
}

/** Under the text: the footer, then the reply buttons - or, for a list, the button that opens it (tap to show / hide the rows). */
export function InteractiveOptions({ interactive, isDark }: OptionsProps) {
  const [open, setOpen] = useState(false);
  if (!interactive || typeof interactive !== 'object') return null;
  const isLink = interactive.kind === 'cta_url';
  const linkText = isLink ? String(interactive.link?.text || '').trim() : '';
  const linkUrl = isLink ? String(interactive.link?.url || '').trim() : '';
  const options = isLink ? [] : optionsOf(interactive);
  if (options.length === 0 && !linkText && !interactive.footer) return null;

  const isList = interactive.kind === 'list';
  const sections = isList && Array.isArray(interactive.sections) ? interactive.sections : [];
  const showSectionTitles = sections.length > 1 || sections.some((s) => !!s && !!s.title);

  const accent = isDark ? '#53bdeb' : '#0a7cb1';
  const subColor = isDark ? '#8696a0' : '#667781';
  const rowTitleColor = isDark ? '#e2e8f0' : '#111b21';
  const chip = {
    backgroundColor: isDark ? 'rgba(255,255,255,0.08)' : '#ffffff',
    borderColor: isDark ? 'rgba(255,255,255,0.14)' : '#e2e8f0',
  };
  const divider = isDark ? 'rgba(255,255,255,0.08)' : '#f1f5f9';

  return (
    <View style={styles.wrap}>
      {interactive.footer ? (
        <Text style={[styles.footer, { color: subColor, marginBottom: options.length || linkText ? 6 : 0 }]}>{interactive.footer}</Text>
      ) : null}

      {linkText ? (
        // a link button: a real link, so whoever reads the chat can open the page that was sent (only http / https is opened)
        /^https?:\/\//i.test(linkUrl) ? (
          <Pressable onPress={() => openUrl(linkUrl)} accessibilityRole="link" style={[styles.chip, styles.listChip, chip]}>
            <MaterialCommunityIcons name="open-in-new" size={16} color={accent} />
            <Text style={[styles.chipText, { color: accent }]}>{linkText}</Text>
          </Pressable>
        ) : (
          <View style={[styles.chip, styles.listChip, chip]}>
            <MaterialCommunityIcons name="open-in-new" size={16} color={accent} />
            <Text style={[styles.chipText, { color: accent }]}>{linkText}</Text>
          </View>
        )
      ) : null}

      {!isList && options.length > 0 && (
        <View style={styles.optionsColumn}>
          {options.map((o, i) => (
            <View key={i} style={[styles.chip, chip]}>
              <Text style={[styles.chipText, { color: accent }]}>{o.title}</Text>
            </View>
          ))}
        </View>
      )}

      {isList && options.length > 0 && (
        <>
          <Pressable
            onPress={() => setOpen((v) => !v)}
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            style={[styles.chip, styles.listChip, chip]}
          >
            <MaterialCommunityIcons name="format-list-bulleted" size={16} color={accent} />
            <Text style={[styles.chipText, { color: accent }]}>{interactive.listButton || DEFAULT_LIST_BUTTON}</Text>
            <Text style={[styles.count, { color: subColor }]}>({options.length})</Text>
            <MaterialCommunityIcons name={open ? 'chevron-up' : 'chevron-down'} size={16} color={subColor} />
          </Pressable>
          {open && (
            <View style={[styles.rowsPanel, chip]}>
              {sections.map((s, si) => {
                const rows = (s && Array.isArray(s.rows) ? s.rows : []).filter((r) => !!r && !!r.title);
                if (rows.length === 0) return null;
                const hasTitle = showSectionTitles && !!s.title;
                return (
                  <View key={si}>
                    {hasTitle ? <Text style={[styles.sectionTitle, { color: accent }]}>{s.title}</Text> : null}
                    {rows.map((r, ri) => (
                      <View
                        key={ri}
                        style={[styles.row, (ri > 0 || hasTitle) ? { borderTopWidth: 1, borderTopColor: divider } : null]}
                      >
                        <Text style={[styles.rowTitle, { color: rowTitleColor }]}>{r.title}</Text>
                        {r.description ? <Text style={[styles.rowDescription, { color: subColor }]}>{r.description}</Text> : null}
                      </View>
                    ))}
                  </View>
                );
              })}
            </View>
          )}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  headerText: {
    fontSize: 15,
    fontWeight: '700',
    marginBottom: 4,
  },
  headerImage: {
    height: 160,
    borderRadius: 10,
    marginBottom: 6,
  },
  headerFile: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 8,
    maxWidth: '100%',
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 8,
    marginBottom: 6,
  },
  wrap: {
    marginTop: 6,
    // A bubble is as wide as its text; keep the options readable under a short one.
    minWidth: 200,
  },
  footer: {
    fontSize: 11.5,
  },
  optionsColumn: {
    gap: 4,
  },
  chip: {
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: 1,
  },
  chipText: {
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'center',
  },
  listChip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  count: {
    fontSize: 12,
  },
  rowsPanel: {
    marginTop: 4,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
    overflow: 'hidden',
  },
  sectionTitle: {
    paddingHorizontal: 10,
    paddingTop: 6,
    paddingBottom: 2,
    fontSize: 11.5,
    fontWeight: '700',
  },
  row: {
    paddingVertical: 5,
    paddingHorizontal: 10,
  },
  rowTitle: {
    fontSize: 13,
    fontWeight: '600',
  },
  rowDescription: {
    fontSize: 11.5,
  },
});
