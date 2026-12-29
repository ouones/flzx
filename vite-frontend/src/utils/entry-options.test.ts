import assert from "node:assert/strict";
import test from "node:test";

import {
  buildTunnelEntryIPOptions,
  parseNodeEntryIPs,
} from "../pages/forward/entry-options.ts";
import { normalizeListenIP } from "../pages/forward/target-format.ts";

test("normalizeListenIP accepts only IPv4 or IPv6 literals", () => {
  assert.equal(normalizeListenIP("192.0.2.10"), "192.0.2.10");
  assert.equal(normalizeListenIP("2001:DB8::10"), "2001:db8::10");
  assert.equal(normalizeListenIP("[2001:db8::10]"), "2001:db8::10");
  for (const bad of [
    "",
    "example.com",
    "192.0.2.10:30000",
    "0.0.0.0",
    "::",
    "[2001:db8::10]:443",
    "[192.0.2.10]",
    "fe80::1%eth0",
    "999.1.1.1",
  ]) {
    assert.equal(normalizeListenIP(bad), null, bad);
  }
});

test("entry IP choices come only from managed entry-server IPv4/IPv6", () => {
  const nodes = [
    {
      id: 1,
      serverIp: "198.51.100.10",
      serverIpV4: "198.51.100.10",
      serverIpV6: "2001:db8::10",
      extraIPs: "10.0.0.5, example.org",
    },
    { id: 2, serverIp: "entry.example.com" },
  ];

  assert.deepEqual(parseNodeEntryIPs(nodes[0]), [
    "198.51.100.10",
    "2001:db8::10",
    "10.0.0.5",
  ]);
  assert.deepEqual(parseNodeEntryIPs(nodes[1]), []);

  const map = buildTunnelEntryIPOptions(
    [
      { id: 1, inNodeId: [{ nodeId: 1 }], inIp: "nat.example.com" },
      { id: 2, inNodeId: [{ nodeId: 2 }], inIp: "203.0.113.50,example.com" },
    ],
    [{ id: 3, inIps: ["192.0.2.20", "bad.example.com", "0.0.0.0"] }],
    nodes,
  );

  assert.deepEqual(map.get(1), ["198.51.100.10", "2001:db8::10", "10.0.0.5"]);
  assert.deepEqual(map.get(2), ["203.0.113.50"]);
  assert.deepEqual(map.get(3), ["192.0.2.20"]);
});
