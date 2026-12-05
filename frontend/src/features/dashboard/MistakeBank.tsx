import React, { useMemo, useState } from 'react';
import {
  Play,
  Trash2,
  Eye,
  BookMarked,
  CheckCircle2,
  Filter,
  RotateCcw,
  MessageCircle,
} from 'lucide-react';
import { MathText } from '../../components/MathText';
import { getLocalDateString } from '../../lib/dateUtils';
import type { SM2Rating } from '../../lib/sm2';
import { useAppStore } from '../../store/useAppStore';
import { useProgressStore } from '../../store/useProgressStore';
import { useTutorStore } from '../../store/useTutorStore';
import type { MistakeItem, MistakeReason } from '../../types';

const REASON_LABELS: Record<MistakeReason, string> = {
  forgot_knowledge: 'Quên kiến thức',
  wrong_formula: 'Nhầm công thức',
  careless_reading: 'Đọc ẩu',
  other: 'Khác',
};

function getItemPrompt(item: MistakeItem): string {
  return 'prompt' in item.questionData ? item.questionData.prompt : '';
}

export const MistakeBank: React.FC = () => {
  const navigateTo = useAppStore((s) => s.navigateTo);
  const setQuestionContext = useTutorStore((s) => s.setQuestionContext);
  const { mistakes, updateMistakeReason, reviewMistakeSM2, removeMistake } = useProgressStore();
  const todayStr = getLocalDateString();

  const [subjectFilter, setSubjectFilter] = useState<string>('all');
  const [chapterFilter, setChapterFilter] = useState<string>('all');
  const [reasonFilter, setReasonFilter] = useState<string>('all');

  // Quick SM-2 review session state
  const [reviewQueue, setReviewQueue] = useState<MistakeItem[] | null>(null);
  const [reviewIdx, setReviewIdx] = useState(0);
  const [showAnswer, setShowAnswer] = useState(false);

  const subjects = useMemo(
    () => Array.from(new Set(mistakes.map((m) => m.subject).filter(Boolean))),
    [mistakes]
  );

  const chapters = useMemo(
    () =>
      Array.from(
        new Set(
          mistakes
            .filter((m) => subjectFilter === 'all' || m.subject === subjectFilter)
            .map((m) => m.chapter)
            .filter(Boolean)
        )
      ),
    [mistakes, subjectFilter]
  );

  const dueTodayItems = useMemo(
    () => mistakes.filter((m) => m.nextReviewAt <= todayStr),
    [mistakes, todayStr]
  );

  const filteredMistakes = useMemo(
    () =>
      mistakes.filter((m) => {
        if (subjectFilter !== 'all' && m.subject !== subjectFilter) return false;
        if (chapterFilter !== 'all' && m.chapter !== chapterFilter) return false;
        if (reasonFilter !== 'all' && m.mistakeReason !== reasonFilter) return false;
        return true;
      }),
    [mistakes, subjectFilter, chapterFilter, reasonFilter]
  );

  const startDueReview = () => {
    if (dueTodayItems.length === 0) return;
    setReviewQueue(dueTodayItems);
    setReviewIdx(0);
    setShowAnswer(false);
  };

  const handleRateReview = (rating: SM2Rating) => {
    if (!reviewQueue) return;
    const current = reviewQueue[reviewIdx];
    if (!current) return;
    reviewMistakeSM2(current.id, rating);
    if (reviewIdx + 1 < reviewQueue.length) {
      setReviewIdx((i) => i + 1);
      setShowAnswer(false);
    } else {
      setReviewQueue(null);
      setReviewIdx(0);
      setShowAnswer(false);
    }
  };

  if (reviewQueue && reviewQueue[reviewIdx]) {
    const activeItem = reviewQueue[reviewIdx];
    return (
      <div className="rounded-2xl border-2 border-indigo-200 bg-white p-5 shadow-sm">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <span className="rounded-full bg-indigo-100 px-2.5 py-0.5 text-[11px] font-bold text-indigo-700">
              Ôn tập SM-2 • Câu {reviewIdx + 1}/{reviewQueue.length}
            </span>
            <p className="mt-1 text-xs text-slate-500">
              {activeItem.subject} • {activeItem.chapter}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setReviewQueue(null)}
            className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-600"
          >
            Thoát ôn
          </button>
        </div>

        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm font-medium text-slate-900">
          <MathText content={getItemPrompt(activeItem)} />
        </div>

        {!showAnswer ? (
          <button
            type="button"
            onClick={() => setShowAnswer(true)}
            className="mt-4 flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-indigo-700"
          >
            <Eye className="h-4 w-4" />
            <span>Hiện đáp án & căn cứ SGK</span>
          </button>
        ) : (
          <div className="mt-4 space-y-3">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-950">
              <p className="font-bold text-emerald-800">
                Đáp án đúng: {activeItem.correctAnswerDisplay}
              </p>
              <div className="mt-1">
                <MathText content={activeItem.explanation} />
              </div>
              {activeItem.sgkQuote && (
                <p className="mt-2 flex items-start gap-1 text-[11px] text-indigo-800">
                  <BookMarked className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>SGK: {activeItem.sgkQuote}</span>
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-slate-600">Đánh giá mức nhớ (SM-2):</span>
              {(
                [
                  { id: 'forgot', label: 'Quên (ôn lại ngay)', cls: 'bg-rose-600 text-white' },
                  { id: 'hard', label: 'Khó', cls: 'bg-amber-500 text-white' },
                  { id: 'good', label: 'Nhớ tốt', cls: 'bg-indigo-600 text-white' },
                  { id: 'easy', label: 'Rất dễ', cls: 'bg-emerald-600 text-white' },
                ] as const
              ).map((btn) => (
                <button
                  key={btn.id}
                  type="button"
                  onClick={() => handleRateReview(btn.id)}
                  className={`rounded-xl px-3 py-1.5 text-xs font-bold ${btn.cls}`}
                >
                  {btn.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-slate-900">
            Kho lỗi sai & Lịch ôn lặp lại ngắt quãng (SM-2)
          </h3>
          <p className="text-xs text-slate-500">
            Tổng {mistakes.length} câu lỗi • Đến hạn ôn hôm nay ({todayStr}):{' '}
            <strong className="text-indigo-700">{dueTodayItems.length}</strong> câu
          </p>
        </div>

        <button
          type="button"
          disabled={dueTodayItems.length === 0}
          onClick={startDueReview}
          className="flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-bold text-white shadow-sm hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Play className="h-3.5 w-3.5" />
          <span>Ôn ngay các câu đến hạn hôm nay ({dueTodayItems.length})</span>
        </button>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 p-2.5 text-xs">
        <Filter className="h-3.5 w-3.5 text-slate-400" />
        <select
          aria-label="Lọc theo Môn"
          value={subjectFilter}
          onChange={(e) => {
            setSubjectFilter(e.target.value);
            setChapterFilter('all');
          }}
          className="rounded-lg border border-slate-200 bg-white px-2 py-1"
        >
          <option value="all">Tất cả môn</option>
          {subjects.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>

        <select
          aria-label="Lọc theo Chương"
          value={chapterFilter}
          onChange={(e) => setChapterFilter(e.target.value)}
          className="rounded-lg border border-slate-200 bg-white px-2 py-1"
        >
          <option value="all">Tất cả chương/bài</option>
          {chapters.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>

        <select
          aria-label="Lọc theo Nguyên nhân sai"
          value={reasonFilter}
          onChange={(e) => setReasonFilter(e.target.value)}
          className="rounded-lg border border-slate-200 bg-white px-2 py-1"
        >
          <option value="all">Mọi nguyên nhân</option>
          {Object.entries(REASON_LABELS).map(([k, lbl]) => (
            <option key={k} value={k}>
              {lbl}
            </option>
          ))}
        </select>
      </div>

      {/* Mistake List */}
      {filteredMistakes.length === 0 ? (
        <div className="flex items-center gap-2 rounded-xl border border-dashed border-slate-200 p-6 text-xs text-slate-500">
          <CheckCircle2 className="h-4 w-4 text-emerald-500" />
          <span>
            Chưa có lỗi sai nào khớp bộ lọc — Hãy làm đề ở tab Đề ôn hoặc luyện Feynman để tự động
            thu thập lỗ hổng kiến thức.
          </span>
        </div>
      ) : (
        <div className="space-y-2.5">
          {filteredMistakes.map((item) => {
            const isDue = item.nextReviewAt <= todayStr;
            return (
              <div
                key={item.id}
                className="rounded-xl border border-slate-200 bg-slate-50/50 p-3 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded bg-indigo-100 px-2 py-0.5 font-semibold text-indigo-800">
                      {item.subject}
                    </span>
                    <span className="rounded bg-rose-100 px-2 py-0.5 font-semibold text-rose-700">
                      Sai {item.wrongCount} lần
                    </span>
                    <span
                      className={`flex items-center gap-1 rounded px-2 py-0.5 font-semibold ${
                        isDue ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'
                      }`}
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>{isDue ? 'Đến hạn hôm nay' : `Ôn lại: ${item.nextReviewAt}`}</span>
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <select
                      aria-label="Nguyên nhân sai"
                      value={item.mistakeReason}
                      onChange={(e) =>
                        updateMistakeReason(item.id, e.target.value as MistakeReason)
                      }
                      className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px]"
                    >
                      {Object.entries(REASON_LABELS).map(([k, lbl]) => (
                        <option key={k} value={k}>
                          {lbl}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => removeMistake(item.id)}
                      className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                      title="Xóa khỏi kho"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <div className="mt-2 text-sm font-medium text-slate-900">
                  <MathText content={getItemPrompt(item)} />
                </div>

                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex flex-wrap gap-3">
                    <span className="text-rose-700">
                      Bạn chọn: <strong>{item.userAnswerDisplay}</strong>
                    </span>
                    <span className="text-emerald-700">
                      Đáp án đúng: <strong>{item.correctAnswerDisplay}</strong>
                    </span>
                    <span className="text-slate-500">
                      SM-2: EF {item.easeFactor} • Chu kỳ {item.intervalDays} ngày
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setQuestionContext({
                        prompt: getItemPrompt(item),
                        user_answer: item.userAnswerDisplay,
                        correct_answer: item.correctAnswerDisplay,
                        explanation: item.explanation,
                        sgk_quote: item.sgkQuote,
                      });
                      navigateTo('tutor');
                    }}
                    className="flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1 font-semibold text-white hover:bg-slate-800"
                  >
                    <MessageCircle className="h-3 w-3 text-emerald-400" />
                    <span>Hỏi Gia sư</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
