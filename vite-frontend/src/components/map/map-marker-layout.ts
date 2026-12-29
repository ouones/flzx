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
}

export interface MapMarkerLayout {
  markers: MapMarker[];
  /** Rendered marker centers keyed by markerKey(regionCode). */
  points: Record<string, MapPoint>;
}

/** One marker per region, anchored at its projected coordinate. */
export function markerKey(regionCode: string): string {
  return regionCode;
}

export function mapMarkerSelection(
  _type: MapMarkerType,
  regionCode: string,
): GlobeSelection {
  return { kind: "region", regionCode };
}

export interface MapMarkerStage {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface MapMarkerViewport {
  zoom: number;
  x: number;
  y: number;
}

export interface MapMarkerScreenPoint {
  clientX: number;
  clientY: number;
}

/**
 * Screen-space center of a fixed map anchor after the shared viewport
 * transform (`translate(x, y) scale(zoom)`, origin top-left).
 */
export function markerScreenCenter(
  anchor: MapPoint,
  stage: MapMarkerStage,
  view: MapMarkerViewport,
): MapMarkerScreenPoint {
  return {
    clientX:
      stage.left + view.x + view.zoom * (anchor.x / MAP_WIDTH) * stage.width,
    clientY:
      stage.top + view.y + view.zoom * (anchor.y / MAP_HEIGHT) * stage.height,
  };
}

/** Inverse-scale keeps the touch target screen-sized and centered on anchor. */
export function markerButtonTransform(zoom: number): string {
  return `translate(-50%, -50%) scale(${1 / zoom})`;
}

/**
 * Overlapping transparent hit targets resolve to the marker whose fixed
 * anchor center is nearest to the tap point. Ties stay deterministic
 * regardless of marker order.
 */
export function pickNearestMarker(
  point: MapMarkerScreenPoint,
  markers: readonly MapMarker[],
  stage: MapMarkerStage,
  view: MapMarkerViewport,
): GlobeSelection | null {
  let nearest: MapMarker | null = null;
  let best = Infinity;

  for (const marker of markers) {
    const center = markerScreenCenter(marker.anchor, stage, view);
    const distance = Math.hypot(
      point.clientX - center.clientX,
      point.clientY - center.clientY,
    );

    if (
      distance < best - 1e-9 ||
      (Math.abs(distance - best) <= 1e-9 &&
        nearest !== null &&
        marker.regionCode < nearest.regionCode)
    ) {
      best = distance;
      nearest = marker;
    }
  }

  return nearest ? mapMarkerSelection(nearest.type, nearest.regionCode) : null;
}

/**
 * Shared fixed marker positions for the DOM overlay, route endpoints and
 * touch hit targets. Each locatable region keeps its projected coordinate;
 * a region with managed servers uses the managed type even when external
 * nodes are present.
 */
export function computeMapMarkerLayout(model: GlobeModel): MapMarkerLayout {
  const markers: MapMarker[] = [];
  const points: Record<string, MapPoint> = {};
  const seen = new Set<string>();

  const addMarker = (regionCode: string, type: MapMarkerType) => {
    if (seen.has(regionCode)) return;
    const anchor = projectRegionCode(regionCode);

    if (!anchor) return;
    seen.add(regionCode);
    markers.push({
      key: markerKey(regionCode),
      type,
      regionCode,
      anchor,
      point: anchor,
    });
    points[regionCode] = anchor;
  };

  for (const region of model.regions) {
    addMarker(region.regionCode, "managed");
  }
  for (const region of model.externalRegions) {
    addMarker(region.regionCode, "external");
  }

  return { markers, points };
}

export function markerPoint(
  layout: MapMarkerLayout,
  regionCode: string,
): MapPoint | undefined {
  return layout.points[regionCode];
}
