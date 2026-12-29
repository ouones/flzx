import assert from "node:assert/strict";
import test from "node:test";

import { REGION_COORDINATES } from "../globe/region-coordinates.ts";

import {
  MAP_HEIGHT,
  MAP_MAX_LATITUDE,
  MAP_MIN_LATITUDE,
  MAP_WIDTH,
  projectRegionCode,
} from "./projection.ts";

test("regions outside the map projection latitude range stay unlocated", () => {
  assert.equal(projectRegionCode("AQ"), null);
  assert.equal(REGION_COORDINATES.AQ[1] < MAP_MIN_LATITUDE, true);

  for (const code of Object.keys(REGION_COORDINATES)) {
    const latitude = REGION_COORDINATES[code][1];

    if (latitude < MAP_MIN_LATITUDE || latitude > MAP_MAX_LATITUDE) continue;
    const point = projectRegionCode(code);

    assert.ok(point, code);
    assert.ok(point.x >= 0 && point.x <= MAP_WIDTH, `${code} x`);
    assert.ok(point.y >= 0 && point.y <= MAP_HEIGHT, `${code} y`);
  }
});
