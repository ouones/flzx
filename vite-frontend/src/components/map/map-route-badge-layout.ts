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

function boxesOverlap(a: Box, b: Box, gap: number): boolean {
  return (
    Math.abs(a.x - b.x) * 2 < a.width + b.width + gap * 2 &&
    Math.abs(a.y - b.y) * 2 < a.height + b.height + gap * 2
  );
}

function collides(
  candidate: Box,
  placed: Box[],
  markers: MapPoint[],
  markerRadius: number,
  gap: number,
): boolean {
  const halfW = candidate.width / 2;
  const halfH = candidate.height / 2;

  if (
    candidate.x - halfW < 0 ||
    candidate.x + halfW > MAP_WIDTH ||
    candidate.y - halfH < 0 ||
    candidate.y + halfH > MAP_HEIGHT
  ) {
    return true;
  }
  if (placed.some((box) => boxesOverlap(candidate, box, gap))) return true;

  for (const marker of markers) {
    const nearestX = Math.max(
      candidate.x - halfW,
      Math.min(marker.x, candidate.x + halfW),
    );
    const nearestY = Math.max(
      candidate.y - halfH,
      Math.min(marker.y, candidate.y + halfH),
    );

    if (Math.hypot(marker.x - nearestX, marker.y - nearestY) < markerRadius) {
      return true;
    }
  }

  return false;
}

function clampBox(
  key: string,
  x: number,
  y: number,
  width: number,
  height: number,
): Box {
  const halfW = Math.min(width / 2, MAP_WIDTH / 2);
  const halfH = Math.min(height / 2, MAP_HEIGHT / 2);

  return {
    key,
    x: Math.min(MAP_WIDTH - halfW, Math.max(halfW, x)),
    y: Math.min(MAP_HEIGHT - halfH, Math.max(halfH, y)),
    width,
    height,
  };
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
 * Deterministic badge collision avoidance. Badges stay in map coordinates so
 * they move with markers and routes while avoiding each other, map edges and
 * nearby markers.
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
  const placed: Box[] = [];
  const result: Record<string, MapPoint> = {};

  for (const seed of seeds) {
    const width = Math.min(seed.width, MAP_WIDTH - marginX * 2);
    const height = Math.min(seed.height, MAP_HEIGHT - marginY * 2);
    const initial = clampBox(
      seed.key,
      seed.point.x,
      seed.point.y,
      width,
      height,
    );
    let selected: Box | null = null;

    if (
      !collides(initial, placed, markers, markerRadius, gap) &&
      initial.x - width / 2 >= marginX &&
      initial.x + width / 2 <= MAP_WIDTH - marginX &&
      initial.y - height / 2 >= marginY &&
      initial.y + height / 2 <= MAP_HEIGHT - marginY
    ) {
      selected = initial;
    } else {
      const angles = 16;

      for (let radius = 10; radius <= 520 && !selected; radius += 10) {
        for (let index = 0; index < angles; index += 1) {
          const angle = (index * Math.PI * 2) / angles;
          const candidate = clampBox(
            seed.key,
            initial.x + Math.cos(angle) * radius,
            initial.y + Math.sin(angle) * radius,
            width,
            height,
          );

          if (
            candidate.x - width / 2 < marginX ||
            candidate.x + width / 2 > MAP_WIDTH - marginX ||
            candidate.y - height / 2 < marginY ||
            candidate.y + height / 2 > MAP_HEIGHT - marginY
          ) {
            continue;
          }
          if (!collides(candidate, placed, markers, markerRadius, gap)) {
            selected = candidate;
            break;
          }
        }
      }
    }

    const box = selected ?? initial;

    placed.push(box);
    result[seed.key] = { x: box.x, y: box.y };
  }

  return result;
}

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
