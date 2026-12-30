import assert from "node:assert/strict";
import test from "node:test";

import {
  addressHost,
  entryIdentityKey,
  formatInAddress,
  formatRemoteAddress,
  normalizeForwardTargets,
  resolveForwardAddressAction,
  splitForwardTargets,
  targetIdentityKey,
  validateForwardTargets,
} from "./address.ts";

test("addressHost extracts hosts without changing copy text", () => {
  assert.equal(addressHost("203.0.113.10:31001"), "203.0.113.10");
  assert.equal(addressHost("[2001:db8::1]:443"), "2001:db8::1");
  assert.equal(addressHost("198.51.100.8:443"), "198.51.100.8");
  assert.equal(addressHost("[2001:DB8::1]:443"), "2001:db8::1");
  assert.equal(addressHost("2001:db8::1"), "2001:db8::1");
});

test("entry identity includes the actual port and normalizes bracketed IPv6", () => {
  assert.equal(
    entryIdentityKey("203.0.113.5", 31001),
    entryIdentityKey("203.0.113.5:31001", 0),
  );
  assert.notEqual(
    entryIdentityKey("203.0.113.5:31001", 0),
    entryIdentityKey("203.0.113.5:31002", 0),
  );
  assert.equal(
    entryIdentityKey("[2001:DB8::1]:31001", 0),
    entryIdentityKey("2001:db8::1", 31001),
  );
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

test("target validation and normalization reject domains and invalid ports", () => {
  assert.equal(validateForwardTargets("192.0.2.1:443"), null);
  assert.equal(
    validateForwardTargets("[2001:db8::1]:443\n192.0.2.1:443"),
    null,
  );
  assert.equal(
    normalizeForwardTargets("192.0.2.1:443,[2001:DB8::1]:443"),
    "192.0.2.1:443,[2001:db8::1]:443",
  );
  assert.equal(
    normalizeForwardTargets("[::ffff:192.0.2.1]:80"),
    "192.0.2.1:80",
  );
  for (const bad of [
    "example.org:443",
    "192.0.2.1",
    "[2001:db8::1]",
    "2001:db8::1:443",
    "192.0.2.1:0",
    "192.0.2.1:65536",
    "[192.0.2.1]:80",
    "999.1.1.1:80",
  ]) {
    assert.ok(validateForwardTargets(bad), bad);
    assert.equal(normalizeForwardTargets(bad), null, bad);
  }
  assert.ok(validateForwardTargets("192.0.2.1:443,example.org:443"));
  assert.deepEqual(splitForwardTargets("192.0.2.1:443\n2001:db8::1:443"), [
    "192.0.2.1:443",
    "2001:db8::1:443",
  ]);
  assert.equal(targetIdentityKey("[2001:DB8::1]:443"), "[2001:db8::1]:443");
});

test("entry IP display and copy keep actual IPv4, bracketed IPv6 and per-entry ports", () => {
  assert.equal(formatInAddress("203.0.113.10", 31001), "203.0.113.10:31001");
  assert.equal(
    formatInAddress("[2001:db8::10]:32001", 32001),
    "[2001:db8::10]:32001",
  );
  assert.equal(
    formatInAddress("203.0.113.10:80,[2001:db8::20]:443", 80),
    "203.0.113.10:80 (+1个)",
  );
  assert.equal(
    formatInAddress("[2001:db8::10],203.0.113.10", 30001),
    "[2001:db8::10]:30001 (+1个)",
  );
  const action = resolveForwardAddressAction(
    "203.0.113.10:80,[2001:db8::20]:443",
    80,
    "入口端口",
  );

  assert.equal(action.type, "modal");
  if (action.type !== "modal") return;
  assert.deepEqual(
    action.items.map((item) => item.address),
    ["203.0.113.10:80", "[2001:db8::20]:443"],
  );
  assert.deepEqual(
    action.items.map((item) => item.host),
    ["203.0.113.10", "2001:db8::20"],
  );
});
