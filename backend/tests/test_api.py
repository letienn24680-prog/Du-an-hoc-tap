import json
from fastapi.testclient import TestClient

from main import app
from models.schemas import IndexedChapter, IndexedLesson, IndexedSection, PageTextItem
from routers.studio import count_meaningful_words, sanitize_mermaid_code
from routers.textbook_index import compute_verified_page_offset, normalize_vietnamese_command
from services.ai_client import clean_json_text

client = TestClient(app)


def test_health_and_cors():
    from config import _parse_origins

    default_origins = _parse_origins("")
    assert "http://localhost:5173" in default_origins
    assert "https://studysgkthd.vercel.app" in default_origins

    render_res = client.get("/health", headers={"Origin": "https://studysgkthd.vercel.app"})
    assert render_res.status_code == 200
    assert render_res.json() == {"status": "ok"}

    res = client.get("/api/health", headers={"Origin": "http://localhost:5173"})
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert res.headers.get("access-control-allow-origin") == "http://localhost:5173"


def test_exam_generate_rejects_short_content_anti_hallucination():
    res = client.post(
        "/api/exam/generate",
        json={
            "snippets": [{"source_type": "paste_text", "text": "Ngắn quá"}],
            "config": {"question_count": 5},
        },
    )
    assert res.status_code == 200
    data = res.json()
    assert data["insufficient_content"] is True
    assert data["questions"] == []
    assert "30 ký tự" in data["warning_message"]


def test_clean_json_text_repairs_markdown_and_latex_backslashes():
    raw = """```json
    {
      "title": "Đề mẫu",
      "formula": "$\\frac{1}{2} + \\theta - \\right)$"
    }
    ```"""
    # Simulate Gemini returning single-backslash LaTeX inside JSON string
    broken = raw.replace("\\\\frac", "\\frac").replace("\\\\theta", "\\theta").replace("\\\\right", "\\right")
    cleaned = clean_json_text(broken)
    parsed = json.loads(cleaned)
    assert parsed["title"] == "Đề mẫu"
    assert "\\frac{1}{2}" in parsed["formula"]
    assert "\\theta" in parsed["formula"]


def test_feynman_blocks_under_15_words():
    assert count_meaningful_words("Hàm số đồng biến") == 4
    res = client.post(
        "/api/studio/feynman",
        json={
            "snippets": [{"source_type": "toc", "text": "Định lí tính đơn điệu dài hơn 30 ký tự..."}],
            "explanation": "Hàm số đồng biến khi đạo hàm dương",
        },
    )
    assert res.status_code == 400
    assert "15 từ" in res.json()["detail"]


def test_sanitize_mermaid_code_quotes_and_strips_fences():
    raw = '```mermaid\nflowchart TD\n  n0["Đạo hàm (cơ bản)"] --> n1["Tính "đơn điệu"<br/>SGK"]\n```'
    sanitized = sanitize_mermaid_code(raw)
    assert "```" not in sanitized
    assert "<br" not in sanitized
    assert 'n0["Đạo hàm cơ bản"]' in sanitized


def test_live_token_never_leaks_gemini_api_key(monkeypatch):
    from config import settings

    monkeypatch.setattr(settings, "xkiro_api_key", "SECRET_DUMMY_KEY_12345")
    monkeypatch.setattr(settings, "gemini_api_key", "SECRET_DUMMY_KEY_12345")
    res = client.post("/api/live/token", json={"mode": "socratic", "subject": "Toán 12"})
    assert res.status_code == 200
    raw_text = res.text
    assert "SECRET_DUMMY_KEY_12345" not in raw_text
    payload = res.json()
    assert "ws_session_token" in payload
    assert payload["ws_path"] == "/api/live/ws"
    assert payload["transport_hint"] == "standard_voice"
    assert payload["gemini_configured"] is True


def test_normalize_vietnamese_command_numbers():
    assert normalize_vietnamese_command("Học bài hai chương một mục III") == "học bài 2 chương 1 mục 3"


def test_compute_verified_page_offset_and_clamping():
    chapters = [
        IndexedChapter(
            id="ch1",
            title="Chương 1",
            lessons=[
                IndexedLesson(
                    id="ls1",
                    title="Bài 1: Tính đơn điệu của hàm số",
                    sections=[
                        IndexedSection(
                            id="s1",
                            title="1. Định lí mở đầu",
                            printed_page_start=5,
                            printed_page_end=8,
                            pdf_page_start=5,
                            pdf_page_end=8,
                        )
                    ],
                )
            ],
        )
    ]
    sample_pages = [
        PageTextItem(page_number=10, text="Bài 1: Tính đơn điệu của hàm số. Cho hàm số y=f(x)..."),
    ]
    offset, evidence = compute_verified_page_offset(chapters, sample_pages, num_pages=180)
    assert offset == 5
    assert "5" in evidence
    assert chapters[0].lessons[0].sections[0].pdf_page_start == 10
    assert chapters[0].lessons[0].sections[0].pdf_page_end == 13


def test_resolve_command_explicit_page_with_offset():
    res = client.post(
        "/api/textbook/resolve-command",
        json={
            "command": "Mở trang 30 rồi tạo 5 câu trắc nghiệm",
            "page_offset": 5,
            "num_pages": 180,
            "compact_toc": [],
        },
    )
    assert res.status_code == 200
    data = res.json()
    assert data["intent"] == "START_QUIZ"
    assert data["quiz_count"] == 5
    assert data["printed_page_requested"] == 30
    assert data["pdf_page_start"] == 35
    assert "Trang sách 30 (Trang PDF 35)" in data["message"]


def test_resolve_command_ambiguous_title_returns_choices():
    compact_toc = [
        {
            "id": "s1",
            "title": "Bài tập cuối chương",
            "chapter_title": "Chương 1: Đạo hàm",
            "lesson_title": "Ôn tập",
            "printed_page_start": 30,
            "printed_page_end": 32,
            "pdf_page_start": 35,
            "pdf_page_end": 37,
        },
        {
            "id": "s2",
            "title": "Bài tập cuối chương",
            "chapter_title": "Chương 4: Nguyên hàm",
            "lesson_title": "Ôn tập",
            "printed_page_start": 90,
            "printed_page_end": 92,
            "pdf_page_start": 95,
            "pdf_page_end": 97,
        },
    ]
    res = client.post(
        "/api/textbook/resolve-command",
        json={
            "command": "Học Bài tập cuối chương",
            "page_offset": 5,
            "num_pages": 180,
            "compact_toc": compact_toc,
        },
    )
    assert res.status_code == 200
    data = res.json()
    assert len(data["ambiguous_matches"]) == 2


def test_voice_language_policy_strict_vietnamese_and_english_only():
    from routers.live_token import _build_live_system_instruction
    from routers.tutor import is_english_subject

    assert is_english_subject("Toán 12") is False
    assert is_english_subject("Hóa học 12 — Cánh diều") is False
    assert is_english_subject("Tiếng Anh 12 — Global Success") is True

    math_instr = _build_live_system_instruction("socratic", "Toán 12", [], None, [])
    assert "CHỈ ĐƯỢC PHÉP viết và đọc 100% bằng **Tiếng Việt**" in math_instr

    en_instr = _build_live_system_instruction(
        "socratic", "Tiếng Anh 12 — Global Success", [], None, []
    )
    assert "Chỉ được phép nói bằng **Tiếng Việt** và **Tiếng Anh**" in en_instr
    assert "TUYỆT ĐỐI KHÔNG dùng bất kỳ ngôn ngữ thứ ba nào khác" in en_instr


def test_cleaner_skeleton_sorts_numerically_bai_2_before_bai_10():
    payload = {
        "textbook_key": "pdf_demo_hash",
        "book_title": "Toán 12",
        "subject": "Toán 12",
        "page_offset": 4,
        "num_pages": 160,
        "chapters": [
            {
                "id": "ch10",
                "title": "Chương 10: Ôn tập",
                "lessons": [
                    {
                        "id": "l1",
                        "title": "Bài 1: Tổng kết",
                        "sections": [
                            {
                                "id": "s10_1",
                                "title": "1. Tổng hợp",
                                "printed_page_start": 100,
                                "printed_page_end": 102,
                                "pdf_page_start": 104,
                                "pdf_page_end": 106,
                            }
                        ],
                    }
                ],
            },
            {
                "id": "ch1",
                "title": "Chương 1: Hàm số",
                "lessons": [
                    {
                        "id": "l10",
                        "title": "Bài 10: Ứng dụng thực tế",
                        "sections": [
                            {
                                "id": "s1_10",
                                "title": "1. Tối ưu",
                                "printed_page_start": 40,
                                "printed_page_end": 43,
                                "pdf_page_start": 44,
                                "pdf_page_end": 47,
                            }
                        ],
                    },
                    {
                        "id": "l2",
                        "title": "Bài 2: Giá trị lớn nhất",
                        "sections": [
                            {
                                "id": "s1_2",
                                "title": "1. Định nghĩa",
                                "printed_page_start": 15,
                                "printed_page_end": 18,
                                "pdf_page_start": 19,
                                "pdf_page_end": 22,
                            }
                        ],
                    },
                ],
            },
        ],
    }
    res = client.post("/api/cleaner/build-skeleton", json=payload)
    assert res.status_code == 200
    lessons = res.json()["lessons"]
    assert len(lessons) == 3
    # Bài 2 must come strictly before Bài 10, and Chương 1 before Chương 10
    assert lessons[0]["chapter_index"] == 1
    assert lessons[0]["lesson_index"] == 1
    assert "Bài 2" in lessons[0]["lesson_title"]
    assert lessons[0]["next_lesson_title"] == "Bài 10: Ứng dụng thực tế"
    assert lessons[1]["lesson_index"] == 2
    assert "Bài 10" in lessons[1]["lesson_title"]
    assert lessons[2]["chapter_index"] == 2


def test_cleaner_sanitize_strips_leaked_exercises_and_latex_delimiters():
    from models.schemas import (
        CleanLessonExtractResponse,
        FormulaCard,
        TheoryBlock,
    )
    from routers.textbook_cleaner import sanitize_extracted_lesson

    raw = CleanLessonExtractResponse(
        theory_blocks=[
            TheoryBlock(
                section_index=2,
                heading="Bài tập cuối bài",
                summary_points=["Câu 1: Tính đạo hàm của hàm số y = x^3."],
                key_notes=[],
                source_page=20,
            ),
            TheoryBlock(
                section_index=1,
                heading="I. Định nghĩa",
                summary_points=["Hàm số đồng biến trên K."],
                key_notes=["Kiến thức trọng tâm: f'(x) >= 0 trên K."],
                source_page=15,
            ),
        ],
        formula_cards=[
            FormulaCard(
                name="Đạo hàm lũy thừa",
                latex="$$(x^n)' = n x^{n-1}$$",
                variables=[],
                conditions="",
                source_page=16,
            )
        ],
        extracted_exercises=[],
    )

    cleaned = sanitize_extracted_lesson(raw, printed_start=15, printed_end=21)
    assert len(cleaned.theory_blocks) == 1
    assert cleaned.theory_blocks[0].heading == "I. Định nghĩa"
    assert cleaned.theory_blocks[0].section_index == 1
    assert cleaned.formula_cards[0].latex == "(x^n)' = n x^{n-1}"
    assert len(cleaned.extracted_exercises) == 1
    assert cleaned.extracted_exercises[0].exercise_type == "bai_tap"
    assert "Tính đạo hàm" in cleaned.extracted_exercises[0].content


def test_tutor_enforces_system_knowledge_boundary_message():
    from models.schemas import TutorChatRequest
    from routers.live_token import _build_live_system_instruction
    from routers.tutor import _TUTOR_SYSTEM_INSTRUCTION, _build_tutor_prompt

    assert "Hiện tại trong hệ thống không có nội dung này." in _TUTOR_SYSTEM_INSTRUCTION
    live_instr = _build_live_system_instruction(
        mode="socratic",
        subject="Đa môn SGK",
        snippets=[],
        question_context=None,
        compact_toc=[],
        system_catalog="- Toán 12 | Vật lí 12 | Hóa học 12",
    )
    assert "Hiện tại trong hệ thống không có nội dung này." in live_instr
    assert "DANH MỤC NỘI DUNG CÓ TRONG HỆ THỐNG" in live_instr

    req = TutorChatRequest(
        message="Cho mình hỏi về Lịch sử 12 chiến dịch Điện Biên Phủ",
        context_snippets=[],
        system_catalog="- Toán 12 | Vật lí 12 | Hóa học 12",
    )
    parts = _build_tutor_prompt(req)
    combined = "\n".join(str(p) for p in parts)
    assert "DANH MỤC NỘI DUNG CÓ TRONG HỆ THỐNG" in combined
    assert "Hiện tại trong hệ thống không có nội dung này." in combined


def test_exam_matrices_2026_all_subjects_exact_10_points():
    from decimal import Decimal
    from services.exam_matrix import get_matrix_spec, load_matrices_2026

    data = load_matrices_2026()
    assert len(data["subjects"]) == 12
    assert data["cognitive_ratios"] == {"nhan_biet": 40, "thong_hieu": 30, "van_dung": 30}

    for subj in data["subjects"]:
        code = subj["code"]
        for std_key in ("qd_764", "cv_7991"):
            spec = get_matrix_spec(code, "cuoi_ki_1", std_key)
            parts = spec["parts"]
            total_x100 = (
                parts["part_i"]["total_x100"]
                + parts["part_ii"]["total_x100"]
                + parts["part_iii"]["total_x100"]
                + parts["part_iv"]["total_x100"]
            )
            assert Decimal(total_x100) / Decimal(100) == Decimal("10.00"), f"{code} {std_key}"

    res = client.get("/api/exam/matrices")
    assert res.status_code == 200
    assert "standards" in res.json()


def test_validate_exam_matrix_and_short_answer_constraints():
    from decimal import Decimal
    from models.schemas import ExamQuestion, TrueFalseStatement
    from services.exam_matrix import (
        get_matrix_spec,
        validate_exam_matrix,
        validate_short_answer_format,
    )

    ok_sa, norm_sa = validate_short_answer_format("-3.5")
    assert ok_sa is True and norm_sa == "-3,5"
    bad_sa, _ = validate_short_answer_format("123456")
    assert bad_sa is False

    # Reject forbidden Part III on Lịch sử QĐ 764
    his_spec = get_matrix_spec("lich_su", "thi_thu_thpt_2026", "qd_764")
    bad_q = [
        ExamQuestion(
            id="q1",
            question_type="short_answer",
            part="part_iii",
            cognitive_level="nhan_biet",
            prompt="Năm nào?",
            short_answer="1945",
            explanation="SGK",
            sgk_quote="SGK",
        )
    ]
    ok, errs, _, _ = validate_exam_matrix(bad_q, his_spec)
    assert ok is False
    assert any("lich_su" in e for e in errs)

    # Validate Tin học QĐ 764 (24 PI + 6 PII tracks: 2 common + 2 cs + 2 ict) sums strictly to 10.00 scored
    tin_spec = get_matrix_spec("tin_hoc", "thi_thu_thpt_2026", "qd_764")
    tin_qs = [
        ExamQuestion(
            id=f"pi_{i}",
            question_type="mcq",
            part="part_i",
            cognitive_level="nhan_biet",
            prompt=f"Câu {i}",
            options=["A", "B", "C", "D"],
            correct_option_index=0,
            explanation="SGK",
            sgk_quote="SGK",
        )
        for i in range(1, 25)
    ]
    stmts = [TrueFalseStatement(key=k, text="Ý", is_true=True) for k in ("a", "b", "c", "d")]  # type: ignore[arg-type]
    for idx_t, trk in enumerate(("common", "common", "cs", "cs", "ict", "ict"), start=1):
        tin_qs.append(
            ExamQuestion(
                id=f"pii_{idx_t}",
                question_type="true_false",
                part="part_ii",
                track=trk,  # type: ignore[arg-type]
                cognitive_level="thong_hieu",
                prompt=f"Đ/S {idx_t}",
                statements=stmts,
                explanation="SGK",
                sgk_quote="SGK",
            )
        )
    ok_tin, errs_tin, _, total_tin = validate_exam_matrix(tin_qs, tin_spec)
    assert ok_tin is True, errs_tin
    assert total_tin == Decimal("10.00")


def test_clean_gemini_schema_removes_additional_properties_and_exam_schema_clean():
    from models.schemas import ExamGenerateResponse
    from services.ai_client import clean_schema_for_prompt

    dirty = {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "title": "Root",
        "type": "object",
        "additionalProperties": False,
        "properties": {
            "nested": {
                "title": "Nested",
                "type": "object",
                "additional_properties": {"type": "string"},
            }
        },
    }
    cleaned = clean_schema_for_prompt(dirty)
    serialized = json.dumps(cleaned)
    assert "additionalProperties" not in serialized
    assert "additional_properties" not in serialized
    assert "$schema" not in serialized
    assert '"title"' not in serialized

    exam_schema = clean_schema_for_prompt(ExamGenerateResponse.model_json_schema())
    exam_serialized = json.dumps(exam_schema)
    assert "additionalProperties" not in exam_serialized
    assert "additional_properties" not in exam_serialized


def test_generate_with_fallback_stops_on_400_and_rotates_models_on_429(monkeypatch):
    import base64
    import types as pytypes
    import pytest
    from fastapi import HTTPException
    from pydantic import BaseModel
    from config import settings
    from services import ai_client

    ai_client.clear_xkiro_models_cache()
    monkeypatch.setattr(settings, "xkiro_api_key", "TEST_KEY")
    monkeypatch.setattr(settings, "gemini_api_key", "TEST_KEY")
    monkeypatch.setattr(settings, "xkiro_model", "google/gemini-2.5-flash")

    def _fake_completion(text: str):
        return pytypes.SimpleNamespace(
            choices=[pytypes.SimpleNamespace(message=pytypes.SimpleNamespace(content=text))]
        )

    # 0. get_available_xkiro_models() reads data[].id & caches for 1 hour + _build_model_chain() drops missing XKIRO_MODEL
    http_calls = []

    def fake_httpx_get(url, headers=None, timeout=10.0):
        http_calls.append(url)
        return pytypes.SimpleNamespace(
            status_code=200,
            json=lambda: {
                "data": [
                    {"id": "qwen/qwen3.5-plus:free"},
                    {"id": "qwen/qwen3.8-omni-flash:free"},
                    {"id": "qwen/qwen3-vl-plus:free"},
                    {"id": "deepseek/deepseek-v4.1-flash"},
                    {"id": "google/gemini-4-argon"},
                    {"id": "openai/gpt-6.1-sol"},
                ]
            },
        )

    monkeypatch.setattr(ai_client.httpx, "get", fake_httpx_get)
    discovered_1 = ai_client.get_available_xkiro_models()
    discovered_2 = ai_client.get_available_xkiro_models()
    assert len(http_calls) == 1
    assert discovered_1 == discovered_2
    assert "qwen/qwen3.5-plus:free" in discovered_1

    # Non-existent XKIRO_MODEL ('google/gemini-2.5-flash') is skipped automatically; :free comes before paid fast models
    chain_text = ai_client._build_model_chain(has_images=False)
    assert "google/gemini-2.5-flash" not in chain_text
    assert chain_text[:3] == [
        "qwen/qwen3.5-plus:free",
        "qwen/qwen3.8-omni-flash:free",
        "qwen/qwen3-vl-plus:free",
    ]
    assert "deepseek/deepseek-v4.1-flash" in chain_text

    # Vision request prioritizes vision :free models first
    chain_vision = ai_client._build_model_chain(has_images=True)
    assert chain_vision[0] == "qwen/qwen3.8-omni-flash:free"

    # 1. Immediate stop on 400 Bad Request (called only ONCE)
    called_400 = []

    class FakeClient400:
        class chat:
            class completions:
                @staticmethod
                def create(**kwargs):
                    called_400.append(kwargs["model"])
                    raise Exception("400 INVALID_ARGUMENT: Malformed prompt payload")

    monkeypatch.setattr(ai_client, "get_ai_client", lambda: FakeClient400())
    with pytest.raises(HTTPException) as exc_400:
        ai_client.generate_with_fallback(["hi"], "sys")
    assert exc_400.value.status_code == 400
    assert len(called_400) == 1

    # 2. Automatic switch across discovered valid models on 404, 402/403, and 429
    called_fallback = []

    class FakeClientFallback:
        class chat:
            class completions:
                @staticmethod
                def create(**kwargs):
                    model = kwargs["model"]
                    called_fallback.append(model)
                    if model == "qwen/qwen3.5-plus:free":
                        raise Exception("429 RATE_LIMIT: Quota exceeded")
                    if model == "qwen/qwen3.8-omni-flash:free":
                        raise Exception("404 NOT_FOUND: Model unavailable")
                    if model == "qwen/qwen3-vl-plus:free":
                        raise Exception("402 PAYMENT_REQUIRED: Higher plan required")
                    return _fake_completion("OK from deepseek/deepseek-v4.1-flash")

    monkeypatch.setattr(ai_client, "get_ai_client", lambda: FakeClientFallback())
    resp = ai_client.generate_with_fallback(["hi"], "sys")
    assert resp == "OK from deepseek/deepseek-v4.1-flash"
    assert called_fallback == [
        "qwen/qwen3.5-plus:free",
        "qwen/qwen3.8-omni-flash:free",
        "qwen/qwen3-vl-plus:free",
        "deepseek/deepseek-v4.1-flash",
    ]

    # 3. Exhausting ALL discovered models returns clear HTTP 429 Vietnamese guidance
    class FakeClientAll429:
        class chat:
            class completions:
                @staticmethod
                def create(**kwargs):
                    raise Exception("429 RESOURCE_EXHAUSTED")

    monkeypatch.setattr(ai_client, "get_ai_client", lambda: FakeClientAll429())
    with pytest.raises(HTTPException) as exc_all:
        ai_client.generate_with_fallback(["hi"], "sys")
    assert exc_all.value.status_code == 429
    assert "qwen/qwen3.5-plus:free" in exc_all.value.detail

    # 4. Structured output uses response_format={"type": "json_object"} (NO response_schema) & Pydantic validation
    class MiniPayload(BaseModel):
        topic: str
        formula: str

    captured_kwargs = {}

    class FakeClientStructured:
        class chat:
            class completions:
                @staticmethod
                def create(**kwargs):
                    captured_kwargs.update(kwargs)
                    return _fake_completion(
                        '```json\n{"topic": "Tích phân", "formula": "\\\\frac{1}{2}"}\n```'
                    )

    monkeypatch.setattr(ai_client, "get_ai_client", lambda: FakeClientStructured())
    parsed = ai_client.generate_structured(["Đề bài"], "Bạn là AI", MiniPayload)
    assert parsed.topic == "Tích phân"
    assert "\\frac{1}{2}" in parsed.formula
    assert captured_kwargs.get("response_format") == {"type": "json_object"}
    assert "response_schema" not in captured_kwargs

    # 5. OpenAI image_url multimodal formatting
    sample_b64 = base64.b64encode(b"fakejpegdata").decode("ascii")
    img_block = ai_client.decode_data_url_image(f"data:image/jpeg;base64,{sample_b64}")
    assert img_block == {
        "type": "image_url",
        "image_url": {"url": f"data:image/jpeg;base64,{sample_b64}"},
    }
    raw_block = ai_client.encode_image_bytes(b"pngbytes", mime_type="image/png")
    assert raw_block["type"] == "image_url"
    assert raw_block["image_url"]["url"].startswith("data:image/png;base64,")
    ai_client.clear_xkiro_models_cache()


def test_filter_chapters_and_skeleton_exclude_chapter_end_reviews():
    from models.schemas import CleanSkeletonRequest
    from routers.textbook_cleaner import build_ordered_lesson_skeleton
    from routers.textbook_index import _filter_chapters_for_theory_toc

    chapters = [
        IndexedChapter(
            id="ch_1",
            title="Chương 1: Ứng dụng đạo hàm",
            lessons=[
                IndexedLesson(id="ls_1", title="Bài 1: Tính đơn điệu", sections=[]),
                IndexedLesson(id="ls_2", title="Ôn tập chương I", sections=[]),
                IndexedLesson(id="ls_3", title="Bài tập cuối chương 1", sections=[]),
            ],
        )
    ]
    filtered = _filter_chapters_for_theory_toc(chapters)
    assert len(filtered) == 1
    assert [ls.title for ls in filtered[0].lessons] == ["Bài 1: Tính đơn điệu"]

    skeleton = build_ordered_lesson_skeleton(
        CleanSkeletonRequest(
            textbook_key="toan12",
            book_title="Toán 12",
            subject="Toán 12",
            num_pages=100,
            page_offset=0,
            chapters=chapters,
        )
    )
    assert [ls.lesson_title for ls in skeleton.lessons] == ["Bài 1: Tính đơn điệu"]


def test_study_guide_extract_file_txt_and_docx():
    import io
    import zipfile

    txt_res = client.post(
        "/api/study-guide/extract-file",
        files={"file": ("de_cuong.txt", "Câu 1: Tính tích phân \\int_0^1 x dx.".encode("utf-8"), "text/plain")},
    )
    assert txt_res.status_code == 200
    assert "Tính tích phân" in txt_res.json()["extracted_text"]

    # Minimal valid DOCX archive
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr(
            "word/document.xml",
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            '<w:body><w:p><w:r><w:t>Đề cương Toán 12 Chương 4</w:t></w:r></w:p></w:body>'
            '</w:document>',
        )
    buf.seek(0)
    docx_res = client.post(
        "/api/study-guide/extract-file",
        files={
            "file": (
                "de_cuong.docx",
                buf.getvalue(),
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            )
        },
    )
    assert docx_res.status_code == 200
    assert docx_res.json()["method"] == "docx"
    assert "Đề cương Toán 12 Chương 4" in docx_res.json()["extracted_text"]





