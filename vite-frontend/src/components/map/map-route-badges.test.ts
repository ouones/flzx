import assert from "node:assert/strict";
import test from "node:test";

import {
  layoutMapRouteBadges,
  routeBadgeLeaders,
} from "./map-route-badge-layout.ts";

test("dense route badges are offset into non-overlapping boxes inside the map", () => {
  const seeds = [
    { key: "A>B", point: { x: 500, y: 200 }, width: 110, height: 24 },
    { key: "A>C", point: { x: 505, y: 204 }, width: 110, height: 24 },
    { key: "A>D", point: { x: 500, y: 198 }, width: 110, height: 24 },
    { key: "A>E", point: { x: 990, y: 12 }, width: 110, height: 24 },
  ];
  const positions = layoutMapRouteBadges(seeds, {
    markers: [{ x: 500, y: 200 }],
    markerRadius: 17,
    gap: 4,
    marginX: 8,
    marginY: 8,
  });
  const boxes = seeds.map((seed) => ({
    ...positions[seed.key],
    width: seed.width,
    height: seed.height,
  }));

  for (const box of boxes) {
    assert.ok(box.x - box.width / 2 >= 7.9);
    assert.ok(box.x + box.width / 2 <= 992.1);
    assert.ok(box.y - box.height / 2 >= 7.9);
    assert.ok(box.y + box.height / 2 <= 472.1);
  }
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const overlap =
        Math.abs(boxes[i].x - boxes[j].x) * 2 <
          boxes[i].width + boxes[j].width + 8 &&
        Math.abs(boxes[i].y - boxes[j].y) * 2 <
          boxes[i].height + boxes[j].height + 8;

      assert.equal(overlap, false, `${seeds[i].key} overlaps ${seeds[j].key}`);
    }
  }
});

test("displaced route badges keep a leader back to their own route midpoint", () => {
  const seeds = [
    { key: "A>B", point: { x: 500, y: 200 } },
    { key: "A>C", point: { x: 500, y: 200 } },
    { key: "C>D", point: { x: 700, y: 220 } },
  ];
  const positions = layoutMapRouteBadges(
    [
      { ...seeds[0], width: 110, height: 24 },
      { ...seeds[1], width: 110, height: 24 },
      { ...seeds[2], width: 60, height: 24 },
    ],
    {
      markers: [{ x: 500, y: 200 }],
      markerRadius: 17,
      gap: 4,
      marginX: 8,
      marginY: 8,
    },
  );
  const leaders = routeBadgeLeaders(seeds, positions);
  const leaderKeys = leaders.map((leader) => leader.key).sort();

  // The isolated badge stays on its midpoint and needs no connector line.
  assert.equal(leaderKeys.includes("C>D"), false);
  assert.deepEqual(leaderKeys, ["A>B", "A>C"]);
  for (const leader of leaders) {
    const seed = seeds.find((item) => item.key === leader.key);

    assert.ok(seed);
    assert.deepEqual(leader.anchor, seed.point);
    assert.deepEqual(leader.point, positions[leader.key]);
    assert.ok(
      Math.hypot(
        leader.point.x - leader.anchor.x,
        leader.point.y - leader.anchor.y,
      ) >= 12,
    );
  }
});
