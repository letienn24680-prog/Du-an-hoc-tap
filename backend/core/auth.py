import base64
import hashlib
import hmac
import json
import time
from typing import Any, Dict, List, Optional, Tuple

import httpx
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel

from config import settings

_bearer_scheme = HTTPBearer(auto_error=False)


class AuthenticatedUser(BaseModel):
    user_id: str
    email: str = ""
    access_token: str = ""


def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _b64url_decode(val: str) -> bytes:
    padded = val + "=" * (-len(val) % 4)
    return base64.urlsafe_b64decode(padded.encode("ascii"))


def create_signed_test_jwt(
    user_id: str,
    email: str = "",
    expires_in: int = 3600,
    secret: Optional[str] = None,
) -> str:
    """Create a standard HS256 JWT signed with Supabase JWT secret or process test secret."""
    key = secret or settings.supabase_jwt_secret or settings.live_ws_token_secret
    header = _b64url_encode(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode("utf-8"))
    payload = _b64url_encode(
        json.dumps(
            {
                "sub": user_id,
                "email": email,
                "role": "authenticated",
                "exp": int(time.time()) + expires_in,
            },
            separators=(",", ":"),
        ).encode("utf-8")
    )
    signing_input = f"{header}.{payload}".encode("ascii")
    sig = hmac.new(key.encode("utf-8"), signing_input, hashlib.sha256).digest()
    return f"{header}.{payload}.{_b64url_encode(sig)}"


def _decode_hs256_jwt(token: str, secret: str) -> Optional[Dict[str, Any]]:
    try:
        parts = token.split(".")
        if len(parts) != 3:
            return None
        header_b64, payload_b64, sig_b64 = parts
        header = json.loads(_b64url_decode(header_b64).decode("utf-8"))
        if header.get("alg") != "HS256":
            return None
        signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
        expected_sig = _b64url_encode(hmac.new(secret.encode("utf-8"), signing_input, hashlib.sha256).digest())
        if not hmac.compare_digest(sig_b64, expected_sig):
            return None
        payload = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
        exp = payload.get("exp")
        if exp is not None and int(exp) < int(time.time()):
            return None
        if not payload.get("sub"):
            return None
        return payload
    except Exception:
        return None


def _verify_via_supabase_auth(token: str) -> Optional[AuthenticatedUser]:
    if not settings.supabase_configured:
        return None
    try:
        with httpx.Client(timeout=8.0) as client:
            resp = client.get(
                f"{settings.supabase_url}/auth/v1/user",
                headers={
                    "Authorization": f"Bearer {token}",
                    "apikey": settings.supabase_anon_key,
                },
            )
        if resp.status_code != 200:
            return None
        data = resp.json()
        uid = data.get("id")
        if not uid:
            return None
        return AuthenticatedUser(
            user_id=str(uid),
            email=str(data.get("email") or ""),
            access_token=token,
        )
    except Exception:
        return None


def verify_bearer_token(token: str) -> Optional[AuthenticatedUser]:
    """Verify JWT strictly via Supabase JWT secret / local HMAC secret or Supabase Auth endpoint."""
    if not token:
        return None

    secret = settings.supabase_jwt_secret or settings.live_ws_token_secret
    claims = _decode_hs256_jwt(token, secret)
    if claims:
        return AuthenticatedUser(
            user_id=str(claims["sub"]),
            email=str(claims.get("email") or ""),
            access_token=token,
        )

    # Fallback for ES256 / Supabase-hosted JWT when SUPABASE_URL + SUPABASE_ANON_KEY are configured
    if settings.supabase_configured:
        return _verify_via_supabase_auth(token)

    return None


def require_authenticated_user(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(_bearer_scheme),
) -> AuthenticatedUser:
    """
    Strict JWT dependency: always returns 401 if Authorization Bearer token is missing or invalid.
    Never trusts user_id passed in JSON body or query string.
    """
    if not credentials or not credentials.credentials:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Vui lòng đăng nhập tài khoản để truy cập dữ liệu đám mây.",
        )
    user = verify_bearer_token(credentials.credentials)
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Phiên đăng nhập đã hết hạn hoặc token không hợp lệ.",
        )
    return user


def get_current_user(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(_bearer_scheme),
) -> AuthenticatedUser:
    """
    Dependency for AI business endpoints:
    - Enforces Bearer JWT whenever `settings.require_auth` is True OR Authorization header is provided.
    - Never uses SUPABASE_SERVICE_ROLE_KEY or trusts client-supplied user_id fields.
    """
    if credentials and credentials.credentials:
        user = verify_bearer_token(credentials.credentials)
        if not user:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Token xác thực không hợp lệ hoặc đã hết hạn.",
            )
        return user

    if settings.require_auth:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Yêu cầu đăng nhập tài khoản (Authorization Bearer token).",
        )

    return AuthenticatedUser(user_id="local_dev", email="", access_token="")


class UserSupabaseRestClient:
    """
    Per-request PostgREST client authenticated exclusively with the caller's own Supabase JWT.
    Postgres RLS enforces `(select auth.uid()) = user_id` on every query.
    """

    def __init__(self, user: AuthenticatedUser) -> None:
        self.user = user
        self.base_url = f"{settings.supabase_url}/rest/v1"
        self.headers = {
            "Authorization": f"Bearer {user.access_token}",
            "apikey": settings.supabase_anon_key,
            "Content-Type": "application/json",
            "Prefer": "return=representation",
        }

    def select(self, table: str, params: Dict[str, str]) -> List[Dict[str, Any]]:
        with httpx.Client(timeout=10.0) as client:
            resp = client.get(f"{self.base_url}/{table}", headers=self.headers, params=params)
        if resp.status_code >= 400:
            raise HTTPException(status_code=resp.status_code, detail=resp.text)
        return resp.json()

    def upsert(self, table: str, payload: Dict[str, Any], on_conflict: str) -> Dict[str, Any]:
        headers = {
            **self.headers,
            "Prefer": "resolution=merge-duplicates,return=representation",
        }
        with httpx.Client(timeout=10.0) as client:
            resp = client.post(
                f"{self.base_url}/{table}",
                headers=headers,
                params={"on_conflict": on_conflict},
                json=payload,
            )
        if resp.status_code >= 400:
            raise HTTPException(status_code=resp.status_code, detail=resp.text)
        rows = resp.json()
        return rows[0] if isinstance(rows, list) and rows else payload

    def delete(self, table: str, params: Dict[str, str]) -> None:
        with httpx.Client(timeout=10.0) as client:
            resp = client.delete(f"{self.base_url}/{table}", headers=self.headers, params=params)
        if resp.status_code >= 400:
            raise HTTPException(status_code=resp.status_code, detail=resp.text)

    def insert(self, table: str, payload: Any) -> List[Dict[str, Any]]:
        with httpx.Client(timeout=15.0) as client:
            resp = client.post(
                f"{self.base_url}/{table}",
                headers=self.headers,
                json=payload,
            )
        if resp.status_code >= 400:
            raise HTTPException(status_code=resp.status_code, detail=resp.text)
        rows = resp.json()
        return rows if isinstance(rows, list) else [rows]

    def update(self, table: str, params: Dict[str, str], payload: Dict[str, Any]) -> List[Dict[str, Any]]:
        with httpx.Client(timeout=15.0) as client:
            resp = client.patch(
                f"{self.base_url}/{table}",
                headers=self.headers,
                params=params,
                json=payload,
            )
        if resp.status_code >= 400:
            raise HTTPException(status_code=resp.status_code, detail=resp.text)
        rows = resp.json()
        return rows if isinstance(rows, list) else [rows]

    def download_storage_object(self, bucket: str, storage_path: str) -> bytes:
        """Download an object from private Supabase Storage using ONLY caller's Bearer JWT."""
        clean_path = storage_path.lstrip("/")
        url = f"{settings.supabase_url}/storage/v1/object/authenticated/{bucket}/{clean_path}"
        headers = {
            "Authorization": f"Bearer {self.user.access_token}",
            "apikey": settings.supabase_anon_key,
        }
        with httpx.Client(timeout=60.0) as client:
            resp = client.get(url, headers=headers)
        if resp.status_code >= 400:
            raise HTTPException(
                status_code=resp.status_code,
                detail=f"Không thể tải tệp PDF từ Private Storage: {resp.text}",
            )
        return resp.content


def get_user_supabase(
    user: AuthenticatedUser = Depends(require_authenticated_user),
) -> Tuple[AuthenticatedUser, UserSupabaseRestClient]:
    """Dependency returning authenticated user alongside a user-JWT-scoped Supabase client."""
    return user, UserSupabaseRestClient(user)
