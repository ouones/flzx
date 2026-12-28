import type {
  NetworkSegmentResultApiItem,
  NetworkSnapshotApiData,
} from "@/api/types";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { getRoleId, getUserId, SESSION_UPDATED_EVENT } from "@/utils/session";

type RefreshSegment = (
  forwardId: number,
  segmentId: string,
) => Promise<NetworkSegmentResultApiItem | null>;

export interface NetworkLatencyContextValue {
  snapshot: NetworkSnapshotApiData | null;
  refreshingIds: ReadonlySet<string>;
  refreshErrors: Readonly<Record<string, string>>;
  refreshSegment: RefreshSegment;
}

const NetworkLatencyContext = createContext<NetworkLatencyContextValue | null>(
  null,
);

function currentAccountKey(): string {
  return `${getUserId() ?? ""}:${getRoleId() ?? ""}`;
}

/**
 * Shares one snapshot and per-segment refresh state across the path, grouped,
 * table and detail views. Snapshot fetching stays in useNetworkSnapshot; this
 * layer only adds in-flight/error tracking around refreshSegment.
 */
export function NetworkLatencyProvider({
  snapshot,
  refreshSegment,
  children,
}: {
  snapshot: NetworkSnapshotApiData | null;
  refreshSegment: RefreshSegment;
  children: React.ReactNode;
}) {
  const [refreshingIds, setRefreshingIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [refreshErrors, setRefreshErrors] = useState<Record<string, string>>(
    {},
  );
  const refreshingRef = useRef<Set<string>>(new Set());
  const accountKeyRef = useRef(currentAccountKey());

  useEffect(() => {
    const reset = () => {
      accountKeyRef.current = currentAccountKey();
      refreshingRef.current = new Set();
      setRefreshingIds(new Set());
      setRefreshErrors({});
    };

    window.addEventListener(SESSION_UPDATED_EVENT, reset);

    return () => window.removeEventListener(SESSION_UPDATED_EVENT, reset);
  }, []);

  const refresh = useCallback<RefreshSegment>(
    async (forwardId, segmentId) => {
      if (!segmentId || refreshingRef.current.has(segmentId)) return null;
      const accountKey = currentAccountKey();

      accountKeyRef.current = accountKey;
      refreshingRef.current = new Set(refreshingRef.current).add(segmentId);
      setRefreshingIds(new Set(refreshingRef.current));
      setRefreshErrors((current) => {
        if (!(segmentId in current)) return current;
        const next = { ...current };

        delete next[segmentId];

        return next;
      });

      try {
        return await refreshSegment(forwardId, segmentId);
      } catch (err) {
        if (currentAccountKey() === accountKey) {
          setRefreshErrors((current) => ({
            ...current,
            [segmentId]: err instanceof Error ? err.message : "刷新延迟失败",
          }));
        }

        return null;
      } finally {
        if (accountKeyRef.current === accountKey) {
          const next = new Set(refreshingRef.current);

          next.delete(segmentId);
          refreshingRef.current = next;
          setRefreshingIds(next);
        }
      }
    },
    [refreshSegment],
  );

  const value = useMemo<NetworkLatencyContextValue>(
    () => ({
      snapshot,
      refreshingIds,
      refreshErrors,
      refreshSegment: refresh,
    }),
    [refresh, refreshErrors, refreshingIds, snapshot],
  );

  return (
    <NetworkLatencyContext.Provider value={value}>
      {children}
    </NetworkLatencyContext.Provider>
  );
}

export function useNetworkLatency(): NetworkLatencyContextValue | null {
  return useContext(NetworkLatencyContext);
}

export function withNetworkLatency(
  props: {
    snapshot: NetworkSnapshotApiData | null;
    refreshSegment: RefreshSegment;
  },
  children: React.ReactNode,
) {
  return (
    <NetworkLatencyProvider
      refreshSegment={props.refreshSegment}
      snapshot={props.snapshot}
    >
      {children}
    </NetworkLatencyProvider>
  );
}
