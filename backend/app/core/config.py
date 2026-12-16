"""UrbanFlow FastAPI Backend Configuration."""

from __future__ import annotations

import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    app_name: str = "UrbanFlow Traffic Intelligence API"
    environment: str = os.getenv("URBANFLOW_ENV", "development")
    cors_origins: tuple[str, ...] = tuple(
        os.getenv("CORS_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000").split(",")
    )
    database_url: str = os.getenv("DATABASE_URL", "")
    cv_model_path: str = os.getenv("YOLO_MODEL_PATH", "")
    cv_test_mode: bool = os.getenv("CV_TEST_MODE", "true").lower() == "true"


settings = Settings()
