import type { GlobeSegmentInput, GlobeServerInput } from "../globe/model.ts";

import assert from "node:assert/strict";
import test from "node:test";

import { buildGlobeModel } from "../globe/model.ts";
import { REGION_COORDINATES } from "../globe/region-coordinates.ts";

import {
  computeMapMarkerLayout,
  mapMarkerSelection,
  markerKey,
  markerPoint,
} from "./map-marker-layout.ts";
import { buildMapRoutes } from "./map-route-geometry.ts";
import { MAP_MARKER_TYPE_COLOR } from "./map-status.ts";
import { MAP_HEIGHT, MAP_WIDTH, projectRegionCode } from "./projection.ts";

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

function externalSegment(
  id: string,
  forwardId: number,
  sourceNodeId: number,
  countryCode: string,
  ip: string,
): GlobeSegmentInput {
  return segment(id, forwardId, sourceNodeId, {
    countryCode,
    host: `${countryCode.toLowerCase()}.example`,
    ip,
    port: 443,
    externalNodeId: `ext:${countryCode.toLowerCase()}.example@${ip}`,
  });
}

test("Singapore stays on its projected anchor when near external nodes are added", () => {
  const onlySingapore = buildGlobeModel({
    servers: [{ id: 1, name: "SG-01", status: 1, countryCode: "SG" }],
    segments: [],
  });
  const withNearby = buildGlobeModel({
    servers: [
      { id: 1, name: "SG-01", status: 1, countryCode: "SG" },
      { id: 2, name: "MY-01", status: 1, countryCode: "MY" },
    ],
    segments: [
      externalSegment("hk-sg-ext", 1, 1, "SG", "198.51.100.20"),
      externalSegment("hk-my-ext", 2, 1, "MY", "198.51.100.21"),
    ],
  });

  for (const model of [onlySingapore, withNearby]) {
    const layout = computeMapMarkerLayout(model);
    const sg = layout.markers.find((marker) => marker.regionCode === "SG");

    assert.ok(sg);
    assert.deepEqual(sg.anchor, projectRegionCode("SG"));
    assert.deepEqual(sg.point, projectRegionCode("SG"));
    assert.equal("offset" in sg, false);
  }
  const nearbyMy = computeMapMarkerLayout(withNearby).markers.find(
    (marker) => marker.regionCode === "MY",
  );

  assert.ok(nearbyMy);
  assert.deepEqual(nearbyMy.point, projectRegionCode("MY"));
  assert.equal(
    computeMapMarkerLayout(withNearby).markers.length,
    2,
    "one marker per region even with both managed and external members",
  );
});

test("adding and removing nearby external nodes never moves existing region dots", () => {
  const sgServer: GlobeServerInput = {
    id: 1,
    name: "SG-01",
    status: 1,
    countryCode: "SG",
  };
  const withExternal = (segments: GlobeSegmentInput[]) =>
    buildGlobeModel({ servers: [sgServer], segments });
  const anchorFor = (model: ReturnType<typeof buildGlobeModel>, code: string) =>
    computeMapMarkerLayout(model).markers.find((m) => m.regionCode === code);

  const sgOnly = anchorFor(withExternal([]), "SG");
  const sgWithMy = anchorFor(
    withExternal([externalSegment("hk-my-ext", 1, 1, "MY", "198.51.100.21")]),
    "SG",
  );
  const bothExt = withExternal([
    externalSegment("hk-sg-ext", 1, 1, "SG", "198.51.100.20"),
    externalSegment("hk-my-ext", 2, 1, "MY", "198.51.100.21"),
  ]);
  const sgMixed = anchorFor(bothExt, "SG");
  const myExternal = anchorFor(bothExt, "MY");
  const afterRemoval = anchorFor(withExternal([]), "SG");

  assert.ok(sgOnly && sgWithMy && sgMixed && myExternal && afterRemoval);
  assert.deepEqual(sgOnly.point, projectRegionCode("SG"));
  assert.deepEqual(sgWithMy.point, projectRegionCode("SG"));
  assert.deepEqual(sgMixed.point, projectRegionCode("SG"));
  assert.deepEqual(myExternal.point, projectRegionCode("MY"));
  assert.deepEqual(afterRemoval.point, projectRegionCode("SG"));
  assert.equal(myExternal.type, "external");
  assert.equal(sgMixed.type, "managed");
});

test("an empty model has no markers or routes", () => {
  const model = buildGlobeModel({ servers: [] });

  assert.deepEqual(computeMapMarkerLayout(model), { markers: [], points: {} });
  assert.deepEqual(buildMapRoutes(model), []);
});

test("route endpoints use projected region anchors instead of displaced marker points", () => {
  const model = buildGlobeModel({
    servers: [servers[0]],
    segments: [
      externalSegment("hk-sg-ext", 1, 1, "SG", "198.51.100.20"),
      externalSegment("hk-my-ext", 2, 1, "MY", "198.51.100.21"),
    ],
  });
  const layout = computeMapMarkerLayout(model);
  const routes = buildMapRoutes(model);

  for (const marker of layout.markers) {
    assert.deepEqual(marker.point, projectRegionCode(marker.regionCode));
  }
  const sg = routes.find((route) => route.key === "HK>SG");

  assert.ok(sg);
  assert.deepEqual(sg.fromPoint, projectRegionCode("HK"));
  assert.deepEqual(sg.toPoint, projectRegionCode("SG"));
  assert.deepEqual(
    sg.polylines[0][sg.polylines[0].length - 1],
    projectRegionCode("SG"),
  );
  const my = routes.find((route) => route.key === "HK>MY");

  assert.ok(my);
  assert.deepEqual(my.toPoint, projectRegionCode("MY"));
});

test("a region with managed servers and external nodes renders one managed marker", () => {
  const model = buildGlobeModel({
    servers,
    segments: [externalSegment("hk-us-external", 2, 1, "US", "198.51.100.20")],
  });
  const layout = computeMapMarkerLayout(model);

  assert.deepEqual(layout.markers.map((marker) => marker.regionCode).sort(), [
    "HK",
    "US",
  ]);
  const us = layout.markers.find((marker) => marker.regionCode === "US");

  assert.ok(us);
  assert.equal(us.type, "managed");
  assert.equal(us.key, markerKey("US"));
  assert.deepEqual(markerPoint(layout, "US"), projectRegionCode("US"));
  assert.equal(Object.keys(layout.points).length, 2);
  assert.equal("external:US" in layout.points, false);
});

test("offline managed servers keep the managed marker type", () => {
  const model = buildGlobeModel({
    servers: [
      { id: 1, name: "SG-01", status: 0, countryCode: "SG" },
      { id: 2, name: "SG-02", status: 0, countryCode: "SG" },
    ],
  });
  const [sg] = computeMapMarkerLayout(model).markers;

  assert.equal(sg.type, "managed");
  assert.equal(MAP_MARKER_TYPE_COLOR[sg.type], "var(--map-marker-managed)");
});

test("removing the last managed server with external nodes flips the dot color in place", () => {
  const segments = [
    externalSegment("hk-sg-external", 1, 1, "SG", "198.51.100.20"),
  ];
  const withServer = buildGlobeModel({
    servers: [
      { id: 1, name: "HK-01", status: 1, countryCode: "HK" },
      { id: 2, name: "SG-01", status: 1, countryCode: "SG" },
    ],
    segments,
  });
  const withoutServer = buildGlobeModel({
    servers: [servers[0]],
    segments,
  });
  const before = computeMapMarkerLayout(withServer).markers.find(
    (marker) => marker.regionCode === "SG",
  );
  const after = computeMapMarkerLayout(withoutServer).markers.find(
    (marker) => marker.regionCode === "SG",
  );

  assert.ok(before && after);
  assert.equal(before.type, "managed");
  assert.equal(after.type, "external");
  assert.deepEqual(before.point, after.point);
  assert.equal(before.key, after.key);
  assert.equal(MAP_MARKER_TYPE_COLOR[before.type], "var(--map-marker-managed)");
  assert.equal(MAP_MARKER_TYPE_COLOR[after.type], "var(--map-marker-external)");
});

test("external-only region disappears on last reference removal and list flips in place", () => {
  const withExternal = buildGlobeModel({
    servers: [{ id: 1, name: "HK-01", status: 1, countryCode: "HK" }],
    segments: [externalSegment("hk-jp-ext", 1, 1, "JP", "198.51.100.40")],
  });
  const withoutExternal = buildGlobeModel({
    servers: [{ id: 1, name: "HK-01", status: 1, countryCode: "HK" }],
    segments: [],
  });

  assert.equal(computeMapMarkerLayout(withExternal).markers.length, 2);
  assert.equal(computeMapMarkerLayout(withoutExternal).markers.length, 1);
  assert.equal(withoutExternal.externalNodes.length, 0);
  assert.equal(withoutExternal.externalRegions.length, 0);
});

test("marker colors distinguish only managed vs external type", () => {
  assert.deepEqual(MAP_MARKER_TYPE_COLOR, {
    managed: "var(--map-marker-managed)",
    external: "var(--map-marker-external)",
  });
});

test("marker selection targets the whole region regardless of marker type", () => {
  assert.deepEqual(mapMarkerSelection("managed", "US"), {
    kind: "region",
    regionCode: "US",
  });
  assert.deepEqual(mapMarkerSelection("external", "JP"), {
    kind: "region",
    regionCode: "JP",
  });
});

test("S1 projections outside the map never create markers or routes", () => {
  const model = buildGlobeModel({
    servers: [
      { id: 1, name: "AQ-01", status: 1, countryCode: "AQ" },
      { id: 2, name: "HK-01", status: 1, countryCode: "HK" },
    ],
    segments: [externalSegment("aq-hk", 1, 1, "HK", "203.0.113.51")],
  });
  const layout = computeMapMarkerLayout(model);

  assert.equal(
    layout.markers.some((marker) => marker.regionCode === "AQ"),
    false,
  );
  assert.deepEqual(layout.markers.map((marker) => marker.key).sort(), ["HK"]);
  assert.equal(markerPoint(layout, "AQ"), undefined);
  assert.deepEqual(
    buildMapRoutes(model).map((route) => route.key),
    [],
  );
});

test("dense multi-region markers stay anchored inside the map at one point per region", () => {
  const codes = Object.keys(REGION_COORDINATES).filter((code) => code !== "AQ");
  const allServers = codes.map((code, index) => ({
    id: index + 1,
    name: `node-${code}`,
    status: 1,
    countryCode: code,
  }));
  const sourceId = allServers[0].id;
  const segments = codes.map((code, index) =>
    externalSegment(
      `seg-${code}`,
      index + 1,
      sourceId,
      code,
      `198.51.100.${index + 1}`,
    ),
  );
  const model = buildGlobeModel({ servers: allServers, segments });

  assert.equal(model.regions.length, codes.length);
  assert.equal(model.externalRegions.length, codes.length);
  assert.equal(computeMapMarkerLayout(model).markers.length, codes.length);

  const layout = computeMapMarkerLayout(model);

  assert.equal(layout.markers.length, codes.length);
  assert.equal(Object.keys(layout.points).length, layout.markers.length);
  for (const marker of layout.markers) {
    assert.deepEqual(marker.point, projectRegionCode(marker.regionCode));
    assert.deepEqual(marker.anchor, marker.point);
    assert.ok(marker.point.x >= 0 && marker.point.x <= MAP_WIDTH);
    assert.ok(marker.point.y >= 0 && marker.point.y <= MAP_HEIGHT);
    assert.equal(marker.type, "managed");
    assert.deepEqual(markerPoint(layout, marker.regionCode), marker.point);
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
