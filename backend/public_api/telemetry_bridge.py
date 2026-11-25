"""One-way HTTP delivery of anonymized Zone 2 train telemetry."""

from __future__ import annotations

from asyncio import timeout
from pathlib import Path

import httpx
from pydantic import SecretStr, ValidationError
from pydantic_settings import BaseSettings, SettingsConfigDict

from contracts.schemas import AggregatedTrainTelemetry

_BRIDGE_PATH = "/api/internal/telemetry/aggregate"
_BRIDGE_TIMEOUT_SEC = 2.0


class _BridgeSettings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=Path(__file__).resolve().parents[2] / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
        hide_input_in_errors=True,
    )

    bridge_target_url: str = ""
    bridge_service_token: SecretStr = SecretStr("")
    bridge_demo_replay_enabled: bool = False
    offline_demo_mode: bool = True


class TelemetryBridge:
    def __init__(
        self, client: httpx.AsyncClient, url: httpx.URL, token: SecretStr, *, demo_enabled: bool
    ) -> None:
        self._client = client
        self._url = url
        self._token = token
        self._demo_enabled = demo_enabled

    @classmethod
    def from_env(cls, client: httpx.AsyncClient) -> TelemetryBridge | None:
        try:
            settings = _BridgeSettings()
            target = httpx.URL(settings.bridge_target_url)
        except (ValidationError, OSError, httpx.InvalidURL):
            return None

        token = settings.bridge_service_token.get_secret_value()
        if (
            not token
            or not all(32 < ord(char) < 127 for char in token)
            or target.scheme not in {"http", "https"}
            or not target.host
            or target.path != _BRIDGE_PATH
            or target.userinfo
            or target.query
            or target.fragment
        ):
            return None
        return cls(
            client,
            target,
            settings.bridge_service_token,
            demo_enabled=settings.offline_demo_mode and settings.bridge_demo_replay_enabled,
        )

    async def push(self, telemetry: AggregatedTrainTelemetry) -> bool:
        """Send a qualifying fix and discard the receiver response body."""
        if telemetry.confidence_class != "HIGH_CONCORDANT":
            return False
        if not (
            (telemetry.source_type == "GPS_AGGREGATED" and telemetry.provenance == "OBSERVED")
            or (
                self._demo_enabled
                and telemetry.source_type == "DEMO_REPLAY"
                and telemetry.provenance == "HYPOTHETICAL"
            )
        ):
            return False

        try:
            async with (
                timeout(_BRIDGE_TIMEOUT_SEC),
                self._client.stream(
                    "POST",
                    self._url,
                    headers={"X-Bridge-Service-Token": self._token.get_secret_value()},
                    json=telemetry.model_dump(mode="json"),
                    follow_redirects=False,
                    timeout=_BRIDGE_TIMEOUT_SEC,
                ) as response,
            ):
                return response.status_code == 202
        except (TimeoutError, OSError, httpx.HTTPError):
            return False
