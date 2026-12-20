## Summary

<!-- Describe what this PR changes, why it is needed, and link any related issue or decision ID (e.g., D-90). -->

## Scope & Architecture Impact

- [ ] Zone 1 Internal Platform (`backend/internal_api/`, `backend/simulator/`, `frontend/internal/`)
- [ ] Zone 2 Public Passenger PWA (`backend/public_api/`, `frontend/passenger/`)
- [ ] EO / Physics Pipeline (`pipeline/`, `data/processed/`)
- [ ] Frozen Contracts / Governance / CI (`contracts/`, `tests/`, `.github/`, docs)

## Scientific, Legal & Safety Checklist (Mandatory)

- [ ] **Thermal Honesty:** No satellite LST labeled as "measured rail temperature"; Landsat 9 reported strictly as `100 m native (30 m grid)`; `< 50.0%` clear sky renders GRAY (`lst_median_c = null`).
- [ ] **3-Way Provenance:** `OBSERVED`, `MODELED`, and `HYPOTHETICAL` labels and distinct circulation vs. satellite dates preserved.
- [ ] **No Safety Commands:** Uses *"inspection priority"* / *"hypothetical scenario cap"* — never *"certified safe speed"* or *"operational speed order"*.
- [ ] **Independent Hazards:** No black-box multi-hazard averaging across incompatible physical units.
- [ ] **Zone Isolation & GDPR:** Zero `backend.internal_api` imports in `backend/public_api/`; zero PII persisted to disk, browser storage, or logs.
- [ ] **AIM Space Firewall:** Zero files inside `data/aim_space_private/` (except `.gitkeep`) and zero raw satellite archives tracked.

## Verification

- [ ] `./tests/smoke_test.sh` (`ruff` 0 errors + Python CI suite green)
- [ ] `cd frontend/internal && npm test && npm run build` (if touching App 1)
- [ ] `cd frontend/passenger && npm test && npm run build` (if touching App 2)
