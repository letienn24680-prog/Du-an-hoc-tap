import React, { useEffect, useRef, useState } from 'react';
import { Command, Mic, MicOff, ArrowRight, Loader2, AlertCircle, X } from 'lucide-react';
import { apiPost } from '../../lib/api';
import { useAppStore } from '../../store/useAppStore';
import { useStudioStore } from '../../store/useStudioStore';
import { useTextbookStore } from '../../store/useTextbookStore';
import type { AmbiguousSectionMatch } from '../../types';
import { flattenIndexToCompactToc } from './smartTextbookEngine';

interface ResolveCommandApiResponse {
  intent: 'START_STUDY' | 'START_QUIZ' | 'START_MINDMAP' | 'ASK_CURRENT';
  target_section_id?: string | null;
  pdf_page_start?: number | null;
  pdf_page_end?: number | null;
  printed_page_requested?: number | null;
  quiz_count?: number | null;
  ambiguous_matches: AmbiguousSectionMatch[];
  message?: string | null;
}

export const CommandBar: React.FC = () => {
  const { setActiveTab, setMobileSgkDrawerOpen } = useAppStore();
  const setActiveSubTab = useStudioStore((s) => s.setActiveSubTab);
  const {
    textbookIndex,
    activePdfNumPages,
    jumpToSectionOrPage,
    setPendingQuizCount,
  } = useTextbookStore();

  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [listening, setListening] = useState(false);
  const [ambiguousMatches, setAmbiguousMatches] = useState<AmbiguousSectionMatch[]>([]);
  const [pendingIntent, setPendingIntent] = useState<ResolveCommandApiResponse['intent']>('START_STUDY');
  const [pendingCount, setPendingCount] = useState<number | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Ctrl+K / Cmd+K global shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const routeAfterJump = (
    intent: ResolveCommandApiResponse['intent'],
    quizCount?: number | null
  ) => {
    if (intent === 'START_QUIZ') {
      if (quizCount && quizCount > 0) setPendingQuizCount(quizCount);
      setActiveTab('exam');
    } else if (intent === 'START_MINDMAP') {
      setActiveSubTab('mindmap');
      setActiveTab('studio');
    } else {
      setActiveTab('tutor');
    }
    setMobileSgkDrawerOpen(false);
  };

  const executeCommand = async (rawCmd: string) => {
    const trimmed = rawCmd.trim();
    if (!trimmed || loading) return;

    setLoading(true);
    setStatusNote(null);
    setAmbiguousMatches([]);

    try {
      const compactToc = flattenIndexToCompactToc(textbookIndex);
      const res = await apiPost<ResolveCommandApiResponse>('/api/textbook/resolve-command', {
        command: trimmed,
        page_offset: textbookIndex?.page_offset ?? 0,
        num_pages: Math.max(1, activePdfNumPages || textbookIndex?.num_pages || 100),
        compact_toc: compactToc,
      });

      if (res.ambiguous_matches && res.ambiguous_matches.length >= 2) {
        setAmbiguousMatches(res.ambiguous_matches);
        setPendingIntent(res.intent);
        setPendingCount(res.quiz_count ?? null);
        setStatusNote(res.message || 'Chọn chương đúng với mục bạn cần:');
        return;
      }

      const ctx = await jumpToSectionOrPage({
        sectionId: res.target_section_id,
        pdfPageStart: res.pdf_page_start,
        pdfPageEnd: res.pdf_page_end,
        printedPageRequested: res.printed_page_requested,
        triggeredBy: 'command',
      });

      if (ctx) {
        setStatusNote(
          res.message ||
            `Đã mở: ${ctx.sectionTitle} — Trang sách ${ctx.printedPageStart}${
              ctx.pageOffset !== 0 ? ` (Trang PDF ${ctx.pdfPageStart})` : ''
            }`
        );
      }

      routeAfterJump(res.intent, res.quiz_count);
    } catch (err) {
      setStatusNote(
        err instanceof Error ? err.message : 'Không xử lý được lệnh học. Vui lòng thử lại.'
      );
    } finally {
      setLoading(false);
    }
  };

  const handleVoiceTrigger = () => {
    const w = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: (ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onend: () => void;
        onerror: () => void;
        start: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: (ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onend: () => void;
        onerror: () => void;
        start: () => void;
      };
    };
    const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!Ctor) {
      setStatusNote('Trình duyệt chưa hỗ trợ nhận diện giọng nói. Hãy gõ lệnh trực tiếp.');
      inputRef.current?.focus();
      return;
    }

    const rec = new Ctor();
    rec.lang = 'vi-VN';
    rec.interimResults = false;
    setListening(true);
    rec.onresult = (ev) => {
      const spoken = ev.results[0]?.[0]?.transcript?.trim();
      if (spoken) {
        setQuery(spoken);
        void executeCommand(spoken);
      }
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    rec.start();
  };

  const handleSelectAmbiguous = async (item: AmbiguousSectionMatch) => {
    setAmbiguousMatches([]);
    setStatusNote(null);
    await jumpToSectionOrPage({
      sectionId: item.section_id,
      pdfPageStart: item.pdf_page_start,
      pdfPageEnd: item.pdf_page_end,
      printedPageRequested: item.printed_page_start,
      triggeredBy: 'command',
    });
    routeAfterJump(pendingIntent, pendingCount);
  };

  return (
    <div className="relative z-30 shrink-0 border-b border-indigo-100 bg-gradient-to-r from-indigo-50/80 via-white to-slate-50 px-2.5 py-1.5 sm:px-3 lg:px-4">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void executeCommand(query);
        }}
        className="flex items-center gap-1.5"
      >
        <div className="relative flex min-w-0 flex-1 items-center">
          <Command className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-indigo-500" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder='Ra lệnh học ngay (Ctrl+K): "Học Bài 2 Cực trị", "Mở trang 30", "Ôn Tích phân tạo 5 câu"...'
            className="w-full rounded-xl border border-indigo-200 bg-white py-1.5 pl-8 pr-12 text-xs text-slate-800 outline-none placeholder:text-slate-400 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
          />
          <kbd className="pointer-events-none absolute right-2 hidden rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] text-slate-400 sm:inline">
            Ctrl+K
          </kbd>
        </div>

        <button
          type="button"
          onClick={handleVoiceTrigger}
          title="Nói lệnh học nhanh"
          className={`flex shrink-0 items-center justify-center rounded-xl border p-1.5 transition ${
            listening
              ? 'border-rose-400 bg-rose-600 text-white'
              : 'border-indigo-200 bg-white text-indigo-600 hover:bg-indigo-50'
          }`}
        >
          {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
        </button>

        <button
          type="submit"
          disabled={loading || !query.trim()}
          className="flex shrink-0 items-center gap-1 rounded-xl bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-45"
        >
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowRight className="h-3.5 w-3.5" />}
          <span className="hidden sm:inline">Đi ngay</span>
        </button>
      </form>

      {/* Status feedback */}
      {statusNote && (
        <div className="mt-1 flex items-center justify-between gap-2 text-[11px] font-medium text-indigo-800">
          <span className="truncate">{statusNote}</span>
          <button
            type="button"
            onClick={() => {
              setStatusNote(null);
              setAmbiguousMatches([]);
            }}
            className="shrink-0 text-slate-400 hover:text-slate-600"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Ambiguous Match Disambiguation Popup */}
      {ambiguousMatches.length >= 2 && (
        <div className="mt-1.5 rounded-xl border border-amber-200 bg-white p-2.5 shadow-lg">
          <div className="mb-1.5 flex items-center gap-1.5 text-xs font-bold text-amber-800">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>Có {ambiguousMatches.length} mục trùng tên ở các chương khác nhau — chọn 1:</span>
          </div>
          <div className="grid gap-1.5 sm:grid-cols-2">
            {ambiguousMatches.map((m) => (
              <button
                key={m.section_id}
                type="button"
                onClick={() => void handleSelectAmbiguous(m)}
                className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-left text-xs hover:border-indigo-400 hover:bg-indigo-50"
              >
                <p className="font-bold text-indigo-800">{m.chapter_title}</p>
                <p className="truncate text-slate-700">
                  {m.title} • Tr. {m.printed_page_start}
                </p>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
