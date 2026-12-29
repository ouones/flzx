import type { GlobeSegmentInput, GlobeServerInput } from "../globe/model.ts";

import assert from "node:assert/strict";
import test from "node:test";

import { buildGlobeModel } from "../globe/model.ts";
import { REGION_COORDINATES } from "../globe/region-coordinates.ts";

import { MAP_HEIGHT, MAP_WIDTH } from "./projection.ts";
import {
  computeMapMarkerLayout,
  markerLeaderLines,
  markerPoint,
} from "./map-marker-layout.ts";
import { buildMapRoutes } from "./map-route-geometry.ts";

const servers: GlobeServerInput[] = [
  { id: 1, name: "HK-01", status: 1, countryCode: "HK" },
  { id: 2, name: "US-01", status: 1, countryCode: "US" },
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
): GlobeSegmentInput {
  return {
    id,
    forwardId,
    forwardName: `rule-${forwardId}`,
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

test("displaced marker gets a leader line back to its shared region anchor", () => {
  const model = buildGlobeModel({
    servers,
    segments: [
      segment("hk-us-external", 2, 1, {
        countryCode: "US",
        host: "us.example",
        ip: "198.51.100.20",
        port: 443,
        externalNodeId: "ext:us.example@198.51.100.20",
      }),
    ],
  });
  const layout = computeMapMarkerLayout(model);
  const managed = layout.markers.find((marker) => marker.key === "managed:US");
  const external = layout.markers.find(
    (marker) => marker.key === "external:US",
  );

  assert.ok(managed && external);
  assert.ok(
    Math.hypot(external.offset.x, external.offset.y) >= 10,
    "external US marker should be collision-displaced",
  );
  assert.deepEqual(external.anchor, managed.anchor);

  const leaders = markerLeaderLines(layout);

  assert.equal(leaders.length, 1);
  assert.equal(leaders[0].key, "external:US");
  assert.equal(leaders[0].regionCode, "US");
  assert.equal(leaders[0].type, "external");
  assert.deepEqual(leaders[0].anchor, managed.anchor);
  assert.deepEqual(leaders[0].point, external.point);

  // The route endpoint and the clickable marker share the displaced point.
  const routes = buildMapRoutes(model, { layout });
  const route = routes.find((item) => item.key === "HK>US");

  assert.ok(route?.toPoint);
  assert.deepEqual(route.toPoint, markerPoint(layout, "external", "US"));
  assert.deepEqual(route.toPoint, external.point);
});

test("pure external region at its anchor and manually tiny offsets need no leader", () => {
  const model = buildGlobeModel({
    servers: [servers[0]],
    segments: [
      segment("hk-us-external", 2, 1, {
        countryCode: "US",
        host: "us.example",
        ip: "198.51.100.20",
        port: 443,
        externalNodeId: "ext:us.example@198.51.100.20",
      }),
    ],
  });
  const layout = computeMapMarkerLayout(model);

  assert.deepEqual(markerLeaderLines(layout), []);

  const [marker] = layout.markers;
  const tiny: typeof layout = {
    markers: [{ ...marker, offset: { x: 2, y: 2 } }],
    points: layout.points,
  };

  assert.deepEqual(markerLeaderLines(tiny), []);
});

test("S1 projections outside the map never create markers or routes", () => {
  const model = buildGlobeModel({
    servers: [
      { id: 1, name: "AQ-01", status: 1, countryCode: "AQ" },
      { id: 2, name: "HK-01", status: 1, countryCode: "HK" },
    ],
    segments: [
      segment("aq-hk", 1, 1, {
        countryCode: "HK",
        host: "hk.example",
        ip: "203.0.113.51",
        port: 443,
        externalNodeId: "ext:hk.example@203.0.113.51",
      }),
    ],
  });
  const layout = computeMapMarkerLayout(model);

  assert.equal(
    layout.markers.some((marker) => marker.regionCode === "AQ"),
    false,
  );
  assert.deepEqual(layout.markers.map((marker) => marker.key).sort(), [
    "external:HK",
    "managed:HK",
  ]);
  assert.equal(markerPoint(layout, "managed", "AQ"), undefined);
  assert.deepEqual(
    buildMapRoutes(model).map((route) => route.key),
    [],
  );
});

test("S4 dense multi-region markers stay distinct, inside the map and bounded", () => {
  const codes = Object.keys(REGION_COORDINATES).filter((code) => code !== "AQ");
  const servers = codes.map((code, index) => ({
    id: index + 1,
    name: `node-${code}`,
    status: 1,
    countryCode: code,
  }));
  const sourceId = servers[0].id;
  const segments = codes.map((code, index) => ({
    id: `seg-${code}`,
    forwardId: index + 1,
    forwardName: `rule-${code}`,
    entry: { id: `entry-${code}`, nodeId: sourceId },
    target: {
      nodeId: null,
      countryCode: code,
      host: `ext-${code}.example`,
      ip: "192.0.2.10",
      port: 443,
      externalNodeId: `ext:ext-${code}.example@192.0.2.10`,
    },
  }));
  const model = buildGlobeModel({ servers, segments });

  assert.equal(model.regions.length, codes.length);
  assert.equal(model.externalRegions.length, codes.length);

  const started = performance.now();
  const layout = computeMapMarkerLayout(model);
  const duration = performance.now() - started;

  assert.equal(layout.markers.length, codes.length * 2);
  assert.equal(Object.keys(layout.points).length, layout.markers.length);
  assert.ok(duration < 2000, `dense marker layout took ${duration}ms`);
  for (const marker of layout.markers) {
    assert.ok(marker.point.x >= 0 && marker.point.x <= MAP_WIDTH);
    assert.ok(marker.point.y >= 0 && marker.point.y <= MAP_HEIGHT);
    assert.deepEqual(
      markerPoint(layout, marker.type, marker.regionCode),
      marker.point,
    );
  }
  const points = layout.markers.map((marker) => marker.point);
  let minimumDistance = Infinity;

  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      const distance = Math.hypot(
        points[i].x - points[j].x,
        points[i].y - points[j].y,
      );

      if (distance < minimumDistance) minimumDistance = distance;
    }
  }
  assert.ok(
    minimumDistance >= 10,
    `dense markers overlapped: min distance ${minimumDistance}`,
  );

  for (const leader of markerLeaderLines(layout)) {
    const marker = layout.markers.find((item) => item.key === leader.key);

    assert.ok(marker);
    assert.deepEqual(leader.point, marker.point);
    assert.deepEqual(leader.anchor, marker.anchor);
  }
});

test("S1 AQ-only model keeps details unlocated with no markers, routes or region count", () => {
  const model = buildGlobeModel({
    servers: [{ id: 1, name: "AQ-01", status: 1, countryCode: "AQ" }],
    externalNodes: [
      {
        id: "ext:aq.example@203.0.113.50",
        host: "aq.example",
        ip: "203.0.113.50",
        ports: [443],
        countryCode: "AQ",
      },
    ],
    segments: [
      {
        id: "aq-rule",
        forwardId: 1,
        forwardName: "AQ rule",
        entry: { nodeId: 1 },
        target: {
          nodeId: null,
          countryCode: "AQ",
          host: "aq.example",
          ip: "203.0.113.50",
          port: 443,
          externalNodeId: "ext:aq.example@203.0.113.50",
        },
      },
    ],
  });

  assert.equal(model.regions.length, 0);
  assert.equal(model.externalRegions.length, 0);
  assert.equal(model.lines.length, 0);
  assert.equal(model.unlocatedServers.length, 1);
  assert.equal(model.unlocatedExternalNodes.length, 1);
  assert.equal(computeMapMarkerLayout(model).markers.length, 0);
  assert.deepEqual(buildMapRoutes(model), []);
});
