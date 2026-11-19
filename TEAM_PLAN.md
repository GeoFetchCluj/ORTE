# TEAM_PLAN.md — Acceptance Gates, AIM Space Downloads, Demo Script & Jury Scoreboard

---

## 1. Weekly Acceptance Gates (Gates 1–5)

No station moves past a gate until `P1` verifies every pass/fail criterion on `main`.

| Gate | Target Date | Mandatory Pass Criteria | Fail Action |
| :--- | :--- | :--- | :--- |
| **Gate 1 — First Real Segment** | **Nov 20, 2026** | At least **1 real `Brazi–Buftea` segment** renders on MapLibre (`frontend/internal`) with real USGS Landsat 9 `ST_B10` LST (`°C`), UTC acquisition timestamp, Landsat scene ID, valid pixel coverage `%`, and linked official `IRN 473` schedule from `data.gov.ro` XML. | Halt secondary layers; `P2` + `P3` + `P4` pair until segment renders live from Parquet. |
| **Gate 2 — Scientific Honesty & RBAC** | **Nov 25, 2026** | Adjacent `Brazi–Buftea` segments sharing a 100 m native pixel visibly display their `shared_pixel_group` warning; segments with `< 50.0%` coverage render **GRAY (`Insufficient Data`)**; `internal_api` returns HTTP `401` (unauthenticated) and `403` (wrong role, e.g. `viewer` attempting `analyst`/`admin` route). | Block frontend polish; `P3` fixes RBAC middleware & `P2`/`P4` fix shared-pixel metadata. |
| **Gate 3 — Simulators, Masking & GDPR Expiry** | **Dec 2, 2026** | All 4 station acceptance tests pass (un-xfailed) in `uv run pytest -v`: (1) L9 scaling + `QA_PIXEL` cloud mask, (2) What-If `10 km` `100 -> 60 km/h` adds exactly **`+4.0 min`**, (3) RBAC `401`/`403`, and (4) in-memory GPS expires strictly after **`120 s`** (reverting to Infofer/Schedule) and flags discordant 2-user pairs. | Trigger **Day-10 Stop-Loss Rule** (freeze optional layers/VHR extras until Gate 3 is 100% green). |
| **Gate 4 — Feature Freeze (100% Offline)** | **Dec 7, 2026** | With Wi-Fi turned **OFF**, both apps (`:8001` & `:8002`) boot cleanly from committed `data/processed/`, demonstrating: **1 valid clear scene** + **1 cloud-occluded GRAY scene**, unmistakable 3-way provenance separation (`OBSERVED` / `MODELED` / `HYPOTHETICAL`), working Demo Replay, and **0** tracked AIM Space files in CI. | Freeze all new features immediately; bugfix-only branch until offline boot is flawless. |
| **Gate 5 — Timed 5-Min Rehearsal** | **Dec 10–11, 2026** | 3 consecutive timed rehearsals of the **3-minute live demo + 2-minute science/business pitch** finish under **4 min 50 s** with smooth handoffs, verified QR code scan on mobile, and clean Section 13 credits on any local VHR frame. | Trim slides/clicks; never cut scientific honesty disclaimers. |

---

## 2. AIM Space Download Matrix (Save 100+ GB Disk & Stay Compliant)

> **CRITICAL:** Download ALL AIM Space packs strictly into `data/aim_space_private/` (gitignored & CI-blocked). Never extract into `data/raw/` or `data/processed/`. **Hard deletion deadline: 31 January 2027.**

| Pack / Archive | Status | Contents & Role in Local VHR Showcase | Storage Guidance |
| :--- | :--- | :--- | :--- |
| **`00_Starter.zip`** | **PULL FIRST** | Contains **SPOT 7 (1.5 m)** imagery AND **Parcul Grozăvești** (661 digitized tree crowns vector layer) for canopy/encroachment showcase. | Small & high-value; required for vegetation-corridor demonstration. |
| **`02_Pleiades-Neo` (selected tiles)** | **PULL FIRST (SKIP `SNAP_mosaic`)** | **0.30 m** VHR optical imagery showing individual track beds, sleepers, switches, and adjacent vegetation encroachment. | **SKIP `SNAP_mosaic`** archives to save tens of GB of redundant raster volume. |
| **`01_KOMPSAT-3A` (`2019-07-07` & `2022-06-22`)** | **PULL 1–2 GRADE-A PACKS ONLY** | **0.55 m pan / 2.2 m MS** multi-temporal comparison packs. | Pull ONLY the 1–2 Grade-A cloud-free dates (`2019-07-07`, `2022-06-22`); skip lower-grade dates to save >60 GB. |
| **`05_KOMPSAT-2` (Sighișoara)** | **PULL OPTIONAL** | **1 m pan / 4 m MS** historical 2011 reference over Sighișoara rail corridor. | Compact; useful as historical contrast if disk permits. |
| **All other bulk/mosaic/redundant archives** | **SKIP** | Redundant cloud-covered dates and pre-built massive SNAP mosaics. | Saves **100+ GB** disk space and speeds up local preprocessing. |
| **USGS Landsat 9 C2 L2SP** | **PULL INDEPENDENTLY FROM USGS** | Public-domain 100 m native (`ST_B10`) scenes over M300 (`Brazi–Buftea`). | Safe for **Tier 1 Open Startup Core** (store raw in `data/raw/`, processed Parquet in `data/processed/`). |

---

## 3. Demo Day Script — 3-Minute Live Demo + 2-Minute Science/Business Pitch

Total budget: **5 minutes 00 seconds** (target rehearsal time: **4 min 45 s**). Runs **100% offline** (with local-only VHR tab optionally pre-loaded on the presenter's laptop).

### Part A — Live Product Demo (Minutes 0:00 – 3:00)

- **Minute 1 (`0:00 – 1:00`) — Internal Platform: Corridor M300, `IRN 473` & Honest Thermal Screening**
  - Open Internal Dashboard (`:8001`): show national 1 km Sentinel-3 SLSTR thermal backdrop, zoom straight into **Corridor M300 (`Brazi–Buftea`)** and select train **`IRN 473`** (official `data.gov.ro` CFR XML `OGL-ROU-1.0`).
  - Point out **Train Circulation Date** vs **Archived Satellite Scene Date**, and **OSM geometric distance** vs **Official CFR km**.
  - Click a clear Landsat 9 segment (`100 m` native resolution on `30 m` grid): show `OBSERVED` LST, UTC timestamp, scene ID, and valid coverage `%`.
  - Toggle the cloud-occluded scene: show segments `< 50.0%` turning **GRAY (`Insufficient Data`)** — zero fabricated numbers — and highlight the **`shared_pixel_group`** warning explaining why two adjacent segments share the same 100 m pixel (and why rail heads are only `0.14%` of pixel area).

- **Minute 2 (`1:00 – 2:00`) — `railtemp` Physics, What-If `+4.0 min`, Single-Track DES & Optional Local VHR**
  - Switch to the `MODELED` tab: show Piloto et al. `railtemp` **full-sun vs. shade** rail temperature estimates and move the **`T_n` neutral temperature slider** on the idealized axial thermal stress calculator. State clearly: *this guides inspection prioritization, not automated safety commands* (citing AGIFER Sîrca–Podu Iloaiei 46°C buckling & EU Reg. 402/2013).
  - Switch to `HYPOTHETICAL` What-If Simulator: apply a hypothetical `60 km/h` cap over `10 km` (baseline `100 km/h`) -> instant **`+4.0 min`** travel-time delta.
  - Trigger the **Schematic 3-Station / 1-Crossing-Loop / 2-Opposing-Train DES** simulator -> show how a minor thermal delay cascades on single track (7,600 km of Romania's 10,615 km network per DRR 2026).
  - Briefly toggle independent multi-hazard layers (EGMS InSAR Predeal–Timișu de Sus May 28, 2025 case study, ERA5 precip, EMSC seismic — never averaged) and (optionally, locally) swipe the **0.30 m Pleiades Neo / SPOT 7** VHR showcase with visible **Section 13 AIM Space educational credits**.

- **Minute 3 (`2:00 – 3:00`) — Isolated Public Passenger PWA, Infofer/GPS Hybrid & GDPR Privacy**
  - Display the **QR Code** for App 2 (`frontend/passenger` on `:8002`, zero DB link to Zone 1).
  - Show **Schedule-First Lookup** working at `0` GPS users + cached authorized server-side Infofer snapshot (`INFOFER_OPERATOR_GPS` vs `INFOFER_IRIS_APPROX`).
  - Click **Synthetic Demo Replay** (or volunteer foreground GPS with explicit GDPR consent screen): show state progression (`NONE` -> `LOW_SINGLE` -> `HIGH_CONCORDANT`) pushing **only** anonymized `AggregatedTrainTelemetry` across the one-way bridge to App 1, then demonstrate the **120 s staleness expiry** cleanly reverting to Infofer/Schedule with zero raw coordinates ever touching disk or logs.

### Part B — Science, Validation & Enterprise Roadmap Pitch (Minutes 3:00 – 5:00)

- **Minute 4 (`3:00 – 4:00`) — Jury Scoreboard & Ground-Truth Validation**
  - Open the **Jury Scoreboard** tab: present real measured numbers (corridor km processed, `%` valid pixels `>= 50%`, observation age, shared-pixel segment count, 100 m vs. 250 m buffer sensitivity, simulated delay minutes & conflicts, and volunteer PWA battery drain `%/hr`).
  - Highlight Romanian railway reality: CFR's June 24, 2025 `>= 50°C` heat measures, AGIFER's June 29, 2022 `46°C` post-maintenance buckling report, and May 28, 2025 Predeal–Timișu de Sus landslide context.

- **Minute 5 (`4:00 – 5:00`) — Enterprise Startup Architecture & Clean Legal Roadmap**
  - Emphasize the **Open Startup Core (Tier 1)** vs **AIM Space Educational Firewall (Tier 2, purged Jan 31, 2027)**: our deployable B2B/B2G enterprise core uses 100% open/commercial-safe EO + `OGL-ROU-1.0` CFR data + NIS2/GDPR-compliant two-zone architecture.
  - Roadmap: pilot inspection-prioritization workflow with infrastructure managers (CFR SA / regional operators), integrate on-track rail-temperature IoT probes for `railtemp` calibration, pursue EU Reg. 402/2013 safety assessment before any operational advisory tie-in, and explore European space-tech startup programs (strictly without claiming unverified local ESA BIC affiliation).

---

## 4. Jury Scoreboard Metrics Table

All metrics below are computed deterministically from `data/processed/` and served via `GET /api/internal/scoreboard` (`JuryScoreboardMetrics` in `contracts/schemas.py`).

| Metric Key | Description | Target / Honest Reporting Rule |
| :--- | :--- | :--- |
| `corridor_km_processed` | Total M300 corridor kilometers segmented & indexed | Full M300 corridor + focused Brazi–Buftea & Predeal–Timișu de Sus stats |
| `valid_segments_pct` | `%` of segments with `valid_coverage_pct >= 50.0` (clear vs. cloudy scene) | Report both clear scene `%` and cloud-occluded scene `%` (showing GRAY honesty) |
| `obs_age_hours_p50` / `obs_age_hours_p95` | Median & P95 observation age distribution of archived satellite scenes | Explicitly distinguish archive age from live operational telemetry |
| `shared_pixel_segments_count` | Count of segments sharing a 100 m native Landsat 9 pixel with a neighbor | Proves spatial-resolution honesty (no pseudo-30 m claims) |
| `buffer_sensitivity_delta_c` | Mean absolute LST delta (`°C`) between **100 m** vs. **250 m** corridor buffer | Quantifies urban/vegetation mixing sensitivity around the track |
| `simulated_delay_minutes_total` | Total hypothetical delay minutes evaluated across What-If scenarios | Tagged `HYPOTHETICAL` (includes `+4.0 min` canonical 10 km benchmark) |
| `des_conflicts_count` | Number of single-track crossing conflicts simulated in schematic DES | Labeled `SCHEMATIC_SINGLE_TRACK_3STATIONS` |
| `gps_synthetic_coverage_pct` | Corridor segment coverage achieved during Synthetic Demo Replay | Clearly tagged `DEMO_REPLAY` |
| `gps_volunteer_coverage_pct` | Corridor coverage achieved during live volunteer PWA test | Reported honestly even if modest (`0%` works via Schedule + Infofer) |
| `pwa_battery_drain_pct_per_hr` | Measured foreground PWA battery consumption (`%/hr`) on test phones | Measured empirically during Week 3 test walks/rides |
