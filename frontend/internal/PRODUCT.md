# PRODUCT.md — ORTE Internal Staff Ops Console (Zone 1)

> Written by an agent from the P4 Gate 4 brief (2026-12-05) in autonomous mode: the
> owner chose to skip the interview, so lines marked *(assumed)* are inferred from the
> brief and AGENTS.md, not confirmed answers.

## What it is

A geospatial screening console for Romanian railway staff. It shows where satellite
observations (Sentinel-3 1 km nationally, Landsat 9 100 m native per corridor) and
independent hazard layers suggest **inspection priority** on the M300 corridor
(Brașov – Predeal – Ploiești – Brazi – Buftea – București Nord), with hypothetical
simulators for what a speed cap would cost. It never issues operational orders.

## Who uses it, where

- **Primary on Demo Day (12 Dec 2026):** ROSPIN jury members who are not railway or EO
  specialists, watching a presenter drive the console on a projector (1280×720 or
  1440×900), in a lit room, offline (airplane mode).
- **Primary in the product story:** CFR / infrastructure analysts (`viewer`, `analyst`,
  `admin` roles) screening corridors before a heatwave. *(assumed: desk use on a laptop
  or a second monitor, light ambient room.)*

## Success

A jury member understands in about 3 seconds: what they are looking at, why it matters
physically, and what they can click next. Every number shows what kind of
evidence it is (OBSERVED / MODELED / HYPOTHETICAL), when it was observed and at what resolution.

## Mode

**Operate.** It is a working tool: precision and restraint over expression. Patterns
the audience already knows (top command bar, map + inspector, tabs, legends) earn their
place.

## Voice

Plain, factual, calm. The product's own nouns: *corridor*, *segment*, *scene*,
*inspection priority*, *hypothetical scenario cap*, *passing siding*. Never "risk score",
"safe speed", "rail temperature" for satellite LST, or "30 m" for Landsat 9 thermal.

## Non-negotiables (from AGENTS.md §4)

Gray `< 50 %` coverage rule, no day/night mixing, shared native pixel disclosure,
three-way provenance, no fused hazard score, no operational commands, AIM Space
firewall, frozen contracts, 100 % offline Demo Day.

## Anti-references

Generic SaaS analytics dashboards (hero-metric card grids, gradients, glass), neon
"command center" dark themes, anything that dresses a screening tool up as automated
safety certification.
