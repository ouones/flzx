import type { MapPoint } from "./projection.ts";

import { MAP_HEIGHT, MAP_WIDTH } from "./projection.ts";

export interface MapRouteBadgeSeed {
  key: string;
  point: MapPoint;
  /** Badge box size in map coordinate units. */
  width: number;
  height: number;
}

export interface MapRouteBadgeLayoutOptions {
  markers?: MapPoint[];
  markerRadius?: number;
  gap?: number;
  marginX?: number;
  marginY?: number;
}

interface Box {
  key: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface LayoutPassOptions {
  gap: number;
  markerRadius: number;
  marginX: number;
  marginY: number;
  preferLattice?: boolean;
}

const GRID_CELL = 64;
const RING_STEP = 10;
const RING_ANGLES = 16;
const MAX_RING_RADIUS = 520;
const LATTICE_STEP = 12;

class CenterGrid<T extends { x: number; y: number }> {
  private readonly cells = new Map<string, T[]>();

  private key(cellX: number, cellY: number): string {
    return `${cellX}:${cellY}`;
  }

  add(item: T) {
    const key = this.key(
      Math.floor(item.x / GRID_CELL),
      Math.floor(item.y / GRID_CELL),
    );
    const bucket = this.cells.get(key) ?? [];

    bucket.push(item);
    this.cells.set(key, bucket);
  }

  query(minX: number, maxX: number, minY: number, maxY: number): T[] {
    const minCellX = Math.floor(minX / GRID_CELL);
    const maxCellX = Math.floor(maxX / GRID_CELL);
    const minCellY = Math.floor(minY / GRID_CELL);
    const maxCellY = Math.floor(maxY / GRID_CELL);
    const found: T[] = [];

    for (let cellX = minCellX; cellX <= maxCellX; cellX += 1) {
      for (let cellY = minCellY; cellY <= maxCellY; cellY += 1) {
        const bucket = this.cells.get(this.key(cellX, cellY));

        if (bucket) found.push(...bucket);
      }
    }

    return found;
  }
}

function boxesOverlap(a: Box, b: Box, gap: number): boolean {
  return (
    Math.abs(a.x - b.x) * 2 < a.width + b.width + gap * 2 &&
    Math.abs(a.y - b.y) * 2 < a.height + b.height + gap * 2
  );
}

function boxInsideMargins(box: Box, marginX: number, marginY: number): boolean {
  const halfW = box.width / 2;
  const halfH = box.height / 2;

  return (
    box.x - halfW >= marginX &&
    box.x + halfW <= MAP_WIDTH - marginX &&
    box.y - halfH >= marginY &&
    box.y + halfH <= MAP_HEIGHT - marginY
  );
}

function clampBoxCenter(
  seed: MapRouteBadgeSeed,
  width: number,
  height: number,
  marginX: number,
  marginY: number,
): Box {
  const halfW = width / 2;
  const halfH = height / 2;

  return {
    key: seed.key,
    x: Math.min(
      MAP_WIDTH - marginX - halfW,
      Math.max(marginX + halfW, seed.point.x),
    ),
    y: Math.min(
      MAP_HEIGHT - marginY - halfH,
      Math.max(marginY + halfH, seed.point.y),
    ),
    width,
    height,
  };
}

function collides(
  candidate: Box,
  boxes: CenterGrid<Box>,
  markers: CenterGrid<MapPoint> | null,
  maxHalfWidth: number,
  maxHalfHeight: number,
  options: LayoutPassOptions,
): boolean {
  if (!boxInsideMargins(candidate, options.marginX, options.marginY)) {
    return true;
  }
  const halfW = candidate.width / 2;
  const halfH = candidate.height / 2;
  const nearbyBoxes = boxes.query(
    candidate.x - (halfW + maxHalfWidth + options.gap),
    candidate.x + (halfW + maxHalfWidth + options.gap),
    candidate.y - (halfH + maxHalfHeight + options.gap),
    candidate.y + (halfH + maxHalfHeight + options.gap),
  );

  if (nearbyBoxes.some((box) => boxesOverlap(candidate, box, options.gap))) {
    return true;
  }
  if (!markers || options.markerRadius <= 0) return false;
  const nearbyMarkers = markers.query(
    candidate.x - (halfW + options.markerRadius),
    candidate.x + (halfW + options.markerRadius),
    candidate.y - (halfH + options.markerRadius),
    candidate.y + (halfH + options.markerRadius),
  );
  const markerRadiusSquared = options.markerRadius * options.markerRadius;

  for (const marker of nearbyMarkers) {
    const nearestX = Math.max(
      candidate.x - halfW,
      Math.min(marker.x, candidate.x + halfW),
    );
    const nearestY = Math.max(
      candidate.y - halfH,
      Math.min(marker.y, candidate.y + halfH),
    );

    if (
      (marker.x - nearestX) ** 2 + (marker.y - nearestY) ** 2 <
      markerRadiusSquared
    ) {
      return true;
    }
  }

  return false;
}

function placeBadge(
  seed: MapRouteBadgeSeed,
  width: number,
  height: number,
  boxes: CenterGrid<Box>,
  markers: CenterGrid<MapPoint> | null,
  maxHalfWidth: number,
  maxHalfHeight: number,
  options: LayoutPassOptions,
): Box | null {
  const initial = clampBoxCenter(
    seed,
    width,
    height,
    options.marginX,
    options.marginY,
  );
  const accept = (x: number, y: number): Box | null => {
    const candidate: Box = { key: seed.key, x, y, width, height };

    return collides(
      candidate,
      boxes,
      markers,
      maxHalfWidth,
      maxHalfHeight,
      options,
    )
      ? null
      : candidate;
  };
  const tryRings = (): Box | null => {
    for (
      let radius = RING_STEP;
      radius <= MAX_RING_RADIUS;
      radius += RING_STEP
    ) {
      for (let index = 0; index < RING_ANGLES; index += 1) {
        const angle = (index * Math.PI * 2) / RING_ANGLES;
        const found = accept(
          initial.x + Math.cos(angle) * radius,
          initial.y + Math.sin(angle) * radius,
        );

        if (found) return found;
      }
    }

    return null;
  };
  const tryLattice = (): Box | null => {
    for (
      let y = options.marginY + height / 2;
      y <= MAP_HEIGHT - options.marginY - height / 2;
      y += LATTICE_STEP
    ) {
      for (
        let x = options.marginX + width / 2;
        x <= MAP_WIDTH - options.marginX - width / 2;
        x += LATTICE_STEP
      ) {
        const found = accept(x, y);

        if (found) return found;
      }
    }

    return null;
  };

  if (options.preferLattice) {
    return tryLattice() ?? tryRings() ?? accept(initial.x, initial.y);
  }
  if (
    !collides(initial, boxes, markers, maxHalfWidth, maxHalfHeight, options)
  ) {
    return initial;
  }

  return tryRings() ?? tryLattice();
}

function runLayoutPass(
  seeds: MapRouteBadgeSeed[],
  markers: MapPoint[],
  options: LayoutPassOptions,
  stopOnFailure = false,
): { positions: Record<string, MapPoint>; complete: boolean } {
  const boxes = new CenterGrid<Box>();
  const markerGrid =
    options.markerRadius > 0 ? new CenterGrid<MapPoint>() : null;

  for (const marker of markers) markerGrid?.add(marker);
  const normalized = seeds.map((seed) => ({
    seed,
    width: Math.min(seed.width, MAP_WIDTH - options.marginX * 2),
    height: Math.min(seed.height, MAP_HEIGHT - options.marginY * 2),
  }));
  const maxHalfWidth = normalized.reduce(
    (value, item) => Math.max(value, item.width / 2),
    0,
  );
  const maxHalfHeight = normalized.reduce(
    (value, item) => Math.max(value, item.height / 2),
    0,
  );
  const positions: Record<string, MapPoint> = {};
  let complete = true;

  for (const { seed, width, height } of normalized) {
    const box = placeBadge(
      seed,
      width,
      height,
      boxes,
      markerGrid,
      maxHalfWidth,
      maxHalfHeight,
      options,
    );

    if (!box) {
      complete = false;
      if (stopOnFailure) break;
    }

    const resolved =
      box ??
      clampBoxCenter(seed, width, height, options.marginX, options.marginY);

    boxes.add(resolved);
    positions[seed.key] = { x: resolved.x, y: resolved.y };
  }

  return { positions, complete };
}

/**
 * Deterministic badge collision avoidance. Badges stay in map coordinates so
 * they move with markers and routes while avoiding each other, map edges and
 * nearby markers. A bounded spatial hash and lattice search keep dense maps
 * responsive; a relaxed pass uses zero gap/margins before any overlap remains.
 */
export function layoutMapRouteBadges(
  seeds: MapRouteBadgeSeed[],
  options: MapRouteBadgeLayoutOptions = {},
): Record<string, MapPoint> {
  const markers = options.markers ?? [];
  const markerRadius = options.markerRadius ?? 18;
  const gap = options.gap ?? 4;
  const marginX = options.marginX ?? 10;
  const marginY = options.marginY ?? 10;

  const primary = runLayoutPass(
    seeds,
    markers,
    {
      gap,
      markerRadius,
      marginX,
      marginY,
    },
    true,
  );

  if (primary.complete) return primary.positions;
  const relaxed = runLayoutPass(seeds, markers, {
    gap: 0,
    markerRadius: 0,
    marginX: 0,
    marginY: 0,
    preferLattice: true,
  });

  return relaxed.positions;
}

export interface MapRouteBadgeAnchor {
  key: string;
  point: MapPoint;
}

export interface MapRouteBadgeLeader {
  key: string;
  anchor: MapPoint;
  point: MapPoint;
}

export const MAP_ROUTE_BADGE_LEADER_MIN_OFFSET = 12;

/**
 * Collision avoidance may move a badge away from its own route midpoint (the
 * search radius goes up to 520 map units). A thin connector from the badge to
 * that midpoint keeps dense badges from being mistaken for another route.
 */
export function routeBadgeLeaders(
  anchors: ReadonlyArray<MapRouteBadgeAnchor>,
  positions: Record<string, MapPoint | undefined>,
  minOffset = MAP_ROUTE_BADGE_LEADER_MIN_OFFSET,
): MapRouteBadgeLeader[] {
  const leaders: MapRouteBadgeLeader[] = [];

  for (const anchor of anchors) {
    const point = positions[anchor.key];

    if (!point) continue;
    if (
      Math.hypot(point.x - anchor.point.x, point.y - anchor.point.y) < minOffset
    ) {
      continue;
    }
    leaders.push({ key: anchor.key, anchor: anchor.point, point });
  }

  return leaders;
}
