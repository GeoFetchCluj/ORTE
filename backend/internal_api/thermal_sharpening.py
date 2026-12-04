"""MODELED Sentinel-3 1 km -> 100 m thermal sharpening benchmark (D-52).

Station Owner: P3 (P3_Radu)

Serves P2's committed artifacts:

- `data/processed/thermal_sharpening_metrics.json`: the `ThermalSharpeningSummary`
  (either the summary itself or wrapped as `{"summary": ...}`);
- `data/processed/thermal_sharpening_<corridor>.parquet`: `ThermalSharpeningSegmentRow`s.

Until the metrics and the M300 rows exist the route answers 503 (`PENDING`). Artifacts
that fail the frozen contract or the cross-checks below also answer 503 (`INVALID`), so
the demo degrades to "not available" instead of showing inconsistent ML numbers. The
frozen fixture is never served as if it were a real benchmark (DECISIONS.md D-53).

Cross-checks on top of the contract validators:
- model names are unique; `winning_model` is listed and has the lowest RMSE, and
  `winning_model_rmse_c` matches it;
- `baseline_s3_rmse_c` matches a `BASELINE` model; `rmse_reduction_c` / `_pct` agree
  with baseline and winner;
- `cv_strategy` is a 2D spatial block CV (D-52: never random K-fold);
- the S3 / L9 scene IDs and acquisition times are the committed backdrop and corridor
  scenes;
- each row's segment exists in its corridor, appears once, names a benchmarked model, and
  carries no residual when the 1 km S3 pixel is cloud-masked.
"""

from __future__ import annotations

import json
import logging
import math
from dataclasses import dataclass
from functools import lru_cache
from typing import Literal

from pydantic import ValidationError

from backend.internal_api.multiscale import load_backdrop_meta
from backend.internal_api.store import (
    CORRIDOR_IDS,
    PROCESSED_DIR,
    _parquet_records,
    corridor_artifact,
    corridor_matches,
    list_rail_segments,
    load_thermal_observations,
)
from contracts.schemas import (
    ThermalSharpeningResponse,
    ThermalSharpeningSegmentRow,
    ThermalSharpeningSummary,
)

logger = logging.getLogger(__name__)

METRICS_FILE = PROCESSED_DIR / "thermal_sharpening_metrics.json"
REQUIRED_CORRIDOR = "M300"
METRIC_TOLERANCE_C = 0.011  # artifacts round temperatures to 0.01 °C
PCT_TOLERANCE = 0.11  # and percentages to 0.1
ACQ_TIME_TOLERANCE_SEC = 1.0

ArtifactStatus = Literal["PENDING", "INVALID"]


class SharpeningUnavailableError(LookupError):
    """Artifacts missing (`PENDING`) or failing validation (`INVALID`); served as 503."""

    def __init__(self, status: ArtifactStatus, reason: str) -> None:
        super().__init__(reason)
        self.status = status
        self.reason = reason


def _invalid(reason: str) -> SharpeningUnavailableError:
    return SharpeningUnavailableError("INVALID", reason)


def _close(a: float, b: float, tolerance: float) -> bool:
    return math.isfinite(a) and math.isfinite(b) and abs(a - b) <= tolerance


def _check_summary(summary: ThermalSharpeningSummary) -> None:
    names = [m.model_name for m in summary.models]
    if len(names) != len(set(names)):
        raise _invalid("duplicate model_name in summary.models")
    by_name = {m.model_name: m for m in summary.models}
    winner = by_name.get(summary.winning_model)
    if winner is None:
        raise _invalid(f"winning_model {summary.winning_model!r} is not in summary.models")
    if not _close(winner.rmse_c, summary.winning_model_rmse_c, METRIC_TOLERANCE_C):
        raise _invalid("winning_model_rmse_c does not match the winning model's rmse_c")
    if winner.rmse_c > min(m.rmse_c for m in summary.models) + METRIC_TOLERANCE_C:
        raise _invalid("winning_model does not have the lowest out-of-fold RMSE")
    baselines = [m for m in summary.models if m.model_family == "BASELINE"]
    if not any(_close(m.rmse_c, summary.baseline_s3_rmse_c, METRIC_TOLERANCE_C) for m in baselines):
        raise _invalid("baseline_s3_rmse_c does not match any BASELINE model")
    reduction = summary.baseline_s3_rmse_c - summary.winning_model_rmse_c
    if not _close(summary.rmse_reduction_c, reduction, METRIC_TOLERANCE_C * 2):
        raise _invalid("rmse_reduction_c != baseline_s3_rmse_c - winning_model_rmse_c")
    if summary.baseline_s3_rmse_c > 0 and not _close(
        summary.rmse_reduction_pct,
        100.0 * reduction / summary.baseline_s3_rmse_c,
        PCT_TOLERANCE * 5,
    ):
        raise _invalid("rmse_reduction_pct is inconsistent with the RMSE values")
    if "SPATIAL_BLOCK" not in summary.cv_strategy.upper():
        raise _invalid("cv_strategy must be a 2D spatial block CV (never random K-fold)")

    backdrop, _ = load_backdrop_meta()
    if summary.scene_s3_id != backdrop.scene_id:
        raise _invalid("scene_s3_id is not the committed Sentinel-3 backdrop scene")
    if abs((summary.acq_time_s3_utc - backdrop.acq_time_utc).total_seconds()) > (
        ACQ_TIME_TOLERANCE_SEC
    ):
        raise _invalid("acq_time_s3_utc does not match the committed Sentinel-3 scene")
    l9_times = {o.scene_id: o.acq_time_utc for o in load_thermal_observations()}
    if summary.scene_l9_id not in l9_times:
        raise _invalid("scene_l9_id is not a committed corridor Landsat 9 scene")
    if abs((summary.acq_time_l9_utc - l9_times[summary.scene_l9_id]).total_seconds()) > (
        ACQ_TIME_TOLERANCE_SEC
    ):
        raise _invalid("acq_time_l9_utc does not match the committed Landsat 9 scene")


def _check_rows(
    rows: list[ThermalSharpeningSegmentRow], corridor_id: str, model_names: set[str]
) -> None:
    segment_ids = {s.segment_id for s in list_rail_segments(corridor_id)}
    seen: set[str] = set()
    for row in rows:
        where = f"{corridor_id} row {row.segment_id!r}"
        if row.corridor_id != corridor_id:
            raise _invalid(f"{where}: corridor_id {row.corridor_id!r} in the {corridor_id} file")
        if row.segment_id not in segment_ids:
            raise _invalid(f"{where}: unknown segment")
        if row.segment_id in seen:
            raise _invalid(f"{where}: duplicate segment")
        seen.add(row.segment_id)
        if row.model_name not in model_names:
            raise _invalid(f"{where}: model {row.model_name!r} is not benchmarked")
        if row.s3_1km_lst_c is None and row.residual_c is not None:
            raise _invalid(f"{where}: residual without a Sentinel-3 value (cloud fabrication)")


def _load_summary() -> ThermalSharpeningSummary:
    raw = json.loads(METRICS_FILE.read_text(encoding="utf-8"))
    if isinstance(raw, dict) and "summary" in raw:
        raw = raw["summary"]
    return ThermalSharpeningSummary.model_validate(raw)


@dataclass(frozen=True, slots=True)
class _Loaded:
    summary: ThermalSharpeningSummary
    rows: tuple[ThermalSharpeningSegmentRow, ...]


def _artifact_key() -> tuple[tuple[str, int, int], ...]:
    """File identity (name, mtime, size), so artifacts committed later are picked up."""
    paths = [METRICS_FILE] + [corridor_artifact("thermal_sharpening", c) for c in CORRIDOR_IDS]
    key = []
    for path in paths:
        if path.exists():
            stat = path.stat()
            key.append((path.name, stat.st_mtime_ns, stat.st_size))
    return tuple(key)


@lru_cache(maxsize=4)
def _load(key: tuple[tuple[str, int, int], ...]) -> _Loaded:
    names = {name for name, _, _ in key}
    if METRICS_FILE.name not in names:
        raise SharpeningUnavailableError(
            "PENDING", "thermal_sharpening_metrics.json not yet delivered by P2 (D-52)"
        )
    required = corridor_artifact("thermal_sharpening", REQUIRED_CORRIDOR)
    if required.name not in names:
        raise SharpeningUnavailableError(
            "PENDING", f"{required.name} not yet delivered by P2 (D-52)"
        )
    try:
        summary = _load_summary()
        _check_summary(summary)
        model_names = {m.model_name for m in summary.models}
        rows: list[ThermalSharpeningSegmentRow] = []
        for corridor_id in CORRIDOR_IDS:
            path = corridor_artifact("thermal_sharpening", corridor_id)
            if path.name not in names:
                continue
            corridor_rows = [
                ThermalSharpeningSegmentRow.model_validate(record)
                for record in _parquet_records(path, ThermalSharpeningSegmentRow.model_fields)
            ]
            _check_rows(corridor_rows, corridor_id, model_names)
            rows += corridor_rows
    except (ValidationError, ValueError, KeyError) as exc:
        logger.error("thermal sharpening artifacts rejected: %s", exc)
        raise _invalid(f"contract validation failed: {type(exc).__name__}") from exc
    return _Loaded(summary, tuple(rows))


def build_thermal_sharpening(corridor_id: str = "M300") -> ThermalSharpeningResponse:
    """Summary plus the rows of one corridor (or ALL); raises `SharpeningUnavailableError`."""
    loaded = _load(_artifact_key())
    return ThermalSharpeningResponse(
        summary=loaded.summary,
        segments=[r for r in loaded.rows if corridor_matches(corridor_id, r.corridor_id)],
    )
