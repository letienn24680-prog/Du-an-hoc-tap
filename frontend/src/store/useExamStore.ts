import { create } from 'zustand';
import { readStorageJson, removeStorageKey, STORAGE_KEYS, writeStorageJson } from '../lib/storage';
import type {
  ExamDraft,
  ExamSubmissionResult,
  ExamTimerMode,
  GeneratedExam,
  UserAnswerValue,
} from '../types';

interface ExamState {
  currentExam: GeneratedExam | null;
  answers: Record<string, UserAnswerValue>;
  flagged: string[];
  tinHocTrack: 'cs' | 'ict' | null;
  timerMode: ExamTimerMode;
  initialQuestionIndex: number;
  autoSubmittedExpiredStrict: boolean;
  endTimeTimestamp: number | null;
  startedAt: number | null;
  lastSavedAt: number | null;
  submissionResult: ExamSubmissionResult | null;
  pendingDraft: ExamDraft | null;

  startNewExam: (exam: GeneratedExam) => void;
  hydrateFromCheckpoint: (params: {
    exam: GeneratedExam;
    answers: Record<string, UserAnswerValue>;
    flagged: string[];
    tinHocTrack: 'cs' | 'ict' | null;
    timerMode: ExamTimerMode;
    endTimeTimestamp: number | null;
    currentQuestionIndex: number;
    autoLockExpiredStrict: boolean;
  }) => void;
  resumeDraft: () => void;
  discardDraft: () => void;
  setAnswer: (questionId: string, value: UserAnswerValue) => void;
  setTinHocTrack: (track: 'cs' | 'ict') => void;
  toggleFlag: (questionId: string) => void;
  flushDraftSave: () => void;
  setSubmissionResult: (result: ExamSubmissionResult) => void;
  clearActiveExam: () => void;
  resetStore: () => void;
}

let draftDebounceTimer: number | null = null;

function writeDraftNow(state: {
  currentExam: GeneratedExam | null;
  answers: Record<string, UserAnswerValue>;
  flagged: string[];
  tinHocTrack: 'cs' | 'ict' | null;
  endTimeTimestamp: number | null;
  startedAt: number | null;
}) {
  if (!state.currentExam) return;
  const draft: ExamDraft = {
    exam: state.currentExam,
    answers: state.answers,
    flagged: state.flagged,
    tinHocTrack: state.tinHocTrack,
    endTimeTimestamp: state.endTimeTimestamp,
    startedAt: state.startedAt || Date.now(),
  };
  writeStorageJson(STORAGE_KEYS.EXAM_DRAFT, draft);
}

function scheduleDebouncedDraftSave(
  getState: () => ExamState,
  setState: (partial: Partial<ExamState>) => void
) {
  if (draftDebounceTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(draftDebounceTimer);
  }
  if (typeof window === 'undefined') {
    writeDraftNow(getState());
    return;
  }
  draftDebounceTimer = window.setTimeout(() => {
    draftDebounceTimer = null;
    const s = getState();
    if (s.currentExam && !s.submissionResult) {
      writeDraftNow(s);
      setState({ lastSavedAt: Date.now() });
    }
  }, 1000);
}

export const useExamStore = create<ExamState>((set, get) => ({
  currentExam: null,
  answers: {},
  flagged: [],
  tinHocTrack: null,
  timerMode: 'flexible',
  initialQuestionIndex: 0,
  autoSubmittedExpiredStrict: false,
  endTimeTimestamp: null,
  startedAt: null,
  lastSavedAt: null,
  submissionResult: null,
  pendingDraft: readStorageJson<ExamDraft | null>(STORAGE_KEYS.EXAM_DRAFT, null),

  startNewExam: (exam) => {
    if (draftDebounceTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(draftDebounceTimer);
      draftDebounceTimer = null;
    }
    const startedAt = Date.now();
    const timerMode: ExamTimerMode =
      exam.config.timerMode ||
      (exam.config.examMode === 'thi_thu_thpt_2026' ? 'strict' : 'flexible');
    const endTimeTimestamp = exam.config.timedMode
      ? startedAt + exam.config.durationMinutes * 60 * 1000
      : null;
    const next = {
      currentExam: exam,
      answers: {},
      flagged: [],
      tinHocTrack: null,
      timerMode,
      initialQuestionIndex: 0,
      autoSubmittedExpiredStrict: false,
      endTimeTimestamp,
      startedAt,
      lastSavedAt: startedAt,
      submissionResult: null,
      pendingDraft: null,
    };
    writeDraftNow(next);
    set(next);
  },

  hydrateFromCheckpoint: ({
    exam,
    answers,
    flagged,
    tinHocTrack,
    timerMode,
    endTimeTimestamp,
    currentQuestionIndex,
    autoLockExpiredStrict,
  }) => {
    set({
      currentExam: exam,
      answers,
      flagged,
      tinHocTrack,
      timerMode,
      endTimeTimestamp,
      initialQuestionIndex: Math.max(0, Math.min(exam.questions.length - 1, currentQuestionIndex)),
      autoSubmittedExpiredStrict: autoLockExpiredStrict,
      startedAt: Date.now(),
      lastSavedAt: Date.now(),
      submissionResult: null,
      pendingDraft: null,
    });
  },

  resumeDraft: () => {
    const draft = get().pendingDraft;
    if (!draft) return;
    set({
      currentExam: draft.exam,
      answers: draft.answers || {},
      flagged: draft.flagged || [],
      tinHocTrack: draft.tinHocTrack || null,
      timerMode: draft.exam.config.timerMode || 'flexible',
      initialQuestionIndex: 0,
      autoSubmittedExpiredStrict: false,
      endTimeTimestamp: draft.endTimeTimestamp,
      startedAt: draft.startedAt || Date.now(),
      lastSavedAt: Date.now(),
      submissionResult: null,
      pendingDraft: null,
    });
  },

  discardDraft: () => {
    if (draftDebounceTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(draftDebounceTimer);
      draftDebounceTimer = null;
    }
    removeStorageKey(STORAGE_KEYS.EXAM_DRAFT);
    set({ pendingDraft: null });
  },

  setAnswer: (questionId, value) => {
    const nextAnswers = { ...get().answers, [questionId]: value };
    set({ answers: nextAnswers });
    scheduleDebouncedDraftSave(get, set);
  },

  setTinHocTrack: (tinHocTrack) => {
    set({ tinHocTrack });
    writeDraftNow({ ...get(), tinHocTrack });
    set({ lastSavedAt: Date.now() });
  },

  toggleFlag: (questionId) => {
    const curr = get().flagged;
    const nextFlagged = curr.includes(questionId)
      ? curr.filter((id) => id !== questionId)
      : [...curr, questionId];
    set({ flagged: nextFlagged });
    scheduleDebouncedDraftSave(get, set);
  },

  flushDraftSave: () => {
    if (draftDebounceTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(draftDebounceTimer);
      draftDebounceTimer = null;
    }
    const s = get();
    if (s.currentExam && !s.submissionResult) {
      writeDraftNow(s);
      set({ lastSavedAt: Date.now() });
    }
  },

  setSubmissionResult: (result) => {
    if (draftDebounceTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(draftDebounceTimer);
      draftDebounceTimer = null;
    }
    removeStorageKey(STORAGE_KEYS.EXAM_DRAFT);
    set({ submissionResult: result, pendingDraft: null, autoSubmittedExpiredStrict: false });
  },

  clearActiveExam: () => {
    if (draftDebounceTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(draftDebounceTimer);
      draftDebounceTimer = null;
    }
    removeStorageKey(STORAGE_KEYS.EXAM_DRAFT);
    set({
      currentExam: null,
      answers: {},
      flagged: [],
      tinHocTrack: null,
      timerMode: 'flexible',
      initialQuestionIndex: 0,
      autoSubmittedExpiredStrict: false,
      endTimeTimestamp: null,
      startedAt: null,
      lastSavedAt: null,
      submissionResult: null,
      pendingDraft: null,
    });
  },

  resetStore: () => {
    if (draftDebounceTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(draftDebounceTimer);
      draftDebounceTimer = null;
    }
    removeStorageKey(STORAGE_KEYS.EXAM_DRAFT);
    set({
      currentExam: null,
      answers: {},
      flagged: [],
      tinHocTrack: null,
      timerMode: 'flexible',
      initialQuestionIndex: 0,
      autoSubmittedExpiredStrict: false,
      endTimeTimestamp: null,
      startedAt: null,
      lastSavedAt: null,
      submissionResult: null,
      pendingDraft: null,
    });
  },
}));
