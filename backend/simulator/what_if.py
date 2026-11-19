"""Manual Hypothetical What-If Speed Cap Travel-Time Delta Simulator.

Station Owner: P3 (P3_Radu)

All outputs are strictly labeled `HYPOTHETICAL` and carry the mandatory disclaimer:
NEVER output automated operational safety orders (cite AGIFER 46°C & EU Reg. 402/2013).
Canonical Gate 3 test: 10 km capped from 100 km/h to 60 km/h adds exactly +4.0 min.
"""

from __future__ import annotations

from contracts.schemas import WhatIfRequest, WhatIfResult


def simulate_what_if_speed_cap(request: WhatIfRequest) -> WhatIfResult:
    """Compute hypothetical travel-time delta across manually restricted segments.

    Pending P3 implementation (Gate 3).
    """
    raise NotImplementedError("Pending P3 implementation: manual What-If speed cap simulator")
