/**
 * Deterministic screen-space label collision solver for mobile MapLibre mini-maps.
 *
 * Guarantees station badges NEVER overlap each other, the active train pill,
 * or floating map controls at 390x844 mobile width.
 */

export type LabelSide = "right" | "left" | "bottom" | "top";

export interface ScreenBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface LabelCandidate {
  id: string;
  text: string;
  x: number;
  y: number;
  priority: number;
  preferredSides?: LabelSide[];
}

export interface PlacedLabel {
  id: string;
  side: LabelSide;
  offsetX: number;
  offsetY: number;
  box: ScreenBox;
}

export interface LabelLayoutBounds {
  width: number;
  height: number;
  topSafePx?: number;
  bottomSafePx?: number;
  leftSafePx?: number;
  rightSafePx?: number;
}

const DEFAULT_GAP_PX = 4;
const MARKER_OFFSET_PX = 10;

export function boxesOverlap(a: ScreenBox, b: ScreenBox, gapPx = DEFAULT_GAP_PX): boolean {
  return !(
    a.right + gapPx <= b.left ||
    a.left >= b.right + gapPx ||
    a.bottom + gapPx <= b.top ||
    a.top >= b.bottom + gapPx
  );
}

function estimateLabelSize(text: string): { width: number; height: number } {
  const width = Math.max(46, Math.round(text.length * 6.8 + 16));
  return { width, height: 22 };
}

function buildBoxForSide(
  x: number,
  y: number,
  width: number,
  height: number,
  side: LabelSide
): { box: ScreenBox; offsetX: number; offsetY: number } {
  if (side === "right") {
    return {
      offsetX: MARKER_OFFSET_PX,
      offsetY: 0,
      box: {
        left: x + MARKER_OFFSET_PX,
        right: x + MARKER_OFFSET_PX + width,
        top: y - height / 2,
        bottom: y + height / 2,
      },
    };
  }
  if (side === "left") {
    return {
      offsetX: -MARKER_OFFSET_PX,
      offsetY: 0,
      box: {
        left: x - MARKER_OFFSET_PX - width,
        right: x - MARKER_OFFSET_PX,
        top: y - height / 2,
        bottom: y + height / 2,
      },
    };
  }
  if (side === "bottom") {
    return {
      offsetX: 0,
      offsetY: MARKER_OFFSET_PX,
      box: {
        left: x - width / 2,
        right: x + width / 2,
        top: y + MARKER_OFFSET_PX,
        bottom: y + MARKER_OFFSET_PX + height,
      },
    };
  }
  return {
    offsetX: 0,
    offsetY: -MARKER_OFFSET_PX,
    box: {
      left: x - width / 2,
      right: x + width / 2,
      top: y - MARKER_OFFSET_PX - height,
      bottom: y - MARKER_OFFSET_PX,
    },
  };
}

function isInsideViewport(box: ScreenBox, bounds: LabelLayoutBounds): boolean {
  const minX = bounds.leftSafePx ?? 6;
  const maxX = bounds.width - (bounds.rightSafePx ?? 6);
  const minY = bounds.topSafePx ?? 56;
  const maxY = bounds.height - (bounds.bottomSafePx ?? 8);
  return box.left >= minX && box.right <= maxX && box.top >= minY && box.bottom <= maxY;
}

/**
 * Selects collision-free screen placements for station labels in priority order.
 * Any lower-priority label that cannot be placed on any of the 4 sides without
 * overlapping an existing obstacle (train pin, controls, or higher-priority label)
 * is omitted until the user zooms in.
 */
export function selectNonOverlappingLabelPlacements(
  candidates: LabelCandidate[],
  obstacles: ScreenBox[],
  bounds: LabelLayoutBounds
): Map<string, PlacedLabel> {
  const placed = new Map<string, PlacedLabel>();
  const occupied: ScreenBox[] = [...obstacles];

  const ordered = [...candidates].sort((a, b) => b.priority - a.priority);

  for (let i = 0; i < ordered.length; i += 1) {
    const item = ordered[i];
    const { width, height } = estimateLabelSize(item.text);
    const defaultSides: LabelSide[] =
      i % 2 === 0
        ? ["right", "left", "bottom", "top"]
        : ["left", "right", "bottom", "top"];
    const sides = item.preferredSides ?? defaultSides;

    for (const side of sides) {
      const candidate = buildBoxForSide(item.x, item.y, width, height, side);
      if (!isInsideViewport(candidate.box, bounds)) continue;
      if (occupied.some((obs) => boxesOverlap(candidate.box, obs))) continue;

      occupied.push(candidate.box);
      placed.set(item.id, {
        id: item.id,
        side,
        offsetX: candidate.offsetX,
        offsetY: candidate.offsetY,
        box: candidate.box,
      });
      break;
    }
  }

  return placed;
}
