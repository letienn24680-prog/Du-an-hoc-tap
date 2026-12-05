import asyncio
import base64
import hashlib
import hmac
import json
import time
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, WebSocket, WebSocketDisconnect
from google import genai
from google.genai import types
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
        toc_block = "\nMỤC LỤC SÁCH (dùng với tool `jump_to_textbook_section` khi HS muốn chuyển bài/trang):\n" + "\n".join(toc_lines)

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
        "CHUYỂN BÀI RẢNH TAY: Khi học sinh bảo chuyển sang mục/bài/trang khác trong lúc nói chuyện, HÃY GỌI NGAY tool `jump_to_textbook_section`.\n"
        f"{catalog_block}"
        f"NGỮ CẢNH SGK:\n{ctx_block}"
        f"{toc_block}"
    )


def _live_tools() -> List[types.Tool]:
    return [
        types.Tool(
            function_declarations=[
                types.FunctionDeclaration(
                    name="jump_to_textbook_section",
                    description=(
                        "Lật trình xem PDF SGK tới đúng bài, mục, hoặc số trang mà học sinh yêu cầu "
                        "khi đang trò chuyện thoại trực tiếp, đồng thời nạp ngữ cảnh bài mới."
                    ),
                    parameters=types.Schema(
                        type=types.Type.OBJECT,
                        properties={
                            "query": types.Schema(
                                type=types.Type.STRING,
                                description="Tên bài/mục hoặc câu yêu cầu chuyển trang của học sinh",
                            ),
                            "target_section_id": types.Schema(
                                type=types.Type.STRING,
                                description="ID mục lục khớp nhất nếu biết",
                            ),
                            "printed_page": types.Schema(
                                type=types.Type.INTEGER,
                                description="Số trang sách in nếu học sinh nêu cụ thể",
                            ),
                        },
                        required=["query"],
                    ),
                )
            ]
        )
    ]


@router.post("/token", response_model=LiveTokenResponse)
def issue_live_token(
    req: LiveTokenRequest,
    user: AuthenticatedUser = Depends(get_current_user),
) -> LiveTokenResponse:
    """Issue a short-lived ephemeral/session token scoped strictly to `(user.user_id, session_id)` without exposing GEMINI_API_KEY."""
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

    if not settings.gemini_api_key:
        return LiveTokenResponse(
            transport_hint="standard_voice",
            ephemeral_token=None,
            ws_session_token=ws_session_token,
            ws_path="/api/live/ws",
            model=settings.gemini_live_model,
            expires_at=expires_at,
            gemini_configured=False,
        )

    ephemeral_token: Optional[str] = None
    transport_hint = "proxy"
    try:
        client = genai.Client(
            api_key=settings.gemini_api_key,
            http_options={"api_version": "v1alpha"},
        )
        auth_tokens = getattr(client, "auth_tokens", None)
        if auth_tokens is not None and hasattr(auth_tokens, "create"):
            token_obj = auth_tokens.create(
                config={
                    "uses": 3,
                    "expire_time": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(expires_at)),
                    "new_session_expire_time": time.strftime(
                        "%Y-%m-%dT%H:%M:%SZ", time.gmtime(now + 120)
                    ),
                }
            )
            token_name = getattr(token_obj, "name", None)
            if isinstance(token_name, str) and token_name and token_name != settings.gemini_api_key:
                ephemeral_token = token_name
                transport_hint = "ephemeral"
    except Exception:
        ephemeral_token = None
        transport_hint = "proxy"

    return LiveTokenResponse(
        transport_hint=transport_hint,
        ephemeral_token=ephemeral_token,
        ws_session_token=ws_session_token,
        ws_path="/api/live/ws",
        model=settings.gemini_live_model,
        expires_at=expires_at,
        gemini_configured=True,
    )


@router.websocket("/ws")
async def live_audio_proxy(websocket: WebSocket) -> None:
    """Backend WebSocket proxy to Gemini Live API with jump_to_textbook_section tool calling."""
    token = websocket.query_params.get("token", "")
    claims = _verify_ws_token(token)
    if not claims:
        await websocket.close(code=4401, reason="Invalid or expired session token")
        return

    await websocket.accept()
    if not settings.gemini_api_key:
        await websocket.send_json(
            {
                "type": "error",
                "message": "Máy chủ chưa cấu hình GEMINI_API_KEY. Đang chuyển sang chế độ thoại dự phòng.",
            }
        )
        await websocket.close(code=1011)
        return

    client = genai.Client(
        api_key=settings.gemini_api_key,
        http_options={"api_version": "v1alpha"},
    )
    live_config = types.LiveConnectConfig(
        response_modalities=[types.Modality.AUDIO],
        tools=_live_tools(),
        system_instruction=types.Content(
            parts=[types.Part.from_text(text=claims.get("instruction", ""))]
        ),
    )

    try:
        async with client.aio.live.connect(
            model=settings.gemini_live_model,
            config=live_config,
        ) as session:
            await websocket.send_json({"type": "ready", "model": settings.gemini_live_model})

            async def forward_from_client() -> None:
                while True:
                    msg = await websocket.receive()
                    if msg.get("type") == "websocket.disconnect":
                        break
                    if msg.get("bytes"):
                        await session.send_realtime_input(
                            audio=types.Blob(
                                data=msg["bytes"],
                                mime_type="audio/pcm;rate=16000",
                            )
                        )
                    elif msg.get("text"):
                        data = json.loads(msg["text"])
                        kind = data.get("type")
                        if kind == "audio" and data.get("data"):
                            pcm = base64.b64decode(data["data"])
                            await session.send_realtime_input(
                                audio=types.Blob(data=pcm, mime_type="audio/pcm;rate=16000")
                            )
                        elif kind in ("text", "context_update") and data.get("text"):
                            await session.send_client_content(
                                turns=types.Content(
                                    role="user",
                                    parts=[types.Part.from_text(text=str(data["text"]))],
                                ),
                                turn_complete=True,
                            )
                        elif kind == "tool_response" and data.get("call_id"):
                            await session.send_tool_response(
                                function_responses=[
                                    types.FunctionResponse(
                                        id=str(data["call_id"]),
                                        name=str(data.get("name") or "jump_to_textbook_section"),
                                        response=data.get("result") or {"ok": True},
                                    )
                                ]
                            )

            async def forward_from_gemini() -> None:
                async for response in session.receive():
                    tool_call = getattr(response, "tool_call", None)
                    if tool_call and getattr(tool_call, "function_calls", None):
                        calls_payload = []
                        for fc in tool_call.function_calls:
                            calls_payload.append(
                                {
                                    "id": getattr(fc, "id", ""),
                                    "name": getattr(fc, "name", ""),
                                    "args": dict(getattr(fc, "args", {}) or {}),
                                }
                            )
                        if calls_payload:
                            await websocket.send_json(
                                {"type": "tool_call", "calls": calls_payload}
                            )

                    server_content = getattr(response, "server_content", None)
                    if not server_content:
                        continue
                    if getattr(server_content, "interrupted", False):
                        await websocket.send_json({"type": "interrupted"})
                    model_turn = getattr(server_content, "model_turn", None)
                    if model_turn and getattr(model_turn, "parts", None):
                        for part in model_turn.parts:
                            inline = getattr(part, "inline_data", None)
                            if inline and getattr(inline, "data", None):
                                b64_audio = base64.b64encode(inline.data).decode("ascii")
                                await websocket.send_json(
                                    {
                                        "type": "audio",
                                        "mime_type": getattr(inline, "mime_type", "audio/pcm;rate=24000"),
                                        "data": b64_audio,
                                    }
                                )
                            text_val = getattr(part, "text", None)
                            if text_val:
                                await websocket.send_json({"type": "text", "text": text_val})
                    if getattr(server_content, "turn_complete", False):
                        await websocket.send_json({"type": "turn_complete"})

            client_task = asyncio.create_task(forward_from_client())
            gemini_task = asyncio.create_task(forward_from_gemini())
            done, pending = await asyncio.wait(
                [client_task, gemini_task],
                return_when=asyncio.FIRST_COMPLETED,
            )
            for task in pending:
                task.cancel()
            for task in done:
                exc = task.exception()
                if exc and not isinstance(exc, WebSocketDisconnect):
                    raise exc
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        try:
            await websocket.send_json(
                {
                    "type": "error",
                    "message": f"Phiên Live Audio gặp sự cố kết nối: {exc}",
                }
            )
        except Exception:
            pass
    finally:
        try:
            await websocket.close()
        except Exception:
            pass
