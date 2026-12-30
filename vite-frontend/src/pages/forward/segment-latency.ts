import type {
  NetworkSegmentApiItem,
  NetworkSegmentResultApiItem,
  NetworkSnapshotApiData,
} from "../../api/types.ts";
import type { Forward } from "./types.ts";
import type { SegmentDisplay } from "./path-view.ts";

import {
  entryIdentityKey,
  formatInAddress,
  splitAddressEntries,
  splitForwardTargets,
  targetIdentityKey,
} from "./address.ts";
import { formatHostPort, resolveSegmentDisplay } from "./path-view.ts";

export interface SegmentLatencyItem {
  segment: NetworkSegmentApiItem;
  result?: NetworkSegmentResultApiItem;
  display: SegmentDisplay;
  entryLabel: string;
  entryAddress: string;
  targetLabel: string;
  targetAddress: string;
  isBranching: boolean;
}

export interface ForwardLatencyRow {
  key: string;
  kind: "configured" | "detail";
  entryAddress: string;
  targetAddress: string;
  items: SegmentLatencyItem[];
}

export function segmentsForForward(
  snapshot: NetworkSnapshotApiData,
  forwardId: number,
): NetworkSegmentApiItem[] {
  return (snapshot.segments ?? []).filter(
    (segment) => segment.forwardId === forwardId,
  );
}

export function segmentEntryLabel(segment: NetworkSegmentApiItem): string {
  const address = formatHostPort(segment.entry.ip, segment.entry.port);

  return [segment.entry.nodeName, address].filter(Boolean).join(" ");
}

export function segmentTargetLabel(segment: NetworkSegmentApiItem): string {
  const target = segment.target;

  if (!target) return "";

  return (
    target.raw || formatHostPort(target.host, target.port) || target.host || ""
  );
}

export function segmentTargetAddress(segment: NetworkSegmentApiItem): string {
  const target = segment.target;

  if (!target) return "";
  if (target.ip) return formatHostPort(target.ip, target.port);

  return formatHostPort(target.host, target.port) || target.raw || "";
}

export function segmentLatencyTargetAddress(item: SegmentLatencyItem): string {
  return item.targetAddress || item.targetLabel;
}

function normalizeProbeIP(raw: string | undefined): string {
  const value = (raw ?? "").trim().replace(/^\[|\]$/g, "");
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(value);

  return mapped ? mapped[1] : value;
}

export function probeKeyForParts(
  sourceNodeId: number,
  targetIP: string | undefined,
  targetPort: number | undefined,
  protocolsInput: string[] | undefined,
  tcpSupported: boolean | undefined,
): string {
  const protocols = (protocolsInput ?? []).map((protocol) =>
    protocol.toLowerCase(),
  );
  const protocol = tcpSupported
    ? "tcp"
    : protocols.length === 1
      ? protocols[0]
      : "udp";

  return `${sourceNodeId}|${normalizeProbeIP(targetIP)}|${targetPort ?? 0}|${protocol}`;
}

/** Same probe identity the server uses to reuse one result across rules. */
export function segmentProbeKey(segment: NetworkSegmentApiItem): string {
  return probeKeyForParts(
    segment.entry.nodeId,
    segment.target?.ip,
    segment.target?.port,
    segment.protocols,
    segment.tcpSupported,
  );
}

export function buildSegmentLatencyItem(
  snapshot: NetworkSnapshotApiData,
  segment: NetworkSegmentApiItem,
): SegmentLatencyItem {
  const nodesById = new Map(
    (snapshot.nodes ?? []).map((node) => [node.id, node]),
  );
  const result = snapshot.results?.[segment.id];
  const display = resolveSegmentDisplay(segment, result, nodesById);

  return {
    segment,
    result,
    display,
    entryLabel: segmentEntryLabel(segment),
    entryAddress: formatHostPort(segment.entry.ip, segment.entry.port),
    targetLabel: segmentTargetLabel(segment),
    targetAddress: segmentTargetAddress(segment),
    isBranching: Math.max(segment.target?.count ?? 1, 1) > 1,
  };
}

export function buildSegmentLatencyItems(
  snapshot: NetworkSnapshotApiData,
  forwardId?: number,
): SegmentLatencyItem[] {
  const segments =
    forwardId === undefined
      ? (snapshot.segments ?? [])
      : segmentsForForward(snapshot, forwardId);

  return segments.map((segment) => buildSegmentLatencyItem(snapshot, segment));
}

/** Pair visible latency segments with configured endpoints only by address, port and target identity. */
export function buildForwardLatencyRows(
  forward: Pick<Forward, "id" | "inIp" | "inPort" | "remoteAddr">,
  snapshot?: NetworkSnapshotApiData | null,
): ForwardLatencyRow[] {
  const configuredEntries = splitAddressEntries(forward.inIp).map(
    (raw, index) => ({
      index,
      address: formatInAddress(raw, forward.inPort) || raw,
      identity: entryIdentityKey(raw, forward.inPort),
    }),
  );
  const configuredTargets = splitForwardTargets(forward.remoteAddr).map(
    (address, index) => ({
      index,
      address,
      identity: targetIdentityKey(address),
    }),
  );
  const items = snapshot ? buildSegmentLatencyItems(snapshot, forward.id) : [];
  const matchedSegmentIds = new Set<string>();
  const rows: ForwardLatencyRow[] = [];

  for (const entry of configuredEntries) {
    for (const target of configuredTargets) {
      const entryMatches = configuredEntries.filter(
        (candidate) =>
          candidate.identity && candidate.identity === entry.identity,
      ).length;
      const targetMatches = configuredTargets.filter(
        (candidate) =>
          candidate.identity && candidate.identity === target.identity,
      ).length;
      const canMatch =
        Boolean(entry.identity && target.identity) &&
        entryMatches === 1 &&
        targetMatches === 1;
      const candidates = canMatch
        ? items.filter(
            (item) =>
              entryIdentityKey(item.entryAddress, item.segment.entry.port) ===
                entry.identity &&
              targetIdentityKey(item.segment.target.raw) === target.identity,
          )
        : [];
      const uniqueEntryIds = new Set(
        candidates.map((item) => item.segment.entry.id),
      );
      const uniqueResolvedAddresses = new Set(
        candidates.map((item) => item.targetAddress),
      );
      const rowItems =
        candidates.length <= 1 ||
        (uniqueEntryIds.size === 1 &&
          uniqueResolvedAddresses.size === candidates.length)
          ? candidates
          : [];

      for (const item of rowItems) matchedSegmentIds.add(item.segment.id);
      rows.push({
        key: `configured:${entry.index}:${target.index}`,
        kind: "configured",
        entryAddress: entry.address,
        targetAddress: target.address,
        items: rowItems,
      });
    }
  }

  for (const item of items) {
    if (matchedSegmentIds.has(item.segment.id)) continue;

    rows.push({
      key: `detail:${item.segment.id}`,
      kind: "detail",
      entryAddress: item.entryAddress,
      targetAddress: item.targetAddress || item.targetLabel,
      items: [item],
    });
  }

  return rows;
}
