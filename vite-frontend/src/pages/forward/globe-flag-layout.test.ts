import assert from "node:assert/strict";
import test from "node:test";

import {
  layoutFlagNodes,
  type FlagBox,
} from "../../components/globe/flag-layout.ts";

const WIDTH = 24;
const HEIGHT = 18;
const GAP = 3;
const PADDING = 4;
const BOUNDS = { width: 280, height: 220, gap: GAP, padding: PADDING };

function denseFlags(): FlagBox[] {
  return [
    { key: "HK", x: 120, y: 92, width: WIDTH, height: HEIGHT },
    { key: "TW", x: 132, y: 93, width: WIDTH, height: HEIGHT },
    { key: "JP", x: 160, y: 82, width: WIDTH, height: HEIGHT },
    { key: "KR", x: 145, y: 80, width: WIDTH, height: HEIGHT },
    { key: "SG", x: 112, y: 105, width: WIDTH, height: HEIGHT },
  ];
}

function assertNoOverlap(
  flags: FlagBox[],
  positions: Map<string, { x: number; y: number }>,
) {
  for (let i = 0; i < flags.length; i += 1) {
    for (let j = i + 1; j < flags.length; j += 1) {
      const a = positions.get(flags[i].key);
      const b = positions.get(flags[j].key);

      assert.ok(a && b, "missing position");
      const overlapX =
        (flags[i].width + flags[j].width) / 2 + GAP - Math.abs(a.x - b.x);
      const overlapY =
        (flags[i].height + flags[j].height) / 2 + GAP - Math.abs(a.y - b.y);

      assert.ok(
        overlapX <= 0.001 || overlapY <= 0.001,
        `${flags[i].key} and ${flags[j].key} overlap: ${overlapX}, ${overlapY}`,
      );
    }
  }
}

test("flag layout keeps separated flags at their projected centers", () => {
  const flags: FlagBox[] = [
    { key: "HK", x: 60, y: 60, width: WIDTH, height: HEIGHT },
    { key: "JP", x: 160, y: 120, width: WIDTH, height: HEIGHT },
  ];
  const positions = layoutFlagNodes(flags, BOUNDS);

  assert.deepEqual(positions.get("HK"), { x: 60, y: 60 });
  assert.deepEqual(positions.get("JP"), { x: 160, y: 120 });
});

test("flag layout separates dense flags without overlapping or leaving bounds", () => {
  const flags = denseFlags();
  const positions = layoutFlagNodes(flags, BOUNDS);

  assertNoOverlap(flags, positions);
  for (const flag of flags) {
    const position = positions.get(flag.key);

    assert.ok(position, `missing ${flag.key}`);
    assert.ok(position.x >= PADDING + flag.width / 2);
    assert.ok(position.x <= BOUNDS.width - PADDING - flag.width / 2);
    assert.ok(position.y >= PADDING + flag.height / 2);
    assert.ok(position.y <= BOUNDS.height - PADDING - flag.height / 2);
  }
});

test("flag layout is deterministic regardless of input order", () => {
  const flags = denseFlags();
  const forward = layoutFlagNodes(flags, BOUNDS);
  const reversed = layoutFlagNodes([...flags].reverse(), BOUNDS);

  for (const flag of flags) {
    assert.deepEqual(reversed.get(flag.key), forward.get(flag.key));
  }
});

test("flag layout clamps flags near the viewport edge inside bounds", () => {
  const flags: FlagBox[] = [
    { key: "HK", x: 2, y: 2, width: WIDTH, height: HEIGHT },
  ];
  const positions = layoutFlagNodes(flags, BOUNDS);
  const hk = positions.get("HK");

  assert.deepEqual(hk, {
    x: PADDING + WIDTH / 2,
    y: PADDING + HEIGHT / 2,
  });
});
