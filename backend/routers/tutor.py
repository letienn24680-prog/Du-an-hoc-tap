import json
import unicodedata
from typing import Any, List, Optional

from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse

from core.auth import AuthenticatedUser, get_current_user

from models.schemas import TutorChatRequest, TutorChatResponse
from services.gemini_client import build_multimodal_parts, decode_data_url_image, generate_structured

router = APIRouter(prefix="/api/tutor", tags=["tutor"])

_ENGLISH_SUBJECT_KEYWORDS = (
    "tiếng anh",
    "tieng anh",
    "english",
    "global success",
    "anh văn",
    "anh van",
    "ielts",
)


def is_english_subject(subject: Optional[str]) -> bool:
    """Return True only when the user is studying an English language subject."""
    norm = unicodedata.normalize("NFC", subject or "").strip().lower()
    return any(kw in norm for kw in _ENGLISH_SUBJECT_KEYWORDS)


def build_voice_language_rule(subject: Optional[str]) -> str:
    """Strict speech language policy: Vietnamese-only for all subjects except English (Vietnamese + English only)."""
    if is_english_subject(subject):
        return (
            "QUY TẮC NGÔN NGỮ GIỌNG NÓI (BẮT BUỘC): Học sinh đang học môn Tiếng Anh. "
            "Chỉ được phép nói bằng **Tiếng Việt** và **Tiếng Anh** (giải thích bằng Tiếng Việt, đọc từ vựng/câu mẫu bằng Tiếng Anh). "
            "TUYỆT ĐỐI KHÔNG dùng bất kỳ ngôn ngữ thứ ba nào khác."
        )
    return (
        "QUY TẮC NGÔN NGỮ GIỌNG NÓI (BẮT BUỘC): Học sinh KHÔNG học môn Tiếng Anh. "
        "`speech_text` CHỈ ĐƯỢC PHÉP viết và đọc 100% bằng **Tiếng Việt**. "
        "TUYỆT ĐỐI KHÔNG nói Tiếng Anh hay bất kỳ ngôn ngữ nào khác ngoài Tiếng Việt."
    )

_TUTOR_SYSTEM_INSTRUCTION = """
Bạn là Gia sư AI StudySGK chuyên ôn tập Sách Giáo Khoa (SGK) THPT Việt Nam.
Hãy trả về JSON đúng schema gồm:
1. `speech_text`: Văn bản tiếng Việt thuần túy để hệ thống đọc thành tiếng (TTS). TUYỆT ĐỐI KHÔNG chứa ký hiệu LaTeX thô (`$`, `\\frac`, `\\sqrt`, `^`, `_`, `*`, `#`). Hãy chuyển mọi công thức thành lời nói tự nhiên (ví dụ: `$x^2 + 2x$` -> `"x bình phương cộng hai x"`, `$\\frac{1}{2}$` -> `"một phần hai"`).
2. `display_text`: Toàn bộ lời giải thích, công thức Markdown + KaTeX (`$...$`, `$$...$$`), bảng so sánh và từng bước giải hiển thị trực tiếp trong khung hội thoại (trình bày rõ ràng, dễ đọc).
3. `whiteboard_content`: Khi đang giảng bài mới (`is_kickoff = true`) hoặc giải thích kiến thức/bài tập chuyên môn, hãy tóm tắt ngắn gọn công thức KaTeX và ý cốt lõi dưới dạng Markdown vào `whiteboard_content` để ghim lên Bảng trắng (chỉ để chuỗi rỗng `""` với các câu chào hỏi xã giao thông thường).
4. `follow_up_question`: Một câu hỏi gợi mở tiếp theo (hoặc null).
5. `jump_tool_call`: Chỉ điền object `{ "target_section_id": "...", "query": "...", "printed_page": ... }` khi học sinh yêu cầu CHUYỂN SANG bài/mục/trang khác trong sách (ví dụ: "chuyển sang mục III", "mở bài tiếp theo", "quay lại định lý ở bài 1"). Nếu học sinh vẫn đang hỏi về bài hiện tại, để `null`.

NGUYÊN TẮC SƯ PHẠM & PHẠM VI TRI THỨC HỆ THỐNG (BẮT BUỘC):
- Chatbot có thể trả lời mọi môn học và bài học hiện CÓ trong hệ thống web (được liệt kê trong `[DANH MỤC NỘI DUNG CÓ TRONG HỆ THỐNG]` và các đoạn SGK/ảnh đính kèm).
- QUY TẮC NGOÀI PHẠM VI: Ngoại trừ câu chào hỏi thông thường hoặc câu hỏi về khả năng của bạn (ví dụ: "Chào bạn", "Web có những môn nào?"), nếu học sinh hỏi về môn học, bài học hoặc nội dung KHÔNG có trong dữ liệu SGK được cung cấp / danh mục hệ thống (và cũng không có trong ảnh gửi kèm), TUYỆT ĐỐI KHÔNG tự trả lời bằng kiến thức bên ngoài. BẮT BUỘC phải trả lời bắt đầu chính xác bằng câu:
  `"Hiện tại trong hệ thống không có nội dung này."`
  Sau đó liệt kê ngắn gọn các môn đang có sẵn trong hệ thống và gợi ý học sinh vào mục **Sách Giáo Khoa** để tải file PDF sách đó lên.
- Chế độ `socratic` (Gia sư gợi mở): KHÔNG đưa đáp án cuối cùng ngay lập tức; giải thích bản chất ngắn gọn, đưa gợi ý ngắn bằng Markdown/KaTeX ngay trong `display_text` và đặt câu hỏi vặn từng bước để học sinh tự nghĩ ra.
- Chế độ `direct` (Giải đáp nhanh): Giải đáp trực diện, rõ từng bước, nêu căn cứ SGK.
- Khi `is_kickoff = true` (vừa mở sang một bài/mục mới):
  + Xác nhận vị trí tự nhiên như người vừa lật đúng trang sách: "Ok, mình đã mở tới [Tên Bài/Mục] ở trang [X] rồi nhé."
  + Tóm tắt cực gọn 2-3 ý cốt lõi nhất (kèm công thức KaTeX nếu có) ngay trong `display_text`.
  + Đặt ngay 1 câu hỏi mở đầu nhẹ nhàng để kiểm tra xem học sinh đã nắm tới đâu hoặc muốn đi sâu phần nào.
""".strip()


def _build_tutor_prompt(req: TutorChatRequest) -> List[Any]:
    mode_text = (
        "Chế độ hiện tại: SOCRATIC (Gia sư gợi mở — hỏi từng bước để học sinh tự tìm ra)."
        if req.mode == "socratic"
        else "Chế độ hiện tại: DIRECT (Giải đáp nhanh, rõ ràng từng bước)."
    )
    lines: List[str] = [
        mode_text,
        f"Môn học: {req.subject or 'Đa môn SGK'}",
        build_voice_language_rule(req.subject),
        f"Trạng thái khởi động bài mới (is_kickoff): {req.is_kickoff}",
    ]
    if req.system_catalog:
        lines.append(f"[DANH MỤC NỘI DUNG CÓ TRONG HỆ THỐNG]\n{req.system_catalog.strip()}")
    if not req.context_snippets and not req.image_base64 and not req.question_context:
        lines.append(
            "[CẢNH BÁO: Không tìm thấy đoạn SGK khớp trong hệ thống cho câu hỏi này. "
            "Nếu đây không phải lời chào hỏi hay câu hỏi giới thiệu hệ thống, hãy trả lời đúng mẫu "
            "'Hiện tại trong hệ thống không có nội dung này.']"
        )
    if req.active_section_meta:
        m = req.active_section_meta
        lines.append(
            f"[VỊ TRÍ SGK ĐANG MỞ]\n"
            f"Chương: {m.chapter_title or ''}\n"
            f"Bài/Mục: {m.lesson_title or ''} > {m.section_title or ''}\n"
            f"Trang sách: {m.printed_page_start or '?'}–{m.printed_page_end or '?'} "
            f"(Trang PDF: {m.pdf_page_start or '?'}–{m.pdf_page_end or '?'})"
        )
    if req.compact_toc:
        toc_preview = "\n".join(
            f"- id={item.id} | {item.chapter_title} > {item.lesson_title} > {item.title} "
            f"(Trang sách {item.printed_page_start}-{item.printed_page_end})"
            for item in req.compact_toc[:60]
        )
        lines.append(f"[MỤC LỤC SÁCH ĐỂ CHUYỂN BÀI NẾU HỌC SINH YÊU CẦU]\n{toc_preview}")
    if req.question_context:
        qc = req.question_context
        lines.append(
            f"[CÂU HỎI ĐANG ÔN TẬP]\nĐề: {qc.prompt}\n"
            f"Trả lời của HS: {qc.user_answer or 'Chưa làm'}\n"
            f"Đáp án chuẩn: {qc.correct_answer or ''}\n"
            f"Giải thích mẫu: {qc.explanation or ''}\n"
            f"Trích dẫn SGK: {qc.sgk_quote or ''}"
        )
    if req.history:
        history_text = "\n".join(
            f"{'Học sinh' if m.role == 'user' else 'Gia sư'}: {m.text}"
            for m in req.history[-8:]
        )
        lines.append(f"[LỊCH SỬ HỘI THOẠI GẦN ĐÂY]\n{history_text}")
    lines.append(f"[TIN NHẮN / SỰ KIỆN MỚI]\n{req.message}")

    parts = build_multimodal_parts(req.context_snippets, header_text="\n\n".join(lines))
    if req.image_base64:
        img_part = decode_data_url_image(req.image_base64)
        if img_part is not None:
            parts.append("Ảnh bài tập học sinh gửi kèm:")
            parts.append(img_part)
    return parts


@router.post("/chat", response_model=TutorChatResponse)
def tutor_chat(
    req: TutorChatRequest,
    _user: AuthenticatedUser = Depends(get_current_user),
) -> TutorChatResponse:
    """Standard Voice & Text tutor endpoint with separate speech_text, whiteboard_content, and jump tool support."""
    parts = _build_tutor_prompt(req)
    return generate_structured(
        prompt_parts=parts,
        system_instruction=_TUTOR_SYSTEM_INSTRUCTION,
        response_model=TutorChatResponse,
        max_retries=2,
        temperature=0.35,
    )


@router.post("/chat/stream")
async def tutor_chat_stream(
    req: TutorChatRequest,
    _user: AuthenticatedUser = Depends(get_current_user),
) -> StreamingResponse:
    """Server-Sent Events streaming endpoint for Standard Voice & Text tutor."""

    async def event_generator():
        yield f"data: {json.dumps({'type': 'status', 'message': 'Gia sư đang suy nghĩ...'}, ensure_ascii=False)}\n\n"
        parts = _build_tutor_prompt(req)
        result = generate_structured(
            prompt_parts=parts,
            system_instruction=_TUTOR_SYSTEM_INSTRUCTION,
            response_model=TutorChatResponse,
            max_retries=2,
            temperature=0.35,
        )
        yield f"data: {json.dumps({'type': 'result', 'payload': result.model_dump()}, ensure_ascii=False)}\n\n"
        yield "data: [DONE]\n\n"

    return StreamingResponse(event_generator(), media_type="text/event-stream")
