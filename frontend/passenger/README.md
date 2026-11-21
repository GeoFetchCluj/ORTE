# Public Passenger PWA Frontend (`frontend/passenger/`)

- **Station Owner:** `P6` (`P6_Maria`) — pairs with `P5` (`P5_Cici`), who owns `backend/public_api/` (`:8002`)
- **Branch Pattern:** `feat/p6-<module>`
- **Target API:** Zone 2 Public API (`backend/public_api`, default `http://127.0.0.1:8002`, spec in [`contracts/public_api.yaml`](../../contracts/public_api.yaml))
- **Zone Isolation Rule:** This app MUST communicate ONLY with `public_api` (`:8002`) — ZERO calls, tokens, or links to `internal_api` (`:8001`).

---

## 1. Tech Stack

- **Framework:** React 18+ + TypeScript + Vite (Mobile-First Progressive Web App — instant QR-code access on Android/iOS browsers with zero app-store install)
- **Mapping:** MapLibre GL JS (lightweight corridor strip + live train position pin)
- **Location Mode:** Foreground browser Geolocation API (`navigator.geolocation.watchPosition`) after explicit user opt-in (avoids Expo Go Android background location restriction while keeping identical REST contracts for a future native build)

---

## 2. Consumed Public API Endpoints (`:8002`)

| Endpoint | Purpose in PWA |
| :--- | :--- |
| `GET /health` | API health & offline-snapshot status |
| `GET /api/public/trains` | Search & select trains (anchored on `IRN 473`) |
| `GET /api/public/trains/{train_number}` | Official schedule-first timetable (`OGL-ROU-1.0`, works at `0` GPS contributors) |
| `GET /api/public/trains/{train_number}/position` | Best available position (`SCHEDULE`, `INFOFER_OPERATOR_GPS`, `INFOFER_IRIS_APPROX`, `GPS_AGGREGATED`, or `DEMO_REPLAY`) + `observation_age_sec` + `confidence_class` |
| `POST /api/passenger/location-session` | Start/stop an ephemeral foreground crowdsourcing session after explicit GDPR consent |
| `POST /api/passenger/observations` | Submit foreground GPS ping (aggregated strictly in memory on server; never logged or saved to disk) |
| `POST /api/passenger/demo-replay` | Trigger deterministic **Synthetic Demo Replay** (`DEMO_REPLAY` / `HYPOTHETICAL`) for live Demo Day demonstration |

---

## 3. Mandatory UX, Privacy & Demo Day Requirements

1. **Schedule-First Utility (Useful at `0` GPS Users):**
   - Passengers immediately see the official `IRN 473` station-by-station schedule (`data.gov.ro`, `OGL-ROU-1.0`) and server-side Infofer delay status (`INFOFER_OPERATOR_GPS` vs `INFOFER_IRIS_APPROX`) without turning on GPS.
2. **Explicit GDPR Consent Screen (Before Any GPS Ping):**
   - Plain-language opt-in explaining: foreground-only while tab is open, ephemeral in-memory aggregation (`60 s` window), automatic deletion/expiry after `120 s`, zero persistence of raw coordinates or device IDs, and one-tap **Stop Sharing** button (GDPR Arts. 4–7, 13, 17, 25, 32; ANSPDCP Decision 174/2018 Art. 1(1)(g); Law 506/2004).
3. **Honest Source & Staleness Badges:**
   - Clearly label the active position source (`SCHEDULE`, `INFOFER_OPERATOR_GPS`, `INFOFER_IRIS_APPROX`, `GPS_AGGREGATED`, or `DEMO_REPLAY`) and its provenance (`OBSERVED` vs `MODELED` vs `HYPOTHETICAL`).
   - Show live `observation_age_sec` countdown; when GPS observations exceed `120 s` without fresh concordant pings, visibly revert to Infofer/Schedule.
   - Show confidence status clearly (`NONE`, `LOW_SINGLE` local-only, `DISCORDANT`, `HIGH_CONCORDANT`).
4. **QR-Code Onboarding & Demo Replay Panel:**
   - Include a dedicated toggleable **Demo Replay** drawer (clearly labeled `HYPOTHETICAL / DEMO_REPLAY`) so Demo Day works deterministically even inside a conference hall with zero trains nearby.
5. **Battery Telemetry Note (Week 3 Scoreboard):**
   - Keep geolocation sampling throttled cleanly (`5–10 s` interval) and measure foreground battery consumption (`%/hr`) on volunteer devices for the Jury Scoreboard.

---

## 4. Local Development, Testing & Production Build

```bash
cd frontend/passenger
npm install

# Run Vitest unit & Zone 2 isolation guardrail tests
npm run test

# Type-check & production Vite build
npm run build

# Start mobile-first PWA dev server (http://127.0.0.1:5174)
# Optional: VITE_PUBLIC_API_URL=http://127.0.0.1:8002 (default; :8001 is explicitly rejected)
npm run dev
```

