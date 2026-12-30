import type {
  NetworkSegmentApiItem,
  NetworkSnapshotApiData,
} from "../../api/types.ts";

import assert from "node:assert/strict";
import test from "node:test";

import {
  buildForwardLatencyRows,
  buildSegmentLatencyItems,
  segmentLatencyTargetAddress,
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

test("segmentsForForward includes every entry and target branch in snapshot order", () => {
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
      target: {
        index: 1,
        count: 2,
        host: "203.0.113.9",
        raw: "203.0.113.9:443",
        ip: "203.0.113.9",
        port: 443,
        kind: "ip",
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

test("segment labels format IPv4 target host and port", () => {
  const item = segment({
    id: "seg-dns",
    forwardId: 3,
    entry: entry("f3-n1-p3000", 3, 1, "HK-01", "192.0.2.1", 3000),
    target: {
      index: 0,
      count: 1,
      host: "203.0.113.9",
      raw: "203.0.113.9:443",
      ip: "203.0.113.9",
      port: 443,
      kind: "ip",
      nodeId: null,
    },
  });

  assert.equal(segmentEntryLabel(item), "HK-01 192.0.2.1:3000");
  assert.equal(segmentTargetLabel(item), "203.0.113.9:443");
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

test("forward latency rows match configured entries, actual ports, and targets instead of array positions", () => {
  const entryA = entry("f11-n1-p10450", 11, 1, "HK-01", "192.0.2.10", 10450);
  const entryB = entry("f11-n2-p10451", 11, 2, "HK-02", "192.0.2.11", 10451);
  const firstTarget = {
    index: 0,
    count: 2,
    host: "edge.example",
    raw: "edge.example:443",
    ip: "198.51.100.8",
    port: 443,
    kind: "ip" as const,
    nodeId: null,
  };
  const secondTarget = {
    index: 1,
    count: 2,
    host: "203.0.113.9",
    raw: "203.0.113.9:8443",
    ip: "203.0.113.9",
    port: 8443,
    kind: "ip" as const,
    nodeId: null,
  };
  const snapshotValue = snapshot(
    [
      segment({
        id: "b-second-target",
        forwardId: 11,
        entry: entryB,
        target: secondTarget,
      }),
      segment({
        id: "a-first-target",
        forwardId: 11,
        entry: entryA,
        target: firstTarget,
      }),
      segment({
        id: "b-first-target",
        forwardId: 11,
        entry: entryB,
        target: firstTarget,
      }),
      segment({
        id: "a-second-target",
        forwardId: 11,
        entry: entryA,
        target: secondTarget,
      }),
    ],
    {
      "a-first-target": { status: "untested", latencyMs: null },
      "a-second-target": {
        status: "failed",
        latencyMs: null,
        message: "连接被拒绝",
      },
    },
  );
  const rows = buildForwardLatencyRows(
    {
      id: 11,
      inIp: "192.0.2.10:10450\n192.0.2.11:10451",
      inPort: 10450,
      remoteAddr: "edge.example:443\n203.0.113.9:8443",
    },
    snapshotValue,
  );

  assert.deepEqual(
    rows.map((row) => [
      row.entryAddress,
      row.targetAddress,
      row.items[0]?.segment.id,
    ]),
    [
      ["192.0.2.10:10450", "edge.example:443", "a-first-target"],
      ["192.0.2.10:10450", "203.0.113.9:8443", "a-second-target"],
      ["192.0.2.11:10451", "edge.example:443", "b-first-target"],
      ["192.0.2.11:10451", "203.0.113.9:8443", "b-second-target"],
    ],
  );
  assert.equal(rows[0].items[0].display.status, "untested");
  assert.equal(rows[1].items[0].display.status, "failed");
  assert.equal(
    rows.every((row) => row.kind === "configured"),
    true,
  );
});

test("one configured domain stays one row while multiple resolved IP results remain expandable data", () => {
  const source = entry("f12-n1-p22443", 12, 1, "JP-01", "192.0.2.50", 22443);
  const resolvedSegment = (id: string, ip: string) =>
    segment({
      id,
      forwardId: 12,
      entry: source,
      target: {
        index: 0,
        count: 1,
        host: "edge.example",
        raw: "edge.example:443",
        ip,
        port: 443,
        kind: "ip",
        nodeId: null,
      },
    });
  const rows = buildForwardLatencyRows(
    {
      id: 12,
      inIp: "192.0.2.50:22443",
      inPort: 22443,
      remoteAddr: "edge.example:443",
    },
    snapshot(
      [
        resolvedSegment("dns-a", "198.51.100.17"),
        resolvedSegment("dns-b", "198.51.100.18"),
      ],
      {
        "dns-a": { status: "ok", latencyMs: 83 },
        "dns-b": { status: "timeout", latencyMs: null },
      },
    ),
  );

  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, "configured");
  assert.equal(rows[0].targetAddress, "edge.example:443");
  assert.deepEqual(
    rows[0].items.map((item) => [
      segmentLatencyTargetAddress(item),
      item.display.status,
    ]),
    [
      ["198.51.100.17:443", "ok"],
      ["198.51.100.18:443", "timeout"],
    ],
  );
  assert.ok(
    rows[0].items.every((item) => item.targetLabel === "edge.example:443"),
  );
});

test("unmatched actual port is retained as segment detail instead of guessed pairing", () => {
  const item = segment({
    id: "actual-other-port",
    forwardId: 13,
    entry: entry("f13-n1-p10451", 13, 1, "HK-01", "192.0.2.10", 10451),
    target: {
      index: 0,
      count: 1,
      host: "203.0.113.9",
      raw: "203.0.113.9:443",
      ip: "203.0.113.9",
      port: 443,
      kind: "ip",
      nodeId: null,
    },
  });
  const rows = buildForwardLatencyRows(
    {
      id: 13,
      inIp: "192.0.2.10:10450",
      inPort: 10450,
      remoteAddr: "203.0.113.9:443",
    },
    snapshot([item], {
      "actual-other-port": { status: "ok", latencyMs: 28 },
    }),
  );

  assert.equal(rows[0].items.length, 0);
  assert.equal(rows[1].kind, "detail");
  assert.equal(rows[1].entryAddress, "192.0.2.10:10451");
  assert.equal(rows[1].items[0].segment.id, "actual-other-port");
  assert.equal(rows[1].items[0].display.label, "28 ms");
});

test("missing snapshot keeps configured endpoints without inventing a latency item", () => {
  const rows = buildForwardLatencyRows({
    id: 14,
    inIp: "[2001:db8::14]:22443",
    inPort: 22443,
    remoteAddr: "edge.example:443",
  });

  assert.deepEqual(
    rows.map((row) => [row.entryAddress, row.targetAddress, row.items.length]),
    [["[2001:db8::14]:22443", "edge.example:443", 0]],
  );
});

test("duplicate actual endpoints remain separate details when configuration cannot identify one segment", () => {
  const target = {
    index: 0,
    count: 1,
    host: "203.0.113.9",
    raw: "203.0.113.9:443",
    ip: "203.0.113.9",
    port: 443,
    kind: "ip" as const,
    nodeId: null,
  };
  const segments = [
    segment({
      id: "duplicate-entry-a",
      forwardId: 15,
      entry: entry("f15-n1-p22443", 15, 1, "JP-01", "192.0.2.50", 22443),
      target,
    }),
    segment({
      id: "duplicate-entry-b",
      forwardId: 15,
      entry: entry("f15-n2-p22443", 15, 2, "JP-02", "192.0.2.50", 22443),
      target,
    }),
  ];
  const rows = buildForwardLatencyRows(
    {
      id: 15,
      inIp: "192.0.2.50:22443",
      inPort: 22443,
      remoteAddr: "203.0.113.9:443",
    },
    snapshot(segments),
  );

  assert.equal(rows[0].kind, "configured");
  assert.equal(rows[0].items.length, 0);
  assert.deepEqual(
    rows.slice(1).map((row) => row.items[0].segment.id),
    ["duplicate-entry-a", "duplicate-entry-b"],
  );
  assert.ok(rows.slice(1).every((row) => row.kind === "detail"));
});

test("segmentProbeKey shares one key across entry ports for the same source target and protocol", () => {
  const firstEntry = entry("f9-n1-p3000", 9, 1, "HK-01", "192.0.2.1", 3000);
  const secondEntry = entry("f9-n1-p3001", 9, 1, "HK-01", "192.0.2.1", 3001);
  const baseTarget = {
    index: 0,
    count: 1,
    host: "203.0.113.9",
    raw: "203.0.113.9:443",
    ip: "[::ffff:203.0.113.9]",
    port: 443,
    kind: "ip" as const,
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
