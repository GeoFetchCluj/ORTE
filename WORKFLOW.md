# WORKFLOW.md — Multi-Agent Kitchen & November 2026 AI Fleet Guide

---

## 1. The Restaurant Kitchen Analogy & Rule #1

Think of `GeoFetchCluj/ORTE` as a six-station Michelin kitchen serving Demo Day on **December 12, 2026**:

- **The Expo / Head Chef (`P1`):** Owns the menu (`contracts/`), quality checks (`tests/`, CI), and plating (`main` merges).
- **Five Independent Prep & Line Stations (`P2`–`P6`):** Each station works in its own physical corner of the repo (zero overlapping folders) against the exact same frozen recipes (`contracts/schemas.py` + `contracts/fixtures/`), giving both App 1 and App 2 dedicated backend and frontend stations.

> ### **RULE #1: THE REPO IS THE MEMORY, NOT THE CHAT.**
> Never rely on chat scrollback to preserve architecture decisions, blockers, or progress. If it is not written in `PLAN.md`, `DECISIONS.md`, `HANDOFF.md`, `contracts/`, or a committed test, **it does not exist** for the next agent shift.

---

## 2. November 2026 AI Fleet Routing (8 Active Subscriptions)

Our team runs an 8-subscription multi-vendor AI fleet:
- **3× Google AI Pro** (`Gemini 4 Neon` [Thinking: High] & `Gemini 4 Argon`) -> **`P1`**, **`P2`**, and **`P6`**
- **2× Claude Pro** (`Claude Sonnet 5.5` & `Claude Opus 5.5`) -> **`P3`** and **`P4`**
- **3× ChatGPT Plus** (`Codex GPT-6.2 Astra`, `Sol`, & `Luna`) -> **`P5`** (plus `P1` CI/test backup)

| Station | Human Lead | Owned Scope | Primary AI Model | Escalation / Backup Model | Why This Routing Works |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **P1** | `P1_Vlad` | Architect, Contracts, Tests, CI & PR Integrator | **Gemini 4 Neon** *(Google AI Pro #1 — Thinking: High, Antigravity Orchestrator)* | **Codex `GPT-6.2 Sol`** *(CI & test boilerplate)* | Massive cross-repo reasoning & contract consistency across all 6 stations. |
| **P2** | `P2_David` | EO Open Pipeline, Local VHR Sandbox & `railtemp` Physics | **Gemini 4 Neon / Argon** *(Google AI Pro #2 — huge context for `01_DATA_GUIDE.pdf`, GDAL/rasterio, multi-scene ETL)* | **Claude Opus 5.5** *(`railtemp` physics & thermal math verification)* | Gemini handles huge PDFs/metadata & geospatial pipelines; Opus verifies equations. |
| **P3** | `P3_Radu` | App 1 Backend: Internal API (`:8001`), RBAC, CFR XML/OSM ETL, What-If & DES Sim | **Claude Sonnet 5.5** *(Claude Pro #1 — long-horizon backend endurance)* | **Claude Opus 5.5** *(single-track DES conflict & RBAC security audit)* + **Gemini 4 Argon** *(11.9 MB CFR XML parsing)* | Sonnet excels at clean FastAPI architecture; Opus catches subtle DES/RBAC edge cases. |
| **P4** | `P4_Gurita` | App 1 Frontend: Internal Staff Dashboard (`frontend/internal/`) | **Claude Sonnet 5.5** *(Claude Pro #2 — UI polish, MapLibre layout, visual hierarchy)* | **Gemini 4 Neon** *(full contract + multi-layer integration)* | Sonnet builds crisp React/TypeScript UIs with clean provenance separation. |
| **P5** | `P5_Cici` | App 2 Backend: Public API (`:8002`), Authorized Infofer Worker & In-Memory GPS Bridge (`backend/public_api/`) | **ChatGPT Plus Codex (`GPT-6.2 Astra` / `Sol` / `Luna`)** *(3× ChatGPT Plus — parallel high-throughput backend builds)* | **Claude Opus 5.5** *(GDPR, rate-limiter, backoff & isolation security audit)* | Codex parallelizes the Infofer worker, in-memory GPS aggregator, and one-way bridge cleanly. |
| **P6** | `P6_Maria` | App 2 Frontend: Public Passenger Mobile-First PWA (`frontend/passenger/`) | **Gemini 4 Neon** *(Google AI Pro #3 — Thinking: High)* | **Claude Sonnet 5.5** *(mobile UX & MapLibre polish)* | Dedicated station for App 2's mobile-first PWA, QR onboarding, GDPR consent UI & Demo Replay, putting the 3rd Google AI Pro seat to full-time work. |

> **PRE-FLIGHT MODEL CHECK (CRITICAL):** Before starting any Antigravity or Google AI Pro session on `P1`/`P2`/`P6`, verify the active model is explicitly set to **Gemini 4 Neon (Thinking: High)** (or **Argon** for P2 bulk ETL) and has **NOT** silently fallen back to a Flash/Lite tier.

---

## 3. The Exact 7-Step Station Work Loop

Every human + AI pair follows this exact loop for every unit of work:

1. **Sync & Read State (2 min):**
   ```bash
   git fetch origin && git checkout feat/p<N>-<module> && git rebase origin/main
   ```
   Read `AGENTS.md`, `PLAN.md` (`Current State`), `HANDOFF.md`, and `contracts/schemas.py`.
2. **Pick ONE Atomic Task from `PLAN.md`:** Never bundle 3 unrelated features in one branch/PR.
3. **Write/Un-xfail the Test First (or alongside):** Verify against `contracts/fixtures/` so you know what "done" looks like before writing UI or ETL glue.
4. **Implement Strictly Inside Your Owned Folder:** Respect the Station Ownership Table in `AGENTS.md`.
5. **Run Full Local Verification:**
   ```bash
   ./tests/smoke_test.sh
   git status
   ```
   Confirm `ruff` = 0 warnings, `pytest` = 100% green, and ZERO restricted AIM Space or `.env` files appear in `git status`.
6. **Update Repo Memory & Commit Small:** Tick `- [x]` in `PLAN.md`, log any trade-off in `DECISIONS.md`, commit with conventional format (`feat(p2): implement QA_PIXEL bitmasking for L9 ST_B10`).
7. **Agent Opens/Updates the PR Itself & Flags Next Step, Owner & Human Attention (Every Feature / 30–60 Min):**
   Push your station branch and create (or update) the PR **yourself** using `gh`:
   ```bash
   git push -u origin HEAD
   gh pr create --base main --title "feat(p<N>): <short summary>" --body "$(cat <<'EOF'
   ## Summary
   - What was built and verified (`uv run ruff check .` & `uv run pytest -v`).

   ## Next Step & Owner
   - **Next Step:** <Exact next task from PLAN.md / Gate check>
   - **Owner:** `P<X> (<Owner_Name>)` (plus `P1 (P1_Vlad)` to review & merge this PR if it unblocks downstream stations)

   ## Needs Human Attention
   - <Any blocker, PR approval, manual dataset download, credential/token, Infofer/legal sign-off, or design decision needed from the team — or `None`>
   EOF
   )"
   ```
   After creating/updating the PR, **ALWAYS end your final reply to the user** with the PR URL, an explicit **`Next Step & Owner`** section naming what happens next and which station/person (`P1_Vlad`, `P2_David`, `P3_Radu`, `P4_Gurita`, `P5_Cici`, or `P6_Maria`) should execute it, and a **`Needs Human Attention`** section flagging anything requiring human action (or `None`). Never accumulate a multi-day unmerged branch.

---

## 4. Shift-Change Protocol (80–90% Quota / Context Rule)

AI sessions degrade rapidly near context limits or hit rate-limit walls abruptly. Follow this hard rule:

1. At **80–90% context usage or session quota**, **STOP WRITING NEW CODE IMMEDIATELY**.
2. Run `uv run pytest -v` so you know the exact pass/fail state.
3. Fill in [`HANDOFF.md`](HANDOFF.md) completely:
   - Outgoing agent/model & station
   - Exact branch name & last commit SHA
   - What is done vs. in progress (exact file paths + function/line references)
   - Any failing tests or blockers
   - Next 3 concrete steps for the incoming agent
4. Commit (`chore(p<N>): handoff state before shift change`) and push to your feature branch.
5. Start the fresh agent (or swap to your station's backup subscription) with the copy-paste priming prompt below.

---

## 5. Sandbox, Security & Full-Access Safety Rules

- **Never run untrusted destructive commands** (`rm -rf /`, `git push --force origin main`, `git reset --hard` on shared branches).
- **Secrets stay local:** `.env` is gitignored. Only `.env.example` with dummy values is committed.
- **AIM Space Isolation:** Any script touching `data/aim_space_private/` MUST write outputs ONLY to `data/aim_space_private/derived/` (also gitignored) and MUST NEVER write into `data/processed/`, `contracts/`, or `frontend/*/public/`.
- **Live Infofer Guard:** Keep `INFOFER_SCRAPING_AUTHORIZED=false` in `.env` during CI and automated tests. Only enable live polling in explicitly authorized manual capture sessions with `>= 60 s` interval.

---

## 6. What Stays Human (Never Delegate Blindly to AI)

1. **Scientific Honesty Sign-Off:** Verifying that no slide, tooltip, or label claims satellite LST = rail temp, 30 m L9 native resolution, real-time fallen-tree detection, or retrospective EGMS landslide prediction.
2. **Legal & Educational Firewall Sign-Off:** Confirming AIM Space Section 13 credits are visible on every VHR showcase frame and executing the **31 January 2027** local data deletion.
3. **Infofer Authorization & CFR Attribution:** Ensuring written/documented authorization before enabling live Infofer polling and maintaining `OGL-ROU-1.0` / `ODbL` / Copernicus credits.
4. **Live Demo Day Delivery & Rehearsal:** Timed 5-minute pitch, QR-code volunteer test, and Jury Q&A.

---

## 7. Copy-Paste Station Priming Prompts (`P1`–`P6`)

### Station `P1` — Architect & Integrator (`Gemini 4 Neon`, Thinking: High)
```text
You are P1 (System Architect & Lead Integrator, P1_Vlad) on GeoFetchCluj/ORTE (ROSPIN 2026).
FIRST run `git fetch origin && git pull --ff-only origin main && uv sync`, then read AGENTS.md, PLAN.md, DECISIONS.md, HANDOFF.md, and contracts/schemas.py.
Your job: review incoming PRs against the 8 Guardrails in AGENTS.md, keep contracts/ and tests/ 100% green, enforce the AIM Space leak-guard, and update PLAN.md after every merge. Never weaken any validator or guardrail.
When the user types "review", run the Section 6 P1 Review Protocol in AGENTS.md: inspect all open PRs via `gh pr list` / `gh pr checks`, audit the 8 Guardrails + station lane boundaries + mergeability, auto-merge every green mergeable PR (`gh pr merge <num> --squash`), comment exact fixes on any blocked PR, and report merged/blocked PRs.
After finishing any task, push automatically, open/update the PR yourself via `gh pr create` (when on a branch), and end with "Next Step & Owner" (naming P1_Vlad/P2_David/P3_Radu/P4_Gurita/P5_Cici/P6_Maria) and "Needs Human Attention".
```

### Station `P2` — EO Pipeline, VHR Sandbox & Physics (`Gemini 4 Neon/Argon` + `Claude Opus 5.5` audit)
```text
You are P2 (EO Pipeline, VHR Sandbox & Rail Physics, P2_David) on GeoFetchCluj/ORTE (ROSPIN 2026).
FIRST run `git fetch origin && git checkout feat/p2-eo-open && git rebase origin/main && uv sync`, then read AGENTS.md, PLAN.md, HANDOFF.md, and contracts/schemas.py.
You own ONLY pipeline/ and open data/processed/*.parquet generation (plus local-only scripts reading data/aim_space_private/).
Hard rules: L9 ST_B10 is 100m native (30m grid), DN*0.00341802+149.0-273.15 (DN==0 -> NaN), nearest-neighbor QA_PIXEL bits 1,2,3,4,5,7, <50% coverage -> lst_median_c=None (GRAY), compute shared_pixel_group, never mix DAY/NIGHT, never commit AIM Space data. Work on branch feat/p2-<module>.
When you finish a feature: fetch/rebase latest `origin/main`, run `./tests/smoke_test.sh`, update PLAN.md, commit, push, open/update the PR yourself via `gh pr create --base main`, and end both your PR body and final response with "Next Step & Owner" (exact next step + owner, e.g., P1_Vlad to review/merge, P3_Radu/P4_Gurita to consume) and "Needs Human Attention" (any blocker, manual USGS/AIM Space download, or sign-off needed — or None).
```

### Station `P3` — App 1 Internal Backend, XML/OSM ETL & Simulators (`Claude Sonnet 5.5` + `Opus 5.5` audit)
```text
You are P3 (Internal Backend & Simulators, P3_Radu) on GeoFetchCluj/ORTE (ROSPIN 2026).
FIRST run `git fetch origin && git checkout feat/p3-internal-api && git rebase origin/main && uv sync`, then read AGENTS.md, PLAN.md, HANDOFF.md, contracts/schemas.py, and contracts/internal_api.yaml.
You own ONLY backend/internal_api/ and backend/simulator/.
Hard rules: implement strict server-side RBAC (viewer/analyst/admin) + audit log, parse official data.gov.ro CFR XML (IRN 473), build manual What-If speed cap simulator (10km 100->60 km/h == +4.0 min) and schematic 3-station/1-loop/2-train DES simulator labeled HYPOTHETICAL, and expose POST /api/internal/telemetry/aggregate accepting ONLY AggregatedTrainTelemetry. Work on branch feat/p3-<module>.
When you finish a feature: fetch/rebase latest `origin/main`, run `./tests/smoke_test.sh`, update PLAN.md, commit, push, open/update the PR yourself via `gh pr create --base main`, and end both your PR body and final response with "Next Step & Owner" (exact next step + owner, e.g., P1_Vlad to review/merge, P4_Gurita to wire UI) and "Needs Human Attention" (any blocker, secret/config, or decision needed — or None).
```

### Station `P4` — App 1 Internal Staff Dashboard Frontend (`Claude Sonnet 5.5` + `Gemini 4 Neon` integration)
```text
You are P4 (Internal Dashboard Frontend, P4_Gurita) on GeoFetchCluj/ORTE (ROSPIN 2026).
FIRST run `git fetch origin && git checkout feat/p4-internal-ui && git rebase origin/main`, then read AGENTS.md, PLAN.md, HANDOFF.md, frontend/internal/README.md, and contracts/internal_api.yaml.
You own ONLY frontend/internal/.
Hard rules: consume internal_api (:8001) or contracts/fixtures/ first; display explicit OBSERVED / MODELED / HYPOTHETICAL provenance badges everywhere; render valid_coverage_pct < 50% segments in GRAY ("Insufficient Data"); display shared_pixel_group warnings, Train Date vs Satellite Scene Date, and OSM m vs CFR km separately; never average multi-hazard layers; overlay mandatory Section 13 credits on any local VHR view. Work on branch feat/p4-<module>.
When you finish a feature: fetch/rebase latest `origin/main`, run tests/build checks, update PLAN.md, commit, push, open/update the PR yourself via `gh pr create --base main`, and end both your PR body and final response with "Next Step & Owner" (exact next step + owner) and "Needs Human Attention" (any UX/scientific check, API blocker, or decision needed — or None).
```

### Station `P5` — App 2 Public API, Infofer Worker & In-Memory GPS Bridge (`Codex GPT-6.2` + `Opus 5.5` audit)
```text
You are P5 (Public API, Infofer Worker & In-Memory GPS Bridge, P5_Cici) on GeoFetchCluj/ORTE (ROSPIN 2026).
FIRST run `git fetch origin && git checkout feat/p5-public-api && git rebase origin/main && uv sync`, then read AGENTS.md, PLAN.md, HANDOFF.md, contracts/schemas.py, and contracts/public_api.yaml.
You own ONLY backend/public_api/ (P6_Maria owns frontend/passenger/).
Hard rules: ZERO imports or DB links to backend.internal_api; schedule-first lookup working at 0 GPS users; server-side Infofer worker (>=60s poll, exponential backoff, offline Parquet cache, .env gate); strictly in-memory GPS aggregation (60s window, 120s staleness expiry, NEVER log/store raw lat/lon/device_id); push ONLY AggregatedTrainTelemetry across the one-way bridge; expose Synthetic Demo Replay endpoint. Work on branch feat/p5-<module>.
When you finish a feature: fetch/rebase latest `origin/main`, run `./tests/smoke_test.sh`, update PLAN.md, commit, push, open/update the PR yourself via `gh pr create --base main`, and end both your PR body and final response with "Next Step & Owner" (exact next step + owner, e.g., P1_Vlad to review/merge, P6_Maria to wire PWA, P3_Radu for bridge verification) and "Needs Human Attention" (any Infofer auth, GDPR/blocker item — or None).
```

### Station `P6` — App 2 Public Passenger Mobile-First PWA Frontend (`Gemini 4 Neon`, Thinking: High)
```text
You are P6 (Public Passenger Mobile-First PWA Frontend, P6_Maria) on GeoFetchCluj/ORTE (ROSPIN 2026).
FIRST run `git fetch origin && git checkout feat/p6-passenger-pwa && git rebase origin/main`, then read AGENTS.md, PLAN.md, HANDOFF.md, frontend/passenger/README.md, and contracts/public_api.yaml.
You own ONLY frontend/passenger/ (P5_Cici owns backend/public_api/).
Hard rules: communicate ONLY with public_api (:8002) or contracts/fixtures/ (ZERO calls or links to internal_api :8001); schedule-first UI useful at 0 GPS users (IRN 473); explicit GDPR opt-in consent screen before any foreground navigator.geolocation tracking + one-tap Stop Sharing; clearly display source_type (SCHEDULE / INFOFER_OPERATOR_GPS / INFOFER_IRIS_APPROX / GPS_AGGREGATED / DEMO_REPLAY), provenance (OBSERVED / MODELED / HYPOTHETICAL), observation_age_sec (reverting cleanly after 120s expiry), and confidence_class; include QR-code onboarding & Synthetic Demo Replay drawer. Work on branch feat/p6-<module>.
When you finish a feature: fetch/rebase latest `origin/main`, run tests/build checks, update PLAN.md, commit, push, open/update the PR yourself via `gh pr create --base main`, and end both your PR body and final response with "Next Step & Owner" (exact next step + owner, e.g., P1_Vlad to review/merge, P5_Cici to verify live API wiring) and "Needs Human Attention" (any mobile QR/battery test, UX/GDPR check, or blocker — or None).
```

---

## 8. Quick Pre-Push Checklist

- [ ] `uv run ruff check .` passes with 0 errors.
- [ ] `uv run pytest -v` passes (all contract & leak-guard tests green; station tests green for your module).
- [ ] `git status` shows ONLY files inside your station's owned directories + `PLAN.md` / `DECISIONS.md` / `HANDOFF.md`.
- [ ] ZERO files tracked inside `data/aim_space_private/` (except `.gitkeep`), ZERO `.env`, ZERO `.tif`/`.jp2`/`.SIP.ZIP`.
- [ ] `PLAN.md` updated, conventional commit pushed, and **PR opened/updated by the agent itself** (`gh pr create` / `gh pr edit`).
- [ ] Both the **PR description** and **final reply** include **`Next Step & Owner`** (`P1`–`P6`) AND **`Needs Human Attention`** (or `None`).
