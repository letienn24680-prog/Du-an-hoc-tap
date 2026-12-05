import os
import secrets
from pathlib import Path
from typing import List
from dotenv import load_dotenv

# Load .env from backend/ first, then project root if present
_BACKEND_DIR = Path(__file__).resolve().parent
_ROOT_DIR = _BACKEND_DIR.parent
load_dotenv(_ROOT_DIR / ".env")
load_dotenv(_BACKEND_DIR / ".env", override=True)


DEFAULT_ALLOWED_ORIGINS = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "https://studysgkthd.vercel.app",
]


def _parse_origins(raw: str) -> List[str]:
    items = [origin.strip().rstrip("/") for origin in raw.split(",") if origin.strip()]
    return items or list(DEFAULT_ALLOWED_ORIGINS)


class Settings:
    """Application settings loaded strictly from server-side environment variables.
    NEVER loads or uses SUPABASE_SERVICE_ROLE_KEY so Postgres RLS stays enforced per user JWT.
    """

    def __init__(self) -> None:
        self.xkiro_api_key: str = (
            os.getenv("XKIRO_API_KEY", "").strip()
            or os.getenv("GEMINI_API_KEY", "").strip()
        )
        self.xkiro_base_url: str = (
            os.getenv("XKIRO_BASE_URL", "https://api.xkiro.com/v1").strip().rstrip("/")
            or "https://api.xkiro.com/v1"
        )
        self.xkiro_model: str = (
            os.getenv("XKIRO_MODEL", "google/gemini-2.5-flash").strip()
            or "google/gemini-2.5-flash"
        )
        # Backward-compatible aliases so existing tests/health callers continue working cleanly
        self.gemini_api_key: str = self.xkiro_api_key
        self.gemini_model: str = self.xkiro_model
        self.gemini_live_model: str = (
            os.getenv("GEMINI_LIVE_MODEL", "").strip() or self.xkiro_model
        )
        self.allowed_origins: List[str] = _parse_origins(
            os.getenv(
                "ALLOWED_ORIGINS",
                ",".join(DEFAULT_ALLOWED_ORIGINS),
            )
        )
        self.supabase_url: str = (
            os.getenv("SUPABASE_URL", "").strip()
            or os.getenv("VITE_SUPABASE_URL", "").strip()
        ).rstrip("/")
        self.supabase_anon_key: str = (
            os.getenv("SUPABASE_ANON_KEY", "").strip()
            or os.getenv("VITE_SUPABASE_ANON_KEY", "").strip()
        )
        self.supabase_jwt_secret: str = os.getenv("SUPABASE_JWT_SECRET", "").strip()
        # Fallback random secret per process if not configured (never logged or returned)
        self.live_ws_token_secret: str = (
            os.getenv("LIVE_WS_TOKEN_SECRET", "").strip() or secrets.token_hex(32)
        )
        raw_req_auth = os.getenv("REQUIRE_AUTH", "").strip().lower()
        self.require_auth: bool = (
            raw_req_auth in ("1", "true", "yes")
            or bool(self.supabase_url and self.supabase_anon_key)
        )

    @property
    def ai_api_key(self) -> str:
        return (self.xkiro_api_key or self.gemini_api_key).strip()

    @property
    def ai_configured(self) -> bool:
        return bool(self.ai_api_key)

    @property
    def supabase_configured(self) -> bool:
        return bool(self.supabase_url and self.supabase_anon_key)


settings = Settings()
