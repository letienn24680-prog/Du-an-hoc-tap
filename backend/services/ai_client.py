import base64
import hashlib
import json
import os
import re
import time
from typing import Any, Dict, List, Optional, Tuple, Type, TypeVar

import httpx
from fastapi import HTTPException
from openai import OpenAI
from pydantic import BaseModel, ValidationError

from config import settings
from models.schemas import SnippetInput

T = TypeVar("T", bound=BaseModel)

PREFERRED_FREE_TEXT_MODELS: List[str] = [
    "qwen/qwen3.5-plus:free",
    "qwen/qwen3.8-omni-flash:free",
    "qwen/qwen3-vl-plus:free",
    "qwen/qwen3.8-max:free",
    "qwen/qwen3.7-plus:free",
    "qwen/qwen3.7-flash:free",
    "qwen/qwen3.5-flash:free",
]

PREFERRED_FREE_VISION_MODELS: List[str] = [
    "qwen/qwen3.8-omni-flash:free",
    "qwen/qwen3-vl-plus:free",
    "qwen/qwen3.5-omni-plus:free",
    "qwen/qwen3.5-omni-flash:free",
    "qwen/qwen3-omni-flash:free",
    "qwen/qwen3.5-plus:free",
]

PREFERRED_FAST_XKIRO_MODELS: List[str] = [
    "deepseek/deepseek-v4.1-flash",
    "google/gemini-4-argon",
    "google/gemini-4-carbon",
    "openai/gpt-6.1-sol",
    "minimax/minimax-m3.1-flash",
]

FALLBACK_MODELS: List[str] = [
    "qwen/qwen3.5-plus:free",
    "qwen/qwen3.8-omni-flash:free",
    "qwen/qwen3-vl-plus:free",
    "deepseek/deepseek-v4.1-flash",
    "google/gemini-4-argon",
    "google/gemini-4-carbon",
    "openai/gpt-6.1-sol",
    "minimax/minimax-m3.1-flash",
]

# Backward-compatible alias
MODEL_FALLBACK_CHAIN: List[str] = list(FALLBACK_MODELS)

_TEXT_ONLY_MODELS = {
    "deepseek/deepseek-v4.1-flash",
    "deepseek/deepseek-chat",
}

_LOW_QUOTA_DEPRECATED_MODELS = {
    "gemini-3.5-flash",
    "gemini-3.6-flash",
}

_NON_CHAT_MODEL_KEYWORDS = (
    "embedding",
    "rerank",
    "tts",
    "whisper",
    "speech",
    "moderation",
    "image-gen",
    "dall-e",
    "flux",
)

_MODELS_CACHE_TTL_SECONDS = 3600.0
_MODELS_CACHE: Dict[Tuple[str, str], Tuple[float, List[str]]] = {}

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


def _resolve_api_key_and_base_url() -> Tuple[str, str]:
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
    return api_key, base_url


def clear_xkiro_models_cache() -> None:
    """Clear the in-memory 1-hour `/v1/models` cache (used in tests or key rotation)."""
    _MODELS_CACHE.clear()


def get_available_xkiro_models(force_refresh: bool = False) -> List[str]:
    """
    Fetch active model IDs from `GET {XKIRO_BASE_URL}/models` with an in-memory 1-hour cache.
    Returns `[]` on network/HTTP error so requests gracefully fall back to `FALLBACK_MODELS`.
    """
    api_key, base_url = _resolve_api_key_and_base_url()
    if not api_key:
        return []

    key_hash = hashlib.sha256(api_key.encode("utf-8")).hexdigest()[:16]
    cache_key = (base_url, key_hash)
    now = time.monotonic()

    cached = _MODELS_CACHE.get(cache_key)
    if not force_refresh and cached is not None:
        cached_at, cached_models = cached
        if (now - cached_at) < _MODELS_CACHE_TTL_SECONDS and cached_models:
            return list(cached_models)

    try:
        resp = httpx.get(
            f"{base_url}/models",
            headers={"Authorization": f"Bearer {api_key}"},
            timeout=10.0,
        )
        if resp.status_code != 200:
            return list(cached[1]) if cached else []

        payload = resp.json()
        raw_items = payload.get("data") if isinstance(payload, dict) else []
        if not isinstance(raw_items, list):
            return list(cached[1]) if cached else []

        seen = set()
        models: List[str] = []
        for item in raw_items:
            if isinstance(item, dict):
                mid = str(item.get("id") or "").strip()
            elif isinstance(item, str):
                mid = item.strip()
            else:
                mid = ""
            if mid and mid not in seen:
                seen.add(mid)
                models.append(mid)

        if models:
            _MODELS_CACHE[cache_key] = (now, models)
            return list(models)
    except Exception:
        pass

    return list(cached[1]) if cached else []


def get_ai_client() -> OpenAI:
    """Create an OpenAI-compatible client targeting the xKiro API gateway."""
    api_key, base_url = _resolve_api_key_and_base_url()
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


def _is_chat_capable_model(model_id: str) -> bool:
    low = model_id.lower()
    return not any(bad in low for bad in _NON_CHAT_MODEL_KEYWORDS)


def _is_likely_vision_model(model_id: str) -> bool:
    low = model_id.lower()
    if model_id in _TEXT_ONLY_MODELS:
        return False
    return any(tok in low for tok in ("-vl", "omni", "vision", "gemini", "gpt-"))


def _build_model_chain(
    has_images: bool = False,
    available_models: Optional[List[str]] = None,
    max_models: int = 12,
) -> List[str]:
    """
    Build smart xKiro model priority list:
    1) Configured `XKIRO_MODEL` if it exists in live `/v1/models`
    2) Free `:free` models (prioritizing vision-capable `:free` models when `has_images=True`)
    3) High-speed xKiro models (`deepseek/deepseek-v4.1-flash`, `google/gemini-4-argon`,
       `google/gemini-4-carbon`, `openai/gpt-6.1-sol`, `minimax/minimax-m3.1-flash`)
       filtered to models actually present in `/v1/models`.
    """
    available = available_models if available_models is not None else get_available_xkiro_models()
    configured = (settings.xkiro_model or settings.gemini_model or "").strip()

    chain: List[str] = []

    def _add(model_name: str) -> None:
        if (
            model_name
            and model_name not in chain
            and len(chain) < max_models
            and _is_chat_capable_model(model_name)
        ):
            chain.append(model_name)

    if available:
        available_set = set(available)

        # 1. Explicit XKIRO_MODEL only if present in live xKiro catalog
        if configured and configured in available_set:
            _add(configured)

        # 2. Free models (:free) in priority order
        free_priority = (
            PREFERRED_FREE_VISION_MODELS if has_images else PREFERRED_FREE_TEXT_MODELS
        )
        for m in free_priority:
            if m in available_set:
                _add(m)

        # Other :free chat models returned by /v1/models
        extra_free = [m for m in available if m.endswith(":free") and _is_chat_capable_model(m)]
        if has_images:
            for m in extra_free:
                if _is_likely_vision_model(m):
                    _add(m)
        for m in extra_free:
            _add(m)

        # 3. High-speed xKiro models verified in /v1/models
        fast_models = list(PREFERRED_FAST_XKIRO_MODELS)
        if has_images:
            fast_models = [m for m in fast_models if _is_likely_vision_model(m)] + [
                m for m in fast_models if not _is_likely_vision_model(m)
            ]
        for m in fast_models:
            if m in available_set:
                _add(m)

        # If catalog returned models but none matched preferred/free lists, include top chat models
        if not chain:
            for m in available:
                _add(m)
                if len(chain) >= max_models:
                    break
        return chain

    # Offline / `/v1/models` unreachable fallback
    if configured and configured not in _LOW_QUOTA_DEPRECATED_MODELS:
        _add(configured)
    for m in FALLBACK_MODELS:
        _add(m)

    if has_images:
        vision_first = [m for m in chain if m not in _TEXT_ONLY_MODELS]
        text_tail = [m for m in chain if m in _TEXT_ONLY_MODELS]
        return (vision_first + text_tail)[:max_models]

    return chain[:max_models]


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
        elif "402" in upper or "PAYMENT_REQUIRED" in upper or "INSUFFICIENT" in upper or "CREDITS" in upper:
            code = 402
        elif "403" in upper or "FORBIDDEN" in upper or "TIER" in upper or "NOT_ALLOWED" in upper:
            code = 403
        elif "429" in upper or "RATE_LIMIT" in upper or "RESOURCE_EXHAUSTED" in upper or "QUOTA" in upper:
            code = 429
        elif "503" in upper or "UNAVAILABLE" in upper or "OVERLOADED" in upper:
            code = 503
        elif "404" in upper or "NOT_FOUND" in upper or "DOES NOT EXIST" in upper or "MODEL_NOT_FOUND" in upper:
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
    Shared xKiro OpenAI Chat Completions caller with live `/v1/models` discovery and
    automatic failover on `404` / `402` / `403` / `429` / `503` (fail-fast on malformed `400`).
    """
    client = get_ai_client()
    user_content, has_images = _build_user_content(prompt_parts)
    messages: List[Dict[str, Any]] = []
    if system_instruction and system_instruction.strip():
        messages.append({"role": "system", "content": system_instruction.strip()})
    messages.append({"role": "user", "content": user_content})

    model_chain = _build_model_chain(has_images=has_images)
    hit_quota = False
    hit_tier_gate = False
    tried_models: List[str] = []
    last_exc: Optional[Exception] = None

    for model_name in model_chain:
        tried_models.append(model_name)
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

            # Retry same model once without response_format if gateway/model rejects json_object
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
                    lower_msg = msg.lower()
                    last_exc = retry_exc

            # If a text model rejects image_url with 400, rotate to next model in chain
            if code == 400 and has_images and any(
                tok in lower_msg for tok in ("image", "vision", "multimodal", "image_url")
            ):
                continue

            if code == 400 or "INVALID_ARGUMENT" in msg.upper() or "UNKNOWN NAME" in msg.upper():
                raise HTTPException(
                    status_code=400,
                    detail=f"Lỗi dữ liệu gửi xKiro API (400 Bad Request): {msg[:400]}",
                )

            if code == 429 or "RATE_LIMIT" in msg.upper() or "RESOURCE_EXHAUSTED" in msg.upper() or "QUOTA" in msg.upper():
                hit_quota = True
                continue

            if code in (402, 403):
                hit_tier_gate = True
                continue

            if code in (404, 503) or "NOT_FOUND" in msg.upper() or "DOES NOT EXIST" in msg.upper() or "UNAVAILABLE" in msg.upper() or "OVERLOADED" in msg.upper():
                continue

            # Other transient provider error: switch to next fallback model
            continue

    tried_summary = ", ".join(tried_models)
    if hit_quota:
        raise HTTPException(
            status_code=429,
            detail=(
                f"Tất cả các model AI đã thử ({tried_summary}) đều đang chạm giới hạn lượt dùng (429). "
                "Vui lòng đợi vài giây rồi thử lại hoặc kiểm tra hạn mức XKIRO_API_KEY."
            ),
        )

    if hit_tier_gate:
        raise HTTPException(
            status_code=402,
            detail=(
                f"Các model xKiro khả dụng ({tried_summary}) yêu cầu gói cao hơn hoặc hết credit (402/403). "
                f"Chi tiết: {str(last_exc)[:300]}"
            ),
        )

    _, base_url = _resolve_api_key_and_base_url()
    raise HTTPException(
        status_code=503,
        detail=(
            f"Không thể kết nối tới xKiro API ({base_url}) qua các model ({tried_summary}). "
            f"Chi tiết: {str(last_exc)[:350]}"
        ),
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
            # Propagate 400 / 402 / 429 / 503 immediately without useless retries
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
