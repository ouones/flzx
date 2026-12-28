import type {
  NetworkSegmentApiItem,
  NetworkSegmentResultApiItem,
  NetworkSnapshotApiData,
} from "../../api/types.ts";
import type { SegmentDisplay } from "./path-view.ts";

import { formatHostPort, resolveSegmentDisplay } from "./path-view.ts";

export interface SegmentLatencyItem {
  segment: NetworkSegmentApiItem;
  result?: NetworkSegmentResultApiItem;
  display: SegmentDisplay;
  entryLabel: string;
  entryAddress: string;
  targetLabel: string;
  targetAddress: string;
  isDomain: boolean;
  isDNSMulti: boolean;
  isBranching: boolean;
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
    isDomain: segment.target?.kind === "domain",
    isDNSMulti: (segment.resolvedCount ?? 1) > 1,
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
