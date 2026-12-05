"""Real-time corridor conditions for `GET /api/internal/live-conditions` (D-61, D-64).

Station Owner: P3 (P3_Radu)

- Live weather (OBSERVED): one batched Open-Meteo request for the 4 corridor anchors
  (CC BY 4.0, no API key), fed into the audited UIC 60 `railtemp` model to produce a
  MODELED rail temperature and idealized axial stress per anchor.
- Live earthquakes (OBSERVED): recent EMSC-CSEM FDSN events in the Romania bounding box,
  native `M_L` only, each with the distance to the nearest corridor segment.

Offline-first guarantees (Demo Day runs in airplane mode):
- Each feed has a hard 4.0 s deadline; EMSC's frequent fast 502s are retried inside it.
- A failed feed is reported `OFFLINE` with an empty list; the route never raises 5xx.
- Successful fetches are cached in memory for 300 s. A failure is never covered by
  serving expired data as LIVE; after a failure the feed stays OFFLINE for a 60 s
  cool-down instead of making every request wait the full deadline. Nothing is written
  to disk.
- `LIVE_CONDITIONS_DISABLE_NETWORK=true` (or an injected fetcher) makes it deterministic.
"""

from __future__ import annotations

import asyncio
import logging
import math
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

import httpx

from backend.internal_api.store import load_rail_segments
from contracts.schemas import LiveConditionsResponse, LiveSeismicEvent, LiveWeatherStation
from pipeline.rail_physics import estimate_rail_temp_and_stress

logger = logging.getLogger(__name__)

OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast"
EMSC_FDSN_URL = "https://www.seismicportal.eu/fdsnws/event/1/query"
FEED_DEADLINE_SEC = 4.0
CACHE_TTL_SEC = 300
FAILURE_COOLDOWN_SEC = 60
T_NEUTRAL_C = 25.0
STRESS_NEUTRAL_BAND_MPA = 5.0
SEISMIC_LOOKBACK_DAYS = 30
SEISMIC_LIMIT = 5
SEISMIC_MIN_MAG = 2.0
ROMANIA_BBOX = {"minlat": 43.5, "maxlat": 48.3, "minlon": 20.2, "maxlon": 29.8}
RETRYABLE_STATUS = frozenset({502, 503, 504})
RETRY_PAUSE_SEC = 0.25
EARTH_RADIUS_KM = 6371.0088
OFFLINE_NOTE = "Offline mode — live meteorological & seismic feeds paused; archive data active."
PARTIAL_NOTE = "Partial mode — {feeds} feed unavailable; showing the live feed that responded."

FeedStatus = Literal["LIVE", "OFFLINE"]


@dataclass(frozen=True, slots=True)
class Anchor:
    corridor_id: str
    station_name: str
    lat: float
    lon: float


ANCHORS: tuple[Anchor, ...] = (
    Anchor("M300", "Brazi (M300)", 44.8425, 26.0165),
    Anchor("M300", "Predeal (M300)", 45.5050, 25.5764),
    Anchor("M800", "Fetești – Constanța (M800)", 44.4150, 27.8261),
    Anchor("M500", "Buzău – Focșani (M500)", 45.1419, 26.8267),
)

# (url, params) -> parsed JSON; raising anything means "this attempt failed".
JsonFetcher = Callable[[str, dict[str, Any]], Awaitable[Any]]


class FeedError(RuntimeError):
    """A live feed attempt failed (network, HTTP status or unusable payload)."""


async def httpx_fetch_json(url: str, params: dict[str, Any]) -> Any:
    """Default fetcher: GET with retries on transient gateway errors."""
    async with httpx.AsyncClient(timeout=FEED_DEADLINE_SEC, follow_redirects=False) as client:
        while True:
            response = await client.get(url, params=params)
            if response.status_code in RETRYABLE_STATUS:
                await asyncio.sleep(RETRY_PAUSE_SEC)  # the caller's deadline bounds the loop
                continue
            response.raise_for_status()
            return response.json()


# ------------------------------------------------------------------------------
# Parsing (pure, unit-testable)
# ------------------------------------------------------------------------------


def _finite(value: Any, name: str) -> float:
    if isinstance(value, bool) or not isinstance(value, int | float) or not math.isfinite(value):
        raise FeedError(f"{name} is not a finite number")
    return float(value)


def stress_regime(stress_mpa: float) -> Literal["COMPRESSIVE_SUMMER", "NEUTRAL", "TENSILE_WINTER"]:
    if stress_mpa < -STRESS_NEUTRAL_BAND_MPA:
        return "COMPRESSIVE_SUMMER"
    if stress_mpa > STRESS_NEUTRAL_BAND_MPA:
        return "TENSILE_WINTER"
    return "NEUTRAL"


def parse_weather(payload: Any) -> list[LiveWeatherStation]:
    """Open-Meteo batched `current` payload (one entry per anchor, in request order)."""
    entries = payload if isinstance(payload, list) else [payload]
    if len(entries) != len(ANCHORS):
        raise FeedError(f"expected {len(ANCHORS)} locations, got {len(entries)}")
    stations = []
    for anchor, entry in zip(ANCHORS, entries, strict=True):
        try:
            current = entry["current"]
            air = _finite(current["temperature_2m"], "temperature_2m")
            wind = _finite(current["wind_speed_10m"], "wind_speed_10m")
            solar = _finite(current["shortwave_radiation"], "shortwave_radiation")
            precip = _finite(current["precipitation"], "precipitation")
            if wind < 0 or solar < 0 or precip < 0:
                raise FeedError("negative wind, radiation or precipitation")
            observed = datetime.fromisoformat(current["time"]).replace(tzinfo=UTC)
            rail = estimate_rail_temp_and_stress(air, solar, wind, t_neutral_c=T_NEUTRAL_C)
        except (KeyError, TypeError, ValueError, FeedError) as exc:
            logger.warning("live weather: skipping %s (%s)", anchor.station_name, exc)
            continue
        stations.append(
            LiveWeatherStation(
                corridor_id=anchor.corridor_id,
                station_name=anchor.station_name,
                lat=anchor.lat,
                lon=anchor.lon,
                observed_at_utc=observed,
                air_temp_c=round(air, 2),
                wind_speed_ms=round(wind, 2),
                solar_rad_wm2=round(solar, 1),
                precip_mm=round(precip, 2),
                t_rail_est_sun_c=round(rail.t_rail_est_sun_c, 2),
                t_rail_est_shade_c=round(rail.t_rail_est_shade_c, 2),
                t_neutral_assumed_c=rail.t_neutral_assumed_c,
                ideal_thermal_stress_mpa=round(rail.ideal_thermal_stress_mpa, 2),
                stress_regime=stress_regime(rail.ideal_thermal_stress_mpa),
            )
        )
    if not stations:
        raise FeedError("no usable weather station in the Open-Meteo payload")
    return stations


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_RADIUS_KM * math.asin(math.sqrt(min(1.0, a)))


def _corridor_points() -> list[tuple[str, float, float]]:
    """Every corridor segment centre; the 4 anchors if no segments are loaded."""
    points = [(s.corridor_id, s.center_lat, s.center_lon) for s in load_rail_segments()]
    return points or [(a.corridor_id, a.lat, a.lon) for a in ANCHORS]


def nearest_corridor(lat: float, lon: float) -> tuple[str, float]:
    corridor, distance = min(
        ((cid, haversine_km(lat, lon, plat, plon)) for cid, plat, plon in _corridor_points()),
        key=lambda item: item[1],
    )
    return corridor, round(distance, 1)


def parse_seismic(payload: Any) -> list[LiveSeismicEvent]:
    """EMSC FDSN GeoJSON; native M_L events only, newest first, at most 5."""
    features = payload.get("features") if isinstance(payload, dict) else None
    if not isinstance(features, list):
        raise FeedError("EMSC payload has no features list")
    events = []
    for feature in features:
        try:
            props = feature["properties"]
            if str(props.get("magtype", "")).lower() != "ml":
                continue  # contract field is magnitude_ml: never relabel mb/Mw as M_L
            lat = _finite(props["lat"], "lat")
            lon = _finite(props["lon"], "lon")
            depth = _finite(props["depth"], "depth")
            if depth < 0:
                raise FeedError("negative depth")
            corridor, distance = nearest_corridor(lat, lon)
            events.append(
                LiveSeismicEvent(
                    event_id=str(props.get("unid") or feature["id"]),
                    time_utc=datetime.fromisoformat(props["time"].replace("Z", "+00:00")),
                    magnitude_ml=_finite(props["mag"], "mag"),
                    depth_km=depth,
                    lat=lat,
                    lon=lon,
                    region=str(props.get("flynn_region") or "UNKNOWN REGION"),
                    nearest_corridor_id=corridor,
                    distance_km=distance,
                )
            )
        except (KeyError, TypeError, ValueError, AttributeError, FeedError) as exc:
            logger.warning("live seismic: skipping event (%s)", exc)
    events.sort(key=lambda e: e.time_utc, reverse=True)
    return events[:SEISMIC_LIMIT]


# ------------------------------------------------------------------------------
# Feeds, cache and response assembly
# ------------------------------------------------------------------------------


def weather_params() -> dict[str, Any]:
    return {
        "latitude": ",".join(f"{a.lat:.4f}" for a in ANCHORS),
        "longitude": ",".join(f"{a.lon:.4f}" for a in ANCHORS),
        "current": "temperature_2m,wind_speed_10m,shortwave_radiation,precipitation",
        "wind_speed_unit": "ms",
        "timezone": "GMT",
    }


def seismic_params(now: datetime) -> dict[str, Any]:
    start = now - timedelta(days=SEISMIC_LOOKBACK_DAYS)
    return {
        "format": "json",
        "limit": SEISMIC_LIMIT,
        "minmag": SEISMIC_MIN_MAG,
        **ROMANIA_BBOX,
        "starttime": start.strftime("%Y-%m-%dT%H:%M:%S"),
        "orderby": "time",
    }


@dataclass(frozen=True, slots=True)
class _Cached:
    items: tuple[Any, ...]
    fetched_at_utc: datetime
    fetched_monotonic: float


class LiveConditionsService:
    """Fetches both feeds in parallel with per-feed deadline, retry and 300 s cache."""

    def __init__(
        self,
        fetcher: JsonFetcher = httpx_fetch_json,
        *,
        clock: Callable[[], float] = time.monotonic,
        ttl_sec: int = CACHE_TTL_SEC,
        deadline_sec: float = FEED_DEADLINE_SEC,
        cooldown_sec: float = FAILURE_COOLDOWN_SEC,
    ) -> None:
        self.fetcher = fetcher
        self._clock = clock
        self._ttl = ttl_sec
        self._deadline = deadline_sec
        self._cooldown = cooldown_sec
        self._cache: dict[str, _Cached] = {}
        self._failed_at: dict[str, float] = {}
        self._locks: dict[str, asyncio.Lock] = {}

    def clear(self) -> None:
        self._cache.clear()
        self._failed_at.clear()

    def _fresh(self, name: str) -> _Cached | None:
        cached = self._cache.get(name)
        if cached and self._clock() - cached.fetched_monotonic < self._ttl:
            return cached
        return None

    def _cooling_down(self, name: str) -> bool:
        failed = self._failed_at.get(name)
        return failed is not None and self._clock() - failed < self._cooldown

    async def _feed(
        self, name: str, url: str, params: dict[str, Any], parse: Callable[[Any], list[Any]]
    ) -> _Cached | None:
        if (cached := self._fresh(name)) or self._cooling_down(name):
            return cached
        lock = self._locks.setdefault(name, asyncio.Lock())
        async with lock:  # one upstream request per feed at a time
            if (cached := self._fresh(name)) or self._cooling_down(name):
                return cached
            try:
                payload = await asyncio.wait_for(self.fetcher(url, params), self._deadline)
                items = parse(payload)
            except Exception as exc:  # any failure -> OFFLINE, never 5xx
                logger.warning("live feed %s unavailable: %s", name, type(exc).__name__)
                self._failed_at[name] = self._clock()
                return None
            fresh = _Cached(tuple(items), datetime.now(UTC), self._clock())
            self._cache[name] = fresh
            self._failed_at.pop(name, None)
            return fresh

    async def build(self, *, network_disabled: bool = False) -> LiveConditionsResponse:
        now = datetime.now(UTC)
        if network_disabled:
            weather = seismic = None
        else:
            weather, seismic = await asyncio.gather(
                self._feed("weather", OPEN_METEO_URL, weather_params(), parse_weather),
                self._feed("seismic", EMSC_FDSN_URL, seismic_params(now), parse_seismic),
            )
        weather_status: FeedStatus = "LIVE" if weather else "OFFLINE"
        seismic_status: FeedStatus = "LIVE" if seismic else "OFFLINE"
        live_feeds = [f for f in (weather, seismic) if f]
        if len(live_feeds) == 2:
            live_status, note = "LIVE", None
        elif live_feeds:
            down = "weather" if weather is None else "seismic"
            live_status, note = "PARTIAL", PARTIAL_NOTE.format(feeds=down)
        else:
            live_status, note = "OFFLINE", OFFLINE_NOTE
        return LiveConditionsResponse(
            # Age of the oldest live data shown, so a cached feed is never presented as new.
            fetched_at_utc=min((f.fetched_at_utc for f in live_feeds), default=now),
            live_status=live_status,
            weather_status=weather_status,
            seismic_status=seismic_status,
            weather_stations=list(weather.items) if weather else [],
            seismic_events=list(seismic.items) if seismic else [],
            cache_ttl_sec=self._ttl,
            offline_note=note,
        )


live_conditions_service = LiveConditionsService()
