import type { ForwardApiItem } from "@/api/types";

import {
  Forward,
  ForwardGroupOrderMap,
  ForwardGroupCollapsedMap,
} from "@/pages/forward/types";

/** Grouping, ordering and display helpers for the forward page (no React state). */
export const UNKNOWN_FORWARD_USER_NAME = "未知用户";
export const UNCATEGORIZED_FORWARD_TUNNEL_NAME = "未分类";
export const FORWARD_COMPACT_MODE_CONFIG_KEY = "forward_compact_mode";
export const FORWARD_COMPACT_MODE_EVENT = "forwardCompactModeChanged";
export const FORWARD_GROUP_ORDER_CONFIG_KEY = "forward_group_order_map";
export const FORWARD_GROUP_COLLAPSED_CONFIG_KEY = "forward_group_collapsed_map";
export const FORWARD_GROUP_ORDER_LOCAL_STORAGE_PREFIX = "forward-group-order";
export const FORWARD_GROUP_COLLAPSED_LOCAL_STORAGE_PREFIX =
  "forward-group-collapsed";
export const FORWARD_TUNNEL_GROUP_SORTABLE_PREFIX = "forward-tunnel-group";
export const normalizeForwardUserName = (userName?: string): string => {
  const normalized = (userName || UNKNOWN_FORWARD_USER_NAME).trim();

  return normalized || UNKNOWN_FORWARD_USER_NAME;
};

export const compareForwardUserNameAsc = (a: string, b: string): number => {
  return a.localeCompare(b, "en", {
    sensitivity: "base",
    numeric: true,
  });
};

export const normalizeForwardTunnelName = (tunnelName?: string): string => {
  const normalized = (tunnelName || "").trim();

  return normalized || UNCATEGORIZED_FORWARD_TUNNEL_NAME;
};

export const buildForwardTunnelGroupKey = (tunnelName?: string): string => {
  const normalized = normalizeForwardTunnelName(tunnelName);

  if (normalized === UNCATEGORIZED_FORWARD_TUNNEL_NAME) {
    return "__uncategorized__";
  }

  return normalized.toLocaleLowerCase();
};

export const compareForwardTunnelNameAsc = (a: string, b: string): number => {
  return a.localeCompare(b, "en", {
    sensitivity: "base",
    numeric: true,
  });
};

export const compareForwardTunnelGroupKeyAsc = (
  a: string,
  b: string,
): number => {
  const aIsUncategorized = a === "__uncategorized__";
  const bIsUncategorized = b === "__uncategorized__";

  if (aIsUncategorized !== bIsUncategorized) {
    return aIsUncategorized ? 1 : -1;
  }

  return compareForwardTunnelNameAsc(a, b);
};

export const buildForwardGroupOrderLocalKey = (): string => {
  return `${FORWARD_GROUP_ORDER_LOCAL_STORAGE_PREFIX}:admin`;
};

export const buildForwardGroupCollapsedLocalKey = (): string => {
  return `${FORWARD_GROUP_COLLAPSED_LOCAL_STORAGE_PREFIX}:admin`;
};

export const parsePreferenceMap = <T>(
  raw: string | null,
): Record<string, T> | null => {
  if (!raw) {
    return null;
  }

  try {
    const parsed = JSON.parse(raw);

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }

    return parsed as Record<string, T>;
  } catch {
    return null;
  }
};

export const parseGroupOrderMap = (
  raw: string | null,
): ForwardGroupOrderMap => {
  const parsed = parsePreferenceMap<unknown>(raw);

  if (!parsed) {
    return {};
  }

  const result: ForwardGroupOrderMap = {};

  Object.entries(parsed).forEach(([userId, value]) => {
    if (!Array.isArray(value)) {
      return;
    }

    const keys = value
      .map((item) => (typeof item === "string" ? item.trim() : ""))
      .filter((item) => item !== "");

    if (keys.length > 0) {
      result[userId] = Array.from(new Set(keys));
    }
  });

  return result;
};

export const parseGroupCollapsedMap = (
  raw: string | null,
): ForwardGroupCollapsedMap => {
  const parsed = parsePreferenceMap<unknown>(raw);

  if (!parsed) {
    return {};
  }

  const result: ForwardGroupCollapsedMap = {};

  Object.entries(parsed).forEach(([key, value]) => {
    if (typeof value === "boolean") {
      result[key] = value;
    }
  });

  return result;
};

export const sanitizeGroupOrderMap = (
  source: ForwardGroupOrderMap,
  availableTunnelKeys: Set<string>,
): ForwardGroupOrderMap => {
  const sanitized: ForwardGroupOrderMap = {};

  if (availableTunnelKeys.size === 0) {
    return sanitized;
  }
  {
    const availableKeys = availableTunnelKeys;
    const orderFromSource = source["0"] || [];
    const used = new Set<string>();
    const merged: string[] = [];

    orderFromSource.forEach((key) => {
      if (!availableKeys.has(key) || used.has(key)) {
        return;
      }

      used.add(key);
      merged.push(key);
    });

    Array.from(availableKeys)
      .sort(compareForwardTunnelGroupKeyAsc)
      .forEach((key) => {
        if (!used.has(key)) {
          used.add(key);
          merged.push(key);
        }
      });

    if (merged.length > 0) {
      sanitized["0"] = merged;
    }
  }

  return sanitized;
};

export const sanitizeGroupCollapsedMap = (
  source: ForwardGroupCollapsedMap,
  availableCollapseKeys: Set<string>,
): ForwardGroupCollapsedMap => {
  const sanitized: ForwardGroupCollapsedMap = {};

  availableCollapseKeys.forEach((key) => {
    if (source[key] === true) {
      sanitized[key] = true;
    }
  });

  return sanitized;
};

export const buildTunnelGroupCollapseKey = (tunnelKey: string): string => {
  return `0:${tunnelKey}`;
};

export const buildTunnelGroupSortableId = (tunnelKey: string): string => {
  return `${FORWARD_TUNNEL_GROUP_SORTABLE_PREFIX}:0:${tunnelKey}`;
};

export const parseTunnelGroupSortableId = (
  value: unknown,
): { tunnelKey: string } | null => {
  if (typeof value !== "string") {
    return null;
  }

  if (!value.startsWith(`${FORWARD_TUNNEL_GROUP_SORTABLE_PREFIX}:`)) {
    return null;
  }

  const parts = value.split(":");

  if (parts.length < 3) {
    return null;
  }

  const tunnelKey = parts.slice(2).join(":").trim();

  if (tunnelKey === "") {
    return null;
  }

  return { tunnelKey };
};

export const buildAvailableGroupData = (
  forwards: Forward[],
): {
  availableTunnelKeys: Set<string>;
  availableCollapseKeys: Set<string>;
} => {
  const availableTunnelKeys = new Set<string>();
  const availableCollapseKeys = new Set<string>();

  forwards.forEach((forward) => {
    const tunnelKey = buildForwardTunnelGroupKey(forward.tunnelName);

    availableTunnelKeys.add(tunnelKey);
    availableCollapseKeys.add(buildTunnelGroupCollapseKey(tunnelKey));
  });

  return { availableTunnelKeys, availableCollapseKeys };
};

export const isSameStringArray = (a: string[], b: string[]): boolean => {
  if (a.length !== b.length) {
    return false;
  }

  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }

  return true;
};

export const isSameGroupOrderMap = (
  a: ForwardGroupOrderMap,
  b: ForwardGroupOrderMap,
): boolean => {
  const aKeys = Object.keys(a).sort(compareForwardTunnelNameAsc);
  const bKeys = Object.keys(b).sort(compareForwardTunnelNameAsc);

  if (!isSameStringArray(aKeys, bKeys)) {
    return false;
  }

  for (const key of aKeys) {
    if (!isSameStringArray(a[key] || [], b[key] || [])) {
      return false;
    }
  }

  return true;
};

export const isSameGroupCollapsedMap = (
  a: ForwardGroupCollapsedMap,
  b: ForwardGroupCollapsedMap,
): boolean => {
  const aKeys = Object.keys(a).sort(compareForwardTunnelNameAsc);
  const bKeys = Object.keys(b).sort(compareForwardTunnelNameAsc);

  if (!isSameStringArray(aKeys, bKeys)) {
    return false;
  }

  for (const key of aKeys) {
    if (a[key] !== b[key]) {
      return false;
    }
  }

  return true;
};

export const mapForwardApiItems = (items: ForwardApiItem[]): Forward[] => {
  return (items || []).map((forward) => ({
    id: forward.id,
    name: forward.name,
    tunnelId: forward.tunnelId ?? 0,
    tunnelName: forward.tunnelName || "",
    inIp: forward.inIp || "",
    listenIp: forward.listenIp,
    inPort: forward.inPort ?? 0,
    remoteAddr: forward.remoteAddr || "",
    addressGeo:
      forward.addressGeo && typeof forward.addressGeo === "object"
        ? forward.addressGeo
        : undefined,
    strategy: typeof forward.strategy === "string" ? forward.strategy : "round",
    status: typeof forward.status === "number" ? forward.status : 0,
    inFlow: forward.inFlow ?? 0,
    outFlow: forward.outFlow ?? 0,
    createdTime:
      typeof forward.createdTime === "string" ? forward.createdTime : "",
    updatedTime:
      typeof forward.updatedTime === "number" ? forward.updatedTime : undefined,
    inx: typeof forward.inx === "number" ? forward.inx : undefined,
    proxyProtocol:
      typeof forward.proxyProtocol === "number"
        ? forward.proxyProtocol
        : undefined,
    proxyProtocolReceive:
      typeof forward.proxyProtocolReceive === "number"
        ? forward.proxyProtocolReceive
        : 0,
    proxyProtocolSend:
      typeof forward.proxyProtocolSend === "number"
        ? forward.proxyProtocolSend
        : typeof forward.proxyProtocol === "number"
          ? forward.proxyProtocol
          : 0,
    serviceRunning: forward.status === 1,
  }));
};
