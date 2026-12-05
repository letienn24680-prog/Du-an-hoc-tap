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
  Table2,
  SlidersHorizontal,
  Bot,
  GraduationCap,
  MessageSquareText,
  Lock,
  FileUp,
  FileText,
  X,
} from 'lucide-react';
import { apiPost } from '../../lib/api';
import { extractOutlineFileText } from '../../lib/outlineFileExtractor';
import { useAppStore } from '../../store/useAppStore';
import { useCleanerStore } from '../../store/useCleanerStore';
import { useExamStore } from '../../store/useExamStore';
import { useSelfStudyStore } from '../../store/useSelfStudyStore';
import { useTextbookStore } from '../../store/useTextbookStore';
import { useTutorStore } from '../../store/useTutorStore';
import { buildCleanLessonTheorySnippets } from '../textbook/textbookCleanerEngine';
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
  buildMatrixPreviewRows,
  EXAM_MODE_OPTIONS,
  getMatrixSpec,
  resolveSubjectCode,
} from './examMatrixHelper';
import { fromCentipoints } from './grading';
import {
  buildExamSnippetsFromSections,
  buildLessonSectionItem,
  buildStudyContextFromSections,
  SelfStudyTopicSelector,
} from './SelfStudyTopicSelector';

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
  const {
    activeStudyContext,
    setActiveStudyContext,
    textbookIndex,
    pendingQuizCount,
    setPendingQuizCount,
  } = useTextbookStore();
  const {
    activeTextbookId: cleanerTextbookId,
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
  const {
    selectedStudySections,
    selectedStudyMode,
    tutorStudyStyle,
    addStudySection,
    setSelectedStudyMode,
    setTutorStudyStyle,
    syncToSupabaseCheckpoint,
  } = useSelfStudyStore();
  const { setMode: setTutorMode, setStudyStyle: setTutorStoreStyle, addWhiteboardEntry } =
    useTutorStore();

  // Core 2026 matrix states
  const [examMode, setExamMode] = useState<ExamMode>('on_nhanh');
  const [subjectCode, setSubjectCode] = useState<SubjectCode>(() =>
    resolveSubjectCode(selectedStudySections[0]?.subject || selectedSubjectSeries)
  );
  const [standardVariant, setStandardVariant] = useState<ExamStandardVariant>('cv_7991');

  // Outline (Khung 2B) integration
  const [showOutlinePanel, setShowOutlinePanel] = useState(false);
  const [outlineRatio, setOutlineRatio] = useState<number>(0);
  const [outlineText, setOutlineText] = useState<string>('');
  const [outlineFileInfo, setOutlineFileInfo] = useState<{ name: string; charCount: number } | null>(
    null
  );
  const [outlineUploading, setOutlineUploading] = useState(false);
  const [outlineUploadError, setOutlineUploadError] = useState<string | null>(null);
  const [outlineDragging, setOutlineDragging] = useState(false);

  const [cleanerPhase, setCleanerPhase] = useState<'idle' | 'cleaning' | 'generating'>('idle');
  const [isLaunchingTutor, setIsLaunchingTutor] = useState(false);

  const [questionCount, setQuestionCount] = useState<number>(5);
  const [customCount, setCustomCount] = useState<string>('');

  // Bridge incoming examTargetLessonId from TextbookExplorer / CleanNotebook into useSelfStudyStore
  useEffect(() => {
    if (!examTargetLessonId) return;
    const lesson = lessonsMap[examTargetLessonId];
    if (!lesson) return;
    const item = buildLessonSectionItem(lesson, {
      textbookId: cleanerTextbookId,
      textbookTitle: textbookIndex?.book_title,
      subject: cleanerSubject || selectedSubjectSeries,
    });
    addStudySection(item);
    setSelectedStudyMode('exam');
    setExamTargetLessonId(null);
  }, [
    examTargetLessonId,
    lessonsMap,
    cleanerTextbookId,
    textbookIndex?.book_title,
    cleanerSubject,
    selectedSubjectSeries,
    addStudySection,
    setSelectedStudyMode,
    setExamTargetLessonId,
  ]);

  // Keep subjectCode in sync with newly selected self-study sections
  const firstSelectedSubject = selectedStudySections[0]?.subject || '';
  useEffect(() => {
    if (firstSelectedSubject.trim()) {
      setSubjectCode(resolveSubjectCode(firstSelectedSubject));
    }
  }, [firstSelectedSubject]);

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

  // Lock exam scope labels directly to the user's selected knowledge sections
  const selectedScopeTopics = useMemo(
    () => selectedStudySections.map((s) => s.label),
    [selectedStudySections]
  );

  // Check if any matched in-memory CleanLesson has extracted textbook exercises
  const matchedCleanerLessons = useMemo(() => {
    const ids = new Set(
      selectedStudySections.map((s) => s.lessonId).filter((x): x is string => Boolean(x))
    );
    return cleanerOrderedIds
      .map((id) => lessonsMap[id])
      .filter((ls): ls is CleanLessonRecord => Boolean(ls && ids.has(ls.id)));
  }, [selectedStudySections, cleanerOrderedIds, lessonsMap]);

  const totalMatchedReferenceExercises = useMemo(
    () =>
      matchedCleanerLessons.reduce(
        (sum, ls) => sum + (ls.extracted_exercises?.length || 0),
        0
      ),
    [matchedCleanerLessons]
  );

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

  const handleOutlineFileSelect = async (file?: File | null) => {
    if (!file) return;
    setOutlineUploadError(null);
    setOutlineUploading(true);
    setShowOutlinePanel(true);
    try {
      const res = await extractOutlineFileText(file);
      setOutlineText((prev) =>
        prev.trim() ? `${prev.trim()}\n\n${res.extractedText}` : res.extractedText
      );
      setOutlineFileInfo({ name: res.filename, charCount: res.charCount });
      if (outlineRatio === 0) {
        setOutlineRatio(50);
      }
    } catch (err) {
      setOutlineUploadError(
        err instanceof Error ? err.message : 'Không thể đọc nội dung file đề cương.'
      );
    } finally {
      setOutlineUploading(false);
    }
  };

  const handleStartTutorSession = async () => {
    setWarning(null);
    setError(null);
    if (selectedStudySections.length === 0) {
      setWarning('Vui lòng chọn ít nhất 1 bài/mục kiến thức phía trên trước khi bắt đầu');
      return;
    }

    setIsLaunchingTutor(true);
    try {
      const ctx = buildStudyContextFromSections(
        selectedStudySections,
        tutorStudyStyle,
        activeStudyContext?.revision ?? 0
      );
      setActiveStudyContext(ctx);
      setTutorMode('socratic');
      setTutorStoreStyle(tutorStudyStyle);

      if (ctx.formulaSummaryMarkdown && ctx.formulaSummaryMarkdown.trim()) {
        addWhiteboardEntry(
          `Tóm tắt kiến thức & công thức: ${ctx.sectionTitle}`,
          ctx.formulaSummaryMarkdown
        );
      }

      void syncToSupabaseCheckpoint(true);
      navigateTo('tutor');
    } finally {
      setIsLaunchingTutor(false);
    }
  };

  const handleGenerate = async () => {
    if (isGenerating) return;
    setWarning(null);
    setError(null);
    setCleanerPhase('idle');

    if (selectedStudySections.length === 0) {
      setWarning('Vui lòng chọn ít nhất 1 bài/mục kiến thức phía trên trước khi bắt đầu');
      return;
    }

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
      let subject = selectedStudySections[0]?.subject || matrixSpec.subjectLabel;
      const chapter =
        selectedStudySections.map((s) => s.chapterTitle).filter(Boolean)[0] ||
        selectedScopeTopics[0] ||
        '';
      let payloadSnippets = buildExamSnippetsFromSections(
        selectedStudySections,
        matrixSpec.subjectLabel
      );
      const referenceExercises: string[] = [];

      // If any selected lesson from cleaner store isn't cleaned yet and has PDF loaded, prioritize cleaning first
      if (
        selectedStudySections.length === 1 &&
        matchedCleanerLessons.length === 1 &&
        matchedCleanerLessons[0].status !== 'done' &&
        useTextbookStore.getState().activePdfDoc
      ) {
        setCleanerPhase('cleaning');
        const prioritized = await prioritizeLesson(matchedCleanerLessons[0].id);
        if (prioritized && prioritized.status === 'done') {
          setCleanerPhase('generating');
          subject = cleanerSubject || subject;
          const cleanSnips = buildCleanLessonTheorySnippets(prioritized, subject);
          if (cleanSnips.length > 0) {
            payloadSnippets = cleanSnips.map((s) => ({
              id: s.id,
              source_type: s.sourceType,
              subject: s.subject,
              chapter: s.chapter,
              lesson: s.lesson,
              page_number: s.pageNumber,
              text: s.text,
              label: s.label,
            }));
          }
          if (useReferenceExercises && prioritized.extracted_exercises.length > 0) {
            prioritized.extracted_exercises.forEach((ex) => {
              referenceExercises.push(`${ex.title ? `${ex.title}: ` : ''}${ex.content}`);
            });
          }
        }
      } else if (useReferenceExercises && matchedCleanerLessons.length > 0) {
        matchedCleanerLessons.forEach((ls) => {
          (ls.extracted_exercises || []).forEach((ex) => {
            referenceExercises.push(`${ex.title ? `${ex.title}: ` : ''}${ex.content}`);
          });
        });
      }

      const res = await apiPost<ExamGenerateApiResponse>(
        '/api/exam/generate',
        {
          snippets: payloadSnippets,
          reference_exercises: referenceExercises.slice(0, 15),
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

      void syncToSupabaseCheckpoint(true);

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

        {/* 1. Self-Study Knowledge Topic Selector */}
        <SelfStudyTopicSelector />

        {/* 2. Study Mode Switcher (Practice Exam vs. Face-to-Face AI Tutor) */}
        <section
          aria-label="Chọn cơ chế tự học cho phần này"
          className={`rounded-2xl border p-4 shadow-sm transition sm:p-5 ${
            selectedStudySections.length > 0
              ? 'border-indigo-300 bg-gradient-to-br from-indigo-50/60 via-white to-emerald-50/40'
              : 'border-slate-200 bg-white'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-indigo-600 text-xs font-bold text-white">
                2
              </span>
              <h2 className="text-base font-bold text-slate-900">
                Chọn cơ chế tự học cho phần này
              </h2>
            </div>

            {selectedStudySections.length > 0 ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-[11px] font-bold text-emerald-800">
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>Đã sẵn sàng ({selectedStudySections.length} mục kiến thức)</span>
              </span>
            ) : (
              <span className="rounded-full bg-amber-100 px-2.5 py-1 text-[11px] font-semibold text-amber-800">
                Hãy chọn kiến thức ở Bước 1 trước
              </span>
            )}
          </div>

          <div className="mt-3.5 grid grid-cols-1 gap-3 sm:grid-cols-2">
            {/* Option A: Practice Exam Mode */}
            <button
              type="button"
              onClick={() => setSelectedStudyMode('exam')}
              aria-pressed={selectedStudyMode === 'exam'}
              className={`flex items-start gap-3 rounded-2xl border-2 p-4 text-left transition ${
                selectedStudyMode === 'exam'
                  ? 'border-indigo-600 bg-indigo-50/80 shadow-sm ring-2 ring-indigo-500/15'
                  : 'border-slate-200 bg-white hover:border-indigo-200 hover:bg-slate-50'
              }`}
            >
              <div
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                  selectedStudyMode === 'exam'
                    ? 'bg-indigo-600 text-white'
                    : 'bg-indigo-50 text-indigo-600'
                }`}
              >
                <GraduationCap className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-bold text-slate-900">
                    Lựa chọn A — Học theo Đề ôn tập
                  </span>
                  {selectedStudyMode === 'exam' && (
                    <span className="rounded-full bg-indigo-600 px-2 py-0.5 text-[10px] font-bold text-white">
                      Đang chọn
                    </span>
                  )}
                </div>
                <p className="mt-1 text-xs text-slate-600">
                  Khóa đúng phần kiến thức vừa chọn để sinh đề luyện tập chuẩn Ma trận 2026 (Ôn nhanh, Giữa kỳ, Cuối kỳ, TN THPT).
                </p>
              </div>
            </button>

            {/* Option B: Face-to-Face AI Tutor Mode */}
            <button
              type="button"
              onClick={() => setSelectedStudyMode('tutor')}
              aria-pressed={selectedStudyMode === 'tutor'}
              className={`flex items-start gap-3 rounded-2xl border-2 p-4 text-left transition ${
                selectedStudyMode === 'tutor'
                  ? 'border-emerald-600 bg-emerald-50/80 shadow-sm ring-2 ring-emerald-500/15'
                  : 'border-slate-200 bg-white hover:border-emerald-200 hover:bg-slate-50'
              }`}
            >
              <div
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                  selectedStudyMode === 'tutor'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-emerald-50 text-emerald-600'
                }`}
              >
                <Bot className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-bold text-slate-900">
                    Lựa chọn B — Học theo Gia sư AI
                  </span>
                  {selectedStudyMode === 'tutor' && (
                    <span className="rounded-full bg-emerald-600 px-2 py-0.5 text-[10px] font-bold text-white">
                      Đang chọn
                    </span>
                  )}
                </div>
                <p className="mt-1 text-xs text-slate-600">
                  Mở Bảng trắng tóm tắt công thức & học 1-1 với Gia sư AI giảng từng bước hoặc kiểm tra vấn đáp ngay lập tức.
                </p>
              </div>
            </button>
          </div>
        </section>

        {/* Option B Launch Panel: Face-to-Face AI Tutor */}
        {selectedStudyMode === 'tutor' ? (
          <div className="rounded-2xl border border-emerald-200 bg-white p-4 shadow-sm sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Học 1-1 với Gia sư AI theo phần kiến thức đã chọn
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  Gia sư AI sẽ mở lời giảng ngay đúng phần kiến thức đã chọn và ghi tóm tắt công thức lên Bảng trắng.
                </p>
              </div>
            </div>

            <div className="mt-4">
              <label className="mb-2 block text-xs font-bold uppercase tracking-wide text-slate-600">
                Chọn phong cách học với Gia sư AI
              </label>
              <div className="grid gap-2.5 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setTutorStudyStyle('step_by_step_socratic')}
                  className={`flex items-start gap-2.5 rounded-xl border-2 p-3 text-left transition ${
                    tutorStudyStyle === 'step_by_step_socratic'
                      ? 'border-emerald-600 bg-emerald-50 text-emerald-950'
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <MessageSquareText className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                  <div>
                    <div className="text-xs font-bold">
                      Giảng giải từng bước + Hỏi đáp gợi mở
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-500">
                      Đi từ bản chất, công thức trọng tâm và đặt câu hỏi gợi mở từng bước.
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setTutorStudyStyle('oral_quiz')}
                  className={`flex items-start gap-2.5 rounded-xl border-2 p-3 text-left transition ${
                    tutorStudyStyle === 'oral_quiz'
                      ? 'border-emerald-600 bg-emerald-50 text-emerald-950'
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                  <div>
                    <div className="text-xs font-bold">Kiểm tra vấn đáp kiến thức</div>
                    <div className="mt-0.5 text-[11px] text-slate-500">
                      Gia sư đóng vai giám khảo hỏi đáp trực tiếp để kiểm tra độ nhớ & hiểu bài.
                    </div>
                  </div>
                </button>
              </div>
            </div>

            {selectedStudySections.length === 0 ? (
              <div className="mt-4 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-medium text-amber-900">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <span>Vui lòng chọn ít nhất 1 bài/mục kiến thức phía trên trước khi bắt đầu</span>
              </div>
            ) : (
              <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 text-xs text-emerald-950">
                <p className="font-bold">
                  Nội dung sẽ nạp vào Gia sư AI ({selectedStudySections.length} mục):
                </p>
                <p className="mt-1 text-emerald-900">
                  {selectedStudySections.map((s) => s.label).join(' • ')}
                </p>
              </div>
            )}

            <div className="mt-4">
              <button
                type="button"
                disabled={selectedStudySections.length === 0 || isLaunchingTutor}
                onClick={() => void handleStartTutorSession()}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isLaunchingTutor ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Bot className="h-4 w-4" />
                )}
                <span>Bắt đầu học với Gia sư AI ngay</span>
              </button>
            </div>
          </div>
        ) : (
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

          {/* Locked Knowledge Scope + 2D Matrix Preview Table (when formal mode) */}
          <div className="mt-4 space-y-4">
            <div className="rounded-2xl border border-indigo-200 bg-indigo-50/70 p-3.5 text-xs text-indigo-950">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-bold text-indigo-900">
                  <Lock className="h-3.5 w-3.5 text-indigo-600" />
                  <span>
                    Phạm vi kiến thức đã khóa để sinh đề ({selectedStudySections.length} mục)
                  </span>
                </div>
                {(examMode === 'cuoi_ki_1' || examMode === 'cuoi_ki_2') && (
                  <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-bold text-indigo-700">
                    Phân bổ Cuối kỳ: 30% nửa đầu — 70% nửa sau
                  </span>
                )}
              </div>

              {selectedStudySections.length === 0 ? (
                <p className="mt-1.5 text-amber-800">
                  Vui lòng chọn ít nhất 1 bài/mục kiến thức phía trên trước khi bắt đầu
                </p>
              ) : (
                <p className="mt-1.5 font-medium text-indigo-900">
                  {selectedStudySections.map((s) => s.label).join(' • ')}
                </p>
              )}

              {totalMatchedReferenceExercises > 0 && (
                <label className="mt-2.5 flex cursor-pointer items-center gap-2 rounded-xl border border-indigo-200 bg-white px-3 py-2 text-xs font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={useReferenceExercises}
                    onChange={(e) => setUseReferenceExercises(e.target.checked)}
                    className="h-4 w-4 rounded text-indigo-600"
                  />
                  <span>
                    Tham khảo dạng bài tập gốc trong SGK của các bài đã chọn (
                    <strong>{totalMatchedReferenceExercises}</strong> bài tập đã tách riêng)
                  </span>
                </label>
              )}
            </div>

            {examMode !== 'on_nhanh' && (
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
            )}
          </div>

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

                {/* Upload Outline File Dropzone (.pdf, .docx, .txt, .png, .jpg, .jpeg) */}
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setOutlineDragging(true);
                  }}
                  onDragLeave={(e) => {
                    e.preventDefault();
                    setOutlineDragging(false);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    setOutlineDragging(false);
                    const file = e.dataTransfer.files?.[0];
                    if (file) void handleOutlineFileSelect(file);
                  }}
                  className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border-2 border-dashed p-3 text-xs transition ${
                    outlineDragging
                      ? 'border-indigo-500 bg-indigo-50'
                      : 'border-slate-300 bg-white'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2 text-slate-600">
                    <FileUp className="h-4 w-4 shrink-0 text-indigo-600" />
                    <span className="truncate">
                      Kéo thả file đề cương (<code>.pdf</code>, <code>.docx</code>, <code>.txt</code>, ảnh <code>.png/.jpg</code>) hoặc chọn từ máy
                    </span>
                  </div>

                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-indigo-700">
                    {outlineUploading ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>Đang đọc file...</span>
                      </>
                    ) : (
                      <>
                        <FileUp className="h-3.5 w-3.5" />
                        <span>Tải file đề cương</span>
                      </>
                    )}
                    <input
                      type="file"
                      accept=".pdf,.docx,.txt,image/png,image/jpeg,.png,.jpg,.jpeg"
                      disabled={outlineUploading}
                      onChange={(e) => {
                        const picked = e.target.files?.[0];
                        e.target.value = '';
                        if (picked) void handleOutlineFileSelect(picked);
                      }}
                      className="hidden"
                    />
                  </label>
                </div>

                {outlineFileInfo && (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-800">
                    <span className="flex min-w-0 items-center gap-1.5 truncate">
                      <FileText className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                      <span className="truncate">
                        Đã nạp file: {outlineFileInfo.name} ({outlineFileInfo.charCount.toLocaleString('vi-VN')} ký tự)
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setOutlineFileInfo(null);
                        setOutlineText('');
                      }}
                      className="rounded p-0.5 text-emerald-700 hover:bg-emerald-100"
                      aria-label="Xóa file đề cương đã tải"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}

                {outlineUploadError && (
                  <p className="text-[11px] font-medium text-rose-600">{outlineUploadError}</p>
                )}

                <textarea
                  rows={4}
                  value={outlineText}
                  onChange={(e) => setOutlineText(e.target.value)}
                  placeholder="Dán nội dung đề cương của trường bạn hoặc tải file ở trên — nội dung trích xuất sẽ hiện tại đây để bạn kiểm tra/chỉnh sửa..."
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

          {/* Empty-selection guard + Warning / Error */}
          {selectedStudySections.length === 0 && (
            <div className="mt-4 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-medium text-amber-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <span>Vui lòng chọn ít nhất 1 bài/mục kiến thức phía trên trước khi bắt đầu</span>
            </div>
          )}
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
              disabled={isGenerating || selectedStudySections.length === 0}
              onClick={() => void handleGenerate()}
              className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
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
        )}
      </div>
    </div>
  );
};
