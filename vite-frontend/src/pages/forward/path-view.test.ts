import type {
  NetworkSegmentApiItem,
  NetworkSnapshotApiData,
} from "../../api/types.ts";

import test from "node:test";
import assert from "node:assert/strict";

import {
  buildForwardPathImpact,
  buildLinearPath,
  buildMergedPath,
  buildPathModel,
  canRenderLinearPathWide,
  canRenderMergedPathWide,
  flowNodeKind,
  formatHostPort,
  formatLatencyText,
  limitPathModel,
  resolveSegmentDisplay,
  traceDownstream,
  traceUpstream,
} from "./path-view.ts";

function segment(
  overrides: Partial<NetworkSegmentApiItem>,
): NetworkSegmentApiItem {
  const forwardId = overrides.forwardId ?? 1;
  const entryId = overrides.entry?.id ?? `f${forwardId}-n1-p31001`;
  const target = overrides.target ?? {
    index: 0,
    count: 1,
    host: "198.51.100.8",
    raw: "198.51.100.8:22001",
    ip: "198.51.100.8",
    port: 22001,
    kind: "ip" as const,
    nodeId: null,
  };

  return {
    id:
      overrides.id ??
      `${entryId}-t${target.index}-ip:${target.ip}:${target.port}`,
    forwardId,
    forwardName: overrides.forwardName ?? `rule-${forwardId}`,
    tunnelId: overrides.tunnelId ?? 1,
    tunnelName: overrides.tunnelName ?? "tunnel",
    strategy: overrides.strategy ?? "round",
    status: overrides.status ?? 1,
    paused: overrides.paused ?? false,
    entry: overrides.entry ?? {
      id: entryId,
      forwardId,
      nodeId: 1,
      nodeName: "HK-01",
      ip: "192.0.2.1",
      addresses: ["192.0.2.1"],
      port: 31001,
      bindIp: "",
      wildcard: true,
      protocols: ["tcp", "udp"],
      tcpSupported: true,
    },
    target,
    linkState: overrides.linkState ?? "terminal",
    protocols: overrides.protocols ?? ["tcp", "udp"],
    tcpSupported: overrides.tcpSupported ?? true,
  };
}

function snapshot(
  segments: NetworkSegmentApiItem[],
  links: NetworkSnapshotApiData["links"] = [],
  results: NetworkSnapshotApiData["results"] = {},
): NetworkSnapshotApiData {
  return {
    revision: "rev-1",
    scope: "full",
    generatedAt: 1,
    nodes: [
      { id: 1, name: "HK-01", status: 1 },
      { id: 2, name: "HK-02", status: 1 },
      { id: 3, name: "JP-01", status: 1 },
      { id: 4, name: "US-01", status: 1 },
    ],
    segments,
    links,
    results,
  };
}

function mergedSnapshot() {
  const a = segment({
    forwardId: 101,
    forwardName: "HK A -> JP",
    id: "f101-n1-p31001-t0-ip:198.51.100.8:22001",
    entry: {
      id: "f101-n1-p31001",
      forwardId: 101,
      nodeId: 1,
      nodeName: "HK-01",
      ip: "192.0.2.1",
      addresses: ["192.0.2.1"],
      port: 31001,
      bindIp: "",
      wildcard: true,
      protocols: ["tcp", "udp"],
      tcpSupported: true,
    },
    linkState: "linked",
  });
  const b = segment({
    forwardId: 102,
    forwardName: "HK B -> JP",
    id: "f102-n2-p31002-t0-ip:198.51.100.8:22001",
    entry: {
      id: "f102-n2-p31002",
      forwardId: 102,
      nodeId: 2,
      nodeName: "HK-02",
      ip: "192.0.2.2",
      addresses: ["192.0.2.2"],
      port: 31002,
      bindIp: "",
      wildcard: true,
      protocols: ["tcp", "udp"],
      tcpSupported: true,
    },
    linkState: "linked",
  });
  const shared = segment({
    forwardId: 103,
    forwardName: "JP -> US shared",
    id: "f103-n3-p22001-t0-ip:203.0.113.9:443",
    entry: {
      id: "f103-n3-p22001",
      forwardId: 103,
      nodeId: 3,
      nodeName: "JP-01",
      ip: "198.51.100.8",
      addresses: ["198.51.100.8"],
      port: 22001,
      bindIp: "",
      wildcard: true,
      protocols: ["tcp", "udp"],
      tcpSupported: true,
    },
    target: {
      index: 0,
      count: 1,
      host: "203.0.113.9",
      raw: "203.0.113.9:443",
      ip: "203.0.113.9",
      port: 443,
      kind: "ip",
      nodeId: 4,
    },
    linkState: "terminal",
  });

  return snapshot(
    [a, b, shared],
    [
      { upstreamSegmentId: a.id, entryId: "f103-n3-p22001", forwardId: 103 },
      { upstreamSegmentId: b.id, entryId: "f103-n3-p22001", forwardId: 103 },
    ],
  );
}

test("two entries merging into one shared downstream render one shared rule group", () => {
  const model = buildPathModel(mergedSnapshot());

  assert.equal(model.totalRules, 3);
  assert.equal(model.components.length, 1);
  const component = model.components[0];

  assert.equal(component.hasCycle, false);
  const allGroups = component.levels.flatMap((level) => level.groups);

  assert.equal(allGroups.length, 3);
  const sharedGroups = allGroups.filter((g) => g.forwardIds.includes(103));

  assert.equal(sharedGroups.length, 1);
  assert.deepEqual(
    allGroups.map((group) => group.stage),
    ["entry", "entry", "landing"],
  );
  const upstreamBranches = allGroups
    .filter((g) => g.entryIds.some((id) => id !== "f103-n3-p22001"))
    .flatMap((g) => g.members.flatMap((m) => m.branches));

  assert.equal(
    upstreamBranches.filter((b) => b.downstreamEntryId === "f103-n3-p22001")
      .length,
    2,
  );
  // levels put upstream groups before the shared downstream group
  const sharedLevel = component.levels.findIndex((level) =>
    level.groups.some((g) => g.forwardIds.includes(103)),
  );

  assert.ok(sharedLevel > 0);
});

test("two entries merging into one shared downstream project to a compact merged flow", () => {
  const model = buildPathModel(mergedSnapshot());
  const component = model.components[0];
  const layout = buildMergedPath(component);

  assert.equal(buildLinearPath(component), null);
  assert.ok(layout);
  assert.equal(layout.sources.length, 2);
  assert.deepEqual(
    layout.sources.map((source) => source.member.forwardName),
    ["HK A -> JP", "HK B -> JP"],
  );
  assert.equal(layout.shared.forwardName, "JP -> US shared");
  assert.deepEqual(
    layout.tailItems.map((item) => item.kind),
    ["node", "segment", "node"],
  );
  const sharedEntry = layout.tailItems[0];

  assert.equal(sharedEntry.kind, "node");
  if (sharedEntry.kind === "node") {
    assert.equal(sharedEntry.node.entryId, "f103-n3-p22001");
    assert.equal(sharedEntry.node.nodeName, "JP-01");
  }
  assert.equal(canRenderMergedPathWide(layout, 760), true);
  assert.equal(canRenderMergedPathWide(layout, 390), false);
});

test("manual links into one shared downstream keep each source's target and marker", () => {
  const a = segment({
    forwardId: 201,
    forwardName: "入口 A",
    id: "f201-n1-p16060-t0-ip:203.0.113.11:36000",
    entry: {
      id: "f201-n1-p16060",
      forwardId: 201,
      nodeId: 1,
      nodeName: "共享下游入口 A",
      ip: "192.0.2.60",
      addresses: ["192.0.2.60"],
      port: 16060,
      bindIp: "",
      wildcard: true,
      protocols: ["tcp", "udp"],
      tcpSupported: true,
    },
    target: {
      index: 0,
      count: 1,
      host: "203.0.113.11",
      raw: "203.0.113.11:36000",
      ip: "203.0.113.11",
      port: 36000,
      kind: "ip",
      nodeId: null,
    },
    linkState: "terminal",
  });
  const b = segment({
    forwardId: 202,
    forwardName: "入口 B",
    id: "f202-n2-p16061-t0-ip:203.0.113.12:36000",
    entry: {
      id: "f202-n2-p16061",
      forwardId: 202,
      nodeId: 2,
      nodeName: "共享下游入口 B",
      ip: "192.0.2.61",
      addresses: ["192.0.2.61"],
      port: 16061,
      bindIp: "",
      wildcard: true,
      protocols: ["tcp", "udp"],
      tcpSupported: true,
    },
    target: {
      index: 0,
      count: 1,
      host: "203.0.113.12",
      raw: "203.0.113.12:36000",
      ip: "203.0.113.12",
      port: 36000,
      kind: "ip",
      nodeId: null,
    },
    linkState: "terminal",
  });
  const shared = segment({
    forwardId: 203,
    forwardName: "东京共享下游",
    id: "f203-n3-p36443-t0-ip:198.51.100.70:36444",
    entry: {
      id: "f203-n3-p36443",
      forwardId: 203,
      nodeId: 3,
      nodeName: "东京共享下游入口",
      ip: "203.0.113.12",
      addresses: ["203.0.113.12"],
      port: 36443,
      bindIp: "",
      wildcard: true,
      protocols: ["tcp", "udp"],
      tcpSupported: true,
    },
    target: {
      index: 0,
      count: 1,
      host: "198.51.100.70",
      raw: "198.51.100.70:36444",
      ip: "198.51.100.70",
      port: 36444,
      kind: "ip",
      nodeId: null,
    },
    linkState: "terminal",
  });
  const links: NetworkSnapshotApiData["links"] = [
    {
      upstreamSegmentId: a.id,
      entryId: shared.entry.id,
      forwardId: shared.forwardId,
      source: "manual",
      markerId: 11,
      upstreamForwardId: a.forwardId,
      upstreamTargetIndex: 0,
      upstreamTarget: "203.0.113.11:36000",
    },
    {
      upstreamSegmentId: b.id,
      entryId: shared.entry.id,
      forwardId: shared.forwardId,
      source: "manual",
      markerId: 12,
      upstreamForwardId: b.forwardId,
      upstreamTargetIndex: 0,
      upstreamTarget: "203.0.113.12:36000",
    },
  ];
  const model = buildPathModel(snapshot([a, b, shared], links));
  const layout = buildMergedPath(model.components[0]);

  assert.ok(layout);
  assert.deepEqual(
    layout.sources.map((source) => source.branch.markerId),
    [11, 12],
  );
  assert.deepEqual(
    layout.sources.map((source) => source.branch.upstreamTarget),
    ["203.0.113.11:36000", "203.0.113.12:36000"],
  );
  assert.equal(
    layout.sources.every((source) => source.branch.manual),
    true,
  );
  assert.equal(layout.shared.forwardName, "东京共享下游");
  assert.equal(layout.tailItems[0].kind, "node");
  if (layout.tailItems[0].kind === "node") {
    assert.equal(layout.tailItems[0].node.address, "203.0.113.12:36443");
  }
});

test("action impact reports the snapshot's visible upstream entries", () => {
  const fullImpact = buildForwardPathImpact(mergedSnapshot(), 103);

  assert.equal(fullImpact.scope, "full");
  assert.equal(fullImpact.entries.length, 1);
  assert.deepEqual(
    fullImpact.entries[0].upstreamEntries.map((entry) => entry.entryId),
    ["f101-n1-p31001", "f102-n2-p31002"],
  );

  const fullData = mergedSnapshot();
  const visibleData = {
    ...fullData,
    scope: "visible" as const,
    segments: fullData.segments.filter((item) => item.forwardId !== 102),
    links: [fullData.links[0]],
  };
  const visibleImpact = buildForwardPathImpact(visibleData, 103);

  assert.equal(visibleImpact.scope, "visible");
  assert.deepEqual(
    visibleImpact.entries[0].upstreamEntries.map((entry) => entry.entryId),
    ["f101-n1-p31001"],
  );
});

test("multi-target strategy branches count as one rule and preserve candidate branches", () => {
  const entry = {
    id: "f7-n1-p31001",
    forwardId: 7,
    nodeId: 1,
    nodeName: "HK-01",
    ip: "192.0.2.1",
    addresses: ["192.0.2.1"],
    port: 31001,
    bindIp: "",
    wildcard: true,
    protocols: ["tcp", "udp"],
    tcpSupported: true,
  };
  const targets = [1, 2, 3].map((idx) =>
    segment({
      id: `f7-n1-p31001-t${idx}-ip:198.51.100.${idx}:80`,
      forwardId: 7,
      forwardName: "multi target",
      strategy: "hash",
      entry,
      target: {
        index: idx,
        count: 3,
        host: `198.51.100.${idx}`,
        raw: `198.51.100.${idx}:80`,
        ip: `198.51.100.${idx}`,
        port: 80,
        kind: "ip",
        nodeId: null,
      },
      linkState: "terminal",
    }),
  );
  const model = buildPathModel(snapshot(targets));

  assert.equal(model.totalRules, 1);
  const group = model.components[0].levels[0].groups[0];

  assert.equal(group.members.length, 1);
  assert.equal(group.members[0].branches.length, 3);
  assert.equal(group.members[0].strategyLabel, "IP 哈希");
  assert.equal(group.members[0].isBranching, true);
});

test("IP targets keep one branch per configured target with actual address and location", () => {
  const entry = {
    id: "f8-n1-p31001",
    forwardId: 8,
    nodeId: 1,
    nodeName: "HK-01",
    ip: "192.0.2.1",
    addresses: ["192.0.2.1"],
    port: 31001,
    bindIp: "",
    wildcard: true,
    protocols: ["tcp", "udp"],
    tcpSupported: true,
  };
  const resolved = [
    { ip: "198.51.100.8", countryCode: "JP" },
    { ip: "203.0.113.9", countryCode: "US" },
  ].map(({ ip, countryCode }) =>
    segment({
      id: `f8-n1-p31001-t0-ip:${ip}:22001`,
      forwardId: 8,
      forwardName: "multi target relay",
      entry,
      target: {
        index: 0,
        count: 1,
        host: ip,
        raw: `${ip}:22001`,
        ip,
        port: 22001,
        kind: "ip",
        nodeId: null,
        countryCode,
        countrySource: "auto",
      },
      linkState: "terminal",
    }),
  );
  const model = buildPathModel(snapshot(resolved));
  const member = model.components[0].levels[0].groups[0].members[0];

  assert.equal(model.totalRules, 1);
  assert.equal(member.isBranching, false);
  assert.equal(member.branches.length, 2);
  assert.deepEqual(
    member.branches.map((branch) => branch.targetLabel),
    ["198.51.100.8:22001", "203.0.113.9:22001"],
  );
  assert.deepEqual(
    member.branches.map((branch) => branch.targetAddress),
    ["198.51.100.8:22001", "203.0.113.9:22001"],
  );
  assert.deepEqual(
    member.branches.map((branch) => branch.segment.target.countryCode),
    ["JP", "US"],
  );
});

test("pure cycle and self-loop are folded but keep every member operable", () => {
  const a = segment({
    forwardId: 1,
    forwardName: "A->B",
    id: "f1-n1-p1000-t0-ip:192.0.2.2:2000",
    entry: {
      id: "f1-n1-p1000",
      forwardId: 1,
      nodeId: 1,
      nodeName: "A",
      ip: "192.0.2.1",
      addresses: ["192.0.2.1"],
      port: 1000,
      bindIp: "",
      wildcard: true,
      protocols: ["tcp", "udp"],
      tcpSupported: true,
    },
    target: {
      index: 0,
      count: 1,
      host: "192.0.2.2",
      raw: "192.0.2.2:2000",
      ip: "192.0.2.2",
      port: 2000,
      kind: "ip",
      nodeId: 2,
    },
    linkState: "linked",
  });
  const b = segment({
    forwardId: 2,
    forwardName: "B->A",
    id: "f2-n2-p2000-t0-ip:192.0.2.1:1000",
    entry: {
      id: "f2-n2-p2000",
      forwardId: 2,
      nodeId: 2,
      nodeName: "B",
      ip: "192.0.2.2",
      addresses: ["192.0.2.2"],
      port: 2000,
      bindIp: "",
      wildcard: true,
      protocols: ["tcp", "udp"],
      tcpSupported: true,
    },
    target: {
      index: 0,
      count: 1,
      host: "192.0.2.1",
      raw: "192.0.2.1:1000",
      ip: "192.0.2.1",
      port: 1000,
      kind: "ip",
      nodeId: 1,
    },
    linkState: "linked",
  });
  const self = segment({
    forwardId: 3,
    forwardName: "self",
    id: "f3-n3-p3000-t0-ip:192.0.2.3:3000",
    entry: {
      id: "f3-n3-p3000",
      forwardId: 3,
      nodeId: 1,
      nodeName: "self",
      ip: "192.0.2.3",
      addresses: ["192.0.2.3"],
      port: 3000,
      bindIp: "",
      wildcard: true,
      protocols: ["tcp", "udp"],
      tcpSupported: true,
    },
    target: {
      index: 0,
      count: 1,
      host: "192.0.2.3",
      raw: "192.0.2.3:3000",
      ip: "192.0.2.3",
      port: 3000,
      kind: "ip",
      nodeId: 1,
    },
    linkState: "linked",
  });
  const model = buildPathModel(
    snapshot(
      [a, b, self],
      [
        { upstreamSegmentId: a.id, entryId: "f2-n2-p2000", forwardId: 2 },
        { upstreamSegmentId: b.id, entryId: "f1-n1-p1000", forwardId: 1 },
        { upstreamSegmentId: self.id, entryId: "f3-n3-p3000", forwardId: 3 },
      ],
    ),
  );

  assert.equal(model.totalRules, 3);
  assert.equal(model.components.length, 2);
  const cycleComponent = model.components.find(
    (c) => c.hasCycle && c.ruleCount === 2,
  );

  assert.ok(cycleComponent, "expected A/B cycle component");
  assert.equal(buildLinearPath(cycleComponent), null);
  const cycleGroup = cycleComponent.levels[0].groups[0];

  assert.equal(cycleGroup.kind, "cycle");
  assert.deepEqual(cycleGroup.forwardIds.sort(), [1, 2]);
  assert.equal(cycleGroup.members.length, 2);
  assert.ok(cycleGroup.members.every((m) => m.forwardId > 0));
  const selfComponent = model.components.find(
    (c) => c.hasCycle && c.ruleCount === 1,
  );

  assert.ok(selfComponent, "expected self-loop component");
  assert.equal(selfComponent.levels[0].groups[0].kind, "cycle");
  const selfBranch = selfComponent.levels[0].groups[0].members[0].branches[0];

  assert.equal(selfBranch.cycleTarget, true);
  // tracing a cycle terminates instead of recursing forever.
  const up = traceUpstream(
    snapshot(
      [a, b],
      [
        { upstreamSegmentId: a.id, entryId: "f2-n2-p2000", forwardId: 2 },
        { upstreamSegmentId: b.id, entryId: "f1-n1-p1000", forwardId: 1 },
      ],
    ),
    "f1-n1-p1000",
  );

  assert.ok(up.entryIds.includes("f2-n2-p2000"));
  assert.ok(
    up.entryIds.includes("f1-n1-p1000") || up.entryIds.includes("f2-n2-p2000"),
  );
  const down = traceDownstream(
    snapshot(
      [a, b],
      [
        { upstreamSegmentId: a.id, entryId: "f2-n2-p2000", forwardId: 2 },
        { upstreamSegmentId: b.id, entryId: "f1-n1-p1000", forwardId: 1 },
      ],
    ),
    "f1-n1-p1000",
  );

  assert.ok(down.entryIds.includes("f2-n2-p2000"));
});

test("ambiguous targets stop linking and show pending; paused/offline states win", () => {
  const ambiguous = segment({
    forwardId: 5,
    forwardName: "amb",
    id: "f5-n1-p5000-t0-ip:192.0.2.9:80",
    linkState: "ambiguous",
    target: {
      index: 0,
      count: 1,
      host: "192.0.2.9",
      raw: "192.0.2.9:80",
      ip: "192.0.2.9",
      port: 80,
      kind: "ip",
      nodeId: null,
    },
  });
  const paused = segment({
    forwardId: 6,
    forwardName: "paused",
    id: "f6-n1-p6000-t0-ip:192.0.2.9:81",
    paused: true,
    linkState: "terminal",
    target: {
      index: 0,
      count: 1,
      host: "192.0.2.9",
      raw: "192.0.2.9:81",
      ip: "192.0.2.9",
      port: 81,
      kind: "ip",
      nodeId: null,
    },
  });
  const model = buildPathModel(
    snapshot([ambiguous, paused], [], {
      [paused.id]: { status: "ok", latencyMs: 12 },
    }),
  );
  const groups = model.components.flatMap((c) =>
    c.levels.flatMap((l) => l.groups),
  );
  const ambBranch = groups.find((g) => g.forwardIds.includes(5))!.members[0]
    .branches[0];

  assert.equal(ambBranch.pending, true);
  assert.equal(groups.find((g) => g.forwardIds.includes(5))!.stage, "entry");
  assert.equal(ambBranch.status, "untested");
  const pausedGroup = groups.find((g) => g.forwardIds.includes(6))!;

  assert.equal(pausedGroup.stage, "direct");
  assert.equal(pausedGroup.members[0].paused, true);
  const display = resolveSegmentDisplay(
    paused,
    { status: "ok", latencyMs: 12 },
    new Map(),
  );

  assert.equal(display.status, "paused");
  assert.equal(display.dashed, true);
  assert.equal(display.label, "暂停");
  assert.equal(formatLatencyText(0.4), "小于 1 ms");
});

test("repeated merge shows downstream rule once and preserves all levels", () => {
  const mk = (
    forwardId: number,
    name: string,
    entryId: string,
    ip: string,
    port: number,
    targetIp: string,
    targetPort: number,
    linked: boolean,
  ) => {
    const seg = segment({
      forwardId,
      forwardName: name,
      id: `${entryId}-t0-ip:${targetIp}:${targetPort}`,
      entry: {
        id: entryId,
        forwardId,
        nodeId: forwardId,
        nodeName: name,
        ip,
        addresses: [ip],
        port,
        bindIp: "",
        wildcard: true,
        protocols: ["tcp", "udp"],
        tcpSupported: true,
      },
      target: {
        index: 0,
        count: 1,
        host: targetIp,
        raw: `${targetIp}:${targetPort}`,
        ip: targetIp,
        port: targetPort,
        kind: "ip",
        nodeId: null,
      },
      linkState: linked ? "linked" : "terminal",
    });

    return seg;
  };
  const s1 = mk(
    1,
    "A->B",
    "f1-n1-p1000",
    "192.0.2.1",
    1000,
    "192.0.2.2",
    2000,
    true,
  );
  const s2 = mk(
    2,
    "A2->C",
    "f2-n2-p1001",
    "192.0.2.2",
    1001,
    "192.0.2.3",
    2001,
    true,
  );
  const s3 = mk(
    3,
    "B->D",
    "f3-n3-p2000",
    "192.0.2.2",
    2000,
    "192.0.2.4",
    4000,
    true,
  );
  const s4 = mk(
    4,
    "C->D",
    "f4-n4-p2001",
    "192.0.2.3",
    2001,
    "192.0.2.4",
    4000,
    true,
  );
  const s5 = mk(
    5,
    "D->landing",
    "f5-n5-p4000",
    "192.0.2.4",
    4000,
    "203.0.113.9",
    443,
    false,
  );

  // Fix entry ids/addresses of second-level rules to match s1/s2 targets.
  s3.entry = { ...s3.entry, id: "f3-n2-p2000", ip: "192.0.2.2" };
  s4.entry = { ...s4.entry, id: "f4-n3-p2001", ip: "192.0.2.3" };
  s5.entry = { ...s5.entry, id: "f5-n4-p4000", ip: "192.0.2.4" };
  s3.id = `${s3.entry.id}-t0-ip:192.0.2.4:4000`;
  s4.id = `${s4.entry.id}-t0-ip:192.0.2.4:4000`;
  s5.id = `${s5.entry.id}-t0-ip:203.0.113.9:443`;
  s3.target = {
    ...s3.target,
    ip: "192.0.2.4",
    host: "192.0.2.4",
    port: 4000,
    raw: "192.0.2.4:4000",
  };
  s4.target = {
    ...s4.target,
    ip: "192.0.2.4",
    host: "192.0.2.4",
    port: 4000,
    raw: "192.0.2.4:4000",
  };
  const model = buildPathModel(
    snapshot(
      [s1, s2, s3, s4, s5],
      [
        { upstreamSegmentId: s1.id, entryId: s3.entry.id, forwardId: 3 },
        { upstreamSegmentId: s2.id, entryId: s4.entry.id, forwardId: 4 },
        { upstreamSegmentId: s3.id, entryId: s5.entry.id, forwardId: 5 },
        { upstreamSegmentId: s4.id, entryId: s5.entry.id, forwardId: 5 },
      ],
    ),
  );

  assert.equal(model.totalRules, 5);
  const groups = model.components[0].levels.flatMap((level) => level.groups);

  assert.equal(groups.filter((g) => g.forwardIds.includes(5)).length, 1);
  const landing = groups.find((g) => g.forwardIds.includes(5))!;

  assert.equal(landing.members[0].branches.length, 1);
  const upstream = groups.find((g) => g.forwardIds.includes(3))!;

  assert.equal(upstream.members[0].branches[0].downstreamEntryId, s5.entry.id);
  // upstream B and C share the same downstream group; levels separate them.
  const levelOf = (fid: number) =>
    model.components[0].levels.findIndex((l) =>
      l.groups.some((g) => g.forwardIds.includes(fid)),
    );

  assert.equal(levelOf(5), 2);
  assert.equal(levelOf(3), 1);
  assert.deepEqual(
    model.components[0].levels.map((level) =>
      level.groups.map((group) => group.stage),
    ),
    [["entry", "entry"], ["relay", "relay"], ["landing"]],
  );
});

test("path roles distinguish two relays from a landing on a shorter branch", () => {
  const root = segment({ forwardId: 1, linkState: "linked" });
  const secondBranch = {
    ...root,
    id: "short-branch",
    target: { ...root.target, index: 1, count: 2 },
  };
  const firstRelay = segment({ forwardId: 2, linkState: "linked" });
  const secondRelay = segment({ forwardId: 3, linkState: "linked" });
  const landing = segment({ forwardId: 4 });
  const earlyLanding = segment({ forwardId: 5 });
  const links = [
    [root, firstRelay],
    [firstRelay, secondRelay],
    [secondRelay, landing],
    [secondBranch, earlyLanding],
  ].map(([from, to]) => ({
    upstreamSegmentId: from.id,
    entryId: to.entry.id,
    forwardId: to.forwardId,
  }));
  const model = buildPathModel(
    snapshot(
      [root, secondBranch, firstRelay, secondRelay, landing, earlyLanding],
      links,
    ),
  );

  assert.deepEqual(
    model.components[0].levels.map((level) =>
      level.groups.map((group) => group.stage),
    ),
    [["entry"], ["relay", "landing"], ["relay"], ["landing"]],
  );
});

test("path render budget prioritizes filtered downstream hit over >200 upstream context", () => {
  const upstreamCount = 205;
  const sharedEntry = {
    id: "f999-n3-p22001",
    forwardId: 999,
    nodeId: 3,
    nodeName: "JP-01",
    ip: "198.51.100.8",
    addresses: ["198.51.100.8"],
    port: 22001,
    bindIp: "",
    wildcard: true,
    protocols: ["tcp", "udp"],
    tcpSupported: true,
  };
  const segments: NetworkSegmentApiItem[] = [];
  const links: NetworkSnapshotApiData["links"] = [];

  for (let i = 1; i <= upstreamCount; i += 1) {
    const entryId = `f${i}-n1-p${31000 + i}`;
    const seg = segment({
      id: `${entryId}-t0-ip:198.51.100.8:22001`,
      forwardId: i,
      forwardName: `upstream ${i}`,
      entry: {
        id: entryId,
        forwardId: i,
        nodeId: 1,
        nodeName: "HK-01",
        ip: "192.0.2.1",
        addresses: ["192.0.2.1"],
        port: 31000 + i,
        bindIp: "",
        wildcard: true,
        protocols: ["tcp", "udp"],
        tcpSupported: true,
      },
      target: {
        index: 0,
        count: 1,
        host: "198.51.100.8",
        raw: "198.51.100.8:22001",
        ip: "198.51.100.8",
        port: 22001,
        kind: "ip",
        nodeId: 3,
      },
      linkState: "linked",
    });

    segments.push(seg);
    links.push({
      upstreamSegmentId: seg.id,
      entryId: sharedEntry.id,
      forwardId: 999,
    });
  }
  const downstream = segment({
    id: "f999-n3-p22001-t0-ip:203.0.113.9:443",
    forwardId: 999,
    forwardName: "unique downstream hit",
    entry: sharedEntry,
    target: {
      index: 0,
      count: 1,
      host: "203.0.113.9",
      raw: "203.0.113.9:443",
      ip: "203.0.113.9",
      port: 443,
      kind: "ip",
      nodeId: 4,
    },
    linkState: "terminal",
  });

  segments.push(downstream);
  const model = buildPathModel(snapshot(segments, links));
  const limited = limitPathModel(model, 200, new Set([999]));
  const members = limited.model.components.flatMap((component) =>
    component.levels.flatMap((level) =>
      level.groups.flatMap((group) => group.members),
    ),
  );

  assert.equal(limited.shownMemberCount, 200);
  assert.equal(members.length, 200);
  assert.equal(members.filter((member) => member.forwardId === 999).length, 1);
  assert.equal(
    members.filter((member) => member.forwardId !== 999).length,
    199,
  );
  assert.equal(limited.hiddenRuleCount, 6);
});

function manualPathSnapshot() {
  const a = segment({
    forwardId: 120,
    forwardName: "120 -> 160",
    id: "f120-n1-p10001-t0-ip:198.51.100.160:20001",
    entry: {
      id: "f120-n1-p10001",
      forwardId: 120,
      nodeId: 1,
      nodeName: "HK-01",
      ip: "192.0.2.120",
      addresses: ["192.0.2.120"],
      port: 10001,
      bindIp: "",
      wildcard: true,
      protocols: ["tcp", "udp"],
      tcpSupported: true,
    },
    target: {
      index: 0,
      count: 1,
      host: "198.51.100.160",
      raw: "198.51.100.160:20001",
      ip: "198.51.100.160",
      port: 20001,
      kind: "ip",
      nodeId: null,
    },
    linkState: "terminal",
  });
  const b = segment({
    forwardId: 150,
    forwardName: "150 -> 50",
    id: "f150-n2-p30001-t0-ip:198.51.100.50:40001",
    entry: {
      id: "f150-n2-p30001",
      forwardId: 150,
      nodeId: 2,
      nodeName: "JP-01",
      ip: "192.0.2.150",
      addresses: ["192.0.2.150"],
      port: 30001,
      bindIp: "",
      wildcard: true,
      protocols: ["tcp", "udp"],
      tcpSupported: true,
    },
    target: {
      index: 0,
      count: 1,
      host: "198.51.100.50",
      raw: "198.51.100.50:40001",
      ip: "198.51.100.50",
      port: 40001,
      kind: "ip",
      nodeId: null,
    },
    linkState: "terminal",
  });
  const links: NetworkSnapshotApiData["links"] = [
    {
      upstreamSegmentId: a.id,
      entryId: b.entry.id,
      forwardId: b.forwardId,
      source: "manual",
      markerId: 77,
      upstreamForwardId: a.forwardId,
      upstreamTargetIndex: 0,
      upstreamTarget: "198.51.100.160:20001",
    },
  ];
  const results: NetworkSnapshotApiData["results"] = {
    [a.id]: { status: "ok", latencyMs: 42 },
    [b.id]: { status: "ok", latencyMs: 82 },
  };

  return { a, b, data: snapshot([a, b], links, results) };
}

test("manual port link joins two terminal segments into one traceable path", () => {
  const { a, b, data } = manualPathSnapshot();
  const model = buildPathModel(data);

  assert.equal(model.totalRules, 2);
  assert.equal(model.components.length, 1);
  const component = model.components[0];

  assert.equal(component.hasCycle, false);
  assert.deepEqual(
    component.levels.map((level) => level.groups.map((group) => group.stage)),
    [["entry"], ["landing"]],
  );
  const upstream = component.levels[0].groups[0].members[0];

  assert.equal(upstream.forwardId, 120);
  assert.equal(upstream.branches.length, 1);
  const branch = upstream.branches[0];

  assert.equal(branch.manual, true);
  assert.equal(branch.markerId, 77);
  assert.equal(branch.linkSource, "manual");
  assert.equal(branch.upstreamForwardId, 120);
  assert.equal(branch.upstreamTargetIndex, 0);
  assert.equal(branch.upstreamTarget, "198.51.100.160:20001");
  assert.equal(branch.downstreamEntryId, b.entry.id);
  assert.equal(branch.downstreamNodeName, "JP-01");
  assert.equal(branch.pending, false);
  assert.equal(branch.latencyText, "42 ms");
  // The manual connector does not fabricate a measurement or rewrite linkState.
  assert.equal(branch.segment.linkState, "terminal");

  const downstream = component.levels[1].groups[0].members[0];

  assert.equal(downstream.forwardId, 150);
  assert.equal(downstream.branches[0].latencyText, "82 ms");
  assert.equal(downstream.branches[0].manual, false);

  const up = traceUpstream(data, b.entry.id);
  const down = traceDownstream(data, a.entry.id);

  assert.ok(up.entryIds.includes(a.entry.id));
  assert.ok(up.segmentIds.includes(a.id));
  assert.ok(down.entryIds.includes(b.entry.id));
  assert.ok(down.segmentIds.includes(b.id));
});

test("linear path keeps manual endpoints distinct and associates latency with each real rule segment", () => {
  const { a, b, data } = manualPathSnapshot();
  const layout = buildLinearPath(buildPathModel(data).components[0]);

  assert.ok(layout);
  assert.deepEqual(
    layout.items.map((item) => item.kind),
    ["node", "segment", "node", "manual", "node", "segment", "node"],
  );
  const ruleSegments = layout.items.filter((item) => item.kind === "segment");
  const manualLinks = layout.items.filter((item) => item.kind === "manual");

  assert.equal(ruleSegments.length, 2);
  assert.equal(ruleSegments[0].member.forwardName, a.forwardName);
  assert.equal(ruleSegments[0].branch.latencyText, "42 ms");
  assert.equal(ruleSegments[1].member.forwardName, b.forwardName);
  assert.equal(ruleSegments[1].branch.latencyText, "82 ms");
  assert.equal(manualLinks.length, 1);
  assert.equal(manualLinks[0].branch.markerId, 77);
  assert.equal(manualLinks[0].upstream.entryId, a.entry.id);
  assert.equal(manualLinks[0].downstream.entryId, b.entry.id);

  const nodes = layout.items.filter((item) => item.kind === "node");

  assert.equal(nodes[1].node.address, a.target.raw);
  assert.equal(nodes[2].node.entryId, b.entry.id);
  assert.equal(nodes[2].node.address, formatHostPort(b.entry.ip, b.entry.port));
});

test("杭州示例投影为四节点路径，手动互联没有合成延迟", () => {
  const upstream = segment({
    id: "hangzhou-ix",
    forwardId: 301,
    forwardName: "规则一 · 杭州到 IX",
    entry: {
      id: "hangzhou-entry",
      forwardId: 301,
      nodeId: 1,
      nodeName: "杭州入口",
      ip: "192.0.2.10",
      addresses: ["192.0.2.10"],
      port: 10450,
      bindIp: "",
      wildcard: true,
      protocols: ["tcp", "udp"],
      tcpSupported: true,
    },
    target: {
      index: 0,
      count: 1,
      host: "198.51.100.20",
      raw: "198.51.100.20:10450",
      ip: "198.51.100.20",
      port: 10450,
      kind: "ip",
      nodeId: 2,
      ixEntry: true,
    },
    linkState: "terminal",
  });
  const downstream = segment({
    id: "hongkong-japan",
    forwardId: 302,
    forwardName: "规则二 · 香港到日本",
    entry: {
      id: "hongkong-entry",
      forwardId: 302,
      nodeId: 3,
      nodeName: "香港下游入口",
      ip: "198.51.100.30",
      addresses: ["198.51.100.30"],
      port: 32443,
      bindIp: "",
      wildcard: true,
      protocols: ["tcp", "udp"],
      tcpSupported: true,
    },
    target: {
      index: 0,
      count: 1,
      host: "203.0.113.40",
      raw: "203.0.113.40:32443",
      ip: "203.0.113.40",
      port: 32443,
      kind: "ip",
      nodeId: null,
    },
    linkState: "terminal",
  });
  const data = snapshot(
    [upstream, downstream],
    [
      {
        upstreamSegmentId: upstream.id,
        entryId: downstream.entry.id,
        forwardId: downstream.forwardId,
        source: "manual",
        markerId: 88,
        upstreamTarget: "198.51.100.20:10450",
      },
    ],
    {
      [upstream.id]: { status: "ok", latencyMs: 35 },
      [downstream.id]: { status: "ok", latencyMs: 48 },
    },
  );
  const layout = buildLinearPath(buildPathModel(data).components[0]);

  assert.ok(layout);
  assert.equal(layout.wideEligible, true);
  assert.equal(layout.requiredWidth, 1056);
  assert.equal(canRenderLinearPathWide(layout, 952), false);
  assert.equal(canRenderLinearPathWide(layout, 1280), true);
  assert.equal(canRenderLinearPathWide(layout, 1440), true);
  assert.equal(canRenderLinearPathWide(layout, 375), false);
  assert.deepEqual(
    layout.items.map((item) => item.kind),
    ["node", "segment", "node", "manual", "node", "segment", "node"],
  );
  const nodes = layout.items.filter((item) => item.kind === "node");
  const segments = layout.items.filter((item) => item.kind === "segment");
  const manual = layout.items.filter((item) => item.kind === "manual");

  assert.deepEqual(
    nodes.map((item) => item.node.address),
    [
      "192.0.2.10:10450",
      "198.51.100.20:10450",
      "198.51.100.30:32443",
      "203.0.113.40:32443",
    ],
  );
  assert.deepEqual(
    segments.map((item) => [item.member.forwardName, item.branch.latencyText]),
    [
      ["规则一 · 杭州到 IX", "35 ms"],
      ["规则二 · 香港到日本", "48 ms"],
    ],
  );
  assert.equal(manual.length, 1);
  assert.equal(manual[0].branch.segment.id, upstream.id);
});

test("linear path merges an automatic continuation only when the endpoint matches", () => {
  const upstream = segment({
    id: "auto-upstream",
    forwardId: 201,
    forwardName: "杭州到 IX",
    entry: {
      id: "auto-entry-a",
      forwardId: 201,
      nodeId: 1,
      nodeName: "杭州入口",
      ip: "192.0.2.10",
      addresses: ["192.0.2.10"],
      port: 10450,
      bindIp: "",
      wildcard: true,
      protocols: ["tcp", "udp"],
      tcpSupported: true,
    },
    target: {
      index: 0,
      count: 1,
      host: "198.51.100.20",
      raw: "198.51.100.20:10450",
      ip: "198.51.100.20",
      port: 10450,
      kind: "ip",
      nodeId: 2,
    },
    linkState: "linked",
  });
  const downstream = segment({
    id: "auto-downstream",
    forwardId: 202,
    forwardName: "IX 到日本",
    entry: {
      id: "auto-entry-b",
      forwardId: 202,
      nodeId: 2,
      nodeName: "IX 入口",
      ip: "198.51.100.21",
      addresses: ["198.51.100.21", "198.51.100.20"],
      port: 10450,
      bindIp: "",
      wildcard: true,
      protocols: ["tcp", "udp"],
      tcpSupported: true,
    },
    target: {
      index: 0,
      count: 1,
      host: "203.0.113.40",
      raw: "203.0.113.40:32443",
      ip: "203.0.113.40",
      port: 32443,
      kind: "ip",
      nodeId: null,
    },
    linkState: "terminal",
  });
  const data = snapshot(
    [upstream, downstream],
    [
      {
        upstreamSegmentId: upstream.id,
        entryId: downstream.entry.id,
        forwardId: downstream.forwardId,
        source: "auto",
      },
    ],
  );
  const layout = buildLinearPath(buildPathModel(data).components[0]);

  assert.ok(layout);
  const nodes = layout.items.filter((item) => item.kind === "node");

  assert.equal(nodes.length, 3);
  assert.equal(nodes[1].node.entryId, downstream.entry.id);
  assert.equal(nodes[1].node.nodeName, downstream.entry.nodeName);
  assert.equal(nodes[1].node.address, "198.51.100.20:10450");
  assert.equal(
    layout.items.filter((item) => item.kind === "segment").length,
    2,
  );
  assert.equal(
    layout.items.some((item) => item.kind === "manual"),
    false,
  );

  const mismatchedEntry = {
    ...downstream,
    entry: { ...downstream.entry, addresses: ["198.51.100.21"] },
  };
  const mismatchedData = snapshot(
    [upstream, mismatchedEntry],
    [
      {
        upstreamSegmentId: upstream.id,
        entryId: mismatchedEntry.entry.id,
        forwardId: mismatchedEntry.forwardId,
        source: "auto",
      },
    ],
  );

  assert.equal(
    buildLinearPath(buildPathModel(mismatchedData).components[0]),
    null,
  );
});

test("linear path stays compact for one hop and labels visible or unresolved endpoints", () => {
  const paused = segment({
    id: "paused-visible-hop",
    forwardId: 203,
    forwardName: "单跳转发",
    paused: true,
    linkState: "terminal",
  });
  const visibleLayout = buildLinearPath(
    buildPathModel(snapshot([paused])).components[0],
    "visible",
  );

  assert.ok(visibleLayout);
  assert.deepEqual(
    visibleLayout.items.map((item) => item.kind),
    ["node", "segment", "node"],
  );
  const pausedSegment = visibleLayout.items.find(
    (item) => item.kind === "segment",
  );
  const visibleTarget = visibleLayout.items[visibleLayout.items.length - 1];

  assert.equal(pausedSegment?.kind, "segment");
  if (pausedSegment?.kind === "segment") {
    assert.equal(pausedSegment.branch.status, "paused");
    assert.equal(pausedSegment.branch.dashed, true);
  }
  assert.equal(visibleTarget?.kind, "node");
  if (visibleTarget?.kind === "node") {
    assert.equal(visibleTarget.node.terminalLabel, "可见终点");
  }

  const unresolved = segment({
    id: "unresolved-hop",
    forwardId: 204,
    forwardName: "未解析规则",
    linkState: "unresolved",
  });
  const unresolvedLayout = buildLinearPath(
    buildPathModel(snapshot([unresolved])).components[0],
  );
  const unresolvedTarget =
    unresolvedLayout?.items[unresolvedLayout.items.length - 1];

  assert.equal(unresolvedTarget?.kind, "node");
  if (unresolvedTarget?.kind === "node") {
    assert.equal(unresolvedTarget.node.terminalLabel, "地址无效");
  }

  const ambiguous = segment({
    id: "ambiguous-hop",
    forwardId: 207,
    forwardName: "歧义规则",
    linkState: "ambiguous",
  });
  const ambiguousLayout = buildLinearPath(
    buildPathModel(snapshot([ambiguous])).components[0],
  );
  const ambiguousTarget =
    ambiguousLayout?.items[ambiguousLayout.items.length - 1];

  assert.equal(ambiguousTarget?.kind, "node");
  if (ambiguousTarget?.kind === "node") {
    assert.equal(ambiguousTarget.node.terminalLabel, "匹配多个入口");
  }
});

test("linear path projection declines shared, branching, and cyclic components", () => {
  const shared = buildPathModel(mergedSnapshot()).components[0];

  assert.equal(buildLinearPath(shared), null);

  const branch = segment({
    forwardId: 205,
    target: {
      index: 0,
      count: 2,
      host: "198.51.100.1",
      raw: "198.51.100.1:22001",
      ip: "198.51.100.1",
      port: 22001,
      kind: "ip",
      nodeId: null,
    },
  });
  const branching = buildPathModel(snapshot([branch])).components[0];

  assert.equal(buildLinearPath(branching), null);
});

test("linear path uses vertical layout for long addresses at any width", () => {
  const longAddress = segment({
    forwardId: 206,
    target: {
      index: 0,
      count: 1,
      host: "2001:db8:1234:5678:9abc:def0:1234:5678",
      raw: "[2001:db8:1234:5678:9abc:def0:1234:5678]:32443",
      ip: "2001:db8:1234:5678:9abc:def0:1234:5678",
      port: 32443,
      kind: "ip",
      nodeId: null,
    },
  });
  const layout = buildLinearPath(
    buildPathModel(snapshot([longAddress])).components[0],
  );

  assert.ok(layout);
  assert.equal(layout.wideEligible, false);
  assert.equal(canRenderLinearPathWide(layout, 1440), false);
  assert.equal(canRenderLinearPathWide(layout, 375), false);
});

test("multiple manual links share one downstream group and remain traceable", () => {
  const { a, b } = manualPathSnapshot();
  const c = segment({
    forwardId: 130,
    forwardName: "130 -> 170",
    id: "f130-n3-p10002-t0-ip:198.51.100.170:20001",
    entry: {
      id: "f130-n3-p10002",
      forwardId: 130,
      nodeId: 3,
      nodeName: "SG-01",
      ip: "192.0.2.130",
      addresses: ["192.0.2.130"],
      port: 10002,
      bindIp: "",
      wildcard: true,
      protocols: ["tcp", "udp"],
      tcpSupported: true,
    },
    target: {
      index: 0,
      count: 1,
      host: "198.51.100.170",
      raw: "198.51.100.170:20001",
      ip: "198.51.100.170",
      port: 20001,
      kind: "ip",
      nodeId: null,
    },
    linkState: "terminal",
  });
  const sharedData = snapshot(
    [a, c, b],
    [
      {
        upstreamSegmentId: a.id,
        entryId: b.entry.id,
        forwardId: b.forwardId,
        source: "manual",
        markerId: 77,
        upstreamForwardId: a.forwardId,
        upstreamTargetIndex: 0,
        upstreamTarget: "198.51.100.160:20001",
      },
      {
        upstreamSegmentId: c.id,
        entryId: b.entry.id,
        forwardId: b.forwardId,
        source: "manual",
        markerId: 78,
        upstreamForwardId: c.forwardId,
        upstreamTargetIndex: 0,
        upstreamTarget: "198.51.100.170:20001",
      },
    ],
  );
  const model = buildPathModel(sharedData);

  assert.equal(model.components.length, 1);
  assert.equal(model.totalRules, 3);
  const groups = model.components[0].levels.flatMap((level) => level.groups);

  assert.equal(
    groups.filter((group) => group.forwardIds.includes(150)).length,
    1,
  );
  assert.equal(
    groups.filter((group) => group.forwardIds.includes(120)).length,
    1,
  );
  assert.equal(
    groups.filter((group) => group.forwardIds.includes(130)).length,
    1,
  );
  assert.equal(traceUpstream(sharedData, b.entry.id).entryIds.length, 2);
});

test("target type follows managed flag, nodeId and linked compatibility", () => {
  const entryData = {
    id: "f9-n1-p31001",
    forwardId: 9,
    nodeId: 1,
    nodeName: "HK-01",
    ip: "192.0.2.1",
    addresses: ["192.0.2.1"],
    port: 31001,
    bindIp: "",
    wildcard: true,
    protocols: ["tcp", "udp"],
    tcpSupported: true,
  };
  const cases = [
    {
      target: {
        index: 0,
        count: 5,
        host: "198.51.100.1",
        raw: "198.51.100.1:80",
        ip: "198.51.100.1",
        port: 80,
        kind: "ip" as const,
        nodeId: null,
        managed: true,
      },
      linkState: "terminal" as const,
      expected: true,
    },
    {
      target: {
        index: 1,
        count: 5,
        host: "198.51.100.2",
        raw: "198.51.100.2:81",
        ip: "198.51.100.2",
        port: 81,
        kind: "ip" as const,
        nodeId: 2,
      },
      linkState: "terminal" as const,
      expected: true,
    },
    {
      target: {
        index: 2,
        count: 5,
        host: "198.51.100.3",
        raw: "198.51.100.3:82",
        ip: "198.51.100.3",
        port: 82,
        kind: "ip" as const,
        nodeId: null,
      },
      linkState: "linked" as const,
      expected: true,
    },
    {
      target: {
        index: 3,
        count: 5,
        host: "198.51.100.4",
        raw: "198.51.100.4:83",
        ip: "198.51.100.4",
        port: 83,
        kind: "ip" as const,
        nodeId: null,
        managed: false,
        externalNodeId: "ext:198.51.100.4",
      },
      linkState: "terminal" as const,
      expected: false,
    },
    {
      target: {
        index: 4,
        count: 5,
        host: "198.51.100.5",
        raw: "198.51.100.5:84",
        ip: "198.51.100.5",
        port: 84,
        kind: "ip" as const,
        nodeId: null,
        managed: false,
        externalNodeId: "ext:198.51.100.5",
      },
      linkState: "linked" as const,
      expected: false,
    },
  ];
  const segments = cases.map((item, index) =>
    segment({
      id: `f9-n1-p31001-t${index}-ip:${item.target.ip}:${item.target.port}`,
      forwardId: 9,
      forwardName: "target type rule",
      entry: entryData,
      target: item.target,
      linkState: item.linkState,
    }),
  );
  const model = buildPathModel(snapshot(segments));
  const branches = model.components[0].levels[0].groups[0].members[0].branches;

  assert.equal(branches.length, cases.length);
  assert.deepEqual(
    branches.map((branch) => branch.targetManaged),
    cases.map((item) => item.expected),
  );
});

test("stale links to revoked visible segments keep the path model valid", () => {
  const upstream = segment({
    id: "visible-upstream",
    forwardId: 21,
    forwardName: "visible upstream",
    linkState: "linked",
  });
  const data = snapshot(
    [upstream],
    [
      {
        upstreamSegmentId: upstream.id,
        entryId: "removed-entry",
        forwardId: 22,
      },
      {
        upstreamSegmentId: "removed-upstream",
        entryId: upstream.entry.id,
        forwardId: 21,
      },
    ],
  );
  const model = buildPathModel(data);

  assert.equal(model.totalRules, 1);
  assert.equal(model.components.length, 1);
  const members = model.components[0].levels.flatMap((level) =>
    level.groups.flatMap((group) => group.members),
  );

  assert.deepEqual(
    members.map((member) => member.forwardId),
    [21],
  );
  assert.equal(members[0].branches[0].downstreamEntryId, undefined);
  assert.deepEqual(traceDownstream(data, upstream.entry.id).entryIds, []);
  assert.deepEqual(traceUpstream(data, upstream.entry.id).entryIds, []);
});

test("flowNodeKind distinguishes server entries and targets from external targets", () => {
  const serverSegment = segment({
    forwardId: 401,
    target: {
      index: 0,
      count: 1,
      host: "192.0.2.50",
      raw: "192.0.2.50:31001",
      ip: "192.0.2.50",
      port: 31001,
      kind: "ip",
      nodeId: 2,
    },
  });
  const externalSegment = segment({
    forwardId: 402,
    target: {
      index: 0,
      count: 1,
      host: "203.0.113.50",
      raw: "203.0.113.50:443",
      ip: "203.0.113.50",
      port: 443,
      kind: "ip",
      nodeId: null,
    },
  });
  const model = buildPathModel(snapshot([serverSegment, externalSegment]));
  const groups = model.components.flatMap((component) =>
    component.levels.flatMap((level) => level.groups),
  );
  const serverMember = groups.find((group) => group.forwardIds.includes(401))!
    .members[0];
  const externalMember = groups.find((group) => group.forwardIds.includes(402))!
    .members[0];

  assert.equal(
    flowNodeKind({ nodeName: "HK-01", address: "", member: serverMember }),
    "server",
  );
  assert.equal(
    flowNodeKind({
      nodeName: "服务器目标",
      address: "",
      branch: serverMember.branches[0],
    }),
    "server",
  );
  assert.equal(
    flowNodeKind({
      nodeName: "外部目标",
      address: "",
      branch: externalMember.branches[0],
    }),
    "external",
  );
  assert.equal(flowNodeKind({ nodeName: "默认", address: "" }), "server");
});

test("three or more entries merging into one shared downstream project as one merged flow", () => {
  const sharedEntry = {
    id: "f600-n3-p22001",
    forwardId: 600,
    nodeId: 3,
    nodeName: "JP-01",
    ip: "198.51.100.8",
    addresses: ["198.51.100.8"],
    port: 22001,
    bindIp: "",
    wildcard: true,
    protocols: ["tcp", "udp"],
    tcpSupported: true,
  };
  const sources = [1, 2, 3, 4].map((index) => {
    const entryId = `f${500 + index}-n1-p${32000 + index}`;

    return segment({
      forwardId: 500 + index,
      forwardName: `upstream ${index}`,
      id: `${entryId}-t0-ip:198.51.100.8:22001`,
      entry: {
        id: entryId,
        forwardId: 500 + index,
        nodeId: 1,
        nodeName: "HK-01",
        ip: "192.0.2.1",
        addresses: ["192.0.2.1"],
        port: 32000 + index,
        bindIp: "",
        wildcard: true,
        protocols: ["tcp", "udp"],
        tcpSupported: true,
      },
      target: {
        index: 0,
        count: 1,
        host: "198.51.100.8",
        raw: "198.51.100.8:22001",
        ip: "198.51.100.8",
        port: 22001,
        kind: "ip",
        nodeId: 3,
      },
      linkState: "linked",
    });
  });
  const shared = segment({
    forwardId: 600,
    forwardName: "shared",
    id: "f600-n3-p22001-t0-ip:203.0.113.9:443",
    entry: sharedEntry,
    target: {
      index: 0,
      count: 1,
      host: "203.0.113.9",
      raw: "203.0.113.9:443",
      ip: "203.0.113.9",
      port: 443,
      kind: "ip",
      nodeId: 4,
    },
    linkState: "terminal",
  });
  const links = sources.map((source) => ({
    upstreamSegmentId: source.id,
    entryId: sharedEntry.id,
    forwardId: 600,
  }));
  const model = buildPathModel(snapshot([...sources, shared], links));

  assert.equal(model.components.length, 1);
  const layout = buildMergedPath(model.components[0]);

  assert.ok(layout);
  assert.equal(layout.sources.length, 4);
  assert.deepEqual(
    layout.sources.map((source) => source.member.forwardName),
    ["upstream 1", "upstream 2", "upstream 3", "upstream 4"],
  );
  assert.equal(layout.shared.forwardId, 600);
  assert.equal(buildLinearPath(model.components[0]), null);
});
