import type { GlobeSegmentInput, GlobeServerInput } from "../globe/model.ts";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { buildGlobeModel, globeLineVisibleMembers } from "../globe/model.ts";

import { buildMapRoutes } from "./map-route-geometry.ts";
import {
  MAP_MARKER_TYPE_COLOR,
  MAP_ROUTE_STATUS_COLOR,
  MAP_ROUTE_STATUS_DASH,
  mapLinePresentation,
  mapRouteStatus,
} from "./map-status.ts";
import { projectRegionCode } from "./projection.ts";

const read = (relative: string) =>
  readFileSync(new URL(relative, import.meta.url), "utf8");

const routesLayer = read("./map-routes-layer.tsx");
const routeBadges = read("./map-route-badges.tsx");
const sidePanel = read("./map-side-panel.tsx");
const mapView = read("./map-view.tsx");
const networkGlobe = read("../globe/network-globe.tsx");
const pageGlobe = read("../globe/use-page-globe.ts");
const snapshotHook = read("../../hooks/use-network-snapshot.ts");

const servers: GlobeServerInput[] = [
  { id: 1, name: "HK-01", status: 1, countryCode: "HK" },
  { id: 2, name: "US-01", status: 1, countryCode: "US" },
  { id: 3, name: "JP-01", status: 1, countryCode: "JP" },
];

function segment(
  id: string,
  forwardId: number,
  forwardName: string,
  sourceNodeId: number,
  target: {
    nodeId?: number | null;
    countryCode?: string;
    host?: string;
    ip?: string;
    port?: number;
    externalNodeId?: string;
  },
  paused = false,
): GlobeSegmentInput {
  return {
    id,
    forwardId,
    forwardName,
    paused,
    entry: {
      id: `entry-${id}`,
      nodeId: sourceNodeId,
      ip: `192.0.2.${forwardId}`,
      port: 31000 + forwardId,
    },
    target: {
      nodeId: target.nodeId ?? null,
      countryCode: target.countryCode,
      host: target.host,
      ip: target.ip,
      port: target.port,
      externalNodeId: target.externalNodeId,
    },
  };
}

function mixedModel(now = Date.now()) {
  return buildGlobeModel({
    servers,
    segments: [
      segment("hk-us-managed", 1, "香港到美国-受管", 1, {
        nodeId: 2,
        ip: "203.0.113.9",
        port: 22001,
      }),
      segment("hk-us-external", 2, "香港到美国-外部", 1, {
        countryCode: "US",
        host: "198.51.100.20",
        ip: "198.51.100.20",
        port: 443,
        externalNodeId: "ext:198.51.100.20",
      }),
      segment("us-hk", 3, "美国回香港", 2, {
        nodeId: 1,
        ip: "192.0.2.1",
        port: 22002,
      }),
      segment(
        "hk-jp-paused",
        4,
        "香港到日本暂停",
        1,
        {
          countryCode: "JP",
          host: "198.51.100.30",
          ip: "198.51.100.30",
          port: 443,
          externalNodeId: "ext:198.51.100.30",
        },
        true,
      ),
      segment("hk-hk-loop", 5, "香港同地区", 1, { nodeId: 1 }),
      segment("hk-private", 6, "香港到内网", 1, {
        host: "10.0.0.8",
        ip: "10.0.0.8",
        port: 80,
        externalNodeId: "ext:10.0.0.8",
      }),
    ],
    results: {
      "hk-us-managed": { status: "ok", latencyMs: 82, checkedAt: now },
      "hk-us-external": { status: "timeout", checkedAt: now },
      "us-hk": { status: "ok", latencyMs: 61, checkedAt: now },
      "hk-jp-paused": { status: "ok", latencyMs: 33, checkedAt: now },
      "hk-hk-loop": { status: "ok", latencyMs: 12, checkedAt: now },
    },
  });
}

test("all routes stay off by default and after refresh", () => {
  assert.match(networkGlobe, /useState\(false\)/);
  assert.match(networkGlobe, /setShowAllRoutes/);
  assert.doesNotMatch(networkGlobe, /localStorage|sessionStorage/);
  assert.match(mapView, /isMapRouteVisible/);
});

test("directed pairs aggregate managed and external targets into one mixed line", () => {
  const model = mixedModel();
  const hkUs = model.lines.find((line) => line.key === "HK>US");

  assert.ok(hkUs);
  assert.deepEqual(
    hkUs.members.map((member) => member.segmentId),
    ["hk-us-managed", "hk-us-external"],
  );
  assert.deepEqual(hkUs.members.map((member) => member.targetManaged).sort(), [
    false,
    true,
  ]);
  assert.deepEqual(
    model.lines
      .filter((line) => !line.isLoop)
      .map((line) => line.key)
      .sort(),
    ["HK>JP", "HK>US", "US>HK"],
  );
  const presentation = mapLinePresentation(hkUs, null);

  assert.equal(presentation.status, "mixed");
  assert.equal(MAP_ROUTE_STATUS_COLOR.mixed, "var(--warning)");
  assert.equal(MAP_ROUTE_STATUS_DASH.mixed, undefined);

  // The selection keeps the same mixed status with both members visible.
  const usRegion = { kind: "region" as const, regionCode: "US" };
  const selected = mapLinePresentation(hkUs, usRegion);

  assert.equal(selected.status, "mixed");
  assert.equal(selected.summary.memberCount, 2);
});

test("hover and badge status text keep origin, target and forward names", () => {
  assert.match(routesLayer, /data-globe-route-tooltip/);
  assert.match(routesLayer, /forwardNamesForLine/);
  assert.match(
    routesLayer,
    /regionName\(line\.from\)[\s\S]*regionName\(line\.to\)/,
  );
  assert.match(routesLayer, /MAP_ROUTE_STATUS_LABEL\[status\]/);
  assert.match(routeBadges, /data-globe-line-status-text=\{entry\.status\}/);
  assert.match(routeBadges, /t\(entry\.statusLabel\)/);
  assert.match(sidePanel, /data-globe-line-status-text=\{selectedLineStatus\}/);
});

test("route status styles cover success, failure, idle, paused and mixed", () => {
  assert.equal(MAP_ROUTE_STATUS_COLOR.success, "var(--success)");
  assert.equal(MAP_ROUTE_STATUS_COLOR.failure, "var(--danger)");
  assert.equal(MAP_ROUTE_STATUS_COLOR.idle, "var(--map-route-idle)");
  assert.equal(MAP_ROUTE_STATUS_COLOR.paused, "var(--map-route-idle)");
  assert.equal(MAP_ROUTE_STATUS_COLOR.offline, "var(--map-route-offline)");
  assert.equal(
    MAP_ROUTE_STATUS_COLOR.unsupported,
    "var(--map-route-unsupported)",
  );
  assert.notEqual(
    MAP_ROUTE_STATUS_COLOR.offline,
    MAP_ROUTE_STATUS_COLOR.unsupported,
  );
  for (const status of ["success", "failure", "idle", "mixed"] as const) {
    assert.notEqual(
      MAP_ROUTE_STATUS_COLOR.offline,
      MAP_ROUTE_STATUS_COLOR[status],
    );
    assert.notEqual(
      MAP_ROUTE_STATUS_COLOR.unsupported,
      MAP_ROUTE_STATUS_COLOR[status],
    );
  }
  assert.equal(MAP_ROUTE_STATUS_DASH.paused, "6 4");
  for (const status of ["success", "failure", "idle", "mixed"] as const) {
    assert.equal(MAP_ROUTE_STATUS_DASH[status], undefined, status);
  }
  assert.match(routesLayer, /strokeDasharray=\{dash\}/);
  assert.match(routesLayer, /MAP_ROUTE_STATUS_COLOR\[status\]/);
  assert.match(routesLayer, /MAP_ROUTE_STATUS_DASH\[status\]/);
  assert.doesNotMatch(routesLayer, /line\.paused\s*\?/);
  // Marker type colors stay independent from route status colors.
  assert.deepEqual(MAP_MARKER_TYPE_COLOR, {
    managed: "var(--map-marker-managed)",
    external: "var(--map-marker-external)",
  });
});

test("same-region loops are not drawn and unlocated/port-link data add no geographic lines", () => {
  const model = mixedModel();
  const loop = model.lines.find((line) => line.key === "HK>HK");

  assert.ok(loop);
  assert.equal(loop.isLoop, true);
  const routes = buildMapRoutes(model);

  assert.equal(
    routes.some((route) => route.key === "HK>HK"),
    false,
  );
  assert.deepEqual(
    routes.map((route) => route.key),
    ["HK>JP", "HK>US", "US>HK"],
  );
  assert.equal(mapLinePresentation(loop, null).status, "success");
  // buildGlobeModel ignores snapshot links entirely; the only line input is
  // segments, so port-link markers cannot add geographic lines.
  assert.doesNotMatch(pageGlobe, /links/);
  assert.doesNotMatch(read("../globe/model.ts"), /\blinks\b/);
});

test("route endpoints always sit on the fixed projected region coordinates", () => {
  const model = mixedModel();
  const routes = buildMapRoutes(model);

  for (const route of routes) {
    assert.deepEqual(route.fromPoint, projectRegionCode(route.from));
    assert.deepEqual(route.toPoint, projectRegionCode(route.to));
    assert.deepEqual(route.polylines[0][0], route.fromPoint);
    assert.deepEqual(
      route.polylines[0][route.polylines[0].length - 1],
      route.toPoint,
    );
  }
});

test("bidirectional Pacific routes stay separated with distinct arrow angles", () => {
  const routes = buildMapRoutes(mixedModel());
  const forward = routes.find((route) => route.key === "HK>US");
  const reverse = routes.find((route) => route.key === "US>HK");

  assert.ok(forward && reverse);
  assert.ok(forward.mid && reverse.mid);
  assert.equal(forward.polylines.length, 1);
  assert.equal(reverse.polylines.length, 1);
  assert.ok(
    Math.hypot(forward.mid.x - reverse.mid.x, forward.mid.y - reverse.mid.y) >
      10,
  );
  assert.ok(forward.arrows.length > 0 && reverse.arrows.length > 0);
  const delta = Math.abs(forward.arrows[0].angle - reverse.arrows[0].angle);

  assert.ok(
    delta > 90,
    `${forward.arrows[0].angle} vs ${reverse.arrows[0].angle}`,
  );
});

test("route status reuses probe validity and never treats offline as failure", () => {
  const model = mixedModel();
  const statusOf = (key: string) => {
    const line = model.lines.find((item) => item.key === key);

    assert.ok(line);

    return mapRouteStatus(globeLineVisibleMembers(line.members, null));
  };

  assert.equal(statusOf("HK>US"), "mixed");
  assert.equal(statusOf("US>HK"), "success");
  assert.equal(statusOf("HK>JP"), "paused");

  const now = Date.now();
  const expired = buildGlobeModel({
    servers,
    segments: [
      segment("hk-us", 1, "过期规则", 1, {
        nodeId: 2,
        ip: "203.0.113.9",
        port: 443,
      }),
    ],
    results: {
      "hk-us": {
        status: "ok",
        latencyMs: 42,
        checkedAt: now - 1000,
        expiresAt: now - 1,
      },
    },
  });
  const expiredLine = expired.lines.find((line) => line.key === "HK>US");

  assert.ok(expiredLine);
  assert.equal(expiredLine.members[0].status, "expired");
  assert.equal(expiredLine.members[0].latencyMs, null);
  assert.equal(mapRouteStatus(expiredLine.members), "idle");

  const offlineModel = buildGlobeModel({
    servers: [
      { id: 1, name: "HK-01", status: 1, countryCode: "HK" },
      { id: 2, name: "US-01", status: 0, countryCode: "US" },
    ],
    segments: [
      segment("hk-us", 1, "离线目标", 1, {
        nodeId: 2,
        ip: "203.0.113.9",
        port: 443,
      }),
    ],
  });
  const offlineLine = offlineModel.lines.find((line) => line.key === "HK>US");

  assert.ok(offlineLine);
  assert.equal(offlineLine.members[0].offline, true);
  assert.equal(mapRouteStatus(offlineLine.members), "offline");

  const unsupportedModel = buildGlobeModel({
    servers,
    segments: [
      segment("hk-us", 1, "不支持规则", 1, {
        nodeId: 2,
        ip: "203.0.113.9",
        port: 443,
      }),
    ],
    results: {
      "hk-us": { status: "unsupported", checkedAt: now },
    },
  });
  const unsupportedLine = unsupportedModel.lines.find(
    (line) => line.key === "HK>US",
  );

  assert.ok(unsupportedLine);
  assert.equal(mapRouteStatus(unsupportedLine.members), "unsupported");
});

test("mobile reuses desktop route badges without touch hover flicker", () => {
  assert.doesNotMatch(routeBadges, /hidden md:block/);
  assert.match(routeBadges, /touch-manipulation/);
  assert.match(routeBadges, /formatMapRouteBadge\(summary\)/);

  // Tooltips only follow a mouse pointer; touch taps never set hover state.
  assert.match(routesLayer, /event\.pointerType === "mouse"/);
  assert.doesNotMatch(routesLayer, /onMouseMove|onMouseLeave/);

  // Legend lists the offline and unsupported states separately from idle.
  assert.match(networkGlobe, /"offline",[\s\S]*"unsupported",[\s\S]*"idle"/);
});

test("map operation and selection paths never trigger extra probe requests", () => {
  // The overview globe only reads the shared snapshot; only rule-level submit
  // paths own refreshSegment, and no map/globe component calls probe APIs.
  assert.match(snapshotHook, /getNetworkSnapshot/);
  for (const source of [
    routesLayer,
    routeBadges,
    sidePanel,
    mapView,
    networkGlobe,
    pageGlobe,
  ]) {
    assert.doesNotMatch(
      source,
      /refreshSegment|refreshNetworkSegment|getNetworkSnapshot|network\/refresh/,
    );
  }
  assert.match(pageGlobe, /useNetworkSnapshot/);
});
