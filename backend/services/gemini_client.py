import base64
import json
import re
from typing import Any, Dict, List, Optional, Type, TypeVar

from fastapi import HTTPException
from google import genai
from google.genai import types
from pydantic import BaseModel, ValidationError

from config import settings
from models.schemas import SnippetInput

T = TypeVar("T", bound=BaseModel)

MODEL_FALLBACK_CHAIN: List[str] = [
    "gemini-2.5-flash",
    "gemini-2.5-flash-lite",
    "gemini-2.0-flash",
]

_LOW_QUOTA_DEPRECATED_MODELS = {
    "gemini-3.5-flash",
    "gemini-3.6-flash",
}

_STRIPPED_SCHEMA_KEYS = {
    "additionalProperties",
    "additional_properties",
    "$schema",
    "title",
}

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


def clean_gemini_schema(schema: Any) -> Any:
    """
    Recursively remove keys rejected by Gemini API response_schema (`additionalProperties`,
    `additional_properties`, `$schema`, `title`) across dicts and nested lists/defs.
    """
    if isinstance(schema, list):
        return [clean_gemini_schema(item) for item in schema]
    if not isinstance(schema, dict):
        return schema

    cleaned: Dict[str, Any] = {}
    for key, val in schema.items():
        if key in _STRIPPED_SCHEMA_KEYS:
            continue
        cleaned[key] = clean_gemini_schema(val)
    return cleaned


def _build_model_chain() -> List[str]:
    """
    Prioritize the free-tier resilient fallback chain starting at `gemini-2.5-flash`,
    avoiding deprecated/20-RPD models like `gemini-3.5-flash` or `gemini-3.6-flash`.
    """
    chain: List[str] = []
    configured = (settings.gemini_model or "").strip()
    if configured and configured not in _LOW_QUOTA_DEPRECATED_MODELS and configured not in chain:
        chain.append(configured)
    for model_name in MODEL_FALLBACK_CHAIN:
        if model_name not in chain:
            chain.append(model_name)
    return chain


def _extract_error_status_and_reason(exc: Exception) -> tuple[Optional[int], str]:
    code = getattr(exc, "code", None)
    if not isinstance(code, int):
        code = getattr(exc, "status_code", None)
    msg = str(exc or "")
    upper = msg.upper()
    if code is None:
        if "400" in upper or "INVALID_ARGUMENT" in upper or "UNKNOWN NAME" in upper:
            code = 400
        elif "429" in upper or "RESOURCE_EXHAUSTED" in upper or "QUOTA" in upper:
            code = 429
        elif "503" in upper or "UNAVAILABLE" in upper or "OVERLOADED" in upper:
            code = 503
        elif "404" in upper or "NOT_FOUND" in upper:
            code = 404
    return (int(code) if isinstance(code, int) else None), msg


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


def generate_with_fallback(
    prompt_parts: List[Any],
    system_instruction: str,
    response_schema: Any = None,
    temperature: float = 0.2,
    max_output_tokens: int = 8192,
    response_mime_type: Optional[str] = None,
) -> Any:
    """
    Shared Gemini API caller with automatic model switching across `MODEL_FALLBACK_CHAIN`
    on `429 RESOURCE_EXHAUSTED` / `503` and IMMEDIATE fail-fast on `400 INVALID_ARGUMENT`.
    """
    client = get_gemini_client()

    cleaned_schema: Any = None
    if response_schema is not None:
        if isinstance(response_schema, type) and issubclass(response_schema, BaseModel):
            cleaned_schema = clean_gemini_schema(response_schema.model_json_schema())
        elif isinstance(response_schema, dict):
            cleaned_schema = clean_gemini_schema(response_schema)
        else:
            cleaned_schema = response_schema

    cfg_kwargs: Dict[str, Any] = {
        "system_instruction": system_instruction,
        "temperature": temperature,
        "max_output_tokens": max_output_tokens,
    }
    if response_mime_type:
        cfg_kwargs["response_mime_type"] = response_mime_type
    elif cleaned_schema is not None:
        cfg_kwargs["response_mime_type"] = "application/json"

    if cleaned_schema is not None:
        cfg_kwargs["response_schema"] = cleaned_schema

    config = types.GenerateContentConfig(**cfg_kwargs)
    model_chain = _build_model_chain()

    hit_quota = False
    last_exc: Optional[Exception] = None

    for model_name in model_chain:
        try:
            return client.models.generate_content(
                model=model_name,
                contents=prompt_parts,
                config=config,
            )
        except HTTPException:
            raise
        except Exception as exc:
            code, msg = _extract_error_status_and_reason(exc)
            last_exc = exc

            # Never retry or burn extra quota on 400 INVALID_ARGUMENT / malformed schema
            if code == 400 or "INVALID_ARGUMENT" in msg.upper() or "UNKNOWN NAME" in msg.upper():
                raise HTTPException(
                    status_code=400,
                    detail=f"Lỗi dữ liệu gửi Gemini API (400 INVALID_ARGUMENT): {msg[:400]}",
                )

            if code == 429 or "RESOURCE_EXHAUSTED" in msg.upper() or "QUOTA" in msg.upper():
                hit_quota = True
                continue

            if code in (404, 503) or "UNAVAILABLE" in msg.upper() or "OVERLOADED" in msg.upper():
                continue

            # Other unexpected provider error: try remaining fallback models once
            continue

    if hit_quota:
        raise HTTPException(
            status_code=429,
            detail=(
                "Tất cả các model AI miễn phí (gemini-2.5-flash, gemini-2.5-flash-lite, gemini-2.0-flash) "
                "đều đang chạm giới hạn lượt dùng (429 RESOURCE_EXHAUSTED). "
                "Vui lòng đợi vài phút rồi thử lại hoặc đổi GEMINI_API_KEY mới trên server Backend."
            ),
        )

    raise HTTPException(
        status_code=503,
        detail=f"Không thể kết nối tới Gemini API lúc này. Chi tiết: {str(last_exc)[:350]}",
    )


def generate_structured(
    prompt_parts: List[Any],
    system_instruction: str,
    response_model: Type[T],
    max_retries: int = 1,
    temperature: float = 0.2,
    max_output_tokens: int = 8192,
) -> T:
    """Call Gemini with sanitized structured JSON schema and model fallback chain."""
    last_error: Optional[Exception] = None
    working_parts = list(prompt_parts)

    for attempt in range(max_retries + 1):
        try:
            response = generate_with_fallback(
                prompt_parts=working_parts,
                system_instruction=system_instruction,
                response_schema=response_model,
                temperature=temperature,
                max_output_tokens=max_output_tokens,
                response_mime_type="application/json",
            )
            raw_text = getattr(response, "text", None) or ""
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
            # Propagate 400 / 429 / 503 immediately without useless retries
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
