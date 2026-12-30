import { normalizeListenIP } from "./target-format.ts";

interface EntryNodeLike {
  id: number;
  serverIp?: string;
  serverIpV4?: string;
  serverIpV6?: string;
  extraIPs?: string;
}

interface TunnelLike {
  id: number;
  inNodeId?: Array<{ nodeId: number }>;
}

/** Valid IPv4/IPv6 literals of one managed server; domains are ignored. */
export const parseNodeEntryIPs = (node?: EntryNodeLike): string[] => {
  if (!node) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (value?: string) => {
    if (!value) return;
    const ip = normalizeListenIP(value);

    if (ip && !seen.has(ip)) {
      seen.add(ip);
      out.push(ip);
    }
  };

  add(node.serverIpV4);
  add(node.serverIpV6);
  add(node.serverIp);
  (node.extraIPs || "").split(/[,\s]+/).forEach(add);

  return out;
};

/** Entry IP choices per tunnel: only managed entry-server IPv4/IPv6 literals. */
export const buildTunnelEntryIPOptions = (
  tunnels: TunnelLike[],
  nodes: EntryNodeLike[],
): Map<number, string[]> => {
  const map = new Map<number, string[]>();
  const nodeMap = new Map(nodes.map((node) => [node.id, node]));

  for (const tunnel of tunnels) {
    const collected: string[] = [];
    const seen = new Set<string>();

    for (const entry of tunnel.inNodeId || []) {
      for (const ip of parseNodeEntryIPs(nodeMap.get(entry.nodeId))) {
        if (!seen.has(ip)) {
          seen.add(ip);
          collected.push(ip);
        }
      }
    }
    map.set(tunnel.id, collected);
  }

  return map;
};

/** Keep the current rule's valid listener selectable while editing that tunnel. */
export const addCurrentListenIPOption = (
  options: string[],
  currentInIP?: string,
): string[] => {
  const currentIP = normalizeListenIP(currentInIP || "");

  if (!currentIP || options.includes(currentIP)) return options;

  return [...options, currentIP];
};
