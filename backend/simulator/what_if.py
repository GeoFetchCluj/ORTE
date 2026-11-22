"""Manual Hypothetical What-If Speed Cap Travel-Time Delta Simulator.

Station Owner: P3 (P3_Radu)

All outputs are strictly labeled `HYPOTHETICAL` and carry the mandatory disclaimer:
this is a "hypothetical scenario cap" for inspection prioritization and delay
sensitivity analysis — never an automated operational safety order (AGIFER 46°C,
EU Reg. 402/2013).

Model: idealized constant-speed running per restricted stretch,
`travel_min = length_km * 60 / speed_kmh`. Braking into and accelerating out of a
capped stretch are deliberately NOT modeled, so `added_delay_min` is a transparent
lower bound on the real added running time.

Canonical Gate 3 check: 10 km capped from 100 km/h (6.0 min) to 60 km/h (10.0 min)
adds exactly +4.0 min.
"""

from __future__ import annotations

import math

from contracts.schemas import WhatIfRequest, WhatIfResult

MINUTES_PER_HOUR = 60.0


def _travel_minutes(length_km: float, speed_kmh: float) -> float:
    return length_km * MINUTES_PER_HOUR / speed_kmh


def simulate_what_if_speed_cap(request: WhatIfRequest) -> WhatIfResult:
    """Compute the hypothetical travel-time delta across manually capped stretches.

    Each restriction is an independent stretch; several restrictions may share a
    `segment_id` to describe sub-stretches of one ~1 km segment.
    `total_restricted_km` is the summed length of all submitted restrictions.
    """
    restrictions = request.restrictions
    baseline_min = math.fsum(
        _travel_minutes(r.length_km, r.baseline_speed_kmh) for r in restrictions
    )
    scenario_min = math.fsum(_travel_minutes(r.length_km, r.capped_speed_kmh) for r in restrictions)
    return WhatIfResult(
        train_number=request.train_number,
        total_restricted_km=math.fsum(r.length_km for r in restrictions),
        baseline_travel_min=baseline_min,
        scenario_travel_min=scenario_min,
        # Caps never exceed baselines (schema-enforced); clamp guards float noise only.
        added_delay_min=max(0.0, scenario_min - baseline_min),
    )
