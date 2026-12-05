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
from services.gemini_client import decode_data_url_image, generate_structured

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
Nhiệm vụ của bạn là đọc nội dung một bài học SGK (gồm văn bản trích xuất và/hoặc ảnh chụp trang PDF gốc), tách bạch 100% LÝ THUYẾT & CÔNG THỨC khỏi BÀI TẬP, không tự bịa thêm kiến thức ngoài SGK.

QUY TẮC BIÊN CỨNG (BẮT BUỘC):
1. `START_BOUNDARY` và `END_BOUNDARY`:
   - Chỉ trích xuất kiến thức kể từ tiêu đề bài học hiện tại (`START_BOUNDARY`). Tuyệt đối bỏ qua phần Bài tập / Luyện tập của bài trước nằm ở nửa trên trang đầu tiên.
   - Dừng ngay lập tức phần Lý thuyết khi gặp mục `"BÀI TẬP"`, `"BÀI TẬP CUỐI CHƯƠNG"` hoặc tiêu đề bài tiếp theo (`END_BOUNDARY`).
2. GIỮ LẠI VÀ CHUẨN HÓA VÀO `theory_blocks` & `formula_cards`:
   - Toàn bộ: Định nghĩa, Khái niệm, Định lý, Tính chất, Hệ quả, Quy tắc, Công thức, Chú ý / Nhận xét.
   - BẪY SGK MỚI: Nhiều SGK mới (Kết nối tri thức, Chân trời sáng tạo, Cánh diều) đặt khung `"Kiến thức trọng tâm"`, `"Ghi nhớ"`, `"Định nghĩa"`, `"Định lý"`, `"Công thức"` ngay sau mục `"Hoạt động"`. Hãy BỎ câu hỏi dẫn nhập/trò chơi của hoạt động, nhưng BẮT BUỘC GIỮ LẠI toàn bộ nội dung trong các khung đóng hộp kiến thức đó!
   - Sắp xếp `theory_blocks` theo đúng trình tự mục I, II, III... trong sách với `section_index` tăng dần (1, 2, 3...).
   - Mọi công thức Toán/Lý/Hóa/Sinh/Tin trong `formula_cards`:
     * Viết `latex` chuẩn KaTeX (KHÔNG bọc thêm `$$` hoặc `$` ở hai đầu chuỗi `latex`; trong JSON nhớ escape dấu gạch ngược thành `\\\\`).
     * Nếu có ảnh trang PDF gửi kèm, hãy đọc trực tiếp công thức từ ảnh để dựng lại phân số, số mũ, tích phân, vectơ, chỉ số dưới chính xác 100%, không dùng ký tự text vỡ.
     * Liệt kê đầy đủ `variables` (`symbol`, `meaning`, `unit`), `conditions` (điều kiện áp dụng nếu có), và `source_page` (số trang sách gốc in trên sách).
3. TÁCH RIÊNG HOÀN TOÀN KHỎI LÝ THUYẾT VÀO `extracted_exercises`:
   - Mọi mục `"Luyện tập"`, `"Vận dụng"`, `"Bài tập"`, `"Bài tập cuối chương"`, `"Em có biết"`, `"Hoạt động trải nghiệm"`, câu hỏi trắc nghiệm cuối bài PHẢI bị loại hoàn toàn khỏi `theory_blocks` và đẩy sang `extracted_exercises` (giữ tóm tắt rõ đề bài hoặc nội dung câu hỏi để Khung Tạo đề tham khảo).
4. Mọi mục trong `theory_blocks`, `formula_cards`, `extracted_exercises` đều phải ghi `source_page` (số trang sách in) trung thực theo trang chứa nội dung đó.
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


def build_ordered_lesson_skeleton(req: CleanSkeletonRequest) -> CleanSkeletonResponse:
    """
    Build deterministic integer-ordered (chapter_index, lesson_index) skeleton from IndexedChapters.
    Never sorts chapters or lessons alphabetically by string title.
    """
    ordered_chapters = sorted(
        list(enumerate(req.chapters, start=1)),
        key=lambda pair: extract_leading_index(pair[1].title, pair[0]),
    )

    flat_entries: List[CleanLessonSkeletonItem] = []
    num_pages = max(1, req.num_pages)

    for c_idx, (_orig_c_idx, ch) in enumerate(ordered_chapters, start=1):
        ordered_lessons = sorted(
            list(enumerate(ch.lessons, start=1)),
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
    pages_text = req.pages_text[:8]
    pages_images = req.pages_images[:6]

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
        max_retries=2,
        temperature=0.15,
    )

    return sanitize_extracted_lesson(
        raw,
        printed_start=req.printed_page_start,
        printed_end=req.printed_page_end,
    )
