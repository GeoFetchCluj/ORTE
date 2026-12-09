# ORTE — Romanian Railway Thermal & Multi-Hazard Resilience Platform

**ROSPIN Satellite Data Processing Masterclass 2026** — *Enterprise Software Track*
**Repository:** `GeoFetchCluj/ORTE` (`rospin-rail-resilience`)
**Build Phase:** November 7 – December 11, 2026 | **Submission:** December 11, 2026 | **Demo Day:** December 12, 2026
**Release Status:** **`COMPLETE_OFFLINE_BUNDLE`** (`data/processed/manifest.json`) · **330/330 automated tests passing** (`99/99` Python CI · `221/221` Internal Ops Console · `10/10` Passenger PWA) · **13/14 live Scoreboard KPIs** · **0 AIM Space leaks**

> **Submission & Demo Day Docs:** [`SUBMISSION.md`](SUBMISSION.md) (complete ROSPIN 2026 submission dossier & license/attribution appendix) · [`DEMO_SCRIPT.md`](DEMO_SCRIPT.md) (timed 4 min 45 s live demo choreography & Top 10 Jury Q&A) · [`PLAN.md`](PLAN.md) · [`DECISIONS.md`](DECISIONS.md)

---

## 1. Project Overview

**ORTE** is a two-application Romanian railway resilience prototype covering **12,126 km of Romania's national rail network** (`3,318` interactive macro stretches) and **three deep 100 m satellite corridors (`592.2 km` / `589` segments)**:
1. **`M300`** (*Brașov – Predeal – Ploiești – Brazi – Buftea – București Nord*, `166` segments / `166.4 km`) — summer thermal inspection hotspot (**Brazi–Buftea**), **Predeal–Timișu de Sus** May 28, 2025 landslide case study, and anchor train **`IRN 473`**.
2. **`M800`** (*București Nord – Fetești – Constanța*, `223` segments / `225.4 km`, `160 km/h` mainline) — anchor train **`IR 1581`**.
3. **`M500`** (*București Nord – Buzău – Focșani*, `200` segments / `200.4 km`, Vrancea seismic & precipitation corridor) — anchor train **`IR 1661`**.

Every operational view is backed by **offline-reproducible, pre-computed Parquet/GeoJSON/PNG artifacts** and a SHA-256 provenance registry committed under [`data/processed/manifest.json`](data/processed/manifest.json), verified in full airplane mode (`OFFLINE_DEMO_MODE=true LIVE_CONDITIONS_DISABLE_NETWORK=true`) for deterministic Demo Day execution with zero live-network dependency.

### App 1 — Internal Platform *(Primary, Authorized Staff Only — Port `8001` / UI `:5173`)*

Designed for infrastructure engineers, dispatch analysts, and inspection planners:

- **Interactive National 1 km Thermal Overview (12,126 km / 3,318 Rail Stretches):** Sentinel-3 SLSTR Level-2 Land Surface Temperature (LST) across all of Romania with a 1-click **`9 Jul 2024 | Latest S3`** epoch switcher (synced automatically with Micro corridor views), opt-in 1 km satellite raster field, offline Romania ADM0 border outline, physical temperature-anchored seasonal palette (`-15 °C` frost navy → `+52 °C` crimson), and Top-5 National Heat Triage.
- **Deep 100 m Corridor Thermal Inspection Layer (`M300`, `M800`, `M500` — 589 Segments):** Derived from **Landsat 9 Collection 2 Level-2 Science Products (`ST_B10`)** at **100 m native thermal resolution** (delivered on a 30 m grid), strictly cloud/shadow/snow/water masked via nearest-neighbor `QA_PIXEL`. Segments with `< 50.0%` valid pixel coverage return `lst_median_c = null` and render in **GRAY (`Insufficient Data`)**. Adjacent segments sharing the same 100 m native thermal pixel are explicitly grouped (`shared_pixel_group`).
- **AI Neural Thermal Sharpening (`MODELED`, 1 km → 100 m, Zero AIM Space):** 3-Seed Deep Residual MLP Ensemble (`pipeline/thermal_sharpening.py`, 18 physical open-EO features incl. solar hillshade & 300 m context, 5-fold 10 km 2D spatial block CV on `100,000` open pixels) reducing Sentinel-3 1 km LST error by **`−59.9%`** (`2.845 °C → 1.142 °C` RMSE, `MAE = 0.850 °C`, `R² = 0.9760`), gap-filling **`580/589` segments (`98.5%`)** across all 3 corridors using strictly open Copernicus/USGS data (`aim_space_used = false`).
- **Automated Daily EO Refresh & Live Modeled Rail Stress (`D-61`/`D-67`/`D-68`):** `pipeline/daily_refresh.py` + `.github/workflows/daily-refresh.yml` pull fresh Sentinel-3 + Landsat 9 passes into additive recent files without modifying frozen Summer 2024 archives; **`Satellite (OBSERVED) | Today · Rail (MODELED)`** maps hourly Open-Meteo weather through the UIC 60 `railtemp` physics model (plus live EMSC Romania earthquakes) with calm airplane-mode `OFFLINE` degradation.
- **Illustrative Rail Thermal Physics (`railtemp` + Idealized Stress):** Piloto et al. energy-balance model computing both **full-sun** and **shade** rail temperature hypotheses (`t_rail_est_sun_c`, `t_rail_est_shade_c`) paired with an idealized continuous-welded-rail axial thermal stress calculator (`−2.415 MPa/°C`) featuring an explicit stress-free neutral temperature (`T_n`, `15–35 °C`) slider and explicit AGIFER `46 °C` / CFR `50 °C` / EU Reg. `402/2013` disclaimers.
- **Independent Multi-Hazard Layers (Never Averaged into a Black-Box Scalar):**
  - **Copernicus EGMS InSAR** ground motion (`mm/yr`), including the May 28, 2025 Predeal–Timișu de Sus landslide post-event case study (never claimed as a retrospective prediction without pre-event proof).
  - **ERA5-Land / Open-Meteo** precipitation (`mm`, active `>= 60 mm`) and frost/snow indicators (`<= -15 °C`).
  - **CLMS SWI / FSC** soil water index and fractional snow cover.
  - **Copernicus DEM GLO-30** terrain slope context.
  - **Sentinel-2 L2A NDVI** seasonal corridor vegetation context (`>= 0.70`, never marketed as real-time fallen-tree detection).
  - **EMSC FDSN** seismic event feed (`M_L >= 4.5`).
  - Calibrated combinational filters (`57/166` M300 segments flagged): `"At least 2 signals active"` and `"Missing observation"`.
- **Official CFR Călători Timetable Integration (`IRN 473`, `IR 1581`, `IR 1661`):** Parsed from official 2025–2026 CFR Călători XML via `data.gov.ro` CKAN API (`OGL-ROU-1.0`, valid `2025-12-14`–`2026-12-12`), displaying Train Circulation Date separately from Archived Satellite Scene Date and official CFR km separately from OSM geometric distance.
- **Decision-Support Simulators (Strictly Labeled `HYPOTHETICAL`):**
  - **Manual What-If Speed Cap Simulator:** Evaluates hypothetical travel-time delta across restricted corridor segments (e.g., 10 km capped from 100 km/h to 60 km/h adds `+4.0 min`). Never outputs automated safety orders.
  - **Schematic Single-Track DES Conflict Simulator:** Event-driven 3-station / 1-crossing-loop / 2-opposing-train Discrete Event Simulator with live space-time diagram illustrating single-track delay cascades (justified by CFR DRR 2026: 7,600 km of 10,615 km of the Romanian network is single track).
- **All-Romania Live Train Fleet, Corridor Profile, 15 km Lookahead & Printable Brief (`D-76`–`D-80`):** Live rail-snapped map of **1,230 official CFR Călători 2025–2026 trains** (`0.000 km` median rail error via A* T-junction graph over `12,126 km` + `1,870` OSM stations, zero Infofer scraping) with sub-pixel modern circular rail badges, Top-Bar Live Bridge HUD pulsing whenever App 2 GPS/Demo Replay crosses the Zone 2 → Zone 1 bridge (`120 s` GDPR TTL), interactive **Along-Track Corridor Profile Chart** (honest `< 50%` GRAY gaps + AGIFER `46 °C` / CFR `50 °C` lines), **"Next 15 km Ahead of Train"** lookahead with 1-click *"Simulate 60 km/h cap ahead"*, and 1-click printable offline **Dispatcher Inspection Brief**.
- **Governance, Security & Evaluation:** Server-side JWT RBAC (`viewer` / `analyst` / `admin`), structured JSON audit logging, and an integrated **Jury Scoreboard** (**13/14 live KPIs**, reporting coverage, observation age, shared-pixel counts, `0.523 °C` buffer sensitivity at 100 m vs. 250 m, `4.00 %/hr` measured non-hotspot PWA battery drain, simulated delay metrics, offline reproducibility, and AIM Space firewall status).
- **Isolated Local-Only AIM Space VHR Showcase:** Strictly local sandbox under `data/aim_space_private/` (gitignored and CI-blocked) demonstrating high-resolution inspection potential using 0.30 m Pleiades Neo, 0.55 m/2.2 m KOMPSAT-3A, 1.5 m SPOT 7, 1 m/4 m KOMPSAT-2 (Sighișoara), and Parcul Grozăvești's 661 digitized tree crowns with mandatory Section 13 credit overlays.

### App 2 — Public Passenger PWA *(Secondary, Isolated Mobile-First Web App — Port `8002` / UI `:5174`)*

Designed for passengers via instant QR-code onboarding with **zero backend/DB coupling to Zone 1**:

- **3-Corridor Schedule-First Lookup:** Immediately useful at `0` GPS contributors for **`IRN 473` (`M300`)**, **`IR 1581` (`M800`)**, and **`IR 1661` (`M500`)** using official `OGL-ROU-1.0` timetables and all 589 committed segments.
- **Authorized Server-Side Infofer Hygiene (Zero CAPTCHA Bypass):** Offline-first `infofer_snapshot.parquet` + `SCHEDULE` fallback; live polling strictly server-side behind `.env` authorization gate (`>= 60 s` interval, exponential backoff), distinguishing `INFOFER_OPERATOR_GPS` vs `INFOFER_IRIS_APPROX`.
- **Voluntary Foreground GPS Crowdsourcing + Synthetic Demo Replay:** Explicit GDPR consent bottom sheet, strictly in-memory aggregation (60 s sliding window, 120 s staleness expiry reverting cleanly to Infofer/Schedule, 0 / 1 local-only / 2 discordant / >= 3 concordant median states), sticky red `Stop Sharing` bar with live countdown, and deterministic 5-step Brazi–Buftea `HYPOTHETICAL` Demo Replay.
- **One-Way Anonymized Bridge:** Pushes **only** schema-enforced `AggregatedTrainTelemetry` (`extra="forbid"`, zero PII, sparse groups suppressed) to `internal_api` via a constant-time service-token `POST` endpoint.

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
| CFR Călători 2025–2026 Train Timetables (XML) | `data.gov.ro` CKAN API / SNTFC CFR Călători S.A. | `OGL-ROU-1.0` |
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
