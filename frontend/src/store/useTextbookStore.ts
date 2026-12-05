import type { PDFDocumentProxy } from 'pdfjs-dist';
import { create } from 'zustand';
import {
  extractPagesContext,
  findSectionInIndex,
} from '../features/textbook/smartTextbookEngine';
import { readStorageJson, removeStorageKey, STORAGE_KEYS, writeStorageJson } from '../lib/storage';
import type { ActiveStudyContext, StudySnippet, TextbookIndex } from '../types';

export interface IndexStatusState {
  state: 'idle' | 'hashing' | 'indexing' | 'ready' | 'error';
  message?: string;
  fromCache?: boolean;
}

export interface JumpToSectionParams {
  sectionId?: string | null;
  pdfPageStart?: number | null;
  pdfPageEnd?: number | null;
  printedPageRequested?: number | null;
  triggeredBy?: 'command' | 'toc' | 'tutor_tool';
}

interface TextbookState {
  cart: StudySnippet[];
  activeSubject: string;
  activeChapter: string;
  activeLesson: string;

  // Smart PDF & Auto-Index state
  activePdfDoc: PDFDocumentProxy | null;
  activePdfFileName: string;
  activePdfNumPages: number;
  currentPdfPage: number;
  isScannedPdf: boolean;
  textbookIndex: TextbookIndex | null;
  indexStatus: IndexStatusState;
  activeStudyContext: ActiveStudyContext | null;
  pendingQuizCount: number | null;
  pendingOpenTextbookId: string | null;
  pendingOpenResume: { lessonId?: string | null; pdfPage?: number | null } | null;

  addSnippet: (snippet: Omit<StudySnippet, 'id' | 'createdAt'>) => StudySnippet;
  removeSnippet: (id: string) => void;
  clearCart: () => void;
  setActiveSelection: (subject: string, chapter: string, lesson: string) => void;

  setActivePdfSession: (params: {
    pdfDoc: PDFDocumentProxy | null;
    fileName: string;
    numPages: number;
    isScanned?: boolean;
  }) => void;
  setCurrentPdfPage: (page: number) => void;
  setTextbookIndex: (index: TextbookIndex | null, isScanned?: boolean) => void;
  setIndexStatus: (status: IndexStatusState) => void;
  setActiveStudyContext: (ctx: ActiveStudyContext | null) => void;
  setPendingQuizCount: (count: number | null) => void;
  requestOpenTextbook: (
    textbookId: string | null,
    resume?: { lessonId?: string | null; pdfPage?: number | null } | null
  ) => void;
  jumpToSectionOrPage: (params: JumpToSectionParams) => Promise<ActiveStudyContext | null>;
  resetStore: () => void;
}

export const useTextbookStore = create<TextbookState>((set, get) => ({
  cart: readStorageJson<StudySnippet[]>(STORAGE_KEYS.TEXTBOOK_CART, []),
  activeSubject: '',
  activeChapter: '',
  activeLesson: '',

  activePdfDoc: null,
  activePdfFileName: '',
  activePdfNumPages: 0,
  currentPdfPage: 1,
  isScannedPdf: false,
  textbookIndex: null,
  indexStatus: { state: 'idle' },
  activeStudyContext: null,
  pendingQuizCount: null,
  pendingOpenTextbookId: null,
  pendingOpenResume: null,

  addSnippet: (snippet) => {
    const newItem: StudySnippet = {
      ...snippet,
      id: `snip_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      createdAt: Date.now(),
    };
    const nextCart = [...get().cart, newItem];
    writeStorageJson(STORAGE_KEYS.TEXTBOOK_CART, nextCart);
    set({ cart: nextCart });
    return newItem;
  },

  removeSnippet: (id) => {
    const nextCart = get().cart.filter((item) => item.id !== id);
    writeStorageJson(STORAGE_KEYS.TEXTBOOK_CART, nextCart);
    set({ cart: nextCart });
  },

  clearCart: () => {
    removeStorageKey(STORAGE_KEYS.TEXTBOOK_CART);
    set({ cart: [] });
  },

  setActiveSelection: (subject, chapter, lesson) =>
    set({ activeSubject: subject, activeChapter: chapter, activeLesson: lesson }),

  setActivePdfSession: ({ pdfDoc, fileName, numPages, isScanned = false }) =>
    set({
      activePdfDoc: pdfDoc,
      activePdfFileName: fileName,
      activePdfNumPages: numPages,
      currentPdfPage: 1,
      isScannedPdf: isScanned,
      activeStudyContext: null,
    }),

  setCurrentPdfPage: (page) => {
    const maxP = Math.max(1, get().activePdfNumPages || 1);
    set({ currentPdfPage: Math.max(1, Math.min(maxP, page)) });
  },

  setTextbookIndex: (textbookIndex, isScanned) =>
    set((state) => ({
      textbookIndex,
      isScannedPdf: isScanned ?? textbookIndex?.is_scanned ?? state.isScannedPdf,
    })),

  setIndexStatus: (indexStatus) => set({ indexStatus }),
  setActiveStudyContext: (ctx) =>
    set({
      activeStudyContext: ctx,
      ...(ctx
        ? {
            activeSubject: ctx.subject,
            activeChapter: ctx.chapterTitle,
            activeLesson: ctx.lessonTitle || ctx.sectionTitle,
          }
        : {}),
    }),
  setPendingQuizCount: (pendingQuizCount) => set({ pendingQuizCount }),
  requestOpenTextbook: (pendingOpenTextbookId, resume = null) =>
    set({ pendingOpenTextbookId, pendingOpenResume: resume ?? null }),

  jumpToSectionOrPage: async ({
    sectionId,
    pdfPageStart,
    pdfPageEnd,
    printedPageRequested,
    triggeredBy = 'command',
  }) => {
    const state = get();
    const index = state.textbookIndex;
    const section = findSectionInIndex(index, sectionId);
    const pageOffset = index?.page_offset ?? 0;

    const targetPdfStart = Math.max(
      1,
      pdfPageStart ??
        section?.pdf_page_start ??
        (printedPageRequested ? printedPageRequested + pageOffset : state.currentPdfPage || 1)
    );
    const targetPdfEnd = Math.max(
      targetPdfStart,
      pdfPageEnd ?? section?.pdf_page_end ?? targetPdfStart + 1
    );

    const printedStart = Math.max(
      1,
      printedPageRequested ?? section?.printed_page_start ?? targetPdfStart - pageOffset
    );
    const printedEnd = Math.max(
      printedStart,
      section?.printed_page_end ?? targetPdfEnd - pageOffset
    );

    const subject = index?.subject || state.activeSubject;
    const chapterTitle = section?.chapter_title || state.activePdfFileName || state.activeChapter;
    const lessonTitle = section?.lesson_title || '';
    const sectionTitle =
      section?.title ||
      (printedPageRequested
        ? `Trang sách ${printedPageRequested}${pageOffset !== 0 ? ` (Trang PDF ${targetPdfStart})` : ''}`
        : `Trang PDF ${targetPdfStart}`);

    let extractedText = '';
    let pageImages: string[] = [];
    const sourceKind: 'pdf' | 'sample' = state.activePdfDoc ? 'pdf' : 'sample';

    if (state.activePdfDoc) {
      const clampedStart = Math.min(state.activePdfDoc.numPages, targetPdfStart);
      const clampedEnd = Math.min(state.activePdfDoc.numPages, targetPdfEnd);
      set({ currentPdfPage: clampedStart });
      const extracted = await extractPagesContext(
        state.activePdfDoc,
        clampedStart,
        clampedEnd,
        state.isScannedPdf
      );
      extractedText = extracted.text;
      pageImages = extracted.images;
    }

    const nextRevision = (state.activeStudyContext?.revision ?? 0) + 1;
    const context: ActiveStudyContext = {
      revision: nextRevision,
      sourceKind,
      sectionId: section?.id || sectionId || undefined,
      subject,
      chapterTitle,
      lessonTitle,
      sectionTitle,
      printedPageStart: printedStart,
      printedPageEnd: printedEnd,
      pdfPageStart: targetPdfStart,
      pdfPageEnd: targetPdfEnd,
      pageOffset,
      extractedText,
      pageImages,
      triggeredBy,
    };

    // Replace old lesson snippets cleanly so AI never mixes previous lesson content
    const newSnippets: StudySnippet[] = [];
    if (extractedText.trim()) {
      newSnippets.push({
        id: `auto_ctx_${nextRevision}`,
        sourceType: sourceKind === 'pdf' ? 'pdf_text' : 'toc',
        subject,
        chapter: chapterTitle,
        lesson: lessonTitle || sectionTitle,
        pageNumber: targetPdfStart,
        text: extractedText,
        label: `${sectionTitle} (Tr.${printedStart})`,
        createdAt: Date.now(),
      });
    }
    pageImages.slice(0, 4).forEach((img, idx) => {
      newSnippets.push({
        id: `auto_img_${nextRevision}_${idx}`,
        sourceType: 'pdf_crop',
        subject,
        chapter: chapterTitle,
        lesson: lessonTitle || sectionTitle,
        pageNumber: targetPdfStart + idx,
        text: `Ảnh trang PDF ${targetPdfStart + idx} — ${sectionTitle}`,
        imageBase64: img,
        label: `${sectionTitle} (Ảnh tr.${targetPdfStart + idx})`,
        createdAt: Date.now(),
      });
    });

    writeStorageJson(STORAGE_KEYS.TEXTBOOK_CART, newSnippets);
    set({
      cart: newSnippets,
      activeSubject: subject,
      activeChapter: chapterTitle,
      activeLesson: lessonTitle || sectionTitle,
      activeStudyContext: context,
    });

    return context;
  },

  resetStore: () => {
    removeStorageKey(STORAGE_KEYS.TEXTBOOK_CART);
    set({
      cart: [],
      activeSubject: '',
      activeChapter: '',
      activeLesson: '',
      activePdfDoc: null,
      activePdfFileName: '',
      activePdfNumPages: 0,
      currentPdfPage: 1,
      isScannedPdf: false,
      textbookIndex: null,
      indexStatus: { state: 'idle' },
      activeStudyContext: null,
      pendingQuizCount: null,
      pendingOpenTextbookId: null,
      pendingOpenResume: null,
    });
  },
}));
