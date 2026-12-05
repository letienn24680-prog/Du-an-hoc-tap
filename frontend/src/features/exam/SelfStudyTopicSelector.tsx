import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookMarked,
  BookOpen,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  FileText,
  FileUp,
  Layers,
  Loader2,
  Plus,
  Search,
  ShoppingBag,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAppStore } from '../../store/useAppStore';
import { useCleanerStore } from '../../store/useCleanerStore';
import { useSelfStudyStore } from '../../store/useSelfStudyStore';
import { useTextbookStore } from '../../store/useTextbookStore';
import type {
  ActiveStudyContext,
  CleanLessonRecord,
  FormulaCard,
  SelectedStudySection,
  StudySnippet,
  TheoryBlock,
  TutorStudyStyle,
} from '../../types';
import type { ApiSnippetPayload } from '../textbook/StudySourceSelector';
import {
  isTheoryLessonTitle,
  sortCleanLessons,
  sortTheoryBlocks,
} from '../textbook/textbookCleanerEngine';
import { autoSelectLessonsForMode } from './examMatrixHelper';

interface SelectableBookOption {
  id: string;
  title: string;
  subject: string;
  book_series?: string | null;
  grade?: string | null;
  source: 'cloud' | 'active';
}

interface BookMeta {
  textbookId?: string | null;
  textbookTitle?: string;
  subject?: string;
}

function formatFormulaCardsMarkdown(cards: FormulaCard[]): string {
  if (!cards || cards.length === 0) return '';
  return cards
    .map((f) => {
      const vars = (f.variables || [])
        .map((v) => `${v.symbol}: ${v.meaning}${v.unit ? ` (${v.unit})` : ''}`)
        .join('; ');
      return [
        `- **${f.name}**: $$${f.latex}$$`,
        vars ? `  - Biến số: ${vars}` : '',
        f.conditions ? `  - Điều kiện: ${f.conditions}` : '',
      ]
        .filter(Boolean)
        .join('\n');
    })
    .join('\n');
}

function formatTheoryBlockText(block: TheoryBlock): string {
  const parts: string[] = [];
  if (block.heading) parts.push(`### ${block.heading}`);
  (block.summary_points || []).forEach((pt) => {
    if (pt.trim()) parts.push(`- ${pt.trim()}`);
  });
  (block.key_notes || []).forEach((kn) => {
    if (kn.trim()) parts.push(`> Ghi chú: ${kn.trim()}`);
  });
  return parts.join('\n');
}

export function buildLessonSectionItem(
  lesson: CleanLessonRecord,
  meta: BookMeta = {}
): SelectedStudySection {
  const chapterLabel = lesson.chapter_title || `Chương ${lesson.chapter_index}`;
  const lessonLabel = lesson.lesson_title || `Bài ${lesson.lesson_index}`;
  const blocks = sortTheoryBlocks(lesson.theory_blocks || []);
  const cards = lesson.formula_cards || [];

  const blockTexts = blocks.map(formatTheoryBlockText).filter(Boolean);
  const formulaMarkdown = formatFormulaCardsMarkdown(cards);

  const combinedParts = [
    `Bài học: ${chapterLabel} — ${lessonLabel} (Trang ${lesson.printed_page_start}–${lesson.printed_page_end})`,
    ...blockTexts,
    formulaMarkdown ? `Công thức trọng tâm:\n${formulaMarkdown}` : '',
  ].filter(Boolean);

  const label = `Bài ${lesson.lesson_index}: ${lessonLabel}`;

  return {
    id: `lesson:${meta.textbookId || lesson.textbook_id || 'local'}:${lesson.id}`,
    source: 'textbook_lesson',
    textbookId: meta.textbookId ?? lesson.textbook_id ?? null,
    textbookTitle: meta.textbookTitle,
    subject: meta.subject,
    chapterIndex: lesson.chapter_index,
    chapterTitle: chapterLabel,
    lessonId: lesson.id,
    lessonIndex: lesson.lesson_index,
    lessonTitle: lessonLabel,
    printedPageStart: lesson.printed_page_start,
    printedPageEnd: lesson.printed_page_end,
    pdfPageStart: lesson.pdf_page_start,
    pdfPageEnd: lesson.pdf_page_end,
    contentText: combinedParts.join('\n\n'),
    formulaSummary: formulaMarkdown || undefined,
    formulaCards: cards,
    label,
  };
}

export function buildTheoryBlockSectionItem(
  lesson: CleanLessonRecord,
  block: TheoryBlock,
  meta: BookMeta = {}
): SelectedStudySection {
  const chapterLabel = lesson.chapter_title || `Chương ${lesson.chapter_index}`;
  const lessonLabel = lesson.lesson_title || `Bài ${lesson.lesson_index}`;
  const matchingFormulas = (lesson.formula_cards || []).filter(
    (f) => !block.source_page || !f.source_page || f.source_page === block.source_page
  );
  const effectiveFormulas =
    matchingFormulas.length > 0 ? matchingFormulas : lesson.formula_cards || [];
  const formulaMarkdown = formatFormulaCardsMarkdown(effectiveFormulas);
  const blockText = formatTheoryBlockText(block);

  const combinedParts = [
    `${chapterLabel} — ${lessonLabel} — Mục: ${block.heading}`,
    blockText,
    formulaMarkdown ? `Công thức liên quan:\n${formulaMarkdown}` : '',
  ].filter(Boolean);

  const page = block.source_page || lesson.printed_page_start;

  return {
    id: `block:${meta.textbookId || lesson.textbook_id || 'local'}:${lesson.id}:${block.section_index}`,
    source: 'textbook_block',
    textbookId: meta.textbookId ?? lesson.textbook_id ?? null,
    textbookTitle: meta.textbookTitle,
    subject: meta.subject,
    chapterIndex: lesson.chapter_index,
    chapterTitle: chapterLabel,
    lessonId: lesson.id,
    lessonIndex: lesson.lesson_index,
    lessonTitle: lessonLabel,
    sectionIndex: block.section_index,
    sectionTitle: block.heading,
    printedPageStart: page,
    printedPageEnd: page,
    pdfPageStart: lesson.pdf_page_start,
    pdfPageEnd: lesson.pdf_page_end,
    contentText: combinedParts.join('\n\n'),
    formulaSummary: formulaMarkdown || undefined,
    formulaCards: effectiveFormulas,
    label: `${lessonLabel} > ${block.heading}`,
  };
}

export function buildCartSectionItem(snippet: StudySnippet): SelectedStudySection {
  return {
    id: `cart:${snippet.id}`,
    source: 'cart',
    subject: snippet.subject,
    chapterTitle: snippet.chapter || 'Giỏ kiến thức SGK',
    lessonTitle: snippet.lesson || snippet.label,
    sectionTitle: snippet.label,
    printedPageStart: snippet.pageNumber,
    printedPageEnd: snippet.pageNumber,
    pdfPageStart: snippet.pageNumber,
    pdfPageEnd: snippet.pageNumber,
    contentText: snippet.text || snippet.label,
    imageBase64: snippet.imageBase64,
    label: snippet.label || snippet.lesson || 'Đoạn từ Giỏ kiến thức',
  };
}

export function buildFormulaSummaryMarkdown(sections: SelectedStudySection[]): string {
  const seen = new Set<string>();
  const formulaLines: string[] = [];
  const customFormulaSnippets: string[] = [];

  for (const sec of sections) {
    if (sec.formulaCards && sec.formulaCards.length > 0) {
      for (const card of sec.formulaCards) {
        const key = `${card.name}::${card.latex}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const vars = (card.variables || [])
          .map((v) => `${v.symbol} (${v.meaning}${v.unit ? `, ${v.unit}` : ''})`)
          .join('; ');
        formulaLines.push(
          `- **${card.name}**: $$${card.latex}$$${vars ? `\n  _Trong đó_: ${vars}` : ''}${card.conditions ? `\n  _Điều kiện_: ${card.conditions}` : ''}`
        );
      }
    } else if (sec.formulaSummary && !seen.has(sec.formulaSummary)) {
      seen.add(sec.formulaSummary);
      customFormulaSnippets.push(sec.formulaSummary);
    }
  }

  if (formulaLines.length > 0) {
    return formulaLines.join('\n\n');
  }
  if (customFormulaSnippets.length > 0) {
    return customFormulaSnippets.join('\n\n');
  }
  if (sections.length === 0) return '';

  // Fallback key-point outline for non-formula or custom text sections
  return sections
    .map((s) => `- **${s.label}**: ${(s.contentText || '').slice(0, 220).replace(/\n+/g, ' ')}`)
    .join('\n');
}

export function buildStudyContextFromSections(
  sections: SelectedStudySection[],
  tutorStyle: TutorStudyStyle,
  prevRevision = 0
): ActiveStudyContext {
  const first = sections[0];
  const subjects = Array.from(
    new Set(sections.map((s) => s.subject).filter((x): x is string => Boolean(x && x.trim())))
  );
  const chapters = Array.from(
    new Set(sections.map((s) => s.chapterTitle).filter((x): x is string => Boolean(x && x.trim())))
  );
  const lessons = Array.from(
    new Set(sections.map((s) => s.lessonTitle).filter((x): x is string => Boolean(x && x.trim())))
  );
  const labels = sections.map((s) => s.label);

  const printedStarts = sections
    .map((s) => s.printedPageStart)
    .filter((n): n is number => typeof n === 'number' && n > 0);
  const printedEnds = sections
    .map((s) => s.printedPageEnd)
    .filter((n): n is number => typeof n === 'number' && n > 0);
  const pdfStarts = sections
    .map((s) => s.pdfPageStart)
    .filter((n): n is number => typeof n === 'number' && n > 0);
  const pdfEnds = sections
    .map((s) => s.pdfPageEnd)
    .filter((n): n is number => typeof n === 'number' && n > 0);

  const sectionTitle =
    labels.length === 1
      ? labels[0]
      : `${labels.slice(0, 2).join(' + ')}${labels.length > 2 ? ` (+${labels.length - 2} mục)` : ''}`;

  const extractedText = sections
    .map((s, idx) => `--- Mục ${idx + 1}: ${s.label} ---\n${s.contentText}`)
    .join('\n\n');

  const pageImages = sections
    .map((s) => s.imageBase64)
    .filter((img): img is string => Boolean(img))
    .slice(0, 4);

  return {
    revision: prevRevision + 1,
    sourceKind: 'self_study',
    sectionId: first?.lessonId || first?.id,
    subject: subjects[0] || 'Tổng hợp SGK',
    chapterTitle: chapters.join(', ') || 'Phần tự chọn',
    lessonTitle: lessons.join(', ') || sectionTitle,
    sectionTitle,
    printedPageStart: printedStarts.length ? Math.min(...printedStarts) : 1,
    printedPageEnd: printedEnds.length ? Math.max(...printedEnds) : 1,
    pdfPageStart: pdfStarts.length ? Math.min(...pdfStarts) : 1,
    pdfPageEnd: pdfEnds.length ? Math.max(...pdfEnds) : 1,
    pageOffset: 0,
    extractedText,
    pageImages,
    triggeredBy: 'self_study',
    tutorStyle,
    formulaSummaryMarkdown: buildFormulaSummaryMarkdown(sections),
    selectedLabels: labels,
  };
}

export function buildExamSnippetsFromSections(
  sections: SelectedStudySection[],
  fallbackSubject: string
): ApiSnippetPayload[] {
  return sections.slice(0, 12).map((sec) => {
    const sourceType: ApiSnippetPayload['source_type'] =
      sec.source === 'custom'
        ? 'paste_text'
        : sec.imageBase64
          ? 'pdf_crop'
          : sec.source === 'cart'
            ? 'pdf_text'
            : 'toc';
    return {
      id: sec.id,
      source_type: sourceType,
      subject: sec.subject || fallbackSubject,
      chapter: sec.chapterTitle || 'Kiến thức tự học',
      lesson: sec.lessonTitle || sec.label,
      page_number: sec.printedPageStart || sec.pdfPageStart,
      text: sec.contentText || sec.label,
      image_base64: sec.imageBase64,
      label: sec.label,
    };
  });
}

export const SelfStudyTopicSelector: React.FC = () => {
  const { user, selectedSubjectSeries, navigateTo, setUploadDrawerOpen } = useAppStore();
  const { cart, textbookIndex, activeSubject } = useTextbookStore();
  const {
    activeTextbookId: cleanerBookId,
    orderedIds: cleanerOrderedIds,
    lessonsMap: cleanerLessonsMap,
    subject: cleanerSubject,
  } = useCleanerStore();
  const {
    selectedStudySections,
    selectedTextbookId,
    setSelectedTextbookId,
    addStudySection,
    addStudySections,
    toggleStudySection,
    removeStudySection,
    clearStudySections,
    setSelectedStudySections,
  } = useSelfStudyStore();

  const [sourceTab, setSourceTab] = useState<'textbook' | 'custom' | 'cart'>('textbook');
  const [books, setBooks] = useState<SelectableBookOption[]>([]);
  const [loadingBooks, setLoadingBooks] = useState(false);
  const [bookLessons, setBookLessons] = useState<CleanLessonRecord[]>([]);
  const [loadingLessons, setLoadingLessons] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [expandedChapters, setExpandedChapters] = useState<Record<number, boolean>>({});
  const [expandedLessons, setExpandedLessons] = useState<Record<string, boolean>>({});

  // Way 2: Custom topic input
  const [customTitle, setCustomTitle] = useState('');
  const [customBody, setCustomBody] = useState('');
  const [customFeedback, setCustomFeedback] = useState<string | null>(null);

  const loadUserBooks = useCallback(async () => {
    const nextBooks: SelectableBookOption[] = [];
    if (supabase && user?.id) {
      setLoadingBooks(true);
      try {
        const firstRes = await supabase
          .from('textbooks')
          .select('id, title, original_filename, subject, book_series, grade, index_status, created_at')
          .eq('user_id', user.id)
          .order('created_at', { ascending: false });

        let rows = (firstRes.data || []) as Array<{
          id: string;
          title: string;
          original_filename?: string | null;
          subject?: string | null;
          book_series?: string | null;
          grade?: string | null;
        }>;

        if (
          firstRes.error &&
          (firstRes.error.code === '42703' ||
            /original_filename/i.test(String(firstRes.error.message || '')))
        ) {
          const fallbackRes = await supabase
            .from('textbooks')
            .select('id, title, subject, book_series, grade, index_status, created_at')
            .eq('user_id', user.id)
            .order('created_at', { ascending: false });
          rows = (fallbackRes.data || []) as typeof rows;
        }

        rows.forEach((row) => {
          nextBooks.push({
            id: row.id,
            title: row.original_filename || row.title,
            subject: row.subject || selectedSubjectSeries,
            book_series: row.book_series,
            grade: row.grade,
            source: 'cloud',
          });
        });
      } finally {
        setLoadingBooks(false);
      }
    }

    // Include active in-memory book if not already in cloud list
    if (cleanerOrderedIds.length > 0 || textbookIndex) {
      const activeId = cleanerBookId || 'active_local_book';
      if (!nextBooks.some((b) => b.id === activeId)) {
        nextBooks.unshift({
          id: activeId,
          title: textbookIndex?.book_title || cleanerSubject || activeSubject || 'Sách đang mở',
          subject: cleanerSubject || textbookIndex?.subject || activeSubject || selectedSubjectSeries,
          source: 'active',
        });
      }
    }

    setBooks(nextBooks);
    if (nextBooks.length > 0 && (!selectedTextbookId || !nextBooks.some((b) => b.id === selectedTextbookId))) {
      setSelectedTextbookId(nextBooks[0].id);
    }
  }, [
    user?.id,
    selectedSubjectSeries,
    cleanerOrderedIds.length,
    cleanerBookId,
    cleanerSubject,
    textbookIndex,
    activeSubject,
    selectedTextbookId,
    setSelectedTextbookId,
  ]);

  useEffect(() => {
    void loadUserBooks();
  }, [loadUserBooks]);

  const activeBook = useMemo(
    () => books.find((b) => b.id === selectedTextbookId) || books[0] || null,
    [books, selectedTextbookId]
  );

  // Load clean_lessons for the chosen textbook
  useEffect(() => {
    let cancelled = false;

    const loadLessons = async () => {
      if (!activeBook) {
        setBookLessons([]);
        return;
      }

      const inMemoryLessons =
        (activeBook.id === cleanerBookId || activeBook.id === 'active_local_book') &&
        cleanerOrderedIds.length > 0
          ? cleanerOrderedIds.map((id) => cleanerLessonsMap[id]).filter(Boolean)
          : [];

      if (supabase && user?.id && activeBook.source === 'cloud') {
        setLoadingLessons(true);
        try {
          const { data } = await supabase
            .from('clean_lessons')
            .select(
              'id, textbook_id, chapter_index, chapter_title, lesson_index, lesson_title, printed_page_start, printed_page_end, pdf_page_start, pdf_page_end, status, theory_blocks, formula_cards'
            )
            .eq('textbook_id', activeBook.id)
            .eq('user_id', user.id)
            .order('chapter_index', { ascending: true })
            .order('lesson_index', { ascending: true });

          if (cancelled) return;

          const remoteList: CleanLessonRecord[] = (data || []).map((row) => ({
            id: String(row.id),
            textbook_id: (row.textbook_id as string) || activeBook.id,
            chapter_index: Number(row.chapter_index) || 1,
            chapter_title: String(row.chapter_title || `Chương ${row.chapter_index}`),
            lesson_index: Number(row.lesson_index) || 1,
            lesson_title: String(row.lesson_title || `Bài ${row.lesson_index}`),
            printed_page_start: Number(row.printed_page_start) || 1,
            printed_page_end: Number(row.printed_page_end) || 1,
            pdf_page_start: Number(row.pdf_page_start) || 1,
            pdf_page_end: Number(row.pdf_page_end) || 1,
            status: (row.status as CleanLessonRecord['status']) || 'pending',
            theory_blocks: sortTheoryBlocks((row.theory_blocks as TheoryBlock[]) || []),
            formula_cards: (row.formula_cards as FormulaCard[]) || [],
            extracted_exercises: [],
          }));

          // Merge freshly cleaned in-memory lessons if cleaner store has richer data
          const merged =
            remoteList.length > 0
              ? remoteList.map((r) => {
                  const local = inMemoryLessons.find(
                    (l) =>
                      l.chapter_index === r.chapter_index && l.lesson_index === r.lesson_index
                  );
                  if (local && local.status === 'done' && r.status !== 'done') {
                    return { ...r, ...local, id: r.id, textbook_id: activeBook.id };
                  }
                  return r;
                })
              : inMemoryLessons;

          setBookLessons(
            sortCleanLessons(
              merged.filter(
                (ls) => isTheoryLessonTitle(ls.chapter_title) && isTheoryLessonTitle(ls.lesson_title)
              )
            )
          );
        } finally {
          if (!cancelled) setLoadingLessons(false);
        }
      } else {
        setBookLessons(
          sortCleanLessons(
            inMemoryLessons.filter(
              (ls) => isTheoryLessonTitle(ls.chapter_title) && isTheoryLessonTitle(ls.lesson_title)
            )
          )
        );
      }
    };

    void loadLessons();
    return () => {
      cancelled = true;
    };
  }, [activeBook, user?.id, cleanerBookId, cleanerOrderedIds, cleanerLessonsMap]);

  // Group lessons by chapter with quick search filtering
  const chapterGroups = useMemo(() => {
    const q = searchQuery.normalize('NFC').trim().toLowerCase();
    const groupsMap = new Map<
      number,
      { chapterIndex: number; chapterTitle: string; lessons: CleanLessonRecord[] }
    >();

    for (const lesson of bookLessons) {
      if (!isTheoryLessonTitle(lesson.chapter_title) || !isTheoryLessonTitle(lesson.lesson_title)) {
        continue;
      }
      const chMatch = !q || lesson.chapter_title.toLowerCase().includes(q);
      const lsMatch = !q || lesson.lesson_title.toLowerCase().includes(q);
      const blockMatch =
        !q ||
        (lesson.theory_blocks || []).some((b) => (b.heading || '').toLowerCase().includes(q));

      if (!chMatch && !lsMatch && !blockMatch) continue;

      const existing = groupsMap.get(lesson.chapter_index);
      if (existing) {
        existing.lessons.push(lesson);
      } else {
        groupsMap.set(lesson.chapter_index, {
          chapterIndex: lesson.chapter_index,
          chapterTitle: lesson.chapter_title || `Chương ${lesson.chapter_index}`,
          lessons: [lesson],
        });
      }
    }

    return Array.from(groupsMap.values()).sort((a, b) => a.chapterIndex - b.chapterIndex);
  }, [bookLessons, searchQuery]);

  // Expand first chapter by default when lessons load
  useEffect(() => {
    if (chapterGroups.length > 0 && Object.keys(expandedChapters).length === 0) {
      setExpandedChapters({ [chapterGroups[0].chapterIndex]: true });
    }
  }, [chapterGroups, expandedChapters]);

  const selectedIdsSet = useMemo(
    () => new Set(selectedStudySections.map((s) => s.id)),
    [selectedStudySections]
  );

  const bookMeta: BookMeta = useMemo(
    () => ({
      textbookId: activeBook?.source === 'cloud' ? activeBook.id : null,
      textbookTitle: activeBook?.title,
      subject: activeBook?.subject || selectedSubjectSeries,
    }),
    [activeBook, selectedSubjectSeries]
  );

  const handleToggleChapterAll = (lessons: CleanLessonRecord[]) => {
    const items = lessons.map((ls) => buildLessonSectionItem(ls, bookMeta));
    const allSelected = items.every((it) => selectedIdsSet.has(it.id));
    if (allSelected) {
      const removeSet = new Set(items.map((it) => it.id));
      setSelectedStudySections(selectedStudySections.filter((s) => !removeSet.has(s.id)));
    } else {
      addStudySections(items);
    }
  };

  const handleQuickRangeSelect = (
    mode: 'giua_ki_1' | 'cuoi_ki_1' | 'giua_ki_2' | 'cuoi_ki_2' | 'thi_thu_thpt_2026'
  ) => {
    if (bookLessons.length === 0) return;
    const suggestion = autoSelectLessonsForMode(bookLessons, mode);
    const chosenSet = new Set(suggestion.selectedIds);
    const chosenLessons = bookLessons.filter((ls) => chosenSet.has(ls.id));
    const items = chosenLessons.map((ls) => buildLessonSectionItem(ls, bookMeta));
    addStudySections(items);
  };

  const handleAddCustomTopic = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = customTitle.trim();
    const cleanBody = customBody.trim();
    if (!cleanTitle && !cleanBody) {
      setCustomFeedback('Hãy nhập tên chủ đề hoặc dán nội dung/công thức cần tự học.');
      return;
    }

    const effectiveTitle = cleanTitle || cleanBody.slice(0, 60);
    const effectiveBody =
      cleanBody ||
      `Chủ đề tự học: ${cleanTitle}. Hãy giảng giải bản chất, công thức trọng tâm và ví dụ minh họa theo SGK GDPT 2018.`;

    const newItem: SelectedStudySection = {
      id: `custom:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`,
      source: 'custom',
      subject: activeBook?.subject || selectedSubjectSeries.split('—')[0].trim() || 'Tự chọn',
      chapterTitle: 'Nội dung tự nhập',
      lessonTitle: effectiveTitle,
      sectionTitle: effectiveTitle,
      contentText: effectiveBody,
      formulaSummary: cleanBody.includes('$') || cleanBody.includes('=') ? cleanBody : undefined,
      label: effectiveTitle,
    };

    addStudySection(newItem);
    setCustomTitle('');
    setCustomBody('');
    setCustomFeedback(`Đã thêm "${effectiveTitle}" vào danh sách phần kiến thức tự học.`);
  };

  const handleAddAllCart = () => {
    if (cart.length === 0) return;
    addStudySections(cart.map(buildCartSectionItem));
  };

  return (
    <section
      aria-label="Bộ chọn phần kiến thức muốn tự học"
      className="rounded-2xl border border-indigo-200 bg-white p-4 shadow-sm sm:p-5"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-indigo-600 text-xs font-bold text-white">
              1
            </span>
            <h2 className="text-base font-bold text-slate-900">
              Chọn phần kiến thức muốn tự học
            </h2>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Chọn chính xác 1 mục nhỏ, 1 bài, nhiều bài/chương từ SGK hoặc tự nhập chủ đề muốn ôn.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setUploadDrawerOpen(true)}
          className="inline-flex items-center gap-1 rounded-xl border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
        >
          <FileUp className="h-3.5 w-3.5" />
          <span>Tải thêm SGK PDF</span>
        </button>
      </div>

      {/* 3 Flexible Input Tabs */}
      <div className="mt-4 grid grid-cols-1 gap-1.5 rounded-xl bg-slate-100 p-1 sm:grid-cols-3">
        <button
          type="button"
          onClick={() => setSourceTab('textbook')}
          className={`flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold transition ${
            sourceTab === 'textbook'
              ? 'bg-white text-indigo-700 shadow-sm'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <BookMarked className="h-3.5 w-3.5" />
          <span>1. Từ Sách giáo khoa</span>
        </button>

        <button
          type="button"
          onClick={() => setSourceTab('custom')}
          className={`flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold transition ${
            sourceTab === 'custom'
              ? 'bg-white text-indigo-700 shadow-sm'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <ClipboardPaste className="h-3.5 w-3.5" />
          <span>2. Tự nhập / Dán nội dung</span>
        </button>

        <button
          type="button"
          onClick={() => setSourceTab('cart')}
          className={`flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold transition ${
            sourceTab === 'cart'
              ? 'bg-white text-indigo-700 shadow-sm'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <ShoppingBag className="h-3.5 w-3.5" />
          <span>3. Nạp từ Giỏ kiến thức</span>
          <span className="rounded-full bg-indigo-100 px-1.5 py-0.5 text-[10px] font-bold text-indigo-700">
            {cart.length}
          </span>
        </button>
      </div>

      {/* TAB 1: From Textbook Tree */}
      {sourceTab === 'textbook' && (
        <div className="mt-4 space-y-3">
          {loadingBooks ? (
            <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
              <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
              <span>Đang tải danh sách Sách giáo khoa của tài khoản...</span>
            </div>
          ) : books.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-5 text-center">
              <p className="text-xs font-semibold text-slate-700">
                Tài khoản chưa có file SGK PDF nào trong thư viện.
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                Bạn có thể tải file SGK PDF lên ngay hoặc chuyển sang tab &ldquo;Tự nhập / Dán nội dung&rdquo;.
              </p>
              <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setUploadDrawerOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                >
                  <FileUp className="h-3.5 w-3.5" />
                  <span>Tải SGK PDF ngay</span>
                </button>
                <button
                  type="button"
                  onClick={() => navigateTo('textbook')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                >
                  <BookOpen className="h-3.5 w-3.5" />
                  <span>Mở trang SGK</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Book Dropdown + Quick Search */}
              <div className="grid gap-2.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-slate-500">
                    Chọn cuốn SGK của tài khoản
                  </label>
                  <select
                    aria-label="Chọn cuốn Sách giáo khoa để tự học"
                    value={activeBook?.id || ''}
                    onChange={(e) => setSelectedTextbookId(e.target.value || null)}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-800 outline-none focus:border-indigo-500"
                  >
                    {books.map((book) => (
                      <option key={book.id} value={book.id}>
                        {book.title} {book.subject ? `• ${book.subject}` : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-slate-500">
                    Tìm nhanh tên bài / mục
                  </label>
                  <div className="relative">
                    <Search className="pointer-events-none absolute top-2.5 left-3 h-3.5 w-3.5 text-slate-400" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Nhập tên chương, bài hoặc mục kiến thức..."
                      className="w-full rounded-xl border border-slate-200 bg-white py-2 pr-3 pl-8 text-xs text-slate-800 outline-none focus:border-indigo-500"
                    />
                  </div>
                </div>
              </div>

              {/* Quick Scope Buttons */}
              {bookLessons.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-bold text-slate-500">Chọn nhanh phạm vi:</span>
                  {[
                    { id: 'giua_ki_1' as const, label: 'Giữa kỳ 1' },
                    { id: 'cuoi_ki_1' as const, label: 'Cuối kỳ 1' },
                    { id: 'giua_ki_2' as const, label: 'Giữa kỳ 2' },
                    { id: 'cuoi_ki_2' as const, label: 'Cuối kỳ 2' },
                    { id: 'thi_thu_thpt_2026' as const, label: 'Cả sách' },
                  ].map((btn) => (
                    <button
                      key={btn.id}
                      type="button"
                      onClick={() => handleQuickRangeSelect(btn.id)}
                      className="rounded-lg border border-indigo-200 bg-indigo-50/70 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100"
                    >
                      + {btn.label}
                    </button>
                  ))}
                </div>
              )}

              {/* Chapter -> Lesson -> Sub-section Tree */}
              {loadingLessons ? (
                <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
                  <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
                  <span>Đang tải mục lục Chương / Bài / Mục kiến thức...</span>
                </div>
              ) : chapterGroups.length === 0 ? (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
                  {bookLessons.length === 0
                    ? 'Cuốn sách này chưa tách xong mục lục bài học. Hãy mở sách một lần ở trang Sách Giáo Khoa để hệ thống lập chỉ mục, hoặc tự nhập chủ đề bên cạnh.'
                    : 'Không tìm thấy bài hoặc mục nào khớp với từ khóa tìm kiếm.'}
                </div>
              ) : (
                <div className="max-h-72 space-y-2 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50/60 p-2.5">
                  {chapterGroups.map((group) => {
                    const isExpanded = searchQuery.trim()
                      ? true
                      : Boolean(expandedChapters[group.chapterIndex]);
                    const lessonItems = group.lessons.map((ls) =>
                      buildLessonSectionItem(ls, bookMeta)
                    );
                    const selectedInChapter = lessonItems.filter((it) =>
                      selectedIdsSet.has(it.id)
                    ).length;
                    const allChapterSelected =
                      lessonItems.length > 0 && selectedInChapter === lessonItems.length;

                    return (
                      <div
                        key={group.chapterIndex}
                        className="overflow-hidden rounded-xl border border-slate-200 bg-white"
                      >
                        <div className="flex items-center justify-between gap-2 bg-slate-50 px-3 py-2">
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleToggleChapterAll(group.lessons)}
                              title="Chọn / Bỏ chọn cả chương"
                              className="shrink-0 text-indigo-600 hover:text-indigo-800"
                            >
                              {allChapterSelected ? (
                                <CheckSquare className="h-4 w-4" />
                              ) : (
                                <Square className="h-4 w-4 text-slate-400" />
                              )}
                            </button>

                            <button
                              type="button"
                              onClick={() =>
                                setExpandedChapters((prev) => ({
                                  ...prev,
                                  [group.chapterIndex]: !isExpanded,
                                }))
                              }
                              className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                            >
                              {isExpanded ? (
                                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                              )}
                              <span className="truncate text-xs font-bold text-slate-800">
                                {group.chapterTitle}
                              </span>
                            </button>
                          </div>

                          <span className="shrink-0 rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">
                            {selectedInChapter > 0
                              ? `${selectedInChapter}/${group.lessons.length} bài`
                              : `${group.lessons.length} bài`}
                          </span>
                        </div>

                        {isExpanded && (
                          <div className="divide-y divide-slate-100">
                            {group.lessons.map((lesson) => {
                              const lessonItem = buildLessonSectionItem(lesson, bookMeta);
                              const isLessonSelected = selectedIdsSet.has(lessonItem.id);
                              const blocks = sortTheoryBlocks(lesson.theory_blocks || []);
                              const isLessonOpen = Boolean(expandedLessons[lesson.id]);

                              return (
                                <div key={lesson.id} className="px-3 py-2">
                                  <div className="flex items-center justify-between gap-2">
                                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                                      <input
                                        type="checkbox"
                                        checked={isLessonSelected}
                                        onChange={() => toggleStudySection(lessonItem)}
                                        className="h-3.5 w-3.5 shrink-0 rounded text-indigo-600"
                                      />
                                      <span className="truncate text-xs font-semibold text-slate-800">
                                        Bài {lesson.lesson_index}: {lesson.lesson_title}
                                      </span>
                                    </label>

                                    <div className="flex shrink-0 items-center gap-1.5">
                                      {lesson.formula_cards.length > 0 && (
                                        <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                                          {lesson.formula_cards.length} CT
                                        </span>
                                      )}
                                      {blocks.length > 0 && (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setExpandedLessons((prev) => ({
                                              ...prev,
                                              [lesson.id]: !isLessonOpen,
                                            }))
                                          }
                                          className="rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-100"
                                        >
                                          {isLessonOpen
                                            ? 'Ẩn mục'
                                            : `${blocks.length} mục nhỏ`}
                                        </button>
                                      )}
                                    </div>
                                  </div>

                                  {isLessonOpen && blocks.length > 0 && (
                                    <div className="mt-1.5 ml-5 space-y-1 border-l-2 border-indigo-100 pl-2.5">
                                      {blocks.map((block) => {
                                        const blockItem = buildTheoryBlockSectionItem(
                                          lesson,
                                          block,
                                          bookMeta
                                        );
                                        const isBlockSelected = selectedIdsSet.has(blockItem.id);
                                        return (
                                          <label
                                            key={blockItem.id}
                                            className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-[11px] hover:bg-indigo-50/60"
                                          >
                                            <input
                                              type="checkbox"
                                              checked={isBlockSelected}
                                              onChange={() => toggleStudySection(blockItem)}
                                              className="h-3.5 w-3.5 shrink-0 rounded text-indigo-600"
                                            />
                                            <FileText className="h-3 w-3 shrink-0 text-indigo-500" />
                                            <span className="truncate font-medium text-slate-700">
                                              {block.heading}
                                            </span>
                                          </label>
                                        );
                                      })}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* TAB 2: Custom Topic or Pasted Text */}
      {sourceTab === 'custom' && (
        <form onSubmit={handleAddCustomTopic} className="mt-4 space-y-2.5">
          <div>
            <label className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-slate-500">
              Tên chủ đề / bài học muốn tự học
            </label>
            <input
              type="text"
              value={customTitle}
              onChange={(e) => {
                setCustomTitle(e.target.value);
                setCustomFeedback(null);
              }}
              placeholder='VD: "Ứng dụng tích phân tính diện tích hình phẳng"'
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 outline-none focus:border-indigo-500"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-slate-500">
              Nội dung lý thuyết hoặc công thức (tùy chọn dán trực tiếp)
            </label>
            <textarea
              rows={3}
              value={customBody}
              onChange={(e) => {
                setCustomBody(e.target.value);
                setCustomFeedback(null);
              }}
              placeholder="Dán đoạn văn bản SGK, định nghĩa hoặc công thức LaTeX cần ôn tập / hỏi Gia sư AI..."
              className="w-full rounded-xl border border-slate-200 bg-white p-2.5 text-xs text-slate-800 outline-none focus:border-indigo-500"
            />
          </div>

          {customFeedback && (
            <p className="text-[11px] font-medium text-indigo-700">{customFeedback}</p>
          )}

          <button
            type="submit"
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-indigo-700"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Thêm vào phần tự học</span>
          </button>
        </form>
      )}

      {/* TAB 3: Load from Knowledge Cart */}
      {sourceTab === 'cart' && (
        <div className="mt-4 space-y-2.5">
          {cart.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4 text-center">
              <p className="text-xs font-semibold text-slate-700">
                Giỏ kiến thức hiện đang trống.
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                Hãy mở trang Sách Giáo Khoa để bôi đen đoạn lý thuyết hoặc khoanh vùng công thức vào Giỏ.
              </p>
              <button
                type="button"
                onClick={() => navigateTo('textbook')}
                className="mt-2.5 inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-white px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-50"
              >
                <BookOpen className="h-3.5 w-3.5" />
                <span>Mở trang Sách Giáo Khoa</span>
              </button>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold text-slate-700">
                  Có {cart.length} đoạn/ảnh đã lưu trong Giỏ kiến thức:
                </p>
                <button
                  type="button"
                  onClick={handleAddAllCart}
                  className="inline-flex items-center gap-1 rounded-xl bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-indigo-700"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Nạp tất cả ({cart.length} mục)</span>
                </button>
              </div>

              <div className="max-h-52 space-y-1.5 overflow-y-auto pr-1">
                {cart.map((snippet) => {
                  const cartSection = buildCartSectionItem(snippet);
                  const added = selectedIdsSet.has(cartSection.id);
                  return (
                    <div
                      key={snippet.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-bold text-slate-800">{snippet.label}</p>
                        <p className="truncate text-[11px] text-slate-500">
                          {snippet.chapter} • {snippet.text.slice(0, 90)}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleStudySection(cartSection)}
                        className={`shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
                          added
                            ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200'
                            : 'bg-indigo-600 text-white hover:bg-indigo-700'
                        }`}
                      >
                        {added ? 'Đã chọn' : '+ Chọn'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}

      {/* Summary Card: Always visible */}
      <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50/90 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
            <Layers className="h-4 w-4 text-indigo-600" />
            <span>Phần kiến thức đã chọn để tự học</span>
            <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-bold text-indigo-700">
              {selectedStudySections.length} mục
            </span>
          </div>

          {selectedStudySections.length > 0 && (
            <button
              type="button"
              onClick={clearStudySections}
              className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-600 hover:bg-rose-50"
            >
              <Trash2 className="h-3 w-3" />
              <span>Xóa hết / Đổi phần khác</span>
            </button>
          )}
        </div>

        {selectedStudySections.length === 0 ? (
          <p className="mt-2 text-xs text-slate-500">
            Chưa có phần kiến thức nào được chọn. Hãy tích chọn bài/mục ở trên hoặc tự nhập chủ đề muốn học.
          </p>
        ) : (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {selectedStudySections.map((sec) => (
              <span
                key={sec.id}
                className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-indigo-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-indigo-900 shadow-xs"
              >
                <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[9px] font-bold uppercase text-indigo-700">
                  {sec.source === 'custom'
                    ? 'Tự nhập'
                    : sec.source === 'cart'
                      ? 'Giỏ SGK'
                      : sec.source === 'textbook_block'
                        ? 'Mục nhỏ'
                        : 'Bài SGK'}
                </span>
                <span className="max-w-[260px] truncate" title={`${sec.chapterTitle} — ${sec.label}`}>
                  {sec.chapterTitle ? `${sec.chapterTitle} • ` : ''}
                  {sec.label}
                </span>
                <button
                  type="button"
                  onClick={() => removeStudySection(sec.id)}
                  aria-label={`Bỏ chọn ${sec.label}`}
                  className="rounded p-0.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>
    </section>
  );
};
