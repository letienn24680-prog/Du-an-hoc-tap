import React, { useMemo, useState } from 'react';
import {
  BookOpen,
  ClipboardCheck,
  Clock,
  FileText,
  Layers,
  Mic,
  MoreVertical,
  Play,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { useCheckpointStore } from '../../store/useCheckpointStore';
import { useCleanerStore } from '../../store/useCleanerStore';
import { useExamStore } from '../../store/useExamStore';
import { useStudioStore } from '../../store/useStudioStore';
import { useTextbookStore } from '../../store/useTextbookStore';
import { useTutorStore } from '../../store/useTutorStore';
import type {
  CheckpointItemType,
  ExamTimerMode,
  GeneratedExam,
  LearningCheckpoint,
} from '../../types';

type FilterGroup = 'all' | 'textbook' | 'exam' | 'guide' | 'tutor' | 'flashcard';

const FILTER_TABS: Array<{ id: FilterGroup; label: string }> = [
  { id: 'all', label: 'Tất cả' },
  { id: 'textbook', label: 'Lý thuyết SGK' },
  { id: 'exam', label: 'Đề đang làm' },
  { id: 'guide', label: 'Đề cương' },
  { id: 'tutor', label: 'Vấn đáp' },
  { id: 'flashcard', label: 'Flashcard' },
];

const TYPE_META: Record<
  CheckpointItemType,
  { label: string; group: FilterGroup; icon: React.ComponentType<{ className?: string }> }
> = {
  textbook_pdf: { label: 'Sách Giáo Khoa', group: 'textbook', icon: BookOpen },
  clean_notebook: { label: 'Sổ tay Lý thuyết', group: 'textbook', icon: BookOpen },
  quiz_attempt: { label: 'Đề ôn tập', group: 'exam', icon: ClipboardCheck },
  study_guide: { label: 'Đề cương', group: 'guide', icon: FileText },
  voice_session: { label: 'Vấn đáp AI', group: 'tutor', icon: Mic },
  feynman_session: { label: 'Feynman AI', group: 'tutor', icon: Mic },
  flashcard_deck: { label: 'Flashcard', group: 'flashcard', icon: Layers },
};

export function computeResumedDeadlineTimestamp(params: {
  timerMode: ExamTimerMode;
  remainingSeconds?: number | null;
  deadlineAt?: string | null;
  nowMs?: number;
}): { endTimeTimestamp: number | null; expired: boolean } {
  const now = params.nowMs ?? Date.now();
  if (params.timerMode === 'strict') {
    if (!params.deadlineAt) return { endTimeTimestamp: null, expired: false };
    const dl = new Date(params.deadlineAt).getTime();
    if (!Number.isFinite(dl)) return { endTimeTimestamp: null, expired: false };
    return { endTimeTimestamp: dl, expired: dl <= now };
  }
  const remSec = Math.max(0, Number(params.remainingSeconds ?? 0));
  if (remSec <= 0) return { endTimeTimestamp: null, expired: false };
  return { endTimeTimestamp: now + remSec * 1000, expired: false };
}

function formatRelativeTime(iso: string): string {
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return 'Vừa xong';
  const diffMin = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (diffMin < 1) return 'Vừa xong';
  if (diffMin < 60) return `${diffMin} phút trước`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr} giờ trước`;
  return new Date(ts).toLocaleDateString('vi-VN');
}

export const ResumeHub: React.FC = () => {
  const { navigateTo } = useAppStore();
  const {
    checkpoints,
    loadingCheckpoints,
    fetchCheckpoints,
    resetCheckpoint,
    setActiveResumeBanner,
  } = useCheckpointStore();

  const [filter, setFilter] = useState<FilterGroup>('all');
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [confirmResetTarget, setConfirmResetTarget] = useState<LearningCheckpoint | null>(null);

  const inProgressItems = useMemo(
    () =>
      checkpoints
        .filter((c) => c.status === 'in_progress')
        .filter((c) => filter === 'all' || TYPE_META[c.item_type]?.group === filter)
        .sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()),
    [checkpoints, filter]
  );

  const handleResumeItem = async (cp: LearningCheckpoint) => {
    const data = cp.checkpoint_data || {};

    if (cp.item_type === 'textbook_pdf' || cp.item_type === 'clean_notebook') {
      const lessonId = typeof data.lesson_id === 'string' ? data.lesson_id : null;
      const sectionId = typeof data.section_id === 'string' ? data.section_id : null;
      const pdfPage = typeof data.pdf_page === 'number' ? data.pdf_page : 1;

      if (cp.item_type === 'clean_notebook' && lessonId) {
        useCleanerStore.getState().setSelectedLessonId(lessonId);
      }
      await useTextbookStore.getState().jumpToSectionOrPage({
        sectionId,
        pdfPageStart: pdfPage,
        triggeredBy: 'toc',
      });
      setActiveResumeBanner({
        itemType: cp.item_type,
        itemId: cp.item_id,
        label: cp.subtitle || cp.title,
      });
      navigateTo('textbook');
      return;
    }

    if (cp.item_type === 'quiz_attempt') {
      const savedExam = data.exam as GeneratedExam | undefined;
      if (savedExam) {
        const timerMode = (data.timer_mode as ExamTimerMode) || 'flexible';
        const { endTimeTimestamp, expired } = computeResumedDeadlineTimestamp({
          timerMode,
          remainingSeconds: typeof data.remaining_seconds === 'number' ? data.remaining_seconds : null,
          deadlineAt: typeof data.deadline_at === 'string' ? data.deadline_at : null,
        });

        useExamStore.getState().hydrateFromCheckpoint({
          exam: savedExam,
          answers: (data.draft_answers as Record<string, never>) || {},
          flagged: Array.isArray(data.flagged_ids) ? (data.flagged_ids as string[]) : [],
          tinHocTrack: (data.tin_hoc_track as 'cs' | 'ict' | null) || null,
          timerMode,
          endTimeTimestamp,
          currentQuestionIndex:
            typeof data.current_question_index === 'number' ? data.current_question_index : 0,
          autoLockExpiredStrict: expired,
        });
      }
      setActiveResumeBanner({
        itemType: cp.item_type,
        itemId: cp.item_id,
        label: cp.subtitle || cp.title,
      });
      navigateTo('exam');
      return;
    }

    if (cp.item_type === 'voice_session' || cp.item_type === 'feynman_session') {
      const recentMsgs = Array.isArray(data.recent_messages)
        ? (data.recent_messages as Array<{ id: string; role: 'user' | 'assistant'; text: string; createdAt: number }>)
        : [];
      const summary = typeof data.last_summary === 'string' ? data.last_summary : cp.title;

      const tutorStore = useTutorStore.getState();
      tutorStore.clearSession();
      recentMsgs.slice(-6).forEach((m) =>
        tutorStore.addMessage({ role: m.role, text: m.text })
      );
      tutorStore.addMessage({
        role: 'assistant',
        text: `Chào bạn, lúc nãy mình đang dừng ở **${summary}**. Bạn sẵn sàng đi tiếp phần tiếp theo chưa?`,
      });
      setActiveResumeBanner({
        itemType: cp.item_type,
        itemId: cp.item_id,
        label: cp.subtitle || cp.title,
      });
      navigateTo('tutor');
      return;
    }

    if (cp.item_type === 'flashcard_deck') {
      useStudioStore.getState().setActiveSubTab('flashcards');
      setActiveResumeBanner({
        itemType: cp.item_type,
        itemId: cp.item_id,
        label: cp.subtitle || cp.title,
      });
      navigateTo('studio');
      return;
    }

    if (cp.item_type === 'study_guide') {
      setActiveResumeBanner({
        itemType: cp.item_type,
        itemId: cp.item_id,
        label: cp.subtitle || cp.title,
      });
      navigateTo('exam');
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-slate-50 p-3.5 sm:p-5 lg:p-6">
      <div className="mx-auto max-w-4xl space-y-4">
        {/* Top Hero Banner */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-indigo-200 bg-gradient-to-r from-indigo-50 to-white p-4 shadow-sm">
          <div>
            <h2 className="flex items-center gap-2 text-base font-extrabold text-slate-900">
              <Sparkles className="h-4 w-4 text-indigo-600" />
              <span>Tiếp tục học dở (Cloud Checkpoint)</span>
            </h2>
            <p className="mt-0.5 text-xs text-slate-600">
              Mọi tiến trình học SGK, làm đề, vấn đáp và thẻ ghi nhớ đều được tự động lưu theo tài khoản — quay lại đúng đoạn đang dừng trên mọi thiết bị.
            </p>
          </div>

          <button
            type="button"
            onClick={() => void fetchCheckpoints()}
            className="rounded-xl border border-indigo-200 bg-white px-3 py-1.5 text-xs font-bold text-indigo-700 hover:bg-indigo-50"
          >
            Làm mới từ Cloud
          </button>
        </div>

        {/* Category Filters */}
        <div className="flex flex-wrap items-center gap-1.5">
          {FILTER_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`rounded-xl px-3 py-1.5 text-xs font-bold transition ${
                filter === tab.id
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Empty or Loading State */}
        {loadingCheckpoints && inProgressItems.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
            Đang đồng bộ danh sách tiến trình đang học từ Supabase...
          </div>
        ) : inProgressItems.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center">
            <Clock className="mx-auto h-8 w-8 text-slate-300" />
            <p className="mt-2 text-sm font-bold text-slate-700">
              Chưa có mục nào đang học dở trong nhóm này
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Khi bạn đọc SGK, làm bài kiểm tra, ôn Flashcard hoặc vấn đáp cùng Gia sư AI, tiến trình sẽ tự động lưu tại đây.
            </p>
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {inProgressItems.map((cp) => {
              const meta = TYPE_META[cp.item_type] || TYPE_META.textbook_pdf;
              const Icon = meta.icon;
              return (
                <div
                  key={`${cp.item_type}_${cp.item_id}`}
                  className="relative flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-indigo-200"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-bold text-indigo-700">
                        <Icon className="h-3.5 w-3.5" />
                        <span>{meta.label}</span>
                      </span>

                      <div className="flex items-center gap-1">
                        <span className="text-[11px] text-slate-400">
                          {formatRelativeTime(cp.updated_at)}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setOpenMenuId(openMenuId === cp.id ? null : cp.id)
                          }
                          aria-label="Tùy chọn tiến trình"
                          className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                        >
                          <MoreVertical className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    {openMenuId === cp.id && (
                      <div className="absolute right-3 top-10 z-20 rounded-xl border border-slate-200 bg-white p-1 shadow-lg">
                        <button
                          type="button"
                          onClick={() => {
                            setOpenMenuId(null);
                            setConfirmResetTarget(cp);
                          }}
                          className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-rose-600 hover:bg-rose-50"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          <span>Làm lại từ đầu</span>
                        </button>
                      </div>
                    )}

                    <h3 className="mt-2.5 line-clamp-1 text-sm font-bold text-slate-900">
                      {cp.title}
                    </h3>
                    <p className="mt-0.5 line-clamp-2 text-xs text-slate-600">
                      {cp.subtitle || 'Đang học dở'}
                    </p>

                    <div className="mt-3 flex items-center gap-2">
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100">
                        <div
                          className="h-full rounded-full bg-indigo-600 transition-all"
                          style={{ width: `${Math.max(4, Math.min(100, cp.progress_percent))}%` }}
                        />
                      </div>
                      <span className="text-[11px] font-bold text-indigo-700">
                        {cp.progress_percent}%
                      </span>
                    </div>
                  </div>

                  <div className="mt-4">
                    <button
                      type="button"
                      onClick={() => void handleResumeItem(cp)}
                      className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-indigo-600 py-2 text-xs font-bold text-white hover:bg-indigo-700"
                    >
                      <Play className="h-3.5 w-3.5" />
                      <span>Học tiếp đoạn này</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Confirmation Dialog for Resetting Progress */}
      {confirmResetTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm">
          <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-xl">
            <h4 className="text-sm font-bold text-slate-900">Xác nhận làm lại từ đầu?</h4>
            <p className="mt-1.5 text-xs text-slate-600">
              Tiến trình đang học dở của <strong>{confirmResetTarget.title}</strong> sẽ bị xóa khỏi tài khoản đám mây. Bạn chắc chắn muốn tiếp tục?
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmResetTarget(null)}
                className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={() => {
                  const t = confirmResetTarget;
                  setConfirmResetTarget(null);
                  void resetCheckpoint(t.item_type, t.item_id);
                }}
                className="rounded-xl bg-rose-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-700"
              >
                Xóa & Làm lại
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
