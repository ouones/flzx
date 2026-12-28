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
  selectionMatchesForward,
  selectionMatchesServer,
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
