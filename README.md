<div align="center">
  <img src="docs/assets/orte-logo.svg" alt="ORTE Logo" width="76" height="76" />
  <h1>ORTE — Operational Railway Thermal &amp; Resilience Engine</h1>
  <p>
    <strong>Satellite-driven thermal inspection prioritization, independent multi-hazard screening, and GDPR-isolated passenger telemetry for European railway networks.</strong>
  </p>

  <p>
    <a href="#recognition--pilot-status"><img src="https://img.shields.io/badge/ROSPIN%202026-Winner%20(Top%205)-0f2942?style=flat-square" alt="ROSPIN 2026 Winner" /></a>
    <a href=".github/workflows/ci.yml"><img src="https://img.shields.io/badge/Tests-418%2F418%20Passing-059669?style=flat-square" alt="Tests Passing" /></a>
    <a href="pyproject.toml"><img src="https://img.shields.io/badge/Python-3.11%2B%20(uv)-1e5fa8?style=flat-square" alt="Python 3.11+" /></a>
    <a href="frontend/internal/package.json"><img src="https://img.shields.io/badge/Frontend-React%20%2B%20MapLibre-0284c7?style=flat-square" alt="React + MapLibre" /></a>
    <a href="SECURITY.md"><img src="https://img.shields.io/badge/Privacy-GDPR%20%26%20NIS2%20by%20Design-7c3aed?style=flat-square" alt="GDPR & NIS2 by Design" /></a>
    <a href="data/processed/manifest.json"><img src="https://img.shields.io/badge/Offline%20Bundle-SHA--256%20Verified-334155?style=flat-square" alt="Offline Bundle Verified" /></a>
  </p>

  <p>
    <a href="#visual-showcase">Screenshots</a> ·
    <a href="#system-architecture">Architecture</a> ·
    <a href="#verified-benchmarks">Benchmarks</a> ·
    <a href="#quick-start">Quick Start</a> ·
    <a href="#scientific-safety--regulatory-guardrails">Safety &amp; Compliance</a> ·
    <a href="#enterprise-pilot-roadmap">Pilot Roadmap</a>
  </p>
</div>

<br />

<p align="center">
  <img src="docs/screenshots/01-national-overview.png" alt="ORTE National 12,126 km Railway Thermal Overview and Live Fleet" width="100%" />
  <br />
  <em>App 1 (Internal Staff Console): 12,126 km Romanian railway network mapped with Sentinel-3 1 km surface temperatures, real-time UIC 60 modeled rail stress, EMSC seismic context, and live rail-snapped CFR Călători trains.</em>
</p>

---

## Executive Summary

Continuous welded rail (CWR) tracks expand in summer heat and contract in winter frost. When thermal stress exceeds track lateral resistance—especially following recent maintenance—tracks can buckle even below blanket operational thresholds. In the **June 29, 2022 Sîrca–Podu Iloaiei** derailment investigated by **AGIFER**, lateral track buckling occurred at **46 °C** rail temperature (below CFR's 50 °C summer heat measure), delaying 13 passenger trains.

Across Romania's **10,615+ km** railway network (of which ~7,600 km is single track), permanent trackside thermometry covers only a fraction of the network. **ORTE** bridges this visibility gap with **zero trackside hardware**, combining free Copernicus & USGS thermal earth observation, rail heat-balance physics, and official open railway timetables into two strictly isolated enterprise applications:

1. **Zone 1 — Internal Staff Operations Console (`:8001` / `:5173`):** Gives infrastructure engineers and dispatch analysts national 1 km thermal triage (**12,126 km** / `3,318` stretches), deep **100 m** corridor inspection across **`M300`**, **`M800`**, and **`M500`** (`592.2 km` / `589` segments), physics-informed neural thermal sharpening, independent 5-layer multi-hazard screening, and hypothetical delay-cascade simulators.
2. **Zone 2 — Isolated Public Passenger PWA (`:8002` / `:5174`):** Gives passengers an instant-load, QR-accessible All-Romania live train radar (`1,076` official 2026–2027 CFR Călători trains) with optional, strictly RAM-only crowdsourced GPS that crosses into Zone 1 exclusively as zero-PII aggregated telemetry.

### Recognition & Pilot Status

- **ROSPIN Satellite Data Processing Masterclass 2026 — Winner (Top 5, Enterprise Software Track)** by **Team GeoFetch**.
- **Current Release (`v1.1.0`):** Active **2026–2027 CFR Călători timetable** (`2026-12-13` – `2027-12-11`), automated daily Copernicus/USGS EO refresh via GitHub Actions, SHA-256 verified offline bundle (`COMPLETE_OFFLINE_BUNDLE`), and **`418/418`** automated tests passing.
- **Regulatory Positioning:** ORTE is a **decision-support and inspection-prioritization pilot**. It never issues automated operational speed restriction orders; operational deployment requires calibration and formal **EU Regulation 402/2013** (CSM-RA) assessment.

---

## Visual Showcase

### App 1 — Internal Staff Operations Console

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/02-corridor-100m-thermal.png" alt="Deep 100 m M300 Brazi–Buftea Thermal Inspection" />
      <br />
      <strong>Deep 100 m Corridor Thermal Inspection (M300 Brazi–Buftea)</strong><br />
      <sub>Landsat 9 C2 L2SP 100 m native surface temperature paired with Piloto et al. UIC 60 modeled rail temperature, shared-pixel disclosure, along-track thermal profile with AGIFER 46 °C / CFR 50 °C markers, and 15 km ahead-of-train lookahead.</sub>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/03-cloud-gray-honesty.png" alt="Cloud-Occluded GRAY Insufficient Data Honesty Screen" />
      <br />
      <strong>Honest Uncertainty: Cloud-Occluded <code>GRAY</code> Rule</strong><br />
      <sub>Any segment with <code>&lt; 50.0%</code> clear-sky pixel coverage returns <code>lst_median_c = null</code> and renders in explicit <strong>GRAY (Insufficient Data)</strong> rather than interpolating or fabricating values through clouds.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/04-multihazard-screening.png" alt="Independent 5-Layer Multi-Hazard Screening on Predeal–Timișu de Sus" />
      <br />
      <strong>Independent Multi-Hazard Screening (Predeal–Timișu de Sus)</strong><br />
      <sub>Copernicus EGMS InSAR, ERA5-Land rain &amp; frost, Sentinel-2 NDVI, DEM GLO-30 slopes, and EMSC seismicity kept in native physical units—never averaged into a black-box score. Transparent <code>At least 2 signals active</code> triage flags <code>57/166</code> M300 segments.</sub>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/05-hypothetical-simulator.png" alt="Hypothetical What-If Speed Cap and Single-Track DES Simulator" />
      <br />
      <strong>Linked What-If Speed Cap &amp; Single-Track DES Simulator</strong><br />
      <sub>Evaluates hypothetical delay trade-offs for any active train (with non-binding AGIFER 46 °C reference context) chained directly into a schematic 3-station single-track Discrete Event Simulator to quantify knock-on crossing delays.</sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/screenshots/06-metrics-and-audit.png" alt="Metrics and Audit Verification Scoreboard" width="100%" />
  <br />
  <em>Live Metrics &amp; Audit Scoreboard: Deterministic KPIs cross-checked in-browser against Zone 1 backend artifacts (coverage, archive age, 100 m vs 250 m buffer sensitivity, simulator benchmarks, measured PWA battery drain, and zero-leak verification).</em>
</p>

### App 2 — Isolated Public Passenger PWA

<table>
  <tr>
    <td width="38%" align="center" valign="top">
      <img src="docs/screenshots/07-passenger-pwa-radar.png" alt="ORTE Public Passenger PWA All-Romania Live Train Radar" width="320" />
    </td>
    <td width="62%" valign="top">
      <h4>Zero-Coupling Mobile Passenger Experience</h4>
      <ul>
        <li><strong>All-Romania Live Train Radar:</strong> Real-time rail-snapped visualization of <strong>1,076 official 2026–2027 CFR Călători trains</strong> across Romania with Express/All filtering, diacritic-insensitive search across all station stops, and curved OSM track routing.</li>
        <li><strong>Schedule-First Utility at Zero Contributors:</strong> Works immediately on every Romanian route from committed official <code>OGL-ROU-1.0</code> timetables—zero CAPTCHA scraping or brittle screen-scraping.</li>
        <li><strong>GDPR Privacy-by-Design Crowdsourcing:</strong> Voluntary foreground GPS runs strictly in RAM inside Zone 2 (<code>60 s</code> sliding aggregation window, automatic <code>120 s</code> TTL expiry, <code>&gt;= 3</code> concordant devices required before promotion; single-device &amp; discordant pings never leave Zone 2).</li>
        <li><strong>Zero Browser &amp; Disk PII Persistence:</strong> Verified in automated tests to perform zero writes to disk, logs, <code>localStorage</code>, <code>sessionStorage</code>, or <code>IndexedDB</code>, with measured foreground battery drain of <code>4.00 %/hr</code>.</li>
        <li><strong>One-Way Anonymized Bridge:</strong> Pushes only schema-strict <code>AggregatedTrainTelemetry</code> (<code>extra="forbid"</code>) over a service-token authenticated endpoint to Zone 1.</li>
      </ul>
    </td>
  </tr>
</table>

---

## System Architecture

ORTE enforces a **strict two-zone security boundary** audited statically in CI (`test_public_api_never_imports_internal_api`) and verified at runtime across both APIs:

```mermaid
flowchart TB
    subgraph EO["Open Earth Observation & Physics Pipeline (Tier 1 — Open Licenses)"]
        SAT["Copernicus S3 SLSTR (1 km) · USGS Landsat 9 (100 m)<br/>EGMS InSAR · ERA5-Land · S2 L2A · DEM GLO-30 · EMSC"]
        PHY["UIC 60 railtemp Physics · Idealized CWR Stress<br/>3-Seed Residual MLP Sharpening (−59.9% RMSE)"]
        CFR["Official CFR Călători 2026–2027 XML (data.gov.ro, OGL-ROU-1.0)<br/>+ OSM Romania Rail Graph (12,126 km, 1,870 Stations)"]
        SAT --> PHY
    end

    subgraph Z1["ZONE 1 — Internal Staff Operations Platform (Authorized Staff Only)"]
        API1["backend/internal_api (FastAPI :8001)<br/>HS256 JWT RBAC · JSON Audit Log<br/>Multi-Hazard · What-If &amp; DES Simulators · Scoreboard"]
        UI1["frontend/internal (React + TypeScript + MapLibre :5173)<br/>3-Way Provenance UI (OBSERVED / MODELED / HYPOTHETICAL)"]
        API1 <-->|"HTTPS + Bearer JWT"| UI1
    end

    subgraph Z2["ZONE 2 — Public Passenger Platform (ZERO DB / Import Coupling to Zone 1)"]
        API2["backend/public_api (FastAPI :8002)<br/>Schedule-First Catalog · All-Romania Live Radar<br/>RAM-Only GPS Aggregator (60s Window · 120s TTL · Zero PII)"]
        UI2["frontend/passenger (Mobile-First PWA :5174)<br/>QR Onboarding · Live Map · Opt-In Foreground GPS"]
        API2 <-->|"HTTPS"| UI2
    end

    subgraph VHR["Tier 2 — Local Educational VHR Sandbox (Gitignored + CI-Blocked)"]
        AIM["data/aim_space_private/<br/>Non-Commercial Only · Hard Purge: 31 Jan 2027"]
    end

    PHY -->|"SHA-256 Verified Parquet/GeoJSON/PNG"| API1
    CFR -->|"Official Schedule Parquets"| API1
    CFR -->|"Public OGL-ROU-1.0 Catalog"| API2
    API2 -->|"ONE-WAY SERVICE BRIDGE<br/>POST /api/internal/telemetry/aggregate<br/>AggregatedTrainTelemetry (extra=forbid, Zero PII)"| API1
```

---

## Verified Benchmarks

Every metric below is deterministically computed from committed repository artifacts and locked in CI:

| Metric | Verified Result | Scope / Method |
| :--- | :--- | :--- |
| **National Rail Thermal Coverage** | **12,126 km** (`3,318` stretches) | Sentinel-3 SLSTR 1 km over OSM Romania rail network + daily refresh |
| **Deep 100 m Corridor Coverage** | **592.2 km** (`589` segments) | **`M300`** (`166.4 km`), **`M800`** (`225.4 km`), **`M500`** (`200.4 km`) |
| **AI Neural Thermal Sharpening** | **`−59.9%` RMSE** (`2.845 → 1.142 °C`) | 3-Seed Residual MLP, 5-fold 10 km spatial block CV, `R² = 0.9760`, `aim_space_used = false` |
| **Corridor Buffer Sensitivity** | **`0.523 °C`** median abs. delta | 100 m vs 250 m Landsat 9 buffer across 187 matched valid DAY pairs |
| **Official National Train Fleet** | **1,076 trains** (`0.000 km` median snap error) | Official 2026–2027 CFR XML (`OGL-ROU-1.0`), A* rail-graph routing |
| **Multi-Hazard Triage Calibration** | **`57 / 166`** M300 segments flagged | Independent layers (`rain >= 60 mm`, `frost <= −15 °C`, `NDVI >= 0.70`, `M_L >= 4.5`) |
| **Passenger PWA Battery Drain** | **`4.00 %/hr`** | Measured foreground non-hotspot 2-phone field session |
| **Automated Test Suite** | **`418 / 418` green** | `135` Python CI + `266` App 1 Vitest + `17` App 2 Vitest + `ruff` 0 errors |
| **Offline Reproducibility & Firewall** | **100% offline · `0` leaks** | SHA-256 `manifest.json` verified in airplane mode; CI-enforced AIM Space guard |

---

## Quick Start

**Prerequisites:** Python `3.11+`, [`uv`](https://docs.astral.sh/uv/), and Node.js `20+`.

```bash
# 1. Clone and install locked Python + Frontend dependencies
git clone https://github.com/GeoFetchCluj/ORTE.git
cd ORTE
make sync

# 2. Create local environment file (never commit .env)
cp .env.example .env

# 3. Run full enterprise verification (ruff + 135 pytest + 283 Vitest + Vite builds)
make verify

# 4. Launch all 4 services in one command (Zone 1, Zone 2, App 1, App 2)
make dev
```

Once `make dev` is running, open:

| Application / API | Local URL | Purpose |
| :--- | :--- | :--- |
| **App 1 — Internal Staff Console** | http://127.0.0.1:5173/ | Dispatcher & infrastructure engineer spatial console |
| **App 2 — Public Passenger PWA** | http://127.0.0.1:5174/ | Mobile-first passenger train radar & opt-in GPS companion |
| **Zone 1 Internal API (OpenAPI)** | http://127.0.0.1:8001/docs | Authenticated staff API (RBAC JWT + simulators + scoreboard) |
| **Zone 2 Public API (OpenAPI)** | http://127.0.0.1:8002/docs | Isolated passenger catalog, live radar & RAM-only GPS bridge |

> **100% Offline Reproducibility:** Default local configuration (`OFFLINE_DEMO_MODE=true`) runs completely offline from committed, SHA-256 verified artifacts under [`data/processed/`](data/processed/manifest.json) with zero external API keys required. Set `LIVE_CONDITIONS_DISABLE_NETWORK=true` to test strict airplane mode.

---

## Scientific, Safety & Regulatory Guardrails

All guardrails below are enforced programmatically in [`contracts/schemas.py`](contracts/schemas.py) and [`tests/test_contracts_and_guards.py`](tests/test_contracts_and_guards.py):

| Domain | Enforced Standard |
| :--- | :--- |
| **Thermal Resolution Honesty** | Landsat 9 `ST_B10` is strictly reported as **100 m native (delivered on a 30 m grid)**—never `30 m`. A rail head covers ~0.14% of a 100 m pixel; satellite LST is always labeled as corridor/surface temperature, never "measured rail temperature". |
| **Cloud Honesty (`< 50%` GRAY)** | Nearest-neighbor `QA_PIXEL` masking (bits 1, 2, 3, 4, 5, 7; `DN == 0 → NaN`). Any segment with `< 50.0%` valid coverage MUST return `lst_median_c = null` and render **GRAY (`Insufficient Data`)**. `DAY` and `NIGHT` passes are never mixed. |
| **3-Way Provenance** | Every API DTO and UI badge separates `OBSERVED`, `MODELED`, and `HYPOTHETICAL` values, keeps Train Circulation Date separate from Archived Satellite Scene Date, and keeps OSM geometric km separate from official CFR km. |
| **EU Reg. 402/2013 Safety Boundary** | Zero automated safety orders. Outputs are strictly *"inspection priority"* or *"hypothetical scenario cap"*, documenting AGIFER Sîrca (`46 °C`) vs CFR (`50 °C`) context and EU Regulation 402/2013 CSM-RA certification prerequisites. |
| **Independent Multi-Hazard Layers** | Physical units (`°C`, `mm/yr`, `mm`, `M_L`, `NDVI`) are never averaged into an opaque risk score. Sentinel-2 L2A is never marketed as real-time fallen-tree detection; Predeal–Timișu de Sus is presented honestly as a post-event corridor case study. |
| **GDPR, ANSPDCP & NIS2 Isolation** | Strict Zone 1 / Zone 2 separation, zero PII disk/log/storage writes, 60 s RAM window, 120 s TTL expiry, `>= 3` concordant device threshold, aligned with GDPR, ANSPDCP Decision 174/2018, Law 506/2004, and NIS2 (OUG 155/2024 & Law 124/2025). |
| **Zero Anti-Bot / CAPTCHA Bypass** | Official `data.gov.ro` `OGL-ROU-1.0` XML timetables only; live Infofer polling is disabled by default (`INFOFER_SCRAPING_AUTHORIZED=false`) and never bypasses CAPTCHA/Turnstile gates. |

---

## Repository Structure

```text
ORTE/
├── backend/
│   ├── internal_api/       # Zone 1 FastAPI (:8001) — JWT RBAC, audit log, EO/hazards, CFR ETL, rail graph
│   ├── simulator/          # Hypothetical What-If speed-cap & schematic 3-station single-track DES engines
│   └── public_api/         # Zone 2 FastAPI (:8002) — isolated catalog, live radar, RAM-only GPS aggregator
├── frontend/
│   ├── internal/           # App 1 — Internal Staff Operations Console (React + TypeScript + MapLibre GL JS)
│   └── passenger/          # App 2 — Public Passenger Mobile-First PWA (React + TypeScript + MapLibre GL JS)
├── pipeline/               # Open EO processing (L9, S3, S2, ERA5, EGMS, EMSC), UIC 60 physics, MLP sharpening
├── contracts/              # Frozen Pydantic v2 schemas, OpenAPI 3.1 specs & deterministic JSON fixtures
├── data/
│   ├── processed/          # Committed SHA-256 verified Parquet/GeoJSON/PNG artifacts + manifest.json
│   └── aim_space_private/  # Gitignored + CI-blocked local-only educational VHR sandbox (purge: 31 Jan 2027)
├── docs/                   # Enterprise assets & live application screenshots
├── tests/                  # Contract, guardrail, Zone 2 isolation, AIM Space leak-guard & smoke tests
├── .github/                # CI workflow, daily EO refresh workflow, PR & issue templates
├── Makefile                # One-command dev, lint, test, build & full verification targets
├── SECURITY.md             # Security architecture, privacy guarantees & vulnerability disclosure
├── CONTRIBUTING.md         # Engineering workflow, frozen contracts & scientific PR checklist
└── CHANGELOG.md            # Release history (v1.0.0 ROSPIN Winner -> v1.1.0 Enterprise Pilot)
```

**Core Documentation:** [`contracts/internal_api.yaml`](contracts/internal_api.yaml) · [`contracts/public_api.yaml`](contracts/public_api.yaml) · [`SECURITY.md`](SECURITY.md) · [`CONTRIBUTING.md`](CONTRIBUTING.md) · [`CHANGELOG.md`](CHANGELOG.md) · [`SUBMISSION.md`](SUBMISSION.md) · [`DECISIONS.md`](DECISIONS.md) · [`AGENTS.md`](AGENTS.md)

---

## Enterprise Pilot Roadmap

Building on our **ROSPIN 2026 Winner** prototype, the enterprise transition focuses on a **Summer 2027 Corridor Pilot** with European railway infrastructure managers and train operators:

1. **Phase 1 — Trackside Calibration & Maintenance Log Fusion (Q1–Q2 2027):**
   - Calibrate the UIC 60 `railtemp` model against real infrastructure-manager trackside thermometers on **M300** (Brazi–Buftea & Predeal).
   - Integrate track maintenance & tamping records (addressing the primary **Sîrca** root cause: freshly worked track with elevated buckling susceptibility).
   - Connect an authorized, contract-backed real-time operator train feed (replacing timetable-only modeling for live delays).
2. **Phase 2 — National 100 m Scaling & Winter Resilience (Q3–Q4 2027):**
   - Extend 100 m neural thermal sharpening and multi-hazard corridors across the full Romanian rail network, plus winter cold-snap rail fracture / frost-heave screening.
   - Deliver containerized production deployment (Docker/Helm, Postgres/PostGIS + TimescaleDB for Zone 1, Redis-backed volatile RAM store for Zone 2) and SSO/OIDC enterprise auth.
3. **Phase 3 — EU Regulation 402/2013 & Pan-European Expansion (2028+):**
   - Conduct formal **EU Regulation 402/2013 (CSM-RA)** safety assessment alongside infrastructure managers prior to any operational dispatch integration.
   - White-label App 2 Passenger PWA for national and private EU railway operators.

---

## Data Licensing, Attribution & AIM Space Educational Firewall

### Tier 1 — Open Core Datasets (Commercial & Pilot Safe)

| Dataset | Provider | License / Terms |
| :--- | :--- | :--- |
| CFR Călători 2026–2027 Train Timetables (XML) | `data.gov.ro` CKAN API / SNTFC CFR Călători S.A. | `OGL-ROU-1.0` |
| Railway Centerlines & Station Geometry | OpenStreetMap Contributors | `ODbL 1.0` |
| Sentinel-3 SLSTR LST, Sentinel-2 L2A, EGMS InSAR, CLMS SWI/FSC, DEM GLO-30 | European Union / Copernicus | Free & Open (`CC BY 4.0` / Copernicus License) |
| Landsat 9 Collection 2 Level-2 (`ST_B10`) | USGS / NASA (independently downloaded via EarthExplorer) | Public Domain (USGS) |
| ERA5-Land / Open-Meteo Meteorology | ECMWF / Copernicus C3S / Open-Meteo | `CC BY 4.0` |
| Seismic Events (`FDSN`) | EMSC-CSEM | `CC BY 4.0` |

### Tier 2 — AIM Space Educational Firewall (Strictly Non-Commercial, Local-Only)

> **MANDATORY NOTICE:** All imagery and vectors sourced from `AIM-Space_EO_Data_*.zip` (`00_Starter`, `01_KOMPSAT-3A`, `02_Pleiades-Neo`, `05_KOMPSAT-2`, Parcul Grozăvești tree crowns) and any derived clips, tiles, or ML weights remain strictly inside local-only `data/aim_space_private/` (gitignored and CI-blocked). Zero AIM Space files are committed to this repository, used in Tier 1 neural sharpening, or included in commercial/pilot deliverables.
>
> **HARD PURGE DEADLINE: 31 JANUARY 2027** — all local educational copies and derived artifacts must be permanently deleted on or before this date.

<details>
<summary>Mandatory Section 13 Credits (Required Whenever Local Educational VHR Showcase Is Displayed)</summary>

| Dataset | Mandatory Attribution Text |
| :--- | :--- |
| **All AIM Space Packs** | `"Data © AIM Space, provided for educational use in the ROSPIN Satellite Data Processing Masterclass 2026"` |
| **KOMPSAT-3A** (0.55 m / 2.2 m) | `"© KARI, Distributed by CONTEC / AIM Space — Educational use only (ROSPIN 2026)"` |
| **Pleiades Neo** (0.30 m) | `"© Airbus DS 2023, Distributed by AIM Space — Educational use only (ROSPIN 2026)"` |
| **SPOT 7** (1.5 m) | `"© Airbus DS 2021, Distributed by AIM Space — Educational use only (ROSPIN 2026)"` |
| **KOMPSAT-2** (1 m / 4 m, Sighișoara) | `"© KARI 2011, Distributed by AIM Space — Educational use only (ROSPIN 2026)"` |

</details>

---

## Team GeoFetch

Developed by **Team GeoFetch** for the **ROSPIN Satellite Data Processing Masterclass 2026** (*Winner, Top 5 — Enterprise Software Track*):

- **System Architecture, Contracts, CI & Integration:** Vlad (`P1`)
- **Earth Observation, Rail Physics & Neural Sharpening:** David (`P2`)
- **Internal Operations API, RBAC & Delay Simulators:** Radu (`P3`)
- **Internal Staff Operations Console (React + MapLibre):** Gurita (`P4`)
- **Isolated Public Passenger API & Zero-PII GPS Bridge:** Cici (`P5`)
- **Mobile-First Passenger PWA & Live Radar UX:** Maria (`P6`)
