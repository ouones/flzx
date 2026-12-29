import { REGION_COORDINATES } from "../globe/region-coordinates.ts";

/** Shared flat-map coordinate space (pre-projected Natural Earth paths). */
export const MAP_WIDTH = 1000;
export const MAP_HEIGHT = 480;
export const MAP_CENTER_LONGITUDE = 160;
export const MAP_MAX_LATITUDE = 90;
export const MAP_MIN_LATITUDE = -70;

export interface MapPoint {
  x: number;
  y: number;
}

function normalizeLongitude(lon: number): number {
  // Map left edge is 160 - 180 = -20°; the antimeridian 180° stays inside.
  const shifted = lon + (180 - MAP_CENTER_LONGITUDE);

  return ((shifted % 360) + 360) % 360;
}

/** Project lon/lat (degrees) to the shared 1000x480 map viewBox. */
export function projectLonLat(lon: number, lat: number): MapPoint {
  const x = (normalizeLongitude(lon) / 360) * MAP_WIDTH;
  const y =
    ((MAP_MAX_LATITUDE - lat) / (MAP_MAX_LATITUDE - MAP_MIN_LATITUDE)) *
    MAP_HEIGHT;

  return { x, y };
}

export function projectRegionCode(regionCode: string): MapPoint | null {
  const coordinates = REGION_COORDINATES[regionCode];

  if (!coordinates) return null;
  const [lon, lat] = coordinates;

  if (
    !Number.isFinite(lon) ||
    !Number.isFinite(lat) ||
    lat < MAP_MIN_LATITUDE ||
    lat > MAP_MAX_LATITUDE
  ) {
    return null;
  }

  return projectLonLat(lon, lat);
}

/** x% / y% within the map stage, shared by DOM overlays and hit targets. */
export function pointToPercent(point: MapPoint): { left: string; top: string } {
  return {
    left: `${(point.x / MAP_WIDTH) * 100}%`,
    top: `${(point.y / MAP_HEIGHT) * 100}%`,
  };
}
