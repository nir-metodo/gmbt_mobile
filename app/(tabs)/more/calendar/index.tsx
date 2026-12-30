import React, { useState, useCallback, useEffect, useMemo } from 'react';
import { View, StyleSheet, ScrollView, Alert, Pressable, Platform, RefreshControl } from 'react-native';
import { Text, TextInput, FAB, Card, IconButton, Button, Chip, Menu, Portal, Modal, ActivityIndicator, Divider, Switch } from 'react-native-paper';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import * as Calendar from 'expo-calendar';
import GambotDateTimePicker from '../../../../components/GambotDateTimePicker';
import { useAuthStore } from '../../../../stores/authStore';
import { calendarApi, CalendarEvent, CalendarInfo, CalendarSettings, Connection, OUTCOME_META, isAwaitingOutcome } from '../../../../services/api/calendar';
import EventOutcomeSection from '../../../../components/calendar/EventOutcomeSection';
import { usersApi } from '../../../../services/api/users';
import { tasksApi } from '../../../../services/api/tasks';
import AddTaskSheet from '../../../../components/AddTaskSheet';
import type { OrgUser } from '../../../../types';
import { useAppTheme } from '../../../../hooks/useAppTheme';
import { rtlRow } from '../../../../hooks/useRowDirection';
import { toast } from '../../../../utils/toast';
import { dyn } from '../../../../utils/dynColor';

const BRAND_COLOR = '#2e6155';

// Per-event colors (mirrors the web calendar). 'auto' inherits the calendar's own color.
const COLOR_OPTIONS: { id: string; dot: string }[] = [
  { id: 'green', dot: '#10b981' },
  { id: 'blue', dot: '#3b82f6' },
  { id: 'purple', dot: '#8b5cf6' },
  { id: 'red', dot: '#ef4444' },
  { id: 'yellow', dot: '#f59e0b' },
  { id: 'pink', dot: '#ec4899' },
  { id: 'teal', dot: '#14b8a6' },
  { id: 'orange', dot: '#f97316' },
];

// Event status (mirrors the web calendar). Cancelled events render struck-through + dimmed.
const STATUS_KEYS = ['confirmed', 'tentative', 'cancelled'] as const;
type StatusKey = (typeof STATUS_KEYS)[number];
const statusLabel = (key: string, he: boolean) =>
  (({
    confirmed: he ? 'מאושר' : 'Confirmed',
    tentative: he ? 'טנטטיבי' : 'Tentative',
    cancelled: he ? 'בוטל' : 'Cancelled',
  } as Record<string, string>)[key] || key);

const RECURRENCE_KEYS = ['none', 'daily', 'weekly', 'monthly', 'yearly'] as const;
type RecurrenceKey = (typeof RECURRENCE_KEYS)[number];
const recurrenceLabel = (key: string, he: boolean) =>
  (({
    none: he ? 'ללא חזרה' : 'Does not repeat',
    daily: he ? 'מדי יום' : 'Daily',
    weekly: he ? 'מדי שבוע' : 'Weekly',
    monthly: he ? 'מדי חודש' : 'Monthly',
    yearly: he ? 'מדי שנה' : 'Yearly',
  } as Record<string, string>)[key] || key);

// Format a Date as 'yyyy-MM-dd' using its LOCAL components. Do NOT use toISOString(), which
// converts to UTC — in +offset timezones (e.g. Israel UTC+3) local midnight on the 21st becomes
// "...20T21:00Z", so the string would be the 20th. That off-by-one shifted the "today" highlight,
// event dots, and the selected-day lookup onto the wrong day (matching the web app's helper).
function toLocalDateStr(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

// Parse a 'yyyy-MM-dd' (or ISO) string into a local Date at midnight.
function parseLocalDate(str?: string | null): Date | null {
  if (!str) return null;
  const parts = String(str).split('T')[0].split('-').map(Number);
  if (parts.length < 3 || !parts[0]) return null;
  return new Date(parts[0], parts[1] - 1, parts[2]);
}

// Expand recurring events into concrete occurrences within [rangeStart, rangeEnd].
// Non-recurring events pass through unchanged. Occurrences carry _recurringInstance/_originalId
// so edits are routed back to the underlying series.
function expandEvents(events: CalendarEvent[], rangeStart: Date, rangeEnd: Date): CalendarEvent[] {
  const out: CalendarEvent[] = [];
  const MAX = 400;
  for (const ev of events) {
    const rec = ev.recurrence || 'none';
    const startStr = (ev.startDate || '').split('T')[0];
    const start = parseLocalDate(startStr);
    if (rec === 'none' || !rec || !start) { out.push(ev); continue; }

    const endStr = (ev.endDate || startStr).split('T')[0];
    const end = parseLocalDate(endStr) || start;
    const durationDays = Math.max(0, Math.round((end.getTime() - start.getTime()) / 86400000));
    const until = parseLocalDate((ev.recurrenceUntil || '').split('T')[0]);

    const occ = new Date(start);
    let count = 0;
    while (occ <= rangeEnd && count < MAX) {
      if (until && occ > until) break;
      const occEnd = new Date(occ); occEnd.setDate(occEnd.getDate() + durationDays);
      if (occEnd >= rangeStart) {
        if (toLocalDateStr(occ) === startStr) {
          out.push(ev);
        } else {
          out.push({ ...ev, startDate: toLocalDateStr(occ), endDate: toLocalDateStr(occEnd), _recurringInstance: true, _originalId: ev.id } as any);
        }
      }
      if (rec === 'daily') occ.setDate(occ.getDate() + 1);
      else if (rec === 'weekly') occ.setDate(occ.getDate() + 7);
      else if (rec === 'monthly') occ.setMonth(occ.getMonth() + 1);
      else if (rec === 'yearly') occ.setFullYear(occ.getFullYear() + 1);
      else break;
      count++;
    }
  }
  return out;
}

function formatTime(time: string): string {
  if (!time) return '';
  return time;
}

// Add `minutes` to an 'HH:mm' string, clamping to the same day (23:59 max). Used to derive the
// default end time from the start time + the org's default event duration.
function addMinutesToTime(time: string, minutes: number): string {
  const [h, m] = (time || '09:00').split(':').map(Number);
  const total = Math.min((h || 0) * 60 + (m || 0) + (minutes || 60), 23 * 60 + 59);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function formatDisplayDate(dateStr: string): string {
  if (!dateStr) return '';
  const parts = dateStr.split('-');
  if (parts.length !== 3) return dateStr;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

export default function CalendarScreen() {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const theme = useAppTheme();
  const { user } = useAuthStore();
  const isRTL = i18n.language === 'he';
  const textAlign = isRTL ? 'right' as const : 'left' as const;
  const isDark = theme.dark;

  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [calendars, setCalendars] = useState<CalendarInfo[]>([]);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [orgUsers, setOrgUsers] = useState<OrgUser[]>([]);
  // Tasks shown on the calendar as read-only entries (due date). Never stored as events.
  const [tasks, setTasks] = useState<any[]>([]);
  const [showTasks, setShowTasks] = useState(true);
  const [taskSheetVisible, setTaskSheetVisible] = useState(false);
  const [fabOpen, setFabOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Org/user calendar preferences (default view/duration/calendar + reminder defaults).
  const [calPrefs, setCalPrefs] = useState<CalendarSettings>({ defaultView: '', defaultDuration: 60, defaultCalendarId: '', notifyBeforeEvent: true, notifyBeforeMinutes: 15, defaultAssignSelf: true });
  // Apply the preferred default view only once, so it never fights the user's later navigation.
  const appliedDefaultView = React.useRef(false);

  // View mode: month grid, week strip (+ the selected day's agenda), or the agenda-style list.
  const [viewMode, setViewMode] = useState<'month' | 'week' | 'list'>('month');
  // Quick-create deep link (More → "+" → New event passes ?create=<timestamp>).
  const { create: createParam } = useLocalSearchParams<{ create?: string }>();
  const handledCreateParam = React.useRef<string | null>(null);
  // Month the grid is showing + the day the user tapped (drives the day-agenda below the grid).
  const [monthCursor, setMonthCursor] = useState(() => { const d = new Date(); d.setDate(1); return d; });
  const [selectedDay, setSelectedDay] = useState<string>(() => toLocalDateStr(new Date()));
  // Measured width of the month grid. Day cells get a whole-pixel width (floor(width / 7)) instead of
  // a "14.2857%" string: on some devices (screen width / pixel density) 7 percentage cells add up to
  // slightly MORE than the row, so the 7th cell wrapped and every week became 6 days long.
  const [gridWidth, setGridWidth] = useState(0);
  const dayCellWidth = gridWidth > 0 ? Math.floor((gridWidth - 12) / 7) : undefined;

  // Filter
  const [dateFilter, setDateFilter] = useState<'upcoming' | 'today' | 'week' | 'all'>('upcoming');
  // Filter the calendar down to a single external (Google/Microsoft) source calendar. Only surfaced
  // when at least one external calendar actually has synced events.
  const [externalCalFilter, setExternalCalFilter] = useState<string>('all');

  // Calendar event visibility mirrors the web app: admins see every event in the org, while
  // regular users only get their own events + events on shared calendars (enforced server-side
  // by GetCalendarEvents when a userId is passed). Passing undefined = "see all".
  const isAdmin = useMemo(() => {
    const role = ((user as any)?.SecurityRole || (user as any)?.securityRole || '').toLowerCase();
    const email = ((user as any)?.email || (user as any)?.Email || '').toLowerCase();
    return role === 'admin' || role === 'system admin' || email === 'info@gambot.co.il';
  }, [user]);

  // Modal state
  const [modalVisible, setModalVisible] = useState(false);
  const [editingEvent, setEditingEvent] = useState<CalendarEvent | null>(null);
  const [saving, setSaving] = useState(false);

  // Form fields
  const [formTitle, setFormTitle] = useState('');
  const [formDescription, setFormDescription] = useState('');
  const [formLocation, setFormLocation] = useState('');
  const [formStartDate, setFormStartDate] = useState(new Date());
  const [formEndDate, setFormEndDate] = useState(new Date());
  const [formStartTime, setFormStartTime] = useState('09:00');
  const [formEndTime, setFormEndTime] = useState('10:00');
  const [formAllDay, setFormAllDay] = useState(false);
  const [formCalendarId, setFormCalendarId] = useState('');
  const [formConnectionId, setFormConnectionId] = useState('');
  const [formAttendees, setFormAttendees] = useState<string[]>([]);
  const [formAttendeeInput, setFormAttendeeInput] = useState('');
  const [formAddToLocalCalendar, setFormAddToLocalCalendar] = useState(true);
  const [formLinkedEntityName, setFormLinkedEntityName] = useState('');
  const [formLinkedEntityType, setFormLinkedEntityType] = useState('');
  const [formLinkedEntityId, setFormLinkedEntityId] = useState('');
  const [formReminderEnabled, setFormReminderEnabled] = useState(true);
  const [formReminderMinutes, setFormReminderMinutes] = useState(15);
  const [showReminderMenu, setShowReminderMenu] = useState(false);
  const [formShared, setFormShared] = useState(true);
  const [formColor, setFormColor] = useState('auto');
  const [formStatus, setFormStatus] = useState<string>('confirmed');
  const [showStatusMenu, setShowStatusMenu] = useState(false);
  const [formRecurrence, setFormRecurrence] = useState<string>('none');
  const [formRecurrenceUntil, setFormRecurrenceUntil] = useState<Date | null>(null);
  const [showRecurrenceMenu, setShowRecurrenceMenu] = useState(false);
  const [showRecurrenceUntilPicker, setShowRecurrenceUntilPicker] = useState(false);
  const [formLinkedUsers, setFormLinkedUsers] = useState<{ id: string; name: string }[]>([]);
  const [showUserMenu, setShowUserMenu] = useState(false);
  // Advanced fields (recurrence, location, attendees, reminder, …) are collapsed by default so
  // creating a quick event is fast; tap "more options" to expand.
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Date pickers
  const [showStartDatePicker, setShowStartDatePicker] = useState(false);
  const [showStartTimePicker, setShowStartTimePicker] = useState(false);
  const [showEndDatePicker, setShowEndDatePicker] = useState(false);
  const [showEndTimePicker, setShowEndTimePicker] = useState(false);

  // Calendar/Connection picker
  const [showCalendarMenu, setShowCalendarMenu] = useState(false);
  const [showConnectionMenu, setShowConnectionMenu] = useState(false);

  const org = user?.organization || '';

  const loadData = useCallback(async (withSync = false) => {
    if (!org) return;
    const uid = isAdmin ? undefined : (user?.userId || user?.uID || undefined);
    try {
      const [evts, cals, conns, usrs, prefs, tks] = await Promise.all([
        calendarApi.getEvents(org, uid),
        calendarApi.getCalendars(org, uid),
        calendarApi.getConnections(org),
        usersApi.getAll(org).catch(() => [] as OrgUser[]),
        calendarApi.getSettings(org, user?.userId || user?.uID || undefined),
        tasksApi.getAll(org, user?.userId || user?.uID || undefined, 'all').catch(() => [] as any[]),
      ]);
      setEvents(evts);
      setTasks(tks);
      setCalendars(cals);
      setConnections(conns);
      setOrgUsers(usrs);
      setCalPrefs(prefs);
      // Apply the preferred default view once. Mobile has month / week / list; the web's "day"
      // maps to the week strip (which drives a per-day agenda).
      if (!appliedDefaultView.current && prefs.defaultView) {
        appliedDefaultView.current = true;
        const dv = String(prefs.defaultView).toLowerCase();
        setViewMode(dv === 'list' || dv === 'agenda' ? 'list' : dv === 'week' || dv === 'day' ? 'week' : 'month');
      }
      // Paint immediately, then pull fresh external events in the background so they "just appear"
      // like on the web (which relies on the same SyncCalendarFromProvider).
      setLoading(false);
      setRefreshing(false);
      if (withSync) {
        const external = cals.filter(c =>
          (c.type || 'internal').toLowerCase() !== 'internal' ||
          (Array.isArray(c.linkedExternalCalendars) && c.linkedExternalCalendars.length > 0)
        );
        if (external.length > 0) {
          await Promise.all(external.map(c => calendarApi.syncCalendar(org, c.id).catch(() => {})));
          try {
            const fresh = await calendarApi.getEvents(org, uid);
            setEvents(fresh);
          } catch { /* keep already-shown events */ }
        }
      }
    } catch (e) {
      console.error('Calendar load error:', e);
      setLoading(false);
      setRefreshing(false);
    }
  }, [org, user?.userId, user?.uID, isAdmin]);

  // Sync external calendars on first load so externally-created events are displayed.
  useEffect(() => { loadData(true); }, [loadData]);

  // Identify the EXTERNAL source calendar an event was synced from (Google/Microsoft). Internal
  // events return '' (no source). The key combines the external calendar id + its display name so
  // two different "primary" calendars (id="") from different accounts don't collapse into one.
  const evExternalKey = useCallback((ev: CalendarEvent): string => {
    const source = (ev.source || '').toLowerCase();
    const name = ev.sourceCalendarName || '';
    const id = ev.sourceExternalCalendarId || '';
    if ((!source || source === 'internal') && !name) return '';
    return `${id}||${name}`;
  }, []);

  // Distinct external calendars that currently have synced events — powers the "external calendar"
  // filter, shown only when at least one such calendar is present.
  const externalCalendarOptions = useMemo(() => {
    const map = new Map<string, { key: string; name: string; source: string }>();
    for (const ev of events) {
      const key = evExternalKey(ev);
      if (!key) continue;
      if (!map.has(key)) {
        map.set(key, {
          key,
          name: ev.sourceCalendarName || (isRTL ? 'יומן חיצוני' : 'External calendar'),
          source: (ev.source || '').toLowerCase(),
        });
      }
    }
    return Array.from(map.values());
  }, [events, evExternalKey, isRTL]);

  // Calendars whose last provider sync failed — surfaced as a warning banner so the user knows
  // externally-created events may be stale (mirrors the web app's sync-error indicator).
  const syncErrorCalendars = useMemo(
    () => calendars.filter(c => !!(c.lastSyncError && c.lastSyncError.trim())),
    [calendars],
  );

  // My tasks as virtual calendar entries (due date). Done tasks are green + struck through. Built from the
  // loaded task list, so completing a task updates the calendar with no extra sync.
  const taskEvents = useMemo(() => {
    if (!showTasks) return [] as CalendarEvent[];
    const me = user?.userId || user?.uID || '';
    const pad = (n: number) => String(n).padStart(2, '0');
    const out: CalendarEvent[] = [];
    for (const tk of tasks) {
      if (!tk.dueDate) continue;
      const mine = tk.assignedToId ? tk.assignedToId === me : tk.createdById === me;
      if (!mine) continue;
      const d = new Date(tk.dueDate);
      if (isNaN(d.getTime())) continue;
      const done = tk.status === 'completed';
      const cancelled = tk.status === 'cancelled';
      const timed = d.getHours() !== 0 || d.getMinutes() !== 0;
      out.push({
        id: `task-${tk.taskId || tk.id}`,
        calendarId: '', connectionId: '', title: tk.title || '', description: tk.description || '',
        startDate: toLocalDateStr(d), endDate: toLocalDateStr(d),
        startTime: timed ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : '', endTime: '',
        allDay: !timed, location: '', color: done ? '#16a34a' : '#7c3aed', source: '', userId: '', organization: org,
        attendeeEmail: '', linkedEntityType: '', linkedEntityId: '', linkedEntityName: '',
        linkedEntities: [], recurrence: 'none', reminderEnabled: false, reminderMinutesBefore: 0,
        status: done || cancelled ? 'cancelled' : 'confirmed', createdAt: '', updatedAt: '',
        _isTask: true, _taskId: tk.taskId || tk.id, _done: done, _cancelled: cancelled,
      } as any);
    }
    return out;
  }, [tasks, showTasks, user?.userId, user?.uID, org]);

  // Apply the "external calendar" filter before recurrence expansion (mirrors the web).
  const sourceFilteredEvents = useMemo(() => {
    const all = taskEvents.length > 0 ? [...events, ...taskEvents] : events;
    return externalCalFilter === 'all' ? all : all.filter(e => evExternalKey(e) === externalCalFilter);
  }, [events, taskEvents, externalCalFilter, evExternalKey]);

  // Recurring events are materialized into occurrences within the range relevant to the current view:
  // the visible month grid for the month view, or a wide window (−1..+6 months) for the list.
  const expandedEvents = useMemo(() => {
    let rangeStart: Date;
    let rangeEnd: Date;
    if (viewMode === 'month') {
      const year = monthCursor.getFullYear();
      const month = monthCursor.getMonth();
      const startWeekday = new Date(year, month, 1).getDay();
      rangeStart = new Date(year, month, 1 - startWeekday);
      rangeEnd = new Date(rangeStart);
      rangeEnd.setDate(rangeEnd.getDate() + 41);
    } else if (viewMode === 'week') {
      const sel = parseLocalDate(selectedDay) || new Date();
      rangeStart = new Date(sel.getFullYear(), sel.getMonth(), sel.getDate() - sel.getDay());
      rangeEnd = new Date(rangeStart);
      rangeEnd.setDate(rangeEnd.getDate() + 6);
    } else {
      const now = new Date();
      rangeStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      rangeEnd = new Date(now.getFullYear(), now.getMonth() + 6, 0);
    }
    return expandEvents(sourceFilteredEvents, rangeStart, rangeEnd);
  }, [sourceFilteredEvents, viewMode, monthCursor, selectedDay]);

  const filteredEvents = useMemo(() => {
    const today = toLocalDateStr(new Date());
    const todayDate = new Date();
    const weekEnd = new Date(todayDate);
    weekEnd.setDate(weekEnd.getDate() + 7);
    const weekEndStr = toLocalDateStr(weekEnd);

    let filtered = [...expandedEvents];
    if (dateFilter === 'today') {
      filtered = filtered.filter(e => e.startDate === today);
    } else if (dateFilter === 'upcoming') {
      filtered = filtered.filter(e => e.startDate >= today);
    } else if (dateFilter === 'week') {
      filtered = filtered.filter(e => e.startDate >= today && e.startDate <= weekEndStr);
    }

    filtered.sort((a, b) => {
      const dateCompare = a.startDate.localeCompare(b.startDate);
      if (dateCompare !== 0) return dateCompare;
      return (a.startTime || '00:00').localeCompare(b.startTime || '00:00');
    });
    return filtered;
  }, [expandedEvents, dateFilter]);

  // Group events by day (yyyy-MM-dd) for the month grid dots + the per-day agenda.
  const eventsByDate = useMemo(() => {
    const map: Record<string, CalendarEvent[]> = {};
    for (const e of expandedEvents) {
      if (!e.startDate) continue;
      // Normalize to the bare date so an ISO value like "2026-07-21T00:00:00" keys under
      // "2026-07-21" and matches selectedDay / the grid cell keys.
      const key = String(e.startDate).split('T')[0];
      (map[key] = map[key] || []).push(e);
    }
    Object.values(map).forEach((list) =>
      list.sort((a, b) => (a.startTime || '00:00').localeCompare(b.startTime || '00:00')),
    );
    return map;
  }, [expandedEvents]);

  // Events for the day the user tapped in the grid, chronological.
  const selectedDayEvents = useMemo(() => eventsByDate[selectedDay] || [], [eventsByDate, selectedDay]);

  // Build the 6x7 month grid (leading/trailing days from adjacent months are dimmed).
  const monthGrid = useMemo(() => {
    const year = monthCursor.getFullYear();
    const month = monthCursor.getMonth();
    const first = new Date(year, month, 1);
    const startWeekday = first.getDay(); // 0 = Sunday (weeks start Sunday, like Hebrew calendars)
    const gridStart = new Date(year, month, 1 - startWeekday);
    const cells: { date: Date; dateStr: string; inMonth: boolean }[] = [];
    for (let i = 0; i < 42; i++) {
      const d = new Date(gridStart);
      d.setDate(gridStart.getDate() + i);
      cells.push({ date: d, dateStr: toLocalDateStr(d), inMonth: d.getMonth() === month });
    }
    return cells;
  }, [monthCursor]);

  const monthLabel = useMemo(() => {
    const locale = isRTL ? 'he-IL' : 'en-US';
    return monthCursor.toLocaleDateString(locale, { month: 'long', year: 'numeric' });
  }, [monthCursor, isRTL]);

  const weekdayLabels = useMemo(() => {
    const he = ['א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ש'];
    const en = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    return isRTL ? he : en;
  }, [isRTL]);

  const goToPrevMonth = useCallback(() => setMonthCursor((d) => new Date(d.getFullYear(), d.getMonth() - 1, 1)), []);
  const goToNextMonth = useCallback(() => setMonthCursor((d) => new Date(d.getFullYear(), d.getMonth() + 1, 1)), []);
  const goToToday = useCallback(() => {
    const now = new Date();
    setMonthCursor(new Date(now.getFullYear(), now.getMonth(), 1));
    setSelectedDay(toLocalDateStr(now));
    // In the agenda list "today" means: start from today.
    setDateFilter('upcoming');
  }, []);

  // Week strip: the 7 days (Sun–Sat) around the selected day.
  const weekDays = useMemo(() => {
    const sel = parseLocalDate(selectedDay) || new Date();
    const start = new Date(sel.getFullYear(), sel.getMonth(), sel.getDate() - sel.getDay());
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      return { date: d, dateStr: toLocalDateStr(d) };
    });
  }, [selectedDay]);

  const weekLabel = useMemo(() => {
    const locale = isRTL ? 'he-IL' : 'en-US';
    const a = weekDays[0].date;
    const b = weekDays[6].date;
    const fmt = (d: Date, withYear: boolean) =>
      d.toLocaleDateString(locale, withYear ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' });
    return `${fmt(a, false)} – ${fmt(b, true)}`;
  }, [weekDays, isRTL]);

  const shiftWeek = useCallback((delta: number) => {
    const sel = parseLocalDate(selectedDay) || new Date();
    const next = new Date(sel.getFullYear(), sel.getMonth(), sel.getDate() + delta * 7);
    setSelectedDay(toLocalDateStr(next));
    setMonthCursor(new Date(next.getFullYear(), next.getMonth(), 1));
  }, [selectedDay]);

  const changeViewMode = useCallback((mode: 'month' | 'week' | 'list') => {
    setViewMode(mode);
    // Keep the month grid on the month of the day the user is looking at.
    const sel = parseLocalDate(selectedDay);
    if (sel) setMonthCursor(new Date(sel.getFullYear(), sel.getMonth(), 1));
  }, [selectedDay]);

  const todayStr = toLocalDateStr(new Date());

  // Resolve the display color for an event (mirrors the web priority):
  //   1) explicit per-event color, 2) the calendar's per-user color for a linked team member / owner
  //      (userColors map), 3) the calendar's base color, 4) the brand color.
  const getEventColor = useCallback((event: CalendarEvent): string => {
    const c = event.color || '';
    if (c && c !== 'auto') {
      const opt = COLOR_OPTIONS.find(o => o.id === c);
      if (opt) return opt.dot;
      if (c.startsWith('#')) return c;
    }
    const cal = calendars.find(cl => cl.id === (event.calendarId || ''));
    const userColors = (cal as any)?.userColors as Record<string, string> | undefined;
    if (userColors && Object.keys(userColors).length > 0) {
      const candidates: string[] = [];
      const links = event.linkedEntities || [];
      links.forEach((l: any) => {
        if ((l?.type || l?.Type) === 'user' && (l?.id || l?.Id)) candidates.push(l.id || l.Id);
      });
      if (event.userId) candidates.push(event.userId);
      for (const cid of candidates) {
        if (cid && userColors[cid]) return userColors[cid];
      }
    }
    return cal?.color || BRAND_COLOR;
  }, [calendars]);

  const openCreateModal = () => {
    // Default the new event to the currently selected day (so tapping a date then "+" uses that
    // date, not always today). Falls back to today if nothing sensible is selected.
    const selBase = selectedDay ? new Date(selectedDay + 'T12:00:00') : new Date();
    const now = isNaN(selBase.getTime()) ? new Date() : selBase;
    setEditingEvent(null);
    setShowAdvanced(false);
    setFormTitle('');
    setFormDescription('');
    setFormLocation('');
    setFormStartDate(now);
    setFormEndDate(now);
    setFormStartTime('09:00');
    setFormEndTime(addMinutesToTime('09:00', calPrefs.defaultDuration));
    setFormAllDay(false);
    setFormCalendarId(calPrefs.defaultCalendarId || calendars[0]?.id || '');
    setFormConnectionId(connections[0]?.id || '');
    setFormAttendees([]);
    setFormAttendeeInput('');
    setFormAddToLocalCalendar(true);
    setFormLinkedEntityName('');
    setFormLinkedEntityType('');
    setFormLinkedEntityId('');
    setFormReminderEnabled(calPrefs.notifyBeforeEvent);
    setFormReminderMinutes(calPrefs.notifyBeforeMinutes);
    setFormShared(true);
    setFormColor('auto');
    setFormStatus('confirmed');
    setFormRecurrence('none');
    setFormRecurrenceUntil(null);
    // Pre-assign the creator to the new event (editable) when the pref is on — mirrors the web.
    const meId = user?.userId || user?.uID || '';
    const meName = user?.name || (user as any)?.fullname || (user as any)?.displayName || '';
    setFormLinkedUsers(calPrefs.defaultAssignSelf !== false && meId ? [{ id: meId, name: meName }] : []);
    setModalVisible(true);
  };

  // Open the create modal pre-filled with a specific day (tapped in the month grid).
  const openCreateModalForDay = (dateStr: string) => {
    const d = new Date(dateStr + 'T12:00:00');
    const day = isNaN(d.getTime()) ? new Date() : d;
    openCreateModal();
    setFormStartDate(day);
    setFormEndDate(day);
  };

  // Opened via the More-screen "+" → New event: jump straight into the create form (once data
  // is loaded so the default calendar / duration preferences are applied).
  useEffect(() => {
    if (loading || !createParam || handledCreateParam.current === String(createParam)) return;
    handledCreateParam.current = String(createParam);
    const now = new Date();
    setSelectedDay(toLocalDateStr(now));
    openCreateModal();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, createParam]);

  const openEditModal = (event: CalendarEvent) => {
    // A recurring occurrence is a virtual copy with a shifted date — edit the underlying series.
    if ((event as any)._recurringInstance) {
      const orig = events.find(ev => ev.id === (event as any)._originalId);
      if (orig) event = orig;
    }
    setEditingEvent(event);
    setShowAdvanced(true); // when editing, show all fields so existing data is visible
    setFormTitle(event.title);
    setFormDescription(event.description);
    setFormLocation(event.location);
    const sd = event.startDate ? new Date(event.startDate + 'T12:00:00') : new Date();
    const ed = event.endDate ? new Date(event.endDate + 'T12:00:00') : new Date();
    setFormStartDate(isNaN(sd.getTime()) ? new Date() : sd);
    setFormEndDate(isNaN(ed.getTime()) ? new Date() : ed);
    setFormStartTime(event.startTime || '09:00');
    setFormEndTime(event.endTime || '10:00');
    setFormAllDay(event.allDay);
    setFormCalendarId(event.calendarId || calendars[0]?.id || '');
    setFormConnectionId(event.connectionId || connections[0]?.id || '');
    setFormAttendees(event.attendees || (event.attendeeEmail ? [event.attendeeEmail] : []));
    setFormAttendeeInput('');
    setFormAddToLocalCalendar(false);
    setFormLinkedEntityName(event.linkedEntityName || '');
    setFormLinkedEntityType(event.linkedEntityType || '');
    setFormLinkedEntityId(event.linkedEntityId || '');
    setFormReminderEnabled(event.reminderEnabled ?? true);
    setFormReminderMinutes(event.reminderMinutesBefore ?? 15);
    setFormShared(event.shared !== false);
    setFormColor(event.color || 'auto');
    setFormStatus(event.status || 'confirmed');
    setFormRecurrence(event.recurrence || 'none');
    setFormRecurrenceUntil(parseLocalDate(event.recurrenceUntil));
    setFormLinkedUsers(
      (event.linkedEntities || [])
        .filter(l => l.type === 'user')
        .map(l => ({ id: l.id, name: l.name })),
    );
    setModalVisible(true);
  };

  const addAttendee = () => {
    const email = formAttendeeInput.trim().toLowerCase();
    if (!email) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      toast(isRTL ? 'שגיאה' : 'Error', isRTL ? 'כתובת אימייל לא תקינה' : 'Invalid email address');
      return;
    }
    if (formAttendees.includes(email)) {
      toast(isRTL ? 'שגיאה' : 'Error', isRTL ? 'נמען כבר קיים' : 'Attendee already added');
      return;
    }
    setFormAttendees([...formAttendees, email]);
    setFormAttendeeInput('');
  };

  const removeAttendee = (email: string) => {
    setFormAttendees(formAttendees.filter(a => a !== email));
  };

  const createLocalCalendarEvent = async (eventPayload: any) => {
    try {
      const { status } = await Calendar.requestCalendarPermissionsAsync();
      if (status !== 'granted') {
        console.warn('Calendar permissions not granted');
        return;
      }

      const calendars = await Calendar.getCalendarsAsync(Calendar.EntityTypes.EVENT);
      const writableCalendars = calendars.filter(c => c.allowsModifications);
      if (writableCalendars.length === 0) {
        console.warn('No writable calendars found');
        return;
      }

      const defaultCal = writableCalendars.find(c => c.isPrimary) || writableCalendars[0];

      const startDateTime = new Date(`${eventPayload.startDate}T${eventPayload.startTime || '00:00'}`);
      const endDateTime = new Date(`${eventPayload.endDate}T${eventPayload.endTime || '23:59'}`);

      await Calendar.createEventAsync(defaultCal.id, {
        title: eventPayload.title,
        startDate: startDateTime,
        endDate: endDateTime,
        location: eventPayload.location || '',
        notes: eventPayload.description || '',
        allDay: eventPayload.allDay || false,
        alarms: eventPayload.reminderEnabled
          ? [{ relativeOffset: -(eventPayload.reminderMinutesBefore || 15) }]
          : [],
      });
    } catch (err) {
      console.warn('Failed to create local calendar event:', err);
    }
  };

  const handleSave = async () => {
    if (!formTitle.trim()) {
      toast(isRTL ? 'שגיאה' : 'Error', isRTL ? 'שם האירוע חובה' : 'Event title is required');
      return;
    }
    setSaving(true);
    try {
      // Build the multi-entity link list: linked users + a free-text related-to (if any).
      const linkedEntities: { type: string; id: string; name: string }[] = [
        ...formLinkedUsers.map(u => ({ type: 'user', id: u.id, name: u.name })),
      ];
      if (formLinkedEntityName.trim()) {
        linkedEntities.push({
          type: formLinkedEntityType || 'contact',
          id: formLinkedEntityId || '',
          name: formLinkedEntityName.trim(),
        });
      }
      const firstLink = linkedEntities[0];

      const payload: any = {
        title: formTitle.trim(),
        description: formDescription.trim(),
        location: formLocation.trim(),
        startDate: toLocalDateStr(formStartDate),
        startTime: formAllDay ? '' : formStartTime,
        endDate: toLocalDateStr(formEndDate),
        endTime: formAllDay ? '' : formEndTime,
        allDay: formAllDay,
        calendarId: formCalendarId,
        connectionId: formConnectionId,
        color: formColor,
        recurrence: formRecurrence,
        recurrenceUntil: formRecurrenceUntil ? toLocalDateStr(formRecurrenceUntil) : '',
        attendees: formAttendees,
        attendeeEmail: formAttendees[0] || '',
        linkedEntities,
        linkedEntityType: firstLink?.type || formLinkedEntityType,
        linkedEntityId: firstLink?.id || formLinkedEntityId,
        linkedEntityName: firstLink?.name || formLinkedEntityName,
        reminderEnabled: formReminderEnabled,
        reminderMinutesBefore: formReminderMinutes,
        pushReminderEnabled: formReminderEnabled,
        shared: formShared,
        status: formStatus,
      };

      if (editingEvent) {
        await calendarApi.updateEvent(org, editingEvent.id, payload);
      } else {
        await calendarApi.createEvent(org, user?.userId || '', payload);

        if (formAddToLocalCalendar) {
          await createLocalCalendarEvent(payload);
        }
      }
      setModalVisible(false);
      loadData();
    } catch (e: any) {
      toast(isRTL ? 'שגיאה' : 'Error', e?.message || 'Failed to save event');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = (event: CalendarEvent) => {
    Alert.alert(
      isRTL ? 'מחיקת אירוע' : 'Delete Event',
      isRTL ? `למחוק את "${event.title}"?` : `Delete "${event.title}"?`,
      [
        { text: isRTL ? 'ביטול' : 'Cancel', style: 'cancel' },
        {
          text: isRTL ? 'מחק' : 'Delete',
          style: 'destructive',
          onPress: async () => {
            try {
              await calendarApi.deleteEvent(org, event.id);
              loadData();
            } catch (e: any) {
              toast(isRTL ? 'שגיאה' : 'Error', e?.message || 'Failed');
            }
          },
        },
      ]
    );
  };

  const toggleTaskDone = async (taskId: string, done: boolean) => {
    try {
      const uid = user?.userId || user?.uID || '';
      const uname = (user as any)?.fullname || user?.name || '';
      if (done) await tasksApi.complete(org, taskId, uid, uname);
      else await tasksApi.update(org, { taskId, status: 'pending' } as any, uid, uname);
      // Optimistic: flip locally, then refresh from the server.
      setTasks(prev => prev.map(tk => (tk.taskId || tk.id) === taskId ? { ...tk, status: done ? 'completed' : 'pending' } : tk));
      loadData();
    } catch (e: any) {
      toast(isRTL ? 'שגיאה' : 'Error', e?.message || 'Failed');
    }
  };

  const renderTaskCard = (event: CalendarEvent) => {
    const ev = event as any;
    const done = !!ev._done;
    const cancelled = !!ev._cancelled;
    const color = done ? '#16a34a' : '#7c3aed';
    const whenText = event.allDay ? formatDisplayDate(event.startDate) : `${formatDisplayDate(event.startDate)} ${formatTime(event.startTime)}`;
    return (
      <Card
        key={`${event.id}-${event.startDate}`}
        style={[styles.eventCard, { backgroundColor: theme.custom.cardBackground, borderStartWidth: 4, borderStartColor: color, opacity: done || cancelled ? 0.7 : 1 }]}
        onPress={() => router.push({ pathname: '/(tabs)/tasks/[id]', params: { id: String(ev._taskId) } } as any)}
      >
        <Card.Content>
          <View style={styles.eventHeader}>
            <View style={{ flex: 1 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                <MaterialCommunityIcons name="format-list-checks" size={16} color={color} />
                <Text style={[styles.eventTitle, { color: done ? '#16a34a' : theme.colors.onSurface, flexShrink: 1, textDecorationLine: done || cancelled ? 'line-through' : 'none' }]}>{event.title}</Text>
                <View style={[styles.tagChip, { backgroundColor: `${color}22` }]}>
                  <Text style={[styles.tagChipText, { color }]}>{done ? (isRTL ? 'הושלמה' : 'Done') : cancelled ? (isRTL ? 'בוטלה' : 'Cancelled') : (isRTL ? 'משימה' : 'Task')}</Text>
                </View>
              </View>
              <Text style={[styles.eventDate, { color: theme.colors.onSurfaceVariant }]}>{whenText}</Text>
            </View>
            {!cancelled && (
              <IconButton
                icon={done ? 'check-circle' : 'checkbox-blank-circle-outline'}
                size={26}
                iconColor={done ? '#16a34a' : theme.colors.onSurfaceVariant}
                onPress={() => toggleTaskDone(String(ev._taskId), !done)}
                accessibilityLabel={done ? (isRTL ? 'החזר לפתוחה' : 'Reopen') : (isRTL ? 'סמן כהושלמה' : 'Mark done')}
              />
            )}
          </View>
        </Card.Content>
      </Card>
    );
  };

  const meUserName = () => (user as any)?.fullname || user?.name || '';

  // One-tap "did the meeting happen?" from the card. Updates the list optimistically and rolls back on failure.
  const quickSetOutcome = async (event: CalendarEvent, outcome: string) => {
    const prev = event.outcome || '';
    setEvents(list => list.map(e => (e.id === event.id ? { ...e, outcome } : e)));
    try {
      await calendarApi.setOutcome(org, event.id, outcome, '', meUserName());
    } catch (e: any) {
      setEvents(list => list.map(x => (x.id === event.id ? { ...x, outcome: prev } : x)));
      toast(isRTL ? 'שגיאה' : 'Error', e?.message || (isRTL ? 'העדכון נכשל' : 'Update failed'));
    }
  };

  const renderEventCard = (event: CalendarEvent) => {
    if ((event as any)._isTask) return renderTaskCard(event);
    const outcomeMeta = event.outcome ? OUTCOME_META[event.outcome] : undefined;
    const awaitingOutcome = !(event.recurrence && event.recurrence !== 'none') && isAwaitingOutcome(event);
    const isRecurring = !!event.recurrence && event.recurrence !== 'none';
    const linkedUserNames = (event.linkedEntities || []).filter(l => l.type === 'user').map(l => l.name);
    const status = (event.status || 'confirmed').toLowerCase();
    const cancelled = status === 'cancelled';
    const tentative = status === 'tentative';
    const isMultiDay = !!event.endDate && event.endDate !== event.startDate;
    // All-day / multi-day events show a date (range) instead of a time; timed events show the time.
    const whenText = event.allDay || isMultiDay
      ? (isMultiDay ? `${formatDisplayDate(event.startDate)} – ${formatDisplayDate(event.endDate)}` : formatDisplayDate(event.startDate))
      : `${formatDisplayDate(event.startDate)} ${formatTime(event.startTime)}${event.endTime ? ` - ${formatTime(event.endTime)}` : ''}`;
    return (
    <Card key={`${event.id}-${event.startDate}`} style={[styles.eventCard, { backgroundColor: theme.custom.cardBackground, borderStartWidth: 4, borderStartColor: getEventColor(event), opacity: cancelled ? 0.55 : 1 }]} onPress={() => openEditModal(event)}>
      <Card.Content>
        <View style={styles.eventHeader}>
          <View style={{ flex: 1 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
              {isRecurring && <MaterialCommunityIcons name="repeat-variant" size={16} color={getEventColor(event)} />}
              <Text style={[styles.eventTitle, { color: theme.colors.onSurface, flexShrink: 1, textDecorationLine: cancelled ? 'line-through' : 'none' }]}>{event.title}</Text>
              {(event.allDay || isMultiDay) && (
                <View style={[styles.tagChip, { backgroundColor: `${getEventColor(event)}22` }]}>
                  <Text style={[styles.tagChipText, { color: getEventColor(event) }]}>{isRTL ? (isMultiDay ? 'רב-יומי' : 'יום שלם') : (isMultiDay ? 'Multi-day' : 'All-day')}</Text>
                </View>
              )}
              {tentative && (
                <View style={[styles.tagChip, { backgroundColor: '#f59e0b22' }]}>
                  <Text style={[styles.tagChipText, { color: '#b45309' }]}>{statusLabel('tentative', isRTL)}</Text>
                </View>
              )}
              {cancelled && (
                <View style={[styles.tagChip, { backgroundColor: '#ef444422' }]}>
                  <Text style={[styles.tagChipText, { color: '#b91c1c' }]}>{statusLabel('cancelled', isRTL)}</Text>
                </View>
              )}
              {outcomeMeta && (
                <View style={[styles.tagChip, { backgroundColor: outcomeMeta.bg }]}>
                  <Text style={[styles.tagChipText, { color: outcomeMeta.fg }]}>{isRTL ? outcomeMeta.he : outcomeMeta.en}</Text>
                </View>
              )}
            </View>
            <Text style={[styles.eventDate, { color: theme.colors.onSurfaceVariant }]}>{whenText}</Text>
          </View>
          <IconButton accessibilityLabel="delete" icon="delete-outline" size={20} iconColor="#ef4444" onPress={() => handleDelete(event)} />
        </View>
        {awaitingOutcome ? (
          <View style={{ marginTop: 6, padding: 8, borderRadius: 10, backgroundColor: theme.dark ? '#383734' : '#fffbeb', borderWidth: 1, borderColor: dyn('line', '#fde68a') }}>
            <Text style={{ fontWeight: '700', color: '#92400e', textAlign: isRTL ? 'right' : 'left' }}>
              ❔ {isRTL ? 'האם הפגישה התקיימה?' : 'Did it happen?'}
            </Text>
            <View style={{ flexDirection: rtlRow(isRTL), gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
              {(['held', 'no_show', 'postponed'] as const).map(k => (
                <Pressable
                  key={k}
                  onPress={() => quickSetOutcome(event, k)}
                  style={{ paddingVertical: 6, paddingHorizontal: 12, borderRadius: 999, backgroundColor: OUTCOME_META[k].bg }}
                >
                  <Text style={{ fontWeight: '700', color: OUTCOME_META[k].fg }}>{isRTL ? OUTCOME_META[k].he : OUTCOME_META[k].en}</Text>
                </Pressable>
              ))}
            </View>
          </View>
        ) : null}
        {event.location ? (
          <View style={styles.eventDetail}>
            <MaterialCommunityIcons name="map-marker-outline" size={14} color={theme.colors.onSurfaceVariant} />
            <Text style={[styles.eventDetailText, { color: theme.colors.onSurfaceVariant }]}>{event.location}</Text>
          </View>
        ) : null}
        {linkedUserNames.length > 0 ? (
          <View style={styles.eventDetail}>
            <MaterialCommunityIcons name="account-check-outline" size={14} color={theme.colors.onSurfaceVariant} />
            <Text style={[styles.eventDetailText, { color: theme.colors.onSurfaceVariant }]}>{linkedUserNames.join(', ')}</Text>
          </View>
        ) : null}
        {event.linkedEntityName && !linkedUserNames.includes(event.linkedEntityName) ? (
          <View style={styles.eventDetail}>
            <MaterialCommunityIcons name="link-variant" size={14} color={theme.colors.onSurfaceVariant} />
            <Text style={[styles.eventDetailText, { color: theme.colors.onSurfaceVariant }]}>{event.linkedEntityName}</Text>
          </View>
        ) : null}
        {event.attendeeEmail ? (
          <View style={styles.eventDetail}>
            <MaterialCommunityIcons name="account-outline" size={14} color={theme.colors.onSurfaceVariant} />
            <Text style={[styles.eventDetailText, { color: theme.colors.onSurfaceVariant }]}>{event.attendeeEmail}</Text>
          </View>
        ) : null}
      </Card.Content>
    </Card>
    );
  };

  const getCalendarName = (calId: string) => calendars.find(c => c.id === calId)?.name || '';
  const getConnectionLabel = (connId: string) => {
    const c = connections.find(cn => cn.id === connId);
    return c ? `${c.provider === 'google' ? 'Google' : 'Microsoft'} — ${c.email}` : '';
  };

  // Is this event synced FROM an external calendar (vs created locally)?
  const isExternalEvent = (ev?: CalendarEvent | null): boolean => !!ev && (
    ['google', 'microsoft'].includes((ev.source || '').toLowerCase()) || !!ev.sourceCalendarName || !!ev.sourceExternalCalendarId
  );

  // For a synced external event, resolve which CONNECTION (account) it belongs to. The event doesn't
  // store connectionId itself — derive it from the host calendar's linked externals, matching on the
  // event's sourceExternalCalendarId. Falls back to the provider name.
  const getEventExternalConnLabel = (ev: CalendarEvent): string => {
    const cal = calendars.find(c => c.id === ev.calendarId);
    let connectionId = '';
    if (cal) {
      const calType = (cal.type || 'internal').toLowerCase();
      if (calType !== 'internal' && cal.connectionId) {
        connectionId = cal.connectionId;
      } else {
        const linked = cal.linkedExternalCalendars || [];
        const match = linked.find(l => (l.externalCalendarId || '') === (ev.sourceExternalCalendarId || ''));
        connectionId = match?.connectionId || (linked.length === 1 ? linked[0].connectionId : '');
      }
    }
    const conn = connections.find(c => c.id === connectionId);
    if (conn) return `${conn.provider === 'google' ? 'Google' : 'Microsoft'} — ${conn.email}`;
    const s = (ev.source || '').toLowerCase();
    if (s === 'google') return 'Google';
    if (s === 'microsoft') return 'Microsoft';
    return '';
  };

  if (loading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color={BRAND_COLOR} />
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      {/* Header */}
      <View style={[styles.header, { backgroundColor: theme.colors.surface, borderBottomColor: theme.colors.outlineVariant }]}>
        <IconButton icon={isRTL ? 'arrow-right' : 'arrow-left'} onPress={() => router.back()} iconColor={theme.colors.onSurface} />
        <Text style={[styles.headerTitle, { color: theme.colors.onSurface }]}>{t('more.calendar')}</Text>
        <IconButton icon="calendar-today" onPress={goToToday} iconColor={BRAND_COLOR} accessibilityLabel={t('more.calToday')} />
        <IconButton accessibilityLabel="refresh" icon="refresh" onPress={() => { setRefreshing(true); loadData(true); }} iconColor={theme.colors.onSurface} />
      </View>

      {/* View switcher: month / week / agenda list */}
      <View style={[styles.viewSwitchRow, { backgroundColor: theme.colors.surface, borderBottomColor: theme.colors.outlineVariant, flexDirection: rtlRow(isRTL) }]}>
        {([
          { key: 'month', label: t('more.calViewMonth'), icon: 'calendar-month-outline' },
          { key: 'week', label: t('more.calViewWeek'), icon: 'calendar-week' },
          { key: 'list', label: t('more.calViewList'), icon: 'view-agenda-outline' },
        ] as const).map((v) => {
          const active = viewMode === v.key;
          return (
            <Chip
              key={v.key}
              icon={v.icon}
              selected={active}
              showSelectedOverlay
              onPress={() => changeViewMode(v.key)}
              compact
              style={[{ backgroundColor: isDark ? theme.colors.surfaceVariant : '#f3f4f6' }, active && styles.filterChipActive]}
              textStyle={[{ fontSize: 12, color: theme.colors.onSurfaceVariant }, active && styles.filterChipTextActive]}
            >
              {v.label}
            </Chip>
          );
        })}
        <Chip
          icon="format-list-checks"
          selected={showTasks}
          showSelectedOverlay
          onPress={() => setShowTasks(v => !v)}
          compact
          style={[{ backgroundColor: isDark ? theme.colors.surfaceVariant : '#f3f4f6' }, showTasks && styles.filterChipActive]}
          textStyle={[{ fontSize: 12, color: theme.colors.onSurfaceVariant }, showTasks && styles.filterChipTextActive]}
        >
          {isRTL ? 'משימות' : 'Tasks'}
        </Chip>
      </View>

      {/* External-calendar filter — only when there are external calendars with synced events. */}
      {externalCalendarOptions.length > 0 && (
        <View style={[styles.extFilterRow, { backgroundColor: theme.colors.surface, borderBottomColor: theme.colors.outlineVariant }]}>
          <MaterialCommunityIcons name="calendar-sync-outline" size={16} color={theme.colors.onSurfaceVariant} style={{ marginHorizontal: 6 }} />
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingRight: 8 }}>
            {[{ key: 'all', name: isRTL ? 'הכול' : 'All', source: '' }, ...externalCalendarOptions].map(opt => (
              <Chip
                key={opt.key}
                selected={externalCalFilter === opt.key}
                onPress={() => setExternalCalFilter(opt.key)}
                compact
                style={[{ backgroundColor: isDark ? theme.colors.surfaceVariant : '#f3f4f6' }, externalCalFilter === opt.key && styles.filterChipActive]}
                textStyle={[{ fontSize: 12, color: theme.colors.onSurfaceVariant }, externalCalFilter === opt.key && styles.filterChipTextActive]}
              >
                {(opt.source === 'google' ? '🔴 ' : opt.source === 'microsoft' ? '🔵 ' : '')}{opt.name}
              </Chip>
            ))}
          </ScrollView>
        </View>
      )}

      {/* Sync-error banner — tap to see the provider error for each failing calendar. */}
      {syncErrorCalendars.length > 0 && (
        <Pressable
          onPress={() => Alert.alert(
            isRTL ? 'שגיאת סנכרון יומן' : 'Calendar sync error',
            syncErrorCalendars.map(c => `• ${c.name || (isRTL ? 'יומן' : 'Calendar')}: ${c.lastSyncError}`).join('\n\n'),
          )}
          style={[styles.syncErrorBanner, { backgroundColor: isDark ? '#7f1d1d' : '#fef2f2', borderColor: isDark ? '#b91c1c' : '#fecaca' }]}
        >
          <MaterialCommunityIcons name="alert-circle-outline" size={18} color={isDark ? '#fecaca' : '#b91c1c'} />
          <Text style={[styles.syncErrorText, { color: isDark ? '#fecaca' : '#b91c1c' }]} numberOfLines={1}>
            {isRTL
              ? `בעיית סנכרון ב-${syncErrorCalendars.length} יומנים — הקש לפרטים`
              : `Sync issue on ${syncErrorCalendars.length} calendar(s) — tap for details`}
          </Text>
        </Pressable>
      )}

      {viewMode !== 'list' ? (
        <ScrollView
          style={styles.list}
          contentContainerStyle={{ paddingBottom: 90 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); loadData(true); }} colors={[BRAND_COLOR]} />}
        >
          {viewMode === 'week' ? (
            <>
              {/* Week navigation */}
              <View style={[styles.monthNav, { backgroundColor: theme.colors.surface }]}>
                <IconButton icon={isRTL ? 'chevron-right' : 'chevron-left'} onPress={() => shiftWeek(-1)} iconColor={theme.colors.onSurface} size={26} />
                <Pressable onPress={goToToday} style={{ flex: 1 }}>
                  <Text style={[styles.monthLabel, { color: theme.colors.onSurface }]}>{weekLabel}</Text>
                </Pressable>
                <IconButton icon={isRTL ? 'chevron-left' : 'chevron-right'} onPress={() => shiftWeek(1)} iconColor={theme.colors.onSurface} size={26} />
              </View>
              {/* Week strip: tap a day to see it, long-press to add an event on it */}
              <View style={[styles.weekStrip, { flexDirection: rtlRow(isRTL), backgroundColor: theme.colors.surface }]}>
                {weekDays.map((wd, i) => {
                  const dayEvents = eventsByDate[wd.dateStr] || [];
                  const isToday = wd.dateStr === todayStr;
                  const isSelected = wd.dateStr === selectedDay;
                  return (
                    <Pressable
                      key={wd.dateStr}
                      onPress={() => setSelectedDay(wd.dateStr)}
                      onLongPress={() => openCreateModalForDay(wd.dateStr)}
                      style={[
                        styles.weekDayCell,
                        { borderColor: isSelected ? BRAND_COLOR : 'transparent', backgroundColor: isSelected ? `${BRAND_COLOR}22` : 'transparent' },
                      ]}
                    >
                      <Text style={[styles.weekdayText, { color: theme.colors.onSurfaceVariant }]}>{weekdayLabels[i]}</Text>
                      <View style={[styles.dayNumWrap, isToday && { backgroundColor: BRAND_COLOR }]}>
                        <Text style={[styles.dayNum, { color: theme.colors.onSurface }, isToday && { color: '#fff', fontWeight: '700' }]}>
                          {wd.date.getDate()}
                        </Text>
                      </View>
                      <View style={styles.dotsRow}>
                        {dayEvents.slice(0, 3).map((e, idx) => (
                          <View key={idx} style={[styles.dot, { backgroundColor: getEventColor(e) }]} />
                        ))}
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            </>
          ) : (
          <>
          {/* Month navigation */}
          <View style={[styles.monthNav, { backgroundColor: theme.colors.surface }]}>
            <IconButton icon={isRTL ? 'chevron-right' : 'chevron-left'} onPress={goToPrevMonth} iconColor={theme.colors.onSurface} size={26} />
            <Pressable onPress={goToToday} style={{ flex: 1 }}>
              <Text style={[styles.monthLabel, { color: theme.colors.onSurface }]}>{monthLabel}</Text>
              <Text style={[styles.todayHint, { color: BRAND_COLOR }]}>{isRTL ? 'לחץ לחזרה להיום' : 'Tap for today'}</Text>
            </Pressable>
            <IconButton icon={isRTL ? 'chevron-left' : 'chevron-right'} onPress={goToNextMonth} iconColor={theme.colors.onSurface} size={26} />
          </View>

          {/* Weekday headers */}
          <View style={[styles.weekRow, { flexDirection: rtlRow(isRTL) }]}>
            {weekdayLabels.map((w, i) => (
              <View key={i} style={[styles.weekdayCell, dayCellWidth ? { flex: 0, width: dayCellWidth } : null]}>
                <Text style={[styles.weekdayText, { color: theme.colors.onSurfaceVariant }]}>{w}</Text>
              </View>
            ))}
          </View>

          {/* Day grid */}
          <View
            style={[styles.grid, { flexDirection: rtlRow(isRTL) }]}
            onLayout={(e) => {
              const w = Math.floor(e.nativeEvent.layout.width);
              if (w !== gridWidth) setGridWidth(w);
            }}
          >
            {monthGrid.map((cell) => {
              const dayEvents = eventsByDate[cell.dateStr] || [];
              const isToday = cell.dateStr === todayStr;
              const isSelected = cell.dateStr === selectedDay;
              return (
                <Pressable
                  key={cell.dateStr}
                  onPress={() => setSelectedDay(cell.dateStr)}
                  onLongPress={() => openCreateModalForDay(cell.dateStr)}
                  style={[
                    styles.dayCell,
                    dayCellWidth ? { width: dayCellWidth, aspectRatio: 1 } : null,
                    { borderColor: theme.colors.outlineVariant },
                    isSelected && { backgroundColor: `${BRAND_COLOR}22`, borderColor: BRAND_COLOR },
                  ]}
                >
                  <View style={[
                    styles.dayNumWrap,
                    isToday && { backgroundColor: BRAND_COLOR },
                  ]}>
                    <Text style={[
                      styles.dayNum,
                      { color: !cell.inMonth ? theme.colors.onSurfaceVariant : theme.colors.onSurface, opacity: cell.inMonth ? 1 : 0.35 },
                      isToday && { color: '#fff', fontWeight: '700' },
                    ]}>
                      {cell.date.getDate()}
                    </Text>
                  </View>
                  <View style={styles.dotsRow}>
                    {dayEvents.slice(0, 3).map((e, idx) => (
                      <View key={idx} style={[styles.dot, { backgroundColor: getEventColor(e) }]} />
                    ))}
                    {dayEvents.length > 3 && (
                      <Text style={[styles.moreDot, { color: theme.colors.onSurfaceVariant }]}>+{dayEvents.length - 3}</Text>
                    )}
                  </View>
                </Pressable>
              );
            })}
          </View>
          </>
          )}

          {/* Selected day agenda */}
          <View style={styles.dayAgenda}>
            <Text style={[styles.dayAgendaTitle, { color: theme.colors.onSurface, textAlign }]}>
              {formatDisplayDate(selectedDay)}
              {selectedDayEvents.length > 0 ? `  ·  ${selectedDayEvents.length}` : ''}
            </Text>
            {selectedDayEvents.length === 0 ? (
              <View style={styles.dayAgendaEmpty}>
                <MaterialCommunityIcons name="calendar-blank-outline" size={40} color={theme.colors.onSurfaceVariant} />
                <Text style={[styles.emptyText, { color: theme.colors.onSurfaceVariant }]}>{isRTL ? 'אין אירועים ביום זה' : 'No events on this day'}</Text>
                <Button mode="text" textColor={BRAND_COLOR} icon="plus" onPress={() => openCreateModalForDay(selectedDay)}>
                  {isRTL ? 'הוסף אירוע' : 'Add event'}
                </Button>
              </View>
            ) : (
              selectedDayEvents.map(renderEventCard)
            )}
          </View>
        </ScrollView>
      ) : (
        <>
          {/* Filters */}
          <View style={[styles.filterRow, { backgroundColor: theme.colors.surface }]}>
            {(['upcoming', 'today', 'week', 'all'] as const).map(f => (
              <Chip
                key={f}
                selected={dateFilter === f}
                onPress={() => setDateFilter(f)}
                style={[{ backgroundColor: isDark ? theme.colors.surfaceVariant : '#f3f4f6' }, dateFilter === f && styles.filterChipActive]}
                textStyle={[{ fontSize: 12, color: theme.colors.onSurfaceVariant }, dateFilter === f && styles.filterChipTextActive]}
              >
                {f === 'upcoming' ? (isRTL ? 'קרובים' : 'Upcoming') :
                 f === 'today' ? (isRTL ? 'היום' : 'Today') :
                 f === 'week' ? (isRTL ? 'השבוע' : 'This Week') :
                 (isRTL ? 'הכול' : 'All')}
              </Chip>
            ))}
          </View>

          {/* Events list */}
          <ScrollView
            style={styles.list}
            contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 80 }}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); loadData(true); }} colors={[BRAND_COLOR]} />}
          >
            {filteredEvents.length === 0 && (
              <View style={styles.emptyState}>
                <MaterialCommunityIcons name="calendar-blank-outline" size={48} color={theme.colors.onSurfaceVariant} />
                <Text style={[styles.emptyText, { color: theme.colors.onSurfaceVariant }]}>{isRTL ? 'אין אירועים' : 'No events'}</Text>
              </View>
            )}
            {filteredEvents.map(renderEventCard)}
          </ScrollView>
        </>
      )}

      {/* FAB */}
      <FAB.Group
        open={fabOpen}
        visible
        icon={fabOpen ? 'close' : 'plus'}
        color="white"
        fabStyle={{ backgroundColor: BRAND_COLOR }}
        onStateChange={({ open }) => setFabOpen(open)}
        actions={[
          { icon: 'format-list-checks', label: isRTL ? 'משימה חדשה' : 'New task', onPress: () => setTaskSheetVisible(true) },
          { icon: 'calendar-plus', label: isRTL ? 'אירוע חדש' : 'New event', onPress: openCreateModal },
        ]}
      />

      <AddTaskSheet
        visible={taskSheetVisible}
        onDismiss={() => setTaskSheetVisible(false)}
        onCreated={() => { setTaskSheetVisible(false); loadData(); }}
        organization={org}
        user={user}
        defaultDueDay={selectedDay}
      />

      {/* Create/Edit Modal */}
      <Portal>
        <Modal visible={modalVisible} onDismiss={() => setModalVisible(false)} contentContainerStyle={[styles.modal, { backgroundColor: theme.colors.surface }]}>
          <ScrollView>
            <Text style={[styles.modalTitle, { color: theme.colors.onSurface }]}>
              {editingEvent ? (isRTL ? 'עריכת אירוע' : 'Edit Event') : (isRTL ? 'אירוע חדש' : 'New Event')}
            </Text>

            <TextInput
              label={isRTL ? 'כותרת *' : 'Title *'}
              value={formTitle}
              onChangeText={setFormTitle}
              mode="outlined"
              style={[styles.formInput, { textAlign, backgroundColor: theme.colors.surface }]}
              outlineColor={theme.colors.outline}
              activeOutlineColor={BRAND_COLOR}
            />

            {/* Calendar picker */}
            {calendars.length > 0 && (
              <Menu
                visible={showCalendarMenu}
                onDismiss={() => setShowCalendarMenu(false)}
                anchor={
                  <Pressable onPress={() => setShowCalendarMenu(true)}>
                    <View pointerEvents="none">
                      <TextInput
                        label={isRTL ? 'יומן' : 'Calendar'}
                        value={getCalendarName(formCalendarId) || (isRTL ? 'יומן ראשי' : 'Main Calendar')}
                        mode="outlined"
                        editable={false}
                        style={[styles.formInput, { textAlign }]}
                        outlineColor={theme.colors.outline}
                        activeOutlineColor={BRAND_COLOR}
                        right={<TextInput.Icon icon="chevron-down" />}
                      />
                    </View>
                  </Pressable>
                }
              >
                {calendars.map(cal => (
                  <Menu.Item
                    key={cal.id}
                    title={cal.name}
                    onPress={() => { setFormCalendarId(cal.id); setShowCalendarMenu(false); }}
                  />
                ))}
              </Menu>
            )}

            {/* Connection: an event synced FROM an external calendar shows READ-ONLY provenance
                (which account + which external calendar). Local events keep the editable picker. */}
            {isExternalEvent(editingEvent) ? (
              <View style={[styles.externalSource, { backgroundColor: isDark ? theme.colors.surfaceVariant : '#f8fafc', borderColor: theme.colors.outlineVariant }]}>
                <Text style={[styles.externalSourceLabel, { color: theme.colors.onSurfaceVariant, textAlign }]}>
                  {isRTL ? 'מקור חיצוני' : 'External source'}
                </Text>
                <View style={[styles.externalSourceRow, { flexDirection: rtlRow(isRTL) }]}>
                  <MaterialCommunityIcons name="link-variant" size={16} color={theme.colors.onSurfaceVariant} />
                  <Text style={[styles.externalSourceText, { color: theme.colors.onSurface }]}>
                    {isRTL ? 'חיבור: ' : 'Connection: '}{getEventExternalConnLabel(editingEvent!) || '—'}
                  </Text>
                </View>
                <View style={[styles.externalSourceRow, { flexDirection: rtlRow(isRTL) }]}>
                  <MaterialCommunityIcons name="calendar-outline" size={16} color={theme.colors.onSurfaceVariant} />
                  <Text style={[styles.externalSourceText, { color: theme.colors.onSurface }]}>
                    {isRTL ? 'יומן חיצוני: ' : 'External calendar: '}{editingEvent?.sourceCalendarName || '—'}
                  </Text>
                </View>
              </View>
            ) : connections.length > 0 ? (
              <Menu
                visible={showConnectionMenu}
                onDismiss={() => setShowConnectionMenu(false)}
                anchor={
                  <Pressable onPress={() => setShowConnectionMenu(true)}>
                    <View pointerEvents="none">
                      <TextInput
                        label={isRTL ? 'חיבור (Google / Microsoft)' : 'Connection (Google / Microsoft)'}
                        value={getConnectionLabel(formConnectionId) || (isRTL ? '-- ללא חיבור --' : '-- No connection --')}
                        mode="outlined"
                        editable={false}
                        style={[styles.formInput, { textAlign }]}
                        outlineColor={theme.colors.outline}
                        activeOutlineColor={BRAND_COLOR}
                        right={<TextInput.Icon icon="chevron-down" />}
                      />
                    </View>
                  </Pressable>
                }
              >
                <Menu.Item
                  title={isRTL ? '-- ללא חיבור --' : '-- No connection --'}
                  onPress={() => { setFormConnectionId(''); setShowConnectionMenu(false); }}
                />
                {connections.map(conn => (
                  <Menu.Item
                    key={conn.id}
                    title={`${conn.provider === 'google' ? 'Google' : 'Microsoft'} — ${conn.email}`}
                    onPress={() => { setFormConnectionId(conn.id); setShowConnectionMenu(false); }}
                  />
                ))}
              </Menu>
            ) : null}

            {/* Start Date */}
            <Pressable onPress={() => setShowStartDatePicker(true)}>
              <View pointerEvents="none">
                <TextInput
                  label={isRTL ? 'תאריך התחלה' : 'Start Date'}
                  value={formatDisplayDate(toLocalDateStr(formStartDate))}
                  mode="outlined"
                  editable={false}
                  style={[styles.formInput, { textAlign }]}
                  outlineColor={theme.colors.outline}
                  activeOutlineColor={BRAND_COLOR}
                  right={<TextInput.Icon icon="calendar" onPress={() => setShowStartDatePicker(true)} />}
                />
              </View>
            </Pressable>

            {/* Start Time */}
            {!formAllDay && (
              <Pressable onPress={() => setShowStartTimePicker(true)}>
                <View pointerEvents="none">
                  <TextInput
                    label={isRTL ? 'שעת התחלה' : 'Start Time'}
                    value={formStartTime}
                    mode="outlined"
                    editable={false}
                    style={[styles.formInput, { textAlign }]}
                    outlineColor={theme.colors.outline}
                    activeOutlineColor={BRAND_COLOR}
                    right={<TextInput.Icon icon="clock-outline" onPress={() => setShowStartTimePicker(true)} />}
                  />
                </View>
              </Pressable>
            )}

            {/* End Date */}
            <Pressable onPress={() => setShowEndDatePicker(true)}>
              <View pointerEvents="none">
                <TextInput
                  label={isRTL ? 'תאריך סיום' : 'End Date'}
                  value={formatDisplayDate(toLocalDateStr(formEndDate))}
                  mode="outlined"
                  editable={false}
                  style={[styles.formInput, { textAlign }]}
                  outlineColor={theme.colors.outline}
                  activeOutlineColor={BRAND_COLOR}
                  right={<TextInput.Icon icon="calendar" onPress={() => setShowEndDatePicker(true)} />}
                />
              </View>
            </Pressable>

            {/* End Time */}
            {!formAllDay && (
              <Pressable onPress={() => setShowEndTimePicker(true)}>
                <View pointerEvents="none">
                  <TextInput
                    label={isRTL ? 'שעת סיום' : 'End Time'}
                    value={formEndTime}
                    mode="outlined"
                    editable={false}
                    style={[styles.formInput, { textAlign }]}
                    outlineColor={theme.colors.outline}
                    activeOutlineColor={BRAND_COLOR}
                    right={<TextInput.Icon icon="clock-outline" onPress={() => setShowEndTimePicker(true)} />}
                  />
                </View>
              </Pressable>
            )}

            {/* All Day toggle */}
            <Pressable onPress={() => setFormAllDay(!formAllDay)} style={styles.allDayRow}>
              <MaterialCommunityIcons
                name={formAllDay ? 'checkbox-marked' : 'checkbox-blank-outline'}
                size={24}
                color={BRAND_COLOR}
              />
              <Text style={[styles.allDayText, { color: theme.colors.onSurface }]}>{isRTL ? 'יום שלם' : 'All Day'}</Text>
            </Pressable>

            {/* Event color */}
            <Text style={{ color: theme.colors.onSurface, fontWeight: '600', marginBottom: 8, textAlign }}>
              {isRTL ? 'צבע האירוע' : 'Event color'}
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 14, paddingHorizontal: 2 }}>
              <Pressable
                onPress={() => setFormColor('auto')}
                style={[styles.colorSwatch, { backgroundColor: (calendars.find(c => c.id === formCalendarId)?.color) || BRAND_COLOR }, formColor === 'auto' && styles.colorSwatchSelected]}
              >
                <Text style={styles.colorSwatchAuto}>A</Text>
              </Pressable>
              {COLOR_OPTIONS.map(c => (
                <Pressable
                  key={c.id}
                  onPress={() => setFormColor(c.id)}
                  style={[styles.colorSwatch, { backgroundColor: c.dot }, formColor === c.id && styles.colorSwatchSelected]}
                >
                  {formColor === c.id && <MaterialCommunityIcons name="check" size={16} color="#fff" />}
                </Pressable>
              ))}
            </View>

            {/* More options toggle — advanced fields are collapsed by default so quick events are fast */}
            <Pressable
              onPress={() => setShowAdvanced(v => !v)}
              style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 12, marginBottom: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.outline }}
            >
              <MaterialCommunityIcons name={showAdvanced ? 'chevron-up' : 'chevron-down'} size={20} color={BRAND_COLOR} />
              <Text style={{ color: BRAND_COLOR, fontWeight: '600' }}>
                {showAdvanced ? (isRTL ? 'פחות אפשרויות' : 'Fewer options') : (isRTL ? 'אפשרויות נוספות' : 'More options')}
              </Text>
            </Pressable>

            {showAdvanced && (
              <>
            {/* Recurrence */}
            <Menu
              visible={showRecurrenceMenu}
              onDismiss={() => setShowRecurrenceMenu(false)}
              anchor={
                <Pressable onPress={() => setShowRecurrenceMenu(true)}>
                  <View pointerEvents="none">
                    <TextInput
                      label={isRTL ? 'חזרה' : 'Repeat'}
                      value={recurrenceLabel(formRecurrence, isRTL)}
                      mode="outlined"
                      editable={false}
                      style={[styles.formInput, { textAlign }]}
                      outlineColor={theme.colors.outline}
                      activeOutlineColor={BRAND_COLOR}
                      left={<TextInput.Icon icon="repeat-variant" />}
                      right={<TextInput.Icon icon="chevron-down" />}
                    />
                  </View>
                </Pressable>
              }
            >
              {RECURRENCE_KEYS.map(k => (
                <Menu.Item key={k} title={recurrenceLabel(k, isRTL)} onPress={() => { setFormRecurrence(k); setShowRecurrenceMenu(false); }} />
              ))}
            </Menu>

            {formRecurrence !== 'none' && (
              <Pressable onPress={() => setShowRecurrenceUntilPicker(true)}>
                <View pointerEvents="none">
                  <TextInput
                    label={isRTL ? 'חזרה עד (אופציונלי)' : 'Repeat until (optional)'}
                    value={formRecurrenceUntil ? formatDisplayDate(toLocalDateStr(formRecurrenceUntil)) : (isRTL ? 'ללא הגבלה' : 'No end')}
                    mode="outlined"
                    editable={false}
                    style={[styles.formInput, { textAlign }]}
                    outlineColor={theme.colors.outline}
                    activeOutlineColor={BRAND_COLOR}
                    right={<TextInput.Icon icon="calendar" />}
                  />
                </View>
              </Pressable>
            )}

            {/* Event status */}
            <Menu
              visible={showStatusMenu}
              onDismiss={() => setShowStatusMenu(false)}
              anchor={
                <Pressable onPress={() => setShowStatusMenu(true)}>
                  <View pointerEvents="none">
                    <TextInput
                      label={isRTL ? 'סטטוס' : 'Status'}
                      value={statusLabel(formStatus, isRTL)}
                      mode="outlined"
                      editable={false}
                      style={[styles.formInput, { textAlign }]}
                      outlineColor={theme.colors.outline}
                      activeOutlineColor={BRAND_COLOR}
                      left={<TextInput.Icon icon="flag-outline" />}
                      right={<TextInput.Icon icon="chevron-down" />}
                    />
                  </View>
                </Pressable>
              }
            >
              {STATUS_KEYS.map(k => (
                <Menu.Item key={k} title={statusLabel(k, isRTL)} onPress={() => { setFormStatus(k); setShowStatusMenu(false); }} />
              ))}
            </Menu>

            {/* Location */}
            <TextInput
              label={isRTL ? 'מיקום' : 'Location'}
              value={formLocation}
              onChangeText={setFormLocation}
              mode="outlined"
              style={[styles.formInput, { textAlign }]}
              outlineColor={theme.colors.outline}
              activeOutlineColor={BRAND_COLOR}
              left={<TextInput.Icon icon="map-marker-outline" />}
            />

            {/* Attendees (multiple) */}
            <View style={{ marginBottom: 12 }}>
              <Text style={{ color: theme.colors.onSurface, fontWeight: '600', marginBottom: 6, textAlign }}>
                {isRTL ? 'נמענים / משתתפים' : 'Attendees'}
              </Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <TextInput
                  label={isRTL ? 'אימייל נמען' : 'Attendee email'}
                  value={formAttendeeInput}
                  onChangeText={setFormAttendeeInput}
                  mode="outlined"
                  keyboardType="email-address"
                  autoCapitalize="none"
                  style={[styles.formInput, { flex: 1, marginBottom: 0, textAlign }]}
                  outlineColor={theme.colors.outline}
                  activeOutlineColor={BRAND_COLOR}
                  left={<TextInput.Icon icon="email-outline" />}
                  onSubmitEditing={addAttendee}
                />
                <IconButton icon="plus-circle" iconColor={BRAND_COLOR} size={28} onPress={addAttendee}  accessibilityLabel="plus circle"/>
              </View>
              {formAttendees.length > 0 && (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                  {formAttendees.map((email) => (
                    <Chip
                      key={email}
                      onClose={() => removeAttendee(email)}
                      style={{ backgroundColor: theme.colors.surfaceVariant }}
                      textStyle={{ fontSize: 12, color: theme.colors.onSurface }}
                    >
                      {email}
                    </Chip>
                  ))}
                </View>
              )}
            </View>

            {/* Add to local device calendar */}
            {!editingEvent && (
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12, paddingHorizontal: 4 }}>
                <Text style={{ color: theme.colors.onSurface, fontSize: 14 }}>
                  {isRTL ? 'הוסף ליומן המכשיר' : 'Add to device calendar'}
                </Text>
                <Switch
                  value={formAddToLocalCalendar}
                  onValueChange={setFormAddToLocalCalendar}
                  color={BRAND_COLOR}
                />
              </View>
            )}

            {/* Linked users (assignees) */}
            {orgUsers.length > 0 && (
              <View style={{ marginBottom: 12 }}>
                <Text style={{ color: theme.colors.onSurface, fontWeight: '600', marginBottom: 6, textAlign }}>
                  {isRTL ? 'שיוך משתמשים' : 'Linked users'}
                </Text>
                <Menu
                  visible={showUserMenu}
                  onDismiss={() => setShowUserMenu(false)}
                  anchor={
                    <Pressable onPress={() => setShowUserMenu(true)}>
                      <View pointerEvents="none">
                        <TextInput
                          label={isRTL ? 'הוסף משתמש' : 'Add user'}
                          value=""
                          placeholder={isRTL ? 'בחר משתמש...' : 'Pick a user...'}
                          mode="outlined"
                          editable={false}
                          style={[styles.formInput, { textAlign, marginBottom: 0 }]}
                          outlineColor={theme.colors.outline}
                          activeOutlineColor={BRAND_COLOR}
                          left={<TextInput.Icon icon="account-plus-outline" />}
                          right={<TextInput.Icon icon="chevron-down" />}
                        />
                      </View>
                    </Pressable>
                  }
                >
                  {orgUsers
                    .filter(u => !formLinkedUsers.some(sel => sel.id === (u.uID || u.userId || u.id)))
                    .map(u => {
                      const uid = u.uID || u.userId || u.id || '';
                      const uname = u.userName || u.fullname || u.name || u.email || uid;
                      return (
                        <Menu.Item
                          key={uid}
                          title={uname}
                          onPress={() => {
                            setFormLinkedUsers(prev => [...prev, { id: uid, name: uname }]);
                            setShowUserMenu(false);
                          }}
                        />
                      );
                    })}
                </Menu>
                {formLinkedUsers.length > 0 && (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                    {formLinkedUsers.map(u => (
                      <Chip
                        key={u.id}
                        icon="account"
                        onClose={() => setFormLinkedUsers(prev => prev.filter(x => x.id !== u.id))}
                        style={{ backgroundColor: theme.colors.surfaceVariant }}
                        textStyle={{ fontSize: 12, color: theme.colors.onSurface }}
                      >
                        {u.name}
                      </Chip>
                    ))}
                  </View>
                )}
              </View>
            )}

            {/* Linked Entity (free text) */}
            <TextInput
              label={isRTL ? 'שייך ל (טקסט חופשי)' : 'Related To (free text)'}
              value={formLinkedEntityName}
              onChangeText={setFormLinkedEntityName}
              mode="outlined"
              style={[styles.formInput, { textAlign }]}
              outlineColor={theme.colors.outline}
              activeOutlineColor={BRAND_COLOR}
              left={<TextInput.Icon icon="link-variant" />}
            />

            {/* Description */}
            <TextInput
              label={isRTL ? 'תיאור' : 'Description'}
              value={formDescription}
              onChangeText={setFormDescription}
              mode="outlined"
              multiline
              numberOfLines={3}
              style={[styles.formInput, { textAlign, minHeight: 80 }]}
              outlineColor={theme.colors.outline}
              activeOutlineColor={BRAND_COLOR}
            />

            {/* Shared with the calendar's team (only when the selected calendar is shared) */}
            {(() => {
              const selCal = calendars.find(c => c.id === formCalendarId);
              const calShared = !!selCal && (selCal.isShared || (Array.isArray(selCal.sharedWithUserIds) && selCal.sharedWithUserIds.length > 0));
              if (!calShared) return null;
              return (
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12, paddingHorizontal: 4 }}>
                  <Text style={{ color: theme.colors.onSurface, fontSize: 14, flex: 1 }}>
                    {isRTL ? 'משותף עם צוות היומן' : 'Shared with calendar team'}
                  </Text>
                  <Switch value={formShared} onValueChange={setFormShared} color={BRAND_COLOR} />
                </View>
              );
            })()}

            {/* Reminder */}
            <View style={styles.reminderSection}>
              <Pressable onPress={() => setFormReminderEnabled(!formReminderEnabled)} style={styles.allDayRow}>
                <MaterialCommunityIcons
                  name={formReminderEnabled ? 'checkbox-marked' : 'checkbox-blank-outline'}
                  size={24}
                  color={BRAND_COLOR}
                />
                <Text style={styles.allDayText}>{isRTL ? 'תזכורת' : 'Reminder'}</Text>
              </Pressable>
              {formReminderEnabled && (
                <Menu
                  visible={showReminderMenu}
                  onDismiss={() => setShowReminderMenu(false)}
                  anchor={
                    <Pressable onPress={() => setShowReminderMenu(true)}>
                      <Chip icon="bell-outline" style={styles.reminderChip} textStyle={{ fontSize: 13 }}>
                        {formReminderMinutes < 60
                          ? (isRTL ? `${formReminderMinutes} דקות לפני` : `${formReminderMinutes} min before`)
                          : formReminderMinutes < 1440
                            ? (isRTL ? `${formReminderMinutes / 60} שעות לפני` : `${formReminderMinutes / 60}h before`)
                            : (isRTL ? 'יום לפני' : '1 day before')}
                      </Chip>
                    </Pressable>
                  }
                >
                  {[5, 10, 15, 30, 60, 120, 1440].map(mins => (
                    <Menu.Item
                      key={mins}
                      title={mins < 60
                        ? (isRTL ? `${mins} דקות לפני` : `${mins} min before`)
                        : mins < 1440
                          ? (isRTL ? `${mins / 60} שעות לפני` : `${mins / 60}h before`)
                          : (isRTL ? 'יום לפני' : '1 day before')}
                      onPress={() => { setFormReminderMinutes(mins); setShowReminderMenu(false); }}
                    />
                  ))}
                </Menu>
              )}
            </View>
              </>
            )}

            {/* What happened with the event + its timeline (existing events only) */}
            {editingEvent && !(editingEvent as any)._isTask && (
              <EventOutcomeSection
                org={org}
                eventId={editingEvent.id}
                outcome={editingEvent.outcome || ''}
                awaiting={!(editingEvent.recurrence && editingEvent.recurrence !== 'none') && isAwaitingOutcome(editingEvent)}
                userName={meUserName()}
                isRTL={isRTL}
                onOutcomeChanged={(o) => {
                  setEvents(list => list.map(e => (e.id === editingEvent.id ? { ...e, outcome: o } : e)));
                  setEditingEvent(prev => (prev ? { ...prev, outcome: o } : prev));
                }}
              />
            )}

            {/* Action buttons */}
            <View style={styles.modalActions}>
              <Button
                mode="contained"
                onPress={handleSave}
                loading={saving}
                disabled={saving}
                buttonColor={BRAND_COLOR}
                textColor="white"
                style={styles.saveBtn}
              >
                {editingEvent ? (isRTL ? 'עדכן' : 'Update') : (isRTL ? 'צור אירוע' : 'Create Event')}
              </Button>
              <Button
                mode="outlined"
                onPress={() => setModalVisible(false)}
                textColor="#6b7280"
                style={styles.cancelBtn}
              >
                {isRTL ? 'ביטול' : 'Cancel'}
              </Button>
              {editingEvent && (
                <Button
                  mode="text"
                  onPress={() => { setModalVisible(false); handleDelete(editingEvent); }}
                  textColor="#ef4444"
                  icon="delete-outline"
                >
                  {isRTL ? 'מחק' : 'Delete'}
                </Button>
              )}
            </View>
          </ScrollView>

          {/* Date/Time Pickers — unified GambotDateTimePicker (native wheel + explicit Save) */}
          <GambotDateTimePicker
            visible={showStartDatePicker}
            mode="date"
            value={formStartDate}
            onConfirm={(date) => {
              setFormStartDate(date);
              if (date > formEndDate) setFormEndDate(date);
            }}
            onDismiss={() => setShowStartDatePicker(false)}
          />
          <GambotDateTimePicker
            visible={showStartTimePicker}
            mode="time"
            value={(() => { const [h, m] = formStartTime.split(':'); const d = new Date(formStartDate); d.setHours(parseInt(h) || 9, parseInt(m) || 0, 0, 0); return d; })()}
            onConfirm={(date) => {
              setFormStartTime(`${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`);
            }}
            onDismiss={() => setShowStartTimePicker(false)}
          />
          <GambotDateTimePicker
            visible={showEndDatePicker}
            mode="date"
            value={formEndDate}
            minimumDate={formStartDate}
            onConfirm={(date) => setFormEndDate(date)}
            onDismiss={() => setShowEndDatePicker(false)}
          />
          <GambotDateTimePicker
            visible={showEndTimePicker}
            mode="time"
            value={(() => { const [h, m] = formEndTime.split(':'); const d = new Date(formEndDate); d.setHours(parseInt(h) || 10, parseInt(m) || 0, 0, 0); return d; })()}
            onConfirm={(date) => {
              setFormEndTime(`${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`);
            }}
            onDismiss={() => setShowEndTimePicker(false)}
          />
          <GambotDateTimePicker
            visible={showRecurrenceUntilPicker}
            mode="date"
            value={formRecurrenceUntil || formEndDate}
            minimumDate={formStartDate}
            allowClear
            onConfirm={(date) => setFormRecurrenceUntil(date)}
            onClear={() => setFormRecurrenceUntil(null)}
            onDismiss={() => setShowRecurrenceUntilPicker(false)}
          />
        </Modal>
      </Portal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  centered: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: Platform.OS === 'ios' ? 50 : 16,
    paddingHorizontal: 8,
    borderBottomWidth: 1,
  },
  headerTitle: { flex: 1, fontSize: 20, fontWeight: '700', textAlign: 'center' },
  filterRow: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    paddingVertical: 10,
    gap: 8,
  },
  viewSwitchRow: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  weekStrip: { paddingHorizontal: 6, paddingBottom: 6 },
  weekDayCell: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 8,
    marginHorizontal: 2,
    borderRadius: 12,
    borderWidth: 1,
    gap: 4,
  },
  filterChipActive: { backgroundColor: BRAND_COLOR },
  filterChipTextActive: { color: 'white' },
  extFilterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 8,
    paddingHorizontal: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  externalSource: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
    padding: 10,
    marginBottom: 12,
    gap: 6,
  },
  externalSourceLabel: { fontSize: 12, fontWeight: '700', marginBottom: 2 },
  externalSourceRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  externalSourceText: { fontSize: 13, flexShrink: 1 },
  list: { flex: 1 },
  monthNav: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  monthLabel: { fontSize: 17, fontWeight: '700', textAlign: 'center' },
  todayHint: { fontSize: 12, textAlign: 'center', marginTop: -2 },
  weekRow: { paddingHorizontal: 6, paddingBottom: 4 },
  weekdayCell: { flex: 1, alignItems: 'center' },
  weekdayText: { fontSize: 12, fontWeight: '600' },
  grid: { flexWrap: 'wrap', paddingHorizontal: 6 },
  dayCell: {
    // Fallback until the grid is measured — deliberately a bit under 1/7 so 7 cells always fit.
    width: '14.2%',
    aspectRatio: 1,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    paddingTop: 4,
    justifyContent: 'flex-start',
  },
  dayNumWrap: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayNum: { fontSize: 13 },
  dotsRow: { flexDirection: 'row', alignItems: 'center', gap: 2, marginTop: 2, flexWrap: 'wrap', justifyContent: 'center' },
  dot: { width: 5, height: 5, borderRadius: 3 },
  moreDot: { fontSize: 9, fontWeight: '600' },
  dayAgenda: { paddingHorizontal: 16, paddingTop: 14 },
  dayAgendaTitle: { fontSize: 15, fontWeight: '700', marginBottom: 10 },
  listInner: { paddingHorizontal: 16, paddingTop: 12 },
  emptyState: { alignItems: 'center', justifyContent: 'center', paddingTop: 80 },
  // Compact empty state used inline under the month grid (the full 80px paddingTop left a big
  // dead gap between the grid and the day agenda when the selected day had no events).
  dayAgendaEmpty: { alignItems: 'center', justifyContent: 'center', paddingTop: 8, paddingBottom: 8 },
  emptyText: { fontSize: 15, marginTop: 12 },
  eventCard: { marginBottom: 10, borderRadius: 12, elevation: 1 },
  eventHeader: { flexDirection: 'row', alignItems: 'flex-start' },
  eventTitle: { fontSize: 16, fontWeight: '600' },
  tagChip: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 10 },
  tagChipText: { fontSize: 12, fontWeight: '700' },
  syncErrorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: dyn('line', '#fecaca'),
  },
  syncErrorText: { fontSize: 12, fontWeight: '600', flex: 1 },
  eventDate: { fontSize: 13, marginTop: 2 },
  eventDetail: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 },
  eventDetailText: { fontSize: 12 },
  fab: { position: 'absolute', bottom: 24, right: 24, backgroundColor: BRAND_COLOR, borderRadius: 28 },
  modal: {
    margin: 16,
    borderRadius: 16,
    padding: 20,
    maxHeight: '90%',
  },
  modalTitle: { fontSize: 20, fontWeight: '700', marginBottom: 16, textAlign: 'center' },
  formInput: { marginBottom: 12 },
  allDayRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12, paddingHorizontal: 4 },
  allDayText: { fontSize: 14 },
  colorSwatch: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: 'transparent' },
  colorSwatchSelected: { borderColor: '#1a1a2e' },
  colorSwatchAuto: { color: '#fff', fontWeight: '800', fontSize: 13 },
  reminderSection: { marginBottom: 12 },
  reminderChip: { alignSelf: 'flex-start', marginLeft: 32, backgroundColor: '#0f766e20' },
  modalActions: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 16, flexWrap: 'wrap' },
  saveBtn: { borderRadius: 8 },
  cancelBtn: { borderRadius: 8 },
});
