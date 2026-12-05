import { getLocalDateString, safeDivide } from '../../lib/dateUtils';
import type {
  EssayGradeResult,
  EssayUserAnswer,
  ExamQuestion,
  ExamSubmissionResult,
  GeneratedExam,
  QuestionGradeResult,
  UserAnswerValue,
} from '../../types';

/**
 * Integer centipoint helpers (multiply by 100 and round) so floating point drift like 0.1 + 0.2 = 0.30000000000000004 NEVER happens.
 */
export function toCentipoints(val: number): number {
  return Math.round((Number(val) || 0) * 100);
}

export function fromCentipoints(x100: number): number {
  return Math.round(x100) / 100;
}

export function formatScore2(val: number): string {
  return fromCentipoints(toCentipoints(val)).toFixed(2);
}

/**
 * Validate Part III OMR short answer: <= 4 characters, digits, optional '-' and decimal ','.
 */
export function validateShortAnswerChars(raw: string): { valid: boolean; normalized: string } {
  const s = (raw || '').trim().replace(/\s+/g, '').replace(/\./g, ',');
  if (!s) return { valid: false, normalized: '' };
  const valid = s.length <= 4 && /^-?\d+(?:,\d+)?$/.test(s);
  return { valid, normalized: s };
}

/**
 * Normalize short answer text: trim, NFC, lowercase, replace decimal comma ',' with '.'.
 */
export function normalizeShortAnswer(raw: string): string {
  return (raw || '')
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/,/g, '.')
    .replace(/\s+/g, ' ');
}

/**
 * Parse numeric value from plain decimal or simple fraction like "7/2" or "-3/4".
 */
export function parseNumericCandidate(normalized: string): number | null {
  if (!normalized) return null;
  const cleaned = normalized.replace(/\s+/g, '');
  const fractionMatch = cleaned.match(/^([+-]?\d+(?:\.\d+)?)\/([+-]?\d+(?:\.\d+)?)$/);
  if (fractionMatch) {
    const num = Number(fractionMatch[1]);
    const den = Number(fractionMatch[2]);
    if (Number.isFinite(num) && Number.isFinite(den) && den !== 0) {
      return num / den;
    }
    return null;
  }
  if (/^[+-]?\d+(?:\.\d+)?$/.test(cleaned)) {
    const val = Number(cleaned);
    return Number.isFinite(val) ? val : null;
  }
  return null;
}

/**
 * Progressive True/False scoring in integer centipoints relative to 1.00 question max (100):
 * 1 correct -> 10% | 2 correct -> 25% | 3 correct -> 50% | 4 correct -> 100%
 */
export function scoreTrueFalseCentipoints(correctStatements: number, maxX100 = 100): number {
  let pct = 0;
  switch (correctStatements) {
    case 1:
      pct = 10;
      break;
    case 2:
      pct = 25;
      break;
    case 3:
      pct = 50;
      break;
    case 4:
      pct = 100;
      break;
    default:
      pct = 0;
  }
  return Math.round((maxX100 * pct) / 100);
}

/**
 * Backward-compatible float helper for True/False progressive scoring.
 */
export function scoreTrueFalseCount(correctStatements: number): number {
  return fromCentipoints(scoreTrueFalseCentipoints(correctStatements, 100));
}

export function gradeQuestion(
  question: ExamQuestion,
  answer: UserAnswerValue | undefined,
  essayGrade?: EssayGradeResult
): QuestionGradeResult {
  const maxX100 =
    typeof question.points_x100 === 'number' && question.points_x100 > 0
      ? Math.round(question.points_x100)
      : typeof question.points === 'number' && question.points > 0
        ? toCentipoints(question.points)
        : 100;
  const maxScore = fromCentipoints(maxX100);

  if (question.question_type === 'essay') {
    const essayAns =
      answer && typeof answer === 'object' && 'text' in answer
        ? (answer as EssayUserAnswer)
        : { text: typeof answer === 'string' ? answer : '', images: [] };

    const earnedX100 = essayGrade
      ? Math.max(0, Math.min(maxX100, toCentipoints(essayGrade.earned_points)))
      : 0;
    const earnedScore = fromCentipoints(earnedX100);
    const hasSubmission =
      Boolean(essayAns.text.trim()) || (essayAns.images && essayAns.images.length > 0);

    return {
      questionId: question.id,
      earnedScore,
      maxScore,
      earnedX100,
      maxX100,
      isFullyCorrect: earnedX100 >= maxX100,
      userAnswerDisplay: hasSubmission
        ? `${essayAns.text.trim().slice(0, 120)}${
            essayAns.images?.length ? ` (+${essayAns.images.length} ảnh bài viết tay)` : ''
          }`
        : 'Chưa trả lời',
      correctAnswerDisplay:
        question.sample_solution ||
        question.rubric?.map((r) => `B${r.step_index} (${r.points}đ): ${r.description}`).join(' | ') ||
        'Xem hướng dẫn chấm từng bước bên dưới',
      detailNote: essayGrade
        ? `Chấm tự luận Rubric: ${formatScore2(earnedScore)}/${formatScore2(maxScore)} điểm`
        : 'Chưa chấm tự luận',
      essayFeedback: essayGrade,
    };
  }

  if (question.question_type === 'mcq') {
    const options = question.options || [];
    const correctIdx = question.correct_option_index ?? 0;
    const selectedIdx = typeof answer === 'number' ? answer : -1;
    const isCorrect = selectedIdx === correctIdx;
    const earnedX100 = isCorrect ? maxX100 : 0;
    const letters = ['A', 'B', 'C', 'D'];
    return {
      questionId: question.id,
      earnedScore: fromCentipoints(earnedX100),
      maxScore,
      earnedX100,
      maxX100,
      isFullyCorrect: isCorrect,
      userAnswerDisplay:
        selectedIdx >= 0 && options[selectedIdx]
          ? `${letters[selectedIdx] || ''}. ${options[selectedIdx]}`
          : 'Chưa trả lời',
      correctAnswerDisplay: options[correctIdx]
        ? `${letters[correctIdx] || ''}. ${options[correctIdx]}`
        : `Đáp án ${letters[correctIdx] || 'A'}`,
      detailNote: isCorrect ? 'Chính xác' : 'Chọn chưa đúng phương án',
    };
  }

  if (question.question_type === 'true_false') {
    const statements = question.statements || [];
    const userMap =
      answer && typeof answer === 'object' && !('text' in answer)
        ? (answer as Record<'a' | 'b' | 'c' | 'd', boolean | null>)
        : { a: null, b: null, c: null, d: null };

    let matched = 0;
    const userParts: string[] = [];
    const correctParts: string[] = [];

    for (const stmt of statements) {
      const userChoice = userMap[stmt.key];
      if (userChoice === stmt.is_true) {
        matched += 1;
      }
      userParts.push(
        `${stmt.key}: ${userChoice === true ? 'Đ' : userChoice === false ? 'S' : '?'}`
      );
      correctParts.push(`${stmt.key}: ${stmt.is_true ? 'Đ' : 'S'}`);
    }

    const earnedX100 = scoreTrueFalseCentipoints(matched, maxX100);
    return {
      questionId: question.id,
      earnedScore: fromCentipoints(earnedX100),
      maxScore,
      earnedX100,
      maxX100,
      isFullyCorrect: matched === statements.length && statements.length > 0,
      userAnswerDisplay: userParts.join(' | ') || 'Chưa trả lời',
      correctAnswerDisplay: correctParts.join(' | '),
      detailNote: `Đúng ${matched}/${statements.length} ý (${formatScore2(fromCentipoints(earnedX100))}/${formatScore2(maxScore)}đ)`,
    };
  }

  // Short answer
  const userRaw = typeof answer === 'string' ? answer : '';
  const normUser = normalizeShortAnswer(userRaw);
  const canonical = question.short_answer || '';
  const candidates = [canonical, ...(question.acceptable_answers || [])].filter(Boolean);
  const tolerance = question.numeric_tolerance ?? 0.01;

  let isCorrect = false;
  if (normUser) {
    const userNum = parseNumericCandidate(normUser);
    for (const cand of candidates) {
      const normCand = normalizeShortAnswer(cand);
      if (normUser === normCand) {
        isCorrect = true;
        break;
      }
      if (userNum !== null) {
        const candNum = parseNumericCandidate(normCand);
        if (candNum !== null && Math.abs(userNum - candNum) <= tolerance) {
          isCorrect = true;
          break;
        }
      }
    }
  }

  const earnedX100 = isCorrect ? maxX100 : 0;
  return {
    questionId: question.id,
    earnedScore: fromCentipoints(earnedX100),
    maxScore,
    earnedX100,
    maxX100,
    isFullyCorrect: isCorrect,
    userAnswerDisplay: userRaw.trim() || 'Chưa trả lời',
    correctAnswerDisplay: canonical,
    detailNote: isCorrect ? 'Chính xác' : 'Chưa khớp đáp án chuẩn',
  };
}

export function gradeExam(
  exam: GeneratedExam,
  answers: Record<string, UserAnswerValue>,
  startedAt: number | null,
  options?: {
    essayGradesByQuestionId?: Record<string, EssayGradeResult>;
    selectedTinHocTrack?: 'cs' | 'ict' | null;
  }
): ExamSubmissionResult {
  const questionResults: Record<string, QuestionGradeResult> = {};
  let totalX100 = 0;
  let maxX100 = 0;
  let correctCount = 0;
  let scoredQuestionsCount = 0;

  const track = options?.selectedTinHocTrack || 'cs';

  for (const q of exam.questions) {
    // Tin học QĐ 764 track lock: only score 'common' + chosen elective track ('cs' OR 'ict')
    if (
      exam.requiresTrackSelection &&
      q.part === 'part_ii' &&
      (q.track === 'cs' || q.track === 'ict') &&
      q.track !== track
    ) {
      continue;
    }

    scoredQuestionsCount += 1;
    const essayGrade = options?.essayGradesByQuestionId?.[q.id];
    const res = gradeQuestion(q, answers[q.id], essayGrade);
    questionResults[q.id] = res;
    totalX100 += res.earnedX100 ?? toCentipoints(res.earnedScore);
    maxX100 += res.maxX100 ?? toCentipoints(res.maxScore);
    if (res.isFullyCorrect) correctCount += 1;
  }

  const totalScore = fromCentipoints(totalX100);
  const maxScore = fromCentipoints(maxX100);
  const percentage = Math.round(safeDivide(totalX100, maxX100, 0) * 1000) / 10;
  const durationSeconds = startedAt ? Math.max(1, Math.round((Date.now() - startedAt) / 1000)) : 0;
  const completedAt = new Date().toISOString();

  return {
    attemptId: `att_${Date.now()}`,
    examTitle: exam.title,
    subject: exam.subject,
    chapter: exam.chapter,
    totalScore,
    maxScore,
    percentage,
    correctCount,
    totalQuestions: scoredQuestionsCount,
    durationSeconds,
    completedAt: completedAt || getLocalDateString(),
    questionResults,
  };
}
