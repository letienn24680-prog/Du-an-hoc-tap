import React, { useEffect, useState } from 'react';
import {
  Clock,
  Flag,
  CheckCircle2,
  XCircle,
  BookMarked,
  MessageCircle,
  ArrowLeft,
  Send,
  Camera,
  Lock,
  Loader2,
  Save,
  Trash2,
  AlertTriangle,
} from 'lucide-react';
import { MathText } from '../../components/MathText';
import { apiPost } from '../../lib/api';
import { getLocalDateString } from '../../lib/dateUtils';
import { supabase } from '../../lib/supabase';
import { useAppStore } from '../../store/useAppStore';
import { useCheckpointStore } from '../../store/useCheckpointStore';
import { useExamStore } from '../../store/useExamStore';
import { useProgressStore } from '../../store/useProgressStore';
import { useTutorStore } from '../../store/useTutorStore';
import type {
  EssayGradeResult,
  EssayUserAnswer,
  ExamQuestion,
  UserAnswerValue,
} from '../../types';
import { useAutoCheckpoint } from '../resume/useAutoCheckpoint';
import { fileToDataUrl, validateUploadedFile } from '../textbook/pdfUtils';
import { formatScore2, gradeExam, validateShortAnswerChars } from './grading';

const LEVEL_LABELS: Record<string, string> = {
  nhan_biet: 'Nhận biết',
  thong_hieu: 'Thông hiểu',
  van_dung: 'Vận dụng',
  van_dung_cao: 'Vận dụng cao',
};

const PART_LABELS: Record<string, string> = {
  part_i: 'Phần I • Trắc nghiệm',
  part_ii: 'Phần II • Đúng / Sai',
  part_iii: 'Phần III • Trả lời ngắn',
  part_iv: 'Phần IV • Tự luận',
};

const QUICK_MATH_TOKENS = [
  { label: 'Phân số', snippet: '$\\frac{}{}$' },
  { label: 'Căn √', snippet: '$\\sqrt{}$' },
  { label: 'Mũ x²', snippet: '$^{2}$' },
  { label: 'Vectơ', snippet: '$\\vec{}$' },
  { label: 'Tích phân', snippet: '$\\int_{}^{} dx$' },
  { label: '≤', snippet: '$\\le$' },
  { label: '≥', snippet: '$\\ge$' },
  { label: '≠', snippet: '$\\neq$' },
];

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

function normalizeEssayAnswer(val: UserAnswerValue | undefined): EssayUserAnswer {
  if (val && typeof val === 'object' && 'text' in val) {
    return val as EssayUserAnswer;
  }
  return { text: typeof val === 'string' ? val : '', images: [] };
}

export const ExamRunner: React.FC = () => {
  const {
    currentExam,
    answers,
    flagged,
    tinHocTrack,
    timerMode,
    initialQuestionIndex,
    autoSubmittedExpiredStrict,
    endTimeTimestamp,
    startedAt,
    lastSavedAt,
    submissionResult,
    setAnswer,
    setTinHocTrack,
    toggleFlag,
    flushDraftSave,
    setSubmissionResult,
    clearActiveExam,
  } = useExamStore();

  const { recordAttempt, upsertMistake } = useProgressStore();
  const { setQuestionContext } = useTutorStore();
  const { user, setActiveTab } = useAppStore();
  const { activeResumeBanner, setActiveResumeBanner, saveCheckpoint, resetCheckpoint } =
    useCheckpointStore();

  const [activeIndex, setActiveIndex] = useState(initialQuestionIndex);
  const [remainingMs, setRemainingMs] = useState<number>(() =>
    endTimeTimestamp ? Math.max(0, endTimeTimestamp - Date.now()) : 0
  );
  const [isGradingEssays, setIsGradingEssays] = useState(false);
  const [submitWarning, setSubmitWarning] = useState<string | null>(null);

  useEffect(() => {
    setActiveIndex(initialQuestionIndex || 0);
    setSubmitWarning(null);
  }, [currentExam?.id, initialQuestionIndex]);

  useEffect(() => {
    if (autoSubmittedExpiredStrict && currentExam && !submissionResult && !isGradingEssays) {
      void handleSubmitExam(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoSubmittedExpiredStrict, currentExam?.id]);

  // 1.5s debounced + keepalive checkpoint autosave (supports Flexible remaining_seconds vs Strict deadline_at)
  const answeredCount = currentExam
    ? currentExam.questions.filter((q) => {
        const val = answers[q.id];
        if (val === undefined || val === null) return false;
        if (typeof val === 'number') return true;
        if (typeof val === 'string') return val.trim().length > 0;
        if ('text' in (val as object)) {
          const e = val as EssayUserAnswer;
          return e.text.trim().length > 0 || e.images.length > 0;
        }
        return Object.values(val).some((v) => v !== null);
      }).length
    : 0;

  useAutoCheckpoint(
    Boolean(currentExam && !submissionResult),
    `${currentExam?.id || ''}_${activeIndex}_${answeredCount}_${flagged.length}_${tinHocTrack || ''}`,
    () => {
      if (!currentExam || submissionResult) return null;
      const totalQ = Math.max(1, currentExam.questions.length);
      const pct = Math.min(99, Math.round((answeredCount / totalQ) * 100));
      const remSec = endTimeTimestamp
        ? Math.max(0, Math.ceil((endTimeTimestamp - Date.now()) / 1000))
        : null;
      const deadlineIso =
        endTimeTimestamp && timerMode === 'strict'
          ? new Date(endTimeTimestamp).toISOString()
          : null;

      return {
        item_type: 'quiz_attempt',
        item_id: currentExam.id,
        title: currentExam.title,
        subtitle: `Đang dừng ở Câu ${activeIndex + 1}/${totalQ}${
          remSec !== null ? ` • Còn ${Math.ceil(remSec / 60)} phút` : ''
        }`,
        progress_percent: pct,
        status: 'in_progress',
        checkpoint_data: {
          quiz_id: currentExam.id,
          current_question_index: activeIndex,
          draft_answers: answers,
          flagged_ids: flagged,
          tin_hoc_track: tinHocTrack,
          timer_mode: timerMode,
          remaining_seconds: remSec,
          deadline_at: deadlineIso,
          exam: currentExam,
        },
      };
    }
  );

  // Flush debounced draft immediately on unload/tab-close so long essays never vanish
  useEffect(() => {
    const onBeforeUnload = () => {
      flushDraftSave();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      flushDraftSave();
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [flushDraftSave]);

  const handleSubmitExam = async (autoTimeout = false) => {
    if (!currentExam || submissionResult || isGradingEssays) return;
    setSubmitWarning(null);
    flushDraftSave();

    const effectiveTrack =
      currentExam.requiresTrackSelection && !tinHocTrack
        ? autoTimeout
          ? 'cs'
          : null
        : tinHocTrack;

    if (currentExam.requiresTrackSelection && !effectiveTrack) {
      setSubmitWarning(
        'Môn Tin học chuẩn 2026 yêu cầu chọn 1 định hướng (KHMT hoặc THƯD) ở thanh trên trước khi nộp bài!'
      );
      return;
    }

    const essayQuestions = currentExam.questions.filter((q) => q.question_type === 'essay');
    const essayGradesByQuestionId: Record<string, EssayGradeResult> = {};

    if (essayQuestions.length > 0) {
      setIsGradingEssays(true);
      try {
        const gradedList = await Promise.all(
          essayQuestions.map(async (q) => {
            const ans = normalizeEssayAnswer(answers[q.id]);
            const maxPts = q.points ?? 1.0;
            try {
              const res = await apiPost<EssayGradeResult>('/api/exam/grade-essay', {
                question_id: q.id,
                subject: q.subject || currentExam.subject,
                prompt: q.prompt,
                max_points: maxPts,
                rubric: q.rubric || [],
                sample_solution: q.sample_solution || q.explanation,
                student_text: ans.text,
                student_images: ans.images,
              });
              return res;
            } catch {
              return {
                question_id: q.id,
                earned_points: 0,
                max_points: maxPts,
                step_breakdown: [],
                overall_feedback: 'Chưa kết nối được giám khảo AI khi chấm câu tự luận này.',
                improvement_tip: 'Hãy xem biểu điểm gợi ý bên dưới để tự đối chiếu.',
              } as EssayGradeResult;
            }
          })
        );
        gradedList.forEach((g) => {
          essayGradesByQuestionId[g.question_id] = g;
        });
      } finally {
        setIsGradingEssays(false);
      }
    }

    const result = gradeExam(currentExam, answers, startedAt, {
      essayGradesByQuestionId,
      selectedTinHocTrack: effectiveTrack,
    });
    setSubmissionResult(result);
    setActiveResumeBanner(null);

    void saveCheckpoint({
      item_type: 'quiz_attempt',
      item_id: currentExam.id,
      title: currentExam.title,
      subtitle: `Đã hoàn thành ${formatScore2(result.totalScore)}/${formatScore2(result.maxScore)} điểm`,
      progress_percent: 100,
      status: 'completed',
      checkpoint_data: {},
      force_overwrite: true,
    });

    const completedAt = result.completedAt;
    recordAttempt({
      id: result.attemptId,
      examTitle: result.examTitle,
      subject: result.subject,
      chapter: result.chapter,
      score: result.totalScore,
      maxScore: result.maxScore,
      correctCount: result.correctCount,
      totalQuestions: result.totalQuestions,
      durationSeconds: result.durationSeconds,
      completedAt,
      localDate: getLocalDateString(new Date(completedAt)),
    });

    for (const q of currentExam.questions) {
      const qRes = result.questionResults[q.id];
      if (qRes && !qRes.isFullyCorrect) {
        upsertMistake({
          sourceType: 'exam',
          subject: q.subject || currentExam.subject,
          chapter: q.chapter || currentExam.chapter,
          lesson: '',
          questionText: q.prompt,
          questionData: q,
          userAnswerDisplay: qRes.userAnswerDisplay,
          correctAnswerDisplay: qRes.correctAnswerDisplay,
          explanation: q.explanation,
          sgkQuote: q.sgk_quote,
          mistakeReason: 'forgot_knowledge',
        });
      }
    }
  };

  // Drift-free countdown using deadline timestamp
  useEffect(() => {
    if (!currentExam || !endTimeTimestamp || submissionResult) return;

    const syncClock = () => {
      const rem = Math.max(0, endTimeTimestamp - Date.now());
      setRemainingMs(rem);
      if (rem === 0) {
        void handleSubmitExam(true);
      }
    };

    syncClock();
    const id = window.setInterval(syncClock, 500);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentExam?.id, endTimeTimestamp, Boolean(submissionResult)]);

  if (!currentExam) return null;

  const questions = currentExam.questions;
  const activeQuestion: ExamQuestion | undefined = questions[activeIndex];

  const isQuestionLockedByTrack = (q: ExamQuestion): boolean => {
    if (!currentExam.requiresTrackSelection) return false;
    if (q.part !== 'part_ii') return false;
    if (q.track !== 'cs' && q.track !== 'ict') return false;
    return !tinHocTrack || tinHocTrack !== q.track;
  };

  const isAnswered = (q: ExamQuestion): boolean => {
    const val = answers[q.id];
    if (val === undefined || val === null) return false;
    if (typeof val === 'number') return true;
    if (typeof val === 'string') return val.trim().length > 0;
    if ('text' in val) {
      return val.text.trim().length > 0 || (val.images && val.images.length > 0);
    }
    return Object.values(val).some((v) => v !== null);
  };

  const handleEssayImagePick = async (
    q: ExamQuestion,
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const check = await validateUploadedFile(file);
    if (!check.valid || check.kind !== 'image') {
      setSubmitWarning(check.error || 'Vui lòng chọn ảnh PNG/JPEG/WebP hợp lệ.');
      return;
    }
    const url = await fileToDataUrl(file);
    const cur = normalizeEssayAnswer(answers[q.id]);
    setAnswer(q.id, { ...cur, images: [...cur.images, url].slice(0, 4) });

    if (supabase && user) {
      const ext = file.name.split('.').pop()?.replace(/[^a-zA-Z0-9]/g, '') || 'png';
      const storagePath = `${user.id}/${currentExam.id}_${q.id}_${Date.now()}.${ext}`;
      void supabase.storage.from('handwriting_uploads').upload(storagePath, file, {
        upsert: true,
      });
    }
  };

  const askTutorAboutQuestion = (q: ExamQuestion) => {
    const qRes = submissionResult?.questionResults[q.id];
    setQuestionContext({
      prompt: q.prompt,
      user_answer: qRes?.userAnswerDisplay,
      correct_answer: qRes?.correctAnswerDisplay,
      explanation: q.explanation,
      sgk_quote: q.sgk_quote,
    });
    setActiveTab('tutor');
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Top Exam Bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-2.5 sm:px-4">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={clearActiveExam}
            className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100"
            title="Quay lại cấu hình đề"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-bold text-slate-900">{currentExam.title}</h2>
            <p className="flex items-center gap-2 text-[11px] text-slate-500">
              <span>
                {currentExam.subject} • {questions.length} câu hỏi
              </span>
              {lastSavedAt && !submissionResult && (
                <span className="hidden items-center gap-1 text-emerald-600 sm:inline-flex">
                  <Save className="h-3 w-3" />
                  <span>Đã tự lưu</span>
                </span>
              )}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {endTimeTimestamp && !submissionResult && (
            <div
              className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 font-mono text-xs font-bold ${
                remainingMs < 60_000
                  ? 'bg-rose-100 text-rose-700'
                  : 'bg-slate-100 text-slate-800'
              }`}
            >
              <Clock className="h-3.5 w-3.5" />
              <span>{formatDuration(remainingMs)}</span>
            </div>
          )}

          {!submissionResult ? (
            <button
              type="button"
              disabled={isGradingEssays}
              onClick={() => void handleSubmitExam(false)}
              className="flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-60"
            >
              {isGradingEssays ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Đang chấm tự luận...</span>
                </>
              ) : (
                <>
                  <Send className="h-3.5 w-3.5" />
                  <span>Nộp bài</span>
                </>
              )}
            </button>
          ) : (
            <div className="rounded-xl bg-indigo-50 px-3 py-1.5 text-xs font-bold text-indigo-700">
              Điểm: {formatScore2(submissionResult.totalScore)}/{formatScore2(submissionResult.maxScore)} (
              {submissionResult.percentage}%)
            </div>
          )}
        </div>
      </div>

      {/* Tin học QĐ 764 Mandatory Track Selector (CS vs ICT) */}
      {currentExam.requiresTrackSelection && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-indigo-200 bg-indigo-50 px-4 py-2 text-xs">
          <div className="flex items-center gap-1.5 font-bold text-indigo-950">
            <Lock className="h-3.5 w-3.5 text-indigo-600" />
            <span>Chọn định hướng thi Tin học (chỉ được làm & tính điểm 1 nhánh = 10.00đ):</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={Boolean(submissionResult)}
              onClick={() => setTinHocTrack('cs')}
              className={`rounded-lg border px-3 py-1 font-bold transition ${
                tinHocTrack === 'cs'
                  ? 'border-indigo-600 bg-indigo-600 text-white'
                  : 'border-indigo-200 bg-white text-indigo-800 hover:bg-indigo-100'
              }`}
            >
              Khoa học máy tính (CS)
            </button>
            <button
              type="button"
              disabled={Boolean(submissionResult)}
              onClick={() => setTinHocTrack('ict')}
              className={`rounded-lg border px-3 py-1 font-bold transition ${
                tinHocTrack === 'ict'
                  ? 'border-indigo-600 bg-indigo-600 text-white'
                  : 'border-indigo-200 bg-white text-indigo-800 hover:bg-indigo-100'
              }`}
            >
              Tin học ứng dụng (ICT)
            </button>
          </div>
        </div>
      )}

      {submitWarning && (
        <div className="flex shrink-0 items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs font-medium text-amber-900">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
          <span>{submitWarning}</span>
        </div>
      )}

      {activeResumeBanner?.itemType === 'quiz_attempt' &&
        activeResumeBanner.itemId === currentExam.id &&
        !submissionResult && (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-emerald-200 bg-emerald-50 px-4 py-1.5 text-xs text-emerald-900">
            <span>
              Đã khôi phục tiến trình tại <strong>{activeResumeBanner.label}</strong>
            </span>
            <button
              type="button"
              onClick={() => {
                setActiveResumeBanner(null);
                void resetCheckpoint('quiz_attempt', currentExam.id);
                clearActiveExam();
              }}
              className="font-bold text-emerald-700 underline"
            >
              Bắt đầu lại từ đầu
            </button>
          </div>
        )}

      {/* Question Navigator Strip */}
      <div className="flex shrink-0 flex-nowrap items-center gap-1.5 overflow-x-auto border-b border-slate-200 bg-slate-50 px-3 py-2 sm:flex-wrap sm:px-4">
        {questions.map((q, idx) => {
          const answered = isAnswered(q);
          const isFlagged = flagged.includes(q.id);
          const locked = isQuestionLockedByTrack(q);
          const qRes = submissionResult?.questionResults[q.id];
          let colorClass = 'border-slate-200 bg-white text-slate-600';
          if (locked) {
            colorClass = 'border-slate-200 bg-slate-100 text-slate-300';
          } else if (qRes) {
            colorClass = qRes.isFullyCorrect
              ? 'border-emerald-400 bg-emerald-50 text-emerald-700'
              : qRes.earnedScore > 0
                ? 'border-amber-400 bg-amber-50 text-amber-800'
                : 'border-rose-400 bg-rose-50 text-rose-700';
          } else if (answered) {
            colorClass = 'border-indigo-400 bg-indigo-50 text-indigo-700';
          }

          return (
            <button
              key={q.id}
              type="button"
              onClick={() => setActiveIndex(idx)}
              className={`relative flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border text-xs font-bold transition ${colorClass} ${
                idx === activeIndex ? 'ring-2 ring-indigo-500 ring-offset-1' : ''
              }`}
            >
              {idx + 1}
              {isFlagged && !locked && (
                <span className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-amber-500" />
              )}
            </button>
          );
        })}
      </div>

      {/* Main Question / Result Scroll Area */}
      <div className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-4 lg:p-6">
        {submissionResult && (
          <div className="mx-auto mb-5 max-w-3xl rounded-2xl border border-indigo-200 bg-gradient-to-r from-indigo-50 to-white p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-indigo-600">
                  Kết quả chấm chuẩn Ma trận 2026
                </p>
                <h3 className="text-lg font-bold text-slate-900">
                  Đạt {formatScore2(submissionResult.totalScore)}/{formatScore2(submissionResult.maxScore)} điểm (
                  {submissionResult.percentage}%)
                </h3>
                <p className="text-xs text-slate-600">
                  Đúng hoàn toàn {submissionResult.correctCount}/{submissionResult.totalQuestions} câu
                  được chấm • Các câu sai đã lưu vào Kho lỗi sai.
                </p>
              </div>
              <button
                type="button"
                onClick={clearActiveExam}
                className="rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
              >
                Tạo đề mới
              </button>
            </div>
          </div>
        )}

        {activeQuestion && (
          <div className="mx-auto max-w-3xl rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm sm:p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="rounded-lg bg-indigo-600 px-2.5 py-0.5 text-xs font-bold text-white">
                  Câu {activeIndex + 1}
                </span>
                {activeQuestion.part && (
                  <span className="rounded-lg bg-indigo-50 px-2 py-0.5 text-[11px] font-bold text-indigo-700">
                    {PART_LABELS[activeQuestion.part] || activeQuestion.part}
                  </span>
                )}
                {activeQuestion.points !== undefined && activeQuestion.points !== null && (
                  <span className="rounded-lg bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700">
                    {formatScore2(activeQuestion.points)}đ
                  </span>
                )}
                <span className="rounded-lg bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                  {LEVEL_LABELS[activeQuestion.cognitive_level] || activeQuestion.cognitive_level}
                </span>
                {activeQuestion.english_section && (
                  <span className="rounded-lg bg-sky-50 px-2 py-0.5 text-[11px] font-semibold text-sky-700">
                    {activeQuestion.english_section}
                  </span>
                )}
                {activeQuestion.track && activeQuestion.track !== 'common' && (
                  <span className="rounded-lg bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                    Định hướng: {activeQuestion.track === 'cs' ? 'KHMT' : 'THƯD'}
                  </span>
                )}
              </div>

              {!submissionResult && (
                <button
                  type="button"
                  onClick={() => toggleFlag(activeQuestion.id)}
                  className={`flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold ${
                    flagged.includes(activeQuestion.id)
                      ? 'bg-amber-100 text-amber-800'
                      : 'text-slate-500 hover:bg-slate-100'
                  }`}
                >
                  <Flag className="h-3.5 w-3.5" />
                  <span>{flagged.includes(activeQuestion.id) ? 'Đã cắm cờ' : 'Cắm cờ xem lại'}</span>
                </button>
              )}
            </div>

            {isQuestionLockedByTrack(activeQuestion) && (
              <div className="mb-4 flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-100 p-3 text-xs font-semibold text-slate-600">
                <Lock className="h-4 w-4 shrink-0" />
                <span>
                  Câu này thuộc nhánh khác với định hướng Tin học bạn đang chọn (hoặc bạn chưa chọn
                  định hướng ở thanh trên) nên sẽ bị khóa và không tính vào 10.00 điểm.
                </span>
              </div>
            )}

            {/* Reading Passage (Ngữ văn outside-SGK text or Tiếng Anh reading passage) */}
            {activeQuestion.passage && (
              <div className="mb-4 max-h-60 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-sm text-slate-800">
                <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wide text-indigo-700">
                  Ngữ liệu đọc hiểu
                </p>
                <MathText content={activeQuestion.passage} />
              </div>
            )}

            {/* Question Prompt */}
            <div className="text-sm font-medium text-slate-900">
              <MathText content={activeQuestion.prompt} />
            </div>

            {/* Input Area by Question Type */}
            <div className="mt-4 space-y-2.5">
              {activeQuestion.question_type === 'mcq' &&
                (activeQuestion.options || []).map((opt, oIdx) => {
                  const selected = answers[activeQuestion.id] === oIdx;
                  const isCorrectOpt = activeQuestion.correct_option_index === oIdx;
                  const letters = ['A', 'B', 'C', 'D'];
                  let optStyle = 'border-slate-200 bg-white hover:border-indigo-300';
                  if (submissionResult) {
                    if (isCorrectOpt) {
                      optStyle = 'border-emerald-500 bg-emerald-50 text-emerald-900';
                    } else if (selected && !isCorrectOpt) {
                      optStyle = 'border-rose-400 bg-rose-50 text-rose-900';
                    }
                  } else if (selected) {
                    optStyle = 'border-indigo-500 bg-indigo-50 text-indigo-950';
                  }

                  return (
                    <button
                      key={oIdx}
                      type="button"
                      disabled={Boolean(submissionResult) || isQuestionLockedByTrack(activeQuestion)}
                      onClick={() => setAnswer(activeQuestion.id, oIdx)}
                      className={`flex w-full items-start gap-3 rounded-xl border p-3 text-left text-sm transition disabled:opacity-60 ${optStyle}`}
                    >
                      <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-current text-xs font-bold">
                        {letters[oIdx]}
                      </span>
                      <div className="min-w-0 flex-1">
                        <MathText content={opt} />
                      </div>
                    </button>
                  );
                })}

              {activeQuestion.question_type === 'true_false' &&
                (activeQuestion.statements || []).map((stmt) => {
                  const mapVal =
                    answers[activeQuestion.id] &&
                    typeof answers[activeQuestion.id] === 'object' &&
                    !('text' in (answers[activeQuestion.id] as object))
                      ? (answers[activeQuestion.id] as Record<'a' | 'b' | 'c' | 'd', boolean | null>)
                      : { a: null, b: null, c: null, d: null };
                  const choice = mapVal[stmt.key];
                  const locked = isQuestionLockedByTrack(activeQuestion);

                  const choose = (val: boolean) => {
                    if (submissionResult || locked) return;
                    const next: UserAnswerValue = { ...mapVal, [stmt.key]: val };
                    setAnswer(activeQuestion.id, next);
                  };

                  return (
                    <div
                      key={stmt.key}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/50 p-3"
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-2 text-sm">
                        <span className="font-bold text-indigo-700">{stmt.key})</span>
                        <div className="min-w-0 flex-1">
                          <MathText content={stmt.text} />
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          disabled={Boolean(submissionResult) || locked}
                          onClick={() => choose(true)}
                          className={`rounded-lg border px-3 py-1 text-xs font-bold disabled:opacity-50 ${
                            choice === true
                              ? 'border-indigo-600 bg-indigo-600 text-white'
                              : 'border-slate-200 bg-white text-slate-600'
                          }`}
                        >
                          Đúng
                        </button>
                        <button
                          type="button"
                          disabled={Boolean(submissionResult) || locked}
                          onClick={() => choose(false)}
                          className={`rounded-lg border px-3 py-1 text-xs font-bold disabled:opacity-50 ${
                            choice === false
                              ? 'border-indigo-600 bg-indigo-600 text-white'
                              : 'border-slate-200 bg-white text-slate-600'
                          }`}
                        >
                          Sai
                        </button>
                        {submissionResult && (
                          <span
                            className={`ml-1 text-xs font-bold ${
                              choice === stmt.is_true ? 'text-emerald-600' : 'text-rose-600'
                            }`}
                          >
                            ({stmt.is_true ? 'Đúng' : 'Sai'})
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}

              {activeQuestion.question_type === 'short_answer' && (() => {
                const rawVal =
                  typeof answers[activeQuestion.id] === 'string'
                    ? (answers[activeQuestion.id] as string)
                    : '';
                const check = rawVal.trim() ? validateShortAnswerChars(rawVal) : { valid: true, normalized: '' };
                return (
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-600">
                      Phiếu tô Trả lời ngắn (tối đa 4 ký tự: chữ số, dấu `-` và dấu phẩy `,`, VD: `-1,5` hoặc `0,25`):
                    </label>
                    <input
                      type="text"
                      maxLength={8}
                      disabled={Boolean(submissionResult)}
                      value={rawVal}
                      onChange={(e) => setAnswer(activeQuestion.id, e.target.value)}
                      placeholder="Nhập tối đa 4 ký tự..."
                      className={`w-full rounded-xl border px-3.5 py-2.5 text-sm font-medium outline-none disabled:bg-slate-100 ${
                        check.valid
                          ? 'border-slate-300 focus:border-indigo-500'
                          : 'border-amber-400 bg-amber-50/40 focus:border-amber-500'
                      }`}
                    />
                    {!check.valid && (
                      <p className="mt-1 text-[11px] font-medium text-amber-700">
                        Lưu ý phiếu tô THPT 2026 chỉ nhận tối đa 4 ký tự số/dấu âm/dấu phẩy (hệ thống vẫn chấm sai số thập phân).
                      </p>
                    )}
                  </div>
                );
              })()}

              {activeQuestion.question_type === 'essay' && (() => {
                const essayAns = normalizeEssayAnswer(answers[activeQuestion.id]);
                return (
                  <div className="space-y-3">
                    {!submissionResult && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] font-semibold text-slate-500">Chèn công thức:</span>
                        {QUICK_MATH_TOKENS.map((tok) => (
                          <button
                            key={tok.label}
                            type="button"
                            onClick={() =>
                              setAnswer(activeQuestion.id, {
                                ...essayAns,
                                text: `${essayAns.text}${essayAns.text ? ' ' : ''}${tok.snippet}`,
                              })
                            }
                            className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-indigo-50 hover:text-indigo-700"
                          >
                            {tok.label}
                          </button>
                        ))}
                      </div>
                    )}

                    <textarea
                      rows={6}
                      disabled={Boolean(submissionResult)}
                      value={essayAns.text}
                      onChange={(e) =>
                        setAnswer(activeQuestion.id, { ...essayAns, text: e.target.value })
                      }
                      placeholder="Nhập bài làm tự luận hoặc bài viết tại đây (tự động lưu nháp mỗi 1 giây)..."
                      className="w-full rounded-xl border border-slate-300 p-3 text-sm outline-none focus:border-indigo-500 disabled:bg-slate-100"
                    />

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {!submissionResult && (
                        <label className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100">
                          <Camera className="h-3.5 w-3.5" />
                          <span>Chụp / Tải ảnh bài viết tay ({essayAns.images.length}/4)</span>
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/webp"
                            onChange={(e) => void handleEssayImagePick(activeQuestion, e)}
                            className="hidden"
                          />
                        </label>
                      )}
                      <span className="text-[11px] text-slate-400">
                        Gemini Vision sẽ chấm chi tiết từng bước theo Biểu điểm Rubric.
                      </span>
                    </div>

                    {essayAns.images.length > 0 && (
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                        {essayAns.images.map((img, iIdx) => (
                          <div
                            key={iIdx}
                            className="relative rounded-xl border border-slate-200 bg-slate-50 p-1.5"
                          >
                            <img
                              src={img}
                              alt={`Bài viết tay ${iIdx + 1}`}
                              className="h-24 w-full rounded object-cover"
                            />
                            {!submissionResult && (
                              <button
                                type="button"
                                onClick={() =>
                                  setAnswer(activeQuestion.id, {
                                    ...essayAns,
                                    images: essayAns.images.filter((_, idx) => idx !== iIdx),
                                  })
                                }
                                className="absolute right-2 top-2 rounded bg-rose-600 p-1 text-white"
                                title="Xóa ảnh"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>

            {/* Post-submit feedback, Essay Rubric & SGK citation */}
            {submissionResult && !isQuestionLockedByTrack(activeQuestion) && (
              <div className="mt-5 space-y-3 border-t border-slate-200 pt-4">
                {(() => {
                  const res = submissionResult.questionResults[activeQuestion.id];
                  if (!res) return null;
                  return (
                    <>
                      <div
                        className={`flex items-start gap-2 rounded-xl p-3 text-xs ${
                          res.isFullyCorrect
                            ? 'bg-emerald-50 text-emerald-900'
                            : res.earnedScore > 0
                              ? 'bg-amber-50 text-amber-900'
                              : 'bg-rose-50 text-rose-900'
                        }`}
                      >
                        {res.isFullyCorrect ? (
                          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                        ) : (
                          <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="font-bold">
                            {res.detailNote} — Đạt {formatScore2(res.earnedScore)}/{formatScore2(res.maxScore)}đ
                          </p>
                          <p className="mt-0.5">
                            Đáp án chuẩn: <strong>{res.correctAnswerDisplay}</strong>
                          </p>
                        </div>
                      </div>

                      {res.essayFeedback && (
                        <div className="rounded-xl border border-indigo-200 bg-white p-3 text-xs">
                          <p className="font-bold text-indigo-900">
                            Chi tiết chấm từng bước theo Rubric ({formatScore2(res.essayFeedback.earned_points)}/
                            {formatScore2(res.essayFeedback.max_points)}đ):
                          </p>
                          <div className="mt-2 space-y-1.5">
                            {res.essayFeedback.step_breakdown.map((st) => (
                              <div
                                key={st.step_index}
                                className="rounded-lg border border-slate-100 bg-slate-50 px-2.5 py-2"
                              >
                                <div className="flex items-center justify-between font-semibold">
                                  <span>
                                    Bước {st.step_index}: {st.description}
                                  </span>
                                  <span
                                    className={
                                      st.status === 'full'
                                        ? 'text-emerald-700'
                                        : st.status === 'partial'
                                          ? 'text-amber-700'
                                          : 'text-rose-700'
                                    }
                                  >
                                    {formatScore2(st.earned_points)}/{formatScore2(st.max_points)}đ
                                  </span>
                                </div>
                                <p className="mt-0.5 text-slate-600">{st.comment}</p>
                              </div>
                            ))}
                          </div>
                          {res.essayFeedback.overall_feedback && (
                            <p className="mt-2 text-slate-700">
                              <strong>Nhận xét:</strong> {res.essayFeedback.overall_feedback}
                            </p>
                          )}
                          {res.essayFeedback.improvement_tip && (
                            <p className="mt-1 text-indigo-700">
                              <strong>Gợi ý cải thiện:</strong> {res.essayFeedback.improvement_tip}
                            </p>
                          )}
                        </div>
                      )}
                    </>
                  );
                })()}

                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-800">
                  <p className="mb-1 font-bold text-slate-900">Lời giải chi tiết:</p>
                  <MathText content={activeQuestion.explanation} />
                </div>

                <div className="rounded-xl border border-indigo-100 bg-indigo-50/70 p-3 text-xs text-indigo-950">
                  <p className="mb-1 flex items-center gap-1.5 font-bold text-indigo-700">
                    <BookMarked className="h-3.5 w-3.5" />
                    <span>Trích dẫn căn cứ SGK:</span>
                  </p>
                  <MathText content={activeQuestion.sgk_quote} />
                </div>

                <button
                  type="button"
                  onClick={() => askTutorAboutQuestion(activeQuestion)}
                  className="flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  <MessageCircle className="h-3.5 w-3.5 text-emerald-400" />
                  <span>Hỏi Gia sư về câu này</span>
                </button>
              </div>
            )}

            {/* Prev / Next Navigation */}
            <div className="mt-5 flex items-center justify-between border-t border-slate-100 pt-3">
              <button
                type="button"
                disabled={activeIndex === 0}
                onClick={() => setActiveIndex((i) => Math.max(0, i - 1))}
                className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 disabled:opacity-40"
              >
                Câu trước
              </button>
              <button
                type="button"
                disabled={activeIndex >= questions.length - 1}
                onClick={() => setActiveIndex((i) => Math.min(questions.length - 1, i + 1))}
                className="rounded-xl bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40"
              >
                Câu tiếp theo
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
