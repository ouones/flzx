import type {
  NetworkSegmentResultApiItem,
  NetworkSnapshotApiData,
} from "@/api/types";

import { useCallback, useEffect, useRef, useState } from "react";

import { getNetworkSnapshot, refreshNetworkSegment } from "@/api";
import {
  nextSnapshotExpiryAt,
  normalizeLatencyResultExpiry,
  normalizeSnapshotExpiry,
} from "@/pages/forward/latency-result";
import { getRoleId, getUserId, SESSION_UPDATED_EVENT } from "@/utils/session";

export const NETWORK_SNAPSHOT_POLL_MS = 10_000;

interface SharedSnapshotState {
  userKey: string;
  snapshot: NetworkSnapshotApiData | null;
  inflight: Promise<NetworkSnapshotApiData | null> | null;
  sequence: number;
  listeners: Set<() => void>;
}

const shared: SharedSnapshotState = {
  userKey: "",
  snapshot: null,
  inflight: null,
  sequence: 0,
  listeners: new Set(),
};

let pollTimer: ReturnType<typeof setTimeout> | null = null;
let expiryTimer: ReturnType<typeof setTimeout> | null = null;

function currentUserKey(): string {
  return `${getUserId() ?? ""}:${getRoleId() ?? ""}`;
}

function isPageVisible(): boolean {
  return (
    typeof document === "undefined" || document.visibilityState !== "hidden"
  );
}

function notify() {
  shared.listeners.forEach((listener) => listener());
}

function clearPollTimer() {
  if (pollTimer !== null) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function clearExpiryTimer() {
  if (expiryTimer !== null) {
    clearTimeout(expiryTimer);
    expiryTimer = null;
  }
}

function scheduleExpiryTimer() {
  clearExpiryTimer();
  const next = nextSnapshotExpiryAt(shared.snapshot);

  if (next === null) return;
  const delay = Math.max(0, next - Date.now());

  if (delay > 2_147_483_647) {
    expiryTimer = setTimeout(scheduleExpiryTimer, 2_147_483_647);

    return;
  }
  expiryTimer = setTimeout(() => {
    expiryTimer = null;
    const normalized = normalizeSnapshotExpiry(shared.snapshot, Date.now());

    if (normalized && normalized !== shared.snapshot) {
      shared.snapshot = normalized;
      notify();
    }
    scheduleExpiryTimer();
  }, delay);
}

function schedulePoll() {
  if (
    typeof window === "undefined" ||
    shared.listeners.size === 0 ||
    !isPageVisible() ||
    pollTimer !== null
  ) {
    return;
  }
  pollTimer = setTimeout(() => {
    pollTimer = null;
    if (shared.listeners.size === 0 || !isPageVisible()) return;
    void fetchSnapshot(shared.snapshot?.revision, false)
      .catch(() => {})
      .finally(() => {
        if (shared.listeners.size > 0 && isPageVisible()) schedulePoll();
      });
  }, NETWORK_SNAPSHOT_POLL_MS);
}

function addSharedListener(listener: () => void) {
  shared.listeners.add(listener);
  schedulePoll();
  scheduleExpiryTimer();
}

function removeSharedListener(listener: () => void) {
  shared.listeners.delete(listener);
  if (shared.listeners.size === 0) {
    clearPollTimer();
    clearExpiryTimer();
  }
}

function syncUserKey(): string {
  const key = currentUserKey();

  if (shared.userKey !== key) {
    shared.userKey = key;
    shared.snapshot = null;
    shared.inflight = null;
    shared.sequence += 1;
    clearExpiryTimer();
  }

  return key;
}

function resetSharedSnapshot() {
  shared.userKey = currentUserKey();
  shared.snapshot = null;
  shared.inflight = null;
  shared.sequence += 1;
  clearExpiryTimer();
  notify();
}

if (typeof window !== "undefined") {
  window.addEventListener(SESSION_UPDATED_EVENT, resetSharedSnapshot);
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (!isPageVisible()) {
        clearPollTimer();

        return;
      }
      if (shared.listeners.size === 0) return;
      schedulePoll();
      void fetchSnapshot(shared.snapshot?.revision, false).catch(() => {});
    });
  }
}

function fetchSnapshot(
  knownRevision: string | undefined,
  force: boolean,
): Promise<NetworkSnapshotApiData | null> {
  const userKey = syncUserKey();

  if (!force && shared.inflight) {
    return shared.inflight;
  }
  const sequence = ++shared.sequence;
  let promise: Promise<NetworkSnapshotApiData | null> = Promise.resolve(null);

  promise = (async () => {
    try {
      const response = await getNetworkSnapshot(knownRevision);

      if (
        shared.userKey !== userKey ||
        currentUserKey() !== userKey ||
        shared.sequence !== sequence
      ) {
        if (shared.inflight === promise) shared.inflight = null;

        return null;
      }
      if (shared.inflight === promise) shared.inflight = null;
      if (response.code === 0 && response.data) {
        const normalized = normalizeSnapshotExpiry(
          response.data,
          Date.now(),
        ) as NetworkSnapshotApiData;

        shared.snapshot = normalized;
        scheduleExpiryTimer();
        notify();

        return normalized;
      }
      throw new Error(response.msg || "获取网络快照失败");
    } catch (error) {
      if (
        shared.inflight === promise &&
        shared.userKey === userKey &&
        shared.sequence === sequence
      ) {
        shared.inflight = null;
      }
      throw error;
    }
  })();

  shared.inflight = promise;
  promise.catch(() => {
    if (shared.inflight === promise) shared.inflight = null;
  });

  return promise;
}

export function useNetworkSnapshot() {
  const refreshSegment = useCallback(
    async (
      forwardId: number,
      segmentId: string,
    ): Promise<NetworkSegmentResultApiItem | null> => {
      const userKey = syncUserKey();

      if (!shared.snapshot || !shared.snapshot.revision) {
        await fetchSnapshot(undefined, true);
        if (
          currentUserKey() !== userKey ||
          shared.userKey !== userKey ||
          !shared.snapshot
        ) {
          return null;
        }
      }
      const revision = shared.snapshot.revision;
      const response = await refreshNetworkSegment({
        forwardId,
        segmentId,
        revision,
      });

      if (currentUserKey() !== userKey || shared.userKey !== userKey) {
        return null;
      }

      if (response.code === 0 && response.data) {
        const {
          result,
          revision: resultRevision,
          segmentId: resultId,
        } = response.data;

        if (shared.snapshot && resultRevision === shared.snapshot.revision) {
          // Apply only the requested segment; same-key siblings may be paused,
          // offline or waiting for a fresh result and are projected by the
          // authorized snapshot below instead of copied blindly.
          const effective = normalizeLatencyResultExpiry(result);
          const results: Record<string, NetworkSegmentResultApiItem> = {
            ...(shared.snapshot.results ?? {}),
            [resultId]: effective,
          };

          shared.snapshot = {
            ...shared.snapshot,
            results,
          };
          shared.sequence += 1;
          scheduleExpiryTimer();
          notify();
        }

        try {
          await fetchSnapshot(undefined, true);
        } catch {
          // Keep the requested segment's optimistic result when refresh fails
          // after a successful probe.
        }
        if (currentUserKey() !== userKey || shared.userKey !== userKey) {
          return null;
        }

        return shared.snapshot?.results?.[segmentId] ?? result;
      }
      if (response.code === 409) {
        try {
          await fetchSnapshot(undefined, true);
        } catch {
          // Ignore transient reload failure after stale revision.
        }

        return null;
      }
      throw new Error(response.msg || "刷新延迟失败");
    },
    [],
  );

  const [snapshot, setSnapshot] = useState<NetworkSnapshotApiData | null>(() =>
    shared.userKey === currentUserKey() ? shared.snapshot : null,
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);

  const reload = useCallback(async (knownRevision?: string) => {
    const userKey = syncUserKey();
    const requestId = ++requestSeqRef.current;

    if (shared.snapshot === null) {
      setSnapshot(null);
    }
    setLoading(true);
    setError(null);
    try {
      await fetchSnapshot(knownRevision, true);
      if (
        mountedRef.current &&
        requestSeqRef.current === requestId &&
        currentUserKey() === userKey &&
        shared.userKey === userKey
      ) {
        setSnapshot(shared.snapshot);
      }
    } catch (err) {
      if (
        mountedRef.current &&
        requestSeqRef.current === requestId &&
        currentUserKey() === userKey &&
        shared.userKey === userKey
      ) {
        setError(err instanceof Error ? err.message : "获取网络快照失败");
      }
    } finally {
      if (
        mountedRef.current &&
        requestSeqRef.current === requestId &&
        currentUserKey() === userKey &&
        shared.userKey === userKey
      ) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const userKey = syncUserKey();
    const requestId = ++requestSeqRef.current;
    const syncFromShared = () => {
      if (!mountedRef.current) return;
      if (shared.userKey !== userKey || currentUserKey() !== userKey) return;
      setSnapshot(shared.snapshot);
    };

    addSharedListener(syncFromShared);
    setSnapshot(shared.userKey === userKey ? shared.snapshot : null);
    setLoading(true);
    setError(null);
    let cancelled = false;

    fetchSnapshot(undefined, false)
      .then(() => {
        if (
          !cancelled &&
          mountedRef.current &&
          requestSeqRef.current === requestId &&
          currentUserKey() === userKey &&
          shared.userKey === userKey
        ) {
          setSnapshot(shared.snapshot);
        }
      })
      .catch((err) => {
        if (
          !cancelled &&
          mountedRef.current &&
          requestSeqRef.current === requestId &&
          currentUserKey() === userKey &&
          shared.userKey === userKey
        ) {
          setError(err instanceof Error ? err.message : "获取网络快照失败");
        }
      })
      .finally(() => {
        if (
          !cancelled &&
          mountedRef.current &&
          requestSeqRef.current === requestId &&
          currentUserKey() === userKey &&
          shared.userKey === userKey
        ) {
          setLoading(false);
        }
      });

    const onFocus = () => {
      if (!isPageVisible()) return;
      void reload();
    };
    const onSessionUpdated = () => {
      setSnapshot(null);
      setError(null);
      requestSeqRef.current += 1;
      void reload();
    };

    if (typeof window !== "undefined") {
      window.addEventListener("focus", onFocus);
      window.addEventListener(SESSION_UPDATED_EVENT, onSessionUpdated);
    }

    return () => {
      cancelled = true;
      mountedRef.current = false;
      removeSharedListener(syncFromShared);
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", onFocus);
        window.removeEventListener(SESSION_UPDATED_EVENT, onSessionUpdated);
      }
    };
  }, [reload]);

  return { snapshot, loading, error, reload, refreshSegment };
}
