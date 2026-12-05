import { create } from 'zustand';
import { readStorageJson, removeStorageKey, STORAGE_KEYS, writeStorageJson } from '../lib/storage';
import type { FeynmanEvaluation, FlashcardItem, MindmapTreeNode } from '../types';

export type StudioSubTab = 'feynman' | 'mindmap' | 'flashcards';

interface PersistedStudio {
  feynmanText: string;
  feynmanEval: FeynmanEvaluation | null;
  mindmapTitle: string;
  mermaidCode: string;
  mindmapTree: MindmapTreeNode | null;
  flashcardsTitle: string;
  flashcards: FlashcardItem[];
}

interface StudioState extends PersistedStudio {
  activeSubTab: StudioSubTab;
  setActiveSubTab: (tab: StudioSubTab) => void;
  setFeynmanText: (text: string) => void;
  setFeynmanEval: (ev: FeynmanEvaluation | null) => void;
  setMindmapData: (title: string, mermaidCode: string, tree: MindmapTreeNode | null) => void;
  setFlashcardsData: (title: string, cards: FlashcardItem[]) => void;
  rateFlashcard: (cardId: string, rating: 'forgot' | 'almost' | 'mastered') => void;
  resetStore: () => void;
}

const DEFAULT_PERSISTED: PersistedStudio = {
  feynmanText: '',
  feynmanEval: null,
  mindmapTitle: '',
  mermaidCode: '',
  mindmapTree: null,
  flashcardsTitle: '',
  flashcards: [],
};

const initial = readStorageJson<PersistedStudio>(STORAGE_KEYS.STUDIO_STATE, DEFAULT_PERSISTED);

function persist(s: StudioState) {
  writeStorageJson(STORAGE_KEYS.STUDIO_STATE, {
    feynmanText: s.feynmanText,
    feynmanEval: s.feynmanEval,
    mindmapTitle: s.mindmapTitle,
    mermaidCode: s.mermaidCode,
    mindmapTree: s.mindmapTree,
    flashcardsTitle: s.flashcardsTitle,
    flashcards: s.flashcards,
  });
}

export const useStudioStore = create<StudioState>((set, get) => ({
  ...DEFAULT_PERSISTED,
  ...initial,
  activeSubTab: 'feynman',

  setActiveSubTab: (activeSubTab) => set({ activeSubTab }),

  setFeynmanText: (feynmanText) => {
    set({ feynmanText });
    persist(get());
  },

  setFeynmanEval: (feynmanEval) => {
    set({ feynmanEval });
    persist(get());
  },

  setMindmapData: (mindmapTitle, mermaidCode, mindmapTree) => {
    set({ mindmapTitle, mermaidCode, mindmapTree });
    persist(get());
  },

  setFlashcardsData: (flashcardsTitle, flashcards) => {
    set({ flashcardsTitle, flashcards });
    persist(get());
  },

  rateFlashcard: (cardId, rating) => {
    const nextCards = get().flashcards.map((c) => (c.id === cardId ? { ...c, rating } : c));
    set({ flashcards: nextCards });
    persist(get());
  },

  resetStore: () => {
    removeStorageKey(STORAGE_KEYS.STUDIO_STATE);
    set({ ...DEFAULT_PERSISTED, activeSubTab: 'feynman' });
  },
}));
