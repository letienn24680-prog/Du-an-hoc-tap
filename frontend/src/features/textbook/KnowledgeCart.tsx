import React, { useState } from 'react';
import { ShoppingBag, Trash2, ChevronDown, ChevronUp, Sparkles, MessageCircle, Network } from 'lucide-react';
import { useTextbookStore } from '../../store/useTextbookStore';
import { useAppStore } from '../../store/useAppStore';

export const KnowledgeCart: React.FC = () => {
  const { cart, removeSnippet, clearCart } = useTextbookStore();
  const { setActiveTab, setMobileSgkDrawerOpen } = useAppStore();
  const [expanded, setExpanded] = useState(false);

  if (cart.length === 0) {
    return (
      <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-500">
        <div className="flex items-center gap-2">
          <ShoppingBag className="h-3.5 w-3.5 text-slate-400" />
          <span>Giỏ kiến thức trống — bôi đen chữ hoặc khoanh ảnh SGK để thêm vào đây.</span>
        </div>
      </div>
    );
  }

  const jumpTo = (tab: 'exam' | 'tutor' | 'studio') => {
    setActiveTab(tab);
    setMobileSgkDrawerOpen(false);
  };

  return (
    <div className="shrink-0 border-t border-indigo-200 bg-indigo-50/70">
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex items-center gap-1.5 text-xs font-bold text-indigo-900"
        >
          <ShoppingBag className="h-3.5 w-3.5 text-indigo-600" />
          <span>Giỏ kiến thức đang ôn ({cart.length})</span>
          {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
        </button>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => jumpTo('exam')}
            className="flex items-center gap-1 rounded-lg bg-indigo-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-indigo-700"
          >
            <Sparkles className="h-3 w-3" />
            <span>Tạo đề</span>
          </button>
          <button
            type="button"
            onClick={() => jumpTo('tutor')}
            className="flex items-center gap-1 rounded-lg border border-indigo-200 bg-white px-2 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-50"
          >
            <MessageCircle className="h-3 w-3" />
            <span>Gia sư</span>
          </button>
          <button
            type="button"
            onClick={() => jumpTo('studio')}
            className="hidden items-center gap-1 rounded-lg border border-indigo-200 bg-white px-2 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-50 sm:flex"
          >
            <Network className="h-3 w-3" />
            <span>Studio</span>
          </button>
          <button
            type="button"
            onClick={clearCart}
            title="Xóa toàn bộ giỏ"
            className="rounded-lg p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {expanded && (
        <div className="max-h-44 space-y-1.5 overflow-y-auto border-t border-indigo-100 bg-white px-3 py-2">
          {cart.map((item) => (
            <div
              key={item.id}
              className="flex items-start justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2 text-xs"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                  <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] text-indigo-700">
                    {item.sourceType === 'pdf_crop' || item.sourceType === 'paste_image'
                      ? 'Ảnh'
                      : 'Chữ'}
                  </span>
                  <span className="truncate">{item.label}</span>
                  {item.pageNumber && (
                    <span className="shrink-0 text-[10px] text-slate-500">Tr.{item.pageNumber}</span>
                  )}
                </div>
                {item.text && (
                  <p className="mt-0.5 line-clamp-2 text-[11px] text-slate-600">{item.text}</p>
                )}
                {item.imageBase64 && (
                  <img
                    src={item.imageBase64}
                    alt={item.label}
                    className="mt-1 max-h-14 rounded border border-slate-200 object-contain"
                  />
                )}
              </div>
              <button
                type="button"
                onClick={() => removeSnippet(item.id)}
                className="shrink-0 rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                aria-label="Xóa khỏi giỏ"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
