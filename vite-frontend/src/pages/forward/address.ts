import type { GeoLocation } from "@/lib/regions";

import {
  forwardTargetError,
  normalizeForwardTarget,
  normalizeForwardTargetList,
} from "./target-format.ts";

export interface ForwardAddressItem {
  id: number;
  address: string;
  host: string;
  location?: GeoLocation;
  copying: boolean;
}

/** Extract the host (without port/brackets) for matching addressGeo keys. */
export const addressHost = (raw: string): string => {
  const trimmed = raw.trim();

  if (!trimmed) return "";
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");

    if (end > 1) return trimmed.slice(1, end).toLowerCase();
  }

  const colons = (trimmed.match(/:/g) || []).length;

  if (colons > 1) return trimmed.toLowerCase();

  const colon = trimmed.lastIndexOf(":");

  if (colon > 0 && /^\d+$/.test(trimmed.slice(colon + 1))) {
    return trimmed.slice(0, colon).toLowerCase();
  }

  return trimmed.toLowerCase();
};

export type ForwardAddressAction =
  | { type: "none" }
  | { type: "copy"; text: string; label: string }
  | { type: "modal"; title: string; items: ForwardAddressItem[] };

export const splitAddressEntries = (value: string): string[] => {
  return value
    .replace(/\r/g, ",")
    .replace(/\n/g, ",")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item);
};

/** Normalize one configured target to the same host+port identity for matching. */
export const targetIdentityKey = (raw: string): string => {
  const trimmed = raw.trim();

  if (!trimmed) return "";

  let host = trimmed;
  let port = "";

  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");

    if (end > 1) {
      host = trimmed.slice(1, end);
      const rest = trimmed.slice(end + 1);

      if (/^:\d+$/.test(rest)) port = rest.slice(1);
    }
  } else {
    const colon = trimmed.lastIndexOf(":");

    if (colon > 0 && /^\d+$/.test(trimmed.slice(colon + 1))) {
      host = trimmed.slice(0, colon);
      port = trimmed.slice(colon + 1);
    }
  }

  const canonical = normalizeForwardTarget(trimmed);

  if (canonical) return canonical;

  const normalizedHost = addressHost(host);

  if (!normalizedHost) return "";
  if (!port) return normalizedHost;

  const normalizedPort = Number(port);

  return Number.isSafeInteger(normalizedPort) && normalizedPort > 0
    ? `${normalizedHost}:${normalizedPort}`
    : normalizedHost;
};

/** Normalize one configured entry address while keeping its actual port in the identity. */
export const entryIdentityKey = (raw: string, defaultPort: number): string => {
  const formatted = formatInAddress(raw, defaultPort);

  return formatted ? targetIdentityKey(formatted) : "";
};

/** Split configured targets exactly like the backend snapshot builder. */
export const splitForwardTargets = (value: string): string[] => {
  return value
    .replace(/\r/g, ",")
    .replace(/\n/g, ",")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item);
};

/** Validate a multi-target string (comma/newline separated); returns first error. */
export const validateForwardTargets = (value: string): string | null => {
  const items = splitForwardTargets(value);

  if (items.length === 0) return "请输入落地地址";
  for (const item of items) {
    const error = forwardTargetError(item);

    if (error) return `${item}: ${error}`;
  }

  return null;
};

/** Normalize a multi-target string preserving order; returns null if invalid. */
export const normalizeForwardTargets = (value: string): string | null => {
  return normalizeForwardTargetList(value);
};

const formatAddressWithPort = (ip: string, port: number): string => {
  if (ip.includes(":") && !ip.startsWith("[")) {
    return `[${ip}]:${port}`;
  }

  return `${ip}:${port}`;
};

const hasExplicitPort = (address: string): boolean => {
  if (/^\[[^\]]+\]:\d+$/.test(address)) return true;

  return /^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(address);
};

export const formatInAddress = (ipString: string, port: number): string => {
  if (!ipString) {
    return "";
  }

  const items = splitAddressEntries(ipString);

  if (items.length === 0) {
    return "";
  }

  const hasPort = hasExplicitPort(items[0]);

  if (hasPort) {
    if (items.length === 1) {
      return items[0];
    }

    return `${items[0]} (+${items.length - 1}个)`;
  }

  if (!port) {
    return "";
  }

  if (items.length === 1) {
    return formatAddressWithPort(items[0], port);
  }

  return `${formatAddressWithPort(items[0], port)} (+${items.length - 1}个)`;
};

export const formatRemoteAddress = (addressString: string): string => {
  if (!addressString) {
    return "";
  }

  const addresses = splitAddressEntries(addressString);

  if (addresses.length === 0) {
    return "";
  }

  if (addresses.length === 1) {
    return addresses[0];
  }

  return `${addresses[0]} (+${addresses.length - 1})`;
};

export const hasMultipleAddresses = (addressString: string): boolean => {
  if (!addressString) {
    return false;
  }

  return splitAddressEntries(addressString).length > 1;
};

export const resolveForwardAddressAction = (
  addressString: string,
  port: number | null,
  title: string,
  locations?: Record<string, GeoLocation>,
): ForwardAddressAction => {
  if (!addressString) {
    return { type: "none" };
  }

  let addresses: string[];

  if (port !== null) {
    const items = splitAddressEntries(addressString);

    if (items.length <= 1) {
      return {
        type: "copy",
        text: formatInAddress(addressString, port),
        label: title,
      };
    }

    addresses = items.every(hasExplicitPort)
      ? items
      : items.map((ip) => formatAddressWithPort(ip, port));
  } else {
    addresses = splitAddressEntries(addressString);

    if (addresses.length <= 1) {
      return {
        type: "copy",
        text: addressString,
        label: title,
      };
    }
  }

  return {
    type: "modal",
    title: `${title} (${addresses.length}个)`,
    items: addresses.map((address, index) => {
      const host = addressHost(address);

      return {
        id: index,
        address,
        host,
        location: locations?.[host],
        copying: false,
      };
    }),
  };
};
