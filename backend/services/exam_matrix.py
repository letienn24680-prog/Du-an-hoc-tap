import json
import re
import unicodedata
from decimal import Decimal, ROUND_HALF_UP
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from models.schemas import ExamQuestion

_MATRIX_FILE = Path(__file__).resolve().parents[2] / "exam_matrices_2026.json"

_SHORT_ANSWER_RE = re.compile(r"^-?\d+(?:,\d+)?$")


@lru_cache(maxsize=1)
def load_matrices_2026() -> Dict[str, Any]:
    """Load the canonical 2026 Ministry of Education matrix JSON."""
    with _MATRIX_FILE.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def resolve_subject_key(subject_or_code: Optional[str]) -> str:
    """Resolve human subject labels or codes into one of the 12 canonical subject keys."""
    raw = unicodedata.normalize("NFC", subject_or_code or "").strip().lower()
    data = load_matrices_2026()
    subjects = data.get("subjects", [])

    for item in subjects:
        if raw == item["code"]:
            return item["code"]

    # Prefer longer alias matches first so "công nghệ nông nghiệp" won't hit shorter ambiguity
    best_code = "toan"
    best_len = -1
    for item in subjects:
        for alias in item.get("aliases", []):
            norm_alias = unicodedata.normalize("NFC", alias).lower()
            if norm_alias and norm_alias in raw and len(norm_alias) > best_len:
                best_code = item["code"]
                best_len = len(norm_alias)
    return best_code


def get_subject_meta(subject_code: str) -> Dict[str, Any]:
    data = load_matrices_2026()
    for item in data.get("subjects", []):
        if item["code"] == subject_code:
            return item
    return data["subjects"][0]


def resolve_effective_standard(exam_mode: str, requested_variant: str) -> str:
    """
    `thi_thu_thpt_2026` strictly enforces `qd_764`.
    Periodic modes (`giua_ki_1`, `cuoi_ki_1`, `giua_ki_2`, `cuoi_ki_2`) allow `cv_7991` or `qd_764`.
    """
    if exam_mode == "thi_thu_thpt_2026":
        return "qd_764"
    if requested_variant in ("cv_7991", "qd_764"):
        return requested_variant
    return "cv_7991"


def get_matrix_spec(
    subject_code: str,
    exam_mode: str = "thi_thu_thpt_2026",
    standard_variant: str = "qd_764",
) -> Dict[str, Any]:
    data = load_matrices_2026()
    resolved_code = resolve_subject_key(subject_code)
    std_key = resolve_effective_standard(exam_mode, standard_variant)
    std_block = data["standards"][std_key]
    spec = dict(std_block["matrices"][resolved_code])
    spec["subject_code"] = resolved_code
    spec["subject_label"] = get_subject_meta(resolved_code)["label"]
    spec["standard_key"] = std_key
    spec["standard_label"] = std_block["label"]
    spec["cognitive_ratios"] = data["cognitive_ratios"]
    return spec


def validate_short_answer_format(raw: Optional[str]) -> Tuple[bool, str]:
    """
    Enforce 2026 OMR Part III rule: numeric short answer <= 4 characters
    (digits, optional leading '-', optional decimal ','). Converts '.' -> ','.
    """
    s = (raw or "").strip().replace(" ", "").replace(".", ",")
    if not s:
        return False, "0"
    if len(s) > 4:
        # Try rounding numeric string cleanly to <= 4 chars before failing
        try:
            num = Decimal(s.replace(",", "."))
            # Try 2 decimals, 1 decimal, 0 decimals
            for q in ("0.01", "0.1", "1"):
                cand = str(num.quantize(Decimal(q), rounding=ROUND_HALF_UP)).replace(".", ",")
                if "," in cand:
                    cand = cand.rstrip("0").rstrip(",")
                if len(cand) <= 4 and _SHORT_ANSWER_RE.match(cand):
                    return True, cand
        except Exception:
            pass
        return False, s
    if not _SHORT_ANSWER_RE.match(s):
        return False, s
    return True, s


def infer_part_for_question(q: ExamQuestion) -> str:
    if q.part in ("part_i", "part_ii", "part_iii", "part_iv"):
        return q.part
    if q.question_type == "mcq":
        return "part_i"
    if q.question_type == "true_false":
        return "part_ii"
    if q.question_type == "short_answer":
        return "part_iii"
    return "part_iv"


def validate_exam_matrix(
    questions: List[ExamQuestion],
    spec: Dict[str, Any],
) -> Tuple[bool, List[str], List[ExamQuestion], Decimal]:
    """
    Mathematical Python validator (Decimal arithmetic, NEVER AI mental math).
    Checks:
      1. Zero forbidden parts / question types for the subject & standard.
      2. Exact counts per part (and Tin học common/cs/ict tracks).
      3. Part III short answers strictly <= 4 chars (numeric + ',' / '-').
      4. Authoritative points assignment and exact total score == Decimal("10.00").
    """
    errors: List[str] = []
    parts_spec = spec["parts"]
    subject_code = spec.get("subject_code", "")

    grouped: Dict[str, List[ExamQuestion]] = {
        "part_i": [],
        "part_ii": [],
        "part_iii": [],
        "part_iv": [],
    }

    for q in questions:
        part = infer_part_for_question(q)
        q.part = part  # type: ignore[assignment]

        # Enforce essay-only subject rule (Ngữ văn)
        if spec.get("essay_only") and q.question_type != "essay":
            errors.append(f"Môn Ngữ văn bắt buộc Tự luận 100%, không cho phép dạng {q.question_type}.")
            continue

        # Check forbidden part
        part_cfg = parts_spec[part]
        if part_cfg.get("forbidden") or part_cfg.get("count", 0) == 0:
            errors.append(f"Môn {subject_code} ({spec.get('standard_key')}) không có {part}.")
            continue

        grouped[part].append(q)

    ordered: List[ExamQuestion] = []

    for part_name in ("part_i", "part_ii", "part_iii", "part_iv"):
        part_cfg = parts_spec[part_name]
        expected_count = int(part_cfg.get("count", 0))
        bucket = grouped[part_name]

        if expected_count == 0:
            continue

        if len(bucket) > expected_count:
            bucket = bucket[:expected_count]
        elif len(bucket) < expected_count:
            errors.append(
                f"{part_name} thiếu câu hỏi: nhận {len(bucket)}/{expected_count} câu."
            )

        # Assign points strictly in Python via integer centipoints & Decimal
        items_x100: Optional[List[int]] = part_cfg.get("items_x100")
        each_x100 = int(part_cfg.get("points_each_x100", 0))

        # Tin học QD 764: 2 common + 2 cs + 2 ict
        if part_name == "part_ii" and spec.get("requires_track_selection"):
            tracks = part_cfg.get("tracks", {"common": 2, "cs": 2, "ict": 2})
            expected_tracks = (
                ["common"] * int(tracks.get("common", 2))
                + ["cs"] * int(tracks.get("cs", 2))
                + ["ict"] * int(tracks.get("ict", 2))
            )
            for idx_q, q in enumerate(bucket):
                if q.track not in ("common", "cs", "ict") and idx_q < len(expected_tracks):
                    q.track = expected_tracks[idx_q]  # type: ignore[assignment]
            counts_by_track = {
                t: sum(1 for q in bucket if q.track == t) for t in ("common", "cs", "ict")
            }
            for t_key, req_cnt in tracks.items():
                if counts_by_track.get(t_key, 0) != int(req_cnt):
                    errors.append(
                        f"Tin học phần II thiếu/lệch nhánh '{t_key}': {counts_by_track.get(t_key, 0)}/{req_cnt}."
                    )

        for idx_q, q in enumerate(bucket):
            pts_x100 = (
                int(items_x100[idx_q])
                if items_x100 and idx_q < len(items_x100)
                else each_x100
            )
            q.points_x100 = pts_x100
            q.points = float((Decimal(pts_x100) / Decimal(100)).quantize(Decimal("0.01")))

            if part_name == "part_iii":
                ok_sa, norm_sa = validate_short_answer_format(q.short_answer)
                if not ok_sa:
                    errors.append(
                        f"Câu trả lời ngắn '{q.short_answer}' vượt quá 4 ký tự hoặc sai định dạng phiếu tô."
                    )
                else:
                    q.short_answer = norm_sa
                    dot_ver = norm_sa.replace(",", ".")
                    acc = list(q.acceptable_answers or [])
                    if dot_ver not in acc:
                        acc.append(dot_ver)
                    if norm_sa not in acc:
                        acc.insert(0, norm_sa)
                    q.acceptable_answers = acc

            ordered.append(q)

    # Re-index cleanly 1..N
    for idx, q in enumerate(ordered, start=1):
        q.id = f"q_{idx}"

    # Compute exact scored centipoints via Decimal (for Tin học QD 764, score common + 1 elective track)
    total_x100 = Decimal(0)
    tin_elective_seen: Dict[str, int] = {"cs": 0, "ict": 0}
    for q in ordered:
        pts_x100 = Decimal(q.points_x100 or 0)
        if spec.get("requires_track_selection") and q.part == "part_ii" and q.track in ("cs", "ict"):
            # Count only 'cs' when totaling scored exam points (since cs and ict are mutually exclusive 2.0đ each)
            if q.track == "cs":
                total_x100 += pts_x100
            tin_elective_seen[q.track] += 1
        else:
            total_x100 += pts_x100

    total_score = (total_x100 / Decimal(100)).quantize(Decimal("0.01"))
    if total_score != Decimal("10.00"):
        errors.append(f"Tổng điểm đề ({total_score}) khác 10.00 điểm.")

    return (len(errors) == 0), errors, ordered, total_score
