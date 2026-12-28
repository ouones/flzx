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
  selectionMatchesForward,
  selectionMatchesServer,
  selectionMatchesTunnelIds,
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
    targetManaged?: boolean;
  } = {},
): GlobeSegmentInput {
  return {
    id,
    forwardId,
    forwardName: `rule-${forwardId}`,
    tunnelId: 1,
    tunnelName: "tunnel",
    paused: options.paused ?? false,
    linkState: "terminal",
    entry: {
      id: `entry-${id}`,
      nodeId: sourceNodeId,
      countryCode: undefined,
    },
    target: {
      nodeId: options.targetManaged === false ? null : targetNodeId,
      countryCode: options.targetCountryCode,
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

test("lines aggregate directed region pairs and exclude external targets", () => {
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
  assert.equal(external.targetRegion, null);
  assert.equal(
    model.lines.some((line) => line.from === "HK" && line.to === "US"),
    false,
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
