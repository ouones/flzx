import type { GlobeSegmentInput, GlobeServerInput } from "../globe/model.ts";

import assert from "node:assert/strict";
import test from "node:test";

import {
  buildGlobeModel,
  globeRegionViews,
  isGlobeSelectionValid,
  locatableRegionCount,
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

test("region details list both managed servers and external nodes together", () => {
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

  const both = regionDetailNodes(model, "US");

  assert.equal(both.name, "美国");
  assert.deepEqual(
    both.servers.map((server) => server.name),
    ["US-01"],
  );
  assert.equal(both.externalNodes.length, 1);
  assert.equal(both.externalNodes[0].host, "us.example");
  assert.equal(both.externalNodes[0].ip, "198.51.100.20");

  const externalOnly = regionDetailNodes(model, "JP");

  assert.equal(externalOnly.servers.length, 0);
  assert.equal(externalOnly.externalNodes.length, 0);
});

test("external nodes dedupe by IP while keeping ports on one node per IP", () => {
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

  assert.equal(model.externalNodes.length, 2);
  assert.equal(model.externalRegions[0].hostCount, 2);
  assert.deepEqual(model.externalNodes.map((node) => node.id).sort(), [
    "ext:relay.example@198.51.100.10",
    "ext:relay.example@198.51.100.11",
  ]);
  assert.deepEqual(
    model.externalNodes.map((node) => node.regionCode),
    ["JP", "JP"],
  );
  assert.equal(model.externalRegions[0].nodeCount, 2);
  assert.deepEqual(
    model.externalNodes.map((node) => [node.ip, node.ports]),
    [
      ["198.51.100.10", [20001, 20003]],
      ["198.51.100.11", [20002]],
    ],
  );
  assert.equal(uniqueExternalHostCount(model.externalNodes), 2);
});

test("region summary counts union locatable regions and deduped external IPs", () => {
  const model = buildGlobeModel({
    servers: [
      { id: 1, name: "HK-01", status: 1, countryCode: "HK" },
      { id: 2, name: "HK-02", status: 1, countryCode: "HK" },
      { id: 3, name: "SG-01", status: 1, countryCode: "SG" },
    ],
    segments: [
      ...["198.51.100.1", "198.51.100.2", "198.51.100.3"].map((ip, index) =>
        segment(`hk-ext-${index}`, 10 + index, 1, {
          countryCode: "HK",
          host: ip,
          ip,
          port: 443,
          externalNodeId: `ext:${ip}`,
        }),
      ),
      ...["198.51.100.11", "198.51.100.12"].map((ip, index) =>
        segment(`sg-ext-${index}`, 20 + index, 3, {
          countryCode: "SG",
          host: ip,
          ip,
          port: 443,
          externalNodeId: `ext:${ip}`,
        }),
      ),
      ...[
        "198.51.100.21",
        "198.51.100.22",
        "198.51.100.23",
        "198.51.100.24",
      ].map((ip, index) =>
        segment(`jp-ext-${index}`, 30 + index, 1, {
          countryCode: "JP",
          host: ip,
          ip,
          port: 443,
          externalNodeId: `ext:${ip}`,
        }),
      ),
      segment("us-ext-0", 40, 3, {
        countryCode: "US",
        host: "198.51.100.31",
        ip: "198.51.100.31",
        port: 443,
        externalNodeId: "ext:198.51.100.31",
      }),
    ],
  });

  assert.equal(model.servers.length, 3);
  assert.equal(locatableRegionCount(model), 4);
  assert.equal(globeRegionViews(model).length, 4);
  assert.equal(uniqueExternalHostCount(model.externalNodes), 10);
  const viewByCode = new Map(
    globeRegionViews(model).map((view) => [view.regionCode, view]),
  );

  assert.equal(viewByCode.get("HK")?.type, "managed");
  assert.equal(viewByCode.get("HK")?.nodeCount, 5);
  assert.equal(viewByCode.get("SG")?.type, "managed");
  assert.equal(viewByCode.get("SG")?.nodeCount, 3);
  assert.equal(viewByCode.get("JP")?.type, "external");
  assert.equal(viewByCode.get("JP")?.nodeCount, 4);
  assert.equal(viewByCode.get("US")?.type, "external");
  assert.equal(viewByCode.get("US")?.nodeCount, 1);
});

test("Singapore shows one managed region view with 3 servers and 5 external IPs", () => {
  const model = buildGlobeModel({
    servers: [
      { id: 1, name: "SG-01", status: 1, countryCode: "SG" },
      { id: 2, name: "SG-02", status: 0, countryCode: "SG" },
      { id: 3, name: "SG-03", status: 1, countryCode: "SG" },
    ],
    segments: [
      segment("sg-managed", 1, 1, { nodeId: 2, ip: "198.51.100.1", port: 443 }),
      ...[
        "198.51.100.11",
        "198.51.100.12",
        "198.51.100.13",
        "198.51.100.14",
        "198.51.100.15",
      ].map((ip, index) =>
        segment(`sg-ext-${index}`, 10 + index, 1, {
          countryCode: "SG",
          host: ip,
          ip,
          port: 443,
          externalNodeId: `ext:${ip}`,
        }),
      ),
    ],
  });
  const views = globeRegionViews(model).filter(
    (view) => view.regionCode === "SG",
  );

  assert.equal(views.length, 1);
  const sg = views[0];

  assert.equal(sg.type, "managed");
  assert.equal(sg.serverCount, 3);
  assert.equal(sg.onlineCount, 2);
  assert.equal(sg.offlineCount, 1);
  assert.equal(sg.externalCount, 5);
  assert.equal(sg.nodeCount, 8);
  assert.equal(globeRegionViews(model).length, 1);
  const details = regionDetailNodes(model, "SG");

  assert.equal(details.servers.length, 3);
  assert.equal(details.externalNodes.length, 5);
});

test("external node refs with multiple ports count once and disappear after the last ref", () => {
  const makeModel = (segments: GlobeSegmentInput[]) =>
    buildGlobeModel({
      servers: [
        { id: 1, name: "HK-01", status: 1, countryCode: "HK" },
        { id: 2, name: "SG-01", status: 1, countryCode: "SG" },
      ],
      segments,
    });
  const twoPorts = makeModel([
    segment("a", 1, 1, {
      countryCode: "SG",
      host: "sg.example",
      ip: "198.51.100.20",
      port: 80,
      externalNodeId: "ext:sg.example@198.51.100.20",
    }),
    segment("b", 2, 1, {
      countryCode: "SG",
      host: "sg.example",
      ip: "198.51.100.20",
      port: 443,
      externalNodeId: "ext:sg.example@198.51.100.20",
    }),
  ]);

  assert.equal(twoPorts.externalNodes.length, 1);
  assert.deepEqual(twoPorts.externalNodes[0].ports, [80, 443]);
  assert.equal(twoPorts.externalRegions[0].hostCount, 1);
  assert.equal(
    twoPorts.regions.find((r) => r.regionCode === "SG")?.nodeCount,
    2,
  );
  assert.equal(uniqueExternalHostCount(twoPorts.externalNodes), 1);

  const lastRemoved = makeModel([]);

  assert.equal(lastRemoved.externalNodes.length, 0);
  assert.equal(lastRemoved.externalRegions.length, 0);
  assert.equal(
    isGlobeSelectionValid(lastRemoved, { kind: "region", regionCode: "SG" }),
    true,
    "managed SG region remains selectable",
  );
  assert.equal(
    isGlobeSelectionValid(lastRemoved, { kind: "region", regionCode: "JP" }),
    false,
  );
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

test("same host with two IPs keeps two deduped external node entries with ports", () => {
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

  assert.equal(model.externalRegions[0].hostCount, 2);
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

test("region and unlocated detail counts dedupe external nodes by IP and keep ports", () => {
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
  const jpNodes = regionDetailNodes(model, "JP").externalNodes;

  assert.equal(
    model.regions.find((region) => region.regionCode === "JP")?.nodeCount,
    3,
    "1 managed server + 2 external IPs",
  );
  assert.equal(jpNodes.length, 2);
  assert.equal(externalHostCount(jpNodes), 2);
  const jpGroups = externalHostGroups(jpNodes);

  assert.equal(jpGroups.length, 1);
  assert.deepEqual(jpGroups[0].endpoints, [
    { ip: "198.51.100.10", ports: [20001] },
    { ip: "198.51.100.11", ports: [20002] },
  ]);
  assert.equal(model.unlocatedExternalNodes.length, 2);
  assert.equal(unlocatedNodeCount(model), 2);
  assert.equal(externalHostCount(model.unlocatedExternalNodes), 2);
  assert.equal(uniqueExternalHostCount(model.unlocatedExternalNodes), 2);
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
  };

  assert.equal(isGlobeSelectionValid(before, selection), true);

  const after = buildGlobeModel({ servers, segments: [] });

  assert.equal(after.externalNodes.length, 0);
  assert.equal(after.externalRegions.length, 0);
  assert.equal(isGlobeSelectionValid(after, selection), false);
});
