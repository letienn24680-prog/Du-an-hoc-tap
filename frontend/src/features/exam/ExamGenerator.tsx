import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Sparkles,
  Clock,
  AlertTriangle,
  Loader2,
  XCircle,
  RotateCcw,
  BookOpenCheck,
  BookOpen,
  CheckCircle2,
  FileCheck2,
  Unlink,
  Table2,
  SlidersHorizontal,
} from 'lucide-react';
import { apiPost } from '../../lib/api';
import { useAppStore } from '../../store/useAppStore';
import { useCleanerStore } from '../../store/useCleanerStore';
import { useExamStore } from '../../store/useExamStore';
import { useTextbookStore } from '../../store/useTextbookStore';
import { getEffectiveSnippets, StudySourceSelector } from '../textbook/StudySourceSelector';
import {
  buildCleanLessonTheorySnippets,
  buildLocalLessonSkeleton,
} from '../textbook/textbookCleanerEngine';
import type {
  CleanLessonRecord,
  CognitiveLevel,
  DifficultyPreset,
  ExamMode,
  ExamQuestion,
  ExamStandardVariant,
  ExamTimerMode,
  QuestionType,
  SubjectCode,
} from '../../types';
import {
  ALL_12_SUBJECTS,
  autoSelectLessonsForMode,
  buildMatrixPreviewRows,
  EXAM_MODE_OPTIONS,
  getMatrixSpec,
  resolveSubjectCode,
} from './examMatrixHelper';
import { fromCentipoints } from './grading';

interface ExamGenerateApiResponse {
  insufficient_content: boolean;
  warning_message?: string | null;
  title: string;
  questions: ExamQuestion[];
  total_points?: number;
  duration_minutes?: number;
  requires_track_selection?: boolean;
  matrix_summary?: {
    subject_code: string;
    subject_label: string;
    standard_key: string;
    standard_label: string;
    total_points: number;
  } | null;
}

const PROGRESS_STAGES = [
  'Đang đối chiếu Ma trận chuẩn 2026 & phạm vi SGK...',
  'Đang soạn câu hỏi theo đúng phần và mức độ tư duy...',
  'Đang kiểm định tổng điểm 10.00 & trích dẫn SGK...',
];

export const ExamGenerator: React.FC = () => {
  const { selectedSubjectSeries, navigateTo } = useAppStore();
  const { cart, activeStudyContext, textbookIndex, pendingQuizCount, setPendingQuizCount } =
    useTextbookStore();
  const {
    examTargetLessonId,
    orderedIds: cleanerOrderedIds,
    lessonsMap,
    subject: cleanerSubject,
    prioritizeLesson,
    setExamTargetLessonId,
    useReferenceExercises,
    setUseReferenceExercises,
  } = useCleanerStore();
  const { pendingDraft, startNewExam, resumeDraft, discardDraft } = useExamStore();

  const targetCleanLesson = examTargetLessonId ? lessonsMap[examTargetLessonId] || null : null;

  // Core 2026 matrix states
  const [examMode, setExamMode] = useState<ExamMode>('on_nhanh');
  const [subjectCode, setSubjectCode] = useState<SubjectCode>(() =>
    resolveSubjectCode(selectedSubjectSeries)
  );
  const [standardVariant, setStandardVariant] = useState<ExamStandardVariant>('cv_7991');

  // Auto-selected semester scope lessons
  const [selectedLessonIds, setSelectedLessonIds] = useState<string[]>([]);

  // Outline (Khung 2B) integration
  const [showOutlinePanel, setShowOutlinePanel] = useState(false);
  const [outlineRatio, setOutlineRatio] = useState<number>(0);
  const [outlineText, setOutlineText] = useState<string>('');

  // Quick practice state
  const [quickSectionId, setQuickSectionId] = useState<string>('');
  const [customText, setCustomText] = useState<string>('');
  const [cleanerPhase, setCleanerPhase] = useState<'idle' | 'cleaning' | 'generating'>('idle');

  const [questionCount, setQuestionCount] = useState<number>(5);
  const [customCount, setCustomCount] = useState<string>('');

  useEffect(() => {
    if (pendingQuizCount && pendingQuizCount > 0) {
      const clamped = Math.min(40, Math.max(1, pendingQuizCount));
      if ([5, 10, 15, 20].includes(clamped)) {
        setQuestionCount(clamped);
        setCustomCount('');
      } else {
        setCustomCount(String(clamped));
      }
      setExamMode('on_nhanh');
      setPendingQuizCount(null);
    }
  }, [pendingQuizCount, setPendingQuizCount]);

  const [questionTypes, setQuestionTypes] = useState<QuestionType[]>([
    'mcq',
    'true_false',
    'short_answer',
  ]);
  const [preset, setPreset] = useState<DifficultyPreset>('balanced');
  const [cognitiveLevels, setCognitiveLevels] = useState<CognitiveLevel[]>([
    'nhan_biet',
    'thong_hieu',
    'van_dung',
    'van_dung_cao',
  ]);
  const [timedMode, setTimedMode] = useState<boolean>(true);
  const [timerMode, setTimerMode] = useState<ExamTimerMode>('flexible');
  const [durationMinutes, setDurationMinutes] = useState<number>(15);

  const [isGenerating, setIsGenerating] = useState(false);
  const [stageIndex, setStageIndex] = useState(0);
  const [warning, setWarning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const matrixSpec = useMemo(
    () => getMatrixSpec(subjectCode, examMode, standardVariant),
    [subjectCode, examMode, standardVariant]
  );

  // Sync default duration & allowed question types whenever mode / subject / standard changes
  useEffect(() => {
    if (examMode === 'thi_thu_thpt_2026') {
      setStandardVariant('qd_764');
      setTimerMode('strict');
    } else if (examMode === 'on_nhanh') {
      setTimerMode('flexible');
    }
    if (examMode !== 'on_nhanh') {
      setTimedMode(true);
      setDurationMinutes(matrixSpec.durationMinutes);
    }
  }, [examMode, matrixSpec.durationMinutes]);

  // Enforce subject capabilities even in on_nhanh mode
  useEffect(() => {
    if (matrixSpec.essayOnly) {
      setQuestionTypes(['essay']);
      return;
    }
    setQuestionTypes((prev) => {
      let next = prev.filter((t) => {
        if (t === 'short_answer' && matrixSpec.parts.part_iii.forbidden) return false;
        if (t === 'true_false' && matrixSpec.parts.part_ii.forbidden) return false;
        if (t === 'essay' && examMode === 'on_nhanh') return true;
        return true;
      });
      if (next.length === 0) next = ['mcq'];
      return next;
    });
  }, [matrixSpec, examMode]);

  // Collect lessons ONLY from useCleanerStore or the user's loaded textbookIndex (zero built-in sample books)
  const availableCleanLessons = useMemo<CleanLessonRecord[]>(() => {
    const cleanSubjectCode = resolveSubjectCode(cleanerSubject || textbookIndex?.subject);
    if (cleanerOrderedIds.length > 0 && cleanSubjectCode === subjectCode) {
      return cleanerOrderedIds.map((id) => lessonsMap[id]).filter(Boolean);
    }
    if (textbookIndex && resolveSubjectCode(textbookIndex.subject) === subjectCode) {
      return buildLocalLessonSkeleton(textbookIndex, `idx_${subjectCode}`);
    }
    return [];
  }, [cleanerOrderedIds, lessonsMap, cleanerSubject, textbookIndex, subjectCode]);

  const scopeSuggestion = useMemo(
    () => autoSelectLessonsForMode(availableCleanLessons, examMode),
    [availableCleanLessons, examMode]
  );

  useEffect(() => {
    if (examMode !== 'on_nhanh') {
      setSelectedLessonIds(scopeSuggestion.selectedIds);
    }
  }, [examMode, subjectCode, scopeSuggestion.selectedIds]);

  const selectedScopeTopics = useMemo(() => {
    const idSet = new Set(selectedLessonIds);
    return scopeSuggestion.items.filter((it) => idSet.has(it.id)).map((it) => it.label);
  }, [scopeSuggestion.items, selectedLessonIds]);

  const matrixPreview = useMemo(
    () => buildMatrixPreviewRows(matrixSpec, selectedScopeTopics),
    [matrixSpec, selectedScopeTopics]
  );

  useEffect(() => {
    if (!isGenerating) return;
    setStageIndex(0);
    const t1 = window.setTimeout(() => setStageIndex(1), 1600);
    const t2 = window.setTimeout(() => setStageIndex(2), 3600);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [isGenerating]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const toggleLessonScope = (id: string) => {
    setSelectedLessonIds((prev) =>
      prev.includes(id) ? (prev.length > 1 ? prev.filter((x) => x !== id) : prev) : [...prev, id]
    );
  };

  const toggleType = (t: QuestionType) => {
    if (matrixSpec.essayOnly) return;
    if (t === 'short_answer' && matrixSpec.parts.part_iii.forbidden) return;
    if (t === 'true_false' && matrixSpec.parts.part_ii.forbidden) return;
    setQuestionTypes((prev) =>
      prev.includes(t) ? (prev.length > 1 ? prev.filter((x) => x !== t) : prev) : [...prev, t]
    );
  };

  const toggleLevel = (lvl: CognitiveLevel) => {
    setPreset('custom');
    setCognitiveLevels((prev) =>
      prev.includes(lvl) ? (prev.length > 1 ? prev.filter((x) => x !== lvl) : prev) : [...prev, lvl]
    );
  };

  const handlePresetChange = (next: DifficultyPreset) => {
    setPreset(next);
    if (next === 'balanced') {
      setCognitiveLevels(['nhan_biet', 'thong_hieu', 'van_dung', 'van_dung_cao']);
    } else if (next === 'application_focus') {
      setCognitiveLevels(['thong_hieu', 'van_dung', 'van_dung_cao']);
    }
  };

  const buildFormalModeSnippets = (): Array<{
    id?: string;
    source_type: string;
    subject?: string;
    chapter?: string;
    lesson?: string;
    page_number?: number;
    text?: string;
    image_base64?: string;
    label?: string;
  }> => {
    const snippets: Array<{
      id?: string;
      source_type: string;
      subject?: string;
      chapter?: string;
      lesson?: string;
      page_number?: number;
      text?: string;
      image_base64?: string;
      label?: string;
    }> = [];

    const selectedSet = new Set(selectedLessonIds);
    const chosenLessons = availableCleanLessons.filter((ls) => selectedSet.has(ls.id));

    for (const ls of chosenLessons) {
      if (ls.status === 'done') {
        const cleanSnips = buildCleanLessonTheorySnippets(ls, matrixSpec.subjectLabel);
        cleanSnips.forEach((s) =>
          snippets.push({
            id: s.id,
            source_type: s.sourceType,
            subject: s.subject,
            chapter: s.chapter,
            lesson: s.lesson,
            page_number: s.pageNumber,
            text: s.text,
            label: s.label,
          })
        );
      }
    }

    // Fallback to activeStudyContext / cart or formal scope spec when user uploaded custom PDF without pre-cleaning all lessons
    if (snippets.length === 0) {
      if (activeStudyContext && activeStudyContext.extractedText.trim()) {
        snippets.push({
          id: `ctx_${activeStudyContext.revision}`,
          source_type: activeStudyContext.sourceKind === 'pdf' ? 'pdf_text' : 'toc',
          subject: matrixSpec.subjectLabel,
          chapter: activeStudyContext.chapterTitle,
          lesson: activeStudyContext.lessonTitle,
          page_number: activeStudyContext.pdfPageStart,
          text: activeStudyContext.extractedText,
          label: activeStudyContext.sectionTitle,
        });
      } else if (cart.length > 0) {
        cart.forEach((c) =>
          snippets.push({
            id: c.id,
            source_type: c.sourceType,
            subject: matrixSpec.subjectLabel,
            chapter: c.chapter,
            lesson: c.lesson,
            page_number: c.pageNumber,
            text: c.text,
            image_base64: c.imageBase64,
            label: c.label,
          })
        );
      } else {
        snippets.push({
          id: `matrix_scope_${subjectCode}`,
          source_type: 'toc',
          subject: matrixSpec.subjectLabel,
          chapter: `Phạm vi ${examMode}`,
          lesson: selectedScopeTopics.join(', ') || matrixSpec.subjectLabel,
          text: `Đề kiểm tra môn ${matrixSpec.subjectLabel} theo chương trình GDPT 2018. Phạm vi kiến thức: ${
            selectedScopeTopics.join('; ') || matrixSpec.subjectLabel
          }.`,
          label: matrixSpec.subjectLabel,
        });
      }
    }

    return snippets.slice(0, 12);
  };

  const handleGenerate = async () => {
    if (isGenerating) return;
    setWarning(null);
    setError(null);
    setCleanerPhase('idle');

    const finalCount =
      examMode !== 'on_nhanh'
        ? matrixSpec.totalGeneratedQuestions
        : customCount
          ? Math.min(40, Math.max(1, Number(customCount) || 5))
          : questionCount;

    const controller = new AbortController();
    abortRef.current = controller;
    setIsGenerating(true);

    try {
      let subject = matrixSpec.subjectLabel;
      let chapter = selectedScopeTopics[0] || '';
      let payloadSnippets: Array<{
        id?: string;
        source_type: string;
        subject?: string;
        chapter?: string;
        lesson?: string;
        page_number?: number;
        text?: string;
        image_base64?: string;
        label?: string;
      }> = [];
      let referenceExercises: string[] = [];

      if (examMode === 'on_nhanh') {
        if (targetCleanLesson) {
          let readyLesson = targetCleanLesson;
          if (readyLesson.status !== 'done') {
            setCleanerPhase('cleaning');
            const prioritized = await prioritizeLesson(readyLesson.id);
            if (!prioritized || prioritized.status !== 'done') {
              setError(
                prioritized?.error_message ||
                  'Không thể chuẩn hóa Lý thuyết & Công thức cho bài này. Vui lòng thử lọc lại bài trong Sổ tay.'
              );
              return;
            }
            readyLesson = prioritized;
          }

          setCleanerPhase('generating');
          subject = cleanerSubject || matrixSpec.subjectLabel;
          chapter = readyLesson.chapter_title;

          const cleanSnippets = buildCleanLessonTheorySnippets(readyLesson, subject);
          if (cleanSnippets.length === 0) {
            setWarning(
              'Bài học này chưa có mục Lý thuyết hoặc Công thức đủ dài sau khi lọc. Vui lòng kiểm tra lại trong Sổ tay.'
            );
            return;
          }

          payloadSnippets = cleanSnippets.map((s) => ({
            id: s.id,
            source_type: s.sourceType,
            subject: s.subject,
            chapter: s.chapter,
            lesson: s.lesson,
            page_number: s.pageNumber,
            text: s.text,
            label: s.label,
          }));

          if (useReferenceExercises && readyLesson.extracted_exercises.length > 0) {
            referenceExercises = readyLesson.extracted_exercises.map(
              (ex) => `${ex.title ? `${ex.title}: ` : ''}${ex.content}`
            );
          }
        } else {
          const resolved = getEffectiveSnippets({
            cart,
            activeStudyContext,
            selectedSubjectSeries,
            quickSectionId,
            customText,
          });

          if (resolved.snippets.length === 0 && outlineRatio === 0) {
            setWarning(
              'Chưa có nội dung SGK nào. Hãy chọn bài ở ô Chọn nhanh hoặc mở trang Sách Giáo Khoa.'
            );
            return;
          }

          subject = resolved.subject;
          chapter = resolved.chapter;
          payloadSnippets = resolved.snippets;
        }
      } else {
        payloadSnippets = buildFormalModeSnippets();
      }

      const res = await apiPost<ExamGenerateApiResponse>(
        '/api/exam/generate',
        {
          snippets: payloadSnippets,
          reference_exercises: referenceExercises,
          config: {
            question_count: finalCount,
            question_types: questionTypes,
            difficulty_preset: preset,
            cognitive_levels: cognitiveLevels,
            subject,
            subject_code: subjectCode,
            chapter,
            exam_mode: examMode,
            standard_variant:
              examMode === 'thi_thu_thpt_2026' ? 'qd_764' : standardVariant,
            selected_lessons: selectedScopeTopics,
            outline_ratio: showOutlinePanel ? outlineRatio : 0,
            outline_text: showOutlinePanel ? outlineText : undefined,
            timed_mode: timedMode,
            duration_minutes: durationMinutes,
          },
        },
        controller.signal
      );

      if (res.insufficient_content) {
        setWarning(
          res.warning_message ||
            'Nội dung SGK quá ít hoặc ảnh quá mờ. Vui lòng chọn thêm đoạn kiến thức rõ hơn.'
        );
        return;
      }

      if (!res.questions || res.questions.length === 0) {
        setError('AI chưa sinh được câu hỏi nào từ nguồn kiến thức này. Vui lòng thử lại.');
        return;
      }

      startNewExam({
        id: `exam_${Date.now()}`,
        title: res.title || `Đề ôn tập ${subject}`,
        subject,
        subjectCode,
        chapter,
        config: {
          questionCount: res.questions.length,
          questionTypes,
          difficultyPreset: preset,
          cognitiveLevels,
          subject,
          subjectCode,
          chapter,
          examMode,
          standardVariant:
            examMode === 'thi_thu_thpt_2026' ? 'qd_764' : standardVariant,
          selectedLessons: selectedScopeTopics,
          outlineRatio: showOutlinePanel ? outlineRatio : 0,
          outlineText: showOutlinePanel ? outlineText : undefined,
          timedMode,
          timerMode,
          durationMinutes: res.duration_minutes || durationMinutes,
        },
        questions: res.questions,
        totalPoints: res.total_points ?? 10,
        requiresTrackSelection: Boolean(res.requires_track_selection),
        matrixSummary: res.matrix_summary || null,
        createdAt: Date.now(),
      });
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        setWarning('Đã hủy yêu cầu tạo đề.');
      } else {
        setError(err instanceof Error ? err.message : 'Không thể kết nối máy chủ tạo đề.');
      }
    } finally {
      setIsGenerating(false);
      setCleanerPhase('idle');
      abortRef.current = null;
    }
  };

  return (
    <div className="h-full overflow-y-auto p-3.5 sm:p-5 lg:p-6">
      <div className="mx-auto max-w-4xl space-y-5">
        {/* Draft Resume Banner */}
        {pendingDraft && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-indigo-200 bg-indigo-50 p-4">
            <div className="flex items-start gap-2.5">
              <RotateCcw className="mt-0.5 h-5 w-5 shrink-0 text-indigo-600" />
              <div>
                <p className="text-sm font-bold text-indigo-950">
                  Bạn có muốn làm tiếp đề đang dở không?
                </p>
                <p className="text-xs text-indigo-700">
                  {pendingDraft.exam.title} ({Object.keys(pendingDraft.answers).length}/
                  {pendingDraft.exam.questions.length} câu đã trả lời • Tự lưu nháp an toàn)
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={resumeDraft}
                className="rounded-xl bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
              >
                Làm tiếp ngay
              </button>
              <button
                type="button"
                onClick={discardDraft}
                className="rounded-xl border border-indigo-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50"
              >
                Bỏ nháp
              </button>
            </div>
          </div>
        )}

        {/* Main Configuration Card */}
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Sinh đề ôn tập & Kiểm tra chuẩn Ma trận 2026
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Tuân thủ QĐ 764/QĐ-BGDĐT, CV 7991/BGDĐT-GDTrH & CV 3175 cho toàn bộ 12 môn THPT.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => navigateTo('textbook')}
                className="flex items-center gap-1 rounded-xl border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
              >
                <BookOpen className="h-3.5 w-3.5" />
                <span>Mở SGK</span>
              </button>
              <span className="hidden items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 sm:flex">
                <BookOpenCheck className="h-3.5 w-3.5" />
                <span>Thang 10.00đ</span>
              </span>
            </div>
          </div>

          {/* 1. Exam Mode (6 modes) & Subject (12 subjects) */}
          <div className="mt-4 space-y-3">
            <div>
              <label className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-slate-600">
                Chế độ kỳ thi (6 chế độ)
              </label>
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-6">
                {EXAM_MODE_OPTIONS.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setExamMode(m.id)}
                    className={`rounded-xl border px-2.5 py-2 text-center text-xs font-semibold transition ${
                      examMode === m.id
                        ? 'border-indigo-600 bg-indigo-600 text-white shadow-sm'
                        : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-slate-600">
                  Môn học (12 môn THPT 2026)
                </label>
                <select
                  aria-label="Chọn môn học tạo đề"
                  value={subjectCode}
                  onChange={(e) => setSubjectCode(e.target.value as SubjectCode)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-800 outline-none focus:border-indigo-500"
                >
                  {ALL_12_SUBJECTS.map((s) => (
                    <option key={s.code} value={s.code}>
                      {s.label}
                      {s.essay_only
                        ? ' (Tự luận 100%)'
                        : !s.supports_short_answer
                          ? ' (Không có P.III Trả lời ngắn)'
                          : ''}
                    </option>
                  ))}
                </select>
              </div>

              {examMode !== 'on_nhanh' && (
                <div>
                  <label className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-slate-600">
                    Biến thể quy chuẩn đề thi
                  </label>
                  {examMode === 'thi_thu_thpt_2026' ? (
                    <div className="rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-800">
                      Cố định: Chuẩn QĐ 764/QĐ-BGDĐT (THPT 2026)
                    </div>
                  ) : subjectCode === 'ngu_van' ? (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
                      Cố định Ngữ văn: Chuẩn CV 3175 (Tự luận 100% — Ngữ liệu ngoài SGK)
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => setStandardVariant('cv_7991')}
                        className={`rounded-xl border px-2.5 py-2 text-[11px] font-bold transition ${
                          standardVariant === 'cv_7991'
                            ? 'border-indigo-600 bg-indigo-600 text-white'
                            : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        CV 7991 (7đ TN + 3đ TL)
                      </button>
                      <button
                        type="button"
                        onClick={() => setStandardVariant('qd_764')}
                        className={`rounded-xl border px-2.5 py-2 text-[11px] font-bold transition ${
                          standardVariant === 'qd_764'
                            ? 'border-indigo-600 bg-indigo-600 text-white'
                            : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        QĐ 764 (100% TN - K12)
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* 2. Knowledge Source OR Auto Semester Scope + Matrix Preview Table */}
          {examMode === 'on_nhanh' ? (
            <div className="mt-4">
              {targetCleanLesson ? (
                <div className="space-y-2.5 rounded-2xl border border-indigo-200 bg-indigo-50/70 p-3.5 text-xs text-indigo-950">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 rounded-full bg-indigo-600 px-2 py-0.5 text-[10px] font-bold text-white">
                          <FileCheck2 className="h-3 w-3" />
                          <span>Từ Sổ tay Lý thuyết & Công thức</span>
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            targetCleanLesson.status === 'done'
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {targetCleanLesson.status === 'done'
                            ? `Đã chuẩn hóa (${targetCleanLesson.formula_cards.length} CT • ${targetCleanLesson.theory_blocks.length} mục)`
                            : 'Chưa lọc xong — sẽ ưu tiên chuẩn hóa trước khi tạo đề'}
                        </span>
                      </div>
                      <p className="mt-1.5 text-sm font-bold text-slate-900">
                        Chương {targetCleanLesson.chapter_index} • Bài {targetCleanLesson.lesson_index}:{' '}
                        {targetCleanLesson.lesson_title}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => setExamTargetLessonId(null)}
                      className="flex items-center gap-1 rounded-lg border border-indigo-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
                    >
                      <Unlink className="h-3 w-3" />
                      <span>Chọn nguồn khác</span>
                    </button>
                  </div>

                  {targetCleanLesson.extracted_exercises.length > 0 && (
                    <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-indigo-200 bg-white px-3 py-2 text-xs font-medium text-slate-700">
                      <input
                        type="checkbox"
                        checked={useReferenceExercises}
                        onChange={(e) => setUseReferenceExercises(e.target.checked)}
                        className="h-4 w-4 rounded text-indigo-600"
                      />
                      <span>
                        Tham khảo dạng bài tập gốc trong SGK của bài này (
                        <strong>{targetCleanLesson.extracted_exercises.length}</strong> bài tập đã
                        tách riêng)
                      </span>
                    </label>
                  )}
                </div>
              ) : (
                <StudySourceSelector
                  quickSectionId={quickSectionId}
                  onQuickSectionChange={setQuickSectionId}
                  customText={customText}
                  onCustomTextChange={setCustomText}
                />
              )}
            </div>
          ) : (
            <div className="mt-4 space-y-4">
              {/* Auto Semester Lesson Selector */}
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-bold text-slate-800">
                    Phạm vi kiến thức gợi ý ({selectedLessonIds.length}/{scopeSuggestion.items.length} bài)
                  </p>
                  {(examMode === 'cuoi_ki_1' || examMode === 'cuoi_ki_2') && (
                    <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-bold text-indigo-700">
                      Phân bổ Cuối kỳ: 30% nửa đầu — 70% nửa sau
                    </span>
                  )}
                </div>

                {scopeSuggestion.items.length === 0 ? (
                  <p className="mt-2 text-xs text-slate-500">
                    Chưa có cây bài học PDF cho môn này — hệ thống sẽ bám chuẩn chương trình {matrixSpec.subjectLabel} 2026 (hoặc bạn có thể tải PDF SGK ở trang Sách Giáo Khoa).
                  </p>
                ) : (
                  <div className="mt-2.5 grid max-h-40 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2">
                    {scopeSuggestion.items.map((item) => {
                      const checked = selectedLessonIds.includes(item.id);
                      return (
                        <label
                          key={item.id}
                          className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] transition ${
                            checked
                              ? 'border-indigo-300 bg-indigo-50 font-semibold text-indigo-950'
                              : 'border-slate-200 bg-white text-slate-600'
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleLessonScope(item.id)}
                              className="h-3.5 w-3.5 shrink-0 rounded text-indigo-600"
                            />
                            <span className="truncate">{item.label}</span>
                          </div>
                          {item.weightPercent && checked && (
                            <span className="shrink-0 rounded bg-indigo-200/70 px-1.5 py-0.5 text-[10px] font-bold text-indigo-800">
                              {item.weightPercent}%
                            </span>
                          )}
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 2D Matrix Preview Table */}
              <div className="rounded-2xl border border-indigo-200 bg-white p-3.5 shadow-sm">
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-indigo-900">
                    <Table2 className="h-4 w-4 text-indigo-600" />
                    <span>Bảng Ma trận xem trước ({matrixSpec.standardLabel})</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-bold">
                    <span className="rounded-full bg-slate-100 px-2 py-0.5 text-slate-700">
                      {matrixSpec.durationMinutes} phút
                    </span>
                    <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-emerald-800">
                      Tổng: {fromCentipoints(matrixPreview.grandTotalX100).toFixed(2)}đ
                    </span>
                  </div>
                </div>

                <div className="max-w-full overflow-x-auto">
                  <table className="w-full min-w-[640px] border-collapse text-center text-[11px]">
                    <thead>
                      <tr className="bg-slate-100 text-slate-700">
                        <th rowSpan={2} className="border border-slate-200 px-2 py-1.5 text-left font-bold">
                          Chương / Bài đã chọn
                        </th>
                        <th colSpan={3} className="border border-slate-200 px-1 py-1 font-bold">
                          Phần I ({matrixSpec.parts.part_i.count} câu)
                        </th>
                        <th colSpan={3} className="border border-slate-200 px-1 py-1 font-bold">
                          Phần II ({matrixSpec.parts.part_ii.scored_count} câu Đ/S)
                        </th>
                        <th colSpan={3} className="border border-slate-200 px-1 py-1 font-bold">
                          Phần III ({matrixSpec.parts.part_iii.count} câu TLN)
                        </th>
                        <th colSpan={3} className="border border-slate-200 px-1 py-1 font-bold">
                          Phần IV ({matrixSpec.parts.part_iv.count} bài TL)
                        </th>
                        <th rowSpan={2} className="border border-slate-200 px-2 py-1.5 font-bold text-indigo-800">
                          Điểm
                        </th>
                      </tr>
                      <tr className="bg-slate-50 text-[10px] font-semibold text-slate-500">
                        {['PI', 'PII', 'PIII', 'PIV'].map((p) => (
                          <React.Fragment key={p}>
                            <th className="border border-slate-200 px-1 py-0.5">B</th>
                            <th className="border border-slate-200 px-1 py-0.5">H</th>
                            <th className="border border-slate-200 px-1 py-0.5">VD</th>
                          </React.Fragment>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {matrixPreview.rows.map((r, rIdx) => (
                        <tr key={rIdx} className="hover:bg-slate-50/70">
                          <td className="border border-slate-200 px-2 py-1 text-left font-medium text-slate-800">
                            {r.topic}
                          </td>
                          <td className="border border-slate-200 px-1 py-1">{r.pi_nb || '·'}</td>
                          <td className="border border-slate-200 px-1 py-1">{r.pi_th || '·'}</td>
                          <td className="border border-slate-200 px-1 py-1">{r.pi_vd || '·'}</td>
                          <td className="border border-slate-200 px-1 py-1">{r.pii_nb || '·'}</td>
                          <td className="border border-slate-200 px-1 py-1">{r.pii_th || '·'}</td>
                          <td className="border border-slate-200 px-1 py-1">{r.pii_vd || '·'}</td>
                          <td className="border border-slate-200 px-1 py-1">{r.piii_nb || '·'}</td>
                          <td className="border border-slate-200 px-1 py-1">{r.piii_th || '·'}</td>
                          <td className="border border-slate-200 px-1 py-1">{r.piii_vd || '·'}</td>
                          <td className="border border-slate-200 px-1 py-1">{r.piv_nb || '·'}</td>
                          <td className="border border-slate-200 px-1 py-1">{r.piv_th || '·'}</td>
                          <td className="border border-slate-200 px-1 py-1">{r.piv_vd || '·'}</td>
                          <td className="border border-slate-200 px-2 py-1 font-bold text-indigo-700">
                            {fromCentipoints(r.totalPointsX100).toFixed(2)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {matrixSpec.parts.part_i.english_sections && (
                  <p className="mt-2 text-[11px] text-slate-600">
                    <strong>6 dạng Tiếng Anh 2026:</strong>{' '}
                    {matrixSpec.parts.part_i.english_sections
                      .map((s) => `${s.name} (${s.count})`)
                      .join(' • ')}
                  </p>
                )}
                {matrixSpec.requiresTrackSelection && (
                  <p className="mt-2 text-[11px] text-indigo-700">
                    <strong>Tin học QĐ 764:</strong> Đề sinh 6 câu Phần II (2 Chung + 2 KHMT + 2 THƯD); khi thi bạn chọn đúng 1 định hướng để chấm tròn 10.00đ.
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Optional Outline Slider (Khung 2B) */}
          <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                <SlidersHorizontal className="h-3.5 w-3.5 text-indigo-600" />
                <span>Lấy câu từ Đề cương ôn tập (tùy chọn)</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowOutlinePanel((v) => !v);
                  if (!showOutlinePanel && outlineRatio === 0) setOutlineRatio(50);
                }}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-50"
              >
                {showOutlinePanel ? 'Ẩn đề cương' : 'Nhập Đề cương'}
              </button>
            </div>

            {showOutlinePanel && (
              <div className="mt-3 space-y-2.5">
                <div className="flex items-center gap-3 text-xs">
                  <span className="font-semibold text-slate-600">
                    Tỷ lệ câu từ Đề cương: <strong className="text-indigo-700">{outlineRatio}%</strong>
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={10}
                    value={outlineRatio}
                    onChange={(e) => setOutlineRatio(Number(e.target.value))}
                    className="flex-1 accent-indigo-600"
                  />
                </div>
                <textarea
                  rows={3}
                  value={outlineText}
                  onChange={(e) => setOutlineText(e.target.value)}
                  placeholder="Dán nội dung đề cương của trường bạn tại đây để AI trích/tạo biến thể thay số theo tỷ lệ đã chọn..."
                  className="w-full rounded-xl border border-slate-200 bg-white p-2.5 text-xs outline-none focus:border-indigo-500"
                />
              </div>
            )}
          </div>

          {/* Quick-Practice Custom Controls (hidden when using locked 2026 formal matrix) */}
          {examMode === 'on_nhanh' && (
            <>
              <div className="mt-5">
                <label className="mb-2 block text-xs font-bold uppercase tracking-wide text-slate-600">
                  Số lượng câu hỏi
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  {[5, 10, 15, 20].map((num) => (
                    <button
                      key={num}
                      type="button"
                      onClick={() => {
                        setQuestionCount(num);
                        setCustomCount('');
                      }}
                      className={`rounded-xl px-3.5 py-1.5 text-xs font-semibold transition ${
                        !customCount && questionCount === num
                          ? 'bg-indigo-600 text-white shadow-sm'
                          : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {num} câu
                    </button>
                  ))}
                  <input
                    type="number"
                    min={1}
                    max={40}
                    value={customCount}
                    onChange={(e) => setCustomCount(e.target.value)}
                    placeholder="Tùy chỉnh..."
                    className="w-28 rounded-xl border border-slate-200 px-3 py-1.5 text-xs outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              <div className="mt-5">
                <label className="mb-2 block text-xs font-bold uppercase tracking-wide text-slate-600">
                  Dạng câu hỏi (khóa theo chuẩn môn {matrixSpec.subjectLabel})
                </label>
                <div className="grid gap-2 sm:grid-cols-4">
                  {[
                    {
                      id: 'mcq' as const,
                      label: 'Trắc nghiệm 4 chọn 1',
                      sub: 'A / B / C / D',
                      disabled: matrixSpec.essayOnly,
                    },
                    {
                      id: 'true_false' as const,
                      label: 'Đúng / Sai (4 ý)',
                      sub: '10-25-50-100%',
                      disabled: matrixSpec.essayOnly || Boolean(matrixSpec.parts.part_ii.forbidden),
                    },
                    {
                      id: 'short_answer' as const,
                      label: 'Trả lời ngắn',
                      sub: 'Tối đa 4 ký tự số',
                      disabled: matrixSpec.essayOnly || Boolean(matrixSpec.parts.part_iii.forbidden),
                    },
                    {
                      id: 'essay' as const,
                      label: 'Tự luận (Rubric)',
                      sub: 'Gõ / chụp bài giải',
                      disabled: false,
                    },
                  ].map((item) => {
                    const active = questionTypes.includes(item.id);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        disabled={item.disabled}
                        onClick={() => toggleType(item.id)}
                        className={`rounded-xl border p-2.5 text-left transition disabled:cursor-not-allowed disabled:opacity-40 ${
                          active
                            ? 'border-indigo-500 bg-indigo-50 text-indigo-950'
                            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        <div className="text-xs font-bold">{item.label}</div>
                        <div className="text-[11px] text-slate-500">{item.sub}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="mt-5">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <label className="text-xs font-bold uppercase tracking-wide text-slate-600">
                    Mức độ nhận thức (40% Biết — 30% Hiểu — 30% VD)
                  </label>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => handlePresetChange('balanced')}
                      className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold ${
                        preset === 'balanced'
                          ? 'bg-indigo-600 text-white'
                          : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      Cân bằng
                    </button>
                    <button
                      type="button"
                      onClick={() => handlePresetChange('application_focus')}
                      className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold ${
                        preset === 'application_focus'
                          ? 'bg-indigo-600 text-white'
                          : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      Ôn kỹ vận dụng
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  {[
                    { id: 'nhan_biet' as const, label: 'Nhận biết' },
                    { id: 'thong_hieu' as const, label: 'Thông hiểu' },
                    { id: 'van_dung' as const, label: 'Vận dụng' },
                    { id: 'van_dung_cao' as const, label: 'Vận dụng cao' },
                  ].map((lvl) => {
                    const active = cognitiveLevels.includes(lvl.id);
                    return (
                      <button
                        key={lvl.id}
                        type="button"
                        onClick={() => toggleLevel(lvl.id)}
                        className={`rounded-xl border px-3 py-1.5 text-xs font-semibold ${
                          active
                            ? 'border-indigo-500 bg-indigo-50 text-indigo-700'
                            : 'border-slate-200 bg-white text-slate-500'
                        }`}
                      >
                        {lvl.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          {/* Timer Config */}
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
            <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-800">
              <input
                type="checkbox"
                checked={timedMode}
                onChange={(e) => setTimedMode(e.target.checked)}
                className="h-4 w-4 rounded text-indigo-600"
              />
              <Clock className="h-4 w-4 text-indigo-600" />
              <span>Bật đồng hồ đếm ngược phòng thi</span>
            </label>

            {timedMode && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <div className="flex items-center rounded-lg border border-slate-200 bg-white p-0.5 text-[11px] font-semibold">
                  <button
                    type="button"
                    onClick={() => setTimerMode('flexible')}
                    className={`rounded-md px-2 py-0.5 ${
                      timerMode === 'flexible' ? 'bg-indigo-600 text-white' : 'text-slate-600'
                    }`}
                    title="Thoát ra sẽ dừng đồng hồ, vào lại đếm tiếp số giây còn lại"
                  >
                    Ôn tập linh hoạt
                  </button>
                  <button
                    type="button"
                    onClick={() => setTimerMode('strict')}
                    className={`rounded-md px-2 py-0.5 ${
                      timerMode === 'strict' ? 'bg-rose-600 text-white' : 'text-slate-600'
                    }`}
                    title="Lưu mốc hạn nộp giờ thực; hết hạn tự khóa và chấm bài"
                  >
                    Thi thử bấm giờ thật
                  </button>
                </div>

                {matrixSpec.allowedDurations && examMode !== 'on_nhanh' && (
                  <div className="flex gap-1">
                    {matrixSpec.allowedDurations.map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setDurationMinutes(d)}
                        className={`rounded-lg px-2 py-1 font-semibold ${
                          durationMinutes === d
                            ? 'bg-indigo-600 text-white'
                            : 'border border-slate-200 bg-white text-slate-600'
                        }`}
                      >
                        {d}p
                      </button>
                    ))}
                  </div>
                )}
                <input
                  type="number"
                  min={1}
                  max={180}
                  value={durationMinutes}
                  onChange={(e) => setDurationMinutes(Math.max(1, Number(e.target.value) || 15))}
                  className="w-16 rounded-lg border border-slate-200 bg-white px-2 py-1 text-center font-semibold"
                />
                <span className="text-slate-600">phút</span>
              </div>
            )}
          </div>

          {/* Warning / Error */}
          {warning && (
            <div className="mt-4 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <span>{warning}</span>
            </div>
          )}
          {error && (
            <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
              {error}
            </div>
          )}

          {/* Two-step Cleaner + Exam Progress Bar */}
          {isGenerating && cleanerPhase !== 'idle' && (
            <div className="mt-4 rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2.5 text-xs text-indigo-900">
              <div className="flex items-center justify-between font-semibold">
                <span className="flex items-center gap-1.5">
                  {cleanerPhase === 'cleaning' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600" />
                  ) : (
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                  )}
                  Đang chuẩn hóa bài học (1/2)
                </span>
                <span>→</span>
                <span
                  className={`flex items-center gap-1.5 ${
                    cleanerPhase === 'generating' ? 'text-indigo-700' : 'text-slate-400'
                  }`}
                >
                  {cleanerPhase === 'generating' && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600" />
                  )}
                  Đang tạo đề (2/2)
                </span>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-indigo-100">
                <div
                  className={`h-full rounded-full bg-indigo-600 transition-all duration-300 ${
                    cleanerPhase === 'cleaning' ? 'w-1/2' : 'w-full'
                  }`}
                />
              </div>
            </div>
          )}

          {/* Action Buttons */}
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={isGenerating}
              onClick={() => void handleGenerate()}
              className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isGenerating ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>
                    {cleanerPhase === 'cleaning'
                      ? 'Đang chuẩn hóa bài học (1/2)...'
                      : cleanerPhase === 'generating'
                        ? 'Đang tạo đề (2/2)...'
                        : PROGRESS_STAGES[stageIndex]}
                  </span>
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" />
                  <span>
                    {examMode === 'on_nhanh'
                      ? 'Tạo đề ôn tập ngay'
                      : `Sinh đề ${matrixSpec.subjectLabel} chuẩn 10.00đ`}
                  </span>
                </>
              )}
            </button>

            {isGenerating && (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-bold text-rose-700 hover:bg-rose-100"
              >
                <XCircle className="h-4 w-4" />
                <span>Hủy</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
