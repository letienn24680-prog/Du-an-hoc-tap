import React, { useEffect, useState } from 'react';
import { Presentation, ChevronDown, ChevronUp, ChevronLeft, ChevronRight } from 'lucide-react';
import { MathText } from '../../components/MathText';
import type { WhiteboardEntry } from '../../types';

interface WhiteboardPanelProps {
  entries: WhiteboardEntry[];
}

export const WhiteboardPanel: React.FC<WhiteboardPanelProps> = ({ entries }) => {
  const [expanded, setExpanded] = useState(entries.length > 0);
  const [activeIndex, setActiveIndex] = useState(Math.max(0, entries.length - 1));

  // Auto-expand and jump to newest note whenever AI adds whiteboard content
  useEffect(() => {
    if (entries.length > 0) {
      setExpanded(true);
      setActiveIndex(entries.length - 1);
    } else {
      setExpanded(false);
      setActiveIndex(0);
    }
  }, [entries.length]);

  const current = entries[Math.min(activeIndex, Math.max(0, entries.length - 1))];

  return (
    <div className="shrink-0 rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50/70 to-white shadow-sm">
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs font-bold text-emerald-900"
        >
          <Presentation className="h-4 w-4 shrink-0 text-emerald-600" />
          <span className="truncate">
            {entries.length > 0
              ? 'Bảng trắng thông minh (Công thức & Ý chính)'
              : 'Bảng trắng thông minh — Sẽ tự mở khi Gia sư viết công thức'}
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-1.5">
          {entries.length > 1 && expanded && (
            <div className="flex items-center gap-0.5 text-[11px] text-emerald-800">
              <button
                type="button"
                disabled={activeIndex <= 0}
                onClick={() => setActiveIndex((i) => Math.max(0, i - 1))}
                className="rounded p-0.5 hover:bg-emerald-100 disabled:opacity-35"
                aria-label="Ghi chú trước"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <span className="font-mono font-semibold">
                {activeIndex + 1}/{entries.length}
              </span>
              <button
                type="button"
                disabled={activeIndex >= entries.length - 1}
                onClick={() => setActiveIndex((i) => Math.min(entries.length - 1, i + 1))}
                className="rounded p-0.5 hover:bg-emerald-100 disabled:opacity-35"
                aria-label="Ghi chú sau"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {entries.length > 0 && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="flex items-center gap-1 rounded-lg bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-200"
            >
              <span>{expanded ? 'Thu gọn' : `Mở (${entries.length})`}</span>
              {expanded ? (
                <ChevronUp className="h-3 w-3" />
              ) : (
                <ChevronDown className="h-3 w-3" />
              )}
            </button>
          )}
        </div>
      </div>

      {expanded && current && (
        <div className="max-h-44 overflow-y-auto border-t border-emerald-100 px-3.5 py-2.5 text-sm text-slate-800 sm:max-h-56">
          <p className="mb-1 text-xs font-bold text-emerald-800">{current.title}</p>
          <MathText content={current.content} />
        </div>
      )}
    </div>
  );
};
