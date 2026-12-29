import type { NetworkSnapshotApiData } from "@/api/types";

import { formatHostPort, isManualLink } from "./path-view";

export interface PortLinkMarkerInfo {
  id: number;
  upstreamForwardId?: number;
  downstreamForwardId: number;
  upstreamForwardName?: string;
  downstreamForwardName?: string;
  upstreamTarget?: string;
  downstreamEntryId: string;
  downstreamAddress: string;
}

interface EntryInfo {
  forwardId: number;
  forwardName: string;
  nodeName: string;
  address: string;
}

function entryInfoMap(
  snapshot: NetworkSnapshotApiData,
): Map<string, EntryInfo> {
  const map = new Map<string, EntryInfo>();

  for (const segment of snapshot.segments ?? []) {
    if (!map.has(segment.entry.id)) {
      map.set(segment.entry.id, {
        forwardId: segment.forwardId,
        forwardName: segment.forwardName,
        nodeName: segment.entry.nodeName,
        address: formatHostPort(segment.entry.ip, segment.entry.port),
      });
    }
  }

  return map;
}

function targetAddress(
  segment: NetworkSnapshotApiData["segments"][number] | undefined,
): string {
  if (!segment) return "";
  const target = segment.target;

  if (target.raw) return target.raw;

  return formatHostPort(target.ip || target.host, target.port);
}

export function buildPortLinkMarkers(
  snapshot: NetworkSnapshotApiData | null | undefined,
  forwardId: number | null | undefined,
): PortLinkMarkerInfo[] {
  if (!snapshot || forwardId == null) return [];
  const entries = entryInfoMap(snapshot);
  const segmentById = new Map(
    (snapshot.segments ?? []).map((segment) => [segment.id, segment]),
  );
  const markers: PortLinkMarkerInfo[] = [];
  const seen = new Set<number>();

  for (const link of snapshot.links ?? []) {
    if (!isManualLink(link) || link.markerId == null) continue;
    if (seen.has(link.markerId)) continue;
    const upstream = segmentById.get(link.upstreamSegmentId);

    if (!upstream) continue;
    if (upstream.forwardId !== forwardId && link.forwardId !== forwardId) {
      continue;
    }
    seen.add(link.markerId);
    const downstream = entries.get(link.entryId);

    markers.push({
      id: link.markerId,
      upstreamForwardId: link.upstreamForwardId ?? upstream.forwardId,
      downstreamForwardId: link.forwardId,
      upstreamForwardName: upstream.forwardName,
      downstreamForwardName: downstream?.forwardName,
      upstreamTarget: link.upstreamTarget || targetAddress(upstream),
      downstreamEntryId: link.entryId,
      downstreamAddress: downstream?.address || link.entryId,
    });
  }

  return markers.sort((a, b) => a.id - b.id);
}
