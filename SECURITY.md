# Security & Compliance Policy

**ORTE** (*Operational Railway Thermal & Resilience Engine*, developed by **Team GeoFetch**) is designed from day one for European railway infrastructure pilot deployments under strict architectural isolation, data minimization, and regulatory transparency.

---

## 1. Supported Versions

| Version | Status | Notes |
| :--- | :--- | :--- |
| `main` (`v1.1.x`) | Active | Post-ROSPIN 2026 Winner pilot baseline + official 2026–2027 CFR timetable |
| `v1.0.0` | Archived | ROSPIN Satellite Data Processing Masterclass 2026 Winner release |

---

## 2. Security & Privacy Architecture Guarantees

All controls below are enforced automatically in CI (`tests/test_contracts_and_guards.py` and `.github/workflows/ci.yml`):

1. **Strict Two-Zone Process & Data Isolation:**
   - **Zone 1 (`backend/internal_api`, `:8001`):** Authorized infrastructure staff only. Enforces server-side HS256 JWT RBAC (`viewer`, `analyst`, `admin`) with structured JSON audit logging.
   - **Zone 2 (`backend/public_api`, `:8002`):** Isolated public passenger API with **zero imports** from `backend.internal_api` (enforced via static AST check in CI), **zero access** to internal databases, and **zero** staff credentials.
   - **One-Way Anonymized Bridge:** Zone 2 may push only schema-validated `AggregatedTrainTelemetry` (`extra="forbid"`) over constant-time service-token authentication (`X-Bridge-Service-Token`).
2. **GDPR Privacy-by-Design (Zero PII Persistence):**
   - Voluntary passenger GPS is processed strictly **in RAM** (`60 s` sliding window, automatic `120 s` TTL expiry, minimum `>= 3` concordant devices required for `HIGH_CONCORDANT` promotion; single-device & discordant readings are suppressed from cross-zone broadcast).
   - Raw coordinates (`raw_lat`, `raw_lon`), `user_id`, `device_id`, and `session_id` are never persisted to disk, databases, browser storage (`localStorage`/`sessionStorage`/`IndexedDB`), or application logs.
   - Aligned with **GDPR** (Arts. 4–7, 13, 17, 25, 32, 35 DPIA), **ANSPDCP Decision 174/2018 Art. 1(1)(g)**, **Romanian Law 506/2004**, and **NIS2** (**OUG 155/2024** & **Law 124/2025**).
3. **Authorized Data Access & Zero Anti-Bot Bypass:**
   - Official timetables are sourced strictly from `data.gov.ro` (`OGL-ROU-1.0`).
   - ORTE never circumvents reCAPTCHA, Cloudflare Turnstile, or anti-bot gates on external operator portals. Live operator feed polling is disabled by default (`INFOFER_SCRAPING_AUTHORIZED=false`) and reserved exclusively for written, authorized server-side feeds.
4. **AIM Space Educational Firewall (Non-Commercial Isolation):**
   - Any third-party educational VHR imagery (`data/aim_space_private/`) is strictly gitignored and blocked by CI. Zero restricted files are tracked in this repository, and all local educational copies are subject to a hard purge deadline of **31 January 2027**.
5. **Safety Governance (EU Regulation 402/2013):**
   - ORTE is a **decision-support & inspection-prioritization pilot**. It never issues automated operational speed restriction orders or certified safety commands. Transition to operational rail safety use requires formal **EU Regulation 402/2013** (CSM-RA) assessment with the infrastructure manager.

---

## 3. Reporting a Vulnerability

If you discover a security vulnerability, privacy leak, RBAC bypass, or contract boundary issue:

1. **Do not** open a public GitHub issue containing exploit details or sensitive payloads.
2. Report privately via **GitHub Security Advisories** (*Security* → *Advisories* → *Report a vulnerability*) or contact the repository maintainers directly.
3. Include:
   - Affected zone/component (`Zone 1 Internal`, `Zone 2 Public`, `Pipeline`, or `Frontend`).
   - Minimal reproduction steps and expected vs. actual behavior.
   - Potential impact on isolation, RBAC, or PII handling.

We aim to acknowledge reports within **48 hours** and deliver a verified fix with regression tests in CI.
