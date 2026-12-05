import unicodedata
from decimal import Decimal, ROUND_HALF_UP
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends

from core.auth import AuthenticatedUser, get_current_user

from models.schemas import (
    EssayStepFeedback,
    ExamGenerateRequest,
    ExamGenerateResponse,
    ExamMatrixSummary,
    ExamQuestion,
    GradeEssayRequest,
    GradeEssayResponse,
    MatrixCognitiveRatioItem,
)
from services.exam_matrix import (
    get_matrix_spec,
    load_matrices_2026,
    resolve_subject_key,
    validate_exam_matrix,
)
from services.gemini_client import build_multimodal_parts, decode_data_url_image, generate_structured

router = APIRouter(prefix="/api/exam", tags=["exam"])

_EXAM_SYSTEM_INSTRUCTION = """
Bạn là chuyên gia ra đề thi THPT chuẩn Bộ Giáo dục & Đào tạo Việt Nam theo Chương trình GDPT 2018 và Ma trận chuẩn 2026 (QĐ 764/QĐ-BGDĐT, CV 7991/BGDĐT-GDTrH, CV 3175).

QUY TẮC BẮT BUỘC:
1. CHỐNG ẢO GIÁC: Nếu trong chế độ `on_nhanh` mà nội dung nguồn quá ít (< 30 ký tự) và không có ảnh/đề cương, đặt `insufficient_content = true`, `questions = []`, và nêu rõ lý do trong `warning_message`.
2. ĐỊNH DẠNG LATEX TRONG JSON: Công thức đặt trong `$...$` hoặc `$$...$$`, escape gạch ngược thành `\\\\` trong JSON. Không coi ký hiệu tiền tệ ($100, 50.000đ) là LaTeX.
3. TUÂN THỦ CẤU TRÚC TỪNG PHẦN ĐƯỢC YÊU CẦU:
   - `part_i` (`mcq`): `options` gồm ĐÚNG 4 phương án (không có prefix A./B.), `correct_option_index` từ `0..3`.
   - `part_ii` (`true_false`): `statements` gồm ĐÚNG 4 ý `a`, `b`, `c`, `d`, mỗi ý có `text` và `is_true`.
   - `part_iii` (`short_answer`): Theo quy chế chấm phiếu tô 2026, đáp án `short_answer` PHẢI LÀ SỐ GỌN TỐI ĐA 4 KÝ TỰ (chỉ gồm chữ số, dấu `-` ở đầu nếu âm, dấu phẩy thập phân `,`; ví dụ `"12"`, `"-1,5"`, `"0,25"`, `"3,14"`). BẮT BUỘC ghi rõ quy tắc làm tròn ngay trong đề bài nếu số không nguyên (ví dụ: "(làm tròn kết quả đến hàng phần trăm)").
   - `part_iv` (`essay`): Đề bài tự luận rõ ràng, bắt buộc có `rubric` chi tiết từng bước (`step_index`, `description`, `points`) tổng điểm đúng bằng điểm của câu hỏi đó, và `sample_solution` hướng dẫn giải chuẩn.
4. MÔN NGỮ VĂN (CV 3175): TUYỆT ĐỐI chỉ dùng `essay` (2 phần: Đọc hiểu 4.0đ và Viết 6.0đ). Phần Đọc hiểu PHẢI dùng ngữ liệu văn bản ĐƯƠNG ĐẠI/TƯƠNG ĐƯƠNG THỂ LOẠI NGOÀI SGK (điền nguyên văn đoạn trích vào trường `passage`), tuyệt đối không lấy lại văn bản đã học trong SGK.
5. MÔN TIẾNG ANH QĐ 764: Chỉ dùng `mcq` (`part_i`), điền ngữ liệu bài đọc vào `passage` và tên dạng bài vào `english_section`.
6. CĂN CỨ SGK: Mọi câu hỏi đều có `explanation` chi tiết và `sgk_quote` trích dẫn căn cứ kiến thức.
""".strip()

_ESSAY_GRADER_INSTRUCTION = """
Bạn là Giám khảo chấm thi Tự luận THPT chuẩn Bộ GD&ĐT Việt Nam.
Hãy đối chiếu bài làm của học sinh (văn bản gõ và/hoặc ảnh chụp bài viết tay trên giấy) với đề bài và từng bước trong Biểu điểm (Rubric).
Quy tắc chấm:
1. Chấm khách quan từng bước trong Rubric: gán `status` là `"full"` (đủ điểm bước), `"partial"` (làm đúng một phần/sai sót nhỏ), hoặc `"missing"` (thiếu/sai hoàn toàn).
2. `earned_points` của mỗi bước nằm trong đoạn `[0, max_points]` của bước đó.
3. Giải thích cụ thể bước nào học sinh được điểm, bước nào bị trừ điểm/mất điểm trong `comment`, `overall_feedback`, và `improvement_tip` bằng tiếng Việt rõ ràng.
""".strip()


@router.get("/matrices")
def get_exam_matrices() -> Dict[str, Any]:
    """Expose the canonical 2026 Ministry of Education exam matrices JSON."""
    return load_matrices_2026()


def _normalize_question_shapes(questions: List[ExamQuestion]) -> None:
    tf_keys = ("a", "b", "c", "d")
    for i, q in enumerate(questions, start=1):
        if not q.id:
            q.id = f"q_{i}"
        if q.question_type == "mcq":
            opts = [opt.strip() for opt in (q.options or []) if opt and opt.strip()]
            q.options = opts[:4]
            while len(q.options) < 4:
                q.options.append(f"Phương án {len(q.options) + 1}")
            if q.correct_option_index is None or not (0 <= q.correct_option_index < 4):
                q.correct_option_index = 0
        elif q.question_type == "true_false":
            stmts = (q.statements or [])[:4]
            for idx_s, stmt in enumerate(stmts):
                norm_key = (stmt.key or tf_keys[idx_s]).strip().lower()
                stmt.key = norm_key if norm_key in tf_keys else tf_keys[idx_s]  # type: ignore[assignment]
            q.statements = stmts
        elif q.question_type == "short_answer":
            if q.short_answer is not None:
                q.short_answer = q.short_answer.strip()
            if q.numeric_tolerance is None:
                q.numeric_tolerance = 0.01


def _build_grounding_parts(req: ExamGenerateRequest, header_text: str) -> List[Any]:
    parts = build_multimodal_parts(req.snippets, header_text=header_text)
    if req.reference_exercises:
        ref_lines = "\n".join(
            f"  + {ex.strip()}" for ex in req.reference_exercises[:12] if ex and ex.strip()
        )
        if ref_lines:
            parts.append(
                "[THAM KHẢO DẠNG BÀI TẬP GỐC TRONG SGK ĐỂ RA ĐỀ BIẾN THỂ]\n"
                "Tham khảo văn phong/dạng toán dưới đây để sáng tạo câu hỏi MỚI (thay số liệu/ngữ cảnh), bám sát SGK:\n"
                f"{ref_lines}"
            )
    if req.config.outline_text and req.config.outline_text.strip() and req.config.outline_ratio > 0:
        parts.append(
            f"[ĐỀ CƯƠNG ÔN TẬP (TỶ LỆ SỬ DỤNG: {req.config.outline_ratio}%)]\n"
            f"Hãy lấy khoảng {req.config.outline_ratio}% số câu từ nội dung đề cương dưới đây "
            "(có thể giữ ý chính hoặc tạo biến thể thay số), phần còn lại sinh mới hoàn toàn bám SGK:\n"
            f"{req.config.outline_text.strip()[:4500]}"
        )
    if req.config.selected_lessons:
        parts.append(
            "[PHẠM VI BÀI HỌC ĐÃ CHỌN]\n" + "\n".join(f"- {l}" for l in req.config.selected_lessons)
        )
    return parts


def _generate_part_batch(
    req: ExamGenerateRequest,
    spec: Dict[str, Any],
    part_name: str,
    count: int,
    part_instruction: str,
) -> List[ExamQuestion]:
    """Generate a single bounded batch (<= 15 questions) for a matrix part."""
    header = (
        f"Tạo ĐÚNG {count} câu hỏi cho {part_name.upper()} của kỳ thi `{req.config.exam_mode}` "
        f"(Môn {spec['subject_label']} — {spec['standard_label']}).\n"
        f"Phân bổ nhận thức tham khảo: 40% Nhận biết (`nhan_biet`), 30% Thông hiểu (`thong_hieu`), 30% Vận dụng (`van_dung`).\n"
        f"YÊU CẦU CỤ THỂ CHO PHẦN NÀY:\n{part_instruction}\n\n"
        "Tài liệu nguồn SGK:"
    )
    parts = _build_grounding_parts(req, header)
    res = generate_structured(
        prompt_parts=parts,
        system_instruction=_EXAM_SYSTEM_INSTRUCTION,
        response_model=ExamGenerateResponse,
        max_retries=2,
        temperature=0.25,
    )
    questions = list(res.questions or [])
    for q in questions:
        q.part = part_name  # type: ignore[assignment]
        if not q.subject:
            q.subject = spec["subject_label"]
    _normalize_question_shapes(questions)
    return questions


def _generate_formal_matrix_exam(req: ExamGenerateRequest) -> ExamGenerateResponse:
    subject_code = resolve_subject_key(req.config.subject_code or req.config.subject)
    spec = get_matrix_spec(
        subject_code=subject_code,
        exam_mode=req.config.exam_mode,
        standard_variant=req.config.standard_variant,
    )
    parts_spec = spec["parts"]
    all_questions: List[ExamQuestion] = []

    # PART I (MCQ): chunk into <= 14 questions per Gemini call so 40-question English exams never truncate
    pi_cfg = parts_spec["part_i"]
    if not pi_cfg.get("forbidden") and int(pi_cfg.get("count", 0)) > 0:
        pi_count = int(pi_cfg["count"])
        english_sections = pi_cfg.get("english_sections")
        if english_sections:
            # Group English sections into 2 balanced batches (~20 questions max)
            mid = len(english_sections) // 2
            batches = [english_sections[:mid], english_sections[mid:]]
            for b_idx, sec_group in enumerate(batches, start=1):
                sub_total = sum(int(s["count"]) for s in sec_group)
                if sub_total <= 0:
                    continue
                sec_desc = "\n".join(
                    f"  * Dạng '{s['name']}': đúng {s['count']} câu (`english_section` = \"{s['name']}\", điền đoạn đọc hiểu/tờ rơi/thông báo vào `passage`)."
                    for s in sec_group
                )
                all_questions.extend(
                    _generate_part_batch(
                        req,
                        spec,
                        "part_i",
                        sub_total,
                        f"Sinh Phần I (Đợt {b_idx}), toàn bộ `question_type = \"mcq\"`, `part = \"part_i\"`:\n{sec_desc}",
                    )
                )
        elif pi_count > 14:
            first_half = pi_count // 2
            second_half = pi_count - first_half
            for half_idx, cnt in enumerate((first_half, second_half), start=1):
                all_questions.extend(
                    _generate_part_batch(
                        req,
                        spec,
                        "part_i",
                        cnt,
                        f"Sinh Phần I Trắc nghiệm 4 chọn 1 (Lô {half_idx}), toàn bộ `question_type = \"mcq\"`, `part = \"part_i\"`. Đúng {cnt} câu.",
                    )
                )
        else:
            all_questions.extend(
                _generate_part_batch(
                    req,
                    spec,
                    "part_i",
                    pi_count,
                    f"Sinh Phần I Trắc nghiệm 4 chọn 1, toàn bộ `question_type = \"mcq\"`, `part = \"part_i\"`. Đúng {pi_count} câu.",
                )
            )

    # PART II (True/False 4 statements)
    pii_cfg = parts_spec["part_ii"]
    if not pii_cfg.get("forbidden") and int(pii_cfg.get("count", 0)) > 0:
        pii_count = int(pii_cfg["count"])
        if spec.get("requires_track_selection"):
            pii_instr = (
                "Sinh ĐÚNG 6 câu Đúng/Sai 4 ý (`question_type = \"true_false\"`, `part = \"part_ii\"`) cho môn Tin học:\n"
                "- 2 câu đầu: Phần Chung (`track = \"common\"`).\n"
                "- 2 câu tiếp theo: Định hướng Khoa học máy tính (`track = \"cs\"`).\n"
                "- 2 câu cuối: Định hướng Tin học ứng dụng (`track = \"ict\"`)."
            )
        else:
            pii_instr = (
                f"Sinh ĐÚNG {pii_count} câu Trắc nghiệm Đúng/Sai 4 ý (`question_type = \"true_false\"`, `part = \"part_ii\"`), "
                "mỗi câu có đúng 4 ý a, b, c, d phủ đủ các mức Biết/Hiểu/Vận dụng."
            )
        all_questions.extend(_generate_part_batch(req, spec, "part_ii", pii_count, pii_instr))

    # PART III (Short Answer <= 4 chars)
    piii_cfg = parts_spec["part_iii"]
    if not piii_cfg.get("forbidden") and int(piii_cfg.get("count", 0)) > 0:
        piii_count = int(piii_cfg["count"])
        piii_instr = (
            f"Sinh ĐÚNG {piii_count} câu Trả lời ngắn (`question_type = \"short_answer\"`, `part = \"part_iii\"`).\n"
            "BẮT BUỘC: Đáp án `short_answer` PHẢI LÀ SỐ GỌN TỐI ĐA 4 KÝ TỰ (chỉ gồm chữ số, dấu `-` ở đầu nếu âm, dấu phẩy thập phân `,`), "
            "ví dụ `12`, `-1,5`, `0,25`, `3,46`. Ghi rõ yêu cầu làm tròn trong đề bài."
        )
        all_questions.extend(_generate_part_batch(req, spec, "part_iii", piii_count, piii_instr))

    # PART IV (Essay + Step-by-step Rubric; Ngữ văn uses outside-SGK passage)
    piv_cfg = parts_spec["part_iv"]
    if not piv_cfg.get("forbidden") and int(piv_cfg.get("count", 0)) > 0:
        piv_count = int(piv_cfg["count"])
        items_x100 = piv_cfg.get("items_x100", [100] * piv_count)
        item_labels = piv_cfg.get("item_labels", [])
        desc_lines = []
        for idx in range(piv_count):
            pts = float(Decimal(items_x100[idx]) / Decimal(100))
            lbl = item_labels[idx] if idx < len(item_labels) else f"Bài tự luận {idx + 1}"
            desc_lines.append(f"  + Câu {idx + 1} ({lbl}): {pts:.2f} điểm (tổng điểm các bước `rubric` = {pts:.2f}).")

        extra_van = (
            "\nĐẶC BIỆT MÔN NGỮ VĂN (CV 3175): Câu 1 Đọc hiểu PHẢI dùng ngữ liệu văn bản/thơ tương đương thể loại NGOÀI SGK (ghi nguyên văn ngữ liệu vào `passage`)."
            if spec.get("require_outside_sgk_passage")
            else ""
        )
        piv_instr = (
            f"Sinh ĐÚNG {piv_count} câu Tự luận (`question_type = \"essay\"`, `part = \"part_iv\"`):\n"
            + "\n".join(desc_lines)
            + extra_van
        )
        all_questions.extend(_generate_part_batch(req, spec, "part_iv", piv_count, piv_instr))

    # Mathematical validation & auto-retry missing parts (max 2 retries)
    ok, errors, validated_questions, total_score = validate_exam_matrix(all_questions, spec)
    retries = 0
    while not ok and retries < 2:
        retries += 1
        # Identify missing parts and regenerate only missing slots
        by_part: Dict[str, List[ExamQuestion]] = {
            "part_i": [q for q in validated_questions if q.part == "part_i"],
            "part_ii": [q for q in validated_questions if q.part == "part_ii"],
            "part_iii": [q for q in validated_questions if q.part == "part_iii"],
            "part_iv": [q for q in validated_questions if q.part == "part_iv"],
        }
        rebuilt: List[ExamQuestion] = []
        for p_name in ("part_i", "part_ii", "part_iii", "part_iv"):
            cfg = parts_spec[p_name]
            expected = int(cfg.get("count", 0))
            if cfg.get("forbidden") or expected == 0:
                continue
            cur_list = by_part[p_name]
            if len(cur_list) < expected:
                missing = expected - len(cur_list)
                extra = _generate_part_batch(
                    req,
                    spec,
                    p_name,
                    missing,
                    f"Bổ sung ĐÚNG {missing} câu cho {p_name} do lần trước bị thiếu/sai định dạng.",
                )
                cur_list = cur_list + extra
            rebuilt.extend(cur_list[:expected])

        ok, errors, validated_questions, total_score = validate_exam_matrix(rebuilt, spec)

    mode_labels = {
        "giua_ki_1": "Kiểm tra Giữa kỳ 1",
        "cuoi_ki_1": "Kiểm tra Cuối kỳ 1",
        "giua_ki_2": "Kiểm tra Giữa kỳ 2",
        "cuoi_ki_2": "Kiểm tra Cuối kỳ 2",
        "thi_thu_thpt_2026": "Thi thử Tốt nghiệp THPT 2026",
    }
    title = f"Đề {mode_labels.get(req.config.exam_mode, 'ôn tập')} — {spec['subject_label']}"
    duration = req.config.duration_minutes or int(spec.get("duration_minutes", 50))

    raw_ratios = spec.get("cognitive_ratios") or {}
    ratio_items = [
        MatrixCognitiveRatioItem(key=str(k), value=float(v))
        for k, v in raw_ratios.items()
    ]

    return ExamGenerateResponse(
        insufficient_content=False,
        warning_message="; ".join(errors) if errors else None,
        title=title,
        questions=validated_questions,
        matrix_summary=ExamMatrixSummary(
            subject_code=str(spec["subject_code"]),
            subject_label=str(spec["subject_label"]),
            standard_key=str(spec["standard_key"]),
            standard_label=str(spec["standard_label"]),
            total_points=float(total_score),
            cognitive_ratios=ratio_items,
        ),
        total_points=float(total_score),
        duration_minutes=duration,
        requires_track_selection=bool(spec.get("requires_track_selection")),
    )


@router.post("/generate", response_model=ExamGenerateResponse)
def generate_exam(
    req: ExamGenerateRequest,
    _user: AuthenticatedUser = Depends(get_current_user),
) -> ExamGenerateResponse:
    """Generate a SGK-grounded exam compliant with 2026 Ministry of Education matrices."""
    if req.config.exam_mode != "on_nhanh":
        return _generate_formal_matrix_exam(req)

    combined_text = unicodedata.normalize(
        "NFC",
        " ".join((s.text or "").strip() for s in req.snippets),
    ).strip()
    has_images = any(bool(s.image_base64) for s in req.snippets)
    has_outline = bool(req.config.outline_text and req.config.outline_text.strip() and req.config.outline_ratio > 0)

    if len(combined_text) < 30 and not has_images and not has_outline:
        return ExamGenerateResponse(
            insufficient_content=True,
            warning_message=(
                "Nội dung SGK bạn chọn quá ít (dưới 30 ký tự) và không có ảnh trang sách. "
                "Vui lòng chọn thêm đoạn kiến thức hoặc khoanh vùng ảnh rõ nét hơn để AI tạo đề bám sát SGK."
            ),
            title="",
            questions=[],
            total_points=0.0,
            duration_minutes=req.config.duration_minutes,
        )

    subject_code = resolve_subject_key(req.config.subject_code or req.config.subject)
    spec_764 = get_matrix_spec(subject_code, "thi_thu_thpt_2026", "qd_764")

    allowed_types = list(req.config.question_types)
    if spec_764.get("essay_only"):
        allowed_types = ["essay"]
    else:
        if spec_764["parts"]["part_iii"].get("forbidden") and "short_answer" in allowed_types:
            allowed_types = [t for t in allowed_types if t != "short_answer"]
        if spec_764["parts"]["part_ii"].get("forbidden") and "true_false" in allowed_types:
            allowed_types = [t for t in allowed_types if t != "true_false"]
        if not allowed_types:
            allowed_types = ["mcq"]

    preset_desc = (
        "Cân bằng các mức Nhận biết (40%), Thông hiểu (30%), Vận dụng (30%)"
        if req.config.difficulty_preset == "balanced"
        else "Ưu tiên mức Vận dụng và Vận dụng cao (70% câu hỏi ở 2 mức này)"
        if req.config.difficulty_preset == "application_focus"
        else f"Chỉ gồm các mức: {', '.join(req.config.cognitive_levels)}"
    )

    header = (
        f"Hãy tạo đề ôn tập nhanh gồm đúng {req.config.question_count} câu hỏi.\n"
        f"- Môn học: {req.config.subject or spec_764['subject_label']}\n"
        f"- Chương/Chủ đề: {req.config.chapter or 'Theo tài liệu đính kèm'}\n"
        f"- Các dạng câu hỏi được phép dùng: {', '.join(allowed_types)}\n"
        f"- Phân bổ nhận thức: {preset_desc}\n"
        f"- Lưu ý môn: {'Bắt buộc ngữ liệu Đọc hiểu ngoài SGK cho Ngữ văn.' if spec_764.get('require_outside_sgk_passage') else 'Phần trả lời ngắn (nếu có) tối đa 4 ký tự số.'}\n"
        "- Các đoạn/ảnh SGK nguồn:"
    )

    parts = _build_grounding_parts(req, header)
    result = generate_structured(
        prompt_parts=parts,
        system_instruction=_EXAM_SYSTEM_INSTRUCTION,
        response_model=ExamGenerateResponse,
        max_retries=2,
        temperature=0.25,
    )

    if not result.insufficient_content and result.questions:
        _normalize_question_shapes(result.questions)
        n = len(result.questions)
        # Distribute exact 10.00 points across n quick-practice questions via Decimal centipoints
        base_x100 = 1000 // n
        rem_x100 = 1000 % n
        for idx, q in enumerate(result.questions):
            pts_x100 = base_x100 + (1 if idx < rem_x100 else 0)
            q.points_x100 = pts_x100
            q.points = float((Decimal(pts_x100) / Decimal(100)).quantize(Decimal("0.01")))
        result.total_points = 10.0
        result.duration_minutes = req.config.duration_minutes

    return result


@router.post("/grade-essay", response_model=GradeEssayResponse)
def grade_essay_endpoint(
    req: GradeEssayRequest,
    _user: AuthenticatedUser = Depends(get_current_user),
) -> GradeEssayResponse:
    """Grade typed or handwritten (image) essay answers against the step-by-step Rubric via Gemini Vision."""
    has_text = bool((req.student_text or "").strip())
    has_images = any(bool(img) for img in (req.student_images or []))
    max_pts = round(float(req.max_points), 2)

    if not has_text and not has_images:
        return GradeEssayResponse(
            question_id=req.question_id,
            earned_points=0.0,
            max_points=max_pts,
            step_breakdown=[
                EssayStepFeedback(
                    step_index=s.step_index,
                    description=s.description,
                    max_points=s.points,
                    earned_points=0.0,
                    status="missing",
                    comment="Học sinh bỏ trống phần bài làm.",
                )
                for s in req.rubric
            ],
            overall_feedback="Bạn chưa nhập lời giải hoặc tải ảnh bài viết tay cho câu này.",
            improvement_tip="Hãy trình bày từng bước giải hoặc chụp ảnh bài làm rõ nét để AI chấm chi tiết.",
        )

    rubric_lines = "\n".join(
        f"- Bước {s.step_index} ({s.points:.2f}đ): {s.description}" for s in req.rubric
    ) or f"- Toàn bài ({max_pts:.2f}đ): Trình bày đúng hướng và kết quả."

    prompt_header = (
        f"Môn: {req.subject or 'THPT'} | Thang điểm tối đa: {max_pts:.2f} điểm.\n"
        f"ĐỀ BÀI:\n{req.prompt}\n\n"
        f"BIỂU ĐIỂM (RUBRIC) BẮT BUỘC BÁM SÁT:\n{rubric_lines}\n"
        + (f"\nĐÁP ÁN / HƯỚNG DẪN CHẤM MẪU:\n{req.sample_solution}\n" if req.sample_solution else "")
        + f"\nBÀI LÀM DẠNG CHỮ CỦA HỌC SINH:\n{req.student_text.strip() or '(Không có, học sinh nộp ảnh viết tay bên dưới)'}"
    )

    parts: List[Any] = [prompt_header]
    for idx, img_data_url in enumerate((req.student_images or [])[:4], start=1):
        img_part = decode_data_url_image(img_data_url)
        if img_part is not None:
            parts.append(f"Ảnh bài làm viết tay trang #{idx}:")
            parts.append(img_part)

    raw = generate_structured(
        prompt_parts=parts,
        system_instruction=_ESSAY_GRADER_INSTRUCTION,
        response_model=GradeEssayResponse,
        max_retries=2,
        temperature=0.1,
    )

    # Recompute exact centipoint sum in Python Decimal (never trust AI mental addition)
    total_x100 = 0
    max_x100 = int((Decimal(str(max_pts)) * Decimal(100)).to_integral_value(rounding=ROUND_HALF_UP))
    for step in raw.step_breakdown:
        s_max_x100 = max(
            0,
            int((Decimal(str(step.max_points)) * Decimal(100)).to_integral_value(rounding=ROUND_HALF_UP)),
        )
        s_earned_x100 = max(
            0,
            min(
                s_max_x100,
                int((Decimal(str(step.earned_points)) * Decimal(100)).to_integral_value(rounding=ROUND_HALF_UP)),
            ),
        )
        step.earned_points = float(Decimal(s_earned_x100) / Decimal(100))
        total_x100 += s_earned_x100

    clamped_total_x100 = min(max_x100, total_x100) if raw.step_breakdown else max(
        0,
        min(
            max_x100,
            int((Decimal(str(raw.earned_points)) * Decimal(100)).to_integral_value(rounding=ROUND_HALF_UP)),
        ),
    )

    raw.question_id = req.question_id
    raw.max_points = max_pts
    raw.earned_points = float(Decimal(clamped_total_x100) / Decimal(100))
    return raw
