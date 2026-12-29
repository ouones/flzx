import { useMemo } from "react";

import {
  MAP_HEIGHT,
  MAP_WIDTH,
  projectLonLat,
} from "./projection.ts";
import { WORLD_MAP_PATHS } from "./world-map-paths.ts";

const LONGITUDE_LINES: Array<{ lon: number; label: string }> = [
  { lon: 0, label: "0°" },
  { lon: 60, label: "60°E" },
  { lon: 120, label: "120°E" },
  { lon: 180, label: "180°" },
  { lon: 240, label: "120°W" },
  { lon: 300, label: "60°W" },
];

const LATITUDE_LINES: Array<{ lat: number; label?: string }> = [
  { lat: 60, label: "60°N" },
  { lat: 30 },
  { lat: 0, label: "0°" },
  { lat: -30 },
  { lat: -60, label: "60°S" },
];

/**
 * Static 2D world map: light land, thin coastlines and a faint graticule.
 * Theme colours live in globals.css (`--map-*`) so both modes stay crisp.
 */
export default function MapBaseLayer() {
  const grid = useMemo(
    () =>
      LONGITUDE_LINES.map((line) => {
        const x = projectLonLat(line.lon, 0).x;

        return (
          <line
            key={`lon-${line.lon}`}
            className="map-grid-line"
            stroke="var(--map-grid)"
            strokeWidth={1}
            x1={x}
            x2={x}
            y1={0}
            y2={MAP_HEIGHT}
          />
        );
      }),
    [],
  );

  const latitudeGrid = useMemo(
    () =>
      LATITUDE_LINES.map((line) => {
        const y = projectLonLat(0, line.lat).y;

        return (
          <line
            key={`lat-${line.lat}`}
            className="map-grid-line"
            stroke="var(--map-grid)"
            strokeWidth={1}
            x1={0}
            x2={MAP_WIDTH}
            y1={y}
            y2={y}
          />
        );
      }),
    [],
  );

  return (
    <>
      <rect
        data-map-sea="true"
        fill="var(--map-water)"
        height={MAP_HEIGHT}
        width={MAP_WIDTH}
        x={0}
        y={0}
      />
      <g data-map-layer="grid">
        {grid}
        {latitudeGrid}
      </g>
      <g
        className="map-land-path"
        data-map-layer="land"
        fill="var(--map-land)"
        stroke="var(--map-coast)"
        strokeLinejoin="round"
        strokeWidth={0.7}
      >
        {WORLD_MAP_PATHS.map((path, index) => (
          <path key={index} d={path} />
        ))}
      </g>
      <g data-map-layer="labels" fill="var(--map-grid-label)" fontSize={13}>
        {LONGITUDE_LINES.map((line) => {
          const x = projectLonLat(line.lon, 0).x;

          return (
            <text
              key={`lon-label-${line.lon}`}
              textAnchor="middle"
              x={x}
              y={18}
            >
              {line.label}
            </text>
          );
        })}
        {LATITUDE_LINES.filter((line) => line.label).map((line) => {
          const y = projectLonLat(0, line.lat).y;

          return (
            <text key={`lat-label-${line.lat}`} x={18} y={y - 6}>
              {line.label}
            </text>
          );
        })}
      </g>
    </>
  );
}
