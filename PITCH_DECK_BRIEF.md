# ORTE — ROSPIN 2026 Pitch Deck & Video Demo Brief

**Team:** `GeoFetchCluj` (`ORTE` — Open Rail Thermal & Multi-Hazard Resilience)
**Track:** ROSPIN Satellite Data Processing Masterclass 2026 — *Enterprise Software Track*
**Format:** **5:00 PowerPoint Presentation** (9 slides, ~30–35 s/slide) + **2:00 Video Demo** (recorded live from App 1 + App 2)
**Submission:** 11 December 2026 · **Demo Day:** 12 December 2026

---

## 1. Key Verified Metrics (Cheat Sheet — Quote Only These!)

> All figures below are live-verified on `main` (`378/378` automated tests passing, `0` AIM Space files committed, 100% offline-reproducible).

| Area | Verified Number | Context / Honesty Caveat |
| :--- | :--- | :--- |
| **National Coverage** | **12,126 km** (`3,318` stretches) | Daily 1 km Sentinel-3 SLSTR (Jul 9, 2024 heatwave `25.8–50.7 °C` + automated GitHub Actions daily winter pass) |
| **Deep 100 m Corridors** | **592.2 km** (`589` segments) | `M300` (`166.4 km`, `IRN 473`) · `M800` (`225.4 km`, `IR 1581`) · `M500` (`200.4 km`, `IR 1661`) |
| **Landsat 9 Resolution** | **100 m native (30 m grid)** | **Never say "30 m"**; two 7 cm rail heads = **0.14%** of a 100 m pixel (never call LST "measured rail temperature") |
| **Buffer Sensitivity Audit** | **`0.523 °C`** mean `\|Δ\|` | 100 m vs. 250 m corridor buffer audit on M300 DAY passes (`P95 = 1.405 °C`) |
| **AI Thermal Sharpening** | **`2.845 → 1.142 °C` RMSE (`+59.9%`)** | 3-seed deep MLP `(128, 64, 32)` (`R² = 0.976`, `MAE = 0.850 °C`) on `100,000` open pixels (18 physics features incl. solar hillshade), 5-fold `10×10 km` Spatial Block CV, **ZERO AIM Space data**; `580/589` segments (`98.5%`) |
| **National Train Fleet** | **1,230 official CFR trains** | `OGL-ROU-1.0` CFR 2025–2026 XML (`1,870` OSM stations), snapped to curved tracks via A* graph (**`0.000 km` median error**) |
| **Multi-Hazard Screening** | **6 independent layers** | Zero black-box averaging; **`57/166`** M300 hotspots match `At least 2 signals active` |
| **Single-Track Cascade** | **`+10.0 min` knock-on** | `72%` of Romania is single track; `IRN 473` capped at `60 km/h` + `10 min` late delays opposing `R 3002` by `+10.0 min` |
| **Passenger PWA Battery** | **`4.0 %/hr`** measured | Real 3-phone 15-min foreground test (non-hotspot mean: iPhone 17 Pro `0%`, iPhone 15 `2%`; Galaxy A54 w/ hotspot `5%` honestly disclosed) |
| **Verification & Security** | **`378/378` tests · `13/14` live KPIs** | `0` AIM Space committed files · 100% airplane-mode offline reproducible (SHA-256 manifest) |

---

## 2. Five-Minute PowerPoint Structure (9 Slides)

Aim for **1 core takeaway + 1 crisp visual per slide** (minimal text — bullets stay ≤ 10 words, big KPI callouts readable from the back of the room).

### Slide 1 — Hook & Title (`0:20`)
- **Title:** **ORTE — Open Rail Thermal & Multi-Hazard Resilience**
- **Subtitle:** *From 1 km national satellites to 100 m corridor rail stress & privacy-first passenger tracking.*
- **Visual:** Clean hero screenshot of Romania’s 12,126 km heat-colored rail network with gliding trains.
- **Speaker Beat:** Introduce team `GeoFetchCluj`, Enterprise Track, and the 1-sentence pitch: turning free European space data + voluntary passenger phones into audit-grade railway resilience.

### Slide 2 — The Real-World Problem (`0:35`)
- **Title:** **Why European Rail Needs Space-Based Thermal & Hazard Triage**
- **3 Concrete Romanian Facts (shows real domain mastery):**
  1. **Buckling happens below official triggers:** AGIFER’s **Sîrca–Podu Iloaiei (June 29, 2022)** investigation documented track buckling at **46 °C** — below CFR’s **50 °C** summer speed-cut rule (June 24, 2025).
  2. **One slow-down cascades fast:** **72% of Romania’s rail network is single track**, so a localized heat cap quickly blocks opposing trains at passing sidings.
  3. **Heat is never alone:** The **May 28, 2025 Predeal–Timișu de Sus landslide** and winter rail pull-aparts prove operators need multi-hazard, year-round context — without expensive trackside sensors on every kilometer.

### Slide 3 — Solution Overview: Two-App Isolated Architecture (`0:35`)
- **Title:** **One National Platform, Two Strictly Isolated Security Zones**
- **Visual:** Clean architecture diagram:
  - **Zone 1 (`App 1` — Internal Ops Console, `:8001` / `:5173`):** 12,126 km national map, 3 deep 100 m corridors, AI thermal sharpening, independent multi-hazard screening, linked simulator, printable inspection briefs.
  - **One-Way Authenticated Bridge (`X-Bridge-Service-Token`):** Aggregated anonymous telemetry only (`extra="forbid"`, zero PII).
  - **Zone 2 (`App 2` — Public Passenger PWA, `:8002` / `:5174`):** Zero Zone 1 imports, zero shared DB, zero staff credentials; all **1,230 CFR trains** + voluntary RAM-only GPS.
- **Compliance Callout:** Built for **NIS2** (`OUG 155/2024` & `Law 124/2025`) and **GDPR** isolation from day one.

### Slide 4 — Multi-Scale Earth Observation & Scientific Honesty (`0:40`)
- **Title:** **Tiered Satellite Monitoring — Zero Fake Precision**
- **Visual:** Two-tier funnel (`Daily 1 km Sentinel-3 → 12,126 km` feeding into `100 m native Landsat 9 → 592.2 km across M300 / M800 / M500`) + clear vs. cloudy (Jul 25 GRAY) side-by-side thumbnail.
- **4 Scientific Guardrails That Separate ORTE From Hackathon Demos:**
  1. **Honest Resolution:** Always **100 m native (30 m grid)** — never "30 m". Two 7 cm rails are **0.14%** of a pixel, so satellite LST is *never* labeled "measured rail temperature".
  2. **Steel Rail Physics:** **Piloto et al. EN 13674-1 UIC 60** model converts weather + solar irradiance into full-sun/shade rail `°C` and axial stress (summer compressive buckling *and* winter **`+65..+86 MPa`** tensile pull-apart — updated hourly in `Today · Rail` mode).
  3. **Cloud Honesty (`< 50%` GRAY Rule):** Zero interpolation over clouds (`38.6%` clear / `61.4%` GRAY on Jul 25, 2024).
  4. **Audited Buffer Choice:** `100 m` vs. `250 m` sensitivity audit (`0.523 °C` mean `|Δ|`) proves `100 m` avoids off-corridor pixel contamination.
- **Provenance Badge Strip:** Strict 3-way separation everywhere — **`OBSERVED`** · **`MODELED`** · **`HYPOTHETICAL`**.

### Slide 5 — AI Breakthrough: Open-Data Neural Thermal Sharpening (`0:40`)
- **Title:** **Bridging the 16-Day Landsat Gap with Leak-Free AI**
- **Problem Solved:** Landsat 9 passes every 16 days (longer with clouds), while Sentinel-3 passes daily at 1 km.
- **Method:** Train exclusively on **100% open paired data** (`100,000` sampled from `722,684` paired pixels: July 9 Sentinel-3 1 km + Landsat 9 100 m + Sentinel-2 `NDVI`/`NDBI`/`NDWI`/albedo + Copernicus DEM + July 9 solar hillshade & 300 m neighborhood context — 18 coordinate-free features; **ZERO AIM Space data**, `aim_space_used = false`), validated via **5-fold `10×10 km` Spatial Block CV** (never leaky random K-fold).
- **Benchmark Bar Chart:**
  - Raw Sentinel-3 1 km: **`2.845 °C`** RMSE (`R² = 0.851`)
  - Solar-Bias Baseline: `2.828 °C` (`+0.6%`)
  - Classical TsHARP (Ridge): `1.406 °C` (`+50.6%`)
  - HistGradientBoosting: `1.224 °C` (`+57.0%`)
  - **3-Seed Deep MLP Neural Ensemble (Winner): `1.142 °C` RMSE (`MAE = 0.850 °C`, `R² = 0.976`, `+59.9%` error reduction)**
- **Impact:** Splits Brazi `#117` vs. `#118` from one `42.50 °C` S3 pixel into **`44.94 °C` (vs. `44.72 °C` L9 — `0.22 °C` error)** and **`37.30 °C` (vs. `37.84 °C` L9)**; zero-shot deployed across **`580/589` segments (`98.5%` of `592 km`)**, while keeping cloud-masked cells strictly empty.

### Slide 6 — Independent Multi-Hazard Screening & National Train Fleet (`0:35`)
- **Title:** **Zero Black-Box "Risk Scores" + All 1,230 Trains on the Rails**
- **Left — 6 Independent Physical Layers (native units preserved):**
  - Thermal LST (`°C`), Copernicus EGMS InSAR (`mm/yr`, honest `INSUFFICIENT` state + Predeal May 28, 2025 post-event context), ERA5 Rainfall (`mm`, `116.4 mm` Predeal storm), Freeze/Snow (`°C`/`%`), EMSC Seismic (native `M_L`), Sentinel-2 NDVI.
  - Transparent combinational filters: **`At least 2 signals active`** (`57/166` M300 hotspots) & **`Missing observation`**.
- **Right — National Fleet & Dispatcher Lookahead:**
  - All **1,230 official CFR trains** (`OGL-ROU-1.0`, zero CAPTCHA scraping) routed onto curved tracks via A* graph (**`0.000 km` median error**, `3.1 ms` warm poll).
  - Along-track SVG profile + **Next 15 km Ahead** lookahead + 1-click printable **Inspection Brief**.

### Slide 7 — Any-Train Linked Simulator & Decision-Support Boundary (`0:35`)
- **Title:** **From Hot Track to Single-Track Knock-On Delay in 2 Clicks**
- **Visual:** Step 1 (`Reference Cap + 4-Cap Delay Trade-Off Strip`) → Step 2 (`Single-Track Passing-Siding Space-Time Diagram`).
- **Key Points:**
  1. **Non-Binding Reference Cap:** Highlights `AGIFER 46 °C` (`−20 km/h`) and `CFR 50 °C` (`−30 km/h`) test caps alongside a 4-cap delay trade-off strip — **never auto-applied**.
  2. **Step 1 (What-If):** Segment-by-segment constant-speed lower bound (`10 km @ 100→60 km/h = +4.0 min`).
  3. **Step 2 (Single-Track DES):** Auto-links Step 1’s delay into a 3-station passing-siding simulator (`IRN 473` capped + `10 min` late → **`+10.0 min` cascade** onto opposing `R 3002`).
  4. **Regulatory Integrity:** Strictly `HYPOTHETICAL` decision support under **EU Reg. 402/2013 (CSM-RA)** — *never* automated speed orders or certified safe speeds.

### Slide 8 — Passenger Crowdsourcing & GDPR Privacy-by-Design (`0:30`)
- **Title:** **Voluntary Live Telemetry Without Trackside Hardware**
- **Visual:** Clean mobile frame of **App 2 Passenger PWA** showing the 1,230-train search pill, OpenStreetMap corridor view, and sticky red `Stop Sharing · In-RAM only` bar.
- **Privacy & Engineering Proof:**
  - Universal offline-capable search across all **1,230 CFR trains** (zero `localStorage`, automatic offline canvas fallback).
  - **Strictly in-RAM aggregation:** `60 s` sliding window, **`120 s` hard TTL expiry**, `LOW_SINGLE` suppressed (never leaks a solo passenger), `≥ 3` concordant median bridged one-way to Ops.
  - **Zero PII persisted or logged:** No raw lat/lon, user IDs, or device IDs ever touch disk or logs (**GDPR** + **ANSPDCP Dec. 174/2018** + **Law 506/2004**).
  - **Real hardware validation:** **`4.0 %/hr`** measured foreground battery drain across real phones (iPhone 17 Pro / iPhone 15; hotspot phone separately disclosed).

### Slide 9 — Proof, Governance & Commercial Roadmap (`0:30`)
- **Title:** **Audit-Ready Today, Scalable Across Europe Tomorrow**
- **4 Hard Proof Tiles:**
  - **`378 / 378`** automated CI tests (`118` Python + `246` Ops Vitest + `14` Passenger Vitest)
  - **`13 / 14`** live Jury Scoreboard KPIs (1 honest `Pending` for real-world M300 volunteer ride coverage)
  - **`100%` Offline-Reproducible** (SHA-256 locked `COMPLETE_OFFLINE_BUNDLE`, verified in airplane mode)
  - **`0` AIM Space Files Committed** (strict CI educational firewall, Section 13 credit, Jan 31, 2027 purge)
- **Automated Operations:** Live **GitHub Actions daily EO puller** (`06:17 UTC` cron) keeps Sentinel-3 & Landsat 9 fresh automatically.
- **Enterprise Business Path:** Open-core **Tier 1 SaaS** (Copernicus + USGS + OSM + open CFR/GTFS timetables) for European Infrastructure Managers (`CFR SA`, `ÖBB`, `DB InfraGO`, `SNCF Réseau`) + optional **Tier 2 commercial VHR add-on** (cleanly licensed independently of educational AIM Space data).
- **Closing line:** *"Let’s switch to our 2-minute live demo."*

---

## 3. Two-Minute Video Demo Storyboard (`0:00 – 2:00`)

### Recording Setup Checklist (Before Hitting Record)
- [ ] Run at **1080p** (clean Chrome window, bookmarks bar hidden, notifications off, ~110% browser zoom).
- [ ] Have all 4 local servers running with bridge enabled (`:8001`, `:8002` with `BRIDGE_TARGET_URL` + `BRIDGE_DEMO_REPLAY_ENABLED=true`, `:5173`, `:5174`).
- [ ] Keep **App 2 (`:5174`)** ready in a `390×844` mobile DevTools frame for the `1:30–1:50` split-screen climax.
- [ ] Ensure `Layers ▾` is on `Express` trains at the start so the national map looks crisp and uncluttered.

### Beat-by-Beat Script

| Time | What You Click / Show | Voiceover Hook (Keep It Crisp!) |
| :--- | :--- | :--- |
| **`0:00 – 0:22`** | **National Map (`Macro`):** Show all **12,126 km** colored by 1 km Sentinel-3 + Express trains gliding on curved tracks → click **`Latest S3`** (frost-blue winter pass from GitHub Actions daily refresh) → switch back to **`9 Jul 2024`** → open **`Layers ▾`** and flash **`All trains`**. | *"Here is all 12,126 km of Romania’s railway network colored by 1 km Sentinel-3 surface temperature — switching seamlessly between the July 2024 heatwave and this week’s automated winter pass — with 1,230 official CFR trains locked onto curved tracks."* |
| **`0:22 – 0:48`** | Click **`M300`** (or press **`2`** for Brazi–Buftea) → click segment **`#117`** → show **`100 m native (30 m grid)`**, **`OBSERVED` LST vs. `MODELED` UIC 60 Rail °C**, and **AI Thermal Sharpening (`+59.9%` RMSE gain, `1.14 °C`)** → click **`Today · Rail`** for live winter tensile stress (`+MPa`) → press **`3`** (Jul 25 Cloud Honesty) showing **GRAY `< 50%`** segments. | *"Drilling into M300 unlocks 100 m Landsat 9, UIC 60 steel rail physics, and our open-data neural sharpener cutting 1 km thermal error by nearly 60% down to 1.14 °C. Dispatchers can toggle live hourly rail stress — and under clouds, we show honest GRAY instead of guessing."* |
| **`0:48 – 1:05`** | Press **`4`** (**Predeal Multi-Hazard**) → open **`Hazards`** tab → click **`At least 2 signals active`** (`57` hotspots) and **`Missing observation`** (honest `INSUFFICIENT` EGMS). Briefly show the **Along-Track Profile + Next 15 km Ahead** in `Inspect`. | *"No black-box risk scores: 6 physically independent layers with transparent filters, plus an along-track corridor profile highlighting the next 15 km ahead of approaching trains."* |
| **`1:05 – 1:30`** | Open **`Simulate`** tab → tap **`? How this works`** (2 s flash) → show the **non-binding AGIFER/CFR Reference Cap** (*never auto-applied*) & **4-cap delay trade-off strip** → click a cap pill → scroll to **Step 2 Single-Track DES** (`Canonical +10 min`) showing **`R 3002 +10.0 min`** knock-on on the space-time diagram. | *"In Simulate, dispatchers pick any train, see a non-binding AGIFER/CFR reference cap and delay trade-off, and immediately see single-track knock-on cascades — strictly hypothetical decision support under EU Regulation 402/2013."* |
| **`1:30 – 1:50`** | **Split screen:** **App 2 Passenger PWA (`:5174`)** beside **App 1 (`:5173`, `10:15 Peak`)** → type **`Cluj`** or **`1581`** in App 2’s 1,230-train search bar → switch to **`IRN 473`** → tap **`Try Demo Replay`** → watch the violet **`HYPOTHETICAL` `IRN 473` pin + 120 s TTL countdown** appear live on App 1! | *"On our isolated Zone 2 Passenger PWA, riders search all 1,230 CFR trains, and opt-in RAM-only telemetry bridges one-way into Ops with a 120-second GDPR auto-expiry and zero PII ever stored."* |
| **`1:50 – 2:00`** | Press **`5`** (**Metrics & Audit / Jury Scoreboard**) → hold 6 seconds on **`13/14` live KPIs**, **`4.0 %/hr`** battery drain, **`Offline reproducible: Yes`**, and **`AIM Space committed: 0 files`**. | *"Thirteen of fourteen KPIs verified live, 378 automated tests, zero AIM Space leaks, and 100% offline reproducibility for Demo Day."* |

---

## 4. Top 5 Jury Q&A Traps (And Our Exact 1-Sentence Answers)

1. **"Can’t you just tell the train driver what speed to go?"**
   → *No — under EU Regulation 402/2013 (CSM-RA), automated operational speed orders require formal safety certification, and AGIFER’s 2022 Sîrca investigation proved track can buckle at 46 °C after maintenance. ORTE strictly provides `HYPOTHETICAL` inspection priority and delay sensitivity for human dispatchers.*
2. **"Why didn’t you combine all hazards into one 0–100 risk index?"**
   → *Because averaging `°C`, `mm/yr`, `mm` of rain, and earthquake `M_L` destroys physical meaning and hides missing data. Instead, we keep every unit native and offer transparent `At least 2 signals active` and `Missing observation` filters.*
3. **"Isn’t Landsat 9 thermal 30 meters?"**
   → *No — USGS delivers `ST_B10` resampled to a 30 m grid, but its native TIRS-2 optical resolution is **100 m** (two 7 cm rails = 0.14% of a pixel). We enforce `native_resolution_m == 100` in our API contract and explicitly flag adjacent segments sharing the same 100 m pixel.*
4. **"How do you prevent passenger tracking from violating GDPR or exposing Zone 1?"**
   → *Zone 2 has zero imports, credentials, or DB links to Zone 1. Passenger GPS stays strictly in RAM for 60 s, auto-expires at 120 s, suppresses single-device reports (`LOW_SINGLE`), never logs or saves raw coordinates/IDs, and pushes only `extra="forbid"` aggregated payloads one-way.*
5. **"Did you use AIM Space VHR data to train your AI model or build your commercial pitch?"**
   → *Zero — our MLP thermal sharpener trains 100% on open Copernicus Sentinel-3, Sentinel-2, Copernicus DEM, and USGS Landsat 9 (`aim_space_used = false`), and our CI leak-guard enforces `0` committed AIM Space files with a hard Jan 31, 2027 local purge.*
