from typing import List, Literal, Optional
from pydantic import BaseModel, Field


class SnippetInput(BaseModel):
    id: Optional[str] = None
    source_type: Literal["toc", "pdf_text", "pdf_crop", "paste_text", "paste_image"] = "toc"
    subject: Optional[str] = None
    chapter: Optional[str] = None
    lesson: Optional[str] = None
    page_number: Optional[int] = None
    text: Optional[str] = None
    image_base64: Optional[str] = None
    label: Optional[str] = None


class ExamConfig(BaseModel):
    question_count: int = Field(default=5, ge=1, le=50)
    question_types: List[Literal["mcq", "true_false", "short_answer", "essay"]] = Field(
        default_factory=lambda: ["mcq", "true_false", "short_answer"]
    )
    difficulty_preset: Literal["balanced", "application_focus", "custom"] = "balanced"
    cognitive_levels: List[Literal["nhan_biet", "thong_hieu", "van_dung", "van_dung_cao"]] = Field(
        default_factory=lambda: ["nhan_biet", "thong_hieu", "van_dung", "van_dung_cao"]
    )
    subject: Optional[str] = None
    subject_code: Optional[str] = None
    chapter: Optional[str] = None
    exam_mode: Literal[
        "on_nhanh",
        "giua_ki_1",
        "cuoi_ki_1",
        "giua_ki_2",
        "cuoi_ki_2",
        "thi_thu_thpt_2026",
    ] = "on_nhanh"
    standard_variant: Literal["cv_7991", "qd_764"] = "qd_764"
    selected_lessons: List[str] = Field(default_factory=list)
    outline_ratio: int = Field(default=0, ge=0, le=100)
    outline_text: Optional[str] = None
    timed_mode: bool = True
    duration_minutes: int = Field(default=15, ge=1, le=180)


class ExamGenerateRequest(BaseModel):
    snippets: List[SnippetInput] = Field(default_factory=list)
    config: ExamConfig = Field(default_factory=ExamConfig)
    reference_exercises: List[str] = Field(default_factory=list)


class TrueFalseStatement(BaseModel):
    key: Literal["a", "b", "c", "d"]
    text: str
    is_true: bool


class EssayRubricStep(BaseModel):
    step_index: int = Field(default=1, ge=1)
    description: str
    points: float = Field(default=0.25, ge=0.0)


class ExamQuestion(BaseModel):
    id: str
    question_type: Literal["mcq", "true_false", "short_answer", "essay"]
    part: Optional[Literal["part_i", "part_ii", "part_iii", "part_iv"]] = None
    cognitive_level: Literal["nhan_biet", "thong_hieu", "van_dung", "van_dung_cao"]
    prompt: str
    options: Optional[List[str]] = None
    correct_option_index: Optional[int] = None
    statements: Optional[List[TrueFalseStatement]] = None
    short_answer: Optional[str] = None
    acceptable_answers: Optional[List[str]] = None
    numeric_tolerance: Optional[float] = 0.01
    points: Optional[float] = None
    points_x100: Optional[int] = None
    track: Optional[Literal["common", "cs", "ict"]] = None
    english_section: Optional[str] = None
    passage: Optional[str] = None
    rubric: Optional[List[EssayRubricStep]] = None
    sample_solution: Optional[str] = None
    explanation: str
    sgk_quote: str
    subject: Optional[str] = None
    chapter: Optional[str] = None


class MatrixCognitiveRatioItem(BaseModel):
    key: str
    value: float


class ExamMatrixSummary(BaseModel):
    subject_code: str = ""
    subject_label: str = ""
    standard_key: str = ""
    standard_label: str = ""
    total_points: float = 10.0
    cognitive_ratios: List[MatrixCognitiveRatioItem] = Field(default_factory=list)


class ExamGenerateResponse(BaseModel):
    insufficient_content: bool = False
    warning_message: Optional[str] = None
    title: str = ""
    questions: List[ExamQuestion] = Field(default_factory=list)
    matrix_summary: Optional[ExamMatrixSummary] = None
    total_points: float = 10.0
    duration_minutes: int = 15
    requires_track_selection: bool = False


class StudyGuideFileExtractResponse(BaseModel):
    filename: str
    extracted_text: str
    method: str = "text"
    char_count: int = 0


class GradeEssayRequest(BaseModel):
    question_id: str
    subject: str = ""
    prompt: str
    max_points: float = Field(default=1.0, gt=0)
    rubric: List[EssayRubricStep] = Field(default_factory=list)
    sample_solution: Optional[str] = None
    student_text: str = ""
    student_images: List[str] = Field(default_factory=list)


class EssayStepFeedback(BaseModel):
    step_index: int = Field(default=1, ge=1)
    description: str = ""
    max_points: float = 0.0
    earned_points: float = 0.0
    status: Literal["full", "partial", "missing"] = "partial"
    comment: str = ""


class GradeEssayResponse(BaseModel):
    question_id: str
    earned_points: float = 0.0
    max_points: float = 1.0
    step_breakdown: List[EssayStepFeedback] = Field(default_factory=list)
    overall_feedback: str = ""
    improvement_tip: str = ""


class ChatMessageInput(BaseModel):
    role: Literal["user", "assistant"]
    text: str


class QuestionContextInput(BaseModel):
    prompt: str
    user_answer: Optional[str] = None
    correct_answer: Optional[str] = None
    explanation: Optional[str] = None
    sgk_quote: Optional[str] = None


class IndexedSection(BaseModel):
    id: str
    title: str
    chapter_title: str = ""
    lesson_title: str = ""
    printed_page_start: int = Field(ge=1)
    printed_page_end: int = Field(ge=1)
    pdf_page_start: int = Field(ge=1)
    pdf_page_end: int = Field(ge=1)


class IndexedLesson(BaseModel):
    id: str
    title: str
    sections: List[IndexedSection] = Field(default_factory=list)


class IndexedChapter(BaseModel):
    id: str
    title: str
    lessons: List[IndexedLesson] = Field(default_factory=list)


class TextbookIndexPayload(BaseModel):
    book_title: str
    subject: str = ""
    page_offset: int = 0
    page_offset_evidence: str = ""
    chapters: List[IndexedChapter] = Field(default_factory=list)


class PageTextItem(BaseModel):
    page_number: int = Field(ge=1)
    text: str


class PageImageItem(BaseModel):
    page_number: int = Field(ge=1)
    image_base64: str


class OutlineItemInput(BaseModel):
    title: str
    pdf_page: Optional[int] = None
    level: int = 0


class ParseTocTextRequest(BaseModel):
    file_name: str
    num_pages: int = Field(ge=1)
    outline_items: List[OutlineItemInput] = Field(default_factory=list)
    toc_pages: List[PageTextItem] = Field(default_factory=list)
    sample_content_pages: List[PageTextItem] = Field(default_factory=list)


class ParseTocVisionRequest(BaseModel):
    file_name: str
    num_pages: int = Field(ge=1)
    page_images: List[PageImageItem] = Field(default_factory=list)


class CompactTocEntry(BaseModel):
    id: str
    title: str
    chapter_title: str = ""
    lesson_title: str = ""
    printed_page_start: int = 1
    printed_page_end: int = 1
    pdf_page_start: int = 1
    pdf_page_end: int = 1


class AmbiguousMatch(BaseModel):
    section_id: str
    title: str
    chapter_title: str = ""
    lesson_title: str = ""
    printed_page_start: int
    printed_page_end: int
    pdf_page_start: int
    pdf_page_end: int


class ResolveCommandRequest(BaseModel):
    command: str
    page_offset: int = 0
    num_pages: int = Field(default=1, ge=1)
    compact_toc: List[CompactTocEntry] = Field(default_factory=list)


class ResolveCommandResponse(BaseModel):
    intent: Literal["START_STUDY", "START_QUIZ", "START_MINDMAP", "ASK_CURRENT"] = "START_STUDY"
    target_section_id: Optional[str] = None
    pdf_page_start: Optional[int] = None
    pdf_page_end: Optional[int] = None
    printed_page_requested: Optional[int] = None
    quiz_count: Optional[int] = None
    ambiguous_matches: List[AmbiguousMatch] = Field(default_factory=list)
    message: Optional[str] = None


class JumpSectionToolCall(BaseModel):
    target_section_id: Optional[str] = None
    query: str
    printed_page: Optional[int] = None


class ActiveSectionMetaInput(BaseModel):
    section_id: Optional[str] = None
    chapter_title: Optional[str] = None
    lesson_title: Optional[str] = None
    section_title: Optional[str] = None
    printed_page_start: Optional[int] = None
    printed_page_end: Optional[int] = None
    pdf_page_start: Optional[int] = None
    pdf_page_end: Optional[int] = None
    page_offset: int = 0


class TutorChatRequest(BaseModel):
    message: str
    image_base64: Optional[str] = None
    history: List[ChatMessageInput] = Field(default_factory=list)
    context_snippets: List[SnippetInput] = Field(default_factory=list)
    question_context: Optional[QuestionContextInput] = None
    mode: Literal["socratic", "direct"] = "socratic"
    subject: Optional[str] = None
    compact_toc: List[CompactTocEntry] = Field(default_factory=list)
    is_kickoff: bool = False
    active_section_meta: Optional[ActiveSectionMetaInput] = None
    system_catalog: Optional[str] = None


class TutorChatResponse(BaseModel):
    speech_text: str
    display_text: str
    whiteboard_content: str = ""
    follow_up_question: Optional[str] = None
    jump_tool_call: Optional[JumpSectionToolCall] = None


class FeynmanRequest(BaseModel):
    snippets: List[SnippetInput] = Field(default_factory=list)
    explanation: str
    subject: Optional[str] = None


class FeynmanGapItem(BaseModel):
    point: str
    correction: str
    sgk_quote: str


class FeynmanResponse(BaseModel):
    score: int = Field(ge=0, le=100)
    correct_points: List[str] = Field(default_factory=list)
    missing_or_wrong_points: List[FeynmanGapItem] = Field(default_factory=list)
    student_questions: List[str] = Field(default_factory=list)


class MindmapTreeNode(BaseModel):
    id: str
    label: str
    children: List["MindmapTreeNode"] = Field(default_factory=list)


MindmapTreeNode.model_rebuild()


class MindmapRequest(BaseModel):
    snippets: List[SnippetInput] = Field(default_factory=list)
    subject: Optional[str] = None
    diagram_type: Literal["flowchart", "mindmap"] = "flowchart"


class MindmapResponse(BaseModel):
    title: str
    mermaid_code: str
    tree: MindmapTreeNode


class MindmapRepairRequest(BaseModel):
    mermaid_code: str
    error_message: str = ""


class MindmapRepairResponse(BaseModel):
    mermaid_code: str


class FlashcardsRequest(BaseModel):
    snippets: List[SnippetInput] = Field(default_factory=list)
    count: int = Field(default=8, ge=3, le=20)
    subject: Optional[str] = None


class FlashcardItem(BaseModel):
    id: str
    front: str
    back: str
    example_or_formula: Optional[str] = None
    sgk_ref: Optional[str] = None


class FlashcardsResponse(BaseModel):
    title: str
    cards: List[FlashcardItem] = Field(default_factory=list)


class FormulaVariable(BaseModel):
    symbol: str
    meaning: str
    unit: str = ""


class FormulaCard(BaseModel):
    name: str
    latex: str
    variables: List[FormulaVariable] = Field(default_factory=list)
    conditions: str = ""
    source_page: int = Field(default=1, ge=1)


class TheoryBlock(BaseModel):
    section_index: int = Field(default=1, ge=1)
    heading: str
    summary_points: List[str] = Field(default_factory=list)
    key_notes: List[str] = Field(default_factory=list)
    source_page: int = Field(default=1, ge=1)


class ExtractedExercise(BaseModel):
    exercise_index: int = Field(default=1, ge=1)
    exercise_type: Literal[
        "luyen_tap",
        "van_dung",
        "bai_tap",
        "bai_tap_cuoi_chuong",
        "trac_nghiem",
        "other",
    ] = "bai_tap"
    title: str = ""
    content: str
    source_page: int = Field(default=1, ge=1)


class CleanLessonSkeletonItem(BaseModel):
    id: str
    chapter_index: int = Field(ge=1)
    chapter_title: str
    lesson_index: int = Field(ge=1)
    lesson_title: str
    next_lesson_title: Optional[str] = None
    printed_page_start: int = Field(default=1, ge=1)
    printed_page_end: int = Field(default=1, ge=1)
    pdf_page_start: int = Field(default=1, ge=1)
    pdf_page_end: int = Field(default=1, ge=1)
    status: Literal["pending", "processing", "done", "error"] = "pending"
    theory_blocks: List[TheoryBlock] = Field(default_factory=list)
    formula_cards: List[FormulaCard] = Field(default_factory=list)
    extracted_exercises: List[ExtractedExercise] = Field(default_factory=list)


class CleanSkeletonRequest(BaseModel):
    textbook_key: str
    book_title: str = ""
    subject: str = ""
    page_offset: int = 0
    num_pages: int = Field(default=1, ge=1)
    chapters: List[IndexedChapter] = Field(default_factory=list)


class CleanSkeletonResponse(BaseModel):
    textbook_key: str
    book_title: str = ""
    subject: str = ""
    lessons: List[CleanLessonSkeletonItem] = Field(default_factory=list)


class CleanLessonExtractRequest(BaseModel):
    lesson_id: str
    subject: str = ""
    chapter_index: int = Field(default=1, ge=1)
    chapter_title: str = ""
    lesson_index: int = Field(default=1, ge=1)
    lesson_title: str
    next_lesson_title: Optional[str] = None
    pdf_page_start: int = Field(default=1, ge=1)
    pdf_page_end: int = Field(default=1, ge=1)
    printed_page_start: int = Field(default=1, ge=1)
    printed_page_end: int = Field(default=1, ge=1)
    page_offset: int = 0
    pages_text: List[PageTextItem] = Field(default_factory=list)
    pages_images: List[PageImageItem] = Field(default_factory=list)


class CleanLessonExtractResponse(BaseModel):
    theory_blocks: List[TheoryBlock] = Field(default_factory=list)
    formula_cards: List[FormulaCard] = Field(default_factory=list)
    extracted_exercises: List[ExtractedExercise] = Field(default_factory=list)
