import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Lead } from '../types';
import { leadsApi } from '../services/api/leads';
import { readList, cacheList, removeFromCache } from '../services/db/genericCache';
import { useAuthStore } from './authStore';

// Resolve the acting user for timeline attribution. Read from the auth store at call time (not via a
// hook) so create/update document who made the change — matching web and the cases flow.
function actingUser(): { userId: string; userName: string } {
  const u = useAuthStore.getState().user;
  return {
    userId: u?.userId || u?.uID || '',
    userName: u?.fullname || u?.name || '',
  };
}

interface LeadState {
  leads: Lead[];
  isLoading: boolean;
  searchQuery: string;
  selectedStage: string | null;
  viewMode: 'list' | 'pipeline';
  selectedLead: Lead | null;

  loadLeads: (organization: string) => Promise<void>;
  createLead: (organization: string, lead: Partial<Lead>) => Promise<string>;
  updateLead: (organization: string, lead: Partial<Lead>) => Promise<void>;
  deleteLead: (organization: string, leadId: string) => Promise<void>;
  setSearchQuery: (query: string) => void;
  setSelectedStage: (stage: string | null) => void;
  setViewMode: (mode: 'list' | 'pipeline') => void;
  setSelectedLead: (lead: Lead | null) => void;

  getFilteredLeads: () => Lead[];
  getLeadsByStage: () => Map<string, Lead[]>;
}

const VIEW_MODE_KEY = 'leads_view_mode';

export const useLeadStore = create<LeadState>((set, get) => ({
  leads: [],
  isLoading: false,
  searchQuery: '',
  selectedStage: null,
  viewMode: 'list',
  selectedLead: null,

  loadLeads: async (organization) => {
    // Instant open from the on-device cache (survives app restarts), then refresh from server.
    if (get().leads.length === 0) {
      const cached = await readList<Lead>('leads', organization);
      if (cached.length > 0 && get().leads.length === 0) {
        set({ leads: cached, isLoading: false });
      } else {
        set({ isLoading: true });
      }
    }
    try {
      const result = await leadsApi.getAll(organization, { pageSize: 5000 });
      const arr = Array.isArray(result?.data) ? result.data : (Array.isArray(result) ? result : []);
      cacheList('leads', organization, arr, (l) => l.id);
      set({ leads: arr, isLoading: false });
    } catch {
      set({ isLoading: false });
    }
  },

  createLead: async (organization, lead) => {
    try {
      const { userId, userName } = actingUser();
      const result = await leadsApi.create(organization, lead, userId, userName);
      // The API answers { Success, Message: <new lead id> } (a failure was already thrown by the API layer) — callers use the id to continue (e.g. "create a quote from this lead").
      const newId = (result?.Message || result?.message || result?.id || '') as string;
      if (newId) {
        // Add the lead the user typed (with its new id), never the raw API answer: that is not a lead and showed up as an empty row.
        const created = { ...lead, id: newId } as Lead;
        set((state) => ({ leads: [created, ...state.leads] }));
        cacheList('leads', organization, [created], (l) => l.id);
      }
      return newId;
    } catch (err) {
      throw err;
    }
  },

  updateLead: async (organization, lead) => {
    // Optimistic update - reflect immediately in UI
    const prevLeads = get().leads;
    set((state) => ({
      leads: state.leads.map((l) =>
        l.id === lead.id ? { ...l, ...lead } : l
      ),
    }));
    try {
      const { userId, userName } = actingUser();
      await leadsApi.update(organization, lead, userId, userName);
      const updated = get().leads.find((l) => l.id === lead.id);
      if (updated) cacheList('leads', organization, [updated], (l) => l.id);
    } catch (err) {
      // Revert on failure
      set({ leads: prevLeads });
      throw err;
    }
  },

  deleteLead: async (organization, leadId) => {
    try {
      await leadsApi.delete(organization, leadId);
      set((state) => ({
        leads: state.leads.filter((l) => l.id !== leadId),
      }));
      removeFromCache('leads', leadId);
    } catch (err) {
      throw err;
    }
  },

  setSearchQuery: (query) => set({ searchQuery: query }),
  setSelectedStage: (stage) => set({ selectedStage: stage }),
  setViewMode: (mode) => {
    set({ viewMode: mode });
    // Persist so the List/Board choice survives app restarts.
    AsyncStorage.setItem(VIEW_MODE_KEY, mode).catch(() => {});
  },
  setSelectedLead: (lead) => set({ selectedLead: lead }),

  getFilteredLeads: () => {
    const { leads, searchQuery, selectedStage } = get();
    let filtered = Array.isArray(leads) ? leads : [];
    if (selectedStage) {
      filtered = filtered.filter((l) => (l.stageName || l.stage) === selectedStage);
    }
    if (searchQuery.trim()) {
      const query = searchQuery.toLowerCase();
      filtered = filtered.filter(
        (l) =>
          l.title?.toLowerCase().includes(query) ||
          l.contactName?.toLowerCase().includes(query) ||
          l.phoneNumber?.includes(query) ||
          (l as any).email?.toLowerCase().includes(query) ||
          l.companyName?.toLowerCase().includes(query) ||
          l.source?.toLowerCase().includes(query) ||
          l.notes?.toLowerCase().includes(query)
      );
    }
    return filtered;
  },

  getLeadsByStage: () => {
    const { leads } = get();
    const grouped = new Map<string, Lead[]>();
    const list = Array.isArray(leads) ? leads : [];
    list.forEach((lead) => {
      const stage = lead.stageName || lead.stage || 'New';
      if (!grouped.has(stage)) grouped.set(stage, []);
      grouped.get(stage)!.push(lead);
    });
    return grouped;
  },
}));

// Restore the persisted List/Board choice once at startup.
AsyncStorage.getItem(VIEW_MODE_KEY)
  .then((v) => {
    if (v === 'list' || v === 'pipeline') useLeadStore.setState({ viewMode: v });
  })
  .catch(() => {});
