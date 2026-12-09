# PITCH_DECK_BRIEF.md — ORTE Demo Day Story & Slide Blueprint (12 December 2026)

> **What this is:** Complete slide-by-slide storytelling content (headline, on-screen visual, color progression, and spoken script) + 2-minute video demo storyboard + Q&A backup slides + honesty checklist. Ready to hand to your team or paste straight into a slide generator (`Claude Opus + pptx` / PowerPoint / Figma / Canva).
>
> **Time Budget (`7:00` Total):**
> - **PowerPoint Presentation:** **`5:00` hard limit** → **13 slides paced to `4:45`** (`15 s` natural breathing buffer).
> - **Recorded / Live Video Demo:** **`2:00` separate slot** (plays seamlessly either **right after Slide 4** on the red heatwave transition *or* **right after Slide 13** — check organizer preference).
>
> **Story & Color Spine:** One real Romanian summer day, hour by hour — **Pale Morning Yellow (`06:00`) → Warm Orange (`14:00 · 46 °C`) → Deep Alert Red (`17:20`) → Crisp White (`ORTE Engine & AI`) → Sudden Cloud GRAY Break (`Honesty`) → Clean Enterprise White (`Proof & Business`) → December Frost Blue (`Winter Close`)**.
>
> **Slide Rule:** Max **one bold hero number per slide** in the main deck. Every dense audit table lives in **Backup Slides `B1`–`B8`** for Q&A.

---

## Part 1 — The 5-Minute Presentation (13 Slides · `4:45` Scripted + `0:15` Buffer)

### ACT I · THE REAL SUMMER DAY (`0:00 – 1:10`)

---

#### Slide 1 · `06:00` (`0:15`) — *Background: Pale Morning Yellow*
- **Headline:** `29 June 2022. The Pașcani–Iași line. A curve near Sîrca.`
- **On screen:** Calm morning photo or clean editorial illustration of a sunlit railway curve. Small clock pill in the top corner: `06:00`.
- **Say:** *"That spring, crews repaired this curve. Modern rails are welded into one continuous steel line. When steel heats up, it wants to grow longer. It can’t — so it pushes."*
- **Fact check (do not add an air temp here):** Rails at this curve were fixed stress-free at **`+23 °C`** (AGIFER official report).

---

#### Slide 2 · `14:00 · 46 °C` (`0:15`) — *Background: Warm Orange-Red*
- **Headline:** `The air is 34 °C. The steel is 46.`
- **On screen:** Heat-haze track photo/illustration. Just two huge numbers side by side: **`34 °C` air** → **`46 °C` rail**. Clock pill: `14:00`.
- **Say:** *"An ordinary summer afternoon for us. For the steel, twenty-three degrees above the temperature it was laid at — building invisible compressive force inside the curve."*

---

#### Slide 3 · `17:20` (`0:20`) — *Background: Deep Alert Red*
- **Headline:** `The track moved 9 centimetres sideways. 11 wagons rolled over.`
- **On screen:** Deep red background + licensed/editorial illustration of a buckled curve & derailed freight wagons (no unlicensed press photos). Caption: *Sîrca–Podu Iloaiei, 29.06.2022 — AGIFER Investigation Report.*
- **Say:** *"Luckily, it was an empty freight train and nobody was hurt. Still, thirteen passenger trains were stuck behind it for over twenty-three hours of combined delay. And here is the catch: CFR’s summer heat rules start at 50 degrees. This rail buckled at 46."*

---

#### Slide 4 · `17:21 · Who Was Watching?` (`0:20`) — *Background: Deep Red → Warm Split*
- **Headline:** `Everyone was guessing.`
- **On screen:** Two minimal illustrative characters (clearly illustrated, no real names or photos):
  - **Left — The Dispatcher:** *"Twelve thousand kilometres of track, almost no sensors. Where do I send inspectors first?"*
  - **Right — The Passenger:** *"My train is late. Why? Where is it?"*
- **Say:** *"Every single day, European satellites fly over every kilometre of Romanian railway. The data is free. Nobody was using it for the rails. So we built **ORTE**."*
- *(Note: If organizers allow the 2-minute video mid-deck, launch it right here — App 1 opens directly on the red July heatwave map so the color carries straight through! Otherwise flow straight into Slide 5.)*

---

### ACT II · HOW ORTE SEES (`1:10 – 2:45`)

---

#### Slide 5 · Architecture (`0:20`) — *Background: Crisp White (Red Accent)*
- **Headline:** `From space to the people who need it.`
- **On screen:** Ultra-clean 3-tier visual diagram (no tiny text):
  ```text
  Free Satellites (Heat · Ground · Vegetation) + Weather + Official CFR Timetable
                                      ↓
       ORTE Engine: Daily Refresh · AI Sharpening (100 m) · Steel Rail Physics
                  ↙                                       ↘
     Zone 1: Staff Console  ◄─── anonymous, one-way ───  Zone 2: Passenger PWA
      (Internal Ops · NIS2)        (zero PII · RAM)        (Public · GDPR)
  ```
- **Caption:** `Two strictly isolated security zones · Runs 100% offline · Zero passenger data stored.`
- **Say:** *"ORTE connects free Copernicus and USGS satellites, live weather, and official CFR timetables into one engine — then serves two completely isolated apps: an internal ops console for dispatchers, and a public passenger app that bridges anonymous crowd telemetry one-way back to operations, with zero personal data ever saved."*

---

#### Slide 6 · The AI Breakthrough (`0:30`) — *Background: Clean White (Teal/Amber Accent)*
- **Headline:** `Daily satellites are blurry. Sharp satellites are rare. Our AI bridges both.`
- **On screen:**
  - **One giant hero stat:** **`−60%`** *(thermal error cut from `2.85 °C` → `1.14 °C` RMSE, `R² = 0.976`)*
  - **Clean visual comparison (Brazi `#117` vs. `#118`):** One blurry **1 km Sentinel-3** pixel (`42.5 °C`) split by our open-data neural network into **`44.9 °C` hot ballast** vs. **`37.3 °C` shaded track** — matching real 100 m Landsat 9 (`44.7 °C`) within **`0.2 °C`**.
  - **Small honesty pill:** `100,000 open pixels · 18 physical features (incl. solar hillshade) · Geographic holdout CV · Zero AIM Space data`
- **Say:** *"Landsat gives us 100-metre thermal detail, but only once every sixteen days. Sentinel-3 passes daily, but at coarse one-kilometre blocks. So we trained a deep residual neural network strictly on open European data — including solar hillshade and vegetation — cutting 1-kilometre error by nearly sixty percent down to 1.14 degrees, validated on strict geographic holdouts."*

---

#### Slide 7 · Multi-Hazard & Single-Track Ripple (`0:25`) — *Background: Clean White (Violet Accent)*
- **Headline:** `On single track, one hot curve delays the whole corridor.`
- **On screen:**
  - **One giant hero stat:** **`72%`** *(of Romania’s rail network is single track)*
  - **Left card (No black-box score):** 6 physically separate layers (`Heat °C · Ground mm/yr · Rain mm · Freeze · Seismic M_L · NDVI`) filtered transparently by **`At least 2 signals active`**.
  - **Right card (2-Step Linked Simulator):** Pick any of **1,230 official trains** → compare non-binding AGIFER/CFR reference speed caps side by side → see the **`+10 min` knock-on cascade** onto the opposing train at the passing siding.
- **Say:** *"Heat never acts alone — remember the May 2025 Predeal landslide — so we keep six physical hazards completely separate instead of hiding them in a fake score. And because 72 percent of Romania is single track, dispatchers can test a hypothetical heat cap on any of 1,230 live-routed trains and immediately see who else waits at the next passing siding."*

---

#### Slide 8 · The Cloud Break (`0:20`) — *Background SNAPS to Cool Cloud GRAY*
- **Headline:** `When we can’t see, ORTE says “I don’t know”.`
- **On screen:** Bold hatched **GRAY `Insufficient Data (< 50% clear sky)`** map strip from the cloudy July 25 satellite pass. Underneath, **Three Non-Negotiable Promises**:
  1. **Never fake precision** — we never claim a 100 m satellite measured a 7 cm steel rail.
  2. **Never issue speed orders** — inspection priority & hypothetical scenarios only (EU Reg. `402/2013`).
  3. **Never keep passenger locations** — RAM-only, erased in 120 seconds.
- **Say:** *(Pause 1 second on the gray break)* *"In rail safety, a confident wrong answer is worse than no answer. Under clouds, ORTE shows honest gray instead of guessing — and every number is tagged Observed, Modeled, or Hypothetical."*

---

### ACT III · PROOF, COMPETITION, BUSINESS & WINTER CLOSE (`2:45 – 4:45`)

---

#### Slide 9 · Back to the Two People — Built & Verified (`0:20`) — *Background: Crisp White*
- **Headline:** `Now they can see — and it already runs today.`
- **On screen:** The **same two illustrated characters** from Slide 4, now holding their apps:
  - **Dispatcher:** *"I see the next 15 km ahead of every train, across 12,126 km of track."*
  - **Passenger:** *"I can search all 1,230 trains. My phone leaves no trace — 4%/hr battery."*
- **Bottom Proof Strip (4 crisp badges):** **`378` automated tests passing** · **`13/14` live Scoreboard KPIs** · **`100%` offline-reproducible** · **`0` AIM Space leaks**
- **Say:** *"This isn’t a mockup. Every line of Romania’s 12,126-kilometre network is live today, backed by 378 automated tests, 13 of 14 verified KPIs, real-phone battery testing at four percent per hour, and full airplane-mode reproducibility."*

---

#### Slide 10 · Competitive Edge — Why ORTE Wins (`0:25`) — *Background: Crisp White*
- **Headline:** `Others solve one slice at Tier-1 prices. ORTE unifies the whole chain on open data.`
- **On screen:** Ultra-clean 4-column comparison table (checkmarks / short tags — zero dense prose):

| | **SPATRA** *(Serbia / OHB)* | **LiveEO / SatSense** *(DB / UK)* | **Dual Inventive** *(Track IoT)* | **ORTE** |
| :--- | :---: | :---: | :---: | :---: |
| **Coverage & Cost** | 22 km R&D pilot | Multi-M€ VHR/SAR | Point sensors (high Capex) | **12,126 km · `$0` EO data** |
| **Rail Thermal + Multi-Hazard** | Summer heat only | Trees / InSAR only | Contact temp at sensor | **Summer + Winter · 6 layers** |
| **Trains & Single-Track Delay** | No | No | No | **1,230 trains + DES cascade** |
| **GDPR Passenger App → Ops** | No | No | No | **Yes (RAM-only · NIS2)** |

- **Callout pill:** *Serbia’s EU **SPATRA** pilot proved satellite thermal screening cuts unnecessary slow-speed hours by **~45%** — ORTE scales that validated concept nationwide with zero track hardware.*
- **Say:** *"We aren’t guessing the market. Serbia’s EU SPATRA pilot proved satellite thermal screening cuts unnecessary slow orders by 45 percent — on 22 kilometres. LiveEO monitors trees for Deutsche Bahn; Dual Inventive bolts costly thermometers to individual curves. ORTE is the only zero-hardware platform uniting national 100-metre AI rail physics, six hazards, single-track delay simulation, and a GDPR passenger app — and we tell operators which 20 curves out of 12,126 kilometres actually deserve physical sensors."*

---

#### Slide 11 · Business — Who Pays & Why (`0:25`) — *Background: Crisp White*
- **Headline:** `Prevention costs less than one derailment.`
- **On screen:** Clean 2-column business card:
  - **Customers:**
    - **Infrastructure Managers** (`CFR Infrastructură`, then Central/Eastern & EU networks) → **Zone 1 Ops Console** (annual subscription per km of network).
    - **Train Operators** (`CFR Călători`, private operators) → **Zone 2 Passenger PWA** (white-label passenger-info add-on).
  - **Why It Scales Cheaply:**
    - **Zero trackside hardware** to buy or maintain.
    - Open Copernicus/USGS/OSM data + automated daily refresh (**`< €100/month`** cloud compute; daily EO puller already runs free on GitHub Actions).
- **Say:** *"Infrastructure managers pay a predictable annual subscription per kilometre for targeted inspections instead of blanket heat slow-downs; operators license the passenger app under their own brand. No hardware on the track — if you have a railway and the sky above it, ORTE works."*

---

#### Slide 12 · Roadmap — The Sîrca Lesson (`0:25`) — *Background: Clean White → Pale Cool Tint*
- **Headline:** `Next summer, we want to be watching.`
- **On screen:** Crisp 2-horizon timeline:
  - **Next 6 Months (Ready for Summer 2027):**
    - Live pilot on **Bucharest–Brașov (`M300`)** with `IRN 473`.
    - **Connect track maintenance logs** — freshly repaired track is weakest in heat (*the Sîrca lesson*).
    - Calibrate rail model against trackside thermometers + connect official authorized live train feeds & EU EGMS ground motion.
  - **Scale Across Europe:**
    - Formal **EU Regulation 402/2013** safety assessment (required before operational dispatch use).
    - All of Romania at 100 m + optional Tier 2 commercial thermal/IoT feeds (`Constellr`/`Dual Inventive`) + European rollout.
- **Say:** *"Sîrca happened right after track maintenance. Connecting maintenance records to satellite heat is the very first thing we build next — starting with a Bucharest–Brașov pilot ahead of summer 2027."*

---

#### Slide 13 · The Close (`0:25`) — *Background COOLS to December Frost Blue*
- **Headline:** `Summer bends the rails. Winter cracks them. Satellites see both.`
- **On screen:** Map visibly flips from **July heatwave red** to our live **December 3 frost-blue** national Sentinel-3 pass (plus live winter tensile stress `+MPa`).
- **Big Center Line:** **`ORTE makes sure someone is looking.`**
- **Footer:** Pilot ask (`Looking for an M300 pilot partner`) · Team `GeoFetchCluj` (`P1`–`P6`) · QR code to Passenger PWA.
- **Say:** *"Summer bends welded rails; winter pulls them apart. Our daily satellite refresh already tracks both. ORTE makes sure someone is looking — now let’s watch it run live for two minutes."*

---

## Part 2 — The 2-Minute Video Demo Storyboard (`0:00 – 2:00`)

### Pre-Recording Checklist
- [ ] Record at **1080p** (clean Chrome window, no bookmarks bar, notifications off, ~110% zoom).
- [ ] Start all 4 local servers with bridge enabled (`:8001`, `:8002` with `BRIDGE_TARGET_URL` + `BRIDGE_DEMO_REPLAY_ENABLED=true`, `:5173`, `:5174`).
- [ ] Keep **App 2 (`:5174`)** open in a `390×844` mobile frame ready for the `1:30–1:50` split-screen climax.
- [ ] Start App 1 on **`National Map`** (`9 Jul 2024` heatwave + `Express` trains) so it matches the red heatwave visual transition.

| Timestamp | On-Screen Action | Spoken Narration (Tight & Natural) |
| :--- | :--- | :--- |
| **`0:00 – 0:22`** | **National Map (`Macro`):** Pan gently across **12,126 km** of heat-colored rails + gliding trains locked to curved tracks → click **`Latest S3`** (December 3 frost-blue pass from automated GitHub Actions refresh) → switch back to **`9 Jul 2024`** → open **`Layers ▾`** and briefly toggle **`All trains`**. | *"All 12,126 kilometres of Romanian railway colored by 1-kilometre Sentinel-3 thermal passes — switching between the July 2024 heatwave and our automated December winter pass — with 1,230 official CFR trains locked onto curved tracks."* |
| **`0:22 – 0:48`** | Click **`M300`** (or press **`2`**) → click **`#117` (Brazi)** → highlight **`100 m native (30 m grid)`**, **`OBSERVED` LST vs. `MODELED` UIC 60 Rail °C**, and **AI Sharpening (`44.94 °C` vs. `44.72 °C` L9, `−60%` RMSE)** → click **`Today · Rail`** (live winter tensile `+MPa`) → press **`3`** (Jul 25 Cloud Honesty) showing **GRAY `< 50%`** segments. | *"Zooming into M300 gives 100-metre Landsat 9, steel rail physics, and our neural sharpener splitting one blurry pixel within 0.2 degrees of Landsat. Dispatchers can switch to hourly live rail stress — and under clouds, ORTE shows honest gray."* |
| **`0:48 – 1:05`** | Press **`4`** (**Predeal Multi-Hazard**) → open **`Hazards`** → click **`At least 2 signals active`** (`57` hotspots) & **`Missing observation`** (honest `INSUFFICIENT` EGMS) → flash **Along-Track Profile + Next 15 km Ahead** in `Inspect`. | *"Six independent hazard layers with zero black-box averaging, plus an along-track corridor profile showing the next 15 kilometres ahead of every approaching train."* |
| **`1:05 – 1:30`** | Open **`Simulate`** → flash **`? How this works`** (2 s) → show the **non-binding AGIFER/CFR Reference Cap** (*never auto-applied*) & **4-cap delay trade-off strip** → click a cap pill → scroll to **Step 2 Single-Track DES** (`Canonical +10 min`) showing **`R 3002 +10.0 min`** knock-on on the space-time diagram. | *"Dispatchers pick any train, see a non-binding AGIFER/CFR reference cap and delay trade-off, and immediately see single-track knock-on cascades — strictly hypothetical decision support under EU Reg. 402/2013."* |
| **`1:30 – 1:50`** | **Split screen:** **App 2 (`:5174`)** beside **App 1 (`:5173`, `10:15 Peak`)** → type **`Cluj`** or **`1581`** in App 2’s 1,230-train search bar → switch to **`IRN 473`** → tap **`Try Demo Replay`** → watch the violet **`HYPOTHETICAL` `IRN 473` pin + `120 s` TTL countdown** appear live on App 1! | *"On our isolated Passenger PWA, riders search all 1,230 trains, and opt-in RAM-only telemetry bridges one-way into Ops with a 120-second GDPR auto-expiry and zero PII saved."* |
| **`1:50 – 2:00`** | Press **`5`** (**Metrics & Audit / Jury Scoreboard**) → hold 6 seconds on **`13/14` live KPIs**, **`4.0 %/hr`** battery drain, **`Offline reproducible: Yes`**, and **`AIM Space committed: 0 files`**. | *"Thirteen of fourteen live KPIs verified, 378 automated tests, zero AIM Space leaks, and 100 percent offline-reproducible for Demo Day."* |

---

## Part 3 — Backup Slides (Q&A Only — Updated to Exact `main` Numbers)

| # | Topic | Exact Verified Content |
| :--- | :--- | :--- |
| **B1** | **Engineering Proof** | **`378/378`** automated tests (`118` Python CI + `246` Internal Vitest + `14` Passenger Vitest) · **`13/14`** live Jury Scoreboard KPIs (1 honest `Pending` for real-world M300 volunteer ride coverage) · SHA-256-locked `COMPLETE_OFFLINE_BUNDLE` · **`0`** AIM Space files committed · Automated daily GitHub Actions EO refresh (`06:17 UTC`). |
| **B2** | **EO Science & AI Benchmark** | Landsat 9 = **100 m native (30 m grid)**; 2 rail heads = **0.14%** of pixel; `< 50%` clear sky = GRAY (`38.6%` clear / `61.4%` GRAY on Jul 25); 100 m vs. 250 m buffer audit = **`0.523 °C`** mean `\|Δ\|`. **5-Fold `10×10 km` Spatial Block CV (`100,000` open pixels, 18 features incl. solar hillshade, zero AIM Space):** Raw S3 `2.845 °C` → Solar Bias `2.828 °C` → TsHARP Ridge `1.406 °C` → HistGBDT `1.224 °C` → **3-Seed Deep MLP Ensemble `1.142 °C` RMSE (`MAE 0.850 °C`, `R² = 0.9760`, `−59.85%` error)**. Brazi `#117`: `44.94 °C` vs. L9 `44.72 °C` (`0.22 °C` err); `#118`: `37.30 °C` vs. L9 `37.84 °C` (`0.54 °C` err); `580/589` segments (`98.5%`). |
| **B3** | **Sîrca Facts (AGIFER)** | Official AGIFER investigation (`29.06.2022`, Pașcani–Iași): rail max **`46 °C`** (`14:00–15:00`), air **`34 °C`** (`16:00`), stress-free fixing temp **`+23 °C`**, lateral buckle **`16.3 m` long / `92 mm` sideways**, stress relief skipped after 2022 track repairs, empty freight train ran up to `16 km/h` over limit, **`11` wagons derailed**, **`13` passenger trains delayed `1,418 min` total**. |
| **B4** | **Privacy, Security & Battery** | Zone 2 isolated from Zone 1 (zero shared DB, zero internal imports, zero staff credentials; **NIS2** `OUG 155/2024` & `Law 124/2025`). Opt-in GPS strictly in RAM: **`60 s`** window, **`120 s`** hard TTL auto-erase, `LOW_SINGLE` suppressed, bridged only when **`≥ 3`** concordant phones agree, zero raw lat/lon/IDs logged (**GDPR** + **ANSPDCP Dec. 174/2018** + **Law 506/2004**). Real 3-phone 15-min foreground test: **`4.0 %/hr`** non-hotspot mean (`iPhone 17 Pro 0%`, `iPhone 15 2%`; `Galaxy A54` w/ hotspot `5%` honestly disclosed). |
| **B5** | **Multi-Hazard Screening** | **6 physically independent layers** (never averaged into an opaque risk score): Thermal LST (`°C`), Copernicus EGMS InSAR (`mm/yr`, honest `INSUFFICIENT` fallback + May 28, 2025 Predeal context), ERA5 Rainfall (`mm`, `116.4 mm` Predeal storm), Freeze/Snow (`°C`/`%`), EMSC Seismic (native `M_L`), Sentinel-2 NDVI. Transparent filters: **`At least 2 signals active`** (`57/166` M300 hotspots) & **`Missing observation`**. |
| **B6** | **Simulators & Fleet** | All **`1,230`** official CFR 2025–2026 XML trains (`OGL-ROU-1.0`, zero CAPTCHA scraping) across `1,870` OSM stations snapped via A* graph (**`0.000 km` median error**). Step 1 What-If: `10 km @ 100→60 km/h = +4.0 min`; non-binding AGIFER `46 °C` (`−20 km/h`) & CFR `50 °C` (`−30 km/h`) reference caps + 4-cap trade-off strip. Step 2 Single-Track DES (`72%` of RO): `IRN 473` capped + `10 min` late → **`+10.0 min` knock-on** on `R 3002`. Strictly `HYPOTHETICAL` (EU Reg. `402/2013`). |
| **B7** | **Open Data & Licences** | Copernicus Sentinel-3 / Sentinel-2 / DEM (Free & Open), USGS Landsat 9 C2 L2SP (Public Domain), OpenStreetMap (`ODbL-1.0`), CFR Călători XML via `data.gov.ro` (`OGL-ROU-1.0`), Open-Meteo / ERA5-Land / EMSC-CSEM (`CC BY 4.0`). **AIM Space VHR:** strictly local educational sandbox (`data/aim_space_private/`), `0` files committed, Section 13 attribution, hard purge **31 January 2027**, **never used in AI training or commercial claims**. |
| **B8** | **Team & Architecture Ownership** | `P1 (Vlad)` System Architect, Contracts, CI, Integration & AI Upgrade · `P2 (David)` EO Pipelines, Rail Physics, Hazards & Stations · `P3 (Radu)` Zone 1 FastAPI, RBAC, Simulators, Rail-Graph Snapping & Scoreboard · `P4 (Gurita)` App 1 Internal Ops Console · `P5 (Cici)` Zone 2 Public API, Infofer Hygiene & RAM GPS Bridge · `P6 (Maria)` App 2 Passenger PWA & Mobile UX. |
| **B9** | **Market & Competitors** | Direct benchmark: **SPATRA** *(Serbia / OHB + Univ. of Niš, 22 km Niš–Svrljig pilot — validated `~45%` fewer unnecessary slow-speed hours, but 22 km R&D single-hazard pilot with local sensors, no fleet/DES/passenger app)*. Broader silos: **EO** (`LiveEO`/DB trees, `SatSense`/Network Rail InSAR, `TRE ALTAMIRA`/SNCF — multi-M€, no thermal rail physics), **NewSpace TIR** (`SatVu`/`Constellr`/`OroraTech` — commercial sensors, future Tier 2 partners), **Track IoT** (`Dual Inventive`/`KONUX`/`Siemens Railigent X` — point sensors, huge Capex across 12,126 km), **Weather** (`ENSCO PRTS`/`MetDesk`/`DTN` — coarse 5–25 km grids missing 100 m heat traps), **Passenger** (`Where Is My Train`/Moovit — ad/data apps, no GDPR RAM-only 120 s TTL or NIS2 Ops bridge). **ORTE = only unified 100% open-data, zero-hardware Space → 100 m AI → Rail Physics → Single-Track DES → GDPR Passenger platform (`< €100/mo` compute).** Full matrix: `COMPETITIVE_ANALYSIS.md`. |

---

## Part 4 — Pre-Rehearsal Honesty Checklist (Read Out Loud Before Presenting!)

- [ ] **Never say ORTE would have prevented Sîrca.** The root cause was skipped stress relief after track repairs (plus freight overspeed), which ORTE doesn’t see yet. Say *"ORTE shows where to look first"* and connect **maintenance logs** as the #1 roadmap item on Slide 12.
- [ ] **Geographic accuracy:** Sîrca is on Pașcani–Iași — visible on our **12,126 km national Sentinel-3 map**, not one of the three 100 m corridors (`M300`, `M800`, `M500`).
- [ ] **Never exaggerate passenger danger at Sîrca:** Say *"it was an empty freight train and nobody was hurt, but 13 passenger trains were delayed 1,418 minutes behind it."*
- [ ] **Illustrative characters only** on Slides 4 & 9 (no real names or faces).
- [ ] **Licensed/clean visuals only** on Slides 1–3 (or bespoke editorial illustrations — no uncredited news photos).
- [ ] **Zero AIM Space imagery** anywhere in the pitch deck, business slides, or roadmap (educational-use only; Jan 31, 2027 purge).
- [ ] **Never say "certified safe speed", "speed restriction order", or "measured rail temperature."** Always use *"inspection priority"*, *"non-binding reference test cap"*, *"hypothetical scenario"*, and *"modeled steel rail temperature"*.
- [ ] **Verify cloud cost wording before stage:** Daily EO refresh runs for `$0/month` on GitHub Actions; hosting two lightweight FastAPI services + static frontends on 1 EU VM is `< €100/month` (confirm team agreement before quoting an exact euro figure).

**Primary Historical Source:** [AGIFER Final Investigation Report — Sîrca–Podu Iloaiei Derailment, 29.06.2022 (ERA Public Repository)](https://www.era.europa.eu/system/files/2023-07/RO-10250%20-%20RI%20Sarca%20Podu%20Iloaiei%2029%2006%202022%20final%20transmis.pdf)
