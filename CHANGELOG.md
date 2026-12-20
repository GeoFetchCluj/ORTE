# Changelog

All notable changes to **ORTE** (*Operational Railway Thermal & Resilience Engine*) are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

---

## [1.1.0] — 2026-12-20

### Added
- **Enterprise Pilot Repository Standard:** Refreshed flagship `README.md` with live production screenshots (`docs/screenshots/`), interactive Mermaid architecture diagram, pilot roadmap, and verified benchmark tables.
- **Enterprise Governance & Developer Experience:** Added `SECURITY.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, `Makefile` (`make sync`, `make dev`, `make verify`, `make build`), and `.github/` PR & issue templates.
- **Official 2026–2027 CFR Călători Timetable Rollover (`D-89`, PR #74):** Ingested the official 2026–2027 `data.gov.ro` (`OGL-ROU-1.0`, valid `2026-12-13` – `2027-12-11`) fleet (`1,076` trains, updated `IRN 473`, `IR 1581`, `IR 1661`), dynamic App 1 `defaultServiceDate()`, and refreshed SHA-256 `manifest.json` hashes.

### Changed
- **Automated Daily EO Refresh (`daily-refresh.yml`):** Updated recent Sentinel-3 SLSTR + Landsat 9 additive snapshots via GitHub Actions while preserving frozen July 2024 summer heatwave reference scenes.
- **App 1 Navigation & Inspector Polish (`PR #72`, `PR #73`):** Added universal active train search & Live Train Inspector (`D-88`), and simplified top-bar navigation by removing the demo role switcher.

---

## [1.0.0] — 2026-12-12 (ROSPIN Masterclass 2026 Winner Release)

### Highlights
- **Selected as one of the 5 Winners** of the **ROSPIN Satellite Data Processing Masterclass 2026** (*Enterprise Software Track*).
- **Zone 1 Internal Staff Ops Console (`:8001` / `:5173`):**
  - 12,126 km interactive Romanian railway thermal network (`3,318` macro stretches) + 3 deep 100 m Landsat 9 corridors (`M300`, `M800`, `M500` — `592.2 km`, `589` segments).
  - Physics-informed 3-Seed Residual MLP Thermal Sharpening (`−59.9%` RMSE, `2.845 °C → 1.142 °C`, zero AIM Space data).
  - Piloto et al. UIC 60 `railtemp` full-sun/shade model + idealized CWR axial thermal stress calculator (`−2.415 MPa/°C`, AGIFER `46 °C` / CFR `50 °C` context).
  - Independent 5-layer multi-hazard screening (Copernicus EGMS InSAR, ERA5-Land rain/frost, Sentinel-2 NDVI, DEM GLO-30 slopes, EMSC seismic) with calibrated `"At least 2 signals active"` filter.
  - Linked What-If Speed Cap + Schematic 3-Station Single-Track DES Simulator (`HYPOTHETICAL`), Along-Track Profile Chart, 15 km Train Lookahead, and Printable Dispatcher Brief.
  - Server-side JWT RBAC, structured JSON audit log, and 13/14 live Jury Scoreboard KPIs.
- **Zone 2 Isolated Public Passenger PWA (`:8002` / `:5174`):**
  - All-Romania live train radar snapped to curved OSM track geometry (`0.000 km` median error), universal diacritic-insensitive train search, and curved route rendering.
  - GDPR privacy-by-design opt-in foreground GPS aggregation strictly in RAM (`60 s` window, `120 s` TTL, `>= 3` concordant devices) with one-way zero-PII service bridge to Zone 1 and `4.00 %/hr` verified battery drain.
- **Verification:** `100%` offline reproducible (`COMPLETE_OFFLINE_BUNDLE`, SHA-256 verified), `418/418` automated tests green, zero AIM Space files committed.
