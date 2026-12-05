import React from 'react';
import { Sparkles, MessageCircle, Network, Plus, X } from 'lucide-react';

interface FloatingSelectionToolbarProps {
  position: { x: number; y: number } | null;
  previewText: string;
  onAddToCart: () => void;
  onCreateExam: () => void;
  onAskTutor: () => void;
  onCreateMindmap: () => void;
  onClose: () => void;
}

export const FloatingSelectionToolbar: React.FC<FloatingSelectionToolbarProps> = ({
  position,
  previewText,
  onAddToCart,
  onCreateExam,
  onAskTutor,
  onCreateMindmap,
  onClose,
}) => {
  if (!position || !previewText) return null;

  return (
    <div
      style={{
        left: `${Math.max(12, Math.min(position.x, window.innerWidth - 330))}px`,
        top: `${Math.max(64, position.y)}px`,
      }}
      className="fixed z-50 flex flex-wrap items-center gap-1 rounded-xl border border-indigo-200 bg-slate-900 p-1.5 text-white shadow-2xl"
    >
      <button
        type="button"
        onClick={onCreateExam}
        className="flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-semibold hover:bg-indigo-500"
      >
        <Sparkles className="h-3.5 w-3.5" />
        <span>Tạo đề từ đoạn này</span>
      </button>
      <button
        type="button"
        onClick={onAskTutor}
        className="flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1 text-xs font-medium hover:bg-slate-700"
      >
        <MessageCircle className="h-3.5 w-3.5 text-emerald-400" />
        <span>Hỏi Gia sư ngay</span>
      </button>
      <button
        type="button"
        onClick={onCreateMindmap}
        className="flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1 text-xs font-medium hover:bg-slate-700"
      >
        <Network className="h-3.5 w-3.5 text-amber-400" />
        <span>Vẽ Mindmap</span>
      </button>
      <button
        type="button"
        onClick={onAddToCart}
        title="Thêm vào Giỏ kiến thức đang ôn"
        className="flex items-center gap-1 rounded-lg bg-slate-800 px-2 py-1 text-xs font-medium text-indigo-300 hover:bg-slate-700"
      >
        <Plus className="h-3.5 w-3.5" />
        <span>Giỏ</span>
      </button>
      <button
        type="button"
        onClick={onClose}
        className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
        aria-label="Đóng thanh chọn"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
};
