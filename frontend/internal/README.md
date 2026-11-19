# Internal Staff Dashboard Frontend (`frontend/internal/`)

- **Station Owner:** `P4` (`P4_Gurita`)
- **Branch Pattern:** `feat/p4-<module>`
- **Target API:** Zone 1 Internal API (`backend/internal_api`, default `http://127.0.0.1:8001`, spec in [`contracts/internal_api.yaml`](../../contracts/internal_api.yaml))
- **Fallback Fixtures (Day 1):** [`contracts/fixtures/`](../../contracts/fixtures/)

---

## 1. Tech Stack

- **Framework:** React 18+ + TypeScript + Vite
- **Mapping:** MapLibre GL JS (open-source vector/raster map rendering; no proprietary Mapbox token required)
- **State & Data Fetching:** Typed fetch client mirroring [`contracts/schemas.py`](../../contracts/schemas.py)

---

## 2. Consumed Internal API Endpoints (`:8001`)

| Endpoint | Purpose in UI |
| :--- | :--- |
| `GET /health` | Service status & offline-mode badge |
| `GET /api/internal/rail-segments` | Corridor M300 ~1 km station-bounded segment GeoJSON / properties |
| `GET /api/internal/heatmap` | National 1 km Sentinel-3 SLSTR backdrop + Landsat 9 M300 thermal observations |
| `GET /api/internal/ground-motion` | Copernicus EGMS InSAR ground motion (`mm/yr`, incl. Predeal–Timișu de Sus case study) |
| `GET /api/internal/segments/{segment_id}/risk` | Independent multi-hazard detail drawer (thermal + EGMS + ERA5 + CLMS + NDVI + EMSC) |
| `GET /api/internal/trains/{train_number}` | Official CFR Călători XML schedule (`IRN 473`) + latest anonymized telemetry position |
| `POST /api/internal/simulations/what-if` | Manual What-If speed cap simulator (`HYPOTHETICAL`, returns `+4.0 min` for 10 km 100->60 km/h) |
| `POST /api/internal/simulations/des` | Schematic 3-station / 1-loop / 2-train single-track DES cascade visualizer (`HYPOTHETICAL`) |
| `GET /api/internal/scoreboard` | Jury Scoreboard KPI view (`JuryScoreboardMetrics`) |

---

## 3. Mandatory Scientific, Provenance & Legal UI Rules

Every PR in `frontend/internal/` MUST satisfy these non-negotiable UI rules (see `AGENTS.md` Section 4):

1. **Three-Way Visual Provenance Badges Everywhere:**
   - `OBSERVED` (e.g., teal/blue badge): Satellite LST, EGMS, EMSC, official CFR XML schedule, Infofer.
   - `MODELED` (e.g., amber badge): Piloto et al. `railtemp` full-sun & shade rail temperature, idealized axial stress (`T_n` slider).
   - `HYPOTHETICAL` (e.g., purple/dashed badge): Manual What-If speed caps, single-track DES cascades, synthetic Demo Replay.
2. **Strict `< 50.0%` Valid Coverage GRAY Rule:**
   - Any segment where `valid_coverage_pct < 50.0` (and `lst_median_c === null`) MUST render in **GRAY (`#9CA3AF`)** labeled **`Insufficient Data`**. Never interpolate color across missing/cloudy segments.
3. **Thermal Resolution & Shared-Pixel Honesty:**
   - Display Landsat 9 thermal resolution explicitly as **`100 m native (30 m grid)`** — NEVER `"30 m"`.
   - Never label satellite LST as `"Measured Rail Temperature"` (rail heads occupy `0.14%` of a 100 m pixel).
   - When clicking a segment, highlight any neighbors sharing the same `shared_pixel_group` with an explicit tooltip warning.
4. **Separate Dates & Distances:**
   - Always display **Train Circulation Date** (`service_date`) separately from **Archived Satellite Scene Date** (`acq_time_utc`).
   - Always display **OSM Geometric Distance (m)** separately from **Official CFR Kilometrage**.
5. **Independent Multi-Hazard Layers (No Black-Box Score):**
   - Render each hazard layer with its own physical unit (`°C`, `mm/yr`, `mm`, `M_L`, NDVI), timestamp, and confidence badge.
   - Provide combinational filters: **`"At least 2 signals active"`** and **`"Missing observation"`**.
   - Never claim Sentinel-2 detects fallen trees in real time or that EGMS predicted the May 28, 2025 landslide.
6. **No Automated Operational Safety Orders:**
   - Label outputs *"Inspection Priority"* and *"Hypothetical Scenario Cap"*.
   - Display a concise footnote referencing CFR's `>= 50°C` summer measure, the AGIFER Sîrca–Podu Iloaiei (June 29, 2022) `46°C` post-maintenance buckling case, and EU Reg. 402/2013.
7. **Local-Only VHR Showcase Section 13 Credit Overlay:**
   - If the optional local AIM Space VHR swipe panel is enabled locally, render an un-dismissable overlay credit:
     `"Data © AIM Space, provided for educational use in the ROSPIN Satellite Data Processing Masterclass 2026"` plus the active sensor credit (`Airbus DS 2023 Pleiades Neo`, `Airbus DS 2021 SPOT 7`, `KARI / CONTEC KOMPSAT-3A`, or `KARI 2011 KOMPSAT-2`).
   - Never copy AIM Space rasters/tiles into `frontend/internal/public/` (keep them served strictly from local gitignored `data/aim_space_private/derived/`).
