import React, { useState } from 'react';
import { BookOpen, ClipboardPaste, FileUp, ShoppingBag, Trash2 } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { useTextbookStore } from '../../store/useTextbookStore';
import type { ActiveStudyContext, StudySnippet } from '../../types';

export interface ApiSnippetPayload {
  id: string;
  source_type: 'toc' | 'pdf_text' | 'pdf_crop' | 'paste_text' | 'paste_image';
  subject: string;
  chapter: string;
  lesson: string;
  page_number?: number;
  text: string;
  image_base64?: string;
  label: string;
}

export function getEffectiveSnippets(params: {
  cart: StudySnippet[];
  activeStudyContext: ActiveStudyContext | null;
  selectedSubjectSeries: string;
  quickSectionId?: string;
  customText?: string;
}): {
  snippets: ApiSnippetPayload[];
  subject: string;
  chapter: string;
  sourceSummary: string;
} {
  const { cart, activeStudyContext, selectedSubjectSeries, customText } = params;

  if (cart.length > 0) {
    return {
      snippets: cart.map((s) => ({
        id: s.id,
        source_type: s.sourceType,
        subject: s.subject,
        chapter: s.chapter,
        lesson: s.lesson,
        page_number: s.pageNumber,
        text: s.text,
        image_base64: s.imageBase64,
        label: s.label,
      })),
      subject: cart[0].subject || selectedSubjectSeries.split('—')[0].trim(),
      chapter: cart[0].chapter || 'Kiến thức SGK',
      sourceSummary: `${cart.length} đoạn/ảnh trong Giỏ kiến thức`,
    };
  }

  const trimmedCustom = (customText || '').trim();
  if (trimmedCustom.length > 0) {
    const subj = selectedSubjectSeries.split('—')[0].trim();
    return {
      snippets: [
        {
          id: 'custom_inline',
          source_type: 'paste_text',
          subject: subj,
          chapter: 'Nội dung tự nhập',
          lesson: '',
          text: trimmedCustom,
          label: 'Nội dung tự dán',
        },
      ],
      subject: subj,
      chapter: 'Nội dung tự nhập',
      sourceSummary: `Nội dung tự dán (${trimmedCustom.length} ký tự)`,
    };
  }

  if (
    activeStudyContext &&
    (activeStudyContext.extractedText.trim().length > 0 || activeStudyContext.pageImages.length > 0)
  ) {
    const list: ApiSnippetPayload[] = [];
    if (activeStudyContext.extractedText.trim()) {
      list.push({
        id: `ctx_${activeStudyContext.revision}`,
        source_type: activeStudyContext.sourceKind === 'pdf' ? 'pdf_text' : 'toc',
        subject: activeStudyContext.subject,
        chapter: activeStudyContext.chapterTitle,
        lesson: activeStudyContext.lessonTitle || activeStudyContext.sectionTitle,
        page_number: activeStudyContext.pdfPageStart,
        text: activeStudyContext.extractedText,
        label: activeStudyContext.sectionTitle,
      });
    }
    activeStudyContext.pageImages.slice(0, 4).forEach((img, idx) => {
      list.push({
        id: `ctx_img_${activeStudyContext.revision}_${idx}`,
        source_type: 'pdf_crop',
        subject: activeStudyContext.subject,
        chapter: activeStudyContext.chapterTitle,
        lesson: activeStudyContext.lessonTitle || activeStudyContext.sectionTitle,
        page_number: activeStudyContext.pdfPageStart + idx,
        text: `Trang PDF ${activeStudyContext.pdfPageStart + idx}`,
        image_base64: img,
        label: `${activeStudyContext.sectionTitle} (Tr.${activeStudyContext.printedPageStart + idx})`,
      });
    });
    return {
      snippets: list,
      subject: activeStudyContext.subject,
      chapter: activeStudyContext.chapterTitle,
      sourceSummary: `${activeStudyContext.sectionTitle} (Tr.${activeStudyContext.printedPageStart})`,
    };
  }

  const fallbackSubj = selectedSubjectSeries.split('—')[0].trim() || 'SGK PDF';
  return {
    snippets: [],
    subject: fallbackSubj,
    chapter: '',
    sourceSummary: 'Chưa có nội dung SGK — hãy tải PDF hoặc tự dán chữ',
  };
}

interface StudySourceSelectorProps {
  quickSectionId: string;
  onQuickSectionChange: (sectionId: string) => void;
  customText: string;
  onCustomTextChange: (text: string) => void;
}

export const StudySourceSelector: React.FC<StudySourceSelectorProps> = ({
  customText,
  onCustomTextChange,
}) => {
  const { navigateTo, setUploadDrawerOpen } = useAppStore();
  const { cart, activeStudyContext, textbookIndex, clearCart } = useTextbookStore();
  const [showPasteBox, setShowPasteBox] = useState(false);

  if (cart.length > 0) {
    return (
      <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5 font-semibold text-indigo-900">
            <ShoppingBag className="h-4 w-4 shrink-0 text-indigo-600" />
            <span className="truncate">
              Nguồn kiến thức: {cart.length} mục đã chọn ({cart[0]?.label})
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => navigateTo('textbook')}
              className="rounded-lg border border-indigo-200 bg-white px-2.5 py-1 font-semibold text-indigo-700 hover:bg-indigo-50"
            >
              Đổi bài SGK
            </button>
            <button
              type="button"
              onClick={clearCart}
              title="Xóa giỏ để chọn nguồn khác"
              className="rounded-lg p-1 text-slate-500 hover:bg-rose-50 hover:text-rose-600"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/80 p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-bold text-slate-700">
          {activeStudyContext
            ? `Đang dùng bài: ${activeStudyContext.sectionTitle} (Tr.${activeStudyContext.printedPageStart})`
            : textbookIndex?.book_title
              ? `Đang mở: ${textbookIndex.book_title}`
              : 'Chưa có SGK nào được chọn — tải file PDF của bạn hoặc dán chữ trực tiếp:'}
        </span>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setUploadDrawerOpen(true)}
            className="flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 font-semibold text-white hover:bg-indigo-700"
          >
            <FileUp className="h-3.5 w-3.5" />
            <span>Tải SGK PDF</span>
          </button>
          <button
            type="button"
            onClick={() => setShowPasteBox((v) => !v)}
            className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 font-semibold text-slate-700 hover:bg-slate-100"
          >
            <ClipboardPaste className="h-3.5 w-3.5 text-indigo-600" />
            <span>{showPasteBox ? 'Ẩn ô dán' : 'Hoặc tự dán chữ'}</span>
          </button>
          <button
            type="button"
            onClick={() => navigateTo('textbook')}
            className="flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-1 font-semibold text-indigo-700 hover:bg-indigo-100"
          >
            <BookOpen className="h-3.5 w-3.5" />
            <span>Mở SGK / PDF</span>
          </button>
        </div>
      </div>

      {showPasteBox && (
        <textarea
          rows={3}
          value={customText}
          onChange={(e) => onCustomTextChange(e.target.value)}
          placeholder="Dán đoạn kiến thức SGK bất kỳ tại đây (tối thiểu 30 ký tự)..."
          className="w-full rounded-lg border border-slate-200 bg-white p-2.5 text-xs text-slate-800 outline-none focus:border-indigo-500"
        />
      )}
    </div>
  );
};
