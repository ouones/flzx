import type { GlobeSegmentInput, GlobeServerInput } from "../globe/model.ts";

import assert from "node:assert/strict";
import test from "node:test";

import { buildGlobeModel, globeMemberEffectiveStatus } from "../globe/model.ts";

import { buildMapRoutes, polylinePath } from "./map-route-geometry.ts";
import { MAP_ROUTE_STATUS_LABEL, mapRouteStatus } from "./map-status.ts";
import { projectRegionCode } from "./projection.ts";

const servers: GlobeServerInput[] = [
  { id: 1, name: "HK-01", status: 1, countryCode: "HK", countrySource: "auto" },
  { id: 2, name: "US-01", status: 1, countryCode: "US", countrySource: "auto" },
  { id: 3, name: "JP-01", status: 1, countryCode: "JP", countrySource: "auto" },
];

function segment(
  id: string,
  forwardId: number,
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
    forwardName: `rule-${forwardId}`,
    paused,
    entry: { id: `entry-${id}`, nodeId: sourceNodeId },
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

test("route geometry only draws located cross-region pairs and keeps direction", () => {
  const model = buildGlobeModel({
    servers,
    segments: [
      segment("hk-us", 1, 1, { nodeId: 2 }),
      segment("hk-jp", 2, 1, {
        countryCode: "JP",
        host: "198.51.100.12",
        ip: "198.51.100.12",
        port: 443,
        externalNodeId: "ext:198.51.100.12",
      }),
      segment("hk-hk", 3, 1, { nodeId: 1 }),
      segment("hk-unlocated", 4, 1, {
        host: "10.0.0.8",
        ip: "10.0.0.8",
        port: 80,
        externalNodeId: "ext:10.0.0.8",
      }),
    ],
  });
  const routes = buildMapRoutes(model);

  assert.deepEqual(
    routes.map((route) => route.key),
    ["HK>JP", "HK>US"],
  );
  assert.equal(
    routes.some((route) => route.key === "HK>HK"),
    false,
  );
  for (const route of routes) {
    assert.ok(route.polylines.length > 0);
    assert.ok(route.polylines.every((points) => points.length > 1));
    assert.ok(route.arrows.length > 0);
    assert.equal(route.path, polylinePath(route.polylines));
  }
});

test("Pacific route stays continuous and reverse arcs sit on opposite sides", () => {
  const model = buildGlobeModel({
    servers,
    segments: [
      segment("hk-us", 1, 1, { nodeId: 2 }),
      segment("us-hk", 2, 2, { nodeId: 1 }),
    ],
    results: {
      "hk-us": { status: "ok", latencyMs: 82 },
      "us-hk": { status: "timeout" },
    },
  });
  const routes = buildMapRoutes(model);
  const forward = routes.find((route) => route.key === "HK>US");
  const reverse = routes.find((route) => route.key === "US>HK");

  assert.ok(forward && reverse);
  assert.equal(forward.polylines.length, 1);
  assert.equal(reverse.polylines.length, 1);
  for (let index = 1; index < forward.polylines[0].length; index += 1) {
    assert.ok(
      Math.abs(
        forward.polylines[0][index].x - forward.polylines[0][index - 1].x,
      ) < 100,
    );
  }
  const hk = projectRegionCode("HK");
  const us = projectRegionCode("US");

  assert.ok(hk && us);
  assert.deepEqual(forward.polylines[0][0], hk);
  assert.deepEqual(forward.polylines[0][forward.polylines[0].length - 1], us);
  assert.deepEqual(reverse.polylines[0][0], us);
  assert.deepEqual(reverse.polylines[0][reverse.polylines[0].length - 1], hk);
  assert.ok(forward.mid && reverse.mid);
  assert.ok(
    Math.hypot(forward.mid.x - reverse.mid.x, forward.mid.y - reverse.mid.y) >
      10,
  );
  assert.ok(forward.arrows.length > 0 && reverse.arrows.length > 0);
  const forwardAngle = forward.arrows[0].angle;
  const reverseAngle = reverse.arrows[0].angle;
  const dot = Math.cos(((forwardAngle - reverseAngle) * Math.PI) / 180);

  assert.ok(dot < -0.5, `${forwardAngle} vs ${reverseAngle}`);
});

test("route endpoints accept a region point resolver", () => {
  const model = buildGlobeModel({
    servers,
    segments: [segment("hk-us", 1, 1, { nodeId: 2 })],
  });
  const shifted = {
    HK: { x: 410, y: 190 },
    US: { x: 850, y: 150 },
  };
  const routes = buildMapRoutes(model, {
    resolveRegionPoint: (code) => shifted[code as keyof typeof shifted] ?? null,
  });
  const route = routes.find((item) => item.key === "HK>US");

  assert.ok(route);
  assert.deepEqual(route.fromPoint, shifted.HK);
  assert.deepEqual(route.toPoint, shifted.US);
  assert.deepEqual(route.polylines[0][0], shifted.HK);
  assert.deepEqual(
    route.polylines[0][route.polylines[0].length - 1],
    shifted.US,
  );
});

test("route status groups effective detection states without guessing failures", () => {
  const member = (overrides: {
    paused?: boolean;
    offline?: boolean;
    status: string;
  }) => ({
    paused: overrides.paused ?? false,
    offline: overrides.offline ?? false,
    status: overrides.status,
  });

  assert.equal(mapRouteStatus([member({ status: "ok" })]), "success");
  assert.equal(
    mapRouteStatus([
      member({ status: "failed" }),
      member({ status: "timeout" }),
    ]),
    "failure",
  );
  for (const status of ["untested", "expired", "busy"]) {
    assert.equal(mapRouteStatus([member({ status })]), "idle", status);
  }
  assert.equal(mapRouteStatus([member({ status: "offline" })]), "offline");
  assert.equal(
    mapRouteStatus([member({ status: "unsupported" })]),
    "unsupported",
  );
  assert.equal(
    mapRouteStatus([
      member({ status: "ok", offline: true }),
      member({ status: "offline", offline: true }),
    ]),
    "offline",
  );
  assert.equal(
    mapRouteStatus([
      member({ status: "unsupported" }),
      member({ status: "offline", offline: true }),
    ]),
    "mixed",
  );
  assert.equal(
    mapRouteStatus([
      member({ status: "offline", offline: true }),
      member({ status: "ok" }),
    ]),
    "mixed",
  );
  assert.equal(
    mapRouteStatus([member({ status: "ok", paused: true })]),
    "paused",
  );
  assert.equal(
    mapRouteStatus([
      member({ status: "paused" }),
      member({ status: "paused" }),
    ]),
    "paused",
  );
  assert.equal(
    mapRouteStatus([member({ status: "ok" }), member({ status: "paused" })]),
    "mixed",
  );
  assert.equal(
    mapRouteStatus([
      member({ paused: true, status: "ok" }),
      member({ offline: true, status: "ok" }),
    ]),
    "mixed",
  );
  assert.equal(
    globeMemberEffectiveStatus(member({ status: "ok", offline: true })),
    "offline",
  );
  assert.equal(MAP_ROUTE_STATUS_LABEL.success, "成功");
  assert.equal(MAP_ROUTE_STATUS_LABEL.failure, "失败");
  assert.equal(MAP_ROUTE_STATUS_LABEL.idle, "无有效结果");
  assert.equal(MAP_ROUTE_STATUS_LABEL.paused, "暂停");
  assert.equal(MAP_ROUTE_STATUS_LABEL.offline, "离线");
  assert.equal(MAP_ROUTE_STATUS_LABEL.unsupported, "不支持检测");
  assert.equal(MAP_ROUTE_STATUS_LABEL.mixed, "混合");
});
