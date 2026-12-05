import { create } from 'zustand';
import {
  abortAllInFlightRequests,
  revokeAllTrackedObjectUrls,
} from '../lib/api';
import { getSavedLocalSession } from '../lib/localAuth';
import { purgePersonalStorage, readStorageJson, STORAGE_KEYS, writeStorageJson } from '../lib/storage';
import { supabase } from '../lib/supabase';
import type { AuthUserProfile, WorkspaceTab } from '../types';
import { useCheckpointStore } from './useCheckpointStore';
import { useCleanerStore } from './useCleanerStore';
import { useExamStore } from './useExamStore';
import { useProgressStore } from './useProgressStore';
import { useSelfStudyStore } from './useSelfStudyStore';
import { useStudioStore } from './useStudioStore';
import { useTextbookStore } from './useTextbookStore';
import { useTutorStore } from './useTutorStore';

export const SUBJECT_SERIES_OPTIONS = [
  'Toán 12 — Kết nối tri thức',
  'Vật lí 12 — Chân trời sáng tạo',
  'Hóa học 12 — Cánh diều',
  'Sinh học 12 — Kết nối tri thức',
  'Ngữ văn 12 — Kết nối tri thức',
  'Tiếng Anh 12 — Global Success',
];

interface AppState {
  activeTab: WorkspaceTab;
  pageHistory: WorkspaceTab[];
  selectedSubjectSeries: string;
  sidebarCollapsed: boolean;
  mobileSidebarOpen: boolean;
  uploadDrawerOpen: boolean;
  authModalOpen: boolean;
  loggedOutInSession: boolean;
  user: AuthUserProfile | null;

  navigateTo: (tab: WorkspaceTab, options?: { replace?: boolean; fromPopState?: boolean }) => void;
  setActiveTab: (tab: WorkspaceTab) => void;
  goBack: () => void;
  setSelectedSubjectSeries: (value: string) => void;
  toggleSidebarCollapsed: () => void;
  setMobileSidebarOpen: (open: boolean) => void;
  setMobileSgkDrawerOpen: (open: boolean) => void;
  setUploadDrawerOpen: (open: boolean) => void;
  setAuthModalOpen: (open: boolean) => void;
  setUser: (user: AuthUserProfile | null) => void;
  logoutAndPurge: () => Promise<void>;
}

const VALID_TABS: WorkspaceTab[] = ['tutor', 'resume', 'textbook', 'exam', 'studio', 'dashboard'];

export const AUTH_SYNC_CHANNEL = 'studysgk_auth_sync';

export function broadcastAuthSync(type: 'SIGNED_OUT' | 'ACCOUNT_SWITCH', userId?: string | null) {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const ch = new BroadcastChannel(AUTH_SYNC_CHANNEL);
    ch.postMessage({ type, userId: userId || null, timestamp: Date.now() });
    ch.close();
  } catch {
    // Ignore in environments without BroadcastChannel
  }
}

function getInitialTabFromUrl(): WorkspaceTab {
  try {
    const seg = window.location.pathname.replace(/^\/+/, '').split('/')[0] as WorkspaceTab;
    if (VALID_TABS.includes(seg)) return seg;
  } catch {
    // Ignore
  }
  return 'tutor';
}

export const useAppStore = create<AppState>((set, get) => ({
  activeTab: getInitialTabFromUrl(),
  pageHistory: [],
  selectedSubjectSeries: readStorageJson<string>(
    STORAGE_KEYS.SUBJECT_SERIES,
    SUBJECT_SERIES_OPTIONS[0]
  ),
  sidebarCollapsed: false,
  mobileSidebarOpen: false,
  uploadDrawerOpen: false,
  authModalOpen: false,
  loggedOutInSession: false,
  user: getSavedLocalSession(),

  navigateTo: (tab, options) => {
    const curr = get().activeTab;
    if (curr === tab) {
      set({ mobileSidebarOpen: false });
      return;
    }

    const nextHistory = options?.replace
      ? get().pageHistory
      : [...get().pageHistory.slice(-19), curr];

    if (!options?.fromPopState && typeof window !== 'undefined') {
      try {
        const targetPath = `/${tab}`;
        if (options?.replace) {
          window.history.replaceState({ tab }, '', targetPath);
        } else {
          window.history.pushState({ tab }, '', targetPath);
        }
      } catch {
        // Ignore in sandboxed/test environments
      }
    }

    set({
      activeTab: tab,
      pageHistory: nextHistory,
      mobileSidebarOpen: false,
    });
  },

  setActiveTab: (tab) => get().navigateTo(tab),

  goBack: () => {
    const hist = get().pageHistory;
    if (hist.length === 0) return;
    const prevTab = hist[hist.length - 1];
    const nextHist = hist.slice(0, -1);

    if (typeof window !== 'undefined') {
      try {
        window.history.replaceState({ tab: prevTab }, '', `/${prevTab}`);
      } catch {
        // Ignore
      }
    }

    set({
      activeTab: prevTab,
      pageHistory: nextHist,
      mobileSidebarOpen: false,
    });
  },

  setSelectedSubjectSeries: (selectedSubjectSeries) => {
    writeStorageJson(STORAGE_KEYS.SUBJECT_SERIES, selectedSubjectSeries);
    set({ selectedSubjectSeries });
  },

  toggleSidebarCollapsed: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  setMobileSidebarOpen: (mobileSidebarOpen) => set({ mobileSidebarOpen }),
  setMobileSgkDrawerOpen: (open) => set({ mobileSidebarOpen: open }),
  setUploadDrawerOpen: (uploadDrawerOpen) => set({ uploadDrawerOpen }),
  setAuthModalOpen: (authModalOpen) => set({ authModalOpen }),

  setUser: (user) =>
    set({
      user,
      loggedOutInSession: user ? false : get().loggedOutInSession,
    }),

  logoutAndPurge: async () => {
    abortAllInFlightRequests();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('studysgk:force-stop-media'));
    }
    revokeAllTrackedObjectUrls();

    if (supabase) {
      try {
        await supabase.auth.signOut();
      } catch {
        // Proceed with local purge regardless
      }
    }
    purgePersonalStorage();
    useTextbookStore.getState().resetStore();
    useCleanerStore.getState().resetStore();
    useExamStore.getState().resetStore();
    useTutorStore.getState().resetStore();
    useStudioStore.getState().resetStore();
    useProgressStore.getState().resetStore();
    useCheckpointStore.getState().resetStore();
    useSelfStudyStore.getState().resetStore();
    broadcastAuthSync('SIGNED_OUT', null);
    set({
      user: null,
      activeTab: 'tutor',
      pageHistory: [],
      mobileSidebarOpen: false,
      uploadDrawerOpen: false,
      authModalOpen: false,
      loggedOutInSession: true,
    });
  },
}));
