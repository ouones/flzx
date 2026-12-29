import type { NetworkSegmentResultApiItem } from "../../api/types.ts";

import {
  normalizeCountryCode,
  REGION_NAMES,
  regionName,
} from "../../lib/regions.ts";
import { normalizeLatencyResultExpiry } from "../../pages/forward/latency-result.ts";
import {
  formatLatencyText,
  isManagedTargetSegment,
} from "../../pages/forward/path-view.ts";
import { probeKeyForParts } from "../../pages/forward/segment-latency.ts";
import { projectRegionCode } from "../map/projection.ts";

import { REGION_COORDINATES } from "./region-coordinates.ts";

export interface GlobeServerInput {
  id: number;
  name: string;
  status?: number;
  countryCode?: string | null;
  countrySource?: string | null;
}

export interface GlobeSegmentInput {
  id: string;
  forwardId: number;
  forwardName: string;
  tunnelId?: number;
  tunnelName?: string;
  paused?: boolean;
  linkState?: string;
  protocols?: string[];
  tcpSupported?: boolean;
  probeKey?: string;
  entry: {
    id?: string;
    nodeId: number;
    ip?: string;
    addresses?: string[];
    port?: number;
    bindIp?: string;
    wildcard?: boolean;
    protocols?: string[];
    tcpSupported?: boolean;
    countryCode?: string | null;
    countrySource?: string | null;
  };
  target: {
    nodeId?: number | null;
    managed?: boolean;
    externalNodeId?: string | null;
    countryCode?: string | null;
    countrySource?: string | null;
    countryName?: string | null;
    count?: number;
    index?: number;
    ip?: string;
    port?: number;
    host?: string;
    raw?: string;
    kind?: string;
  };
}

export interface GlobeExternalNodeInput {
  id: string;
  host?: string;
  ip?: string;
  ports?: number[];
  countryCode?: string | null;
  countrySource?: string | null;
  countryName?: string | null;
}

export interface GlobeResultInput {
  status: string;
  latencyMs?: number | null;
  checkedAt?: number;
  expiresAt?: number;
  message?: string;
}

export interface GlobeServer extends GlobeServerInput {
  id: number;
  name: string;
  regionCode: string | null;
  offline: boolean;
}

export interface GlobeExternalNode {
  id: string;
  host: string;
  ip: string;
  name: string;
  regionCode: string | null;
  countryCode: string | null;
  countrySource: string | null;
  ports: number[];
  segmentIds: string[];
}

export interface GlobeRegionNode {
  regionCode: string;
  name: string;
  coordinates: readonly [number, number];
  servers: GlobeServer[];
  serverIds: number[];
  externalNodes: GlobeExternalNode[];
  externalNodeIds: string[];
  nodeCount: number;
  onlineCount: number;
  offlineCount: number;
  hasOffline: boolean;
}

export interface GlobeExternalRegionNode {
  regionCode: string;
  name: string;
  coordinates: readonly [number, number];
  externalNodes: GlobeExternalNode[];
  externalNodeIds: string[];
  hosts: string[];
  hostCount: number;
  nodeCount: number;
}

export interface GlobeRegionView {
  regionCode: string;
  name: string;
  coordinates: readonly [number, number];
  type: GlobeMarkerType;
  managed: GlobeRegionNode | null;
  external: GlobeExternalRegionNode | null;
  servers: GlobeServer[];
  externalNodes: GlobeExternalNode[];
  serverCount: number;
  onlineCount: number;
  offlineCount: number;
  externalCount: number;
  nodeCount: number;
}

export interface GlobeSegmentRecord {
  segmentId: string;
  forwardId: number;
  forwardName: string;
  tunnelId: number;
  tunnelName: string;
  probeKey: string;
  sourceServerId: number;
  sourceRegion: string | null;
  entryIP: string;
  entryPort: number;
  targetServerId: number | null;
  targetManaged: boolean;
  targetExternalNodeId: string | null;
  targetHost: string;
  targetRegion: string | null;
  targetCountrySource: string | null;
  targetIP: string;
  targetPort: number;
  linkState: string;
  paused: boolean;
  offline: boolean;
  status: string;
  latencyMs: number | null;
  checkedAt?: number;
  expiresAt?: number;
  message?: string;
}

export interface GlobeLineMember extends GlobeSegmentRecord {}

export interface GlobeLine {
  key: string;
  from: string;
  to: string;
  isLoop: boolean;
  hasReverse: boolean;
  members: GlobeLineMember[];
  segmentIds: string[];
  forwardIds: number[];
  serverIds: number[];
  tunnelIds: number[];
  paused: boolean;
  hasPaused: boolean;
  offline: boolean;
  hasOffline: boolean;
}

export interface GlobeLineResultGroup {
  probeKey: string;
  status: string;
  latencyMs: number | null;
  paused: boolean;
  offline: boolean;
  members: GlobeLineMember[];
  segmentIds: string[];
  forwardIds: number[];
  serverIds: number[];
}

export interface GlobeLineSummary {
  groups: GlobeLineResultGroup[];
  independentCount: number;
  memberCount: number;
  status: string;
  latencyMs: number | null;
}

const GLOBE_STATUS_LABELS: Record<string, string> = {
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

export function globeMemberEffectiveStatus(
  member: Pick<GlobeSegmentRecord, "paused" | "offline" | "status">,
): string {
  if (member.paused || member.status === "paused") return "paused";
  if (member.offline || member.status === "offline") return "offline";
  if (member.status === "unsupported") return "unsupported";

  return member.status || "untested";
}

export function globeMemberResultLabel(
  member: Pick<
    GlobeSegmentRecord,
    "paused" | "offline" | "status" | "latencyMs"
  >,
): string {
  const status = globeMemberEffectiveStatus(member);

  if (status === "ok") {
    return typeof member.latencyMs === "number"
      ? formatLatencyText(member.latencyMs)
      : "—";
  }

  return GLOBE_STATUS_LABELS[status] ?? "—";
}

export function globeLineVisibleMembers(
  members: GlobeLineMember[],
  selection?: GlobeSelection | null,
): GlobeLineMember[] {
  if (!selection) return members;
  const filter =
    selection.kind === "line" ? (selection.parent ?? null) : selection;

  if (!filter) return members;

  return members.filter((member) => segmentMatchesSelection(member, filter));
}

export function globeMemberResultReason(
  member: Pick<GlobeSegmentRecord, "paused" | "offline" | "status" | "message">,
): string {
  const status = globeMemberEffectiveStatus(member);

  // Effective state wins over a server message cached from an earlier probe.
  if (status === "paused") return "规则已暂停";
  if (status === "offline") return "入口或目标离线";
  if (status === "expired") return "检测结果已过期";
  if (status === "untested") return "暂无有效结果";
  if (status === "unsupported") return GLOBE_STATUS_LABELS.unsupported;
  if (member.message?.trim()) return member.message.trim();
  if (status === "ok") return "探测成功";
  if (status === "timeout") return "探测超时";

  return GLOBE_STATUS_LABELS[status] ?? "暂无有效结果";
}

export function globeLineSummary(
  input: GlobeLine | GlobeLineMember[],
  selection?: GlobeSelection | null,
): GlobeLineSummary {
  const members = globeLineVisibleMembers(
    Array.isArray(input) ? input : input.members,
    selection,
  );
  const groups: GlobeLineResultGroup[] = [];
  const byKey = new Map<string, GlobeLineResultGroup>();

  for (const member of members) {
    let group = byKey.get(member.probeKey);

    if (!group) {
      group = {
        probeKey: member.probeKey,
        status: "untested",
        latencyMs: null,
        paused: false,
        offline: false,
        members: [],
        segmentIds: [],
        forwardIds: [],
        serverIds: [],
      };
      byKey.set(member.probeKey, group);
      groups.push(group);
    }
    group.members.push(member);
    group.segmentIds.push(member.segmentId);
    if (!group.forwardIds.includes(member.forwardId)) {
      group.forwardIds.push(member.forwardId);
    }
    for (const serverId of [
      member.sourceServerId,
      ...(member.targetServerId != null ? [member.targetServerId] : []),
    ]) {
      if (!group.serverIds.includes(serverId)) group.serverIds.push(serverId);
    }
  }

  for (const group of groups) {
    const representative =
      group.members.find((member) => !member.paused) ?? group.members[0];
    const status = globeMemberEffectiveStatus(representative);

    group.status = status;
    group.latencyMs =
      status === "ok" && typeof representative.latencyMs === "number"
        ? representative.latencyMs
        : null;
    group.paused = status === "paused";
    group.offline = status === "offline";
  }

  const single = groups.length === 1 ? groups[0] : null;

  return {
    groups,
    independentCount: groups.length,
    memberCount: members.length,
    status: single ? single.status : groups.length > 1 ? "multiple" : "empty",
    latencyMs: single?.latencyMs ?? null,
  };
}

export function formatGlobeLineSummary(summary: GlobeLineSummary): string {
  if (summary.independentCount === 0) return "—";
  if (summary.independentCount > 1) {
    return `${summary.independentCount} 条线路`;
  }
  const group = summary.groups[0];

  if (group.status === "ok" && typeof group.latencyMs === "number") {
    return formatLatencyText(group.latencyMs);
  }

  return GLOBE_STATUS_LABELS[group.status] ?? "—";
}

export function formatGlobeGroupResult(group: GlobeLineResultGroup): string {
  if (group.status === "ok" && typeof group.latencyMs === "number") {
    return formatLatencyText(group.latencyMs);
  }

  return GLOBE_STATUS_LABELS[group.status] ?? "—";
}

export type GlobeMarkerType = "managed" | "external";

export type GlobeFilterSelection =
  | { kind: "region"; regionCode: string }
  | { kind: "server"; serverId: number }
  | { kind: "unlocated" };

export type GlobeSelection =
  | GlobeFilterSelection
  | {
      kind: "line";
      from: string;
      to: string;
      /** Parent filter when a line is opened from a region detail. */
      parent?: GlobeFilterSelection;
    };

export function selectionParent(
  selection: GlobeSelection | null,
): GlobeFilterSelection | null {
  return selection?.kind === "line" && selection.parent
    ? selection.parent
    : null;
}

function sameFilterSelection(
  a: GlobeFilterSelection | null | undefined,
  b: GlobeFilterSelection | null | undefined,
): boolean {
  if (!a || !b) return !a && !b;
  if (a.kind !== b.kind) return false;
  if (a.kind === "region" && b.kind === "region") {
    return a.regionCode === b.regionCode;
  }
  if (a.kind === "server" && b.kind === "server") {
    return a.serverId === b.serverId;
  }

  return true;
}

export interface GlobeModel {
  servers: GlobeServer[];
  externalNodes: GlobeExternalNode[];
  regions: GlobeRegionNode[];
  externalRegions: GlobeExternalRegionNode[];
  externalLandingRegions: string[];
  lines: GlobeLine[];
  unlocatedServers: GlobeServer[];
  unlocatedExternalNodes: GlobeExternalNode[];
  segments: GlobeSegmentRecord[];
}

export interface BuildGlobeModelInput {
  servers: GlobeServerInput[];
  externalNodes?: GlobeExternalNodeInput[];
  segments?: GlobeSegmentInput[];
  results?: Record<string, GlobeResultInput | NetworkSegmentResultApiItem>;
}

export function sameGlobeSelection(
  a: GlobeSelection | null,
  b: GlobeSelection | null,
): boolean {
  if (!a || !b) return a === b;
  if (a.kind !== b.kind) return false;
  if (a.kind === "region" && b.kind === "region") {
    return a.regionCode === b.regionCode;
  }
  if (a.kind === "server" && b.kind === "server") {
    return a.serverId === b.serverId;
  }
  if (a.kind === "line" && b.kind === "line") {
    return (
      a.from === b.from &&
      a.to === b.to &&
      sameFilterSelection(a.parent, b.parent)
    );
  }

  return true;
}

export function toggleGlobeSelection(
  current: GlobeSelection | null,
  next: GlobeSelection,
): GlobeSelection | null {
  return sameGlobeSelection(current, next) ? null : next;
}

export function lineKey(from: string, to: string): string {
  return `${from}>${to}`;
}

function locateServer(server: GlobeServerInput): GlobeServer {
  const code = normalizeCountryCode(server.countryCode);

  return {
    ...server,
    id: server.id,
    name: server.name,
    regionCode: code && projectRegionCode(code) ? code : null,
    offline: server.status !== 1,
  };
}

function resolveRegionCode(code?: string | null): string | null {
  const normalized = normalizeCountryCode(code);

  return normalized && projectRegionCode(normalized) ? normalized : null;
}

function normalizeExternalHost(value?: string): string {
  let host = (value ?? "").trim().toLowerCase();

  if (host.startsWith("[") && host.endsWith("]")) {
    host = host.slice(1, -1);
  }

  return host;
}

/** Display label key for an external host: IP first, then host, then id. */
export function externalNodeHost(
  node: Pick<GlobeExternalNode, "host" | "ip" | "id">,
): string {
  return (
    normalizeExternalHost(node.host) ||
    normalizeExternalHost(node.ip) ||
    node.id
  );
}

/**
 * Count/dedupe identity for an external node: the IP address when known,
 * otherwise the host or node id. Multiple ports on the same IP count once.
 */
export function externalNodeAddress(
  node: Pick<GlobeExternalNode, "host" | "ip" | "id">,
): string {
  return normalizeExternalHost(node.ip) || externalNodeHost(node);
}

function externalAddressKey(ip?: string | null, host?: string | null): string {
  const address =
    normalizeExternalHost(ip ?? "") || normalizeExternalHost(host ?? "");

  return address ? `address:${address}` : "";
}

export function uniqueExternalHostCount(nodes: GlobeExternalNode[]): number {
  return new Set(nodes.map(externalNodeAddress)).size;
}

export function uniqueExternalHosts(nodes: GlobeExternalNode[]): string[] {
  return Array.from(new Set(nodes.map(externalNodeAddress))).sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true }),
  );
}

function findExternalHint(
  hints: Map<string, GlobeExternalNodeInput>,
  ids: string[],
  host?: string,
  ip?: string,
): GlobeExternalNodeInput | undefined {
  for (const id of ids) {
    const direct = hints.get(id);

    if (direct) return direct;
  }
  const wantedHosts = new Set(
    [host, ...ids]
      .map((value) =>
        value
          ? normalizeExternalHost(value.replace(/^ext:/, "").split("@")[0])
          : "",
      )
      .filter(Boolean),
  );
  const wantedIps = new Set(
    [ip, ...ids]
      .map((value) => {
        if (!value) return "";
        const raw = value.replace(/^ext:/, "");

        return raw.includes("@")
          ? normalizeExternalHost(raw.split("@")[1])
          : "";
      })
      .filter(Boolean),
  );
  const normalizedIp = normalizeExternalHost(ip);

  if (normalizedIp) wantedIps.add(normalizedIp);

  for (const hint of hints.values()) {
    const hintHost = normalizeExternalHost(hint.host);
    const hintIp = normalizeExternalHost(hint.ip);

    if (hintIp && wantedIps.has(hintIp)) return hint;
    if (hintHost && wantedHosts.has(hintHost)) return hint;
  }

  return undefined;
}

function externalNodeIdFor(host?: string, ip?: string): string {
  const hostKey = normalizeExternalHost(host);
  const ipKey = normalizeExternalHost(ip);

  if (ipKey) {
    if (!hostKey || hostKey === ipKey) return `ext:${ipKey}`;

    return `ext:${hostKey}@${ipKey}`;
  }

  return hostKey ? `ext:${hostKey}` : "";
}

function buildRegions(
  servers: GlobeServer[],
  externalNodes: GlobeExternalNode[],
): {
  regions: GlobeRegionNode[];
  externalRegions: GlobeExternalRegionNode[];
  unlocatedServers: GlobeServer[];
  unlocatedExternalNodes: GlobeExternalNode[];
} {
  const serversByCode = new Map<string, GlobeServer[]>();
  const externalByCode = new Map<string, GlobeExternalNode[]>();
  const unlocatedServers: GlobeServer[] = [];
  const unlocatedExternalNodes: GlobeExternalNode[] = [];

  for (const server of servers) {
    if (!server.regionCode) {
      unlocatedServers.push(server);
      continue;
    }
    const list = serversByCode.get(server.regionCode) ?? [];

    list.push(server);
    serversByCode.set(server.regionCode, list);
  }
  for (const node of externalNodes) {
    if (!node.regionCode) {
      unlocatedExternalNodes.push(node);
      continue;
    }
    const list = externalByCode.get(node.regionCode) ?? [];

    list.push(node);
    externalByCode.set(node.regionCode, list);
  }

  const externalHostsByCode = new Map<string, string[]>();

  for (const [regionCode, list] of externalByCode.entries()) {
    externalHostsByCode.set(regionCode, uniqueExternalHosts(list));
  }

  const regions: GlobeRegionNode[] = [];

  // regions holds managed-server regions; externalRegions holds locatable
  // regions referenced only by external nodes. Merged region views combine
  // both lists for dots, lists and selectors.
  for (const regionCode of serversByCode.keys()) {
    const list = serversByCode.get(regionCode) ?? [];
    const externalList = externalByCode.get(regionCode) ?? [];
    const offlineCount = list.filter((server) => server.offline).length;

    regions.push({
      regionCode,
      name: regionName(regionCode),
      coordinates: REGION_COORDINATES[regionCode],
      servers: list,
      serverIds: list.map((server) => server.id),
      externalNodes: externalList,
      externalNodeIds: externalList.map((node) => node.id),
      nodeCount:
        list.length + (externalHostsByCode.get(regionCode)?.length ?? 0),
      onlineCount: list.length - offlineCount,
      offlineCount,
      hasOffline: offlineCount > 0,
    });
  }

  const externalRegions: GlobeExternalRegionNode[] = [];

  for (const [regionCode, list] of externalByCode.entries()) {
    const hosts = externalHostsByCode.get(regionCode) ?? [];

    externalRegions.push({
      regionCode,
      name: regionName(regionCode),
      coordinates: REGION_COORDINATES[regionCode],
      externalNodes: list,
      externalNodeIds: list.map((node) => node.id),
      hosts,
      hostCount: hosts.length,
      nodeCount: hosts.length,
    });
  }
  externalRegions.sort((a, b) => a.regionCode.localeCompare(b.regionCode));

  return { regions, externalRegions, unlocatedServers, unlocatedExternalNodes };
}

export function buildGlobeModel(input: BuildGlobeModelInput): GlobeModel {
  const servers = (input.servers ?? []).map(locateServer);
  const serverById = new Map(servers.map((server) => [server.id, server]));
  const segments: GlobeSegmentRecord[] = [];
  const lineMap = new Map<string, GlobeLineMember[]>();
  const externalNodeMap = new Map<string, GlobeExternalNode>();
  const externalInputById = new Map(
    (input.externalNodes ?? []).map((node) => [node.id, node]),
  );

  const seenSegmentIds = new Set<string>();

  for (const segment of input.segments ?? []) {
    if (seenSegmentIds.has(segment.id)) continue;
    seenSegmentIds.add(segment.id);
    const sourceServer = serverById.get(segment.entry.nodeId);

    if (!sourceServer) continue;
    const targetNodeId =
      typeof segment.target?.nodeId === "number" && segment.target.nodeId > 0
        ? segment.target.nodeId
        : null;
    const targetServer =
      targetNodeId != null ? serverById.get(targetNodeId) : undefined;
    const explicitExternalId = segment.target?.externalNodeId?.trim() ?? "";
    const targetManaged = isManagedTargetSegment(segment);
    const targetCountryRegion = resolveRegionCode(segment.target?.countryCode);
    const externalId =
      !targetManaged &&
      (explicitExternalId || segment.target?.host || segment.target?.ip)
        ? explicitExternalId ||
          externalNodeIdFor(segment.target?.host, segment.target?.ip)
        : "";
    let externalNode: GlobeExternalNode | undefined;

    if (!targetManaged) {
      const hinted = findExternalHint(
        externalInputById,
        [
          explicitExternalId,
          externalNodeIdFor(segment.target?.host, segment.target?.ip),
        ].filter(Boolean),
        segment.target?.host,
        segment.target?.ip,
      );
      const resolvedExternalId =
        hinted?.id || externalId || `ext:segment:${segment.id}`;
      const hintedRegion = resolveRegionCode(hinted?.countryCode);
      const ip = (segment.target?.ip ?? "").trim() || (hinted?.ip ?? "").trim();
      const host =
        (hinted?.host ?? "").trim() ||
        (segment.target?.host ?? "").trim() ||
        ip;
      const externalKey =
        externalAddressKey(ip, host) || `id:${resolvedExternalId}`;

      externalNode = externalNodeMap.get(externalKey);
      if (!externalNode) {
        externalNode = {
          id: resolvedExternalId,
          host,
          ip,
          name: host || resolvedExternalId,
          regionCode: targetCountryRegion ?? hintedRegion,
          countryCode:
            segment.target?.countryCode ?? hinted?.countryCode ?? null,
          countrySource:
            segment.target?.countrySource ?? hinted?.countrySource ?? null,
          ports: [],
          segmentIds: [],
        };
        externalNodeMap.set(externalKey, externalNode);
      } else {
        if (!externalNode.ip && ip) externalNode.ip = ip;
        if (!externalNode.host && host) {
          externalNode.host = host;
          externalNode.name = host;
        }
        if (!externalNode.regionCode && (targetCountryRegion ?? hintedRegion)) {
          externalNode.regionCode = targetCountryRegion ?? hintedRegion;
        }
        if (!externalNode.countryCode && segment.target?.countryCode) {
          externalNode.countryCode = segment.target?.countryCode ?? null;
        } else if (!externalNode.countryCode && hinted?.countryCode) {
          externalNode.countryCode = hinted.countryCode;
        }
        if (!externalNode.countrySource && segment.target?.countrySource) {
          externalNode.countrySource = segment.target?.countrySource ?? null;
        } else if (!externalNode.countrySource && hinted?.countrySource) {
          externalNode.countrySource = hinted.countrySource;
        }
      }
      if (!externalNode.segmentIds.includes(segment.id)) {
        externalNode.segmentIds.push(segment.id);
      }
      const targetPort = segment.target?.port;

      if (
        typeof targetPort === "number" &&
        targetPort > 0 &&
        !externalNode.ports.includes(targetPort)
      ) {
        externalNode.ports.push(targetPort);
      }
    }

    const targetServerId = targetServer ? targetServer.id : null;
    const targetRegion = targetServer
      ? targetServer.regionCode
      : targetManaged
        ? targetCountryRegion
        : (externalNode?.regionCode ?? targetCountryRegion);
    const rawResult = input.results?.[segment.id];
    const result = rawResult
      ? normalizeLatencyResultExpiry(rawResult)
      : undefined;
    const resultStatus = result?.status ?? "untested";
    const paused = Boolean(segment.paused) || resultStatus === "paused";
    const offline =
      sourceServer.offline ||
      Boolean(targetServer?.offline) ||
      resultStatus === "offline";
    const hasProbeFields =
      segment.target?.ip !== undefined || segment.target?.port !== undefined;
    const probeKey =
      segment.probeKey ??
      (hasProbeFields
        ? probeKeyForParts(
            segment.entry.nodeId,
            segment.target?.ip,
            segment.target?.port,
            segment.protocols,
            segment.tcpSupported,
          )
        : `segment:${segment.id}`);
    const record: GlobeSegmentRecord = {
      segmentId: segment.id,
      forwardId: segment.forwardId,
      forwardName: segment.forwardName,
      tunnelId: segment.tunnelId ?? 0,
      tunnelName: segment.tunnelName ?? "",
      probeKey,
      sourceServerId: sourceServer.id,
      sourceRegion: sourceServer.regionCode,
      entryIP: segment.entry?.ip ?? "",
      entryPort: segment.entry?.port ?? 0,
      targetServerId,
      targetManaged,
      targetExternalNodeId: externalNode?.id ?? null,
      targetHost: segment.target?.host ?? "",
      targetRegion,
      targetCountrySource: segment.target?.countrySource ?? null,
      targetIP: segment.target?.ip ?? "",
      targetPort: segment.target?.port ?? 0,
      linkState: segment.linkState ?? "terminal",
      paused,
      offline,
      status: resultStatus,
      latencyMs:
        typeof result?.latencyMs === "number" ? result.latencyMs : null,
      checkedAt: result?.checkedAt,
      expiresAt: result?.expiresAt,
      message: result?.message,
    };

    segments.push(record);
    if (!record.sourceRegion || !record.targetRegion) continue;
    const key = lineKey(record.sourceRegion, record.targetRegion);
    const members = lineMap.get(key) ?? [];

    members.push(record);
    lineMap.set(key, members);
  }

  const externalNodes = Array.from(externalNodeMap.values());

  for (const inputNode of input.externalNodes ?? []) {
    const nodeHost = normalizeExternalHost(inputNode.host);
    const nodeIp = normalizeExternalHost(inputNode.ip);
    let node = externalNodeMap.get(
      externalAddressKey(inputNode.ip, inputNode.host) || `id:${inputNode.id}`,
    );

    if (!node) {
      node =
        (nodeIp
          ? externalNodes.find(
              (candidate) => normalizeExternalHost(candidate.ip) === nodeIp,
            )
          : undefined) ??
        (nodeHost
          ? externalNodes.find(
              (candidate) => normalizeExternalHost(candidate.host) === nodeHost,
            )
          : undefined) ??
        externalNodeMap.get(`id:${inputNode.id}`) ??
        externalNodeMap.get(
          `address:${normalizeExternalHost(inputNode.ip || inputNode.host)}`,
        );
    }
    if (!node) continue;
    const host = (inputNode.host ?? "").trim();
    const ip = (inputNode.ip ?? "").trim();

    if (host && (!node.host || node.host === node.ip)) {
      node.host = host;
      node.name = host;
    }
    if (ip && !node.ip) node.ip = ip;
    if (!node.regionCode) {
      node.regionCode = resolveRegionCode(inputNode.countryCode);
    }
    if (!node.countryCode && inputNode.countryCode) {
      node.countryCode = inputNode.countryCode;
    }
    if (!node.countrySource && inputNode.countrySource) {
      node.countrySource = inputNode.countrySource;
    }
    for (const port of inputNode.ports ?? []) {
      if (typeof port === "number" && port > 0 && !node.ports.includes(port)) {
        node.ports.push(port);
      }
    }
  }

  for (const node of externalNodes) node.ports.sort((a, b) => a - b);
  externalNodes.sort((a, b) => a.id.localeCompare(b.id));
  const { regions, externalRegions, unlocatedServers, unlocatedExternalNodes } =
    buildRegions(servers, externalNodes);

  const lines: GlobeLine[] = [];
  const directions = new Set([...lineMap.keys()].map((key) => key));

  for (const [key, members] of lineMap.entries()) {
    const [from, to] = key.split(">");

    lines.push({
      key,
      from,
      to,
      isLoop: from === to,
      hasReverse: from !== to && directions.has(lineKey(to, from)),
      members,
      segmentIds: members.map((member) => member.segmentId),
      forwardIds: Array.from(new Set(members.map((m) => m.forwardId))),
      serverIds: Array.from(
        new Set(
          members.flatMap((member) => [
            member.sourceServerId,
            ...(member.targetServerId != null ? [member.targetServerId] : []),
          ]),
        ),
      ),
      tunnelIds: Array.from(
        new Set(
          members
            .map((member) => member.tunnelId)
            .filter((tunnelId) => tunnelId > 0),
        ),
      ),
      paused: members.length > 0 && members.every((member) => member.paused),
      hasPaused: members.some((member) => member.paused),
      offline: members.some((member) => member.offline),
      hasOffline: members.some((member) => member.offline),
    });
  }

  lines.sort((a, b) => a.key.localeCompare(b.key));
  regions.sort((a, b) => a.regionCode.localeCompare(b.regionCode));
  const externalLandingRegions = Array.from(
    new Set(
      segments
        .filter(
          (segment) =>
            !segment.targetManaged &&
            segment.sourceRegion !== null &&
            segment.targetRegion !== null &&
            segment.sourceRegion !== segment.targetRegion,
        )
        .map((segment) => segment.targetRegion as string),
    ),
  ).sort();

  return {
    servers,
    externalNodes,
    regions,
    externalRegions,
    externalLandingRegions,
    lines,
    unlocatedServers,
    unlocatedExternalNodes,
    segments,
  };
}

export function globeRegionViews(model: GlobeModel): GlobeRegionView[] {
  const views: GlobeRegionView[] = [];
  const seen = new Set<string>();

  for (const region of model.regions) {
    const externalCount = uniqueExternalHostCount(region.externalNodes);

    seen.add(region.regionCode);
    views.push({
      regionCode: region.regionCode,
      name: region.name,
      coordinates: region.coordinates,
      type: "managed",
      managed: region,
      external:
        model.externalRegions.find(
          (item) => item.regionCode === region.regionCode,
        ) ?? null,
      servers: region.servers,
      externalNodes: region.externalNodes,
      serverCount: region.servers.length,
      onlineCount: region.onlineCount,
      offlineCount: region.offlineCount,
      externalCount,
      nodeCount: region.servers.length + externalCount,
    });
  }
  for (const region of model.externalRegions) {
    if (seen.has(region.regionCode)) continue;
    const externalCount = uniqueExternalHostCount(region.externalNodes);

    seen.add(region.regionCode);
    views.push({
      regionCode: region.regionCode,
      name: region.name,
      coordinates: region.coordinates,
      type: "external",
      managed: null,
      external: region,
      servers: [],
      externalNodes: region.externalNodes,
      serverCount: 0,
      onlineCount: 0,
      offlineCount: 0,
      externalCount,
      nodeCount: externalCount,
    });
  }

  return views;
}

export function locatableRegionCount(model: GlobeModel): number {
  const codes = new Set<string>();

  for (const region of model.regions) codes.add(region.regionCode);
  for (const region of model.externalRegions) codes.add(region.regionCode);

  return codes.size;
}

export function unlocatedNodeCount(model: GlobeModel): number {
  return (
    model.unlocatedServers.length +
    uniqueExternalHostCount(model.unlocatedExternalNodes)
  );
}

export function isGlobeSelectionValid(
  model: GlobeModel,
  selection: GlobeSelection | null,
): boolean {
  if (!selection) return true;
  if (selection.kind === "region") {
    return (
      model.regions.some(
        (region) => region.regionCode === selection.regionCode,
      ) ||
      model.externalRegions.some(
        (region) => region.regionCode === selection.regionCode,
      )
    );
  }
  if (selection.kind === "server") {
    return model.servers.some((server) => server.id === selection.serverId);
  }
  if (selection.kind === "line") {
    const line = model.lines.find(
      (item) => item.from === selection.from && item.to === selection.to,
    );

    if (!line) return false;
    if (
      !line.members.some((member) => segmentMatchesSelection(member, selection))
    ) {
      return false;
    }

    return !selection.parent || isGlobeSelectionValid(model, selection.parent);
  }

  return unlocatedNodeCount(model) > 0;
}

/** Returns the selection only while it still matches visible model data. */
export function resolveGlobeSelection(
  model: GlobeModel,
  selection: GlobeSelection | null,
): GlobeSelection | null {
  if (!selection) return null;

  return isGlobeSelectionValid(model, selection) ? selection : null;
}

export function selectionMatchesServer(
  model: GlobeModel,
  selection: GlobeSelection,
  serverId: number,
): boolean {
  const server = model.servers.find((item) => item.id === serverId);

  if (!server) return false;
  if (selection.kind === "region") {
    return server.regionCode === selection.regionCode;
  }
  if (selection.kind === "server") {
    return server.id === selection.serverId;
  }
  if (selection.kind === "unlocated") {
    return server.regionCode === null;
  }
  const line = model.lines.find(
    (item) => item.from === selection.from && item.to === selection.to,
  );

  if (!line) return false;
  if (selection.parent) {
    return model.segments.some(
      (segment) =>
        segmentMatchesSelection(segment, selection) &&
        (segment.sourceServerId === serverId ||
          (segment.targetManaged && segment.targetServerId === serverId)),
    );
  }

  return Boolean(line?.serverIds.includes(serverId));
}

export function segmentMatchesSelection(
  segment: GlobeSegmentRecord,
  selection: GlobeSelection,
): boolean {
  if (selection.kind === "region") {
    return (
      segment.sourceRegion === selection.regionCode ||
      segment.targetRegion === selection.regionCode
    );
  }
  if (selection.kind === "server") {
    return (
      segment.sourceServerId === selection.serverId ||
      (segment.targetManaged && segment.targetServerId === selection.serverId)
    );
  }
  if (selection.kind === "unlocated") {
    return segment.sourceRegion === null || segment.targetRegion === null;
  }

  return (
    segment.sourceRegion === selection.from &&
    segment.targetRegion === selection.to &&
    (!selection.parent || segmentMatchesSelection(segment, selection.parent))
  );
}

export function globeLineRuleCount(
  line: Pick<GlobeLine, "forwardIds">,
): number {
  return line.forwardIds.length;
}

/**
 * Selecting a line from the shared selector keeps the current map filter only
 * when the line actually contains matching members. Unrelated lines open in
 * full instead of becoming an invalid nested selection.
 */
export function lineSelectionForFilter(
  line: Pick<GlobeLine, "from" | "to" | "members">,
  selection: GlobeSelection | null,
): GlobeSelection {
  const filter =
    selection?.kind === "line" ? (selection.parent ?? null) : selection;
  const parent =
    filter &&
    line.members.some((member) => segmentMatchesSelection(member, filter))
      ? filter
      : undefined;

  return {
    kind: "line",
    from: line.from,
    to: line.to,
    ...(parent ? { parent } : {}),
  };
}

export function selectionMatchesForward(
  model: GlobeModel,
  selection: GlobeSelection,
): Set<number> {
  const forwardIds = new Set<number>();

  for (const segment of model.segments) {
    if (segmentMatchesSelection(segment, selection)) {
      forwardIds.add(segment.forwardId);
    }
  }

  return forwardIds;
}

export function selectionMatchesTunnelIds(
  model: GlobeModel,
  selection: GlobeSelection,
): Set<number> {
  const tunnelIds = new Set<number>();

  for (const segment of model.segments) {
    if (segmentMatchesSelection(segment, selection) && segment.tunnelId > 0) {
      tunnelIds.add(segment.tunnelId);
    }
  }

  return tunnelIds;
}

export function selectionLabel(
  model: GlobeModel,
  selection: GlobeSelection | null,
): string {
  if (!selection) return "";
  if (selection.kind === "unlocated") return "未定位";
  if (selection.kind === "region") {
    return regionName(selection.regionCode);
  }
  if (selection.kind === "server") {
    return (
      model.servers.find((server) => server.id === selection.serverId)?.name ??
      `服务器 ${selection.serverId}`
    );
  }
  const from = REGION_NAMES[selection.from] ?? selection.from;
  const to = REGION_NAMES[selection.to] ?? selection.to;

  return `${from} → ${to}`;
}

export function serverById(
  model: GlobeModel,
  serverId: number,
): GlobeServer | undefined {
  return model.servers.find((server) => server.id === serverId);
}
