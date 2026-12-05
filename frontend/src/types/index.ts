export type WorkspaceTab = 'tutor' | 'resume' | 'textbook' | 'exam' | 'studio' | 'dashboard';

export type CheckpointItemType =
  | 'textbook_pdf'
  | 'clean_notebook'
  | 'quiz_attempt'
  | 'study_guide'
  | 'voice_session'
  | 'flashcard_deck'
  | 'feynman_session';

export type CheckpointStatus = 'in_progress' | 'completed';
export type ExamTimerMode = 'flexible' | 'strict';

export interface LearningCheckpoint {
  id: string;
  user_id: string;
  item_type: CheckpointItemType;
  item_id: string;
  title: string;
  subtitle: string;
  progress_percent: number;
  status: CheckpointStatus;
  checkpoint_data: Record<string, unknown>;
  version: number;
  updated_at: string;
}

export type SourceType = 'toc' | 'pdf_text' | 'pdf_crop' | 'paste_text' | 'paste_image';

export interface StudySnippet {
  id: string;
  sourceType: SourceType;
  subject: string;
  chapter: string;
  lesson: string;
  pageNumber?: number;
  text: string;
  imageBase64?: string;
  label: string;
  createdAt: number;
}

export type SubjectCode =
  | 'toan'
  | 'ngu_van'
  | 'vat_li'
  | 'hoa_hoc'
  | 'sinh_hoc'
  | 'dia_li'
  | 'lich_su'
  | 'gdkt_pl'
  | 'tin_hoc'
  | 'cong_nghe_cn'
  | 'cong_nghe_nn'
  | 'tieng_anh';

export type ExamMode =
  | 'on_nhanh'
  | 'giua_ki_1'
  | 'cuoi_ki_1'
  | 'giua_ki_2'
  | 'cuoi_ki_2'
  | 'thi_thu_thpt_2026';

export type ExamStandardVariant = 'cv_7991' | 'qd_764';
export type ExamPart = 'part_i' | 'part_ii' | 'part_iii' | 'part_iv';
export type TinHocTrack = 'common' | 'cs' | 'ict';

export type QuestionType = 'mcq' | 'true_false' | 'short_answer' | 'essay';
export type CognitiveLevel = 'nhan_biet' | 'thong_hieu' | 'van_dung' | 'van_dung_cao';
export type DifficultyPreset = 'balanced' | 'application_focus' | 'custom';

export interface EssayRubricStep {
  step_index: number;
  description: string;
  points: number;
}

export interface EssayStepFeedback {
  step_index: number;
  description: string;
  max_points: number;
  earned_points: number;
  status: 'full' | 'partial' | 'missing';
  comment: string;
}

export interface EssayGradeResult {
  question_id: string;
  earned_points: number;
  max_points: number;
  step_breakdown: EssayStepFeedback[];
  overall_feedback: string;
  improvement_tip: string;
}

export interface EssayUserAnswer {
  text: string;
  images: string[];
}

export interface ExamConfig {
  questionCount: number;
  questionTypes: QuestionType[];
  difficultyPreset: DifficultyPreset;
  cognitiveLevels: CognitiveLevel[];
  subject: string;
  subjectCode?: SubjectCode;
  chapter: string;
  examMode?: ExamMode;
  standardVariant?: ExamStandardVariant;
  selectedLessons?: string[];
  outlineRatio?: number;
  outlineText?: string;
  timedMode: boolean;
  timerMode?: ExamTimerMode;
  durationMinutes: number;
}

export interface TrueFalseStatement {
  key: 'a' | 'b' | 'c' | 'd';
  text: string;
  is_true: boolean;
}

export interface ExamQuestion {
  id: string;
  question_type: QuestionType;
  part?: ExamPart;
  cognitive_level: CognitiveLevel;
  prompt: string;
  options?: string[] | null;
  correct_option_index?: number | null;
  statements?: TrueFalseStatement[] | null;
  short_answer?: string | null;
  acceptable_answers?: string[] | null;
  numeric_tolerance?: number | null;
  points?: number | null;
  points_x100?: number | null;
  track?: TinHocTrack | null;
  english_section?: string | null;
  passage?: string | null;
  rubric?: EssayRubricStep[] | null;
  sample_solution?: string | null;
  explanation: string;
  sgk_quote: string;
  subject?: string | null;
  chapter?: string | null;
}

export interface GeneratedExam {
  id: string;
  title: string;
  subject: string;
  subjectCode?: SubjectCode;
  chapter: string;
  config: ExamConfig;
  questions: ExamQuestion[];
  totalPoints?: number;
  requiresTrackSelection?: boolean;
  matrixSummary?: {
    subject_code: string;
    subject_label: string;
    standard_key: string;
    standard_label: string;
    total_points: number;
  } | null;
  createdAt: number;
}

export type UserAnswerValue =
  | number // MCQ selected option index
  | Record<'a' | 'b' | 'c' | 'd', boolean | null> // True/False statements
  | string // Short answer
  | EssayUserAnswer; // Essay (text + handwritten images)

export interface QuestionGradeResult {
  questionId: string;
  earnedScore: number;
  maxScore: number;
  earnedX100?: number;
  maxX100?: number;
  isFullyCorrect: boolean;
  userAnswerDisplay: string;
  correctAnswerDisplay: string;
  detailNote: string;
  essayFeedback?: EssayGradeResult;
}

export interface ExamDraft {
  exam: GeneratedExam;
  answers: Record<string, UserAnswerValue>;
  flagged: string[];
  tinHocTrack?: 'cs' | 'ict' | null;
  endTimeTimestamp: number | null;
  startedAt: number;
}

export interface ExamSubmissionResult {
  attemptId: string;
  examTitle: string;
  subject: string;
  chapter: string;
  totalScore: number;
  maxScore: number;
  percentage: number;
  correctCount: number;
  totalQuestions: number;
  durationSeconds: number;
  completedAt: string;
  questionResults: Record<string, QuestionGradeResult>;
}

export interface QuestionTutorContext {
  prompt: string;
  user_answer?: string;
  correct_answer?: string;
  explanation?: string;
  sgk_quote?: string;
}

export interface TutorMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  speechText?: string;
  imageBase64?: string;
  createdAt: number;
}

export interface WhiteboardEntry {
  id: string;
  title: string;
  content: string;
  createdAt: number;
}

export interface FeynmanGap {
  point: string;
  correction: string;
  sgk_quote: string;
}

export interface FeynmanEvaluation {
  score: number;
  correct_points: string[];
  missing_or_wrong_points: FeynmanGap[];
  student_questions: string[];
}

export interface MindmapTreeNode {
  id: string;
  label: string;
  children: MindmapTreeNode[];
}

export interface FlashcardItem {
  id: string;
  front: string;
  back: string;
  example_or_formula?: string | null;
  sgk_ref?: string | null;
  rating?: 'forgot' | 'almost' | 'mastered';
}

export type MistakeReason = 'forgot_knowledge' | 'wrong_formula' | 'careless_reading' | 'other';

export interface MistakeItem {
  id: string;
  questionHash: string;
  sourceType: 'exam' | 'feynman';
  subject: string;
  chapter: string;
  lesson: string;
  questionData: ExamQuestion | { prompt: string; correction: string };
  userAnswerDisplay: string;
  correctAnswerDisplay: string;
  explanation: string;
  sgkQuote: string;
  mistakeReason: MistakeReason;
  wrongCount: number;
  easeFactor: number;
  intervalDays: number;
  repetitions: number;
  nextReviewAt: string; // YYYY-MM-DD local
  lastReviewedAt?: string;
  createdAt: string;
}

export interface AttemptSummary {
  id: string;
  examTitle: string;
  subject: string;
  chapter: string;
  score: number;
  maxScore: number;
  correctCount: number;
  totalQuestions: number;
  durationSeconds: number;
  completedAt: string; // ISO
  localDate: string; // YYYY-MM-DD
}

export interface AuthUserProfile {
  id: string;
  email: string;
  fullName: string;
}

export interface IndexedSection {
  id: string;
  title: string;
  chapter_title: string;
  lesson_title: string;
  printed_page_start: number;
  printed_page_end: number;
  pdf_page_start: number;
  pdf_page_end: number;
}

export interface IndexedLesson {
  id: string;
  title: string;
  sections: IndexedSection[];
}

export interface IndexedChapter {
  id: string;
  title: string;
  lessons: IndexedLesson[];
}

export interface TextbookIndex {
  book_title: string;
  subject: string;
  page_offset: number;
  page_offset_evidence: string;
  chapters: IndexedChapter[];
  file_hash?: string;
  num_pages?: number;
  is_scanned?: boolean;
}

export interface CompactTocEntry {
  id: string;
  title: string;
  chapter_title: string;
  lesson_title: string;
  printed_page_start: number;
  printed_page_end: number;
  pdf_page_start: number;
  pdf_page_end: number;
}

export interface AmbiguousSectionMatch {
  section_id: string;
  title: string;
  chapter_title: string;
  lesson_title: string;
  printed_page_start: number;
  printed_page_end: number;
  pdf_page_start: number;
  pdf_page_end: number;
}

export interface ActiveStudyContext {
  revision: number;
  sourceKind: 'pdf' | 'sample' | 'self_study';
  sectionId?: string;
  subject: string;
  chapterTitle: string;
  lessonTitle: string;
  sectionTitle: string;
  printedPageStart: number;
  printedPageEnd: number;
  pdfPageStart: number;
  pdfPageEnd: number;
  pageOffset: number;
  extractedText: string;
  pageImages: string[];
  triggeredBy: 'command' | 'toc' | 'tutor_tool' | 'self_study';
  tutorStyle?: TutorStudyStyle;
  formulaSummaryMarkdown?: string;
  selectedLabels?: string[];
}

export type SelfStudyMode = 'exam' | 'tutor';
export type TutorStudyStyle = 'step_by_step_socratic' | 'oral_quiz';
export type SelfStudySectionSource = 'textbook_lesson' | 'textbook_block' | 'custom' | 'cart';

export interface SelectedStudySection {
  id: string;
  source: SelfStudySectionSource;
  textbookId?: string | null;
  textbookTitle?: string;
  subject?: string;
  chapterIndex?: number;
  chapterTitle: string;
  lessonId?: string;
  lessonIndex?: number;
  lessonTitle: string;
  sectionIndex?: number;
  sectionTitle?: string;
  printedPageStart?: number;
  printedPageEnd?: number;
  pdfPageStart?: number;
  pdfPageEnd?: number;
  contentText: string;
  formulaSummary?: string;
  formulaCards?: FormulaCard[];
  imageBase64?: string;
  label: string;
}

export interface JumpSectionToolCall {
  target_section_id?: string | null;
  query: string;
  printed_page?: number | null;
}

export type CleanLessonStatus = 'pending' | 'processing' | 'done' | 'error';

export interface FormulaVariable {
  symbol: string;
  meaning: string;
  unit: string;
}

export interface FormulaCard {
  name: string;
  latex: string;
  variables: FormulaVariable[];
  conditions: string;
  source_page: number;
}

export interface TheoryBlock {
  section_index: number;
  heading: string;
  summary_points: string[];
  key_notes: string[];
  source_page: number;
}

export interface ExtractedExercise {
  exercise_index: number;
  exercise_type:
    | 'luyen_tap'
    | 'van_dung'
    | 'bai_tap'
    | 'bai_tap_cuoi_chuong'
    | 'trac_nghiem'
    | 'other';
  title: string;
  content: string;
  source_page: number;
}

export interface CleanLessonRecord {
  id: string;
  textbook_id?: string | null;
  chapter_index: number;
  chapter_title: string;
  lesson_index: number;
  lesson_title: string;
  next_lesson_title?: string | null;
  printed_page_start: number;
  printed_page_end: number;
  pdf_page_start: number;
  pdf_page_end: number;
  status: CleanLessonStatus;
  theory_blocks: TheoryBlock[];
  formula_cards: FormulaCard[];
  extracted_exercises: ExtractedExercise[];
  error_message?: string | null;
}
