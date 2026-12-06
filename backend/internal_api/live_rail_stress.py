"""Hourly live MODELED rail temperature & stress map for `GET /api/internal/live-rail-stress`.

Station Owner: P3 (P3_Radu) — D-67, DECISIONS.md D-72.

- 4 evenly spaced weather anchors per corridor (12 for M300/M800/M500), placed on the
  segment centres at 0, 1/3, 2/3 and 1 of the corridor's OSM chainage, fetched in ONE
  batched Open-Meteo `current` request.
- Each segment's weather is linearly interpolated along chainage between its two
  bracketing anchors (held flat beyond the end anchors), then fed into the audited UIC 60
  `estimate_rail_temp_and_stress(t_neutral_c=25.0)`. Everything is MODELED: this is
  never satellite LST.
- Resilience is inherited unchanged from `LiveConditionsService` (D-64): 4.0 s hard
  deadline, 300 s in-memory cache of the computed map, 60 s cool-down after a failure,
  `LIVE_CONDITIONS_DISABLE_NETWORK` / injected fetcher. Offline -> `200` OFFLINE, zero
  segments, a calm note. Nothing is written to disk.
"""

from __future__ import annotations

import logging
import math
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from backend.internal_api.live_conditions import (
    OPEN_METEO_URL,
    T_NEUTRAL_C,
    FeedError,
    LiveConditionsService,
    _finite,
    stress_regime,
)
from backend.internal_api.store import CORRIDOR_IDS, corridor_matches, list_rail_segments
from contracts.schemas import LiveCorridorRailStressResponse, LiveRailStressSegment, RailSegment
from pipeline.rail_physics import estimate_rail_temp_and_stress

logger = logging.getLogger(__name__)

ANCHORS_PER_CORRIDOR = 4
FEED_NAME = "rail_stress_weather"
OFFLINE_NOTE = (
    "Offline mode — live weather feed paused; the hourly modeled rail-stress map resumes "
    "automatically when the network returns. Satellite archive layers remain available."
)
WEATHER_FIELDS = ("temperature_2m", "wind_speed_10m", "shortwave_radiation", "precipitation")


@dataclass(frozen=True, slots=True)
class StressAnchor:
    corridor_id: str
    segment_id: str
    chainage_m: float
    lat: float
    lon: float


@dataclass(frozen=True, slots=True)
class AnchorWeather:
    anchor: StressAnchor
    observed_at_utc: datetime
    air_temp_c: float
    wind_speed_ms: float
    solar_rad_wm2: float
    precip_mm: float


def _mid(segment: RailSegment) -> float:
    return (segment.geom_dist_start_m + segment.geom_dist_end_m) / 2.0


def corridor_anchors() -> list[StressAnchor]:
    """4 anchors per corridor at 0, 1/3, 2/3, 1 of its chainage (segment centres)."""
    anchors: list[StressAnchor] = []
    for corridor_id in CORRIDOR_IDS:
        segments = sorted(list_rail_segments(corridor_id), key=_mid)
        if not segments:
            continue
        start, end = _mid(segments[0]), _mid(segments[-1])
        chosen: list[RailSegment] = []
        for i in range(ANCHORS_PER_CORRIDOR):
            target = start + (end - start) * i / (ANCHORS_PER_CORRIDOR - 1)
            nearest = min(segments, key=lambda s, t=target: abs(_mid(s) - t))
            if nearest not in chosen:
                chosen.append(nearest)
        anchors += [
            StressAnchor(corridor_id, s.segment_id, _mid(s), s.center_lat, s.center_lon)
            for s in chosen
        ]
    return anchors


def weather_params(anchors: list[StressAnchor]) -> dict[str, Any]:
    return {
        "latitude": ",".join(f"{a.lat:.4f}" for a in anchors),
        "longitude": ",".join(f"{a.lon:.4f}" for a in anchors),
        "current": ",".join(WEATHER_FIELDS),
        "wind_speed_unit": "ms",
        "timezone": "GMT",
    }


def parse_anchor_weather(payload: Any, anchors: list[StressAnchor]) -> list[AnchorWeather]:
    entries = payload if isinstance(payload, list) else [payload]
    if len(entries) != len(anchors):
        raise FeedError(f"expected {len(anchors)} locations, got {len(entries)}")
    parsed: list[AnchorWeather] = []
    for anchor, entry in zip(anchors, entries, strict=True):
        try:
            current = entry["current"]
            values = [_finite(current[f], f) for f in WEATHER_FIELDS]
            if min(values[1:]) < 0:
                raise FeedError("negative wind, radiation or precipitation")
            observed = datetime.fromisoformat(current["time"]).replace(tzinfo=UTC)
        except (KeyError, TypeError, ValueError, FeedError) as exc:
            logger.warning("live rail stress: skipping anchor %s (%s)", anchor.segment_id, exc)
            continue
        parsed.append(AnchorWeather(anchor, observed, *values))
    if not parsed:
        raise FeedError("no usable anchor in the Open-Meteo payload")
    return parsed


def _interpolate(weather: list[AnchorWeather], chainage_m: float) -> AnchorWeather:
    """Linear interpolation along chainage; flat beyond the end anchors."""
    ordered = sorted(weather, key=lambda w: w.anchor.chainage_m)
    if chainage_m <= ordered[0].anchor.chainage_m:
        return ordered[0]
    if chainage_m >= ordered[-1].anchor.chainage_m:
        return ordered[-1]
    for lo, hi in zip(ordered, ordered[1:], strict=False):
        if lo.anchor.chainage_m <= chainage_m <= hi.anchor.chainage_m:
            span = hi.anchor.chainage_m - lo.anchor.chainage_m
            f = 0.0 if span <= 0 else (chainage_m - lo.anchor.chainage_m) / span
            return AnchorWeather(
                anchor=lo.anchor,
                observed_at_utc=min(lo.observed_at_utc, hi.observed_at_utc),
                air_temp_c=lo.air_temp_c + f * (hi.air_temp_c - lo.air_temp_c),
                wind_speed_ms=lo.wind_speed_ms + f * (hi.wind_speed_ms - lo.wind_speed_ms),
                solar_rad_wm2=lo.solar_rad_wm2 + f * (hi.solar_rad_wm2 - lo.solar_rad_wm2),
                precip_mm=lo.precip_mm + f * (hi.precip_mm - lo.precip_mm),
            )
    return ordered[-1]  # pragma: no cover - unreachable for sorted anchors


def build_segments(weather: list[AnchorWeather]) -> list[LiveRailStressSegment]:
    """MODELED stress for every segment of every corridor with at least one anchor."""
    rows: list[LiveRailStressSegment] = []
    for corridor_id in CORRIDOR_IDS:
        corridor_weather = [w for w in weather if w.anchor.corridor_id == corridor_id]
        if not corridor_weather:
            continue
        for segment in list_rail_segments(corridor_id):
            w = _interpolate(corridor_weather, _mid(segment))
            try:
                rail = estimate_rail_temp_and_stress(
                    w.air_temp_c, w.solar_rad_wm2, w.wind_speed_ms, t_neutral_c=T_NEUTRAL_C
                )
            except ValueError as exc:
                logger.warning("live rail stress: skipping %s (%s)", segment.segment_id, exc)
                continue
            if not math.isfinite(rail.ideal_thermal_stress_mpa):
                continue
            rows.append(
                LiveRailStressSegment(
                    segment_id=segment.segment_id,
                    corridor_id=corridor_id,
                    observed_at_utc=w.observed_at_utc,
                    air_temp_c=round(w.air_temp_c, 2),
                    wind_speed_ms=round(w.wind_speed_ms, 2),
                    solar_rad_wm2=round(w.solar_rad_wm2, 1),
                    precip_mm=round(w.precip_mm, 2),
                    t_rail_est_sun_c=round(rail.t_rail_est_sun_c, 2),
                    t_rail_est_shade_c=round(rail.t_rail_est_shade_c, 2),
                    t_neutral_assumed_c=rail.t_neutral_assumed_c,
                    ideal_thermal_stress_mpa=round(rail.ideal_thermal_stress_mpa, 2),
                    stress_regime=stress_regime(rail.ideal_thermal_stress_mpa),
                )
            )
    return rows


@dataclass(frozen=True, slots=True)
class _RailStressMap:
    """What is cached: the computed map plus the anchors that produced it."""

    segments: tuple[LiveRailStressSegment, ...]
    anchors: tuple[AnchorWeather, ...]


class LiveRailStressService(LiveConditionsService):
    """Reuses the D-64 deadline, cache, cool-down and fetcher; adds the corridor map."""

    async def build_rail_stress(
        self, corridor_id: str = "ALL", *, network_disabled: bool = False
    ) -> LiveCorridorRailStressResponse:
        now = datetime.now(UTC)
        cached = None
        anchors = corridor_anchors()
        if not network_disabled and anchors:

            def parse(payload: Any) -> list[_RailStressMap]:
                weather = parse_anchor_weather(payload, anchors)
                return [_RailStressMap(tuple(build_segments(weather)), tuple(weather))]

            cached = await self._feed(FEED_NAME, OPEN_METEO_URL, weather_params(anchors), parse)
        if cached is None:
            return LiveCorridorRailStressResponse(
                fetched_at_utc=now,
                live_status="OFFLINE",
                corridor_id=corridor_id,
                sampled_anchor_count=0,
                segments=[],
                cache_ttl_sec=self._ttl,
                offline_note=OFFLINE_NOTE,
            )
        stress_map: _RailStressMap = cached.items[0]
        return LiveCorridorRailStressResponse(
            fetched_at_utc=cached.fetched_at_utc,
            live_status="LIVE",
            corridor_id=corridor_id,
            sampled_anchor_count=sum(
                corridor_matches(corridor_id, w.anchor.corridor_id) for w in stress_map.anchors
            ),
            segments=[
                s for s in stress_map.segments if corridor_matches(corridor_id, s.corridor_id)
            ],
            cache_ttl_sec=self._ttl,
        )


live_rail_stress_service = LiveRailStressService()
