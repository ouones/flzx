import type {
  NetworkSegmentApiItem,
  NetworkSnapshotApiData,
} from "../../api/types.ts";

import assert from "node:assert/strict";
import test from "node:test";

import {
  buildSegmentLatencyItems,
  segmentEntryLabel,
  segmentProbeKey,
  segmentTargetLabel,
  segmentsForForward,
} from "./segment-latency.ts";

function entry(
  id: string,
  forwardId: number,
  nodeId: number,
  nodeName: string,
  ip: string,
  port: number,
) {
  return {
    id,
    forwardId,
    nodeId,
    nodeName,
    ip,
    addresses: [ip],
    port,
    bindIp: "",
    wildcard: true,
    protocols: ["tcp", "udp"],
    tcpSupported: true,
  };
}

function segment(
  overrides: Partial<NetworkSegmentApiItem> &
    Pick<NetworkSegmentApiItem, "id" | "forwardId" | "entry" | "target">,
): NetworkSegmentApiItem {
  return {
    forwardName: overrides.forwardName ?? `rule-${overrides.forwardId}`,
    tunnelId: 1,
    tunnelName: "tunnel",
    strategy: "round",
    status: 1,
    paused: false,
    linkState: "terminal",
    resolvedCount: 1,
    protocols: ["tcp", "udp"],
    tcpSupported: true,
    ...overrides,
  };
}

function snapshot(
  segments: NetworkSegmentApiItem[],
  results: NetworkSnapshotApiData["results"] = {},
): NetworkSnapshotApiData {
  return {
    revision: "rev-latency",
    scope: "full",
    generatedAt: 1,
    nodes: [
      { id: 1, name: "HK-01", status: 1 },
      { id: 2, name: "HK-02", status: 1 },
      { id: 3, name: "JP-01", status: 0 },
    ],
    segments,
    links: [],
    results,
  };
}

test("segmentsForForward includes every entry, target branch and DNS address in snapshot order", () => {
  const firstEntry = entry("f1-n1-p3000", 1, 1, "HK-01", "192.0.2.1", 3000);
  const secondEntry = entry("f1-n2-p3001", 1, 2, "HK-02", "192.0.2.2", 3001);
  const segments = [
    segment({
      id: "seg-a",
      forwardId: 1,
      entry: firstEntry,
      target: {
        index: 0,
        count: 2,
        host: "198.51.100.8",
        raw: "198.51.100.8:80",
        ip: "198.51.100.8",
        port: 80,
        kind: "ip",
        nodeId: null,
      },
    }),
    segment({
      id: "seg-b",
      forwardId: 1,
      entry: secondEntry,
      target: {
        index: 0,
        count: 2,
        host: "198.51.100.8",
        raw: "198.51.100.8:80",
        ip: "198.51.100.8",
        port: 80,
        kind: "ip",
        nodeId: null,
      },
    }),
    segment({
      id: "seg-c",
      forwardId: 1,
      entry: firstEntry,
      resolvedCount: 2,
      target: {
        index: 1,
        count: 2,
        host: "relay.example",
        raw: "relay.example:443",
        ip: "203.0.113.9",
        port: 443,
        kind: "domain",
        nodeId: null,
        countryCode: "US",
        countrySource: "auto",
      },
    }),
    segment({
      id: "seg-d",
      forwardId: 2,
      entry: secondEntry,
      target: {
        index: 0,
        count: 1,
        host: "203.0.113.10",
        raw: "203.0.113.10:443",
        ip: "203.0.113.10",
        port: 443,
        kind: "ip",
        nodeId: null,
      },
    }),
  ];

  const items = segmentsForForward(snapshot(segments), 1);

  assert.deepEqual(
    items.map((item) => item.id),
    ["seg-a", "seg-b", "seg-c"],
  );
});

test("segment labels keep the original domain and each resolved address", () => {
  const item = segment({
    id: "seg-dns",
    forwardId: 3,
    entry: entry("f3-n1-p3000", 3, 1, "HK-01", "192.0.2.1", 3000),
    resolvedCount: 2,
    target: {
      index: 0,
      count: 1,
      host: "relay.example",
      raw: "relay.example:443",
      ip: "203.0.113.9",
      port: 443,
      kind: "domain",
      nodeId: null,
    },
  });

  assert.equal(segmentEntryLabel(item), "HK-01 192.0.2.1:3000");
  assert.equal(segmentTargetLabel(item), "relay.example:443");
});

test("buildSegmentLatencyItems reads results without dropping failures or inventing values", () => {
  const okEntry = entry("f4-n1-p3000", 4, 1, "HK-01", "192.0.2.1", 3000);
  const sharedTarget = {
    index: 0,
    count: 1,
    host: "198.51.100.8",
    raw: "198.51.100.8:22001",
    ip: "198.51.100.8",
    port: 22001,
    kind: "ip" as const,
    nodeId: null,
  };
  const ok = segment({
    id: "seg-ok",
    forwardId: 4,
    forwardName: "HK to JP",
    entry: okEntry,
    target: sharedTarget,
  });
  const failed = segment({
    id: "seg-failed",
    forwardId: 4,
    forwardName: "HK to JP",
    entry: okEntry,
    target: {
      ...sharedTarget,
      index: 1,
      count: 2,
      host: "203.0.113.9",
      raw: "203.0.113.9:443",
      ip: "203.0.113.9",
      port: 443,
    },
  });
  const offline = segment({
    id: "seg-offline",
    forwardId: 4,
    forwardName: "HK to JP",
    entry: entry("f4-n3-p3002", 4, 3, "JP-01", "198.51.100.8", 3002),
    target: sharedTarget,
  });
  const items = buildSegmentLatencyItems(
    snapshot([ok, failed, offline], {
      "seg-ok": { status: "ok", latencyMs: 42 },
      "seg-failed": { status: "failed", latencyMs: 12, message: "连接被拒绝" },
      "seg-offline": { status: "ok", latencyMs: 8 },
    }),
    4,
  );

  assert.equal(items.length, 3);
  assert.equal(items[0].display.status, "ok");
  assert.equal(items[0].display.label, "42 ms");
  assert.equal(items[0].targetLabel, "198.51.100.8:22001");
  assert.equal(items[1].display.status, "failed");
  assert.equal(items[1].display.label, "检测失败");
  assert.equal(items[1].display.latencyText, "检测失败");
  assert.equal(items[2].display.status, "offline");
  assert.equal(items[2].display.label, "离线");
  assert.equal(items[2].display.offline, true);
});

test("buildSegmentLatencyItems reports untested when no health result exists yet", () => {
  const item = segment({
    id: "seg-untested",
    forwardId: 5,
    entry: entry("f5-n1-p3000", 5, 1, "HK-01", "192.0.2.1", 3000),
    target: {
      index: 0,
      count: 1,
      host: "2001:db8::1",
      raw: "[2001:db8::1]:443",
      ip: "2001:db8::1",
      port: 443,
      kind: "ip",
      nodeId: null,
    },
  });
  const [built] = buildSegmentLatencyItems(snapshot([item]), 5);

  assert.equal(built.display.status, "untested");
  assert.equal(built.display.label, "—");
  assert.equal(built.targetAddress, "[2001:db8::1]:443");
  assert.equal(built.result, undefined);
});

test("segmentProbeKey shares one key across entry ports for the same source target and protocol", () => {
  const firstEntry = entry("f9-n1-p3000", 9, 1, "HK-01", "192.0.2.1", 3000);
  const secondEntry = entry("f9-n1-p3001", 9, 1, "HK-01", "192.0.2.1", 3001);
  const baseTarget = {
    index: 0,
    count: 1,
    host: "relay.example",
    raw: "relay.example:443",
    ip: "[::ffff:203.0.113.9]",
    port: 443,
    kind: "domain" as const,
    nodeId: null,
  };
  const first = segment({
    id: "key-a",
    forwardId: 9,
    entry: firstEntry,
    target: baseTarget,
  });
  const second = segment({
    id: "key-b",
    forwardId: 9,
    entry: secondEntry,
    target: { ...baseTarget, ip: "203.0.113.9" },
  });
  const otherSource = segment({
    id: "key-c",
    forwardId: 9,
    entry: entry("f9-n2-p3000", 9, 2, "HK-02", "192.0.2.2", 3000),
    target: baseTarget,
  });
  const udpOnly = segment({
    id: "key-d",
    forwardId: 9,
    entry: firstEntry,
    target: baseTarget,
    tcpSupported: false,
    protocols: ["udp"],
  });

  assert.equal(segmentProbeKey(first), "1|203.0.113.9|443|tcp");
  assert.equal(segmentProbeKey(first), segmentProbeKey(second));
  assert.notEqual(segmentProbeKey(first), segmentProbeKey(otherSource));
  assert.equal(segmentProbeKey(udpOnly), "1|203.0.113.9|443|udp");
});
