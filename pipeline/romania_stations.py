"""All-Romania OpenStreetMap Railway Station Index (`D-76` — Step 2A).

Station Owner: P2 (P2_David)

Generates a compact, deterministic, 100% open-licensed (`ODbL 1.0`, zero AIM Space)
Romanian railway station lookup index at `data/processed/romania_rail_stations.json`:
1. Queries OpenStreetMap Overpass API (with polite retry/backoff via `request_with_retry`)
   for all `railway=station` and `railway=halt` nodes and ways inside Romania's bounding
   box `(43.4..48.4, 20.1..30.0)`, filtered strictly to `data/processed/romania_border.geojson`
   and excluding urban transit (`subway`, `light_rail`, `tram`, `monorail`, `miniature`,
   `funicular`).
2. Preserves the canonical Romanian station `name` and computes a lowercase ASCII
   diacritic-stripped normalized lookup key handling `ș/ş`, `ț/ţ`, `ă`, `â`, `î`, and
   common CFR abbreviations (`Gr. A`, `Hm.`, `Hc.`, `h.`, `P.O.`, etc.).
3. Snaps stations within `1.5 km` (`EPSG:3844`) of any deep corridor segment in
   `data/processed/segments_{m300,m800,m500}.parquet` to record `corridor_id` and
   nearest `segment_id` (otherwise `null`).
"""

from __future__ import annotations

import argparse
import json
import re
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import geopandas as gpd
import httpx
import pyproj
from shapely.geometry import Point, shape
from shapely.ops import unary_union
from shapely.prepared import prep
from shapely.strtree import STRtree

from pipeline.s3_backdrop import request_with_retry

ROMANIA_BBOX_SOUTH_WEST_NORTH_EAST: tuple[float, float, float, float] = (43.4, 20.1, 48.4, 30.0)
OVERPASS_ENDPOINTS: tuple[str, ...] = (
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://lz4.overpass-api.de/api/interpreter",
)
OVERPASS_USER_AGENT: str = "rospin-rail-resilience/0.1 (GeoFetchCluj/ORTE; educational)"
TARGET_METRIC_CRS: str = "EPSG:3844"
WGS84_CRS: str = "EPSG:4326"
CORRIDOR_SNAP_MAX_M: float = 1500.0
DEEP_CORRIDOR_IDS: tuple[str, ...] = ("M300", "M800", "M500")
CORRIDOR_PRIORITY: dict[str, int] = {"M300": 0, "M800": 1, "M500": 2}
COORD_DECIMALS: int = 5
MAX_OUTPUT_BYTES: int = 350_000

DEFAULT_RAW_CACHE_PATH: Path = Path("data/raw/osm_romania_stations.json")
DEFAULT_BORDER_PATH: Path = Path("data/processed/romania_border.geojson")
DEFAULT_PROCESSED_DIR: Path = Path("data/processed")
DEFAULT_OUTPUT_PATH: Path = Path("data/processed/romania_rail_stations.json")

EXCLUDED_STATION_TYPES: frozenset[str] = frozenset(
    {
        "subway",
        "light_rail",
        "tram",
        "monorail",
        "miniature",
        "funicular",
        "cable_car",
        "chair_lift",
        "narrow_gauge",
    }
)
EXCLUDED_BOOLEAN_TAGS: tuple[str, ...] = ("subway", "light_rail", "tram", "monorail", "funicular")
EXCLUDED_DISUSED_PREFIXES: tuple[str, ...] = ("disused:", "abandoned:", "razed:", "demolished:")

# Explicit transliteration table for Romanian and neighboring Central European diacritics
_DIACRITIC_TRANS = str.maketrans(
    {
        "ș": "s",
        "Ş": "s",
        "ş": "s",
        "Ș": "s",
        "ț": "t",
        "Ţ": "t",
        "ţ": "t",
        "Ț": "t",
        "ă": "a",
        "Ă": "a",
        "â": "a",
        "Â": "a",
        "î": "i",
        "Î": "i",
        "đ": "d",
        "Đ": "d",
        "ł": "l",
        "Ł": "l",
        "ß": "ss",
    }
)

# Leading OSM prefixes that occasionally wrap Romanian station names
# (do not strip when followed by "de ...", "mica ...", "mare ...", "noua ...", "veche ...")
_LEADING_STATION_PREFIX = re.compile(
    r"^(?:gara\s+cfr|gara|halta\s+cfr|halta|statia\s+cfr|statia)\s+"
    r"(?!(?:de|mica|mare|noua|veche|nord|sud|est|vest|centrala)\b)",
    re.IGNORECASE,
)

# Trailing parenthesized CFR line numbers, e.g. "Tecuci Nord h.(600)"
_TRAILING_PAREN_CODE = re.compile(r"\s*\(\s*\d{2,4}\s*\)\s*$")

# Common CFR trailing abbreviations (Hm., Hc., h., h.cv., Gr. A, Gr. Est, Grupa Est, P.O., P.M.)
_CFR_TRAILING_SUFFIX = re.compile(
    r"(?:\s+|,)"
    r"(?:"
    r"gr\.?\s*(?:est|vest|nord|sud|[a-z])"
    r"|grupa\s+(?:est|vest|nord|sud|[a-z])"
    r"|h\.?\s*m\.?"
    r"|h\.?\s*c\.?\s*v\.?"
    r"|h\.?\s*c\.?"
    r"|h\.?"
    r"|p\.?\s*o\.?"
    r"|p\.?\s*m\.?"
    r"|p\.?\s*a\.?"
    r"|halta"
    r")\.?$",
    re.IGNORECASE,
)

_NON_ALNUM_SPACE = re.compile(r"[^a-z0-9]+")


def normalize_station_name(name: str) -> str:
    """Compute a lowercase ASCII diacritic-stripped normalized lookup key for a station name.

    Handles Romanian comma-below and cedilla diacritics (`ș/ş`, `ț/ţ`, `ă`, `â`, `î`),
    Central European diacritics via NFKD decomposition, punctuation/hyphens, and common
    CFR abbreviations (`București Nord Gr. A` -> `bucuresti nord`, `Azuga Hm.` -> `azuga`,
    `Banca h.` -> `banca`, while preserving directional qualifiers like `Ploiești Vest`).
    """
    text = unicodedata.normalize("NFC", name).strip()
    if not text:
        return ""
    text = text.translate(_DIACRITIC_TRANS)
    text = "".join(
        ch for ch in unicodedata.normalize("NFKD", text) if not unicodedata.combining(ch)
    )
    text = text.lower().strip()

    # Strip leading "Gara ..." / "Halta ..." (preserving e.g. "Gara Mică Sovata")
    text = _LEADING_STATION_PREFIX.sub("", text).strip()

    # Strip trailing parenthesized CFR line numbers (e.g. "Tecuci Nord h.(600)")
    text = _TRAILING_PAREN_CODE.sub("", text).strip()

    # Normalize dots/hyphens/whitespace before stripping trailing CFR suffixes repeatedly
    text = re.sub(r"\s+", " ", text)
    while True:
        candidate = _CFR_TRAILING_SUFFIX.sub("", text).strip(" .,;-/")
        if candidate == text or not candidate:
            break
        text = candidate

    text = _NON_ALNUM_SPACE.sub(" ", text)
    text = " ".join(text.split())
    return text


def build_overpass_query(
    bbox: tuple[float, float, float, float] = ROMANIA_BBOX_SOUTH_WEST_NORTH_EAST,
    timeout_sec: int = 120,
) -> str:
    """Build the Overpass QL query for all Romanian railway stations and halts."""
    south, west, north, east = bbox
    return (
        f"[out:json][timeout:{int(timeout_sec)}];\n"
        'area["ISO3166-1"="RO"][admin_level=2]->.ro;\n'
        "(\n"
        f'  node["railway"~"^(station|halt)$"](area.ro)({south},{west},{north},{east});\n'
        f'  way["railway"~"^(station|halt)$"](area.ro)({south},{west},{north},{east});\n'
        ");\n"
        "out center tags;\n"
    )


def fetch_romania_stations_overpass(
    output_json_path: Path = DEFAULT_RAW_CACHE_PATH,
    *,
    timeout_sec: float = 120.0,
    max_attempts: int = 3,
) -> Path:
    """Download OSM railway=station and railway=halt elements across Romania via Overpass."""
    query = build_overpass_query(timeout_sec=int(timeout_sec))
    headers = {"User-Agent": OVERPASS_USER_AGENT, "Accept": "application/json"}
    last_error: Exception | None = None

    with httpx.Client(timeout=timeout_sec) as client:
        for endpoint in OVERPASS_ENDPOINTS:
            try:
                resp = request_with_retry(
                    client,
                    "POST",
                    endpoint,
                    max_attempts=max_attempts,
                    base_delay_sec=2.0,
                    data={"data": query},
                    headers=headers,
                )
                payload = resp.json()
                if not isinstance(payload, dict) or not isinstance(payload.get("elements"), list):
                    raise ValueError(f"Unexpected Overpass payload from {endpoint}")
                output_json_path.parent.mkdir(parents=True, exist_ok=True)
                output_json_path.write_bytes(resp.content)
                return output_json_path
            except Exception as exc:  # noqa: BLE001
                last_error = exc

    raise RuntimeError(f"Failed to fetch Romanian stations from Overpass API: {last_error}")


def _is_heavy_rail_station(tags: dict[str, Any]) -> bool:
    """Return True if OSM element tags represent an active heavy-rail station or halt."""
    railway_val = str(tags.get("railway", "")).strip().lower()
    if railway_val not in {"station", "halt"}:
        return False

    station_sub = str(tags.get("station", "")).strip().lower()
    if station_sub in EXCLUDED_STATION_TYPES:
        return False

    for bool_tag in EXCLUDED_BOOLEAN_TAGS:
        if str(tags.get(bool_tag, "")).strip().lower() == "yes":
            return False

    if str(tags.get("disused", "")).strip().lower() == "yes":
        return False
    if str(tags.get("abandoned", "")).strip().lower() == "yes":
        return False

    # Exclude tourist forest railways (Mocănița / narrow gauge) when explicitly tagged
    gauge = str(tags.get("gauge", "")).strip()
    return not (gauge and gauge.isdigit() and int(gauge) < 1000)


def _extract_element_coords(elem: dict[str, Any]) -> tuple[float, float] | None:
    """Extract (lat, lon) from an Overpass node or center-enriched way."""
    if elem.get("type") == "node":
        lat = elem.get("lat")
        lon = elem.get("lon")
    else:
        center = elem.get("center")
        if not isinstance(center, dict):
            return None
        lat = center.get("lat")
        lon = center.get("lon")

    if lat is None or lon is None:
        return None
    return float(lat), float(lon)


def _has_romanian_diacritics(name: str) -> bool:
    return any(ch in name for ch in "șțășîâȘȚĂÎÂ")


def _has_cedilla_diacritics(name: str) -> bool:
    return any(ch in name for ch in "şţŞŢ")


@dataclass(frozen=True)
class _SegmentRecord:
    segment_id: str
    corridor_id: str
    from_key: str
    to_key: str
    geometry: Any


class _CorridorSnapper:
    """Metric EPSG:3844 nearest-segment snapper across deep corridors M300, M800, M500."""

    def __init__(self, processed_dir: Path, max_distance_m: float = CORRIDOR_SNAP_MAX_M) -> None:
        self._max_distance_m = max_distance_m
        self._to_metric = pyproj.Transformer.from_crs(WGS84_CRS, TARGET_METRIC_CRS, always_xy=True)
        self._records: list[_SegmentRecord] = []

        for cid in DEEP_CORRIDOR_IDS:
            parquet_path = processed_dir / f"segments_{cid.lower()}.parquet"
            if not parquet_path.exists():
                raise FileNotFoundError(f"Missing deep corridor segments Parquet: {parquet_path}")
            gdf = gpd.read_parquet(parquet_path)
            if gdf.crs is None:
                raise ValueError(f"{parquet_path} has no CRS metadata")
            if gdf.crs.to_string() != TARGET_METRIC_CRS:
                gdf = gdf.to_crs(TARGET_METRIC_CRS)
            for row in gdf.itertuples(index=False):
                self._records.append(
                    _SegmentRecord(
                        segment_id=str(row.segment_id),
                        corridor_id=str(row.corridor_id),
                        from_key=normalize_station_name(str(row.from_station)),
                        to_key=normalize_station_name(str(row.to_station)),
                        geometry=row.geometry,
                    )
                )

        self._geoms = [rec.geometry for rec in self._records]
        self._tree = STRtree(self._geoms)

    def snap(self, norm_key: str, lat: float, lon: float) -> tuple[str | None, str | None, float]:
        """Return `(corridor_id, segment_id, distance_m)` if within `max_distance_m`, else Nones."""
        x, y = self._to_metric.transform(lon, lat)
        pt = Point(x, y)
        candidate_idxs = self._tree.query(pt.buffer(self._max_distance_m))
        if len(candidate_idxs) == 0:
            return None, None, float("inf")

        matches: list[tuple[int, int, int, float, str, str]] = []
        for idx in candidate_idxs:
            rec = self._records[int(idx)]
            dist_m = float(rec.geometry.distance(pt))
            if dist_m > self._max_distance_m:
                continue
            # Prefer exact corridor station-name endpoint matches (aligned with cfr_xml_etl:
            # from_station first, then to_station) with M300 > M800 > M500 precedence on shared
            # București–Brazi track; otherwise sort strictly by distance.
            if norm_key == rec.from_key:
                name_rank = 0
            elif norm_key == rec.to_key:
                name_rank = 1
            else:
                name_rank = 2
            corridor_rank = CORRIDOR_PRIORITY.get(rec.corridor_id, 99)
            # Bucket exact-name matches within 1500m ahead of non-name matches;
            # within non-name matches sort strictly by metric distance first.
            if name_rank < 2:
                sort_key = (name_rank, corridor_rank, 0, dist_m, rec.corridor_id, rec.segment_id)
            else:
                sort_key = (2, 0, corridor_rank, dist_m, rec.corridor_id, rec.segment_id)
            matches.append(sort_key)

        if not matches:
            return None, None, float("inf")

        # For non-name matches, compare strictly by distance first
        name_matches = [m for m in matches if m[0] < 2]
        if name_matches:
            best = min(name_matches, key=lambda m: (m[1], m[0], m[3], m[5]))
        else:
            best = min(matches, key=lambda m: (m[3], m[2], m[5]))
        return best[4], best[5], best[3]


@dataclass(frozen=True)
class _CandidateStation:
    norm_key: str
    name: str
    lat: float
    lon: float
    corridor_id: str | None
    segment_id: str | None
    snap_dist_m: float
    is_station: bool
    is_node: bool
    has_cfr_meta: bool
    has_clean_diacritics: bool
    osm_type: str
    osm_id: int

    def rank_key(self) -> tuple[int, int, int, int, int, int, str, int]:
        """Lower tuple = higher canonical priority when deduplicating a normalized key."""
        return (
            0 if self.corridor_id is not None else 1,
            0 if self.is_station else 1,
            0 if self.has_cfr_meta else 1,
            0 if self.is_node else 1,
            0 if self.has_clean_diacritics else 1,
            len(self.name),
            self.osm_type,
            self.osm_id,
        )


def _load_romania_border(border_geojson_path: Path) -> Any:
    """Load Romania's ADM0 border geometry from GeoJSON (WGS84)."""
    raw = json.loads(border_geojson_path.read_text(encoding="utf-8"))
    geoms = [shape(feat["geometry"]) for feat in raw.get("features", []) if feat.get("geometry")]
    if not geoms:
        raise ValueError(f"No border geometries found in {border_geojson_path}")
    return unary_union(geoms)


def build_romania_station_index(
    raw_overpass_path: Path = DEFAULT_RAW_CACHE_PATH,
    border_geojson_path: Path = DEFAULT_BORDER_PATH,
    processed_dir: Path = DEFAULT_PROCESSED_DIR,
    output_json_path: Path = DEFAULT_OUTPUT_PATH,
    *,
    border_tolerance_deg: float = 0.015,
    max_snap_m: float = CORRIDOR_SNAP_MAX_M,
) -> dict[str, Any]:
    """Parse raw Overpass JSON into a deterministic, border-filtered Romanian station index."""
    raw = json.loads(raw_overpass_path.read_text(encoding="utf-8"))
    elements = raw.get("elements", [])
    if not isinstance(elements, list):
        raise ValueError(f"Invalid Overpass JSON in {raw_overpass_path}: missing 'elements' list")

    border_geom = _load_romania_border(border_geojson_path)
    # Apply a small tolerance (~1.5 km) to handle simplified ADM0 vertices along the coast/border
    # rivers (e.g., Constanța, Costinești, Corabia, Ungheni-Prut) while keeping foreign stations
    # outside Romania strictly excluded (Overpass already scopes to ISO3166-1=RO).
    buffered_border = (
        border_geom.buffer(border_tolerance_deg) if border_tolerance_deg > 0 else border_geom
    )
    prepared_border = prep(buffered_border)
    south, west, north, east = ROMANIA_BBOX_SOUTH_WEST_NORTH_EAST

    snapper = _CorridorSnapper(processed_dir, max_distance_m=max_snap_m)
    best_by_key: dict[str, _CandidateStation] = {}

    for elem in elements:
        if not isinstance(elem, dict):
            continue
        tags = elem.get("tags")
        if not isinstance(tags, dict) or not _is_heavy_rail_station(tags):
            continue

        raw_name = str(tags.get("name:ro") or tags.get("name") or "").strip()
        if not raw_name:
            continue

        coords = _extract_element_coords(elem)
        if coords is None:
            continue
        lat, lon = coords
        if not (south <= lat <= north and west <= lon <= east):
            continue
        if not prepared_border.covers(Point(lon, lat)):
            continue

        norm_key = normalize_station_name(raw_name)
        if not norm_key:
            continue

        # Normalize legacy cedilla diacritics (ş/ţ -> ș/ț) in preserved Romanian display name
        clean_name = (
            unicodedata.normalize("NFC", raw_name)
            .translate(str.maketrans({"ş": "ș", "Ş": "Ș", "ţ": "ț", "Ţ": "Ț"}))
            .strip()
        )
        corridor_id, segment_id, snap_dist_m = snapper.snap(norm_key, lat, lon)

        operator_str = str(tags.get("operator", "")).lower()
        has_cfr_meta = bool(
            "cfr" in operator_str
            or tags.get("uic_ref")
            or tags.get("railway:ref")
            or tags.get("ref")
            or tags.get("public_transport") == "station"
        )
        candidate = _CandidateStation(
            norm_key=norm_key,
            name=clean_name,
            lat=round(lat, COORD_DECIMALS),
            lon=round(lon, COORD_DECIMALS),
            corridor_id=corridor_id,
            segment_id=segment_id,
            snap_dist_m=snap_dist_m,
            is_station=(str(tags.get("railway", "")).strip().lower() == "station"),
            is_node=(elem.get("type") == "node"),
            has_cfr_meta=has_cfr_meta,
            has_clean_diacritics=(
                _has_romanian_diacritics(clean_name) and not _has_cedilla_diacritics(raw_name)
            ),
            osm_type=str(elem.get("type", "")),
            osm_id=int(elem.get("id", 0)),
        )

        existing = best_by_key.get(norm_key)
        if existing is None or candidate.rank_key() < existing.rank_key():
            best_by_key[norm_key] = candidate

    sorted_stations: dict[str, dict[str, Any]] = {}
    for key in sorted(best_by_key):
        st = best_by_key[key]
        sorted_stations[key] = {
            "name": st.name,
            "lat": st.lat,
            "lon": st.lon,
            "corridor_id": st.corridor_id,
            "segment_id": st.segment_id,
        }

    payload: dict[str, Any] = {
        "license": "ODbL 1.0",
        "source": "OpenStreetMap Overpass API",
        "station_count": len(sorted_stations),
        "stations": sorted_stations,
    }

    output_json_path.parent.mkdir(parents=True, exist_ok=True)
    rendered = _format_compact_deterministic_json(payload)
    if len(rendered.encode("utf-8")) > MAX_OUTPUT_BYTES:
        rendered = json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n"
    output_json_path.write_text(rendered, encoding="utf-8")
    return payload


def _format_compact_deterministic_json(payload: dict[str, Any]) -> str:
    """Format JSON deterministically with one readable line per station entry."""
    lines = [
        "{",
        f'  "license": {json.dumps(payload["license"], ensure_ascii=False)},',
        f'  "source": {json.dumps(payload["source"], ensure_ascii=False)},',
        f'  "station_count": {payload["station_count"]},',
        '  "stations": {',
    ]
    items = list(payload["stations"].items())
    for idx, (key, entry) in enumerate(items):
        comma = "," if idx + 1 < len(items) else ""
        entry_json = json.dumps(entry, ensure_ascii=False, separators=(",", ":"))
        lines.append(f"    {json.dumps(key, ensure_ascii=False)}: {entry_json}{comma}")
    lines.append("  }")
    lines.append("}")
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Build open-licensed Romanian OSM railway station index (D-76 Step 2A)."
    )
    parser.add_argument(
        "--raw-cache",
        type=Path,
        default=DEFAULT_RAW_CACHE_PATH,
        help="Path to raw Overpass JSON cache (gitignored under data/raw/).",
    )
    parser.add_argument(
        "--border",
        type=Path,
        default=DEFAULT_BORDER_PATH,
        help="Path to Romania ADM0 border GeoJSON.",
    )
    parser.add_argument(
        "--processed-dir",
        type=Path,
        default=DEFAULT_PROCESSED_DIR,
        help="Directory containing segments_{m300,m800,m500}.parquet.",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_OUTPUT_PATH,
        help="Output JSON path (default: data/processed/romania_rail_stations.json).",
    )
    parser.add_argument(
        "--refresh",
        action="store_true",
        help="Force a fresh Overpass API download even if --raw-cache exists.",
    )
    args = parser.parse_args(argv)

    if args.refresh or not args.raw_cache.exists():
        print(f"Fetching Romanian railway stations from Overpass API -> {args.raw_cache} ...")
        fetch_romania_stations_overpass(args.raw_cache)

    payload = build_romania_station_index(
        raw_overpass_path=args.raw_cache,
        border_geojson_path=args.border,
        processed_dir=args.processed_dir,
        output_json_path=args.output,
    )
    size_bytes = args.output.stat().st_size
    snapped = sum(1 for v in payload["stations"].values() if v["corridor_id"] is not None)
    by_corridor = {
        cid: sum(1 for v in payload["stations"].values() if v["corridor_id"] == cid)
        for cid in DEEP_CORRIDOR_IDS
    }
    print(
        f"Wrote {args.output} ({size_bytes / 1024:.1f} KB): "
        f"{payload['station_count']} stations ({snapped} snapped: {by_corridor})."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
