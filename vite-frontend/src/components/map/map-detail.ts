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

export interface ExternalHostEndpoint {
  ip: string;
  ports: number[];
}

export interface ExternalHostSummary {
  host: string;
  ips: string[];
  endpoints: ExternalHostEndpoint[];
}

export interface ExternalHostGroup extends ExternalHostSummary {
  nodes: GlobeExternalNode[];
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

interface HostAccumulator {
  nodes: GlobeExternalNode[];
  ips: Set<string>;
  endpoints: Map<string, Set<number>>;
}

/**
 * Groups resolved external branches by host. The host is counted once while
 * every resolved IP and its ports stay available for the card and details.
 */
export function externalHostGroups(
  nodes: GlobeExternalNode[],
): ExternalHostGroup[] {
  const byHost = new Map<string, HostAccumulator>();

  for (const node of nodes) {
    const host = externalNodeHost(node);

    if (!host) continue;
    let group = byHost.get(host);

    if (!group) {
      group = { nodes: [], ips: new Set(), endpoints: new Map() };
      byHost.set(host, group);
    }
    group.nodes.push(node);
    const ip = node.ip.trim() || host;
    const ports = group.endpoints.get(ip) ?? new Set<number>();

    if (node.ip.trim()) group.ips.add(node.ip.trim());
    for (const port of node.ports) {
      if (port > 0) ports.add(port);
    }
    group.endpoints.set(ip, ports);
  }

  const compareText = (a: string, b: string) =>
    a.localeCompare(b, undefined, { numeric: true });

  return Array.from(byHost.entries())
    .map(([host, group]) => ({
      host,
      ips: Array.from(group.ips).sort(compareText),
      endpoints: Array.from(group.endpoints.entries())
        .map(([ip, ports]) => ({
          ip,
          ports: Array.from(ports).sort((a, b) => a - b),
        }))
        .sort((a, b) => compareText(a.ip, b.ip)),
      nodes: group.nodes,
    }))
    .sort((a, b) => compareText(a.host, b.host));
}

/** Unique external host count across resolved branches of the same host. */
export function externalHostCount(nodes: GlobeExternalNode[]): number {
  const hosts = new Set<string>();

  for (const node of nodes) {
    const host = externalNodeHost(node);

    if (host) hosts.add(host);
  }

  return hosts.size;
}

/** Unique external hostnames with all resolved IP addresses preserved. */
export function externalHostSummaries(
  nodes: GlobeExternalNode[],
): ExternalHostSummary[] {
  return externalHostGroups(nodes).map(({ host, ips, endpoints }) => ({
    host,
    ips,
    endpoints,
  }));
}
