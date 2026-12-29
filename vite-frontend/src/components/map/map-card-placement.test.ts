import assert from "node:assert/strict";
import test from "node:test";

import { placeMapCard } from "./map-card-placement.ts";

test("card placement clamps inside the actual stage on all sides", () => {
  const stage = { left: 100, top: 50, width: 800, height: 420 };

  const topLeft = placeMapCard({ x: 105, y: 55 }, stage);

  assert.ok(topLeft.left >= 108);
  assert.ok(topLeft.top >= 58);
  assert.ok(topLeft.left + topLeft.width <= 900 - 8);
  assert.ok(topLeft.top + topLeft.maxHeight <= 470 - 8);
  assert.equal(topLeft.width, 224);
  assert.equal(topLeft.maxHeight, 160);

  const bottomRight = placeMapCard({ x: 895, y: 465 }, stage);

  assert.ok(bottomRight.left >= 108);
  assert.ok(bottomRight.left + bottomRight.width <= 900 - 8);
  assert.ok(bottomRight.top >= 58);
  assert.ok(bottomRight.top + bottomRight.maxHeight <= 470 - 8);
});

test("card placement uses available height and remains scrollable on short stages", () => {
  const stage = { left: 0, top: 0, width: 390, height: 220 };
  const placement = placeMapCard({ x: 195, y: 110 }, stage);

  assert.equal(placement.width, 224);
  assert.equal(placement.maxHeight, 160);
  assert.ok(placement.top >= 8);
  assert.ok(placement.top + placement.maxHeight <= 212);

  const veryShort = placeMapCard(
    { x: 195, y: 95 },
    { left: 0, top: 0, width: 390, height: 180 },
  );

  assert.ok(veryShort.maxHeight <= 164);
  assert.ok(veryShort.maxHeight >= 80);
  assert.ok(veryShort.top + veryShort.maxHeight <= 172);
});
