import re
import unicodedata
from fastapi import APIRouter, Depends, HTTPException

from core.auth import AuthenticatedUser, get_current_user

from models.schemas import (
    FeynmanRequest,
    FeynmanResponse,
    FlashcardsRequest,
    FlashcardsResponse,
    MindmapRepairRequest,
    MindmapRepairResponse,
    MindmapRequest,
    MindmapResponse,
)
from services.gemini_client import build_multimodal_parts, generate_structured

router = APIRouter(prefix="/api/studio", tags=["studio"])

_FEYNMAN_SYSTEM_INSTRUCTION = """
Bạn là một học sinh thông minh và đồng thời là chuyên gia chấm điểm phương pháp Feynman.
Hãy đối chiếu lời giảng lại của người dùng với tài liệu SGK gốc:
- `score`: điểm hiểu bài từ 0 đến 100 (chấm công tâm dựa trên độ đầy đủ và chính xác so với SGK).
- `correct_points`: các ý người dùng giảng đúng bản chất.
- `missing_or_wrong_points`: các ý nói sai hoặc bỏ sót kèm `correction` và `sgk_quote`.
- `student_questions`: ĐÚNG 2 câu hỏi vặn ngược lại sắc sảo để người dùng đào sâu bản chất kiến thức.
""".strip()

_MINDMAP_SYSTEM_INSTRUCTION = """
Bạn là chuyên gia hệ thống hóa kiến thức SGK bằng sơ đồ tư duy Mermaid.
QUY TẮC CÚ PHÁP MERMAID BẮT BUỘC (tránh vỡ parser tiếng Việt):
1. Nếu dùng `flowchart TD`:
   - Dòng đầu tiên là `flowchart TD`.
   - Mọi ID nút chỉ dùng chữ cái ASCII không dấu, số và gạch dưới (`n0`, `n1`, `n1_1`...).
   - Mọi nhãn nút BẮT BUỘC bọc trong `["..."]`, ví dụ: `n0["Chủ đề chính"] --> n1["Nhánh 1"]`.
   - TUYỆT ĐỐI KHÔNG dùng dấu ngoặc kép `"` bên trong nội dung nhãn (thay bằng `'`), không dùng ngoặc đơn `()` hoặc `[]` chưa đóng, không dùng `;` hay HTML tag `<br/>` trong nhãn.
2. Đồng thời trả về trường `tree` dạng cây JSON (`id`, `label`, `children`) tương ứng 100% với sơ đồ để làm dữ liệu dự phòng.
""".strip()

_FLASHCARDS_SYSTEM_INSTRUCTION = """
Bạn là chuyên gia tạo bộ thẻ ghi nhớ Flashcard Active Recall bám sát SGK.
- `front`: câu hỏi ngắn gọn hoặc tên khái niệm/định lý kích thích nhớ lại.
- `back`: định nghĩa/giải thích ngắn, chính xác theo SGK.
- `example_or_formula`: ví dụ áp dụng hoặc công thức KaTeX (`$...$`, escape `\\\\` trong JSON).
- `sgk_ref`: vị trí mục/trang SGK tương ứng.
""".strip()


def count_meaningful_words(text: str) -> int:
    """Count meaningful words (alphanumeric/Vietnamese tokens) in a transcript."""
    normalized = unicodedata.normalize("NFC", text or "").strip()
    tokens = [tok for tok in re.findall(r"[0-9A-Za-zÀ-ỹ]+", normalized) if tok]
    return len(tokens)


def sanitize_mermaid_code(raw_code: str) -> str:
    """Clean and normalize Mermaid flowchart code so Vietnamese labels parse reliably."""
    code = (raw_code or "").strip()
    if code.startswith("```"):
        code = re.sub(r"^```(?:mermaid)?\s*", "", code)
        code = re.sub(r"\s*```$", "", code).strip()

    lines = [line.rstrip() for line in code.splitlines() if line.strip()]
    cleaned_lines = []
    for idx, line in enumerate(lines):
        if idx == 0 and not (line.startswith("flowchart") or line.startswith("mindmap") or line.startswith("graph")):
            cleaned_lines.append("flowchart TD")
        # Replace HTML <br> tags inside quoted labels with space
        safe_line = re.sub(r"<br\s*/?>", " - ", line, flags=re.IGNORECASE)
        # Ensure labels inside ["..."] do not contain stray inner double quotes
        def _clean_label(match: re.Match[str]) -> str:
            inner = match.group(1).replace('"', "'").replace("(", " ").replace(")", " ").strip()
            inner = re.sub(r"\s+", " ", inner)
            return f'["{inner}"]'

        safe_line = re.sub(r'\["([^"]*)"\]', _clean_label, safe_line)
        cleaned_lines.append(safe_line)

    return "\n".join(cleaned_lines) if cleaned_lines else 'flowchart TD\n  n0["Kiến thức trọng tâm"]'


@router.post("/feynman", response_model=FeynmanResponse)
def evaluate_feynman(
    req: FeynmanRequest,
    _user: AuthenticatedUser = Depends(get_current_user),
) -> FeynmanResponse:
    """Evaluate a Feynman explanation against SGK source snippets."""
    word_count = count_meaningful_words(req.explanation)
    if word_count < 15:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Lời giảng của bạn mới có {word_count} từ (tối thiểu 15 từ có nghĩa). "
                "Hãy giảng rõ ý hơn bằng lời của bạn trước khi nhờ AI chấm điểm nhé!"
            ),
        )
    if not req.snippets:
        raise HTTPException(
            status_code=400,
            detail="Vui lòng chọn ít nhất 1 đoạn SGK ở khung bên trái để AI có căn cứ đối chiếu.",
        )

    header = (
        f"Môn học: {req.subject or 'Theo SGK'}\n"
        f"[LỜI GIẢNG CỦA HỌC SINH]\n{unicodedata.normalize('NFC', req.explanation).strip()}\n\n"
        "[ĐOẠN SGK GỐC ĐỂ ĐỐI CHIẾU]"
    )
    parts = build_multimodal_parts(req.snippets, header_text=header)
    return generate_structured(
        prompt_parts=parts,
        system_instruction=_FEYNMAN_SYSTEM_INSTRUCTION,
        response_model=FeynmanResponse,
        max_retries=2,
        temperature=0.25,
    )


@router.post("/mindmap", response_model=MindmapResponse)
def generate_mindmap(
    req: MindmapRequest,
    _user: AuthenticatedUser = Depends(get_current_user),
) -> MindmapResponse:
    """Generate a hierarchical Mermaid mindmap and matching JSON tree fallback."""
    if not req.snippets:
        raise HTTPException(
            status_code=400,
            detail="Vui lòng chọn ít nhất 1 đoạn SGK để tạo sơ đồ tư duy.",
        )

    header = (
        f"Hãy tạo sơ đồ tư duy `flowchart TD` phân cấp 3 tầng cho môn {req.subject or 'SGK'}.\n"
        "Mọi nhãn nút BẮT BUỘC đặt trong `id[\"Nội dung\"]`."
    )
    parts = build_multimodal_parts(req.snippets, header_text=header)
    result = generate_structured(
        prompt_parts=parts,
        system_instruction=_MINDMAP_SYSTEM_INSTRUCTION,
        response_model=MindmapResponse,
        max_retries=2,
        temperature=0.2,
    )
    result.mermaid_code = sanitize_mermaid_code(result.mermaid_code)
    return result


@router.post("/mindmap/repair", response_model=MindmapRepairResponse)
def repair_mindmap(
    req: MindmapRepairRequest,
    _user: AuthenticatedUser = Depends(get_current_user),
) -> MindmapRepairResponse:
    """Attempt a single lightweight repair of broken Mermaid syntax."""
    sanitized = sanitize_mermaid_code(req.mermaid_code)
    prompt = [
        f"Đoạn Mermaid sau gặp lỗi parser: {req.error_message}\n"
        f"Mã hiện tại:\n{sanitized}\n\n"
        "Hãy sửa lại thành `flowchart TD` hợp lệ, dùng ID ASCII (`n0`, `n1`...) và bọc mọi nhãn trong `[\"...\"]`."
    ]
    result = generate_structured(
        prompt_parts=prompt,
        system_instruction=_MINDMAP_SYSTEM_INSTRUCTION,
        response_model=MindmapRepairResponse,
        max_retries=1,
        temperature=0.1,
    )
    result.mermaid_code = sanitize_mermaid_code(result.mermaid_code)
    return result


@router.post("/flashcards", response_model=FlashcardsResponse)
def generate_flashcards(
    req: FlashcardsRequest,
    _user: AuthenticatedUser = Depends(get_current_user),
) -> FlashcardsResponse:
    """Generate 2-sided active recall flashcards grounded in selected SGK snippets."""
    if not req.snippets:
        raise HTTPException(
            status_code=400,
            detail="Vui lòng chọn ít nhất 1 đoạn SGK để tạo bộ Flashcard.",
        )
    header = f"Hãy tạo đúng {req.count} thẻ Flashcard 2 mặt bám sát các đoạn SGK sau (Môn: {req.subject or 'SGK'}):"
    parts = build_multimodal_parts(req.snippets, header_text=header)
    result = generate_structured(
        prompt_parts=parts,
        system_instruction=_FLASHCARDS_SYSTEM_INSTRUCTION,
        response_model=FlashcardsResponse,
        max_retries=2,
        temperature=0.25,
    )
    for idx, card in enumerate(result.cards, start=1):
        if not card.id:
            card.id = f"fc_{idx}"
    return result
