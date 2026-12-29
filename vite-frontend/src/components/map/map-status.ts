import type { GlobeRegionNode } from "../globe/model.ts";

export type ManagedRegionStatus = "online" | "partial" | "offline";

export const MANAGED_REGION_STATUS_LABEL: Record<ManagedRegionStatus, string> =
  {
    online: "全部在线",
    partial: "部分离线",
    offline: "全部离线",
  };

export const MANAGED_REGION_STATUS_TONE: Record<ManagedRegionStatus, string> = {
  online: "var(--success)",
  partial: "var(--warning)",
  offline: "var(--danger)",
};

/** Aggregates managed-server online state for one region. */
export function managedRegionStatus(
  region: Pick<GlobeRegionNode, "onlineCount" | "offlineCount">,
): ManagedRegionStatus {
  if (region.onlineCount === 0) return "offline";
  if (region.offlineCount === 0) return "online";

  return "partial";
}

/** Text status for a single managed server in the marker preview card. */
export function managedServerStatusLabel(
  server: Pick<{ offline: boolean }, "offline">,
): string {
  return server.offline ? "离线" : "在线";
}
