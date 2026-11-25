/** Timetable helpers: day offsets, Brazi–Buftea anchor detection, date formatting. */
import type { RailSegment, TrainSchedule, TrainScheduleStop } from "../types/contracts";

/** Strip diacritics (ș/ş, ț/ţ, ő...), "Hm." / "Gr.A" suffixes and case for matching names. */
export function normalizeStation(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\b(hm|h|gr\.?\s*[a-z])\.?$/i, "")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Calendar date (YYYY-MM-DD) of a stop = origin service_date + day offset. */
export function addDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function stopDayOffset(stop: TrainScheduleStop): number {
  return stop.arrival_day_offset ?? stop.departure_day_offset ?? 0;
}

/**
 * Indices [from, to] of the Brazi … Buftea stretch in the timetable (inclusive), or null.
 * The anchor corridor for summer thermal-stress inspection screening.
 */
export function anchorRange(
  schedule: TrainSchedule,
  fromName = "brazi",
  toName = "buftea",
): [number, number] | null {
  const names = schedule.stops.map((s) => normalizeStation(s.station_name));
  const a = names.findIndex((n) => n === fromName);
  const b = names.findIndex((n) => n === toName);
  if (a < 0 || b < 0) return null;
  return a <= b ? [a, b] : [b, a];
}

/** Trailing segment number ("M300_SEG_017" -> 17); never the corridor digits. */
export const segNum = (id: string) => Number(/(\d+)$/.exec(id)?.[1] ?? NaN);

/**
 * Segment ids covering the timetable stretch `range` (e.g. Brazi … Buftea), using the
 * stops' linked segment_ids. The last stop's linked segment is dropped when it STARTS at
 * that station (it leads away from the stretch, as in the real P3 ETL); it is kept when it
 * ends there (as in the demo fixtures).
 */
export function anchorSegments(
  schedule: TrainSchedule,
  range: [number, number],
  segments: RailSegment[],
): Set<string> {
  const ids = new Set<string>();
  const linked = schedule.stops
    .slice(range[0], range[1] + 1)
    .filter((s): s is TrainScheduleStop & { segment_id: string } => !!s.segment_id);
  if (!linked.length) return ids;
  const lo = Math.min(...linked.map((s) => segNum(s.segment_id)));
  let hi = Math.max(...linked.map((s) => segNum(s.segment_id)));
  const last = linked[linked.length - 1];
  const lastSeg = segments.find((s) => s.segment_id === last.segment_id);
  if (
    linked.length > 1 &&
    lastSeg &&
    normalizeStation(lastSeg.from_station) === normalizeStation(last.station_name)
  ) {
    hi -= 1;
  }
  for (const s of segments) {
    const n = segNum(s.segment_id);
    if (n >= lo && n <= hi) ids.add(s.segment_id);
  }
  return ids;
}

export function formatUtc(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export function formatMeters(m: number): string {
  return `${Math.round(m).toLocaleString("en-US")} m`;
}
