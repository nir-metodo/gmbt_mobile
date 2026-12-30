import React, { useState } from 'react';
import { View, StyleSheet, Pressable, Alert } from 'react-native';
import { Text, Surface, ActivityIndicator } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../../stores/authStore';
import { useAppTheme } from '../../hooks/useAppTheme';
import { useRTL } from '../../hooks/useRTL';
import { useCustomersEnabled } from '../../hooks/useCustomersEnabled';
import { customersApi, customerActor } from '../../services/api/customers';
import { withAlpha } from '../../utils/formatters';
import { toast } from '../../utils/toast';

const CUSTOMER_COLOR = '#0D9488';

interface Props {
  /** What is being converted: a contact (identified by its phone) or a lead (identified by its id). */
  kind: 'contact' | 'lead';
  /** Contact phone number / lead id. */
  recordKey: string;
  /** Set when the record already belongs to a customer (`customerId` / `customerEntityName` on the record). */
  customerId?: string | null;
  customerName?: string | null;
  /** Called after a successful conversion so the parent can patch its own copy of the record. */
  onConverted?: (customer: { id: string; name: string }) => void;
}

/**
 * Contact / lead detail: "המר ללקוח" button, or - when the record already has a customer - a tappable link to it.
 * Renders nothing unless the Customers module is on (org toggle `enableCustomers` + `customers` permission).
 */
export function CustomerLinkCard({ kind, recordKey, customerId, customerName, onConverted }: Props) {
  const { t } = useTranslation();
  const router = useRouter();
  const theme = useAppTheme();
  const { flexDirection, textAlign } = useRTL();
  const enabled = useCustomersEnabled();
  const user = useAuthStore((s) => s.user);
  const organization = user?.organization ?? '';

  const [converting, setConverting] = useState(false);
  // After converting here, show the link immediately even if the parent still holds the old record.
  const [linked, setLinked] = useState<{ id: string; name: string } | null>(null);

  if (!enabled || !recordKey) return null;

  const link = linked ?? (customerId ? { id: customerId, name: customerName || '' } : null);

  const openCustomer = (id: string) =>
    router.push({ pathname: '/(tabs)/more/customers/[id]', params: { id } } as any);

  const convert = async () => {
    setConverting(true);
    try {
      const actor = customerActor(user);
      const res = kind === 'contact'
        ? await customersApi.convertContact(organization, recordKey, actor)
        : await customersApi.convertLead(organization, recordKey, actor);
      const next = { id: res.customerId, name: res.customer?.name || '' };
      setLinked(next);
      onConverted?.(next);
      if (res.created) {
        openCustomer(next.id);
      } else {
        // Matched / was already linked to an existing customer - say so instead of silently opening it.
        Alert.alert(t('customers.convertedExisting'), next.name, [
          { text: t('common.confirm'), onPress: () => openCustomer(next.id) },
        ]);
      }
    } catch (err: any) {
      toast(t('common.error'), err?.message || t('customers.convertFailed'));
    } finally {
      setConverting(false);
    }
  };

  const confirmConvert = () =>
    Alert.alert(
      t('customers.convertToCustomer'),
      kind === 'contact' ? t('customers.convertConfirmContact') : t('customers.convertConfirmLead'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('customers.convertToCustomer'), onPress: convert },
      ],
    );

  return (
    <Pressable
      onPress={link ? () => openCustomer(link.id) : confirmConvert}
      disabled={converting}
      style={styles.wrap}
    >
      <Surface style={[styles.card, { backgroundColor: theme.colors.surface }]} elevation={1}>
        <View style={[styles.row, { flexDirection }]}>
          <View style={[styles.icon, { backgroundColor: withAlpha(CUSTOMER_COLOR, 0.12) }]}>
            {converting ? (
              <ActivityIndicator size="small" color={CUSTOMER_COLOR} />
            ) : (
              <MaterialCommunityIcons name="account-star-outline" size={22} color={CUSTOMER_COLOR} />
            )}
          </View>
          <View style={{ flex: 1 }}>
            {link ? (
              <>
                <Text variant="labelMedium" style={{ color: theme.colors.onSurfaceVariant, textAlign }}>
                  {t('customers.customerLabel')}
                </Text>
                <Text variant="titleSmall" style={{ color: CUSTOMER_COLOR, fontWeight: '700', textAlign }} numberOfLines={1}>
                  {link.name || t('customers.customerLabel')}
                </Text>
              </>
            ) : (
              <Text variant="titleSmall" style={{ color: CUSTOMER_COLOR, fontWeight: '700', textAlign }}>
                {t('customers.convertToCustomer')}
              </Text>
            )}
          </View>
          <MaterialCommunityIcons
            name={textAlign === 'right' ? 'chevron-left' : 'chevron-right'}
            size={20}
            color={theme.colors.onSurfaceVariant}
            style={{ opacity: 0.5 }}
          />
        </View>
      </Surface>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: { marginHorizontal: 16, marginBottom: 12 },
  card: { padding: 12, borderRadius: 12 },
  row: { alignItems: 'center', gap: 12 },
  icon: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
});

export default CustomerLinkCard;
