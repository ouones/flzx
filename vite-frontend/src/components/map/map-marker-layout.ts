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

interface MarkerSeed {
  type: MapMarkerType;
  regionCode: string;
  anchor: MapPoint;
}

interface GridOffset {
  i: number;
  j: number;
  distance: number;
}

class MarkerOccupancy {
  private readonly cellSize: number;
  private readonly cells = new Map<string, MapPoint[]>();

  constructor(spacing: number) {
    this.cellSize = Math.max(1, spacing);
  }

  private key(x: number, y: number): string {
    return `${Math.floor(x / this.cellSize)}:${Math.floor(y / this.cellSize)}`;
  }

  add(point: MapPoint) {
    const key = this.key(point.x, point.y);
    const bucket = this.cells.get(key) ?? [];

    bucket.push(point);
    this.cells.set(key, bucket);
  }

  isFree(point: MapPoint, minDistance: number): boolean {
    const cellX = Math.floor(point.x / this.cellSize);
    const cellY = Math.floor(point.y / this.cellSize);

    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        const bucket = this.cells.get(`${cellX + dx}:${cellY + dy}`);

        if (!bucket) continue;
        for (const other of bucket) {
          if (Math.hypot(point.x - other.x, point.y - other.y) < minDistance) {
            return false;
          }
        }
      }
    }

    return true;
  }
}

/**
 * Chooses the largest collision distance that still keeps a bounded grid of
 * candidate positions for every marker. Dense maps adapt spacing instead of
 * scanning forever and falling back to overlapping markers.
 */
function markerSpacing(count: number): number {
  if (count <= 1) return DEFAULT_MIN_DISTANCE;
  const usableWidth = MAP_WIDTH - DEFAULT_MARGIN * 2;
  const usableHeight = MAP_HEIGHT - DEFAULT_MARGIN * 2;
  let spacing = DEFAULT_MIN_DISTANCE;

  while (spacing > 1) {
    const cols = Math.max(1, Math.floor(usableWidth / spacing));
    const rows = Math.max(1, Math.floor(usableHeight / spacing));

    // A square grid candidate can be blocked by at most four existing points.
    if (cols * rows >= count * 4) break;
    spacing -= 1;
  }

  return Math.max(1, spacing);
}

function buildGridOffsets(spacing: number): GridOffset[] {
  const maxI = Math.ceil(MAP_WIDTH / spacing);
  const maxJ = Math.ceil(MAP_HEIGHT / spacing);
  const offsets: GridOffset[] = [];

  for (let i = -maxI; i <= maxI; i += 1) {
    for (let j = -maxJ; j <= maxJ; j += 1) {
      if (i === 0 && j === 0) continue;
      offsets.push({ i, j, distance: i * i + j * j });
    }
  }
  offsets.sort((a, b) => {
    if (a.distance !== b.distance) return a.distance - b.distance;
    // Keep the same lower-left preference as the short spiral search.
    const aLowerLeft = a.i < 0 && a.j >= 0 ? 0 : 1;
    const bLowerLeft = b.i < 0 && b.j >= 0 ? 0 : 1;

    if (aLowerLeft !== bLowerLeft) return aLowerLeft - bLowerLeft;
    if (a.i !== b.i) return a.i - b.i;

    return b.j - a.j;
  });

  return offsets;
}

function insideMap(point: MapPoint): boolean {
  return (
    point.x >= 0 &&
    point.x <= MAP_WIDTH &&
    point.y >= 0 &&
    point.y <= MAP_HEIGHT
  );
}

function insideMargin(point: MapPoint, margin: number): boolean {
  return (
    point.x >= margin &&
    point.x <= MAP_WIDTH - margin &&
    point.y >= margin &&
    point.y <= MAP_HEIGHT - margin
  );
}

function placeMarker(
  anchor: MapPoint,
  occupancy: MarkerOccupancy,
  minDistance: number,
  margin: number,
  offsets: GridOffset[],
): MapPoint | null {
  if (insideMap(anchor) && occupancy.isFree(anchor, minDistance)) {
    return anchor;
  }

  const ringStep = Math.max(6, Math.round(minDistance / 2));
  const maxRadius = Math.min(600, Math.hypot(MAP_WIDTH, MAP_HEIGHT));

  // Bounded spiral around the anchor first; it preserves the lower-left
  // preference for markers that share an anchor.
  for (let radius = minDistance; radius <= maxRadius; radius += ringStep) {
    for (let index = 0; index < 16; index += 1) {
      const angle = Math.PI * 0.75 + (index * Math.PI * 2) / 16;
      const candidate = {
        x: anchor.x + Math.cos(angle) * radius,
        y: anchor.y + Math.sin(angle) * radius,
      };

      if (
        insideMargin(candidate, margin) &&
        occupancy.isFree(candidate, minDistance)
      ) {
        return candidate;
      }
    }
  }

  // Guaranteed bounded fallback: a finite grid around the anchor with spacing
  // large enough that a free slot exists while capacity remains.
  for (const offset of offsets) {
    const candidate = {
      x: anchor.x + offset.i * minDistance,
      y: anchor.y + offset.j * minDistance,
    };

    if (
      insideMargin(candidate, margin) &&
      occupancy.isFree(candidate, minDistance)
    ) {
      return candidate;
    }
  }

  return null;
}

/**
 * Shared marker placement for the DOM overlay, route endpoints and touch
 * hit targets. Returns each visible marker's original anchor and actual
 * rendered center in the shared 1000x480 map coordinate space.
 */
export function computeMapMarkerLayout(model: GlobeModel): MapMarkerLayout {
  const seeds: MarkerSeed[] = [];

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

  const minDistance = markerSpacing(seeds.length);
  const occupancy = new MarkerOccupancy(minDistance);
  const offsets = buildGridOffsets(minDistance);
  const markers: MapMarker[] = [];
  const points: Record<string, MapPoint> = {};

  for (const seed of seeds) {
    const point =
      placeMarker(
        seed.anchor,
        occupancy,
        minDistance,
        DEFAULT_MARGIN,
        offsets,
      ) ?? seed.anchor;

    occupancy.add(point);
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
