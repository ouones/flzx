import type { NetworkSegmentResultApiItem } from "../../api/types.ts";

import {
  normalizeCountryCode,
  REGION_NAMES,
  regionName,
} from "../../lib/regions.ts";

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
  entry: {
    id?: string;
    nodeId: number;
    countryCode?: string | null;
    countrySource?: string | null;
  };
  target: {
    nodeId?: number | null;
    countryCode?: string | null;
    countrySource?: string | null;
    count?: number;
  };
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

export interface GlobeRegionNode {
  regionCode: string;
  name: string;
  coordinates: readonly [number, number];
  servers: GlobeServer[];
  serverIds: number[];
  onlineCount: number;
  offlineCount: number;
  hasOffline: boolean;
}

export interface GlobeSegmentRecord {
  segmentId: string;
  forwardId: number;
  forwardName: string;
  sourceServerId: number;
  sourceRegion: string | null;
  targetServerId: number | null;
  targetManaged: boolean;
  targetRegion: string | null;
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
  paused: boolean;
  hasPaused: boolean;
  offline: boolean;
  hasOffline: boolean;
}

export type GlobeSelection =
  | { kind: "region"; regionCode: string }
  | { kind: "server"; serverId: number }
  | { kind: "line"; from: string; to: string }
  | { kind: "unlocated" };

export interface GlobeModel {
  servers: GlobeServer[];
  regions: GlobeRegionNode[];
  lines: GlobeLine[];
  unlocatedServers: GlobeServer[];
  segments: GlobeSegmentRecord[];
}

export interface BuildGlobeModelInput {
  servers: GlobeServerInput[];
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
    return a.from === b.from && a.to === b.to;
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
    regionCode: code && REGION_COORDINATES[code] ? code : null,
    offline: server.status !== 1,
  };
}

function buildRegions(servers: GlobeServer[]): {
  regions: GlobeRegionNode[];
  unlocatedServers: GlobeServer[];
} {
  const byCode = new Map<string, GlobeServer[]>();
  const unlocatedServers: GlobeServer[] = [];

  for (const server of servers) {
    if (!server.regionCode) {
      unlocatedServers.push(server);
      continue;
    }
    const list = byCode.get(server.regionCode) ?? [];

    list.push(server);
    byCode.set(server.regionCode, list);
  }

  const regions: GlobeRegionNode[] = [];

  for (const [regionCode, list] of byCode.entries()) {
    const offlineCount = list.filter((server) => server.offline).length;

    regions.push({
      regionCode,
      name: regionName(regionCode),
      coordinates: REGION_COORDINATES[regionCode],
      servers: list,
      serverIds: list.map((server) => server.id),
      onlineCount: list.length - offlineCount,
      offlineCount,
      hasOffline: offlineCount > 0,
    });
  }

  return { regions, unlocatedServers };
}

export function buildGlobeModel(input: BuildGlobeModelInput): GlobeModel {
  const servers = (input.servers ?? []).map(locateServer);
  const serverById = new Map(servers.map((server) => [server.id, server]));
  const { regions, unlocatedServers } = buildRegions(servers);
  const segments: GlobeSegmentRecord[] = [];
  const lineMap = new Map<string, GlobeLineMember[]>();

  for (const segment of input.segments ?? []) {
    const sourceServer = serverById.get(segment.entry.nodeId);

    if (!sourceServer) continue;
    const targetServerId =
      segment.target.nodeId != null ? segment.target.nodeId : null;
    const targetServer =
      targetServerId != null ? serverById.get(targetServerId) : undefined;
    const targetManaged = Boolean(targetServer);
    const result = input.results?.[segment.id];
    const resultStatus = result?.status ?? "untested";
    const paused = Boolean(segment.paused) || resultStatus === "paused";
    const offline =
      sourceServer.offline ||
      Boolean(targetServer?.offline) ||
      resultStatus === "offline";
    const record: GlobeSegmentRecord = {
      segmentId: segment.id,
      forwardId: segment.forwardId,
      forwardName: segment.forwardName,
      sourceServerId: sourceServer.id,
      sourceRegion: sourceServer.regionCode,
      targetServerId: targetServer ? targetServer.id : null,
      targetManaged,
      targetRegion: targetServer?.regionCode ?? null,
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
      paused: members.length > 0 && members.every((member) => member.paused),
      hasPaused: members.some((member) => member.paused),
      offline: members.some((member) => member.offline),
      hasOffline: members.some((member) => member.offline),
    });
  }

  lines.sort((a, b) => a.key.localeCompare(b.key));
  regions.sort((a, b) => a.regionCode.localeCompare(b.regionCode));

  return { servers, regions, lines, unlocatedServers, segments };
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
    return (
      segment.sourceRegion === null ||
      (segment.targetManaged && segment.targetRegion === null)
    );
  }

  return (
    segment.sourceRegion === selection.from &&
    segment.targetManaged &&
    segment.targetRegion === selection.to
  );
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
