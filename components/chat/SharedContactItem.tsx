import React, { useCallback, useEffect, useState } from 'react';
import { View, StyleSheet, Pressable, ActivityIndicator, Linking } from 'react-native';
import { Text } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { contactsApi } from '../../services/api/contacts';
import { useContactStore } from '../../stores/contactStore';
import { useAuthStore } from '../../stores/authStore';
import { cleanPhoneNumber } from '../../utils/phoneNumber';
import type { Contact } from '../../types';
import { toast } from '../../utils/toast';

const last9 = (s: string) => (s || '').replace(/\D/g, '').slice(-9);

// Session cache: "is this number already one of my contacts?" (org|last9 -> contact or null).
// Chat rows are recycled while scrolling, so without it every re-mount would hit the server again.
const lookupCache = new Map<string, Contact | null>();

type Status = 'checking' | 'missing' | 'adding' | 'exists' | 'added';

interface Props {
  contact: any; // WhatsApp "contacts" message entry: { name, phones[] }
  organization?: string;
  textColor: string;
  subColor: string;
  primaryColor: string;
  avatarBg: string;
  avatarFg: string;
}

/**
 * One shared-contact card inside a chat bubble — like WhatsApp: the card, plus an "Add to contacts"
 * action (or "Open contact" when the number is already saved).
 */
export function SharedContactItem({ contact, organization, textColor, subColor, primaryColor, avatarBg, avatarFg }: Props) {
  const { t } = useTranslation();
  const router = useRouter();

  const name: string =
    contact?.name?.formatted_name ||
    `${contact?.name?.first_name || ''} ${contact?.name?.last_name || ''}`.trim() ||
    '';
  const firstPhone = contact?.phones?.[0];
  const phone: string = firstPhone?.phone || firstPhone?.wa_id || '';
  // Stored the same way the Contacts screen does: full international number, no "+".
  const normalized = cleanPhoneNumber(firstPhone?.wa_id || phone);
  const key = last9(normalized);
  const cacheKey = `${organization || ''}|${key}`;

  const [saved, setSaved] = useState<Contact | null | undefined>(() =>
    lookupCache.has(cacheKey) ? lookupCache.get(cacheKey) : undefined,
  );
  const [adding, setAdding] = useState(false);
  const [justAdded, setJustAdded] = useState(false);

  useEffect(() => {
    if (!organization || key.length < 7) { setSaved(null); return undefined; }
    if (lookupCache.has(cacheKey)) { setSaved(lookupCache.get(cacheKey)); return undefined; }
    let off = false;
    (async () => {
      try {
        const list = await contactsApi.search(organization, key, 5);
        const hit = (list || []).find((c) => last9(c.phoneNumber || c.id) === key) || null;
        lookupCache.set(cacheKey, hit);
        if (!off) setSaved(hit);
      } catch {
        if (!off) setSaved(undefined); // unknown - show nothing rather than a wrong button
      }
    })();
    return () => { off = true; };
  }, [organization, key, cacheKey]);

  const status: Status =
    adding ? 'adding' : saved === undefined ? 'checking' : saved ? (justAdded ? 'added' : 'exists') : 'missing';

  const openContact = useCallback(() => {
    const id = saved?.id || saved?.phoneNumber || normalized;
    router.push({ pathname: '/(tabs)/chats/contact/[id]', params: { id } } as any);
  }, [router, saved, normalized]);

  const addContact = useCallback(async () => {
    if (!organization || !normalized || adding) return;
    setAdding(true);
    try {
      const user = useAuthStore.getState().user as any;
      const userId = user?.userId || user?.uID || '';
      const userName = user?.fullname || user?.name || 'Gambot';
      const created = await useContactStore.getState().createContact(
        organization,
        { name: name || normalized, phoneNumber: normalized, id: normalized } as Partial<Contact>,
        userId,
        userName,
      );
      lookupCache.set(cacheKey, created);
      setSaved(created);
      setJustAdded(true);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    } catch {
      toast(t('common.error'), t('chats.addContactFailed', 'הוספת איש הקשר נכשלה'));
    } finally {
      setAdding(false);
    }
  }, [organization, normalized, adding, name, cacheKey, t]);

  const call = () => { if (phone) Linking.openURL(`tel:${phone}`).catch(() => {}); };

  return (
    <View>
      <Pressable onPress={call} style={styles.item}>
        <View style={[styles.avatar, { backgroundColor: avatarBg }]}>
          <MaterialCommunityIcons name="account" size={22} color={avatarFg} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[styles.name, { color: textColor }]} numberOfLines={1}>{name || t('chats.contact', 'איש קשר')}</Text>
          {phone ? <Text style={[styles.phone, { color: subColor }]}>{phone}</Text> : null}
        </View>
      </Pressable>

      {!!normalized && status !== 'checking' && (
        <Pressable
          onPress={status === 'missing' ? addContact : status === 'adding' ? undefined : openContact}
          disabled={status === 'adding'}
          style={styles.action}
        >
          {status === 'adding' ? (
            <ActivityIndicator size="small" color={primaryColor} />
          ) : (
            <MaterialCommunityIcons
              name={status === 'missing' ? 'account-plus-outline' : status === 'added' ? 'check-circle-outline' : 'card-account-details-outline'}
              size={18}
              color={primaryColor}
            />
          )}
          <Text style={[styles.actionText, { color: primaryColor }]}>
            {status === 'missing' || status === 'adding'
              ? t('chats.addToContacts', 'הוסף לאנשי קשר')
              : status === 'added'
                ? t('chats.contactAdded', 'נוסף לאנשי קשר')
                : t('chats.openContact', 'פתח איש קשר')}
          </Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  item: { flexDirection: 'row', alignItems: 'center', padding: 10, gap: 10 },
  avatar: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  name: { fontSize: 14, fontWeight: '600' },
  phone: { fontSize: 12, marginTop: 1 },
  action: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    paddingVertical: 9, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: 'rgba(128,128,128,0.3)',
  },
  actionText: { fontSize: 13, fontWeight: '600' },
});
