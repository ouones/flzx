import type { GlobeSegmentInput, GlobeServerInput } from "../globe/model.ts";

import assert from "node:assert/strict";
import test from "node:test";

import {
  buildGlobeModel,
  isGlobeSelectionValid,
  unlocatedNodeCount,
  uniqueExternalHostCount,
  uniqueExternalHosts,
} from "../globe/model.ts";

import {
  externalHostCount,
  externalHostGroups,
  externalHostSummaries,
  regionDetailNodes,
} from "./map-detail.ts";
import { formatMapRouteBadge } from "./map-status.ts";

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
    countrySource?: string;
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
      countrySource: target.countrySource,
      host: target.host,
      ip: target.ip,
      port: target.port,
      externalNodeId: target.externalNodeId,
    },
  };
}

test("region details filter managed servers and external nodes by marker type", () => {
  const model = buildGlobeModel({
    servers,
    segments: [
      segment("hk-us-managed", 1, 1, {
        nodeId: 2,
        ip: "203.0.113.9",
        port: 443,
      }),
      segment("hk-us-external", 2, 1, {
        countryCode: "US",
        host: "us.example",
        ip: "198.51.100.20",
        port: 443,
        externalNodeId: "ext:us.example@198.51.100.20",
      }),
    ],
  });

  const managed = regionDetailNodes(model, "US", "managed");

  assert.equal(managed.name, "美国");
  assert.deepEqual(
    managed.servers.map((server) => server.name),
    ["US-01"],
  );
  assert.equal(managed.externalNodes.length, 0);

  const external = regionDetailNodes(model, "US", "external");

  assert.equal(external.name, "美国");
  assert.equal(external.servers.length, 0);
  assert.equal(external.externalNodes.length, 1);
  assert.equal(external.externalNodes[0].host, "us.example");
  assert.equal(external.externalNodes[0].ip, "198.51.100.20");

  const both = regionDetailNodes(model, "US");

  assert.equal(both.servers.length, 1);
  assert.equal(both.externalNodes.length, 1);
});

test("external host summaries keep domain name and every resolved IP", () => {
  const model = buildGlobeModel({
    servers,
    segments: [
      segment("relay-1", 1, 1, {
        countryCode: "JP",
        host: "relay.example",
        ip: "198.51.100.10",
        port: 20001,
        externalNodeId: "ext:relay.example@198.51.100.10",
      }),
      segment("relay-2", 2, 1, {
        countryCode: "JP",
        host: "relay.example",
        ip: "198.51.100.11",
        port: 20002,
        externalNodeId: "ext:relay.example@198.51.100.11",
      }),
    ],
  });
  const summaries = externalHostSummaries(model.externalNodes);

  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].host, "relay.example");
  assert.deepEqual(summaries[0].ips, ["198.51.100.10", "198.51.100.11"]);
  assert.deepEqual(summaries[0].endpoints, [
    { ip: "198.51.100.10", ports: [20001] },
    { ip: "198.51.100.11", ports: [20002] },
  ]);

  const groups = externalHostGroups(model.externalNodes);

  assert.equal(groups.length, 1);
  assert.equal(groups[0].nodes.length, 2);
  assert.deepEqual(
    groups[0].endpoints.map((endpoint) => [endpoint.ip, endpoint.ports]),
    [
      ["198.51.100.10", [20001]],
      ["198.51.100.11", [20002]],
    ],
  );
});

test("P2 same host dedupes host count while preserving each IP and port pair", () => {
  const model = buildGlobeModel({
    servers,
    segments: [
      segment("relay-1", 1, 1, {
        countryCode: "JP",
        host: "relay.example",
        ip: "198.51.100.10",
        port: 20001,
        externalNodeId: "ext:relay.example@198.51.100.10",
      }),
      segment("relay-2", 2, 1, {
        countryCode: "JP",
        host: "relay.example",
        ip: "198.51.100.10",
        port: 20003,
        externalNodeId: "ext:relay.example@198.51.100.10",
      }),
      segment("relay-3", 3, 1, {
        countryCode: "JP",
        host: "relay.example",
        ip: "198.51.100.11",
        port: 20002,
        externalNodeId: "ext:relay.example@198.51.100.11",
      }),
    ],
  });
  const groups = externalHostGroups(model.externalNodes);

  assert.equal(model.externalRegions[0].hostCount, 1);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].endpoints, [
    { ip: "198.51.100.10", ports: [20001, 20003] },
    { ip: "198.51.100.11", ports: [20002] },
  ]);
});

test("aggregated route badge uses result/rule counts instead of line count", () => {
  const summary = {
    groups: [],
    independentCount: 2,
    memberCount: 31,
    status: "multiple",
    latencyMs: null,
  };

  const label = formatMapRouteBadge(summary);

  assert.match(label, /2 个结果/);
  assert.match(label, /31 条规则/);
  assert.equal(label.includes("条线路"), false);

  const single = {
    groups: [
      {
        probeKey: "probe",
        status: "ok",
        latencyMs: 42,
        paused: false,
        offline: false,
        members: [],
        segmentIds: [],
        forwardIds: [],
        serverIds: [],
      },
    ],
    independentCount: 1,
    memberCount: 1,
    status: "ok",
    latencyMs: 42,
  };

  assert.equal(formatMapRouteBadge(single), "42 ms");
});

test("P2-3 region and unlocated detail counts use deduped hosts while keeping IP and port branches", () => {
  const model = buildGlobeModel({
    servers: [
      ...servers,
      { id: 3, name: "JP-01", status: 1, countryCode: "JP" },
    ],
    segments: [
      segment("relay-1", 1, 1, {
        countryCode: "JP",
        host: "relay.example",
        ip: "198.51.100.10",
        port: 20001,
        externalNodeId: "ext:relay.example@198.51.100.10",
      }),
      segment("relay-2", 2, 1, {
        countryCode: "JP",
        host: "relay.example",
        ip: "198.51.100.11",
        port: 20002,
        externalNodeId: "ext:relay.example@198.51.100.11",
      }),
      segment("private-1", 3, 1, {
        countrySource: "private",
        host: "internal.example",
        ip: "10.0.0.8",
        port: 80,
        externalNodeId: "ext:internal.example@10.0.0.8",
      }),
      segment("private-2", 4, 1, {
        countrySource: "private",
        host: "internal.example",
        ip: "10.0.0.9",
        port: 443,
        externalNodeId: "ext:internal.example@10.0.0.9",
      }),
    ],
  });
  const jpNodes = regionDetailNodes(model, "JP", "external").externalNodes;

  assert.equal(
    model.regions.find((region) => region.regionCode === "JP")?.nodeCount,
    2,
  );
  assert.equal(jpNodes.length, 2);
  assert.equal(externalHostCount(jpNodes), 1);
  const jpGroups = externalHostGroups(jpNodes);

  assert.equal(jpGroups.length, 1);
  assert.deepEqual(jpGroups[0].endpoints, [
    { ip: "198.51.100.10", ports: [20001] },
    { ip: "198.51.100.11", ports: [20002] },
  ]);
  assert.equal(model.unlocatedExternalNodes.length, 2);
  assert.equal(unlocatedNodeCount(model), 1);
  assert.equal(externalHostCount(model.unlocatedExternalNodes), 1);
  assert.equal(uniqueExternalHostCount(model.unlocatedExternalNodes), 1);
  assert.equal(
    uniqueExternalHostCount(model.unlocatedExternalNodes),
    uniqueExternalHosts(model.unlocatedExternalNodes).length,
  );
  assert.deepEqual(
    externalHostGroups(model.unlocatedExternalNodes)[0].endpoints,
    [
      { ip: "10.0.0.8", ports: [80] },
      { ip: "10.0.0.9", ports: [443] },
    ],
  );
});

test("P2-3 removing the last external reference invalidates the external selection", () => {
  const before = buildGlobeModel({
    servers,
    segments: [
      segment("relay-1", 1, 1, {
        countryCode: "JP",
        host: "relay.example",
        ip: "198.51.100.10",
        port: 20001,
        externalNodeId: "ext:relay.example@198.51.100.10",
      }),
    ],
  });
  const selection = {
    kind: "region" as const,
    regionCode: "JP",
    marker: "external" as const,
  };

  assert.equal(isGlobeSelectionValid(before, selection), true);

  const after = buildGlobeModel({ servers, segments: [] });

  assert.equal(after.externalNodes.length, 0);
  assert.equal(after.externalRegions.length, 0);
  assert.equal(isGlobeSelectionValid(after, selection), false);
});
