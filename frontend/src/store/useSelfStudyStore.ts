import { create } from 'zustand';
import { supabase } from '../lib/supabase';
import type {
  SelectedStudySection,
  SelfStudyMode,
  TutorStudyStyle,
} from '../types';
import { useAppStore } from './useAppStore';

export const SELF_STUDY_CHECKPOINT_ITEM_ID = '00000000-0000-4000-8000-000000000501';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidUuid(value?: string | null): value is string {
  return Boolean(value && UUID_REGEX.test(value.trim()));
}

interface SelfStudyState {
  selectedStudySections: SelectedStudySection[];
  selectedStudyMode: SelfStudyMode;
  tutorStudyStyle: TutorStudyStyle;
  selectedTextbookId: string | null;

  setSelectedStudySections: (sections: SelectedStudySection[]) => void;
  addStudySection: (section: SelectedStudySection) => void;
  addStudySections: (sections: SelectedStudySection[]) => void;
  toggleStudySection: (section: SelectedStudySection) => void;
  removeStudySection: (id: string) => void;
  clearStudySections: () => void;
  setSelectedStudyMode: (mode: SelfStudyMode) => void;
  setTutorStudyStyle: (style: TutorStudyStyle) => void;
  setSelectedTextbookId: (id: string | null) => void;
  syncToSupabaseCheckpoint: (immediate?: boolean) => Promise<void>;
  hydrateFromSupabaseCheckpoint: (userId: string) => Promise<void>;
  resetStore: () => void;
}

let syncDebounceTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleSync(immediate = false) {
  if (syncDebounceTimer !== null) {
    clearTimeout(syncDebounceTimer);
    syncDebounceTimer = null;
  }
  if (immediate) {
    void useSelfStudyStore.getState().syncToSupabaseCheckpoint(true);
    return;
  }
  syncDebounceTimer = setTimeout(() => {
    syncDebounceTimer = null;
    void useSelfStudyStore.getState().syncToSupabaseCheckpoint(true);
  }, 800);
}

export const useSelfStudyStore = create<SelfStudyState>((set, get) => ({
  selectedStudySections: [],
  selectedStudyMode: 'exam',
  tutorStudyStyle: 'step_by_step_socratic',
  selectedTextbookId: null,

  setSelectedStudySections: (sections) => {
    set({ selectedStudySections: sections });
    scheduleSync();
  },

  addStudySection: (section) => {
    set((state) => {
      if (state.selectedStudySections.some((s) => s.id === section.id)) {
        return {
          selectedStudySections: state.selectedStudySections.map((s) =>
            s.id === section.id ? section : s
          ),
        };
      }
      return {
        selectedStudySections: [...state.selectedStudySections, section],
      };
    });
    scheduleSync();
  },

  addStudySections: (sections) => {
    if (sections.length === 0) return;
    set((state) => {
      const next = [...state.selectedStudySections];
      for (const sec of sections) {
        const idx = next.findIndex((item) => item.id === sec.id);
        if (idx >= 0) {
          next[idx] = sec;
        } else {
          next.push(sec);
        }
      }
      return { selectedStudySections: next };
    });
    scheduleSync();
  },

  toggleStudySection: (section) => {
    set((state) => {
      const exists = state.selectedStudySections.some((s) => s.id === section.id);
      return {
        selectedStudySections: exists
          ? state.selectedStudySections.filter((s) => s.id !== section.id)
          : [...state.selectedStudySections, section],
      };
    });
    scheduleSync();
  },

  removeStudySection: (id) => {
    set((state) => ({
      selectedStudySections: state.selectedStudySections.filter((s) => s.id !== id),
    }));
    scheduleSync();
  },

  clearStudySections: () => {
    set({ selectedStudySections: [] });
    scheduleSync();
  },

  setSelectedStudyMode: (selectedStudyMode) => {
    set({ selectedStudyMode });
    scheduleSync();
  },

  setTutorStudyStyle: (tutorStudyStyle) => {
    set({ tutorStudyStyle });
    scheduleSync();
  },

  setSelectedTextbookId: (selectedTextbookId) => {
    set({ selectedTextbookId });
    scheduleSync();
  },

  syncToSupabaseCheckpoint: async (immediate = true) => {
    if (!immediate) {
      scheduleSync(false);
      return;
    }
    const userId = useAppStore.getState().user?.id || null;
    if (!supabase || !userId) return;

    const {
      selectedStudySections,
      selectedStudyMode,
      tutorStudyStyle,
      selectedTextbookId,
    } = get();

    // Strip heavy base64 images so checkpoint_data JSONB stays compact
    const lightSections = selectedStudySections.map(
      ({ imageBase64: _img, ...rest }) => rest
    );

    const firstLabel =
      selectedStudySections[0]?.label ||
      selectedStudySections[0]?.lessonTitle ||
      'Chưa chọn phần kiến thức';
    const subtitle =
      selectedStudySections.length > 0
        ? `${selectedStudySections.length} mục: ${selectedStudySections
            .slice(0, 2)
            .map((s) => s.label)
            .join(', ')}${selectedStudySections.length > 2 ? '...' : ''}`
        : 'Chưa chọn phần kiến thức tự học';

    const resolvedTextbookId = isValidUuid(selectedTextbookId)
      ? selectedTextbookId
      : isValidUuid(selectedStudySections[0]?.textbookId)
        ? selectedStudySections[0]?.textbookId
        : null;

    try {
      await supabase.from('learning_checkpoints').upsert(
        {
          user_id: userId,
          item_type: 'study_guide',
          item_id: SELF_STUDY_CHECKPOINT_ITEM_ID,
          textbook_id: resolvedTextbookId,
          title:
            selectedStudySections.length > 0
              ? `Tự học: ${firstLabel}`.slice(0, 300)
              : 'Lộ trình tự học',
          subtitle: subtitle.slice(0, 300),
          progress_percent: selectedStudySections.length > 0 ? 15 : 0,
          status: 'in_progress',
          checkpoint_data: {
            kind: 'self_study_selection',
            selectedStudySections: lightSections,
            selectedStudyMode,
            tutorStudyStyle,
            selectedTextbookId: resolvedTextbookId,
            updatedAt: new Date().toISOString(),
          },
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_id,item_type,item_id' }
      );
    } catch {
      // Non-fatal: Zustand state remains intact across route transitions
    }
  },

  hydrateFromSupabaseCheckpoint: async (userId) => {
    if (!supabase || !userId) return;
    try {
      const { data } = await supabase
        .from('learning_checkpoints')
        .select('checkpoint_data')
        .eq('user_id', userId)
        .eq('item_type', 'study_guide')
        .eq('item_id', SELF_STUDY_CHECKPOINT_ITEM_ID)
        .maybeSingle();

      const payload = data?.checkpoint_data as
        | {
            kind?: string;
            selectedStudySections?: SelectedStudySection[];
            selectedStudyMode?: SelfStudyMode;
            tutorStudyStyle?: TutorStudyStyle;
            selectedTextbookId?: string | null;
          }
        | undefined;

      if (!payload || payload.kind !== 'self_study_selection') return;

      const currentSections = get().selectedStudySections;
      set({
        selectedStudySections:
          currentSections.length > 0
            ? currentSections
            : Array.isArray(payload.selectedStudySections)
              ? payload.selectedStudySections
              : [],
        selectedStudyMode:
          payload.selectedStudyMode === 'tutor' || payload.selectedStudyMode === 'exam'
            ? payload.selectedStudyMode
            : get().selectedStudyMode,
        tutorStudyStyle:
          payload.tutorStudyStyle === 'oral_quiz' ||
          payload.tutorStudyStyle === 'step_by_step_socratic'
            ? payload.tutorStudyStyle
            : get().tutorStudyStyle,
        selectedTextbookId:
          get().selectedTextbookId ?? payload.selectedTextbookId ?? null,
      });
    } catch {
      // Non-fatal hydration miss
    }
  },

  resetStore: () => {
    if (syncDebounceTimer !== null) {
      clearTimeout(syncDebounceTimer);
      syncDebounceTimer = null;
    }
    set({
      selectedStudySections: [],
      selectedStudyMode: 'exam',
      tutorStudyStyle: 'step_by_step_socratic',
      selectedTextbookId: null,
    });
  },
}));
