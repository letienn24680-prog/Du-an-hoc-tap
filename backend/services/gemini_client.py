"""
Compatibility shim forwarding legacy `services.gemini_client` imports to `services.ai_client` (xKiro OpenAI API).
Zero `google-genai` dependency.
"""

from services.ai_client import (  # noqa: F401
    FALLBACK_MODELS,
    MODEL_FALLBACK_CHAIN,
    build_multimodal_parts,
    clean_gemini_schema,
    clean_json_text,
    clean_schema_for_prompt,
    decode_data_url_image,
    encode_image_bytes,
    generate_structured,
    generate_with_fallback,
    get_ai_client,
    get_gemini_client,
)
