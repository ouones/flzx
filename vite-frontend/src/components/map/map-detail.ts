import type {
  GlobeExternalNode,
  GlobeMarkerType,
  GlobeModel,
  GlobeServer,
} from "../globe/model.ts";

import { externalNodeHost } from "../globe/model.ts";
import { regionName } from "../../lib/regions.ts";

export interface MapRegionDetailNodes {
  name: string;
  servers: GlobeServer[];
  externalNodes: GlobeExternalNode[];
}

export interface ExternalHostSummary {
  host: string;
  ips: string[];
}

/**
 * Region details honour the marker type: a managed dot lists only managed
 * servers while an external diamond lists only external nodes. A plain region
 * selection still lists both groups.
 */
export function regionDetailNodes(
  model: GlobeModel,
  regionCode: string,
  marker?: GlobeMarkerType,
): MapRegionDetailNodes {
  const managed = model.regions.find(
    (region) => region.regionCode === regionCode,
  );
  const external = model.externalRegions.find(
    (region) => region.regionCode === regionCode,
  );
  const servers = marker === "external" ? [] : (managed?.servers ?? []).slice();
  const externalNodes =
    marker === "managed"
      ? []
      : (external?.externalNodes ?? managed?.externalNodes ?? []).slice();

  return {
    name: managed?.name ?? external?.name ?? regionName(regionCode),
    servers,
    externalNodes,
  };
}

/** Unique external hostnames with all resolved IP addresses preserved. */
export function externalHostSummaries(
  nodes: GlobeExternalNode[],
): ExternalHostSummary[] {
  const byHost = new Map<string, Set<string>>();

  for (const node of nodes) {
    const host = externalNodeHost(node);

    if (!host) continue;
    const ips = byHost.get(host) ?? new Set<string>();
    const ip = node.ip.trim();

    if (ip) ips.add(ip);
    byHost.set(host, ips);
  }

  return Array.from(byHost.entries())
    .map(([host, ips]) => ({
      host,
      ips: Array.from(ips).sort((a, b) =>
        a.localeCompare(b, undefined, { numeric: true }),
      ),
    }))
    .sort((a, b) => a.host.localeCompare(b.host, undefined, { numeric: true }));
}
