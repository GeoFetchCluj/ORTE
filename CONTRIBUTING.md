# Contributing to ORTE

Thank you for contributing to **ORTE** (*Operational Railway Thermal & Resilience Engine*). This repository follows an enterprise-grade, contract-first engineering workflow designed for safety-conscious railway infrastructure pilots.

---

## 1. Local Development Setup

**Prerequisites:** Python `3.11+`, [`uv`](https://docs.astral.sh/uv/), and Node.js `20+`.

```bash
# 1. Sync locked Python environment and frontend dependencies
make sync

# 2. Copy environment template (never commit .env)
cp .env.example .env

# 3. Verify everything passes locally (ruff + 135 pytest + 283 Vitest)
make verify

# 4. Launch all 4 services (Zone 1 :8001, Zone 2 :8002, App 1 :5173, App 2 :5174)
make dev
```

---

## 2. Branching & Pull Request Workflow

1. Never push directly to `main`. Branch from up-to-date `origin/main` using conventional prefixes:
   - `feat/<scope>-<short-description>`
   - `fix/<scope>-<short-description>`
   - `docs/<scope>-<short-description>`
2. Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat(api): ...`, `fix(pipeline): ...`, `docs(readme): ...`).
3. Keep PRs focused, small, and backed by automated tests (no network-dependent tests in CI).
4. **Frozen Contracts Rule:** `contracts/schemas.py`, `contracts/internal_api.yaml`, and `contracts/public_api.yaml` are the single source of truth. Any schema change MUST update `contracts/fixtures/` and `tests/test_contracts_and_guards.py` in the same PR.

---

## 3. Quality Gates (Required Before Merge)

Every PR must pass **100%** of checks with zero weakened assertions:

```bash
# Python lint + contracts + guardrails + leak-guard (135 tests)
./tests/smoke_test.sh

# App 1 Internal Console (266 Vitest + TypeScript + Vite build)
cd frontend/internal && npm test && npm run build

# App 2 Public Passenger PWA (17 Vitest + TypeScript + Vite build)
cd frontend/passenger && npm test && npm run build
```

---

## 4. Non-Negotiable Scientific, Legal & Safety Review Checklist

Pull requests violating any rule below will be rejected:

- **Thermal Resolution Honesty:** Never label satellite LST as "measured rail temperature" or report Landsat 9 thermal resolution as `30 m` (it is **100 m native** delivered on a 30 m grid). Segments with `< 50.0%` clear-sky coverage MUST set `lst_median_c = None` and render **GRAY (`Insufficient Data`)**. Never mix `DAY` and `NIGHT` passes.
- **3-Way Provenance Separation:** Every API payload and UI view MUST separate `OBSERVED`, `MODELED`, and `HYPOTHETICAL` values, and keep Train Circulation Date separate from Archived Satellite Scene Date.
- **No Automated Safety Commands:** Use *"inspection priority"* and *"hypothetical scenario cap"* — never *"certified safe speed"* or *"automatic speed order"*.
- **No Black-Box Hazard Averaging:** Keep all hazard layers independent in physical units (`°C`, `mm/yr`, `mm`, `M_L`, `NDVI`). Never average them into a single opaque risk index.
- **Two-Zone & GDPR Isolation:** `backend/public_api/` must have zero imports from `backend.internal_api`, zero PII persistence, and strictly in-memory GPS aggregation (`60 s` window, `120 s` TTL, `>= 3` concordant devices).
- **AIM Space Firewall:** Never commit any file inside `data/aim_space_private/` (except `.gitkeep`) or any raw satellite GeoTIFF/JP2/ZIP archives.

For full agent and governance specifications, see [`AGENTS.md`](AGENTS.md) and [`DECISIONS.md`](DECISIONS.md).
