"""Zone 1 Internal API runtime settings (environment variables / local `.env`).

Station Owner: P3 (P3_Radu)

Variable names match `.env.example`. `.env` itself is gitignored and never committed.
"""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parents[2]


class InternalApiSettings(BaseSettings):
    """Security-relevant settings for the Zone 1 Internal API."""

    model_config = SettingsConfigDict(
        env_file=REPO_ROOT / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    internal_jwt_secret: str | None = Field(
        default=None,
        description=(
            "HS256 signing secret for staff JWTs (INTERNAL_JWT_SECRET). "
            "When unset or empty, every JWT is rejected with 401."
        ),
    )
    bridge_service_token: str | None = Field(
        default=None,
        description=(
            "BRIDGE_SERVICE_TOKEN shared with the Zone 2 bridge client. When unset or empty, "
            "every `POST /api/internal/telemetry/aggregate` is rejected with 401 (fail closed)."
        ),
    )
    live_conditions_disable_network: bool = Field(
        default=False,
        description=(
            "LIVE_CONDITIONS_DISABLE_NETWORK. When true, `GET /api/internal/live-conditions` "
            "never calls Open-Meteo / EMSC and answers OFFLINE (deterministic tests, airplane "
            "mode rehearsals)."
        ),
    )
    offline_demo_mode: bool = Field(
        default=True,
        description=(
            "OFFLINE_DEMO_MODE. When true, the fixed `viewer-demo-token` / "
            "`analyst-demo-token` / `admin-demo-token` bearer tokens are accepted "
            "(audit-logged as auth_method=demo_token). Set false for any non-demo deployment."
        ),
    )


@lru_cache(maxsize=1)
def get_settings() -> InternalApiSettings:
    """Return cached settings (override via `app.dependency_overrides[get_settings]`)."""
    return InternalApiSettings()
