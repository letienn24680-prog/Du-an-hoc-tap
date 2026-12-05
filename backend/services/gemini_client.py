import base64
import json
import re
from typing import Any, List, Optional, Type, TypeVar

from fastapi import HTTPException
from google import genai
from google.genai import types
from pydantic import BaseModel, ValidationError

from config import settings
from models.schemas import SnippetInput

T = TypeVar("T", bound=BaseModel)

_LATEX_CONTROL_START_COMMANDS = re.compile(
    r'(?<!\\)\\(frac|forall|flat|frown|theta|tau|times|tilde|to|top|triangle|'
    r'rho|right|rightarrow|Rightarrow|rceil|rfloor|beta|bar|binom|bigcap|bigcup|'
    r'nu|nabla|ne|neq|neg|ni|notin|nexists|natural)\b'
)


def get_gemini_client() -> genai.Client:
    """Create a Gemini client using the server-side API key."""
    if not settings.gemini_api_key:
        raise HTTPException(
            status_code=503,
            detail="Máy chủ chưa cấu hình GEMINI_API_KEY trong file .env của thư mục backend.",
        )
    return genai.Client(api_key=settings.gemini_api_key)


def clean_json_text(raw: str) -> str:
    """Strip markdown fences and repair unescaped LaTeX backslashes inside JSON strings."""
    text = raw.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json|JSON)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
        text = text.strip()

    # Extract outer JSON object/array if wrapped in conversational text
    first_brace = text.find("{")
    last_brace = text.rfind("}")
    if first_brace != -1 and last_brace > first_brace:
        text = text[first_brace : last_brace + 1]

    # Repair common LaTeX commands starting with f, t, r, b, n where a single backslash
    # would otherwise be parsed as JSON \f, \t, \r, \b, \n control characters.
    text = _LATEX_CONTROL_START_COMMANDS.sub(r"\\\\\1", text)

    # Escape any remaining invalid JSON escape sequences (\alpha, \sqrt, \cdot, \le, ...)
    text = re.sub(r'(?<!\\)\\(?!["\\/bfnrtu])', r"\\\\", text)
    return text


def decode_data_url_image(image_base64: str) -> Optional[types.Part]:
    """Convert a data URL or raw base64 image string into a Gemini Part."""
    if not image_base64:
        return None
    mime_type = "image/jpeg"
    b64_payload = image_base64.strip()
    if b64_payload.startswith("data:"):
        header, _, rest = b64_payload.partition(",")
        if not rest:
            return None
        b64_payload = rest
        mime_match = re.match(r"data:([^;]+);base64", header)
        if mime_match:
            mime_type = mime_match.group(1)
    try:
        raw_bytes = base64.b64decode(b64_payload, validate=True)
    except Exception:
        return None
    if not raw_bytes:
        return None
    return types.Part.from_bytes(data=raw_bytes, mime_type=mime_type)


def build_multimodal_parts(snippets: List[SnippetInput], header_text: str = "") -> List[Any]:
    """Build multimodal Gemini content parts from SGK text/image snippets."""
    parts: List[Any] = []
    if header_text:
        parts.append(header_text)

    for idx, snippet in enumerate(snippets, start=1):
        meta_bits = [
            f"Môn: {snippet.subject}" if snippet.subject else "",
            f"Chương: {snippet.chapter}" if snippet.chapter else "",
            f"Bài: {snippet.lesson}" if snippet.lesson else "",
            f"Trang: {snippet.page_number}" if snippet.page_number else "",
            f"Nguồn: {snippet.label or snippet.source_type}",
        ]
        meta_line = " | ".join(bit for bit in meta_bits if bit)
        text_body = (snippet.text or "").strip()
        parts.append(f"[ĐOẠN SGK #{idx}] ({meta_line})\n{text_body}")
        if snippet.image_base64:
            img_part = decode_data_url_image(snippet.image_base64)
            if img_part is not None:
                parts.append(img_part)

    return parts


def generate_structured(
    prompt_parts: List[Any],
    system_instruction: str,
    response_model: Type[T],
    max_retries: int = 2,
    temperature: float = 0.2,
) -> T:
    """Call Gemini with structured JSON output, cleaning and retrying on validation errors."""
    client = get_gemini_client()
    last_error: Optional[Exception] = None
    working_parts = list(prompt_parts)

    for attempt in range(max_retries + 1):
        try:
            response = client.models.generate_content(
                model=settings.gemini_model,
                contents=working_parts,
                config=types.GenerateContentConfig(
                    system_instruction=system_instruction,
                    response_mime_type="application/json",
                    response_schema=response_model,
                    temperature=temperature,
                    max_output_tokens=8192,
                ),
            )
            raw_text = response.text or ""
            if not raw_text and getattr(response, "parsed", None) is not None:
                return response_model.model_validate(response.parsed)

            stripped = raw_text.strip()
            if stripped.startswith("```"):
                stripped = re.sub(r"^```(?:json|JSON)?\s*", "", stripped)
                stripped = re.sub(r"\s*```$", "", stripped).strip()

            try:
                payload = json.loads(stripped)
            except json.JSONDecodeError:
                cleaned = clean_json_text(raw_text)
                payload = json.loads(cleaned)
            return response_model.model_validate(payload)
        except HTTPException:
            raise
        except (json.JSONDecodeError, ValidationError, ValueError) as exc:
            last_error = exc
            if attempt < max_retries:
                working_parts = list(prompt_parts) + [
                    f"Lần xuất trước bị lỗi định dạng JSON/schema ({exc}). "
                    "Hãy trả về DUY NHẤT JSON hợp lệ đúng schema, escape dấu gạch ngược LaTeX thành \\\\."
                ]
                continue
        except Exception as exc:
            last_error = exc
            break

    raise HTTPException(
        status_code=502,
        detail=f"AI không thể tạo kết quả đúng định dạng sau {max_retries + 1} lần thử. Chi tiết: {last_error}",
    )
