import type { DragEndEvent } from "@dnd-kit/core";
import type {
  Forward,
  ForwardGroupCollapsedMap,
  ForwardGroupOrderMap,
  ForwardTunnelGroup,
} from "@/pages/forward/types";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";
import {
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { arrayMove, sortableKeyboardCoordinates } from "@dnd-kit/sortable";

import { getConfigByName, updateConfig, updateForwardOrder } from "@/api";
import { pageCached, useCachedState } from "@/hooks/use-cached-state";
import {
  buildAvailableGroupData,
  buildForwardGroupCollapsedLocalKey,
  buildForwardGroupOrderLocalKey,
  buildForwardTunnelGroupKey,
  buildTunnelGroupCollapseKey,
  compareForwardTunnelNameAsc,
  FORWARD_COMPACT_MODE_CONFIG_KEY,
  FORWARD_COMPACT_MODE_EVENT,
  FORWARD_GROUP_COLLAPSED_CONFIG_KEY,
  FORWARD_GROUP_ORDER_CONFIG_KEY,
  isSameGroupCollapsedMap,
  isSameGroupOrderMap,
  normalizeForwardTunnelName,
  parseGroupCollapsedMap,
  parseGroupOrderMap,
  parsePreferenceMap,
  parseTunnelGroupSortableId,
  sanitizeGroupCollapsedMap,
  sanitizeGroupOrderMap,
  UNCATEGORIZED_FORWARD_TUNNEL_NAME,
} from "@/pages/forward/grouping";
import {
  FORWARD_ORDER_KEY,
  planForwardMove,
  sortForwardsWithFallbackOrder,
} from "@/pages/forward/order";
import { saveOrder } from "@/utils/order-storage";

export interface ForwardSearchParams {
  name: string;
  tunnelId: string;
  inPort: string;
  remoteAddr: string;
}

export interface UseForwardGroupingOptions {
  pageKey: string;
  forwards: Forward[];
  forwardOrder: number[];
  refreshForwardList: (loading?: boolean) => Promise<void>;
}

/** Manages compact mode, search filters, tunnel grouping, collapse persistence, and DnD ordering. */
export function useForwardGrouping({
  pageKey,
  forwards,
  forwardOrder,
  refreshForwardList,
}: UseForwardGroupingOptions) {
  const [compactMode, setCompactMode] = useState(false);

  const [searchParams, setSearchParams] = useState<ForwardSearchParams>({
    name: "",
    tunnelId: "all",
    inPort: "",
    remoteAddr: "",
  });
  const [isSearchModalOpen, setIsSearchModalOpen] = useState(false);

  const resetSearchParams = useCallback(() => {
    setSearchParams({
      name: "",
      tunnelId: "all",
      inPort: "",
      remoteAddr: "",
    });
  }, []);

  const activeFilterCount =
    (searchParams.name.trim() ? 1 : 0) +
    (searchParams.tunnelId !== "all" ? 1 : 0) +
    (searchParams.inPort.trim() ? 1 : 0) +
    (searchParams.remoteAddr.trim() ? 1 : 0);

  const [groupOrderMap, setGroupOrderMap] =
    useCachedState<ForwardGroupOrderMap>(pageKey, "groupOrderMap", {});
  const [collapsedTunnelGroups, setCollapsedTunnelGroups] =
    useCachedState<ForwardGroupCollapsedMap>(pageKey, "collapsedGroups", {});
  // A revisit keeps the cached grouping on screen while it reloads.
  const [groupPreferenceHydrated, setGroupPreferenceHydrated] = useState(() =>
    pageCached(pageKey),
  );

  const persistGroupOrderToLocal = useCallback(
    (nextOrderMap: ForwardGroupOrderMap) => {
      try {
        localStorage.setItem(
          buildForwardGroupOrderLocalKey(),
          JSON.stringify(nextOrderMap),
        );
      } catch {}
    },
    [],
  );

  const persistGroupCollapsedToLocal = useCallback(
    (nextCollapsedMap: ForwardGroupCollapsedMap) => {
      try {
        localStorage.setItem(
          buildForwardGroupCollapsedLocalKey(),
          JSON.stringify(nextCollapsedMap),
        );
      } catch {}
    },
    [],
  );

  const persistGroupOrderToGlobal = useCallback(
    async (nextOrderMap: ForwardGroupOrderMap): Promise<void> => {
      try {
        const currentRes = await getConfigByName(
          FORWARD_GROUP_ORDER_CONFIG_KEY,
        );
        const globalMap =
          parsePreferenceMap<ForwardGroupOrderMap>(
            currentRes.code === 0 && typeof currentRes.data?.value === "string"
              ? currentRes.data.value
              : null,
          ) || {};

        globalMap["0"] = nextOrderMap;

        const saveRes = await updateConfig(
          FORWARD_GROUP_ORDER_CONFIG_KEY,
          JSON.stringify(globalMap),
        );

        if (saveRes.code !== 0) {
          toast.error(saveRes.msg || "保存分组排序失败");
        }
      } catch {
        toast.error("保存分组排序失败");
      }
    },
    [],
  );

  const persistGroupCollapsedToGlobal = useCallback(
    async (nextCollapsedMap: ForwardGroupCollapsedMap): Promise<void> => {
      try {
        const currentRes = await getConfigByName(
          FORWARD_GROUP_COLLAPSED_CONFIG_KEY,
        );
        const globalMap =
          parsePreferenceMap<ForwardGroupCollapsedMap>(
            currentRes.code === 0 && typeof currentRes.data?.value === "string"
              ? currentRes.data.value
              : null,
          ) || {};

        globalMap["0"] = nextCollapsedMap;

        const saveRes = await updateConfig(
          FORWARD_GROUP_COLLAPSED_CONFIG_KEY,
          JSON.stringify(globalMap),
        );

        if (saveRes.code !== 0) {
          toast.error(saveRes.msg || "保存分组折叠状态失败");
        }
      } catch {
        toast.error("保存分组折叠状态失败");
      }
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;

    const loadGroupPreferences = async () => {
      let localOrderMap: ForwardGroupOrderMap = {};
      let localCollapsedMap: ForwardGroupCollapsedMap = {};

      try {
        localOrderMap = parseGroupOrderMap(
          localStorage.getItem(buildForwardGroupOrderLocalKey()),
        );
      } catch {
        localOrderMap = {};
      }

      try {
        localCollapsedMap = parseGroupCollapsedMap(
          localStorage.getItem(buildForwardGroupCollapsedLocalKey()),
        );
      } catch {
        localCollapsedMap = {};
      }

      {
        try {
          const [globalOrderRes, globalCollapsedRes] = await Promise.all([
            getConfigByName(FORWARD_GROUP_ORDER_CONFIG_KEY),
            getConfigByName(FORWARD_GROUP_COLLAPSED_CONFIG_KEY),
          ]);

          const globalOrderMap = parsePreferenceMap<ForwardGroupOrderMap>(
            globalOrderRes.code === 0 &&
              typeof globalOrderRes.data?.value === "string"
              ? globalOrderRes.data.value
              : null,
          );
          const globalCollapsedMap =
            parsePreferenceMap<ForwardGroupCollapsedMap>(
              globalCollapsedRes.code === 0 &&
                typeof globalCollapsedRes.data?.value === "string"
                ? globalCollapsedRes.data.value
                : null,
            );

          const globalOrderBucket = globalOrderMap?.["0"];
          const globalCollapsedBucket = globalCollapsedMap?.["0"];

          if (
            globalOrderBucket &&
            typeof globalOrderBucket === "object" &&
            !Array.isArray(globalOrderBucket)
          ) {
            localOrderMap = parseGroupOrderMap(
              JSON.stringify(globalOrderBucket),
            );
          }

          if (
            globalCollapsedBucket &&
            typeof globalCollapsedBucket === "object" &&
            !Array.isArray(globalCollapsedBucket)
          ) {
            localCollapsedMap = parseGroupCollapsedMap(
              JSON.stringify(globalCollapsedBucket),
            );
          }
        } catch {}
      }

      if (cancelled) {
        return;
      }

      setGroupOrderMap(localOrderMap);
      setCollapsedTunnelGroups(localCollapsedMap);
      persistGroupOrderToLocal(localOrderMap);
      persistGroupCollapsedToLocal(localCollapsedMap);
      setGroupPreferenceHydrated(true);
    };

    if (!pageCached(pageKey)) setGroupPreferenceHydrated(false);
    void loadGroupPreferences();

    return () => {
      cancelled = true;
    };
  }, [
    pageKey,
    persistGroupCollapsedToLocal,
    persistGroupOrderToLocal,
    setCollapsedTunnelGroups,
    setGroupOrderMap,
  ]);

  useEffect(() => {
    const loadForwardCompactMode = async () => {
      try {
        const response = await getConfigByName(FORWARD_COMPACT_MODE_CONFIG_KEY);
        const enabled =
          response.code === 0 &&
          typeof response.data?.value === "string" &&
          response.data.value === "true";

        setCompactMode(enabled);
      } catch {
        setCompactMode(false);
      }
    };

    const handleCompactModeChanged = (event: Event) => {
      const customEvent = event as CustomEvent<{ enabled?: boolean }>;

      if (typeof customEvent.detail?.enabled === "boolean") {
        setCompactMode(customEvent.detail.enabled);
      }
    };

    void loadForwardCompactMode();
    window.addEventListener(
      FORWARD_COMPACT_MODE_EVENT,
      handleCompactModeChanged,
    );

    return () => {
      window.removeEventListener(
        FORWARD_COMPACT_MODE_EVENT,
        handleCompactModeChanged,
      );
    };
  }, []);

  const fullOrderedForwards = useMemo((): Forward[] => {
    if (!forwards || forwards.length === 0) {
      return [];
    }

    return sortForwardsWithFallbackOrder(forwards, forwardOrder);
  }, [forwards, forwardOrder]);

  const orderedForwards = useMemo((): Forward[] => {
    let filteredForwards = fullOrderedForwards;

    if (searchParams.tunnelId !== "all") {
      const targetTunnelId = parseInt(searchParams.tunnelId);

      filteredForwards = filteredForwards.filter(
        (f) => f.tunnelId === targetTunnelId,
      );
    }
    if (searchParams.name.trim()) {
      const lowerName = searchParams.name.toLowerCase();

      filteredForwards = filteredForwards.filter(
        (f) => f.name && f.name.toLowerCase().includes(lowerName),
      );
    }
    if (searchParams.inPort.trim()) {
      const targetPort = parseInt(searchParams.inPort.trim());

      if (!isNaN(targetPort)) {
        filteredForwards = filteredForwards.filter(
          (f) => f.inPort === targetPort,
        );
      }
    }
    if (searchParams.remoteAddr.trim()) {
      const lowerAddr = searchParams.remoteAddr.toLowerCase();

      filteredForwards = filteredForwards.filter(
        (f) => f.remoteAddr && f.remoteAddr.toLowerCase().includes(lowerAddr),
      );
    }

    return filteredForwards;
  }, [fullOrderedForwards, searchParams]);

  const availableGroupData = useMemo(
    () => buildAvailableGroupData(forwards),
    [forwards],
  );

  const sanitizedGroupOrderMap = useMemo(
    () =>
      sanitizeGroupOrderMap(
        groupOrderMap,
        availableGroupData.availableTunnelKeys,
      ),
    [groupOrderMap, availableGroupData],
  );

  const sanitizedCollapsedTunnelGroups = useMemo(
    () =>
      sanitizeGroupCollapsedMap(
        collapsedTunnelGroups,
        availableGroupData.availableCollapseKeys,
      ),
    [collapsedTunnelGroups, availableGroupData],
  );

  useEffect(() => {
    if (!groupPreferenceHydrated) {
      return;
    }

    if (forwards.length === 0) {
      return;
    }

    if (!isSameGroupOrderMap(groupOrderMap, sanitizedGroupOrderMap)) {
      setGroupOrderMap(sanitizedGroupOrderMap);
      persistGroupOrderToLocal(sanitizedGroupOrderMap);
      void persistGroupOrderToGlobal(sanitizedGroupOrderMap);
    }

    if (
      !isSameGroupCollapsedMap(
        collapsedTunnelGroups,
        sanitizedCollapsedTunnelGroups,
      )
    ) {
      setCollapsedTunnelGroups(sanitizedCollapsedTunnelGroups);
      persistGroupCollapsedToLocal(sanitizedCollapsedTunnelGroups);
      void persistGroupCollapsedToGlobal(sanitizedCollapsedTunnelGroups);
    }
  }, [
    groupPreferenceHydrated,
    forwards,
    groupOrderMap,
    sanitizedGroupOrderMap,
    collapsedTunnelGroups,
    sanitizedCollapsedTunnelGroups,
    persistGroupCollapsedToGlobal,
    persistGroupCollapsedToLocal,
    persistGroupOrderToGlobal,
    persistGroupOrderToLocal,
    setCollapsedTunnelGroups,
    setGroupOrderMap,
  ]);

  const groupedForwards = useMemo((): ForwardTunnelGroup[] => {
    if (orderedForwards.length === 0) {
      return [];
    }

    const tunnelMap = new Map<string, ForwardTunnelGroup>();

    orderedForwards.forEach((forward) => {
      const tunnelName = normalizeForwardTunnelName(forward.tunnelName);
      const tunnelKey = buildForwardTunnelGroupKey(forward.tunnelName);
      const existing = tunnelMap.get(tunnelKey);

      if (!existing) {
        tunnelMap.set(tunnelKey, { tunnelKey, tunnelName, items: [forward] });

        return;
      }
      existing.items.push(forward);
      if (
        existing.tunnelName === UNCATEGORIZED_FORWARD_TUNNEL_NAME &&
        tunnelName !== UNCATEGORIZED_FORWARD_TUNNEL_NAME
      ) {
        existing.tunnelName = tunnelName;
      }
    });

    const tunnelOrder = sanitizedGroupOrderMap["0"] || [];
    const tunnelOrderIndex = new Map<string, number>();

    tunnelOrder.forEach((key, index) => tunnelOrderIndex.set(key, index));
    const tunnels = Array.from(tunnelMap.values());

    tunnels.sort((a, b) => {
      const aIndex = tunnelOrderIndex.get(a.tunnelKey);
      const bIndex = tunnelOrderIndex.get(b.tunnelKey);

      if (aIndex !== undefined || bIndex !== undefined) {
        if (aIndex === undefined) return 1;
        if (bIndex === undefined) return -1;

        return aIndex - bIndex;
      }
      const nameCompare = compareForwardTunnelNameAsc(
        a.tunnelName,
        b.tunnelName,
      );

      if (nameCompare !== 0) return nameCompare;

      return compareForwardTunnelNameAsc(a.tunnelKey, b.tunnelKey);
    });

    return tunnels;
  }, [orderedForwards, sanitizedGroupOrderMap]);

  const sortedForwards = useMemo(() => {
    if (compactMode) {
      return orderedForwards;
    }

    return groupedForwards.flatMap((tunnel) => tunnel.items);
  }, [compactMode, orderedForwards, groupedForwards]);

  const sortableForwardIds = useMemo(
    () => sortedForwards.map((f) => f.id).filter((id) => id > 0),
    [sortedForwards],
  );

  const sensors = useSensors(
    useSensor(MouseSensor, {
      activationConstraint: {
        distance: 8,
      },
    }),
    useSensor(TouchSensor, {
      activationConstraint: {
        delay: 250,
        tolerance: 8,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  const savingOrder = useRef(false);

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;

    if (!active || !over || active.id === over.id) return;

    const activeGroup = parseTunnelGroupSortableId(active.id);
    const overGroup = parseTunnelGroupSortableId(over.id);

    if (activeGroup && overGroup) {
      if (compactMode || !groupPreferenceHydrated) {
        return;
      }

      const orderKey = "0";
      const currentOrder = groupOrderMap[orderKey] || [];
      const oldIndex = currentOrder.indexOf(activeGroup.tunnelKey);
      const newIndex = currentOrder.indexOf(overGroup.tunnelKey);

      if (oldIndex < 0 || newIndex < 0 || oldIndex === newIndex) {
        return;
      }

      const moved = arrayMove(currentOrder, oldIndex, newIndex);
      const nextOrderMap: ForwardGroupOrderMap = {
        ...groupOrderMap,
        [orderKey]: moved,
      };

      setGroupOrderMap(nextOrderMap);
      persistGroupOrderToLocal(nextOrderMap);
      void persistGroupOrderToGlobal(nextOrderMap);

      return;
    }

    if (!forwards || forwards.length === 0) return;

    const activeId = Number(active.id);
    const overId = Number(over.id);

    if (isNaN(activeId) || isNaN(overId)) return;

    const activeForward = forwards.find((forward) => forward.id === activeId);
    const overForward = forwards.find((forward) => forward.id === overId);

    if (!activeForward || !overForward) return;

    const activeTunnelGroupKey = buildForwardTunnelGroupKey(
      activeForward.tunnelName,
    );
    const overTunnelGroupKey = buildForwardTunnelGroupKey(
      overForward.tunnelName,
    );

    let visibleScopeIds: number[];

    // 非精简模式仅允许在同一隧道分组内拖拽，避免混排
    if (!compactMode) {
      if (activeTunnelGroupKey !== overTunnelGroupKey) {
        return;
      }
      const tunnelGroup = groupedForwards.find(
        (tunnel) => tunnel.tunnelKey === activeTunnelGroupKey,
      );

      if (!tunnelGroup) return;
      visibleScopeIds = tunnelGroup.items.map((f) => f.id);
    } else {
      visibleScopeIds = sortedForwards.map((f) => f.id);
    }

    const plan = planForwardMove(
      fullOrderedForwards,
      visibleScopeIds,
      activeId,
      overId,
    );

    if (!plan) return;
    if (savingOrder.current) {
      toast.error("正在保存排序，请稍后重试");

      return;
    }

    savingOrder.current = true;
    try {
      const response = await updateForwardOrder({ move: plan.move });

      if (response.code === 0) {
        saveOrder(FORWARD_ORDER_KEY, plan.order);
      } else {
        toast.error("保存排序失败：" + (response.msg || "未知错误"));
      }
    } catch {
      toast.error("保存排序失败，请重试");
    } finally {
      // Resolve concurrent moves, normalized ties, and ambiguous network
      // failures from the current list instead of replaying our snapshot.
      await refreshForwardList(false);
      savingOrder.current = false;
    }
  };

  const toggleTunnelGroupCollapsed = (tunnelKey: string) => {
    const collapseKey = buildTunnelGroupCollapseKey(tunnelKey);
    const nextCollapsedMap: ForwardGroupCollapsedMap = {
      ...sanitizedCollapsedTunnelGroups,
    };

    if (nextCollapsedMap[collapseKey] === true) {
      delete nextCollapsedMap[collapseKey];
    } else {
      nextCollapsedMap[collapseKey] = true;
    }

    setCollapsedTunnelGroups(nextCollapsedMap);
    persistGroupCollapsedToLocal(nextCollapsedMap);
    void persistGroupCollapsedToGlobal(nextCollapsedMap);
  };

  return {
    compactMode,
    searchParams,
    setSearchParams,
    isSearchModalOpen,
    setIsSearchModalOpen,
    resetSearchParams,
    activeFilterCount,
    groupPreferenceHydrated,
    sanitizedCollapsedTunnelGroups,
    groupedForwards,
    sortedForwards,
    sortableForwardIds,
    sensors,
    handleDragEnd,
    toggleTunnelGroupCollapsed,
  };
}
