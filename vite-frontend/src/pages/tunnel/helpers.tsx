import type { Tunnel } from "@/pages/tunnel/types";

export const TUNNEL_ORDER_KEY = "tunnel-order";

export const mapTunnelApiItems = (items: any[]): Tunnel[] => {
  return items.map((tunnel) => ({
    ...tunnel,
    type: 1,
    inx: tunnel.inx ?? 0,
    inNodeId: Array.isArray(tunnel.inNodeId) ? tunnel.inNodeId : [],
    inIp: tunnel.inIp || "",
    flow: tunnel.flow ?? 1,
    trafficRatio: tunnel.trafficRatio ?? 1,
    status: typeof tunnel.status === "number" ? tunnel.status : 0,
    createdTime: tunnel.createdTime || "",
  }));
};
