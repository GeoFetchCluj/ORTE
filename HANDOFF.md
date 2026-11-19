# HANDOFF.md — Agent Shift-Change & Station Continuity Log

> **Shift-Change Rule (see `WORKFLOW.md` & `AGENTS.md`):**
> Whenever an agent reaches **80–90% context or subscription quota**, STOP writing new code, run `uv run pytest -v`, fill out the template below, commit (`chore(p<N>): handoff state`), and push to your branch before handing over to the next agent.

---

## Latest Shift Handoff

### Outgoing Agent & Station
- **Station:** `P1` — System Architect & Lead Integrator (`P1_Vlad`)
- **Model:** Gemini 4 Neon (Thinking: High)
- **Timestamp (Local):** 2026-11-19

### Branch & Last Commit
- **Branch:** `main`
- **Last Commit:** Initial Day-0 bootstrap (`chore(p1): bootstrap ROSPIN 2026 repo, governance docs, frozen contracts, fixtures & CI leak-guard`)

### What Is Done
- Complete repository directory layout initialized for all 6 stations (`P1`–`P6`) with zero overlapping owned folders.
- Full governance documentation (`README.md`, `AGENTS.md` + `CLAUDE.md`/`GEMINI.md` symlinks, `WORKFLOW.md`, `DECISIONS.md`, `PLAN.md`, `TEAM_PLAN.md`, `HANDOFF.md`) written in full.
- Frozen contracts (`contracts/schemas.py`, `contracts/internal_api.yaml`, `contracts/public_api.yaml`) and deterministic M300 / `IRN 473` fixtures (`contracts/fixtures/*.json`) created and validated.
- Runnable Day-0 FastAPI skeletons (`backend/internal_api/main.py` on `:8001`, `backend/public_api/main.py` on `:8002`), typed stubs for `pipeline/` and `backend/simulator/`, CI workflow (`.github/workflows/ci.yml`), AIM Space leak-guard, and `tests/smoke_test.sh` all passing.

### In Progress (Exact Files & Line State)
- None on `main` — Gate 0 bootstrap is complete and clean.

### What Is Broken / Failing Tests
- **0 failing tests.**
- 4 station acceptance tests in `tests/test_contracts_and_guards.py` are intentionally marked `@pytest.mark.xfail(strict=False, reason="Pending station implementation")` until `P2`, `P3`, and `P5` implement their modules:
  1. `test_p2_landsat_scale_and_cloud_mask`
  2. `test_p3_what_if_10km_100_to_60_adds_4_minutes`
  3. `test_p3_internal_rbac_blocks_unauthenticated_and_wrong_role`
  4. `test_p5_gps_expires_after_120s_and_rejects_discordant_pair`

### Next 3 Concrete Steps (with Owner)
1. **`P2 (P2_David)` & `P3 (P3_Radu)` (App 1 Gate 1 Sprint, Target Nov 20):** `P2` produces real `Brazi–Buftea` M300 segments + Landsat 9 `ST_B10` Parquet on `feat/p2-eo-open`; `P3` ingests official `data.gov.ro` CFR XML for `IRN 473` on `feat/p3-internal-api`; then **`P4 (P4_Gurita)`** renders the first real segment on MapLibre on `feat/p4-internal-ui`.
2. **`P5 (P5_Cici)` (App 2 Backend — `feat/p5-public-api`):** Build schedule-first Public API (`:8002`) + authorized Infofer worker + in-memory GPS aggregator & one-way bridge against `contracts/public_api.yaml`.
3. **`P6 (P6_Maria)` (App 2 Frontend — `feat/p6-passenger-pwa`):** Build the Public Passenger Mobile-First PWA (`frontend/passenger/`) with schedule-first `IRN 473` lookup, QR onboarding, explicit GDPR consent screen, live source/staleness badges, and Synthetic Demo Replay drawer.

### Gotchas & Quota Notes
- Never commit anything inside `data/aim_space_private/` (CI & pytest leak-guard will fail immediately).
- Never report Landsat 9 thermal resolution as `30 m` (`contracts/schemas.py` rejects `native_resolution_m != 100` for `LANDSAT9_TIRS2`).
- Verify Google AI Pro / Antigravity sessions stay on **Gemini 4 Neon (Thinking: High)** and do not fall back to Flash.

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
