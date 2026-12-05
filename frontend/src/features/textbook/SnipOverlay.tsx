import React, { useRef, useState } from 'react';
import { Sparkles, MessageCircle, Network, Plus, X } from 'lucide-react';
import { cropCanvasRegion, type CropRect } from './pdfUtils';

interface SnipOverlayProps {
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  pageNumber: number;
  onAction: (
    action: 'cart' | 'exam' | 'tutor' | 'mindmap',
    imageBase64: string,
    pageNumber: number
  ) => void;
}

export const SnipOverlay: React.FC<SnipOverlayProps> = ({ canvasRef, pageNumber, onAction }) => {
  const overlayRef = useRef<HTMLDivElement>(null);
  const [startPt, setStartPt] = useState<{ x: number; y: number } | null>(null);
  const [rect, setRect] = useState<CropRect | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const getRelativePoint = (e: React.PointerEvent<HTMLDivElement>) => {
    const box = overlayRef.current?.getBoundingClientRect();
    if (!box) return { x: 0, y: 0, width: 0, height: 0 };
    const x = Math.max(0, Math.min(box.width, e.clientX - box.left));
    const y = Math.max(0, Math.min(box.height, e.clientY - box.top));
    return { x, y, width: box.width, height: box.height };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = getRelativePoint(e);
    setStartPt({ x: pt.x, y: pt.y });
    setRect({ x: pt.x, y: pt.y, width: 0, height: 0 });
    setIsDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging || !startPt) return;
    const pt = getRelativePoint(e);
    setRect({
      x: Math.min(startPt.x, pt.x),
      y: Math.min(startPt.y, pt.y),
      width: Math.abs(pt.x - startPt.x),
      height: Math.abs(pt.y - startPt.y),
    });
  };

  const handlePointerUp = () => {
    setIsDragging(false);
    if (rect && (rect.width < 16 || rect.height < 16)) {
      setRect(null);
    }
  };

  const triggerCrop = (action: 'cart' | 'exam' | 'tutor' | 'mindmap') => {
    const canvas = canvasRef.current;
    const box = overlayRef.current?.getBoundingClientRect();
    if (!canvas || !box || !rect) return;
    const dataUrl = cropCanvasRegion(canvas, rect, box.width, box.height);
    if (!dataUrl) return;
    setRect(null);
    onAction(action, dataUrl, pageNumber);
  };

  return (
    <div
      ref={overlayRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      className="absolute inset-0 z-20 cursor-crosshair touch-none bg-indigo-950/5"
    >
      {!rect && (
        <div className="pointer-events-none absolute left-1/2 top-3 -translate-x-1/2 rounded-full bg-slate-900/80 px-3 py-1 text-[11px] font-medium text-white shadow">
          Kéo chuột hoặc ngón tay để khoanh vùng công thức / đoạn SGK
        </div>
      )}

      {rect && rect.width > 4 && rect.height > 4 && (
        <>
          <div
            style={{
              left: `${rect.x}px`,
              top: `${rect.y}px`,
              width: `${rect.width}px`,
              height: `${rect.height}px`,
            }}
            className="pointer-events-none absolute rounded border-2 border-indigo-500 bg-indigo-500/15 shadow-[0_0_0_9999px_rgba(15,23,42,0.28)]"
          />

          {!isDragging && (
            <div
              style={{
                left: `${Math.max(8, rect.x)}px`,
                top: `${Math.max(8, rect.y + rect.height + 8)}px`,
              }}
              className="absolute z-30 flex flex-wrap items-center gap-1 rounded-xl bg-slate-900 p-1.5 text-white shadow-xl"
            >
              <button
                type="button"
                onClick={() => triggerCrop('exam')}
                className="flex items-center gap-1 rounded-lg bg-indigo-600 px-2 py-1 text-xs font-semibold hover:bg-indigo-500"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>Tạo đề</span>
              </button>
              <button
                type="button"
                onClick={() => triggerCrop('tutor')}
                className="flex items-center gap-1 rounded-lg bg-slate-800 px-2 py-1 text-xs font-medium hover:bg-slate-700"
              >
                <MessageCircle className="h-3.5 w-3.5 text-emerald-400" />
                <span>Gia sư</span>
              </button>
              <button
                type="button"
                onClick={() => triggerCrop('mindmap')}
                className="flex items-center gap-1 rounded-lg bg-slate-800 px-2 py-1 text-xs font-medium hover:bg-slate-700"
              >
                <Network className="h-3.5 w-3.5 text-amber-400" />
                <span>Mindmap</span>
              </button>
              <button
                type="button"
                onClick={() => triggerCrop('cart')}
                className="flex items-center gap-1 rounded-lg bg-slate-800 px-2 py-1 text-xs font-medium text-indigo-300 hover:bg-slate-700"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Giỏ</span>
              </button>
              <button
                type="button"
                onClick={() => setRect(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
};
