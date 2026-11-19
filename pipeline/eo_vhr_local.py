"""Local-Only AIM Space VHR Educational Showcase Pipeline.

Station Owner: P2 (P2_David)

AIM SPACE EDUCATIONAL FIREWALL (ZERO TOLERANCE):
- Reads ONLY from gitignored `data/aim_space_private/`.
- Writes derived VHR clips/tiles ONLY to `data/aim_space_private/derived/` (gitignored).
- NEVER writes into `data/processed/`, `contracts/`, or `frontend/*/public/`.
- ALWAYS attaches mandatory Section 13 attribution metadata.
- Mandatory local purge deadline: 31 January 2027.
"""

from __future__ import annotations

from pathlib import Path

AIM_SPACE_MANDATORY_CREDIT = (
    "Data © AIM Space, provided for educational use in the "
    "ROSPIN Satellite Data Processing Masterclass 2026"
)

SENSOR_SECTION_13_CREDITS: dict[str, str] = {
    "PLEIADES_NEO": f"{AIM_SPACE_MANDATORY_CREDIT} | © Airbus DS 2023",
    "SPOT7": f"{AIM_SPACE_MANDATORY_CREDIT} | © Airbus DS 2021",
    "KOMPSAT3A": f"{AIM_SPACE_MANDATORY_CREDIT} | © KARI, Distributed by CONTEC",
    "KOMPSAT2": f"{AIM_SPACE_MANDATORY_CREDIT} | © KARI 2011",
}


def build_local_vhr_preview(
    aim_space_root: Path,
    sensor_key: str,
    output_dir: Path,
) -> Path:
    """Prepare a local-only VHR showcase tile strictly inside `data/aim_space_private/derived/`.

    Pending P2 implementation (Week 2).
    """
    if "aim_space_private" not in str(output_dir):
        raise ValueError(
            "AIM Space Firewall violation: VHR outputs MUST stay inside data/aim_space_private/."
        )
    if sensor_key not in SENSOR_SECTION_13_CREDITS:
        raise ValueError(f"Unsupported AIM Space sensor_key: {sensor_key}")
    raise NotImplementedError("Pending P2 implementation: local VHR showcase generator")
