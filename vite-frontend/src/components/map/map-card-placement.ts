export interface MapCardAnchor {
  x: number;
  y: number;
}

export interface MapCardStage {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface MapCardPlacement {
  left: number;
  top: number;
  width: number;
  maxHeight: number;
  side: "above" | "below";
}

const DEFAULT_WIDTH = 224;
const DEFAULT_MAX_HEIGHT = 160;
const DEFAULT_MARGIN = 8;
const DEFAULT_GAP = 10;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/**
 * Places a marker preview card inside the actual visible map stage.
 * Coordinates are viewport client coordinates so the card stays readable at
 * any map zoom level and is never clipped by the overflow-hidden stage.
 */
export function placeMapCard(
  anchor: MapCardAnchor,
  stage: MapCardStage,
  options: {
    width?: number;
    maxHeight?: number;
    margin?: number;
    gap?: number;
  } = {},
): MapCardPlacement {
  const margin = options.margin ?? DEFAULT_MARGIN;
  const gap = options.gap ?? DEFAULT_GAP;
  const stageWidth = Math.max(0, stage.width);
  const stageHeight = Math.max(0, stage.height);
  const width = Math.min(
    options.width ?? DEFAULT_WIDTH,
    Math.max(120, stageWidth - margin * 2),
  );
  const availableHeight = Math.max(80, stageHeight - margin * 2);
  const maxHeight = Math.min(
    options.maxHeight ?? DEFAULT_MAX_HEIGHT,
    availableHeight,
  );
  const minLeft = stage.left + margin;
  const maxLeft = stage.left + stageWidth - margin - width;
  const left = clamp(anchor.x - width / 2, minLeft, maxLeft);
  const spaceAbove = anchor.y - stage.top - margin;
  const side: "above" | "below" =
    spaceAbove >= maxHeight + gap ? "above" : "below";
  const desiredTop =
    side === "above"
      ? anchor.y - gap - maxHeight
      : anchor.y + gap + maxHeight > stage.top + stageHeight - margin
        ? anchor.y - gap - maxHeight
        : anchor.y + gap;
  const top = clamp(
    desiredTop,
    stage.top + margin,
    stage.top + stageHeight - margin - maxHeight,
  );

  return { left, top, width, maxHeight, side };
}
