# DEMO_SCRIPT.md — Timed 5-Minute Demo Day Pitch & Jury Q&A

> **Event:** ROSPIN Satellite Data Processing Masterclass 2026 — **Demo Day: December 12, 2026**
> **Total Target Time:** **4 min 45 s** (Hard limit: **5 min 00 s** — 15 s safety buffer!)
> **Split:** **3:00 Live Two-App Demo** + **2:00 Science, Compliance & Enterprise Pitch**
> **Mode:** **100% Airplane-Mode Safe** (pre-load `http://127.0.0.1:5173/` and `http://127.0.0.1:5174/` side-by-side before stepping on stage; works identically with or without Wi-Fi!)

---

## Pre-Stage 60-Second Checklist
1. Boot all 4 local processes (`:8001`, `:8002`, `:5173`, `:5174`) with `OFFLINE_DEMO_MODE=true`.
2. Open **Tab 1:** `http://127.0.0.1:5173/` (App 1 Ops Console, `Role = analyst`, Story `1` Romania Overview, `Online basemap` ON if Wi-Fi works or OFF if in airplane mode).
3. Open **Tab 2:** `http://127.0.0.1:5174/` (App 2 Passenger PWA, resized to mobile width or next to Tab 1, on `IRN 473 · M300`).
4. Confirm zero console errors and that keyboard focus is on App 1 (`1`–`5` shortcuts work cleanly).

---

## Part 1 — Live Application Demo (0:00 – 3:00)

### 0:00 – 0:25 | Hook & National Macro Triage (Story `1`)
- **Action:** Stand on **Story `1` (Romania Overview)**. Hover over a couple of glowing hotspots (e.g., Roșiori Nord `50.7 °C` / Ploiești `49.1 °C`).
- **Say:** *"Summer rail buckling forces blanket speed caps across Romania, while winter cold-fractures and landslides hit mountain passes. Meet **ORTE** — an offline-reproducible EO resilience platform covering **all 12,126 km** of Romania's railway network at 1 km Sentinel-3 resolution, drilling down to **592 km across M300, M800, and M500** at 100 m Landsat 9."*
- **Action (0:20):** Click **`Latest S3 · 22 Nov`** in the bottom-left pill (map flips instantly from blazing July 9 heatwave to crisp frost-blue/cyan November winter!).
- **Say:** *"With our automated daily EO puller and physical temperature palette, dispatchers compare the July 2024 heatwave against our latest winter Sentinel-3 pass in one click — and every cloud-covered stretch stays honestly **GRAY dashed**, never guessed."*

### 0:25 – 1:10 | Deep Corridor + AI Neural Thermal Sharpening (Key `2`)
- **Action:** Press **`2`** (*Brazi–Buftea heatwave*). Point to `M300_SEG_117` (`44.7 °C OBSERVED`, `HIGH 100% clear`), the purple `shared_pixel_group` callout, and click **`See the Brazi sub-pixel proof (#117 vs #118)`**.
- **Say:** *"Satellite LST is corridor surface temperature — two steel rail heads occupy only 0.14% of a 100 m Landsat 9 pixel, so we never fake 'measured rail temperature.' Instead, we pair observed LST with an audited UIC 60 physics model and a **2-layer residual MLP neural network** trained strictly on 25,000 open Copernicus/USGS pixels — zero AIM Space data — validated with 10 km 2D Spatial Block Cross-Validation. Look at Brazi `#117` vs `#118`: inside ONE `42.50 °C` 1 km Sentinel-3 cell, our neural net splits them to `43.92 °C` vs `36.94 °C`, cutting error by **51.4%** down to `1.38 °C` RMSE across 581/589 segments."*
- **Action (1:00):** *(If online)* Click **`Today · Rail MODELED`** for 5 seconds to show live winter tensile steel stress (`+60 to +79 MPa TENSILE_WINTER`), then click back to `Satellite OBSERVED`. *(If offline, skip smoothly — saves 5 s!)*

### 1:10 – 1:35 | Scientific Honesty Under Clouds (Key `3`)
- **Action:** Press **`3`** (*Cloud honesty — July 25 scene*).
- **Say:** *"When clouds roll over Brazi–Buftea on July 25, every segment with under 50% clear sky returns `null` and renders **GRAY Insufficient Data**. Notice the sharpening card also refuses to run on cloudy pixels — zero hallucinated thermal numbers."*

### 1:35 – 2:10 | Independent Multi-Hazards & Hypothetical Simulators (Key `4` + `Simulate`)
- **Action:** Press **`4`** (*Predeal hazards* — May 28, 2025 landslide corridor). Click **`At least 2 signals active` (`57/166`)**.
- **Say:** *"On Predeal–Timișu de Sus — site of the May 2025 landslide — we never average incompatible units into a black-box risk score. Rain (`mm`), frost (`°C`), NDVI, EMSC seismic (`M_L`), and EGMS ground motion stay physically separate, with transparent multi-signal filtering."*
- **Action (1:52):** Click **`Simulate`** tab → run What-If (`10 km` at `100 → 60 km/h` = **`+4.0 min`**) and point to the **Single-Track DES** space-time diagram (`+10.0 min` knock-on cascade onto opposing `R 3002`).
- **Say:** *"Because 72% of Romania's network is single track, our **HYPOTHETICAL** What-If and Discrete Event Simulators quantify delay cascades — explicitly labeled as scenario caps, never automated safety orders under EU Regulation 402/2013."*

### 2:10 – 2:40 | Zone 2 Public Passenger PWA & GDPR Bridge (Tab 2 → Tab 1 `Trains`)
- **Action:** Switch to **Tab 2 (`http://127.0.0.1:5174/`)**. Show **3-train official CFR picker** (`IRN 473`, `IR 1581`, `IR 1661` working at `0` GPS users), tap **`Demo & QR` → `Run Brazi–Buftea Demo Replay`** (`HYPOTHETICAL` violet badge). Switch back to **Tab 1 → `Trains` tab** to show the live bridged **App 2 → App 1 Telemetry Banner** (`age / 120s GDPR TTL`).
- **Say:** *"Our isolated Zone 2 Passenger PWA works schedule-first at zero users from official `data.gov.ro` CFR XML, with zero database access to Zone 1. Consented passenger GPS is aggregated strictly in RAM, auto-expires in 120 seconds, and crosses a one-way PII-rejecting bridge (`extra="forbid"`) into Zone 1."*

### 2:40 – 3:00 | Jury Scoreboard Proof (Key `5`)
- **Action:** Press **`5`** (*Jury Scoreboard*).
- **Say:** *"Every claim is auditable on our live Jury Scoreboard: `592 km` deep coverage, `0.523 °C` 100 m vs. 250 m buffer sensitivity, `−51.4%` neural sharpening RMSE, `offline_reproducible: true` via SHA-256 manifest, and **0** committed AIM Space files across **235 automated tests**."*

---

## Part 2 — Science, Compliance & Enterprise Pitch (3:00 – 4:45)

### 3:00 – 3:45 | Slide 1–2: Why ORTE Wins Scientifically & Legally
- **Three-Way Provenance Everywhere:** `OBSERVED` (USGS L9, Copernicus S3/S2/DEM, CFR `OGL-ROU-1.0`) vs. `MODELED` (UIC 60 `railtemp`, 2-layer MLP sharpening) vs. `HYPOTHETICAL` (What-If, Single-Track DES, Demo Replay).
- **Real Railway Physics & Safety:** CFR's `50 °C` summer measure is not an absolute buckling floor — AGIFER documented buckling at **`46 °C`** at Sîrca–Podu Iloaiei (June 2022) after track works. Automated speed orders require **EU Regulation 402/2013 (CSM-RA)** certification, so ORTE strictly outputs inspection priorities & scenario caps.
- **GDPR, NIS2 & AIM Space Firewall:** Zero PII persisted or logged (GDPR Arts. 5/25/35, ANSPDCP Dec. 174/2018, Law 506/2004, NIS2 OUG 155/2024 & Law 124/2025). Open Tier 1 core is 100% commercially reusable; educational AIM Space VHR stays strictly local under `data/aim_space_private/` with Section 13 credits and hard purge on **31 Jan 2027**.

### 3:45 – 4:45 | Slide 3–4: Enterprise Value & Roadmap
- **Customer & Value:** Infrastructure managers (CFR Infrastructură, European IMs under ERA) & passenger operators save targeted inspection crew hours and reduce cascading single-track delays without deploying expensive trackside thermistors on every kilometer.
- **Zero-Hardware Rollout:** Built 100% on free open European/US space data (`< €200/mo` cloud compute for daily national refresh), scaling cleanly from Romania's `12,126 km` to any TEN-T corridor in Europe.
- **Next 6 Months:** EU-Login Copernicus EGMS L2b/L3 automated ingestion, official CFR/ARF GTFS-RT/IRIS feed integration (zero scraping), live mobile pilot on `IRN 473`, and formal EU Reg. 402/2013 safety case with an Accredited Assessment Body.
- **Close (`4:45`):** *"ORTE turns open European satellites into honest, privacy-first railway resilience — running 100% offline right here today. Thank you!"*

---

## Top 10 Jury Q&A Cheat Sheet

1. **Q: Isn't Landsat 9 thermal resolution 30 m?**
   - **A:** No — TIRS-2 is **100 m native**, resampled by USGS onto a 30 m grid. Two 7 cm rail heads occupy just `0.14%` of a 100 m pixel, which is why we enforce `native_resolution_m == 100` in Pydantic, group overlapping segments via `shared_pixel_group`, and never call satellite LST "measured rail temperature."
2. **Q: How do you prevent spatial data leakage in your neural thermal sharpening model?**
   - **A:** We used **5-fold 10 km × 10 km 2D Spatial Block Cross-Validation** (geographic checkerboard holdout — never random K-fold) over 25,000 open pixels, benchmarking 5 models side-by-side. The 2-layer residual MLP won out-of-fold at `1.384 °C` RMSE (`−51.4%` vs. raw S3) and never fills cloud-masked cells.
3. **Q: Did you use AIM Space VHR data to train your ML model?**
   - **A:** **Zero.** `aim_space_used: Literal[False]` is schema-enforced and CI-verified. All ML training uses 100% open Copernicus Sentinel-3/2, Copernicus DEM, and USGS Landsat 9 data. AIM Space data stays isolated in gitignored `data/aim_space_private/` and will be purged by Jan 31, 2027.
4. **Q: Why not output automatic speed restrictions at 50 °C?**
   - **A:** Two reasons: (1) Physics — AGIFER proved buckling can happen at **`46 °C`** after recent track maintenance (Sîrca–Podu Iloaiei, 2022) because neutral temperature `T_n` shifts; (2) Law — automated operational safety commands require formal **EU Regulation 402/2013 (CSM-RA)** certification.
5. **Q: Did Copernicus EGMS predict the May 28, 2025 Predeal–Timișu de Sus landslide?**
   - **A:** We never claim retrospective prediction without verified pre-event InSAR proof. We present Predeal–Timișu de Sus honestly as a post-event corridor monitoring case study, with our EGMS layer transparently flagged `INSUFFICIENT` (`Missing observation`) until EU-Login CSVs are ingested.
6. **Q: Why not combine all 5 hazards into one 0–100 risk score?**
   - **A:** Averaging `°C`, `mm/yr`, `mm`, `M_L`, and `NDVI` destroys physical meaning and hides missing data. Instead we preserve each layer's unit, timestamp, and confidence, and give dispatchers transparent combinational filters (`"At least 2 signals active"` and `"Missing observation"`).
7. **Q: What happens to passenger privacy if Zone 2 is compromised?**
   - **A:** Zone 2 has zero database connection, zero imports, and zero credentials for Zone 1. Raw passenger coordinates are projected to segment IDs in browser RAM, never stored in `localStorage`/disk/logs, aggregated in server RAM over a 60 s window, and auto-erased after 120 s (or instantly on `Stop Sharing`). The Zone 2→1 bridge uses `extra="forbid"` and rejects any PII field with HTTP `422`.
8. **Q: What if zero passengers share GPS on a train?**
   - **A:** App 2 is **schedule-first** — it immediately renders official CFR 2025–2026 timetables (`IRN 473`, `IR 1581`, `IR 1661`) from `data.gov.ro` (`OGL-ROU-1.0`) at `0` users, upgrading smoothly to `HIGH_CONCORDANT` GPS only when `>= 3` consenting riders agree.
9. **Q: Why didn't you scrape live delays from Infofer?**
   - **A:** `mersultrenurilor.infofer.ro` is behind reCAPTCHA/anti-bot protection. Per our legal/ethics guardrail, we never bypass CAPTCHAs; our `infofer_worker.py` is ready for an authorized non-CAPTCHA feed (`>= 60 s` backoff) and runs offline from committed snapshots on Demo Day.
10. **Q: What if the conference Wi-Fi dies during your demo?**
    - **A:** Everything you just saw runs 100% offline from our SHA-256 verified `COMPLETE_OFFLINE_BUNDLE` (`data/processed/manifest.json`), including all 12,126 km national rails, 589 deep corridor segments, neural sharpening, simulators, and all 3 CFR trains — while live Open-Meteo/EMSC cards degrade calmly to a `200 OK OFFLINE` pill.
