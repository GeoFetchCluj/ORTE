# ORTE — Romanian Railway Thermal & Multi-Hazard Resilience Platform

**ROSPIN Satellite Data Processing Masterclass 2026** — *Enterprise Software Track*
**Repository:** `GeoFetchCluj/ORTE` (`rospin-rail-resilience`)
**Build Phase:** November 7 – December 11, 2026 | **Submission:** December 11, 2026 | **Demo Day:** December 12, 2026

---

## 1. Project Overview

**ORTE** is a two-application Romanian railway resilience prototype anchored on **Corridor M300** (*Brașov – Predeal – Ploiești – Brazi – Buftea – București Nord*, focusing on the **Brazi–Buftea** heat hotspot and the **Predeal–Timișu de Sus** May 28, 2025 landslide corridor) and train **IRN 473**.

Every operational view is backed by **offline-reproducible, pre-computed Parquet artifacts** and a provenance registry committed under [`data/processed/`](data/processed/manifest.json), ensuring 100% deterministic execution on Demo Day with zero live-network dependency.

### App 1 — Internal Platform *(Primary, Authorized Staff Only — Port `8001`)*

Designed for infrastructure engineers, dispatch analysts, and inspection planners:

- **National 1 km Thermal Backdrop:** Sentinel-3 SLSTR Level-2 Land Surface Temperature (LST) providing synoptic national context across Romania.
- **Corridor M300 Thermal Inspection Layer (~1 km Station-Bounded Segments):** Derived from **Landsat 9 Collection 2 Level-2 Science Products (`ST_B10`)** at **100 m native thermal resolution** (delivered on a 30 m grid), strictly cloud/shadow/snow/water masked via `QA_PIXEL`. Segments with `< 50.0%` valid pixel coverage return `lst_median_c = null` and render in **GRAY (`Insufficient Data`)**. Adjacent segments sharing the same 100 m native thermal pixel are explicitly grouped (`shared_pixel_group`).
- **Illustrative Rail Thermal Physics (`railtemp` + Idealized Stress):** Piloto et al. energy-balance model computing both **full-sun** and **shade** rail temperature hypotheses (`t_rail_est_sun_c`, `t_rail_est_shade_c`) paired with an idealized continuous-welded-rail axial thermal stress calculator featuring an explicit stress-free neutral temperature (`T_n`) slider.
- **Independent Multi-Hazard Layers (Never Averaged into a Black-Box Scalar):**
  - **Copernicus EGMS InSAR** ground motion (`mm/yr`), including the May 28, 2025 Predeal–Timișu de Sus landslide case study (never claimed as a retrospective prediction without pre-event proof).
  - **ERA5-Land / Open-Meteo** precipitation (`mm`) and frost/snow indicators.
  - **CLMS SWI / FSC** soil water index and fractional snow cover.
  - **Copernicus DEM GLO-30** terrain slope context.
  - **Sentinel-2 L2A NDVI** seasonal corridor vegetation context (never marketed as real-time fallen-tree detection).
  - **EMSC FDSN** seismic event feed (`M_L`).
  - Multi-signal filters: `"At least 2 signals active"` and `"Missing observation"`.
- **Official Train Timetable Integration (`IRN 473`):** Scraped server-side from **`mersultrenurilor.infofer.ro`** (`infofer.ro` / `TrainsMap`) and **`cfrcalatori.ro`** into offline `data/processed/irn473_schedule.parquet` (with optional local CFR XML fallback), displaying Train Circulation Date separately from Archived Satellite Scene Date and official CFR km separately from OSM geometric distance.
- **Decision-Support Simulators (Strictly Labeled `HYPOTHETICAL`):**
  - **Manual What-If Speed Cap Simulator:** Evaluates hypothetical travel-time delta across restricted corridor segments (e.g., 10 km capped from 100 km/h to 60 km/h adds `+4.0 min`). Never outputs automated safety orders.
  - **Schematic Single-Track DES Conflict Simulator:** Didactic 3-station / 1-crossing-loop / 2-opposing-train Discrete Event Simulator illustrating single-track delay cascades (justified by CFR DRR 2026: 7,600 km of 10,615 km of the Romanian network is single track).
- **Governance, Security & Evaluation:** Server-side RBAC (`viewer` / `analyst` / `admin`), structured audit logging, and an integrated **Jury Scoreboard** reporting coverage, observation age, shared-pixel counts, buffer sensitivity (100 m vs 250 m), and simulated delay metrics.
- **Isolated Local-Only AIM Space VHR Showcase:** Strictly local sandbox under `data/aim_space_private/` (gitignored and CI-blocked) demonstrating high-resolution inspection potential using 0.30 m Pleiades Neo, 0.55 m/2.2 m KOMPSAT-3A, 1.5 m SPOT 7, 1 m/4 m KOMPSAT-2 (Sighișoara), and Parcul Grozăvești's 661 digitized tree crowns with mandatory Section 13 credit overlays.

### App 2 — Public Passenger PWA *(Secondary, Isolated Mobile-First Web App — Port `8002`)*

Designed for passengers via instant QR-code onboarding with zero backend coupling to Zone 1:

- **Schedule-First Lookup:** Immediately useful at `0` GPS contributors using the official `OGL-ROU-1.0` timetable.
- **Authorized Server-Side Infofer Polling Worker:** Polls Infofer strictly server-side (`>= 60 s` interval, exponential backoff, `.env` authorization gate), distinguishes `INFOFER_OPERATOR_GPS` vs `INFOFER_IRIS_APPROX`, and persists offline snapshots (`infofer_snapshot.parquet`) so Demo Day runs 100% offline.
- **Voluntary Foreground GPS Crowdsourcing + Synthetic Demo Replay:** Explicit GDPR consent screen, in-memory-only aggregation (60 s sliding window, 120 s staleness expiry reverting cleanly to Infofer/Schedule, 0 / 1 local-only / 2 discordant / >= 3 concordant median states), and deterministic synthetic replay for live demonstrations.
- **One-Way Anonymized Bridge:** Pushes **only** schema-enforced `AggregatedTrainTelemetry` (`extra="forbid"`, zero PII, sparse groups suppressed) to `internal_api` via a service-authenticated `POST` endpoint.

---

## 2. Two-Zone Architecture

```text
+=============================================================================+
| ZONE 1: INTERNAL PLATFORM (Authorized Staff Only)                           |
|                                                                             |
|  +---------------------------+      +------------------------------------+  |
|  | EO Open Pipeline (P2)     |      | Local AIM Space VHR Sandbox (P2)   |  |
|  | L9 ST_B10 (100m), S3 LST, |      | data/aim_space_private/            |  |
|  | EGMS, ERA5, S2 NDVI, EMSC |      | [GITIGNORED + CI-BLOCKED]          |  |
|  | + railtemp Physics        |      | Pleiades Neo, KOMPSAT-3A/2, SPOT 7 |  |
|  +-------------+-------------+      +------------------+-----------------+  |
|                | Parquet + manifest.json               | Local-only tiles   |
|                v                                       v                    |
|  +-----------------------------------------------------------------------+  |
|  | backend/internal_api (FastAPI :8001) — P3                             |  |
|  |  - Server-side RBAC (viewer / analyst / admin) + Audit Log            |  |
|  |  - CFR XML (OGL-ROU-1.0) & M300 Segments + Multi-Hazard Queries       |  |
|  |  - What-If Speed Cap Sim + Schematic 3-Station Single-Track DES       |  |
|  |  - Jury Scoreboard KPIs                                               |  |
|  +-----------------+-------------------------------^---------------------+  |
|                    | HTTPS / RBAC JWT              |                        |
|                    v                               | ONE-WAY SERVICE BRIDGE |
|  +----------------------------------------+        | POST /api/internal/    |
|  | frontend/internal (React + MapLibre)   |        |   telemetry/aggregate  |
|  | Owner: P4 — OBSERVED/MODELED/HYP UI    |        | Token-authenticated    |
|  +----------------------------------------+        | ONLY AggregatedTrain-  |
+====================================================| Telemetry (no PII) ====+
                                                     |
+====================================================|========================+
| ZONE 2: PUBLIC PASSENGER PWA (Isolated — ZERO DB Access to Zone 1)          |
|                                                    |                        |
|  +-------------------------------------------------+---------------------+  |
|  | backend/public_api (FastAPI :8002) — P5                               |  |
|  |  - Schedule-First Lookup (OGL-ROU-1.0)                                |  |
|  |  - Authorized Infofer Worker (>=60s, backoff, offline Parquet cache)  |  |
|  |  - In-Memory GPS Aggregator (60s window, 120s expiry, ZERO PII disk)  |  |
|  |  - Synthetic Demo Replay Mode                                         |  |
|  +---------------------------------^-------------------------------------+  |
|                                    | HTTPS (Foreground PWA / QR Code)       |
|  +---------------------------------+-------------------------------------+  |
|  | frontend/passenger (Mobile-First PWA, React + MapLibre) — P6          |  |
|  +-----------------------------------------------------------------------+  |
+=============================================================================+
```

---

## 3. Quickstart Commands

Prerequisites: Python 3.11+ and [`uv`](https://docs.astral.sh/uv/).

```bash
# 1. Install all Python dependencies (locked in uv.lock)
uv sync

# 2. Copy local environment template (never commit .env)
cp .env.example .env

# 3. Run linter, contract validation, and AIM Space leak-guard tests
uv run ruff check .
uv run pytest -v

# 4. Run full smoke test script
./tests/smoke_test.sh

# 5. Start Zone 1 Internal API (port 8001)
uv run uvicorn backend.internal_api.main:app --host 127.0.0.1 --port 8001 --reload

# 6. Start Zone 2 Public Passenger API (port 8002) in a separate terminal
uv run uvicorn backend.public_api.main:app --host 127.0.0.1 --port 8002 --reload
```

---

## 4. Team Stations & Governance Docs

| Station | Owner | Scope | Key Docs |
| :--- | :--- | :--- | :--- |
| **P1** | `P1_Vlad` | System Architect, Frozen Contracts, Tests, CI & Integrator | [`AGENTS.md`](AGENTS.md), [`DECISIONS.md`](DECISIONS.md), [`WORKFLOW.md`](WORKFLOW.md) |
| **P2** | `P2_David` | EO Open Pipeline, Local VHR Sandbox & `railtemp` Physics | [`PLAN.md`](PLAN.md), [`pipeline/`](pipeline/) |
| **P3** | `P3_Radu` | Internal API, RBAC, CFR XML/OSM ETL, What-If & DES Simulators | [`contracts/internal_api.yaml`](contracts/internal_api.yaml) |
| **P4** | `P4_Gurita` | Internal Staff Dashboard Frontend (React + MapLibre GL JS) | [`frontend/internal/README.md`](frontend/internal/README.md) |
| **P5** | `P5_Cici` | App 2 Backend: Public API (`:8002`), Infofer Worker & In-Memory GPS Bridge | [`contracts/public_api.yaml`](contracts/public_api.yaml) |
| **P6** | `P6_Maria` | App 2 Frontend: Public Passenger Mobile-First PWA (`frontend/passenger/`) | [`frontend/passenger/README.md`](frontend/passenger/README.md) |

See [`TEAM_PLAN.md`](TEAM_PLAN.md) for Weekly Acceptance Gates (Gates 1–5), Demo Day script, and Jury Scoreboard metrics, and [`HANDOFF.md`](HANDOFF.md) for agent shift changes.

---

## 5. Data Licensing, Attribution & AIM Space Educational Firewall

### Open Startup Core (Tier 1 — Safe for Open/Commercial Reuse)

| Dataset | Provider | License / Terms |
| :--- | :--- | :--- |
| Train Timetables & Live Status (`IRN 473`) | `infofer.ro` / `mersultrenurilor.infofer.ro` (`TrainsMap`) / `cfrcalatori.ro` (server-side scrape + offline Parquet snapshot; optional local CFR XML fallback) | Authorized server-side fetch + offline snapshot |
| Railway Centerlines & Station Geometry | OpenStreetMap Contributors | `ODbL 1.0` |
| Sentinel-3 SLSTR LST, Sentinel-2 L2A, EGMS InSAR, CLMS SWI/FSC, DEM GLO-30 | European Union / Copernicus | Free & Open (`CC BY 4.0` / Copernicus License) |
| Landsat 9 Collection 2 Level-2 (`ST_B10`) | USGS / NASA (independently downloaded via EarthExplorer) | Public Domain (USGS) |
| ERA5-Land / Open-Meteo Meteorology | ECMWF / Copernicus C3S / Open-Meteo | `CC BY 4.0` |
| Seismic Events (`FDSN`) | EMSC-CSEM | `CC BY 4.0` |
| Live Train Status Feed | Infofer (authorized server-side polling only) | Authorized server-side feed + offline snapshot |

### AIM Space Educational Firewall (Tier 2 — STRICTLY NON-COMMERCIAL, LOCAL-ONLY)

> **MANDATORY NOTICE:** All imagery and vectors sourced from `AIM-Space_EO_Data_*.zip` (including `00_Starter`, `01_KOMPSAT-3A`, `02_Pleiades-Neo`, `05_KOMPSAT-2`, and Parcul Grozăvești digitized tree crowns), as well as ANY derived clips, tiles, or ML model weights, MUST remain strictly inside `data/aim_space_private/` (gitignored and CI-blocked). They MUST NEVER be committed to GitHub or included in any commercial/startup deliverable.
>
> **HARD DELETION DEADLINE: 31 JANUARY 2027.** All local copies and derived artifacts from the AIM Space educational packs must be permanently deleted on or before **31 January 2027**.

Whenever any VHR showcase visual is displayed locally during the ROSPIN Masterclass or Demo Day, the following **Section 13 Mandatory Credits** MUST be rendered visibly on the map/slide:

| Dataset | Mandatory Attribution Text |
| :--- | :--- |
| **All AIM Space Packs** | `"Data © AIM Space, provided for educational use in the ROSPIN Satellite Data Processing Masterclass 2026"` |
| **KOMPSAT-3A** (0.55 m / 2.2 m) | `"© KARI, Distributed by CONTEC / AIM Space — Educational use only (ROSPIN 2026)"` |
| **Pleiades Neo** (0.30 m) | `"© Airbus DS 2023, Distributed by AIM Space — Educational use only (ROSPIN 2026)"` |
| **SPOT 7** (1.5 m) | `"© Airbus DS 2021, Distributed by AIM Space — Educational use only (ROSPIN 2026)"` |
| **Landsat 9** (if from pack) | `"USGS Landsat 9 — Public Domain; independent USGS EarthExplorer copy used for Tier 1"` |
| **KOMPSAT-2** (1 m / 4 m, Sighișoara) | `"© KARI 2011, Distributed by AIM Space — Educational use only (ROSPIN 2026)"` |
