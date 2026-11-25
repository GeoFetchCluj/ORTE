"""Local-Only AIM Space VHR Educational Showcase Pipeline.

Station Owner: P2 (P2_David)

AIM SPACE EDUCATIONAL FIREWALL (ZERO TOLERANCE — AGENTS.md Guardrail 5 & D-11):
- Reads ONLY from gitignored `data/aim_space_private/`.
- Writes derived VHR clips, PNG previews, and Section 13 attribution metadata ONLY to
  `data/aim_space_private/derived/` (gitignored).
- NEVER writes into `data/processed/`, `contracts/`, or `frontend/*/public/`.
- ALWAYS attaches mandatory Section 13 attribution metadata.
- Mandatory local purge deadline: 31 January 2027 (delete all local copies & derived outputs).
"""

from __future__ import annotations

import argparse
import json
import struct
import zlib
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

import numpy as np
import rasterio
from rasterio.enums import Resampling

AIM_SPACE_MANDATORY_CREDIT = (
    "Data © AIM Space, provided for educational use in the "
    "ROSPIN Satellite Data Processing Masterclass 2026"
)
AIM_SPACE_PURGE_DEADLINE_UTC = "2027-01-31T23:59:59Z"
AIM_SPACE_REQUIRED_CRS = "EPSG:32635"

SENSOR_SECTION_13_CREDITS: dict[str, str] = {
    "PLEIADES_NEO": f"{AIM_SPACE_MANDATORY_CREDIT} | © Airbus DS 2023",
    "SPOT7": f"{AIM_SPACE_MANDATORY_CREDIT} | © Airbus DS 2021",
    "KOMPSAT3A": f"{AIM_SPACE_MANDATORY_CREDIT} | © KARI, Distributed by CONTEC",
    "KOMPSAT2": f"{AIM_SPACE_MANDATORY_CREDIT} | © KARI 2011",
}

SENSOR_DISCOVERY_KEYWORDS: dict[str, tuple[str, ...]] = {
    "PLEIADES_NEO": ("pne04", "pleiades", "02_pleiades"),
    "SPOT7": ("spot7", "spot_7", "00_starter"),
    "KOMPSAT3A": ("k3a_", "kompsat-3a", "kompsat3a", "01_kompsat-3a"),
    "KOMPSAT2": ("k2_", "kompsat-2", "kompsat2", "05_kompsat-2"),
}

VHR_RASTER_EXTENSIONS: frozenset[str] = frozenset({".tif", ".tiff", ".jp2"})
FORBIDDEN_OUTPUT_SEGMENTS: frozenset[str] = frozenset(
    {"processed", "contracts", "frontend", "backend", "tests"}
)


@dataclass(frozen=True)
class VhrPreviewManifest:
    """Metadata & Section 13 attribution written alongside each local-only VHR preview."""

    sensor_key: str
    credit_string: str
    source_basename: str
    preview_png_basename: str
    crs: str
    width_px: int
    height_px: int
    band_count: int
    generated_at_utc: str
    purge_deadline_utc: str = AIM_SPACE_PURGE_DEADLINE_UTC
    educational_use_only: bool = True
    commercial_use_prohibited: bool = True
    git_commit_prohibited: bool = True


def _assert_inside_aim_space_private(path: Path, *, require_derived: bool = False) -> Path:
    """Enforce the AIM Space Educational Firewall on input/output paths."""
    resolved = path.resolve()
    parts_lower = [part.lower() for part in resolved.parts]

    if "aim_space_private" not in parts_lower:
        raise ValueError(
            "AIM Space Firewall violation: path MUST stay strictly inside "
            f"data/aim_space_private/, got {path}"
        )

    private_idx = parts_lower.index("aim_space_private")
    tail_parts = parts_lower[private_idx + 1 :]
    if any(seg in FORBIDDEN_OUTPUT_SEGMENTS for seg in tail_parts):
        raise ValueError(f"AIM Space Firewall violation: forbidden output path segment in {path}")

    if require_derived and (not tail_parts or tail_parts[0] != "derived"):
        raise ValueError(
            "AIM Space Firewall violation: derived VHR outputs MUST stay strictly inside "
            f"data/aim_space_private/derived/, got {path}"
        )

    return resolved


def _encode_rgb_png(rgb_uint8: np.ndarray) -> bytes:
    """Encode an (H, W, 3) uint8 RGB array to PNG bytes using only Python stdlib."""
    if rgb_uint8.ndim != 3 or rgb_uint8.shape[2] != 3 or rgb_uint8.dtype != np.uint8:
        raise ValueError("rgb_uint8 must be an (H, W, 3) uint8 array")

    height, width, _ = rgb_uint8.shape

    def _chunk(tag: bytes, payload: bytes) -> bytes:
        crc = zlib.crc32(tag + payload) & 0xFFFFFFFF
        return struct.pack(">I", len(payload)) + tag + payload + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    raw_rows = b"".join(b"\x00" + rgb_uint8[row].tobytes() for row in range(height))
    idat = zlib.compress(raw_rows, level=6)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _chunk(b"IHDR", ihdr)
        + _chunk(b"IDAT", idat)
        + _chunk(b"IEND", b"")
    )


def _stretch_to_uint8_rgb(data: np.ndarray) -> np.ndarray:
    """Stretch a (bands, H, W) raster array to uint8 RGB using robust 2–98% percentiles."""
    arr = np.asarray(data, dtype=np.float64)
    if arr.ndim == 2:
        arr = arr[np.newaxis, :, :]
    bands, height, width = arr.shape
    selected = arr[:3] if bands >= 3 else np.repeat(arr[:1], 3, axis=0)

    out = np.zeros((height, width, 3), dtype=np.uint8)
    for b_idx in range(3):
        band = selected[b_idx]
        valid = band[np.isfinite(band) & (band > 0)]
        if valid.size == 0:
            continue
        p2, p98 = np.percentile(valid, (2.0, 98.0))
        if p98 <= p2:
            p2, p98 = float(valid.min()), float(valid.max())
        if p98 <= p2:
            continue
        norm = np.clip((band - p2) / (p98 - p2), 0.0, 1.0)
        norm = np.where(np.isfinite(norm), norm, 0.0)
        out[:, :, b_idx] = (norm * 255.0).astype(np.uint8)
    return out


def scan_local_aim_space_inventory(aim_space_root: Path) -> dict[str, list[str]]:
    """List locally downloaded AIM Space VHR rasters grouped by sensor key (never reads outside)."""
    root = _assert_inside_aim_space_private(aim_space_root, require_derived=False)
    inventory: dict[str, list[str]] = {k: [] for k in SENSOR_SECTION_13_CREDITS}
    if not root.exists():
        return inventory

    for fpath in sorted(root.rglob("*")):
        if not fpath.is_file():
            continue
        if "derived" in [p.lower() for p in fpath.relative_to(root).parts]:
            continue
        if fpath.suffix.lower() not in VHR_RASTER_EXTENSIONS:
            continue
        rel_str = str(fpath.relative_to(root)).lower()
        for sensor_key, keywords in SENSOR_DISCOVERY_KEYWORDS.items():
            if any(kw in rel_str for kw in keywords):
                inventory[sensor_key].append(str(fpath.relative_to(root)))
                break
    return inventory


def build_local_vhr_preview(
    aim_space_root: Path,
    sensor_key: str,
    output_dir: Path,
    *,
    source_raster_path: Path | None = None,
    max_preview_dim: int = 1024,
) -> Path:
    """Prepare a local-only VHR showcase PNG + Section 13 credit manifest inside `derived/`.

    Strictly enforces Guardrail 5 (AIM Space Educational Firewall):
    - Input must live inside ``data/aim_space_private/``.
    - Output must live inside ``data/aim_space_private/derived/``.
    - Attaches mandatory Section 13 sensor credit string and 31 January 2027 purge deadline.
    """
    if sensor_key not in SENSOR_SECTION_13_CREDITS:
        raise ValueError(f"Unsupported AIM Space sensor_key: {sensor_key}")
    if max_preview_dim <= 0:
        raise ValueError("max_preview_dim must be strictly positive")

    safe_root = _assert_inside_aim_space_private(aim_space_root, require_derived=False)
    safe_out = _assert_inside_aim_space_private(output_dir, require_derived=True)

    if source_raster_path is not None:
        raster_path = _assert_inside_aim_space_private(source_raster_path, require_derived=False)
    else:
        inventory = scan_local_aim_space_inventory(safe_root)
        matches = inventory.get(sensor_key, [])
        if not matches:
            raise FileNotFoundError(
                f"No local {sensor_key} raster (.tif/.jp2) found under {safe_root}. "
                "Place selective educational packs inside gitignored data/aim_space_private/."
            )
        raster_path = safe_root / matches[0]

    if not raster_path.exists():
        raise FileNotFoundError(f"Local VHR raster not found: {raster_path}")

    with rasterio.open(raster_path) as src:
        scale = min(1.0, float(max_preview_dim) / float(max(src.height, src.width)))
        out_h = max(1, int(round(src.height * scale)))
        out_w = max(1, int(round(src.width * scale)))
        band_indices = [1, 2, 3] if src.count >= 3 else [1]
        data = src.read(
            band_indices,
            out_shape=(len(band_indices), out_h, out_w),
            resampling=Resampling.bilinear,
        )
        crs_str = str(src.crs) if src.crs is not None else AIM_SPACE_REQUIRED_CRS
        band_count = int(src.count)

    rgb_u8 = _stretch_to_uint8_rgb(data)
    png_bytes = _encode_rgb_png(rgb_u8)

    sensor_out_dir = safe_out / sensor_key.lower()
    sensor_out_dir.mkdir(parents=True, exist_ok=True)
    png_name = f"{sensor_key.lower()}_preview.png"
    png_path = sensor_out_dir / png_name
    png_path.write_bytes(png_bytes)

    manifest = VhrPreviewManifest(
        sensor_key=sensor_key,
        credit_string=SENSOR_SECTION_13_CREDITS[sensor_key],
        source_basename=raster_path.name,
        preview_png_basename=png_name,
        crs=crs_str,
        width_px=out_w,
        height_px=out_h,
        band_count=band_count,
        generated_at_utc=datetime.now(UTC).isoformat(),
    )
    manifest_path = sensor_out_dir / "section13_attribution.json"
    manifest_path.write_text(json.dumps(manifest.__dict__, indent=2), encoding="utf-8")
    return png_path


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Local-only AIM Space VHR educational preview generator (strictly gitignored)."
    )
    parser.add_argument(
        "--root",
        type=Path,
        default=Path("data/aim_space_private"),
        help="Path to gitignored data/aim_space_private/",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=Path("data/aim_space_private/derived"),
        help="Output directory strictly inside data/aim_space_private/derived/",
    )
    parser.add_argument(
        "--sensor",
        choices=sorted(SENSOR_SECTION_13_CREDITS.keys()),
        help="Generate local preview for one AIM Space sensor key",
    )
    parser.add_argument(
        "--inventory",
        action="store_true",
        help="Print discovered local AIM Space rasters without generating previews",
    )
    return parser.parse_args()


if __name__ == "__main__":
    args = _parse_args()
    inv = scan_local_aim_space_inventory(args.root)
    if args.inventory or not args.sensor:
        summary = {"inventory": inv, "purge_deadline_utc": AIM_SPACE_PURGE_DEADLINE_UTC}
        print(json.dumps(summary, indent=2))
    else:
        preview = build_local_vhr_preview(args.root, args.sensor, args.output)
        print(f"Generated local-only preview -> {preview}")
        print(f"Mandatory Section 13 credit: {SENSOR_SECTION_13_CREDITS[args.sensor]}")
