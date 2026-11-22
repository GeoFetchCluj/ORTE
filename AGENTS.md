# AGENTS.md — Canonical Law for Humans & AI Coding Agents

> **Read this entire file before editing any code or running any pipeline.**
> `CLAUDE.md` and `GEMINI.md` are symlinks to this file so every agent vendor (`Gemini 4 Neon/Argon`, `Claude Sonnet 5.5/Opus 5.5`, `ChatGPT Plus Codex GPT-6.2 Astra/Sol/Luna`) obeys the exact same laws.

---

## 1. Mission & Product Scope

- **Event:** ROSPIN Satellite Data Processing Masterclass 2026 — *Enterprise Software Track*.
- **Dates:** Build Phase Nov 7 – Dec 11, 2026 | Submission Dec 11, 2026 | **Demo Day: 12 December 2026**.
- **Repository:** `GeoFetchCluj/ORTE` (Python package `rospin-rail-resilience`).
- **Anchor Corridor:** **Romanian Railway Corridor M300** (*Brașov – Predeal – Ploiești – Brazi – Buftea – București Nord*), specifically anchored on:
  1. **Brazi – Buftea** (summer thermal stress & rail-buckling inspection hotspot).
  2. **Predeal – Timișu de Sus** (May 28, 2025 landslide corridor / EGMS InSAR case study).
- **Anchor Train:** **IRN 473** (official CFR Călători 2025–2026 XML via `data.gov.ro` CKAN API, `OGL-ROU-1.0`, valid `2025-12-14`–`2026-12-12`, ETL'd into `data/processed/irn473_schedule.parquet`; note overnight `service_date=2026-12-11` at Lőkösháza passes Brazi–Buftea on Demo Day morning Dec 12).
- **Offline Reproducibility Requirement:** Demo Day MUST run 100% offline from committed pre-computed artifacts in `data/processed/` and `contracts/fixtures/`.

---

## 2. Tech Stack & Canonical Commands

- **Python:** 3.11+ managed **strictly via `uv`** (never raw `pip install` outside `uv`).
- **Backend & Contracts:** FastAPI, Uvicorn, Pydantic v2 (`contracts/schemas.py`), PyArrow/Pandas, GeoPandas, Rasterio, Xarray, Shapely, HTTPX.
- **Frontend:** React + TypeScript + Vite + MapLibre GL JS (`frontend/internal/` and `frontend/passenger/`).
- **Quality Gates:** `ruff` (lint/format) and `pytest` (contracts, leak-guard, unit & acceptance tests).

```bash
# Environment sync (always run after pulling main)
uv sync

# Lint check (must be 0 errors)
uv run ruff check .

# Full test suite (contracts, leak-guard & station acceptance tests)
uv run pytest -v

# Combined smoke test
./tests/smoke_test.sh

# Run Zone 1 Internal API (port 8001)
uv run uvicorn backend.internal_api.main:app --host 127.0.0.1 --port 8001 --reload

# Run Zone 2 Public API (port 8002)
uv run uvicorn backend.public_api.main:app --host 127.0.0.1 --port 8002 --reload
```

---

## 3. Station Ownership & Branch Boundaries ("Stay in Your Lane")

Zero overlapping folders across stations. Every PR must touch ONLY files owned by its station unless explicitly coordinated with `P1`.

| Station | Owner | Owned Directories / Files | Branch Pattern |
| :--- | :--- | :--- | :--- |
| **P1** | `P1_Vlad` | Root governance `.md` files, `pyproject.toml`, `uv.lock`, `.gitignore`, `.env.example`, `.github/`, `contracts/`, `tests/`, `data/processed/manifest.json` | `feat/p1-<topic>` / `main` merges |
| **P2** | `P2_David` | `pipeline/` (`eo_open.py`, `eo_vhr_local.py`, `rail_physics.py`, `rail_network.py`), generating open `data/processed/*.parquet` (and local-only `data/aim_space_private/` scripts) | `feat/p2-<module>` |
| **P3** | `P3_Radu` | `backend/internal_api/`, `backend/simulator/` (`what_if.py`, `single_track_des.py`), CFR XML & OSM ETL ingestion into internal store | `feat/p3-<module>` |
| **P4** | `P4_Gurita` | `frontend/internal/` (Internal Staff Dashboard — React + TypeScript + MapLibre GL JS) | `feat/p4-<module>` |
| **P5** | `P5_Cici` | `backend/public_api/` (`main.py`, `infofer_worker.py`, `gps_aggregator.py`) — App 2 Backend, Infofer Worker & In-Memory GPS Bridge | `feat/p5-<module>` |
| **P6** | `P6_Maria` | `frontend/passenger/` — App 2 Public Passenger Mobile-First PWA (React + TypeScript + MapLibre GL JS) | `feat/p6-<module>` |

**Rule:** Never edit another station's directory without an explicit handoff note in `HANDOFF.md` and P1 approval. Never push directly to `main` after Day 0 bootstrap — always open a PR.

---

## 4. NON-NEGOTIABLE SCIENTIFIC, LEGAL & SECURITY GUARDRAILS

Violating ANY of the 8 rules below is an automatic PR rejection.

### Guardrail 1 — No Fake Thermal Precision (Landsat 9 & LST Honesty)
- In a **100 m × 100 m** native thermal pixel, two 7 cm rail heads over 100 m occupy ~14 m² (**0.14%** of pixel area). Satellite LST measures the mixed corridor/ballast/urban/vegetation radiometric surface temperature — **NEVER label satellite LST as "measured rail temperature"**.
- **NEVER report Landsat 9 thermal resolution as "30 m".** Always report **100 m native (delivered on a 30 m grid)** (`native_resolution_m == 100` enforced in `contracts/schemas.py`).
- Exact Landsat 9 C2 L2SP `ST_B10` conversion:
  - Mask invalid pixels first using `QA_PIXEL` bits: **bit 1** (dilated cloud), **bit 2** (cirrus), **bit 3** (cloud), **bit 4** (cloud shadow), **bit 5** (snow), **bit 7** (water). Use **nearest-neighbor resampling** for all bitmasks.
  - Convert `DN == 0` -> `NaN`.
  - Apply `T[°C] = DN * 0.00341802 + 149.0 - 273.15`.
- **Coverage Threshold (`< 50.0%` Gray Rule):** Any segment with `valid_coverage_pct < 50.0` MUST set `lst_median_c = None` and `lst_anomaly_c = None`, and MUST render in **GRAY (`Insufficient Data`)** on the map. Never interpolate or fabricate LST values over clouds.
- **No Day/Night Mixing:** Never mix `DAY` and `NIGHT` passes in the same ranking, heatmap, or anomaly calculation.
- **Shared Native Pixel Disclosure:** Always compute and expose `shared_pixel_group` so adjacent segments falling inside the same 100 m native pixel are transparently flagged in the UI and Jury Scoreboard.

### Guardrail 2 — Three-Way Visual & API Provenance Separation
- Every API DTO and every UI badge, tooltip, chart, and table column MUST explicitly separate:
  1. `OBSERVED` — Satellite LST, EGMS InSAR, EMSC seismic, official CFR XML schedule, Infofer feed.
  2. `MODELED` — Piloto et al. `railtemp` full-sun & shade rail temperatures, idealized axial thermal stress, adaptive ETA.
  3. `HYPOTHETICAL` — Manual What-If speed caps, schematic single-track DES delay cascades, synthetic GPS Demo Replay.
- Always display **Train Circulation Date** (`service_date`) separately from **Archived Satellite Scene Date** (`acq_time_utc`).
- Always display **OSM Geometric Distance** (`geom_dist_start_m` / `geom_dist_end_m`) separately from **Official CFR Kilometrage** (`official_cfr_km`).

### Guardrail 3 — No Automated Operational Safety Commands
- **NEVER** output or label anything as *"certified safe speed"*, *"speed restriction order"*, or *"automatic dispatch command"*.
- Use ONLY *"inspection priority"* (for thermal/hazard screening) and *"hypothetical scenario cap"* (for What-If simulations).
- Document clearly in UI disclaimers and docs that CFR's `>= 50°C` summer heat measure (June 24, 2025) is **not** an absolute physical buckling threshold — cite the **AGIFER investigation at Sîrca–Podu Iloaiei (June 29, 2022)** where track buckling occurred at **`46°C`** following recent track works — and that any automated operational speed order requires formal **EU Regulation 402/2013** (Common Safety Method for Risk Evaluation and Assessment) certification.

### Guardrail 4 — No Black-Box Multi-Hazard Averaging
- **NEVER** average or fuse incompatible physical units (`°C`, `mm/yr`, `mm`, earthquake `M_L`, NDVI) into a single opaque "risk score".
- Display each hazard layer independently with its physical unit, acquisition timestamp, provenance tag, and confidence level.
- Provide transparent combinational filters instead: **`"At least 2 signals active"`** and **`"Missing observation"`**.
- **NEVER** claim Sentinel-2 L2A detects fallen trees in real time.
- **NEVER** claim Copernicus EGMS retrospectively predicted the **May 28, 2025 Predeal–Timișu de Sus landslide** without verified pre-event proof; present it honestly as a post-event corridor case study / ground-motion monitoring context.

### Guardrail 5 — AIM Space Educational Firewall (ZERO TOLERANCE)
- Every file originating from `AIM-Space_EO_Data_*.zip` (including `00_Starter` SPOT 7 / Parcul Grozăvești 661 tree crowns, `01_KOMPSAT-3A`, `02_Pleiades-Neo`, `05_KOMPSAT-2` Sighișoara) AND **any derived VHR clips, map tiles, GeoJSON extracts, thumbnails, or ML weights** MUST live exclusively inside `data/aim_space_private/`.
- `data/aim_space_private/` is strictly gitignored and enforced by CI (`tests/test_contracts_and_guards.py` + `.github/workflows/ci.yml`).
- **NEVER** commit any AIM Space file to GitHub.
- **NEVER** use AIM Space data in commercial/startup pitch claims or open-core datasets.
- **ALWAYS** render the mandatory **Section 13 credit string** on any local VHR showcase screen/slide (`"Data © AIM Space, provided for educational use in the ROSPIN Satellite Data Processing Masterclass 2026"` + sensor credit).
- **HARD PURGE DEADLINE: 31 January 2027** — delete all local copies and derived artifacts.
- *(Note: Landsat 9 scenes downloaded independently from USGS EarthExplorer are public domain and permitted for Tier 1 open processing.)*

### Guardrail 6 — Two-App Isolation & GDPR Privacy-by-Design
- `backend/public_api` (Zone 2, port `8002`) MUST have **ZERO** imports from `backend.internal_api`, **ZERO** database connections to Zone 1, and **ZERO** staff credentials.
- **NEVER** persist to disk, write to application logs, or back up raw passenger GPS coordinates (`raw_lat`, `raw_lon`), `user_id`, `device_id`, or `session_id`.
- Aggregate voluntary passenger GPS **strictly in memory** inside `backend/public_api/gps_aggregator.py`:
  - **60 s** sliding aggregation window.
  - **120 s** staleness expiry — automatically reverts to Infofer or official Schedule when observations expire.
  - Confidence states: `0` contributors (`NONE`), `1` contributor (`LOW_SINGLE`, local-only — suppressed from cross-zone broadcast or flagged), `2` discordant contributors (`DISCORDANT`), `>= 3` concordant contributors (`HIGH_CONCORDANT` median).
- Push **ONLY** `AggregatedTrainTelemetry` (Pydantic `extra="forbid"`, sparse groups suppressed) across the one-way service-authenticated bridge (`POST /api/internal/telemetry/aggregate`).
- Compliance baseline: **GDPR** (Arts. 4–7, 13, 17, 25, 32, 35 DPIA), **ANSPDCP Decision 174/2018 Art. 1(1)(g)**, **Romanian Law 506/2004**, and **NIS2** (**OUG 155/2024** & **Law 124/2025**).

### Guardrail 7 — Official Timetables & Authorized Infofer Hygiene (ZERO CAPTCHA Bypass)
- **Static Timetables (`P3` & `P5`):** Source exclusively from official **`data.gov.ro` CKAN API** (`OGL-ROU-1.0`, CFR Călători 2025–2026 XML -> `data/processed/irn473_schedule.parquet`).
- **Live Infofer Status (`P5` `backend/public_api/infofer_worker.py`):** **NEVER defeat or bypass reCAPTCHA, Cloudflare Turnstile, or anti-bot gates** on `mersultrenurilor.infofer.ro` / `cfrcalatori.ro` (confirmed CAPTCHA-gated in `D-26`).
- Any live Infofer polling MUST run strictly server-side (never from passenger browsers/phones), require an authorized/non-CAPTCHA official feed gated behind `.env` (`INFOFER_SCRAPING_AUTHORIZED=true` + authorization token), and enforce `>= 60 s` minimum polling interval plus exponential backoff on errors/429s.
- Explicitly distinguish `INFOFER_OPERATOR_GPS` (TFC/ATC operator GPS) vs `INFOFER_IRIS_APPROX` (station-passage approximation).
- Default local dev and Demo Day run 100% offline from committed `data/processed/irn473_schedule.parquet` and `data/processed/infofer_snapshot.parquet` (falling back cleanly to `SCHEDULE` / `DEMO_REPLAY` / voluntary foreground `GPS_AGGREGATED`).

### Guardrail 8 — Frozen Contracts First
- `contracts/schemas.py`, `contracts/internal_api.yaml`, and `contracts/public_api.yaml` are the **frozen source of truth**.
- **NEVER** modify any contract file without `P1` review AND updating `contracts/fixtures/` + `tests/test_contracts_and_guards.py` in the exact same commit.

---

## 5. Mandatory Before-Task & After-Task Agent Checklists

### 5A. Mandatory "Before Every Task" Auto-Sync (Do This First — Automatically)

Every agent MUST pull the latest commits itself **before** reading files, planning, or editing code:

1. **Fetch Latest Remote State:** Run `git fetch origin`.
2. **Sync Your Branch:**
   - **`P1` (on `main`):** Run `git pull --ff-only origin main`.
   - **Stations `P2`–`P6` (on `feat/p<N>-*`):** Run `git pull --rebase origin <your-branch>` (if a prior shift pushed) and `git rebase origin/main` so you always build on the newest merged contracts, fixtures, and Parquet artifacts. *(If a rebase conflict touches files outside your station lane, abort and flag it under `Needs Human Attention`.)*
3. **Sync Dependencies:** Run `uv sync` if `pyproject.toml` or `uv.lock` changed.
4. **Read Fresh Repo Memory:** Only AFTER syncing, read `PLAN.md` (`## Current State`), `HANDOFF.md`, `DECISIONS.md`, and `contracts/schemas.py`.

### 5B. Mandatory "After Every Task" Agent Checklist

Before finishing ANY task or ending a session, execute every step in order:

1. **Lint & Test:** Run `uv run ruff check .` and `uv run pytest -v`. Fix every error until 100% green.
2. **Leak & Secret Audit:** Run `git status` and verify ZERO files in `data/aim_space_private/` (except `.gitkeep`), ZERO `.env`, and ZERO raw GeoTIFF / JP2 / SIP.ZIP / KOMPSAT / Pleiades / SPOT7 files.
3. **Update Repo Memory:**
   - Tick completed `- [x]` tasks and refresh the `## Current State` block at the top of `PLAN.md`.
   - Append any non-obvious engineering/scientific decision as a dated one-liner in `DECISIONS.md`.
4. **Commit Small, Sync Latest `main` & Push on Your Station Branch:** Use conventional commits (`feat(p3): add what-if travel time delta simulator`, `fix(p2): enforce nearest-neighbor QA_PIXEL mask`), run `git fetch origin && git rebase origin/main` (re-running `./tests/smoke_test.sh` if `main` moved) so your PR is conflict-free, and push your station branch (`git push -u origin HEAD`, using `--force-with-lease` only on your own `feat/p<N>-*` branch after rebasing). Never push directly to `main`.
5. **Agents Open & Update PRs Themselves (Mandatory):** Every agent MUST open or update its own Pull Request directly via `gh pr create --base main --title "<conventional title>" --body "..."` (or `gh pr edit` if a PR already exists for the branch) after finishing a feature or every 30–60 minutes. Do NOT leave PR creation for the human unless `gh` authentication is blocked (in which case report the exact blocker and copy-paste command).
6. **Mandatory "Next Step, Owner & Needs Human Attention" Callout After Every Feature:** In BOTH your PR description and your final response to the user after finishing any feature, you MUST include dedicated **`Next Step & Owner`** and **`Needs Human Attention`** sections that state:
   - **What the exact next step is** (referencing the next `- [ ]` task or Gate in `PLAN.md`).
   - **Who should do it** (explicit station ID + owner name: `P1 (P1_Vlad)`, `P2 (P2_David)`, `P3 (P3_Radu)`, `P4 (P4_Gurita)`, `P5 (P5_Cici)`, or `P6 (P6_Maria)` — including whether `P1` needs to review/merge your PR first to unblock downstream stations).
   - **Anything requiring human/team attention** (e.g., PR review/merge, manual dataset download such as USGS/AIM Space/CFR XML, `.env` secrets or `gh`/Infofer authorization, contract change sign-off, scientific/legal verification, or blockers — write `None` explicitly if no human action is needed).
7. **Shift-Change Rule (80–90% Context or Quota):** When your context window or subscription quota reaches **80–90%**, **STOP CODING IMMEDIATELY**, fill out `HANDOFF.md` with exact file paths, line states, failing tests, and next 3 concrete steps (naming the next owner), commit, push, and update your PR so the next agent continues with zero lost momentum.

---

## 6. P1 `"review"` Command Protocol (Automated PR Audit & Merge)

When the user types **`review`** to `P1` (`P1_Vlad`), `P1` MUST execute this full automated integration loop:

1. **Fetch Open PRs:** Run `gh pr list --state open --json number,title,headRefName,author,mergeable,statusCheckRollup,files`.
2. **Audit Each PR Against Repo Law:**
   - **CI & Tests:** Confirm all GitHub Actions checks pass (`gh pr checks <num>`) and `uv run ruff check .` + `uv run pytest -v` pass cleanly (no weakened validators or skipped leak-guards).
   - **Station Lane Boundary:** Confirm the PR touches ONLY files owned by its station (plus `PLAN.md` / `DECISIONS.md` / `HANDOFF.md`), unless `P1` explicitly approved a contract change with matching fixtures + tests.
   - **8 Guardrails Check:** Verify zero AIM Space leaks, zero fake 30 m L9 claims, `<50%` gray coverage rule intact, 3-way provenance intact, zero PII/Zone 2->1 leaks, and valid OpenAPI/Pydantic contracts.
   - **Mergeability:** Confirm `mergeable == MERGEABLE` with no unresolved conflicts.
3. **Auto-Merge Passing PRs:** For every PR that passes all checks, guardrails, and is mergeable, approve/comment a brief audit summary and merge immediately via `gh pr merge <num> --squash`. Pull `main` locally (`git checkout main && git pull`), verify `./tests/smoke_test.sh`, and refresh `PLAN.md` (`## Current State`) if needed.
4. **Block & Report Failing PRs:** For any PR with failing tests, merge conflicts, or guardrail/lane violations, do **NOT** merge — post a concrete review comment (`gh pr comment <num> --body "..."`) listing the exact failing test or guardrail and the station owner required to fix it.
5. **Final Report:** End with a summary table of merged vs. blocked PRs, plus mandatory **`Next Step & Owner`** and **`Needs Human Attention`** sections.
