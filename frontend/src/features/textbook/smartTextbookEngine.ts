import type { PDFDocumentProxy } from 'pdfjs-dist';
import { apiPost, isBackendOnlineMisconfigured } from '../../lib/api';
import { indexPdfDocumentClientSide } from '../../lib/clientPdfIndexer';
import { supabase } from '../../lib/supabase';
import type {
  CompactTocEntry,
  IndexedSection,
  TextbookIndex,
} from '../../types';
import { getCachedTextbookIndex, saveCachedTextbookIndex } from './indexedDbCache';
import {
  computeFileSha256,
  normalizeVietnameseText,
  renderPageToJpegBase64,
} from './pdfUtils';
import type { TocBook } from './sampleTocData';

export const MAX_CONTEXT_PAGES_PER_JUMP = 8;

export function buildIndexFromSampleBook(book: TocBook): TextbookIndex {
  return {
    book_title: `${book.subject} (${book.series})`,
    subject: book.subject,
    page_offset: 0,
    page_offset_evidence: 'Sách giáo khoa mẫu tích hợp sẵn',
    is_scanned: false,
    chapters: book.chapters.map((ch) => ({
      id: ch.id,
      title: ch.title,
      lessons: ch.lessons.map((ls) => ({
        id: ls.id,
        title: ls.title,
        sections: ls.sections.map((sec, idx) => {
          const nextSec = ls.sections[idx + 1];
          const pEnd = nextSec ? Math.max(sec.pageNumber, nextSec.pageNumber - 1) : sec.pageNumber + 2;
          return {
            id: sec.id,
            title: sec.title,
            chapter_title: ch.title,
            lesson_title: ls.title,
            printed_page_start: sec.pageNumber,
            printed_page_end: pEnd,
            pdf_page_start: sec.pageNumber,
            pdf_page_end: pEnd,
          };
        }),
      })),
    })),
  };
}

export function flattenIndexToCompactToc(index: TextbookIndex | null): CompactTocEntry[] {
  if (!index) return [];
  const entries: CompactTocEntry[] = [];
  for (const ch of index.chapters) {
    for (const ls of ch.lessons) {
      for (const sec of ls.sections) {
        entries.push({
          id: sec.id,
          title: sec.title,
          chapter_title: sec.chapter_title || ch.title,
          lesson_title: sec.lesson_title || ls.title,
          printed_page_start: sec.printed_page_start,
          printed_page_end: sec.printed_page_end,
          pdf_page_start: sec.pdf_page_start,
          pdf_page_end: sec.pdf_page_end,
        });
      }
    }
  }
  return entries;
}

export function findSectionInIndex(
  index: TextbookIndex | null,
  sectionId?: string | null
): IndexedSection | null {
  if (!index || !sectionId) return null;
  for (const ch of index.chapters) {
    for (const ls of ch.lessons) {
      const found = ls.sections.find((s) => s.id === sectionId);
      if (found) return found;
    }
  }
  return null;
}

async function extractOutlineItems(
  pdfDoc: PDFDocumentProxy
): Promise<Array<{ title: string; pdf_page: number | null; level: number }>> {
  const results: Array<{ title: string; pdf_page: number | null; level: number }> = [];
  try {
    const outline = await pdfDoc.getOutline();
    if (!outline || outline.length === 0) return results;

    const walk = async (
      nodes: Array<{ title?: string; dest?: unknown; items?: unknown[] }>,
      level: number
    ) => {
      for (const node of nodes) {
        if (results.length >= 100) break;
        let pdfPage: number | null = null;
        if (node.dest) {
          try {
            const destArr =
              typeof node.dest === 'string' ? await pdfDoc.getDestination(node.dest) : node.dest;
            if (Array.isArray(destArr) && destArr[0]) {
              const pageIdx = await pdfDoc.getPageIndex(destArr[0] as never);
              pdfPage = pageIdx + 1;
            }
          } catch {
            // Ignore unresolvable outline destinations
          }
        }
        if (node.title) {
          results.push({
            title: normalizeVietnameseText(node.title),
            pdf_page: pdfPage,
            level,
          });
        }
        if (Array.isArray(node.items) && node.items.length > 0 && level < 2) {
          await walk(
            node.items as Array<{ title?: string; dest?: unknown; items?: unknown[] }>,
            level + 1
          );
        }
      }
    };

    await walk(
      outline as Array<{ title?: string; dest?: unknown; items?: unknown[] }>,
      0
    );
  } catch {
    // Ignore outline failure
  }
  return results;
}

async function extractPageNormalizedText(
  pdfDoc: PDFDocumentProxy,
  pageNumber: number
): Promise<string> {
  const page = await pdfDoc.getPage(pageNumber);
  const content = await page.getTextContent();
  const joined = content.items.map((item) => ('str' in item ? item.str : '')).join(' ');
  return normalizeVietnameseText(joined);
}

export async function autoIndexPdfDocument(params: {
  pdfDoc: PDFDocumentProxy;
  fileBuffer: ArrayBuffer;
  fileName: string;
  userId?: string | null;
  textbookId?: string | null;
  subjectHint?: string;
  onStatus?: (msg: string) => void;
}): Promise<{ index: TextbookIndex; fromCache: boolean; sha256: string }> {
  const { pdfDoc, fileBuffer, fileName, userId, textbookId, subjectHint, onStatus } = params;
  const numPages = pdfDoc.numPages;

  onStatus?.('Đang tính mã SHA-256 và kiểm tra bộ nhớ đệm...');
  const sha256 = await computeFileSha256(fileBuffer);

  // 1. Check IndexedDB cache (<100ms)
  const localCached = await getCachedTextbookIndex(sha256);
  if (localCached && Array.isArray(localCached.chapters) && localCached.chapters.length > 0) {
    return {
      index: {
        ...localCached,
        subject: subjectHint || localCached.subject,
        file_hash: sha256,
        num_pages: numPages,
      },
      fromCache: true,
      sha256,
    };
  }

  // 2. Check Supabase textbooks table cache by textbookId or file_hash
  if (supabase && userId) {
    let remoteToc: TextbookIndex | null = null;
    if (textbookId) {
      const { data } = await supabase
        .from('textbooks')
        .select('toc_json')
        .eq('user_id', userId)
        .eq('id', textbookId)
        .maybeSingle();
      if (data?.toc_json) {
        remoteToc = data.toc_json as TextbookIndex;
      }
    }
    if (!remoteToc) {
      const { data } = await supabase
        .from('textbooks')
        .select('toc_json')
        .eq('user_id', userId)
        .eq('file_hash', sha256)
        .maybeSingle();
      if (data?.toc_json) {
        remoteToc = data.toc_json as TextbookIndex;
      }
    }

    if (remoteToc && Array.isArray(remoteToc.chapters) && remoteToc.chapters.length > 0) {
      await saveCachedTextbookIndex(sha256, remoteToc);
      return {
        index: {
          ...remoteToc,
          subject: subjectHint || remoteToc.subject,
          file_hash: sha256,
          num_pages: numPages,
        },
        fromCache: true,
        sha256,
      };
    }
  }

  // 3. Try backend AI indexer when backend is configured; fallback seamlessly to full client-side indexer
  let parsedIndex: TextbookIndex | null = null;
  const backendMisconfigured = isBackendOnlineMisconfigured();

  if (!backendMisconfigured) {
    onStatus?.('Đang kiểm tra cấu trúc văn bản / scan của 12 trang đầu...');
    const probeLimit = Math.min(12, numPages);
    const probedTexts: Array<{ page_number: number; text: string }> = [];
    let totalProbeChars = 0;

    for (let p = 1; p <= probeLimit; p += 1) {
      const txt = await extractPageNormalizedText(pdfDoc, p);
      totalProbeChars += txt.length;
      probedTexts.push({ page_number: p, text: txt });
    }

    try {
      if (totalProbeChars >= 100) {
        onStatus?.('Đang đọc Mục lục và đối chiếu bù lệch trang thực tế...');
        const outlineItems = await extractOutlineItems(pdfDoc);
        const tocPages = probedTexts.slice(0, Math.min(10, numPages));

        const samplePages: Array<{ page_number: number; text: string }> = [];
        const sampleEnd = Math.min(30, numPages);
        for (let p = 11; p <= sampleEnd; p += 1) {
          const cachedProbe = probedTexts.find((item) => item.page_number === p);
          const txt = cachedProbe ? cachedProbe.text : await extractPageNormalizedText(pdfDoc, p);
          samplePages.push({ page_number: p, text: txt });
        }

        parsedIndex = await apiPost<TextbookIndex>('/api/textbook/parse-toc', {
          file_name: fileName,
          num_pages: numPages,
          outline_items: outlineItems,
          toc_pages: tocPages,
          sample_content_pages: samplePages,
        });
        parsedIndex.is_scanned = false;
      } else {
        const visionLimit = Math.min(8, numPages);
        onStatus?.(`Phát hiện PDF bản scan — đang gửi ${visionLimit} trang đầu tới Gemini Vision...`);
        const pageImages: Array<{ page_number: number; image_base64: string }> = [];
        for (let p = 1; p <= visionLimit; p += 1) {
          const img = await renderPageToJpegBase64(pdfDoc, p, 1200, 0.82);
          if (img) pageImages.push({ page_number: p, image_base64: img });
        }

        parsedIndex = await apiPost<TextbookIndex>('/api/textbook/parse-toc-vision', {
          file_name: fileName,
          num_pages: numPages,
          page_images: pageImages,
        });
        parsedIndex.is_scanned = true;
      }
    } catch {
      parsedIndex = null;
    }
  }

  // Fallback or primary client-side indexing scanning 100% of 1..numPages
  if (!parsedIndex || !Array.isArray(parsedIndex.chapters) || parsedIndex.chapters.length === 0) {
    parsedIndex = await indexPdfDocumentClientSide({
      pdfDoc,
      fileName,
      subjectHint,
      onStatus,
    });
  }

  if (subjectHint && (!parsedIndex.subject || parsedIndex.subject === 'SGK PDF')) {
    parsedIndex.subject = subjectHint;
  }
  parsedIndex.file_hash = sha256;
  parsedIndex.num_pages = numPages;

  // Save to IndexedDB and Supabase cache
  await saveCachedTextbookIndex(sha256, parsedIndex);
  if (supabase && userId) {
    const totalLessons = parsedIndex.chapters.reduce((sum, ch) => sum + ch.lessons.length, 0);
    const updatePayload = {
      toc_json: parsedIndex,
      file_hash: sha256,
      file_sha256: sha256,
      page_count: numPages,
      page_offset: parsedIndex.page_offset || 0,
      total_chapters: parsedIndex.chapters.length,
      total_lessons: totalLessons,
      index_status: 'done',
    };
    const query = supabase.from('textbooks').update(updatePayload).eq('user_id', userId);
    if (textbookId) {
      await query.eq('id', textbookId);
    } else {
      await query.eq('title', fileName);
    }
  }

  return { index: parsedIndex, fromCache: false, sha256 };
}

/**
 * Extract normalized text or JPEG page snapshots from [pdfPageStart .. pdfPageEnd],
 * strictly capped at MAX_CONTEXT_PAGES_PER_JUMP (8 pages) for speed and token safety.
 */
export async function extractPagesContext(
  pdfDoc: PDFDocumentProxy,
  pdfPageStart: number,
  pdfPageEnd: number,
  isScannedPdf: boolean
): Promise<{ text: string; images: string[] }> {
  const numPages = pdfDoc.numPages;
  const start = Math.max(1, Math.min(numPages, pdfPageStart));
  const end = Math.min(numPages, Math.max(start, pdfPageEnd), start + MAX_CONTEXT_PAGES_PER_JUMP - 1);

  const texts: string[] = [];
  const images: string[] = [];

  for (let p = start; p <= end; p += 1) {
    const txt = await extractPageNormalizedText(pdfDoc, p);
    if (txt.length >= 20 && !isScannedPdf) {
      texts.push(`[Trang PDF ${p}]\n${txt}`);
    } else {
      const img = await renderPageToJpegBase64(pdfDoc, p, 1000, 0.8);
      if (img) images.push(img);
    }
  }

  return {
    text: texts.join('\n\n'),
    images,
  };
}
