"""Offline Infofer cache and opt-in server-side polling of an authorized JSON feed.

Live mode uses INFOFER_FEED_URL, INFOFER_AUTH_TOKEN, INFOFER_SCRAPING_AUTHORIZED=true,
and OFFLINE_DEMO_MODE=false. The feed returns an InfoferTrainSnapshot JSON object.
The Parquet cache stores one latest snapshot per complete trip key and source.
"""

from __future__ import annotations

import argparse
import asyncio
import os
from collections.abc import Iterator
from contextlib import contextmanager, suppress
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from hashlib import sha256
from pathlib import Path
from tempfile import NamedTemporaryFile, gettempdir
from time import monotonic
from typing import Literal

import httpx
import pyarrow as pa
import pyarrow.parquet as pq
from pydantic import SecretStr, ValidationError
from pydantic_settings import BaseSettings, SettingsConfigDict

from contracts.schemas import InfoferTrainSnapshot, TrainTripKey

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_SNAPSHOT_PATH = REPO_ROOT / "data" / "processed" / "infofer_snapshot.parquet"
MIN_POLL_INTERVAL_SEC = 60
DEFAULT_BACKOFF_MAX_SEC = 600
MAX_SNAPSHOT_BYTES = 64 * 1024


class _InfoferSettings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=REPO_ROOT / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    offline_demo_mode: Literal["true", "false"] = "true"
    infofer_scraping_authorized: Literal["true", "false"] = "false"
    infofer_feed_url: str = ""
    infofer_auth_token: SecretStr = SecretStr("")
    infofer_poll_interval_sec: int = MIN_POLL_INTERVAL_SEC
    infofer_backoff_max_sec: int = DEFAULT_BACKOFF_MAX_SEC


def _cached_snapshots(path: Path) -> Iterator[InfoferTrainSnapshot]:
    try:
        cache = pq.ParquetFile(path)
    except FileNotFoundError:
        return
    with cache:
        for record in cache.read().to_pylist():
            try:
                snapshot = InfoferTrainSnapshot.model_validate(record)
            except ValidationError:
                continue
            if snapshot.fetched_at_utc.utcoffset() is not None:
                yield snapshot


def load_cached_infofer_snapshot(
    trip_key: TrainTripKey,
    *,
    snapshot_parquet_path: Path,
    now_utc: datetime,
) -> InfoferTrainSnapshot | None:
    """Read the newest usable snapshot for the exact trip, if a cache is available."""
    try:
        latest = max(
            (
                snapshot
                for snapshot in _cached_snapshots(snapshot_parquet_path)
                if snapshot.trip_key == trip_key and snapshot.fetched_at_utc <= now_utc
            ),
            key=lambda snapshot: snapshot.fetched_at_utc,
            default=None,
        )
    except (pa.ArrowException, OSError):
        return None
    if latest is None:
        return None
    return latest.model_copy(update={"is_cached_fallback": True})


def _snapshot_key(snapshot: InfoferTrainSnapshot) -> tuple[str, ...]:
    trip = snapshot.trip_key
    return (
        trip.operator,
        trip.train_number,
        trip.service_date.isoformat(),
        trip.direction,
        trip.schedule_edition,
        snapshot.source_type,
    )


@contextmanager
def _lock_cache(path: Path) -> Iterator[None]:
    """Serialize the worker and manual recorder for the same local cache."""
    path_key = sha256(os.path.normcase(path.resolve()).encode("utf-8")).hexdigest()
    lock_path = Path(gettempdir()) / f"orte-infofer-{path_key}.lock"
    with lock_path.open("ab") as lock:
        if os.name == "nt":
            import msvcrt

            msvcrt.locking(lock.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl

            fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
        yield


def record_infofer_snapshot(
    snapshot: InfoferTrainSnapshot,
    *,
    snapshot_parquet_path: Path,
    now_utc: datetime,
) -> None:
    """Atomically retain the most recent authorized snapshot per trip and source."""
    fetched_at = snapshot.fetched_at_utc
    if fetched_at.utcoffset() is None or fetched_at > now_utc:
        raise ValueError("Infofer snapshot must have a timezone-aware, nonfuture timestamp")
    if not snapshot.last_station.strip():
        raise ValueError("Infofer snapshot must name the last station")

    path = snapshot_parquet_path
    with _lock_cache(path):
        records: dict[tuple[str, ...], InfoferTrainSnapshot] = {}
        with suppress(pa.ArrowInvalid):  # A verified new snapshot can replace a corrupt cache.
            for record in _cached_snapshots(path):
                if record.fetched_at_utc > now_utc:
                    continue
                key = _snapshot_key(record)
                existing = records.get(key)
                if existing is None or existing.fetched_at_utc <= record.fetched_at_utc:
                    records[key] = record

        key = _snapshot_key(snapshot)
        existing = records.get(key)
        if existing is not None and fetched_at < existing.fetched_at_utc:
            return
        records[key] = snapshot

        rows = []
        for key in sorted(records):
            record = records[key]
            rows.append(
                {
                    **record.model_dump(),
                    "fetched_at_utc": record.fetched_at_utc.astimezone(UTC),
                    "is_cached_fallback": False,
                }
            )
        table = pa.Table.from_pylist(rows)
        with NamedTemporaryFile(dir=path.parent, suffix=".tmp", delete=False) as file:
            temporary_path = Path(file.name)
        try:
            pq.write_table(table, temporary_path)
            temporary_path.replace(path)
        finally:
            temporary_path.unlink(missing_ok=True)


def _retry_after_seconds(value: str | None) -> float:
    if not value:
        return 0
    try:
        return max(0, float(int(value)))
    except ValueError:
        try:
            deadline = parsedate_to_datetime(value)
        except (TypeError, ValueError, OverflowError):
            return 0
        deadline = deadline.replace(tzinfo=UTC) if deadline.tzinfo is None else deadline
        return max(0, (deadline - datetime.now(UTC)).total_seconds())
    except OverflowError:
        return float("inf")


class InfoferWorker:
    """Poll one explicitly authorized feed and publish snapshots to the local cache."""

    def __init__(self, settings: _InfoferSettings, *, snapshot_parquet_path: Path) -> None:
        url = httpx.URL(settings.infofer_feed_url)
        token = settings.infofer_auth_token.get_secret_value().strip()
        interval = settings.infofer_poll_interval_sec
        if settings.offline_demo_mode != "false" or settings.infofer_scraping_authorized != "true":
            raise ValueError("Live Infofer polling is disabled")
        if url.scheme != "https" or not url.host or url.userinfo or url.fragment:
            raise ValueError("Infofer feed must be a credential-free HTTPS URL")
        if not token or not token.isascii() or not token.isprintable() or " " in token:
            raise ValueError("Infofer feed requires an authorization token")
        if interval < MIN_POLL_INTERVAL_SEC or settings.infofer_backoff_max_sec < interval:
            raise ValueError("Infofer polling interval and backoff must be at least 60 seconds")

        self._feed_url = url
        self._token = token
        self._interval = interval
        self._max_backoff = settings.infofer_backoff_max_sec
        self._delay = self._interval
        self._next_poll_at = 0.0
        self._poll_lock = asyncio.Lock()
        self._cache_path = snapshot_parquet_path

    @classmethod
    def from_env(cls, *, snapshot_parquet_path: Path) -> InfoferWorker | None:
        """Enable polling only with complete, explicitly authorized live settings."""
        try:
            return cls(_InfoferSettings(), snapshot_parquet_path=snapshot_parquet_path)
        except (httpx.InvalidURL, OSError, ValueError):
            return None

    async def _fetch(self, client: httpx.AsyncClient) -> InfoferTrainSnapshot:
        headers = {"Accept": "application/json", "Authorization": f"Bearer {self._token}"}
        async with (
            asyncio.timeout(15),
            client.stream("GET", self._feed_url, headers=headers, follow_redirects=False) as reply,
        ):
            reply.raise_for_status()
            media_type = reply.headers.get("content-type", "").split(";", 1)[0].strip().lower()
            if media_type != "application/json":
                raise ValueError("Infofer feed did not return JSON")
            payload = bytearray()
            async for chunk in reply.aiter_bytes():
                if len(payload) + len(chunk) > MAX_SNAPSHOT_BYTES:
                    raise ValueError("Infofer snapshot exceeds its allowed size")
                payload.extend(chunk)
        return InfoferTrainSnapshot.model_validate_json(payload)

    async def poll_once(self, client: httpx.AsyncClient) -> InfoferTrainSnapshot | None:
        """Attempt one due poll and back off on feed, validation or cache errors."""
        async with self._poll_lock:
            now = monotonic()
            if now < self._next_poll_at:
                return None
            self._next_poll_at = now + self._interval
            retry_after = 0.0
            try:
                snapshot = await self._fetch(client)
                await asyncio.to_thread(
                    record_infofer_snapshot,
                    snapshot,
                    snapshot_parquet_path=self._cache_path,
                    now_utc=datetime.now(UTC),
                )
            except httpx.HTTPStatusError as exc:
                retry_after = _retry_after_seconds(exc.response.headers.get("retry-after"))
            except (httpx.HTTPError, pa.ArrowException, OSError, ValueError):
                pass
            else:
                self._delay = self._interval
                self._next_poll_at = monotonic() + self._delay
                return snapshot

            self._delay = min(self._delay * 2, self._max_backoff)
            self._next_poll_at = monotonic() + max(self._delay, retry_after)
            return None

    async def run(self) -> None:
        """Run the polling loop until the public API shuts down."""
        async with httpx.AsyncClient(timeout=10, trust_env=False) as client:
            while True:
                wait = self._next_poll_at - monotonic()
                if wait > 0:
                    await asyncio.sleep(min(wait, 3600))
                    continue
                await self.poll_once(client)


def record_manual_infofer_snapshot(
    source_path: Path,
    *,
    snapshot_parquet_path: Path = DEFAULT_SNAPSHOT_PATH,
    now_utc: datetime | None = None,
) -> None:
    """Read a manually obtained authorized InfoferTrainSnapshot JSON from disk."""
    with source_path.open("rb") as source:
        payload = source.read(MAX_SNAPSHOT_BYTES + 1)
    if len(payload) > MAX_SNAPSHOT_BYTES:
        raise ValueError("Infofer snapshot exceeds its allowed size")
    snapshot = InfoferTrainSnapshot.model_validate_json(payload)
    record_infofer_snapshot(
        snapshot,
        snapshot_parquet_path=snapshot_parquet_path,
        now_utc=now_utc or datetime.now(UTC),
    )


def main(argv: list[str] | None = None) -> int:
    """Record a local, manually obtained authorized Infofer snapshot without networking."""
    parser = argparse.ArgumentParser(description=main.__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    record = commands.add_parser("record", help="Import an authorized InfoferTrainSnapshot JSON")
    record.add_argument("snapshot", type=Path)
    record.add_argument("--output", type=Path, default=DEFAULT_SNAPSHOT_PATH)
    args = parser.parse_args(argv)
    try:
        record_manual_infofer_snapshot(args.snapshot, snapshot_parquet_path=args.output)
    except (pa.ArrowException, OSError, ValueError):
        parser.error("Could not record the authorized Infofer JSON snapshot")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
