import type {
  GlobeLine,
  GlobeLineMember,
  GlobeLineSummary,
  GlobeModel,
  GlobeRegionNode,
  GlobeSelection,
} from "../globe/model.ts";

import {
  formatGlobeLineSummary,
  globeLineSummary,
  globeLineVisibleMembers,
  globeMemberEffectiveStatus,
  lineSelectionForFilter,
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

/**
 * Route badge label: a single probe result keeps latency/status, while an
 * aggregated line reports counts instead of calling multiple results multiple
 * lines.
 */
export function formatMapRouteBadge(summary: GlobeLineSummary): string {
  if (summary.independentCount <= 1) return formatGlobeLineSummary(summary);

  return `${summary.independentCount} 个结果 · ${summary.memberCount} 条规则`;
}

export function mapRouteVisibleMembers(
  line: { members: GlobeLineMember[] },
  selection?: GlobeSelection | null,
): GlobeLineMember[] {
  return globeLineVisibleMembers(line.members, selection);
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
  // An explicit selection always narrows the map, even while the all-routes
  // switch is on; clearing the selection brings the full route view back.
  if (selection) {
    if (selection.kind === "line") {
      if (line.from === selection.from && line.to === selection.to) {
        return true;
      }

      // Loop lines are listed in details but never drawn; opening one keeps
      // the all-routes context so the cross-region map stays inspectable.
      return showAllRoutes && selection.from === selection.to;
    }

    return line.members.some((member) =>
      segmentMatchesSelection(member, selection),
    );
  }

  return showAllRoutes;
}

export interface MapLinePresentation {
  pressed: boolean;
  active: boolean;
  next: GlobeSelection;
  members: GlobeLineMember[];
  summary: GlobeLineSummary;
  status: MapRouteStatus;
}

/** Shared line selection/status derivation for route strokes and badges. */
export function mapLinePresentation(
  line: GlobeLine,
  selection: GlobeSelection | null,
): MapLinePresentation {
  const pressed =
    selection?.kind === "line" &&
    selection.from === line.from &&
    selection.to === line.to;
  const next = lineSelectionForFilter(line, selection);
  const members = mapRouteVisibleMembers(line, next);
  const matchesCurrent =
    selection !== null &&
    selection.kind !== "line" &&
    line.members.some((member) => segmentMatchesSelection(member, selection));

  return {
    pressed,
    active: !selection || pressed || matchesCurrent,
    next,
    members,
    summary: globeLineSummary(members),
    status: mapRouteStatus(members),
  };
}

/**
 * Marker keys that stay highlighted for the current selection. Unrelated
 * markers are dimmed (but remain clickable) so the selected flow stands out.
 */
export function relatedMapMarkerKeys(
  model: GlobeModel,
  selection: GlobeSelection | null,
): Set<string> | null {
  if (!selection) return null;
  const keys = new Set<string>();
  const addRegion = (regionCode: string | null, managed: boolean) => {
    if (!regionCode) return;
    keys.add(`${managed ? "managed" : "external"}:${regionCode}`);
  };

  if (selection.kind === "region") {
    if (selection.marker === "managed") addRegion(selection.regionCode, true);
    else if (selection.marker === "external")
      addRegion(selection.regionCode, false);
    else {
      addRegion(selection.regionCode, true);
      addRegion(selection.regionCode, false);
    }
  }
  for (const segment of model.segments) {
    if (!segmentMatchesSelection(segment, selection)) continue;
    addRegion(segment.sourceRegion, true);
    if (segment.targetRegion) {
      addRegion(segment.targetRegion, segment.targetManaged);
    }
  }
  if (selection.kind === "unlocated") {
    // Unlocated rules still highlight the managed regions of their entries.
    for (const segment of model.segments) {
      if (!segmentMatchesSelection(segment, selection)) continue;
      addRegion(segment.sourceRegion, true);
    }
  }

  return keys;
}
