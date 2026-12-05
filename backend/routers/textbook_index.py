import base64
import re
import unicodedata
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

import fitz
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, status
from pydantic import BaseModel, Field

from config import settings
from core.auth import (
    AuthenticatedUser,
    UserSupabaseRestClient,
    get_current_user,
    get_user_supabase,
)
from models.schemas import (
    AmbiguousMatch,
    CleanLessonExtractResponse,
    CleanSkeletonRequest,
    CompactTocEntry,
    IndexedChapter,
    IndexedLesson,
    PageImageItem,
    PageTextItem,
    ParseTocTextRequest,
    ParseTocVisionRequest,
    ResolveCommandRequest,
    ResolveCommandResponse,
    TextbookIndexPayload,
)
from routers.textbook_cleaner import (
    _CLEANER_SYSTEM_INSTRUCTION,
    build_ordered_lesson_skeleton,
    sanitize_extracted_lesson,
)
from services.ai_client import decode_data_url_image, generate_structured

router = APIRouter(prefix="/api/textbook", tags=["textbook"])

_VI_NUMBER_WORDS = {
    "một": "1",
    "mốt": "1",
    "hai": "2",
    "ba": "3",
    "bốn": "4",
    "tư": "4",
    "năm": "5",
    "lăm": "5",
    "sáu": "6",
    "bảy": "7",
    "bẩy": "7",
    "tám": "8",
    "chín": "9",
    "mười": "10",
    "nhất": "1",
    "nhì": "2",
}

_ROMAN_MAP = {
    "i": "1",
    "ii": "2",
    "iii": "3",
    "iv": "4",
    "v": "5",
    "vi": "6",
    "vii": "7",
    "viii": "8",
    "ix": "9",
    "x": "10",
}

_TOC_SYSTEM_INSTRUCTION = """
Bạn là chuyên gia cấu trúc hóa Sách Giáo Khoa (SGK) THPT Việt Nam.
Nhiệm vụ: Đọc các trang Mục lục (hoặc ảnh trang Mục lục) và đối chiếu với các trang nội dung thực tế để xuất ra cây mục lục JSON chuẩn: `chapters -> lessons -> sections`.

QUY TẮC BẮT BUỘC:
1. Mỗi section phải có `id` duy nhất (dạng `"sec_1_1_1"`), `title`, `chapter_title`, `lesson_title`, `printed_page_start`, `printed_page_end`.
2. ĐỐI CHIẾU BÙ LỆCH TRANG (`page_offset`):
   - Số trang in trong mục lục (`printed_page`) thường NHỎ HƠN số trang PDF (`pdf_page`) do bìa sách, lời nói đầu, mục lục chiếm vài trang đầu.
   - Hãy tìm tiêu đề của 2 bài học đầu tiên trong phần trang nội dung thực tế (ví dụ thấy "Bài 1..." nằm ở trang PDF 7 nhưng mục lục ghi trang 4 -> `page_offset = 7 - 4 = 3`).
   - Ghi rõ bằng chứng vào `page_offset_evidence` (ví dụ: `"Bài 1 in ở trang 4, thực tế nằm ở trang PDF 7 -> lệch +3"`).
   - Tính `pdf_page_start = printed_page_start + page_offset` và `pdf_page_end = printed_page_end + page_offset`.
3. Nếu một bài không chia mục nhỏ rõ ràng, tạo ít nhất 1 section đại diện cho cả bài đó.
4. Nếu mục lục chỉ ghi trang bắt đầu, tự suy ra `printed_page_end` bằng trang bắt đầu của mục kế tiếp (hoặc +3 nếu là mục cuối).
""".strip()

_COMMAND_SYSTEM_INSTRUCTION = """
Bạn là bộ điều hướng lệnh học thông minh cho ứng dụng ôn tập SGK.
Nhiệm vụ: Đọc câu lệnh tiếng Việt của học sinh (có thể nói ngọng, thiếu dấu, hoặc nói số bằng chữ) và khớp với cây mục lục `compact_toc` để trả về JSON hành động chính xác:
- `intent`:
  + `"START_QUIZ"` nếu học sinh yêu cầu tạo đề / làm trắc nghiệm / kiểm tra (trích xuất `quiz_count` nếu có, mặc định 5 nếu không nói số câu).
  + `"START_MINDMAP"` nếu học sinh yêu cầu vẽ mindmap / sơ đồ tư duy.
  + `"ASK_CURRENT"` nếu học sinh chỉ hỏi về bài hiện tại mà không chuyển bài.
  + `"START_STUDY"` cho các lệnh học/mở bài/xem trang/học phần nào đó.
- `target_section_id`: ID của mục khớp nhất trong `compact_toc` (hoặc null nếu chỉ mở trang tự do không có trong mục lục).
- `pdf_page_start`, `pdf_page_end`: khoảng trang PDF tương ứng.
""".strip()


def _strip_accents_and_lower(text: str) -> str:
    nfd = unicodedata.normalize("NFD", text or "")
    no_marks = "".join(ch for ch in nfd if unicodedata.category(ch) != "Mn")
    return re.sub(r"\s+", " ", no_marks.replace("đ", "d").replace("Đ", "d").lower()).strip()


def normalize_vietnamese_command(text: str) -> str:
    """Normalize NFC, lowercase, and convert Vietnamese number words/Roman numerals cleanly."""
    nfc = unicodedata.normalize("NFC", text or "").strip()
    lowered = re.sub(r"\s+", " ", nfc.lower())

    def _replace_word_num(match: re.Match[str]) -> str:
        prefix = match.group(1)
        word = match.group(2)
        return f"{prefix} {_VI_NUMBER_WORDS.get(word, word)}"

    lowered = re.sub(
        r"\b(bài|chương|mục|phần|trang|câu)\s+(một|mốt|hai|ba|bốn|tư|năm|lăm|sáu|bảy|bẩy|tám|chín|mười|nhất|nhì)\b",
        _replace_word_num,
        lowered,
    )

    def _replace_roman(match: re.Match[str]) -> str:
        prefix = match.group(1)
        rom = match.group(2)
        return f"{prefix} {_ROMAN_MAP.get(rom, rom)}"

    lowered = re.sub(
        r"\b(mục|chương|phần)\s+(i|ii|iii|iv|v|vi|vii|viii|ix|x)\b",
        _replace_roman,
        lowered,
    )
    return lowered


def _clamp_page(p: int, num_pages: int) -> int:
    return max(1, min(max(1, num_pages), p))


def compute_verified_page_offset(
    chapters: List[IndexedChapter],
    sample_pages: List[PageTextItem],
    num_pages: int,
    model_offset: int = 0,
) -> Tuple[int, str]:
    """
    Cross-check up to 2 early lesson/section titles against actual PDF text pages
    to calculate exact page_offset = actual_pdf_page - printed_page.
    """
    candidates: List[Tuple[str, int]] = []
    for ch in chapters:
        for ls in ch.lessons:
            if ls.sections:
                first_sec = ls.sections[0]
                candidates.append((ls.title, first_sec.printed_page_start))
                if first_sec.title != ls.title:
                    candidates.append((first_sec.title, first_sec.printed_page_start))
            if len(candidates) >= 6:
                break
        if len(candidates) >= 6:
            break

    normalized_pages = [
        (p.page_number, _strip_accents_and_lower(p.text))
        for p in sample_pages
        if p.text and p.text.strip()
    ]

    detected_offsets: List[Tuple[int, str]] = []
    for title, printed_page in candidates:
        clean_title = _strip_accents_and_lower(title)
        # Strip leading numbering like "bai 1:" for robust matching
        core_title = re.sub(r"^(bai|chuong|muc)\s*\d+\s*[:.\-]?\s*", "", clean_title).strip()
        probe = core_title if len(core_title) >= 8 else clean_title
        if len(probe) < 5:
            continue

        for pdf_pg, page_txt in normalized_pages:
            if probe in page_txt:
                offset = pdf_pg - printed_page
                if -5 <= offset <= 40:
                    detected_offsets.append(
                        (offset, f"'{title}' (trang in {printed_page}) khớp tại trang PDF {pdf_pg} => lệch {offset:+d}")
                    )
                    break
        if len(detected_offsets) >= 2:
            break

    if detected_offsets:
        verified_offset = detected_offsets[0][0]
        evidence = "; ".join(item[1] for item in detected_offsets)
    else:
        verified_offset = model_offset if -5 <= model_offset <= 40 else 0
        evidence = f"Dùng offset ước lượng từ mô hình: {verified_offset:+d}"

    # Apply verified offset consistently across all chapters/lessons/sections
    for c_idx, ch in enumerate(chapters, start=1):
        if not ch.id:
            ch.id = f"ch_{c_idx}"
        for l_idx, ls in enumerate(ch.lessons, start=1):
            if not ls.id:
                ls.id = f"ls_{c_idx}_{l_idx}"
            for s_idx, sec in enumerate(ls.sections, start=1):
                if not sec.id:
                    sec.id = f"sec_{c_idx}_{l_idx}_{s_idx}"
                sec.chapter_title = sec.chapter_title or ch.title
                sec.lesson_title = sec.lesson_title or ls.title
                p_start = max(1, sec.printed_page_start)
                p_end = max(p_start, sec.printed_page_end)
                sec.printed_page_start = p_start
                sec.printed_page_end = p_end
                sec.pdf_page_start = _clamp_page(p_start + verified_offset, num_pages)
                sec.pdf_page_end = _clamp_page(max(sec.pdf_page_start, p_end + verified_offset), num_pages)

    return verified_offset, evidence


def find_ambiguous_title_matches(
    command: str, compact_toc: List[CompactTocEntry]
) -> List[AmbiguousMatch]:
    """
    Detect when a user query matches 2+ identically/similarly titled sections
    in different chapters without specifying which chapter.
    """
    norm_cmd = _strip_accents_and_lower(normalize_vietnamese_command(command))
    # If the user already specified a chapter number/name, don't flag ambiguity
    if re.search(r"\bchuong\s*\d+\b", norm_cmd):
        return []

    # Remove command verbs to get core topic phrase
    topic = re.sub(
        r"\b(hoc|mo|xem|on|tao|lam|ve|den|sang|phan|muc|bai|de|trac nghiem|mindmap|so do tu duy)\b",
        " ",
        norm_cmd,
    )
    topic = re.sub(r"\s+", " ", topic).strip()
    if len(topic) < 5:
        return []

    matches: List[AmbiguousMatch] = []
    seen_chapters = set()
    for item in compact_toc:
        sec_norm = _strip_accents_and_lower(item.title)
        ls_norm = _strip_accents_and_lower(item.lesson_title)
        if topic in sec_norm or topic in ls_norm or (len(sec_norm) >= 6 and sec_norm in norm_cmd):
            matches.append(
                AmbiguousMatch(
                    section_id=item.id,
                    title=item.title,
                    chapter_title=item.chapter_title,
                    lesson_title=item.lesson_title,
                    printed_page_start=item.printed_page_start,
                    printed_page_end=item.printed_page_end,
                    pdf_page_start=item.pdf_page_start,
                    pdf_page_end=item.pdf_page_end,
                )
            )
            seen_chapters.add(_strip_accents_and_lower(item.chapter_title))

    # Ambiguous if multiple distinct chapters match the same topic phrase
    if len(matches) >= 2 and len(seen_chapters) >= 2:
        return matches[:6]
    return []


def _detect_intent_and_count(norm_cmd: str) -> Tuple[str, Optional[int]]:
    quiz_match = re.search(r"(\d+)\s*câu", norm_cmd)
    quiz_count = int(quiz_match.group(1)) if quiz_match else None
    if any(k in norm_cmd for k in ["trắc nghiệm", "tạo đề", "kiểm tra", "làm đề", "quiz", "câu hỏi"]):
        return "START_QUIZ", quiz_count or 5
    if any(k in norm_cmd for k in ["mindmap", "sơ đồ tư duy", "sơ đồ"]):
        return "START_MINDMAP", None
    return "START_STUDY", None


@router.post("/parse-toc", response_model=TextbookIndexPayload)
def parse_toc_text(
    req: ParseTocTextRequest,
    _user: AuthenticatedUser = Depends(get_current_user),
) -> TextbookIndexPayload:
    """Parse structured TOC tree from text-based PDF outline + first 10 TOC pages + sample content pages."""
    outline_lines = "\n".join(
        f"{'  ' * item.level}- {item.title} (PDF tr. {item.pdf_page or '?'})"
        for item in req.outline_items[:80]
    )
    toc_text = "\n\n".join(
        f"[TRANG MỤC LỤC PDF {p.page_number}]\n{unicodedata.normalize('NFC', p.text)[:2200]}"
        for p in req.toc_pages[:10]
    )
    sample_text = "\n\n".join(
        f"[TRANG NỘI DUNG PDF {p.page_number}]\n{unicodedata.normalize('NFC', p.text)[:900]}"
        for p in req.sample_content_pages[:20]
    )

    prompt = [
        f"Tên file SGK: {req.file_name} (Tổng {req.num_pages} trang PDF).\n"
        f"PDF Outline có sẵn:\n{outline_lines or '(Không có outline nhúng)'}\n\n"
        f"Nội dung 10 trang đầu (Mục lục):\n{toc_text}\n\n"
        f"Một số trang nội dung tiếp theo để đối chiếu số trang thực tế:\n{sample_text}"
    ]
    result = generate_structured(
        prompt_parts=prompt,
        system_instruction=_TOC_SYSTEM_INSTRUCTION,
        response_model=TextbookIndexPayload,
        max_retries=2,
        temperature=0.1,
    )

    all_pages = list(req.toc_pages) + list(req.sample_content_pages)
    verified_offset, evidence = compute_verified_page_offset(
        result.chapters, all_pages, req.num_pages, result.page_offset
    )
    result.chapters = _filter_chapters_for_theory_toc(result.chapters)
    result.page_offset = verified_offset
    result.page_offset_evidence = evidence
    return result


@router.post("/parse-toc-vision", response_model=TextbookIndexPayload)
def parse_toc_vision(
    req: ParseTocVisionRequest,
    _user: AuthenticatedUser = Depends(get_current_user),
) -> TextbookIndexPayload:
    """Parse structured TOC tree using Gemini Vision from rendered JPEG pages of a scanned PDF."""
    parts: List[Any] = [
        f"Đây là ảnh {len(req.page_images)} trang đầu tiên của file SGK bản scan: {req.file_name} (Tổng {req.num_pages} trang PDF).\n"
        "Hãy đọc Mục lục từ các ảnh này, suy ra `page_offset` (trang PDF - trang in) dựa vào vị trí mục lục/bài đầu tiên nếu thấy, "
        "và xuất ra cây JSON `chapters -> lessons -> sections`."
    ]
    for img_item in req.page_images[:8]:
        parts.append(f"[ẢNH TRANG PDF {img_item.page_number}]")
        part = decode_data_url_image(img_item.image_base64)
        if part is not None:
            parts.append(part)

    result = generate_structured(
        prompt_parts=parts,
        system_instruction=_TOC_SYSTEM_INSTRUCTION,
        response_model=TextbookIndexPayload,
        max_retries=2,
        temperature=0.1,
    )

    verified_offset, evidence = compute_verified_page_offset(
        result.chapters, [], req.num_pages, result.page_offset
    )
    result.chapters = _filter_chapters_for_theory_toc(result.chapters)
    result.page_offset = verified_offset
    result.page_offset_evidence = evidence
    return result


@router.post("/resolve-command", response_model=ResolveCommandResponse)
def resolve_command(
    req: ResolveCommandRequest,
    _user: AuthenticatedUser = Depends(get_current_user),
) -> ResolveCommandResponse:
    """Resolve natural Vietnamese study command to intent, target section, and verified PDF page range."""
    norm_cmd = normalize_vietnamese_command(req.command)
    intent_hint, quiz_count = _detect_intent_and_count(norm_cmd)

    # 1. Check ambiguous repeated section names across different chapters
    ambiguous = find_ambiguous_title_matches(req.command, req.compact_toc)
    if len(ambiguous) >= 2:
        return ResolveCommandResponse(
            intent=intent_hint,  # type: ignore[arg-type]
            quiz_count=quiz_count,
            ambiguous_matches=ambiguous,
            message="Tìm thấy nhiều mục trùng tên ở các chương khác nhau. Hãy chọn chương bạn muốn học:",
        )

    # 2. Check explicit printed page request (e.g. "Mở trang 30" or "trang 55 mục II")
    page_match = re.search(r"\btrang\s*(\d+)\b", norm_cmd)
    if page_match:
        printed_req = max(1, int(page_match.group(1)))
        target_pdf = _clamp_page(printed_req + req.page_offset, req.num_pages)

        # Find best matching section on that printed/pdf page (and matching "mục X" if provided)
        enclosing = [
            item
            for item in req.compact_toc
            if (item.printed_page_start <= printed_req <= item.printed_page_end)
            or (item.pdf_page_start <= target_pdf <= item.pdf_page_end)
        ]
        chosen = enclosing[0] if enclosing else None
        if len(enclosing) > 1:
            for item in enclosing:
                if _strip_accents_and_lower(item.title) in _strip_accents_and_lower(norm_cmd):
                    chosen = item
                    break

        return ResolveCommandResponse(
            intent=intent_hint,  # type: ignore[arg-type]
            target_section_id=chosen.id if chosen else None,
            pdf_page_start=target_pdf,
            pdf_page_end=_clamp_page(
                chosen.pdf_page_end if chosen else target_pdf + 2, req.num_pages
            ),
            printed_page_requested=printed_req,
            quiz_count=quiz_count,
            message=(
                f"Trang sách {printed_req} (Trang PDF {target_pdf})"
                if req.page_offset != 0
                else f"Trang {target_pdf}"
            ),
        )

    # 3. Fast deterministic match if compact_toc is small or Gemini key is unavailable
    if not req.compact_toc:
        return ResolveCommandResponse(
            intent=intent_hint,  # type: ignore[arg-type]
            pdf_page_start=1,
            pdf_page_end=min(3, req.num_pages),
            quiz_count=quiz_count,
            message="Chưa có mục lục chi tiết; đang mở trang đầu tài liệu.",
        )

    toc_lines = "\n".join(
        f"- id={item.id} | {item.chapter_title} > {item.lesson_title} > {item.title} "
        f"(Trang sách {item.printed_page_start}-{item.printed_page_end}, Trang PDF {item.pdf_page_start}-{item.pdf_page_end})"
        for item in req.compact_toc[:140]
    )
    prompt = [
        f"Câu lệnh người dùng (đã chuẩn hóa số chữ): \"{norm_cmd}\"\n"
        f"Câu lệnh gốc: \"{req.command}\"\n"
        f"Độ lệch trang hiện tại: {req.page_offset:+d}, Tổng số trang PDF: {req.num_pages}.\n\n"
        f"MỤC LỤC RÚT GỌN:\n{toc_lines}"
    ]
    resolved = generate_structured(
        prompt_parts=prompt,
        system_instruction=_COMMAND_SYSTEM_INSTRUCTION,
        response_model=ResolveCommandResponse,
        max_retries=1,
        temperature=0.1,
    )

    if resolved.target_section_id:
        matched = next((x for x in req.compact_toc if x.id == resolved.target_section_id), None)
        if matched:
            resolved.pdf_page_start = _clamp_page(matched.pdf_page_start, req.num_pages)
            resolved.pdf_page_end = _clamp_page(matched.pdf_page_end, req.num_pages)
            resolved.printed_page_requested = matched.printed_page_start

    if resolved.pdf_page_start is not None:
        resolved.pdf_page_start = _clamp_page(resolved.pdf_page_start, req.num_pages)
    if resolved.pdf_page_end is not None:
        resolved.pdf_page_end = _clamp_page(resolved.pdf_page_end, req.num_pages)
    if quiz_count and not resolved.quiz_count:
        resolved.quiz_count = quiz_count

    return resolved


_EXCLUDED_TOC_RE = re.compile(
    r"(?:bài\s+tập\s+cuối\s+chương|ôn\s+tập\s+chương|bài\s+tập\s+ôn\s+tập|"
    r"hoạt\s+động\s+thực\s+hành\s+(?:và\s+)?trải\s+nghiệm|"
    r"bai\s+tap\s+cuoi\s+chuong|on\s+tap\s+chuong|bai\s+tap\s+on\s+tap|"
    r"hoat\s+dong\s+thuc\s+hanh\s+(?:va\s+)?trai\s+nghiem)",
    re.IGNORECASE,
)


class BackgroundTextbookIndexRequest(BaseModel):
    textbook_id: str = Field(min_length=1, max_length=128)
    storage_path: str = Field(min_length=1, max_length=512)
    subject: str = Field(default="Toán", max_length=120)
    book_title: str = Field(default="Sách Giáo Khoa", max_length=300)


class BackgroundTextbookIndexResponse(BaseModel):
    ok: bool = True
    textbook_id: str
    index_status: str = "processing"
    message: str


def _is_theory_toc_title(title: str) -> bool:
    """Filter out end-of-chapter exercise/review headings from the theory TOC tree."""
    norm = re.sub(r"\s+", " ", unicodedata.normalize("NFC", title or "")).strip()
    if not norm:
        return False
    ascii_norm = _strip_accents_and_lower(norm)
    return not bool(_EXCLUDED_TOC_RE.search(norm) or _EXCLUDED_TOC_RE.search(ascii_norm))


def _is_stem_subject(subject: str) -> bool:
    low = unicodedata.normalize("NFC", subject or "").lower()
    return bool(re.search(r"(toán|vật\s*l[íý]|hóa\s*học|sinh\s*học|tin\s*học)", low))


def _extract_pdf_pages_with_pymupdf(
    pdf_bytes: bytes,
    start_page: int,
    end_page: int,
    render_vision_if_scanned: bool = False,
    force_vision: bool = False,
) -> Tuple[int, List[PageTextItem], List[PageImageItem], int]:
    """
    Open PDF bytes via PyMuPDF (`fitz`), extract NFC-normalized text per page,
    and render JPEG page images when text layer is sparse (< 150 chars) or vision is requested.
    """
    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    try:
        total_pages = max(1, int(doc.page_count))
        p_start = max(1, min(total_pages, start_page))
        p_end = max(p_start, min(total_pages, end_page))

        pages_text: List[PageTextItem] = []
        total_chars = 0
        for p_num in range(p_start, p_end + 1):
            page = doc.load_page(p_num - 1)
            raw_txt = unicodedata.normalize("NFC", page.get_text("text") or "").strip()
            total_chars += len(raw_txt)
            pages_text.append(PageTextItem(page_number=p_num, text=raw_txt))

        images: List[PageImageItem] = []
        needs_vision = force_vision or (render_vision_if_scanned and total_chars < 150)
        if needs_vision:
            vision_end = min(p_end, p_start + 7)
            matrix = fitz.Matrix(1.5, 1.5)
            for p_num in range(p_start, vision_end + 1):
                page = doc.load_page(p_num - 1)
                pix = page.get_pixmap(matrix=matrix, alpha=False)
                b64 = base64.b64encode(pix.tobytes("jpeg")).decode("ascii")
                images.append(
                    PageImageItem(
                        page_number=p_num,
                        image_base64=f"data:image/jpeg;base64,{b64}",
                    )
                )

        return total_pages, pages_text, images, total_chars
    finally:
        doc.close()


def _filter_chapters_for_theory_toc(chapters: List[IndexedChapter]) -> List[IndexedChapter]:
    filtered: List[IndexedChapter] = []
    for ch in chapters:
        if not _is_theory_toc_title(ch.title):
            continue
        clean_lessons: List[IndexedLesson] = []
        for ls in ch.lessons:
            if not _is_theory_toc_title(ls.title):
                continue
            clean_sections = [sec for sec in (ls.sections or []) if _is_theory_toc_title(sec.title)]
            clean_lessons.append(
                IndexedLesson(
                    id=ls.id,
                    title=unicodedata.normalize("NFC", ls.title).strip(),
                    sections=clean_sections if clean_sections else ls.sections,
                )
            )
        if clean_lessons:
            filtered.append(
                IndexedChapter(
                    id=ch.id,
                    title=unicodedata.normalize("NFC", ch.title).strip(),
                    lessons=clean_lessons,
                )
            )
    return filtered


def run_background_textbook_index_pipeline(
    user: AuthenticatedUser,
    rest: UserSupabaseRestClient,
    req: BackgroundTextbookIndexRequest,
) -> None:
    """
    Background worker running strictly with the authenticated caller's Supabase JWT:
    1) Download PDF from Private Storage
    2) Extract TOC from first 12-24 pages (with Vision fallback on scanned PDFs) & compute page_offset
    3) Upsert ordered `clean_lessons` skeleton (`status='pending'`)
    4) Extract clean theory + LaTeX formulas per lesson sequentially & separate exercises into `textbook_exercise_pool`
    """
    now_iso = datetime.now(timezone.utc).isoformat()
    try:
        rest.update(
            "textbooks",
            {"id": f"eq.{req.textbook_id}", "user_id": f"eq.{user.user_id}"},
            {"index_status": "processing", "error_message": None, "updated_at": now_iso},
        )

        pdf_bytes = rest.download_storage_object("textbooks", req.storage_path)
        total_pages, toc_pages, toc_images, total_chars = _extract_pdf_pages_with_pymupdf(
            pdf_bytes,
            start_page=1,
            end_page=24,
            render_vision_if_scanned=True,
        )

        if total_chars < 150 and toc_images:
            parts: List[Any] = [
                f"Đây là ảnh {len(toc_images[:8])} trang đầu tiên của SGK bản scan: {req.book_title} (Tổng {total_pages} trang PDF).\n"
                "Hãy đọc Mục lục từ các ảnh, tính `page_offset = trang PDF - trang in`, và xuất cây JSON `chapters -> lessons -> sections`."
            ]
            for img in toc_images[:8]:
                parts.append(f"[ẢNH TRANG PDF {img.page_number}]")
                img_part = decode_data_url_image(img.image_base64)
                if img_part is not None:
                    parts.append(img_part)
            parsed_toc = generate_structured(
                prompt_parts=parts,
                system_instruction=_TOC_SYSTEM_INSTRUCTION,
                response_model=TextbookIndexPayload,
                max_retries=2,
                temperature=0.1,
            )
        else:
            toc_text_block = "\n\n".join(
                f"[TRANG PDF {p.page_number}]\n{p.text[:2200]}"
                for p in toc_pages[:12]
                if p.text
            )
            sample_text_block = "\n\n".join(
                f"[TRANG NỘI DUNG PDF {p.page_number}]\n{p.text[:900]}"
                for p in toc_pages[10:24]
                if p.text
            )
            parsed_toc = generate_structured(
                prompt_parts=[
                    f"Tên SGK: {req.book_title} • Môn: {req.subject} (Tổng {total_pages} trang PDF).\n\n"
                    f"CÁC TRANG ĐẦU / MỤC LỤC:\n{toc_text_block}\n\n"
                    f"CÁC TRANG NỘI DUNG TIẾP THEO:\n{sample_text_block}"
                ],
                system_instruction=_TOC_SYSTEM_INSTRUCTION,
                response_model=TextbookIndexPayload,
                max_retries=2,
                temperature=0.1,
            )

        verified_offset, _evidence = compute_verified_page_offset(
            parsed_toc.chapters,
            toc_pages,
            total_pages,
            parsed_toc.page_offset,
        )

        clean_chapters = _filter_chapters_for_theory_toc(parsed_toc.chapters)
        skeleton = build_ordered_lesson_skeleton(
            CleanSkeletonRequest(
                textbook_key=req.textbook_id,
                book_title=req.book_title,
                subject=req.subject,
                page_offset=verified_offset,
                num_pages=total_pages,
                chapters=clean_chapters,
            )
        )

        for item in skeleton.lessons:
            rest.upsert(
                "clean_lessons",
                {
                    "textbook_id": req.textbook_id,
                    "user_id": user.user_id,
                    "chapter_index": item.chapter_index,
                    "chapter_title": item.chapter_title,
                    "lesson_index": item.lesson_index,
                    "lesson_title": item.lesson_title,
                    "printed_page_start": item.printed_page_start,
                    "printed_page_end": item.printed_page_end,
                    "pdf_page_start": item.pdf_page_start,
                    "pdf_page_end": item.pdf_page_end,
                    "status": "pending",
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                },
                on_conflict="textbook_id,chapter_index,lesson_index",
            )

        rest.update(
            "textbooks",
            {"id": f"eq.{req.textbook_id}", "user_id": f"eq.{user.user_id}"},
            {
                "page_offset": verified_offset,
                "total_chapters": len(clean_chapters),
                "total_lessons": len(skeleton.lessons),
                "page_count": total_pages,
                "toc_json": {
                    "book_title": req.book_title,
                    "subject": req.subject,
                    "page_offset": verified_offset,
                    "num_pages": total_pages,
                    "chapters": [ch.model_dump() for ch in clean_chapters],
                },
                "updated_at": datetime.now(timezone.utc).isoformat(),
            },
        )

        is_stem = _is_stem_subject(req.subject)
        for item in skeleton.lessons:
            try:
                rest.update(
                    "clean_lessons",
                    {
                        "textbook_id": f"eq.{req.textbook_id}",
                        "chapter_index": f"eq.{item.chapter_index}",
                        "lesson_index": f"eq.{item.lesson_index}",
                        "user_id": f"eq.{user.user_id}",
                    },
                    {"status": "processing", "updated_at": datetime.now(timezone.utc).isoformat()},
                )

                _tp, lesson_pages, lesson_images, _chars = _extract_pdf_pages_with_pymupdf(
                    pdf_bytes,
                    start_page=item.pdf_page_start,
                    end_page=min(item.pdf_page_end, item.pdf_page_start + 11),
                    render_vision_if_scanned=True,
                    force_vision=is_stem,
                )

                end_boundary = item.next_lesson_title or "Hết bài học / Mục Bài tập cuối bài"
                prompt_parts: List[Any] = [
                    f"MÔN HỌC: {req.subject}\n"
                    f"CHƯƠNG {item.chapter_index}: {item.chapter_title}\n"
                    f"BÀI {item.lesson_index} (START_BOUNDARY): {item.lesson_title}\n"
                    f"BÀI KẾ TIẾP (END_BOUNDARY): {end_boundary}\n"
                    f"PHẠM VI TRANG IN: {item.printed_page_start} -> {item.printed_page_end} "
                    f"(PDF trang {item.pdf_page_start} -> {item.pdf_page_end}, page_offset={verified_offset}).\n"
                    "YÊU CẦU: Giữ NGUYÊN VĂN 100% toàn bộ lý thuyết, định nghĩa, định lý, tính chất, quy tắc, "
                    "ví dụ mẫu kèm lời giải và công thức KaTeX. Không tóm tắt."
                ]
                txt_joined = "\n\n".join(
                    f"[Trang sách ước lượng {max(1, p.page_number - verified_offset)} | PDF trang {p.page_number}]\n{p.text}"
                    for p in lesson_pages
                    if p.text
                )
                if txt_joined:
                    prompt_parts.append(f"VĂN BẢN PDF:\n{txt_joined[:24000]}")
                for img in lesson_images[:8]:
                    img_part = decode_data_url_image(img.image_base64)
                    if img_part is not None:
                        prompt_parts.append(f"Ảnh trang PDF {img.page_number}:")
                        prompt_parts.append(img_part)

                raw_extract = generate_structured(
                    prompt_parts=prompt_parts,
                    system_instruction=_CLEANER_SYSTEM_INSTRUCTION,
                    response_model=CleanLessonExtractResponse,
                    max_retries=1,
                    temperature=0.1,
                    max_output_tokens=16384,
                )
                cleaned = sanitize_extracted_lesson(
                    raw_extract,
                    printed_start=item.printed_page_start,
                    printed_end=item.printed_page_end,
                )

                saved_lesson = rest.upsert(
                    "clean_lessons",
                    {
                        "textbook_id": req.textbook_id,
                        "user_id": user.user_id,
                        "chapter_index": item.chapter_index,
                        "chapter_title": item.chapter_title,
                        "lesson_index": item.lesson_index,
                        "lesson_title": item.lesson_title,
                        "printed_page_start": item.printed_page_start,
                        "printed_page_end": item.printed_page_end,
                        "pdf_page_start": item.pdf_page_start,
                        "pdf_page_end": item.pdf_page_end,
                        "status": "done",
                        "theory_blocks": [tb.model_dump() for tb in cleaned.theory_blocks],
                        "formula_cards": [fc.model_dump() for fc in cleaned.formula_cards],
                        "error_message": None,
                        "updated_at": datetime.now(timezone.utc).isoformat(),
                    },
                    on_conflict="textbook_id,chapter_index,lesson_index",
                )

                clean_lesson_db_id = saved_lesson.get("id")
                if clean_lesson_db_id and cleaned.extracted_exercises:
                    rest.delete(
                        "textbook_exercise_pool",
                        {"clean_lesson_id": f"eq.{clean_lesson_db_id}", "user_id": f"eq.{user.user_id}"},
                    )
                    rows = [
                        {
                            "clean_lesson_id": clean_lesson_db_id,
                            "textbook_id": req.textbook_id,
                            "user_id": user.user_id,
                            "exercise_index": ex.exercise_index,
                            "exercise_type": ex.exercise_type,
                            "title": ex.title,
                            "content": ex.content,
                            "exercises": [e.model_dump() for e in cleaned.extracted_exercises]
                            if idx == 0
                            else [],
                            "source_page": ex.source_page,
                        }
                        for idx, ex in enumerate(cleaned.extracted_exercises)
                    ]
                    rest.insert("textbook_exercise_pool", rows)
            except Exception as lesson_err:
                rest.update(
                    "clean_lessons",
                    {
                        "textbook_id": f"eq.{req.textbook_id}",
                        "chapter_index": f"eq.{item.chapter_index}",
                        "lesson_index": f"eq.{item.lesson_index}",
                        "user_id": f"eq.{user.user_id}",
                    },
                    {
                        "status": "error",
                        "error_message": str(lesson_err)[:400],
                        "updated_at": datetime.now(timezone.utc).isoformat(),
                    },
                )

        rest.update(
            "textbooks",
            {"id": f"eq.{req.textbook_id}", "user_id": f"eq.{user.user_id}"},
            {
                "index_status": "done",
                "error_message": None,
                "updated_at": datetime.now(timezone.utc).isoformat(),
            },
        )
    except Exception as exc:
        try:
            rest.update(
                "textbooks",
                {"id": f"eq.{req.textbook_id}", "user_id": f"eq.{user.user_id}"},
                {
                    "index_status": "error",
                    "error_message": str(exc)[:500],
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                },
            )
        except Exception:
            pass


@router.post("/index", response_model=BackgroundTextbookIndexResponse)
def start_background_textbook_index(
    req: BackgroundTextbookIndexRequest,
    background_tasks: BackgroundTasks,
    user_ctx: Tuple[AuthenticatedUser, UserSupabaseRestClient] = Depends(get_user_supabase),
) -> BackgroundTextbookIndexResponse:
    """
    Authenticate caller via Supabase JWT, verify ownership of `{user_id}/...` storage_path,
    and schedule full background PDF indexing + theory cleaning without exposing server secrets.
    """
    user, rest = user_ctx
    clean_path = req.storage_path.lstrip("/")
    if not clean_path.startswith(f"{user.user_id}/"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Không có quyền lập chỉ mục tài liệu của tài khoản khác.",
        )

    if not settings.supabase_configured:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Backend chưa cấu hình SUPABASE_URL và SUPABASE_ANON_KEY.",
        )

    background_tasks.add_task(run_background_textbook_index_pipeline, user, rest, req)
    return BackgroundTextbookIndexResponse(
        ok=True,
        textbook_id=req.textbook_id,
        index_status="processing",
        message="Đã tiếp nhận xử lý mục lục và lọc sạch lý thuyết SGK ở chế độ nền.",
    )
