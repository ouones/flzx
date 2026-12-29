import type { GlobeLine, GlobeLineMember, GlobeModel } from "../globe/model.ts";
import type { MapMarkerLayout } from "./map-marker-layout.ts";
import type { MapPoint } from "./projection.ts";

import { geoDistance, geoInterpolate } from "d3-geo";

import { REGION_COORDINATES } from "../globe/region-coordinates.ts";

import { markerPoint } from "./map-marker-layout.ts";
import { projectLonLat, projectRegionCode } from "./projection.ts";

export type MapRegionPointResolver = (regionCode: string) => MapPoint | null;

export interface MapRouteArrow {
  x: number;
  y: number;
  angle: number;
}

export interface MapRouteGeometry {
  key: string;
  from: string;
  to: string;
  fromPoint: MapPoint;
  toPoint: MapPoint;
  polylines: MapPoint[][];
  /** Serialized SVG path cached once with the geometry. */
  path: string;
  arrows: MapRouteArrow[];
  mid: MapPoint | null;
}

export interface BuildMapRoutesOptions {
  /** Shared marker layout including collision-avoidance offsets. */
  layout?: MapMarkerLayout;
  /** Visible members used to pick a consistent anchor for mixed targets. */
  routeMembers?: (line: GlobeLine) => GlobeLineMember[];
  /** Optional pre-filtered lines so hidden routes are not projected. */
  lines?: readonly GlobeLine[];
  /** Legacy direct resolver, used when no shared marker layout is supplied. */
  resolveRegionPoint?: MapRegionPointResolver;
}

function routeEndpoints(
  line: GlobeLine,
  members: GlobeLineMember[],
  options: BuildMapRoutesOptions,
): { from: MapPoint; to: MapPoint } | null {
  const layout = options.layout;

  if (layout) {
    const from =
      markerPoint(layout, "managed", line.from) ?? projectRegionCode(line.from);
    const hasManagedTarget = members.some((member) => member.targetManaged);
    const hasExternalTarget = members.some((member) => !member.targetManaged);
    // Mixed managed/external targets anchor on the managed marker so both the
    // route and its merged card stay on one explicit, repeatable endpoint.
    const targetType =
      hasManagedTarget || !hasExternalTarget ? "managed" : "external";
    const to =
      markerPoint(layout, targetType, line.to) ??
      markerPoint(
        layout,
        targetType === "managed" ? "external" : "managed",
        line.to,
      ) ??
      projectRegionCode(line.to);

    return from && to ? { from, to } : null;
  }
  const resolve = options.resolveRegionPoint ?? projectRegionCode;
  const from = resolve(line.from);
  const to = resolve(line.to);

  return from && to ? { from, to } : null;
}

function polylineLength(points: MapPoint[]): number {
  let length = 0;

  for (let index = 1; index < points.length; index += 1) {
    length += Math.hypot(
      points[index].x - points[index - 1].x,
      points[index].y - points[index - 1].y,
    );
  }

  return length;
}

function pointAlongPolyline(
  points: MapPoint[],
  fraction: number,
): { point: MapPoint; angle: number } | null {
  if (points.length < 2) return null;
  const total = polylineLength(points);

  if (total <= 0) return null;
  const target = total * fraction;
  let travelled = 0;

  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1];
    const current = points[index];
    const dx = current.x - previous.x;
    const dy = current.y - previous.y;
    const step = Math.hypot(dx, dy);

    if (step <= 0) continue;
    if (travelled + step >= target || index === points.length - 1) {
      const t = Math.max(0, Math.min(1, (target - travelled) / step));
      const before = points[Math.max(0, index - 2)];
      const after = points[Math.min(points.length - 1, index + 1)];
      const tangentX = after.x - before.x;
      const tangentY = after.y - before.y;

      return {
        point: {
          x: previous.x + dx * t,
          y: previous.y + dy * t,
        },
        angle: (Math.atan2(tangentY, tangentX) * 180) / Math.PI,
      };
    }
    travelled += step;
  }

  return null;
}

function arrowsForPolylines(polylines: MapPoint[][]): MapRouteArrow[] {
  const arrows: MapRouteArrow[] = [];

  for (const points of polylines) {
    const length = polylineLength(points);

    if (length < 8) continue;
    const fractions = length > 36 ? [0.32, 0.68] : [0.5];

    for (const fraction of fractions) {
      const sample = pointAlongPolyline(points, fraction);

      if (sample) {
        arrows.push({
          x: sample.point.x,
          y: sample.point.y,
          angle: sample.angle,
        });
      }
    }
  }

  return arrows;
}

function midpointForPolylines(polylines: MapPoint[][]): MapPoint | null {
  let longest: MapPoint[] | null = null;
  let longestLength = -1;

  for (const points of polylines) {
    const length = polylineLength(points);

    if (length > longestLength) {
      longest = points;
      longestLength = length;
    }
  }
  if (!longest) return null;

  return pointAlongPolyline(longest, 0.5)?.point ?? longest[0] ?? null;
}

/**
 * Builds screen-space route paths on the shared Pacific-centred map.
 * Kept pure so ticket #27 can change aggregation/status styling without
 * touching the base map or the viewport.
 */
export function buildMapRoutes(
  model: GlobeModel,
  options: BuildMapRoutesOptions = {},
): MapRouteGeometry[] {
  const routes: MapRouteGeometry[] = [];

  for (const line of options.lines ?? model.lines) {
    if (line.isLoop || line.from === line.to) continue;
    if (!projectRegionCode(line.from) || !projectRegionCode(line.to)) continue;
    const fromCoord = REGION_COORDINATES[line.from];
    const toCoord = REGION_COORDINATES[line.to];

    if (!fromCoord || !toCoord) continue;
    const members = options.routeMembers?.(line) ?? line.members;
    const endpoints = routeEndpoints(line, members, options);

    if (!endpoints) continue;
    const fromPoint = endpoints.from;
    const toPoint = endpoints.to;
    const baseFrom = projectLonLat(fromCoord[0], fromCoord[1]);
    const baseTo = projectLonLat(toCoord[0], toCoord[1]);
    const interpolate = geoInterpolate([...fromCoord], [...toCoord]);
    const angular = geoDistance([...fromCoord], [...toCoord]);
    const steps = Math.max(
      12,
      Math.min(48, Math.ceil(angular / (Math.PI / 36))),
    );
    const reverseKey = `${line.to}>${line.from}`;
    const canonicalForward = line.key < reverseKey;
    const canonicalFrom = canonicalForward ? fromPoint : toPoint;
    const canonicalTo = canonicalForward ? toPoint : fromPoint;
    const dx = canonicalTo.x - canonicalFrom.x;
    const dy = canonicalTo.y - canonicalFrom.y;
    const chord = Math.hypot(dx, dy) || 1;
    const perpX = -dy / chord;
    const perpY = dx / chord;
    // Both directions share the canonical normal; only the side flips so
    // reciprocal arcs cannot collapse onto the same curve.
    const side = line.hasReverse ? (canonicalForward ? 1 : -1) : 0;
    const polylines: MapPoint[][] = [];
    let current: MapPoint[] = [];
    let previousBaseX: number | null = null;

    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const [lon, lat] = interpolate(t);
      const base = projectLonLat(lon, lat);

      if (previousBaseX !== null && Math.abs(base.x - previousBaseX) > 500) {
        if (current.length > 1) polylines.push(current);
        current = [];
      }
      previousBaseX = base.x;
      const offset = side * 9 * Math.sin(Math.PI * t);
      const shiftX =
        (fromPoint.x - baseFrom.x) * (1 - t) + (toPoint.x - baseTo.x) * t;
      const shiftY =
        (fromPoint.y - baseFrom.y) * (1 - t) + (toPoint.y - baseTo.y) * t;
      const placed =
        i === 0
          ? { x: fromPoint.x, y: fromPoint.y }
          : i === steps
            ? { x: toPoint.x, y: toPoint.y }
            : {
                x: base.x + shiftX + perpX * offset,
                y: base.y + shiftY + perpY * offset,
              };

      current.push(placed);
    }
    if (current.length > 1) polylines.push(current);
    if (polylines.length === 0) continue;

    routes.push({
      key: line.key,
      from: line.from,
      to: line.to,
      fromPoint,
      toPoint,
      polylines,
      path: polylinePath(polylines),
      arrows: arrowsForPolylines(polylines),
      mid: midpointForPolylines(polylines),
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
