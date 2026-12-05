import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, RotateCw, Layers, Loader2 } from 'lucide-react';
import { MathText } from '../../components/MathText';
import { apiPost } from '../../lib/api';
import { useAppStore } from '../../store/useAppStore';
import { useStudioStore } from '../../store/useStudioStore';
import { useTextbookStore } from '../../store/useTextbookStore';
import type { FlashcardItem } from '../../types';
import { getEffectiveSnippets, StudySourceSelector } from '../textbook/StudySourceSelector';

interface FlashcardsApiResponse {
  title: string;
  cards: FlashcardItem[];
}

function isEditableElementFocused(): boolean {
  const el = document.activeElement as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName.toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

export const FlashcardDeck: React.FC = () => {
  const selectedSubjectSeries = useAppStore((s) => s.selectedSubjectSeries);
  const { cart, activeStudyContext } = useTextbookStore();
  const { flashcardsTitle, flashcards, setFlashcardsData, rateFlashcard } = useStudioStore();

  const [quickSectionId, setQuickSectionId] = useState('');
  const [customText, setCustomText] = useState('');
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const currentCard = flashcards[index];

  // Keyboard shortcuts disabled while user is typing in <input> / <textarea>
  useEffect(() => {
    if (flashcards.length === 0) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isEditableElementFocused()) return;

      if (e.code === 'Space') {
        e.preventDefault();
        setFlipped((v) => !v);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setFlipped(false);
        setIndex((i) => Math.max(0, i - 1));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setFlipped(false);
        setIndex((i) => Math.min(flashcards.length - 1, i + 1));
      } else if (currentCard && (e.key === '1' || e.key === '2' || e.key === '3')) {
        const rating = e.key === '1' ? 'forgot' : e.key === '2' ? 'almost' : 'mastered';
        rateFlashcard(currentCard.id, rating);
        setFlipped(false);
        setIndex((i) => Math.min(flashcards.length - 1, i + 1));
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [flashcards.length, currentCard, rateFlashcard]);

  const handleGenerate = async () => {
    setError(null);
    const resolved = getEffectiveSnippets({
      cart,
      activeStudyContext,
      selectedSubjectSeries,
      quickSectionId,
      customText,
    });
    if (resolved.snippets.length === 0) {
      setError('Vui lòng chọn 1 bài SGK ở mục bên trên để tạo bộ Flashcard.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiPost<FlashcardsApiResponse>('/api/studio/flashcards', {
        snippets: resolved.snippets,
        count: 8,
        subject: resolved.subject,
      });
      setFlashcardsData(res.title, res.cards);
      setIndex(0);
      setFlipped(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể tạo Flashcard.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      <StudySourceSelector
        quickSectionId={quickSectionId}
        onQuickSectionChange={setQuickSectionId}
        customText={customText}
        onCustomTextChange={setCustomText}
      />

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm">
        <button
          type="button"
          disabled={loading}
          onClick={() => void handleGenerate()}
          className="flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
        >
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Layers className="h-4 w-4" />}
          <span>{loading ? 'Đang tạo bộ thẻ...' : 'Tạo Flashcard 1 chạm'}</span>
        </button>

        {flashcards.length > 0 && (
          <span className="text-xs font-semibold text-slate-600">
            {flashcardsTitle} • Thẻ {index + 1}/{flashcards.length}
          </span>
        )}
      </div>

      {error && (
        <div className="rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-700">{error}</div>
      )}

      {currentCard ? (
        <div className="mx-auto max-w-xl space-y-4">
          {/* 3D Safari/iOS-safe Flip Card */}
          <div
            onClick={() => setFlipped((v) => !v)}
            className="flip-perspective h-72 w-full cursor-pointer select-none"
          >
            <div className={`flip-card-inner ${flipped ? 'is-flipped' : ''}`}>
              {/* Front */}
              <div className="flip-face flex flex-col justify-between rounded-2xl border-2 border-indigo-200 bg-white p-5 shadow-md">
                <div className="flex items-center justify-between text-[11px] font-semibold text-indigo-600">
                  <span>MẶT TRƯỚC — KHÁI NIỆM / CÂU HỎI</span>
                  <span className="flex items-center gap-1">
                    <RotateCw className="h-3 w-3" /> Chạm hoặc bấm Space
                  </span>
                </div>
                <div className="my-auto max-h-44 overflow-y-auto text-center text-base font-bold text-slate-900">
                  <MathText content={currentCard.front} />
                </div>
                <div className="text-center text-[11px] text-slate-400">
                  {currentCard.sgk_ref || 'SGK'}
                </div>
              </div>

              {/* Back (scrollable for long KaTeX formulas) */}
              <div className="flip-face flip-face-back flex flex-col justify-between rounded-2xl border-2 border-emerald-300 bg-emerald-50/50 p-5 shadow-md">
                <div className="text-[11px] font-semibold text-emerald-700">
                  MẶT SAU — GIẢI THÍCH & VÍ DỤ
                </div>
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="my-2 min-h-0 flex-1 overflow-y-auto rounded-xl bg-white/90 p-3 text-sm text-slate-800"
                >
                  <MathText content={currentCard.back} />
                  {currentCard.example_or_formula && (
                    <div className="mt-2 border-t border-slate-100 pt-2 text-xs text-indigo-900">
                      <MathText content={`**Ví dụ / Công thức:** ${currentCard.example_or_formula}`} />
                    </div>
                  )}
                </div>
                <div className="text-center text-[11px] text-slate-500">
                  Phím tắt: [1] Quên • [2] Tạm nhớ • [3] Nhớ chắc
                </div>
              </div>
            </div>
          </div>

          {/* Card Controls & Rating */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={index === 0}
                onClick={() => {
                  setFlipped(false);
                  setIndex((i) => Math.max(0, i - 1));
                }}
                className="rounded-xl border border-slate-200 bg-white p-2 text-slate-700 disabled:opacity-40"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                disabled={index >= flashcards.length - 1}
                onClick={() => {
                  setFlipped(false);
                  setIndex((i) => Math.min(flashcards.length - 1, i + 1));
                }}
                className="rounded-xl border border-slate-200 bg-white p-2 text-slate-700 disabled:opacity-40"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>

            <div className="flex items-center gap-1.5 text-xs font-semibold">
              <button
                type="button"
                onClick={() => rateFlashcard(currentCard.id, 'forgot')}
                className={`rounded-xl px-3 py-1.5 ${
                  currentCard.rating === 'forgot'
                    ? 'bg-rose-600 text-white'
                    : 'bg-rose-50 text-rose-700 hover:bg-rose-100'
                }`}
              >
                [1] Quên
              </button>
              <button
                type="button"
                onClick={() => rateFlashcard(currentCard.id, 'almost')}
                className={`rounded-xl px-3 py-1.5 ${
                  currentCard.rating === 'almost'
                    ? 'bg-amber-500 text-white'
                    : 'bg-amber-50 text-amber-800 hover:bg-amber-100'
                }`}
              >
                [2] Tạm nhớ
              </button>
              <button
                type="button"
                onClick={() => rateFlashcard(currentCard.id, 'mastered')}
                className={`rounded-xl px-3 py-1.5 ${
                  currentCard.rating === 'mastered'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                }`}
              >
                [3] Nhớ chắc
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-xs text-slate-500">
          Chưa có thẻ Flashcard. Bấm <strong>Tạo Flashcard 1 chạm</strong> để ôn nhanh công thức và
          định nghĩa SGK.
        </div>
      )}
    </div>
  );
};
