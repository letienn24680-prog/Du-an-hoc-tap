from fastapi.testclient import TestClient

from config import settings
from core.auth import create_signed_test_jwt
from main import app
from routers import textbook_index as ti_router

client = TestClient(app)


def test_checkpoints_require_authenticated_bearer_jwt():
    res = client.get("/api/checkpoints")
    assert res.status_code == 401

    res_upsert = client.put(
        "/api/checkpoints/upsert",
        json={
            "item_type": "quiz_attempt",
            "item_id": "quiz-unauth-1",
            "title": "Đề chưa đăng nhập",
            "subtitle": "Câu 1/5",
            "progress_percent": 20,
            "checkpoint_data": {},
        },
    )
    assert res_upsert.status_code == 401


def test_account_a_and_account_b_strict_isolation_and_idor_block():
    token_a = create_signed_test_jwt("user-uuid-A", "a@example.com")
    token_b = create_signed_test_jwt("user-uuid-B", "b@example.com")

    headers_a = {"Authorization": f"Bearer {token_a}"}
    headers_b = {"Authorization": f"Bearer {token_b}"}

    # Account A creates a textbook PDF checkpoint and a quiz attempt checkpoint
    # Even if an attacker tries passing spoofed user_id in query/body, backend MUST bind strictly to JWT auth.uid()
    res_create = client.put(
        "/api/checkpoints/upsert?user_id=user-uuid-B",
        headers=headers_a,
        json={
            "user_id": "user-uuid-B",
            "item_type": "quiz_attempt",
            "item_id": "exam_secret_A",
            "title": "Đề Toán giữa kỳ của A",
            "subtitle": "Đang dừng ở Câu 4/21",
            "progress_percent": 20,
            "status": "in_progress",
            "checkpoint_data": {"current_question_index": 3, "draft_answers": {"q_1": 2}},
            "client_version": 0,
        },
    )
    assert res_create.status_code == 200
    created = res_create.json()
    assert created["user_id"] == "user-uuid-A"
    assert created["version"] == 1

    # Account A sees its item
    res_list_a = client.get("/api/checkpoints", headers=headers_a)
    assert res_list_a.status_code == 200
    assert any(row["item_id"] == "exam_secret_A" for row in res_list_a.json())

    # Account B queries the list -> MUST return 0 items belonging to A
    res_list_b = client.get("/api/checkpoints", headers=headers_b)
    assert res_list_b.status_code == 200
    assert res_list_b.json() == []

    # Account B attempts direct IDOR read using A's exact item_id -> MUST return None / null (zero leak)
    res_idor_b = client.get("/api/checkpoints/quiz_attempt/exam_secret_A", headers=headers_b)
    assert res_idor_b.status_code == 200
    assert res_idor_b.json() is None

    # Clean up A's item
    client.delete("/api/checkpoints/quiz_attempt/exam_secret_A", headers=headers_a)


def test_optimistic_locking_rejects_stale_device_overwrite_with_409():
    token_a = create_signed_test_jwt("user-uuid-optlock", "opt@example.com")
    headers = {"Authorization": f"Bearer {token_a}"}

    # Device 1 writes v1
    r1 = client.put(
        "/api/checkpoints/upsert",
        headers=headers,
        json={
            "item_type": "textbook_pdf",
            "item_id": "book_lock_1",
            "title": "Toán 12",
            "subtitle": "Trang 10",
            "progress_percent": 10,
            "checkpoint_data": {"pdf_page": 10},
            "client_version": 0,
        },
    )
    assert r1.status_code == 200
    assert r1.json()["version"] == 1

    # Device 2 advances to v2 (page 45)
    r2 = client.put(
        "/api/checkpoints/upsert",
        headers=headers,
        json={
            "item_type": "textbook_pdf",
            "item_id": "book_lock_1",
            "title": "Toán 12",
            "subtitle": "Trang 45",
            "progress_percent": 45,
            "checkpoint_data": {"pdf_page": 45},
            "client_version": 1,
        },
    )
    assert r2.status_code == 200
    assert r2.json()["version"] == 2

    # Stale Device 1 tries to overwrite with old client_version=1 -> 409 Conflict preserving page 45
    r_stale = client.put(
        "/api/checkpoints/upsert",
        headers=headers,
        json={
            "item_type": "textbook_pdf",
            "item_id": "book_lock_1",
            "title": "Toán 12",
            "subtitle": "Trang 12",
            "progress_percent": 12,
            "checkpoint_data": {"pdf_page": 12},
            "client_version": 1,
        },
    )
    assert r_stale.status_code == 409
    assert r_stale.json()["detail"]["server_checkpoint"]["checkpoint_data"]["pdf_page"] == 45

    # Verify POST /api/checkpoints/upsert alias also supports optimistic locking cleanly
    r_post_stale = client.post(
        "/api/checkpoints/upsert",
        headers=headers,
        json={
            "item_type": "textbook_pdf",
            "item_id": "book_lock_1",
            "textbook_id": "book_lock_1",
            "title": "Toán 12",
            "subtitle": "Trang 15",
            "progress_percent": 15,
            "checkpoint_data": {"pdf_page": 15},
            "client_version": 1,
        },
    )
    assert r_post_stale.status_code == 409

    r_post_ok = client.post(
        "/api/checkpoints/upsert",
        headers=headers,
        json={
            "item_type": "textbook_pdf",
            "item_id": "book_lock_1",
            "textbook_id": "book_lock_1",
            "title": "Toán 12",
            "subtitle": "Trang 60",
            "progress_percent": 60,
            "checkpoint_data": {"pdf_page": 60},
            "client_version": 2,
        },
    )
    assert r_post_ok.status_code == 200
    assert r_post_ok.json()["version"] == 3
    assert r_post_ok.json()["textbook_id"] == "book_lock_1"

    client.delete("/api/checkpoints/textbook_pdf/book_lock_1", headers=headers)


def test_background_textbook_index_auth_idor_and_toc_filter(monkeypatch):
    # 1. Unauthenticated caller -> 401
    r_unauth = client.post(
        "/api/textbook/index",
        json={
            "textbook_id": "tb-1",
            "storage_path": "user-uuid-A/book.pdf",
            "subject": "Toán",
            "book_title": "Toán 12",
        },
    )
    assert r_unauth.status_code == 401

    # 2. Authenticated user B tries indexing user A's storage_path -> 403 IDOR block
    token_b = create_signed_test_jwt("user-uuid-B", "b@example.com")
    r_idor = client.post(
        "/api/textbook/index",
        headers={"Authorization": f"Bearer {token_b}"},
        json={
            "textbook_id": "tb-1",
            "storage_path": "user-uuid-A/secret-book.pdf",
            "subject": "Toán",
            "book_title": "Toán 12",
        },
    )
    assert r_idor.status_code == 403

    # 3. Authenticated owner triggers background indexing -> 200 processing
    called = []
    monkeypatch.setattr(settings, "supabase_url", "https://mock.supabase.co")
    monkeypatch.setattr(settings, "supabase_anon_key", "mock-anon-key")
    monkeypatch.setattr(
        ti_router,
        "run_background_textbook_index_pipeline",
        lambda u, _r, req: called.append((u.user_id, req.textbook_id, req.storage_path)),
    )
    token_a = create_signed_test_jwt("user-uuid-A", "a@example.com")
    r_ok = client.post(
        "/api/textbook/index",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "textbook_id": "tb-1",
            "storage_path": "user-uuid-A/my-book.pdf",
            "subject": "Toán",
            "book_title": "Toán 12",
        },
    )
    assert r_ok.status_code == 200
    assert r_ok.json()["index_status"] == "processing"
    assert called == [("user-uuid-A", "tb-1", "user-uuid-A/my-book.pdf")]

    # 4. TOC filter removes exercise & experiential chapters/lessons cleanly
    assert ti_router._is_theory_toc_title("Bài 1: Tính đơn điệu và cực trị của hàm số") is True
    assert ti_router._is_theory_toc_title("Bài tập cuối chương I") is False
    assert ti_router._is_theory_toc_title("Ôn tập chương II") is False
