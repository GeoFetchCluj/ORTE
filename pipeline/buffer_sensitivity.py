"""Corridor Buffer Sensitivity Analysis — 100 m vs. 250 m Landsat 9 LST (`M300`).

Station Owner: P2 (P2_David)

Purpose (PLAN.md Week 3 Gate 4 / Jury Scoreboard KPI):
    Quantifies how sensitive area-weighted Landsat 9 C2 L2SP corridor LST
    aggregation in EPSG:3844 is to widening the extraction buffer around the
    M300 track centerline from 100 m (1× native thermal pixel) to 250 m
    (2.5× native thermal pixel).

Scientific Guardrails (AGENTS.md Guardrail 1):
- Native Landsat 9 thermal resolution is ALWAYS 100 m (delivered on 30 m grid).
- Nearest-neighbor QA_PIXEL masking (bits 1, 2, 3, 4, 5, 7) and DN == 0 -> NaN
  are enforced identically at both buffer radii via
  `pipeline.eo_open.aggregate_segment_thermal_observations`.
- Strict < 50.0% valid coverage GRAY rule is preserved at both radii; pairs
  where either radius is GRAY (`lst_median_c is None`) are excluded from the
  LST delta (never interpolated or fabricated) and counted explicitly as
  threshold flips.
- Strictly DAY scenes only — zero DAY/NIGHT mixing.
"""

from __future__ import annotations

import hashlib
import json
import math
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from pathlib import Path

import numpy as np
import pandas as pd

from pipeline.eo_open import (
    DEFAULT_M300_L9_SCENES,
    LANDSAT9_DELIVERED_GRID_M,
    LANDSAT9_NATIVE_RESOLUTION_M,
    MIN_VALID_COVERAGE_PCT,
    TARGET_METRIC_CRS,
    aggregate_segment_thermal_observations,
    fetch_landsat9_corridor_scene,
)

DEFAULT_BUFFER_NARROW_M: float = 100.0
DEFAULT_BUFFER_WIDE_M: float = 250.0
BRAZI_BUFTEA_START_IDX: int = 116
BRAZI_BUFTEA_END_IDX: int = 150


@dataclass(frozen=True, slots=True)
class SceneSensitivityStats:
    """Per-scene 100 m vs. 250 m LST and cloud-coverage sensitivity metrics."""

    scene_id: str
    acq_time_utc: str
    pass_type: str
    total_segments: int
    valid_100m_count: int
    valid_250m_count: int
    matched_valid_pairs: int
    coverage_threshold_flips: int
    mean_abs_delta_c: float
    median_abs_delta_c: float
    p95_abs_delta_c: float
    max_abs_delta_c: float
    mean_signed_delta_250_minus_100_c: float
    max_abs_delta_segment_id: str | None


@dataclass(frozen=True, slots=True)
class BufferSensitivitySummary:
    """Top-level Gate 4 summary exported for Jury Scoreboard & manifest provenance."""

    corridor_id: str
    generated_at_utc: str
    crs: str
    sensor: str
    native_resolution_m: int
    delivered_grid_m: int
    pass_type: str
    narrow_buffer_m: float
    wide_buffer_m: float
    min_valid_coverage_pct: float
    total_segment_scene_rows: int
    matched_valid_pairs: int
    coverage_threshold_flips: int
    buffer_sensitivity_100m_vs_250m_delta_c: float
    median_abs_delta_c: float
    p95_abs_delta_c: float
    max_abs_delta_c: float
    mean_signed_delta_250_minus_100_c: float
    brazi_buftea_matched_pairs: int
    brazi_buftea_mean_abs_delta_c: float
    brazi_buftea_mean_signed_delta_c: float
    per_scene: list[SceneSensitivityStats]
    parquet_path: str
    parquet_sha256: str
    methodology: str
    provenance: str = "OBSERVED"


def _compute_delta_stats(frame: pd.DataFrame) -> tuple[float, float, float, float, float]:
    """Return (mean_abs, median_abs, p95_abs, max_abs, mean_signed) on matched valid rows."""
    matched = frame[frame["both_valid"]].copy()
    if matched.empty:
        return 0.0, 0.0, 0.0, 0.0, 0.0
    abs_vals = matched["abs_delta_c"].to_numpy(dtype=np.float64)
    signed_vals = matched["signed_delta_c"].to_numpy(dtype=np.float64)
    return (
        round(float(np.mean(abs_vals)), 3),
        round(float(np.median(abs_vals)), 3),
        round(float(np.percentile(abs_vals, 95)), 3),
        round(float(np.max(abs_vals)), 3),
        round(float(np.mean(signed_vals)), 3),
    )


def _is_brazi_buftea_segment(segment_id: str) -> bool:
    """Return True if segment_id falls inside Brazi–Buftea anchor (M300_SEG_116..150)."""
    parts = segment_id.split("_")
    if len(parts) != 3 or not parts[2].isdigit():
        return False
    idx = int(parts[2])
    return BRAZI_BUFTEA_START_IDX <= idx <= BRAZI_BUFTEA_END_IDX


def compute_buffer_sensitivity(
    segments_parquet_path: Path,
    raw_landsat_dir: Path,
    *,
    scene_ids: tuple[str, ...] = DEFAULT_M300_L9_SCENES,
    narrow_buffer_m: float = DEFAULT_BUFFER_NARROW_M,
    wide_buffer_m: float = DEFAULT_BUFFER_WIDE_M,
    corridor_id: str = "M300",
) -> tuple[pd.DataFrame, list[SceneSensitivityStats]]:
    """Compare 100 m vs. 250 m Landsat 9 LST aggregation across all M300 DAY scenes.

    Reuses cached local ST_B10 & QA_PIXEL GeoTIFFs in ``raw_landsat_dir`` (no network
    calls required when scenes are already cached) and preserves every Guardrail 1 check.
    """
    if narrow_buffer_m <= 0.0 or wide_buffer_m <= 0.0:
        raise ValueError("Buffer radii must be strictly positive")
    if wide_buffer_m <= narrow_buffer_m:
        raise ValueError("wide_buffer_m must be strictly greater than narrow_buffer_m")

    rows: list[dict[str, object]] = []
    per_scene_stats: list[SceneSensitivityStats] = []

    for scene_id in scene_ids:
        st_path, qa_path, meta = fetch_landsat9_corridor_scene(
            scene_id=scene_id,
            segments_parquet_path=segments_parquet_path,
            output_root_dir=raw_landsat_dir,
        )
        acq_ts = datetime.fromisoformat(str(meta["acq_time_utc"]).replace("Z", "+00:00"))

        obs_narrow = aggregate_segment_thermal_observations(
            st_b10_path=st_path,
            qa_pixel_path=qa_path,
            segments_parquet_path=segments_parquet_path,
            scene_id=scene_id,
            pass_type="DAY",
            acq_time_utc=acq_ts,
            buffer_radius_m=narrow_buffer_m,
            meteo_source="SENSITIVITY_LST_ONLY",
        )
        obs_wide = aggregate_segment_thermal_observations(
            st_b10_path=st_path,
            qa_pixel_path=qa_path,
            segments_parquet_path=segments_parquet_path,
            scene_id=scene_id,
            pass_type="DAY",
            acq_time_utc=acq_ts,
            buffer_radius_m=wide_buffer_m,
            meteo_source="SENSITIVITY_LST_ONLY",
        )

        wide_by_seg = {obs.segment_id: obs for obs in obs_wide}
        scene_rows: list[dict[str, object]] = []
        for narrow in obs_narrow:
            wide = wide_by_seg[narrow.segment_id]
            valid_narrow = narrow.lst_median_c is not None
            valid_wide = wide.lst_median_c is not None
            both_valid = valid_narrow and valid_wide
            flipped = valid_narrow != valid_wide

            if both_valid:
                assert narrow.lst_median_c is not None and wide.lst_median_c is not None
                signed_delta = round(wide.lst_median_c - narrow.lst_median_c, 3)
                abs_delta = round(abs(signed_delta), 3)
            else:
                signed_delta = None
                abs_delta = None

            row = {
                "corridor_id": corridor_id,
                "segment_id": narrow.segment_id,
                "scene_id": scene_id,
                "acq_time_utc": acq_ts,
                "pass_type": "DAY",
                "native_resolution_m": LANDSAT9_NATIVE_RESOLUTION_M,
                "delivered_grid_m": LANDSAT9_DELIVERED_GRID_M,
                "narrow_buffer_m": narrow_buffer_m,
                "wide_buffer_m": wide_buffer_m,
                "valid_coverage_100m_pct": narrow.valid_coverage_pct,
                "valid_coverage_250m_pct": wide.valid_coverage_pct,
                "lst_100m_c": narrow.lst_median_c,
                "lst_250m_c": wide.lst_median_c,
                "signed_delta_c": signed_delta,
                "abs_delta_c": abs_delta,
                "both_valid": both_valid,
                "coverage_threshold_flipped": flipped,
                "is_brazi_buftea": _is_brazi_buftea_segment(narrow.segment_id),
                "provenance": "OBSERVED",
            }
            scene_rows.append(row)
            rows.append(row)

        scene_df = pd.DataFrame(scene_rows)
        mean_abs, med_abs, p95_abs, max_abs, mean_signed = _compute_delta_stats(scene_df)
        matched_df = scene_df[scene_df["both_valid"]]
        max_seg_id: str | None = None
        if not matched_df.empty:
            idx_max = int(matched_df["abs_delta_c"].astype(float).idxmax())
            max_seg_id = str(matched_df.loc[idx_max, "segment_id"])

        per_scene_stats.append(
            SceneSensitivityStats(
                scene_id=scene_id,
                acq_time_utc=acq_ts.isoformat().replace("+00:00", "Z"),
                pass_type="DAY",
                total_segments=len(scene_rows),
                valid_100m_count=int(scene_df["lst_100m_c"].notna().sum()),
                valid_250m_count=int(scene_df["lst_250m_c"].notna().sum()),
                matched_valid_pairs=int(scene_df["both_valid"].sum()),
                coverage_threshold_flips=int(scene_df["coverage_threshold_flipped"].sum()),
                mean_abs_delta_c=mean_abs,
                median_abs_delta_c=med_abs,
                p95_abs_delta_c=p95_abs,
                max_abs_delta_c=max_abs,
                mean_signed_delta_250_minus_100_c=mean_signed,
                max_abs_delta_segment_id=max_seg_id,
            )
        )

    return pd.DataFrame(rows), per_scene_stats


def run_and_export_buffer_sensitivity(
    segments_parquet_path: Path = Path("data/processed/segments_m300.parquet"),
    raw_landsat_dir: Path = Path("data/raw/landsat9"),
    output_parquet_path: Path = Path("data/processed/buffer_sensitivity_m300.parquet"),
    output_summary_json_path: Path = Path("data/processed/buffer_sensitivity_summary.json"),
    *,
    scene_ids: tuple[str, ...] = DEFAULT_M300_L9_SCENES,
    narrow_buffer_m: float = DEFAULT_BUFFER_NARROW_M,
    wide_buffer_m: float = DEFAULT_BUFFER_WIDE_M,
    corridor_id: str = "M300",
) -> BufferSensitivitySummary:
    """Execute 100 m vs. 250 m buffer sensitivity analysis and write offline artifacts."""
    df, per_scene_stats = compute_buffer_sensitivity(
        segments_parquet_path=segments_parquet_path,
        raw_landsat_dir=raw_landsat_dir,
        scene_ids=scene_ids,
        narrow_buffer_m=narrow_buffer_m,
        wide_buffer_m=wide_buffer_m,
        corridor_id=corridor_id,
    )

    output_parquet_path.parent.mkdir(parents=True, exist_ok=True)
    df.to_parquet(output_parquet_path, index=False)
    parquet_sha256 = hashlib.sha256(output_parquet_path.read_bytes()).hexdigest()

    mean_abs, med_abs, p95_abs, max_abs, mean_signed = _compute_delta_stats(df)
    bb_df = df[df["is_brazi_buftea"]]
    bb_mean_abs, _, _, _, bb_mean_signed = _compute_delta_stats(bb_df)
    bb_matched = int(bb_df["both_valid"].sum())

    if not math.isfinite(mean_abs) or mean_abs < 0.0:
        raise ValueError(f"Computed invalid buffer sensitivity delta: {mean_abs}")

    summary = BufferSensitivitySummary(
        corridor_id=corridor_id,
        generated_at_utc=datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        crs=TARGET_METRIC_CRS,
        sensor="LANDSAT9_TIRS2",
        native_resolution_m=LANDSAT9_NATIVE_RESOLUTION_M,
        delivered_grid_m=LANDSAT9_DELIVERED_GRID_M,
        pass_type="DAY",
        narrow_buffer_m=narrow_buffer_m,
        wide_buffer_m=wide_buffer_m,
        min_valid_coverage_pct=MIN_VALID_COVERAGE_PCT,
        total_segment_scene_rows=len(df),
        matched_valid_pairs=int(df["both_valid"].sum()),
        coverage_threshold_flips=int(df["coverage_threshold_flipped"].sum()),
        buffer_sensitivity_100m_vs_250m_delta_c=mean_abs,
        median_abs_delta_c=med_abs,
        p95_abs_delta_c=p95_abs,
        max_abs_delta_c=max_abs,
        mean_signed_delta_250_minus_100_c=mean_signed,
        brazi_buftea_matched_pairs=bb_matched,
        brazi_buftea_mean_abs_delta_c=bb_mean_abs,
        brazi_buftea_mean_signed_delta_c=bb_mean_signed,
        per_scene=per_scene_stats,
        parquet_path=output_parquet_path.as_posix(),
        parquet_sha256=parquet_sha256,
        methodology=(
            "Mean absolute area-weighted LST difference |LST_250m - LST_100m| in °C "
            "computed in EPSG:3844 across all M300 DAY segment-scene pairs with "
            "valid_coverage_pct >= 50.0% at both 100 m and 250 m buffers (Landsat 9 "
            "C2 L2SP 100 m native thermal pixels delivered on 30 m grid; nearest-neighbor "
            "QA_PIXEL cloud/water masking; GRAY < 50% pairs excluded, never interpolated)."
        ),
    )

    output_summary_json_path.parent.mkdir(parents=True, exist_ok=True)
    output_summary_json_path.write_text(
        json.dumps(asdict(summary), indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    return summary


if __name__ == "__main__":
    result = run_and_export_buffer_sensitivity()
    print(
        f"Buffer sensitivity (100 m vs 250 m, M300 DAY): "
        f"mean |delta| = {result.buffer_sensitivity_100m_vs_250m_delta_c:.3f} °C "
        f"(median={result.median_abs_delta_c:.3f} °C, p95={result.p95_abs_delta_c:.3f} °C, "
        f"max={result.max_abs_delta_c:.3f} °C, "
        f"signed={result.mean_signed_delta_250_minus_100_c:+.3f} °C, "
        f"matched={result.matched_valid_pairs}/{result.total_segment_scene_rows}, "
        f"flips={result.coverage_threshold_flips})"
    )
