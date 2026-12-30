import type { ForwardApiItem, NodeApiItem, TunnelApiItem } from "@/api/types";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  filterOverviewForwards,
  filterOverviewNodes,
  filterOverviewTunnels,
  matchesOverviewKeyword,
  normalizeOverviewKeyword,
} from "./overview-search.ts";

const nodes: NodeApiItem[] = [
  {
    id: 1,
    name: "HK-01",
    status: 1,
    serverIp: "203.0.113.10",
    serverIpV4: "203.0.113.11",
    serverIpV6: "2001:db8::1",
    countryCode: "HK",
  },
  {
    id: 2,
    name: "US-01",
    status: 1,
    serverIp: "198.51.100.2",
    countryCode: "US",
  },
  {
    id: 3,
    name: "JP-01",
    status: 0,
    serverIp: "192.0.2.3",
    countryCode: "JP",
  },
];

const tunnels: TunnelApiItem[] = [
  {
    id: 10,
    name: "香港主隧道",
    type: 1,
    status: 1,
    inIp: "10.8.0.1",
    entryNodeId: 1,
    inNodeId: [{ nodeId: 2 }],
  },
  {
    id: 11,
    name: "Tokyo-Link",
    type: 1,
    status: 1,
    inIp: "10.8.0.2",
    entryNodeId: 3,
  },
];

const forwards: ForwardApiItem[] = [
  {
    id: 100,
    name: "HK-Web",
    status: 1,
    tunnelName: "香港主隧道",
    inIp: "0.0.0.0",
    inPort: 8443,
    remoteAddr: "example.com:443",
  },
  {
    id: 101,
    name: "JP-SSH",
    status: 1,
    tunnelName: "Tokyo-Link",
    inIp: "10.8.0.2",
    inPort: 2222,
    remoteAddr: "192.0.2.3:22",
  },
];

test("keyword normalization is trimmed and case-insensitive", () => {
  assert.equal(normalizeOverviewKeyword("  HK-Web  "), "hk-web");
  assert.equal(normalizeOverviewKeyword("   "), "");
  assert.equal(matchesOverviewKeyword("", ["anything"]), true);
  assert.equal(matchesOverviewKeyword("  ", ["anything"]), true);
  assert.equal(matchesOverviewKeyword("EX", ["Example", 443]), true);
  assert.equal(matchesOverviewKeyword("8443", [8443, null]), true);
  assert.equal(
    matchesOverviewKeyword("nomatch", ["example", null, undefined]),
    false,
  );
});

test("nodes match name, ip variants and country code", () => {
  assert.deepEqual(
    filterOverviewNodes(nodes, "hk-01").map((item) => item.id),
    [1],
  );
  assert.deepEqual(
    filterOverviewNodes(nodes, "203.0.113").map((item) => item.id),
    [1],
  );
  assert.deepEqual(
    filterOverviewNodes(nodes, "2001:db8").map((item) => item.id),
    [1],
  );
  assert.deepEqual(
    filterOverviewNodes(nodes, "us").map((item) => item.id),
    [2],
  );
  assert.deepEqual(
    filterOverviewNodes(nodes, "  ").map((item) => item.id),
    [1, 2, 3],
  );
});

test("tunnels match name, inIp and linked node names", () => {
  const names = new Map(nodes.map((node) => [node.id, node.name]));

  assert.deepEqual(
    filterOverviewTunnels(tunnels, "10.8.0.2", names).map((item) => item.id),
    [11],
  );
  assert.deepEqual(
    filterOverviewTunnels(tunnels, "us-01", names).map((item) => item.id),
    [10],
  );
  assert.deepEqual(
    filterOverviewTunnels(tunnels, "hk-01", names).map((item) => item.id),
    [10],
  );
  assert.deepEqual(
    filterOverviewTunnels(tunnels, "tokyo", names).map((item) => item.id),
    [11],
  );
  assert.deepEqual(
    filterOverviewTunnels(tunnels, "", names).map((item) => item.id),
    [10, 11],
  );
});

test("forwards match name, remote address, tunnel name, listen ip and port", () => {
  assert.deepEqual(
    filterOverviewForwards(forwards, "example.com").map((item) => item.id),
    [100],
  );
  assert.deepEqual(
    filterOverviewForwards(forwards, "香港主隧道").map((item) => item.id),
    [100],
  );
  assert.deepEqual(
    filterOverviewForwards(forwards, "2222").map((item) => item.id),
    [101],
  );
  assert.deepEqual(
    filterOverviewForwards(forwards, "10.8.0.2").map((item) => item.id),
    [101],
  );
});

test("overview search state persists across navigation and survives map clear", () => {
  const overview = readFileSync(
    new URL("../pages/dashboard/admin-overview.tsx", import.meta.url),
    "utf8",
  );
  const globe = readFileSync(
    new URL("../components/globe/network-globe.tsx", import.meta.url),
    "utf8",
  );

  assert.match(
    overview,
    /useCachedState<string>\(\s*PAGE,\s*"searchKeyword",\s*"",?\s*\)/,
  );
  assert.doesNotMatch(overview, /localStorage|sessionStorage/);
  assert.match(overview, /filterOverviewNodes\(/);
  assert.match(overview, /filterOverviewTunnels\(/);
  assert.match(overview, /filterOverviewForwards\(/);
  assert.match(
    overview,
    /visibleNodes\s*=\s*globeServerIds\s*\?\s*searchedNodes\.filter\([\s\S]*?globeServerIds\.has/,
  );
  assert.match(
    overview,
    /visibleForwards\s*=\s*globeForwardIds\s*\?\s*searchedForwards\.filter\([\s\S]*?globeForwardIds\.has/,
  );
  assert.match(
    overview,
    /visibleTunnels\s*=\s*globeTunnelIds\s*\?\s*searchedTunnels\.filter\([\s\S]*?globeTunnelIds\.has/,
  );
  assert.match(
    overview,
    /<NetworkGlobe[\s\S]*?onSelectionChange=\{setGlobeSelection\}/,
  );
  assert.doesNotMatch(overview, /onReset[^=]*=\{[^}]*setSearchKeyword/);

  // Map clear/reset only touch globe selection, never the overview search.
  assert.doesNotMatch(globe, /searchKeyword|setSearchKeyword/);
});
