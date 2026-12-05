import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronsDownUp,
  ChevronsUpDown,
  CircleDot,
  Eye,
  FileCheck2,
  FileUp,
  FlaskConical,
  Loader2,
  MessageCircle,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { useCleanerStore } from '../../store/useCleanerStore';
import { useStudioStore } from '../../store/useStudioStore';
import { useTextbookStore } from '../../store/useTextbookStore';
import type { CleanLessonRecord, FormulaCard, TheoryBlock } from '../../types';
import { useAutoCheckpoint } from '../resume/useAutoCheckpoint';
import { CleanMarkdownMath, extractSelectionWithRawLatex } from './CleanMarkdownMath';
import { FloatingSelectionToolbar } from './FloatingSelectionToolbar';
import { KnowledgeCart } from './KnowledgeCart';
import { normalizeVietnameseText } from './pdfUtils';
import { buildCleanLessonTheorySnippets, sortTheoryBlocks } from './textbookCleanerEngine';

export interface ExplorerChapterGroup {
  key: string;
  chapterIndex: number;
  chapterTitle: string;
  volumeLabel: string | null;
  lessons: CleanLessonRecord[];
}

interface FloatingSelState {
  text: string;
  pos: { x: number; y: number };
  pageNumber?: number;
}

export interface TextbookCleanExplorerProps {
  bookTitle: string;
  bookSubtitle: string;
  isLoadingBook?: boolean;
  loadingStatusMessage?: string;
  onSwitchToPdf: () => void;
  onOpenOriginalPdf?: () => void;
}

const EXCLUDED_THEORY_PATTERNS = [
  /bài\s+tập\s+cuối\s+chương/i,
  /bài\s+tập\s+ôn\s+tập/i,
  /hoạt\s+động\s+thực\s+hành\s+(?:và\s+)?trải\s+nghiệm/i,
];

/**
 * Pure filter: strictly hides exercise-only / experiential sections from the theory TOC overview.
 */
export function isTheoryLessonVisible(title: string): boolean {
  const normalized = (title || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return false;
  return !EXCLUDED_THEORY_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function makeChapterCollapseKey(textbookKey: string, chapterIndex: number): string {
  return `${textbookKey || 'default'}::ch_${chapterIndex}`;
}

export function extractVolumeLabel(chapterTitle: string): string | null {
  const match = (chapterTitle || '')
    .normalize('NFC')
    .match(/\b(Tập\s+(?:1|2|I{1,2}))\b/i);
  if (!match) return null;
  const token = match[1].replace(/\s+/g, ' ').trim();
  if (/I{2}$/i.test(token)) return 'Tập 2';
  if (/I$/i.test(token)) return 'Tập 1';
  return token.charAt(0).toUpperCase() + token.slice(1).toLowerCase();
}

/**
 * Smart default collapse when a book has > 4 chapters:
 * keeps chapters containing `in_progress` lessons expanded (or the first chapter),
 * and collapses unstarted / long chapters.
 */
export function computeSmartInitialCollapsedChapters(
  chapters: Array<{ key: string; lessons: Array<{ id: string }> }>,
  inProgressLessonIds: string[]
): string[] {
  if (chapters.length <= 4) return [];

  const inProgressSet = new Set(inProgressLessonIds);
  const activeIndices = new Set<number>();
  chapters.forEach((ch, idx) => {
    if (ch.lessons.some((ls) => inProgressSet.has(ls.id))) {
      activeIndices.add(idx);
    }
  });
  if (activeIndices.size === 0) {
    activeIndices.add(0);
  }

  return chapters
    .filter((ch, idx) => !activeIndices.has(idx) && (ch.lessons.length >= 4 || idx > 0))
    .map((ch) => ch.key);
}

function buildTheoryBlockSnippetText(block: TheoryBlock): string {
  const parts: string[] = [`${block.section_index}. ${block.heading}`];
  block.summary_points.forEach((pt) => parts.push(`- ${pt}`));
  if (block.key_notes.length > 0) {
    parts.push(`Chú ý mở rộng: ${block.key_notes.join(' | ')}`);
  }
  return parts.join('\n');
}

function buildFormulaCardSnippetText(fc: FormulaCard): string {
  const vars = (fc.variables || [])
    .map((v) => `${v.symbol}: ${v.meaning}${v.unit ? ` (${v.unit})` : ''}`)
    .join('; ');
  const cond = fc.conditions ? `\nĐiều kiện: ${fc.conditions}` : '';
  return `Công thức ${fc.name}:\n$$${fc.latex}$$${vars ? `\nKý hiệu: ${vars}` : ''}${cond}`;
}

export const TextbookCleanExplorer: React.FC<TextbookCleanExplorerProps> = ({
  bookTitle,
  bookSubtitle,
  isLoadingBook = false,
  loadingStatusMessage,
  onSwitchToPdf,
  onOpenOriginalPdf,
}) => {
  const { user, navigateTo, setMobileSgkDrawerOpen } = useAppStore();
  const setActiveSubTab = useStudioStore((s) => s.setActiveSubTab);
  const {
    textbookIndex,
    activeSubject,
    activeStudyContext,
    addSnippet,
    clearCart,
    setActiveSelection,
    setActiveStudyContext,
  } = useTextbookStore();

  const {
    activeTextbookKey,
    activeTextbookId,
    subject,
    orderedIds,
    lessonsMap,
    selectedLessonId,
    formulaOnlyMode,
    skeletonLoading,
    explorerScreen,
    collapsedChapterIds,
    hasInitializedCollapseForBookKey,
    completedLessonIds,
    inProgressLessonIds,
    initializeNotebookFromIndex,
    setSelectedLessonId,
    setFormulaOnlyMode,
    setExamTargetLessonId,
    setExplorerScreen,
    toggleChapterCollapsed,
    setCollapsedChapterIds,
    markLessonInProgress,
    toggleLessonCompleted,
    prioritizeLesson,
    recleanLesson,
  } = useCleanerStore();

  const [searchQuery, setSearchQuery] = useState('');
  const [floatingSel, setFloatingSel] = useState<FloatingSelState | null>(null);

  useEffect(() => {
    if (textbookIndex && orderedIds.length === 0 && !skeletonLoading) {
      void initializeNotebookFromIndex(textbookIndex);
    }
  }, [textbookIndex, orderedIds.length, skeletonLoading, initializeNotebookFromIndex]);

  // Build ordered chapters & filtered theory lessons (strictly sorted by chapter_index, lesson_index)
  const chapterGroups = useMemo<ExplorerChapterGroup[]>(() => {
    const groups: ExplorerChapterGroup[] = [];
    const seen = new Map<number, ExplorerChapterGroup>();

    orderedIds.forEach((id) => {
      const ls = lessonsMap[id];
      if (!ls) return;
      if (!isTheoryLessonVisible(ls.chapter_title) || !isTheoryLessonVisible(ls.lesson_title)) {
        return;
      }
      let grp = seen.get(ls.chapter_index);
      if (!grp) {
        grp = {
          key: makeChapterCollapseKey(activeTextbookKey, ls.chapter_index),
          chapterIndex: ls.chapter_index,
          chapterTitle: ls.chapter_title,
          volumeLabel: extractVolumeLabel(ls.chapter_title),
          lessons: [],
        };
        seen.set(ls.chapter_index, grp);
        groups.push(grp);
      }
      grp.lessons.push(ls);
    });

    return groups;
  }, [orderedIds, lessonsMap, activeTextbookKey]);

  // Apply smart initial collapse once per book when > 4 chapters and user hasn't collapsed anything yet
  useEffect(() => {
    if (chapterGroups.length === 0 || !activeTextbookKey) return;
    if (hasInitializedCollapseForBookKey === activeTextbookKey) return;
    if (collapsedChapterIds.length > 0) return;

    const smartIds = computeSmartInitialCollapsedChapters(chapterGroups, inProgressLessonIds);
    if (smartIds.length > 0) {
      setCollapsedChapterIds(smartIds, true);
    } else {
      useCleanerStore.setState({ hasInitializedCollapseForBookKey: activeTextbookKey });
    }
  }, [
    chapterGroups,
    activeTextbookKey,
    hasInitializedCollapseForBookKey,
    collapsedChapterIds.length,
    inProgressLessonIds,
    setCollapsedChapterIds,
  ]);

  // Filtered lessons when searching in Screen 1
  const normalizedQuery = searchQuery.normalize('NFC').trim().toLowerCase();
  const visibleChapters = useMemo(() => {
    if (!normalizedQuery) return chapterGroups;
    return chapterGroups
      .map((ch) => {
        const chapterMatched = ch.chapterTitle.normalize('NFC').toLowerCase().includes(normalizedQuery);
        if (chapterMatched) return ch;
        const matchedLessons = ch.lessons.filter((ls) =>
          ls.lesson_title.normalize('NFC').toLowerCase().includes(normalizedQuery)
        );
        return { ...ch, lessons: matchedLessons };
      })
      .filter((ch) => ch.lessons.length > 0);
  }, [chapterGroups, normalizedQuery]);

  // Group chapters into Volumes (Tập 1, Tập 2) if detected
  const volumeSections = useMemo(() => {
    const hasExplicitVolumes = visibleChapters.some((ch) => ch.volumeLabel !== null);
    if (!hasExplicitVolumes) {
      return [{ label: null as string | null, chapters: visibleChapters }];
    }
    const sections: Array<{ label: string | null; chapters: ExplorerChapterGroup[] }> = [];
    visibleChapters.forEach((ch) => {
      const label = ch.volumeLabel || 'Phần chung';
      const last = sections[sections.length - 1];
      if (!last || last.label !== label) {
        sections.push({ label, chapters: [ch] });
      } else {
        last.chapters.push(ch);
      }
    });
    return sections;
  }, [visibleChapters]);

  const flatOrderedLessons = useMemo(
    () => chapterGroups.flatMap((ch) => ch.lessons),
    [chapterGroups]
  );

  const totalTheoryLessons = flatOrderedLessons.length;
  const completedCount = useMemo(
    () => flatOrderedLessons.filter((ls) => completedLessonIds.includes(ls.id)).length,
    [flatOrderedLessons, completedLessonIds]
  );

  const collapsedSet = useMemo(() => new Set(collapsedChapterIds), [collapsedChapterIds]);
  const allChapterKeys = useMemo(() => chapterGroups.map((ch) => ch.key), [chapterGroups]);
  const allCollapsed =
    allChapterKeys.length > 0 && allChapterKeys.every((key) => collapsedSet.has(key));

  const activeLesson = useMemo(() => {
    if (selectedLessonId && lessonsMap[selectedLessonId]) {
      return lessonsMap[selectedLessonId];
    }
    return flatOrderedLessons[0] || null;
  }, [selectedLessonId, lessonsMap, flatOrderedLessons]);

  const activeLessonIndex = useMemo(() => {
    if (!activeLesson) return -1;
    return flatOrderedLessons.findIndex((ls) => ls.id === activeLesson.id);
  }, [activeLesson, flatOrderedLessons]);

  const prevLesson = activeLessonIndex > 0 ? flatOrderedLessons[activeLessonIndex - 1] : null;
  const nextLesson =
    activeLessonIndex >= 0 && activeLessonIndex < flatOrderedLessons.length - 1
      ? flatOrderedLessons[activeLessonIndex + 1]
      : null;

  const sortedTheoryBlocks = useMemo(
    () => (activeLesson ? sortTheoryBlocks(activeLesson.theory_blocks) : []),
    [activeLesson]
  );

  // Close floating selection toolbar cleanly if switching screens
  useEffect(() => {
    setFloatingSel(null);
  }, [explorerScreen, selectedLessonId]);

  const cleanProgressPercent =
    totalTheoryLessons > 0
      ? Math.max(
          Math.round((completedCount / totalTheoryLessons) * 100),
          activeLessonIndex >= 0
            ? Math.round(((activeLessonIndex + 1) / totalTheoryLessons) * 100)
            : 10
        )
      : 10;

  useAutoCheckpoint(
    Boolean(user && activeLesson && explorerScreen === 'detail'),
    `${activeTextbookId || activeTextbookKey}_${activeLesson?.id || ''}_${completedCount}_${explorerScreen}`,
    () => {
      if (!activeLesson) return null;
      return {
        item_type: 'clean_notebook',
        item_id: activeTextbookId || activeTextbookKey || 'clean_notebook_default',
        textbook_id: activeTextbookId,
        title: bookTitle,
        subtitle: `${activeLesson.lesson_title} • Trang ${activeLesson.printed_page_start}`,
        progress_percent: cleanProgressPercent,
        status:
          totalTheoryLessons > 0 && completedCount >= totalTheoryLessons
            ? 'completed'
            : 'in_progress',
        checkpoint_data: {
          textbook_id: activeTextbookId,
          lesson_id: activeLesson.id,
          chapter_index: activeLesson.chapter_index,
          lesson_index: activeLesson.lesson_index,
          printed_page_start: activeLesson.printed_page_start,
          completed_lesson_ids: completedLessonIds,
        },
      };
    }
  );

  const openLessonDetail = (lesson: CleanLessonRecord) => {
    setSelectedLessonId(lesson.id);
    markLessonInProgress(lesson.id);
    setExplorerScreen('detail');
    if (lesson.status === 'pending') {
      void prioritizeLesson(lesson.id);
    }
  };

  const dispatchCardAction = (
    action: 'cart' | 'exam' | 'tutor' | 'mindmap',
    payload: { text: string; pageNumber?: number; label: string }
  ) => {
    const effectiveSubject = subject || activeSubject || bookSubtitle;
    const chapterTitle = activeLesson?.chapter_title || bookTitle;
    const lessonTitle = activeLesson?.lesson_title || '';

    setActiveSelection(effectiveSubject, chapterTitle, lessonTitle);
    addSnippet({
      sourceType: 'toc',
      subject: effectiveSubject,
      chapter: chapterTitle,
      lesson: lessonTitle,
      pageNumber: payload.pageNumber || activeLesson?.printed_page_start || 1,
      text: normalizeVietnameseText(payload.text),
      label: payload.label,
    });

    if (action === 'exam') {
      if (activeLesson) setExamTargetLessonId(activeLesson.id);
      navigateTo('exam');
      setMobileSgkDrawerOpen(false);
    } else if (action === 'tutor') {
      setActiveStudyContext({
        revision: (activeStudyContext?.revision ?? 0) + 1,
        sourceKind: 'self_study',
        sectionId: activeLesson?.id,
        subject: effectiveSubject,
        chapterTitle,
        lessonTitle,
        sectionTitle: payload.label,
        printedPageStart: payload.pageNumber || activeLesson?.printed_page_start || 1,
        printedPageEnd: payload.pageNumber || activeLesson?.printed_page_end || 1,
        pdfPageStart: activeLesson?.pdf_page_start || 1,
        pdfPageEnd: activeLesson?.pdf_page_end || 1,
        pageOffset: 0,
        extractedText: normalizeVietnameseText(payload.text),
        pageImages: [],
        triggeredBy: 'self_study',
        tutorStyle: 'step_by_step_socratic',
        formulaSummaryMarkdown: normalizeVietnameseText(payload.text),
        selectedLabels: [payload.label],
      });
      navigateTo('tutor');
      setMobileSgkDrawerOpen(false);
    } else if (action === 'mindmap') {
      setActiveSubTab('mindmap');
      navigateTo('studio');
      setMobileSgkDrawerOpen(false);
    }
  };

  const handleOpenExamForLesson = (lesson: CleanLessonRecord) => {
    setExamTargetLessonId(lesson.id);
    navigateTo('exam');
    setMobileSgkDrawerOpen(false);
  };

  const handleOpenTutorForLesson = async (lesson: CleanLessonRecord) => {
    const target = lesson.status === 'done' ? lesson : (await prioritizeLesson(lesson.id)) || lesson;
    const effectiveSubj = subject || activeSubject || bookSubtitle;
    const cleanSnippets = buildCleanLessonTheorySnippets(target, effectiveSubj);

    clearCart();
    setActiveSelection(effectiveSubj, target.chapter_title, target.lesson_title);

    if (cleanSnippets.length > 0) {
      cleanSnippets.forEach((snip) =>
        addSnippet({
          sourceType: snip.sourceType,
          subject: snip.subject,
          chapter: snip.chapter,
          lesson: snip.lesson,
          pageNumber: snip.pageNumber,
          text: snip.text,
          label: snip.label,
        })
      );
    } else {
      addSnippet({
        sourceType: 'toc',
        subject: effectiveSubj,
        chapter: target.chapter_title,
        lesson: target.lesson_title,
        pageNumber: target.printed_page_start,
        text: `${target.chapter_title} — ${target.lesson_title} (Trang ${target.printed_page_start}–${target.printed_page_end})`,
        label: target.lesson_title,
      });
    }

    navigateTo('tutor');
    setMobileSgkDrawerOpen(false);
  };

  const handleCardSelection = (pageNumber?: number) => {
    const sel = typeof window !== 'undefined' ? window.getSelection() : null;
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;

    const extracted = extractSelectionWithRawLatex(sel);
    if (extracted.length < 3) return;

    const rect = sel.getRangeAt(0).getBoundingClientRect();
    setFloatingSel({
      text: extracted,
      pos: { x: rect.left, y: rect.bottom + 8 },
      pageNumber,
    });
  };

  if ((isLoadingBook || skeletonLoading) && orderedIds.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <Loader2 className="h-7 w-7 animate-spin text-indigo-600" />
        <p className="text-sm font-semibold text-slate-800">
          {loadingStatusMessage || 'Đang lập khung thứ tự Sổ tay Lý thuyết & Công thức...'}
        </p>
        <p className="max-w-md text-xs text-slate-500">
          Hệ thống đang quét toàn bộ trang sách PDF và tách riêng phần Lý thuyết &amp; Công thức.
        </p>
      </div>
    );
  }

  if (orderedIds.length === 0 || chapterGroups.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-slate-500">
        <BookOpen className="h-9 w-9 text-slate-300" />
        <p className="text-sm font-semibold text-slate-700">
          Chưa có mục lục bài học để tách Sổ tay Lý thuyết.
        </p>
        <p className="max-w-md text-xs">
          Hãy mở hoặc tải file PDF SGK để hệ thống tự động đọc đủ 100% số trang, lập mục lục Chương &rarr; Bài và lọc sạch Bài tập ra kho riêng.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={onSwitchToPdf}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
          >
            <FileUp className="h-3.5 w-3.5" />
            <span>Mở hoặc tải file PDF SGK</span>
          </button>
          {onOpenOriginalPdf && (
            <button
              type="button"
              onClick={onOpenOriginalPdf}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <span>Xem Bản gốc PDF</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  const renderLessonStatusMark = (ls: CleanLessonRecord) => {
    const isCompleted = completedLessonIds.includes(ls.id);
    const isInProg = inProgressLessonIds.includes(ls.id) || selectedLessonId === ls.id;

    if (ls.status === 'processing') {
      return (
        <span
          title="AI đang lọc bài này"
          className="inline-flex shrink-0 items-center text-indigo-600"
        >
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        </span>
      );
    }
    if (isCompleted) {
      return (
        <span
          title="Đã học xong"
          className="inline-flex shrink-0 items-center text-emerald-600"
        >
          <CheckCircle2 className="h-4 w-4" />
        </span>
      );
    }
    if (isInProg) {
      return (
        <span
          title="Đang học dở"
          className="inline-flex shrink-0 items-center text-blue-600"
        >
          <CircleDot className="h-3.5 w-3.5" />
        </span>
      );
    }
    return (
      <span
        aria-hidden="true"
        className="inline-block h-2 w-2 shrink-0 rounded-full bg-slate-300"
      />
    );
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-slate-50">
      {explorerScreen === 'overview' ? (
        /* ================= MÀN HÌNH 1: TỔNG QUAN CHỦ ĐỀ / CHƯƠNG & DANH SÁCH BÀI ================= */
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* Header Bar */}
          <div className="shrink-0 border-b border-slate-200 bg-white px-4 py-3 sm:px-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="truncate text-base font-bold text-slate-900 sm:text-lg">
                    {bookTitle}
                  </h2>
                  <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-blue-700">
                    {completedCount}/{totalTheoryLessons} bài đã học
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-slate-500">
                  Mục lục Lý thuyết &amp; Công thức đã lọc sạch Bài tập • Bấm vào tên bài để học chi tiết
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative w-full sm:w-56">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Tìm nhanh tên bài..."
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-2.5 text-xs text-slate-800 outline-none transition focus:border-blue-500 focus:bg-white"
                  />
                </div>

                <button
                  type="button"
                  onClick={() =>
                    setCollapsedChapterIds(allCollapsed ? [] : allChapterKeys, true)
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
                >
                  {allCollapsed ? (
                    <>
                      <ChevronsUpDown className="h-3.5 w-3.5 text-blue-600" />
                      <span>Mở rộng tất cả</span>
                    </>
                  ) : (
                    <>
                      <ChevronsDownUp className="h-3.5 w-3.5 text-slate-600" />
                      <span>Thu gọn tất cả</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={onSwitchToPdf}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100"
                >
                  <FileUp className="h-3.5 w-3.5" />
                  <span>Đổi sách PDF</span>
                </button>
              </div>
            </div>
          </div>

          {/* 2-Column TOC Grid */}
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6">
            {visibleChapters.length === 0 ? (
              <div className="mx-auto max-w-md rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
                Không tìm thấy bài học nào khớp với &ldquo;{searchQuery}&rdquo;.
              </div>
            ) : (
              <div className="mx-auto max-w-5xl space-y-8">
                {volumeSections.map((vol, vIdx) => (
                  <section key={`${vol.label || 'main'}_${vIdx}`} className="space-y-5">
                    {vol.label && (
                      <div className="flex items-center gap-3">
                        <span className="rounded-lg bg-blue-700 px-3 py-1 text-xs font-bold uppercase tracking-wider text-white">
                          {vol.label}
                        </span>
                        <div className="h-px flex-1 bg-slate-200" />
                      </div>
                    )}

                    <div className="grid grid-cols-1 gap-x-10 gap-y-8 md:grid-cols-2">
                      {vol.chapters.map((ch) => {
                        const isCollapsed =
                          !normalizedQuery && collapsedSet.has(ch.key);
                        const chapterDoneCount = ch.lessons.filter((ls) =>
                          completedLessonIds.includes(ls.id)
                        ).length;

                        return (
                          <div
                            key={ch.key}
                            className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm transition hover:border-blue-200"
                          >
                            {/* Chapter Header with Collapsible ChevronLeft */}
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0 flex-1">
                                <h3 className="text-lg font-bold leading-snug text-blue-700">
                                  {ch.chapterTitle}
                                </h3>
                                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                                  <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700">
                                    {ch.lessons.length} bài
                                  </span>
                                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                                    {chapterDoneCount}/{ch.lessons.length} đã học
                                  </span>
                                </div>
                              </div>

                              <button
                                type="button"
                                aria-expanded={!isCollapsed}
                                aria-label="Ẩn hoặc hiện danh sách bài"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleChapterCollapsed(ch.key);
                                }}
                                className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-600 transition hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700"
                              >
                                <ChevronLeft
                                  className={`h-4 w-4 transition-transform duration-200 ${
                                    isCollapsed ? 'rotate-0' : '-rotate-90'
                                  }`}
                                />
                              </button>
                            </div>

                            {/* Ordered Lesson List inside Chapter */}
                            {!isCollapsed && (
                              <ul className="mt-4 space-y-2.5 border-t border-slate-100 pt-3">
                                {ch.lessons.map((ls) => (
                                  <li key={ls.id} className="flex items-start gap-2.5">
                                    <div className="mt-1 flex items-center justify-center">
                                      {renderLessonStatusMark(ls)}
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => openLessonDetail(ls)}
                                      className="min-w-0 flex-1 cursor-pointer text-left text-sm font-medium text-emerald-700 transition hover:text-emerald-900 hover:underline"
                                    >
                                      <span>{ls.lesson_title}</span>
                                      <span className="ml-2 text-xs font-normal text-slate-400">
                                        Tr.{ls.printed_page_start}
                                      </span>
                                    </button>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        /* ================= MÀN HÌNH 2: CHI TIẾT KIẾN THỨC TRONG BÀI ================= */
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* Top Navigation Bar */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-2 sm:px-5">
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <button
                type="button"
                onClick={() => setExplorerScreen('overview')}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700"
              >
                <ChevronLeft className="h-4 w-4" />
                <span>Mục lục</span>
              </button>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={!prevLesson}
                  onClick={() => prevLesson && openLessonDetail(prevLesson)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Bài trước</span>
                </button>
                <button
                  type="button"
                  disabled={!nextLesson}
                  onClick={() => nextLesson && openLessonDetail(nextLesson)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                >
                  <span className="hidden sm:inline">Bài tiếp</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setFormulaOnlyMode(!formulaOnlyMode)}
                aria-pressed={formulaOnlyMode}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                  formulaOnlyMode
                    ? 'border-indigo-500 bg-indigo-600 text-white shadow-sm'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                }`}
              >
                <Eye className="h-3.5 w-3.5" />
                <span>Chỉ xem Công thức</span>
              </button>

              {activeLesson && (
                <button
                  type="button"
                  disabled={activeLesson.status === 'processing'}
                  onClick={() => void recleanLesson(activeLesson.id)}
                  title="Yêu cầu AI đọc và lọc lại riêng bài này"
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${
                      activeLesson.status === 'processing' ? 'animate-spin' : ''
                    }`}
                  />
                  <span className="hidden md:inline">Lọc lại bài này</span>
                </button>
              )}

              <span className="hidden rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-medium text-slate-600 lg:inline">
                {bookSubtitle}
              </span>
            </div>
          </div>

          {/* Scrollable Lesson Content */}
          <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
            {!activeLesson ? (
              <div className="mx-auto max-w-xl rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
                Chọn một bài học từ Mục lục để xem nội dung.
              </div>
            ) : activeLesson.status === 'processing' || activeLesson.status === 'pending' ? (
              <div className="mx-auto max-w-xl rounded-2xl border border-indigo-200 bg-white p-6 text-center shadow-sm">
                <Loader2 className="mx-auto h-7 w-7 animate-spin text-indigo-600" />
                <h3 className="mt-3 text-sm font-bold text-slate-900">
                  {activeLesson.status === 'processing'
                    ? `Đang lọc Lý thuyết & Công thức cho "${activeLesson.lesson_title}"...`
                    : `Bài "${activeLesson.lesson_title}" đang chờ xử lý...`}
                </h3>
                <p className="mt-1 text-xs text-slate-500">
                  Hệ thống tự động tách bỏ phần Bài tập/Khởi động và dựng lại toàn bộ công thức KaTeX theo đúng trang SGK.
                </p>
                {activeLesson.status === 'pending' && (
                  <button
                    type="button"
                    onClick={() => void prioritizeLesson(activeLesson.id)}
                    className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>Ưu tiên đọc bài này ngay</span>
                  </button>
                )}
              </div>
            ) : activeLesson.status === 'error' ? (
              <div className="mx-auto max-w-xl rounded-2xl border border-rose-200 bg-rose-50 p-5 text-sm text-rose-900">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
                  <div>
                    <p className="font-bold">Chưa lọc được bài học này</p>
                    <p className="mt-1 text-xs text-rose-700">
                      {activeLesson.error_message ||
                        'Đã xảy ra lỗi kết nối khi đọc nội dung SGK.'}
                    </p>
                    <button
                      type="button"
                      onClick={() => void recleanLesson(activeLesson.id)}
                      className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-rose-700"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>Lọc lại bài này</span>
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="mx-auto max-w-3xl space-y-6">
                {/* Clean Exercise Separation Notice (Zero exercises rendered in theory cards) */}
                {activeLesson.extracted_exercises.length > 0 && (
                  <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2 text-xs text-emerald-900">
                    <FileCheck2 className="h-4 w-4 shrink-0 text-emerald-600" />
                    <span>
                      Đã lọc sạch{' '}
                      <strong>
                        {activeLesson.extracted_exercises.length} mục Bài tập / Luyện tập
                      </strong>{' '}
                      sang kho riêng cho phần Tạo đề ôn tập.
                    </span>
                  </div>
                )}

                {/* Formula Cards Section */}
                {activeLesson.formula_cards.length > 0 && (
                  <section className="space-y-4">
                    <div className="flex items-center justify-between">
                      <h3 className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wide text-indigo-700">
                        <FlaskConical className="h-4 w-4" />
                        <span>Công thức &amp; Quy tắc cốt lõi</span>
                      </h3>
                      <span className="text-xs font-medium text-slate-400">
                        {activeLesson.formula_cards.length} công thức
                      </span>
                    </div>

                    {activeLesson.formula_cards.map((fc, idx) => {
                      const fcText = buildFormulaCardSnippetText(fc);
                      return (
                        <div key={`${fc.name}_${idx}`} className="space-y-2">
                          <p className="text-xs font-semibold text-indigo-600">
                            {activeLesson.lesson_title} • Trang {fc.source_page}
                          </p>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <h4 className="text-xl font-bold text-slate-900">{fc.name}</h4>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  dispatchCardAction('cart', {
                                    text: fcText,
                                    pageNumber: fc.source_page,
                                    label: fc.name,
                                  })
                                }
                                className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
                              >
                                <Plus className="h-3.5 w-3.5" />
                                <span>+ Giỏ</span>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  dispatchCardAction('exam', {
                                    text: fcText,
                                    pageNumber: fc.source_page,
                                    label: fc.name,
                                  })
                                }
                                className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-indigo-700"
                              >
                                <Sparkles className="h-3.5 w-3.5" />
                                <span>Tạo đề</span>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  dispatchCardAction('tutor', {
                                    text: fcText,
                                    pageNumber: fc.source_page,
                                    label: fc.name,
                                  })
                                }
                                className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
                              >
                                <MessageCircle className="h-3.5 w-3.5" />
                                <span>Hỏi Gia sư AI</span>
                              </button>
                            </div>
                          </div>

                          <p className="text-xs text-slate-400">
                            Mẹo: Bôi đen bất kỳ đoạn chữ nào bên dưới để hiện thanh công cụ chọn nhanh.
                          </p>

                          <div
                            onMouseUp={() => handleCardSelection(fc.source_page)}
                            onTouchEnd={() => handleCardSelection(fc.source_page)}
                            className="select-text rounded-xl border border-slate-200 bg-white p-5 shadow-sm"
                          >
                            <div className="rounded-xl border border-slate-100 bg-slate-50 px-3 py-2 text-center">
                              <CleanMarkdownMath content={`$$\n${fc.latex}\n$$`} />
                            </div>

                            {fc.variables && fc.variables.length > 0 && (
                              <div className="mt-3 max-w-full overflow-x-auto">
                                <table className="w-full min-w-[320px] border-collapse text-left text-xs">
                                  <thead>
                                    <tr className="border-b border-slate-200 text-[11px] uppercase text-slate-500">
                                      <th className="py-1.5 pr-3 font-semibold">Ký hiệu</th>
                                      <th className="py-1.5 pr-3 font-semibold">Ý nghĩa</th>
                                      <th className="py-1.5 font-semibold">Đơn vị</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100 text-slate-700">
                                    {fc.variables.map((v, vIdx) => (
                                      <tr key={vIdx}>
                                        <td className="py-1.5 pr-3 font-medium">
                                          <CleanMarkdownMath
                                            content={
                                              v.symbol.includes('$') ? v.symbol : `$${v.symbol}$`
                                            }
                                          />
                                        </td>
                                        <td className="py-1.5 pr-3">{v.meaning}</td>
                                        <td className="py-1.5 text-slate-500">{v.unit || '—'}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )}

                            {fc.conditions && (
                              <div className="mt-3 rounded-lg bg-amber-50/80 px-3 py-2 text-xs text-amber-900">
                                <strong>Điều kiện:</strong>{' '}
                                <CleanMarkdownMath
                                  content={fc.conditions}
                                  className="inline-block text-xs"
                                />
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </section>
                )}

                {formulaOnlyMode && activeLesson.formula_cards.length === 0 && (
                  <div className="rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-500">
                    Bài học này chủ yếu là lý thuyết khái niệm (không có công thức ký hiệu riêng).
                  </div>
                )}

                {/* Detailed Theory Sections */}
                {!formulaOnlyMode && (
                  <section className="space-y-6">
                    {sortedTheoryBlocks.length === 0 ? (
                      <div className="rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-500">
                        Chưa có mục lý thuyết nào được trích xuất cho bài này.
                      </div>
                    ) : (
                      sortedTheoryBlocks.map((block) => {
                        const blockText = buildTheoryBlockSnippetText(block);
                        return (
                          <article
                            key={`${block.section_index}_${block.heading}`}
                            className="space-y-2"
                          >
                            {/* Purple-blue context line */}
                            <p className="text-xs font-semibold text-indigo-600">
                              {activeLesson.lesson_title} • Trang {block.source_page}
                            </p>

                            {/* Large bold section title + Action Buttons */}
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <h3 className="text-xl font-bold text-slate-900">
                                {block.heading}
                              </h3>
                              <div className="flex shrink-0 items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    dispatchCardAction('cart', {
                                      text: blockText,
                                      pageNumber: block.source_page,
                                      label: block.heading,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
                                >
                                  <Plus className="h-3.5 w-3.5" />
                                  <span>+ Giỏ</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    dispatchCardAction('exam', {
                                      text: blockText,
                                      pageNumber: block.source_page,
                                      label: block.heading,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-indigo-700"
                                >
                                  <Sparkles className="h-3.5 w-3.5" />
                                  <span>Tạo đề</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    dispatchCardAction('tutor', {
                                      text: blockText,
                                      pageNumber: block.source_page,
                                      label: block.heading,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
                                >
                                  <MessageCircle className="h-3.5 w-3.5" />
                                  <span>Hỏi Gia sư AI</span>
                                </button>
                              </div>
                            </div>

                            {/* Gray selection hint */}
                            <p className="text-xs text-slate-400">
                              Mẹo: Bôi đen bất kỳ đoạn chữ nào bên dưới để hiện thanh công cụ chọn nhanh.
                            </p>

                            {/* Clean Theory Card */}
                            <div
                              onMouseUp={() => handleCardSelection(block.source_page)}
                              onTouchEnd={() => handleCardSelection(block.source_page)}
                              className="select-text rounded-xl border border-slate-200 bg-white p-5 shadow-sm"
                            >
                              {block.summary_points.length > 0 && (
                                <div className="space-y-2.5">
                                  {block.summary_points.map((pt, pIdx) => {
                                    const trimmed = pt.trim();
                                    const isLeadLabel =
                                      /^(định\s+l[íý]|định\s+nghĩa|hệ\s+quả|tính\s+chất|quy\s+tắc|công\s+thức)\s*:/i.test(
                                        trimmed
                                      );
                                    if (isLeadLabel) {
                                      return (
                                        <div key={pIdx}>
                                          <CleanMarkdownMath content={trimmed} />
                                        </div>
                                      );
                                    }
                                    return (
                                      <div key={pIdx} className="flex items-start gap-2.5">
                                        <span className="mt-2.5 h-1.5 w-1.5 shrink-0 rounded-full bg-blue-500" />
                                        <div className="min-w-0 flex-1">
                                          <CleanMarkdownMath content={trimmed} />
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              )}

                              {block.key_notes.length > 0 && (
                                <div className="mt-4 space-y-1.5 border-t border-slate-100 pt-3">
                                  {block.key_notes.map((note, nIdx) => {
                                    const hasLabel = /^(chú\s+ý|lưu\s+ý|ghi\s+nhớ)/i.test(
                                      note.trim()
                                    );
                                    const formatted = hasLabel
                                      ? note.trim()
                                      : `**Chú ý mở rộng:** ${note.trim()}`;
                                    return (
                                      <CleanMarkdownMath
                                        key={nIdx}
                                        content={formatted}
                                        className="text-slate-700"
                                      />
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          </article>
                        );
                      })
                    )}
                  </section>
                )}

                {/* Bottom Lesson Actions */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
                  <button
                    type="button"
                    onClick={() => toggleLessonCompleted(activeLesson.id)}
                    className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
                      completedLessonIds.includes(activeLesson.id)
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    <span>
                      {completedLessonIds.includes(activeLesson.id)
                        ? 'Đã hoàn thành bài này'
                        : 'Đánh dấu đã học xong'}
                    </span>
                  </button>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleOpenExamForLesson(activeLesson)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white shadow-sm hover:bg-indigo-700"
                    >
                      <Sparkles className="h-4 w-4" />
                      <span>Làm đề ôn tập bài này</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleOpenTutorForLesson(activeLesson)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-white px-4 py-2 text-xs font-bold text-indigo-700 hover:bg-indigo-50"
                    >
                      <MessageCircle className="h-4 w-4" />
                      <span>Học vấn đáp bài này</span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Sticky Bottom Knowledge Cart */}
      <KnowledgeCart />

      {/* Floating Selection Toolbar Preserving Raw LaTeX */}
      <FloatingSelectionToolbar
        position={floatingSel?.pos || null}
        previewText={floatingSel?.text || ''}
        onClose={() => setFloatingSel(null)}
        onAddToCart={() => {
          if (!floatingSel) return;
          dispatchCardAction('cart', {
            text: floatingSel.text,
            pageNumber: floatingSel.pageNumber,
            label:
              floatingSel.text.slice(0, 36) + (floatingSel.text.length > 36 ? '...' : ''),
          });
          setFloatingSel(null);
        }}
        onCreateExam={() => {
          if (!floatingSel) return;
          dispatchCardAction('exam', {
            text: floatingSel.text,
            pageNumber: floatingSel.pageNumber,
            label:
              floatingSel.text.slice(0, 36) + (floatingSel.text.length > 36 ? '...' : ''),
          });
          setFloatingSel(null);
        }}
        onAskTutor={() => {
          if (!floatingSel) return;
          dispatchCardAction('tutor', {
            text: floatingSel.text,
            pageNumber: floatingSel.pageNumber,
            label:
              floatingSel.text.slice(0, 36) + (floatingSel.text.length > 36 ? '...' : ''),
          });
          setFloatingSel(null);
        }}
        onCreateMindmap={() => {
          if (!floatingSel) return;
          dispatchCardAction('mindmap', {
            text: floatingSel.text,
            pageNumber: floatingSel.pageNumber,
            label:
              floatingSel.text.slice(0, 36) + (floatingSel.text.length > 36 ? '...' : ''),
          });
          setFloatingSel(null);
        }}
      />
    </div>
  );
};
