import type {
  GlobeServerInput,
  GlobeSegmentInput,
} from "../../components/globe/model.ts";

import assert from "node:assert/strict";
import test from "node:test";

import { REGION_NAMES } from "../../lib/regions.ts";
import { REGION_COORDINATES } from "../../components/globe/region-coordinates.ts";
import {
  buildGlobeModel,
  formatGlobeLineSummary,
  globeLineSummary,
  globeMemberResultReason,
  globeLineVisibleMembers,
  globeLineRuleCount,
  isGlobeSelectionValid,
  lineSelectionForFilter,
  selectionMatchesForward,
  selectionMatchesServer,
  selectionMatchesTunnelIds,
  selectionParent,
  unlocatedNodeCount,
} from "../../components/globe/model.ts";

const servers: GlobeServerInput[] = [
  { id: 1, name: "HK-01", status: 1, countryCode: "HK", countrySource: "auto" },
  {
    id: 2,
    name: "HK-02",
    status: 1,
    countryCode: "HK",
    countrySource: "manual",
  },
  { id: 3, name: "JP-01", status: 1, countryCode: "JP", countrySource: "auto" },
  { id: 4, name: "US-01", status: 0, countryCode: "US", countrySource: "auto" },
  {
    id: 5,
    name: "UNK-01",
    status: 1,
    countryCode: "",
    countrySource: "unknown",
  },
  { id: 6, name: "PRIVATE-01", status: 1, countrySource: "private" },
  { id: 7, name: "SG-01", status: 1, countryCode: "SG", countrySource: "auto" },
];

function segment(
  id: string,
  forwardId: number,
  sourceNodeId: number,
  targetNodeId: number | null,
  options: {
    paused?: boolean;
    targetCountryCode?: string;
    targetCountrySource?: string;
    targetHost?: string;
    targetIP?: string;
    targetPort?: number;
    targetManaged?: boolean;
    externalNodeId?: string;
    linkState?: string;
  } = {},
): GlobeSegmentInput {
  return {
    id,
    forwardId,
    forwardName: `rule-${forwardId}`,
    tunnelId: 1,
    tunnelName: "tunnel",
    paused: options.paused ?? false,
    linkState: options.linkState ?? "terminal",
    entry: {
      id: `entry-${id}`,
      nodeId: sourceNodeId,
      countryCode: undefined,
    },
    target: {
      nodeId: options.targetManaged === false ? null : targetNodeId,
      countryCode: options.targetCountryCode,
      countrySource: options.targetCountrySource,
      host:
        options.targetHost ??
        options.targetIP ??
        (options.targetManaged === false ? undefined : undefined),
      ip: options.targetIP,
      port: options.targetPort,
      externalNodeId: options.externalNodeId,
    },
  };
}

const results = {
  s101: { status: "ok", latencyMs: 42 },
  s102: { status: "ok", latencyMs: 48 },
  s103: { status: "offline", latencyMs: null },
};

function mergedModel() {
  const segments: GlobeSegmentInput[] = [
    segment("s101", 101, 1, 3),
    segment("s102", 102, 2, 3),
    segment("s103", 103, 3, 4),
    segment("s104", 104, 4, 3, { paused: true }),
    segment("s105", 105, 7, 7),
    segment("s106", 106, 1, 9, {
      targetManaged: false,
      targetCountryCode: "US",
      targetHost: "198.51.100.200",
      targetIP: "198.51.100.200",
      targetPort: 23001,
      externalNodeId: "ext:198.51.100.200",
    }),
    segment("s107", 107, 6, 3),
    segment("s108", 108, 7, 5),
    segment("s109", 109, 1, 2),
  ];

  return buildGlobeModel({ servers, segments, results });
}

test("region coordinates cover every panel region with distinct small-area locations", () => {
  for (const code of Object.keys(REGION_NAMES)) {
    assert.ok(REGION_COORDINATES[code], `missing coordinates for ${code}`);
  }
  assert.notDeepEqual(REGION_COORDINATES.HK, REGION_COORDINATES.SG);
});

test("regions aggregate servers by effective region, include offline and unlocated", () => {
  const model = mergedModel();
  const hk = model.regions.find((region) => region.regionCode === "HK");

  assert.ok(hk);
  assert.equal(hk.servers.length, 2);
  assert.deepEqual(
    hk.servers.map((server) => server.id),
    [1, 2],
  );
  assert.equal(model.unlocatedServers.length, 2);
  assert.deepEqual(
    model.unlocatedServers.map((server) => server.id),
    [5, 6],
  );
  const us = model.regions.find((region) => region.regionCode === "US");

  assert.ok(us);
  assert.equal(us.offlineCount, 1);
  assert.equal(us.hasOffline, true);
  assert.equal(
    model.regions.some((region) => region.servers.some((s) => s.id === 9)),
    false,
  );
});

test("lines aggregate directed region pairs including external targets", () => {
  const model = mergedModel();
  const hkToJp = model.lines.find((line) => line.key === "HK>JP");

  assert.ok(hkToJp);
  assert.deepEqual(hkToJp.forwardIds, [101, 102]);
  assert.deepEqual(
    hkToJp.members.map((member) => member.segmentId),
    ["s101", "s102"],
  );
  assert.equal(hkToJp.members[0].status, "ok");
  assert.equal(hkToJp.members[0].latencyMs, 42);
  assert.equal(hkToJp.hasReverse, false);

  const jpToUs = model.lines.find((line) => line.key === "JP>US");
  const usToJp = model.lines.find((line) => line.key === "US>JP");

  assert.ok(jpToUs && usToJp);
  assert.equal(jpToUs.offline, true);
  assert.equal(usToJp.paused, true);
  assert.equal(jpToUs.hasReverse, true);
  assert.equal(usToJp.hasReverse, true);

  const external = model.segments.find((seg) => seg.segmentId === "s106");

  assert.ok(external);
  assert.equal(external.targetManaged, false);
  assert.equal(external.targetRegion, "US");
  assert.equal(external.targetExternalNodeId, "ext:198.51.100.200");
  const externalNode = model.externalNodes.find(
    (node) => node.id === "ext:198.51.100.200",
  );

  assert.ok(externalNode);
  assert.equal(externalNode.host, "198.51.100.200");
  assert.equal(externalNode.regionCode, "US");
  assert.deepEqual(externalNode.ports, [23001]);
  assert.deepEqual(externalNode.segmentIds, ["s106"]);

  const hkToUs = model.lines.find((line) => line.key === "HK>US");

  assert.ok(hkToUs);
  assert.deepEqual(hkToUs.forwardIds, [106]);
  assert.deepEqual(
    hkToUs.members.map((member) => member.segmentId),
    ["s106"],
  );
  const usRegion = model.regions.find((region) => region.regionCode === "US");

  assert.ok(usRegion);
  assert.deepEqual(
    usRegion.servers.map((server) => server.id),
    [4],
  );
  assert.deepEqual(
    usRegion.externalNodes.map((node) => node.id),
    ["ext:198.51.100.200"],
  );
});

test("same-region connections become short loops", () => {
  const model = mergedModel();
  const sgLoop = model.lines.find((line) => line.key === "SG>SG");
  const hkLoop = model.lines.find((line) => line.key === "HK>HK");

  assert.ok(sgLoop && hkLoop);
  assert.equal(sgLoop.isLoop, true);
  assert.equal(hkLoop.isLoop, true);
  assert.deepEqual(hkLoop.forwardIds, [109]);
  assert.equal(model.lines.filter((line) => line.isLoop).length, 2);
});

test("forward selection intersects server, line, region and unlocated filters", () => {
  const model = mergedModel();

  assert.deepEqual(
    [...selectionMatchesForward(model, { kind: "server", serverId: 2 })].sort(),
    [102, 109],
  );
  assert.deepEqual(
    [
      ...selectionMatchesForward(model, {
        kind: "line",
        from: "HK",
        to: "JP",
      }),
    ].sort(),
    [101, 102],
  );
  assert.deepEqual(
    [
      ...selectionMatchesForward(model, {
        kind: "line",
        from: "JP",
        to: "US",
      }),
    ].sort(),
    [103],
  );
  assert.deepEqual(
    [
      ...selectionMatchesForward(model, {
        kind: "line",
        from: "US",
        to: "JP",
      }),
    ].sort(),
    [104],
  );
  assert.deepEqual(
    [
      ...selectionMatchesForward(model, { kind: "region", regionCode: "HK" }),
    ].sort(),
    [101, 102, 106, 109],
  );
  assert.deepEqual(
    [...selectionMatchesForward(model, { kind: "unlocated" })].sort(),
    [107, 108],
  );
});

test("server selection filters by region, exact server, line endpoints and unlocated", () => {
  const model = mergedModel();
  const idsFor = (selection: Parameters<typeof selectionMatchesServer>[1]) =>
    model.servers
      .filter((server) => selectionMatchesServer(model, selection, server.id))
      .map((server) => server.id)
      .sort((a, b) => a - b);

  assert.deepEqual(idsFor({ kind: "region", regionCode: "HK" }), [1, 2]);
  assert.deepEqual(idsFor({ kind: "server", serverId: 1 }), [1]);
  assert.deepEqual(idsFor({ kind: "line", from: "HK", to: "JP" }), [1, 2, 3]);
  assert.deepEqual(idsFor({ kind: "line", from: "JP", to: "US" }), [3, 4]);
  assert.deepEqual(idsFor({ kind: "line", from: "SG", to: "SG" }), [7]);
  assert.deepEqual(idsFor({ kind: "unlocated" }), [5, 6]);
});

function probeSegment(
  id: string,
  forwardId: number,
  sourceNodeId: number,
  targetNodeId: number,
  options: {
    targetIp?: string;
    targetPort?: number;
    protocols?: string[];
    tcpSupported?: boolean;
    tunnelId?: number;
    forwardName?: string;
  } = {},
): GlobeSegmentInput {
  return {
    id,
    forwardId,
    forwardName: options.forwardName ?? `rule-${forwardId}`,
    tunnelId: options.tunnelId ?? 1,
    tunnelName: `tunnel-${options.tunnelId ?? 1}`,
    paused: false,
    linkState: "terminal",
    protocols: options.protocols ?? ["tcp", "udp"],
    tcpSupported: options.tcpSupported ?? true,
    entry: {
      id: `entry-${id}`,
      nodeId: sourceNodeId,
      ip: `192.0.2.${sourceNodeId}`,
      port: 30000 + forwardId,
      addresses: [`192.0.2.${sourceNodeId}`],
      bindIp: "",
      wildcard: true,
      protocols: options.protocols ?? ["tcp", "udp"],
      tcpSupported: options.tcpSupported ?? true,
    },
    target: {
      nodeId: targetNodeId,
      ip: options.targetIp ?? "198.51.100.8",
      port: options.targetPort ?? 22001,
      host: options.targetIp ?? "198.51.100.8",
      raw: `${options.targetIp ?? "198.51.100.8"}:${options.targetPort ?? 22001}`,
      count: 1,
      index: 0,
      kind: "ip",
    },
  };
}

test("30 shared-probe rules show one latency while independent equal results show a count", () => {
  const shared = Array.from({ length: 30 }, (_, index) =>
    probeSegment(
      `shared-${index + 1}`,
      index + 1,
      1,
      3,
      index === 1
        ? { targetIp: "[::ffff:198.51.100.8]", targetPort: 22001 }
        : {},
    ),
  );
  const independent = probeSegment("independent", 31, 1, 3, {
    targetIp: "198.51.100.8",
    targetPort: 22002,
  });
  const results = Object.fromEntries(
    [...shared, independent].map((item) => [
      item.id,
      { status: "ok", latencyMs: 42 },
    ]),
  );
  const model = buildGlobeModel({
    servers,
    segments: [...shared, independent],
    results,
  });
  const line = model.lines.find((item) => item.key === "HK>JP");

  assert.ok(line);
  const sharedOnly = buildGlobeModel({
    servers,
    segments: shared,
    results,
  }).lines.find((item) => item.key === "HK>JP");

  assert.ok(sharedOnly);
  const sharedSummary = globeLineSummary(sharedOnly);

  assert.equal(sharedSummary.independentCount, 1);
  assert.equal(sharedSummary.memberCount, 30);
  assert.equal(sharedSummary.groups[0].members.length, 30);
  assert.equal(sharedSummary.groups[0].forwardIds.length, 30);
  assert.equal(formatGlobeLineSummary(sharedSummary), "42 ms");

  const independentSummary = globeLineSummary(line);

  assert.equal(independentSummary.independentCount, 2);
  assert.equal(formatGlobeLineSummary(independentSummary), "2 条线路");
  assert.deepEqual(
    independentSummary.groups.map((group) => group.members.length),
    [30, 1],
  );
});

test("selecting a single server re-aggregates results without averaging", () => {
  const segments = [
    probeSegment("a", 1, 1, 3, { targetPort: 22001 }),
    probeSegment("b", 2, 2, 3, { targetPort: 22001 }),
  ];
  const model = buildGlobeModel({
    servers,
    segments,
    results: {
      a: { status: "ok", latencyMs: 42 },
      b: { status: "ok", latencyMs: 48 },
    },
  });
  const line = model.lines.find((item) => item.key === "HK>JP");

  assert.ok(line);
  assert.equal(formatGlobeLineSummary(globeLineSummary(line)), "2 条线路");
  const first = globeLineSummary(line, { kind: "server", serverId: 1 });
  const second = globeLineSummary(line, { kind: "server", serverId: 2 });

  assert.equal(first.independentCount, 1);
  assert.equal(formatGlobeLineSummary(first), "42 ms");
  assert.equal(second.independentCount, 1);
  assert.equal(formatGlobeLineSummary(second), "48 ms");
  assert.notEqual(formatGlobeLineSummary(first), "45 ms");
});

test("untested and failed line summaries keep distinguishishable status labels", () => {
  const untested = buildGlobeModel({
    servers,
    segments: [probeSegment("u", 1, 1, 3)],
    results: { u: { status: "untested", latencyMs: null } },
  }).lines[0];

  assert.equal(formatGlobeLineSummary(globeLineSummary(untested)), "—");
  assert.equal(globeLineSummary(untested).status, "untested");

  const failed = buildGlobeModel({
    servers,
    segments: [probeSegment("f", 1, 1, 3)],
    results: { f: { status: "failed", latencyMs: null, message: "拒绝" } },
  }).lines[0];

  assert.equal(formatGlobeLineSummary(globeLineSummary(failed)), "检测失败");
  assert.equal(globeLineSummary(failed).status, "failed");

  const mixed = buildGlobeModel({
    servers,
    segments: [
      probeSegment("mix-a", 1, 1, 3, { targetPort: 22001 }),
      probeSegment("mix-b", 2, 2, 3, { targetPort: 22001 }),
    ],
    results: {
      "mix-a": { status: "untested", latencyMs: null },
      "mix-b": { status: "failed", latencyMs: null },
    },
  }).lines.find((item) => item.key === "HK>JP");

  assert.ok(mixed);
  assert.equal(formatGlobeLineSummary(globeLineSummary(mixed)), "2 条线路");
});

test("globe selection maps to tunnels carrying the matched rules", () => {
  const segments = [
    probeSegment("t1", 1, 1, 3, {
      tunnelId: 101,
      targetPort: 22001,
    }),
    probeSegment("t2", 2, 2, 3, {
      tunnelId: 102,
      targetPort: 22001,
    }),
    probeSegment("t3", 3, 3, 7, {
      tunnelId: 103,
      targetPort: 443,
    }),
  ];
  const model = buildGlobeModel({ servers, segments });
  const lineIds = selectionMatchesTunnelIds(model, {
    kind: "line",
    from: "HK",
    to: "JP",
  });

  assert.deepEqual([...lineIds].sort(), [101, 102]);
  assert.deepEqual(
    [
      ...selectionMatchesTunnelIds(model, {
        kind: "server",
        serverId: 3,
      }),
    ].sort(),
    [101, 102, 103],
  );
  assert.deepEqual(
    [
      ...selectionMatchesTunnelIds(model, {
        kind: "region",
        regionCode: "HK",
      }),
    ].sort(),
    [101, 102],
  );
});

test("locatable managed and external-only regions are selectable as whole regions", () => {
  const fourRegionServers: GlobeServerInput[] = [
    { id: 120, name: "HK-120", status: 1, countryCode: "HK" },
    { id: 150, name: "SG-150", status: 1, countryCode: "SG" },
  ];
  const fourRegionSegments: GlobeSegmentInput[] = [
    segment("s-120-160", 1, 120, null, {
      targetManaged: false,
      targetCountryCode: "JP",
      targetHost: "198.51.100.12",
      targetIP: "198.51.100.12",
      targetPort: 20001,
      externalNodeId: "ext:198.51.100.12",
    }),
    segment("s-150-50", 2, 150, null, {
      targetManaged: false,
      targetCountryCode: "US",
      targetHost: "198.51.100.33",
      targetIP: "198.51.100.33",
      targetPort: 40001,
      externalNodeId: "ext:198.51.100.33",
    }),
  ];
  const model = buildGlobeModel({
    servers: fourRegionServers,
    segments: fourRegionSegments,
    results: {
      "s-120-160": { status: "ok", latencyMs: 31 },
      "s-150-50": { status: "ok", latencyMs: 57 },
    },
  });

  assert.equal(model.servers.length, 2);
  assert.equal(model.externalNodes.length, 2);
  assert.deepEqual(model.regions.map((region) => region.regionCode).sort(), [
    "HK",
    "SG",
  ]);
  assert.equal(
    isGlobeSelectionValid(model, { kind: "region", regionCode: "JP" }),
    true,
  );
  assert.equal(
    isGlobeSelectionValid(model, { kind: "region", regionCode: "US" }),
    true,
  );
  assert.equal(
    isGlobeSelectionValid(model, {
      kind: "region",
      regionCode: "JP",
      marker: "external",
    }),
    true,
  );
  assert.equal(
    isGlobeSelectionValid(model, {
      kind: "region",
      regionCode: "JP",
      marker: "managed",
    }),
    true,
  );
  assert.equal(
    isGlobeSelectionValid(model, { kind: "region", regionCode: "HK" }),
    true,
  );
  assert.deepEqual(model.lines.map((line) => line.key).sort(), [
    "HK>JP",
    "SG>US",
  ]);
  assert.equal(
    model.lines.some((line) => line.from === "JP" && line.to === "SG"),
    false,
  );
  assert.equal(
    model.lines.some((line) => line.from === "JP" && line.to === "US"),
    false,
  );
  assert.equal(
    model.lines.find((line) => line.key === "HK>JP")?.members[0].forwardId,
    1,
  );
  assert.equal(
    model.lines.find((line) => line.key === "SG>US")?.members[0].forwardId,
    2,
  );
  assert.deepEqual(
    [...selectionMatchesForward(model, { kind: "line", from: "HK", to: "JP" })],
    [1],
  );
  assert.deepEqual(
    [...selectionMatchesForward(model, { kind: "region", regionCode: "SG" })],
    [2],
  );
  assert.deepEqual(
    [...selectionMatchesForward(model, { kind: "region", regionCode: "HK" })],
    [1],
  );
  assert.deepEqual(
    model.servers
      .filter((server) =>
        selectionMatchesServer(
          model,
          { kind: "line", from: "HK", to: "JP" },
          server.id,
        ),
      )
      .map((server) => server.id),
    [120],
  );
});

test("managed region count includes offline servers and excludes external-only regions", () => {
  const servers: GlobeServerInput[] = [
    { id: 1, name: "HK-01", status: 1, countryCode: "HK" },
    { id: 2, name: "JP-01", status: 0, countryCode: "JP" },
  ];
  const model = buildGlobeModel({
    servers,
    segments: [
      segment("jp-to-us-external", 1, 2, null, {
        targetManaged: false,
        targetCountryCode: "US",
        targetHost: "198.51.100.33",
        targetIP: "198.51.100.33",
        targetPort: 40001,
        externalNodeId: "ext:198.51.100.33",
      }),
    ],
    results: { "jp-to-us-external": { status: "ok", latencyMs: 57 } },
  });

  assert.equal(model.servers.length, 2);
  assert.equal(model.externalNodes.length, 1);
  assert.deepEqual(model.regions.map((region) => region.regionCode).sort(), [
    "HK",
    "JP",
  ]);
  const jp = model.regions.find((region) => region.regionCode === "JP");

  assert.ok(jp);
  assert.equal(jp.offlineCount, 1);
  assert.equal(jp.hasOffline, true);
  assert.deepEqual(
    model.lines.map((line) => line.key),
    ["JP>US"],
  );
  assert.equal(model.externalNodes[0].regionCode, "US");
  assert.equal(
    model.regions.some((region) => region.regionCode === "US"),
    false,
  );
});

test("mixed managed and external targets aggregate into one line with target details", () => {
  const servers: GlobeServerInput[] = [
    { id: 3, name: "JP-01", status: 1, countryCode: "JP" },
    { id: 4, name: "US-01", status: 1, countryCode: "US" },
  ];
  const managed = segment("jp-to-us-managed", 1, 3, 4, {
    targetIP: "203.0.113.9",
    targetPort: 443,
  });
  const external = segment("jp-to-us-external", 2, 3, null, {
    targetManaged: false,
    targetCountryCode: "US",
    targetHost: "198.51.100.33",
    targetIP: "198.51.100.33",
    targetPort: 40001,
    externalNodeId: "ext:198.51.100.33",
  });
  const model = buildGlobeModel({
    servers,
    segments: [managed, external],
    results: {
      "jp-to-us-managed": { status: "ok", latencyMs: 31 },
      "jp-to-us-external": { status: "ok", latencyMs: 57 },
    },
  });

  assert.deepEqual(model.regions.map((region) => region.regionCode).sort(), [
    "JP",
    "US",
  ]);
  assert.equal(model.externalNodes.length, 1);
  assert.deepEqual(
    model.lines.map((line) => line.key),
    ["JP>US"],
  );
  const line = model.lines[0];

  assert.equal(line.members.length, 2);
  const managedMember = line.members.find(
    (member) => member.segmentId === "jp-to-us-managed",
  );
  const externalMember = line.members.find(
    (member) => member.segmentId === "jp-to-us-external",
  );

  assert.ok(managedMember && externalMember);
  assert.equal(managedMember.targetManaged, true);
  assert.equal(managedMember.targetServerId, 4);
  assert.equal(managedMember.targetIP, "203.0.113.9");
  assert.equal(managedMember.targetPort, 443);
  assert.equal(managedMember.latencyMs, 31);
  assert.equal(externalMember.targetManaged, false);
  assert.equal(externalMember.targetServerId, null);
  assert.equal(externalMember.targetExternalNodeId, "ext:198.51.100.33");
  assert.equal(externalMember.targetIP, "198.51.100.33");
  assert.equal(externalMember.targetPort, 40001);
  assert.equal(externalMember.latencyMs, 57);
  const summary = globeLineSummary(line);

  assert.equal(summary.memberCount, 2);
  assert.equal(summary.independentCount, 2);
});

test("external target lines reuse aggregation and never average independent results", () => {
  const externalServers: GlobeServerInput[] = [
    { id: 1, name: "HK-01", status: 1, countryCode: "HK" },
    { id: 2, name: "HK-02", status: 1, countryCode: "HK" },
  ];
  const sharedSource = [
    probeSegment("external-shared-a", 1, 1, 0, {
      targetIp: "198.51.100.12",
      targetPort: 20001,
    }),
    probeSegment("external-shared-b", 2, 1, 0, {
      targetIp: "198.51.100.12",
      targetPort: 20001,
    }),
  ].map((item) => ({
    ...item,
    target: {
      ...item.target,
      nodeId: null,
      countryCode: "JP",
      externalNodeId: "ext:198.51.100.12",
    },
  }));
  const sharedModel = buildGlobeModel({
    servers: externalServers,
    segments: sharedSource,
    results: {
      "external-shared-a": { status: "ok", latencyMs: 42 },
      "external-shared-b": { status: "ok", latencyMs: 42 },
    },
  });
  const sharedLine = sharedModel.lines.find((line) => line.key === "HK>JP");

  assert.ok(sharedLine);
  const sharedSummary = globeLineSummary(sharedLine);

  assert.equal(sharedSummary.independentCount, 1);
  assert.equal(sharedSummary.memberCount, 2);
  assert.equal(formatGlobeLineSummary(sharedSummary), "42 ms");

  const independentSegments = [
    probeSegment("external-a", 11, 1, 0, {
      targetIp: "198.51.100.12",
      targetPort: 20001,
    }),
    probeSegment("external-b", 12, 2, 0, {
      targetIp: "198.51.100.12",
      targetPort: 20002,
    }),
  ].map((item) => ({
    ...item,
    target: {
      ...item.target,
      nodeId: null,
      countryCode: "JP",
      externalNodeId:
        item.target.port === 20001
          ? "ext:198.51.100.12@20001"
          : "ext:198.51.100.12@20002",
    },
  }));
  const independentModel = buildGlobeModel({
    servers: externalServers,
    segments: independentSegments,
    results: {
      "external-a": { status: "ok", latencyMs: 42 },
      "external-b": { status: "ok", latencyMs: 60 },
    },
  });
  const independentLine = independentModel.lines.find(
    (line) => line.key === "HK>JP",
  );

  assert.ok(independentLine);
  const summary = globeLineSummary(independentLine);

  assert.equal(summary.independentCount, 2);
  assert.equal(formatGlobeLineSummary(summary), "2 条线路");
  assert.equal(
    formatGlobeLineSummary(
      globeLineSummary(independentLine, { kind: "server", serverId: 1 }),
    ),
    "42 ms",
  );
  assert.equal(
    formatGlobeLineSummary(
      globeLineSummary(independentLine, { kind: "server", serverId: 2 }),
    ),
    "60 ms",
  );
});

test("unlocated external targets stay in data without drawing geographic lines", () => {
  const servers: GlobeServerInput[] = [
    { id: 1, name: "HK-01", status: 1, countryCode: "HK" },
  ];
  const segments: GlobeSegmentInput[] = [
    segment("private-target", 1, 1, null, {
      targetManaged: false,
      targetCountryCode: undefined,
      targetCountrySource: "private",
      targetHost: "10.0.0.8",
      targetIP: "10.0.0.8",
      targetPort: 443,
      externalNodeId: "ext:10.0.0.8",
    }),
    segment("unresolved-target", 2, 1, null, {
      targetManaged: false,
      targetCountrySource: "unknown",
      targetHost: "missing.example",
      targetIP: "",
      targetPort: 22002,
      externalNodeId: "ext:missing.example",
      linkState: "unresolved",
    }),
  ];
  const model = buildGlobeModel({ servers, segments });

  assert.equal(model.segments.length, 2);
  assert.deepEqual(model.externalNodes.map((node) => node.id).sort(), [
    "ext:10.0.0.8",
    "ext:missing.example",
  ]);
  assert.equal(model.unlocatedExternalNodes.length, 2);
  assert.equal(
    model.segments.every((item) => item.targetRegion === null),
    true,
  );
  assert.equal(model.lines.length, 0);
  assert.deepEqual(
    [...selectionMatchesForward(model, { kind: "unlocated" })].sort(),
    [1, 2],
  );
});

test("external node details enrich only visible segment references", () => {
  const model = buildGlobeModel({
    servers: [{ id: 1, name: "HK-01", status: 1, countryCode: "HK" }],
    segments: [
      segment("visible-external", 1, 1, null, {
        targetManaged: false,
        targetHost: "relay.example",
        targetIP: "198.51.100.12",
        targetPort: 22001,
        externalNodeId: "ext:relay.example@198.51.100.12",
      }),
    ],
    externalNodes: [
      {
        id: "ext:relay.example@198.51.100.12",
        host: "relay.example",
        ip: "198.51.100.12",
        ports: [22001, 22002],
        countryCode: "JP",
        countrySource: "auto",
      },
      {
        id: "ext:hidden.example",
        host: "hidden.example",
        ip: "198.51.100.99",
        ports: [443],
        countryCode: "US",
        countrySource: "auto",
      },
    ],
  });

  assert.equal(model.externalNodes.length, 1);
  assert.equal(model.externalNodes[0].host, "relay.example");
  assert.deepEqual(model.externalNodes[0].ports, [22001, 22002]);
  assert.equal(model.externalNodes[0].regionCode, "JP");
  assert.equal(model.unlocatedExternalNodes.length, 0);
});

test("unlocated count and selection validity include external nodes", () => {
  const model = buildGlobeModel({
    servers: [{ id: 1, name: "HK-01", status: 1, countryCode: "HK" }],
    segments: [
      segment("private-external", 1, 1, null, {
        targetManaged: false,
        targetCountrySource: "private",
        targetHost: "10.0.0.8",
        targetIP: "10.0.0.8",
        targetPort: 443,
        externalNodeId: "ext:10.0.0.8",
      }),
    ],
  });

  assert.equal(model.unlocatedServers.length, 0);
  assert.equal(model.unlocatedExternalNodes.length, 1);
  assert.equal(unlocatedNodeCount(model), 1);
  assert.equal(isGlobeSelectionValid(model, { kind: "unlocated" }), true);
  assert.equal(
    isGlobeSelectionValid(model, { kind: "region", regionCode: "US" }),
    false,
  );
  assert.deepEqual(
    [...selectionMatchesForward(model, { kind: "unlocated" })],
    [1],
  );
});

test("external landing dots aggregate by region across cross-region lines only", () => {
  const servers: GlobeServerInput[] = [
    { id: 1, name: "HK-01", status: 1, countryCode: "HK" },
    { id: 2, name: "US-01", status: 1, countryCode: "US" },
  ];
  const segments: GlobeSegmentInput[] = [
    segment("ext-jp-a", 1, 1, null, {
      targetManaged: false,
      targetCountryCode: "JP",
      targetHost: "198.51.100.12",
      targetIP: "198.51.100.12",
      targetPort: 20001,
      externalNodeId: "ext:198.51.100.12",
    }),
    segment("ext-jp-b", 2, 1, null, {
      targetManaged: false,
      targetCountryCode: "JP",
      targetHost: "198.51.100.13",
      targetIP: "198.51.100.13",
      targetPort: 20002,
      externalNodeId: "ext:198.51.100.13",
    }),
    segment("managed-us", 3, 1, 2, {
      targetIP: "203.0.113.9",
      targetPort: 443,
    }),
    segment("ext-us", 4, 1, null, {
      targetManaged: false,
      targetCountryCode: "US",
      targetHost: "198.51.100.33",
      targetIP: "198.51.100.33",
      targetPort: 40001,
      externalNodeId: "ext:198.51.100.33",
    }),
    segment("same-region-ext", 5, 1, null, {
      targetManaged: false,
      targetCountryCode: "HK",
      targetHost: "198.51.100.50",
      targetIP: "198.51.100.50",
      targetPort: 8080,
      externalNodeId: "ext:198.51.100.50",
    }),
  ];
  const model = buildGlobeModel({ servers, segments });

  assert.deepEqual(
    model.regions.map((region) => region.regionCode),
    ["HK", "US"],
  );
  assert.deepEqual(model.externalLandingRegions, ["JP", "US"]);
  assert.equal(
    model.lines.filter((line) => line.key === "HK>JP")[0]?.members.length,
    2,
  );

  const managedOnly = buildGlobeModel({
    servers,
    segments: [segment("managed-only", 1, 1, 2)],
  });

  assert.deepEqual(managedOnly.externalLandingRegions, []);

  const unlocated = buildGlobeModel({
    servers: [servers[0]],
    segments: [
      segment("unlocated-ext", 1, 1, null, {
        targetManaged: false,
        targetCountrySource: "private",
        targetHost: "10.0.0.8",
        targetIP: "10.0.0.8",
        targetPort: 443,
        externalNodeId: "ext:10.0.0.8",
      }),
    ],
  });

  assert.deepEqual(unlocated.externalLandingRegions, []);
});

test("whole-region filters aggregate managed and external members and keep line parent context", () => {
  const servers: GlobeServerInput[] = [
    { id: 1, name: "HK-01", status: 1, countryCode: "HK" },
    { id: 2, name: "HK-02", status: 1, countryCode: "HK" },
    { id: 3, name: "US-01", status: 1, countryCode: "US" },
  ];
  const segments: GlobeSegmentInput[] = [
    segment("hk-us-managed", 101, 1, 3, {
      targetIP: "203.0.113.9",
      targetPort: 22001,
    }),
    segment("hk-us-external", 102, 2, null, {
      targetManaged: false,
      targetCountryCode: "US",
      targetHost: "198.51.100.20",
      targetIP: "198.51.100.20",
      targetPort: 443,
      externalNodeId: "ext:198.51.100.20",
    }),
    segment("us-hk", 103, 3, 1, {
      targetIP: "192.0.2.1",
      targetPort: 22002,
    }),
  ];
  const results = {
    "hk-us-managed": { status: "ok", latencyMs: 82 },
    "hk-us-external": { status: "timeout", latencyMs: null },
    "us-hk": { status: "ok", latencyMs: 61 },
  };
  const model = buildGlobeModel({ servers, segments, results });
  const line = model.lines.find((item) => item.key === "HK>US");

  assert.ok(line);
  const usRegion = {
    kind: "region" as const,
    regionCode: "US",
  };
  const regionAll = globeLineSummary(line, usRegion);

  assert.equal(regionAll.memberCount, 2);
  assert.equal(regionAll.independentCount, 2);
  assert.equal(regionAll.status, "multiple");

  const usWithLegacyMarker = globeLineSummary(line, {
    kind: "region",
    regionCode: "US",
    marker: "managed",
  });

  assert.equal(usWithLegacyMarker.memberCount, 2);
  assert.equal(usWithLegacyMarker.independentCount, 2);

  const hkRegion = globeLineSummary(line, {
    kind: "region",
    regionCode: "HK",
  });

  assert.equal(hkRegion.memberCount, 2);
  assert.equal(hkRegion.independentCount, 2);

  const nested = {
    kind: "line" as const,
    from: "HK",
    to: "US",
    parent: usRegion,
  };

  assert.equal(globeLineSummary(line, nested).memberCount, 2);
  assert.deepEqual(
    globeLineVisibleMembers(line.members, nested).map(
      (member) => member.segmentId,
    ),
    ["hk-us-managed", "hk-us-external"],
  );
  assert.deepEqual(selectionParent(nested), usRegion);
  assert.equal(selectionParent({ kind: "line", from: "HK", to: "US" }), null);
  assert.deepEqual(
    [...selectionMatchesForward(model, nested)].sort(),
    [101, 102],
  );
  assert.deepEqual(
    [
      ...selectionMatchesForward(model, {
        kind: "region",
        regionCode: "US",
      }),
    ].sort(),
    [101, 102, 103],
  );
});

test("#29 shared probe keeps one result while independent equal values keep count", () => {
  const shared = [
    probeSegment("shared-a", 1, 1, 3, { targetPort: 22001 }),
    probeSegment("shared-b", 2, 1, 3, { targetPort: 22001 }),
  ];
  const sharedModel = buildGlobeModel({
    servers,
    segments: shared,
    results: {
      "shared-a": { status: "ok", latencyMs: 42 },
      "shared-b": { status: "ok", latencyMs: 42 },
    },
  });
  const sharedLine = sharedModel.lines.find((item) => item.key === "HK>JP");

  assert.ok(sharedLine);
  const sharedSummary = globeLineSummary(sharedLine);

  assert.equal(sharedSummary.independentCount, 1);
  assert.equal(sharedSummary.memberCount, 2);
  assert.equal(sharedSummary.groups[0].members.length, 2);
  assert.equal(formatGlobeLineSummary(sharedSummary), "42 ms");

  const independentModel = buildGlobeModel({
    servers,
    segments: [
      probeSegment("shared-a", 1, 1, 3, { targetPort: 22001 }),
      probeSegment("external-b", 2, 2, 3, { targetPort: 22002 }),
    ],
    results: {
      "shared-a": { status: "ok", latencyMs: 42 },
      "external-b": { status: "ok", latencyMs: 42 },
    },
  });
  const independentLine = independentModel.lines.find(
    (item) => item.key === "HK>JP",
  );

  assert.ok(independentLine);
  const independentSummary = globeLineSummary(independentLine);

  assert.equal(independentSummary.independentCount, 2);
  assert.deepEqual(
    independentSummary.groups.map((group) => group.latencyMs),
    [42, 42],
  );
  assert.equal(formatGlobeLineSummary(independentSummary), "2 条线路");
});

test("#30 line selection with parent is invalid when no member intersects the parent", () => {
  const baseSegments = (includeExternal: boolean) => [
    segment("hk-us-managed", 1, 1, 4, {
      targetCountryCode: "US",
      targetIP: "203.0.113.9",
      targetPort: 22001,
    }),
    ...(includeExternal
      ? [
          segment("hk-us-external", 2, 2, 4, {
            targetManaged: false,
            targetCountryCode: "US",
            targetHost: "198.51.100.20",
            targetIP: "198.51.100.20",
            targetPort: 443,
            externalNodeId: "ext:198.51.100.20",
          }),
        ]
      : []),
    // Keeps the line HK>US alive, the US external region present and the
    // saved parent server/region individually valid after member removal.
    segment("jp-us-external", 3, 3, 4, {
      targetManaged: false,
      targetCountryCode: "US",
      targetHost: "198.51.100.21",
      targetIP: "198.51.100.21",
      targetPort: 443,
      externalNodeId: "ext:198.51.100.21",
    }),
    segment("hk-jp-managed", 4, 1, 3, {
      targetCountryCode: "JP",
      targetIP: "198.51.100.8",
      targetPort: 22002,
    }),
    segment("hk-us-server-2", 5, 2, 4, {
      targetCountryCode: "US",
      targetIP: "203.0.113.9",
      targetPort: 22003,
    }),
  ];
  const beforeSegments = baseSegments(true);
  const before = buildGlobeModel({ servers, segments: beforeSegments });
  const usRegion = { kind: "region" as const, regionCode: "US" };
  const regionLineSelection = {
    kind: "line" as const,
    from: "HK",
    to: "US",
    parent: usRegion,
  };

  assert.equal(isGlobeSelectionValid(before, regionLineSelection), true);
  assert.deepEqual(
    [...selectionMatchesForward(before, regionLineSelection)].sort(),
    [1, 2, 5],
  );

  // Removing the external member still leaves managed HK>US members that
  // match the whole-region US parent.
  const regionAfter = buildGlobeModel({
    servers,
    segments: beforeSegments.filter(
      (seg) => seg.id !== "hk-us-external" && seg.id !== "hk-us-server-2",
    ),
  });

  assert.equal(isGlobeSelectionValid(regionAfter, usRegion), true);
  assert.equal(isGlobeSelectionValid(regionAfter, regionLineSelection), true);
  assert.deepEqual(
    [...selectionMatchesForward(regionAfter, regionLineSelection)].sort(),
    [1],
  );

  const serverParent = { kind: "server" as const, serverId: 2 };
  const serverLineSelection = {
    kind: "line" as const,
    from: "HK",
    to: "US",
    parent: serverParent,
  };

  assert.equal(isGlobeSelectionValid(before, serverLineSelection), true);
  assert.ok(
    [...selectionMatchesForward(before, serverLineSelection)].includes(5),
  );
  const serverAfter = buildGlobeModel({
    servers,
    segments: beforeSegments.filter(
      (seg) => seg.id !== "hk-us-external" && seg.id !== "hk-us-server-2",
    ),
  });

  assert.ok(
    serverAfter.lines.some((line) => line.key === "HK>US"),
    "line HK>US itself must remain",
  );
  assert.equal(
    isGlobeSelectionValid(serverAfter, serverParent),
    true,
    "parent selection alone must remain valid",
  );
  assert.equal(isGlobeSelectionValid(serverAfter, serverLineSelection), false);
  assert.deepEqual(
    [...selectionMatchesForward(serverAfter, serverLineSelection)],
    [],
  );
});

test("member result reason follows the effective state over a stale server message", () => {
  assert.equal(
    globeMemberResultReason({
      paused: true,
      offline: false,
      status: "timeout",
      message: "连接超时",
    }),
    "规则已暂停",
  );
  assert.equal(
    globeMemberResultReason({
      paused: false,
      offline: true,
      status: "ok",
      message: "上次探测成功",
    }),
    "入口或目标离线",
  );
  assert.equal(
    globeMemberResultReason({
      paused: false,
      offline: false,
      status: "expired",
      message: "连接超时",
    }),
    "检测结果已过期",
  );
  assert.equal(
    globeMemberResultReason({
      paused: false,
      offline: false,
      status: "untested",
      message: "连接超时",
    }),
    "暂无有效结果",
  );
  assert.equal(
    globeMemberResultReason({
      paused: false,
      offline: false,
      status: "timeout",
      message: "连接超时",
    }),
    "连接超时",
  );
});

test("S1 out-of-projection regions stay unlocated with details and no lines", () => {
  const model = buildGlobeModel({
    servers: [
      { id: 1, name: "AQ-01", status: 1, countryCode: "AQ" },
      { id: 2, name: "HK-01", status: 1, countryCode: "HK" },
    ],
    externalNodes: [
      {
        id: "ext:aq.example@203.0.113.50",
        host: "aq.example",
        ip: "203.0.113.50",
        ports: [443],
        countryCode: "AQ",
      },
      {
        id: "ext:hk.example@203.0.113.51",
        host: "hk.example",
        ip: "203.0.113.51",
        ports: [443],
        countryCode: "HK",
      },
    ],
    segments: [
      {
        id: "aq-hk",
        forwardId: 1,
        forwardName: "AQ to HK",
        entry: { nodeId: 1 },
        target: {
          nodeId: 2,
          countryCode: "HK",
          ip: "203.0.113.51",
          host: "hk.example",
          port: 443,
          externalNodeId: "ext:hk.example@203.0.113.51",
        },
      },
      {
        id: "hk-aq",
        forwardId: 2,
        forwardName: "HK to AQ",
        entry: { nodeId: 2 },
        target: {
          nodeId: null,
          countryCode: "AQ",
          ip: "203.0.113.50",
          host: "aq.example",
          port: 443,
          externalNodeId: "ext:aq.example@203.0.113.50",
        },
      },
    ],
  });

  assert.equal(
    model.regions.some((region) => region.regionCode === "AQ"),
    false,
  );
  assert.equal(
    model.externalRegions.some((region) => region.regionCode === "AQ"),
    false,
  );
  assert.deepEqual(
    model.unlocatedServers.map((server) => server.name),
    ["AQ-01"],
  );
  assert.deepEqual(
    model.unlocatedExternalNodes.map((node) => node.id),
    ["ext:aq.example@203.0.113.50"],
  );
  assert.equal(unlocatedNodeCount(model), 2);
  assert.equal(
    model.lines.some((line) => line.from === "AQ" || line.to === "AQ"),
    false,
  );
  assert.equal(
    model.segments.find((segment) => segment.segmentId === "hk-aq")
      ?.targetRegion,
    null,
  );
  assert.deepEqual(
    [...selectionMatchesForward(model, { kind: "unlocated" })].sort(),
    [1, 2],
  );
  assert.deepEqual(
    model.servers
      .filter((server) =>
        selectionMatchesServer(model, { kind: "unlocated" }, server.id),
      )
      .map((server) => server.name),
    ["AQ-01"],
  );
});

test("S2 line selector keeps a related parent filter and opens unrelated lines", () => {
  const model = buildGlobeModel({
    servers,
    segments: [
      segment("s101", 101, 1, 3),
      segment("s102", 102, 2, 3),
      segment("s103", 103, 3, 4),
      segment("s109", 104, 1, 2),
    ],
  });
  const hkToJp = model.lines.find((line) => line.key === "HK>JP");
  const jpToUs = model.lines.find((line) => line.key === "JP>US");
  const hkRegion = { kind: "region" as const, regionCode: "HK" };

  assert.ok(hkToJp && jpToUs);

  const related = lineSelectionForFilter(hkToJp, hkRegion);

  assert.deepEqual(related, {
    kind: "line",
    from: "HK",
    to: "JP",
    parent: hkRegion,
  });
  assert.deepEqual(globeLineSummary(hkToJp, related).memberCount, 2);

  const unrelated = lineSelectionForFilter(jpToUs, hkRegion);

  assert.deepEqual(unrelated, { kind: "line", from: "JP", to: "US" });
  assert.equal(isGlobeSelectionValid(model, unrelated), true);

  const lineWithParent = lineSelectionForFilter(hkToJp, hkRegion);
  const relatedFromLine = lineSelectionForFilter(
    model.lines.find((line) => line.key === "HK>HK")!,
    lineWithParent,
  );

  assert.deepEqual(relatedFromLine, {
    kind: "line",
    from: "HK",
    to: "HK",
    parent: hkRegion,
  });
});

test("S2 selector rule count uses unique forward rules", () => {
  const model = buildGlobeModel({
    servers,
    segments: [
      segment("a1", 101, 1, 3),
      segment("a2", 101, 2, 3),
      segment("a3", 102, 1, 3),
    ],
  });
  const line = model.lines.find((item) => item.key === "HK>JP");

  assert.ok(line);
  assert.equal(line.members.length, 3);
  assert.equal(globeLineRuleCount(line), 2);
});
