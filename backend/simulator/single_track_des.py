"""Schematic Single-Track Discrete Event Simulator (3 Stations / 1 Loop / 2 Trains).

Station Owner: P3 (P3_Radu) — Edge cases audited with Claude Opus 5.5.

Explicitly didactic (`topology_label = "SCHEMATIC_SINGLE_TRACK_3STATIONS"`,
`provenance = "HYPOTHETICAL"`), illustrating single-track delay propagation on
Romania's rail network (CFR DRR 2026: 7,600 km of 10,615 km is single track).
It is NOT an operational dispatching engine and never emits dispatch commands.

Topology (each single-track section is `section_length_km` long)::

    S1 WEST TERMINAL ──── section X ──── S2 CROSSING LOOP ──── section Y ──── S3 EAST TERMINAL
      Train A (e.g. IRN 473)  ───────────────────────────────────────────────▶
      ◀─────────────────────────────────────────────────────────  Train B (e.g. R 3002)

Model rules (documented in DECISIONS.md D-37):

1. Each single-track section holds at most one train. Opposing trains can only pass
   each other at the S2 crossing loop (2 tracks) or at a terminal. After a train
   clears a section, the opposing train may enter it only `crossing_clearance_min`
   later (clearance / route-setting headway).
2. Sections are allocated first-come-first-served (event-driven). The only contested
   requests are for the same section from opposite ends (terminal vs loop); exact ties
   go to the terminal-side train so the meet stays at the crossing loop.
3. Constant speed per section, no acceleration/braking and no commercial dwell, so
   delays are transparent lower bounds (same convention as `what_if.py`).
4. Planned run = baseline speed for both trains, Train A departing S1 at t = 0 and
   Train B ready at S3 at `train_b_scheduled_departure_offset_min`. It yields the
   timetable (including any planned crossing holds).
5. Disturbed run = Train A at `min(train_a_capped_speed_kmh, baseline_speed_kmh)` on
   both sections (a cap never speeds a train up), departing `train_a_initial_delay_min`
   late. No train departs any station earlier than its planned departure.

Outputs (per train): `crossing_wait_min` = total time held at stations for the opposing
train in the disturbed run; `total_delay_min` = disturbed minus planned arrival.
`secondary_delay_min` = Σ max(0, total_delay − primary_delay), where Train A's primary
delay is its initial delay plus its extra capped running time and Train B's is 0.
`conflicts_detected` counts every hold (train, station) in the disturbed run.
"""

from __future__ import annotations

import heapq
import math
from dataclasses import dataclass, field

from contracts.schemas import DesSimulationRequest, DesSimulationResult, DesTrainOutcome

MINUTES_PER_HOUR = 60.0
EPS_MIN = 1e-9  # comparison tolerance (minutes)
OUTPUT_DECIMALS = 6
TIME_KEY_DECIMALS = 9  # event ordering ignores float noise below 1e-9 min

STATION_NAMES: tuple[str, str, str] = ("S1_WEST_TERMINAL", "S2_CROSSING_LOOP", "S3_EAST_TERMINAL")
SECTION_X, SECTION_Y = 0, 1  # X = S1-S2, Y = S2-S3

# Event kinds: arrivals (section releases) are processed before entry requests at the same time.
_ARRIVE, _REQUEST = 0, 1


class DesInputError(ValueError):
    """Request is schema-valid but cannot be simulated (e.g. non-finite timings)."""


@dataclass(frozen=True, slots=True)
class _TrainSpec:
    train_id: str
    sections: tuple[int, int]  # section indices in travel order
    stations: tuple[int, int, int]  # station indices in travel order
    ready_min: float  # earliest departure from origin
    run_min: tuple[float, float]  # running time per traversed section


@dataclass(slots=True)
class _TrainTrace:
    departures: list[float] = field(default_factory=lambda: [math.nan, math.nan])
    arrivals: list[float] = field(default_factory=lambda: [math.nan, math.nan])
    holds: list[float] = field(default_factory=lambda: [0.0, 0.0])

    @property
    def final_arrival(self) -> float:
        return self.arrivals[1]


@dataclass(frozen=True, slots=True)
class DesHold:
    """One hold of a train at a station waiting for the opposing train."""

    train_id: str
    station: str
    ready_min: float
    departure_min: float

    @property
    def wait_min(self) -> float:
        return self.departure_min - self.ready_min


@dataclass(frozen=True, slots=True)
class DesTrainTimeline:
    """Station-by-station times of one train in one run (minutes from t = 0)."""

    train_id: str
    stations: tuple[str, str, str]
    departures_min: tuple[float, float]
    arrivals_min: tuple[float, float]


@dataclass(frozen=True, slots=True)
class DesTrace:
    """Full planned + disturbed timelines behind a `DesSimulationResult` (tests / UI)."""

    planned: tuple[DesTrainTimeline, DesTrainTimeline]
    disturbed: tuple[DesTrainTimeline, DesTrainTimeline]
    holds: tuple[DesHold, ...]
    primary_delay_min: tuple[float, float]
    result: DesSimulationResult


@dataclass(slots=True)
class _Section:
    occupant: int | None = None
    available_at: float = -math.inf
    waiting: list[tuple[int, int]] = field(default_factory=list)  # (train, leg)


def _simulate(
    trains: tuple[_TrainSpec, _TrainSpec],
    clearance_min: float,
    not_before: tuple[tuple[float, float], tuple[float, float]] | None = None,
) -> tuple[_TrainTrace, _TrainTrace]:
    """Event-driven run; `not_before[t][leg]` forbids departing earlier than planned."""
    sections = (_Section(), _Section())
    traces = (_TrainTrace(), _TrainTrace())
    ready = [[trains[0].ready_min, math.nan], [trains[1].ready_min, math.nan]]
    queue: list[tuple[float, int, int, int, int, float]] = []
    seq = 0

    def push(time: float, kind: int, train: int, leg: int) -> None:
        nonlocal seq
        # leg 0 = request from a terminal, leg 1 = request from the loop: terminal wins ties.
        key = (round(time, TIME_KEY_DECIMALS), kind, leg, train, seq, time)
        heapq.heappush(queue, key)
        seq += 1

    def request_time(train: int, leg: int) -> float:
        earliest = ready[train][leg]
        if not_before is not None:
            earliest = max(earliest, not_before[train][leg])
        return earliest

    for idx in (0, 1):
        push(request_time(idx, 0), _REQUEST, idx, 0)

    max_events = 64  # 2 trains x 2 legs x (request, retry, arrive) is far below this
    while queue:
        max_events -= 1
        if max_events < 0:  # pragma: no cover - defensive; the topology cannot deadlock
            raise RuntimeError("single-track DES did not converge")
        _, kind, leg, train, _, now = heapq.heappop(queue)
        spec = trains[train]
        section = sections[spec.sections[leg]]

        if kind == _ARRIVE:
            traces[train].arrivals[leg] = now
            section.occupant = None
            section.available_at = now + clearance_min
            for waiting_train, waiting_leg in section.waiting:
                push(section.available_at, _REQUEST, waiting_train, waiting_leg)
            section.waiting.clear()
            if leg == 0:
                ready[train][1] = now
                push(request_time(train, 1), _REQUEST, train, 1)
            continue

        if section.occupant is not None:
            section.waiting.append((train, leg))
            continue
        if now + EPS_MIN < section.available_at:
            push(section.available_at, _REQUEST, train, leg)
            continue
        section.occupant = train
        traces[train].departures[leg] = now
        traces[train].holds[leg] = max(0.0, now - ready[train][leg])
        push(now + spec.run_min[leg], _ARRIVE, train, leg)

    return traces


def _running_min(length_km: float, speed_kmh: float) -> float:
    return length_km * MINUTES_PER_HOUR / speed_kmh


def _train_specs(
    request: DesSimulationRequest, *, disturbed: bool
) -> tuple[_TrainSpec, _TrainSpec]:
    base_run = _running_min(request.section_length_km, request.baseline_speed_kmh)
    a_speed = request.baseline_speed_kmh
    a_ready = 0.0
    if disturbed:
        a_speed = min(request.train_a_capped_speed_kmh, request.baseline_speed_kmh)
        a_ready = request.train_a_initial_delay_min
    a_run = _running_min(request.section_length_km, a_speed)
    return (
        _TrainSpec(
            train_id=request.train_a_id,
            sections=(SECTION_X, SECTION_Y),
            stations=(0, 1, 2),
            ready_min=a_ready,
            run_min=(a_run, a_run),
        ),
        _TrainSpec(
            train_id=request.train_b_id,
            sections=(SECTION_Y, SECTION_X),
            stations=(2, 1, 0),
            ready_min=request.train_b_scheduled_departure_offset_min,
            run_min=(base_run, base_run),
        ),
    )


def _timeline(spec: _TrainSpec, trace: _TrainTrace) -> DesTrainTimeline:
    return DesTrainTimeline(
        train_id=spec.train_id,
        stations=tuple(STATION_NAMES[s] for s in spec.stations),  # type: ignore[arg-type]
        departures_min=(trace.departures[0], trace.departures[1]),
        arrivals_min=(trace.arrivals[0], trace.arrivals[1]),
    )


def _out(value: float) -> float:
    """Round for output and squash float noise / negative zero."""
    rounded = round(value, OUTPUT_DECIMALS)
    return 0.0 if abs(rounded) < 10**-OUTPUT_DECIMALS else rounded


def _validate(request: DesSimulationRequest) -> None:
    if request.train_a_id.strip() == request.train_b_id.strip():
        raise DesInputError("train_a_id and train_b_id must identify two different trains")
    numeric = request.model_dump(exclude={"train_a_id", "train_b_id"})
    bad = sorted(name for name, value in numeric.items() if not math.isfinite(value))
    if bad:
        raise DesInputError(f"non-finite DES parameters: {bad}")


def simulate_single_track_trace(request: DesSimulationRequest) -> DesTrace:
    """Run planned + disturbed simulations and return the full trace and contract result."""
    _validate(request)
    clearance = request.crossing_clearance_min

    planned_specs = _train_specs(request, disturbed=False)
    planned = _simulate(planned_specs, clearance)
    plan_departures = (
        (planned[0].departures[0], planned[0].departures[1]),
        (planned[1].departures[0], planned[1].departures[1]),
    )
    disturbed_specs = _train_specs(request, disturbed=True)
    disturbed = _simulate(disturbed_specs, clearance, not_before=plan_departures)

    all_times = [
        t for trace in (*planned, *disturbed) for t in (*trace.departures, *trace.arrivals)
    ]
    if not all(math.isfinite(t) for t in all_times):
        raise DesInputError("DES timings overflow; reduce section length or raise speeds")

    base_run = planned_specs[0].run_min
    primary = (
        request.train_a_initial_delay_min
        + math.fsum(disturbed_specs[0].run_min)
        - math.fsum(base_run),
        0.0,
    )

    outcomes: list[DesTrainOutcome] = []
    holds: list[DesHold] = []
    secondary_parts: list[float] = []
    for idx in (0, 1):
        spec, plan, run = disturbed_specs[idx], planned[idx], disturbed[idx]
        total_delay = max(0.0, run.final_arrival - plan.final_arrival)
        secondary_parts.append(max(0.0, total_delay - primary[idx]))
        for leg in (0, 1):
            if run.holds[leg] > EPS_MIN:
                holds.append(
                    DesHold(
                        train_id=spec.train_id,
                        station=STATION_NAMES[spec.stations[leg]],
                        ready_min=run.departures[leg] - run.holds[leg],
                        departure_min=run.departures[leg],
                    )
                )
        outcomes.append(
            DesTrainOutcome(
                train_id=spec.train_id,
                scheduled_arrival_min=_out(plan.final_arrival),
                simulated_arrival_min=_out(run.final_arrival),
                crossing_wait_min=_out(math.fsum(run.holds)),
                total_delay_min=_out(total_delay),
            )
        )

    result = DesSimulationResult(
        conflicts_detected=len(holds),
        secondary_delay_min=_out(math.fsum(secondary_parts)),
        trains=outcomes,
    )
    return DesTrace(
        planned=(_timeline(planned_specs[0], planned[0]), _timeline(planned_specs[1], planned[1])),
        disturbed=(
            _timeline(disturbed_specs[0], disturbed[0]),
            _timeline(disturbed_specs[1], disturbed[1]),
        ),
        holds=tuple(holds),
        primary_delay_min=primary,
        result=result,
    )


def run_single_track_des(request: DesSimulationRequest) -> DesSimulationResult:
    """Simulate crossing conflicts & secondary delay for two opposing trains (HYPOTHETICAL)."""
    return simulate_single_track_trace(request).result
