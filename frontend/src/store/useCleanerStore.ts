import { create } from 'zustand';
import {
  getCachedCleanLessons,
  upsertCachedCleanLesson,
} from '../features/textbook/indexedDbCache';
import {
  buildLocalLessonSkeleton,
  extractLessonPagesPayload,
  sortCleanLessons,
  sortTheoryBlocks,
} from '../features/textbook/textbookCleanerEngine';
import { apiPost, isBackendOnlineMisconfigured } from '../lib/api';
import { extractCleanLessonClientSide } from '../lib/clientPdfIndexer';
import { supabase } from '../lib/supabase';
import type {
  CleanLessonRecord,
  ExtractedExercise,
  FormulaCard,
  TextbookIndex,
  TheoryBlock,
} from '../types';
import { useAppStore } from './useAppStore';
import { useTextbookStore } from './useTextbookStore';

interface CleanSkeletonApiResponse {
  textbook_key: string;
  book_title: string;
  subject: string;
  lessons: CleanLessonRecord[];
}

interface CleanLessonExtractApiResponse {
  theory_blocks: TheoryBlock[];
  formula_cards: FormulaCard[];
  extracted_exercises: ExtractedExercise[];
}

const MAX_CONCURRENT_JOBS = 2;

let priorityQueue: string[] = [];
let activeRunners = 0;
let activeSessionEpoch = 0;
const inFlightPromises = new Map<string, Promise<CleanLessonRecord | null>>();
let collapseSyncTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleCollapseSyncToSupabase(collapsedChapterIds: string[]) {
  if (collapseSyncTimer) {
    clearTimeout(collapseSyncTimer);
  }
  collapseSyncTimer = setTimeout(() => {
    collapseSyncTimer = null;
    const userId = useAppStore.getState().user?.id || null;
    if (!supabase || !userId) return;
    void supabase
      .from('user_workspace_state')
      .upsert(
        {
          user_id: userId,
          collapsed_chapter_ids: collapsedChapterIds,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_id' }
      )
      .then(() => undefined, () => undefined);
  }, 800);
}

function getTextbookKeyForIndex(index: TextbookIndex): string {
  if (index.file_hash) return `pdf_${index.file_hash}`;
  const slug = `${index.subject}_${index.book_title}`
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
  return `sample_${slug || 'default'}`;
}

async function persistCleanLessonToSupabase(params: {
  textbookId: string | null;
  userId: string | null;
  lesson: CleanLessonRecord;
}): Promise<void> {
  const { textbookId, userId, lesson } = params;
  if (!supabase || !textbookId || !userId) return;

  try {
    const { data: upserted, error } = await supabase
      .from('clean_lessons')
      .upsert(
        {
          textbook_id: textbookId,
          user_id: userId,
          chapter_index: lesson.chapter_index,
          chapter_title: lesson.chapter_title,
          lesson_index: lesson.lesson_index,
          lesson_title: lesson.lesson_title,
          printed_page_start: lesson.printed_page_start,
          printed_page_end: lesson.printed_page_end,
          pdf_page_start: lesson.pdf_page_start,
          pdf_page_end: lesson.pdf_page_end,
          status: lesson.status,
          theory_blocks: lesson.theory_blocks,
          formula_cards: lesson.formula_cards,
          error_message: lesson.error_message || null,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'textbook_id,chapter_index,lesson_index' }
      )
      .select('id')
      .maybeSingle();

    if (error || !upserted?.id) return;

    const cleanLessonDbId = upserted.id as string;
    if (lesson.status === 'done') {
      await supabase
        .from('textbook_exercise_pool')
        .delete()
        .eq('clean_lesson_id', cleanLessonDbId)
        .eq('user_id', userId);

      if (lesson.extracted_exercises.length > 0) {
        await supabase.from('textbook_exercise_pool').insert(
          lesson.extracted_exercises.map((ex) => ({
            clean_lesson_id: cleanLessonDbId,
            textbook_id: textbookId,
            user_id: userId,
            exercise_index: ex.exercise_index,
            exercise_type: ex.exercise_type,
            title: ex.title,
            content: ex.content,
            source_page: ex.source_page,
          }))
        );
      }
    }
  } catch {
    // Non-fatal Supabase sync error; IndexedDB preserves full offline progress
  }
}

async function loadCleanLessonsFromSupabase(
  textbookId: string | null,
  userId: string | null
): Promise<Map<string, Partial<CleanLessonRecord>>> {
  const result = new Map<string, Partial<CleanLessonRecord>>();
  if (!supabase || !textbookId || !userId) return result;

  try {
    const { data: lessonRows } = await supabase
      .from('clean_lessons')
      .select(
        'id, chapter_index, lesson_index, status, theory_blocks, formula_cards, error_message'
      )
      .eq('textbook_id', textbookId)
      .eq('user_id', userId)
      .order('chapter_index', { ascending: true })
      .order('lesson_index', { ascending: true });

    if (!lessonRows || lessonRows.length === 0) return result;

    const { data: exRows } = await supabase
      .from('textbook_exercise_pool')
      .select('clean_lesson_id, exercise_index, exercise_type, title, content, source_page')
      .eq('textbook_id', textbookId)
      .eq('user_id', userId)
      .order('exercise_index', { ascending: true });

    const exByLessonDbId = new Map<string, ExtractedExercise[]>();
    (exRows || []).forEach((row) => {
      const key = row.clean_lesson_id as string;
      const arr = exByLessonDbId.get(key) || [];
      arr.push({
        exercise_index: Number(row.exercise_index) || arr.length + 1,
        exercise_type: (row.exercise_type || 'bai_tap') as ExtractedExercise['exercise_type'],
        title: (row.title as string) || '',
        content: (row.content as string) || '',
        source_page: Number(row.source_page) || 1,
      });
      exByLessonDbId.set(key, arr);
    });

    lessonRows.forEach((row) => {
      const orderKey = `${row.chapter_index}:${row.lesson_index}`;
      result.set(orderKey, {
        status: row.status as CleanLessonRecord['status'],
        theory_blocks: (row.theory_blocks as TheoryBlock[]) || [],
        formula_cards: (row.formula_cards as FormulaCard[]) || [],
        extracted_exercises: exByLessonDbId.get(row.id as string) || [],
        error_message: (row.error_message as string) || null,
      });
    });
  } catch {
    // Fallback cleanly to IndexedDB
  }

  return result;
}

interface CleanerState {
  activeTextbookKey: string;
  activeTextbookId: string | null;
  subject: string;
  pageOffset: number;
  orderedIds: string[];
  lessonsMap: Record<string, CleanLessonRecord>;
  selectedLessonId: string | null;
  formulaOnlyMode: boolean;
  skeletonLoading: boolean;
  examTargetLessonId: string | null;
  useReferenceExercises: boolean;
  explorerScreen: 'overview' | 'detail';
  collapsedChapterIds: string[];
  hasInitializedCollapseForBookKey: string;
  completedLessonIds: string[];
  inProgressLessonIds: string[];

  initializeNotebookFromIndex: (
    index: TextbookIndex,
    supabaseTextbookId?: string | null
  ) => Promise<void>;
  setSelectedLessonId: (lessonId: string | null) => void;
  setFormulaOnlyMode: (formulaOnly: boolean) => void;
  setExamTargetLessonId: (lessonId: string | null) => void;
  setUseReferenceExercises: (useRef: boolean) => void;
  setExplorerScreen: (screen: 'overview' | 'detail') => void;
  toggleChapterCollapsed: (chapterKey: string) => void;
  setCollapsedChapterIds: (ids: string[], markInitialized?: boolean) => void;
  hydrateCollapsedChapterIds: (ids: string[]) => void;
  markLessonInProgress: (lessonId: string) => void;
  toggleLessonCompleted: (lessonId: string) => void;
  prioritizeLesson: (lessonId: string) => Promise<CleanLessonRecord | null>;
  recleanLesson: (lessonId: string) => Promise<CleanLessonRecord | null>;
  resetStore: () => void;
}

async function processSingleLesson(lessonId: string, expectedEpoch: number): Promise<CleanLessonRecord | null> {
  const existingPromise = inFlightPromises.get(lessonId);
  if (existingPromise) return existingPromise;

  const task = (async () => {
    const state = useCleanerStore.getState();
    const lesson = state.lessonsMap[lessonId];
    if (!lesson || expectedEpoch !== activeSessionEpoch) return null;

    // Mark processing via Map update (never array.push)
    useCleanerStore.setState((s) => {
      if (s.activeTextbookKey !== state.activeTextbookKey) return s;
      const cur = s.lessonsMap[lessonId];
      if (!cur) return s;
      return {
        lessonsMap: {
          ...s.lessonsMap,
          [lessonId]: { ...cur, status: 'processing', error_message: null },
        },
      };
    });

    try {
      const tbState = useTextbookStore.getState();
      const payload = await extractLessonPagesPayload({
        lesson,
        pdfDoc: tbState.activePdfDoc,
        subject: state.subject || tbState.activeSubject,
        isScannedPdf: tbState.isScannedPdf,
      });

      let res: CleanLessonExtractApiResponse;
      if (isBackendOnlineMisconfigured()) {
        res = await extractCleanLessonClientSide({
          lesson,
          pagesText: payload.pages_text,
          pagesImages: payload.pages_images,
          subject: state.subject,
        });
      } else {
        try {
          res = await apiPost<CleanLessonExtractApiResponse>('/api/cleaner/extract-lesson', {
            lesson_id: lesson.id,
            subject: state.subject,
            chapter_index: lesson.chapter_index,
            chapter_title: lesson.chapter_title,
            lesson_index: lesson.lesson_index,
            lesson_title: lesson.lesson_title,
            next_lesson_title: lesson.next_lesson_title || null,
            pdf_page_start: lesson.pdf_page_start,
            pdf_page_end: lesson.pdf_page_end,
            printed_page_start: lesson.printed_page_start,
            printed_page_end: lesson.printed_page_end,
            page_offset: state.pageOffset,
            pages_text: payload.pages_text,
            pages_images: payload.pages_images,
          });
        } catch {
          res = await extractCleanLessonClientSide({
            lesson,
            pagesText: payload.pages_text,
            pagesImages: payload.pages_images,
            subject: state.subject,
          });
        }
      }

      if (expectedEpoch !== activeSessionEpoch) return null;

      const updated: CleanLessonRecord = {
        ...lesson,
        status: 'done',
        theory_blocks: sortTheoryBlocks(res.theory_blocks || []),
        formula_cards: res.formula_cards || [],
        extracted_exercises: res.extracted_exercises || [],
        error_message: null,
      };

      // Race-condition safe update by deterministic key ID in lessonsMap
      useCleanerStore.setState((s) => {
        if (s.activeTextbookKey !== state.activeTextbookKey) return s;
        return {
          lessonsMap: {
            ...s.lessonsMap,
            [lessonId]: updated,
          },
        };
      });

      // Immediately persist progress to IndexedDB + Supabase so F5 resumes seamlessly
      await upsertCachedCleanLesson(state.activeTextbookKey, updated);
      const userId = useAppStore.getState().user?.id || null;
      await persistCleanLessonToSupabase({
        textbookId: state.activeTextbookId,
        userId,
        lesson: updated,
      });

      return updated;
    } catch (err) {
      if (expectedEpoch !== activeSessionEpoch) return null;
      const errMsg = err instanceof Error ? err.message : 'Lỗi chuẩn hóa bài học.';
      const current = useCleanerStore.getState().lessonsMap[lessonId];
      if (!current) return null;

      const errored: CleanLessonRecord = {
        ...current,
        status: 'error',
        error_message: errMsg,
      };

      useCleanerStore.setState((s) => {
        if (s.activeTextbookKey !== state.activeTextbookKey) return s;
        return {
          lessonsMap: {
            ...s.lessonsMap,
            [lessonId]: errored,
          },
        };
      });
      await upsertCachedCleanLesson(state.activeTextbookKey, errored);
      return errored;
    } finally {
      inFlightPromises.delete(lessonId);
    }
  })();

  inFlightPromises.set(lessonId, task);
  return task;
}

function pumpBackgroundQueue(expectedEpoch: number) {
  if (expectedEpoch !== activeSessionEpoch) return;
  while (activeRunners < MAX_CONCURRENT_JOBS && priorityQueue.length > 0) {
    const nextId = priorityQueue.shift();
    if (!nextId) continue;

    const lesson = useCleanerStore.getState().lessonsMap[nextId];
    if (!lesson || lesson.status === 'done' || inFlightPromises.has(nextId)) {
      continue;
    }

    activeRunners += 1;
    void processSingleLesson(nextId, expectedEpoch).finally(() => {
      activeRunners = Math.max(0, activeRunners - 1);
      pumpBackgroundQueue(expectedEpoch);
    });
  }
}

export const useCleanerStore = create<CleanerState>((set, get) => ({
  activeTextbookKey: '',
  activeTextbookId: null,
  subject: '',
  pageOffset: 0,
  orderedIds: [],
  lessonsMap: {},
  selectedLessonId: null,
  formulaOnlyMode: false,
  skeletonLoading: false,
  examTargetLessonId: null,
  useReferenceExercises: true,
  explorerScreen: 'overview',
  collapsedChapterIds: [],
  hasInitializedCollapseForBookKey: '',
  completedLessonIds: [],
  inProgressLessonIds: [],

  initializeNotebookFromIndex: async (index, supabaseTextbookId = null) => {
    const textbookKey = getTextbookKeyForIndex(index);
    const currentState = get();

    // Avoid re-initializing identically loaded notebook unless new textbookId attached
    if (
      currentState.activeTextbookKey === textbookKey &&
      currentState.orderedIds.length > 0 &&
      (!supabaseTextbookId || currentState.activeTextbookId === supabaseTextbookId)
    ) {
      return;
    }

    activeSessionEpoch += 1;
    const epoch = activeSessionEpoch;
    priorityQueue = [];
    inFlightPromises.clear();

    const isDifferentBook = currentState.activeTextbookKey !== textbookKey;
    set({
      activeTextbookKey: textbookKey,
      activeTextbookId: supabaseTextbookId ?? null,
      subject: index.subject || 'Toán 12',
      pageOffset: index.page_offset || 0,
      skeletonLoading: true,
      ...(isDifferentBook ? { explorerScreen: 'overview' as const } : {}),
    });

    // Step 1: Build hard numeric skeleton via backend (skip fetch if online without deployed backend, instant local fallback)
    let skeleton: CleanLessonRecord[] = [];
    if (isBackendOnlineMisconfigured()) {
      skeleton = buildLocalLessonSkeleton(index, textbookKey);
    } else {
      try {
        const apiRes = await apiPost<CleanSkeletonApiResponse>('/api/cleaner/build-skeleton', {
          textbook_key: textbookKey,
          book_title: index.book_title,
          subject: index.subject,
          page_offset: index.page_offset || 0,
          num_pages: Math.max(1, index.num_pages || 100),
          chapters: index.chapters,
        });
        skeleton = sortCleanLessons(apiRes.lessons || []);
      } catch {
        skeleton = buildLocalLessonSkeleton(index, textbookKey);
      }
    }

    if (epoch !== activeSessionEpoch) return;

    // Step 2: Merge cached results from IndexedDB & Supabase so F5 resumes cleanly
    const [localMap, remoteByOrder] = await Promise.all([
      getCachedCleanLessons(textbookKey),
      loadCleanLessonsFromSupabase(supabaseTextbookId ?? null, useAppStore.getState().user?.id || null),
    ]);

    if (epoch !== activeSessionEpoch) return;

    const mergedMap: Record<string, CleanLessonRecord> = {};
    const orderedIds: string[] = [];

    skeleton.forEach((baseItem) => {
      const cachedLocal = localMap?.[baseItem.id];
      const remote = remoteByOrder.get(`${baseItem.chapter_index}:${baseItem.lesson_index}`);

      let finalItem: CleanLessonRecord = { ...baseItem };
      if (remote && remote.status === 'done') {
        finalItem = {
          ...baseItem,
          status: 'done',
          theory_blocks: sortTheoryBlocks(remote.theory_blocks || []),
          formula_cards: remote.formula_cards || [],
          extracted_exercises: remote.extracted_exercises || [],
          error_message: null,
        };
      } else if (cachedLocal && cachedLocal.status === 'done') {
        finalItem = {
          ...baseItem,
          status: 'done',
          theory_blocks: sortTheoryBlocks(cachedLocal.theory_blocks || []),
          formula_cards: cachedLocal.formula_cards || [],
          extracted_exercises: cachedLocal.extracted_exercises || [],
          error_message: null,
        };
      }

      mergedMap[finalItem.id] = finalItem;
      orderedIds.push(finalItem.id);
    });

    const userId = useAppStore.getState().user?.id || null;
    if (supabase && supabaseTextbookId && userId && skeleton.length > 0) {
      // Seed pending skeleton rows into clean_lessons
      const pendingRows = orderedIds
        .map((id) => mergedMap[id])
        .filter((item) => item.status === 'pending')
        .map((item) => ({
          textbook_id: supabaseTextbookId,
          user_id: userId,
          chapter_index: item.chapter_index,
          chapter_title: item.chapter_title,
          lesson_index: item.lesson_index,
          lesson_title: item.lesson_title,
          printed_page_start: item.printed_page_start,
          printed_page_end: item.printed_page_end,
          pdf_page_start: item.pdf_page_start,
          pdf_page_end: item.pdf_page_end,
          status: item.status,
        }));
      if (pendingRows.length > 0) {
        void supabase
          .from('clean_lessons')
          .upsert(pendingRows, { onConflict: 'textbook_id,chapter_index,lesson_index' });
      }
    }

    set({
      orderedIds,
      lessonsMap: mergedMap,
      selectedLessonId: orderedIds[0] || null,
      skeletonLoading: false,
    });

    // Enqueue remaining pending lessons in ascending order (max 2 concurrent)
    priorityQueue = orderedIds.filter((id) => mergedMap[id]?.status === 'pending');
    pumpBackgroundQueue(epoch);
  },

  setSelectedLessonId: (selectedLessonId) => set({ selectedLessonId }),
  setFormulaOnlyMode: (formulaOnlyMode) => set({ formulaOnlyMode }),
  setExamTargetLessonId: (examTargetLessonId) => set({ examTargetLessonId }),
  setUseReferenceExercises: (useReferenceExercises) => set({ useReferenceExercises }),
  setExplorerScreen: (explorerScreen) => set({ explorerScreen }),

  toggleChapterCollapsed: (chapterKey) => {
    const { collapsedChapterIds, activeTextbookKey } = get();
    const exists = collapsedChapterIds.includes(chapterKey);
    const next = exists
      ? collapsedChapterIds.filter((id) => id !== chapterKey)
      : [...collapsedChapterIds, chapterKey];
    set({
      collapsedChapterIds: next,
      hasInitializedCollapseForBookKey: activeTextbookKey || 'initialized',
    });
    scheduleCollapseSyncToSupabase(next);
  },

  setCollapsedChapterIds: (ids, markInitialized = true) => {
    const deduped = Array.from(new Set(ids));
    const { activeTextbookKey } = get();
    set({
      collapsedChapterIds: deduped,
      ...(markInitialized
        ? { hasInitializedCollapseForBookKey: activeTextbookKey || 'initialized' }
        : {}),
    });
    scheduleCollapseSyncToSupabase(deduped);
  },

  hydrateCollapsedChapterIds: (ids) => {
    const deduped = Array.from(new Set(ids));
    set({ collapsedChapterIds: deduped });
  },

  markLessonInProgress: (lessonId) => {
    const { completedLessonIds, inProgressLessonIds } = get();
    if (completedLessonIds.includes(lessonId) || inProgressLessonIds.includes(lessonId)) {
      return;
    }
    set({ inProgressLessonIds: [...inProgressLessonIds, lessonId] });
  },

  toggleLessonCompleted: (lessonId) => {
    const { completedLessonIds, inProgressLessonIds } = get();
    if (completedLessonIds.includes(lessonId)) {
      set({
        completedLessonIds: completedLessonIds.filter((id) => id !== lessonId),
      });
    } else {
      set({
        completedLessonIds: [...completedLessonIds, lessonId],
        inProgressLessonIds: inProgressLessonIds.filter((id) => id !== lessonId),
      });
    }
  },

  prioritizeLesson: async (lessonId) => {
    const lesson = get().lessonsMap[lessonId];
    if (!lesson) return null;
    if (lesson.status === 'done') return lesson;

    // Move to the very front of the Priority Queue
    priorityQueue = [lessonId, ...priorityQueue.filter((id) => id !== lessonId)];

    const existing = inFlightPromises.get(lessonId);
    if (existing) return existing;

    // Trigger immediate priority execution even if background workers are busy
    const res = await processSingleLesson(lessonId, activeSessionEpoch);
    pumpBackgroundQueue(activeSessionEpoch);
    return res;
  },

  recleanLesson: async (lessonId) => {
    const lesson = get().lessonsMap[lessonId];
    if (!lesson) return null;

    set((s) => ({
      lessonsMap: {
        ...s.lessonsMap,
        [lessonId]: {
          ...s.lessonsMap[lessonId],
          status: 'pending',
          theory_blocks: [],
          formula_cards: [],
          extracted_exercises: [],
          error_message: null,
        },
      },
    }));

    return processSingleLesson(lessonId, activeSessionEpoch);
  },

  resetStore: () => {
    activeSessionEpoch += 1;
    priorityQueue = [];
    activeRunners = 0;
    inFlightPromises.clear();
    if (collapseSyncTimer) {
      clearTimeout(collapseSyncTimer);
      collapseSyncTimer = null;
    }
    set({
      activeTextbookKey: '',
      activeTextbookId: null,
      subject: '',
      pageOffset: 0,
      orderedIds: [],
      lessonsMap: {},
      selectedLessonId: null,
      formulaOnlyMode: false,
      skeletonLoading: false,
      examTargetLessonId: null,
      useReferenceExercises: true,
      explorerScreen: 'overview',
      collapsedChapterIds: [],
      hasInitializedCollapseForBookKey: '',
      completedLessonIds: [],
      inProgressLessonIds: [],
    });
  },
}));
