import type {
  NetworkEntryApiItem,
  NetworkLinkApiItem,
  NetworkNodeApiItem,
  NetworkSegmentApiItem,
  NetworkSegmentResultApiItem,
  NetworkSnapshotApiData,
} from "../../api/types.ts";

import { normalizeLatencyResultExpiry } from "./latency-result.ts";

export type SegmentDisplayStatus =
  | "untested"
  | "ok"
  | "timeout"
  | "failed"
  | "busy"
  | "expired"
  | "paused"
  | "offline"
  | "unsupported";

export interface SegmentDisplay {
  status: SegmentDisplayStatus;
  label: string;
  latencyText: string;
  dashed: boolean;
  offline: boolean;
  tone: "ok" | "danger" | "warning" | "muted";
}

export interface PathBranch {
  segment: NetworkSegmentApiItem;
  result?: NetworkSegmentResultApiItem;
  status: SegmentDisplayStatus;
  label: string;
  latencyText: string;
  tone: SegmentDisplay["tone"];
  dashed: boolean;
  offline: boolean;
  pending: boolean;
  cycleTarget: boolean;
  targetLabel: string;
  targetAddress: string;
  targetManaged: boolean;
  ixEntry: boolean;
  downstreamEntryId?: string;
  downstreamNodeName?: string;
  manual: boolean;
  markerId?: number;
  linkSource?: "auto" | "manual";
  upstreamForwardId?: number;
  upstreamTargetIndex?: number;
  upstreamTarget?: string;
}

export interface PathRuleEntry {
  entryId: string;
  forwardId: number;
  forwardName: string;
  entry: NetworkEntryApiItem;
  tunnelName: string;
  strategy: string;
  strategyLabel: string;
  isBranching: boolean;
  paused: boolean;
  offline: boolean;
  branches: PathBranch[];
}

export interface PathNodeGroup {
  key: string;
  kind: "entry" | "cycle";
  stage: "entry" | "relay" | "landing" | "direct" | "pending" | "cycle";
  entryIds: string[];
  forwardIds: number[];
  isCycle: boolean;
  members: PathRuleEntry[];
}

export interface PathLevel {
  index: number;
  groups: PathNodeGroup[];
}

export interface PathComponent {
  id: string;
  levels: PathLevel[];
  hasCycle: boolean;
  cycleEntryIds: string[];
  ruleCount: number;
  firstSegmentIndex: number;
}

export interface PathModel {
  totalRules: number;
  components: PathComponent[];
}

export interface PathOptions {
  filterForwardIds?: Set<number>;
}

interface SnapshotIndex {
  snapshot: NetworkSnapshotApiData;
  segmentById: Map<string, NetworkSegmentApiItem>;
  segmentOrder: Map<string, number>;
  entryOrder: Map<string, number>;
  entryIds: string[];
  segmentsByEntry: Map<string, NetworkSegmentApiItem[]>;
  linksBySegment: Map<string, NetworkLinkApiItem>;
  incomingLinksByEntry: Map<string, NetworkLinkApiItem[]>;
  nodesById: Map<number, NetworkNodeApiItem>;
}

export function isManualLink(link: NetworkLinkApiItem | undefined): boolean {
  return Boolean(link && (link.source === "manual" || link.markerId != null));
}

export function formatHostPort(host: string, port: number): string {
  const trimmed = (host || "").trim().replace(/^\[|\]$/g, "");

  if (!trimmed) return "";
  if (!port) return trimmed;

  return trimmed.includes(":") ? `[${trimmed}]:${port}` : `${trimmed}:${port}`;
}

export function formatLatencyText(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1) return "小于 1 ms";

  return `${Math.round(ms)} ms`;
}

export function resolveSegmentDisplay(
  segment: NetworkSegmentApiItem,
  result: NetworkSegmentResultApiItem | undefined,
  nodesById: Map<number, NetworkNodeApiItem>,
): SegmentDisplay {
  const sourceNode = nodesById.get(segment.entry.nodeId);
  const targetNode =
    segment.target.nodeId != null
      ? nodesById.get(segment.target.nodeId)
      : undefined;
  const offline =
    (sourceNode !== undefined && sourceNode.status !== 1) ||
    (targetNode !== undefined && targetNode.status !== 1);

  const effectiveResult = result
    ? normalizeLatencyResultExpiry(result)
    : undefined;
  let status: SegmentDisplayStatus =
    effectiveResult?.status && isDisplayStatus(effectiveResult.status)
      ? effectiveResult.status
      : "untested";

  if (segment.paused || status === "paused") {
    status = "paused";
  } else if (offline || status === "offline") {
    status = "offline";
  } else if (!segment.tcpSupported || status === "unsupported") {
    status = "unsupported";
  }

  const labelMap: Record<SegmentDisplayStatus, string> = {
    untested: "—",
    ok: "—",
    timeout: "超时",
    failed: "检测失败",
    busy: "检测繁忙",
    expired: "已过期",
    paused: "暂停",
    offline: "离线",
    unsupported: "不支持 TCP 检测",
  };
  const latencyText =
    status === "ok" && typeof effectiveResult?.latencyMs === "number"
      ? formatLatencyText(effectiveResult.latencyMs)
      : labelMap[status];
  const label = status === "ok" ? latencyText : labelMap[status];
  const tone: SegmentDisplay["tone"] =
    status === "ok"
      ? "ok"
      : status === "timeout" || status === "failed"
        ? "danger"
        : status === "busy" || status === "paused"
          ? "warning"
          : "muted";

  return {
    status,
    label,
    latencyText,
    dashed: status === "paused" || segment.paused,
    offline: status === "offline",
    tone,
  };
}

function isDisplayStatus(value: string): value is SegmentDisplayStatus {
  return [
    "untested",
    "ok",
    "timeout",
    "failed",
    "busy",
    "expired",
    "paused",
    "offline",
    "unsupported",
  ].includes(value);
}

function indexSnapshot(snapshot: NetworkSnapshotApiData): SnapshotIndex {
  const segmentById = new Map<string, NetworkSegmentApiItem>();
  const segmentOrder = new Map<string, number>();
  const entryOrder = new Map<string, number>();
  const entryIds: string[] = [];
  const segmentsByEntry = new Map<string, NetworkSegmentApiItem[]>();
  const linksBySegment = new Map<string, NetworkLinkApiItem>();
  const incomingLinksByEntry = new Map<string, NetworkLinkApiItem[]>();
  const nodesById = new Map<number, NetworkNodeApiItem>();

  for (const node of snapshot.nodes ?? []) {
    nodesById.set(node.id, node);
  }
  (snapshot.segments ?? []).forEach((seg, index) => {
    segmentById.set(seg.id, seg);
    if (!segmentOrder.has(seg.id)) segmentOrder.set(seg.id, index);
    const entryId = seg.entry.id;

    if (!entryOrder.has(entryId)) {
      entryOrder.set(entryId, index);
      entryIds.push(entryId);
    }
    const list = segmentsByEntry.get(entryId) ?? [];

    list.push(seg);
    segmentsByEntry.set(entryId, list);
  });
  for (const link of snapshot.links ?? []) {
    // Links left over from a revoked or deleted visible segment must not
    // introduce entries that have no visible segments.
    if (!segmentById.has(link.upstreamSegmentId)) continue;
    if (!segmentsByEntry.has(link.entryId)) continue;
    if (!linksBySegment.has(link.upstreamSegmentId)) {
      linksBySegment.set(link.upstreamSegmentId, link);
    }
    const incoming = incomingLinksByEntry.get(link.entryId) ?? [];

    incoming.push(link);
    incomingLinksByEntry.set(link.entryId, incoming);
  }

  return {
    snapshot,
    segmentById,
    segmentOrder,
    entryOrder,
    entryIds,
    segmentsByEntry,
    linksBySegment,
    incomingLinksByEntry,
    nodesById,
  };
}

function stronglyConnectedComponents(
  entryIds: string[],
  adjacency: Map<string, string[]>,
): string[][] {
  let index = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const result: string[][] = [];

  const visit = (start: string) => {
    // Iterative Tarjan to stay safe for very deep graphs.
    const frames: Array<{ node: string; next: number }> = [
      { node: start, next: 0 },
    ];

    indices.set(start, index);
    lowlink.set(start, index);
    index += 1;
    stack.push(start);
    onStack.add(start);

    while (frames.length > 0) {
      const frame = frames[frames.length - 1];
      const neighbors = adjacency.get(frame.node) ?? [];

      if (frame.next < neighbors.length) {
        const next = neighbors[frame.next];

        frame.next += 1;
        if (!indices.has(next)) {
          indices.set(next, index);
          lowlink.set(next, index);
          index += 1;
          stack.push(next);
          onStack.add(next);
          frames.push({ node: next, next: 0 });
        } else if (onStack.has(next)) {
          lowlink.set(
            frame.node,
            Math.min(lowlink.get(frame.node)!, indices.get(next)!),
          );
        }
        continue;
      }
      frames.pop();
      if (frames.length > 0) {
        const parent = frames[frames.length - 1].node;

        lowlink.set(
          parent,
          Math.min(lowlink.get(parent)!, lowlink.get(frame.node)!),
        );
      }
      if (lowlink.get(frame.node) === indices.get(frame.node)) {
        const component: string[] = [];

        while (stack.length > 0) {
          const item = stack.pop()!;

          onStack.delete(item);
          component.push(item);
          if (item === frame.node) break;
        }
        result.push(component);
      }
    }
  };

  for (const id of entryIds) {
    if (!indices.has(id)) visit(id);
  }

  return result;
}

function formatTargetLabel(segment: NetworkSegmentApiItem): string {
  const target = segment.target;

  if (!target) return "";

  return target.raw || formatHostPort(target.host, target.port);
}

function formatTargetAddress(segment: NetworkSegmentApiItem): string {
  const target = segment.target;

  if (!target) return "";
  if (target.ip) return formatHostPort(target.ip, target.port);

  return formatHostPort(target.host, target.port) || target.raw || "";
}

export function isManagedTargetSegment(segment: {
  target?: {
    nodeId?: number | null;
    managed?: boolean;
    externalNodeId?: string | null;
  } | null;
  linkState?: string;
}): boolean {
  const targetNodeId =
    typeof segment.target?.nodeId === "number" && segment.target.nodeId > 0
      ? segment.target.nodeId
      : null;
  const explicitExternalId = segment.target?.externalNodeId?.trim() ?? "";

  return (
    targetNodeId != null ||
    segment.target?.managed === true ||
    (segment.linkState === "linked" && !explicitExternalId)
  );
}

function buildRuleEntry(
  index: SnapshotIndex,
  entryId: string,
  sccOf: Map<string, number>,
  cycleForEntry: boolean,
): PathRuleEntry {
  const segments = index.segmentsByEntry.get(entryId) ?? [];
  const first = segments[0];
  const entry = first.entry;
  const nodesById = index.nodesById;
  const sourceNode = nodesById.get(entry.nodeId);
  const branches: PathBranch[] = segments.map((segment) => {
    const result = index.snapshot.results?.[segment.id];
    const display = resolveSegmentDisplay(segment, result, nodesById);
    const link = index.linksBySegment.get(segment.id);
    const downstreamEntryId = link?.entryId;
    const manual = isManualLink(link);
    const cycleTarget =
      cycleForEntry &&
      downstreamEntryId !== undefined &&
      sccOf.get(downstreamEntryId) === sccOf.get(entryId);
    const downstreamSegment = downstreamEntryId
      ? (index.segmentsByEntry.get(downstreamEntryId) ?? [])[0]
      : undefined;

    return {
      segment,
      result,
      status: display.status,
      label: display.label,
      latencyText: display.latencyText,
      tone: display.tone,
      dashed: display.dashed,
      offline: display.offline,
      pending:
        !downstreamEntryId &&
        (segment.linkState === "ambiguous" ||
          segment.linkState === "unresolved"),
      cycleTarget,
      targetLabel: formatTargetLabel(segment),
      targetAddress: formatTargetAddress(segment),
      targetManaged: isManagedTargetSegment(segment),
      ixEntry: segment.target?.ixEntry === true,
      downstreamEntryId,
      downstreamNodeName: downstreamSegment?.entry.nodeName,
      manual,
      markerId: link?.markerId,
      linkSource: link?.source,
      upstreamForwardId: link?.upstreamForwardId,
      upstreamTargetIndex: link?.upstreamTargetIndex,
      upstreamTarget: link?.upstreamTarget,
    };
  });
  const strategy = (first.strategy || "round").toLowerCase();
  const configuredTargetCount = Math.max(
    first.target?.count ?? 1,
    new Set(segments.map((segment) => segment.target?.index ?? 0)).size,
  );

  return {
    entryId,
    forwardId: first.forwardId,
    forwardName: first.forwardName,
    entry,
    tunnelName: first.tunnelName,
    strategy,
    strategyLabel: strategy === "hash" ? "IP 哈希" : "轮询",
    isBranching: configuredTargetCount > 1,
    paused: segments.length > 0 && segments.every((s) => s.paused),
    offline: sourceNode !== undefined && sourceNode.status !== 1,
    branches,
  };
}

export function buildPathModel(
  snapshot: NetworkSnapshotApiData,
  options: PathOptions = {},
): PathModel {
  const index = indexSnapshot(snapshot);
  const adjacency = new Map<string, string[]>();
  const selfLoop = new Set<string>();

  for (const entryId of index.entryIds) {
    const targets: string[] = [];

    for (const segment of index.segmentsByEntry.get(entryId) ?? []) {
      const link = index.linksBySegment.get(segment.id);

      if (!link) continue;
      if (link.entryId === entryId) selfLoop.add(entryId);
      if (!targets.includes(link.entryId)) targets.push(link.entryId);
    }
    adjacency.set(entryId, targets);
  }
  const sccs = stronglyConnectedComponents(index.entryIds, adjacency);

  // Stable SCC ordering: by earliest entry appearance.
  sccs.sort(
    (a, b) =>
      Math.min(...a.map((id) => index.entryOrder.get(id) ?? 0)) -
      Math.min(...b.map((id) => index.entryOrder.get(id) ?? 0)),
  );
  const sccOf = new Map<string, number>();

  sccs.forEach((members, i) => {
    for (const entryId of members) sccOf.set(entryId, i);
  });
  const sccIsCycle = sccs.map(
    (members) => members.length > 1 || members.some((id) => selfLoop.has(id)),
  );
  const sccOrder = sccs.map((members) =>
    Math.min(...members.map((id) => index.entryOrder.get(id) ?? 0)),
  );

  // Condensation edges between SCCs.
  const sccSucc = new Map<number, Set<number>>();
  const sccPred = new Map<number, Set<number>>();

  for (let i = 0; i < sccs.length; i += 1) {
    sccSucc.set(i, new Set());
    sccPred.set(i, new Set());
  }
  for (const entryId of index.entryIds) {
    const from = sccOf.get(entryId)!;

    for (const target of adjacency.get(entryId) ?? []) {
      const to = sccOf.get(target)!;

      if (from === to) continue;
      sccSucc.get(from)!.add(to);
      sccPred.get(to)!.add(from);
    }
  }

  // Longest-path levels over the condensation DAG.
  const indegree = new Map<number, number>();

  for (let i = 0; i < sccs.length; i += 1) {
    indegree.set(i, sccPred.get(i)!.size);
  }
  const ready = Array.from(indegree.entries())
    .filter(([, degree]) => degree === 0)
    .map(([i]) => i)
    .sort((a, b) => sccOrder[a] - sccOrder[b]);
  const level = new Map<number, number>();

  for (const i of ready) level.set(i, 0);
  while (ready.length > 0) {
    const cur = ready.shift()!;
    const curLevel = level.get(cur) ?? 0;

    for (const next of Array.from(sccSucc.get(cur) ?? []).sort(
      (a, b) => sccOrder[a] - sccOrder[b],
    )) {
      level.set(next, Math.max(level.get(next) ?? 0, curLevel + 1));
      const remaining = (indegree.get(next) ?? 0) - 1;

      indegree.set(next, remaining);
      if (remaining === 0) {
        ready.push(next);
        ready.sort((a, b) => sccOrder[a] - sccOrder[b]);
      }
    }
  }
  // Should not happen with SCC condensation, but keep every SCC visible.
  for (let i = 0; i < sccs.length; i += 1) {
    if (!level.has(i)) level.set(i, 0);
  }

  // Connected components of the condensation graph (undirected).
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    let cur = x;

    while (parent.get(cur) !== cur) {
      const next = parent.get(cur)!;

      parent.set(cur, parent.get(next)!);
      cur = next;
    }

    return cur;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);

    if (ra !== rb) parent.set(rb, ra);
  };

  for (let i = 0; i < sccs.length; i += 1) parent.set(i, i);
  for (const [from, targets] of sccSucc.entries()) {
    for (const to of targets) union(from, to);
  }
  const byRoot = new Map<number, number[]>();

  for (let i = 0; i < sccs.length; i += 1) {
    const root = find(i);
    const list = byRoot.get(root) ?? [];

    list.push(i);
    byRoot.set(root, list);
  }

  const components: PathComponent[] = [];

  for (const [root, sccIds] of byRoot.entries()) {
    const allSegments: NetworkSegmentApiItem[] = [];

    for (const sccId of sccIds) {
      for (const entryId of sccs[sccId]) {
        allSegments.push(...(index.segmentsByEntry.get(entryId) ?? []));
      }
    }
    if (
      options.filterForwardIds &&
      !allSegments.some((seg) => options.filterForwardIds!.has(seg.forwardId))
    ) {
      continue;
    }
    const groupByLevel = new Map<number, PathNodeGroup[]>();

    for (const sccId of sccIds) {
      const members = sccs[sccId];
      const cycle = sccIsCycle[sccId];
      const ruleEntries = members.map((entryId) =>
        buildRuleEntry(index, entryId, sccOf, cycle),
      );
      const forwardIds = Array.from(
        new Set(ruleEntries.map((entry) => entry.forwardId)),
      );
      const hasUpstream = sccPred.get(sccId)!.size > 0;
      const hasDownstream = sccSucc.get(sccId)!.size > 0;
      const reachesLanding = ruleEntries.some((entry) =>
        entry.branches.some(
          (branch) =>
            branch.segment.linkState === "terminal" &&
            !branch.downstreamEntryId,
        ),
      );
      let stage: PathNodeGroup["stage"] = hasUpstream ? "pending" : "entry";

      if (cycle) stage = "cycle";
      else if (hasDownstream) stage = hasUpstream ? "relay" : "entry";
      else if (reachesLanding) stage = hasUpstream ? "landing" : "direct";

      const group: PathNodeGroup = {
        key: cycle ? `cycle:${sccId}` : members[0],
        kind: cycle ? "cycle" : "entry",
        stage,
        entryIds: members,
        forwardIds,
        isCycle: cycle,
        members: ruleEntries,
      };
      const lvl = level.get(sccId) ?? 0;
      const list = groupByLevel.get(lvl) ?? [];

      list.push(group);
      groupByLevel.set(lvl, list);
    }
    const levels: PathLevel[] = Array.from(groupByLevel.entries())
      .sort(([a], [b]) => a - b)
      .map(([levelIndex, groups]) => ({
        index: levelIndex,
        groups: groups.sort((a, b) => {
          const orderA = Math.min(
            ...a.entryIds.map((id) => index.entryOrder.get(id) ?? 0),
          );
          const orderB = Math.min(
            ...b.entryIds.map((id) => index.entryOrder.get(id) ?? 0),
          );

          return orderA - orderB;
        }),
      }));
    const hasCycle = sccIds.some((id) => sccIsCycle[id]);
    const cycleEntryIds = sccIds
      .filter((id) => sccIsCycle[id])
      .flatMap((id) => sccs[id]);
    const firstSegmentIndex = Math.min(
      ...allSegments.map((seg) => index.segmentOrder.get(seg.id) ?? 0),
    );
    const ruleCount = new Set(allSegments.map((seg) => seg.forwardId)).size;

    components.push({
      id: `component:${root}`,
      levels,
      hasCycle,
      cycleEntryIds,
      ruleCount,
      firstSegmentIndex,
    });
  }
  components.sort((a, b) => a.firstSegmentIndex - b.firstSegmentIndex);
  const includedForwardIds = new Set<number>();

  for (const component of components) {
    for (const level of component.levels) {
      for (const group of level.groups) {
        for (const forwardId of group.forwardIds) {
          includedForwardIds.add(forwardId);
        }
      }
    }
  }
  const totalRules = includedForwardIds.size;

  return { totalRules, components };
}

export interface PathFlowNode {
  entryId?: string;
  member?: PathRuleEntry;
  branch?: PathBranch;
  nodeName: string;
  address: string;
  countryCode?: string;
  countrySource?: string;
  traceEntryId?: string;
  terminalLabel?: string;
}

export function flowNodeKind(node: PathFlowNode): "server" | "external" {
  if (node.member) return "server";
  if (node.branch) return node.branch.targetManaged ? "server" : "external";

  return "server";
}

export type PathFlowItem =
  | { kind: "node"; node: PathFlowNode }
  | { kind: "segment"; member: PathRuleEntry; branch: PathBranch }
  | {
      kind: "manual";
      upstream: PathRuleEntry;
      downstream: PathRuleEntry;
      branch: PathBranch;
    };

export interface LinearPathLayout {
  items: PathFlowItem[];
  wideEligible: boolean;
  requiredWidth: number;
}

export interface MergedPathSource {
  member: PathRuleEntry;
  branch: PathBranch;
  entryNode: PathFlowNode;
}

export interface MergedPathLayout {
  sources: MergedPathSource[];
  shared: PathRuleEntry;
  tailItems: PathFlowItem[];
  wideEligible: boolean;
  requiredWidth: number;
}

function normalizedAddress(value: string): string {
  return value
    .trim()
    .replace(/^\[|\]$/g, "")
    .toLowerCase();
}

function branchMatchesEntry(branch: PathBranch, entry: PathRuleEntry): boolean {
  const target = branch.segment.target;
  const targetIP = normalizedAddress(target.ip || target.host);

  return (
    targetIP !== "" &&
    target.port === entry.entry.port &&
    [entry.entry.ip, ...entry.entry.addresses].some(
      (address) => normalizedAddress(address) === targetIP,
    )
  );
}

function entryFlowNode(
  entry: PathRuleEntry,
  address = formatHostPort(entry.entry.ip, entry.entry.port),
): PathFlowNode {
  return {
    entryId: entry.entryId,
    member: entry,
    nodeName: entry.entry.nodeName,
    address,
    countryCode: entry.entry.countryCode,
    countrySource: entry.entry.countrySource,
    traceEntryId: entry.entryId,
  };
}

function targetFlowNode(
  branch: PathBranch,
  terminalLabel?: string,
): PathFlowNode {
  return {
    branch,
    nodeName: branch.ixEntry
      ? "IX 入口"
      : branch.targetManaged
        ? "服务器目标"
        : "外部目标",
    address: branch.targetAddress || branch.targetLabel,
    countryCode: branch.segment.target.countryCode,
    countrySource: branch.segment.target.countrySource,
    traceEntryId: branch.segment.entry.id,
    terminalLabel,
  };
}

function terminalPathLabel(
  branch: PathBranch,
  scope: NetworkSnapshotApiData["scope"],
): string {
  if (branch.pending) {
    if (branch.segment.linkState === "unresolved") return "地址无效";
    if (branch.segment.linkState === "ambiguous") return "匹配多个入口";

    return "待确认";
  }

  return scope === "visible" ? "可见终点" : "已知终点";
}

function buildLinearItems(
  members: PathRuleEntry[],
  scope: NetworkSnapshotApiData["scope"],
): PathFlowItem[] {
  const items: PathFlowItem[] = [
    { kind: "node", node: entryFlowNode(members[0]) },
  ];

  members.forEach((member, index) => {
    const branch = member.branches[0];
    const next = members[index + 1];

    items.push({ kind: "segment", member, branch });
    if (!next) {
      items.push({
        kind: "node",
        node: targetFlowNode(branch, terminalPathLabel(branch, scope)),
      });

      return;
    }
    if (branch.manual) {
      items.push({ kind: "node", node: targetFlowNode(branch) });
      items.push({
        kind: "manual",
        upstream: member,
        downstream: next,
        branch,
      });
      items.push({ kind: "node", node: entryFlowNode(next) });

      return;
    }

    // The target and next entry are the same configured endpoint, so show it once.
    items.push({
      kind: "node",
      node: entryFlowNode(next, branch.targetAddress || branch.targetLabel),
    });
  });

  return items;
}

function estimateFlowWidth(items: PathFlowItem[]): number {
  return items.reduce(
    (width, item) => {
      if (item.kind === "node") return width + 160;
      if (item.kind === "segment") return width + 112;

      return width + 144;
    },
    Math.max(0, items.length - 1) * 8,
  );
}

/** Project an unambiguous one-entry-per-level path into ordered nodes and real links. */
export function buildLinearPath(
  component: PathComponent,
  scope: NetworkSnapshotApiData["scope"] = "full",
): LinearPathLayout | null {
  if (component.hasCycle || component.levels.length === 0) return null;

  const members: PathRuleEntry[] = [];

  for (const level of component.levels) {
    if (level.groups.length !== 1) return null;
    const group = level.groups[0];

    if (group.kind === "cycle" || group.members.length !== 1) return null;
    const member = group.members[0];

    if (member.isBranching || member.branches.length !== 1) return null;
    members.push(member);
  }

  for (let index = 0; index < members.length; index += 1) {
    const branch = members[index].branches[0];
    const next = members[index + 1];

    if (next) {
      if (branch.downstreamEntryId !== next.entryId) return null;
      if (!branch.manual && !branchMatchesEntry(branch, next)) return null;
    } else if (branch.downstreamEntryId) {
      return null;
    }
  }

  const items = buildLinearItems(members, scope);
  const nodes = items.flatMap((item) =>
    item.kind === "node" ? [item.node] : [],
  );

  return {
    items,
    wideEligible: nodes.every(
      (node) => node.address.length <= 34 && node.nodeName.length <= 24,
    ),
    requiredWidth: estimateFlowWidth(items),
  };
}

export function canRenderLinearPathWide(
  layout: LinearPathLayout,
  containerWidth: number,
): boolean {
  return layout.wideEligible && containerWidth >= layout.requiredWidth;
}

/**
 * Project multiple source rules converging into one shared downstream rule.
 * The shared entry is drawn once, followed by the downstream rule's linear tail.
 */
export function buildMergedPath(
  component: PathComponent,
  scope: NetworkSnapshotApiData["scope"] = "full",
): MergedPathLayout | null {
  if (component.hasCycle || component.levels.length < 2) return null;

  const sourceLevel = component.levels[0];

  if (sourceLevel.groups.length < 2) return null;
  const sources: MergedPathSource[] = [];
  let sharedEntryId: string | undefined;

  for (const group of sourceLevel.groups) {
    if (group.kind === "cycle" || group.members.length !== 1) return null;
    const member = group.members[0];

    if (member.isBranching || member.branches.length !== 1) return null;
    const branch = member.branches[0];

    if (!branch.downstreamEntryId) return null;
    if (sharedEntryId && branch.downstreamEntryId !== sharedEntryId)
      return null;
    sharedEntryId = branch.downstreamEntryId;
    sources.push({ member, branch, entryNode: entryFlowNode(member) });
  }
  if (!sharedEntryId || sources.length < 2) return null;

  const sharedLevel = component.levels[1];

  if (sharedLevel.groups.length !== 1) return null;
  const sharedGroup = sharedLevel.groups[0];

  if (sharedGroup.kind === "cycle" || sharedGroup.members.length !== 1) {
    return null;
  }
  const shared = sharedGroup.members[0];

  if (shared.entryId !== sharedEntryId) return null;
  if (shared.isBranching || shared.branches.length !== 1) return null;

  for (const source of sources) {
    if (!source.branch.manual && !branchMatchesEntry(source.branch, shared)) {
      return null;
    }
  }

  const tailMembers: PathRuleEntry[] = [shared];

  for (let index = 2; index < component.levels.length; index += 1) {
    const level = component.levels[index];

    if (level.groups.length !== 1) return null;
    const group = level.groups[0];

    if (group.kind === "cycle" || group.members.length !== 1) return null;
    const member = group.members[0];

    if (member.isBranching || member.branches.length !== 1) return null;
    tailMembers.push(member);
  }

  for (let index = 0; index < tailMembers.length; index += 1) {
    const branch = tailMembers[index].branches[0];
    const next = tailMembers[index + 1];

    if (next) {
      if (branch.downstreamEntryId !== next.entryId) return null;
      if (!branch.manual && !branchMatchesEntry(branch, next)) return null;
    } else if (branch.downstreamEntryId) {
      return null;
    }
  }

  const tailItems = buildLinearItems(tailMembers, scope);
  const tailNodes = tailItems.flatMap((item) =>
    item.kind === "node" ? [item.node] : [],
  );
  const allNodes = [...sources.map((source) => source.entryNode), ...tailNodes];

  return {
    sources,
    shared,
    tailItems,
    wideEligible: allNodes.every(
      (node) => node.address.length <= 34 && node.nodeName.length <= 24,
    ),
    requiredWidth: 256 + 32 + 16 + estimateFlowWidth(tailItems),
  };
}

export function canRenderMergedPathWide(
  layout: MergedPathLayout,
  containerWidth: number,
): boolean {
  return layout.wideEligible && containerWidth >= layout.requiredWidth;
}

export interface LimitedPathModel {
  model: PathModel;
  hiddenRuleCount: number;
  shownMemberCount: number;
}

/**
 * Bound rendered path entries while prioritizing actionable filter matches.
 * Remaining budget keeps surrounding path context so hierarchy stays readable.
 */
export function limitPathModel(
  model: PathModel,
  maxEntries: number,
  filterForwardIds?: Set<number>,
): LimitedPathModel {
  const budget = Math.max(0, Math.floor(maxEntries));

  type LocatedMember = {
    component: number;
    level: number;
    group: number;
    member: number;
    entry: PathRuleEntry;
  };
  const located: LocatedMember[] = [];

  model.components.forEach((component, componentIndex) => {
    component.levels.forEach((level, levelIndex) => {
      level.groups.forEach((group, groupIndex) => {
        group.members.forEach((entry, memberIndex) => {
          located.push({
            component: componentIndex,
            level: levelIndex,
            group: groupIndex,
            member: memberIndex,
            entry,
          });
        });
      });
    });
  });

  const prioritized: LocatedMember[] = [];
  const context: LocatedMember[] = [];

  for (const item of located) {
    if (
      filterForwardIds &&
      filterForwardIds.size > 0 &&
      filterForwardIds.has(item.entry.forwardId)
    ) {
      prioritized.push(item);
    } else {
      context.push(item);
    }
  }
  const ordered = [...prioritized, ...context];
  const selected = ordered.slice(0, budget);
  const selectedKeys = new Set(
    selected.map(
      (item) => `${item.component}:${item.level}:${item.group}:${item.member}`,
    ),
  );
  const shownForwardIds = new Set<number>();

  const components: PathComponent[] = [];

  model.components.forEach((component, componentIndex) => {
    const levels: PathLevel[] = [];

    component.levels.forEach((level, levelIndex) => {
      const groups: PathNodeGroup[] = [];

      level.groups.forEach((group, groupIndex) => {
        const members = group.members.filter((_, memberIndex) => {
          const key = `${componentIndex}:${levelIndex}:${groupIndex}:${memberIndex}`;

          if (!selectedKeys.has(key)) return false;
          shownForwardIds.add(group.members[memberIndex].forwardId);

          return true;
        });

        if (members.length > 0) {
          groups.push({ ...group, members });
        }
      });
      if (groups.length > 0) {
        levels.push({ ...level, groups });
      }
    });
    if (levels.length > 0) {
      components.push({ ...component, levels });
    }
  });

  return {
    model: { ...model, components },
    hiddenRuleCount: Math.max(0, model.totalRules - shownForwardIds.size),
    shownMemberCount: selected.length,
  };
}

export function traceUpstream(
  snapshot: NetworkSnapshotApiData,
  entryId: string,
): { entryIds: string[]; segmentIds: string[] } {
  const index = indexSnapshot(snapshot);
  const visitedEntries = new Set<string>([entryId]);
  const entryIds: string[] = [];
  const segmentIds: string[] = [];
  const seenSegments = new Set<string>();
  const queue = [entryId];

  while (queue.length > 0) {
    const current = queue.shift()!;

    for (const link of index.incomingLinksByEntry.get(current) ?? []) {
      if (!seenSegments.has(link.upstreamSegmentId)) {
        seenSegments.add(link.upstreamSegmentId);
        segmentIds.push(link.upstreamSegmentId);
      }
      const seg = index.segmentById.get(link.upstreamSegmentId);

      if (!seg) continue;
      const upstreamEntryId = seg.entry.id;

      if (!visitedEntries.has(upstreamEntryId)) {
        visitedEntries.add(upstreamEntryId);
        entryIds.push(upstreamEntryId);
        queue.push(upstreamEntryId);
      }
    }
  }

  return { entryIds, segmentIds };
}

export function traceDownstream(
  snapshot: NetworkSnapshotApiData,
  entryId: string,
): { entryIds: string[]; segmentIds: string[] } {
  const index = indexSnapshot(snapshot);
  const visitedEntries = new Set<string>([entryId]);
  const entryIds: string[] = [];
  const segmentIds: string[] = [];
  const seenSegments = new Set<string>();
  const queue = [entryId];

  while (queue.length > 0) {
    const current = queue.shift()!;

    for (const segment of index.segmentsByEntry.get(current) ?? []) {
      if (!seenSegments.has(segment.id)) {
        seenSegments.add(segment.id);
        segmentIds.push(segment.id);
      }
      const link = index.linksBySegment.get(segment.id);

      if (!link) continue;
      if (!visitedEntries.has(link.entryId)) {
        visitedEntries.add(link.entryId);
        entryIds.push(link.entryId);
        queue.push(link.entryId);
      }
    }
  }

  return { entryIds, segmentIds };
}

export interface PathImpactEntry {
  entryId: string;
  nodeName: string;
  address: string;
  forwardName: string;
}

export interface ForwardPathImpactEntry {
  entry: PathImpactEntry;
  upstreamEntries: PathImpactEntry[];
}

export interface ForwardPathImpact {
  scope: NetworkSnapshotApiData["scope"];
  entries: ForwardPathImpactEntry[];
}

/** Describe only upstream entries present in the supplied snapshot. */
export function buildForwardPathImpact(
  snapshot: NetworkSnapshotApiData,
  forwardId: number,
): ForwardPathImpact {
  const entriesById = new Map<string, PathImpactEntry>();
  const forwardEntryIds = new Set<string>();

  for (const segment of snapshot.segments ?? []) {
    if (!entriesById.has(segment.entry.id)) {
      entriesById.set(segment.entry.id, {
        entryId: segment.entry.id,
        nodeName: segment.entry.nodeName,
        address: formatHostPort(segment.entry.ip, segment.entry.port),
        forwardName: segment.forwardName,
      });
    }
    if (segment.forwardId === forwardId) {
      forwardEntryIds.add(segment.entry.id);
    }
  }

  return {
    scope: snapshot.scope,
    entries: [...forwardEntryIds].map((entryId) => ({
      entry: entriesById.get(entryId)!,
      upstreamEntries: traceUpstream(snapshot, entryId)
        .entryIds.map((upstreamEntryId) => entriesById.get(upstreamEntryId))
        .filter((item): item is PathImpactEntry => Boolean(item)),
    })),
  };
}
