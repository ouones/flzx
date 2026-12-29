import type { GlobeServerInput, GlobeSegmentInput } from "../globe/model.ts";

import assert from "node:assert/strict";
import test from "node:test";

import { buildGlobeModel, lineSelectionForFilter } from "../globe/model.ts";

import {
  isMapRouteVisible,
  mapLinePresentation,
  mapRouteVisibleMembers,
  relatedMapMarkerKeys,
} from "./map-status.ts";

const servers: GlobeServerInput[] = [
  { id: 1, name: "HK-01", status: 1, countryCode: "HK" },
  { id: 2, name: "US-01", status: 1, countryCode: "US" },
  { id: 3, name: "JP-01", status: 1, countryCode: "JP" },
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

function model() {
  return buildGlobeModel({
    servers,
    segments: [
      segment("hk-us-managed", 1, 1, {
        nodeId: 2,
        ip: "203.0.113.9",
        port: 443,
      }),
      segment("hk-us-external", 2, 1, {
        countryCode: "US",
        host: "198.51.100.20",
        ip: "198.51.100.20",
        port: 443,
        externalNodeId: "ext:198.51.100.20",
      }),
      segment("hk-jp", 3, 1, {
        countryCode: "JP",
        host: "198.51.100.30",
        ip: "198.51.100.30",
        port: 443,
        externalNodeId: "ext:198.51.100.30",
      }),
    ],
  });
}

test("selection takes precedence over show all routes", () => {
  const data = model();
  const hkUs = data.lines.find((line) => line.key === "HK>US");
  const hkJp = data.lines.find((line) => line.key === "HK>JP");

  assert.ok(hkUs && hkJp);
  assert.equal(isMapRouteVisible(hkUs, null, false), false);
  assert.equal(isMapRouteVisible(hkUs, null, true), true);
  assert.equal(isMapRouteVisible(hkJp, null, true), true);

  const usDot = {
    kind: "region" as const,
    regionCode: "US",
    marker: "managed" as const,
  };

  assert.equal(isMapRouteVisible(hkUs, usDot, true), true);
  assert.equal(isMapRouteVisible(hkJp, usDot, true), false);

  const usDiamond = {
    kind: "region" as const,
    regionCode: "US",
    marker: "external" as const,
  };

  assert.deepEqual(
    mapRouteVisibleMembers(hkUs, usDiamond).map((member) => member.segmentId),
    ["hk-us-external"],
  );
  assert.equal(isMapRouteVisible(hkUs, usDiamond, true), true);
  assert.equal(isMapRouteVisible(hkJp, usDiamond, true), false);

  const nested = {
    kind: "line" as const,
    from: "HK",
    to: "US",
    parent: usDot,
  };

  assert.deepEqual(
    mapRouteVisibleMembers(hkUs, nested).map((member) => member.segmentId),
    ["hk-us-managed"],
  );
});

test("related map markers dim unrelated marker types and regions", () => {
  const data = model();
  const usDot = relatedMapMarkerKeys(data, {
    kind: "region",
    regionCode: "US",
    marker: "managed",
  });

  assert.ok(usDot);
  assert.equal(usDot.has("managed:HK"), true);
  assert.equal(usDot.has("managed:US"), true);
  assert.equal(usDot.has("external:US"), false);

  const usDiamond = relatedMapMarkerKeys(data, {
    kind: "region",
    regionCode: "US",
    marker: "external",
  });

  assert.ok(usDiamond);
  assert.equal(usDiamond.has("managed:HK"), true);
  assert.equal(usDiamond.has("external:US"), true);
  assert.equal(usDiamond.has("managed:US"), false);
  assert.equal(usDiamond.has("external:JP"), false);

  const hkDot = relatedMapMarkerKeys(data, {
    kind: "region",
    regionCode: "HK",
    marker: "managed",
  });

  assert.ok(hkDot);
  assert.equal(hkDot.has("managed:HK"), true);
  assert.equal(hkDot.has("managed:US"), true);
  assert.equal(hkDot.has("external:US"), true);
  assert.equal(hkDot.has("external:JP"), true);
  assert.equal(relatedMapMarkerKeys(data, null), null);
});

test("unlocated selection keeps related managed entry markers", () => {
  const data = buildGlobeModel({
    servers: [...servers, { id: 4, name: "UN-01", status: 1 }],
    segments: [
      segment("hk-unlocated", 1, 1, {
        nodeId: 4,
      }),
    ],
  });
  const keys = relatedMapMarkerKeys(data, { kind: "unlocated" });

  assert.ok(keys);
  assert.equal(keys.has("managed:HK"), true);
  assert.equal(keys.has("managed:US"), false);
  assert.equal(keys.has("external:HK"), false);
});

test("S2 shared line presentation keeps the related parent filter only when members match", () => {
  const data = model();
  const hkUs = data.lines.find((line) => line.key === "HK>US");
  const hkJp = data.lines.find((line) => line.key === "HK>JP");

  assert.ok(hkUs && hkJp);
  const usDot = {
    kind: "region" as const,
    regionCode: "US",
    marker: "managed" as const,
  };
  const related = mapLinePresentation(hkUs, usDot);

  assert.equal(related.pressed, false);
  assert.equal(related.active, true);
  assert.deepEqual(related.next, lineSelectionForFilter(hkUs, usDot));
  assert.deepEqual(related.next, {
    kind: "line",
    from: "HK",
    to: "US",
    parent: usDot,
  });
  assert.equal(related.summary.memberCount, 1);
  assert.deepEqual(
    related.members.map((member) => member.segmentId),
    ["hk-us-managed"],
  );

  const unrelated = mapLinePresentation(hkJp, usDot);

  assert.equal(unrelated.active, false);
  assert.deepEqual(unrelated.next, { kind: "line", from: "HK", to: "JP" });
  assert.equal(unrelated.summary.memberCount, 1);
});
