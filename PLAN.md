# PLAN.md — Execution Plan & Station Task Tracker

## Current State

- **Date:** 2026-11-25
- **Milestone:** **WEEKS 1 & 2 (ACCEPTANCE GATES 1, 2 & 3 + DAY-10 STOP-LOSS CHECK) 100% CLOSED — 7 DAYS AHEAD OF SCHEDULE! + WEEK 3 JURY SCOREBOARD ALREADY LIVE!** 17 PRs (`PR #1`–`PR #17`) audited & merged onto `main`. All 5 core corridor Parquet artifacts are `REAL_PROCESSED` and SHA-256 verified in `data/processed/manifest.json` (`segments_m300`, `thermal_obs_m300`, `s3_romania_backdrop`, `irn473_schedule`, `hazards_m300`). Full automated test suite: **29/29 Python CI (`0 xfail`, incl. E2E Zone 2 → Zone 1 bridge & GDPR test) + 49/49 Internal Ops Console Vitest + 7/7 Passenger PWA Vitest = 85/85 passing**.
- **Next Gate:** **Gate 4 — Feature Freeze (Target: 2026-12-07)** — Remaining deliverables: `[P2]` 100 m vs. 250 m buffer sensitivity analysis (`buffer_sensitivity_100m_vs_250m_delta_c`), `[P6]` + `[P5]` 2+ phone volunteer battery drain (`%/hr`) & coverage handoff to `[P3]` (`scoreboard_inputs.json`), optional `[P4]` DES chart UX polish + projector rehearsal, and `[P1]` airplane-mode Gate 4 verification + optional independent Claude Opus 5.5 security/GDPR sign-off.
- **Demo Day:** 2026-12-12 (Submission: 2026-12-11 | Feature Freeze / Gate 4: 2026-12-07)
- **P2 Progress (2026-11-25):** Week 2 Gate 3 complete on `feat/p2-hazards-vhr`: applied all 3 non-blocking `D-35` Opus cleanups (`pipeline/rail_physics.py`, `pipeline/eo_open.py`), built independent 5-layer multi-hazard ETL (`pipeline/hazards.py` -> `data/processed/hazards_m300.parquet`, `830` `HazardObservation` rows: ERA5-Land May 2025 `116.4 mm` storm & Feb 2025 `-18.1°C` frost, Sentinel-2 L2A `166/166` SCL-masked NDVI + Copernicus DEM GLO-30 slopes, live EMSC `M 4.3 M_L` Vrancea seismic, and honest `INSUFFICIENT` EGMS InSAR fallback with ready L2b/L3 CSV parser & May 28, 2025 Predeal–Timișu de Sus post-event monitoring notes; verified live through P3 `/segments/{id}/risk` with `source=PROCESSED_PARQUET` and 0 `UNCLASSIFIED`), and implemented local-only AIM Space VHR firewall (`pipeline/eo_vhr_local.py`, Section 13 credits, `2027-01-31` purge deadline, zero AIM Space files committed). Handed off `hazards_m300.parquet` `sha256` (`62995da2…f33`) to `P1` for `manifest.json`. Next `[P2]`: Gate 4 100 m vs. 250 m corridor buffer sensitivity analysis.
- **P3 Progress (2026-11-22):** Server-side JWT RBAC + JSON audit log, guarded `GET /api/internal/rail-segments` (166 real M300 segments) and `POST /api/internal/simulations/what-if` (`+4.0 min`, `HYPOTHETICAL`) merged to `main` (`PR #3`, both tests promoted to strict CI). Real `IRN 473` timetable (IR-N Lőkösháza -> București Nord, 74 timing points, Brazi pass 10:06 / Buftea 10:23) ETL'd from the official `data.gov.ro` SNTFC 2025-2026 XML (`OGL-ROU-1.0`) into `data/processed/irn473_schedule.parquet` + guarded `GET /api/internal/trains/{train_number}` (D-26/D-27; Infofer pages are CAPTCHA-gated, so not scraped) merged (`PR #4`). Guarded `GET /api/internal/heatmap` now serves all 332 Landsat 9 observations (2 DAY scenes, GRAY `< 50%` rows LST-free, Brazi–Buftea 35/35 clear vs 18/35 cloudy valid), `rail-segments` carries WGS84 `geometry_geojson` for all 166 segments (D-25/D-30), and `/trains` exposes `stop_type` + day offsets (D-28) — all `[P3]` Gate 1 map-data items complete for `[P4]`. Next `[P3]`: one-way telemetry bridge, then single-track DES (Gate 3).
- **P3 Gate 3 Progress (2026-11-25, `feat/p3-bridge-des`):** Three things are on this branch. (1) The service-token one-way bridge `POST /api/internal/telemetry/aggregate`: constant-time `X-Bridge-Service-Token`, fail-closed `401`, strict `AggregatedTrainTelemetry` with a `422` that never echoes values, latest record per trip in RAM with 120 s expiry, `LOW_SINGLE` suppressed. It is now wired into `/trains/{n}` `latest_telemetry` and matches P5's `feat/p5-gate3-bridge` client. (2) The event-driven schematic single-track DES `POST /api/internal/simulations/des` (analyst | admin, `SCHEMATIC_SINGLE_TRACK_3STATIONS`, `HYPOTHETICAL`; D-37). (3) `GET /api/internal/ground-motion` and `GET /api/internal/segments/{id}/risk` (viewer+): independent layers, never averaged, with per-layer ACTIVE / MISSING_OBSERVATION status plus `at_least_2_signals_active` / `has_missing_observation` for `[P4]`. They read `hazards_m300.parquet` and fall back to `contracts/fixtures/hazards_demo.json` until `[P2]` lands it (D-38).
- **P3 Week 3 Progress (2026-11-25, `feat/p3-scoreboard`):** `GET /api/internal/scoreboard` (viewer+) serves every `JuryScoreboardMetrics` KPI plus per-KPI `kpi_status` / `kpi_sources` / `methodology` / `pending_inputs` (D-39). Measured values: 166.374 km, 80.72 % clear vs 31.93 % cloudy valid segments, 139 shared-pixel segments, P50 / P95 archive age (the 9 July 2024 scene dominates the valid observations). Hypothetical values: a 28.0 min / 2-conflict canonical simulator suite. Station-reported: 3.01 % synthetic replay coverage. The manifest sha256 check and the AIM Space git check both pass. Still `PENDING_INPUT` (served as placeholders): `[P2]` buffer sensitivity, `[P6]` volunteer coverage and battery drain.
- **P4 Progress (2026-11-25):** `frontend/internal/` redesigned into a 100vh spatial-first ops console (light projector theme, 52 px command bar, collapsible 420 px inspector with `Inspect` · `Simulate` · `Hazards` · `IRN 473` tabs, keyboard story presets `1` Brazi–Buftea heatwave / `2` cloud-occluded GRAY honesty / `3` Predeal–Timișu landslide). Gate 3 UI is wired to P3's merged routes: What-If (`+4.0 min` live, viewer `403` surfaced), DES space-time diagram (live P3 result; offline preview = exact TS port pinned by a 60-case parity snapshot), `T_n` 15–35 °C slider (`−2.415 MPa/°C`, D-35) with AGIFER 46 °C / CFR 50 °C markers, and independent hazard layers + `At least 2 signals active` / `Missing observation` filters driven by P3 `/risk` signals (DEMO_FIXTURE data until P2 ships `hazards_m300.parquet`). `40/40` Vitest; verified at 1440×900 and 1280×720, live and offline (D-39).
- **P4 Gate 4 Progress (2026-11-25, `feat/p4-scoreboard`):** Jury Scoreboard view (story preset / key `4`, `?view=scoreboard`) covering all 14 `JuryScoreboardMetrics` KPIs with provenance tags, numbered methodology footnotes and per-KPI status (`Live · P3` / `Computed locally` / `Pending · owner`). Local values on real data: 166.4 km, 80.7 % clear / 31.9 % cloudy valid, 139 shared-pixel segments, 0 AIM Space files; obs age, buffer sensitivity, simulator totals, GPS coverage, battery drain and offline reproducibility stay Pending until P3/P2/P5/P6/P1 deliver. Live values are cross-checked against the browser recompute (D-40).
- **P5 Progress (2026-11-25):** Zone 2 serves consent, projected observations, and a five-step Brazi–Buftea Demo Replay. The bridge sends high-confidence aggregate DTOs, with replay forwarding opt-in (D-36). The offline-first Infofer worker includes manual Parquet capture and opt-in authorized HTTPS polling. P5 verified delivery with a mock receiver. Integration with the P3 receiver and P6 live `:8002` wiring remains part of Gate 3.
- **P6 Progress (2026-11-25, `feat/p6-ux-live-wiring`):** `frontend/passenger/` redesigned into a consumer mobile-first PWA (`390×844` edge-to-edge / `440px` centered desktop frame, 3-tab bottom nav `Live Map` · `Timetable` · `Demo & QR`, Hero Live Train Card with collapsible `Data Source & Privacy Details`, Swiss-rail vertical timetable with `PASS`/`+1d`/Brazi–Buftea highlight, bottom-sheet GDPR consent modal with 3 icon bullets & sticky red `Stop Sharing` bar) and wired live to Zone 2 Public API (`:8002`) using real committed 166-segment M300 IDs (`M300_SEG_001`..`M300_SEG_166`, `M300_SEG_116` Brazi, `M300_SEG_151` Buftea), server-minted ephemeral tokens (`extra="forbid"`), and 5-step Brazi–Buftea `HYPOTHETICAL` Demo Replay + `114 s -> 120 s` auto-expiry (D-44). `7/7` Vitest passing, verified live `:8002` at `390×844` and `1280×800`. Next `[P6]`: Week 3 foreground battery drain measurement (`%/hr`) on 2+ volunteer devices + volunteer GPS coverage handoff with `[P5]`.
- **Active Blockers:** None. All 6 stations (`P1`–`P6`) are unblocked against frozen contracts (`contracts/schemas.py`) and deterministic fixtures (`contracts/fixtures/`).

> ### Day-10 Stop-Loss Rule (2026-11-29 Checkpoint)
> If by **Day 10 (November 29, 2026)** the core M300 thermal map + ~1 km `Brazi–Buftea` segments + `railtemp` + `IRN 473` lookup are NOT working end-to-end with real processed Parquet artifacts, **immediately freeze all secondary features** (VHR swipe extras, secondary hazard layers, polish animations) and rally all stations around locking Gates 1–4 for the thermal + What-If + PWA core.

---

## Gate 0 — Day-0 Bootstrap (2026-11-19)

- [x] `[P1]` Initialize `GeoFetchCluj/ORTE` monorepo, `.gitignore`, `.env.example`, `pyproject.toml`, `uv.lock`, and GitHub Actions CI + AIM Space leak-guard.
- [x] `[P1]` Write full governance suite (`README.md`, `AGENTS.md` + `CLAUDE.md`/`GEMINI.md` symlinks, `WORKFLOW.md`, `DECISIONS.md`, `PLAN.md`, `TEAM_PLAN.md`, `HANDOFF.md`).
- [x] `[P1]` Freeze `contracts/schemas.py`, `contracts/internal_api.yaml`, `contracts/public_api.yaml`, and `contracts/fixtures/*.json`.
- [x] `[P1]` Create runnable skeletons for `pipeline/`, `backend/internal_api/`, `backend/simulator/`, `backend/public_api/`, and station frontend specs.
- [x] `[P1]` Verify Day-0 tests, ruff lint, and AIM Space leak-guard pass 100% green via `./tests/smoke_test.sh`.

---

## Week 1 (Nov 19 – Nov 25, 2026) — Vertical Slice & Gates 1–2

*Goal: Prove the end-to-end M300 Brazi–Buftea thermal + IRN 473 + RBAC + Passenger schedule-first spine.*

### Acceptance Gate 1 (Target: Nov 20)
- [x] `[P2]` Extract M300 centerline (`Brașov–Predeal–Ploiești–Brazi–Buftea–București Nord`) from OSM in `pipeline/rail_network.py` and generate ~1 km station-bounded segments in `EPSG:3844` (`data/processed/segments_m300.parquet`).
- [x] `[P2]` Download 2 independent USGS EarthExplorer Landsat 9 C2 L2SP scenes over Brazi–Buftea (1 clear summer scene + 1 partially cloud-occluded scene) into `data/raw/`.
- [x] `[P2]` Implement `pipeline/eo_open.py`: `QA_PIXEL` nearest-neighbor masking (bits 1, 2, 3, 4, 5, 7), `DN == 0 -> NaN`, `T[°C] = DN * 0.00341802 + 149.0 - 273.15`, `< 50.0%` coverage -> `lst_median_c = None`, `shared_pixel_group` computation, and DAY/NIGHT separation. Pass `test_p2_landsat_scale_and_cloud_mask`.
- [x] `[P3]` Download & ETL official `data.gov.ro` CKAN API CFR Călători 2025–2026 XML (`OGL-ROU-1.0`) for `IRN 473` into `data/processed/irn473_schedule.parquet` and expose `GET /api/internal/trains/{train_number}` & `GET /api/internal/rail-segments`.
- [x] `[P3]` Expose `GET /api/internal/heatmap` (serving real `data/processed/thermal_obs_m300.parquet`) and populate WGS84 `geometry_geojson` (`D-25`) on `GET /api/internal/rail-segments` + `stop_type`/day offsets (`D-28`) on `/trains/{train_number}`.
- [x] `[P4]` Bootstrap Vite + React + TypeScript + MapLibre GL JS app in `frontend/internal/` rendering M300 segments from `internal_api` (`:8001`), showing LST, UTC timestamp, scene ID, valid coverage %, and linked `IRN 473` schedule.

### Acceptance Gate 2 (Target: Nov 25)
- [x] `[P2]` Implement Piloto et al. `railtemp` full-sun vs. shade rail temperature model and idealized axial thermal stress (`T_n` parameter) in `pipeline/rail_physics.py`; verify equations with Claude Opus 5.5 audit.
- [x] `[P2]` Generate national 1 km Sentinel-3 SLSTR L2 LST thermal backdrop (`data/processed/s3_romania_backdrop.parquet`) and hand off `sha256` + metadata for `[P1]` to register in `data/processed/manifest.json`.
- [x] `[P3]` Implement server-side JWT RBAC (`viewer` / `analyst` / `admin`) + structured audit log in `backend/internal_api/main.py`; pass `test_p3_internal_rbac_blocks_unauthenticated_and_wrong_role`.
- [x] `[P4]` Add GRAY (`Insufficient Data`) styling for `< 50.0%` valid coverage, `shared_pixel_group` callout on adjacent segments, and explicit three-way `OBSERVED` / `MODELED` / `HYPOTHETICAL` badges + Train Date vs. Scene Date separation.
- [x] `[P5]` Bootstrap `backend/public_api/` schedule-first endpoints (`GET /api/public/trains`, `GET /api/public/trains/{train_number}`, `GET /api/public/trains/{train_number}/position`) working at 0 GPS users.
- [x] `[P6]` Bootstrap mobile-first PWA shell in `frontend/passenger/` (React + TypeScript + Vite + MapLibre GL JS) consuming `public_api` (`:8002`) / `contracts/fixtures/` for schedule-first `IRN 473` lookup at 0 GPS users.
- [x] `[P1]` Review Week 1 PRs, run Gate 1 & Gate 2 acceptance checks, and refresh `data/processed/manifest.json`.

---

## Week 2 (Nov 26 – Dec 2, 2026) — Simulators, Multi-Hazard, GPS Bridge & Gate 3

*Goal: Complete What-If & DES simulators, independent multi-hazard layers, Infofer/GPS hybrid + 120 s expiry, and Day-10 Stop-Loss verification.*

### Acceptance Gate 3 (Target: Dec 2)
- [x] `[P3]` Implement manual What-If speed cap travel-time delta simulator in `backend/simulator/what_if.py` (`POST /api/internal/simulations/what-if`); verify 10 km capped 100 -> 60 km/h adds `+4.0 min` and pass `test_p3_what_if_10km_100_to_60_adds_4_minutes`.
- [x] `[P3]` Implement schematic 3-station / 1-crossing-loop / 2-opposing-train single-track DES simulator in `backend/simulator/single_track_des.py` (`POST /api/internal/simulations/des`, labeled `SCHEMATIC_SINGLE_TRACK_3STATIONS` & `HYPOTHETICAL`); audit edge cases with Claude Opus 5.5.
- [x] `[P3]` Expose service-token protected one-way telemetry bridge `POST /api/internal/telemetry/aggregate` accepting strictly `AggregatedTrainTelemetry` (`extra="forbid"`).
- [x] `[P2]` Ingest independent multi-hazard layers into `data/processed/hazards_m300.parquet`: Copernicus EGMS InSAR (incl. Predeal–Timișu de Sus May 28, 2025 corridor case study), ERA5-Land/Open-Meteo precipitation & frost, CLMS SWI/FSC, DEM GLO-30 slope, Sentinel-2 L2A NDVI, and EMSC FDSN seismic events.
- [x] `[P2]` Build local-only AIM Space VHR showcase pipeline (`pipeline/eo_vhr_local.py`) reading strictly from `data/aim_space_private/` (`00_Starter` SPOT 7 + Parcul Grozăvești 661 crowns, `02_Pleiades-Neo`, Grade-A `KOMPSAT-3A`, `05_KOMPSAT-2` Sighișoara) and outputting only to `data/aim_space_private/derived/`.
- [x] `[P5]` Implement authorized server-side Infofer worker (`backend/public_api/infofer_worker.py`: offline-first `data/processed/infofer_snapshot.parquet` with manual capture and `SCHEDULE` fallback, `.env` gate `INFOFER_SCRAPING_AUTHORIZED`, `>= 60 s` interval and exponential backoff for an authorized non-CAPTCHA feed, with distinct `INFOFER_OPERATOR_GPS` and `INFOFER_IRIS_APPROX`).
- [x] `[P5]` Implement strictly in-memory passenger GPS consent and aggregation (`backend/public_api/gps_aggregator.py`: 60 s window, 120 s expiry, zero disk/log PII), the one-way bridge client, and the Synthetic Demo Replay endpoint. Pass `test_p5_gps_expires_after_120s_and_rejects_discordant_pair`.
- [x] `[P6]` Complete Passenger PWA UI in `frontend/passenger/`: QR onboarding, explicit GDPR consent screen, foreground Geolocation watch, live position/staleness/confidence badges (`SCHEDULE` / `INFOFER_*` / `GPS_AGGREGATED` / `DEMO_REPLAY`), and Demo Replay trigger.
- [x] `[P4]` Wire What-If speed cap panel (with `T_n` slider & CFR/AGIFER/EU Reg. 402/2013 disclaimers), DES single-track cascade visualizer, independent multi-hazard layer toggles (`"At least 2 signals active"` / `"Missing observation"`), and optional local VHR swipe panel with mandatory Section 13 credits. *(P4 UI complete in `feat/p4-ux-simulators`: DES runs a labelled local preview and Hazards use `DEMO_FIXTURE` rows until P3 `/simulations/des` and P2/P3 hazard routes land — both switch to live automatically. Optional VHR swipe deferred: needs P2 local `derived/` outputs.)*
- [x] `[P1]` Execute **Day-10 Stop-Loss Check (Nov 29)** and **Gate 3 Acceptance Verification (Dec 2)** — **PASSED 7 DAYS EARLY (2026-11-25, `D-45`)**: end-to-end Zone 2 `:8002` → Zone 1 `:8001` bridge & GDPR isolation locked in CI (`test_gate3_end_to_end_zone2_to_zone1_bridge_and_gdpr_isolation`), all 5 Parquet artifacts SHA-256 verified, **85/85 tests green** *(optional independent Claude Opus 5.5 second-eyes security/GDPR desk sign-off queued ahead of Gate 4)*.

---

## Week 3 (Dec 3 – Dec 11, 2026) — Scoreboard, Feature Freeze (Gate 4) & Pitch Rehearsal (Gate 5)

*Goal: Lock offline reproducibility by Dec 7, compute Jury Scoreboard KPIs, rehearse timed 5-minute Demo Day presentation, and submit cleanly on Dec 11.*

### Acceptance Gate 4 — Feature Freeze (Target: Dec 7)
- [ ] `[P2]` Run 100 m vs. 250 m corridor buffer sensitivity analysis and export final offline Parquet bundle + complete provenance hashes in `data/processed/manifest.json`.
- [x] `[P3]` Implement `GET /api/internal/scoreboard` returning all `JuryScoreboardMetrics` KPIs from pre-computed artifacts.
- [x] `[P4]` Build the **Jury Scoreboard** view in `frontend/internal/` displaying all KPIs clearly with methodology footnotes. *(P4 view complete in `feat/p4-scoreboard`: switches to live P3 values automatically; cross-checks browser recompute against `GET /api/internal/scoreboard`.)*
- [ ] `[P6]` Measure foreground PWA battery drain (`%/hr`) on 2+ volunteer devices and coordinate with `[P5]` to record synthetic vs. volunteer GPS coverage stats for the Scoreboard.
- [ ] `[P1]` **Gate 4 Feature Freeze Verification (Dec 7):** Disconnect network (airplane mode), boot both apps (`:8001` & `:8002`) from committed `data/processed/`, verify 1 clear scene + 1 cloud-occluded GRAY scene + 3-way provenance separation + zero AIM Space files in `git ls-files`.

### Acceptance Gate 5 — Demo Day Readiness & Submission (Dec 8 – Dec 11)
- [ ] `[ALL]` Freeze feature code; allow bugfixes, copy clarity, and rehearsal fixes only.
- [ ] `[P1]` Prepare final submission package, license/attribution appendix, and verify CI green on `main`.
- [ ] `[ALL]` Run 3 full timed rehearsals of the **3-minute live demo + 2-minute science/business pitch** (Target: <= 4 min 50 s with offline fallback tested).
- [ ] `[P1]` **Dec 11, 2026:** Final ROSPIN 2026 Masterclass submission.
- [ ] `[ALL]` **Dec 12, 2026:** Demo Day Live Presentation!
- [ ] `[P2]` **Post-Demo Compliance Reminder (<= Jan 31, 2027):** Permanently delete all local copies and derived outputs inside `data/aim_space_private/`.
