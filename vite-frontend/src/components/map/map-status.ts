import type {
  GlobeLineMember,
  GlobeRegionNode,
  GlobeSelection,
} from "../globe/model.ts";

import {
  globeMemberEffectiveStatus,
  segmentMatchesSelection,
} from "../globe/model.ts";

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

export type MapRouteStatus =
  | "success"
  | "failure"
  | "idle"
  | "paused"
  | "mixed";

export const MAP_ROUTE_STATUS_LABEL: Record<MapRouteStatus, string> = {
  success: "成功",
  failure: "失败",
  idle: "无有效结果",
  paused: "暂停",
  mixed: "混合",
};

export const MAP_ROUTE_STATUS_COLOR: Record<MapRouteStatus, string> = {
  success: "var(--success)",
  failure: "var(--danger)",
  idle: "var(--map-route-idle)",
  paused: "var(--map-route-idle)",
  mixed: "var(--warning)",
};

export const MAP_ROUTE_STATUS_DASH: Partial<Record<MapRouteStatus, string>> = {
  paused: "6 4",
};

export function mapRouteStatus(
  members: Array<Pick<GlobeLineMember, "paused" | "offline" | "status">>,
): MapRouteStatus {
  if (members.length === 0) return "idle";
  let tone: MapRouteStatus | null = null;

  for (const member of members) {
    const status = globeMemberEffectiveStatus(member);
    const memberTone: MapRouteStatus =
      status === "ok"
        ? "success"
        : status === "failed" || status === "timeout"
          ? "failure"
          : status === "paused"
            ? "paused"
            : "idle";

    if (tone === null) {
      tone = memberTone;
    } else if (tone !== memberTone) {
      return "mixed";
    }
  }

  return tone ?? "idle";
}

export function mapRouteVisibleMembers(
  line: { members: GlobeLineMember[] },
  selection?: GlobeSelection | null,
): GlobeLineMember[] {
  if (!selection || selection.kind === "line") return line.members;

  return line.members.filter((member) =>
    segmentMatchesSelection(member, selection),
  );
}

export function isMapRouteVisible(
  line: {
    from: string;
    to: string;
    members: GlobeLineMember[];
  },
  selection: GlobeSelection | null,
  showAllRoutes: boolean,
): boolean {
  if (showAllRoutes) return true;
  if (!selection) return false;
  if (selection.kind === "line") {
    return line.from === selection.from && line.to === selection.to;
  }

  return line.members.some((member) =>
    segmentMatchesSelection(member, selection),
  );
}
