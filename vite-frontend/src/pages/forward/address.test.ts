import assert from "node:assert/strict";
import test from "node:test";

import {
  addressHost,
  formatInAddress,
  formatRemoteAddress,
  resolveForwardAddressAction,
} from "./address.ts";

test("addressHost extracts hosts without changing copy text", () => {
  assert.equal(addressHost("203.0.113.10:31001"), "203.0.113.10");
  assert.equal(addressHost("[2001:db8::1]:443"), "2001:db8::1");
  assert.equal(addressHost("Node.Example.com:443"), "node.example.com");
  assert.equal(addressHost("2001:db8::1"), "2001:db8::1");
});

test("copy actions keep only original address and port", () => {
  assert.deepEqual(
    resolveForwardAddressAction("203.0.113.10:31001", 31001, "入口端口", {
      "203.0.113.10": { countryCode: "HK", countrySource: "auto" },
    }),
    { type: "copy", text: "203.0.113.10:31001", label: "入口端口" },
  );
  const multi = resolveForwardAddressAction(
    "203.0.113.10,203.0.113.11",
    31001,
    "入口端口",
  );

  assert.equal(multi.type, "modal");
  if (multi.type === "modal") {
    assert.deepEqual(
      multi.items.map((item) => item.address),
      ["203.0.113.10:31001", "203.0.113.11:31001"],
    );
  }
  const modal = resolveForwardAddressAction(
    "203.0.113.10:80,198.51.100.8:443",
    null,
    "目标地址",
    {
      "203.0.113.10": { countryCode: "HK", countrySource: "manual" },
      "198.51.100.8": { countryCode: "US", countrySource: "auto" },
    },
  );

  assert.equal(modal.type, "modal");
  if (modal.type !== "modal") return;
  assert.deepEqual(
    modal.items.map((item) => item.address),
    ["203.0.113.10:80", "198.51.100.8:443"],
  );
  assert.deepEqual(
    modal.items.map((item) => item.location?.countryCode),
    ["HK", "US"],
  );
  assert.equal(formatInAddress("203.0.113.10", 31001), "203.0.113.10:31001");
  assert.equal(formatRemoteAddress("[2001:db8::1]:443"), "[2001:db8::1]:443");
});
