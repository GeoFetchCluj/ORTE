# DESIGN.md — ORTE Rail Ops Console (`frontend/internal/`)

This file is derived from the shipped code (`src/styles.css` and the components) as of 2026-12-06 (D-55, D-57 national rail, D-69 Today · Rail). The product context lives in `PRODUCT.md`.

## Mode and posture

- **Operate.** The visitor completes a task: screen a corridor, read a reading, run a hypothetical scenario.
- **Audience.** A jury on a projector.
- **Aims.** Calm, legible, light, with the map owning the viewport (100vh and no page scroll).
- **Brand.** Brand shows only in precise details: provenance colour, tabular numbers, honest grey.

## Layout

- **Top bar (54 px).** Brand; five story presets with `kbd` keys 1–5, short labels below 1440 px; live status menu; role; inspector toggle.
- **Workspace.** The map takes `minmax(0, 1fr)` and the inspector drawer 420 px (396 px at ≤ 1360, 360 px at ≤ 1100). A closed drawer is 0 px and `inert`.
- **Map chrome.**
  - Top left: the scale & provenance pill.
  - Top right: zoom.
  - Bottom right: the metric scale bar.
  - Bottom left: two floating pills, controls above and legend below.
- **Inspector.** Four segmented tabs (Inspect · Hazards · Simulate · Trains). The scrolling body has a stable gutter. A footer disclosure holds the safety notice and the credits.
- **Jury scoreboard.** A full-workspace overlay (key 5 or `?view=scoreboard`) with an auto-fill KPI grid at a 230 px minimum.

## Colour (light only; projector)

**Neutrals (cool slate).**

| Token | Value |
|---|---|
| canvas | `#f3f5f8` |
| surface | `#ffffff` |
| ink | `#0f172a` |
| ink-2 | `#3f4b5e` |
| muted | `#5b677a` (≥ 5:1 on white and canvas) |
| line | `#dfe4ea` |

**Provenance.** Each kind of evidence has exactly one hue, and it is the same everywhere: badge, card border, chart accent.

| Kind | Colour | Notes |
|---|---|---|
| `OBSERVED` | teal `#0f766e` | |
| `MODELED` | amber-brown `#a14a08` | |
| `HYPOTHETICAL` | violet `#6d28d9` | Always with a **dashed** border, so the kind never depends on colour alone. |

**Data states.**

- GRAY (`#9ca3af` line, `#374151` ink, dashed). Means < 50 % clear sky: no value is ever drawn.
- Shared 100 m pixel: violet `#7c3aed` halo.
- Focus: sky `#0369a1`.
- Warning (cascade or offline): `#9a3412` on `#fff7ed`.

**Thermal ramps (data, not chrome).**

- Landsat 9 corridor LST uses a single-hue orange sequential ramp.
- The Sentinel-3 1 km backdrop uses the P2 render stops from `pipeline/national_assets.py`: 22 → 52 °C, blue → teal → yellow → orange → red → dark red. They are mirrored in `src/lib/multiscale.ts` (`S3_RAMP`), and a test checks that the two match.

**National rails (D-56/D-57).**

- Every macro segment is drawn with a `#1E293B` casing and an S3-ramp foreground taken from `s3_lst_c`.
- Mainlines are 2.2–4.0 px and branches 1.2–2.2 px.
- Cloud (< 50 % clear sky) is GRAY `#9CA3AF` dashed.
- The selected stretch gets a `#0F172A` halo.
- The 1 km raster is opt-in at 0.6 opacity under the rails.
- Past zoom 8.5 the rails recede to about 0.2 opacity under the 100 m segments.

**Today · Rail (D-67/D-69, MODELED).** This colours the 100 m segments by modeled rail steel °C, never LST.

- Below 15 °C (winter tensile): `#1D4ED8` → `#0284C7`.
- 15–32 °C (near neutral): flat teal `#0F766E`.
- 32–40 °C: teal → amber.
- 40 °C to ≥ 50 °C (summer compressive): `#D97706` → `#DC2626`.
- The legend gives each regime in words, never colour alone.

**Two-series charts.** The two trains in the DES diagram are `#1d4ed8` and `#be185d`. Train identity is also carried by direct labels at the line ends.

## Type

**Fonts.**

- Platform UI sans (`system-ui`, SF, Segoe UI Variable). No webfont is loaded, because Demo Day is offline.
- Mono (`ui-monospace`) is used only for segment IDs and code.

**Scale.**

| Size | Used for |
|---|---|
| 11 px | Floor: ticks, meta, kbd |
| 12 px | |
| 13.5 px | Base |
| 15 px | |
| 18 px | Hero title |
| 32 px | Lead reading |
| 30 px | Scoreboard KPI |

- Provenance badges are 10.5 px / 800 weight caps with 0.05 em tracking.
- Every number uses `font-variant-numeric: tabular-nums`.

## Components

**Reading and status.**

- **Scale pill.** `Macro · Sentinel-3 1 km native · All Romania · OBSERVED` below zoom 8.5, and `Micro · Landsat 9 100 m native (30 m grid) · <corridor> · OBSERVED` above it, with the scene time in UTC. In Today · Rail it reads `Micro · Live Weather → UIC 60 Rail Model · <corridor> · MODELED`, with an amber-brown scale chip and the model run time.
- **Lead.** The big reading, provenance badge and D-48 confidence pill, followed by a one-sentence takeaway in plain language. Caveats go in an `Info` popover (`?`), not in the body text.
- **Confidence pill.** Four-bar meter plus tier (HIGH / MEDIUM / LOW / GRAY) and the % clear sky. The basis text is the exact P3 `THERMAL_CONFIDENCE_BASIS`.

**Cards and callouts.**

- **Cards.** A 10 px radius. The border is tinted by provenance (MODELED amber, HYPOTHETICAL violet). Secondary cards collapse into a `<details>`.
- **Callouts.** Neutral, warn, shared-pixel, hypothetical and gray (dashed).

**Charts.**

- **Benchmark bars** (thermal sharpening RMSE):
  - one series in neutral `#b6c0cd`, with the winner in the MODELED accent;
  - 4 px rounded data ends;
  - values in text ink, never in the series colour.
- **Track diagram.** A schematic single track drawn as West – passing siding – East, with the trains' direction labels placed off the line.
- **Space-time diagram.**
  - The timetable is drawn dashed and faint, the scenario solid at 2.5 px.
  - Waits are 6 px round-capped segments.
  - The passing siding is a dotted grey rule.
  - Labels sit at the line ends, never on top of them.
  - A legend and "Time in minutes →" sit below.
- **Takeaway banner.** Warn tone for a knock-on cascade and teal tone when the delay is absorbed. Command wording is never used.

**Navigation and controls.**

- **Corridor map mode** (Micro controls pill). A segmented `Satellite OBSERVED | Today · Rail MODELED` control, with the provenance spelled out in 10.5 px caps. When the live model is offline, Today · Rail is `aria-disabled` with the title "Offline — archive active". In Today · Rail the pass and scene pickers are hidden, because they apply only to the satellite view.
- **Today · rail steel card.** A MODELED card at the top of a segment's Inspect view. It shows the big °C, the server's regime chip with MPa, the shade and neutral line, and a 4-cell input grid (air, wind, sun, rain). An "Archived satellite · Landsat 9 · OBSERVED" label then introduces the unchanged LST reading below it.
- **Live right now.** Pinned directly under the hero in both overviews.
- **Story preset.** A pill with a round `kbd` number; the active story is ink-filled.
- **National Macro Track card.** "Near <hub>" title; the 1 km reading with OBSERVED and a CLEAR/GRAY % chip; the delta vs the national rail median; the Guardrail 1 note as a gray callout; one full-width action (primary "Inspect at 100 m" on M300, otherwise secondary "Jump to Deep Corridor"); a 2×2 context grid.
- **Heat triage rows.** Rank, colour swatch, hub and ID, then °C with the median delta, right-aligned.
- **Corridor callout** (macro map). A compact pill (`M800 223`) with a 1.5 px teal border and a pointer toward its anchor, placed on the corridor's own section (west, east or below). Active is filled teal; pending is dashed. It never sets `position`, which MapLibre owns. Hidden at zoom ≥ 8.5.

## Motion

- Movement uses 180 ms `cubic-bezier(0.2, 0, 0, 1)` for state changes and 260 ms out-expo for entrances. There is a 3 px fade-up on tab bodies, results, the toast and the scoreboard.
- With `prefers-reduced-motion`, entrances become plain opacity fades. Shimmer, pulse, bar growth and callout lift are removed. Opacity and colour feedback stay.
- The S3 backdrop cross-fades by zoom between 7.6 and 8.5, using `backdropOpacityExpression`.

## Words

- Use "inspection priority" and "hypothetical scenario cap". Never use "certified safe speed", "speed restriction order" or "dispatch command" (Guardrail 3).
- Use "Ground surface around the track" or "corridor surface". Never call satellite LST rail temperature (Guardrail 1).
- Say "Passing siding", not "Loop". Say "Planned crossing wait" and "Extra knock-on hold" separately.
