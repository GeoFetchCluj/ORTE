# SUBMISSION.md — ROSPIN Satellite Data Processing Masterclass 2026

> **Enterprise Software Track — Final Submission Package & License/Attribution Appendix**
> **Project:** **ORTE** (*Operational Rail Thermal & Multi-Hazard Resilience Engine*)
> **Repository:** `GeoFetchCluj/ORTE` (Python package `rospin-rail-resilience`)
> **Submission Date:** December 11, 2026 | **Demo Day:** December 12, 2026
> **Offline Bundle Status:** `COMPLETE_OFFLINE_BUNDLE` (100% reproducible in airplane mode; **0** AIM Space files tracked)

---

## 1. Executive Summary

**ORTE** is a two-zone, offline-reproducible Earth Observation (EO) and railway resilience decision-support platform built for Romanian railway infrastructure (**12,125.6 km** national synoptic layer + **1,230 official CFR Călători trains** snapped to the curved rail network + **592.171 km / 589 segments** across Romania's 3 flagship corridors **`M300`**, **`M800`**, and **`M500`**, anchored on **Brazi–Buftea** heatwave stress and **Predeal–Timișu de Sus** May 28, 2025 landslide monitoring, plus flagship trains **`IRN 473`**, **`IR 1581`**, and **`IR 1661`**).

Unlike black-box "risk index" prototypes, ORTE enforces **8 non-negotiable scientific, legal, and security guardrails** in frozen Pydantic/OpenAPI contracts and automated CI (**330/330 automated tests passing**):
- **Honest satellite physics:** Never labels corridor Land Surface Temperature (LST) as steel rail temperature (`0.14%` rail-head area fill in a `100 m` native Landsat 9 pixel); strictly enforces `< 50.0%` clear-sky **GRAY (`Insufficient Data`)** with zero cloud fabrication; discloses `shared_pixel_group` overlaps.
- **Leak-free EO Machine Learning:** Benchmarks 5 models under **5-fold 10 km 2D Spatial Block Cross-Validation** on `100,000` paired open Copernicus/USGS pixels (18 coordinate-free physical features incl. solar hillshade & 300 m neighborhood context; `zero AIM Space data`) — a **3-seed deep residual MLP ensemble `(128, 64, 32)`** cuts `1 km → 100 m` Sentinel-3 thermal error by **`59.85%` (`2.845 °C → 1.142 °C` RMSE, `MAE = 0.850 °C`, `R² = 0.9760`)** across `580/589` segments (`98.5%`).
- **Two-zone GDPR & NIS2 isolation:** Zone 1 Staff Operations (`:8001`/`:5173`, JWT RBAC + JSON audit log) is strictly isolated from Zone 2 Public Passenger PWA (`:8002`/`:5174`, RAM-only voluntary GPS with `60 s` window, `120 s` auto-expiry, zero disk/log PII, one-way `extra="forbid"` anonymized telemetry bridge).
- **Daily freshness + 100% offline reliability:** Combines frozen Summer 2024 heatwave archives, automated daily Sentinel-3 + Landsat 9 recent pulls (`pipeline/daily_refresh.py`) rendered on a physical temperature-anchored palette (`-15..+52 °C`), and hourly live Open-Meteo + UIC 60 winter/summer rail-stress feeds that degrade calmly to `200 OK OFFLINE` in airplane mode.

---

## 2. System Capabilities & Architecture

### App 1 — Internal Rail Ops Console (Zone 1, Ports `8001` / `5173`)
1. **Multi-Scale National → Deep Corridor Map (`zoom 8.5` threshold):**
   - **Macro (`zoom < 8.5`):** Interactive **12,125.6 km** Romanian railway network (`3,318` ~4 km stretches) colored by `OBSERVED` 1 km native Sentinel-3 SLSTR LST + optional cloud-transparent Romania-clipped 1 km PNG backdrop + offline ADM0 national outline (`geoBoundaries CC-BY-3.0`) + **1-click `9 Jul 2024 | Latest S3` snapshot switcher** (`2026-11-22`, `65.9%` clear Romania cells, adaptive frost-blue/cyan physical palette).
   - **Micro (`zoom >= 8.5`):** **589** ~1 km station-bounded segments (`592.171 km`) across **`M300`** (`166` segs, `166.374 km`), **`M800`** (`223` segs, `225.393 km`), and **`M500`** (`200` segs, `200.404 km`), with synchronized archive/recent epoch switching (`D-74`), honest same-pass tile unions, and a **`Satellite (OBSERVED) | Today · Rail (MODELED)`** corridor mode toggle.
2. **AI Thermal Sharpening (`1 km → 100 m`, `MODELED`):**
   - Trained on `25,000` paired open pixels (Sentinel-3 1 km + Sentinel-2 10 m `NDVI`/`NDBI`/`NDWI` + Copernicus DEM GLO-30 → Landsat 9 `ST_B10`).
   - `M300` displays 3-step `S3 → Neural Net vs. Landsat 9` + Brazi sub-pixel proof (`#117` vs. `#118`, splitting one `42.50 °C` 1 km cell into `43.92 °C` vs. `36.94 °C` against observed `44.72 °C` vs. `37.84 °C`). `M800` (`222/223`) & `M500` (`200/200`) display honest 2-step zero-shot July 9 gap-filling.
3. **Audited UIC 60 Rail Thermal Physics (`MODELED`):**
   - Piloto et al. energy-balance `railtemp` model (`t_rail_est_sun_c`, `t_rail_est_shade_c`) + idealized axial thermal stress (`σ = −2.415 MPa/°C × (T_rail − T_n)`) with interactive `T_n` (`15–35 °C`) slider and published **CFR `50 °C`** (June 24, 2025) & **AGIFER `46 °C`** (Sîrca–Podu Iloaiei, June 29, 2022) references + **EU Regulation 402/2013** CSM-RA disclaimer.
4. **Live Right Now Panel (`D-61`/`D-64`):**
   - Real-time Open-Meteo current weather (`OBSERVED`) + live UIC 60 winter tensile (`+MPa`) / summer compressive (`−MPa`) rail stress (`MODELED`) + recent native `M_L` EMSC Romania earthquakes (`OBSERVED`), cached `300 s` in RAM, degrading cleanly to `OFFLINE` in airplane mode.
5. **Independent 5-Layer Multi-Hazard Screening (Never Averaged):**
   - Copernicus EGMS InSAR (honest `INSUFFICIENT` fallback + May 28, 2025 Predeal–Timișu de Sus post-event monitoring context), ERA5-Land precipitation (`≥ 60 mm`) & frost (`≤ −15 °C`), Sentinel-2 L2A NDVI (`≥ 0.70`), Copernicus DEM GLO-30 slopes, and EMSC native `M_L` seismic (`≥ 4.5 M_L`).
   - Transparent combinational filters (`"At least 2 signals active"` = `57/166` M300 hotspots; `"Missing observation"`).
6. **Hypothetical Simulators (`HYPOTHETICAL`, `analyst | admin` RBAC):**
   - Manual What-If speed cap simulator (`10 km` at `100 → 60 km/h` = `+4.0 min`).
   - Schematic 3-station / 1-loop / 2-train single-track Discrete Event Simulator (`+10.0 min` secondary knock-on cascade on opposing train `R 3002`, justified by CFR DRR 2026: `7,600 / 10,615 km` single-track network).
7. **All-Romania Live Train Fleet, Corridor Profile, 15 km Lookahead & Printable Brief (`D-76`–`D-80`):**
   - `GET /api/internal/national-trains` interpolates **1,230/1,256** official `OGL-ROU-1.0` CFR 2025–2026 trains (`25,324` timing points, `1,870` OSM stations) along an in-memory A* T-junction curved rail graph (`0.000 km` median distance to rails, `3.1 ms` warm poll), overlaying live RAM `telemetry_bridge` GPS/Demo Replay pins (`120 s` GDPR TTL) rendered with sub-pixel (`0.000–0.005 px`) modern circular rail badges and a Top-Bar Live Bridge HUD.
   - Interactive **Along-Track Corridor Profile Chart** (100 m LST steps breaking honestly at `< 50%` hatched GRAY bands + UIC 60 full-sun rail °C + AGIFER `46 °C` / CFR `50 °C` lines + live train marker), **"Next 15 km Ahead of Train"** lookahead with 1-click *"Simulate 60 km/h cap ahead"* (`HYPOTHETICAL`), and 1-click self-contained offline printable **Dispatcher Inspection Brief**.
8. **Deterministic Jury Scoreboard (`GET /api/internal/scoreboard`):**
   - Surfaces all 14 KPIs (**13/14 live**, including `0.523 °C` 100 m vs. 250 m buffer sensitivity and **`4.00 %/hr`** field-measured non-hotspot foreground PWA battery drain with transparent hotspot disclosure, `D-79`), live SHA-256 manifest verification (`offline_reproducible: true`), and zero-leak AIM Space audit (`aim_space_committed_files: 0`).

### App 2 — Public Passenger PWA (Zone 2, Ports `8002` / `5174`)
- **Zero coupling to Zone 1:** Statically verified in both Python AST and Vitest CI (`0` imports from `backend.internal_api`, `0` references to `:8001` / `internal_api` / `localStorage` / `sessionStorage` / `indexedDB` / `console.log`).
- **Schedule-first across all 3 official CFR trains (`IRN 473`, `IR 1581`, `IR 1661`):** Works immediately at `0` GPS contributors offline (`OGL-ROU-1.0`), including overnight `service_date=2026-12-11` (`+1d` Dec 12 morning Brazi–Buftea passage for `IRN 473`).
- **GDPR Privacy-by-Design voluntary GPS & Demo Replay:** Explicit consent modal, server-minted ephemeral tokens (`extra="forbid"`), RAM-only `60 s` sliding aggregation (`NONE` / `LOW_SINGLE` local-only / `DISCORDANT` / `HIGH_CONCORDANT` median), automatic `120 s` expiry reverting to `SCHEDULE`/`INFOFER_*`, instant withdrawal (`Stop Sharing`), and deterministic 5-step Brazi–Buftea `HYPOTHETICAL` Demo Replay bridging one-way to Zone 1.

---

## 3. Verification & Quality Gates Summary

| Gate / Test Suite | Command | Result |
| :--- | :--- | :--- |
| **Python Lint (Ruff)** | `uv run ruff check .` | **0 errors** |
| **Python Contracts, Guardrails, Leak-Guard & E2E CI** | `uv run pytest -v` | **99/99 PASSED** (`0` xfail, `0` skipped) |
| **App 1 Internal Ops Console (Vitest + TypeScript + Vite)** | `cd frontend/internal && npm test && npm run build` | **221/221 PASSED**, build clean |
| **App 2 Passenger PWA (Vitest + TypeScript + Vite)** | `cd frontend/passenger && npm test && npm run build` | **10/10 PASSED**, build clean |
| **Total Automated Suite** | — | **330/330 GREEN** |
| **Gate 4 Airplane-Mode Verification** | `OFFLINE_DEMO_MODE=true LIVE_CONDITIONS_DISABLE_NETWORK=true` | **100% PASSED** (both zones, `COMPLETE_OFFLINE_BUNDLE`) |
| **AIM Space Leak-Guard (`git ls-files`)** | Automated CI + Scoreboard | **0 files tracked** |

---

## 4. Offline Reproducibility Quickstart (Airplane Mode)

```bash
# 1. Sync locked Python & Node environments (once while online)
uv sync
(cd frontend/internal && npm ci)
(cd frontend/passenger && npm ci)

# 2. Verify all contracts, SHA-256 hashes, offline mode, and AIM Space firewall
./tests/smoke_test.sh
(cd frontend/internal && npm test)
(cd frontend/passenger && npm test)

# 3. Boot complete two-zone demo offline (disconnect Wi-Fi / airplane mode!)
OFFLINE_DEMO_MODE=true LIVE_CONDITIONS_DISABLE_NETWORK=true BRIDGE_SERVICE_TOKEN=change-me-local-dev \
  uv run uvicorn backend.internal_api.main:app --host 127.0.0.1 --port 8001

BRIDGE_TARGET_URL=http://127.0.0.1:8001/api/internal/telemetry/aggregate BRIDGE_SERVICE_TOKEN=change-me-local-dev \
  uv run uvicorn backend.public_api.main:app --host 127.0.0.1 --port 8002

(cd frontend/internal && npm run dev -- --port 5173 --strictPort)
(cd frontend/passenger && npm run dev -- --port 5174 --strictPort)
```

- **App 1 (Staff Ops Console):** `http://127.0.0.1:5173/` (keyboard shortcuts `1`–`5`, `Esc`).
- **App 2 (Passenger PWA):** `http://127.0.0.1:5174/`.
- *(Optional online refresh of recent Sentinel-3 + Landsat 9 scenes: `uv run python -m pipeline.daily_refresh`.)*

---

## 5. Complete Data Licensing, Attribution & Legal Appendix

### 5.1 Tier 1 — Open Startup Core (Committed Offline Bundle — Safe for Open/Commercial Reuse)

| Dataset / Feed | Provider / Source | License / Terms | Mandatory Attribution |
| :--- | :--- | :--- | :--- |
| **Landsat 9 C2 L2SP (`ST_B10`, `QA_PIXEL`)** | U.S. Geological Survey (USGS) / NASA (via Planetary Computer STAC COGs) | USGS Public Domain | *"Landsat 9 Collection 2 Level-2 Science Products courtesy of the U.S. Geological Survey."* |
| **Sentinel-3A/3B SLSTR L2 LST (`1 km`)** | European Union / Copernicus / ESA (via Planetary Computer STAC) | Copernicus Free & Open | *"Contains modified Copernicus Sentinel data (2024–2026), processed by ORTE."* |
| **Sentinel-2 L2A (`B04`, `B08`, `B11`, `SCL`)** | European Union / Copernicus / ESA | Copernicus Free & Open | *"Contains modified Copernicus Sentinel-2 data (2024–2025)."* |
| **Copernicus DEM GLO-30** | European Union / Copernicus / ESA | Copernicus Free & Open | *"© DLR e.V. 2010–2014 and © Airbus Defence and Space GmbH 2014–2018 provided under COPERNICUS by the European Union and ESA."* |
| **Copernicus EGMS InSAR (Context)** | European Ground Motion Service (CLMS) | Copernicus Free & Open | *"Copernicus European Ground Motion Service (EGMS) © European Union."* |
| **ERA5-Land & Current Weather** | ECMWF / Copernicus C3S / Open-Meteo | `CC BY 4.0` | *"Weather data by Open-Meteo.com (CC BY 4.0) and Copernicus ERA5-Land."* |
| **Seismic Events (`FDSN` native `M_L`)** | EMSC-CSEM (Euro-Mediterranean Seismological Centre) | `CC BY 4.0` | *"Seismic catalog courtesy of EMSC-CSEM (CC BY 4.0)."* |
| **CFR Călători 2025–2026 XML Timetables** | `data.gov.ro` CKAN API / SNTFC CFR Călători S.A. | `OGL-ROU-1.0` | *"Mers tren SNTFC CFR Călători S.A. 2025–2026 via data.gov.ro (OGL-ROU-1.0)."* |
| **Railway Network & Optional Basemap** | OpenStreetMap Contributors | `ODbL 1.0` | *"Track geometry & optional basemap © OpenStreetMap contributors (ODbL)."* |
| **Romania ADM0 National Border** | geoBoundaries (`ROU ADM0`) | `CC BY 3.0` | *"Romania administrative boundary via geoBoundaries (CC BY 3.0)."* |

### 5.2 Tier 2 — AIM Space Educational Firewall (STRICTLY LOCAL-ONLY, NON-COMMERCIAL)

- **Repository Attestation:** **0** files from `AIM-Space_EO_Data_*.zip` (including `00_Starter` SPOT 7 / Parcul Grozăvești 661 tree crowns, `01_KOMPSAT-3A`, `02_Pleiades-Neo`, `05_KOMPSAT-2` Sighișoara) or any derived clips, tiles, GeoJSONs, or ML weights are committed in `GeoFetchCluj/ORTE` (enforced by `.gitignore`, `test_ci_aim_space_educational_firewall_leak_guard`, and GitHub Actions CI).
- **Mandatory Local Credit Overlay (Section 13):** Whenever local-only VHR previews generated by `pipeline/eo_vhr_local.py` are displayed in the ROSPIN educational showcase, render:
  - *"Data © AIM Space, provided for educational use in the ROSPIN Satellite Data Processing Masterclass 2026"* + exact sensor credit (`© KARI / CONTEC` for KOMPSAT-3A/2; `© Airbus DS 2023/2021` for Pleiades Neo / SPOT 7).
- **HARD PURGE DEADLINE: 31 JANUARY 2027** — All local copies and derived artifacts inside `data/aim_space_private/` MUST be permanently deleted on or before **31 January 2027**.

### 5.3 Regulatory & Safety Compliance Baseline
- **Railway Safety (EU Regulation 402/2013 — CSM-RA):** ORTE is strictly a decision-support **inspection priority** and **hypothetical scenario** platform. It NEVER outputs certified safe speeds, speed restriction orders, or dispatch commands. UI & documentation explicitly note that CFR's `>= 50 °C` heat measure (June 24, 2025) is not an absolute physical buckling threshold, citing the **AGIFER investigation at Sîrca–Podu Iloaiei (June 29, 2022)** where track buckling occurred at **`46 °C`** following recent track works.
- **Privacy & Cybersecurity:** Designed for **GDPR** (Arts. 4–7, 13, 17, 25, 32, 35 DPIA), **ANSPDCP Decision 174/2018 Art. 1(1)(g)**, **Romanian Law 506/2004**, and **NIS2** (**OUG 155/2024** & **Law 124/2025**).
- **Authorized Feeds Only (Zero CAPTCHA Bypass):** Static timetables come strictly from official `data.gov.ro` (`OGL-ROU-1.0`). Live Infofer polling never bypasses reCAPTCHA/Turnstile (`D-26`) and requires explicit authorization (`INFOFER_SCRAPING_AUTHORIZED=true`).

---

## 6. Team Contributions

| Station | Owner | Core Deliverables |
| :--- | :--- | :--- |
| **P1** | `P1_Vlad` | System Architect, Lead Integrator, Frozen Contracts (`D-01`–`D-76`), CI & AIM Space Firewall, 2-Layer MLP Neural Thermal Sharpening (`D-52`/`D-54`/`D-62`), 12,126 km Interactive National Rail Layer (`D-56`), Physical Temperature Palette (`D-73`), Gate 4 Freeze & Submission Package |
| **P2** | `P2_David` | Open EO Pipelines (`M300`, `M800`, `M500` — `592.2 km`), Landsat 9 `ST_B10`/`QA_PIXEL`, Sentinel-3 Backdrop, Audited UIC 60 `railtemp` Physics, 5-Layer Multi-Hazard ETL, 100 m vs. 250 m Buffer Sensitivity (`0.523 °C`), Daily Automated EO Puller (`pipeline/daily_refresh.py`), 1,870-Station All-Romania OSM Index (`D-77`), Local AIM Space VHR Sandbox |
| **P3** | `P3_Radu` | Zone 1 FastAPI (`:8001`), JWT RBAC & Audit Log, Official CFR XML ETL (`1,230` National Fleet + `IRN 473`/`IR 1581`/`IR 1661`), A* T-Junction Rail-Graph Snapping (`0.000 km` median, `D-80`), What-If & Single-Track DES Simulators, Calibrated Multi-Hazard Risk Engine, Deterministic Jury Scoreboard, Live Conditions & 589-Segment Live Rail Stress API |
| **P4** | `P4_Gurita` | Zone 1 Staff Ops Console (`frontend/internal/` — React + TypeScript + MapLibre GL JS): Multi-Scale Zoom Map, 5 Story Presets, Live National Train Layer & Modern Circular Badges (`D-76a`/`D-76c`), Along-Track Profile Chart, 15 km Lookahead & Printable Inspection Brief (`D-76b`), Sharpening & Rail Stress UI, DES Visualizer, Jury Scoreboard (`221` Vitest tests) |
| **P5** | `P5_Cici` | Zone 2 Isolated Public API (`:8002`), Schedule-First 3-Train Lookup, Authorized Infofer Worker, RAM-Only GDPR GPS Aggregator (`60 s` window, `120 s` expiry), One-Way Anonymized Bridge Client, Synthetic Demo Replay |
| **P6** | `P6_Maria` | Zone 2 Mobile-First Passenger PWA (`frontend/passenger/` — React + TypeScript + MapLibre GL JS): 3-Corridor Train Switcher, Swiss-Rail Timetable, Explicit GDPR Consent Modal, Sticky `Stop Sharing` Bar & `120 s` Countdown, Demo Replay & QR Onboarding (`10` Vitest tests) |
