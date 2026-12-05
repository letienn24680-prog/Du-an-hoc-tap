import matricesJson from '../../../../exam_matrices_2026.json';
import type {
  CleanLessonRecord,
  ExamMode,
  ExamStandardVariant,
  SubjectCode,
} from '../../types';

export interface SubjectMatrixMeta {
  code: SubjectCode;
  label: string;
  aliases: string[];
  supports_short_answer: boolean;
  supports_true_false: boolean;
  essay_only: boolean;
}

export interface PartSpecConfig {
  count: number;
  scored_count: number;
  points_each_x100: number;
  total_x100: number;
  forbidden?: boolean;
  items_x100?: number[];
  item_labels?: string[];
  tracks?: { common: number; cs: number; ict: number };
  english_sections?: Array<{ name: string; count: number }>;
}

export interface MatrixSpec {
  subjectCode: SubjectCode;
  subjectLabel: string;
  standardKey: ExamStandardVariant;
  standardLabel: string;
  durationMinutes: number;
  allowedDurations?: number[];
  essayOnly: boolean;
  requireOutsideSgkPassage: boolean;
  requiresTrackSelection: boolean;
  totalGeneratedQuestions: number;
  totalScoredQuestions: number;
  totalPointsX100: number;
  parts: {
    part_i: PartSpecConfig;
    part_ii: PartSpecConfig;
    part_iii: PartSpecConfig;
    part_iv: PartSpecConfig;
  };
}

export const ALL_12_SUBJECTS: SubjectMatrixMeta[] =
  matricesJson.subjects as SubjectMatrixMeta[];

export const EXAM_MODE_OPTIONS: Array<{
  id: ExamMode;
  label: string;
  usesFormalMatrix: boolean;
}> = matricesJson.exam_modes.map((m) => ({
  id: m.id as ExamMode,
  label: m.label,
  usesFormalMatrix: m.uses_formal_matrix,
}));

export function resolveSubjectCode(subjectOrCode?: string | null): SubjectCode {
  const raw = (subjectOrCode || '').normalize('NFC').trim().toLowerCase();
  for (const subj of ALL_12_SUBJECTS) {
    if (raw === subj.code) return subj.code;
  }
  let best: SubjectCode = 'toan';
  let bestLen = -1;
  for (const subj of ALL_12_SUBJECTS) {
    for (const alias of subj.aliases) {
      const norm = alias.normalize('NFC').toLowerCase();
      if (norm && raw.includes(norm) && norm.length > bestLen) {
        best = subj.code;
        bestLen = norm.length;
      }
    }
  }
  return best;
}

export function getSubjectMeta(code: SubjectCode): SubjectMatrixMeta {
  return ALL_12_SUBJECTS.find((s) => s.code === code) || ALL_12_SUBJECTS[0];
}

export function getMatrixSpec(
  subjectCode: SubjectCode,
  examMode: ExamMode,
  requestedVariant: ExamStandardVariant
): MatrixSpec {
  const stdKey: ExamStandardVariant =
    examMode === 'thi_thu_thpt_2026' ? 'qd_764' : requestedVariant;
  const stdBlock = matricesJson.standards[stdKey];
  const raw = stdBlock.matrices[subjectCode] as {
    duration_minutes: number;
    allowed_durations?: number[];
    essay_only: boolean;
    require_outside_sgk_passage: boolean;
    requires_track_selection: boolean;
    total_generated_questions: number;
    total_scored_questions: number;
    total_points_x100: number;
    parts: {
      part_i: PartSpecConfig;
      part_ii: PartSpecConfig;
      part_iii: PartSpecConfig;
      part_iv: PartSpecConfig;
    };
  };

  return {
    subjectCode,
    subjectLabel: getSubjectMeta(subjectCode).label,
    standardKey: stdKey,
    standardLabel: stdBlock.label,
    durationMinutes: raw.duration_minutes,
    allowedDurations: raw.allowed_durations,
    essayOnly: raw.essay_only,
    requireOutsideSgkPassage: raw.require_outside_sgk_passage,
    requiresTrackSelection: raw.requires_track_selection,
    totalGeneratedQuestions: raw.total_generated_questions,
    totalScoredQuestions: raw.total_scored_questions,
    totalPointsX100: raw.total_points_x100,
    parts: raw.parts,
  };
}

export interface SelectableLessonItem {
  id: string;
  label: string;
  chapterIndex: number;
  lessonIndex: number;
  semester: 1 | 2;
  weightPercent?: number;
}

/**
 * Suggest lessons automatically from cleaned/indexed textbook lessons for each semester mode:
 * - giua_ki_1: first half of semester 1
 * - cuoi_ki_1: full semester 1 (30% first half + 70% second half)
 * - giua_ki_2: first half of semester 2
 * - cuoi_ki_2: full semester 2 (30% first half + 70% second half)
 * - thi_thu_thpt_2026: all lessons
 */
export function autoSelectLessonsForMode(
  lessons: CleanLessonRecord[],
  mode: ExamMode
): { selectedIds: string[]; items: SelectableLessonItem[] } {
  const ordered = [...lessons].sort((a, b) =>
    a.chapter_index !== b.chapter_index
      ? a.chapter_index - b.chapter_index
      : a.lesson_index - b.lesson_index
  );
  const total = ordered.length;
  if (total === 0) return { selectedIds: [], items: [] };

  const sem1End = Math.max(1, Math.ceil(total * 0.5));
  const sem1FirstHalfEnd = Math.max(1, Math.ceil(sem1End * 0.5));
  const sem2FirstHalfEnd = Math.min(
    total,
    sem1End + Math.max(1, Math.ceil((total - sem1End) * 0.5))
  );

  const items: SelectableLessonItem[] = ordered.map((ls, idx) => ({
    id: ls.id,
    label: `Ch.${ls.chapter_index} Bài ${ls.lesson_index}: ${ls.lesson_title}`,
    chapterIndex: ls.chapter_index,
    lessonIndex: ls.lesson_index,
    semester: idx < sem1End ? 1 : 2,
  }));

  let selectedIds: string[] = [];
  if (mode === 'giua_ki_1') {
    selectedIds = items.slice(0, sem1FirstHalfEnd).map((x) => x.id);
  } else if (mode === 'cuoi_ki_1') {
    const picked = items.slice(0, sem1End);
    picked.forEach((it, idx) => {
      it.weightPercent = idx < sem1FirstHalfEnd ? 30 : 70;
    });
    selectedIds = picked.map((x) => x.id);
  } else if (mode === 'giua_ki_2') {
    selectedIds = items.slice(sem1End, sem2FirstHalfEnd).map((x) => x.id);
    if (selectedIds.length === 0) selectedIds = items.slice(Math.max(0, total - 1)).map((x) => x.id);
  } else if (mode === 'cuoi_ki_2') {
    const picked = items.slice(sem1End);
    if (picked.length === 0) {
      selectedIds = items.map((x) => x.id);
    } else {
      picked.forEach((it, idx) => {
        it.weightPercent = sem1End + idx < sem2FirstHalfEnd ? 30 : 70;
      });
      selectedIds = picked.map((x) => x.id);
    }
  } else {
    selectedIds = items.map((x) => x.id);
  }

  return { selectedIds, items };
}

export interface MatrixPreviewRow {
  topic: string;
  pi_nb: number;
  pi_th: number;
  pi_vd: number;
  pii_nb: number;
  pii_th: number;
  pii_vd: number;
  piii_nb: number;
  piii_th: number;
  piii_vd: number;
  piv_nb: number;
  piv_th: number;
  piv_vd: number;
  totalPointsX100: number;
}

function splitCountsAcrossRows(total: number, rowCount: number): number[] {
  const out = new Array<number>(rowCount).fill(0);
  for (let i = 0; i < total; i += 1) {
    out[i % rowCount] += 1;
  }
  return out;
}

function splitCognitive(count: number): [number, number, number] {
  if (count <= 0) return [0, 0, 0];
  const nb = Math.round(count * 0.4);
  const th = Math.round(count * 0.3);
  const vd = Math.max(0, count - nb - th);
  // Adjust if rounding pushed nb + th > count
  if (nb + th + vd !== count) {
    return [Math.max(0, count - th - vd), th, vd];
  }
  return [nb, th, vd];
}

/**
 * Build deterministic 2D Matrix Preview Table using exact integer centipoints so total == 1000 (10.00đ).
 */
export function buildMatrixPreviewRows(
  spec: MatrixSpec,
  selectedTopics: string[]
): { rows: MatrixPreviewRow[]; grandTotalX100: number } {
  const topics =
    selectedTopics.length > 0 ? selectedTopics : [`Toàn bộ kiến thức trọng tâm ${spec.subjectLabel}`];
  const rCount = topics.length;

  const piCounts = splitCountsAcrossRows(spec.parts.part_i.scored_count, rCount);
  const piiCounts = splitCountsAcrossRows(spec.parts.part_ii.scored_count, rCount);
  const piiiCounts = splitCountsAcrossRows(spec.parts.part_iii.scored_count, rCount);
  const pivCounts = splitCountsAcrossRows(spec.parts.part_iv.scored_count, rCount);

  // Distribute Part IV centipoints cleanly across rows according to items_x100 when variable (e.g. 4.0đ + 6.0đ)
  const pivRowPoints = new Array<number>(rCount).fill(0);
  const pivTotalCount = spec.parts.part_iv.scored_count;
  const pivItems = spec.parts.part_iv.items_x100;
  for (let i = 0; i < pivTotalCount; i += 1) {
    const pts =
      pivItems && i < pivItems.length ? pivItems[i] : spec.parts.part_iv.points_each_x100;
    pivRowPoints[i % rCount] += pts;
  }

  const rows: MatrixPreviewRow[] = topics.map((topic, idx) => {
    const [pi_nb, pi_th, pi_vd] = splitCognitive(piCounts[idx]);
    const [pii_nb, pii_th, pii_vd] = splitCognitive(piiCounts[idx]);
    const [piii_nb, piii_th, piii_vd] = splitCognitive(piiiCounts[idx]);
    const [piv_nb, piv_th, piv_vd] = splitCognitive(pivCounts[idx]);

    const rowX100 =
      piCounts[idx] * spec.parts.part_i.points_each_x100 +
      piiCounts[idx] * spec.parts.part_ii.points_each_x100 +
      piiiCounts[idx] * spec.parts.part_iii.points_each_x100 +
      pivRowPoints[idx];

    return {
      topic,
      pi_nb,
      pi_th,
      pi_vd,
      pii_nb,
      pii_th,
      pii_vd,
      piii_nb,
      piii_th,
      piii_vd,
      piv_nb,
      piv_th,
      piv_vd,
      totalPointsX100: rowX100,
    };
  });

  const grandTotalX100 = rows.reduce((sum, r) => sum + r.totalPointsX100, 0);
  return { rows, grandTotalX100 };
}
