import type {
  NetworkSegmentResultApiItem,
  NetworkSnapshotApiData,
} from "@/api/types";

export interface ExpirableLatencyResult {
  status: string;
  latencyMs?: number | null;
  checkedAt?: number;
  expiresAt?: number;
  message?: string;
}

const NON_EXPIRING_STATUSES = new Set([
  "untested",
  "paused",
  "offline",
  "unsupported",
  "expired",
]);

export function isLatencyResultExpired(
  result: ExpirableLatencyResult | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!result || !result.expiresAt || result.expiresAt <= 0) return false;
  if (NON_EXPIRING_STATUSES.has(result.status)) return false;

  return nowMs >= result.expiresAt;
}

export function normalizeLatencyResultExpiry<T extends ExpirableLatencyResult>(
  result: T,
  nowMs: number = Date.now(),
): T {
  if (!isLatencyResultExpired(result, nowMs)) return result;

  return {
    ...result,
    status: "expired",
    latencyMs: null,
    message: "检测结果已过期",
  };
}

export function normalizeSnapshotExpiry(
  snapshot: NetworkSnapshotApiData | null,
  nowMs: number = Date.now(),
): NetworkSnapshotApiData | null {
  if (!snapshot?.results) return snapshot;
  let changed = false;
  const results: Record<string, NetworkSegmentResultApiItem> = {};

  for (const [id, result] of Object.entries(snapshot.results)) {
    const normalized = normalizeLatencyResultExpiry(result, nowMs);

    if (normalized !== result) changed = true;
    results[id] = normalized;
  }

  return changed ? { ...snapshot, results } : snapshot;
}

export function nextSnapshotExpiryAt(
  snapshot: NetworkSnapshotApiData | null,
): number | null {
  let next: number | null = null;

  for (const result of Object.values(snapshot?.results ?? {})) {
    if (!result.expiresAt || result.expiresAt <= 0) continue;
    if (NON_EXPIRING_STATUSES.has(result.status)) continue;
    if (next === null || result.expiresAt < next) next = result.expiresAt;
  }

  return next;
}
