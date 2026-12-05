import { create } from 'zustand';
import { readStorageJson, removeStorageKey, STORAGE_KEYS, writeStorageJson } from '../lib/storage';
import type {
  QuestionTutorContext,
  TutorMessage,
  TutorStudyStyle,
  WhiteboardEntry,
} from '../types';

export type TutorMode = 'socratic' | 'direct';
export type VoiceTransportMode = 'live_audio' | 'standard_voice';

interface PersistedTutor {
  messages: TutorMessage[];
  whiteboard: WhiteboardEntry[];
  mode: TutorMode;
}

interface TutorState {
  messages: TutorMessage[];
  whiteboard: WhiteboardEntry[];
  mode: TutorMode;
  studyStyle: TutorStudyStyle;
  voiceTransport: VoiceTransportMode;
  autoLockMicDuringSpeech: boolean;
  questionContext: QuestionTutorContext | null;

  addMessage: (msg: Omit<TutorMessage, 'id' | 'createdAt'>) => void;
  addWhiteboardEntry: (title: string, content: string) => void;
  setMode: (mode: TutorMode) => void;
  setStudyStyle: (style: TutorStudyStyle) => void;
  setVoiceTransport: (transport: VoiceTransportMode) => void;
  setAutoLockMicDuringSpeech: (enabled: boolean) => void;
  setQuestionContext: (ctx: QuestionTutorContext | null) => void;
  compressHistoryForTopicSwitch: (previousTopicLabel: string) => void;
  clearSession: () => void;
  resetStore: () => void;
}

const initialPersisted = readStorageJson<PersistedTutor>(STORAGE_KEYS.TUTOR_HISTORY, {
  messages: [],
  whiteboard: [],
  mode: 'socratic',
});

export const useTutorStore = create<TutorState>((set, get) => ({
  messages: initialPersisted.messages,
  whiteboard: initialPersisted.whiteboard,
  mode: initialPersisted.mode || 'socratic',
  studyStyle: 'step_by_step_socratic',
  voiceTransport: 'live_audio',
  autoLockMicDuringSpeech: true,
  questionContext: null,

  addMessage: (msg) => {
    const newMsg: TutorMessage = {
      ...msg,
      id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      createdAt: Date.now(),
    };
    const nextMessages = [...get().messages, newMsg];
    set({ messages: nextMessages });
    writeStorageJson(STORAGE_KEYS.TUTOR_HISTORY, {
      messages: nextMessages.slice(-40),
      whiteboard: get().whiteboard.slice(-15),
      mode: get().mode,
    });
  },

  addWhiteboardEntry: (title, content) => {
    if (!content.trim()) return;
    const entry: WhiteboardEntry = {
      id: `wb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      title,
      content,
      createdAt: Date.now(),
    };
    const nextBoard = [...get().whiteboard, entry];
    set({ whiteboard: nextBoard });
    writeStorageJson(STORAGE_KEYS.TUTOR_HISTORY, {
      messages: get().messages.slice(-40),
      whiteboard: nextBoard.slice(-15),
      mode: get().mode,
    });
  },

  setMode: (mode) => {
    set({ mode });
    writeStorageJson(STORAGE_KEYS.TUTOR_HISTORY, {
      messages: get().messages.slice(-40),
      whiteboard: get().whiteboard.slice(-15),
      mode,
    });
  },

  setStudyStyle: (studyStyle) => set({ studyStyle }),

  setVoiceTransport: (voiceTransport) => set({ voiceTransport }),
  setAutoLockMicDuringSpeech: (autoLockMicDuringSpeech) => set({ autoLockMicDuringSpeech }),
  setQuestionContext: (questionContext) => set({ questionContext }),

  compressHistoryForTopicSwitch: (previousTopicLabel) => {
    const curr = get().messages;
    if (curr.length <= 1) return;
    const summaryMsg: TutorMessage = {
      id: `sum_${Date.now()}`,
      role: 'assistant',
      text: `[Tóm tắt bài trước: Đã học xong phần "${previousTopicLabel}" (${curr.length} lượt trao đổi).]`,
      createdAt: Date.now(),
    };
    const next = [summaryMsg];
    set({ messages: next, questionContext: null });
    writeStorageJson(STORAGE_KEYS.TUTOR_HISTORY, {
      messages: next,
      whiteboard: get().whiteboard.slice(-5),
      mode: get().mode,
    });
  },

  clearSession: () => {
    removeStorageKey(STORAGE_KEYS.TUTOR_HISTORY);
    set({ messages: [], whiteboard: [], questionContext: null });
  },

  resetStore: () => {
    removeStorageKey(STORAGE_KEYS.TUTOR_HISTORY);
    set({
      messages: [],
      whiteboard: [],
      mode: 'socratic',
      studyStyle: 'step_by_step_socratic',
      voiceTransport: 'live_audio',
      autoLockMicDuringSpeech: true,
      questionContext: null,
    });
  },
}));
