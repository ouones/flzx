import type { GlobeModel } from "../globe/model.ts";
import type { MapPoint } from "./projection.ts";

import { geoDistance, geoInterpolate } from "d3-geo";

import { REGION_COORDINATES } from "../globe/region-coordinates.ts";

import { projectLonLat } from "./projection.ts";

export interface MapRouteGeometry {
  key: string;
  from: string;
  to: string;
  polylines: MapPoint[][];
  mid: MapPoint | null;
}

/**
 * Builds screen-space route paths on the shared Pacific-centred map.
 * Kept pure so ticket #27 can change aggregation/status styling without
 * touching the base map or the viewport.
 */
export function buildMapRoutes(model: GlobeModel): MapRouteGeometry[] {
  const routes: MapRouteGeometry[] = [];

  for (const line of model.lines) {
    if (line.isLoop) continue;
    const fromCoord = REGION_COORDINATES[line.from];
    const toCoord = REGION_COORDINATES[line.to];

    if (!fromCoord || !toCoord) {
      routes.push({
        key: line.key,
        from: line.from,
        to: line.to,
        polylines: [],
        mid: null,
      });
      continue;
    }
    const interpolate = geoInterpolate([...fromCoord], [...toCoord]);
    const angular = geoDistance([...fromCoord], [...toCoord]);
    const steps = Math.max(
      12,
      Math.min(48, Math.ceil(angular / (Math.PI / 36))),
    );
    const fromPoint = projectLonLat(fromCoord[0], fromCoord[1]);
    const toPoint = projectLonLat(toCoord[0], toCoord[1]);
    const reverseKey = `${line.to}>${line.from}`;
    const side = line.hasReverse ? (line.key < reverseKey ? 1 : -1) : 0;
    const dx = toPoint.x - fromPoint.x;
    const dy = toPoint.y - fromPoint.y;
    const chord = Math.hypot(dx, dy) || 1;
    const perpX = -dy / chord;
    const perpY = dx / chord;
    const polylines: MapPoint[][] = [];
    let current: MapPoint[] = [];
    let mid: MapPoint | null = null;

    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const [lon, lat] = interpolate(t);
      const point = projectLonLat(lon, lat);
      const previous = current[current.length - 1];

      if (previous && Math.abs(point.x - previous.x) > 500) {
        if (current.length > 1) polylines.push(current);
        current = [];
      }
      const offset = side * 9 * Math.sin(Math.PI * t);
      const placed = {
        x: point.x + perpX * offset,
        y: point.y + perpY * offset,
      };

      if (i === Math.floor(steps / 2)) mid = placed;
      current.push(placed);
    }
    if (current.length > 1) polylines.push(current);
    if (!mid && polylines.length > 0) {
      const first = polylines[0];

      mid = first[Math.floor(first.length / 2)] ?? null;
    }

    routes.push({
      key: line.key,
      from: line.from,
      to: line.to,
      polylines,
      mid,
    });
  }

  return routes;
}

export function polylinePath(polylines: MapPoint[][]): string {
  return polylines
    .map((points) =>
      points
        .map(
          (point, index) =>
            `${index === 0 ? "M" : "L"}${point.x.toFixed(1)} ${point.y.toFixed(1)}`,
        )
        .join(" "),
    )
    .join(" ");
}
