import { useCallback, useEffect, useState } from "react";

import { useMobileBreakpoint } from "@/hooks/useMobileBreakpoint";
import { getUserId } from "@/utils/session";

export function globeCollapsedStorageKey(
  userId: number | null,
  pageKey: string,
  mobile: boolean,
): string {
  return `flzx:globe:collapsed:${userId ?? "guest"}:${pageKey}:${
    mobile ? "mobile" : "desktop"
  }`;
}

export function defaultGlobeCollapsed(
  pageKey: string,
  mobile: boolean,
): boolean {
  // Desktop expands all four pages; phones default-expand only the overview.
  return mobile && pageKey !== "overview";
}

function readCollapsed(key: string, fallback: boolean): boolean {
  try {
    const raw = localStorage.getItem(key);

    if (raw === null) return fallback;
    const parsed = JSON.parse(raw);

    return typeof parsed === "boolean" ? parsed : fallback;
  } catch {
    return fallback;
  }
}

/** Remembers the globe expand/collapse choice per account, page and device type. */
export function useGlobeCollapsed(pageKey: string) {
  const mobile = useMobileBreakpoint();
  const userId = getUserId();
  const key = globeCollapsedStorageKey(userId, pageKey, mobile);
  const fallback = defaultGlobeCollapsed(pageKey, mobile);
  const [collapsed, setCollapsedState] = useState<boolean>(() =>
    readCollapsed(key, fallback),
  );

  useEffect(() => {
    setCollapsedState(readCollapsed(key, fallback));
  }, [key, fallback]);

  const setCollapsed = useCallback(
    (value: boolean | ((current: boolean) => boolean)) => {
      setCollapsedState((current) => {
        const next = typeof value === "function" ? value(current) : value;

        try {
          localStorage.setItem(key, JSON.stringify(next));
        } catch {
          // Keep the in-tab preference when storage is unavailable.
        }

        return next;
      });
    },
    [key],
  );

  return [collapsed, setCollapsed] as const;
}
