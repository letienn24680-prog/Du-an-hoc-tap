import base64
import hashlib
import hmac
import json
import time
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field

from config import settings
from core.auth import AuthenticatedUser, get_current_user
from models.schemas import CompactTocEntry, QuestionContextInput, SnippetInput
from routers.tutor import build_voice_language_rule

router = APIRouter(prefix="/api/live", tags=["live"])


class LiveTokenRequest(BaseModel):
    mode: str = "socratic"
    subject: Optional[str] = None
    session_id: Optional[str] = None
    context_snippets: List[SnippetInput] = Field(default_factory=list)
    question_context: Optional[QuestionContextInput] = None
    compact_toc: List[CompactTocEntry] = Field(default_factory=list)
    system_catalog: Optional[str] = None


class LiveTokenResponse(BaseModel):
    transport_hint: str
    ephemeral_token: Optional[str] = None
    ws_session_token: str
    ws_path: str
    model: str
    expires_at: int
    gemini_configured: bool


def _sign_ws_token(payload: Dict[str, Any]) -> str:
    raw = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    b64 = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    sig = hmac.new(
        settings.live_ws_token_secret.encode("utf-8"),
        b64.encode("ascii"),
        hashlib.sha256,
    ).hexdigest()
    return f"{b64}.{sig}"


def _verify_ws_token(token: str) -> Optional[Dict[str, Any]]:
    try:
        b64, sig = token.split(".", 1)
        expected = hmac.new(
            settings.live_ws_token_secret.encode("utf-8"),
            b64.encode("ascii"),
            hashlib.sha256,
        ).hexdigest()
        if not hmac.compare_digest(sig, expected):
            return None
        padded = b64 + "=" * (-len(b64) % 4)
        data = json.loads(base64.urlsafe_b64decode(padded).decode("utf-8"))
        if int(data.get("exp", 0)) < int(time.time()):
            return None
        return data
    except Exception:
        return None


def _build_live_system_instruction(
    mode: str,
    subject: Optional[str],
    snippets: List[SnippetInput],
    question_context: Optional[QuestionContextInput],
    compact_toc: List[CompactTocEntry],
    system_catalog: Optional[str] = None,
) -> str:
    pedagogy = (
        "CHẾ ĐỘ GIA SƯ GỢI MỞ (SOCRATIC): Không đọc ngay đáp án cuối cùng. Hãy hỏi gợi mở từng bước ngắn để học sinh tự suy nghĩ."
        if mode == "socratic"
        else "CHẾ ĐỘ GIẢI ĐÁP NHANH: Giải thích trực tiếp, súc tích, nêu rõ từng bước và căn cứ SGK."
    )
    ctx_lines: List[str] = []
    for idx, s in enumerate(snippets[:5], start=1):
        if s.text:
            subj_prefix = f"[{s.subject}] " if s.subject else ""
            ctx_lines.append(f"[SGK #{idx}] {subj_prefix}{s.text.strip()[:900]}")
    if question_context:
        ctx_lines.append(
            f"[CÂU HỎI ĐANG HỎI] {question_context.prompt}\n"
            f"Đáp án HS chọn: {question_context.user_answer or 'Chưa chọn'} | "
            f"Đáp án đúng: {question_context.correct_answer or ''}"
        )
    ctx_block = "\n".join(ctx_lines) if ctx_lines else "Chưa có đoạn SGK đính kèm."

    catalog_block = (
        f"\nDANH MỤC NỘI DUNG CÓ TRONG HỆ THỐNG:\n{system_catalog.strip()}\n"
        if system_catalog
        else ""
    )

    toc_block = ""
    if compact_toc:
        toc_lines = [
            f"- {item.id}: {item.chapter_title} > {item.lesson_title} > {item.title} (tr.{item.printed_page_start})"
            for item in compact_toc[:40]
        ]
        toc_block = "\nMỤC LỤC SÁCH:\n" + "\n".join(toc_lines)

    lang_rule = build_voice_language_rule(subject)
    return (
        f"Bạn là Gia sư AI StudySGK dạy môn {subject or 'Đa môn SGK THPT'} bằng tiếng Việt tự nhiên, ấm áp và rõ ràng.\n"
        f"{lang_rule}\n"
        f"{pedagogy}\n"
        "PHẠM VI TRI THỨC HỆ THỐNG (BẮT BUỘC): Bạn có thể trả lời mọi môn học và bài học đang có trong hệ thống SGK của web (liệt kê ở DANH MỤC NỘI DUNG CÓ TRONG HỆ THỐNG). "
        "Ngoại trừ lời chào hỏi thông thường, nếu học sinh hỏi về môn học, bài học hoặc nội dung KHÔNG có trong hệ thống SGK này, "
        "TUYỆT ĐỐI KHÔNG tự trả lời kiến thức bên ngoài; phải nói rõ: "
        "\"Hiện tại trong hệ thống không có nội dung này. Bạn có thể mở mục Sách Giáo Khoa để tải file PDF sách tương ứng lên nhé.\"\n"
        "QUY TẮC GIỌNG NÓI: Khi nói thành tiếng, TUYỆT ĐỐI KHÔNG đọc ký hiệu LaTeX như 'backslash frac', 'đô la', 'mũ'. "
        "Hãy chuyển mọi công thức sang lời nói tiếng Việt tự nhiên (ví dụ: 'x bình phương cộng hai x', 'phân số a trên b').\n"
        f"{catalog_block}"
        f"NGỮ CẢNH SGK:\n{ctx_block}"
        f"{toc_block}"
    )


@router.post("/token", response_model=LiveTokenResponse)
def issue_live_token(
    req: LiveTokenRequest,
    user: AuthenticatedUser = Depends(get_current_user),
) -> LiveTokenResponse:
    """
    Issue a short-lived signed voice session token scoped to `(user.user_id, session_id)` without
    exposing `XKIRO_API_KEY` or `GEMINI_API_KEY`. Uses `standard_voice` routed cleanly through `/api/tutor/chat` (xKiro API).
    """
    now = int(time.time())
    expires_at = now + 15 * 60

    instruction = _build_live_system_instruction(
        mode=req.mode,
        subject=req.subject,
        snippets=req.context_snippets,
        question_context=req.question_context,
        compact_toc=req.compact_toc,
        system_catalog=req.system_catalog,
    )
    ws_session_token = _sign_ws_token(
        {
            "exp": expires_at,
            "uid": user.user_id,
            "sid": req.session_id or f"ws_{now}",
            "mode": req.mode,
            "subject": req.subject or "",
            "instruction": instruction[:5500],
        }
    )

    return LiveTokenResponse(
        transport_hint="standard_voice",
        ephemeral_token=None,
        ws_session_token=ws_session_token,
        ws_path="/api/live/ws",
        model=settings.xkiro_model,
        expires_at=expires_at,
        gemini_configured=settings.ai_configured,
    )


@router.websocket("/ws")
async def live_audio_proxy(websocket: WebSocket) -> None:
    """
    WebSocket fallback notice endpoint: xKiro uses OpenAI Chat Completions (no Gemini Live bidirectional audio),
    so clients automatically run Standard Voice (Web Speech + /api/tutor/chat via xKiro API).
    """
    token = websocket.query_params.get("token", "")
    claims = _verify_ws_token(token)
    if not claims:
        await websocket.close(code=4401, reason="Invalid or expired session token")
        return

    await websocket.accept()
    try:
        await websocket.send_json(
            {
                "type": "fallback",
                "transport_hint": "standard_voice",
                "message": "Máy chủ đang sử dụng xKiro API; phiên thoại tự động dùng chế độ thoại chuẩn qua /api/tutor/chat.",
            }
        )
    except WebSocketDisconnect:
        return
    finally:
        try:
            await websocket.close(code=1000)
        except Exception:
            pass
