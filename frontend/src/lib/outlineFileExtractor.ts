import mammoth from 'mammoth';
import { normalizeVietnameseText, pdfjsLib } from '../features/textbook/pdfUtils';
import { apiPostFormData, BACKEND_UNCONFIGURED_MESSAGE, isBackendOnlineMisconfigured } from './api';
import { extractAllPagesText } from './clientPdfIndexer';

export interface OutlineExtractionResult {
  filename: string;
  extractedText: string;
  method: 'text' | 'docx' | 'pdf_text' | 'gemini_vision_ocr';
  charCount: number;
}

interface BackendExtractResponse {
  filename: string;
  extracted_text: string;
  method: string;
  char_count: number;
}

const MAX_OUTLINE_BYTES = 25 * 1024 * 1024;

function readBlobAsArrayBuffer(file: Blob): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === 'function') {
    return file.arrayBuffer();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(new Error('Không thể đọc dữ liệu file đề cương.'));
    reader.readAsArrayBuffer(file);
  });
}

function readBlobAsText(file: Blob): Promise<string> {
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Không thể đọc nội dung văn bản.'));
    reader.readAsText(file, 'utf-8');
  });
}

async function uploadToStudyGuideOcr(file: File): Promise<OutlineExtractionResult> {
  if (isBackendOnlineMisconfigured()) {
    throw new Error(
      `${BACKEND_UNCONFIGURED_MESSAGE} (Cần Backend để OCR file ảnh/PDF scan "${file.name}").`
    );
  }
  const formData = new FormData();
  formData.append('file', file);
  const res = await apiPostFormData<BackendExtractResponse>(
    '/api/study-guide/extract-file',
    formData
  );
  const cleanText = normalizeVietnameseText(res.extracted_text || '');
  return {
    filename: res.filename || file.name,
    extractedText: cleanText,
    method: 'gemini_vision_ocr',
    charCount: cleanText.length,
  };
}

/**
 * Extract full verbatim study-guide content from `.txt`, `.docx`, `.pdf`, or image files
 * (`.png`, `.jpg`, `.jpeg`, `.webp`), with client-side extraction + Backend Gemini Vision OCR fallback.
 */
export async function extractOutlineFileText(file: File): Promise<OutlineExtractionResult> {
  if (!file || file.size <= 0) {
    throw new Error('File đề cương rỗng, vui lòng chọn file khác.');
  }
  if (file.size > MAX_OUTLINE_BYTES) {
    throw new Error('File đề cương vượt quá giới hạn tối đa 25 MB.');
  }

  const name = normalizeVietnameseText(file.name);
  const lower = name.toLowerCase();
  const mime = (file.type || '').toLowerCase();

  // 1. Plain text (.txt, .md)
  if (lower.endsWith('.txt') || lower.endsWith('.md') || mime.startsWith('text/')) {
    const raw = await readBlobAsText(file);
    const cleaned = normalizeVietnameseText(raw);
    if (!cleaned) {
      throw new Error('File văn bản không có nội dung chữ.');
    }
    return {
      filename: name,
      extractedText: cleaned,
      method: 'text',
      charCount: cleaned.length,
    };
  }

  // 2. Word documents (.docx) via mammoth -> fallback Backend
  if (
    lower.endsWith('.docx') ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    try {
      const arrayBuffer = await readBlobAsArrayBuffer(file);
      const res = await mammoth.extractRawText({ arrayBuffer });
      const cleaned = normalizeVietnameseText(res.value || '');
      if (cleaned.length >= 10) {
        return {
          filename: name,
          extractedText: cleaned,
          method: 'docx',
          charCount: cleaned.length,
        };
      }
    } catch {
      // Fallback to backend python extractor
    }
    return uploadToStudyGuideOcr(file);
  }

  // 3. PDF documents (.pdf) via pdfjs-dist -> fallback Backend Gemini Vision OCR for scanned PDF
  if (lower.endsWith('.pdf') || mime === 'application/pdf') {
    try {
      const buffer = await readBlobAsArrayBuffer(file);
      const task = pdfjsLib.getDocument({ data: buffer.slice(0) });
      const pdfDoc = await task.promise;
      const pages = await extractAllPagesText(pdfDoc);
      const combined = normalizeVietnameseText(
        pages
          .filter((p) => p.text.trim().length > 0)
          .map((p) => `--- Trang ${p.pageNumber} ---\n${p.text}`)
          .join('\n\n')
      );
      if (combined.length >= 80) {
        return {
          filename: name,
          extractedText: combined,
          method: 'pdf_text',
          charCount: combined.length,
        };
      }
    } catch {
      // Fall back to Backend PDF + Gemini Vision OCR
    }
    return uploadToStudyGuideOcr(file);
  }

  // 4. Image files (.png, .jpg, .jpeg, .webp) -> Gemini Vision OCR
  if (lower.endsWith('.png') || lower.endsWith('.jpg') || lower.endsWith('.jpeg') || lower.endsWith('.webp') || mime.startsWith('image/')) {
    return uploadToStudyGuideOcr(file);
  }

  throw new Error(
    'Định dạng file không được hỗ trợ. Chỉ chấp nhận .pdf, .docx, .txt, .png, .jpg, .jpeg.'
  );
}
