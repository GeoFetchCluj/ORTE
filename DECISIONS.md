# DECISIONS.md — Architectural, Scientific, Legal & Workflow Decision Log

> Append-only one-line log of non-obvious decisions. Format:
> `- **D-XX (YYYY-MM-DD):** <Decision> — *Why:* <Reason>`

---

- **D-01 (2026-11-19):** Build an inspection prioritization platform plus manual What-If simulator instead of automated "safe speed" or dispatch restriction orders — *Why:* Two 7 cm rail heads occupy only 0.14% of a 100 m × 100 m native Landsat pixel, track buckling can occur below CFR's 50°C rule (AGIFER Sîrca–Podu Iloaiei June 29, 2022 buckled at 46°C after track works), and automated operational speed orders require formal EU Reg. 402/2013 safety assessment.

- **D-02 (2026-11-19):** Anchor the corridor deep-dive on Romanian Corridor M300 (`Brazi–Buftea` heat hotspot + `Predeal–Timișu de Sus` May 28, 2025 landslide case study) and train `IRN 473`, backed by a 1 km national Sentinel-3 SLSTR thermal backdrop — *Why:* Combines documented Romanian heat and slope-instability realities on a flagship mainline with fast, focused corridor validation for Demo Day.

- **D-03 (2026-11-19):** Keep all multi-hazard layers (LST, EGMS InSAR, ERA5 precipitation/frost, CLMS SWI/FSC, DEM slope, S2 NDVI, EMSC seismic) completely separate with `"At least 2 signals active"` and `"Missing observation"` filters instead of a black-box weighted scalar average — *Why:* Averaging `°C`, `mm/yr`, `mm`, and `M_L` destroys physical interpretability and creates uncalibrated pseudo-risk scores.

- **D-04 (2026-11-19):** Commit pre-computed `data/processed/*.parquet` artifacts and `data/processed/manifest.json` directly in Git — *Why:* Guarantees 100% offline-reproducible Demo Day execution with full scene/license provenance and zero dependence on live satellite/API availability.

- **D-05 (2026-11-19):** Enforce a strict `< 50.0%` valid pixel coverage threshold rendering GRAY (`Insufficient Data`, `lst_median_c = None`), area-weighted aggregation in `EPSG:3844` (and `EPSG:32635` for UTM 35N AIM Space rasters), nearest-neighbor `QA_PIXEL` bitmasking, `shared_pixel_group` tagging, and zero DAY/NIGHT mixing — *Why:* Prevents cloud-contamination artifacts, projection distortion, and false spatial precision on 100 m native Landsat 9 thermal pixels delivered on a 30 m grid.

- **D-06 (2026-11-19):** Implement Piloto et al.'s `railtemp` energy-balance model with explicit full-sun and shade rail temperature hypotheses plus an idealized continuous-welded-rail axial thermal stress calculator featuring a user-adjustable stress-free neutral temperature (`T_n`) slider — *Why:* Makes physical assumptions transparent instead of pretending satellite surface temperature equals steel rail temperature.

- **D-07 (2026-11-19):** Source static train timetables exclusively from the official `data.gov.ro` CFR Călători 2025–2026 XML dataset (`OGL-ROU-1.0`, valid through December 12, 2026) — *Why:* Provides legally clean, authoritative station-by-station schedules for `IRN 473` covering the exact Demo Day date.

- **D-08 (2026-11-19):** Implement an authorized, `.env`-gated, server-side Infofer polling worker (`>= 60 s` interval, exponential backoff) that continuously writes offline `infofer_snapshot.parquet` caches and distinguishes `INFOFER_OPERATOR_GPS` vs `INFOFER_IRIS_APPROX` — *Why:* Solves passenger cold-start at 0 GPS users, respects server hygiene (zero phone-to-Infofer traffic), enables offline Demo Day playback, and benchmarks crowdsourced GPS against operator TFC/ATC GPS.

- **D-09 (2026-11-19):** Build the Passenger MVP as a mobile-first foreground Web App (PWA) accessed via QR code rather than an Expo Go native background-tracking app — *Why:* Enables instant zero-install Demo Day audience participation, avoids Expo Go Android background-location restrictions, and preserves identical REST/Pydantic contracts for a future native client.

- **D-10 (2026-11-19):** Enforce strict two-app architectural isolation (`internal_api` on port `8001` vs `public_api` on port `8002`, zero shared DB or cross-imports), strictly in-memory passenger GPS aggregation (60 s window, 120 s staleness expiry, zero PII storage/logging), and a single one-way service-authenticated bridge accepting only `AggregatedTrainTelemetry` (`extra="forbid"`) — *Why:* Satisfies GDPR privacy-by-design (Arts. 4–7, 13, 17, 25, 32, 35), ANSPDCP Decision 174/2018 Art. 1(1)(g), Law 506/2004, and NIS2 (OUG 155/2024 & Law 124/2025) security boundaries.

- **D-11 (2026-11-19):** Enforce an AIM Space Educational Firewall (`data/aim_space_private/` gitignored + CI leak-guard + mandatory Section 13 credits + hard purge by January 31, 2027) and selectively download only `00_Starter` (containing SPOT 7 & Parcul Grozăvești), `02_Pleiades-Neo` (skipping `SNAP_mosaic`), 1–2 Grade-A `KOMPSAT-3A` packs (`2019-07-07` & `2022-06-22`), and `05_KOMPSAT-2` Sighișoara — *Why:* Preserves strict legal compliance for non-commercial educational data while saving 100+ GB of local storage and avoiding accidental Git leaks.

- **D-12 (2026-11-19):** Keep the Discrete Event Simulator (`single_track_des.py`) as an explicitly labeled schematic 3-station / 1-crossing-loop / 2-opposing-train model rather than claiming full national dispatching simulation — *Why:* Clearly illustrates real Romanian single-track conflict propagation (DRR 2026: 7,600 km of 10,615 km is single track) without overstating topological fidelity.

- **D-13 (2026-11-19):** Standardize on a Python 3.11+ `uv` monorepo with frozen Pydantic v2 contracts (`contracts/schemas.py`), OpenAPI 3.1 specs, and deterministic Day-0 JSON fixtures — *Why:* Allows all 5 stations (`P1`–`P5`) to develop, test, and integrate in parallel from Hour 1 with zero schema drift.

- **D-14 (2026-11-19):** Route our 8-subscription AI fleet by station strength: Gemini 4 Neon (Thinking: High) on `P1` Integrator & `P2` EO ETL, Claude Sonnet/Opus 5.5 on `P3` Backend/DES, `P4` Frontend & physics/security audits, and ChatGPT Plus Codex (`GPT-6.2 Astra/Sol/Luna`) on `P5` PWA/Infofer/GPS & test boilerplate — *Why:* Maximizes throughput across quotas while matching each vendor's strongest engineering modality.

- **D-15 (2026-11-20):** Require every station agent to push its branch and open/update its own Pull Request via `gh pr create` upon finishing a feature, AND explicitly state the exact next step, responsible owner (`P1`–`P5`), and any items needing human attention in both the PR description and final response — *Why:* Eliminates manual PR overhead, surfaces blockers early, and keeps multi-station handoffs crystal clear across all 5 stations.

- **D-16 (2026-11-20):** Standardize a one-word `"review"` trigger for `P1` (`AGENTS.md` Section 6) that audits all open PRs against CI, tests, station lanes, and the 8 Guardrails, auto-merges green mergeable PRs (`gh pr merge --squash`), and comments exact fixes on blocked PRs — *Why:* Enables rapid continuous integration across all 5 parallel AI stations with zero guardrail regressions.

- **D-17 (2026-11-20):** Require every station agent to automatically fetch and sync (`git fetch origin` + `rebase origin/main` + `uv sync`) both BEFORE starting any task and BEFORE pushing a PR (`AGENTS.md` Section 5A & 5B) — *Why:* Prevents stale-branch drift and merge conflicts across parallel multi-vendor AI sessions.

- **D-18 (2026-11-20):** Add 6th station `P6 (P6_Maria)` on our 3rd Google AI Pro subscription (`Gemini 4 Neon`, Thinking: High) to own App 2's frontend (`frontend/passenger/`), splitting App 2 cleanly with `P5 (P5_Cici)` owning App 2's backend (`backend/public_api/`) across our 8-subscription fleet (3× Google AI Pro: `P1`/`P2`/`P6`, 2× Claude Pro: `P3`/`P4`, 3× ChatGPT Plus: `P5`) — *Why:* Gives both App 1 (`P3`/`P4`) and App 2 (`P5`/`P6`) dedicated backend + frontend stations with zero overlapping folders and puts the 3rd Gemini Pro seat to full-time use.

- **D-19 (2026-11-20):** Extract the M300 OSM centerline in `pipeline/rail_network.py` by routing a single continuous shortest path from `Brașov` to `București Nord` over non-service mainline + crossover ways in `EPSG:3844`, then projecting all 19 corridor stations perpendicularly onto that centerline to slice ~1 km station-bounded segments (`166` segments, `166.374 km`) — *Why:* Snapping intermediate stations independently onto parallel double-track OSM ways causes crossover backtracking zigzags, whereas single-pass routing + perpendicular projection reproduces the exact 166.3 km corridor cleanly while preserving real OSM `maxspeed` baselines and keeping `official_cfr_km = None`.
