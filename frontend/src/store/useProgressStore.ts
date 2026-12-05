import { create } from 'zustand';
import { getLocalDateString } from '../lib/dateUtils';
import { calculateNextSM2, hashQuestionContent, type SM2Rating } from '../lib/sm2';
import { readStorageJson, removeStorageKey, STORAGE_KEYS, writeStorageJson } from '../lib/storage';
import { supabase } from '../lib/supabase';
import type { AttemptSummary, MistakeItem, MistakeReason } from '../types';

export interface RecordMistakeInput {
  sourceType: 'exam' | 'feynman';
  subject: string;
  chapter: string;
  lesson: string;
  questionText: string;
  questionData: MistakeItem['questionData'];
  userAnswerDisplay: string;
  correctAnswerDisplay: string;
  explanation: string;
  sgkQuote: string;
  mistakeReason?: MistakeReason;
}

interface ProgressState {
  attempts: AttemptSummary[];
  mistakes: MistakeItem[];
  studyDates: string[];
  hasUnsyncedGuestData: boolean;
  isSyncing: boolean;

  recordAttempt: (attempt: AttemptSummary) => void;
  upsertMistake: (input: RecordMistakeInput) => void;
  updateMistakeReason: (id: string, reason: MistakeReason) => void;
  reviewMistakeSM2: (id: string, rating: SM2Rating) => void;
  removeMistake: (id: string) => void;
  recordStudyActivityToday: () => void;
  syncGuestDataToSupabase: (userId: string) => Promise<{ syncedAttempts: number; syncedMistakes: number }>;
  loadFromSupabase: (userId: string) => Promise<void>;
  resetStore: () => void;
}

const initialAttempts = readStorageJson<AttemptSummary[]>(STORAGE_KEYS.PROGRESS_ATTEMPTS, []);
const initialMistakes = readStorageJson<MistakeItem[]>(STORAGE_KEYS.PROGRESS_MISTAKES, []);
const initialDates = readStorageJson<string[]>(STORAGE_KEYS.PROGRESS_DATES, []);

export const useProgressStore = create<ProgressState>((set, get) => ({
  attempts: initialAttempts,
  mistakes: initialMistakes,
  studyDates: initialDates,
  hasUnsyncedGuestData: initialAttempts.length > 0 || initialMistakes.length > 0,
  isSyncing: false,

  recordStudyActivityToday: () => {
    const today = getLocalDateString();
    const dates = get().studyDates;
    if (!dates.includes(today)) {
      const nextDates = [...dates, today];
      writeStorageJson(STORAGE_KEYS.PROGRESS_DATES, nextDates);
      set({ studyDates: nextDates });
    }
  },

  recordAttempt: (attempt) => {
    const nextAttempts = [attempt, ...get().attempts];
    writeStorageJson(STORAGE_KEYS.PROGRESS_ATTEMPTS, nextAttempts);
    set({ attempts: nextAttempts, hasUnsyncedGuestData: true });
    get().recordStudyActivityToday();
  },

  upsertMistake: (input) => {
    const today = getLocalDateString();
    const questionHash = hashQuestionContent(input.questionText);
    const existingList = get().mistakes;
    const idx = existingList.findIndex((m) => m.questionHash === questionHash);

    let nextMistakes: MistakeItem[];
    if (idx !== -1) {
      // Deduplicate: increment wrongCount & reset intervalDays = 1
      const existing = existingList[idx];
      const updated: MistakeItem = {
        ...existing,
        userAnswerDisplay: input.userAnswerDisplay,
        explanation: input.explanation || existing.explanation,
        sgkQuote: input.sgkQuote || existing.sgkQuote,
        wrongCount: existing.wrongCount + 1,
        intervalDays: 1,
        repetitions: 0,
        nextReviewAt: today,
      };
      nextMistakes = [...existingList];
      nextMistakes[idx] = updated;
    } else {
      const created: MistakeItem = {
        id: `mk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        questionHash,
        sourceType: input.sourceType,
        subject: input.subject || 'Chưa phân loại',
        chapter: input.chapter || 'Chưa phân loại',
        lesson: input.lesson || '',
        questionData: input.questionData,
        userAnswerDisplay: input.userAnswerDisplay,
        correctAnswerDisplay: input.correctAnswerDisplay,
        explanation: input.explanation,
        sgkQuote: input.sgkQuote,
        mistakeReason: input.mistakeReason || 'forgot_knowledge',
        wrongCount: 1,
        easeFactor: 2.5,
        intervalDays: 1,
        repetitions: 0,
        nextReviewAt: today,
        createdAt: new Date().toISOString(),
      };
      nextMistakes = [created, ...existingList];
    }

    writeStorageJson(STORAGE_KEYS.PROGRESS_MISTAKES, nextMistakes);
    set({ mistakes: nextMistakes, hasUnsyncedGuestData: true });
    get().recordStudyActivityToday();
  },

  updateMistakeReason: (id, reason) => {
    const next = get().mistakes.map((m) => (m.id === id ? { ...m, mistakeReason: reason } : m));
    writeStorageJson(STORAGE_KEYS.PROGRESS_MISTAKES, next);
    set({ mistakes: next });
  },

  reviewMistakeSM2: (id, rating) => {
    const today = getLocalDateString();
    const next = get().mistakes.map((m) => {
      if (m.id !== id) return m;
      const sm2 = calculateNextSM2(m, rating, today);
      return {
        ...m,
        ...sm2,
        lastReviewedAt: new Date().toISOString(),
      };
    });
    writeStorageJson(STORAGE_KEYS.PROGRESS_MISTAKES, next);
    set({ mistakes: next });
    get().recordStudyActivityToday();
  },

  removeMistake: (id) => {
    const next = get().mistakes.filter((m) => m.id !== id);
    writeStorageJson(STORAGE_KEYS.PROGRESS_MISTAKES, next);
    set({ mistakes: next });
  },

  syncGuestDataToSupabase: async (userId) => {
    if (!supabase) return { syncedAttempts: 0, syncedMistakes: 0 };
    set({ isSyncing: true });
    try {
      const { attempts, mistakes } = get();
      let syncedAttempts = 0;
      let syncedMistakes = 0;

      if (attempts.length > 0) {
        const rows = attempts.map((a) => ({
          user_id: userId,
          subject: a.subject,
          chapter: a.chapter,
          answers: {},
          score: a.score,
          max_score: a.maxScore,
          correct_count: a.correctCount,
          total_questions: a.totalQuestions,
          duration_seconds: a.durationSeconds,
          completed_at: a.completedAt,
        }));
        const { error } = await supabase.from('quiz_attempts').insert(rows);
        if (!error) syncedAttempts = rows.length;
      }

      if (mistakes.length > 0) {
        const rows = mistakes.map((m) => ({
          user_id: userId,
          question_hash: m.questionHash,
          source_type: m.sourceType,
          subject: m.subject,
          chapter: m.chapter,
          lesson: m.lesson,
          question_data: m.questionData,
          user_answer: { display: m.userAnswerDisplay },
          correct_answer: { display: m.correctAnswerDisplay },
          explanation: m.explanation,
          sgk_quote: m.sgkQuote,
          mistake_reason: m.mistakeReason,
          wrong_count: m.wrongCount,
          ease_factor: m.easeFactor,
          interval_days: m.intervalDays,
          repetitions: m.repetitions,
          next_review_at: m.nextReviewAt,
          last_reviewed_at: m.lastReviewedAt || null,
        }));
        const { error } = await supabase
          .from('mistake_bank')
          .upsert(rows, { onConflict: 'user_id,question_hash' });
        if (!error) syncedMistakes = rows.length;
      }

      set({ hasUnsyncedGuestData: false });
      return { syncedAttempts, syncedMistakes };
    } finally {
      set({ isSyncing: false });
    }
  },

  loadFromSupabase: async (userId) => {
    if (!supabase) return;
    const [{ data: remoteAttempts }, { data: remoteMistakes }] = await Promise.all([
      supabase
        .from('quiz_attempts')
        .select('*')
        .eq('user_id', userId)
        .order('completed_at', { ascending: false })
        .limit(100),
      supabase
        .from('mistake_bank')
        .select('*')
        .eq('user_id', userId)
        .order('next_review_at', { ascending: true })
        .limit(200),
    ]);

    if (remoteAttempts && remoteAttempts.length > 0) {
      const mapped: AttemptSummary[] = remoteAttempts.map((r) => ({
        id: r.id,
        examTitle: r.chapter || r.subject || 'Bài ôn tập',
        subject: r.subject || 'Chưa phân loại',
        chapter: r.chapter || 'Chưa phân loại',
        score: Number(r.score || 0),
        maxScore: Number(r.max_score || 1),
        correctCount: Number(r.correct_count || 0),
        totalQuestions: Number(r.total_questions || 0),
        durationSeconds: Number(r.duration_seconds || 0),
        completedAt: r.completed_at,
        localDate: getLocalDateString(new Date(r.completed_at)),
      }));
      const merged = [...get().attempts];
      const existingIds = new Set(merged.map((a) => a.id));
      mapped.forEach((m) => {
        if (!existingIds.has(m.id)) merged.push(m);
      });
      writeStorageJson(STORAGE_KEYS.PROGRESS_ATTEMPTS, merged);
      set({ attempts: merged });
    }

    if (remoteMistakes && remoteMistakes.length > 0) {
      const mappedMistakes: MistakeItem[] = remoteMistakes.map((r) => ({
        id: r.id,
        questionHash: r.question_hash,
        sourceType: r.source_type,
        subject: r.subject,
        chapter: r.chapter || '',
        lesson: r.lesson || '',
        questionData: r.question_data,
        userAnswerDisplay: r.user_answer?.display || '',
        correctAnswerDisplay: r.correct_answer?.display || '',
        explanation: r.explanation || '',
        sgkQuote: r.sgk_quote || '',
        mistakeReason: r.mistake_reason,
        wrongCount: Number(r.wrong_count || 1),
        easeFactor: Number(r.ease_factor || 2.5),
        intervalDays: Number(r.interval_days || 1),
        repetitions: Number(r.repetitions || 0),
        nextReviewAt: r.next_review_at,
        lastReviewedAt: r.last_reviewed_at || undefined,
        createdAt: r.created_at,
      }));
      const byHash = new Map<string, MistakeItem>();
      get().mistakes.forEach((m) => byHash.set(m.questionHash, m));
      mappedMistakes.forEach((m) => {
        if (!byHash.has(m.questionHash)) byHash.set(m.questionHash, m);
      });
      const mergedMistakes = Array.from(byHash.values());
      writeStorageJson(STORAGE_KEYS.PROGRESS_MISTAKES, mergedMistakes);
      set({ mistakes: mergedMistakes });
    }
  },

  resetStore: () => {
    removeStorageKey(STORAGE_KEYS.PROGRESS_ATTEMPTS);
    removeStorageKey(STORAGE_KEYS.PROGRESS_MISTAKES);
    removeStorageKey(STORAGE_KEYS.PROGRESS_DATES);
    set({
      attempts: [],
      mistakes: [],
      studyDates: [],
      hasUnsyncedGuestData: false,
      isSyncing: false,
    });
  },
}));
