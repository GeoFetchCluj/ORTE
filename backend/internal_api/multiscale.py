"""Multi-scale national overview + deep corridor catalog (D-46).

Station Owner: P3 (P3_Radu)

- `GET /api/internal/corridors`: one `CorridorCatalogEntry` per deep corridor that has
  real segment data. Counts, length and bounds are computed from the segments, never
  copied from fixtures, so a corridor P2 has not delivered yet is simply absent.
- `GET /api/internal/backdrop/s3`: `Sentinel3BackdropMeta`, preferring P2's render
  metadata (it matches the PNG raster extent), then values computed from the committed
  `s3_romania_backdrop.parquet`, then the frozen fixture.
- `GET /api/internal/backdrop/s3.png` and `GET /api/internal/national-network` stream
  P2's pre-rendered artifacts and answer 503 until those files exist.
- D-68 `?snapshot=archive|recent` on all three: `archive` (default) is the frozen 9 Jul 2024
  heatwave path above, unchanged; `recent` serves only P2's daily-refresh files
  (`s3_romania_recent*`, `romania_rail_network_recent.geojson`) and answers 503 PENDING when
  one is missing, never substituting the archive (DECISIONS.md D-72).
"""

from __future__ import annotations

import json
import math
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Literal

import geopandas as gpd
import pyarrow.parquet as pq
from shapely.geometry import box

from backend.internal_api.store import (
    CORRIDOR_IDS,
    FIXTURES_DIR,
    PROCESSED_DIR,
    list_rail_segments,
)
from contracts.schemas import CorridorCatalogEntry, RailSegment, Sentinel3BackdropMeta

S3_BACKDROP_PARQUET = PROCESSED_DIR / "s3_romania_backdrop.parquet"
S3_BACKDROP_META = PROCESSED_DIR / "s3_romania_backdrop_meta.json"
S3_BACKDROP_PNG = PROCESSED_DIR / "s3_romania_backdrop.png"
S3_BACKDROP_FIXTURE = FIXTURES_DIR / "backdrop_s3_demo.json"
NATIONAL_NETWORK_GEOJSON = PROCESSED_DIR / "romania_rail_network.geojson"
S3_RECENT_META = PROCESSED_DIR / "s3_romania_recent_meta.json"
S3_RECENT_PNG = PROCESSED_DIR / "s3_romania_recent.png"
NATIONAL_NETWORK_RECENT_GEOJSON = PROCESSED_DIR / "romania_rail_network_recent.geojson"
S3_CELL_HALF_M = 500  # 1 km native cells, stored by EPSG:3844 centre
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
BOUNDS_DECIMALS = 4

BackdropSource = Literal[
    "P2_RENDER_META", "COMPUTED_FROM_PARQUET", "DEMO_FIXTURE", "P2_DAILY_REFRESH_META"
]
Snapshot = Literal["archive", "recent"]


class ArtifactPendingError(LookupError):
    """A D-46 artifact P2 has not committed yet (served as 503)."""


@dataclass(frozen=True, slots=True)
class _CorridorText:
    name: str
    anchor_train: str | None
    story_highlight: str


# Descriptive text per corridor (copied from P1's D-46 catalog fixture); every number in
# the served entry is computed from the corridor's segments instead.
CORRIDOR_TEXT: dict[str, _CorridorText] = {
    "M300": _CorridorText(
        "Corridor M300 (Brașov – Predeal – Brazi – Buftea – București Nord)",
        "IRN 473",
        "Brazi–Buftea summer thermal hotspot + May 28, 2025 Predeal–Timișu de Sus "
        "landslide corridor",
    ),
    "M800": _CorridorText(
        "Corridor M800 (București Nord – Lehliu – Fetești – Medgidia – Constanța)",
        "IR 1581",
        "160 km/h Bărăgan plain & Dobrogea summer heatwave corridor",
    ),
    "M500": _CorridorText(
        "Corridor M500 (București Nord – Ploiești Sud – Buzău – Focșani)",
        "IR 1661",
        "Vrancea seismic corridor + Wallachian plain heat exposure",
    ),
}


def _outward(bounds: tuple[float, float, float, float]) -> tuple[float, float, float, float]:
    scale = 10**BOUNDS_DECIMALS
    west, south, east, north = bounds
    return (
        math.floor(west * scale) / scale,
        math.floor(south * scale) / scale,
        math.ceil(east * scale) / scale,
        math.ceil(north * scale) / scale,
    )


def _segment_bounds(segments: list[RailSegment]) -> tuple[float, float, float, float]:
    lons: list[float] = []
    lats: list[float] = []
    for segment in segments:
        coords = segment.geometry_geojson.coordinates if segment.geometry_geojson else []
        coords = coords or [(segment.center_lon, segment.center_lat)]
        lons += [c[0] for c in coords]
        lats += [c[1] for c in coords]
    return _outward((min(lons), min(lats), max(lons), max(lats)))


def list_corridors() -> list[CorridorCatalogEntry]:
    """Catalog of deep corridors with real segment data (D-46)."""
    entries = []
    for corridor_id in CORRIDOR_IDS:
        segments = list_rail_segments(corridor_id)
        if not segments:
            continue
        text = CORRIDOR_TEXT[corridor_id]
        entries.append(
            CorridorCatalogEntry(
                corridor_id=corridor_id,
                name=text.name,
                segment_count=len(segments),
                length_km=round(
                    math.fsum(s.geom_dist_end_m - s.geom_dist_start_m for s in segments) / 1000.0,
                    3,
                ),
                anchor_train=text.anchor_train,
                story_highlight=text.story_highlight,
                bounds_wgs84=_segment_bounds(segments),
            )
        )
    return entries


# ------------------------------------------------------------------------------
# National Sentinel-3 backdrop
# ------------------------------------------------------------------------------


def _meta_from_parquet() -> Sentinel3BackdropMeta:
    frame = pq.read_table(
        S3_BACKDROP_PARQUET,
        columns=[
            "x_3844",
            "y_3844",
            "lst_c",
            "is_cloud_masked",
            "scene_id",
            "native_resolution_m",
            "pass_type",
            "acq_time_utc",
        ],
    ).to_pandas()
    for column in ("scene_id", "pass_type", "acq_time_utc", "native_resolution_m"):
        if frame[column].nunique() != 1:
            raise ValueError(f"backdrop must hold exactly one {column}; refusing to mix scenes")
    valid = frame[~frame["is_cloud_masked"] & frame["lst_c"].notna()]
    if valid.empty:
        raise ValueError("backdrop has no valid LST cells")
    extent = box(
        float(frame["x_3844"].min()) - S3_CELL_HALF_M,
        float(frame["y_3844"].min()) - S3_CELL_HALF_M,
        float(frame["x_3844"].max()) + S3_CELL_HALF_M,
        float(frame["y_3844"].max()) + S3_CELL_HALF_M,
    )
    wgs84 = gpd.GeoSeries([extent], crs="EPSG:3844").segmentize(1000.0).to_crs("EPSG:4326")
    first = frame.iloc[0]
    return Sentinel3BackdropMeta(
        scene_id=first["scene_id"],
        native_resolution_m=int(first["native_resolution_m"]),
        pass_type=first["pass_type"],
        acq_time_utc=first["acq_time_utc"].to_pydatetime(),
        bounds_wgs84=_outward(tuple(float(v) for v in wgs84.total_bounds)),
        lst_min_c=round(float(valid["lst_c"].min()), 2),
        lst_max_c=round(float(valid["lst_c"].max()), 2),
        valid_cells=len(valid),
        cloud_masked_cells=len(frame) - len(valid),
    )


@lru_cache(maxsize=1)
def load_backdrop_meta() -> tuple[Sentinel3BackdropMeta, BackdropSource]:
    if S3_BACKDROP_META.exists():
        meta = Sentinel3BackdropMeta.model_validate_json(S3_BACKDROP_META.read_text("utf-8"))
        return meta, "P2_RENDER_META"
    if S3_BACKDROP_PARQUET.exists():
        return _meta_from_parquet(), "COMPUTED_FROM_PARQUET"
    meta = Sentinel3BackdropMeta.model_validate_json(S3_BACKDROP_FIXTURE.read_text("utf-8"))
    return meta, "DEMO_FIXTURE"


@lru_cache(maxsize=4)
def _recent_meta(path: Path, mtime_ns: int, size: int) -> Sentinel3BackdropMeta:
    """Validate the daily-refresh meta once per file version (D-68)."""
    meta = Sentinel3BackdropMeta.model_validate_json(path.read_text("utf-8"))
    archive, _ = load_backdrop_meta()
    if meta.scene_id == archive.scene_id:
        raise ValueError("recent snapshot carries the archive scene; refusing to relabel it")
    return meta


def load_snapshot_meta(snapshot: Snapshot = "archive") -> tuple[Sentinel3BackdropMeta, str]:
    """`archive` = unchanged D-46/D-47 behaviour; `recent` = P2's daily file or 503."""
    if snapshot == "archive":
        return load_backdrop_meta()
    if not S3_RECENT_META.exists():
        raise ArtifactPendingError(
            "s3_romania_recent_meta.json not yet delivered by the daily refresh (D-68)"
        )
    stat = S3_RECENT_META.stat()
    return _recent_meta(S3_RECENT_META, stat.st_mtime_ns, stat.st_size), "P2_DAILY_REFRESH_META"


def backdrop_png_path(snapshot: Snapshot = "archive") -> Path:
    path = S3_BACKDROP_PNG if snapshot == "archive" else S3_RECENT_PNG
    if not path.exists():
        raise ArtifactPendingError(f"{path.name} not yet delivered by P2 (D-46/D-68)")
    with path.open("rb") as handle:
        if handle.read(len(PNG_SIGNATURE)) != PNG_SIGNATURE:
            raise ValueError(f"{path.name} is not a PNG file")
    return path


@lru_cache(maxsize=4)
def _validated_geojson(path: Path, mtime_ns: int, size: int) -> int:
    """Validate once per file version; returns the feature count."""
    collection = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(collection, dict) or collection.get("type") != "FeatureCollection":
        raise ValueError(f"{path.name} is not a GeoJSON FeatureCollection")
    features = collection.get("features")
    if not isinstance(features, list):
        raise ValueError(f"{path.name} has no features array")
    return len(features)


def national_network_path(snapshot: Snapshot = "archive") -> tuple[Path, int]:
    path = NATIONAL_NETWORK_GEOJSON if snapshot == "archive" else NATIONAL_NETWORK_RECENT_GEOJSON
    if not path.exists():
        raise ArtifactPendingError(f"{path.name} not yet delivered by P2 (D-46/D-68)")
    stat = path.stat()
    return path, _validated_geojson(path, stat.st_mtime_ns, stat.st_size)
