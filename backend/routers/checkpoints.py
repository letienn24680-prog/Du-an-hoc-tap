from datetime import datetime, timezone
from threading import Lock
from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from config import settings
from core.auth import AuthenticatedUser, UserSupabaseRestClient, require_authenticated_user

router = APIRouter(prefix="/api/checkpoints", tags=["checkpoints"])

CheckpointItemType = Literal[
    "textbook_pdf",
    "clean_notebook",
    "quiz_attempt",
    "study_guide",
    "voice_session",
    "flashcard_deck",
    "feynman_session",
]

CheckpointStatus = Literal["in_progress", "completed"]


class CheckpointUpsertRequest(BaseModel):
    # Note: Any spoofed user_id sent by client is intentionally ignored; server uses JWT user.user_id ONLY.
    item_type: CheckpointItemType
    item_id: str = Field(min_length=1, max_length=128)
    textbook_id: Optional[str] = None
    title: str = Field(min_length=1, max_length=300)
    subtitle: str = Field(default="", max_length=300)
    progress_percent: int = Field(default=0, ge=0, le=100)
    status: CheckpointStatus = "in_progress"
    checkpoint_data: Dict[str, Any] = Field(default_factory=dict)
    client_version: int = Field(default=0, ge=0)
    force_overwrite: bool = False


class CheckpointRecord(BaseModel):
    id: str
    user_id: str
    item_type: CheckpointItemType
    item_id: str
    textbook_id: Optional[str] = None
    title: str
    subtitle: str
    progress_percent: int
    status: CheckpointStatus
    checkpoint_data: Dict[str, Any]
    version: int
    updated_at: str


# Thread-safe in-memory per-user fallback store (used when remote Supabase URL is not configured in tests)
_MEM_LOCK = Lock()
_MEM_STORE: Dict[str, Dict[str, CheckpointRecord]] = {}


def _composite_key(item_type: str, item_id: str) -> str:
    return f"{item_type}::{item_id}"


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _upsert_local(user: AuthenticatedUser, req: CheckpointUpsertRequest) -> CheckpointRecord:
    key = _composite_key(req.item_type, req.item_id)
    with _MEM_LOCK:
        user_bucket = _MEM_STORE.setdefault(user.user_id, {})
        existing = user_bucket.get(key)

        if (
            existing is not None
            and req.client_version > 0
            and req.client_version < existing.version
            and not req.force_overwrite
        ):
            raise HTTPException(
                status_code=409,
                detail={
                    "message": "Tài khoản này vừa có tiến trình mới hơn trên thiết bị khác.",
                    "server_checkpoint": existing.model_dump(),
                },
            )

        next_version = (existing.version + 1) if existing else 1
        rec = CheckpointRecord(
            id=existing.id if existing else f"chk_{len(user_bucket) + 1}_{req.item_id[:12]}",
            user_id=user.user_id,
            item_type=req.item_type,
            item_id=req.item_id,
            textbook_id=req.textbook_id,
            title=req.title.strip(),
            subtitle=req.subtitle.strip(),
            progress_percent=req.progress_percent,
            status=req.status,
            checkpoint_data=req.checkpoint_data,
            version=next_version,
            updated_at=_now_iso(),
        )
        user_bucket[key] = rec
        return rec


@router.get("", response_model=List[CheckpointRecord])
def list_checkpoints(
    status_filter: Optional[CheckpointStatus] = Query(default=None, alias="status"),
    item_type: Optional[CheckpointItemType] = Query(default=None),
    user: AuthenticatedUser = Depends(require_authenticated_user),
) -> List[CheckpointRecord]:
    """Return ONLY the authenticated user's checkpoints sorted by updated_at DESC."""
    if settings.supabase_configured:
        rest = UserSupabaseRestClient(user)
        params: Dict[str, str] = {
            "select": "*",
            "order": "updated_at.desc",
        }
        if status_filter:
            params["status"] = f"eq.{status_filter}"
        if item_type:
            params["item_type"] = f"eq.{item_type}"
        rows = rest.select("learning_checkpoints", params)
        return [CheckpointRecord(**row) for row in rows]

    with _MEM_LOCK:
        items = list(_MEM_STORE.get(user.user_id, {}).values())
    if status_filter:
        items = [x for x in items if x.status == status_filter]
    if item_type:
        items = [x for x in items if x.item_type == item_type]
    items.sort(key=lambda x: x.updated_at, reverse=True)
    return items


@router.get("/{item_type}/{item_id}", response_model=Optional[CheckpointRecord])
def get_single_checkpoint(
    item_type: CheckpointItemType,
    item_id: str,
    user: AuthenticatedUser = Depends(require_authenticated_user),
) -> Optional[CheckpointRecord]:
    """Fetch single checkpoint for `(auth.uid(), item_type, item_id)` cleanly."""
    if settings.supabase_configured:
        rest = UserSupabaseRestClient(user)
        rows = rest.select(
            "learning_checkpoints",
            {
                "select": "*",
                "item_type": f"eq.{item_type}",
                "item_id": f"eq.{item_id}",
                "limit": "1",
            },
        )
        return CheckpointRecord(**rows[0]) if rows else None

    with _MEM_LOCK:
        return _MEM_STORE.get(user.user_id, {}).get(_composite_key(item_type, item_id))


@router.put("/upsert", response_model=CheckpointRecord)
def upsert_checkpoint(
    req: CheckpointUpsertRequest,
    user: AuthenticatedUser = Depends(require_authenticated_user),
) -> CheckpointRecord:
    """Upsert checkpoint strictly under JWT `user.user_id` with Optimistic Locking."""
    if settings.supabase_configured:
        rest = UserSupabaseRestClient(user)
        existing_rows = rest.select(
            "learning_checkpoints",
            {
                "select": "*",
                "item_type": f"eq.{req.item_type}",
                "item_id": f"eq.{req.item_id}",
                "limit": "1",
            },
        )
        existing = CheckpointRecord(**existing_rows[0]) if existing_rows else None
        if (
            existing is not None
            and req.client_version > 0
            and req.client_version < existing.version
            and not req.force_overwrite
        ):
            raise HTTPException(
                status_code=409,
                detail={
                    "message": "Tài khoản này vừa có tiến trình mới hơn trên thiết bị khác.",
                    "server_checkpoint": existing.model_dump(),
                },
            )

        next_version = (existing.version + 1) if existing else 1
        upsert_payload: Dict[str, Any] = {
            "user_id": user.user_id,
            "item_type": req.item_type,
            "item_id": req.item_id,
            "title": req.title.strip(),
            "subtitle": req.subtitle.strip(),
            "progress_percent": req.progress_percent,
            "status": req.status,
            "checkpoint_data": req.checkpoint_data,
            "version": next_version,
            "updated_at": _now_iso(),
        }
        if req.textbook_id:
            upsert_payload["textbook_id"] = req.textbook_id
        saved = rest.upsert(
            "learning_checkpoints",
            upsert_payload,
            on_conflict="user_id,item_type,item_id",
        )
        return CheckpointRecord(**saved)

    return _upsert_local(user, req)


@router.post("/upsert", response_model=CheckpointRecord)
def upsert_checkpoint_post(
    req: CheckpointUpsertRequest,
    user: AuthenticatedUser = Depends(require_authenticated_user),
) -> CheckpointRecord:
    """POST alias for checkpoint upsert with identical Optimistic Locking & user isolation."""
    return upsert_checkpoint(req, user)


@router.post("/flush", response_model=CheckpointRecord)
def flush_checkpoint_keepalive(
    req: CheckpointUpsertRequest,
    user: AuthenticatedUser = Depends(require_authenticated_user),
) -> CheckpointRecord:
    """POST endpoint used with `fetch(..., { keepalive: true })` on visibilitychange / pagehide."""
    return upsert_checkpoint(req, user)


@router.delete("/{item_type}/{item_id}")
def delete_checkpoint(
    item_type: CheckpointItemType,
    item_id: str,
    user: AuthenticatedUser = Depends(require_authenticated_user),
) -> Dict[str, bool]:
    """Delete / reset a checkpoint strictly scoped to the authenticated user."""
    if settings.supabase_configured:
        rest = UserSupabaseRestClient(user)
        rest.delete(
            "learning_checkpoints",
            {
                "item_type": f"eq.{item_type}",
                "item_id": f"eq.{item_id}",
            },
        )
        return {"ok": True}

    with _MEM_LOCK:
        _MEM_STORE.get(user.user_id, {}).pop(_composite_key(item_type, item_id), None)
    return {"ok": True}
