export interface TocSection {
  id: string;
  title: string;
  pageNumber: number;
  content: string;
}

export interface TocLesson {
  id: string;
  title: string;
  sections: TocSection[];
}

export interface TocChapter {
  id: string;
  title: string;
  lessons: TocLesson[];
}

export interface TocBook {
  id: string;
  subject: string;
  series: string;
  chapters: TocChapter[];
}

export const SAMPLE_TOC_BOOKS: TocBook[] = [];

export function findSampleBookBySeries(_selectedSubjectSeries: string): TocBook | null {
  return null;
}

export interface FlatSampleSection {
  id: string;
  title: string;
  chapter: string;
  lesson: string;
  pageNumber: number;
  content: string;
}

export function flattenBookSections(book: TocBook | null): FlatSampleSection[] {
  if (!book) return [];
  const list: FlatSampleSection[] = [];
  for (const ch of book.chapters) {
    for (const ls of ch.lessons) {
      for (const sec of ls.sections) {
        list.push({
          id: sec.id,
          title: sec.title,
          chapter: ch.title,
          lesson: ls.title,
          pageNumber: sec.pageNumber,
          content: sec.content,
        });
      }
    }
  }
  return list;
}
