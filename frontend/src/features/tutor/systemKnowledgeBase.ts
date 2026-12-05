import type {
  ActiveStudyContext,
  CleanLessonRecord,
  StudySnippet,
  TextbookIndex,
} from '../../types';
import type { ApiSnippetPayload } from '../textbook/StudySourceSelector';
import { buildCleanLessonTheorySnippets } from '../textbook/textbookCleanerEngine';

const STOP_WORDS = new Set([
  '10',
  '11',
  '12',
  'la',
  'gi',
  'nao',
  'the',
  'sao',
  'hay',
  'cho',
  'toi',
  'minh',
  'ban',
  'em',
  'thay',
  'co',
  'gia',
  'su',
  'ai',
  'hoi',
  'giai',
  'thich',
  'tom',
  'tat',
  'noi',
  've',
  'cua',
  'trong',
  'ngoai',
  'nhung',
  'cac',
  'mot',
  'hai',
  'ba',
  'bai',
  'chuong',
  'muc',
  'phan',
  'doan',
  'trang',
  'sgk',
  'sach',
  'giao',
  'khoa',
  'mon',
  'hoc',
  'hoc',
  'va',
  'voi',
  'khi',
  'nhu',
  'duoc',
  'khong',
  'co',
  'tai',
  'sao',
  'day',
  'nay',
  'do',
  'kia',
  'giup',
  'nhe',
  'nha',
  'a',
  'o',
  'de',
  'on',
  'tap',
  'biet',
  'hieu',
  'xem',
  'them',
  'bot',
  'len',
  'xuong',
  'chao',
  'hello',
  'hi',
]);

function stripDiacritics(input: string): string {
  return (input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
}

function tokenizeQuery(text: string): string[] {
  const plain = stripDiacritics(text);
  const rawTokens = plain.split(/[^a-z0-9']+/).filter(Boolean);
  return Array.from(
    new Set(rawTokens.filter((tok) => tok.length >= 2 && !STOP_WORDS.has(tok)))
  );
}

interface CandidateEntry {
  snippet: ApiSnippetPayload;
  searchablePlain: string;
  titlePlain: string;
  subjectPlain: string;
  baseBoost: number;
}

export function buildSystemCatalogSummary(params: {
  textbookIndex?: TextbookIndex | null;
  activePdfFileName?: string;
  cleanLessons?: CleanLessonRecord[];
}): string {
  const lines: string[] = [];

  if (params.activePdfFileName && params.textbookIndex?.chapters?.length) {
    const pdfLessons: string[] = [];
    params.textbookIndex.chapters.forEach((ch) => {
      ch.lessons.forEach((ls) => {
        pdfLessons.push(ls.title);
      });
    });
    lines.push(
      `- PDF người dùng đã tải (${params.activePdfFileName} — ${params.textbookIndex.subject || 'SGK PDF'}): ${pdfLessons.slice(0, 25).join(' | ')}`
    );
  }

  const doneLessons = (params.cleanLessons || []).filter((l) => l.status === 'done');
  if (doneLessons.length > 0) {
    lines.push(
      `- Sổ tay đã tách sạch (${doneLessons.length} bài): ${doneLessons
        .slice(0, 20)
        .map((l) => l.lesson_title)
        .join(' | ')}`
    );
  }

  return lines.join('\n');
}

export function retrieveSystemKnowledgeForQuery(params: {
  query: string;
  cart: StudySnippet[];
  activeStudyContext: ActiveStudyContext | null;
  cleanLessons: CleanLessonRecord[];
  cleanSubject?: string;
  textbookIndex?: TextbookIndex | null;
  activePdfFileName?: string;
  hasAttachedImage?: boolean;
}): {
  matchedSnippets: ApiSnippetPayload[];
  detectedSubject: string;
  hasDirectMatch: boolean;
  systemCatalog: string;
} {
  const systemCatalog = buildSystemCatalogSummary({
    textbookIndex: params.textbookIndex,
    activePdfFileName: params.activePdfFileName,
    cleanLessons: params.cleanLessons,
  });

  const qPlain = stripDiacritics(params.query || '');
  const tokens = tokenizeQuery(params.query || '');
  const candidates: CandidateEntry[] = [];

  // 1. Clean Notebook lessons (already filtered theory + formulas)
  params.cleanLessons
    .filter((ls) => ls.status === 'done')
    .forEach((ls) => {
      const subj = params.cleanSubject || params.textbookIndex?.subject || 'SGK PDF';
      const snips = buildCleanLessonTheorySnippets(ls, subj);
      snips.forEach((s) => {
        candidates.push({
          snippet: {
            id: s.id,
            source_type: s.sourceType,
            subject: s.subject,
            chapter: s.chapter,
            lesson: s.lesson,
            page_number: s.pageNumber,
            text: s.text,
            label: s.label,
          },
          searchablePlain: stripDiacritics(`${s.subject} ${s.chapter} ${s.lesson} ${s.text}`),
          titlePlain: stripDiacritics(`${s.subject} ${s.chapter} ${s.lesson}`),
          subjectPlain: stripDiacritics(s.subject),
          baseBoost: 4,
        });
      });
    });

  // 2. Active study context (currently open PDF/sample page)
  if (
    params.activeStudyContext &&
    (params.activeStudyContext.extractedText.trim() ||
      params.activeStudyContext.pageImages.length > 0)
  ) {
    const ctx = params.activeStudyContext;
    if (ctx.extractedText.trim()) {
      candidates.push({
        snippet: {
          id: `ctx_${ctx.revision}`,
          source_type: ctx.sourceKind === 'pdf' ? 'pdf_text' : 'toc',
          subject: ctx.subject,
          chapter: ctx.chapterTitle,
          lesson: ctx.lessonTitle || ctx.sectionTitle,
          page_number: ctx.pdfPageStart,
          text: ctx.extractedText,
          label: ctx.sectionTitle,
        },
        searchablePlain: stripDiacritics(
          `${ctx.subject} ${ctx.chapterTitle} ${ctx.lessonTitle} ${ctx.sectionTitle} ${ctx.extractedText}`
        ),
        titlePlain: stripDiacritics(`${ctx.subject} ${ctx.lessonTitle} ${ctx.sectionTitle}`),
        subjectPlain: stripDiacritics(ctx.subject),
        baseBoost: 3,
      });
    }
    ctx.pageImages.slice(0, 3).forEach((img, idx) => {
      candidates.push({
        snippet: {
          id: `ctx_img_${ctx.revision}_${idx}`,
          source_type: 'pdf_crop',
          subject: ctx.subject,
          chapter: ctx.chapterTitle,
          lesson: ctx.lessonTitle || ctx.sectionTitle,
          page_number: ctx.pdfPageStart + idx,
          text: `Trang PDF ${ctx.pdfPageStart + idx} — ${ctx.sectionTitle}`,
          image_base64: img,
          label: `${ctx.sectionTitle} (Tr.${ctx.printedPageStart + idx})`,
        },
        searchablePlain: stripDiacritics(`${ctx.subject} ${ctx.lessonTitle} ${ctx.sectionTitle}`),
        titlePlain: stripDiacritics(`${ctx.subject} ${ctx.sectionTitle}`),
        subjectPlain: stripDiacritics(ctx.subject),
        baseBoost: 2,
      });
    });
  }

  // 3. Knowledge Cart items
  params.cart.forEach((s) => {
    candidates.push({
      snippet: {
        id: s.id,
        source_type: s.sourceType,
        subject: s.subject,
        chapter: s.chapter,
        lesson: s.lesson,
        page_number: s.pageNumber,
        text: s.text,
        image_base64: s.imageBase64,
        label: s.label,
      },
      searchablePlain: stripDiacritics(`${s.subject} ${s.chapter} ${s.lesson} ${s.label} ${s.text}`),
      titlePlain: stripDiacritics(`${s.subject} ${s.lesson} ${s.label}`),
      subjectPlain: stripDiacritics(s.subject),
      baseBoost: 2,
    });
  });

  // Deictic references to currently active book/cart
  const refersToCurrentContext = /(bai nay|doan nay|trang nay|phan nay|o tren|cau nay)/.test(
    qPlain
  );

  if (refersToCurrentContext && (params.activeStudyContext || params.cart.length > 0)) {
    const activeEntries = candidates.filter((c) => c.baseBoost >= 2).slice(0, 4);
    if (activeEntries.length > 0) {
      return {
        matchedSnippets: activeEntries.map((e) => e.snippet),
        detectedSubject: activeEntries[0].snippet.subject || 'Đa môn SGK',
        hasDirectMatch: true,
        systemCatalog,
      };
    }
  }

  if (tokens.length === 0) {
    const fallback = candidates.filter((c) => c.baseBoost >= 2).slice(0, 3);
    const mentionsEnglish = /\b(english|tieng anh)\b/.test(qPlain);
    return {
      matchedSnippets: fallback.map((e) => e.snippet),
      detectedSubject: mentionsEnglish
        ? 'Tiếng Anh 12'
        : fallback[0]?.snippet.subject || 'Đa môn SGK',
      hasDirectMatch: fallback.length > 0,
      systemCatalog,
    };
  }

  const scored = candidates
    .map((entry) => {
      let score = 0;
      let matchedTokenCount = 0;

      tokens.forEach((tok) => {
        if (entry.subjectPlain.includes(tok)) {
          score += 6;
          matchedTokenCount += 1;
        } else if (entry.titlePlain.includes(tok)) {
          score += 5;
          matchedTokenCount += 1;
        } else if (entry.searchablePlain.includes(tok)) {
          score += 2;
          matchedTokenCount += 1;
        }
      });

      if (matchedTokenCount === 0) return { entry, score: 0, matchedTokenCount: 0 };

      // Reward coverage ratio so short specific queries don't match by accident
      const coverage = matchedTokenCount / tokens.length;
      if (tokens.length >= 3 && matchedTokenCount === 1 && score < 6) {
        return { entry, score: 0, matchedTokenCount };
      }

      return {
        entry,
        score: score + coverage * 4 + entry.baseBoost * 0.25,
        matchedTokenCount,
      };
    })
    .filter((item) => item.score >= 4)
    .sort((a, b) => b.score - a.score);

  const uniqueSnippets: ApiSnippetPayload[] = [];
  const seenKeys = new Set<string>();
  for (const item of scored) {
    const dedupeKey = `${item.entry.snippet.subject}::${item.entry.snippet.label}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);
    uniqueSnippets.push(item.entry.snippet);
    if (uniqueSnippets.length >= 4) break;
  }

  const mentionsEnglish = /\b(english|tieng anh)\b/.test(qPlain);
  const detectedSubject =
    uniqueSnippets[0]?.subject ||
    (mentionsEnglish ? 'Tiếng Anh 12' : 'Đa môn SGK');

  return {
    matchedSnippets: uniqueSnippets,
    detectedSubject,
    hasDirectMatch: uniqueSnippets.length > 0,
    systemCatalog,
  };
}
