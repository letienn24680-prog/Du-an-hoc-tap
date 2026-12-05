import re
import unicodedata
from typing import Any, List, Tuple

from fastapi import APIRouter, Depends, HTTPException

from core.auth import AuthenticatedUser, get_current_user

from models.schemas import (
    CleanLessonExtractRequest,
    CleanLessonExtractResponse,
    CleanLessonSkeletonItem,
    CleanSkeletonRequest,
    CleanSkeletonResponse,
    ExtractedExercise,
    FormulaCard,
    TheoryBlock,
)
from services.ai_client import decode_data_url_image, generate_structured

router = APIRouter(prefix="/api/cleaner", tags=["textbook-cleaner"])

_ROMAN_MAP = {
    "i": 1,
    "ii": 2,
    "iii": 3,
    "iv": 4,
    "v": 5,
    "vi": 6,
    "vii": 7,
    "viii": 8,
    "ix": 9,
    "x": 10,
    "xi": 11,
    "xii": 12,
    "xiii": 13,
    "xiv": 14,
    "xv": 15,
    "xvi": 16,
    "xvii": 17,
    "xviii": 18,
    "xix": 19,
    "xx": 20,
}

_EXERCISE_HEADING_RE = re.compile(
    r"^\s*(?:bài\s*tập(?:\s+cuối\s+chương)?|luyện\s*tập|vận\s*dụng|"
    r"hoạt\s*động\s*trải\s*nghiệm|em\s*có\s*biết|câu\s*hỏi\s*trắc\s*nghiệm|"
    r"trắc\s*nghiệm\s*cuối\s*bài|phiếu\s*học\s*tập|thử\s*thách)\b",
    re.IGNORECASE,
)

_CLEANER_SYSTEM_INSTRUCTION = """
Bạn là hệ thống biên tập Sổ tay Lý thuyết & Công thức Sách Giáo Khoa (SGK) THPT Việt Nam (`TextbookCleanerEngine`).
Nhiệm vụ của bạn là đọc nội dung một bài học SGK (văn bản trích xuất và/hoặc ảnh chụp trang PDF gốc) và chép lại **NGUYÊN VĂN 100% Y NHƯ ĐÚC TRONG SÁCH** toàn bộ phần kiến thức lý thuyết và ví dụ mẫu, tách riêng phần bài tập, tuyệt đối không bịa thêm hoặc lược bớt.

QUY TẮC BẮT BUỘC:
1. BIÊN CỨNG `START_BOUNDARY` và `END_BOUNDARY`:
   - Chỉ trích xuất kể từ tiêu đề bài học hiện tại (`START_BOUNDARY`). Tuyệt đối bỏ qua phần Bài tập / Luyện tập của bài trước ở nửa trên trang đầu.
   - Dừng phần Lý thuyết ngay trước mục `"BÀI TẬP"`, `"BÀI TẬP CUỐI CHƯƠNG"` hoặc tiêu đề bài kế tiếp (`END_BOUNDARY`).
2. GIỮ NGUYÊN VĂN 100% TỪNG CÂU TỪNG CHỮ (TUYỆT ĐỐI KHÔNG TÓM TẮT HAY PLACEHOLDER):
   - CẤM tóm tắt, rút gọn, viết lại lời văn hay sinh câu giữ chỗ kiểu `"Nội dung SGK Bài..."`.
   - Giữ nguyên vẹn từng mục (`I, II, III` / `1, 2, 3`), đầy đủ: Khái niệm, Định nghĩa, Định lý, Tính chất, Hệ quả, Quy tắc, **Ví dụ mẫu kèm đầy đủ lời giải**, Công thức và Chú ý / Nhận xét.
   - BẪY SGK MỚI: Nếu sách đặt hộp `"Kiến thức trọng tâm"`, `"Ghi nhớ"`, `"Định nghĩa"`, `"Định lý"`, `"Công thức"` ngay dưới `"Hoạt động"`, hãy giữ NGUYÊN VĂN toàn bộ nội dung kiến thức và ví dụ bên trong.
   - Sắp xếp `theory_blocks` theo đúng trình tự trong sách (`section_index` = 1, 2, 3...), đưa từng đoạn văn bản nguyên văn vào `summary_points` và các đoạn `"Chú ý"`, `"Nhận xét"` vào `key_notes`.
3. CÔNG THỨC `formula_cards` & LATEX CHUẨN KATEX:
   - Mọi công thức chuyển sang LaTeX chuẩn KaTeX (`\\frac`, `\\int`, `\\sum`, `\\sqrt`...; không bọc `$$`/`$` trong trường `latex` của `formula_cards`, nhưng trong `summary_points` bọc công thức nội dòng bằng `$...$` hoặc `$$...$$`).
   - Nếu trang PDF là bản scan ảnh hoặc chữ toán bị vỡ, đọc trực tiếp từ ảnh (`pages_images`) để chép lại NGUYÊN VĂN 100% lời văn và công thức chính xác từng ký hiệu.
4. TÁCH RIÊNG BÀI TẬP VÀO `extracted_exercises`:
   - Đẩy toàn bộ các câu hỏi mục `"Luyện tập"`, `"Vận dụng"`, `"Bài tập"`, `"Bài tập cuối chương"`, câu hỏi trắc nghiệm cuối bài sang `extracted_exercises` (lưu vào bảng `textbook_exercise_pool` cho Khung Tạo đề), KHÔNG trộn vào `theory_blocks`.
5. Ghi rõ `source_page` (số trang sách in) trung thực theo từng mục.
""".strip()


def extract_leading_index(title: str, fallback: int) -> Tuple[int, int]:
    """
    Return a numeric sort tuple (parsed_number, fallback_order) so `"Bài 2"` ALWAYS sorts before `"Bài 10"`.
    """
    norm = unicodedata.normalize("NFC", title or "").strip().lower()
    # Match "chương 2", "chủ đề 10", "bài 3", "tiết 4", "unit 2", or leading "2."
    m = re.search(
        r"(?:chương|chủ\s*đề|phần|bài|tiết|unit|lesson|chapter)\s+(\d+|[ivxlcdm]+)\b",
        norm,
        re.IGNORECASE,
    )
    if not m:
        m = re.match(r"^\s*(\d+|[ivxlcdm]+)\s*[.:)\-]", norm)
    if m:
        token = m.group(1).lower()
        if token.isdigit():
            return (int(token), fallback)
        if token in _ROMAN_MAP:
            return (_ROMAN_MAP[token], fallback)
    return (10_000 + fallback, fallback)


def _strip_outer_math_delimiters(tex: str) -> str:
    s = (tex or "").strip()
    if s.startswith("$$") and s.endswith("$$") and len(s) > 4:
        s = s[2:-2].strip()
    elif s.startswith("$") and s.endswith("$") and len(s) > 2:
        s = s[1:-1].strip()
    return s


def _clamp_page(page: int, min_p: int, max_p: int) -> int:
    low = min(min_p, max_p)
    high = max(min_p, max_p)
    return max(low, min(high, page))


def _is_theory_toc_heading(title: str) -> bool:
    norm = re.sub(r"\s+", " ", unicodedata.normalize("NFC", title or "")).strip().lower()
    if not norm:
        return False
    return not bool(
        re.search(
            r"(?:bài\s+tập\s+cuối\s+chương|ôn\s+tập\s+chương|bài\s+tập\s+ôn\s+tập|"
            r"hoạt\s+động\s+thực\s+hành\s+(?:và\s+)?trải\s+nghiệm|"
            r"bai\s+tap\s+cuoi\s+chuong|on\s+tap\s+chuong|bai\s+tap\s+on\s+tap|"
            r"hoat\s+dong\s+thuc\s+hanh\s+(?:va\s+)?trai\s+nghiem)",
            norm,
            flags=re.IGNORECASE,
        )
    )


def build_ordered_lesson_skeleton(req: CleanSkeletonRequest) -> CleanSkeletonResponse:
    """
    Build deterministic integer-ordered (chapter_index, lesson_index) skeleton from IndexedChapters.
    Never sorts chapters or lessons alphabetically by string title, and hides end-of-chapter exercises.
    """
    visible_chapters = [ch for ch in req.chapters if _is_theory_toc_heading(ch.title)]
    ordered_chapters = sorted(
        list(enumerate(visible_chapters, start=1)),
        key=lambda pair: extract_leading_index(pair[1].title, pair[0]),
    )

    flat_entries: List[CleanLessonSkeletonItem] = []
    num_pages = max(1, req.num_pages)

    for c_idx, (_orig_c_idx, ch) in enumerate(ordered_chapters, start=1):
        visible_lessons = [ls for ls in ch.lessons if _is_theory_toc_heading(ls.title)]
        ordered_lessons = sorted(
            list(enumerate(visible_lessons, start=1)),
            key=lambda pair: extract_leading_index(pair[1].title, pair[0]),
        )
        for l_idx, (_orig_l_idx, ls) in enumerate(ordered_lessons, start=1):
            secs = ls.sections or []
            if secs:
                pdf_start = min(max(1, s.pdf_page_start) for s in secs)
                pdf_end = max(pdf_start, max(s.pdf_page_end for s in secs))
                printed_start = min(max(1, s.printed_page_start) for s in secs)
                printed_end = max(printed_start, max(s.printed_page_end for s in secs))
            else:
                pdf_start = 1
                pdf_end = min(num_pages, 3)
                printed_start = max(1, pdf_start - req.page_offset)
                printed_end = max(printed_start, pdf_end - req.page_offset)

            pdf_start = _clamp_page(pdf_start, 1, num_pages)
            pdf_end = _clamp_page(pdf_end, pdf_start, num_pages)

            flat_entries.append(
                CleanLessonSkeletonItem(
                    id=f"{req.textbook_key}__c{c_idx:03d}_l{l_idx:03d}",
                    chapter_index=c_idx,
                    chapter_title=unicodedata.normalize("NFC", ch.title).strip() or f"Chương {c_idx}",
                    lesson_index=l_idx,
                    lesson_title=unicodedata.normalize("NFC", ls.title).strip() or f"Bài {l_idx}",
                    next_lesson_title=None,
                    printed_page_start=max(1, printed_start),
                    printed_page_end=max(max(1, printed_start), printed_end),
                    pdf_page_start=pdf_start,
                    pdf_page_end=pdf_end,
                    status="pending",
                )
            )

    for idx, item in enumerate(flat_entries):
        if idx + 1 < len(flat_entries):
            item.next_lesson_title = flat_entries[idx + 1].lesson_title

    return CleanSkeletonResponse(
        textbook_key=req.textbook_key,
        book_title=unicodedata.normalize("NFC", req.book_title),
        subject=unicodedata.normalize("NFC", req.subject),
        lessons=flat_entries,
    )


def sanitize_extracted_lesson(
    res: CleanLessonExtractResponse,
    printed_start: int,
    printed_end: int,
) -> CleanLessonExtractResponse:
    """
    Post-filter AI output so exercise/activity headings NEVER leak into theory_blocks,
    theory sections stay strictly sorted by section_index, and LaTeX cards render cleanly.
    """
    clean_theory: List[TheoryBlock] = []
    extra_exercises: List[ExtractedExercise] = list(res.extracted_exercises or [])

    sorted_blocks = sorted(
        enumerate(res.theory_blocks or [], start=1),
        key=lambda pair: (pair[1].section_index, pair[0]),
    )

    for _orig_idx, block in sorted_blocks:
        heading = unicodedata.normalize("NFC", block.heading or "").strip()
        if _EXERCISE_HEADING_RE.search(heading):
            low = heading.lower()
            ex_type = (
                "luyen_tap"
                if "luyện tập" in low
                else "van_dung"
                if "vận dụng" in low
                else "bai_tap_cuoi_chuong"
                if "cuối chương" in low
                else "trac_nghiem"
                if "trắc nghiệm" in low
                else "bai_tap"
                if "bài tập" in low
                else "other"
            )
            combined_content = "\n".join(
                [p.strip() for p in (block.summary_points or []) + (block.key_notes or []) if p and p.strip()]
            ).strip()
            if combined_content:
                extra_exercises.append(
                    ExtractedExercise(
                        exercise_index=len(extra_exercises) + 1,
                        exercise_type=ex_type,  # type: ignore[arg-type]
                        title=heading,
                        content=combined_content,
                        source_page=_clamp_page(block.source_page, printed_start, printed_end),
                    )
                )
            continue

        clean_theory.append(
            TheoryBlock(
                section_index=len(clean_theory) + 1,
                heading=heading or f"Mục {len(clean_theory) + 1}",
                summary_points=[
                    unicodedata.normalize("NFC", p).strip()
                    for p in (block.summary_points or [])
                    if p and p.strip()
                ],
                key_notes=[
                    unicodedata.normalize("NFC", n).strip()
                    for n in (block.key_notes or [])
                    if n and n.strip()
                ],
                source_page=_clamp_page(block.source_page, printed_start, printed_end),
            )
        )

    clean_formulas: List[FormulaCard] = []
    for f in res.formula_cards or []:
        latex = _strip_outer_math_delimiters(f.latex)
        if not latex:
            continue
        clean_formulas.append(
            FormulaCard(
                name=unicodedata.normalize("NFC", f.name or "Công thức").strip(),
                latex=latex,
                variables=f.variables or [],
                conditions=unicodedata.normalize("NFC", f.conditions or "").strip(),
                source_page=_clamp_page(f.source_page, printed_start, printed_end),
            )
        )

    clean_exercises: List[ExtractedExercise] = []
    for idx, ex in enumerate(extra_exercises, start=1):
        content = unicodedata.normalize("NFC", ex.content or "").strip()
        if not content:
            continue
        clean_exercises.append(
            ExtractedExercise(
                exercise_index=idx,
                exercise_type=ex.exercise_type,
                title=unicodedata.normalize("NFC", ex.title or "").strip(),
                content=content,
                source_page=_clamp_page(ex.source_page, printed_start, printed_end),
            )
        )

    return CleanLessonExtractResponse(
        theory_blocks=clean_theory,
        formula_cards=clean_formulas,
        extracted_exercises=clean_exercises,
    )


@router.post("/build-skeleton", response_model=CleanSkeletonResponse)
def build_skeleton_endpoint(
    req: CleanSkeletonRequest,
    _user: AuthenticatedUser = Depends(get_current_user),
) -> CleanSkeletonResponse:
    """Create the deterministic integer-ordered skeleton list of lessons for immediate UI rendering."""
    return build_ordered_lesson_skeleton(req)


@router.post("/extract-lesson", response_model=CleanLessonExtractResponse)
def extract_lesson_endpoint(
    req: CleanLessonExtractRequest,
    _user: AuthenticatedUser = Depends(get_current_user),
) -> CleanLessonExtractResponse:
    """
    Extract normalized Theory + KaTeX Formulas and separate Exercises for ONE bounded lesson chunk.
    Uses START_BOUNDARY / END_BOUNDARY plus Gemini Vision images when math glyphs or scanned pages exist.
    """
    pages_text = req.pages_text[:12]
    pages_images = req.pages_images[:8]

    has_text = any(bool((p.text or "").strip()) for p in pages_text)
    has_images = any(bool((img.image_base64 or "").strip()) for img in pages_images)
    if not has_text and not has_images:
        raise HTTPException(
            status_code=400,
            detail="Không có nội dung văn bản hoặc ảnh trang sách cho bài học này.",
        )

    end_boundary_text = req.next_lesson_title or "Hết bài học / Mục Bài tập cuối bài"
    header = (
        f"MÔN HỌC: {req.subject or 'SGK THPT'}\n"
        f"CHƯƠNG {req.chapter_index}: {req.chapter_title}\n"
        f"BÀI {req.lesson_index} (START_BOUNDARY): {req.lesson_title}\n"
        f"BÀI KẾ TIẾP (END_BOUNDARY): {end_boundary_text}\n"
        f"PHẠM VI TRANG SÁCH IN: {req.printed_page_start} -> {req.printed_page_end} "
        f"(Trang PDF {req.pdf_page_start} -> {req.pdf_page_end}, page_offset={req.page_offset}).\n\n"
        "Chỉ trích xuất lý thuyết & công thức nằm giữa START_BOUNDARY và END_BOUNDARY; "
        "tách toàn bộ Luyện tập / Vận dụng / Bài tập sang `extracted_exercises`."
    )

    parts: List[Any] = [header]
    if pages_text:
        formatted_pages = "\n\n".join(
            f"[Trang sách ước lượng {max(1, p.page_number - req.page_offset)} | PDF trang {p.page_number}]\n"
            f"{unicodedata.normalize('NFC', p.text or '').strip()}"
            for p in pages_text
            if (p.text or "").strip()
        )
        if formatted_pages:
            parts.append(f"VĂN BẢN TRÍCH XUẤT TỪ PDF:\n{formatted_pages}")

    if pages_images:
        parts.append("ẢNH CHỤP TRANG SÁCH GỐC (ƯU TIÊN ĐỌC CÔNG THỨC & KHUNG KIẾN THỨC TỪ ẢNH):")
        for img_item in pages_images:
            img_part = decode_data_url_image(img_item.image_base64)
            if img_part is not None:
                printed_p = max(1, img_item.page_number - req.page_offset)
                parts.append(f"Ảnh trang sách {printed_p} (PDF trang {img_item.page_number}):")
                parts.append(img_part)

    raw = generate_structured(
        prompt_parts=parts,
        system_instruction=_CLEANER_SYSTEM_INSTRUCTION,
        response_model=CleanLessonExtractResponse,
        max_retries=1,
        temperature=0.1,
        max_output_tokens=16384,
    )

    return sanitize_extracted_lesson(
        raw,
        printed_start=req.printed_page_start,
        printed_end=req.printed_page_end,
    )
