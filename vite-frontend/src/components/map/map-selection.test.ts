import type { GlobeServerInput, GlobeSegmentInput } from "../globe/model.ts";

import assert from "node:assert/strict";
import test from "node:test";

import {
  buildGlobeModel,
  globeLineSummary,
  globeLineVisibleMembers,
  globeMemberResultLabel,
  globeMemberResultReason,
  lineSelectionForFilter,
  segmentMatchesSelection,
} from "../globe/model.ts";

import {
  MAP_ROUTE_STATUS_COLOR,
  isMapRouteVisible,
  mapLinePresentation,
  mapRouteStatus,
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

  const usRegion = {
    kind: "region" as const,
    regionCode: "US",
  };

  assert.equal(isMapRouteVisible(hkUs, usRegion, true), true);
  assert.equal(isMapRouteVisible(hkJp, usRegion, true), false);
  assert.deepEqual(
    mapRouteVisibleMembers(hkUs, usRegion).map((member) => member.segmentId),
    ["hk-us-managed", "hk-us-external"],
  );

  const nested = {
    kind: "line" as const,
    from: "HK",
    to: "US",
    parent: usRegion,
  };

  assert.deepEqual(
    mapRouteVisibleMembers(hkUs, nested).map((member) => member.segmentId),
    ["hk-us-managed", "hk-us-external"],
  );
});

test("related map markers dim unrelated regions and keep merged region dots", () => {
  const data = model();
  const usRegion = relatedMapMarkerKeys(data, {
    kind: "region",
    regionCode: "US",
  });

  assert.ok(usRegion);
  assert.equal(usRegion.has("HK"), true);
  assert.equal(usRegion.has("US"), true);
  assert.equal(usRegion.has("JP"), false);

  const hkRegion = relatedMapMarkerKeys(data, {
    kind: "region",
    regionCode: "HK",
  });

  assert.ok(hkRegion);
  assert.equal(hkRegion.has("HK"), true);
  assert.equal(hkRegion.has("US"), true);
  assert.equal(hkRegion.has("JP"), true);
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
  assert.equal(keys.has("HK"), true);
  assert.equal(keys.has("US"), false);
});

test("S2 shared line presentation keeps the related parent filter only when members match", () => {
  const data = model();
  const hkUs = data.lines.find((line) => line.key === "HK>US");
  const hkJp = data.lines.find((line) => line.key === "HK>JP");

  assert.ok(hkUs && hkJp);
  const usRegion = {
    kind: "region" as const,
    regionCode: "US",
  };
  const related = mapLinePresentation(hkUs, usRegion);

  assert.equal(related.pressed, false);
  assert.equal(related.active, true);
  assert.deepEqual(related.next, lineSelectionForFilter(hkUs, usRegion));
  assert.deepEqual(related.next, {
    kind: "line",
    from: "HK",
    to: "US",
    parent: usRegion,
  });
  assert.equal(related.summary.memberCount, 2);
  assert.deepEqual(
    related.members.map((member) => member.segmentId),
    ["hk-us-managed", "hk-us-external"],
  );

  const unrelated = mapLinePresentation(hkJp, usRegion);

  assert.equal(unrelated.active, false);
  assert.deepEqual(unrelated.next, { kind: "line", from: "HK", to: "JP" });
  assert.equal(unrelated.summary.memberCount, 1);
});

test("ticket 29: mixed HK>US line keeps status, color and both target details in whole-region selection", () => {
  const data = buildGlobeModel({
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
    ],
    results: {
      "hk-us-managed": { status: "ok", latencyMs: 82 },
      "hk-us-external": { status: "timeout", message: "连接超时" },
    },
  });
  const hkUs = data.lines.find((line) => line.key === "HK>US");

  assert.ok(hkUs);
  assert.equal(data.lines.filter((line) => line.key === "HK>US").length, 1);
  assert.equal(mapRouteStatus(hkUs.members), "mixed");
  assert.equal(MAP_ROUTE_STATUS_COLOR.mixed, "var(--warning)");

  const summary = globeLineSummary(hkUs);

  assert.equal(summary.groups.length, 2);
  assert.equal(summary.memberCount, 2);
  assert.equal(summary.independentCount, 2);

  const usRegion = { kind: "region" as const, regionCode: "US" };
  const selectedMembers = mapRouteVisibleMembers(hkUs, usRegion);

  assert.equal(isMapRouteVisible(hkUs, usRegion, false), true);
  assert.equal(mapRouteStatus(selectedMembers), "mixed");
  assert.equal(globeLineSummary(hkUs, usRegion).memberCount, 2);
  assert.equal(selectedMembers.length, 2);

  const managed = selectedMembers.find(
    (member) => member.segmentId === "hk-us-managed",
  );
  const external = selectedMembers.find(
    (member) => member.segmentId === "hk-us-external",
  );

  assert.ok(managed && external);
  assert.equal(managed.targetManaged, true);
  assert.equal(managed.entryIP, "");
  assert.equal(managed.entryPort, 0);
  assert.equal(managed.targetIP, "203.0.113.9");
  assert.equal(managed.targetPort, 443);
  assert.equal(globeMemberResultLabel(managed), "82 ms");
  assert.equal(globeMemberResultReason(managed), "探测成功");
  assert.equal(external.targetManaged, false);
  assert.equal(external.targetIP, "198.51.100.20");
  assert.equal(external.targetPort, 443);
  assert.equal(globeMemberResultLabel(external), "超时");
  assert.equal(globeMemberResultReason(external), "连接超时");
});

test("ticket 29: whole-region selection matches managed and external members once without typed split", () => {
  const data = buildGlobeModel({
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
    ],
    results: {
      "hk-us-managed": { status: "ok", latencyMs: 82 },
      "hk-us-external": { status: "timeout", message: "连接超时" },
    },
  });
  const usRegion = { kind: "region" as const, regionCode: "US" };
  const matched = data.segments.filter((item) =>
    segmentMatchesSelection(item, usRegion),
  );

  assert.deepEqual(matched.map((item) => item.segmentId).sort(), [
    "hk-us-external",
    "hk-us-managed",
  ]);
  assert.deepEqual(matched.map((item) => item.targetManaged).sort(), [
    false,
    true,
  ]);
  const keys = relatedMapMarkerKeys(data, usRegion);

  assert.ok(keys);
  assert.deepEqual([...keys].sort(), ["HK", "US"]);
});

test("ticket 29: same-region rule is visible from the region related lines and selector", () => {
  const loop = segment("hk-hk", 7, 1, { nodeId: 1, ip: "192.0.2.1", port: 22 });
  const data = buildGlobeModel({
    servers,
    segments: [
      segment("hk-us-managed", 1, 1, {
        nodeId: 2,
        ip: "203.0.113.9",
        port: 443,
      }),
      loop,
    ],
    results: {
      "hk-us-managed": { status: "ok", latencyMs: 82 },
      "hk-hk": { status: "ok", latencyMs: 12 },
    },
  });
  const hkLoop = data.lines.find((line) => line.key === "HK>HK");
  const hkRegion = { kind: "region" as const, regionCode: "HK" };

  assert.ok(hkLoop);
  assert.equal(isMapRouteVisible(hkLoop, hkRegion, false), true);
  assert.equal(globeLineSummary(hkLoop, hkRegion).memberCount, 1);
  assert.equal(
    mapRouteStatus(globeLineVisibleMembers(hkLoop.members, hkRegion)),
    "success",
  );
  assert.deepEqual(
    globeLineVisibleMembers(hkLoop.members, hkRegion).map((m) => m.segmentId),
    ["hk-hk"],
  );

  // Related region lines in the side panel are built from the same selector
  // filter, so HK>HK stays openable even though loops are not drawn.
  const relatedRegionLines = data.lines
    .map((line) => ({ line, summary: globeLineSummary(line, hkRegion) }))
    .filter((item) => item.summary.memberCount > 0)
    .map((item) => item.line.key)
    .sort();

  assert.deepEqual(relatedRegionLines, ["HK>HK", "HK>US"]);
  const opened = lineSelectionForFilter(hkLoop, hkRegion);

  assert.deepEqual(opened, {
    kind: "line",
    from: "HK",
    to: "HK",
    parent: hkRegion,
  });
});

test("ticket 29: duplicate segment input is deduped across segments, line members and region lines", () => {
  const hkUs = segment("hk-us-managed", 1, 1, {
    nodeId: 2,
    ip: "203.0.113.9",
    port: 443,
  });
  const data = buildGlobeModel({
    servers,
    segments: [hkUs, hkUs, { ...hkUs }],
    results: { "hk-us-managed": { status: "ok", latencyMs: 82 } },
  });
  const hkUsLine = data.lines.find((line) => line.key === "HK>US");

  assert.equal(data.segments.length, 1);
  assert.ok(hkUsLine);
  assert.deepEqual(
    hkUsLine.members.map((member) => member.segmentId),
    ["hk-us-managed"],
  );
  const usRegion = { kind: "region" as const, regionCode: "US" };

  assert.equal(globeLineSummary(hkUsLine, usRegion).memberCount, 1);
  assert.equal(mapRouteVisibleMembers(hkUsLine, usRegion).length, 1);
});
