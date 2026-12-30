import React, { useEffect, useState } from 'react';
import { View, StyleSheet, ScrollView, Alert, Pressable } from 'react-native';
import { Text, Portal, Modal, TextInput, Button } from 'react-native-paper';
import { useTranslation } from 'react-i18next';
import { useAppTheme } from '../../hooks/useAppTheme';
import { useRTL } from '../../hooks/useRTL';
import { useModalKeyboard } from '../../hooks/useModalKeyboard';
import { borderRadius } from '../../constants/theme';
import { withAlpha } from '../../utils/formatters';
import { DynamicFieldsSectionForm, getFieldLabel, getOrderedFields, type DynamicSection } from '../DynamicFieldsSection';
import {
  customersApi,
  customerActor,
  isCustomerDuplicateError,
  type Customer,
  type CustomerInput,
  type CustomerStatus,
  type CustomerType,
} from '../../services/api/customers';
import { toast } from '../../utils/toast';

export const CUSTOMER_COLOR = '#0D9488';

interface Props {
  visible: boolean;
  onDismiss: () => void;
  organization: string;
  user: any;
  /** Edit mode when set, create mode otherwise. */
  customer?: Customer | null;
  onSaved: (customer: Customer, mode: 'created' | 'updated') => void;
  /** Called when the user chooses to open the customer that matched the duplicate check. */
  onOpenExisting: (customerId: string) => void;
}

function Segment<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { key: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  const theme = useAppTheme();
  const { flexDirection } = useRTL();
  return (
    <View style={[styles.segment, { flexDirection }]}>
      {options.map((o) => {
        const active = o.key === value;
        return (
          <Pressable
            key={o.key}
            onPress={() => onChange(o.key)}
            style={[
              styles.segmentItem,
              active
                ? { backgroundColor: withAlpha(CUSTOMER_COLOR, 0.14), borderColor: CUSTOMER_COLOR }
                : { backgroundColor: theme.colors.surfaceVariant, borderColor: 'transparent' },
            ]}
          >
            <Text style={{ color: active ? CUSTOMER_COLOR : theme.colors.onSurfaceVariant, fontWeight: active ? '700' : '500' }}>
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const isBlank = (v: any) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

/** Custom-field values as stored: number fields as numbers, blank values dropped ("No" on a yes/no field is a value). */
function cleanCustomFields(sections: DynamicSection[], values: Record<string, any>): Record<string, any> {
  const numberKeys = new Set<string>();
  sections.forEach((s) => getOrderedFields(s).forEach(([k, f]) => { if (f.type === 'number') numberKeys.add(k); }));
  const out: Record<string, any> = {};
  Object.keys(values).sort().forEach((k) => {
    const v = values[k];
    if (isBlank(v)) return;
    out[k] = numberKeys.has(k) && Number.isFinite(Number(v)) ? Number(v) : v;
  });
  return out;
}

export function CustomerFormModal({ visible, onDismiss, organization, user, customer, onSaved, onOpenExisting }: Props) {
  const { t, i18n } = useTranslation();
  const theme = useAppTheme();
  const { textAlign, flexDirection, writingDirection } = useRTL();
  const lang = i18n.language === 'he' ? 'he' : 'en';
  const mk = useModalKeyboard(0.85);
  const isEdit = !!customer;

  const [name, setName] = useState('');
  const [type, setType] = useState<CustomerType>('company');
  const [status, setStatus] = useState<CustomerStatus>('active');
  const [taxId, setTaxId] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');
  const [notes, setNotes] = useState('');
  const [customFields, setCustomFields] = useState<Record<string, any>>({});
  const [sections, setSections] = useState<DynamicSection[]>([]);
  const [saving, setSaving] = useState(false);

  // The org's custom fields (defined on the web); a failure just means no extra fields are shown.
  useEffect(() => {
    if (!visible || !organization) return undefined;
    let alive = true;
    customersApi.getFormSections(organization).then((s) => { if (alive) setSections(s); }).catch(() => {});
    return () => { alive = false; };
  }, [visible, organization]);

  // Re-seed the form every time the sheet opens.
  useEffect(() => {
    if (!visible) return;
    setCustomFields({ ...(customer?.customFields || {}) });
    setName(customer?.name || '');
    setType(customer?.type === 'private' ? 'private' : 'company');
    setStatus(customer?.status === 'inactive' ? 'inactive' : 'active');
    setTaxId(customer?.taxId || '');
    setPhone(customer?.phone || '');
    setEmail(customer?.email || '');
    setAddress(customer?.address || '');
    setNotes(customer?.notes || '');
  }, [visible, customer]);

  const fieldLabel = (field: string) =>
    field === 'taxId'
      ? t('customers.duplicateFieldTaxId')
      : field === 'phone'
        ? t('customers.duplicateFieldPhone')
        : field === 'email'
          ? t('customers.duplicateFieldEmail')
          : field;

  const save = async (allowDuplicate = false) => {
    if (!name.trim()) {
      toast(t('common.error'), t('customers.nameRequired'));
      return;
    }
    if (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      toast(t('common.error'), t('common.invalidEmail', { defaultValue: 'כתובת אימייל לא תקינה' }));
      return;
    }
    for (const s of sections) {
      for (const [key, f] of getOrderedFields(s)) {
        if (f.required && f.showOnForm !== false && f.type !== 'boolean' && isBlank(customFields[key])) {
          toast(t('common.error'), t('customers.fieldRequired', { field: getFieldLabel(f, lang) || key }));
          return;
        }
      }
    }
    setSaving(true);
    try {
      const actor = customerActor(user);
      if (isEdit && customer) {
        // Only the fields that changed ('' clears a field); the duplicate check only runs for tax id / phone / email.
        const next: Record<string, any> = {
          name: name.trim(), type, status, taxId: taxId.trim(), phone: phone.trim(),
          email: email.trim(), address: address.trim(), notes: notes.trim(),
        };
        const before: Record<string, any> = {
          name: customer.name || '', type: customer.type === 'private' ? 'private' : 'company',
          status: customer.status === 'inactive' ? 'inactive' : 'active', taxId: customer.taxId || '',
          phone: customer.phone || '', email: customer.email || '', address: customer.address || '', notes: customer.notes || '',
        };
        const changed: CustomerInput = {};
        (Object.keys(next) as (keyof typeof next)[]).forEach((k) => {
          if (next[k] !== before[k]) (changed as any)[k] = next[k];
        });
        // The server merges custom fields by key, so a field the user emptied must be sent as '' to be cleared.
        const nextCustom = cleanCustomFields(sections, customFields);
        const prevCustom = cleanCustomFields(sections, customer.customFields || {});
        if (JSON.stringify(nextCustom) !== JSON.stringify(prevCustom)) {
          const cleared: Record<string, any> = {};
          Object.keys(prevCustom).forEach((k) => { if (!(k in nextCustom)) cleared[k] = ''; });
          changed.customFields = { ...cleared, ...nextCustom };
        }
        if (Object.keys(changed).length === 0) {
          onDismiss();
          return;
        }
        const updated = await customersApi.update(organization, customer.id, changed, actor, allowDuplicate);
        onSaved(updated, 'updated');
      } else {
        const payload: CustomerInput = { name: name.trim(), type };
        if (taxId.trim()) payload.taxId = taxId.trim();
        if (phone.trim()) payload.phone = phone.trim();
        if (email.trim()) payload.email = email.trim();
        if (address.trim()) payload.address = address.trim();
        if (notes.trim()) payload.notes = notes.trim();
        const nextCustom = cleanCustomFields(sections, customFields);
        if (Object.keys(nextCustom).length > 0) payload.customFields = nextCustom;
        const res = await customersApi.create(organization, payload, actor, allowDuplicate);
        onSaved(res.customer, 'created');
      }
    } catch (err: any) {
      if (isCustomerDuplicateError(err)) {
        Alert.alert(
          t('customers.duplicateTitle'),
          t('customers.duplicateMessage', { field: fieldLabel(err.duplicateField), name: err.customer?.name || '' }),
          [
            { text: t('common.cancel'), style: 'cancel' },
            { text: t('customers.saveAnyway'), onPress: () => save(true) },
            {
              text: t('customers.openExisting'),
              onPress: () => {
                onDismiss();
                onOpenExisting(err.customerId);
              },
            },
          ],
        );
      } else {
        toast(t('common.error'), err?.message || t('customers.saveFailed'));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Portal>
      <Modal
        visible={visible}
        onDismiss={onDismiss}
        contentContainerStyle={[styles.modal, { backgroundColor: theme.colors.surface }, mk.surface]}
      >
        <View style={mk.body}>
          <ScrollView keyboardShouldPersistTaps="handled">
            <Text variant="titleMedium" style={{ textAlign, marginBottom: 16, fontWeight: '700' }}>
              {isEdit ? t('customers.editCustomer') : t('customers.newCustomer')}
            </Text>

            <Segment<CustomerType>
              value={type}
              onChange={setType}
              options={[
                { key: 'company', label: t('customers.typeCompany') },
                { key: 'private', label: t('customers.typePrivate') },
              ]}
            />

            <TextInput label={t('customers.name')} value={name} onChangeText={setName} mode="outlined" style={styles.input} />
            <TextInput label={t('customers.taxId')} value={taxId} onChangeText={setTaxId} mode="outlined" keyboardType="number-pad" style={styles.input} />
            <TextInput label={t('customers.phone')} value={phone} onChangeText={setPhone} mode="outlined" keyboardType="phone-pad" style={styles.input} />
            <TextInput label={t('customers.email')} value={email} onChangeText={setEmail} mode="outlined" keyboardType="email-address" autoCapitalize="none" style={styles.input} />
            <TextInput label={t('customers.address')} value={address} onChangeText={setAddress} mode="outlined" style={styles.input} />

            {isEdit ? (
              <>
                <Text variant="labelMedium" style={{ textAlign, color: theme.colors.onSurfaceVariant, marginBottom: 6 }}>
                  {t('customers.status')}
                </Text>
                <Segment<CustomerStatus>
                  value={status}
                  onChange={setStatus}
                  options={[
                    { key: 'active', label: t('customers.statusActive') },
                    { key: 'inactive', label: t('customers.statusInactive') },
                  ]}
                />
              </>
            ) : null}

            <DynamicFieldsSectionForm
              sections={sections}
              values={customFields}
              onChange={(key, value) => setCustomFields((prev) => ({ ...prev, [key]: value }))}
              lang={lang}
              theme={theme}
              textAlign={textAlign}
              writingDirection={writingDirection}
              flexDirection={flexDirection}
              markRequired
            />

            <TextInput label={t('customers.notes')} value={notes} onChangeText={setNotes} mode="outlined" multiline numberOfLines={3} style={styles.input} />

            <View style={[styles.actions, { flexDirection }]}>
              <Button mode="outlined" onPress={onDismiss} style={{ flex: 1 }} disabled={saving}>
                {t('common.cancel')}
              </Button>
              <Button mode="contained" onPress={() => save(false)} loading={saving} disabled={saving} style={{ flex: 1 }} buttonColor={CUSTOMER_COLOR}>
                {t('common.save')}
              </Button>
            </View>
          </ScrollView>
        </View>
      </Modal>
    </Portal>
  );
}

const styles = StyleSheet.create({
  modal: { margin: 24, padding: 24, borderRadius: borderRadius.lg, maxHeight: '85%' },
  input: { marginBottom: 12 },
  actions: { marginTop: 12, gap: 8 },
  segment: { gap: 8, marginBottom: 12 },
  segmentItem: {
    flex: 1,
    height: 40,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

export default CustomerFormModal;
