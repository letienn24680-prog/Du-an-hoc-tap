from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from config import settings
from routers import checkpoints, exam, live_token, studio, textbook_cleaner, textbook_index, tutor

app = FastAPI(
    title="StudySGK AI Backend Proxy",
    version="1.0.0",
    description="Backend proxy bảo mật API key Gemini cho ứng dụng ôn tập SGK StudySGK AI.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(exam.router)
app.include_router(live_token.router)
app.include_router(tutor.router)
app.include_router(studio.router)
app.include_router(textbook_index.router)
app.include_router(textbook_cleaner.router)
app.include_router(checkpoints.router)


@app.get("/api/health")
def health_check():
    return {
        "status": "ok",
        "gemini_configured": bool(settings.gemini_api_key),
        "allowed_origins": settings.allowed_origins,
    }
