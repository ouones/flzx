import type {
  GlobeMarkerType,
  GlobeModel,
  GlobeSelection,
} from "../globe/model.ts";
import type { MapPoint } from "./projection.ts";

import { projectRegionCode } from "./projection.ts";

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
  type: MapMarkerType,
  regionCode: string,
): GlobeSelection {
  return { kind: "region", regionCode, marker: type };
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
