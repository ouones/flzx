import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (relative: string) =>
  readFileSync(new URL(relative, import.meta.url), "utf8");

const nodePage = read("../node.tsx");
const tunnelPage = read("../tunnel.tsx");
const forwardPage = read("../forward.tsx");
const forwardGrouping = read("./use-forward-grouping.ts");
const pathView = read("./network-path-view.tsx");

const MAP_ONLY_INTEGRATION =
  /NetworkGlobe|buildGlobeModel|useGlobeSelection|selectionMatches(?:Server|Forward|TunnelIds)|useGlobeCollapsed|flzx:globe:collapsed|clear-globe|清除地图|地图筛选|pageKey="(?:node|tunnel|forward)"/;

test("server, tunnel and forward pages no longer mount the overview map or map selection", () => {
  for (const [name, source] of [
    ["node", nodePage],
    ["tunnel", tunnelPage],
    ["forward", forwardPage],
  ] as const) {
    assert.doesNotMatch(source, MAP_ONLY_INTEGRATION, name);
  }
  assert.doesNotMatch(pathView, /地图筛选/);
});

test("server and tunnel pages no longer load or refresh the map snapshot", () => {
  for (const [name, source] of [
    ["node", nodePage],
    ["tunnel", tunnelPage],
  ] as const) {
    assert.doesNotMatch(
      source,
      /useNetworkSnapshot|network-snapshot-sync|reloadNetworkSnapshot|networkSnapshot|snapshotNeedsSync|snapshotReferences/,
      name,
    );
  }
});

test("forward rules still use the snapshot for path, latency and port-link marks", () => {
  assert.match(forwardPage, /useNetworkSnapshot/);
  assert.match(forwardPage, /<NetworkPathView/);
  assert.match(forwardPage, /withNetworkLatency/);
  assert.match(forwardPage, /buildPortLinkMarkers/);
  assert.match(forwardPage, /<ForwardTableView/);
  assert.match(forwardPage, /<ForwardGroupedListView/);
  assert.match(forwardGrouping, /searchParams/);
  assert.doesNotMatch(forwardGrouping, /allowedForwardIds/);
});

test("pages keep their own search, status counts and location correction", () => {
  assert.match(nodePage, /localSearchKeyword/);
  assert.match(nodePage, /CountryBadge/);
  assert.match(nodePage, /NodeFormModal/);
  assert.match(tunnelPage, /searchKeyword/);
  assert.match(tunnelPage, /statusCounts/);
  assert.match(tunnelPage, /FilterPills/);
});
