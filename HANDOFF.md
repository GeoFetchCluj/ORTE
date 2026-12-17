# HANDOFF.md — Agent Shift-Change & Station Continuity Log

> **Shift-Change Rule (see `WORKFLOW.md` & `AGENTS.md`):**
> Whenever an agent reaches **80–90% context or subscription quota**, STOP writing new code, run `uv run pytest -v`, fill out the template below, commit (`chore(p<N>): handoff state`), and push to your branch before handing over to the next agent.

---

## Latest Shift Handoff

### Cross-Lane Coordination Note (2026-12-17 — `P1` → `P3`/`P4`/`P5`, `D-89` Official 2026–2027 CFR Timetable Refresh)
- Following expiry of the 2025–2026 CFR timetable on `2026-12-12`, **`P1 (P1_Vlad)`** ran `backend/internal_api/cfr_xml_etl.py` against the newly published official **`data.gov.ro` `Mers tren - SNTFC 2026-2027`** XML (`OGL-ROU-1.0`, exported `2026-12-02`, valid **`2026-12-13` → `2027-12-11`**, `1,076` complete CFR Călători trains recovered cleanly before `data.gov.ro`'s temporary 10.25 MiB nginx proxy truncation — including all 3 flagship anchors `IRN 473`, `IR 1581`, `IR 1661`), regenerated `data/processed/{irn473_schedule,anchor_trains_schedule,romania_trains_fleet}.parquet`, updated SHA-256 hashes in `data/processed/manifest.json`, updated validity defaults in `backend/public_api/{main,train_catalog}.py`, `contracts/schemas.py`, `frontend/internal/src/{App.tsx,lib/trains.ts}`, and synced all Python + Vitest assertions (`418/418` green). Ongoing ownership remains with each station.

### Cross-Lane Coordination Note (2026-12-10 — `P1` → `P4`, Remove Navbar Role Switcher)
- Per explicit user UX feedback right before Demo Day, **`P1 (P1_Vlad)`** removed the exposed `Role` dropdown (`viewer` / `analyst` / `admin`) from the top bar of `frontend/internal/src/App.tsx` (and updated the slice anchor in `gate9_national_snapshot.test.ts`) so the console header stays clean and avoids giving judges the false impression that users can self-escalate roles in the UI. Backend `:8001` NIS2 RBAC remains 100% active (`getRole()` defaults to `custom` when `VITE_INTERNAL_API_TOKEN` is set, else `analyst`). Ongoing ownership of `frontend/internal/` remains with **`P4 (P4_Gurita)`**.

### Cross-Lane Coordination Note (2026-12-09 — `P1` → `P5` & `P6`, `D-87` Curved Train Routes + Map-First Hero Layout)
- Per explicit user visual feedback right after `PR #69/#70`, **`P1 (P1_Vlad)`** added `GET /api/public/trains/{train_number}/route` (`backend/public_api/{rail_graph.py,main.py}`, `tests/test_p5_public_live_radar.py`) so every Romanian train's teal route polyline follows the exact curved OSM rail-graph path used by `/api/public/live-radar` (zero pin-vs-route offset), removed the `10:15 Peak` button from App 2's consumer toolbar, moved the taller live `CorridorMap` (`Romania Radar` default) above `PositionStatusCard` as the app headline (`frontend/passenger/src/{App.tsx,components/CorridorMap.tsx,services/publicApi.ts,styles.css}`). Ongoing ownership remains with **`P5 (P5_Cici)`** and **`P6 (P6_Maria)`**.

### Zone 2 Live All-Romania Passenger Radar ("Infofer on Steroids") — `D-86` Split (2026-12-09, `P1` → `P5` & `P6`)
- **Contract Frozen on `main` (`D-86`):** `PublicLiveRadarTrain` & `PublicLiveRadarResponse` (`contracts/schemas.py`, `extra="forbid"`, zero PII, strict 3-way provenance + `<=120s` GDPR TTL), `GET /api/public/live-radar` & `GET /api/public/rail-network` (`contracts/public_api.yaml`), offline fixture `contracts/fixtures/public_live_radar_demo.json`, and CI guard `test_d86_public_live_radar_contract_and_provenance_invariants`.
- **Zero-Overlap Parallel Assignments:**
  1. **`P5 (P5_Cici)` (`feat/p5-d86-public-live-radar`):** Implement `backend/public_api/live_radar.py` + `GET /api/public/live-radar` (continuous curved-track positioning of all active trains in `romania_trains_fleet.parquet` snapped cleanly to public `romania_rail_network.geojson` + Zone 2 in-RAM `HIGH_CONCORDANT` GPS / Demo Replay overrides, `LOW_SINGLE` suppressed, ZERO imports from `backend.internal_api`!) and `GET /api/public/rail-network` (public OSM railway geometry strictly stripped of any EO/thermal properties). Add unit tests in `tests/test_p5_public_live_radar.py`.
  2. **`P6 (P6_Maria)` (`feat/p6-d86-romania-live-radar-ux`):** Upgrade App 2 (`frontend/passenger/`) `CorridorMap.tsx` + `App.tsx` with a 1-tap **`My Train | All RO Radar`** toggle, curved national railway backdrop (`/api/public/rail-network`), smooth gliding train pins (`#1D4ED8` `MODELED` Timetable, pulsing `#059669` `OBSERVED` Live GPS, pulsing `#7C3AED` `HYPOTHETICAL` Demo Replay), `Express | All` + `Now | 10:15 Peak` pills, tap-any-train mobile quick-card (`Track This Train`), and continuous live gliding between stops in `My Train` mode (no more frozen at Station 0!). Zero `localStorage`, zero Zone 1 refs, 100% offline fallback to `public_live_radar_demo.json`.

### Cross-Lane Coordination Note (2026-12-09 — `P1` → `P2`, `D-85` Physics-Informed Neural Thermal Sharpening Upgrade)
- Per explicit user request (`Option A`), **`P1 (P1_Vlad)`** upgraded `pipeline/thermal_sharpening.py` (18 coordinate-free open-EO features including July 9 09:02 UTC solar hillshade, `albedo`/`ndwi` 1 km anomalies, 300 m neighborhood context, `100,000` paired pixels, 3-seed `(128, 64, 32)` deep residual MLP ensemble, cached Planetary Computer SAS signing + 30 s GDAL HTTP timeouts) and regenerated `thermal_sharpening_{metrics.json,m300.parquet,m800.parquet,m500.parquet}` + updated their SHA-256 hashes in `data/processed/manifest.json`: 5-fold `10×10 km` Spatial Block CV RMSE dropped from **`1.384 °C` (`+51.38%`) → `1.142 °C` (`+59.85%`, `MAE = 0.850 °C`, `R² = 0.9760`, zero AIM Space)**. Ongoing ownership of `pipeline/` remains with **`P2 (P2_David)`**.

### Cross-Lane Coordination Note (2026-12-09 — `P1` → `P4`, `D-84` Simulator Reference Cap & Guide)
- Per explicit user request right after `PR #62`, **`P1 (P1_Vlad)`** upgraded `SimulateTab` (`frontend/internal/src/lib/simLink.ts`, `components/SimulateTab.tsx`, `App.tsx`, `styles.css`, `__tests__/gate12_enterprise_ux_linked_sim.test.ts`) with: (1) non-binding `HYPOTHETICAL` reference scenario cap suggestion (`AGIFER 46 °C` `−20 km/h` / `CFR ≥ 50 °C` `−30 km/h`, never auto-applied, EU Reg. `402/2013` compliant); (2) 4-pill side-by-side delay trade-off strip; (3) clear `"✓ Auto-updates live"` + responsive `Re-run` feedback pulse; and (4) `? How this works` 4-step plain-English guide popover. Ongoing ownership of `frontend/internal/` remains with **`P4 (P4_Gurita)`**.

### Cross-Lane Coordination Note (2026-12-09 — `P1` → `P2`, Daily EO Actions SAS Fix)
- Per explicit user request to make `.github/workflows/daily-refresh.yml` succeed & auto-push from GitHub Actions, **`P1 (P1_Vlad)`** added cached multi-endpoint Planetary Computer SAS signing (`sign_planetary_computer_href`: `/token/{account}/{container}` -> `/token/{collection}` -> `/sign?href=...`, plus `Ocp-Apim-Subscription-Key` & `User-Agent`) in `pipeline/s3_backdrop.py` and wired it into `pipeline/corridors_d46.py`. Ongoing ownership of `pipeline/` remains with **`P2 (P2_David)`**.

### Cross-Lane Coordination Note (2026-12-08 — `P1` → `P6`, `D-82`)
- Per explicit user request, **`P1 (P1_Vlad)`** enabled OpenStreetMap raster tiles by default in `frontend/passenger/src/components/CorridorMap.tsx` (`DEFAULT_USE_ONLINE_BASEMAP = true`, matching App 1 `D-66`) with automatic silent offline-canvas fallback on `offline` events / tile load errors (`14/14` Vitest + `vite build` green). Ongoing ownership of `frontend/passenger/` remains with **`P6 (P6_Maria)`**.

### Zone 2 All-Romania Passenger Train Search — `D-81` Split (2026-12-08, `P1` → `P5` & `P6`)
- **Contract Frozen on `main` (`D-81`, `PR #57`):** Added optional `lat`/`lon` on `TrainScheduleStop`, `PublicTrainSearchItem` & `PublicTrainSearchResponse` (`contracts/schemas.py`, `extra="forbid"`), `GET /api/public/trains/search` (`contracts/public_api.yaml`), fixture `contracts/fixtures/public_trains_search_demo.json`, and CI guard (`100/100` Python CI).
- **Zero-Overlap Parallel Assignments:**
  1. **`P5 (P5_Cici)` (`feat/p5-d81-public-train-search`):** Implement `GET /api/public/trains/search?q=&category=&limit=` and expand `/api/public/trains/{train_number}` + `/position` in `backend/public_api/` to read all 1,230 official CFR trains directly from read-only public `data/processed/romania_trains_fleet.parquet` (ZERO `backend.internal_api` imports; keep `GET /api/public/trains` default 3-train output unchanged!).
  2. **`P6 (P6_Maria)` (`feat/p6-d81-universal-train-search-ux`):** Redesign App 2 (`frontend/passenger/`) top selector with a sleek SBB/DB-style pill search bar + rank chips (`All|IC|IRN|IR|R`) + pinned flagship chips (`IRN 473`, `IR 1581`, `IR 1661`), draw full-Romania route polylines & stop pins for any of the 1,230 trains (using stop `lat`/`lon`), keep GPS crowdsourcing/Demo Replay cleanly scoped to `M300`/`M800`/`M500` (zero `422`s), keep recent searches strictly in React RAM (zero `localStorage`), and fix overlapping `Brașov`/`Predeal`/`Buftea` map labels.

### Cross-Lane Coordination Note (2026-12-08 — `P1` → `P3`, `D-79`)
- Per explicit user approval (`use 4%`), **`P1 (P1_Vlad)`** recorded the 2026-12-08 15-minute 3-phone foreground PWA battery drain measurement (`pwa_battery_drain_pct_per_hr = 4.0`, non-hotspot 2-phone mean across iPhone 17 Pro `0%` & iPhone 15 `2%`, with Samsung Galaxy A54 hotspot-ON `5%` = `20.00 %/hr` disclosed transparently in `source`) in `backend/internal_api/scoreboard_inputs.json` alongside the paired `pending_inputs` assertion update in P1-owned `tests/test_contracts_and_guards.py` (advancing the Jury Scoreboard to **13/14 live KPIs**). Ongoing ownership of `scoreboard_inputs.json` remains with **`P3 (P3_Radu)`**.

### Post-Freeze Demo Polish Wave — `D-76` Multi-Agent Split (2026-12-08, `P1` → `P2`, `P3`, `P4`)
- **Contract Frozen on `main` (`D-76`, `PR #47`):** `NationalTrainPosition` & `NationalTrainsResponse` (`contracts/schemas.py`), `GET /api/internal/national-trains` (`contracts/internal_api.yaml`), fixture `contracts/fixtures/national_trains_demo.json`, and CI guard `test_d76_national_trains_contract_and_provenance_invariants`. Zero changes to the 17 frozen archive SHA-256s in `data/processed/manifest.json` (`COMPLETE_OFFLINE_BUNDLE` stays 100% locked).
- **Zero-Overlap Parallel Assignments:**
  1. **`P2 (P2_David)` (`feat/p2-d76-romania-stations`):** Implement `pipeline/romania_stations.py` → `data/processed/romania_rail_stations.json` (OSM `railway=station|halt` across Romania, `ODbL 1.0`, normalized ASCII + diacritic name lookup, WGS84 `lat`/`lon`, snapped `corridor_id`/`segment_id` for `M300`/`M800`/`M500`, zero AIM Space).
  2. **`P3 (P3_Radu)` (`feat/p3-d76-national-trains`):** Implement `backend/internal_api/national_trains.py` + `GET /api/internal/national-trains` (viewer+, audit-logged, `?at_local=HH:MM&service_date=YYYY-MM-DD&corridor_id=ALL|M300|M800|M500`), extend `cfr_xml_etl.py` to build compact `data/processed/romania_trains_fleet.parquet` from all 1,256 official CFR 2025–2026 XML trains (`OGL-ROU-1.0`) once `romania_rail_stations.json` is present (falling back cleanly to `ANCHOR_CORRIDORS_ONLY` with the 3 committed anchor trains until then), merge live `telemetry_bridge` RAM overrides (`GPS_AGGREGATED` / `DEMO_REPLAY` with 120 s GDPR TTL, `LOW_SINGLE` suppressed), and add unit tests in `tests/test_p3_national_trains.py`.
  3. **`P4 Session 1 (P4_Gurita)` (`feat/p4-d76-live-trains-map`):** Poll `GET /api/internal/national-trains` every 5 s (live, fixture offline), render moving train pins across Macro (all Romania) & Micro (100 m corridors) with strict provenance styling (`MODELED · Timetable` slate-blue directional arrow, pulsing emerald `OBSERVED · Live GPS`, pulsing violet `HYPOTHETICAL · Demo Replay` + live 120 s TTL countdown), `Now` / `10:15 Peak` time-of-day scrubber, Top-Bar Live Bridge HUD, and click-to-follow train card.
  4. **`P4 Session 2 (P4_Gurita)` (`feat/p4-d76-profile-lookahead-brief`):** Build interactive along-track SVG Corridor Profile Chart (`M300`/`M800`/`M500`: 100 m LST + UIC 60 sun/shade rail °C + AGIFER 46 °C / CFR 50 °C lines + GRAY cloud gaps + live train km dot; click any km to select segment), "Next 15 km Ahead of Train" dispatcher lookahead strip with 1-click *"Simulate Cap Ahead"* button pre-filling `SimulateTab`, and 1-click printable *"Export Inspection Brief"* (provenance tags + scene dates + AGIFER/CFR/EU Reg. 402/2013 disclaimers).

---

### Previous Shift Handoff (Historical — Gate 3 Closure)

### Outgoing Agent & Station
- **Station:** `P1` — System Architect & Lead Integrator (`P1_Vlad`)
- **Model:** Gemini 4 Neon (Thinking: High)
- **Timestamp (Local):** 2026-11-25 22:35

### Branch & Last Commit
- **Branch:** `main`
- **Last Commit:** `feat(p1): close Gate 3 with E2E Zone 2->1 bridge CI test, manifest & handoff` (after squash-merging `PR #1`–`PR #17`)

### What Is Done
- **Gates 0, 1, 2, and 3 + Day-10 Stop-Loss Check are 100% CLOSED** across all 6 stations (`P1`–`P6`, `PR #1`–`PR #17`) — **7 days ahead of the Dec 2 Gate 3 target**.
- **All 5 real corridor Parquet bundles** are committed and SHA-256 verified in `data/processed/manifest.json`:
  1. `segments_m300.parquet` (166 M300 segments, 166.374 km `EPSG:3844`, WGS84 GeoJSON).
  2. `thermal_obs_m300.parquet` (332 rows: clear July 9 & cloudy July 25 Landsat 9 `100 m native / 30 m grid` + Opus-audited EN 13674-1 UIC 60 `railtemp` physics).
  3. `s3_romania_backdrop.parquet` (233,566 1 km Sentinel-3A SLSTR national cells).
  4. `irn473_schedule.parquet` (74 official `OGL-ROU-1.0` timing points, valid `2025-12-14`–`2026-12-12`).
  5. `hazards_m300.parquet` (830 independent `HazardObservation` rows across 5 physical layers — zero black-box averaging, honest `INSUFFICIENT` EGMS fallback).
- **Both apps redesigned to industry-standard UX/UI & live-wired:**
  - **App 1 (`frontend/internal` + `backend/internal_api` `:8001`):** High-contrast `100vh` ops console, 3 Story Presets (`1`/`2`/`3`), 4 tabs (`Inspect`/`Simulate`/`Hazards`/`IRN 473`), live What-If + DES simulators, independent multi-hazard screening, AND **Week 3 Jury Scoreboard** (key `4`, honoring P3's `PENDING_INPUT` flags).
  - **App 2 (`frontend/passenger` + `backend/public_api` `:8002`):** Consumer mobile-first PWA (`390×844` / `440px`), 3-tab nav (`Live Map`/`Timetable`/`Demo & QR`), Hero Live Train Card, Swiss-rail timetable, RAM-only GDPR consent + 120 s expiry + 5-step Brazi–Buftea Demo Replay + strict Zone 2 isolation.
- **Full automated verification green (`85/85` total tests):**
  - `./tests/smoke_test.sh`: `ruff` **0 errors**, `pytest` **29/29 PASSED (`0 xfail`)**, incl. `test_gate3_end_to_end_zone2_to_zone1_bridge_and_gdpr_isolation` & AIM Space leak-guard.
  - `frontend/internal`: **49/49 Vitest PASSED** + `vite build` 0 errors.
  - `frontend/passenger`: **7/7 Vitest PASSED** + `vite build` 0 errors.

### In Progress (Exact Files & Line State)
- **Cross-Lane Handoff Note (`AGENTS.md` Section 3 — 2026-12-04):** `P1 (P1_Vlad)` implemented standalone `pipeline/thermal_sharpening.py` + `data/processed/thermal_sharpening_{metrics.json,m300.parquet}` (`D-52`/`D-53`) on branch `feat/p1-thermal-sharpening` (zero overlap with any existing `P2` file) on Apple Silicon so `P2 (P2_David)` stays 100% focused on `D-46` Step 2B (`M800`/`M500`). Ongoing ownership of `pipeline/thermal_sharpening.py` returns to `P2` once merged.

### What Is Broken / Failing Tests
- **0 failing tests, 0 xfailed tests, 0 lint errors, 0 AIM Space leaks.**

### Next 3 Concrete Steps (with Owner)
1. **`P2 (P2_David)` (Week 3 Gate 4):** Run the **100 m vs. 250 m corridor buffer sensitivity analysis** (`buffer_sensitivity_100m_vs_250m_delta_c`) and hand off the verified delta to `P3` (`backend/internal_api/scoreboard_inputs.json`) + `P1`.
2. **`P6 (P6_Maria)` & `P5 (P5_Cici)` (Week 3 Gate 4):** Measure foreground PWA battery drain (`%/hr`) on 2+ volunteer phones and record volunteer GPS coverage % so `P3` can replace the last two `PENDING_INPUT` tiles in `scoreboard_inputs.json`.
3. **`P4 (P4_Gurita)` & `P1 (P1_Vlad)` (Gate 4 Feature Freeze Dec 7 -> Gate 5 Dec 8–11):** `P4` applies optional DES space-time chart readability polish (plain-English takeaway banner, `Passing siding` dotted reference line, non-overlapping labels) + projector pass; `P1` runs optional Claude Opus 5.5 independent Zone 1/2 security/GDPR desk sign-off, **Dec 7 airplane-mode Gate 4 verification**, and **Gate 5 timed 5-min pitch rehearsals** (`<= 4 min 50 s`) for **Dec 11 submission / Dec 12 Demo Day**.

### Cross-Lane Coordination Note (2026-12-06 — `P1` -> `P2` & `P4`, `D-73`)
- Per explicit user request after visual review of the Nov 22 Sentinel-3 winter pass, **`P1 (P1_Vlad)`** replaced stretched heatwave-red coloring on cool/winter scenes with a single physical temperature-anchored palette (`PHYSICAL_LST_STOPS`, `-15..+52 °C`) shared 1:1 across `pipeline/daily_refresh.py` (`s3_romania_recent.png`), `frontend/internal/src/lib/national.ts` (`buildNationalRamp`), and `frontend/internal/src/lib/thermal.ts` (`corridorLstRamp`) on branch `feat/p1-physical-temp-palette` (re-rendering `s3_romania_recent.png` in frost-blue/cyan; zero changes to frozen July 2024 archive).

### Cross-Lane Coordination Note (2026-12-06 — `P1` -> `P4`, `D-68`/`D-71`)
- Per `AGENTS.md` Section 3 & explicit user request, **`P1 (P1_Vlad)`** completed the small `D-68` National Sentinel-3 `9 Jul 2024 | Latest S3` snapshot switcher on `feat/p1-d68-national-s3-switcher` (`?snapshot=archive|recent`, adaptive `buildNationalRamp` matching `pipeline/daily_refresh.py`, live `ImageSource.updateImage`, `158/158` Vitest + `vite build` green). Ownership of `frontend/internal/` remains with **`P4 (P4_Gurita)`**.

### Cross-Lane Coordination Note (2026-12-06 — `P1` -> `P4`)
- Per `AGENTS.md` Section 3 & explicit user approval (ahead of tomorrow's Dec 7 Gate 4 Feature Freeze while `P4 (P4_Gurita)` has limited availability), **`P1 (P1_Vlad)`** completed the final Gate 4 `frontend/internal/` UI polish (`D-66`) on branch `feat/p1-internal-ui-polish`: wired `LiveConditionsCard` (`D-61`), unlocked all-corridor AI thermal sharpening (`M300`/`M800`/`M500`, `D-62`), added the offline-reproducible `romania_border.geojson` ADM0 outline, fixed out-of-bounds `<Info>` (`?`) popovers via viewport-clamped `position: fixed`, added a prominent live App 2 → App 1 telemetry banner in `RouteTab`, and enabled `Online basemap` by default with graceful offline error absorption (`126/126` Vitest + `vite build` green). Ownership of `frontend/internal/` returns to **`P4 (P4_Gurita)`** after PR merge.

### Cross-Lane Coordination Note (2026-12-05 — `P1` -> `P2`, `P3` & `P4`)
- Per `AGENTS.md` Section 3 & explicit user approval, **`P1 (P1_Vlad)`** locked the additive `D-61` `LiveConditionsResponse` contract (`GET /api/internal/live-conditions`) AND extended `pipeline/thermal_sharpening.py` (`D-62`) to run zero-shot July 9, 2024 100 m neural thermal sharpening inference across `M800` (`222/223`, `sha256: 2488cc97…8d32`) and `M500` (`200/200`, `sha256: 599aedf9…156a`) alongside `M300` (`159/166`, bit-for-bit unchanged) -> **`581/589` segments sharpened across all 3 corridors** passing all 17 P3 cross-checks live. Next: **`P3 (P3_Radu)`** implements `GET /api/internal/live-conditions`; **`P4 (P4_Gurita)`** wires the "Live Right Now" card + enables the AI sharpening card on `M800` & `M500`.

### Cross-Lane Coordination Note (2026-12-05 — `P3` -> `P1`, pending P1 approval in the PR)
- **`P3 (P3_Radu)`** re-ran `backend/internal_api/cfr_xml_etl.py` against P2's merged `segments_m800.parquet` / `segments_m500.parquet` (D-58), regenerating `data/processed/anchor_trains_schedule.parquet`: `IR 1581` -> `M800` and `IR 1661` -> `M500` are now `LINKED` (21 corridor stations each). Only `segment_id` and `segment_link_status` changed. The `anchor_trains_schedule` entry in the P1-owned `data/processed/manifest.json` received a **one-line `sha256` update** (`48965177…7f99` -> `730304fb…90c5`; no other field touched) because the pinned scoreboard test requires `offline_reproducible == True`. **P1: approve or redo that line when reviewing `feat/p3-anchor-relink`.**

### Cross-Lane Coordination Note (2026-12-05 — `P1` -> `P2` & `P4`)
- Per `AGENTS.md` Section 3 & explicit user approval, **`P1 (P1_Vlad)`** upgraded `pipeline/national_assets.py` -> `data/processed/s3_romania_backdrop.png` (de-striped via cloud-honest `cKDTree`, `sha256: b74907a9…25cd`) and `data/processed/romania_rail_network.geojson` (`3,318` ~4 km clickable thermal macro rail segments across `12,125.6 km` with `OBSERVED` 1 km Sentinel-3 LST, `15` GRAY `< 50%` cloud-masked segments, `nearest_hub`, and `deep_corridor_id="M300"`, `D-56`) on branch `feat/p1-national-rail-thermal`. Zero `P3` changes needed (`multiscale.py` serves it dynamically). Ownership of `pipeline/national_assets.py` returns to `P2 (P2_David)` after merge; **`P4 (P4_Gurita)`** wires heat-colored interactive national tracks (default) + optional S3 raster toggle (OFF by default).

### Cross-Lane Coordination Note (2026-12-04 — `P1` -> `P2`)
- Per `AGENTS.md` Section 3 & explicit user approval, **`P1 (P1_Vlad)`** built, trained, and validated the standalone `D-52` EO ML Thermal Sharpening pipeline (`pipeline/thermal_sharpening.py` -> `data/processed/thermal_sharpening_metrics.json` + `data/processed/thermal_sharpening_m300.parquet`) on separate branch **`feat/p1-thermal-sharpening`** so **`P2 (P2_David)`** stays 100% uninterrupted on `D-46` Step 2B (`M800` + `M500`) with zero file overlap. Ownership of `pipeline/thermal_sharpening.py` returns cleanly to `P2` after PR merge.

### Gate 4 Passenger Field Test (2026-12-05, P5 to P6 and P3)

- Both measured Scoreboard inputs remain `PENDING_INPUT`. Volunteer phones are pending, and no field readings are available yet. Automated GPS requests are verification data.
- **P6 (P6_Maria)** opens the passenger PWA from a trusted HTTPS link on at least two consenting phones. Use the same HTTPS origin to proxy PWA API requests to Zone 2, or set `PUBLIC_CORS_EXTRA_ORIGINS` to the exact PWA origin when the HTTPS API uses a separate origin.
- **P5 (P5_Cici)** starts a fresh Zone 2 process for the M300 rehearsal and reads `m300_volunteer_covered_segment_count` from `GET /health` at the end. Use at least three simultaneous consenting sessions on the same M300 segment to exercise high-confidence coverage. Volunteer coverage is `100 × covered segments / 166`. The independent synthetic replay baseline is `5 / 166 = 3.01%`.
- **P6 (P6_Maria)** records elapsed foreground minutes and OS battery percentage-point drop on at least two unplugged phones. Calculate each phone's hourly rate as `drop × 60 / minutes` and report the mean and phone count.
- **P3 (P3_Radu)** records the measured `gps_volunteer_coverage_pct` and `pwa_battery_drain_pct_per_hr` in `scoreboard_inputs.json` when the aggregate results arrive. The handoff needs only aggregate counts, timing, and battery rates.

### Gate 4 GPS Scoreboard Rehearsal (2026-12-06, P5 to P3)

- **HYPOTHETICAL rehearsal.** With the volunteer-facing listeners stopped, an isolated FastAPI test process used three simulated consent sessions across the five canonical M300 replay segments. Infofer and the one-way bridge were disabled in that process.
- **Simulated result.** The third agreeing session qualified each segment. The in-memory counter reached **5 of 166 segments (3.01%)**. Direct Demo Replay requests left the counter at zero, and simulated position reverted to `SCHEDULE` after 121 seconds while the process's cumulative count stayed at five.
- **Earlier live attempt.** The operator reported three sessions on December 6. The original Zone 2 process returned **0 of 166 qualifying segments (0.00%)** at the end. Per-phone observation acceptance and session overlap were unverified. The second session used only the isolated simulation.
- **Scoreboard handoff.** The rehearsal agrees with the existing synthetic coverage baseline. Keep it separate from `gps_volunteer_coverage_pct`. Battery drain remains unmeasured, and **P3 (P3_Radu)** owns any update to the measured scoreboard inputs.

### Gotchas & Quota Notes
- Never commit anything inside `data/aim_space_private/` (except `.gitkeep`); mandatory local purge deadline is **31 January 2027**.
- Never report Landsat 9 thermal resolution as `30 m` (`100 m native / 30 m grid` enforced by Pydantic + tests).
- Never bypass reCAPTCHA/Turnstile on Infofer (`D-26`); default dev & Demo Day run 100% offline from committed `data/processed/`.
- `IRN 473` Demo Day morning (Dec 12) belongs to overnight origin `service_date=2026-12-11` (`D-27`/`D-34`).

---

## Blank Template (Copy Above for Next Handoff)

```markdown
### Outgoing Agent & Station
- **Station:** `P<N>` (<Name>)
- **Model:** <Model Name>
- **Timestamp (Local):** YYYY-MM-DD HH:MM

### Branch, Last Commit & PR
- **Branch:** `feat/p<N>-<module>`
- **Last Commit:** `<sha> — <commit message>`
- **PR URL:** `<https://github.com/GeoFetchCluj/ORTE/pull/...>`

### What Is Done
- ...

### In Progress (Exact Files & Line State)
- `<path/to/file.py>` (lines X–Y): ...

### What Is Broken / Failing Tests
- Exact command & output summary from `uv run pytest -v` / `uv run ruff check .`.

### Next Step & Responsible Owner
- **Immediate Next Step:** <Exact next task or PR review>
- **Who Should Do It:** `P<X> (<Owner_Name>)`

### Needs Human Attention
- <Any blocker, PR review/merge, credential/auth, manual download, or decision needing human input — or `None`>

### Next 3 Concrete Steps
1. ...
2. ...
3. ...

### Gotchas & Quota Notes
- ...
```
