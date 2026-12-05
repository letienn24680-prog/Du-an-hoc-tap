# StudySGK AI

Ứng dụng web ôn tập Sách Giáo Khoa (SGK) thông minh với 5 khung tính năng:
1. **TextbookViewer & SmartPicker**: Mục lục SGK mẫu, đọc file PDF (windowed rendering chống tràn RAM, hỗ trợ bôi đen chữ + khoanh vùng ảnh Retina-safe), và dán chữ / ảnh (`Ctrl+V`) kèm Giỏ kiến thức đa trang.
2. **ExamGenerator & ExamRunner**: Tạo đề bám sát 100% SGK bằng Gemini Structured Output (Trắc nghiệm 4 chọn 1, Đúng/Sai 4 ý thang lũy tiến, Trả lời ngắn), render KaTeX an toàn, lưu nháp tự động và đồng hồ chống trễ tab nền.
3. **FaceToFaceTutor**: Gia sư thoại 2 tầng (Gemini Live Audio 16kHz/24kHz PCM qua backend proxy/token + chế độ dự phòng Web Speech `vi-VN`), Bảng trắng thông minh KaTeX, chống vọng âm và ngắt lời tức thì (Barge-in).
4. **ActiveRecallStudio**: Luyện giảng lại theo phương pháp Feynman (chặn chấm ảo <15 từ), Sơ đồ tư duy Mermaid (kèm cây phân cấp dự phòng & xuất PNG 2x), Flashcard 2 mặt 3D chuẩn Safari/iOS.
5. **MistakeBank & ProgressDashboard**: Gom lỗi sai tự động (chống trùng lặp bằng hash), lặp lại ngắt quãng SM-2 theo múi giờ cục bộ, biểu đồ Recharts và đồng bộ dữ liệu Guest lên Supabase.

## Cấu trúc thư mục
- `/frontend`: React + Vite + TypeScript + Tailwind CSS + Zustand
- `/backend`: Python FastAPI proxy bảo mật `GEMINI_API_KEY`
- `supabase_schema.sql`: Schema 7 bảng + Row Level Security (RLS) + Storage bucket
- `vercel.json`: SPA fallback rewrite (`/(.*) -> /index.html`)

## Cài đặt & Chạy thử

### 1. Cấu hình biến môi trường
Sao chép file mẫu và điền khóa của bạn (tuyệt đối không đưa `GEMINI_API_KEY` vào `frontend/.env`):
```bash
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
```

### 2. Khởi chạy Backend (FastAPI)
```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
```

### 3. Khởi chạy Frontend (Vite)
```bash
cd frontend
npm install
npm run dev
```

### 4. Supabase (Tùy chọn — có Chế độ Khách hoạt động ngay)
Chạy nội dung file `supabase_schema.sql` trong **Supabase SQL Editor**, sau đó điền `VITE_SUPABASE_URL` và `VITE_SUPABASE_ANON_KEY` vào `frontend/.env`.

### 5. Kiểm thử
```bash
# Backend tests
cd backend && .venv/bin/pytest

# Frontend tests & production build
cd frontend && npm test && npm run build
```
