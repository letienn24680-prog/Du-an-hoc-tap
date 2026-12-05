import React, { useMemo, useRef, useState } from 'react';
import { Eye, EyeOff, Mic, MicOff, Sparkles, CheckCircle2, AlertCircle, HelpCircle } from 'lucide-react';
import { MathText } from '../../components/MathText';
import { apiPost } from '../../lib/api';
import { useAppStore } from '../../store/useAppStore';
import { useProgressStore } from '../../store/useProgressStore';
import { useStudioStore } from '../../store/useStudioStore';
import { useTextbookStore } from '../../store/useTextbookStore';
import type { FeynmanEvaluation } from '../../types';
import { getEffectiveSnippets, StudySourceSelector } from '../textbook/StudySourceSelector';

export function countMeaningfulWords(text: string): number {
  const normalized = (text || '').normalize('NFC').trim();
  const matches = normalized.match(/[0-9A-Za-zÀ-ỹ]+/g);
  return matches ? matches.length : 0;
}

export const FeynmanMode: React.FC = () => {
  const selectedSubjectSeries = useAppStore((s) => s.selectedSubjectSeries);
  const { cart, activeStudyContext, activeChapter, activeLesson } = useTextbookStore();
  const { feynmanText, feynmanEval, setFeynmanText, setFeynmanEval } = useStudioStore();
  const upsertMistake = useProgressStore((s) => s.upsertMistake);

  const [quickSectionId, setQuickSectionId] = useState('');
  const [customText, setCustomText] = useState('');
  const [peekSgk, setPeekSgk] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const recRef = useRef<{ stop: () => void } | null>(null);

  const wordCount = useMemo(() => countMeaningfulWords(feynmanText), [feynmanText]);

  const toggleVoiceDictation = () => {
    if (isRecording && recRef.current) {
      recRef.current.stop();
      setIsRecording(false);
      return;
    }

    const w = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string;
        continuous: boolean;
        interimResults: boolean;
        onresult: (ev: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void;
        onend: () => void;
        start: () => void;
        stop: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        continuous: boolean;
        interimResults: boolean;
        onresult: (ev: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void;
        onend: () => void;
        start: () => void;
        stop: () => void;
      };
    };
    const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!Ctor) {
      setError('Trình duyệt chưa hỗ trợ ghi âm thành chữ. Hãy gõ lời giảng vào ô bên dưới.');
      return;
    }

    const rec = new Ctor();
    rec.lang = 'vi-VN';
    rec.continuous = true;
    rec.interimResults = false;
    rec.onresult = (ev) => {
      const last = ev.results[ev.results.length - 1];
      if (last?.isFinal) {
        const piece = last[0]?.transcript?.trim();
        if (piece) {
          const latestText = useStudioStore.getState().feynmanText;
          setFeynmanText(`${latestText} ${piece}`.trim());
        }
      }
    };
    rec.onend = () => setIsRecording(false);
    rec.start();
    recRef.current = rec;
    setIsRecording(true);
    setError(null);
  };

  const handleEvaluate = async () => {
    setError(null);
    const resolved = getEffectiveSnippets({
      cart,
      activeStudyContext,
      selectedSubjectSeries,
      quickSectionId,
      customText,
    });
    if (resolved.snippets.length === 0) {
      setError('Vui lòng chọn 1 bài SGK ở mục bên trên để AI có căn cứ đối chiếu.');
      return;
    }
    if (wordCount < 15) {
      setError(
        `Lời giảng hiện mới có ${wordCount} từ (yêu cầu tối thiểu 15 từ có nghĩa). Hãy nói hoặc viết đầy đủ hơn để tránh chấm điểm ảo!`
      );
      return;
    }

    setLoading(true);
    try {
      const subject = resolved.subject;
      const res = await apiPost<FeynmanEvaluation>('/api/studio/feynman', {
        snippets: resolved.snippets,
        explanation: feynmanText,
        subject,
      });

      setFeynmanEval(res);

      // Push discovered knowledge gaps directly to MistakeBank
      for (const gap of res.missing_or_wrong_points) {
        upsertMistake({
          sourceType: 'feynman',
          subject,
          chapter: resolved.chapter || activeChapter,
          lesson: resolved.snippets[0]?.lesson || activeLesson,
          questionText: gap.point,
          questionData: { prompt: gap.point, correction: gap.correction },
          userAnswerDisplay: 'Giảng thiếu / sai khi ôn Feynman',
          correctAnswerDisplay: gap.correction,
          explanation: gap.correction,
          sgkQuote: gap.sgk_quote,
          mistakeReason: 'forgot_knowledge',
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể chấm điểm Feynman.');
    } finally {
      setLoading(false);
    }
  };

  const referenceSnippets = getEffectiveSnippets({
    cart,
    activeStudyContext,
    selectedSubjectSeries,
    quickSectionId,
    customText,
  }).snippets;

  return (
    <div className="space-y-4">
      <StudySourceSelector
        quickSectionId={quickSectionId}
        onQuickSectionChange={setQuickSectionId}
        customText={customText}
        onCustomTextChange={setCustomText}
      />

      {/* Blurred / Hidden SGK reference with Peek button */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Đóng vai giáo viên — Giảng lại kiến thức bằng lời của bạn
            </h3>
            <p className="text-xs text-slate-500">
              Đoạn SGK gốc đang được ẩn để rèn trí nhớ chủ động.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setPeekSgk((v) => !v)}
            className="flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
          >
            {peekSgk ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            <span>{peekSgk ? 'Ẩn lại SGK' : 'Hé xem lại'}</span>
          </button>
        </div>

        {referenceSnippets.length > 0 && (
          <div
            className={`mt-3 rounded-xl border border-slate-100 bg-slate-50 p-3 text-xs transition ${
              peekSgk ? 'blur-0' : 'select-none blur-sm'
            }`}
          >
            {referenceSnippets.map((s) => (
              <p key={s.id} className="mb-1 text-slate-700">
                • {s.text || s.label}
              </p>
            ))}
          </div>
        )}
      </div>

      {/* Explanation input */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-xs font-bold text-slate-700">
            Lời giảng của bạn ({wordCount}/15 từ tối thiểu)
          </span>
          <button
            type="button"
            onClick={toggleVoiceDictation}
            className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold ${
              isRecording
                ? 'bg-rose-600 text-white'
                : 'border border-indigo-200 bg-indigo-50 text-indigo-700'
            }`}
          >
            {isRecording ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
            <span>{isRecording ? 'Dừng ghi âm' : 'Nói bằng Mic'}</span>
          </button>
        </div>

        <textarea
          rows={5}
          value={feynmanText}
          onChange={(e) => setFeynmanText(e.target.value)}
          placeholder="Hãy giải thích khái niệm, công thức hoặc định lí trên thật dễ hiểu như đang dạy lại cho một người bạn..."
          className="w-full rounded-xl border border-slate-200 p-3 text-sm outline-none focus:border-indigo-500"
        />

        {error && (
          <div className="mt-2 rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-700">{error}</div>
        )}

        <button
          type="button"
          disabled={loading}
          onClick={() => void handleEvaluate()}
          className="mt-3 flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
        >
          <Sparkles className="h-4 w-4" />
          <span>{loading ? 'AI đang đối chiếu SGK...' : 'Chấm điểm & Hỏi vặn lại'}</span>
        </button>
      </div>

      {/* Feynman Evaluation Result */}
      {feynmanEval && (
        <div className="space-y-3 rounded-2xl border border-indigo-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-bold text-slate-900">Đánh giá mức độ hiểu bài</h4>
            <span className="rounded-full bg-indigo-600 px-3 py-1 text-sm font-bold text-white">
              {feynmanEval.score}/100 điểm
            </span>
          </div>

          <div className="rounded-xl bg-emerald-50 p-3 text-xs text-emerald-950">
            <p className="mb-1 flex items-center gap-1 font-bold text-emerald-700">
              <CheckCircle2 className="h-4 w-4" />
              <span>Những ý bạn đã giảng đúng:</span>
            </p>
            <ul className="list-disc space-y-1 pl-4">
              {feynmanEval.correct_points.map((pt, i) => (
                <li key={i}>{pt}</li>
              ))}
            </ul>
          </div>

          {feynmanEval.missing_or_wrong_points.length > 0 && (
            <div className="rounded-xl bg-amber-50 p-3 text-xs text-amber-950">
              <p className="mb-1.5 flex items-center gap-1 font-bold text-amber-800">
                <AlertCircle className="h-4 w-4" />
                <span>Lỗ hổng / Ý chưa chính xác (đã lưu vào Kho lỗi sai):</span>
              </p>
              <div className="space-y-2">
                {feynmanEval.missing_or_wrong_points.map((gap, i) => (
                  <div key={i} className="rounded-lg bg-white/80 p-2">
                    <p className="font-semibold text-rose-700">• {gap.point}</p>
                    <div className="mt-0.5 text-slate-700">
                      <MathText content={`Chuẩn SGK: ${gap.correction}`} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="rounded-xl bg-indigo-50 p-3 text-xs text-indigo-950">
            <p className="mb-1 flex items-center gap-1 font-bold text-indigo-700">
              <HelpCircle className="h-4 w-4" />
              <span>2 câu hỏi vặn ngược của &quot;học sinh&quot;:</span>
            </p>
            <ol className="list-decimal space-y-1 pl-4">
              {feynmanEval.student_questions.map((q, i) => (
                <li key={i}>{q}</li>
              ))}
            </ol>
          </div>
        </div>
      )}
    </div>
  );
};
