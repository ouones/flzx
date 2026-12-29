import type {
  GlobeMarkerType,
  GlobeModel,
  GlobeSelection,
} from "../globe/model.ts";
import type { MapPoint } from "./projection.ts";

import { MAP_HEIGHT, MAP_WIDTH, projectRegionCode } from "./projection.ts";

export type MapMarkerType = GlobeMarkerType;

export interface MapMarker {
  key: string;
  type: MapMarkerType;
  regionCode: string;
  anchor: MapPoint;
  point: MapPoint;
  offset: MapPoint;
}

export interface MapMarkerLayout {
  markers: MapMarker[];
  /** Actual rendered marker centers keyed by markerKey(type, regionCode). */
  points: Record<string, MapPoint>;
}

export interface MapMarkerLeader {
  key: string;
  type: MapMarkerType;
  regionCode: string;
  anchor: MapPoint;
  point: MapPoint;
}

export const MAP_MARKER_LEADER_MIN_DISTANCE = 10;

export interface MapMarkerLayoutOptions {
  minDistance?: number;
  margin?: number;
}

const DEFAULT_MIN_DISTANCE = 58;
const DEFAULT_MARGIN = 18;

export function markerKey(type: MapMarkerType, regionCode: string): string {
  return `${type}:${regionCode}`;
}

export function mapMarkerSelection(
  type: MapMarkerType,
  regionCode: string,
): GlobeSelection {
  return { kind: "region", regionCode, marker: type };
}

function clampCandidate(point: MapPoint, margin: number): MapPoint | null {
  if (
    point.x < margin ||
    point.x > MAP_WIDTH - margin ||
    point.y < margin ||
    point.y > MAP_HEIGHT - margin
  ) {
    return null;
  }

  return point;
}

function pointIsFree(
  point: MapPoint,
  placed: MapPoint[],
  minDistance: number,
): boolean {
  return placed.every(
    (other) => Math.hypot(point.x - other.x, point.y - other.y) >= minDistance,
  );
}

function placeMarker(
  anchor: MapPoint,
  placed: MapPoint[],
  minDistance: number,
  margin: number,
): MapPoint {
  const clampedAnchor = clampCandidate(anchor, margin) ?? anchor;

  if (pointIsFree(clampedAnchor, placed, minDistance)) return clampedAnchor;

  // Deterministic spiral search: nearest free point to the anchor, preferring
  // the lower-left ocean side of a shared anchor first.
  const step = 6;
  const maxRadius = 600;

  for (let radius = step; radius <= maxRadius; radius += step) {
    const count = Math.max(16, Math.ceil((2 * Math.PI * radius) / step));
    const startAngle = (Math.PI * 3) / 4;

    for (let index = 0; index < count; index += 1) {
      const angle = startAngle + (index * 2 * Math.PI) / count;
      const point = clampCandidate(
        {
          x: anchor.x + Math.cos(angle) * radius,
          y: anchor.y + Math.sin(angle) * radius,
        },
        margin,
      );

      if (!point) continue;
      if (pointIsFree(point, placed, minDistance)) return point;
    }
  }

  return clampedAnchor;
}

/**
 * Shared marker placement for the DOM overlay, route endpoints and touch
 * hit targets. Returns each visible marker's original anchor and actual
 * rendered center in the shared 1000x480 map coordinate space.
 */
export function computeMapMarkerLayout(
  model: GlobeModel,
  options: MapMarkerLayoutOptions = {},
): MapMarkerLayout {
  const minDistance = options.minDistance ?? DEFAULT_MIN_DISTANCE;
  const margin = options.margin ?? DEFAULT_MARGIN;
  const seeds: Array<{
    type: MapMarkerType;
    regionCode: string;
    anchor: MapPoint;
  }> = [];

  for (const region of model.regions) {
    const anchor = projectRegionCode(region.regionCode);

    if (anchor) {
      seeds.push({ type: "managed", regionCode: region.regionCode, anchor });
    }
  }
  for (const region of model.externalRegions) {
    const anchor = projectRegionCode(region.regionCode);

    if (anchor) {
      seeds.push({ type: "external", regionCode: region.regionCode, anchor });
    }
  }

  const placed: MapPoint[] = [];
  const markers: MapMarker[] = [];
  const points: Record<string, MapPoint> = {};

  for (const seed of seeds) {
    const point = placeMarker(seed.anchor, placed, minDistance, margin);
    const marker: MapMarker = {
      key: markerKey(seed.type, seed.regionCode),
      type: seed.type,
      regionCode: seed.regionCode,
      anchor: seed.anchor,
      point,
      offset: {
        x: point.x - seed.anchor.x,
        y: point.y - seed.anchor.y,
      },
    };

    placed.push(point);
    markers.push(marker);
    points[marker.key] = point;
  }

  return { markers, points };
}

export function markerPoint(
  layout: MapMarkerLayout,
  type: MapMarkerType,
  regionCode: string,
): MapPoint | undefined {
  return layout.points[markerKey(type, regionCode)];
}

/**
 * Markers pushed aside by collision avoidance stay tied to their real region
 * anchor with a thin leader line, so a displaced diamond is not mistaken for
 * a neighbouring region. Markers placed on their anchor need no line.
 */
export function markerLeaderLines(
  layout: MapMarkerLayout,
  minDistance = MAP_MARKER_LEADER_MIN_DISTANCE,
): MapMarkerLeader[] {
  return layout.markers
    .filter(
      (marker) => Math.hypot(marker.offset.x, marker.offset.y) >= minDistance,
    )
    .map((marker) => ({
      key: marker.key,
      type: marker.type,
      regionCode: marker.regionCode,
      anchor: marker.anchor,
      point: marker.point,
    }));
}
