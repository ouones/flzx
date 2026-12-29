import type { GlobeSegmentInput, GlobeServerInput } from "../globe/model.ts";

import assert from "node:assert/strict";
import test from "node:test";

import { buildGlobeModel } from "../globe/model.ts";

import { buildMapRoutes } from "./map-route-geometry.ts";
import { MAP_HEIGHT, MAP_WIDTH, projectLonLat } from "./projection.ts";
import { WORLD_MAP_PATHS } from "./world-map-paths.ts";

type Point = [number, number];

function parseSubpaths(d: string): Point[][] {
  const subpaths: Point[][] = [];
  let current: Point[] = [];

  for (const command of d.match(/[MLZ][^MLZ]*/g) ?? []) {
    if (command[0] === "M") {
      if (current.length > 0) subpaths.push(current);
      current = [];
    }
    if (command[0] === "Z") {
      if (current.length > 0) {
        current.push([...current[0]] as Point);
        subpaths.push(current);
        current = [];
      }
      continue;
    }
    const numbers = command.slice(1).trim().split(/[ ,]+/).map(Number);

    for (let index = 0; index < numbers.length; index += 2) {
      current.push([numbers[index], numbers[index + 1]]);
    }
  }
  if (current.length > 0) subpaths.push(current);

  return subpaths;
}

const landPolygons = WORLD_MAP_PATHS.flatMap(parseSubpaths);

function isLand(lon: number, lat: number): boolean {
  const point = projectLonLat(lon, lat);
  let inside = false;

  for (const polygon of landPolygons) {
    let hit = false;

    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const [xi, yi] = polygon[i];
      const [xj, yj] = polygon[j];

      if (
        yi > point.y !== yj > point.y &&
        point.x < ((xj - xi) * (point.y - yi)) / (yj - yi) + xi
      ) {
        hit = !hit;
      }
    }
    if (hit) {
      inside = !inside;
    }
  }

  return inside;
}

test("land geometry is Pacific-centred with Asia left and North America right", () => {
  const tokyo = projectLonLat(139.69, 35.69);
  const beijing = projectLonLat(116.4, 39.9);
  const hongKong = projectLonLat(114.17, 22.32);
  const losAngeles = projectLonLat(-118.24, 34.05);
  const unitedStates = projectLonLat(-98.5, 39.8);

  assert.equal(isLand(139.69, 35.69), true, "Tokyo should be on land");
  assert.equal(isLand(116.4, 39.9), true, "Beijing should be on land");
  assert.equal(isLand(114.17, 22.32), true, "Hong Kong should be on land");
  assert.equal(isLand(-118.24, 34.05), true, "Los Angeles should be on land");
  assert.equal(isLand(-98.5, 39.8), true, "North America should be on land");
  assert.equal(isLand(-160, 0), false, "mid-Pacific should be sea");
  assert.equal(isLand(80, -20), false, "Indian Ocean should be sea");
  assert.equal(isLand(-120, -30), false, "South Pacific should be sea");
  assert.equal(isLand(-30, 30), false, "North Atlantic should be sea");

  assert.ok(tokyo.x < 480, `Tokyo x ${tokyo.x} should be left of centre`);
  assert.ok(beijing.x < 480, `Beijing x ${beijing.x} should be left of centre`);
  assert.ok(hongKong.x < 480, `Hong Kong x ${hongKong.x} should be left`);
  assert.ok(losAngeles.x > 700, `Los Angeles x ${losAngeles.x} right`);
  assert.ok(unitedStates.x > 700, `US x ${unitedStates.x} right`);
  assert.ok(hongKong.x + 300 < losAngeles.x);
});

test("projected country paths stay in bounds and split cleanly at both seams", () => {
  assert.ok(WORLD_MAP_PATHS.length >= 100);
  let edgePoints = 0;
  let maxSegmentDx = 0;

  for (const d of WORLD_MAP_PATHS) {
    assert.equal(d.includes("NaN"), false);
    for (const polygon of parseSubpaths(d)) {
      for (let index = 0; index < polygon.length; index += 1) {
        const [x, y] = polygon[index];

        assert.ok(x >= 0 && x <= MAP_WIDTH, `x out of range: ${x}`);
        assert.ok(y >= 0 && y <= MAP_HEIGHT, `y out of range: ${y}`);
        if (x <= 0.15 || x >= MAP_WIDTH - 0.15) edgePoints += 1;
        if (index > 0) {
          maxSegmentDx = Math.max(
            maxSegmentDx,
            Math.abs(x - polygon[index - 1][0]),
          );
        }
      }
    }
  }

  assert.ok(edgePoints >= 20, `expected seam edge points, got ${edgePoints}`);
  assert.ok(
    maxSegmentDx < 400,
    `seam wrap produced a long chord: ${maxSegmentDx}px`,
  );
});

test("Hong Kong to US route crosses the real Pacific instead of Europe", () => {
  const servers: GlobeServerInput[] = [
    { id: 1, name: "HK-01", status: 1, countryCode: "HK" },
    { id: 2, name: "US-01", status: 1, countryCode: "US" },
  ];
  const segment: GlobeSegmentInput = {
    id: "hk-us",
    forwardId: 1,
    forwardName: "hk-us",
    entry: { id: "entry", nodeId: 1 },
    target: { nodeId: 2 },
  };
  const model = buildGlobeModel({ servers, segments: [segment] });
  const [route] = buildMapRoutes(model);

  assert.ok(route?.mid);
  assert.equal(route.polylines.length, 1);
  const points = route.polylines[0];
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);

  assert.ok(Math.min(...xs) > 350, "route should not swing through Europe");
  assert.ok(Math.max(...xs) < 810);
  assert.ok(Math.min(...ys) > 40 && Math.max(...ys) < 230);
  assert.ok(
    route.mid.x > 500 && route.mid.x < 700,
    `route midpoint should be in the Pacific: ${route.mid.x}`,
  );
  assert.ok(
    route.mid.y < 130,
    `great-circle arc should bend north: ${route.mid.y}`,
  );
  for (let index = 1; index < points.length; index += 1) {
    assert.ok(
      Math.abs(points[index].x - points[index - 1].x) < 40,
      "route should stay continuous across the Pacific",
    );
  }
});
