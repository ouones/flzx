import assert from "node:assert/strict";
import test from "node:test";

import { mapKeyboardAction } from "./map-keyboard.ts";

const button = { tagName: "BUTTON", getAttribute: () => null };
const input = { tagName: "INPUT", getAttribute: () => null };
const select = { tagName: "SELECT", getAttribute: () => null };
const card = {
  tagName: "DIV",
  getAttribute: () => null,
  closest: (selector: string) =>
    selector.includes("[data-globe-card]") ? {} : null,
};

test("Escape walks back from line to parent and then clears selection", () => {
  const parent = {
    kind: "region" as const,
    regionCode: "HK",
    marker: "managed" as const,
  };
  const line = { kind: "line" as const, from: "HK", to: "US", parent };

  assert.deepEqual(mapKeyboardAction("Escape", line, button), {
    kind: "select",
    selection: parent,
  });
  assert.deepEqual(
    mapKeyboardAction("Escape", { kind: "line", from: "HK", to: "US" }, button),
    { kind: "clear" },
  );
  assert.deepEqual(
    mapKeyboardAction(
      "Escape",
      { kind: "region", regionCode: "HK", marker: "managed" },
      button,
    ),
    { kind: "clear" },
  );
  assert.equal(mapKeyboardAction("Escape", null, button), null);
});

test("Home and 0 request a complete map reset from buttons", () => {
  const selection = { kind: "region" as const, regionCode: "HK" };

  assert.deepEqual(mapKeyboardAction("Home", selection, button), {
    kind: "reset",
  });
  assert.deepEqual(mapKeyboardAction("0", selection, button), {
    kind: "reset",
  });
  assert.equal(mapKeyboardAction("Home", null, button)?.kind, "reset");
});

test("native controls and scrollable cards keep their keyboard behavior", () => {
  const selection = { kind: "region" as const, regionCode: "HK" };

  assert.equal(mapKeyboardAction("Home", selection, input), null);
  assert.equal(mapKeyboardAction("0", selection, select), null);
  assert.equal(mapKeyboardAction("Escape", selection, select), null);
  assert.equal(mapKeyboardAction("Home", selection, card), null);
  assert.equal(mapKeyboardAction("0", selection, card), null);
  assert.equal(
    mapKeyboardAction("Home", selection, button, { ctrlKey: true }),
    null,
  );
});
