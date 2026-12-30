import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { ActivityIndicator, Button, Text, TextInput } from 'react-native-paper';
import type { MD3Theme } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { phoneCallsApi, type CallLink } from '../../services/api/phoneCalls';
import { useAuthStore } from '../../stores/authStore';
import { RecordingPlayer } from './RecordingPlayer';
import AddTaskSheet from '../AddTaskSheet';
import type { PhoneCall } from '../../types';
import { dyn } from '../../utils/dynColor';
import { rtlStart } from '../../hooks/useRowDirection';

const BRAND_COLOR = '#2e6155';

interface Props {
  call: PhoneCall;
  org: string;
  isRTL: boolean;
  t: (key: string, fallback?: string) => string;
  themeColors: MD3Theme['colors'];
  /** The contact card already IS the contact - no "open contact" button there. */
  hideContactLink?: boolean;
}

// What each AI action looks like in the "performed by AI" list (type = ExtractedAction.Type / the system's own entries).
const ACTION_ICONS: Record<string, string> = {
  update_lead_stage: 'swap-horizontal',
  update_lead_notes: 'note-text-outline',
  create_lead: 'account-plus-outline',
  update_contact: 'account-edit-outline',
  follow_up_task: 'clipboard-check-outline',
  schedule_meeting: 'calendar-check-outline',
  send_message: 'whatsapp',
  send_media: 'whatsapp',
};
const LINK_META: Record<CallLink['type'], { icon: string; key: string; fallback: string }> = {
  contact: { icon: 'account-outline', key: 'phoneCalls.linkContact', fallback: 'איש קשר' },
  lead: { icon: 'target', key: 'phoneCalls.linkLead', fallback: 'ליד' },
  case: { icon: 'lifebuoy', key: 'phoneCalls.linkCase', fallback: 'פנייה' },
  order: { icon: 'package-variant-closed', key: 'phoneCalls.linkOrder', fallback: 'הזמנה' },
};

/**
 * Everything about one call, in one place (the calls list, the contact card): the contact / lead it belongs to (one tap to open),
 * the recording player, the AI summary (with a "summarize with AI" button when there is a recording but no summary yet),
 * the agent's editable notes, the transcript, the AI's action items and everything the AI already did (stage moved, task created
 * and for whom, notes, meeting...), plus "add task". Same record as the web call page.
 */
export default function CallDetailPanel({ call, org, isRTL, t, themeColors, hideContactLink }: Props) {
  const user = useAuthStore((s) => s.user);
  const router = useRouter();
  const [showFullTranscript, setShowFullTranscript] = useState(false);
  const [info, setInfo] = useState<any | null>(null);
  const [notesDraft, setNotesDraft] = useState('');
  const [notesState, setNotesState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [summarizing, setSummarizing] = useState(false);
  const [summaryError, setSummaryError] = useState(false);
  const [taskOpen, setTaskOpen] = useState(false);
  const [sendingIdx, setSendingIdx] = useState<number | null>(null);
  const [sendFailed, setSendFailed] = useState(false);
  const callKey = call.callId || call.id;
  const isPbx = call.source === 'pbx';

  useEffect(() => {
    if (!isPbx || !callKey) return undefined;
    let cancelled = false;
    phoneCallsApi.getCallSummary(org, callKey).then((data) => {
      if (cancelled || !data) return;
      setInfo(data);
      setNotesDraft(data.documentation?.notes || '');
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [isPbx, callKey, org]);

  // The records this call belongs to. Office-number calls: from the server (contact by the customer's number + the lead / case / order it was
  // dialed from). Calls logged from the phone's own dialer carry their ids themselves.
  const [links, setLinks] = useState<CallLink[]>([]);
  useEffect(() => {
    if (!isPbx || !callKey) return undefined;
    let cancelled = false;
    phoneCallsApi.getCallLinks(org, call.phoneNumber, callKey).then((l) => { if (!cancelled) setLinks(l); }).catch(() => {});
    return () => { cancelled = true; };
  }, [isPbx, callKey, org, call.phoneNumber]);
  const ownLinks: CallLink[] = [];
  if (!isPbx) {
    const rel = call.relatedTo;
    const contactId = call.contactId || (rel?.type === 'contact' ? rel.entityId : undefined);
    const leadId = call.leadId || (rel?.type === 'lead' ? rel.entityId : undefined);
    if (contactId) ownLinks.push({ type: 'contact', id: contactId, name: call.contactName });
    if (leadId) ownLinks.push({ type: 'lead', id: leadId, name: rel?.type === 'lead' ? rel.entityName : undefined });
  }
  const shownLinks = (isPbx ? links : ownLinks).filter((l) => LINK_META[l.type] && !(hideContactLink && l.type === 'contact'));
  const openLink = useCallback((l: CallLink) => {
    if (l.type === 'contact') router.push({ pathname: '/(tabs)/contacts/[id]', params: { id: l.id } });
    else if (l.type === 'lead') router.push({ pathname: '/(tabs)/leads/[id]', params: { id: l.id } });
    else if (l.type === 'case') router.push({ pathname: '/(tabs)/more/cases/[id]', params: { id: l.id } });
    else if (l.type === 'order') router.push({ pathname: '/(tabs)/more/orders/[id]', params: { id: l.id } });
  }, [router]);

  const saveNotes = useCallback(async () => {
    setNotesState('saving');
    try {
      const doc = info?.documentation || {};
      const res = await phoneCallsApi.saveCallNotes(org, callKey, { notes: notesDraft, disposition: doc.disposition, tags: doc.tags }, call.phoneNumber);
      if (!res.success) throw new Error(res.error || 'save failed');
      setInfo((prev: any) => ({ ...(prev || {}), documentation: { ...(prev?.documentation || {}), notes: notesDraft } }));
      setNotesState('saved');
    } catch {
      setNotesState('error');
    }
  }, [org, callKey, notesDraft, info, call.phoneNumber]);

  const summarize = useCallback(async () => {
    if (!call.recordingUrl) return;
    setSummarizing(true);
    setSummaryError(false);
    try {
      const r = await phoneCallsApi.generateCallSummary(org, callKey, call.recordingUrl, call.phoneNumber);
      if (!r?.Success) throw new Error('no summary');
      setInfo((prev: any) => ({
        ...(prev || {}),
        summary: r.Summary,
        transcription: r.Transcription,
        extractedActions: (r.Actions || []).map((a: any) => ({
          type: a.Type ?? a.type, description: a.Description ?? a.description, fields: a.Fields ?? a.fields ?? {},
          status: a.Status ?? a.status, result: a.Result ?? a.result,
        })),
      }));
    } catch {
      setSummaryError(true);
    } finally {
      setSummarizing(false);
    }
  }, [org, callKey, call.recordingUrl, call.phoneNumber]);

  const summaryText: string | undefined = info?.summary || call.aiSummary;
  const transcriptText: string | undefined = info?.transcription || call.transcription;
  // "Required actions" = detected but not done yet; "performed by AI" = executed ones + what the system did for the call itself.
  const allActions: any[] = (info?.extractedActions || []).map((a: any, i: number) => ({ ...a, _i: i }));
  // already_done = the team did it during / right after the call, so the AI did not repeat it (listed with the done ones; its result text says so).
  const isDoneStatus = (s: string) => s === 'executed' || s === 'already_done';
  const pendingActions = allActions.filter((a) => a?.description && !isDoneStatus(a.status));
  const doneActions: any[] = [
    ...allActions.filter((a) => a?.description && isDoneStatus(a.status)),
    ...(Array.isArray(info?.performedActions) ? info.performedActions : []),
  ];
  const legacyItems: string[] = call.aiActionItems || [];
  const actionText = (a: any): string => a?.fields?.text || a?.fields?.message || a?.fields?.body || '';
  // A send_message carries a ready text; a send_media names one of the Gambot AI agent's media items (video / image / document).
  const actionMedia = (a: any): string => (a?.type === 'send_media' ? a?.fields?.mediaName || a?.fields?.media || a?.fields?.name || '' : '');

  const sendNow = useCallback(async (a: any) => {
    const text = actionText(a);
    const mediaName = actionMedia(a);
    if (!text && !mediaName) return;
    setSendingIdx(a._i);
    try {
      const r = await phoneCallsApi.sendCallSummaryMessage(org, {
        callId: callKey, contactPhone: call.phoneNumber, text, mediaName, actionIndex: a._i,
        userName: (user as any)?.fullname || (user as any)?.userName || (user as any)?.name || '',
      });
      setInfo((prev: any) => ({
        ...(prev || {}),
        extractedActions: (prev?.extractedActions || []).map((x: any, i: number) =>
          i === a._i ? { ...x, status: r?.Status || (r?.Success ? 'executed' : 'failed'), result: r?.Result || '' } : x),
      }));
    } catch {
      setSendFailed(true);
    } finally {
      setSendingIdx(null);
    }
  }, [org, callKey, call.phoneNumber, user]);
  const savedNotes: string = info?.documentation?.notes || '';
  const align = isRTL ? 'right' : 'left';
  // Summary / transcript body text: right-to-left when the app is Hebrew (or the text itself is Hebrew). The app runs native RTL, where React Native
  // flips an explicit textAlign 'right'/'left' back to the opposite edge on iOS, so the direction is set with writingDirection and the alignment
  // left to 'auto', which follows it (a plain 'right' made the Hebrew text start at the left).
  const bodyDir = (s?: string) => ({
    textAlign: 'auto' as const,
    writingDirection: (isRTL || /[\u0590-\u05FF]/.test(s || '') ? 'rtl' : 'ltr') as 'rtl' | 'ltr',
  });
  const who = call.contactName || call.phoneNumber;

  return (
    <View>
      {shownLinks.length > 0 ? (
        <View style={styles.linksRow}>
          {shownLinks.map((l) => {
            const meta = LINK_META[l.type];
            const label = t(meta.key, meta.fallback) + (l.name ? `: ${l.name}` : '');
            return (
              <Button
                key={`${l.type}-${l.id}`}
                mode="contained-tonal"
                compact
                icon={meta.icon}
                style={styles.linkBtn}
                labelStyle={{ fontSize: 12 }}
                onPress={() => openLink(l)}
              >
                {label}
              </Button>
            );
          })}
        </View>
      ) : null}

      {call.recordingUrl ? <RecordingPlayer uri={call.recordingUrl} durationSec={call.duration} /> : null}

      {summaryText ? (
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <MaterialCommunityIcons name="brain" size={16} color="#7B2D8E" />
            <Text variant="labelMedium" style={{ color: '#7B2D8E', marginHorizontal: 6 }}>{t('phoneCalls.aiSummary')}</Text>
          </View>
          <Text variant="bodySmall" style={{ color: themeColors.onSurfaceVariant, marginTop: 4, ...bodyDir(summaryText) }}>{summaryText}</Text>
        </View>
      ) : call.recordingUrl && isPbx ? (
        <View style={styles.section}>
          <Button
            mode="contained-tonal"
            compact
            icon="brain"
            loading={summarizing}
            disabled={summarizing}
            onPress={summarize}
          >
            {t('phoneCalls.summarizeWithAi', 'סכם שיחה עם AI')}
          </Button>
          {summarizing ? <ActivityIndicator size="small" style={{ marginTop: 6 }} /> : null}
          {summaryError ? (
            <Text variant="labelSmall" style={{ color: '#E63946', marginTop: 6, textAlign: align }}>
              {t('phoneCalls.summarizeFailed', 'לא הצלחנו לסכם את השיחה (ייתכן שהיא קצרה מדי)')}
            </Text>
          ) : null}
        </View>
      ) : null}

      {isPbx ? (
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <MaterialCommunityIcons name="note-edit-outline" size={16} color={BRAND_COLOR} />
            <Text variant="labelMedium" style={{ color: BRAND_COLOR, marginHorizontal: 6 }}>{t('phoneCalls.agentNotes')}</Text>
          </View>
          <TextInput
            mode="outlined"
            multiline
            dense
            value={notesDraft}
            onChangeText={(v) => { setNotesDraft(v); setNotesState('idle'); }}
            placeholder={t('phoneCalls.notesPlaceholder')}
            style={{ marginTop: 6, minHeight: 64, backgroundColor: themeColors.surface }}
            outlineColor={BRAND_COLOR + '40'}
            activeOutlineColor={BRAND_COLOR}
            textAlign={align}
          />
          <View style={[styles.sectionHeader, { marginTop: 6 }]}>
            <Button
              mode="contained"
              compact
              buttonColor={BRAND_COLOR}
              loading={notesState === 'saving'}
              disabled={notesState === 'saving' || notesDraft === savedNotes}
              onPress={saveNotes}
            >
              {t('common.save')}
            </Button>
            {notesState === 'saved' ? (
              <Text variant="labelSmall" style={{ color: '#2A9D8F', marginHorizontal: 8 }}>{t('phoneCalls.noteSaved')}</Text>
            ) : null}
            {notesState === 'error' ? (
              <Text variant="labelSmall" style={{ color: '#E63946', marginHorizontal: 8 }}>{t('phoneCalls.noteSaveFailed')}</Text>
            ) : null}
          </View>
        </View>
      ) : null}

      {transcriptText ? (
        <View style={styles.section}>
          <Pressable onPress={() => setShowFullTranscript(!showFullTranscript)} style={styles.sectionHeader}>
            <MaterialCommunityIcons name="text-box-outline" size={16} color={BRAND_COLOR} />
            <Text variant="labelMedium" style={{ color: BRAND_COLOR, marginHorizontal: 6, flex: 1, textAlign: align }}>{t('phoneCalls.transcription')}</Text>
            <MaterialCommunityIcons name={showFullTranscript ? 'chevron-up' : 'chevron-down'} size={16} color={BRAND_COLOR} />
          </Pressable>
          <Text
            variant="bodySmall"
            numberOfLines={showFullTranscript ? undefined : 3}
            style={{
              color: themeColors.onSurfaceVariant, marginTop: 4,
              ...bodyDir(transcriptText),
            }}
          >
            {transcriptText}
          </Text>
        </View>
      ) : null}

      {(pendingActions.length > 0 || legacyItems.length > 0) && (
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <MaterialCommunityIcons name="clipboard-check-outline" size={16} color="#FF6B35" />
            <Text variant="labelMedium" style={{ color: '#FF6B35', marginHorizontal: 6 }}>{t('phoneCalls.actionItems')}</Text>
          </View>
          {pendingActions.map((a: any) => {
            const text = a.type === 'send_message' ? actionText(a) : '';
            const media = actionMedia(a);
            return (
              <View key={`p${a._i}`} style={{ marginTop: 6 }}>
                <View style={styles.actionItem}>
                  <Text variant="bodySmall" style={{ color: themeColors.onSurfaceVariant }}>•</Text>
                  <Text variant="bodySmall" style={{ color: themeColors.onSurfaceVariant, flex: 1, marginHorizontal: 6, ...bodyDir(a.description) }}>{a.description}</Text>
                </View>
                {a.result ? (
                  <Text variant="labelSmall" style={{ color: themeColors.onSurfaceVariant, opacity: 0.8, marginHorizontal: 14, marginTop: 2, ...bodyDir(a.result) }}>{a.result}</Text>
                ) : null}
                {text || media ? (
                  <>
                    {media ? (
                      <Text variant="labelSmall" style={{ color: themeColors.onSurfaceVariant, marginHorizontal: 14, marginTop: 2, ...bodyDir(media) }}>{'🎬 ' + media}</Text>
                    ) : null}
                    {text ? (
                      <Text variant="labelSmall" style={{ color: themeColors.onSurfaceVariant, marginHorizontal: 14, marginTop: 2, ...bodyDir(text) }}>{text}</Text>
                    ) : null}
                    <Button
                      mode="contained"
                      compact
                      icon="whatsapp"
                      buttonColor="#25D366"
                      style={{ alignSelf: rtlStart(isRTL), marginTop: 6, marginHorizontal: 14 }}
                      loading={sendingIdx === a._i}
                      disabled={sendingIdx !== null}
                      onPress={() => sendNow(a)}
                    >
                      {t('phoneCalls.sendWhatsAppNow', 'שלח עכשיו בוואטסאפ')}
                    </Button>
                  </>
                ) : null}
              </View>
            );
          })}
          {legacyItems.map((item: string, idx: number) => (
            <View key={`l${idx}`} style={styles.actionItem}>
              <Text variant="bodySmall" style={{ color: themeColors.onSurfaceVariant }}>•</Text>
              <Text variant="bodySmall" style={{ color: themeColors.onSurfaceVariant, flex: 1, marginHorizontal: 6, ...bodyDir(item) }}>{item}</Text>
            </View>
          ))}
          {sendFailed ? (
            <Text variant="labelSmall" style={{ color: '#E63946', marginTop: 6, textAlign: align }}>{t('phoneCalls.sendFailed', 'השליחה נכשלה')}</Text>
          ) : null}
        </View>
      )}

      {doneActions.length > 0 && (
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <MaterialCommunityIcons name="robot-outline" size={16} color="#7B2D8E" />
            <Text variant="labelMedium" style={{ color: '#7B2D8E', marginHorizontal: 6 }}>{t('phoneCalls.performedByAi', 'פעולות שבוצעו על ידי AI')}</Text>
          </View>
          {doneActions.map((a: any, idx: number) => (
            <View key={`d${idx}`} style={styles.actionItem}>
              <MaterialCommunityIcons name={(ACTION_ICONS[a.type] || 'check-circle-outline') as any} size={16} color="#2A9D8F" style={{ marginTop: 1 }} />
              <View style={{ flex: 1, marginHorizontal: 6 }}>
                <Text variant="bodySmall" style={{ color: themeColors.onSurface, fontWeight: '600', ...bodyDir(a.description) }}>{a.description}</Text>
                {a.result ? (
                  <Text variant="bodySmall" style={{ color: themeColors.onSurfaceVariant, ...bodyDir(a.result) }}>{a.result}</Text>
                ) : null}
              </View>
            </View>
          ))}
        </View>
      )}

      <Button mode="contained-tonal" compact icon="clipboard-plus-outline" style={styles.taskBtn} onPress={() => setTaskOpen(true)}>
        {t('tasks.addTask', 'הוסף משימה')}
      </Button>

      <AddTaskSheet
        visible={taskOpen}
        onDismiss={() => setTaskOpen(false)}
        organization={org}
        user={user}
        relatedTo={call.contactId ? { type: 'contact', entityId: call.contactId, entityName: call.contactName } : undefined}
        defaultTitle={`${t('phoneCalls.followUp')} - ${who}`}
        relatedPhone={call.phoneNumber}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  section: { marginTop: 10, padding: 10, get backgroundColor() { return dyn('bg', '#F8F9FA'); }, borderRadius: 10 },
  sectionHeader: { flexDirection: 'row', alignItems: 'center' },
  actionItem: { flexDirection: 'row', marginTop: 4, alignItems: 'flex-start' },
  taskBtn: { alignSelf: 'flex-start', marginTop: 10, borderRadius: 20 },
  linksRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 4 },
  linkBtn: { borderRadius: 20 },
});
