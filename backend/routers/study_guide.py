import io
import unicodedata
import xml.etree.ElementTree as ET
import zipfile
from typing import Any, List

import fitz
from fastapi import APIRouter, Depends, File, HTTPException, UploadFile

from core.auth import AuthenticatedUser, get_current_user
from models.schemas import StudyGuideFileExtractResponse
from services.ai_client import encode_image_bytes, generate_with_fallback

router = APIRouter(prefix="/api/study-guide", tags=["study-guide"])

_OCR_SYSTEM_INSTRUCTION = """
Bạn là hệ thống OCR & biên tập đề cương ôn tập THPT Việt Nam.
Hãy chép lại NGUYÊN VĂN 100% toàn bộ văn bản, câu hỏi, đề mục, đáp án (nếu có) từ tài liệu/ảnh chụp được cung cấp.
- Mọi công thức Toán/Lý/Hóa/Sinh chuyển thành LaTeX chuẩn KaTeX (`$...$` hoặc `$$...$$`).
- Giữ nguyên cấu trúc câu 1, câu 2, phần A/B/C/D, mục I, II, III... Không tự bịa thêm và không lược bớt nội dung.
- Chỉ trả về nội dung văn bản đã trích xuất, không thêm lời bình luận thừa.
""".strip()


def _extract_docx_bytes(raw_bytes: bytes) -> str:
    """Extract paragraphs and table cells from a .docx archive cleanly using stdlib zipfile + ElementTree."""
    paragraphs: List[str] = []
    with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
        if "word/document.xml" not in zf.namelist():
            raise HTTPException(
                status_code=400,
                detail="File .docx không hợp lệ (thiếu word/document.xml).",
            )
        xml_bytes = zf.read("word/document.xml")

    root = ET.fromstring(xml_bytes)
    ns = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    for p_el in root.iter(f"{ns}p"):
        runs = [t_el.text for t_el in p_el.iter(f"{ns}t") if t_el.text]
        line = unicodedata.normalize("NFC", "".join(runs)).strip()
        if line:
            paragraphs.append(line)
    return "\n".join(paragraphs)


def _extract_image_parts_with_gemini_ocr(
    parts: List[Any],
    prompt_header: str,
) -> str:
    raw_output = generate_with_fallback(
        prompt_parts=[prompt_header] + parts,
        system_instruction=_OCR_SYSTEM_INSTRUCTION,
        response_format_json=False,
        temperature=0.1,
        max_output_tokens=16384,
    )
    raw_str = raw_output if isinstance(raw_output, str) else (getattr(raw_output, "text", None) or "")
    text = unicodedata.normalize("NFC", raw_str).strip()
    if not text:
        raise HTTPException(
            status_code=422,
            detail="Không trích xuất được chữ từ ảnh/tài liệu scan này. Hãy thử ảnh rõ nét hơn.",
        )
    return text


@router.post("/extract-file", response_model=StudyGuideFileExtractResponse)
async def extract_study_guide_file(
    file: UploadFile = File(...),
    _user: AuthenticatedUser = Depends(get_current_user),
) -> StudyGuideFileExtractResponse:
    """
    Extract verbatim study-guide text from `.txt`, `.md`, `.docx`, `.pdf` (text or scan via Gemini Vision),
    and `.png`/`.jpg`/`.jpeg`/`.webp` images (Gemini Vision OCR).
    """
    filename = unicodedata.normalize("NFC", file.filename or "de_cuong").strip()
    lower_name = filename.lower()
    raw_bytes = await file.read()

    if not raw_bytes:
        raise HTTPException(status_code=400, detail="File đề cương rỗng, không thể đọc.")
    if len(raw_bytes) > 25 * 1024 * 1024:
        raise HTTPException(
            status_code=400,
            detail="File đề cương vượt quá giới hạn tối đa 25 MB.",
        )

    # 1. Plain text files (.txt, .md)
    if lower_name.endswith((".txt", ".md")) or (file.content_type or "").startswith("text/"):
        try:
            text = unicodedata.normalize("NFC", raw_bytes.decode("utf-8")).strip()
        except UnicodeDecodeError:
            text = unicodedata.normalize("NFC", raw_bytes.decode("latin-1", errors="replace")).strip()
        return StudyGuideFileExtractResponse(
            filename=filename,
            extracted_text=text,
            method="text",
            char_count=len(text),
        )

    # 2. Word documents (.docx)
    if lower_name.endswith(".docx") or (
        file.content_type
        == "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    ):
        try:
            text = _extract_docx_bytes(raw_bytes)
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(
                status_code=400,
                detail=f"Không đọc được file .docx: {exc}",
            )
        return StudyGuideFileExtractResponse(
            filename=filename,
            extracted_text=text,
            method="docx",
            char_count=len(text),
        )

    # 3. PDF documents (text layer first, Gemini Vision OCR fallback when scanned)
    if lower_name.endswith(".pdf") or file.content_type == "application/pdf":
        try:
            doc = fitz.open(stream=raw_bytes, filetype="pdf")
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"File PDF đề cương không hợp lệ: {exc}")

        try:
            total_pages = max(1, int(doc.page_count))
            page_texts: List[str] = []
            for idx in range(total_pages):
                txt = unicodedata.normalize("NFC", doc.load_page(idx).get_text("text") or "").strip()
                if txt:
                    page_texts.append(f"--- Trang {idx + 1} ---\n{txt}")

            combined = "\n\n".join(page_texts).strip()
            if len(combined) >= 80:
                return StudyGuideFileExtractResponse(
                    filename=filename,
                    extracted_text=combined,
                    method="pdf_text",
                    char_count=len(combined),
                )

            # Scanned PDF: render up to 8 pages for xKiro Vision OCR
            img_parts: List[Any] = []
            matrix = fitz.Matrix(1.6, 1.6)
            for idx in range(min(total_pages, 8)):
                pix = doc.load_page(idx).get_pixmap(matrix=matrix, alpha=False)
                img_parts.append(f"Trang {idx + 1}:")
                img_parts.append(
                    encode_image_bytes(pix.tobytes("jpeg"), mime_type="image/jpeg")
                )

            ocr_text = _extract_image_parts_with_gemini_ocr(
                img_parts,
                f"Hãy OCR nguyên văn đề cương từ {min(total_pages, 8)} trang PDF scan sau:",
            )
            return StudyGuideFileExtractResponse(
                filename=filename,
                extracted_text=ocr_text,
                method="xkiro_vision_ocr",
                char_count=len(ocr_text),
            )
        finally:
            doc.close()

    # 4. Image files (.png, .jpg, .jpeg, .webp) -> xKiro Vision OCR
    mime_type = (file.content_type or "").lower()
    if lower_name.endswith((".png", ".jpg", ".jpeg", ".webp")) or mime_type.startswith("image/"):
        resolved_mime = (
            mime_type
            if mime_type.startswith("image/")
            else "image/png"
            if lower_name.endswith(".png")
            else "image/webp"
            if lower_name.endswith(".webp")
            else "image/jpeg"
        )
        ocr_text = _extract_image_parts_with_gemini_ocr(
            [encode_image_bytes(raw_bytes, mime_type=resolved_mime)],
            f"Hãy đọc và chép lại nguyên văn 100% toàn bộ nội dung trong ảnh đề cương '{filename}' (chuyển công thức về KaTeX $...$):",
        )
        return StudyGuideFileExtractResponse(
            filename=filename,
            extracted_text=ocr_text,
            method="xkiro_vision_ocr",
            char_count=len(ocr_text),
        )

    raise HTTPException(
        status_code=400,
        detail="Định dạng file không được hỗ trợ. Vui lòng chọn .pdf, .docx, .txt, .png, .jpg hoặc .jpeg.",
    )
