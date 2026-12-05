import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Clock,
  Eye,
  FileCheck2,
  FlaskConical,
  ListTree,
  Loader2,
  MessageCircle,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { MathText, renderKatexHtml } from '../../components/MathText';
import { useAppStore } from '../../store/useAppStore';
import { useCleanerStore } from '../../store/useCleanerStore';
import { useTextbookStore } from '../../store/useTextbookStore';
import type { CleanLessonRecord } from '../../types';
import {
  buildCleanLessonTheorySnippets,
  isTheoryLessonTitle,
  sortTheoryBlocks,
} from './textbookCleanerEngine';

export const CleanNotebookView: React.FC = () => {
  const { navigateTo, setMobileSgkDrawerOpen } = useAppStore();
  const { textbookIndex, activeSubject, addSnippet, clearCart, setActiveSelection } =
    useTextbookStore();
  const {
    subject,
    orderedIds,
    lessonsMap,
    selectedLessonId,
    formulaOnlyMode,
    skeletonLoading,
    initializeNotebookFromIndex,
    setSelectedLessonId,
    setFormulaOnlyMode,
    setExamTargetLessonId,
    prioritizeLesson,
    recleanLesson,
  } = useCleanerStore();

  const [mobileTocOpen, setMobileTocOpen] = useState(false);

  useEffect(() => {
    if (textbookIndex && orderedIds.length === 0 && !skeletonLoading) {
      void initializeNotebookFromIndex(textbookIndex);
    }
  }, [textbookIndex, orderedIds.length, skeletonLoading, initializeNotebookFromIndex]);

  const visibleOrderedIds = useMemo(
    () =>
      orderedIds.filter((id) => {
        const ls = lessonsMap[id];
        return Boolean(ls && isTheoryLessonTitle(ls.chapter_title) && isTheoryLessonTitle(ls.lesson_title));
      }),
    [orderedIds, lessonsMap]
  );

  // Group strictly in visibleOrderedIds order (sorted numerically by chapter_index, lesson_index)
  const chapterGroups = useMemo(() => {
    const groups: Array<{
      chapterIndex: number;
      chapterTitle: string;
      lessons: CleanLessonRecord[];
    }> = [];
    const seen = new Map<number, (typeof groups)[number]>();

    visibleOrderedIds.forEach((id) => {
      const ls = lessonsMap[id];
      if (!ls) return;
      let grp = seen.get(ls.chapter_index);
      if (!grp) {
        grp = {
          chapterIndex: ls.chapter_index,
          chapterTitle: ls.chapter_title,
          lessons: [],
        };
        seen.set(ls.chapter_index, grp);
        groups.push(grp);
      }
      grp.lessons.push(ls);
    });
    return groups;
  }, [visibleOrderedIds, lessonsMap]);

  const stats = useMemo(() => {
    let done = 0;
    let processing = 0;
    let error = 0;
    visibleOrderedIds.forEach((id) => {
      const st = lessonsMap[id]?.status;
      if (st === 'done') done += 1;
      else if (st === 'processing') processing += 1;
      else if (st === 'error') error += 1;
    });
    return { total: visibleOrderedIds.length, done, processing, error };
  }, [visibleOrderedIds, lessonsMap]);

  const activeLesson =
    (selectedLessonId && visibleOrderedIds.includes(selectedLessonId) ? lessonsMap[selectedLessonId] : null) ||
    (visibleOrderedIds[0] ? lessonsMap[visibleOrderedIds[0]] : null) ||
    null;

  const sortedTheoryBlocks = useMemo(
    () => (activeLesson ? sortTheoryBlocks(activeLesson.theory_blocks) : []),
    [activeLesson]
  );

  const handleSelectLesson = (lesson: CleanLessonRecord) => {
    setSelectedLessonId(lesson.id);
    setMobileTocOpen(false);
    if (lesson.status === 'pending') {
      void prioritizeLesson(lesson.id);
    }
  };

  const handleOpenExam = (lesson: CleanLessonRecord) => {
    setExamTargetLessonId(lesson.id);
    navigateTo('exam');
    setMobileSgkDrawerOpen(false);
  };

  const handleOpenTutor = async (lesson: CleanLessonRecord) => {
    const targetLesson =
      lesson.status === 'done' ? lesson : (await prioritizeLesson(lesson.id)) || lesson;
    const effectiveSubj = subject || activeSubject;
    const cleanSnippets = buildCleanLessonTheorySnippets(targetLesson, effectiveSubj);

    clearCart();
    setActiveSelection(effectiveSubj, targetLesson.chapter_title, targetLesson.lesson_title);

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
        chapter: targetLesson.chapter_title,
        lesson: targetLesson.lesson_title,
        pageNumber: targetLesson.printed_page_start,
        text: `${targetLesson.chapter_title} — ${targetLesson.lesson_title} (Trang ${targetLesson.printed_page_start}–${targetLesson.printed_page_end})`,
        label: targetLesson.lesson_title,
      });
    }

    navigateTo('tutor');
    setMobileSgkDrawerOpen(false);
  };

  const renderStatusBadge = (status: CleanLessonRecord['status']) => {
    if (status === 'done') {
      return (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
          <CheckCircle2 className="h-3 w-3" />
          <span className="hidden xl:inline">Đã lọc xong</span>
        </span>
      );
    }
    if (status === 'processing') {
      return (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700">
          <Loader2 className="h-3 w-3 animate-spin" />
          <span className="hidden xl:inline">Đang đọc</span>
        </span>
      );
    }
    if (status === 'error') {
      return (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700">
          <AlertTriangle className="h-3 w-3" />
          <span className="hidden xl:inline">Lỗi</span>
        </span>
      );
    }
    return (
      <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">
        <Clock className="h-3 w-3" />
        <span className="hidden xl:inline">Chờ xử lý</span>
      </span>
    );
  };

  const renderSidebarBody = () => (
    <div className="flex h-full flex-col">
      <div className="shrink-0 border-b border-slate-200 bg-slate-50 px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-bold text-slate-800">Mục lục Sổ tay sạch</span>
          <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-bold text-indigo-700">
            {stats.done}/{stats.total} bài
          </span>
        </div>
        {stats.total > 0 && (
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
            <div
              className="h-full rounded-full bg-indigo-600 transition-all duration-300"
              style={{ width: `${Math.round((stats.done / stats.total) * 100)}%` }}
            />
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-2.5">
        {chapterGroups.map((group) => (
          <div key={group.chapterIndex} className="space-y-1">
            <p className="px-1.5 text-[11px] font-bold text-slate-700">
              {group.chapterTitle}
            </p>
            <div className="space-y-1">
              {group.lessons.map((ls) => {
                const isSelected = activeLesson?.id === ls.id;
                return (
                  <button
                    key={ls.id}
                    type="button"
                    onClick={() => handleSelectLesson(ls)}
                    className={`flex w-full items-center justify-between gap-2 rounded-xl border px-2.5 py-2 text-left text-xs transition ${
                      isSelected
                        ? 'border-indigo-300 bg-indigo-50 font-semibold text-indigo-900 shadow-sm'
                        : 'border-transparent bg-white text-slate-700 hover:border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate">{ls.lesson_title}</p>
                      <p className="mt-0.5 text-[10px] text-slate-400">
                        Trang {ls.printed_page_start}
                        {ls.printed_page_end > ls.printed_page_start
                          ? `–${ls.printed_page_end}`
                          : ''}
                      </p>
                    </div>
                    {renderStatusBadge(ls.status)}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );

  if (skeletonLoading && orderedIds.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <Loader2 className="h-7 w-7 animate-spin text-indigo-600" />
        <p className="text-sm font-semibold text-slate-800">
          Đang lập khung thứ tự Sổ tay Lý thuyết & Công thức...
        </p>
      </div>
    );
  }

  if (orderedIds.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-slate-500">
        <BookOpen className="h-8 w-8 text-slate-300" />
        <p className="text-sm font-semibold text-slate-700">
          Chưa có mục lục bài học để tách Sổ tay sạch.
        </p>
        <p className="max-w-md text-xs">
          Hãy tải file PDF SGK hoặc chọn môn học có sẵn để hệ thống tự động lập mục lục và lọc Lý
          thuyết + Công thức.
        </p>
      </div>
    );
  }

  return (
    <div className="relative flex min-h-0 flex-1 overflow-hidden bg-slate-50">
      {/* Desktop Ordered Sidebar */}
      <aside className="hidden w-72 shrink-0 flex-col border-r border-slate-200 bg-white lg:flex">
        {renderSidebarBody()}
      </aside>

      {/* Mobile Slide-Over TOC Drawer */}
      {mobileTocOpen && (
        <>
          <div
            onClick={() => setMobileTocOpen(false)}
            className="fixed inset-0 z-30 bg-slate-900/30 lg:hidden"
          />
          <aside className="fixed inset-y-0 left-0 z-40 flex w-72 max-w-[85vw] flex-col border-r border-slate-200 bg-white shadow-xl lg:hidden">
            <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2">
              <span className="text-xs font-bold text-slate-800">Danh sách bài học</span>
              <button
                type="button"
                onClick={() => setMobileTocOpen(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1">{renderSidebarBody()}</div>
          </aside>
        </>
      )}

      {/* Main Clean Lesson Reader */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Reader Top Toolbar */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-2 sm:px-4">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setMobileTocOpen(true)}
              className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 lg:hidden"
            >
              <ListTree className="h-3.5 w-3.5" />
              <span>Danh sách bài ({stats.done}/{stats.total})</span>
            </button>

            {activeLesson && (
              <div className="min-w-0">
                <p className="truncate text-[11px] font-semibold text-indigo-600">
                  Chương {activeLesson.chapter_index} • Bài {activeLesson.lesson_index} • Trang{' '}
                  {activeLesson.printed_page_start}
                  {activeLesson.printed_page_end > activeLesson.printed_page_start
                    ? `–${activeLesson.printed_page_end}`
                    : ''}
                </p>
                <h2 className="truncate text-sm font-bold text-slate-900 sm:text-base">
                  {activeLesson.lesson_title}
                </h2>
              </div>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setFormulaOnlyMode(!formulaOnlyMode)}
              aria-pressed={formulaOnlyMode}
              className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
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
                className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${
                    activeLesson.status === 'processing' ? 'animate-spin' : ''
                  }`}
                />
                <span className="hidden sm:inline">Lọc lại bài này</span>
              </button>
            )}
          </div>
        </div>

        {/* Scrollable Theory + Formula Content */}
        <div className="min-h-0 flex-1 overflow-y-auto p-3.5 sm:p-5">
          {!activeLesson ? (
            <p className="text-sm text-slate-500">Chọn một bài học ở thanh bên để xem.</p>
          ) : activeLesson.status === 'processing' || activeLesson.status === 'pending' ? (
            <div className="mx-auto max-w-xl rounded-2xl border border-indigo-200 bg-white p-6 text-center shadow-sm">
              <Loader2 className="mx-auto h-7 w-7 animate-spin text-indigo-600" />
              <h3 className="mt-3 text-sm font-bold text-slate-900">
                {activeLesson.status === 'processing'
                  ? `Đang lọc Lý thuyết & Công thức cho "${activeLesson.lesson_title}"...`
                  : `Bài "${activeLesson.lesson_title}" đang chờ xử lý...`}
              </h3>
              <p className="mt-1 text-xs text-slate-500">
                Hệ thống tự động tách bỏ phần Bài tập/Khởi động và dựng lại toàn bộ công thức KaTeX
                theo đúng trang SGK.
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
                    {activeLesson.error_message || 'Đã xảy ra lỗi kết nối khi đọc nội dung SGK.'}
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
              {/* Info strip about separated exercise pool (never mixes exercises into theory UI) */}
              {activeLesson.extracted_exercises.length > 0 && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-900">
                  <div className="flex items-center gap-2">
                    <FileCheck2 className="h-4 w-4 shrink-0 text-emerald-600" />
                    <span>
                      Đã lọc sạch{' '}
                      <strong>{activeLesson.extracted_exercises.length} mục Bài tập / Luyện tập</strong>{' '}
                      sang kho riêng cho phần Tạo đề ôn tập.
                    </span>
                  </div>
                </div>
              )}

              {/* (a) Tóm tắt Công thức & Quy tắc cốt lõi */}
              <section className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="flex items-center gap-2 text-sm font-extrabold uppercase tracking-wide text-indigo-800">
                    <FlaskConical className="h-4 w-4" />
                    <span>Tóm tắt Công thức & Quy tắc cốt lõi</span>
                  </h3>
                  <span className="text-[11px] font-medium text-slate-400">
                    {activeLesson.formula_cards.length} công thức
                  </span>
                </div>

                {activeLesson.formula_cards.length === 0 ? (
                  <div className="rounded-xl border border-slate-200 bg-white p-4 text-xs text-slate-500">
                    Bài học này chủ yếu là lý thuyết khái niệm (không có công thức ký hiệu riêng).
                  </div>
                ) : (
                  <div className="grid gap-3">
                    {activeLesson.formula_cards.map((fc, idx) => (
                      <div
                        key={`${fc.name}_${idx}`}
                        className="rounded-2xl border border-indigo-200 bg-white p-4 shadow-sm"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h4 className="text-sm font-bold text-slate-900">{fc.name}</h4>
                          <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                            Trang {fc.source_page}
                          </span>
                        </div>

                        <div
                          className="my-3 max-w-full overflow-x-auto rounded-xl border border-slate-100 bg-slate-50 px-3 py-2.5 text-center"
                          dangerouslySetInnerHTML={{
                            __html: renderKatexHtml(fc.latex, true),
                          }}
                        />

                        {fc.variables && fc.variables.length > 0 && (
                          <div className="mt-2 max-w-full overflow-x-auto">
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
                                      <MathText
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
                          <p className="mt-2.5 rounded-lg bg-amber-50/80 px-2.5 py-1.5 text-xs text-amber-900">
                            <strong>Điều kiện:</strong> {fc.conditions}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* (b) Hệ thống Lý thuyết chi tiết theo từng mục I, II, III */}
              {!formulaOnlyMode && (
                <section className="space-y-3">
                  <h3 className="flex items-center gap-2 text-sm font-extrabold uppercase tracking-wide text-slate-800">
                    <BookOpen className="h-4 w-4 text-indigo-600" />
                    <span>Hệ thống Lý thuyết chi tiết theo từng mục</span>
                  </h3>

                  {sortedTheoryBlocks.length === 0 ? (
                    <div className="rounded-xl border border-slate-200 bg-white p-4 text-xs text-slate-500">
                      Chưa có mục lý thuyết nào được trích xuất cho bài này.
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {sortedTheoryBlocks.map((block) => (
                        <div
                          key={`${block.section_index}_${block.heading}`}
                          className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                            <h4 className="text-sm font-bold text-slate-900">
                              <span className="mr-1.5 text-indigo-600">{block.section_index}.</span>
                              {block.heading}
                            </h4>
                            <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                              Trang {block.source_page}
                            </span>
                          </div>

                          {block.summary_points.length > 0 && (
                            <ul className="mt-3 space-y-2 text-sm text-slate-700">
                              {block.summary_points.map((pt, pIdx) => (
                                <li key={pIdx} className="flex items-start gap-2">
                                  <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-500" />
                                  <div className="min-w-0 flex-1 max-w-full overflow-x-auto">
                                    <MathText content={pt} />
                                  </div>
                                </li>
                              ))}
                            </ul>
                          )}

                          {block.key_notes.length > 0 && (
                            <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50/70 p-3 text-xs text-amber-950">
                              <p className="mb-1 font-bold uppercase tracking-wide text-amber-800">
                                Kiến thức trọng tâm & Chú ý
                              </p>
                              <div className="space-y-1.5">
                                {block.key_notes.map((note, nIdx) => (
                                  <div key={nIdx} className="max-w-full overflow-x-auto">
                                    <MathText content={note} />
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              )}

              {/* Exactly 2 Bottom Action Buttons */}
              <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => handleOpenExam(activeLesson)}
                  className="flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-indigo-700"
                >
                  <Sparkles className="h-4 w-4" />
                  <span>Làm đề ôn tập bài này</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleOpenTutor(activeLesson)}
                  className="flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-white px-4 py-2.5 text-xs font-bold text-indigo-700 hover:bg-indigo-50"
                >
                  <MessageCircle className="h-4 w-4" />
                  <span>Học vấn đáp bài này</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
