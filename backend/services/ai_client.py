import base64
import json
import os
import re
from typing import Any, Dict, List, Optional, Tuple, Type, TypeVar

from fastapi import HTTPException
from openai import OpenAI
from pydantic import BaseModel, ValidationError

from config import settings
from models.schemas import SnippetInput

T = TypeVar("T", bound=BaseModel)

FALLBACK_MODELS: List[str] = [
    "google/gemini-2.5-flash",
    "deepseek/deepseek-chat",
    "openai/gpt-4o-mini",
    "qwen/qwen-2.5-72b-instruct",
]

# Backward-compatible alias
MODEL_FALLBACK_CHAIN: List[str] = list(FALLBACK_MODELS)

_TEXT_ONLY_MODELS = {
    "deepseek/deepseek-chat",
}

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


def get_ai_client() -> OpenAI:
    """Create an OpenAI-compatible client targeting the xKiro API gateway."""
    api_key = (
        settings.xkiro_api_key
        or settings.gemini_api_key
        or os.environ.get("XKIRO_API_KEY", "")
        or os.environ.get("GEMINI_API_KEY", "")
    ).strip()
    base_url = (
        settings.xkiro_base_url
        or os.environ.get("XKIRO_BASE_URL", "")
        or "https://api.xkiro.com/v1"
    ).strip().rstrip("/")
    if not api_key:
        raise HTTPException(
            status_code=503,
            detail=(
                "Máy chủ chưa cấu hình XKIRO_API_KEY (hoặc GEMINI_API_KEY) "
                "trong biến môi trường backend."
            ),
        )
    return OpenAI(api_key=api_key, base_url=base_url)


# Backward-compatible alias
get_gemini_client = get_ai_client


def clean_schema_for_prompt(schema: Any) -> Any:
    """
    Recursively remove verbose JSON-schema metadata keys (`additionalProperties`,
    `additional_properties`, `$schema`, `title`) so the embedded JSON contract stays compact.
    """
    if isinstance(schema, list):
        return [clean_schema_for_prompt(item) for item in schema]
    if not isinstance(schema, dict):
        return schema

    cleaned: Dict[str, Any] = {}
    for key, val in schema.items():
        if key in _STRIPPED_SCHEMA_KEYS:
            continue
        cleaned[key] = clean_schema_for_prompt(val)
    return cleaned


# Backward-compatible alias
clean_gemini_schema = clean_schema_for_prompt


def _build_model_chain(has_images: bool = False) -> List[str]:
    """
    Build ordered xKiro model list starting from `XKIRO_MODEL`, followed by `FALLBACK_MODELS`.
    When `has_images=True`, prioritize vision-capable models ahead of text-only models.
    """
    chain: List[str] = []
    configured = (settings.xkiro_model or settings.gemini_model or "").strip()
    if configured and configured not in _LOW_QUOTA_DEPRECATED_MODELS:
        chain.append(configured)
    for model_name in FALLBACK_MODELS:
        if model_name not in chain:
            chain.append(model_name)

    if has_images:
        vision_first = [m for m in chain if m not in _TEXT_ONLY_MODELS]
        text_tail = [m for m in chain if m in _TEXT_ONLY_MODELS]
        return vision_first + text_tail
    return chain


def _extract_error_status_and_reason(exc: Exception) -> Tuple[Optional[int], str]:
    code = getattr(exc, "status_code", None)
    if not isinstance(code, int):
        code = getattr(exc, "code", None)
    if not isinstance(code, int):
        resp = getattr(exc, "response", None)
        resp_code = getattr(resp, "status_code", None)
        if isinstance(resp_code, int):
            code = resp_code

    msg = str(exc or "")
    upper = msg.upper()
    if code is None:
        if "400" in upper or "INVALID_ARGUMENT" in upper or "BAD_REQUEST" in upper or "UNKNOWN NAME" in upper:
            code = 400
        elif "429" in upper or "RATE_LIMIT" in upper or "RESOURCE_EXHAUSTED" in upper or "QUOTA" in upper:
            code = 429
        elif "503" in upper or "UNAVAILABLE" in upper or "OVERLOADED" in upper:
            code = 503
        elif "404" in upper or "NOT_FOUND" in upper or "MODEL_NOT_FOUND" in upper:
            code = 404
    return (int(code) if isinstance(code, int) else None), msg


def _strip_markdown_fences(raw: str) -> str:
    text = (raw or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json|JSON)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
        text = text.strip()
    return text


def clean_json_text(raw: str) -> str:
    """Strip markdown fences and repair unescaped LaTeX backslashes inside JSON strings."""
    text = _strip_markdown_fences(raw)

    # Extract outer JSON object if wrapped in conversational text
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


def encode_image_bytes(raw_bytes: bytes, mime_type: str = "image/jpeg") -> Dict[str, Any]:
    """Encode raw image bytes into an OpenAI Chat Completions `image_url` content block."""
    if not raw_bytes:
        raise ValueError("Empty image bytes cannot be encoded.")
    b64_payload = base64.b64encode(raw_bytes).decode("ascii")
    resolved_mime = (mime_type or "image/jpeg").strip() or "image/jpeg"
    return {
        "type": "image_url",
        "image_url": {"url": f"data:{resolved_mime};base64,{b64_payload}"},
    }


def decode_data_url_image(image_base64: str) -> Optional[Dict[str, Any]]:
    """Convert a data URL or raw base64 image string into an OpenAI `image_url` block."""
    if not image_base64:
        return None
    mime_type = "image/jpeg"
    b64_payload = image_base64.strip()
    if b64_payload.startswith("data:"):
        header, _, rest = b64_payload.partition(",")
        if not rest:
            return None
        b64_payload = rest.strip()
        mime_match = re.match(r"data:([^;]+);base64", header)
        if mime_match:
            mime_type = mime_match.group(1)
    try:
        raw_bytes = base64.b64decode(b64_payload, validate=True)
    except Exception:
        return None
    if not raw_bytes:
        return None
    normalized_b64 = base64.b64encode(raw_bytes).decode("ascii")
    return {
        "type": "image_url",
        "image_url": {"url": f"data:{mime_type};base64,{normalized_b64}"},
    }


def build_multimodal_parts(snippets: List[SnippetInput], header_text: str = "") -> List[Any]:
    """Build multimodal content parts (text strings and `image_url` dicts) from SGK snippets."""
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


def _build_user_content(prompt_parts: List[Any]) -> Tuple[Any, bool]:
    """Convert heterogeneous prompt parts into OpenAI user `content` (str or content blocks)."""
    content_blocks: List[Dict[str, Any]] = []
    has_images = False

    for part in prompt_parts:
        if part is None:
            continue
        if isinstance(part, dict) and part.get("type") == "image_url":
            has_images = True
            content_blocks.append(part)
        elif isinstance(part, dict) and part.get("type") == "text":
            text_val = str(part.get("text") or "").strip()
            if text_val:
                content_blocks.append({"type": "text", "text": text_val})
        else:
            text_val = str(part).strip()
            if text_val:
                content_blocks.append({"type": "text", "text": text_val})

    if not content_blocks:
        return "", False

    if not has_images:
        joined = "\n\n".join(block["text"] for block in content_blocks)
        return joined, False

    return content_blocks, True


def _extract_completion_text(response: Any) -> str:
    """Extract text content cleanly from an OpenAI ChatCompletion response object."""
    if isinstance(response, str):
        return response
    choices = getattr(response, "choices", None)
    if choices and len(choices) > 0:
        message = getattr(choices[0], "message", None)
        content = getattr(message, "content", None)
        if isinstance(content, str):
            return content
        if isinstance(content, list):
            chunks: List[str] = []
            for item in content:
                if isinstance(item, str):
                    chunks.append(item)
                elif isinstance(item, dict) and item.get("text"):
                    chunks.append(str(item["text"]))
                elif hasattr(item, "text") and getattr(item, "text"):
                    chunks.append(str(getattr(item, "text")))
            return "\n".join(chunks)
    fallback_text = getattr(response, "text", None)
    return str(fallback_text or "")


def generate_with_fallback(
    prompt_parts: List[Any],
    system_instruction: str,
    response_format_json: bool = False,
    temperature: float = 0.2,
    max_output_tokens: int = 8192,
) -> str:
    """
    Shared xKiro OpenAI Chat Completions caller with automatic fallback across `FALLBACK_MODELS`
    on `404` / `429` / `503` and immediate fail-fast on non-recoverable `400` errors.
    """
    client = get_ai_client()
    user_content, has_images = _build_user_content(prompt_parts)
    messages: List[Dict[str, Any]] = []
    if system_instruction and system_instruction.strip():
        messages.append({"role": "system", "content": system_instruction.strip()})
    messages.append({"role": "user", "content": user_content})

    model_chain = _build_model_chain(has_images=has_images)
    hit_quota = False
    last_exc: Optional[Exception] = None

    for model_name in model_chain:
        kwargs: Dict[str, Any] = {
            "model": model_name,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_output_tokens,
        }
        if response_format_json:
            kwargs["response_format"] = {"type": "json_object"}

        try:
            response = client.chat.completions.create(**kwargs)
            return _extract_completion_text(response)
        except HTTPException:
            raise
        except Exception as exc:
            code, msg = _extract_error_status_and_reason(exc)
            last_exc = exc
            lower_msg = msg.lower()

            # Some gateway models reject response_format with 400 when images are attached;
            # retry that model once without response_format before failing on genuine 400s.
            if code == 400 and response_format_json and (
                "response_format" in lower_msg or "json_object" in lower_msg
            ):
                try:
                    kwargs.pop("response_format", None)
                    response = client.chat.completions.create(**kwargs)
                    return _extract_completion_text(response)
                except Exception as retry_exc:
                    exc = retry_exc
                    code, msg = _extract_error_status_and_reason(retry_exc)
                    last_exc = retry_exc

            if code == 400 or "INVALID_ARGUMENT" in msg.upper() or "UNKNOWN NAME" in msg.upper():
                raise HTTPException(
                    status_code=400,
                    detail=f"Lỗi dữ liệu gửi xKiro API (400 Bad Request): {msg[:400]}",
                )

            if code == 429 or "RATE_LIMIT" in msg.upper() or "RESOURCE_EXHAUSTED" in msg.upper() or "QUOTA" in msg.upper():
                hit_quota = True
                continue

            if code in (404, 503) or "NOT_FOUND" in msg.upper() or "UNAVAILABLE" in msg.upper() or "OVERLOADED" in msg.upper():
                continue

            # Other transient provider error: switch to next fallback model
            continue

    if hit_quota:
        raise HTTPException(
            status_code=429,
            detail=(
                f"Tất cả các model AI dự phòng ({', '.join(FALLBACK_MODELS)}) "
                "đều đang chạm giới hạn lượt dùng (429). Vui lòng đợi vài giây rồi thử lại "
                "hoặc kiểm tra hạn mức XKIRO_API_KEY."
            ),
        )

    raise HTTPException(
        status_code=503,
        detail=f"Không thể kết nối tới xKiro API ({settings.xkiro_base_url}) lúc này. Chi tiết: {str(last_exc)[:350]}",
    )


def generate_structured(
    prompt_parts: List[Any],
    system_instruction: str,
    response_model: Type[T],
    max_retries: int = 1,
    temperature: float = 0.2,
    max_output_tokens: int = 8192,
) -> T:
    """
    Call xKiro OpenAI Chat Completions with `response_format={"type": "json_object"}` and
    schema instructions in system prompt, then parse & validate via Pydantic `model_validate_json`.
    """
    schema_dict = clean_schema_for_prompt(response_model.model_json_schema())
    schema_json = json.dumps(schema_dict, ensure_ascii=False)
    structured_system_instruction = (
        f"{system_instruction.strip()}\n\n"
        "=== QUY TẮC ĐẦU RA JSON BẮT BUỘC ===\n"
        "- Chỉ trả về DUY NHẤT một đối tượng JSON hợp lệ (không thêm văn bản giải thích ngoài JSON, không bọc markdown).\n"
        "- Mọi dấu gạch ngược trong công thức LaTeX bên trong chuỗi JSON PHẢI được escape thành hai dấu (\\\\frac, \\\\sqrt, \\\\theta...).\n"
        f"- Tuân thủ chính xác cấu trúc JSON Schema sau:\n{schema_json}"
    )

    last_error: Optional[Exception] = None
    working_parts = list(prompt_parts)

    for attempt in range(max_retries + 1):
        try:
            raw_text = generate_with_fallback(
                prompt_parts=working_parts,
                system_instruction=structured_system_instruction,
                response_format_json=True,
                temperature=temperature,
                max_output_tokens=max_output_tokens,
            )
            stripped = _strip_markdown_fences(raw_text)
            try:
                return response_model.model_validate_json(stripped)
            except (ValidationError, ValueError):
                cleaned = clean_json_text(raw_text)
                try:
                    return response_model.model_validate_json(cleaned)
                except (ValidationError, ValueError):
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
