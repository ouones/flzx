import type { ForwardApiItem, NodeApiItem, TunnelApiItem } from "@/api/types";

export function normalizeOverviewKeyword(keyword: string): string {
  return keyword.trim().toLowerCase();
}

export function matchesOverviewKeyword(
  keyword: string,
  values: Array<string | number | null | undefined>,
): boolean {
  const needle = normalizeOverviewKeyword(keyword);

  if (!needle) return true;

  return values.some(
    (value) =>
      value !== null &&
      value !== undefined &&
      String(value).toLowerCase().includes(needle),
  );
}

export function filterOverviewNodes(
  nodes: NodeApiItem[],
  keyword: string,
): NodeApiItem[] {
  if (!normalizeOverviewKeyword(keyword)) return nodes;

  return nodes.filter((node) =>
    matchesOverviewKeyword(keyword, [
      node.name,
      node.serverIp as string | undefined,
      node.serverIpV4 as string | undefined,
      node.serverIpV6 as string | undefined,
      node.countryCode as string | undefined,
    ]),
  );
}

export function filterOverviewTunnels(
  tunnels: TunnelApiItem[],
  keyword: string,
  nodeNameById: Map<number, string>,
): TunnelApiItem[] {
  if (!normalizeOverviewKeyword(keyword)) return tunnels;

  return tunnels.filter((tunnel) => {
    const nodeNames: string[] = [];

    if (tunnel.entryNodeId) {
      const name = nodeNameById.get(tunnel.entryNodeId);

      if (name) nodeNames.push(name);
    }
    for (const item of tunnel.inNodeId ?? []) {
      const name = nodeNameById.get(item.nodeId);

      if (name) nodeNames.push(name);
    }

    return matchesOverviewKeyword(keyword, [
      tunnel.name,
      tunnel.inIp,
      ...nodeNames,
    ]);
  });
}

export function filterOverviewForwards(
  forwards: ForwardApiItem[],
  keyword: string,
): ForwardApiItem[] {
  if (!normalizeOverviewKeyword(keyword)) return forwards;

  return forwards.filter((forward) =>
    matchesOverviewKeyword(keyword, [
      forward.name,
      forward.remoteAddr,
      forward.tunnelName,
      forward.inIp,
      forward.inPort,
    ]),
  );
}
