# DEMO_SCRIPT.md — Timed 5-Minute Demo Day Pitch & Jury Q&A

> **Event:** ROSPIN Satellite Data Processing Masterclass 2026 — **Demo Day: December 12, 2026**
> **Total Target Time:** **4 min 45 s** (Hard limit: **5 min 00 s** — 15 s safety buffer!)
> **Split:** **3:00 Live Two-App Demo** + **1:45 Science, Compliance & Enterprise Pitch (8 Slides)**
> **Mode:** **100% Airplane-Mode Safe** (pre-load `http://127.0.0.1:5173/` and `http://127.0.0.1:5174/` side-by-side with `BRIDGE_SERVICE_TOKEN` + `BRIDGE_DEMO_REPLAY_ENABLED=true`; works identically with or without Wi-Fi!)

---

## Pre-Stage 60-Second Checklist
1. Boot all 4 local processes (`:8001`, `:8002`, `:5173`, `:5174`) with `OFFLINE_DEMO_MODE=true`, matching `BRIDGE_SERVICE_TOKEN`, and `BRIDGE_DEMO_REPLAY_ENABLED=true` on `:8002`.
2. Open **Tab 1:** `http://127.0.0.1:5173/` (App 1 Ops Console, `Role = analyst`, Story `1` Romania Overview, `Trains` ON, **`10:15 Peak`** selected so all **91 active trains** across Romania are gliding cleanly on the rails).
3. Open **Tab 2:** `http://127.0.0.1:5174/` (App 2 Passenger PWA, resized to mobile width or side-by-side with Tab 1, on `IRN 473 · M300`).
4. Confirm zero console errors and that keyboard focus is on App 1 (`1`–`5` shortcuts work cleanly).

---

## Part 1 — Live Application Demo (0:00 – 3:00)

### 0:00 – 0:30 | Hook, National Macro Triage & All-Romania Live Fleet (Story `1`)
- **Action:** Stand on **Story `1` (Romania Overview)** with **`10:15 Peak`** active (91 modern circular train badges locked pixel-perfect onto the 12,126 km rail network). Hover over a glowing heat hotspot (e.g., Roșiori Nord `50.7 °C` / Ploiești `49.1 °C`) and one active train pin.
- **Say:** *"Summer rail buckling forces blanket speed caps across Romania, while winter cold-fractures and landslides hit mountain passes. Meet **ORTE** — an offline-reproducible EO resilience platform covering **all 12,126 km** of Romania's railway network and **1,230 official CFR trains** snapped directly to the curved rail tracks (`0.000 km` median error), drilling down to **592 km across M300, M800, and M500** at 100 m Landsat 9."*
- **Action (0:22):** Click **`Latest S3 · 22 Nov`** in the bottom-left pill (map flips instantly from blazing July 9 heatwave to crisp frost-blue/cyan November winter!).
- **Say:** *"With our automated daily EO puller and physical temperature palette, dispatchers compare the July 2024 heatwave against our latest winter Sentinel-3 pass in one click — and every cloud-covered stretch stays honestly **GRAY dashed**, never guessed."*

### 0:30 – 1:15 | Deep Corridor, AI Neural Sharpening, Profile Chart & 15 km Lookahead (Key `2`)
- **Action:** Press **`2`** (*Brazi–Buftea heatwave*). Point to:
  1. `M300_SEG_117` (`44.7 °C OBSERVED`, `HIGH 100% clear`), the purple `shared_pixel_group` callout, and **`See the Brazi sub-pixel proof (#117 vs #118)`**.
  2. Scroll slightly to show the **Along-Track Corridor Profile Chart** (100 m LST steps breaking honestly at hatched GRAY cloud bands + UIC 60 full-sun rail curve + AGIFER `46 °C` / CFR `50 °C` dashed lines + live `IRN 473` marker) and the **"Next 15 km Ahead of IRN 473"** Lookahead strip!
- **Say:** *"Two steel rail heads occupy only 0.14% of a 100 m Landsat 9 pixel, so we never fake 'measured rail temperature.' Instead, we pair observed LST with an audited UIC 60 physics model and a **3-seed deep residual MLP neural ensemble** trained strictly on 100,000 open Copernicus/USGS pixels across 18 physical features (including solar hillshade) — zero AIM Space data — validated via 10 km 2D Spatial Block CV. On Brazi `#117` vs `#118`, it splits one `42.50 °C` Sentinel-3 pixel into `44.94 °C` (vs. `44.72 °C` L9 — `0.22 °C` error) vs `37.30 °C` (vs. `37.84 °C` L9), cutting RMSE by **59.9%** down to `1.14 °C` across 580/589 segments. Better yet, the **Along-Track Profile** and **15 km Ahead Lookahead** automatically scan the exact hot track `IRN 473` is about to enter."*
- **Action (1:08):** Click **"Simulate 60 km/h cap ahead"** in the Lookahead strip → jumps straight to `Simulate` with `#117–#132` (`15.5 km`) pre-loaded and computes **`+8.9 min`** (`HYPOTHETICAL`)! *(If online, you can also flash `Today · Rail MODELED` for 4 s before clicking Lookahead.)*

### 1:15 – 1:35 | Scientific Honesty Under Clouds (Key `3`)
- **Action:** Press **`3`** (*Cloud honesty — July 25 scene*).
- **Say:** *"When clouds cover Brazi–Buftea on July 25, every segment below 50% clear sky returns `null` and renders **GRAY Insufficient Data** on both the map and the profile chart — and the neural sharpening card refuses to extrapolate over clouds. Zero hallucinated numbers."*

### 1:35 – 2:05 | Independent Multi-Hazards, DES Cascade & Printable Brief (Key `4` + `Simulate`)
- **Action:** Press **`4`** (*Predeal hazards* — May 28, 2025 landslide corridor). Click **`At least 2 signals active` (`57/166`)**, then point to the **Single-Track DES** (`+10.0 min` knock-on cascade onto opposing `R 3002`) and click **"Export brief"** (flashing the offline printable dispatcher report with separate dates & EU Reg. 402/2013 disclaimers).
- **Say:** *"On Predeal–Timișu de Sus — site of the May 2025 landslide — we never average incompatible units into a black-box risk score. Rain (`mm`), frost (`°C`), NDVI, EMSC seismic (`M_L`), and EGMS ground motion stay separate. Because 72% of Romania's network is single track, our **HYPOTHETICAL** What-If and DES simulators quantify delay cascades, and dispatchers can export a self-contained offline Inspection Brief — strictly inspection priorities, never automated safety orders under EU Reg. 402/2013."*

### 2:05 – 2:40 | Live Two-Zone Bridge: App 2 Passenger PWA → Moving Pin on App 1 (Tab 2 → Tab 1)
- **Action:** Switch to **Tab 2 (`http://127.0.0.1:5174/`)**. Show the **3-train official CFR picker** (`IRN 473`, `IR 1581`, `IR 1661` working schedule-first at `0` GPS users), tap **`Demo & QR` → `Run Brazi–Buftea Demo Replay`** (`HYPOTHETICAL` violet badge). Switch back to **Tab 1** — within 5 s the **Top-Bar Live Bridge HUD** pulses **`1 live · IRN 473`**! Click it to jump straight to `IRN 473`'s pulsing violet beacon gliding along `M300` with its live **`120 s` GDPR TTL countdown** and updating 15 km lookahead!
- **Say:** *"Our isolated Zone 2 Passenger PWA works schedule-first at zero users from official `data.gov.ro` CFR XML, with zero database access to Zone 1. Consented foreground GPS — measured at just **4.0% battery per hour** across unplugged non-hotspot phones — aggregates strictly in RAM, crosses our one-way PII-rejecting bridge (`extra="forbid"`), pulses live right onto the dispatcher's map, and auto-erases after 120 seconds."*

### 2:40 – 3:00 | Auditable Jury Scoreboard Proof (Key `5`)
- **Action:** Press **`5`** (*Jury Scoreboard*).
- **Say:** *"Every claim is live on our Jury Scoreboard (**13/14 KPIs measured**): `592 km` deep coverage, `0.523 °C` 100 m vs. 250 m buffer sensitivity, `−51.4%` neural sharpening RMSE, `4.0 %/hr` measured PWA battery drain, `offline_reproducible: true` via SHA-256 manifest, and **0** committed AIM Space files across **330 automated tests**."*

---

## Part 2 — Science, Compliance & Enterprise Pitch (3:00 – 4:45 · Slides 1–8)

*(Slides 1–2 can either open the 5-minute slot for 30 s before the demo, OR run as a crisp 1:45 closing deck right after the live demo — choose whichever matches the ROSPIN MC's flow!)*

- **Slide 1 — Title & Hook:** **ORTE** — *Operational Rail Thermal & Multi-Hazard Resilience Engine* (`12,126 km` National · `592 km` 100 m Deep · `1,230` Official CFR Trains · `100%` Offline-Reproducible).
- **Slide 2 — The Problem:** Summer CWR buckling (AGIFER `46 °C` Sîrca 2022 vs. CFR `50 °C` June 2025 heat measure), May 28, 2025 Predeal–Timișu de Sus landslide, and `72%` single-track delay cascades (`7,600 / 10,615 km`, CFR DRR 2026) — zero real-time trackside thermistors on most kilometers.
- **Slide 3 — Architecture & Two-Zone GDPR/NIS2 Isolation:** Clean visual diagram of Zone 1 (`:8001`/`:5173`, Staff RBAC + Audit Log) ← one-way `extra="forbid"` anonymized bridge (`120 s` RAM TTL) ← Zone 2 (`:8002`/`:5174`, Zero-DB Public Passenger PWA, `4.0 %/hr` battery).
- **Slide 4 — Honest Satellite Physics & Leak-Free AI Sharpening:** `100 m` native Landsat 9 (`0.14%` rail-head pixel fill), `< 50%` GRAY honesty, 5-fold 10 km 2D Spatial Block CV benchmark across 5 models (**3-Seed Deep Residual MLP Ensemble: `2.845 → 1.142 °C` RMSE, `−59.9%`, `R² = 0.9760`, zero AIM Space**) + Brazi `#117 vs #118` proof (`0.22 °C` error).
- **Slide 5 — Dispatcher Intelligence:** Live 1,230-train rail-snapped fleet (`0.000 km` median rail error), Along-Track Corridor Profile Chart, "Next 15 km Ahead of Train" Lookahead → 1-click What-If & Single-Track DES cascade, and Printable Offline Inspection Brief.
- **Slide 6 — Governance, Safety & Legal Firewall:** Strict 3-way provenance (`OBSERVED` / `MODELED` / `HYPOTHETICAL`), EU Reg. `402/2013` (CSM-RA) non-command boundary, GDPR/ANSPDCP Dec. 174/2018/NIS2, zero Infofer CAPTCHA scraping, and Tier 1 Open Core vs. Tier 2 Local-Only AIM Space Firewall (**Jan 31, 2027 purge**).
- **Slide 7 — Verification & Jury Scoreboard:** **13/14 live KPIs**, **`330/330` automated tests** (`99` Python + `221` Internal + `10` Passenger), `COMPLETE_OFFLINE_BUNDLE` SHA-256 lock, `0` AIM Space leaks.
- **Slide 8 — Enterprise Business Model & 6-Month Roadmap:** Zero-hardware rollout (`< €200/mo` open EO compute for daily national refresh), SaaS/license path for CFR Infrastructură & EU TEN-T infrastructure managers, 6-month roadmap (EU-Login EGMS L2b/L3, official CFR/ARF GTFS-RT/IRIS feed, `IRN 473` pilot, EU Reg. 402/2013 safety case).
- **Close (`4:45`):** *"ORTE turns open European satellites into honest, privacy-first railway resilience — running 100% offline right here today. Thank you!"*

---

## Top 10 Jury Q&A Cheat Sheet

1. **Q: Isn't Landsat 9 thermal resolution 30 m?**
   - **A:** No — TIRS-2 is **100 m native**, resampled by USGS onto a 30 m grid. Two 7 cm rail heads occupy just `0.14%` of a 100 m pixel, which is why we enforce `native_resolution_m == 100` in Pydantic, group overlapping segments via `shared_pixel_group`, and never call satellite LST "measured rail temperature."
2. **Q: How do you prevent spatial data leakage in your neural thermal sharpening model?**
   - **A:** We used **5-fold 10 km × 10 km 2D Spatial Block Cross-Validation** (geographic checkerboard holdout — never random K-fold) over 100,000 open pixels and 18 coordinate-free physical features, benchmarking 5 models side-by-side. Our 3-seed deep residual MLP ensemble won out-of-fold at `1.142 °C` RMSE (`−59.9%` vs. raw S3, `R² = 0.9760`) and never fills cloud-masked cells.
3. **Q: Did you use AIM Space VHR data to train your ML model?**
   - **A:** **Zero.** `aim_space_used: Literal[False]` is schema-enforced and CI-verified. All ML training uses 100% open Copernicus Sentinel-3/2, Copernicus DEM, and USGS Landsat 9 data. AIM Space data stays isolated in gitignored `data/aim_space_private/` and will be purged on or before Jan 31, 2027.
4. **Q: Why not output automatic speed restrictions at 50 °C?**
   - **A:** Two reasons: (1) Physics — AGIFER proved buckling can happen at **`46 °C`** after recent track maintenance (Sîrca–Podu Iloaiei, 2022) because neutral temperature `T_n` shifts; (2) Law — automated operational safety commands require formal **EU Regulation 402/2013 (CSM-RA)** certification.
5. **Q: Are those 1,230 trains on the map scraped live from Infofer?**
   - **A:** **No — zero CAPTCHA scraping.** Baseline fleet positions are **`MODELED · Timetable`** interpolated along our A* curved OSM rail graph (`0.000 km` median error) from the official `data.gov.ro` CFR Călători 2025–2026 XML (`OGL-ROU-1.0`). Only trains with `>= 3` consenting App 2 riders upgrade to **`OBSERVED · Live GPS`** (or **`HYPOTHETICAL · Demo Replay`**), auto-expiring after 120 s.
6. **Q: Did Copernicus EGMS predict the May 28, 2025 Predeal–Timișu de Sus landslide?**
   - **A:** We never claim retrospective prediction without verified pre-event InSAR proof. We present Predeal–Timișu de Sus honestly as a post-event corridor monitoring case study, with our EGMS layer transparently flagged `INSUFFICIENT` (`Missing observation`) until EU-Login CSVs are ingested.
7. **Q: Why not combine all 5 hazards into one 0–100 risk score?**
   - **A:** Averaging `°C`, `mm/yr`, `mm`, `M_L`, and `NDVI` destroys physical meaning and hides missing data. Instead we preserve each layer's unit, timestamp, and confidence, and give dispatchers transparent combinational filters (`"At least 2 signals active"` and `"Missing observation"`) plus separate un-fused keys in the exported Inspection Brief.
8. **Q: What happens to passenger privacy & phone battery in Zone 2?**
   - **A:** Zone 2 has zero DB connection, imports, or credentials for Zone 1. Raw coordinates project to segment IDs in browser RAM, never touch `localStorage`/disk/logs, aggregate in server RAM over 60 s, and auto-erase after 120 s (or instantly on `Stop Sharing`). Field-tested over 15 min foreground GPS: **`4.0 %/hr`** mean across unplugged non-hotspot phones (iPhone 17 Pro `0%`, iPhone 15 `2%`; hotspot-ON Galaxy A54 `5%` = `20%/hr` disclosed separately).
9. **Q: What if zero passengers share GPS on a train?**
   - **A:** App 2 is **schedule-first** — it immediately renders official CFR 2025–2026 timetables (`IRN 473`, `IR 1581`, `IR 1661`) from `data.gov.ro` (`OGL-ROU-1.0`) at `0` users, upgrading smoothly to `HIGH_CONCORDANT` GPS only when `>= 3` consenting riders agree.
10. **Q: What if the conference Wi-Fi dies during your demo?**
    - **A:** Everything runs 100% offline from our SHA-256 verified `COMPLETE_OFFLINE_BUNDLE` (`data/processed/manifest.json`), including all 12,126 km national rails, 1,230 CFR trains, 589 deep corridor segments, neural sharpening, profile chart, 15 km lookahead, printable brief, simulators, and the local Zone 2 → Zone 1 bridge — while live Open-Meteo/EMSC cards degrade calmly to `200 OK OFFLINE`.
