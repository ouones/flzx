import type {
  NetworkSegmentResultApiItem,
  NetworkSnapshotApiData,
} from "@/api/types";

import { useCallback, useEffect, useRef, useState } from "react";

import { getNetworkSnapshot, refreshNetworkSegment } from "@/api";
import { segmentProbeKey } from "@/pages/forward/segment-latency";
import { getRoleId, getUserId, SESSION_UPDATED_EVENT } from "@/utils/session";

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

function currentUserKey(): string {
  return `${getUserId() ?? ""}:${getRoleId() ?? ""}`;
}

function notify() {
  shared.listeners.forEach((listener) => listener());
}

function syncUserKey(): string {
  const key = currentUserKey();

  if (shared.userKey !== key) {
    shared.userKey = key;
    shared.snapshot = null;
    shared.inflight = null;
    shared.sequence += 1;
  }

  return key;
}

function resetSharedSnapshot() {
  shared.userKey = currentUserKey();
  shared.snapshot = null;
  shared.inflight = null;
  shared.sequence += 1;
  notify();
}

if (typeof window !== "undefined") {
  window.addEventListener(SESSION_UPDATED_EVENT, resetSharedSnapshot);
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
  const promise = (async () => {
    const response = await getNetworkSnapshot(knownRevision);

    if (currentUserKey() !== userKey || shared.sequence !== sequence) {
      return shared.snapshot;
    }
    shared.inflight = null;
    if (response.code === 0 && response.data) {
      shared.snapshot = response.data;
      notify();

      return response.data;
    }
    throw new Error(response.msg || "获取网络快照失败");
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
        if (currentUserKey() !== userKey || !shared.snapshot) return null;
      }
      const revision = shared.snapshot.revision;
      const response = await refreshNetworkSegment({
        forwardId,
        segmentId,
        revision,
      });

      if (currentUserKey() !== userKey) return null;

      if (response.code === 0 && response.data) {
        const { result, revision: resultRevision } = response.data;

        if (!shared.snapshot || resultRevision !== shared.snapshot.revision) {
          await fetchSnapshot(undefined, true);

          return result;
        }
        shared.sequence += 1;
        shared.inflight = null;
        const refreshedSegment = (shared.snapshot.segments ?? []).find(
          (segment) => segment.id === segmentId,
        );
        const probeKey = refreshedSegment
          ? segmentProbeKey(refreshedSegment)
          : undefined;
        const results: Record<string, NetworkSegmentResultApiItem> = {
          ...(shared.snapshot.results ?? {}),
          [segmentId]: result,
        };

        if (probeKey) {
          for (const segment of shared.snapshot.segments ?? []) {
            if (
              segment.id !== segmentId &&
              segmentProbeKey(segment) === probeKey
            ) {
              results[segment.id] = result;
            }
          }
        }
        shared.snapshot = {
          ...shared.snapshot,
          results,
        };
        notify();

        return result;
      }
      if (response.code === 409) {
        await fetchSnapshot(undefined, true);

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

  const syncFromShared = useCallback(() => {
    if (!mountedRef.current) return;
    if (shared.userKey !== currentUserKey()) return;
    setSnapshot(shared.snapshot);
  }, []);

  const reload = useCallback(async (knownRevision?: string) => {
    const userKey = syncUserKey();

    if (shared.snapshot === null) {
      setSnapshot(null);
    }
    setLoading(true);
    setError(null);
    try {
      await fetchSnapshot(knownRevision, true);
      if (mountedRef.current && currentUserKey() === userKey) {
        setSnapshot(shared.snapshot);
      }
    } catch (err) {
      if (mountedRef.current && currentUserKey() === userKey) {
        setError(err instanceof Error ? err.message : "获取网络快照失败");
      }
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    shared.listeners.add(syncFromShared);
    const userKey = syncUserKey();

    setSnapshot(shared.snapshot);
    setLoading(true);
    setError(null);
    let cancelled = false;

    fetchSnapshot(undefined, false)
      .then(() => {
        if (!cancelled && mountedRef.current && currentUserKey() === userKey) {
          setSnapshot(shared.snapshot);
        }
      })
      .catch((err) => {
        if (!cancelled && mountedRef.current && currentUserKey() === userKey) {
          setError(err instanceof Error ? err.message : "获取网络快照失败");
        }
      })
      .finally(() => {
        if (!cancelled && mountedRef.current) setLoading(false);
      });

    const onFocus = () => {
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        return;
      }
      void reload();
    };
    const onSessionUpdated = () => {
      setSnapshot(null);
      setError(null);
      void reload();
    };

    if (typeof window !== "undefined") {
      window.addEventListener("focus", onFocus);
      window.addEventListener(SESSION_UPDATED_EVENT, onSessionUpdated);
    }

    return () => {
      cancelled = true;
      mountedRef.current = false;
      shared.listeners.delete(syncFromShared);
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", onFocus);
        window.removeEventListener(SESSION_UPDATED_EVENT, onSessionUpdated);
      }
    };
  }, [reload, syncFromShared]);

  return { snapshot, loading, error, reload, refreshSegment };
}
