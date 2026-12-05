import os
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from config import DEFAULT_ALLOWED_ORIGINS, _parse_origins, settings
from routers import (
    checkpoints,
    exam,
    live_token,
    study_guide,
    studio,
    textbook_cleaner,
    textbook_index,
    tutor,
)

app = FastAPI(
    title="StudySGK AI Backend Proxy",
    version="1.0.0",
    description="Backend proxy bảo mật API key xKiro cho ứng dụng ôn tập SGK StudySGK AI.",
)

allowed_origins = _parse_origins(
    os.getenv("ALLOWED_ORIGINS", ",".join(settings.allowed_origins or DEFAULT_ALLOWED_ORIGINS))
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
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
app.include_router(study_guide.router)


@app.get("/health")
def render_health_check():
    return {"status": "ok"}


@app.get("/api/health")
def health_check():
    configured = settings.ai_configured
    return {
        "status": "ok",
        "ai_provider": "xkiro",
        "ai_model": settings.xkiro_model,
        "ai_configured": configured,
        "gemini_configured": configured,
        "allowed_origins": settings.allowed_origins,
    }
